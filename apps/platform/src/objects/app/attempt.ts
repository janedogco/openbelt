import * as Runtime from "@openbelt/runtime"
import { scrubSecretText } from "@openbelt/runtime/observe"
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { PluginAppCapabilityContext } from "@openbelt/plugin"
import type { InternalAppCapabilityContext } from "../../plugins/contracts/index.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { findInternalAppCapabilityByOp } from "./app-messaging.ts"
import { carriedIn, carriedMessage, detailOf, forget, redactAnswer } from "./capabilities.ts"
import type { Filtered } from "./data-codec.ts"
import {
  checkSeq,
  DEFAULT_LIMIT,
  type ListRange,
  MAX_LIMIT,
  mergeInto,
  missing,
  type Moved,
  type RunReads,
  type RunWrite,
  sized,
  stampOf,
} from "./data.ts"
import {
  compareByOrder,
  hasQueryOptions,
  matchesWhere,
  parseOrderBy,
  parseWhere,
} from "./indexes.ts"
import { type Answer, type Caller, FUNCTION_LIMITS, type Op } from "./functions.ts"
import {
  bookedAuthority,
  collectionProblem,
  type CollectionSummary,
  docIdProblem,
  type Doc,
  type Json,
  newDocId,
  type Missing,
  Refused,
  type RunAuthority,
  type Writer,
} from "@openbelt/model"
import { Unchecked } from "../../lib/redaction.ts"
import type { AppBase } from "./context.ts"
import {
  AI_DB_ONLY_MAY_NOT,
  type Dataset,
  docKey,
  forgotten,
  type Later,
  type LiveReads,
  MAX_CALL_DEPTH,
  NO_READS,
  type Outcome,
  QUERY_MAY_NOT,
  queryRefusal,
  type Reader,
  readonlyRefusal,
  type RerunGate,
  type RunSpec,
} from "./shared.ts"
import {
  type AttemptRun,
  createAttemptHostOps,
  overspent,
  type PendingWrite,
  unseenBy,
} from "./attempt-context.ts"
import { createAttemptOutside } from "./attempt-effects.ts"

/** Lists with where one run keeps apart in a collection before it depends on the whole collection. */
const MAX_FILTERED = 16

const PLUGIN_CAPABILITY_MAX_BYTES = 256 * 1024

const PLUGIN_CAPABILITY_TIMEOUT = Duration.seconds(10)

