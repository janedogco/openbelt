// async (input, { db, caller, via, env, app }) => result, run in a sandbox (QuickJS in
// WASM, runtime/sandbox.ts) by the app's own AppDO, next to its data. openbelt.json "functions" lists them,
// The sandbox has no network of its own and no secrets: what it can do goes
// run (its caller, its grants) is in the sandbox's code or env, which the sandbox loader caches per id and
import * as Runtime from "@openbelt/runtime"
import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import type { Json } from "@openbelt/model"
import { findInternalAppCapabilityByOp } from "./app-messaging.ts"
import { currentHarness } from "./functions-harness.ts"
import {
  type Answer,
  type Caller,
  decodeChecked,
  decodeHttpReturned,
  decodeJson,
  decodeOp,
  decodeReturned,
  FUNCTION_LIMITS,
  functionPath,
  type Grants,
  HOLD_UNREADABLE,
  type HttpRan,
  type HttpRequestInit,
  type HttpRunContext,
  loadProblem,
  type LogEntry,
  type Op,
  partyOf,
  PAST_LIMIT,
  type Ran,
  type Reply,
  type RunContext,
  type Runner,
  type Thrown,
  thrown,
  thrownOf,
} from "./functions-protocol.ts"

export {
  type Answer,
  type Caller,
  FUNCTION_LIMITS,
  functionPath,
  type Grants,
  HOLD_UNREADABLE,
  type HttpRan,
  type Op,
  type Ran,
  type Thrown,
  thrown,
}

/** A deploy's load check: it runs no person's input. */
const VETTING = "vetting"

const idOf = (bundle: Bundle) =>
  Effect.promise(() =>
    crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(bundle.hashes.map(([name, hash]) => `${name}:${hash}`).join(",")),
    ),
  ).pipe(Effect.map((digest) => new Uint8Array(digest).toHex()))

type Bundle = {
  readonly hashes: ReadonlyArray<readonly [name: string, hash: string]>
  readonly code: Effect.Effect<
    ReadonlyArray<readonly [name: string, code: string]>,
    never,
    Runtime.HoldingTurn
  >
}

const bundleOf = (
  functions: ReadonlyArray<{ readonly name: string; readonly hash: string; readonly code: string }>,
): Bundle => {
  const sorted = functions.toSorted((a, b) => (a.name < b.name ? -1 : 1))

  return {
    hashes: sorted.map((f) => [f.name, f.hash] as const),
    code: Effect.succeed(sorted.map((f) => [f.name, f.code] as const)),
  }
}

