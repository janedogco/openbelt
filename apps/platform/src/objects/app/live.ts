import type * as Runtime from "@openbelt/runtime"
import type { Audience } from "../../lib/public.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { Caller } from "./functions.ts"
import { matchesWhere } from "./indexes.ts"
import type { LiveReads } from "./shared.ts"
import { type Change, type DatasetName, envDataset, type Json } from "@openbelt/model"
import { positive } from "@openbelt/runtime/settings"

export type ReadSet = LiveReads & { readonly clock: boolean }

/** A change to a document a list with where returned, or one that matches it now (a deleted one: matched before), may move it. */
const touches = (reads: ReadSet, change: Change) =>
  reads.everything ||
  reads.collections.includes(change.doc.collection) ||
  reads.docs.some((d) => d.collection === change.doc.collection && d.id === change.doc.id) ||
  reads.filtered.some(
    (f) =>
      f.collection === change.doc.collection &&
      (f.ids.includes(change.doc.id) || matchesWhere(change.doc.data, f.where)),
  )

const ClientMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["watch", "watch_aggregate"]),
    sub: Schema.String,
    name: Schema.String,
    input: Schema.Json,
  }),
  Schema.Struct({ type: Schema.Literal("unwatch"), sub: Schema.String }),
])

const decodeClientMessage = Schema.decodeUnknownOption(Schema.fromJsonString(ClientMessage))

export const Watching = Schema.Struct({
  kind: Schema.optionalKey(Schema.Literals(["query", "aggregate"])),
  sub: Schema.String,
  name: Schema.String,
  input: Schema.Json,
})

export type Watching = typeof Watching.Type

export type SocketInfo = {
  readonly dataset: DatasetName
  readonly env: string | undefined
  readonly audience: Audience
  readonly viewer: Caller | null
  readonly via: string
  readonly watching: ReadonlyArray<Watching>
  readonly address: string | undefined
}

export type LiveRan =
  | { readonly ok: true; readonly result: Json; readonly reads: ReadSet }
  | {
      readonly ok: false
      readonly error: string
      readonly code: string
      readonly retryAfter?: number | undefined
    }

/**
 * Whom a run of a public watched query is charged to: nobody ("free": only writes from outside the public host made it due), or the app's
 * public budget and, when a page asked for it, that page's address.
 */
export type Charge = "free" | { readonly address: string | undefined }

const APP: Charge = { address: undefined }

export type Spec = {
  readonly kind: "query" | "aggregate"
  readonly dataset: DatasetName
  readonly env: string | undefined
  readonly name: string
  readonly input: Json
  readonly audience: Audience
  readonly viewer: Caller | null
  readonly via: string
}

type RunPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "debouncing" }
  | { readonly kind: "running"; dirtyWhileRunning: boolean }

type QueryResult =
  | { readonly kind: "cold" }
  | { readonly kind: "ok"; readonly text: string; readonly reads: ReadSet }
  | { readonly kind: "failed"; readonly shown: string; readonly reads: ReadSet | null }

const readsOf = (result: QueryResult): ReadSet | null =>
  result.kind === "cold" ? null : result.reads

const shownOf = (result: QueryResult): string | null => {
  if (result.kind === "cold") return null

  return result.kind === "ok" ? result.text : result.shown
}

type Entry = {
  readonly key: string
  readonly spec: Spec
  result: QueryResult
  run: RunPhase
  clock: "off" | "scheduled"
  retry: "off" | "scheduled"
  charge: Charge
  readonly subs: Map<Runtime.Socket, { socket: Runtime.Socket; ids: Set<string> }>
  readonly waiting: Set<{ readonly socket: Runtime.Socket; readonly sub: string }>
}

const LIVE_LIMITS = {
  perSocket: 20,
  inputBytes: 512,
  debounceMs: 25,
  clockMs: positive("OPENBELT_LIVE_CLOCK_SECONDS", 60) * 1000,
} as const

