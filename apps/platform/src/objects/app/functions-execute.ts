import * as Runtime from "@openbelt/runtime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import type * as Semaphore from "effect/Semaphore"
import { forget, forgetJson, scrub, scrubJson } from "./capabilities.ts"
import { misfit, normalizeInput, unreadOf } from "@openbelt/model/contracts"
import { FUNCTION_LIMITS, type Ran } from "./functions.ts"
import {
  ANONYMOUS,
  authorityOf,
  bookedAuthority,
  laterAuthority,
  Missing,
  type Writer,
} from "@openbelt/model"
import { grantedNow } from "../../lib/public.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { hashOf, newRunId } from "./runs.ts"
import type { Tree } from "./trees.ts"
import { settingsOf } from "./versions.ts"
import type { createAttemptRunner } from "./attempt.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import {
  CHECKED_VIA,
  decodeInput,
  keyScope,
  MAX_ATTEMPTS,
  NO_READS,
  NONE_UNSEEN,
  notCallable,
  type Outcome,
  type RerunGate,
  type RunSpec,
  type Seat,
  TRIGGER_WRITERS,
} from "./shared.ts"
import type { FunctionsCatalog } from "./functions-catalog.ts"
import type { FunctionsLaters } from "./functions-laters.ts"

export const openFunctionsExecute = (
  base: AppBase,
  deps: {
    readonly access: () => AppDataAccess
    readonly catalog: Pick<
      FunctionsCatalog,
      "functionsOf" | "bundleOfVersion" | "functionCode" | "resolveGrants"
    >
    readonly laters: Pick<FunctionsLaters, "laterTaken" | "bookLaters">
    readonly attemptOf: () => ReturnType<typeof createAttemptRunner>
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
    observed,
  } = base

  const { functionsOf, bundleOfVersion, functionCode, resolveGrants } = deps.catalog
  const { laterTaken, bookLaters } = deps.laters
  const { storageFull, retries, reruns } = deps

  const inFlight = new Map<string, Deferred.Deferred<Outcome | undefined>>()

  const execute: (spec: RunSpec) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn> = (spec) =>
    Effect.acquireUseRelease(
      Effect.sync(() => nonces.issue()),
      (nonce) =>
        spec.tree !== undefined
          ? runIn(spec, spec.tree, nonce)
          : Effect.acquireUseRelease(
              Effect.sync(() => trees.start(spec.fn)),
              (tree) => runIn(spec, tree, nonce),
              (tree) => trees.release(tree),
            ),
      (nonce) => Effect.sync(() => nonces.end(nonce)),
    )

  const runIn: (
    spec: RunSpec,
    tree: Tree,
    nonce: string,
  ) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn> = Effect.fn("AppDO.execute")(function* (
    spec: RunSpec,
    tree: Tree,
    nonce: string,
  ) {
    const { versions, dataOf } = deps.access()
    const attemptOf = deps.attemptOf()
    const { env, fn, input: givenInput, caller, via, trace } = spec

    yield* Effect.annotateCurrentSpan({ "openbelt.function": fn, "openbelt.via": via })

    const version = env === undefined ? versions.liveName() : yield* envVersion(env)
    const openbelt = version === undefined ? undefined : yield* versions.config(version)

    if (openbelt?.kind === "unreadable") {
      yield* log("error", trace, `${via} run of ${fn} refused: ${openbelt.problem}`)

      return yield* new Missing({ message: openbelt.problem })
    }

    const found = version === undefined ? undefined : yield* functionCode(version, fn)
    const where = env === undefined ? "" : ` in preview ${env}`

    if (version === undefined || found === undefined) {
      const listed = (yield* functionsOf(version)).map((f) => f.name)

      return yield* new Missing({
        message: `"${name()}" has no function "${fn}"${where}: its openbelt.json "functions" lists ${listed.length === 0 ? "none" : listed.join(", ")}. A function is functions/<name>.js with a line in openbelt.json "functions" (docs({ page: "functions" }))`,
      })
    }

    const carried = authorityOf(spec)

    const authority =
      carried.kind === "public"
        ? grantedNow(carried, settingsOf(yield* versions.config()).public)
        : carried

    const writer: Writer =
      caller !== null
        ? { author: caller.email, name: caller.name, agent: caller.agent }
        : TRIGGER_WRITERS.has(via)
          ? { author: via, name: via }
          : ANONYMOUS

    const { contract, config } = found

    const input =
      contract.input !== undefined && CHECKED_VIA(via)
        ? normalizeInput(contract.input, givenInput)
        : givenInput

    const kind = contract.kind
    const depth = spec.depth ?? 0
    const known = spec.chain ?? []

    const chain =
      Object.hasOwn(config.triggers ?? {}, fn) && !known.includes(fn) ? [...known, fn] : known

    const { values, problems, unsigned, grants } = yield* resolveGrants(config, authority, nonce)

    const hideSecrets = (ran: Ran): Ran => {
      if (values.size === 0) return ran

      const logs = ran.logs.map((l) => ({
        ...l,
        text: scrub(forget(l.text, nonces), values),
      }))

      return ran.ok
        ? { ...ran, logs, result: scrubJson(forgetJson(ran.result, nonces), values) }
        : { ...ran, logs, error: scrub(forget(ran.error, nonces), values) }
    }

    const sendsForReal = env === undefined ? false : yield* previewLive(env)

    const inputText = JSON.stringify(input)
    const inputHash = yield* hashOf(inputText)
    const keyHash = spec.keyedOn === undefined ? inputHash : yield* hashOf(spec.keyedOn)
    const key = spec.key ?? null
    const scope = keyScope(fn, env, caller, via, spec.manual)
    const id = newRunId()
    const started = Date.now()

    const record = (outcome: Outcome, extra: { readonly replayed: boolean }) =>
      Effect.andThen(
        extra.replayed
          ? Effect.void
          : Effect.andThen(
              Effect.andThen(
                Runtime.recordRun(outcome.ok ? "ok" : "error", via, outcome.ms),
                env === undefined ? appUsage.ran(outcome.ok) : Effect.void,
              ),
              activityReport.record({
                id: outcome.run,
                at: new Date(started).toISOString(),
                trace,
                app: name(),
                fn,
                trigger: via,
                person: caller?.email ?? "",
                env: env ?? "",
                outcome: outcome.ok ? "ok" : "error",
                ms: outcome.ms,
                reads: outcome.reads,
                writes: outcome.ok ? outcome.writes : 0,
                error: outcome.ok ? "" : outcome.error.slice(0, 300),
              }),
            ),
        runs.record({
          id: outcome.run,
          fn,
          trigger: via,
          caller: caller?.email ?? null,
          manual: spec.manual ?? null,
          version,
          enqueuedBy: spec.enqueuedBy ?? null,
          env: env ?? null,
          started,
          ms: outcome.ms,
          attempts: outcome.attempts,
          reads: outcome.reads,
          writes: outcome.ok ? outcome.writes : 0,
          outcome: outcome.ok ? "ok" : "error",
          error: outcome.ok ? null : { kind: outcome.kind, message: outcome.error },
          key,
          replayed: extra.replayed,
          input: inputText,
          inputHash,
          result: outcome.ok ? JSON.stringify(outcome.result) : null,
          logs: outcome.logs.map((l) => `${l.level}: ${l.text}`),
          trace,
          parentTrace: spec.parentTrace ?? null,
        }),
      )

    const replay = Effect.fnUntraced(function* (earlier: {
      readonly run: string
      readonly input_hash: string
      readonly result: string
    }) {
      const outcome: Outcome =
        earlier.input_hash !== keyHash
          ? {
              ok: false,
              kind: "input",
              error: `the key "${key}" was used for an earlier run of ${fn} with a different input: a key names one operation, so use a new key for a new one`,
              logs: [],
              calls: 0,
              ms: 0,
              version,
              run: id,
              attempts: 0,
              reads: 0,
              replayed: false,
              checked: NO_READS,
              moves: [],
            }
          : {
              ok: true,
              result: Option.getOrElse(decodeInput(earlier.result), () => null),
              logs: [],
              calls: 0,
              ms: 0,
              version,
              run: id,
              attempts: 0,
              reads: 0,
              writes: 0,
              replayed: true,
              replayOf: earlier.run,
              effects: [],
              clock: false,
              checked: NO_READS,
              committed: false,
              moves: [],
            }

      yield* record(outcome, { replayed: outcome.ok })
      yield* log(
        "info",
        trace,
        outcome.ok
          ? `function ${fn}${where} answered from run ${earlier.run} (key ${key}): it didn't run again`
          : `function ${fn}${where} refused: ${outcome.error}`,
      )

      return outcome
    })

    const refuse = Effect.fnUntraced(function* (refusedKind: string, error: string) {
      const outcome: Outcome = {
        ok: false,
        kind: refusedKind,
        error,
        logs: [],
        calls: 0,
        ms: 0,
        version,
        run: id,
        attempts: 0,
        reads: 0,
        replayed: false,
        checked: NO_READS,
        moves: [],
      }

      yield* record(outcome, { replayed: false })
      yield* log(
        "warn",
        trace,
        `function ${fn}${where} refused (${refusedKind}): ${error} (run ${id})`,
      )

      return outcome
    })

    if (spec.expect === "query" && kind !== "query")
      return yield* refuse(
        "kind",
        `"${fn}" isn't a query, so it can't be watched or run with db.query: call it with db.fn("${fn}", input). To watch what it computes, make a query that reads the same data (openbelt.json "functions": {"<name>": {"kind": "query", "description": "..."}})`,
      )

    const uncallable =
      depth === 0 && !TRIGGER_WRITERS.has(via) && via !== "cache"
        ? notCallable(config, name(), fn)
        : undefined

    if (uncallable !== undefined) return yield* refuse("not_callable", uncallable)

    const unfitInput =
      contract.input !== undefined && CHECKED_VIA(via)
        ? misfit(contract.input, input, "input")
        : undefined

    if (contract.input !== undefined && unfitInput !== undefined)
      return yield* refuse(
        "bad_input",
        `its input doesn't fit its openbelt.json input schema: ${unfitInput}. Fix the input (app_info shows its signature)`,
      )

    if (key !== null && scope === undefined)
      return yield* refuse(
        "signed_out_key",
        "a key needs someone signed in: signed out, every visitor's call would share it, so one could be answered with another's result. Call without a key, or have the viewer sign in",
      )

    const keyed = key === null || scope === undefined ? undefined : { key, scope }
    const latchKey = `${scope ?? "-"}\u0000${key ?? "-"}`

    for (;;) {
      if (keyed === undefined) break

      const earlier = yield* runs.keyed(keyed.scope, keyed.key)

      if (earlier !== undefined) return yield* replay(earlier)

      const running = inFlight.get(latchKey)

      if (running === undefined) break

      const first = yield* Runtime.idle(Deferred.await(running))

      if (first !== undefined) {
        const again = yield* runs.keyed(keyed.scope, keyed.key)

        return again !== undefined ? yield* replay(again) : first
      }
    }

    const latch = Deferred.makeUnsafe<Outcome | undefined>()

    if (keyed !== undefined) inFlight.set(latchKey, latch)

    const landed = () => spec.committed?.()

    const run = Effect.gen(function* () {
      const data = yield* dataOf(env)
      const bundle = yield* bundleOfVersion(version)
      let turn = spec.turn === true

      const attempt = Effect.fnUntraced(function* (n: number, seat?: Seat) {
        const attemptId = crypto.randomUUID()

        const buffer = attemptOf(env, version, writer, {
          attemptId,
          fn,
          input,
          kind,
          caller,
          via,
          authority,
          trace,
          config,
          values,
          problems,
          unsigned,
          nonce,
          depth,
          tree,
          chain,
          sendsForReal,
          readonly: spec.readonly === true,
          aiDbOnly: spec.aiDbOnly === true,
          unseen: spec.unseen ?? NONE_UNSEEN,
          turn,
          seat,
          committed: landed,
          laterBooking: spec.laterBooking,
          forceRefreshKey: spec.forceRefreshKey,
        })

        const raw = yield* functions
          .run({
            fn,
            bundle,
            input,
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
              kind,
              run: { id, attempt: n, key },
              schedule: spec.schedule ?? null,
            },
            grants,
            answer: buffer.answer,
            watch: contract.input === undefined,
            nested: depth > 0,
          })
          .pipe(Effect.ensuring(appCache.releaseAttempt(attemptId)))

        yield* buffer.settle()

        const shown = hideSecrets(raw)

        const unfit =
          shown.ok && contract.output !== undefined
            ? misfit(contract.output, shown.result, "result")
            : undefined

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
            } satisfies Ran,
            buffer,
            stale: undefined,
            writes: 0,
            failedKind: "conflict",
            moved: undefined,
          }

        const ran: Ran =
          shown.ok && unfit !== undefined
            ? {
                ok: false,
                kind: "threw",
                error: `it returned a result its openbelt.json output schema refuses: ${unfit}. Nothing it wrote was kept: fix functions/${fn}.js or its "output" schema`,
                logs: shown.logs,
                calls: shown.calls,
                requests: shown.requests,
                ms: shown.ms,
                clock: shown.clock,
              }
            : shown

        const failedKind =
          shown.ok && unfit !== undefined
            ? "output"
            : !shown.ok && buffer.blocked()
              ? "check_readonly"
              : undefined

        /** What it read that has changed since, if anything: nothing is written. */
        const readsMoved = data
          .commitRun({
            reads: buffer.checked(),
            writes: [],
            by: writer,
            trace,
            chain: [],
            origin: bookedAuthority(authority),
            tree,
            inside: () => Effect.void,
          })
          .pipe(
            Effect.orDie,
            Effect.map((checked) => ("stale" in checked ? checked.stale : undefined)),
          )

        // A throw is judged like a result. One made on reads that changed under it may be about a mix of old and new
        // data (it listed, another run committed, then its write found what that run made), so it runs again on the
        // new data instead of failing. The last attempt's throw stands, and so does one after something went out.
        if (!ran.ok)
          return {
            ran,
            buffer,
            stale:
              ran.kind === "threw" &&
              kind !== "query" &&
              failedKind === undefined &&
              n < MAX_ATTEMPTS &&
              buffer.effects.length === 0
                ? yield* readsMoved
                : undefined,
            writes: 0,
            failedKind,
            moved: undefined,
          }

        if (kind === "query")
          return {
            ran,
            buffer,
            stale: yield* readsMoved,
            writes: 0,
            failedKind,
            moved: undefined,
          }

        const writes = buffer.writes()

        if (
          writes.length === 0 &&
          buffer.laters.length === 0 &&
          buffer.cancels.size === 0 &&
          key === null
        )
          return { ran, buffer, stale: undefined, writes: 0, failedKind, moved: undefined }

        const full = writes.some((w) => w.data !== null) ? yield* storageFull(trace) : undefined

        if (full !== undefined) {
          const refused: Ran = {
            ok: false,
            kind: "threw",
            error: full,
            logs: ran.logs,
            calls: ran.calls,
            requests: ran.requests,
            ms: ran.ms,
            clock: ran.clock,
          }

          return {
            ran: refused,
            buffer,
            stale: undefined,
            writes: 0,
            failedKind,
            moved: undefined,
          }
        }

        const committing = yield* Effect.result(
          data.commitRun({
            reads:
              writes.length === 0 && buffer.laters.length === 0 && buffer.cancels.size === 0
                ? NO_READS
                : buffer.checked(),
            writes,
            by: writer,
            trace,
            chain,
            origin: bookedAuthority(authority),
            tree,
            aiDbOnly: spec.aiDbOnly === true,
            check: () => laterTaken(env, buffer.laters, buffer.cancels, spec.laterBooking),
            inside: Effect.fnUntraced(function* () {
              if (keyed !== undefined)
                yield* runs.remember(
                  keyed.scope,
                  keyed.key,
                  id,
                  keyHash,
                  JSON.stringify(ran.result),
                )

              yield* bookLaters(
                buffer.laters,
                buffer.cancels,
                version,
                trace,
                env,
                chain,
                laterAuthority(authority),
              )
            }),
          }),
        )

        if (Result.isFailure(committing)) {
          const refused: Ran = {
            ok: false,
            kind: "threw",
            error: committing.failure.message,
            logs: ran.logs,
            calls: ran.calls,
            requests: ran.requests,
            ms: ran.ms,
            clock: ran.clock,
          }

          return {
            ran: refused,
            buffer,
            stale: undefined,
            writes: 0,
            failedKind,
            moved: undefined,
          }
        }

        const committed = committing.success

        if ("moved" in committed) landed()

        return {
          ran,
          buffer,
          stale: "stale" in committed ? committed.stale : undefined,
          writes: writes.length,
          failedKind,
          moved: "moved" in committed ? committed.moved : undefined,
        }
      })

      const again = Effect.fnUntraced(function* (n: number, why: string) {
        tree.reruns += 1

        yield* log(
          "info",
          trace,
          `function ${fn}${where} run ${id}: ${why}, so nothing was written and it runs again on the new data (attempt ${n})`,
        )

        return yield* attempt(n)
      })

      let n = 1

      let last = yield* spec.tree === undefined && kind !== "query" && !turn
        ? reruns.first((seat) => attempt(1, seat))
        : attempt(1)

      const rerunnable = (one: typeof last) =>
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
        const taken =
          kind === "query" || turn
            ? Option.none()
            : yield* Runtime.idle(
                retries.take(1).pipe(Runtime.holdingTimeout(Duration.millis(FUNCTION_LIMITS.ms))),
              )

        if (Option.isSome(taken)) turn = true

        last = yield* (Option.isSome(taken) ? reruns.alone(rerun) : rerun).pipe(
          Effect.ensuring(Option.isSome(taken) ? retries.release(1) : Effect.void),
        )
      }

      const { ran, buffer } = last
      const ms = Date.now() - started
      const checked = buffer.checked()
      const moves = [...buffer.moves, ...(last.moved === undefined ? [] : [last.moved])]

      const outcome: Outcome =
        last.stale !== undefined && buffer.effects.length > 0
          ? {
              ok: false,
              kind: "conflict",
              error: `what it read changed before it could commit (${last.stale}), and this run had already done something outside OpenBelt that running it again would do twice (${buffer.effects.join(", ")}), so it wasn't run again and none of its writes were committed. Keep the reads and writes that can change under it in a function of their own and call it with ctx.call(name, input) (it commits by itself, and re-runs safely), before or after the outside call; or make the outside call the last thing, after a ctx.call that claimed what it's for`,
              logs: ran.logs,
              calls: ran.calls,
              ms,
              version,
              run: id,
              attempts: n,
              reads: buffer.reads(),
              replayed: false,
              effects: buffer.effects,
              checked,
              moves,
            }
          : last.stale !== undefined
            ? {
                ok: false,
                kind: "conflict",
                error: `what it read kept changing while it ran (${last.stale}), ${MAX_ATTEMPTS} times, so nothing was written: call it again, or have it read less (one document instead of a whole collection)`,
                logs: ran.logs,
                calls: ran.calls,
                ms,
                version,
                run: id,
                attempts: n,
                reads: buffer.reads(),
                replayed: false,
                effects: buffer.effects,
                checked,
                moves,
              }
            : ran.ok
              ? {
                  ok: true,
                  result: ran.result,
                  logs: ran.logs,
                  calls: ran.calls,
                  ms,
                  version,
                  run: id,
                  attempts: n,
                  reads: buffer.reads(),
                  writes: last.writes,
                  replayed: false,
                  replayOf: null,
                  effects: buffer.effects,
                  checked,
                  moves,
                  read: kind === "query" ? buffer.live() : undefined,
                  clock: ran.clock,
                  committed: last.moved !== undefined,
                }
              : {
                  ok: false,
                  kind: last.failedKind ?? ran.kind,
                  error: ran.error,
                  code: ran.code,
                  url: ran.url,
                  tool: ran.tool,
                  logs: ran.logs,
                  calls: ran.calls,
                  ms,
                  version,
                  run: id,
                  attempts: n,
                  reads: buffer.reads(),
                  replayed: false,
                  effects: buffer.effects,
                  checked,
                  moves,
                }

      const read = ran.ok ? ran.read : undefined

      const learned = outcome.ok ? observed(fn, contract, input, outcome.result, read) : undefined

      const unread =
        outcome.ok && via === "agent" && read !== undefined
          ? unreadOf(input, read, learned)
          : undefined

      for (const line of ran.logs) yield* log(line.level, trace, `function ${fn}: ${line.text}`)

      const who = `for ${caller?.email ?? "nobody signed in"} via ${via}${spec.manual === undefined ? "" : ` (by hand, ${spec.manual})`}`
      const tries = n > 1 ? ` after ${n} attempts` : ""

      yield* log(
        outcome.ok || outcome.kind === "check_readonly" ? "info" : "error",
        trace,
        outcome.ok
          ? `${kind} ${fn}${where} ran in ${ms}ms ${who}${tries}, ${ran.calls} db calls, ${ran.requests} ${ran.requests === 1 ? "request" : "requests"}, ${outcome.writes} documents written (run ${id})`
          : `function ${fn}${where} failed after ${ms}ms ${who}${tries}: ${outcome.error} (${outcome.kind}; run ${id})`,
      )

      yield* record(outcome, { replayed: false })

      if (!outcome.ok && outcome.kind !== "check_readonly") {
        yield* platformPlugins.hooks.fire("function.failed", {
          workspaceId: base.workspaceId(),
          app: name(),
          fn,
          env: env ?? "live",
          trigger: via,
          kind: outcome.kind,
          error: outcome.error,
        })
      }

      return outcome.ok && unread !== undefined ? { ...outcome, unread } : outcome
    }).pipe(
      Effect.onExit((exit) =>
        keyed === undefined
          ? Effect.void
          : Effect.gen(function* () {
              if (inFlight.get(latchKey) === latch) inFlight.delete(latchKey)

              yield* Deferred.succeed(latch, Exit.isSuccess(exit) ? exit.value : undefined)
            }),
      ),
    )

    return yield* run
  })

  return { execute }
}
