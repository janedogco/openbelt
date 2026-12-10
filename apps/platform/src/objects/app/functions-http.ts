import * as Runtime from "@openbelt/runtime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import type * as Semaphore from "effect/Semaphore"
import { forget, scrub } from "./capabilities.ts"
import { FUNCTION_LIMITS, type HttpRan } from "./functions.ts"
import {
  allowedMethodsOf,
  applySecurityBoundary,
  isAllowedMethod,
  type RouteSecurityResult,
} from "./http-routes.ts"
import { ANONYMOUS, authorityOf, type ErrorCode, type Writer } from "@openbelt/model"
import { grantedNow } from "../../lib/public.ts"
import { hashOf, newRunId } from "./runs.ts"
import type { Tree } from "./trees.ts"
import { settingsOf } from "./versions.ts"
import type { createAttemptRunner } from "./attempt.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import {
  type HttpOutcome,
  type HttpRunSpec,
  MAX_ATTEMPTS,
  NONE_UNSEEN,
  type RerunGate,
  RETRY_AFTER_S,
  type Seat,
} from "./shared.ts"
import type { FunctionsCatalog } from "./functions-catalog.ts"
import type { FunctionsLaters } from "./functions-laters.ts"

export const openFunctionsHttp = (
  base: AppBase,
  deps: {
    readonly access: () => AppDataAccess
    readonly catalog: Pick<
      FunctionsCatalog,
      "functionsOf" | "bundleOfVersion" | "functionCode" | "resolveGrants"
    >
    readonly laters: Pick<FunctionsLaters, "laterTaken" | "bookLaters">
    readonly attemptOf: ReturnType<typeof createAttemptRunner>
    readonly storageFull: (
      trace: string,
    ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn>
    readonly retries: Semaphore.Semaphore
    readonly reruns: RerunGate
  },
) => {
  const {
    name,
    log,
    runs,
    appCache,
    appUsage,
    activityReport,
    trees,
    envVersion,
    functions,
    nonces,
    previewLive,
  } = base

  const { functionsOf, bundleOfVersion, functionCode, resolveGrants } = deps.catalog
  const { laterTaken, bookLaters } = deps.laters
  const { attemptOf, storageFull, retries, reruns } = deps

  const runHttpIn = Effect.fn("AppDO.executeHttp")(function* (
    spec: HttpRunSpec,
    tree: Tree,
    nonce: string,
  ): Effect.fn.Return<HttpOutcome, never, Runtime.HoldingTurn> {
    const { versions, dataOf } = deps.access()
    const { env, fn, caller, trace } = spec
    const via = "http"

    yield* Effect.annotateCurrentSpan({ "openbelt.function": fn, "openbelt.via": via })

    const version = env === undefined ? versions.liveName() : yield* envVersion(env)
    const openbelt = version === undefined ? undefined : yield* versions.config(version)

    if (openbelt?.kind === "unreadable") {
      yield* log("error", trace, `http route ${fn} refused: ${openbelt.problem}`)

      return { ok: false, status: 404, code: "missing", error: openbelt.problem, run: null }
    }

    const found = version === undefined ? undefined : yield* functionCode(version, fn)
    const where = env === undefined ? "" : ` in preview ${env}`

    if (version === undefined || found === undefined) {
      const listed = (yield* functionsOf(version)).map((f) => f.name)

      return {
        ok: false,
        status: 404,
        code: "missing",
        error: `"${name()}" has no function "${fn}"${where}: its openbelt.json "functions" lists ${listed.length === 0 ? "none" : listed.join(", ")}. A function is functions/<name>.js with a line in openbelt.json "functions" (docs({ page: "functions" }))`,
        run: null,
      }
    }

    const { contract, config } = found

    if (contract.http === undefined) {
      return {
        ok: false,
        status: 404,
        code: "missing",
        error: `"${fn}" is not an HTTP route: add "http": true to its entry in openbelt.json "functions" to serve it at /_http/${fn}`,
        run: null,
      }
    }

    if (!isAllowedMethod(contract.http, spec.method)) {
      const allow = allowedMethodsOf(contract.http).join(", ")

      return {
        ok: false,
        status: 405,
        code: "method",
        error: `"${fn}" does not accept ${spec.method} (allowed: ${allow})`,
        allow,
        run: null,
      }
    }

    const carried = authorityOf({ caller, via, origin: spec.originAuthority })

    const authority =
      carried.kind === "public"
        ? grantedNow(carried, settingsOf(yield* versions.config()).public)
        : carried

    const writer: Writer =
      caller !== null ? { author: caller.email, name: caller.name, agent: caller.agent } : ANONYMOUS

    const { values, problems, unsigned, grants } = yield* resolveGrants(config, authority, nonce)

    const cleanSecretText = (text: string) => {
      const withoutNonce = forget(text, nonces)

      return values.size === 0 ? withoutNonce : scrub(withoutNonce, values)
    }

    const scrubHttpRan = (ran: HttpRan): HttpRan => {
      const logs = ran.logs.map((l) => ({ ...l, text: cleanSecretText(l.text) }))

      return ran.ok ? { ...ran, logs } : { ...ran, logs, error: cleanSecretText(ran.error) }
    }

    const sendsForReal = env === undefined ? false : yield* previewLive(env)

    const inputText = JSON.stringify({
      method: spec.method,
      path: spec.subpath === "" ? "/" : spec.subpath,
      query: new URL(spec.url).search,
    })

    const inputHash = yield* hashOf(inputText)
    const id = newRunId()
    const started = Date.now()
    const data = yield* dataOf(env)
    const bundle = yield* bundleOfVersion(version)
    let turn = false

    type HttpAttempt = {
      readonly ran: HttpRan
      readonly guarded: RouteSecurityResult | undefined
      readonly buffer: ReturnType<typeof attemptOf>
      readonly stale: string | undefined
      readonly writes: number
      readonly failedKind: string | undefined
    }

    const attempt = Effect.fnUntraced(function* (
      n: number,
      seat?: Seat,
    ): Effect.fn.Return<HttpAttempt, never, Runtime.HoldingTurn> {
      const attemptId = `${id}:${n}`

      const buffer = attemptOf(env, version, writer, {
        attemptId,
        fn,
        input: null,
        kind: "function",
        caller,
        via,
        authority,
        trace,
        config,
        values,
        problems,
        unsigned,
        nonce,
        depth: 0,
        tree,
        chain: [],
        sendsForReal,
        readonly: spec.readonly === true,
        unseen: NONE_UNSEEN,
        turn,
        seat,
        committed: () => {},
      })

      const raw = yield* functions
        .runHttp({
          fn,
          bundle,
          request: {
            url: spec.url,
            method: spec.method,
            headers: spec.headers,
            bodyBase64: spec.bodyBase64,
          },
          context: {
            caller:
              caller === null
                ? null
                : {
                    email: caller.email,
                    name: caller.name,
                    groups: caller.groups,
                    agent: caller.agent,
                  },
            via,
            env: env ?? null,
            app: name(),
            kind: "function",
            run: { id, attempt: n, key: null },
            schedule: null,
            path: spec.subpath,
            audience: spec.audience,
          },
          grants,
          answer: buffer.answer,
        })
        .pipe(Effect.ensuring(appCache.releaseAttempt(attemptId)))

      yield* buffer.settle()

      const shown = scrubHttpRan(raw)
      const overwrote = buffer.overwrote()

      if (overwrote !== undefined)
        return {
          ran: {
            ok: false,
            kind: "threw",
            error: `${overwrote}. Nothing this run wrote was kept`,
            logs: shown.logs,
            calls: shown.calls,
            requests: shown.requests,
            ms: shown.ms,
            clock: shown.clock,
          },
          guarded: undefined,
          buffer,
          stale: undefined,
          writes: 0,
          failedKind: "conflict",
        }

      const failedKind = !shown.ok && buffer.blocked() ? "check_readonly" : undefined

      const readsMoved = data
        .commitRun({
          reads: buffer.checked(),
          writes: [],
          by: writer,
          trace,
          chain: [],
          origin: authority,
          tree,
          inside: () => Effect.void,
        })
        .pipe(
          Effect.orDie,
          Effect.map((checked) => ("stale" in checked ? checked.stale : undefined)),
        )

      if (!shown.ok)
        return {
          ran: shown,
          guarded: undefined,
          buffer,
          stale:
            shown.kind === "threw" &&
            failedKind === undefined &&
            n < MAX_ATTEMPTS &&
            buffer.effects.length === 0
              ? yield* readsMoved
              : undefined,
          writes: 0,
          failedKind,
        }

      const guarded = applySecurityBoundary({
        audience: spec.audience,
        origin: spec.origin,
        method: spec.method,
        trace,
        runId: id,
        nonce,
        nonces,
        secretValues: values,
        rawStatus: shown.response.status,
        rawHeaders: shown.response.headers,
        rawEncoding: shown.response.encoding,
        rawBody: shown.response.body,
      })

      if (!guarded.ok)
        return {
          ran: {
            ok: false,
            kind: "threw",
            error: guarded.error,
            logs: shown.logs,
            calls: shown.calls,
            requests: shown.requests,
            ms: shown.ms,
            clock: shown.clock,
          },
          guarded,
          buffer,
          stale: undefined,
          writes: 0,
          failedKind: guarded.code,
        }

      const writes = buffer.writes()

      if (writes.length === 0 && buffer.laters.length === 0 && buffer.cancels.size === 0)
        return { ran: shown, guarded, buffer, stale: undefined, writes: 0, failedKind: undefined }

      const full = writes.some((w) => w.data !== null) ? yield* storageFull(trace) : undefined

      if (full !== undefined)
        return {
          ran: {
            ok: false,
            kind: "threw",
            error: full,
            logs: shown.logs,
            calls: shown.calls,
            requests: shown.requests,
            ms: shown.ms,
            clock: shown.clock,
          },
          guarded: undefined,
          buffer,
          stale: undefined,
          writes: 0,
          failedKind: "storage_full",
        }

      const committing = yield* Effect.result(
        data.commitRun({
          reads: buffer.checked(),
          writes,
          by: writer,
          trace,
          chain: [],
          origin: authority,
          tree,
          check: () => laterTaken(env, buffer.laters, buffer.cancels, undefined),
          inside: () =>
            bookLaters(buffer.laters, buffer.cancels, version, trace, env, [], authority),
        }),
      )

      if (Result.isFailure(committing))
        return {
          ran: {
            ok: false,
            kind: "threw",
            error: committing.failure.message,
            logs: shown.logs,
            calls: shown.calls,
            requests: shown.requests,
            ms: shown.ms,
            clock: shown.clock,
          },
          guarded: undefined,
          buffer,
          stale: undefined,
          writes: 0,
          failedKind: undefined,
        }

      const committed = committing.success

      return {
        ran: shown,
        guarded,
        buffer,
        stale: "stale" in committed ? committed.stale : undefined,
        writes: writes.length,
        failedKind: undefined,
      }
    })

    const again = Effect.fnUntraced(function* (n: number, why: string) {
      tree.reruns += 1

      yield* log(
        "info",
        trace,
        `http route ${fn}${where} run ${id}: ${why}, so nothing was written and it runs again on the new data (attempt ${n})`,
      )

      return yield* attempt(n)
    })

    let n = 1
    let last = yield* reruns.first((seat) => attempt(1, seat))

    const rerunnable = (one: HttpAttempt) =>
      one.stale !== undefined && one.buffer.effects.length === 0 && n < MAX_ATTEMPTS

    const rerun = Effect.gen(function* () {
      let current = last

      while (rerunnable(current)) {
        n += 1
        current = yield* again(n, current.stale ?? "")
      }

      return current
    })

    if (rerunnable(last)) {
      const taken = yield* Runtime.idle(
        retries.take(1).pipe(Runtime.holdingTimeout(Duration.millis(FUNCTION_LIMITS.ms))),
      )

      if (Option.isSome(taken)) turn = true

      last = yield* (Option.isSome(taken) ? reruns.alone(rerun) : rerun).pipe(
        Effect.ensuring(Option.isSome(taken) ? retries.release(1) : Effect.void),
      )
    }

    const { ran, guarded, buffer } = last
    const ms = Date.now() - started

    for (const line of ran.logs) yield* log(line.level, trace, `function ${fn}: ${line.text}`)

    const who = `for ${caller?.email ?? "nobody signed in"} via ${via}`
    const tries = n > 1 ? ` after ${n} attempts` : ""

    const succeeded = last.stale === undefined && ran.ok && guarded?.ok === true

    const errorKind =
      last.stale !== undefined ? "conflict" : (last.failedKind ?? (ran.ok ? "invalid" : ran.kind))

    const errorMessage =
      last.stale !== undefined && buffer.effects.length > 0
        ? `what it read changed before it could commit (${last.stale}), and this run had already done something outside OpenBelt (${buffer.effects.join(", ")}), so it wasn't run again and none of its writes were committed`
        : last.stale !== undefined
          ? `what it read kept changing while it ran (${last.stale}), ${MAX_ATTEMPTS} times, so nothing was written`
          : ran.ok
            ? ""
            : ran.error

    yield* log(
      succeeded ? "info" : "error",
      trace,
      succeeded
        ? `http route ${fn}${where} ran in ${ms}ms ${who}${tries}, ${ran.calls} db calls, ${ran.requests} ${ran.requests === 1 ? "request" : "requests"}, ${last.writes} documents written, ${guarded.status} (${guarded.bytes} bytes; run ${id})`
        : `http route ${fn}${where} failed after ${ms}ms ${who}${tries}: ${errorMessage} (${errorKind}; run ${id})`,
    )

    yield* Runtime.recordRun(succeeded ? "ok" : "error", via, ms)

    if (env === undefined) yield* appUsage.ran(succeeded)

    yield* activityReport.record({
      id,
      at: new Date(started).toISOString(),
      trace,
      app: name(),
      fn,
      trigger: via,
      person: caller?.email ?? "",
      env: env ?? "",
      outcome: succeeded ? "ok" : "error",
      ms,
      reads: buffer.reads(),
      writes: succeeded ? last.writes : 0,
      error: succeeded ? "" : errorMessage.slice(0, 300),
    })

    yield* runs.record({
      id,
      fn,
      trigger: via,
      caller: caller?.email ?? null,
      manual: null,
      version,
      enqueuedBy: null,
      env: env ?? null,
      started,
      ms,
      attempts: n,
      reads: buffer.reads(),
      writes: succeeded ? last.writes : 0,
      outcome: succeeded ? "ok" : "error",
      error: succeeded ? null : { kind: errorKind, message: errorMessage },
      key: null,
      replayed: false,
      input: inputText,
      inputHash,
      result: succeeded
        ? JSON.stringify({
            status: guarded.status,
            contentType: guarded.contentType,
            bytes: guarded.bytes,
          })
        : null,
      logs: ran.logs.map((l) => `${l.level}: ${l.text}`),
      trace,
      parentTrace: null,
    })

    if (succeeded) {
      return {
        ok: true,
        response: guarded.response,
        status: guarded.status,
        contentType: guarded.contentType,
        bytes: guarded.bytes,
        run: id,
      }
    }

    if (guarded !== undefined && !guarded.ok) {
      return {
        ok: false,
        status: guarded.status,
        code: guarded.code,
        error: guarded.error,
        run: id,
      }
    }

    if (errorKind === "check_readonly") {
      return {
        ok: false,
        status: 423,
        code: "check_readonly",
        error: errorMessage,
        run: id,
      }
    }

    if (errorKind === "storage_full") {
      return {
        ok: false,
        status: 507,
        code: "storage_full",
        error: errorMessage,
        run: id,
      }
    }

    if (errorKind === "busy") {
      return {
        ok: false,
        status: 503,
        code: "busy",
        error: errorMessage,
        run: id,
        retryAfter: RETRY_AFTER_S,
      }
    }

    if (!ran.ok && (ran.code === "needs_token" || ran.code === "needs_consent")) {
      const code: ErrorCode = ran.code

      return {
        ok: false,
        status: 401,
        code,
        error: errorMessage,
        run: id,
        url: ran.url,
        tool: ran.tool,
      }
    }

    return {
      ok: false,
      status: 500,
      code: "function_failed",
      error: `function ${fn} failed: ${errorMessage}`,
      run: id,
    }
  })

  const executeHttp = (spec: HttpRunSpec): Effect.Effect<HttpOutcome, never, Runtime.HoldingTurn> =>
    Effect.acquireUseRelease(
      Effect.sync(() => nonces.issue()),
      (nonce) =>
        Effect.acquireUseRelease(
          Effect.sync(() => trees.start(spec.fn)),
          (tree) => runHttpIn(spec, tree, nonce),
          (tree) => trees.release(tree),
        ),
      (nonce) => Effect.sync(() => nonces.end(nonce)),
    )

  return { executeHttp }
}