const HOST_PATH_PATTERN =
  /(?:file:\/\/)?(?:\/(?:home|Users|root|tmp|var|etc|opt|srv|usr|private|mnt|proc|sys)\/[^\s"'`):,]+|[A-Za-z]:\\[^\s"'`):,]+|\b(?:apps|packages)\/[A-Za-z0-9._-]+\/src\/[^\s"'`):,]+)/g

const sanitizeCapabilityError = (raw: string, capability: string): string => {
  const prefix = `ctx.${capability}: `

  let line =
    raw
      .replace(/\r?\n\s*at\s+[\s\S]*$/, "")
      .split(/\r?\n/)[0]
      ?.trim() ?? ""

  if (line.startsWith(prefix)) line = line.slice(prefix.length).trim()

  line = scrubSecretText(line.replace(HOST_PATH_PATTERN, "[path]")).trim()

  return line === "" ? "plugin capability failed" : line
}

const decodeCapabilityJson = Schema.decodeUnknownOption(Schema.Json)

export type AttemptDeps = {
  readonly dataOf: (env: string | undefined) => Effect.Effect<Dataset, never, Runtime.HoldingTurn>
  readonly summaries: (
    data: Dataset,
    version?: string,
  ) => Effect.Effect<Array<CollectionSummary>, never, Runtime.HoldingTurn>
  readonly list: (
    env: string | undefined,
    reader: Reader | null,
    collection: string,
    range: ListRange,
  ) => Effect.Effect<
    { readonly docs: Array<Doc>; readonly cursor: string | null },
    Refused,
    Runtime.HoldingTurn
  >
  readonly fitSchema: (
    env: string | undefined,
    collection: string,
    data: Json,
  ) => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly bookLater: (
    env: string | undefined,
    version: string,
    op: Extract<Op, { op: "later" }>,
    laters: Array<Later>,
    cancels: Map<string, string>,
    currentLaterBooking: string | undefined,
  ) => Effect.Effect<
    { readonly booked: boolean; readonly key: string; readonly at: string },
    Refused,
    Runtime.HoldingTurn
  >
  readonly cancelLater: (
    env: string | undefined,
    op: Extract<Op, { op: "laterCancel" }>,
    laters: Array<Later>,
    cancels: Map<string, string>,
  ) => Effect.Effect<
    { readonly cancelled: boolean; readonly key: string },
    Refused,
    Runtime.HoldingTurn
  >
  readonly listLaters: (
    env: string | undefined,
    op: Extract<Op, { op: "laterList" }>,
    laters: ReadonlyArray<Later>,
    cancels: ReadonlyMap<string, string>,
  ) => Effect.Effect<Json, Refused, Runtime.HoldingTurn>
  readonly revalidateCache: (args: {
    readonly env: string | undefined
    readonly fn: string
    readonly input: Json
    readonly caller: Caller | null
    readonly authority: RunAuthority
    readonly flightKey: string
  }) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly execute: (spec: RunSpec) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn>
  readonly reruns: RerunGate
  readonly bookSweep: () => Effect.Effect<void, never, Runtime.HoldingTurn>
}

export const createAttemptRunner = (base: AppBase, deps: AttemptDeps) => {
  const { workspaceOf, masked, log, nonces, appCache } = base

  const {
    dataOf,
    summaries,
    list: listCollection,
    fitSchema,
    bookLater,
    cancelLater,
    listLaters,
    revalidateCache,
    execute,
    reruns,
    bookSweep,
  } = deps

  const hostOpsOf = createAttemptHostOps(base, bookSweep)
  const outsideOf = createAttemptOutside(base, { execute, reruns })

  return (env: string | undefined, version: string, writer: Writer, run: AttemptRun) => {
    const readDocs = new Map<string, { collection: string; id: string; seq: number }>()
    const readCollections = new Map<string, number>()
    let readFiltered: Array<Filtered & { version: number }> = []
    const pending = new Map<string, PendingWrite>()
    const laters: Array<Later> = []
    const cancels = new Map<string, string>()
    let reads = 0
    let everythingAt: number | null = null
    const effects: Array<string> = []
    const moves: Array<Moved> = []
    const inflight = new Set<Deferred.Deferred<void>>()
    let overwrote: string | undefined
    let blocked = false

    const rebase = (moved: Moved) => {
      for (const doc of moved.docs) {
        const mine = readDocs.get(docKey(doc.collection, doc.id))

        if (mine !== undefined && mine.seq === doc.before)
          readDocs.set(docKey(doc.collection, doc.id), { ...mine, seq: doc.after })
      }

      for (const listed of moved.collections) {
        if (readCollections.get(listed.collection) === listed.before)
          readCollections.set(listed.collection, listed.after)

        for (const read of readFiltered) {
          if (read.collection === listed.collection && read.version === listed.before)
            read.version = listed.after
        }
      }

      if (everythingAt === moved.seq.before) everythingAt = moved.seq.after

      moves.push(moved)
    }

    const absorb = (read: RunReads) => {
      for (const doc of read.docs) {
        if (!readDocs.has(docKey(doc.collection, doc.id)))
          readDocs.set(docKey(doc.collection, doc.id), doc)
      }

      for (const listed of read.collections) {
        if (!readCollections.has(listed.collection))
          readCollections.set(listed.collection, listed.version)
      }

      for (const listed of read.filtered) tie(listed.collection, listed.version, listed)

      if (read.everything !== null && everythingAt === null) everythingAt = read.everything
    }

    /**
     * What a list depends on: the documents matching its where (a first page with where, no search), or else the whole collection.
     * Past MAX_FILTERED lists with where in one collection, the run depends on the whole of it from the first one's version.
     */
    const tie = (collection: string, at: number, filtered: Filtered | undefined) => {
      if (readCollections.has(collection)) return

      if (filtered === undefined) {
        readCollections.set(collection, at)

        return
      }

      const mine = readFiltered.filter((read) => read.collection === collection)

      if (mine.length < MAX_FILTERED) {
        readFiltered.push({ ...filtered, version: at })

        return
      }

      readCollections.set(collection, Math.min(at, ...mine.map((read) => read.version)))
      readFiltered = readFiltered.filter((read) => read.collection !== collection)
    }

    const filterOf = Effect.fnUntraced(function* (op: Extract<Op, { op: "list" }>) {
      if (
        op.where === undefined ||
        Object.keys(op.where).length === 0 ||
        (op.search !== undefined && op.search.trim() !== "") ||
        (op.cursor !== undefined && op.cursor !== null)
      )
        return undefined

      return Option.getOrUndefined(yield* Effect.option(parseWhere(op.where)))
    })

    const outside = outsideOf({
      env,
      run,
      pending,
      effects,
      rebase,
      absorb,
      setOverwrote: (message) => {
        overwrote = message
      },
    })

    const { fileOp, fileFromUrlOp, webhookUrlOp } = hostOpsOf({ env, run, effects })

    const view = Effect.fnUntraced(function* (
      data: Dataset,
      collection: string,
      id: string,
      track: boolean,
    ) {
      const mine = pending.get(docKey(collection, id))

      if (mine !== undefined) return { doc: mine.doc, born: mine.born }

      const doc = yield* data.get(collection, id)

      if (track && !readDocs.has(docKey(collection, id)))
        readDocs.set(docKey(collection, id), {
          collection,
          id,
          seq: doc?.seq ?? 0,
        })

      return { doc, born: doc === null }
    })

    const written = (collection: string, id: string, data: Json, before: Doc | null): Doc => {
      const now = new Date().toISOString()

      return {
        id,
        collection,
        data,
        ...stampOf({ by: writer }, before),
        created: before?.created ?? now,
        updated: now,
        seq: before?.seq ?? 0,
      }
    }

    const keep = (collection: string, id: string, doc: Doc | null, born: boolean) => {
      pending.delete(docKey(collection, id))
      pending.set(docKey(collection, id), { collection, id, doc, born })
    }

    // A run anyone started on the public host reads members' documents as the public host shows them: emails as opaque ids.
    const seen = <D extends Doc>(doc: D): D => (run.authority.kind === "public" ? masked(doc) : doc)

    const answer: Answer = Effect.fnUntraced(function* (asked: Op) {
      const op = forgotten(asked, nonces)
      const spent = overspent(run.tree, op)

      if (spent !== undefined) return yield* new Refused({ message: spent })

      const data = yield* dataOf(env)

      if (op.op === "collections") {
        const hidden = unseenBy(run.unseen, op)

        if (hidden !== undefined) return yield* new Refused({ message: hidden })

        if (everythingAt === null) everythingAt = data.seq()

        return yield* summaries(data, version)
      }

      const refused = QUERY_MAY_NOT[op.op]

      if (run.kind === "query" && refused !== undefined)
        return yield* new Refused({ message: queryRefusal(run.fn, refused) })

      if (run.aiDbOnly === true) {
        const aiBlocked = AI_DB_ONLY_MAY_NOT[op.op]

        if (aiBlocked !== undefined)
          return yield* new Refused({
            message: `"${run.fn}" was invoked by AI inside an owner-authorized schedule and may only read or write this app's collections: it can't ${aiBlocked}`,
          })
      }

      if (run.readonly) {
        const writes = readonlyRefusal(op)

        if (writes !== undefined) {
          blocked = true

          return yield* new Refused({
            message: `"${run.fn}" runs read-only here (check_app or execute with readonly: true), so it may only read: it can't ${writes}. Test what it changes in a preview environment, or without readonly`,
          })
        }
      }

      const hidden = unseenBy(run.unseen, op)

      if (hidden !== undefined) return yield* new Refused({ message: hidden })

      if (op.op === "fetch" || op.op === "hmac" || op.op === "call")
        return yield* outside(op).pipe(
          Effect.catchDefect((defect) =>
            Effect.gen(function* () {
              if (op.op === "fetch" && !["GET", "HEAD"].includes(op.method.toUpperCase()))
                effects.push(`${op.method.toUpperCase()} (it failed inside OpenBelt)`)

              yield* log(
                "error",
                run.trace,
                forget(
                  `function ${run.fn}: ${op.op} failed inside OpenBelt: ${detailOf(String(defect), run.values)}`,
                  nonces,
                ),
              )

              return yield* new Refused({
                message:
                  defect instanceof Unchecked
                    ? `${op.op}: it was sent, but ${defect.message}, so OpenBelt withheld the answer (trace ${run.trace})`
                    : `${op.op}: OpenBelt failed on it (trace ${run.trace}); app_logs has the detail`,
              })
            }),
          ),
        )

      if (op.op === "later")
        return yield* bookLater(env, version, op, laters, cancels, run.laterBooking)

      if (op.op === "laterCancel") return yield* cancelLater(env, op, laters, cancels)

      if (op.op === "laterList") return yield* listLaters(env, op, laters, cancels)

      if (op.op === "cacheCheck")
        return yield* appCache.check({
          attemptId: run.attemptId,
          env,
          caller: run.caller,
          authority: run.authority,
          key: op.key,
          freshFor: op.freshFor,
          staleFor: op.staleFor,
          scope: op.scope,
          forceRefreshKey: run.forceRefreshKey,
          onStale: (flightKey) =>
            revalidateCache({
              env,
              fn: run.fn,
              input: run.input,
              caller: run.caller,
              authority: bookedAuthority(run.authority),
              flightKey,
            }),
        })

      if (op.op === "cachePut")
        return yield* appCache.put({
          claimId: op.claimId,
          value: op.value,
          freshFor: op.freshFor,
          staleFor: op.staleFor,
          secretValues: run.values,
        })

      if (op.op === "cacheAbort")
        return yield* appCache.abort({ claimId: op.claimId, error: op.error })

      if (op.op === "cacheInvalidate")
        return yield* appCache.invalidate({
          env,
          caller: run.caller,
          authority: run.authority,
          key: op.key,
          prefix: op.prefix,
          scope: op.scope,
        })

      if (op.op === "fileRead" || op.op === "fileUrl") return yield* fileOp(op)

      if (op.op === "fileFromUrl") return yield* fileFromUrlOp(op)

      if (op.op === "webhookUrl") return yield* webhookUrlOp(op)

      if (op.op === "internalCapability") {
        const cap = findInternalAppCapabilityByOp(op.opName)

        if (cap === undefined)
          return yield* new Refused({
            message: `capability op "${op.opName}" is not registered`,
          })

        if (run.kind === "query" && cap.allowInQuery !== true)
          return yield* new Refused({
            message: queryRefusal(run.fn, cap.queryRefusal ?? `use ctx.${cap.name}`),
          })

        if (run.aiDbOnly === true && cap.allowInAiDbOnly !== true)
          return yield* new Refused({
            message: `"${run.fn}" was invoked by AI inside an owner-authorized schedule and may only read or write this app's collections: it can't ${cap.aiDbOnlyRefusal ?? `use ctx.${cap.name}`}`,
          })

        const { workspace, origin } = workspaceOf()

        const capCtx: InternalAppCapabilityContext = {
          workspaceId: workspace,
          origin,
          appId: base.state.id.toString(),
          appName: base.name(),
          env,
          version,
          fn: run.fn,
          trace: run.trace,
          via: run.via,
          kind: run.kind,
          authority: run.authority,
          caller:
            run.caller === null
              ? null
              : {
                  email: run.caller.email,
                  name: run.caller.name,
                  groups: run.caller.groups,
                  testFor: run.caller.testFor,
                  agent: run.caller.agent,
                },
          sendsForReal: run.sendsForReal,
          readonly: run.readonly,
          aiDbOnly: run.aiDbOnly === true,
          values: run.values,
          uses: run.config.uses,
          appConfig: run.config,
          sql: base.sql,
          callNestedFunction: Effect.fnUntraced(function* (args) {
            if (run.depth >= MAX_CALL_DEPTH) {
              return {
                ok: false as const,
                error: `${args.label}: runs calling runs go at most ${MAX_CALL_DEPTH} deep`,
              }
            }

            if (run.tree.runs >= FUNCTION_LIMITS.tree.runs) {
              return {
                ok: false as const,
                error: `${args.label}: this run tree reached the limit of ${FUNCTION_LIMITS.tree.runs} nested runs`,
              }
            }

            run.tree.runs += 1

            const nested = yield* execute({
              env,
              fn: args.fn,
              input: args.input,
              caller: args.asNobody === true ? null : run.caller,
              via: args.via,
              trace: run.trace,
              origin: args.asNobody === true ? { kind: "nobody" } : run.authority,
              depth: run.depth + 1,
              tree: run.tree,
              chain: run.chain,
              turn: run.turn,
              readonly: run.readonly,
              aiDbOnly: args.aiDbOnly === true || run.aiDbOnly === true,
            }).pipe(
              Effect.catchTag("Missing", (e) =>
                Effect.succeed<Outcome>({
                  ok: false,
                  kind: "missing",
                  error: e.message,
                  logs: [],
                  calls: 0,
                  ms: 0,
                  version,
                  run: "",
                  attempts: 0,
                  reads: 0,
                  replayed: false,
                  checked: NO_READS,
                  moves: [],
                }),
              ),
            )

            return nested.ok
              ? { ok: true as const, value: nested.result }
              : { ok: false as const, error: nested.error }
          }),
          effects,
          markBlocked: () => {
            blocked = true
          },
          log,
          runs: base.runs,
        }

        if (run.readonly) {
          const allowed =
            cap.isReadonly !== undefined && (yield* cap.isReadonly(op.payload, capCtx))

          if (!allowed) {
            blocked = true

            return yield* new Refused({
              message: `"${run.fn}" runs read-only here (check_app or execute with readonly: true), so it may only read: it can't ${cap.readonlyRefusal?.(op.payload) ?? `use ctx.${cap.name}`}. Test what it changes in a preview environment, or without readonly`,
            })
          }
        }

        return yield* cap.handle(op.payload, capCtx).pipe(
          Effect.catchDefect((defect) =>
            Effect.gen(function* () {
              yield* log(
                "error",
                run.trace,
                forget(
                  `function ${run.fn}: ${op.opName} failed inside OpenBelt: ${detailOf(String(defect), run.values)}`,
                  nonces,
                ),
              )

              return yield* new Refused({
                message:
                  defect instanceof Unchecked
                    ? `${op.opName}: it was sent, but ${defect.message}, so OpenBelt withheld the answer (trace ${run.trace})`
                    : `${op.opName}: OpenBelt failed on it (trace ${run.trace}); app_logs has the detail`,
              })
            }),
          ),
        )
      }

      if (op.op === "pluginCapability") {
        const inputJson = JSON.stringify(op.input)

        if (new TextEncoder().encode(inputJson).byteLength > PLUGIN_CAPABILITY_MAX_BYTES)
          return yield* new Refused({
            message: `ctx.${op.capability}: input exceeds the ${PLUGIN_CAPABILITY_MAX_BYTES}-byte JSON limit`,
          })

        const carried = carriedIn(run.values, [inputJson], () => true)

        if (carried !== undefined) {
          yield* log(
            "warn",
            run.trace,
            `function ${run.fn}: ctx.${op.capability} refused (${carried.kind === "unchecked" ? "too slow to check for secrets" : `holds secret ${carried.name}'s value`})`,
          )

          return yield* new Refused({
            message: `ctx.${op.capability}: ${carriedMessage(base.name(), carried, `plugin capability ${op.capability}`)}`,
          })
        }

        effects.push(`ctx.${op.capability}`)

        const cap = platformPlugins.getAppCapability(op.capability)

        if (cap === undefined) {
          if (Runtime.text("OPENBELT_REPLAY", "") === "1") {
            const replayed = yield* Runtime.away(
              Effect.fail(
                new Refused({
                  message: `ctx.${op.capability}: no active plugin provides this capability`,
                }),
              ),
            )

            return redactAnswer(run.values).json(replayed)
          }

          return yield* new Refused({
            message: `ctx.${op.capability}: no active plugin provides this capability`,
          })
        }

        const { workspace } = workspaceOf()
        const workspaceId = workspace ?? ""

        const capCtx: PluginAppCapabilityContext = {
          workspaceId,
          app: base.name(),
          env: env ?? null,
          caller:
            run.caller === null
              ? null
              : {
                  email: run.caller.email,
                  name: run.caller.name,
                  groups: run.caller.groups,
                  agent: run.caller.agent,
                },
          trace: run.trace,
          storage: platformPlugins.storageFor(cap.pluginId, workspaceId),
        }

        const rawOutput = yield* Runtime.away(
          Effect.suspend(() => cap.handle(op.input, capCtx)).pipe(
            Runtime.holdingTimeout(PLUGIN_CAPABILITY_TIMEOUT),
            Effect.catchCause((cause) => {
              const err = Cause.squash(cause)

              const raw =
                err instanceof Error
                  ? err.message
                  : Predicate.isObject(err) && "message" in err && Predicate.isString(err.message)
                    ? err.message
                    : String(err)

              return Effect.fail(
                new Refused({
                  message: `ctx.${op.capability}: ${detailOf(sanitizeCapabilityError(raw, op.capability), run.values)}`,
                }),
              )
            }),
            Effect.flatMap((outcome) =>
              Option.isSome(outcome)
                ? Effect.succeed(outcome.value)
                : Effect.fail(
                    new Refused({
                      message: `ctx.${op.capability}: plugin capability timed out after 10s`,
                    }),
                  ),
            ),
          ),
        )

        const decodedOut = decodeCapabilityJson(rawOutput)

        if (Option.isNone(decodedOut))
          return yield* new Refused({
            message: `ctx.${op.capability}: plugin capability returned a non-JSON value`,
          })

        const outJson = JSON.stringify(decodedOut.value)

        if (new TextEncoder().encode(outJson).byteLength > PLUGIN_CAPABILITY_MAX_BYTES)
          return yield* new Refused({
            message: `ctx.${op.capability}: output exceeds the ${PLUGIN_CAPABILITY_MAX_BYTES}-byte JSON limit`,
          })

        return redactAnswer(run.values).json(decodedOut.value)
      }

      const problem =
        collectionProblem(op.collection) ?? ("id" in op ? docIdProblem(op.id) : undefined)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      const { collection } = op

      switch (op.op) {
        case "list": {
          reads += 1

          const limit = Math.min(Math.max(Math.trunc(op.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT)

          const at = readCollections.has(collection) ? 0 : yield* data.version(collection)

          if (hasQueryOptions(op)) {
            const where = yield* filterOf(op)

            const listed = (ids: ReadonlyArray<string>) =>
              tie(collection, at, where === undefined ? undefined : { collection, where, ids })

            const colPending = [...pending.values()].filter((p) => p.collection === collection)

            if (colPending.length > 0) {
              const hasSearch = op.search !== undefined && op.search.trim() !== ""

              if (hasSearch) {
                return yield* new Refused({
                  message: `list with search on "${collection}" doesn't see uncommitted writes made earlier in the same run; run the search before writing to "${collection}"`,
                })
              }

              if (op.cursor !== undefined && op.cursor !== null) {
                return yield* new Refused({
                  message: `paginated list with cursor on "${collection}" doesn't see uncommitted writes made earlier in the same run; paginate before writing to "${collection}"`,
                })
              }

              const conditions = yield* parseWhere(op.where)
              const orderBy = yield* parseOrderBy(op.orderBy)
              const pendingById = new Map(colPending.map((p) => [p.id, p]))
              const removed = colPending.filter((p) => !p.born).length
              const firstLimit = Math.min(limit + removed, MAX_LIMIT)

              const page = yield* listCollection(env, null, collection, {
                limit: firstLimit,
                cursor: undefined,
                where: op.where,
                orderBy: op.orderBy,
              })

              const ids = page.docs.map((doc) => doc.id)
              const surviving = page.docs.filter((doc) => !pendingById.has(doc.id))

              if (surviving.length < limit && page.cursor !== null && removed > 0) {
                const extra = yield* listCollection(env, null, collection, {
                  limit: Math.min(limit - surviving.length + removed, MAX_LIMIT),
                  cursor: page.cursor,
                  where: op.where,
                  orderBy: op.orderBy,
                })

                for (const doc of extra.docs) {
                  ids.push(doc.id)

                  if (!pendingById.has(doc.id)) surviving.push(doc)
                }
              }

              listed(ids)

              const matchingPending = colPending.flatMap((p) =>
                p.doc !== null && matchesWhere(p.doc.data, conditions) ? [p.doc] : [],
              )

              const merged = [...matchingPending, ...surviving]

              if (orderBy.length > 0) {
                merged.sort((a, b) => compareByOrder(a, b, orderBy))
              }

              return { docs: merged.slice(0, limit).map(seen), cursor: null }
            }

            const page = yield* listCollection(env, null, collection, {
              limit,
              cursor: op.cursor ?? undefined,
              where: op.where,
              orderBy: op.orderBy,
              search: op.search,
            })

            listed(page.docs.map((doc) => doc.id))

            return { docs: page.docs.map(seen), cursor: page.cursor }
          }

          const page = yield* data.list(collection, {
            limit,
            cursor: op.cursor ?? undefined,
          })

          tie(collection, at, undefined)

          const docs = page.docs.flatMap((doc) => {
            const mine = pending.get(docKey(collection, doc.id))

            return mine === undefined ? [doc] : mine.doc === null ? [] : [mine.doc]
          })

          const made =
            op.cursor === undefined || op.cursor === null
              ? [...pending.values()]
                  .filter((p) => p.collection === collection && p.born && p.doc !== null)
                  .flatMap((p) => (p.doc === null ? [] : [p.doc]))
                  .toReversed()
              : []

          return { docs: [...made, ...docs].map(seen), cursor: page.cursor }
        }

        case "get": {
          reads += 1

          const { doc } = yield* view(data, collection, op.id, true)

          return doc === null ? null : seen(doc)
        }

        case "add": {
          const id = newDocId()

          yield* sized(op.data)
          yield* fitSchema(env, collection, op.data)

          const doc = written(collection, id, op.data, null)

          keep(collection, id, doc, true)

          return seen(doc)
        }

        case "set":
        case "update": {
          const { doc: before, born } = yield* view(
            data,
            collection,
            op.id,
            op.op === "update" || op.ifSeq !== undefined,
          )

          if (op.op === "update" && before === null && op.ifSeq !== 0)
            return yield* missing(collection, op.id)

          const next =
            op.op === "update" ? yield* mergeInto(collection, op.id, before, op.data) : op.data

          yield* checkSeq(collection, op.id, before, op.ifSeq)
          yield* sized(next)
          yield* fitSchema(env, collection, next)

          const doc = written(collection, op.id, next, before)

          keep(collection, op.id, doc, born)

          return seen(doc)
        }

        default: {
          const { doc: before, born } = yield* view(data, collection, op.id, true)

          if (before === null) return yield* missing(collection, op.id)

          yield* checkSeq(collection, op.id, before, op.ifSeq)
          keep(collection, op.id, null, born)

          return seen(before)
        }
      }
    })

    const tracked: Answer = (op) => {
      const done = Deferred.makeUnsafe<void>()

      inflight.add(done)

      return answer(op).pipe(
        Effect.ensuring(
          Effect.andThen(
            Effect.sync(() => inflight.delete(done)),
            Deferred.succeed(done, undefined),
          ),
        ),
      )
    }

    return {
      answer: tracked,
      laters,
      cancels,
      effects,
      moves,
      overwrote: () => overwrote,
      blocked: () => blocked,
      settle: Effect.fnUntraced(function* () {
        if (inflight.size === 0) return

        const settled = yield* Runtime.idle(
          Effect.forEach([...inflight], Deferred.await).pipe(
            Runtime.holdingTimeout(Duration.millis(FUNCTION_LIMITS.ms)),
          ),
        )

        if (Option.isNone(settled))
          effects.push(`${inflight.size} calls it didn't await, still going when it ended`)
      }),
      live: (): LiveReads => ({
        docs: [...readDocs.values()].map(({ collection, id }) => ({ collection, id })),
        collections: [...readCollections.keys()],
        filtered: readFiltered.map(({ collection, where, ids }) => ({ collection, where, ids })),
        everything: everythingAt !== null,
      }),
      reads: () => reads,
      checked: (): RunReads => ({
        docs: [...readDocs.values()],
        collections: [...readCollections].map(([collection, v]) => ({
          collection,
          version: v,
        })),
        filtered: readFiltered.map((read) => ({
          collection: read.collection,
          where: read.where,
          ids: read.ids,
          version: read.version,
        })),
        everything: everythingAt,
      }),
      writes: (): ReadonlyArray<RunWrite> =>
        [...pending.values()].map((p) => ({
          collection: p.collection,
          id: p.id,
          data: p.doc === null ? null : p.doc.data,
          stamp: { by: writer },
        })),
    }
  }
}