type Hooks = {
  readonly run: (spec: Spec, charge: Charge) => Effect.Effect<LiveRan, never, Runtime.HoldingTurn>
  readonly sockets: () => Effect.Effect<
    ReadonlyArray<{ readonly socket: Runtime.Socket; readonly info: SocketInfo | undefined }>
  >
  readonly remember: (socket: Runtime.Socket, info: SocketInfo) => Effect.Effect<boolean>
  /**
   * `effect` as an event of the object's own, `delayMs` from now (ObjectState.ownEvent). A refresh nobody waits for runs so: in a
   * fiber left running after the write's event ended, it held no turn, and when its transaction rolled back (a refused aggregate),
   * the SAVEPOINT took other events' writes with it (scripts/proofs/turnless-rollback.ts).
   */
  readonly soon: (
    what: string,
    delayMs: number,
    effect: Effect.Effect<void, never, Runtime.HoldingTurn>,
  ) => Effect.Effect<void>
}

const keyOf = (spec: Spec) =>
  JSON.stringify([
    spec.dataset,
    spec.kind,
    spec.name,
    spec.input,
    spec.audience,
    spec.viewer?.email ?? null,
    spec.viewer?.groups.toSorted() ?? [],
    spec.viewer?.testFor ?? null,
    spec.via,
  ])

