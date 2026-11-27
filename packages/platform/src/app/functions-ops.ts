import * as Runtime from "../runtime/index.ts"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Semaphore from "effect/Semaphore"
import {
  forget,
  forgetJson,
  howToSet,
  scrub,
  scrubJson,
  tooShort,
  unsignable,
  widened,
} from "../capabilities.ts"
import { misfit, normalizeInput, signature, unreadOf } from "../contracts.ts"
import { FUNCTION_LIMITS, functionPath, type Grants, type Op, type Ran } from "../functions.ts"
import type { Charge, LiveRan, Spec as LiveSpec } from "../live.ts"
import {
  ANONYMOUS,
  authorityOf,
  type CollectionSummary,
  contractOf,
  type FunctionContract,
  type FunctionDetail,
  type FunctionSummary,
  type Json,
  Missing,
  newTrace,
  Refused,
  type RunAuthority,
  secretsOf as declaredSecrets,
  type Writer,
} from "../model.ts"
import { grantedNow, publicFunction } from "../public.ts"
import { hashOf, newRunId } from "../runs.ts"
import type { Tree } from "../trees.ts"
import { settingsOf } from "../versions.ts"
import { createAttemptRunner } from "./attempt.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import {
  CHECKED_VIA,
  type Dataset,
  decodeInput,
  keyScope,
  type Later,
  laterAt,
  laterEnv,
  lists,
  MAX_ATTEMPTS,
  MAX_LATERS,
  NO_READS,
  NONE_UNSEEN,
  noPublicFunction,
  notCallable,
  notListed,
  onsOf,
  type Outcome,
  overMessage,
  rerunGate,
  type RunSpec,
  schemaJson,
  type Seat,
  TRIGGER_WRITERS,
} from "./shared.ts"

