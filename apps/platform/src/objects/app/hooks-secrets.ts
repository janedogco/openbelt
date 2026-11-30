import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { functionsCalledIn, functionsRunIn, secretValueProblem, widened } from "./capabilities.ts"
import type { Committed } from "./data.ts"
import { type Caller, FUNCTION_LIMITS, HOLD_UNREADABLE, functionPath } from "./functions.ts"
import {
  type CallbackParams,
  callbackUrlValid,
  checkOf,
  deliveryProblem,
  headerOf,
  shownHeaders,
  signedAs,
} from "./hooks.ts"
import {
  type AppConfig,
  aiEnabledOf,
  aiWebSearchOf,
  bookedAuthority,
  type ErrorCode,
  type FunctionContract,
  type Json,
  type Missing,
  newTrace,
  Refused,
  type RunAuthority,
  secretsOf as declaredSecrets,
} from "@openbelt/model"
import { hashOf, newRunId } from "./runs.ts"
import type { Tree } from "./trees.ts"
import { settingsOf } from "./versions.ts"
import type { AppBase, AppDataAccess, AppSchedules } from "./context.ts"
import {
  aiCallableTools,
  type ByHand,
  decodeDataInput,
  decodeInput,
  decodeJob,
  type Delivered,
  type LaterBackoff,
  laterBackoffMs,
  laterBooking,
  lists,
  matches,
  MAX_CHAIN,
  notCallable,
  onsOf,
  type Outcome,
  RETRY_AFTER_S,
  type RunSpec,
} from "./shared.ts"

export type HooksSecretsDeps = {
  readonly access: () => AppDataAccess
  readonly schedules: () => AppSchedules
  readonly job: () => Runtime.Callback<Json>
  readonly execute: (spec: RunSpec) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn>
  readonly functionCode: (
    version: string,
    fn: string,
  ) => Effect.Effect<
    | {
        readonly hash: string
        readonly code: string
        readonly contract: FunctionContract
        readonly config: AppConfig
      }
    | undefined,
    never,
    Runtime.HoldingTurn
  >
}