export const openLive = (hooks: Hooks) => {
  const entries = new Map<string, Entry>()
  let rebuilt = false

  const send = (
    socket: Runtime.Socket,
    body: { readonly sub: string } & Readonly<Record<string, Json>>,
  ) =>
    socket
      .sendLatest(`q:${body.sub}`, JSON.stringify({ type: "query", ...body }))
      .pipe(Effect.catchDefect(() => Effect.sync(() => drop(socket, undefined))))

  const current = (entry: Entry) => entries.get(entry.key) === entry

  const refresh: (entry: Entry) => Effect.Effect<void, never, Runtime.HoldingTurn> =
    Effect.fnUntraced(function* (entry: Entry) {
      if (entry.run.kind === "running") {
        entry.run.dirtyWhileRunning = true

        return
      }

      const charge = entry.charge

      const runningPhase: Extract<RunPhase, { readonly kind: "running" }> = {
        kind: "running",
        dirtyWhileRunning: false,
      }

      entry.run = runningPhase
      entry.charge = "free"

      // Released however the run ends (a defect, an interruption too), or the query is stuck for
      // every watcher; a defect reaches them as a failed run.
      const ran = yield* hooks.run(entry.spec, charge).pipe(
        Effect.catchDefect(() =>
          Effect.succeed<LiveRan>({
            ok: false,
            error: `query ${entry.spec.name} failed inside the platform: watch it again, or see app_logs`,
            code: "function_failed",
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (entry.run === runningPhase) entry.run = { kind: "idle" }
          }),
        ),
      )

      const body = ran.ok ? { result: ran.result } : { error: ran.error, code: ran.code }
      const text = JSON.stringify(body)

      const waiting = [...entry.waiting]
      const fresh = text !== shownOf(entry.result)

      entry.waiting.clear()
      // Only a result is kept for the next watcher: after a refusal or a failure, whoever watches next runs it again.
      entry.result = ran.ok
        ? { kind: "ok", text, reads: ran.reads }
        : { kind: "failed", shown: text, reads: readsOf(entry.result) }

      if (fresh) {
        for (const { socket, ids } of entry.subs.values()) {
          for (const sub of ids) yield* send(socket, { sub, ...body })
        }
      } else {
        // The same as last time, but a watcher that joined since never had it.
        for (const { socket, sub } of waiting) {
          if (entry.subs.get(socket)?.ids.has(sub) === true) yield* send(socket, { sub, ...body })
        }
      }

      // A query that reads the clock changes with time alone: while watched, it runs every minute
      // (OPENBELT_LIVE_CLOCK_SECONDS).
      if (readsOf(entry.result)?.clock === true && entry.clock === "off") {
        entry.clock = "scheduled"
        yield* hooks.soon("live clock", LIVE_LIMITS.clockMs, tick(entry))
      }

      // Refused for the budget: it runs again for its watchers once the budget allows, change or not, charged as this run was.
      if (!ran.ok && ran.retryAfter !== undefined && entry.retry === "off") {
        entry.retry = "scheduled"
        yield* hooks.soon("live retry", ran.retryAfter * 1000, retry(entry, charge))
      }

      // A change arrived while it ran: what it returned may already be stale.
      if (runningPhase.dirtyWhileRunning && current(entry)) yield* refresh(entry)
    })

  /** A minute on (OPENBELT_LIVE_CLOCK_SECONDS): the run again, which books the next tick while it still reads the clock. */
  const tick = Effect.fnUntraced(function* (entry: Entry) {
    entry.clock = "off"

    if (!current(entry) || readsOf(entry.result)?.clock !== true) return

    entry.charge = APP
    yield* refresh(entry)
  })

  const retry = Effect.fnUntraced(function* (entry: Entry, charge: Charge) {
    entry.retry = "off"

    if (!current(entry) || entry.result.kind !== "failed" || entry.run.kind === "running") return

    entry.charge = charge
    yield* refresh(entry)
  })

  const register = (spec: Spec, socket: Runtime.Socket, sub: string) => {
    const key = keyOf(spec)

    const entry: Entry = entries.get(key) ?? {
      key,
      spec,
      result: { kind: "cold" },
      run: { kind: "idle" },
      clock: "off",
      retry: "off",
      charge: "free",
      subs: new Map(),
      waiting: new Set(),
    }

    entries.set(key, entry)

    const watcher = entry.subs.get(socket) ?? { socket, ids: new Set<string>() }

    watcher.ids.add(sub)
    entry.subs.set(socket, watcher)

    return entry
  }

  /** After hibernation: what the sockets' attachments say they watch. */
  const rebuild = Effect.fnUntraced(function* () {
    if (rebuilt) return

    rebuilt = true

    for (const { socket, info } of yield* hooks.sockets()) {
      if (info === undefined) continue

      for (const w of info.watching) {
        register(
          {
            kind: w.kind ?? "query",
            dataset: info.dataset,
            env: info.env,
            name: w.name,
            input: w.input,
            audience: info.audience,
            viewer: info.viewer,
            via: info.via,
          },
          socket,
          w.sub,
        )
      }
    }
  })

  const drop = (socket: Runtime.Socket, sub: string | undefined) => {
    for (const entry of entries.values()) {
      const watcher = entry.subs.get(socket)

      if (watcher === undefined) continue

      if (sub === undefined) watcher.ids.clear()
      else watcher.ids.delete(sub)

      if (watcher.ids.size === 0) entry.subs.delete(socket)

      if (entry.subs.size === 0) entries.delete(entry.key)
    }
  }

  return {
    message: Effect.fnUntraced(function* (socket: Runtime.Socket, info: SocketInfo, text: string) {
      const message = decodeClientMessage(text)

      if (Option.isNone(message)) return

      yield* rebuild()

      const { sub } = message.value
      const rest = info.watching.filter((w) => w.sub !== sub)

      if (message.value.type === "unwatch") {
        drop(socket, sub)
        yield* hooks.remember(socket, { ...info, watching: rest })

        return
      }

      const { name, input } = message.value
      const kind = message.value.type === "watch_aggregate" ? "aggregate" : "query"
      const inputBytes = new TextEncoder().encode(JSON.stringify(input)).length

      const refusal =
        inputBytes > LIVE_LIMITS.inputBytes
          ? `a watched query's input is at most ${LIVE_LIMITS.inputBytes} bytes of JSON; this one is ${inputBytes}. Pass less (an id, a week), or await db.query(name, input) once instead of watching`
          : rest.length >= LIVE_LIMITS.perSocket
            ? `a page watches at most ${LIVE_LIMITS.perSocket} live queries at once; stop one (the function watch() returned) before watching another`
            : undefined

      const watching: Watching[] = [...rest, { sub, name, input, kind }]

      if (refusal !== undefined || !(yield* hooks.remember(socket, { ...info, watching }))) {
        yield* send(socket, {
          sub,
          error:
            refusal ??
            `this page watches too much to keep (its live queries' inputs, together): watch fewer, or with smaller inputs`,
          code: "invalid",
        })

        return
      }

      drop(socket, sub)

      const entry = register(
        {
          kind,
          dataset: info.dataset,
          env: info.env,
          name,
          input,
          audience: info.audience,
          viewer: info.viewer,
          via: info.via,
        },
        socket,
        sub,
      )

      if (entry.result.kind === "ok" && entry.run.kind === "idle") {
        const known: Readonly<Record<string, Json>> = JSON.parse(entry.result.text)

        yield* send(socket, { sub, ...known })
      } else {
        entry.waiting.add({ socket, sub })

        if (entry.run.kind !== "running") {
          entry.charge = { address: info.address }
          yield* refresh(entry)
        }
      }
    }),

    aggregatesChanged: Effect.fnUntraced(function* (env: string | undefined) {
      yield* rebuild()

      for (const entry of entries.values()) {
        if (entry.spec.env !== env) continue
        yield* refresh(entry)
      }
    }),

    closed: (socket: Runtime.Socket) => Effect.sync(() => drop(socket, undefined)),

    /** A write committed; `fromPublic`: it came from the public host (or a run that followed one), so the runs it makes due are charged. */
    changed: Effect.fnUntraced(function* (
      env: string | undefined,
      change: Change,
      fromPublic: boolean,
    ) {
      yield* rebuild()

      const dataset = env === undefined ? "live" : envDataset(env)
      const due: Array<Entry> = []

      for (const entry of entries.values()) {
        if (entry.spec.dataset !== dataset) continue

        const reads = readsOf(entry.result)

        if (reads !== null && !touches(reads, change)) continue

        if (fromPublic && entry.charge === "free") entry.charge = APP

        switch (entry.run.kind) {
          case "debouncing":
            break

          case "running":
            entry.run.dirtyWhileRunning = true
            break

          case "idle":
            entry.run = { kind: "debouncing" }
            due.push(entry)
            break
        }
      }

      if (due.length === 0) return

      yield* hooks.soon(
        "live refresh",
        LIVE_LIMITS.debounceMs,
        Effect.forEach(
          due,
          (entry) =>
            current(entry) && entry.run.kind === "debouncing" ? refresh(entry) : Effect.void,
          { discard: true },
        ),
      )
    }),

    changedMany: Effect.fnUntraced(function* (
      env: string | undefined,
      changes: ReadonlyArray<Change>,
      fromPublic: boolean,
    ) {
      if (changes.length === 0) return

      yield* rebuild()

      if (entries.size === 0) return

      const dataset = env === undefined ? "live" : envDataset(env)
      const due: Array<Entry> = []

      for (const entry of entries.values()) {
        if (entry.spec.dataset !== dataset) continue

        const reads = readsOf(entry.result)

        if (reads !== null && !changes.some((change) => touches(reads, change))) continue

        if (fromPublic && entry.charge === "free") entry.charge = APP

        switch (entry.run.kind) {
          case "debouncing":
            break

          case "running":
            entry.run.dirtyWhileRunning = true
            break

          case "idle":
            entry.run = { kind: "debouncing" }
            due.push(entry)
            break
        }
      }

      if (due.length === 0) return

      yield* hooks.soon(
        "live refresh",
        LIVE_LIMITS.debounceMs,
        Effect.forEach(
          due,
          (entry) =>
            current(entry) && entry.run.kind === "debouncing" ? refresh(entry) : Effect.void,
          { discard: true },
        ),
      )
    }),
  }
}
