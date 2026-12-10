import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { secretValueProblem, widened } from "./capabilities.ts"
import type { Committed } from "./data.ts"
import { type Caller, FUNCTION_LIMITS, HOLD_UNREADABLE } from "./functions.ts"
import {
  CALLBACK_ONLY,
  type CallbackParams,
  callbackUrlValid,
  checkOf,
  decodeStripeEvent,
  deliveryProblem,
  headerOf,
  linkEventKey,
  noSecretProblem,
  shownHeaders,
  signedAs,
  testLink,
} from "./hooks.ts"
import {
  type AppConfig,
  bookedAuthority,
  type ErrorCode,
  type FunctionContract,
  isOwnerSchedule,
  type Json,
  type Missing,
  newTrace,
  Refused,
  type RunAuthority,
  secretsOf as declaredSecrets,
  type Webhook,
} from "@openbelt/model"
import { bumpEpoch, verifyOwnerScheduleLater } from "./owner-schedules.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import type { Tree } from "./trees.ts"
import { settingsOf } from "./versions.ts"
import type { AppBase, AppDataAccess, AppSchedules } from "./context.ts"
import {
  type ByHand,
  decodeDataInput,
  decodeInput,
  decodeJob,
  type Delivered,
  type LaterBackoff,
  laterBackoffMs,
  laterBooking,
  matches,
  MAX_CHAIN,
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
  const { state, sql, name, workspaceOf, log, trees, envVersion, sealed, hookSecrets } = base
  const secretsKey = base.config.secretsKey

  /** What a callback link to `fn` is signed for: this app's webhook in this workspace and environment (ctx.webhooks.url). */
  const linkScope = (env: string | undefined, fn: string) =>
    `${workspaceOf().workspace ?? ""}/${state.id.toString()}/${env ?? ""}/${fn}`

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

    let parentTrace: string | null = kind === "data" ? (due.value.trace ?? null) : null

    if (kind === "later") {
      const [stillBooked] = yield* (yield* sql.exec<{ booking: string; trace: string }>(
        "SELECT booking, trace FROM laters WHERE booking = ?",
        booking,
      )).toArray()

      if (stillBooked === undefined) {
        if (booker !== undefined) yield* trees.settled(booker, id)

        return
      }

      parentTrace = stillBooked.trace
    }

    if (env !== undefined && (yield* envVersion(env)) === undefined) {
      if (kind === "later") yield* sql.exec("DELETE FROM laters WHERE booking = ?", booking)

      if (booker !== undefined) yield* trees.settled(booker, id)

      return
    }

    let resolvedOrigin =
      due.value.origin === undefined ? undefined : bookedAuthority(due.value.origin)

    if (kind === "later" && due.value.origin?.kind === "owner_schedule") {
      if (!platformPlugins.ownerSchedules().enabled) {
        yield* sql.exec("DELETE FROM laters WHERE booking = ?", booking)

        if (booker !== undefined) yield* trees.settled(booker, id)

        yield* log(
          "warn",
          trace,
          `owner-schedule later ${fn} dropped: owner-authorized schedules are disabled on this server`,
        )

        return
      }

      const checked = yield* verifyOwnerScheduleLater({
        appId: state.id.toString(),
        env,
        workspace: workspaceOf().workspace,
        versions,
        kv: state.storage.kv,
        origin: due.value.origin,
      })

      if (!checked.ok) {
        yield* sql.exec("DELETE FROM laters WHERE booking = ?", booking)

        if (booker !== undefined) yield* trees.settled(booker, id)

        yield* log("warn", trace, `owner-schedule later ${fn} dropped: ${checked.reason}`)

        return
      }

      resolvedOrigin = due.value.origin
    }

    const run = (tree: Tree | undefined) =>
      deps.execute({
        env,
        fn,
        input,
        caller: null,
        via: kind,
        origin: resolvedOrigin,
        trace,
        key: `${kind}:${due.value.booking ?? key}`,
        enqueuedBy,
        parentTrace,
        chain,
        tree,
        laterBooking: kind === "later" ? booking : undefined,
        aiDbOnly: due.value.aiDbOnly === true,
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
    aiDbOnly?: boolean,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fnUntraced(function* (
    env: string | undefined,
    changes: ReadonlyArray<Committed>,
    trace: string,
    chain: ReadonlyArray<string>,
    origin: RunAuthority,
    tree: Tree | undefined,
    aiDbOnly?: boolean,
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
              aiDbOnly: aiDbOnly === true,
              trace,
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

  /** What a webhook's deliveries are signed with: the app secret its "secret" names (its sender made it), or the one webhook_secret made. */
  const secretOf = Effect.fnUntraced(function* (
    hook: Webhook | undefined,
    fn: string,
    env: string | undefined,
  ) {
    if (hook?.secret === undefined) return (yield* hookSecrets.get(fn, env))?.secret

    return (yield* sealed.values([hook.secret])).get(hook.secret)?.value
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
    const kept = yield* secretOf(hook, fn, env)

    const problem =
      callback !== undefined
        ? callbackUrlValid(secretsKey, linkScope(env, fn), callback)
          ? undefined
          : "this webhook callback link is wrong or has expired: the app makes a new one (ctx.webhooks.url)"
        : check.kind === "none"
          ? undefined
          : check.kind === "callback"
            ? CALLBACK_ONLY
            : kept === undefined
              ? noSecretProblem(hook, here)
              : yield* Effect.promise(() => deliveryProblem(check, kept, bytes, header, token))

    if (problem !== undefined) {
      const count = hookSecrets.refused(fn, env, problem, trace)

      yield* log(
        "warn",
        trace,
        `webhook ${fn}${env === undefined ? "" : ` in preview ${env}`} refused a delivery before running it (${count} refused so far; app_info's webhooks counts them): ${problem}`,
      )

      const answer: Delivered = {
        status: 401,
        body: { error: problem, code: "unauthorized", trace },
        run: null,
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

    const decodedBody = Option.getOrElse(decodeInput(raw), () => raw)

    // Stripe sends no delivery id header: the event's id is what each redelivery repeats (its body may differ).
    const event =
      check.kind === "stripe" && hook.key === undefined && callback === undefined
        ? Option.getOrUndefined(decodeStripeEvent(decodedBody))?.id
        : undefined

    const key = event ?? (sent === "" ? undefined : sent)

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
        key: callback === undefined ? key : yield* linkEventKey(key, bytes),
        keyedOn: event === undefined ? bytes : new TextEncoder().encode(event),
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
    key?: string,
  ) {
    const { versions } = deps.access()
    const version = env === undefined ? undefined : yield* envVersion(env)
    const hooks = settingsOf(yield* versions.config(version)).webhooks ?? {}
    const hook = Object.hasOwn(hooks, fn) ? hooks[fn] : undefined
    const bytes = new Uint8Array(new TextEncoder().encode(JSON.stringify(body)))
    const secret = yield* secretOf(hook, fn, env)

    const callback = testLink(hook, secretsKey, linkScope(env, fn), key, how)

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
      callback,
      trace,
    })

    return {
      ...got,
      sent: Object.keys(headers),
      secretSet: secret !== undefined,
      named: hook?.secret ?? null,
    }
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
      readonly readonly?: boolean | undefined
    },
  ) {
    const { versions, dataOf } = deps.access()
    const schedules = deps.schedules()
    const by = options.as

    if (by === undefined)
      return yield* deps.execute({
        env,
        fn,
        input,
        caller,
        via: "agent",
        trace,
        key: options.key,
        readonly: options.readonly,
      })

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

      if (env === undefined && !isOwnerSchedule(config.schedules?.[fn])) {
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

    if (check.kind === "none" || check.kind === "callback")
      return {
        verify: hook.verify,
        header: null,
        prefix: null,
        secret: null,
        at: null,
        named: null,
      }

    const prefix = check.kind === "hmac" ? check.prefix : null

    if (hook.secret !== undefined)
      return {
        verify: hook.verify,
        header: headerOf(check),
        prefix,
        secret: null,
        at: (yield* sealed.status()).get(hook.secret)?.at ?? null,
        named: hook.secret,
      }

    const had = yield* hookSecrets.get(fn, env)

    if (had !== undefined && !rotate)
      return {
        verify: hook.verify,
        header: headerOf(check),
        prefix,
        secret: null,
        at: had.at,
        named: null,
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
      named: null,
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

    bumpEpoch(state.storage.kv)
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
  }
}