export const openHooksSecrets = (base: AppBase, deps: HooksSecretsDeps) => {
  const { state, sql, name, workspaceOf, log, runs, trees, envVersion, sealed, hookSecrets } = base
  const secretsKey = base.config.secretsKey

  const runFunction = (
    env: string | undefined,
    fn: string,
    input: Json,
    caller: Caller | null,
    via: string,
    trace: string,
    key?: string,
  ) => deps.execute({ env, fn, input, caller, via, trace, key })

  const fireJob = Effect.fn("AppDO.fireJob")(function* (payload: Json) {
    const { versions } = deps.access()
    const job = deps.job()
    const due = decodeJob(payload)

    if (Option.isNone(due)) return

    const { kind, fn, input, key, enqueuedBy, chain } = due.value
    const env = due.value.env ?? undefined
    const booking = due.value.booking ?? laterBooking(env, key)
    const booker = due.value.tree ?? undefined
    const id = kind === "later" ? `later:${booking}` : `data:${env ?? ""}:${fn}:${key}`
    const trace = newTrace()

    const version = env === undefined ? versions.liveName() : yield* envVersion(env)
    const openbelt = version === undefined ? undefined : yield* versions.config(version)

    if (openbelt?.kind === "unreadable") {
      const now = Date.now()
      const since = due.value.heldSince ?? now

      if (now - since >= HOLD_UNREADABLE.giveUpMs) {
        if (kind === "later") yield* sql.exec("DELETE FROM laters WHERE booking = ?", booking)

        if (booker !== undefined) yield* trees.settled(booker, id)

        yield* log(
          "error",
          trace,
          `${kind} run of ${fn} dropped, held since ${new Date(since).toISOString()}: ${openbelt.problem}`,
        )

        return
      }

      yield* job
        .schedule(id, {
          at: now + HOLD_UNREADABLE.holdMs,
          payload: { ...due.value, heldSince: since },
        })
        .pipe(Effect.orDie)

      yield* log(
        "error",
        trace,
        `${kind} run of ${fn} held, booked again an hour on: ${openbelt.problem}`,
      )

      return
    }

    if (kind === "later") {
      const [stillBooked] = yield* (yield* sql.exec<{ booking: string }>(
        "SELECT booking FROM laters WHERE booking = ?",
        booking,
      )).toArray()

      if (stillBooked === undefined) {
        if (booker !== undefined) yield* trees.settled(booker, id)

        return
      }
    }

    if (env !== undefined && (yield* envVersion(env)) === undefined) {
      if (kind === "later") yield* sql.exec("DELETE FROM laters WHERE booking = ?", booking)

      if (booker !== undefined) yield* trees.settled(booker, id)

      return
    }

    const run = (tree: Tree | undefined) =>
      deps.execute({
        env,
        fn,
        input,
        caller: null,
        via: kind,
        origin: due.value.origin === undefined ? undefined : bookedAuthority(due.value.origin),
        trace,
        key: `${kind}:${due.value.booking ?? key}`,
        enqueuedBy,
        chain,
        tree,
        laterBooking: kind === "later" ? booking : undefined,
      })

    const ran = yield* (
      booker === undefined
        ? run(undefined)
        : Effect.acquireUseRelease(trees.claim(booker, fn), run, (tree, exit) =>
            Effect.andThen(
              Exit.hasInterrupts(exit) ? Effect.void : trees.settled(booker, id),
              trees.release(tree),
            ),
          )
    ).pipe(
      Effect.catchTag("Missing", (e) =>
        Effect.as(log("warn", trace, `${kind} run of ${fn} skipped: ${e.message}`), undefined),
      ),
    )

    if (kind === "later") {
      const [row] = yield* (yield* sql.exec<{
        attempts: number
        max_retries: number
        backoff: string
      }>("SELECT attempts, max_retries, backoff FROM laters WHERE booking = ?", booking)).toArray()

      // Cancelled mid-flight or replaced by the function re-booking its own key on commit.
      if (row === undefined) return

      if (ran === undefined || ran.ok) {
        yield* sql.exec("DELETE FROM laters WHERE booking = ?", booking)

        return
      }

      if (ran.kind === "busy") {
        const nextAt = Date.now() + RETRY_AFTER_S * 1000

        yield* sql.exec(
          "UPDATE laters SET at = ?, next_at = ? WHERE booking = ?",
          nextAt,
          nextAt,
          booking,
        )
        yield* job.schedule(id, { at: nextAt, payload: due.value }).pipe(Effect.orDie)
        yield* log(
          "info",
          trace,
          `later run of ${fn} didn't start (${ran.error}); booked again in ${RETRY_AFTER_S} s`,
        )

        return
      }

      const nonRetryable = ran.code === "non_retryable"
      const nextAttempt = row.attempts + 1
      const canRetry = !nonRetryable && nextAttempt <= row.max_retries

      if (canRetry) {
        const backoff: LaterBackoff =
          row.backoff === "linear" || row.backoff === "constant" ? row.backoff : "exponential"

        const delayMs = laterBackoffMs(backoff, nextAttempt)
        const nextAt = Date.now() + delayMs

        yield* sql.exec(
          "UPDATE laters SET attempts = ?, state = 'retrying', next_at = ?, at = ?, last_error = ? WHERE booking = ?",
          nextAttempt,
          nextAt,
          nextAt,
          ran.error.slice(0, 1000),
          booking,
        )
        yield* job.schedule(id, { at: nextAt, payload: due.value }).pipe(Effect.orDie)
        yield* log(
          "warn",
          trace,
          `later run of ${fn} (key ${key}) failed on attempt ${nextAttempt}/${row.max_retries + 1} (${ran.error}); retrying in ${delayMs}ms`,
        )

        return
      }

      yield* sql.exec("DELETE FROM laters WHERE booking = ?", booking)
      yield* log(
        "error",
        trace,
        nonRetryable
          ? `later run of ${fn} (key ${key}) failed with NonRetryableError on attempt ${nextAttempt}; not retrying: ${ran.error}`
          : `later run of ${fn} (key ${key}) failed after ${nextAttempt} ${nextAttempt === 1 ? "attempt" : "attempts"} (retries exhausted): ${ran.error}`,
      )

      return
    }

    // Didn't start (the workspace's runs busy past their line, or this process stopping): nothing ran, so it is booked again,
    // as a sender told 503 sends again. Done, the job was deleted with nobody to send it (scripts/proofs/stress/shutdown-wakes.ts: 73 of 200).
    // A failure inside the platform isn't caught here either: the job stays leased and runs again after its retry delay.
    if (ran !== undefined && !ran.ok && ran.kind === "busy") {
      yield* job
        .schedule(id, { at: Date.now() + RETRY_AFTER_S * 1000, payload: due.value })
        .pipe(Effect.orDie)

      yield* log(
        "info",
        trace,
        `${kind} run of ${fn} didn't start (${ran.error}); booked again in ${RETRY_AFTER_S} s`,
      )
    }
  })

  const triggered: (
    env: string | undefined,
    changes: ReadonlyArray<Committed>,
    trace: string,
    chain: ReadonlyArray<string>,
    origin: RunAuthority,
    tree: Tree | undefined,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fnUntraced(function* (
    env: string | undefined,
    changes: ReadonlyArray<Committed>,
    trace: string,
    chain: ReadonlyArray<string>,
    origin: RunAuthority,
    tree: Tree | undefined,
  ) {
    const { versions } = deps.access()
    const job = deps.job()
    const version = env === undefined ? versions.liveName() : yield* envVersion(env)

    if (version === undefined) return

    const openbelt = yield* versions.config(version)

    if (openbelt.kind === "unreadable") {
      if (changes.length === 0) return

      const what = changes.map(
        ({ change }) => `${change.op} ${change.doc.collection}/${change.doc.id}`,
      )

      yield* log(
        "error",
        trace,
        `no trigger run on ${what.slice(0, 3).join(", ")}${what.length > 3 ? ` and ${what.length - 3} more` : ""}: ${openbelt.problem}`,
      )

      return
    }

    const triggers = Object.entries(openbelt.config.triggers ?? {})

    if (triggers.length === 0) return

    const spent = new Map<string, { n: number; first: string }>()

    for (const { change, before } of changes) {
      const { collection, id, seq } = change.doc

      for (const [fn, trigger] of triggers) {
        const ons = onsOf(trigger.on)

        if (!ons.some((on) => matches(on, change.op, collection))) continue

        if (chain.includes(fn)) {
          yield* log(
            "info",
            trace,
            `trigger ${fn} not run on ${change.op} ${collection}/${id}: ${fn} wrote it (a trigger never runs on its own chain's writes)`,
          )
          continue
        }

        if (chain.length >= MAX_CHAIN) {
          yield* log(
            "warn",
            trace,
            `trigger ${fn} not run on ${change.op} ${collection}/${id}: ${chain.join(" → ")} is ${MAX_CHAIN} triggers deep, the most a chain may be`,
          )
          continue
        }

        if (tree !== undefined && !(yield* trees.book(tree))) {
          const known = spent.get(fn)

          spent.set(fn, {
            n: (known?.n ?? 0) + 1,
            first: known?.first ?? `${change.op} ${collection}/${id}`,
          })
          continue
        }

        yield* job
          .schedule(`data:${env ?? ""}:${fn}:${seq}`, {
            after: 0,
            payload: {
              kind: "data",
              fn,
              input: {
                op: change.op,
                collection,
                id,
                doc: change.op === "delete" ? null : change.doc,
                before,
              },
              key: `${seq}`,
              enqueuedBy: version,
              chain: [...chain, fn],
              env: env ?? null,
              origin,
              tree: tree?.id ?? null,
            },
          })
          .pipe(Effect.orDie)
      }
    }

    for (const [fn, { n, first }] of spent)
      yield* log(
        "warn",
        trace,
        `trigger ${fn} not run on ${n === 1 ? first : `${n} writes (the first: ${first})`}: ${tree?.root ?? fn} and every run it ctx.call'd or its writes triggered, together, made ${FUNCTION_LIMITS.tree.runs} runs, the most one call tree may. Write fewer documents per run (one document holding a list triggers once), or spread the writes over runs of their own with ctx.later`,
      )
  })

  const deliver = Effect.fnUntraced(function* (delivery: {
    readonly preview: { readonly env: string; readonly version: string } | undefined
    readonly fn: string
    readonly bytes: Uint8Array<ArrayBuffer>
    readonly headers: Readonly<Record<string, string | undefined>>
    readonly token: string | undefined
    readonly callback?: CallbackParams | undefined
    readonly trace: string
  }) {
    const { versions } = deps.access()
    const { preview, fn, bytes, headers, token, callback, trace } = delivery
    const raw = new TextDecoder().decode(bytes)
    const here = name()
    const env = preview?.env
    const openbelt = yield* versions.config(preview?.version)

    if (openbelt.kind === "unreadable") {
      yield* log("error", trace, `webhook ${fn} refused a delivery: ${openbelt.problem}`)

      const answer: Delivered = {
        status: 503,
        body: { error: openbelt.problem, code: "unavailable" satisfies ErrorCode, trace },
        run: null,
        replayed: false,
      }

      return answer
    }

    const hooks = openbelt.config.webhooks ?? {}
    const hook = Object.hasOwn(hooks, fn) ? hooks[fn] : undefined
    const header = (h: string) => headers[h.toLowerCase()]

    if (hook === undefined) {
      const listed = Object.keys(hooks)

      yield* log(
        "warn",
        trace,
        `webhook refused: "${here}" has no webhook "${fn.slice(0, 40)}"${env === undefined ? "" : ` in preview ${env}`} (configured: ${listed.length === 0 ? "none" : listed.join(", ")})`,
      )

      const answer: Delivered = {
        status: 404,
        body: {
          error: "Not found",
          code: "missing",
          trace,
        },
        run: null,
        replayed: false,
      }

      return answer
    }

    const check = checkOf(hook)
    const kept = yield* hookSecrets.get(fn, env)

    const problem =
      callback !== undefined
        ? (() => {
            const { workspace } = workspaceOf()
            const scope = `${workspace ?? ""}/${state.id.toString()}/${env ?? ""}/${fn}`

            return callbackUrlValid(secretsKey, scope, callback)
              ? undefined
              : "this webhook callback link is wrong or has expired: the app makes a new one (ctx.webhooks.url)"
          })()
        : yield* Effect.promise(() => deliveryProblem(check, kept?.secret, bytes, header, token))

    if (problem !== undefined) {
      const id = newRunId()

      yield* runs.record({
        id,
        fn,
        trigger: "webhook",
        caller: null,
        manual: null,
        version: preview?.version ?? versions.liveName() ?? null,
        enqueuedBy: null,
        env: env ?? null,
        started: Date.now(),
        ms: 0,
        attempts: 0,
        reads: 0,
        writes: 0,
        outcome: "error",
        error: { kind: "signature", message: problem },
        key: null,
        replayed: false,
        input: raw.slice(0, 1000),
        inputHash: yield* hashOf(bytes),
        result: null,
        logs: [],
        trace,
      })
      yield* log(
        "warn",
        trace,
        `webhook ${fn}${env === undefined ? "" : ` in preview ${env}`} refused a delivery before running it: ${problem} (run ${id}; function_runs shows it)`,
      )

      const answer: Delivered = {
        status: 401,
        body: { error: problem, code: "unauthorized", run: id, trace },
        run: id,
        replayed: false,
      }

      return answer
    }

    const sent =
      callback?.key !== undefined && callback.key !== null
        ? callback.key.trim()
        : hook.key === undefined
          ? undefined
          : header(hook.key)?.trim()

    const key = sent === "" ? undefined : sent

    if (key !== undefined && key.length > 200) {
      const error = `the ${hook.key} header (openbelt.json webhooks.${fn}.key, which dedupes redeliveries) is ${key.length} characters, over 200: it wasn't run. Send a delivery id there, or name another header in "key"`

      yield* log("warn", trace, `webhook ${fn} refused a delivery: ${error}`)

      const answer: Delivered = {
        status: 400,
        body: { error, code: "invalid", trace },
        run: null,
        replayed: false,
      }

      return answer
    }

    const decodedBody = Option.getOrElse(decodeInput(raw), () => raw)
    const shown = shownHeaders(headers)

    const input: Json =
      callback === undefined
        ? { body: decodedBody, headers: shown, raw }
        : { body: decodedBody, headers: shown, raw, key: key ?? null }

    const outcome = yield* Effect.result(
      deps.execute({
        env,
        fn,
        input,
        caller: null,
        via: "webhook",
        trace,
        key,
        keyedOn: bytes,
      }),
    )

    if (Result.isFailure(outcome)) {
      const answer: Delivered = {
        status: 404,
        body: { error: outcome.failure.message, code: "missing", trace },
        run: null,
        replayed: false,
      }

      return answer
    }

    const ran = outcome.success

    const answer: Delivered = ran.ok
      ? { status: 200, body: ran.result, run: ran.run, replayed: ran.replayed }
      : ran.kind === "busy"
        ? {
            // It didn't start: the sender sends it again (hookRoute adds Retry-After to a 503).
            status: 503,
            body: { error: ran.error, code: "busy" satisfies ErrorCode, run: ran.run, trace },
            run: ran.run,
            replayed: false,
          }
        : {
            status: 500,
            body: {
              error: `function ${fn} failed: ${ran.error}`,
              code: "function_failed",
              run: ran.run,
              trace,
            },
            run: ran.run,
            replayed: false,
          }

    return answer
  })

  const hookTest = Effect.fn("AppDO.hookTest")(function* (
    env: string | undefined,
    fn: string,
    body: Json,
    how: "good" | "bad" | "none",
    trace: string,
  ) {
    const { versions } = deps.access()
    const version = env === undefined ? undefined : yield* envVersion(env)
    const hooks = settingsOf(yield* versions.config(version)).webhooks ?? {}
    const hook = Object.hasOwn(hooks, fn) ? hooks[fn] : undefined
    const bytes = new Uint8Array(new TextEncoder().encode(JSON.stringify(body)))
    const secret = (yield* hookSecrets.get(fn, env))?.secret

    const signed =
      hook === undefined || secret === undefined
        ? { headers: {}, token: undefined }
        : yield* Effect.promise(() => signedAs(checkOf(hook), secret, bytes, how))

    const headers = Object.fromEntries(
      Object.entries({ "content-type": "application/json", ...signed.headers }).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    )

    const got = yield* deliver({
      preview: env === undefined || version === undefined ? undefined : { env, version },
      fn,
      bytes,
      headers,
      token: signed.token,
      trace,
    })

    return { ...got, sent: Object.keys(headers), secretSet: secret !== undefined }
  })

  const callAs = Effect.fn("AppDO.callAs")(function* (
    env: string | undefined,
    fn: string,
    input: Json,
    caller: Caller,
    trace: string,
    options: {
      readonly as?: ByHand | undefined
      readonly key?: string | undefined
    },
  ) {
    const { versions, dataOf } = deps.access()
    const schedules = deps.schedules()
    const by = options.as

    if (by === undefined)
      return yield* runFunction(env, fn, input, caller, "agent", trace, options.key)

    const config = settingsOf(
      yield* versions.config(env === undefined ? undefined : yield* envVersion(env)),
    )

    const common = {
      env,
      fn,
      caller: null,
      via: by,
      trace,
      key: options.key,
      manual: caller.email,
    }

    if (by === "schedule") {
      const schedule = schedules.manual(fn)

      const ran = yield* deps.execute({
        ...common,
        input: input ?? config.schedules?.[fn]?.input ?? null,
        schedule,
      })

      if (env === undefined) {
        yield* schedules.record(
          fn,
          {
            ok: ran.ok,
            ms: ran.ms,
            error: ran.ok ? null : ran.error,
          },
          trace,
          schedule.scheduledFor,
        )
      }

      return ran
    }

    if (by === "webhook") {
      return yield* deps.execute({
        ...common,
        input: {
          body: input,
          headers: { "content-type": "application/json" },
          raw: JSON.stringify(input),
        },
      })
    }

    if (by === "later") return yield* deps.execute({ ...common, input })

    const asked = decodeDataInput(input)

    if (Option.isNone(asked)) {
      return yield* new Refused({
        message: `as "data" takes input { collection, id } (and op, before, doc if you want them set): the change a trigger gets, { op, collection, id, doc, before }, is made from the document as it is now`,
      })
    }

    const { collection, id } = asked.value
    const data = yield* dataOf(env)

    const doc = asked.value.doc !== undefined ? asked.value.doc : yield* data.get(collection, id)

    const op = asked.value.op ?? (doc === null ? "delete" : "update")

    return yield* deps.execute({
      ...common,
      input: {
        op,
        collection,
        id,
        doc,
        before: asked.value.before ?? null,
      },
    })
  })

  const hookSecret = Effect.fn("AppDO.hookSecret")(function* (
    fn: string,
    rotate: boolean,
    trace: string,
    env?: string,
  ) {
    const { versions } = deps.access()
    const version = env === undefined ? undefined : yield* envVersion(env)
    const openbelt = yield* versions.config(version)

    if (openbelt.kind === "unreadable") return yield* new Refused({ message: openbelt.problem })

    const hooks = openbelt.config.webhooks ?? {}
    const hook = Object.hasOwn(hooks, fn) ? hooks[fn] : undefined

    if (hook === undefined) {
      const listed = Object.keys(hooks)

      return yield* new Refused({
        message: `"${name()}"'s ${env === undefined ? "live" : `preview ${env}`} openbelt.json has no webhook "${fn}" (it lists ${listed.length === 0 ? "none" : listed.join(", ")}): add it under "webhooks", e.g. "webhooks": {"${fn}": {"verify": "hmac-sha256"}}, deploy, then ask again`,
      })
    }

    const check = checkOf(hook)

    if (check.kind === "none")
      return { verify: hook.verify, header: null, prefix: null, secret: null, at: null }

    const had = yield* hookSecrets.get(fn, env)
    const prefix = check.kind === "hmac" ? check.prefix : null

    if (had !== undefined && !rotate)
      return {
        verify: hook.verify,
        header: headerOf(check),
        prefix,
        secret: null,
        at: had.at,
      }

    const made = yield* hookSecrets.make(fn, env)

    yield* log(
      "info",
      trace,
      `webhook ${fn}: ${had === undefined ? "secret made" : "secret rotated: the old one no longer works"}`,
    )

    return {
      verify: hook.verify,
      header: headerOf(check),
      prefix,
      secret: made.secret,
      at: made.at,
    }
  })

  const setSecret = Effect.fn("AppDO.setSecret")(function* (
    secret: string,
    value: string | null,
    by: string,
    trace: string,
    hosts?: ReadonlyArray<string>,
  ) {
    const { versions } = deps.access()
    const stored = yield* versions.config()
    const config = settingsOf(stored)
    const listed = declaredSecrets(config)
    const declared = listed.get(secret)
    let pinned: ReadonlyArray<string> | null = null

    const tooShortOrLong = value === null ? undefined : secretValueProblem(value)

    if (tooShortOrLong !== undefined) return yield* new Refused({ message: tooShortOrLong })

    if (value === null) {
      const had = yield* sealed.remove(secret)

      yield* log("info", trace, `secret ${secret} ${had ? "removed" : "wasn't set"} by ${by}`)
    } else {
      pinned = hosts ?? (declared === undefined ? null : (declared.hosts ?? config.network ?? []))

      if (pinned === null && stored.kind === "unreadable")
        return yield* new Refused({ message: `${stored.problem}; or pass hosts` })

      if (pinned === null)
        return yield* new Refused({
          message: `a secret is pinned to the hosts it may go to when it's set, and ${name()}'s live openbelt.json doesn't list ${secret} under "secrets" yet (it lists ${listed.size === 0 ? "none" : [...listed.keys()].join(", ")}): deploy "secrets": {"${secret}": "what it's for"} with its API's host in "network" first, then set it; or pass hosts: ["api.example.com"]`,
        })

      const { replaced } = yield* sealed.set(secret, value, pinned, by)

      yield* log(
        "info",
        trace,
        `secret ${secret} ${replaced ? "replaced" : "set"} by ${by} (${value.length} characters), to go only to ${pinned.length === 0 ? "no host (secrets.hmac only)" : pinned.join(", ")}`,
      )
    }

    const status = yield* sealed.status()

    return {
      set: value !== null,
      at: status.get(secret)?.at ?? null,
      about: declared?.for ?? null,
      declared: [...listed.keys()],
      hosts: pinned,
    }
  })

  /**
   * What the page that sets a secret shows of it (settings.ts secretPage), never its value: what the live openbelt.json says
   * it is for, the hosts a value set now would go to (`hosts` when the link names them, else the live config's; null when
   * neither says, so it can't be set yet), when and by whom it was set, and the secrets the app names that have no value.
   */
  const secretFacts = Effect.fn("AppDO.secretFacts")(function* (
    secret: string,
    hosts?: ReadonlyArray<string>,
  ) {
    const { versions } = deps.access()
    const config = settingsOf(yield* versions.config())
    const listed = declaredSecrets(config)
    const declared = listed.get(secret)
    const status = yield* sealed.status()

    return {
      about: declared?.for ?? null,
      hosts: hosts ?? (declared === undefined ? null : (declared.hosts ?? config.network ?? [])),
      set: status.get(secret) ?? null,
      unset: [...listed.keys()].filter((declaredName) => !status.has(declaredName)),
    }
  })

  const widenedSecrets = Effect.fn("AppDO.widenedSecrets")(function* (version: string) {
    const { versions } = deps.access()
    const config = settingsOf(yield* versions.config(version))
    const declared = declaredSecrets(config)
    const held = yield* sealed.values(declared.keys())
    const { origin } = workspaceOf()

    return [...held].flatMap(([secret, h]) => {
      const problem = widened(
        name(),
        secret,
        h,
        declared.get(secret)?.hosts ?? config.network ?? [],
        origin,
      )

      return problem === undefined ? [] : [problem]
    })
  })

  const unsetSecrets = Effect.fn("AppDO.unsetSecrets")(function* (version: string) {
    const { versions } = deps.access()
    const status = yield* sealed.status()

    return [...declaredSecrets(settingsOf(yield* versions.config(version))).keys()].filter(
      (secret) => !status.has(secret),
    )
  })

  const exposedFunctions = Effect.fn("AppDO.exposedFunctions")(function* (version: string) {
    const { versions } = deps.access()
    const config = settingsOf(yield* versions.config(version))
    const files = (yield* versions.get(version))?.files ?? new Map<string, never>()
    const listed = new Set(Object.keys(config.functions ?? {}).map(functionPath))
    const runBy = new Map<string, { by: string; as: "schedule" | "later" }>()

    for (const fn of Object.keys(config.schedules ?? {}))
      runBy.set(fn, { by: `openbelt.json "schedules"`, as: "schedule" })

    for (const fn of Object.keys(config.functions ?? {})) {
      const code = (yield* deps.functionCode(version, fn))?.code ?? ""

      for (const [target, how] of functionsRunIn(code))
        if (!runBy.has(target))
          runBy.set(target, { by: `${functionPath(fn)}'s ${how}`, as: "later" })
    }

    const open = [...runBy].filter(
      ([fn]) => lists(config, fn) && notCallable(config, name(), fn) === undefined,
    )

    if (open.length === 0) return []

    const paged = new Set<string>()

    for (const [path, entry] of files) {
      if (listed.has(path) || !/\.(?:html?|m?js)$/.test(path)) continue

      const bytes = yield* versions.body(entry.hash)

      if (bytes !== undefined)
        for (const fn of functionsCalledIn(new TextDecoder().decode(bytes))) paged.add(fn)
    }

    return open.flatMap(([fn, { by, as }]) =>
      paged.has(fn)
        ? []
        : [
            `${by} runs "${fn}" and no page calls it, but anyone signed in can call "${fn}" directly (a page's db.fn, call_function, its tool ${name()}__${fn}). Mark it "internal": true in openbelt.json ("functions": {"${fn}": {"description": "...", "internal": true}}) if only your code should; you can still test it then: call_function({ app: "${name()}", function: "${fn}", as: "${as}" }) runs it as ${by} would`,
          ],
    )
  })

  const aiMeta = Effect.fn("AppDO.aiMeta")(function* (env: string | undefined) {
    const { versions } = deps.access()
    const version = env === undefined ? versions.liveName() : yield* envVersion(env)

    if (version === undefined) return null
    const openbelt = yield* versions.config(version)
    const config = settingsOf(openbelt)

    return {
      enabled: aiEnabledOf(config),
      webSearch: aiWebSearchOf(config),
      functions: aiCallableTools(config, name()),
    }
  })

  return {
    fireJob,
    triggered,
    deliver,
    hookTest,
    callAs,
    hookSecret,
    setSecret,
    secretFacts,
    widenedSecrets,
    unsetSecrets,
    exposedFunctions,
    aiMeta,
  }
}