export type FunctionsOpsDeps = {
  readonly access: () => AppDataAccess
  readonly summaries: (
    data: Dataset,
    version?: string,
  ) => Effect.Effect<Array<CollectionSummary>, never, Runtime.HoldingTurn>
  readonly fitSchema: (
    env: string | undefined,
    collection: string,
    data: Json,
  ) => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly storageFull: (
    trace: string,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn>
  readonly job: () => Runtime.Callback<Json>
}

export const openFunctionsOps = (base: AppBase, deps: FunctionsOpsDeps) => {
  const {
    sql,
    name,
    workspaceOf,
    log,
    runs,
    appUsage,
    trees,
    envVersion,
    functions,
    nonces,
    sealed,
    publicBudget,
    previewLive,
    seenOf,
    observed,
  } = base

  const functionsOf = Effect.fnUntraced(function* (version: string | undefined) {
    const { versions } = deps.access()
    const config = settingsOf(yield* versions.config(version))

    return Object.keys(config.functions ?? {}).flatMap((fn): Array<FunctionSummary> => {
      const contract = contractOf(config, fn)

      if (contract === undefined) return []

      return [
        {
          name: fn,
          about: contract.about,
          kind: contract.kind,
          signature: signature(fn, contract, seenOf(fn)),
          call:
            notCallable(config, name(), fn) === undefined
              ? `call_function({ app: "${name()}", function: "${fn}", input })`
              : null,
        },
      ]
    })
  })

  const schemasOf = (fn: string, contract: FunctionContract | undefined) => {
    const seen = seenOf(fn)

    return {
      typed: contract?.input !== undefined,
      input: schemaJson(contract?.input ?? seen.input?.schema ?? null),
      output: schemaJson(contract?.output ?? seen.output?.schema ?? null),
    }
  }

  const functionDetails = Effect.fnUntraced(function* () {
    const { versions } = deps.access()
    const config = settingsOf(yield* versions.config())
    const listed = yield* functionsOf(undefined)
    const last = yield* runs.lastOf(listed.map((f) => f.name))

    return listed.map((f): FunctionDetail => {
      const trigger = config.triggers?.[f.name]?.on
      const ons = trigger === undefined ? [] : onsOf(trigger)

      return {
        ...f,
        ...schemasOf(f.name, contractOf(config, f.name)),
        triggers: [
          ...(config.schedules?.[f.name] === undefined ? [] : ["schedule"]),
          ...(config.webhooks?.[f.name] === undefined ? [] : ["webhook"]),
          ...ons.map((on) => `data:${on}`),
        ],
        last: last.get(f.name) ?? null,
      }
    })
  })

  const bundleOfVersion = Effect.fnUntraced(function* (version: string) {
    const { versions } = deps.access()
    const config = settingsOf(yield* versions.config(version))
    const files = (yield* versions.get(version))?.files ?? new Map<string, { hash: string }>()

    const hashes = Object.keys(config.functions ?? {})
      .toSorted()
      .flatMap((fn) => {
        const entry = files.get(functionPath(fn))

        return entry === undefined ? [] : [[fn, entry.hash] as const]
      })

    const code = Effect.forEach(hashes, ([fn, hash]) =>
      Effect.map(
        versions.body(hash),
        (bytes) => [fn, bytes === undefined ? "" : new TextDecoder().decode(bytes)] as const,
      ),
    )

    return { hashes, code }
  })

  const functionCode = Effect.fnUntraced(function* (version: string, fn: string) {
    const { versions } = deps.access()
    const config = settingsOf(yield* versions.config(version))
    const contract = contractOf(config, fn)

    if (contract === undefined) return undefined

    const entry = (yield* versions.get(version))?.files.get(functionPath(fn))
    const bytes = entry === undefined ? undefined : yield* versions.body(entry.hash)

    if (entry === undefined || bytes === undefined) return undefined

    return { hash: entry.hash, code: new TextDecoder().decode(bytes), contract, config }
  })

  const latersIn = Effect.fnUntraced(function* (env: string | undefined) {
    const [count] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM laters WHERE env = ?",
      laterEnv(env),
    )).toArray()

    return count?.n ?? 0
  })

  const bookLater = Effect.fnUntraced(function* (
    env: string | undefined,
    version: string,
    op: Extract<Op, { op: "later" }>,
    laters: Array<Later>,
  ) {
    const { versions } = deps.access()

    if (!lists(settingsOf(yield* versions.config(version)), op.fn)) {
      const listed = (yield* functionsOf(version)).map((f) => f.name)

      return yield* new Refused({
        message: `ctx.later("${op.fn.slice(0, 40)}", ...) names no function of this app: openbelt.json "functions" lists ${listed.join(", ")}`,
      })
    }

    const due = laterAt(op)

    if (Result.isFailure(due)) return yield* new Refused({ message: due.failure })

    const at = due.success

    const input = op.input ?? null

    if (JSON.stringify(input).length > FUNCTION_LIMITS.inputBytes) {
      return yield* new Refused({
        message: `ctx.later's input is at most ${FUNCTION_LIMITS.inputBytes / 1000} KB of JSON: keep the rest in a collection and pass its id`,
      })
    }

    const key = op.key ?? crypto.randomUUID()

    if (key.length > 200 || key === "")
      return yield* new Refused({
        message: "ctx.later's key is 1-200 characters",
      })

    const [booked] = yield* (yield* sql.exec<{ at: number }>(
      "SELECT at FROM laters WHERE env = ? AND key = ?",
      laterEnv(env),
      key,
    )).toArray()

    if (booked !== undefined || laters.some((l) => l.key === key))
      return {
        booked: false,
        key,
        at: new Date(booked?.at ?? at).toISOString(),
      }

    if ((yield* latersIn(env)) + laters.length >= MAX_LATERS) {
      return yield* new Refused({
        message: `this app has ${MAX_LATERS} runs booked with ctx.later${env === undefined ? "" : ` in preview ${env}`}, the most it may: wait for some to run (app_info's later lists them)`,
      })
    }

    laters.push({ fn: op.fn, input, at, key, booking: crypto.randomUUID() })

    return { booked: true, key, at: new Date(at).toISOString() }
  })

  const laterTaken = Effect.fnUntraced(function* (
    env: string | undefined,
    laters: ReadonlyArray<Later>,
  ) {
    if (laters.length > 0 && (yield* latersIn(env)) + laters.length > MAX_LATERS)
      return `other runs booked ctx.later runs after this one counted ${MAX_LATERS - laters.length} or fewer`

    for (const later of laters) {
      const [taken] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT 1 AS n FROM laters WHERE env = ? AND key = ?",
        laterEnv(env),
        later.key,
      )).toArray()

      if (taken !== undefined)
        return `ctx.later's key "${later.key}" was booked by another run after this one booked it`
    }

    return undefined
  })

  const bookLaters = Effect.fnUntraced(function* (
    laters: ReadonlyArray<Later>,
    version: string,
    trace: string,
    env: string | undefined,
    chain: ReadonlyArray<string>,
    origin: RunAuthority,
  ) {
    const job = deps.job()

    for (const later of laters) {
      yield* sql.exec(
        "INSERT INTO laters (env, key, fn, at, version, trace, booking) VALUES (?, ?, ?, ?, ?, ?, ?)",
        laterEnv(env),
        later.key,
        later.fn,
        later.at,
        version,
        trace,
        later.booking,
      )
      yield* job
        .schedule(`later:${later.booking}`, {
          at: Math.max(later.at, Date.now()),
          payload: {
            kind: "later",
            fn: later.fn,
            input: later.input,
            key: later.key,
            booking: later.booking,
            enqueuedBy: version,
            chain,
            env: env ?? null,
            origin,
          },
        })
        .pipe(Effect.orDie)
    }
  })

  const inFlight = new Map<string, Deferred.Deferred<Outcome | undefined>>()

  const retries = Semaphore.makeUnsafe(1)

  const reruns = rerunGate()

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

  const attemptOf = createAttemptRunner(base, {
    dataOf: (env) => deps.access().dataOf(env),
    summaries: deps.summaries,
    fitSchema: deps.fitSchema,
    bookLater,
    execute,
    reruns,
  })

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

    const declared = declaredSecrets(config)

    const withheld = new Map(
      authority.kind !== "public"
        ? []
        : [...declared.keys()].flatMap((secret) =>
            authority.secrets.includes(secret)
              ? []
              : [
                  [
                    secret,
                    `${name()}'s secret ${secret} isn't available: ${notListed(authority.fn, "secrets", "it")}`,
                  ] as const,
                ],
          ),
    )

    const kept = new Map(
      [...(yield* sealed.values((yield* sealed.status()).keys()))].filter(
        ([secret]) => !withheld.has(secret),
      ),
    )

    const held = new Map([...kept].filter(([secret]) => declared.has(secret)))
    const values = new Map([...kept].map(([secret, h]) => [secret, h.value]))
    const { origin } = workspaceOf()

    const problems = new Map([
      ...withheld,
      ...[...held].flatMap(([secret, h]) => {
        const problem =
          tooShort(name(), secret, h, origin) ??
          widened(name(), secret, h, declared.get(secret)?.hosts ?? config.network ?? [], origin)

        return problem === undefined ? [] : [[secret, problem] as const]
      }),
    ])

    const unsigned = new Map(
      [...held].flatMap(([secret, h]) => {
        const problem = problems.get(secret) ?? unsignable(name(), secret, h, config.network ?? [])

        return problem === undefined ? [] : [[secret, problem] as const]
      }),
    )

    const grants: Grants = {
      app: name(),
      nonce,
      uses: Object.keys(config.uses ?? {}),
      secrets: Object.fromEntries(
        [...declared.keys()].map((secret) => [
          secret,
          withheld.has(secret)
            ? { problem: withheld.get(secret) ?? "" }
            : values.has(secret)
              ? Object.fromEntries(
                  problems.has(secret) ? [["problem", problems.get(secret) ?? ""]] : [],
                )
              : {
                  problem: `${name()}'s secret ${secret} isn't set yet: ${howToSet(name(), secret, origin)}`,
                },
        ]),
      ),
    }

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
              Runtime.recordRun(outcome.ok ? "ok" : "error", via, outcome.ms),
              env === undefined ? appUsage.ran(outcome.ok) : Effect.void,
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
      depth === 0 && !TRIGGER_WRITERS.has(via) ? notCallable(config, name(), fn) : undefined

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
        const buffer = attemptOf(env, version, writer, {
          fn,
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
          unseen: spec.unseen ?? NONE_UNSEEN,
          turn,
          seat,
          committed: landed,
        })

        const raw = yield* functions.run({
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
            origin: authority,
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

        if (writes.length === 0 && buffer.laters.length === 0 && key === null)
          return { ran, buffer, stale: undefined, writes: 0, failedKind, moved: undefined }

        const full = writes.some((w) => w.data !== null)
          ? yield* deps.storageFull(trace)
          : undefined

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
            reads: writes.length === 0 && buffer.laters.length === 0 ? NO_READS : buffer.checked(),
            writes,
            by: writer,
            trace,
            chain,
            origin: authority,
            tree,
            check: () => laterTaken(env, buffer.laters),
            inside: Effect.fnUntraced(function* () {
              if (keyed !== undefined)
                yield* runs.remember(
                  keyed.scope,
                  keyed.key,
                  id,
                  keyHash,
                  JSON.stringify(ran.result),
                )

              yield* bookLaters(buffer.laters, version, trace, env, chain, authority)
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
        outcome.ok ? "info" : "error",
        trace,
        outcome.ok
          ? `${kind} ${fn}${where} ran in ${ms}ms ${who}${tries}, ${ran.calls} db calls, ${ran.requests} ${ran.requests === 1 ? "request" : "requests"}, ${outcome.writes} documents written (run ${id})`
          : `function ${fn}${where} failed after ${ms}ms ${who}${tries}: ${outcome.error} (${outcome.kind}; run ${id})`,
      )

      yield* record(outcome, { replayed: false })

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

  const runQuery = (
    spec: LiveSpec,
    origin: RunAuthority | undefined,
  ): Effect.Effect<LiveRan, never, Runtime.HoldingTurn> =>
    execute({
      env: spec.env,
      fn: spec.name,
      input: spec.input,
      origin,
      caller: spec.audience === "public" ? null : spec.viewer,
      via: spec.via,
      trace: newTrace(),
      expect: "query",
    }).pipe(
      Effect.map((ran): LiveRan =>
        ran.ok
          ? {
              ok: true,
              result: ran.result,
              reads: {
                ...(ran.read ?? { docs: [], collections: [], everything: true }),
                clock: ran.clock,
              },
            }
          : {
              ok: false,
              error: ran.kind === "kind" ? ran.error : `query ${spec.name} failed: ${ran.error}`,
              code: ran.kind === "kind" || ran.kind === "bad_input" ? "invalid" : "function_failed",
            },
      ),
      Effect.catchTag("Missing", (e) =>
        Effect.succeed<LiveRan>({ ok: false, error: e.message, code: "missing" }),
      ),
    )

  /**
   * The authority a run anyone starts on the public host has: the function's own "public".functions entry, its secrets and
   * connections, for it and every run it leads to. Undefined: the function isn't on the public host.
   */
  const publicOrigin = Effect.fnUntraced(function* (fn: string) {
    const { versions } = deps.access()
    const published = settingsOf(yield* versions.config()).public
    const granted = published === undefined ? undefined : publicFunction(published, fn)

    if (granted === undefined) return undefined

    const origin: RunAuthority = {
      kind: "public",
      fn,
      secrets: granted.secrets,
      uses: granted.uses,
    }

    return origin
  })

  /**
   * A public page's watched query: free when only writes from outside the public host made it due, otherwise charged to the app's public
   * budget (and the asking page's address), and given back when it was refused before running.
   */
  const publicQuery = Effect.fnUntraced(function* (spec: LiveSpec, charge: Charge) {
    const origin = yield* publicOrigin(spec.name)

    if (origin === undefined) {
      const unlisted: LiveRan = {
        ok: false,
        error: noPublicFunction(spec.name),
        code: "missing",
      }

      return unlisted
    }

    if (charge === "free") return yield* runQuery(spec, origin)

    const over = publicBudget.charge(charge.address)

    if (over !== undefined) {
      const refused: LiveRan = {
        ok: false,
        error: `${overMessage(over)}, so ${spec.name} didn't run; it runs again for this watch in ${over.retryAfter} s, or on the next change`,
        code: "rate_limited",
        retryAfter: over.retryAfter,
      }

      return refused
    }

    const ran = yield* runQuery(spec, origin)

    if (!ran.ok && ran.code !== "function_failed") publicBudget.refund(charge.address)

    return ran
  })

  /** Its live functions, each with its declared input schema (null when it declares none). */
  const functionsWithInput = Effect.fn("AppDO.functionsWithInput")(function* () {
    const { versions } = deps.access()
    const config = settingsOf(yield* versions.config())

    return (yield* functionsOf(undefined)).map((f) => ({
      ...f,
      input: contractOf(config, f.name)?.input ?? null,
    }))
  })

  return {
    functionsOf,
    functionDetails,
    functionCode,
    execute,
    runQuery,
    publicOrigin,
    publicQuery,
    functionsWithInput,
  }
}