export const openFunctions = (
  loader: Runtime.SandboxLoader,
  owner: string,
  tenant: () => string,
) => {
  /**
   * The sandbox for a version's functions, kept warm while it's used: one per app and set of
   * function files, every function a module in it, so two apps with the same code never share
   * module state, a deploy that changes a function gets a new one, and however many of the app's
   * functions run at once they're runs in one sandbox (a VM, which is costly to start: one per file
   * was that many VMs).
   */
  const sandbox = (bundle: Bundle, env: string | null) => {
    const harness = currentHarness()

    return Effect.flatMap(idOf(bundle), (id) =>
      loader.get(`${owner}:${JSON.stringify(env)}:${id}:${harness.id}`, () =>
        Effect.map(bundle.code, (code) => ({
          mainModule: "harness.js",
          modules: Object.fromEntries([
            ["harness.js", harness.code],
            ...code.map(([name, text]) => [`fn/${name}.js`, text] as const),
          ]),
          // No network of its own: the harness's fetch goes through the host (capabilities.ts). A run that
          // outlasts its wall time, counted from its turn, is stopped: that is a run's limit.
          wallMs: FUNCTION_LIMITS.ms,
          // The workspace's own host process: its code never shares one with another workspace's (runtime/sandbox.ts).
          tenant: tenant(),
        })),
      ),
    )
  }

  const check = (bundle: Bundle, name: string) =>
    Effect.flatMap(bundle.code, (files) => {
      const text = files.find(([file]) => file === name)?.[1]
      const unparsed = text === undefined ? undefined : Runtime.syntaxProblem(text, `fn/${name}.js`)

      // The sandbox's engine doesn't say where in a file it stopped; the host's parser does.
      return unparsed === undefined
        ? Effect.flatMap(sandbox(bundle, null), (worker) =>
            worker.getEntrypoint<Runner>(VETTING).check(name),
          )
        : Effect.fail(new Error(unparsed))
    }).pipe(
      Effect.map((said) =>
        Option.getOrElse(
          Option.flatMap(decodeChecked(said), Option.fromNullishOr),
          () => undefined,
        ),
      ),
      Effect.catchCause((cause) => Effect.succeed(loadProblem(String(Cause.squash(cause))))),
      Runtime.holdingTimeout(Duration.seconds(10)),
      Effect.map((checked) =>
        Option.getOrElse(checked, () => "it took over 10s to load (a loop at its top level?)"),
      ),
    )

  const vet = Effect.fn("Functions.vet")(function* (
    functions: ReadonlyArray<{
      readonly name: string
      readonly hash: string
      readonly code: string
    }>,
  ) {
    const bundle = bundleOf(functions)

    const together = yield* Effect.forEach(functions, (f) =>
      Effect.map(check(bundle, f.name), (problem) => [f.name, problem] as const),
    )

    const first = together[0]?.[1]

    const whole =
      functions.length > 1 &&
      first !== undefined &&
      !first.startsWith("OpenBelt couldn't start it") &&
      together.every(([, problem]) => problem === first)

    const alone = whole
      ? yield* Effect.forEach(functions, (f) =>
          Effect.map(check(bundleOf([f]), f.name), (problem) => [f.name, problem] as const),
        )
      : []

    const found = alone.some(([, problem]) => problem !== undefined) ? alone : together

    return new Map(
      found.flatMap(([name, problem]) => (problem === undefined ? [] : [[name, problem] as const])),
    )
  })

  const run = Effect.fn("Functions.run")(function* (options: {
    readonly fn: string
    readonly bundle: Bundle
    readonly input: Json
    readonly context: RunContext
    readonly grants: Grants
    readonly answer: Answer
    /** Record which of the input's keys it reads: a function with no input schema learns its input from them (contracts.ts). */
    readonly watch: boolean
    /** A run another run ctx.call'd: it goes ahead of new runs for a turn (runtime/turns.ts). */
    readonly nested: boolean
  }) {
    const started = Date.now()
    let calls = 0
    let requests = 0
    let finished = false
    const promise = Effect.runPromiseWith(yield* Effect.context<Runtime.HoldingTurn>())

    const host = async (sent: Json): Promise<Reply> => {
      const decoded = decodeOp(sent)

      if (Result.isFailure(decoded)) return thrown(decoded.failure)

      const op = decoded.success

      if (finished) {
        return thrown(
          `this run has ended (it ran past ${FUNCTION_LIMITS.ms / 1000}s, or its caller went away), so its db calls are refused`,
        )
      }

      const internalBudget =
        op.op === "internalCapability"
          ? findInternalAppCapabilityByOp(op.opName)?.budget
          : undefined

      if (
        op.op === "fetch" ||
        op.op === "call" ||
        op.op === "pluginCapability" ||
        internalBudget === "requests"
      ) {
        requests += 1

        if (requests > FUNCTION_LIMITS.requests) {
          return thrown(
            `this run made ${FUNCTION_LIMITS.requests} fetches, connection calls and ctx.calls, the most one may: do fewer`,
          )
        }
      } else if (
        op.op !== "hmac" &&
        op.op !== "cachePut" &&
        op.op !== "cacheAbort" &&
        internalBudget !== "none"
      )
        calls += 1

      if (calls > FUNCTION_LIMITS.calls) {
        return thrown(
          `this run made ${FUNCTION_LIMITS.calls} db calls, the most one may: do fewer (list takes a limit up to 1000)`,
        )
      }

      return promise(
        options.answer(op).pipe(
          Effect.map((value): Reply => ({ ok: true, value })),
          Effect.catch((error) => Effect.succeed<Reply>(thrownOf(error))),
        ),
      )
    }

    const failed = (
      kind: "threw" | "timeout" | "load" | "limit" | "busy",
      error: string,
      logs: ReadonlyArray<LogEntry>,
    ): Extract<Ran, { ok: false }> => ({
      ok: false,
      error,
      kind,
      logs,
      calls,
      requests,
      ms: Date.now() - started,
      clock: false,
    })

    const worker = yield* sandbox(options.bundle, options.context.env)

    const outcome = yield* worker
      .getEntrypoint<Runner>(partyOf(options.context))
      .run(
        options.fn,
        host,
        options.input,
        options.context,
        options.grants,
        options.watch,
        options.nested ? Runtime.NESTED_RUN : null,
      )
      .pipe(
        Effect.map((returned) => ({
          returned: decodeReturned(returned),
          kind: "load" as const,
          problem: "",
        })),
        Effect.catchCause((cause) => {
          const text = String(Cause.squash(cause)).replace(/^Error: /, "")

          return Effect.succeed(
            Runtime.refusedTurn(text)
              ? { returned: Option.none(), kind: "busy" as const, problem: text }
              : Runtime.ranPastWall(text)
                ? { returned: Option.none(), kind: "timeout" as const, problem: PAST_LIMIT }
                : { returned: Option.none(), kind: "load" as const, problem: loadProblem(text) },
          )
        }),
        // The sandbox stops a run at its limit, counted from its turn (runtime/turns.ts: the wait in line isn't the run's); this
        // is the backstop over the wait, the run and a margin, should the sandbox not answer.
        Runtime.holdingTimeout(Duration.millis(Runtime.LINE_MS + FUNCTION_LIMITS.ms + 10_000)),
        Effect.ensuring(
          Effect.sync(() => {
            finished = true
          }),
        ),
      )

    if (Option.isNone(outcome)) return failed("timeout", PAST_LIMIT, [])

    const { returned, kind, problem } = outcome.value

    if (Option.isNone(returned)) return failed(kind, problem, [])

    const logs = returned.value.logs ?? []

    if (!returned.value.ok) {
      let result: Extract<Ran, { ok: false }> = {
        ...failed("threw", returned.value.error ?? "it threw", logs),
        clock: returned.value.clock ?? false,
      }

      if (returned.value.code !== undefined) result = { ...result, code: returned.value.code }

      if (returned.value.url !== undefined) result = { ...result, url: returned.value.url }

      if (returned.value.tool !== undefined) result = { ...result, tool: returned.value.tool }

      return result
    }

    const json = returned.value.json ?? "null"

    if (json.length > FUNCTION_LIMITS.resultBytes) {
      return failed(
        "limit",
        `its result is ${json.length} characters of JSON, over the limit of ${FUNCTION_LIMITS.resultBytes}: return less`,
        logs,
      )
    }

    const ran: Ran = {
      ok: true,
      result: Option.getOrElse(decodeJson(json), () => null),
      logs,
      calls,
      requests,
      ms: Date.now() - started,
      clock: returned.value.clock ?? false,
      read: returned.value.read,
    }

    return ran
  })

  const runHttp = Effect.fn("Functions.runHttp")(function* (options: {
    readonly fn: string
    readonly bundle: Bundle
    readonly request: HttpRequestInit
    readonly context: HttpRunContext
    readonly grants: Grants
    readonly answer: Answer
  }) {
    const started = Date.now()
    let calls = 0
    let requests = 0
    let finished = false
    const promise = Effect.runPromiseWith(yield* Effect.context<Runtime.HoldingTurn>())

    const host = async (sent: Json): Promise<Reply> => {
      const decoded = decodeOp(sent)

      if (Result.isFailure(decoded)) return thrown(decoded.failure)

      const op = decoded.success

      if (finished) {
        return thrown(
          `this run has ended (it ran past ${FUNCTION_LIMITS.ms / 1000}s, or its caller went away), so its db calls are refused`,
        )
      }

      const internalBudget =
        op.op === "internalCapability"
          ? findInternalAppCapabilityByOp(op.opName)?.budget
          : undefined

      if (
        op.op === "fetch" ||
        op.op === "call" ||
        op.op === "pluginCapability" ||
        internalBudget === "requests"
      ) {
        requests += 1

        if (requests > FUNCTION_LIMITS.requests) {
          return thrown(
            `this run made ${FUNCTION_LIMITS.requests} fetches, connection calls and ctx.calls, the most one may: do fewer`,
          )
        }
      } else if (op.op !== "hmac" && internalBudget !== "none") calls += 1

      if (calls > FUNCTION_LIMITS.calls) {
        return thrown(
          `this run made ${FUNCTION_LIMITS.calls} db calls, the most one may: do fewer (list takes a limit up to 1000)`,
        )
      }

      return promise(
        options.answer(op).pipe(
          Effect.map((value): Reply => ({ ok: true, value })),
          Effect.catch((error) => Effect.succeed<Reply>(thrownOf(error))),
        ),
      )
    }

    const failed = (
      kind: "threw" | "timeout" | "load" | "limit" | "busy",
      error: string,
      logs: ReadonlyArray<LogEntry>,
    ): Extract<HttpRan, { ok: false }> => ({
      ok: false,
      error,
      kind,
      logs,
      calls,
      requests,
      ms: Date.now() - started,
      clock: false,
    })

    const worker = yield* sandbox(options.bundle, options.context.env)

    const outcome = yield* worker
      .getEntrypoint<Runner>(partyOf(options.context))
      .runHttp(options.fn, host, options.request, options.context, options.grants, null)
      .pipe(
        Effect.map((returned) => ({
          returned: decodeHttpReturned(returned),
          kind: "load" as const,
          problem: "",
        })),
        Effect.catchCause((cause) => {
          const text = String(Cause.squash(cause)).replace(/^Error: /, "")

          return Effect.succeed(
            Runtime.refusedTurn(text)
              ? { returned: Option.none(), kind: "busy" as const, problem: text }
              : Runtime.ranPastWall(text)
                ? { returned: Option.none(), kind: "timeout" as const, problem: PAST_LIMIT }
                : { returned: Option.none(), kind: "load" as const, problem: loadProblem(text) },
          )
        }),
        Runtime.holdingTimeout(Duration.millis(Runtime.LINE_MS + FUNCTION_LIMITS.ms + 10_000)),
        Effect.ensuring(
          Effect.sync(() => {
            finished = true
          }),
        ),
      )

    if (Option.isNone(outcome)) return failed("timeout", PAST_LIMIT, [])

    const { returned, kind, problem } = outcome.value

    if (Option.isNone(returned)) return failed(kind, problem, [])

    const logs = returned.value.logs ?? []

    if (!returned.value.ok) {
      let result: Extract<HttpRan, { ok: false }> = {
        ...failed("threw", returned.value.error ?? "it threw", logs),
        clock: returned.value.clock ?? false,
      }

      if (returned.value.code !== undefined) result = { ...result, code: returned.value.code }

      if (returned.value.url !== undefined) result = { ...result, url: returned.value.url }

      if (returned.value.tool !== undefined) result = { ...result, tool: returned.value.tool }

      return result
    }

    const ran: HttpRan = {
      ok: true,
      response: {
        status: returned.value.status ?? 200,
        headers: returned.value.headers ?? [],
        encoding: returned.value.encoding ?? "empty",
        body: returned.value.body ?? "",
      },
      logs,
      calls,
      requests,
      ms: Date.now() - started,
      clock: returned.value.clock ?? false,
    }

    return ran
  })

  return { vet, run, runHttp }
}
