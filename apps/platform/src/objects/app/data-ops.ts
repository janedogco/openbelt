import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { typeOf } from "@openbelt/model/contracts"
import type { ListRange } from "./data.ts"
import { sizeOf } from "../../lib/files.ts"
import { hasQueryOptions } from "./indexes.ts"
import {
  type Actor,
  type AppConfig,
  type ChangePage,
  collectionIndexesOf,
  collectionLineOf,
  collectionSchemaOf,
  collectionSearchOf,
  type CollectionDetail,
  type CollectionSummary,
  Denied,
  type Doc,
  envDataset,
  type FunctionContract,
  type FunctionSummary,
  Missing,
  Refused,
} from "@openbelt/model"
import { type Audience, exposes } from "../../lib/public.ts"
import {
  aggregateReadScope,
  deniedBy,
  judge,
  matchKey,
  PUBLIC_RULE,
  publicDenial,
  VISITORS_CANT,
  queryReadPushdown,
  UNREADABLE,
  unreadableDenial,
} from "@openbelt/model/rules"
import { settingsOf } from "./versions.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import {
  type Asked,
  CHANGES_BYTES,
  type Dataset,
  meOf,
  publicReads,
  type Reader,
  SAMPLE_SCAN,
  sampleOf,
  toPage,
  workspaceStub,
} from "./shared.ts"
import { openDataFileOps } from "./data-ops-files.ts"
import { openDataWriteOps } from "./data-ops-write.ts"

export type DataOpsDeps = {
  readonly access: () => AppDataAccess
  readonly bookSweep: () => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly scheduleSweep: (graceMs: number) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly functionsOf: (
    version: string | undefined,
  ) => Effect.Effect<Array<FunctionSummary>, never, Runtime.HoldingTurn>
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

export const openDataOps = (base: AppBase, deps: DataOpsDeps) => {
  const {
    state,
    sql,
    name,
    workspaceId,
    log,
    changeWaiters,
    cancelWaiter,
    opened,
    envVersion,
    fullLogged,
  } = base

  const QUOTA_CACHE_MS = 10_000
  const QUOTA_HEADROOM = 64 * 1024
  let reported = { bytes: -1, at: 0, workspace: 0 }
  let untrackedBytes = 0

  const storageFull: (
    trace: string,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn> = Effect.fnUntraced(function* (
    trace: string,
  ) {
    const { live } = deps.access()
    const limits = Runtime.dataLimits
    const appCap = base.appLimits.data().bytes
    const now = Date.now()
    const free = yield* Effect.promise(Runtime.dataDiskFree)

    if (
      reported.bytes >= 0 &&
      now - reported.at < QUOTA_CACHE_MS &&
      (free === undefined || free >= limits.floor) &&
      (appCap === 0 || reported.bytes + QUOTA_HEADROOM < appCap) &&
      (limits.workspace === 0 || reported.workspace + QUOTA_HEADROOM < limits.workspace)
    ) {
      return undefined
    }

    const used = Effect.map(
      Effect.flatMap(
        sql.exec<{ n: number }>(
          "SELECT (page_count - freelist_count) * page_size AS n FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()",
        ),
        (rows) => rows.toArray(),
      ),
      ([row]) => row?.n ?? 0,
    )

    const before = yield* used

    const compacted =
      (appCap > 0 && before >= appCap) ||
      (limits.workspace > 0 && reported.workspace >= limits.workspace)
        ? yield* Effect.map(
            Effect.forEach([live, ...opened.values()], (d) => d.compact()),
            (counts) => counts.reduce((a, b) => a + b, 0),
          )
        : 0

    const bytes = compacted > 0 ? yield* used : before
    const workspace = workspaceId()

    if (compacted > 0)
      yield* log(
        "info",
        trace,
        `at its data cap: dropped ${compacted} deleted documents' last versions (${sizeOf(before)} → ${sizeOf(bytes)}); pages reconnecting from before reload`,
      )

    if (workspace !== undefined)
      reported = {
        bytes,
        at: Date.now(),
        workspace: yield* workspaceStub(workspace).dataUsage(state.id.toString(), bytes),
      }
    else reported = { bytes, at: Date.now(), workspace: 0 }
    untrackedBytes = 0

    const full =
      free !== undefined && free < limits.floor
        ? {
            why: "disk",
            message: `the server's disk has ${sizeOf(free)} free, and writes stop ${sizeOf(limits.floor)} before it fills (OPENBELT_DATA_DISK_FLOOR_MB). Nothing was written; deleting still works. Ask whoever runs OpenBelt to free space.`,
          }
        : appCap > 0 && bytes >= appCap
          ? {
              why: "app",
              message: `"${name()}" holds ${sizeOf(bytes)} of data, the most an app may (${sizeOf(appCap)}, OPENBELT_DATA_APP_MB). Nothing was written: delete documents it no longer needs (deleting always works), or keep less per document.`,
            }
          : limits.workspace > 0 && reported.workspace >= limits.workspace
            ? {
                why: "workspace",
                message: `the workspace's apps hold ${sizeOf(reported.workspace)} of data, the most a workspace may (${sizeOf(limits.workspace)}, OPENBELT_DATA_WORKSPACE_MB). Nothing was written: delete documents its apps no longer need (deleting always works).`,
              }
            : undefined

    if (full === undefined) return undefined

    Runtime.recordRefused("storage", full.why)

    const minute = Math.floor(Date.now() / 60_000)

    if (fullLogged.get(full.why) !== minute) {
      fullLogged.set(full.why, minute)
      yield* log("warn", trace, `a write was refused (and others this minute): ${full.message}`)
    }

    return full.message
  })

  const storageCommit: (addedBytes?: number) => Effect.Effect<void, Refused, Runtime.HoldingTurn> =
    Effect.fnUntraced(function* (addedBytes?: number) {
      const { live } = deps.access()
      const limits = Runtime.dataLimits
      const appCap = base.appLimits.data().bytes
      const free = yield* Effect.promise(Runtime.dataDiskFree)

      if (addedBytes !== undefined && reported.bytes >= 0) {
        // Conservative 4x upper bound (row + 3 secondary indexes + page overhead) so skipping PRAGMA page_count can never cross a cap.
        const delta = Math.max(4096, addedBytes * 4)
        const projected = reported.bytes + untrackedBytes + delta
        const projectedWorkspace = reported.workspace + untrackedBytes + delta

        if (
          Date.now() - reported.at < QUOTA_CACHE_MS &&
          free !== undefined &&
          free >= limits.floor &&
          (appCap === 0 || projected < appCap) &&
          (limits.workspace === 0 || projectedWorkspace < limits.workspace)
        ) {
          untrackedBytes += delta

          return undefined
        }
      }

      const used = sql
        .exec<{ n: number }>(
          "SELECT (page_count - freelist_count) * page_size AS n FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()",
        )
        .pipe(
          Effect.flatMap((rows) => rows.toArray()),
          Effect.map(([row]) => row?.n ?? 0),
        )

      let bytes = yield* used

      if (
        (appCap > 0 && bytes > appCap) ||
        (limits.workspace > 0 && reported.workspace + bytes - reported.bytes > limits.workspace)
      ) {
        yield* Effect.forEach([live, ...opened.values()], (data) => data.compact())
        bytes = yield* used
      }

      const workspace = workspaceId()
      let message: string | undefined

      if (free === undefined || free < limits.floor)
        message =
          "the server cannot reserve disk space (OPENBELT_DATA_DISK_FLOOR_MB). Ask the operator to check disk space."
      else if (appCap > 0 && bytes > appCap)
        message = `"${name()}" would hold ${sizeOf(bytes)}, over its data cap (OPENBELT_DATA_APP_MB). Nothing was written; use a smaller batch or delete documents.`
      else if (workspace !== undefined) {
        const now = Date.now()

        const withinBudget =
          reported.bytes >= 0 &&
          bytes <= reported.bytes &&
          now - reported.at < QUOTA_CACHE_MS &&
          (limits.workspace === 0 || reported.workspace + QUOTA_HEADROOM < limits.workspace)

        if (!withinBudget) {
          const reserved = yield* workspaceStub(workspace).dataReserve(
            state.id.toString(),
            bytes,
            limits.workspace,
          )

          if (!reserved.ok)
            message =
              reserved.message ??
              `the workspace's apps hold or would hold ${sizeOf(reserved.total)}, over the workspace cap (OPENBELT_DATA_WORKSPACE_MB). Nothing was written; use a smaller batch or delete documents.`
          else {
            reported = { bytes, at: now, workspace: reserved.total }
            untrackedBytes = 0
          }
        } else {
          untrackedBytes = 0
        }
      } else {
        reported = { bytes, at: Date.now(), workspace: 0 }
        untrackedBytes = 0
      }

      if (message !== undefined) {
        Runtime.recordRefused("storage", "commit")

        return yield* new Refused({ message, code: "storage_full" })
      }

      return undefined
    })

  const configOf = Effect.fnUntraced(function* (env: string | undefined) {
    const { versions, dataOf } = deps.access()
    const version = env === undefined ? undefined : yield* envVersion(env)

    const stored = yield* versions.config(version)

    if (stored.kind === "read") {
      const data = yield* dataOf(env)

      yield* data.aggregates.prune(stored.config.aggregates ?? {})
      yield* data.indexes.prune(stored.config.collections ?? {})
    }

    return stored
  })

  const readAggregate = Effect.fn("App.readAggregate")(function* (
    env: string | undefined,
    aggregateName: string,
    reader: Reader,
  ) {
    const { dataOf } = deps.access()
    const viewer = reader.audience === "public" ? null : reader.me

    if (env !== undefined && (yield* envVersion(env)) === undefined)
      return yield* new Missing({
        message: `preview environment "${env}" no longer exists; deploy the app into it again`,
      })

    const stored = yield* configOf(env)

    if (stored.kind === "unreadable") return yield* new Refused({ message: stored.problem })
    const definitions = stored.config.aggregates ?? {}

    const definition = Object.hasOwn(definitions, aggregateName)
      ? definitions[aggregateName]
      : undefined

    if (definition === undefined)
      return yield* new Missing({
        message: `aggregate "${aggregateName}" is not declared; add it to openbelt.json aggregates`,
      })

    if (reader.audience === "public" && !publicReads(stored, definition.collection))
      return yield* new Missing({
        message: `there's no aggregate "${aggregateName}" on the public host: it counts ${definition.collection}, which openbelt.json "public".collections doesn't let anyone read`,
      })

    const scope = yield* aggregateReadScope(stored.config.rules, definition.collection, {
      me: viewer,
      groups: reader.audience === "public" ? [] : reader.groups,
    })

    if (scope === undefined)
      return yield* new Refused({
        message: `aggregate "${aggregateName}" cannot evaluate this collection's read rule; use anyone, signedIn, nobody or doc.author == me, or read the source records`,
      })

    if (scope === "none")
      return {
        result: { count: 0, value: 0, approximate: false },
        collection: definition.collection,
      }
    const data = yield* dataOf(env)

    const result = yield* data.aggregates.read(
      aggregateName,
      definition,
      scope === "owner" ? viewer : null,
      () => storageCommit(),
    )

    return { result, collection: definition.collection }
  })

  const decide = Effect.fnUntraced(function* (asked: Asked, reader: Reader) {
    const { dataOf } = deps.access()
    const { env, collection, op, id, doc, newDoc } = asked
    const data = yield* dataOf(env)
    const stored = yield* configOf(env)

    if (stored.kind === "unreadable") return unreadableDenial(stored.problem)

    const published = stored.config.public

    if (reader.audience === "public") {
      if (env !== undefined || published === undefined)
        return publicDenial(
          'this version isn\'t public: only the live version with a "public" block is',
        )

      if (!exposes(published, collection, op))
        return publicDenial(
          `it doesn't list "${op}" for ${collection} (anyone may ${Object.hasOwn(published.collections ?? {}, collection) ? (published.collections?.[collection] ?? []).join(", ") : "do nothing"} there)`,
        )
    }

    return yield* judge(stored.config.rules, collection, op, {
      me: reader.audience === "public" ? null : reader.me,
      groups: reader.audience === "public" ? [] : reader.groups,
      id,
      doc,
      newDoc,
      lookup: (other, key) => data.get(other, key),
    })
  })

  const mayRead = Effect.fnUntraced(function* (env: string | undefined, reader: Reader, doc: Doc) {
    const asked: Asked = {
      env,
      collection: doc.collection,
      op: "read",
      id: doc.id,
      doc,
      newDoc: null,
    }

    return (yield* decide(asked, reader)) === undefined
  })

  const summaries = Effect.fnUntraced(function* (data: Dataset, version?: string) {
    const { versions } = deps.access()
    const config = settingsOf(yield* versions.config(version))
    const described = config.collections ?? {}
    const rules = config.rules ?? {}
    const writable = new Set(config.writable ?? [])
    const counts = new Map((yield* data.counts()).map((c) => [c.name, c]))
    const named = [...Object.keys(described), ...Object.keys(rules)]

    const names = [
      ...new Set([...counts.keys(), ...named.filter((key) => !key.endsWith("*"))]),
    ].toSorted()

    return names.map((collection): CollectionSummary => {
      const ruled = matchKey(rules, collection)

      const entry = matchKey(described, collection)?.value
      const exactEntry = Object.hasOwn(described, collection) ? described[collection] : undefined
      const schema = collectionSchemaOf(entry)
      const declaredIndexes = collectionIndexesOf(exactEntry)
      const declaredSearch = collectionSearchOf(exactEntry)

      let summary: CollectionSummary = {
        name: collection,
        about: entry === undefined ? null : collectionLineOf(entry),
        docs: counts.get(collection)?.docs ?? 0,
        lastWrite: counts.get(collection)?.lastWrite ?? null,
        writable: writable.has(collection),
        rules: ruled === undefined ? null : { key: ruled.key, ...ruled.value },
      }

      if (schema !== undefined) summary = { ...summary, holds: typeOf(schema) }

      if (declaredIndexes.length > 0) summary = { ...summary, indexes: declaredIndexes }

      if (declaredSearch.length > 0) summary = { ...summary, search: declaredSearch }

      return summary
    })
  })

  /**
   * How a remix for `reader` reads each collection of the live data (decide's verdict, ahead of the documents): whole, when its
   * read rule doesn't look at the document, so SQLite copies all of it; judged, when the rule reads each document; left out,
   * when `reader` never may.
   */
  const remixReading = Effect.fnUntraced(function* (reader: Reader) {
    const { live } = deps.access()
    const stored = yield* configOf(undefined)
    const whole: Array<string> = []
    const judged: Array<string> = []

    if (stored.kind === "unreadable") return { whole, judged }

    const { rules, public: published } = stored.config

    for (const { name: collection } of yield* summaries(live)) {
      if (
        reader.audience === "public" &&
        (published === undefined || !exposes(published, collection, "read"))
      )
        continue

      const rule = rules === undefined ? undefined : matchKey(rules, collection)?.value.read.trim()

      if (
        rule === undefined ||
        rule === "anyone" ||
        rule === "true" ||
        (rule === "signedIn" && reader.audience === "workspace")
      )
        whole.push(collection)
      else if (rule !== "nobody" && rule !== "false") judged.push(collection)
    }

    return { whole, judged }
  })

  /**
   * What changed in a collection after `since` (leave it out: from now), waiting up to waitMs for a change when there's none
   * yet. The wait gives the object's turn up, so writes go on meanwhile. A reader sees only what the rules let it read; null
   * (an agent over MCP, like collection_list) sees everything.
   */
  const changesFor = Effect.fnUntraced(function* (
    env: string | undefined,
    ask: {
      readonly collection: string
      readonly since: number | undefined
      readonly waitMs: number
      readonly limit: number
      readonly waiterId?: string | undefined
      readonly viewer?: string | null | undefined
      readonly via?: string | undefined
    },
    reader: Reader | null,
  ) {
    const { dataOf } = deps.access()
    const data = yield* dataOf(env)
    const dataset = env === undefined ? "live" : envDataset(env)

    const waiterViewer =
      ask.viewer !== undefined
        ? ask.viewer
        : reader !== null && reader.audience === "workspace"
          ? reader.me
          : null

    const waiterAudience: Audience =
      reader !== null && reader.audience === "public" ? "public" : "workspace"

    const waiterVia = ask.via ?? "page"

    const reset =
      ask.since !== undefined &&
      (ask.since > data.seq() || (ask.since > 0 && ask.since < data.resetAt()))

    const deadline = Date.now() + ask.waitMs

    let since = reset ? 0 : (ask.since ?? data.seq())

    for (;;) {
      const page = yield* data.changes(ask.collection, since, {
        limit: ask.limit,
        maxBytes: CHANGES_BYTES,
      })

      const shown =
        reader === null
          ? page.changes
          : yield* Effect.filter(page.changes, (change) => mayRead(env, reader, change.doc))

      const left = deadline - Date.now()

      if (shown.length > 0 || left <= 0) {
        const result: ChangePage = { changes: shown.map(toPage), cursor: page.cursor }

        return reset ? { ...result, reset: true as const } : result
      }

      since = page.cursor

      // Registered before the turn is given up, so a change committed while this waits for its turn back still wakes it.
      const woken = Promise.withResolvers<"change" | "cancelled" | "revoked">()

      const waiter = {
        id: ask.waiterId,
        dataset,
        collection: ask.collection,
        viewer: waiterViewer,
        audience: waiterAudience,
        via: waiterVia,
        wake: (reason: "change" | "cancelled" | "revoked") => woken.resolve(reason),
      }

      changeWaiters.add(waiter)

      const reason = yield* Runtime.idle(
        Effect.promise(async () => {
          let timer: ReturnType<typeof setTimeout> | undefined

          const outcome = await Promise.race([
            woken.promise,
            new Promise<"timeout">((resolve) => {
              timer = setTimeout(() => resolve("timeout"), left)
            }),
          ])

          clearTimeout(timer)

          return outcome
        }),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            changeWaiters.delete(waiter)
          }),
        ),
      )

      switch (reason) {
        case "revoked":
          return yield* new Denied({
            message: "access to this app changed while watching its changes",
            rule: "revoked",
            hint: "Sign in again or reopen the app to keep watching changes",
          })

        case "cancelled":
          if (data.seq() === since) {
            const result: ChangePage = { changes: [], cursor: since }

            return reset ? { ...result, reset: true as const } : result
          }

          break

        case "change":
        case "timeout":
          break
      }
    }
  })

  const readable = Effect.fnUntraced(function* (
    env: string | undefined,
    reader: Reader,
    docs: ReadonlyArray<Doc>,
  ) {
    return yield* Effect.filter(docs, (doc) => mayRead(env, reader, doc))
  })

  /** Each live collection, with the newest document `reader` may read as its sample (null reads everything: the owner, an admin). */
  const details = Effect.fnUntraced(function* (reader: Reader | null) {
    const { live } = deps.access()

    return yield* Effect.forEach(yield* summaries(live), (summary) =>
      Effect.gen(function* () {
        const { docs } = yield* live
          .list(summary.name, { limit: reader === null ? 1 : SAMPLE_SCAN, cursor: undefined })
          .pipe(Effect.orDie)

        const [newest] = reader === null ? docs : yield* readable(undefined, reader, docs)

        return {
          ...summary,
          sample: newest === undefined ? null : sampleOf(newest.data),
        } satisfies CollectionDetail
      }),
    )
  })

  const allow = Effect.fnUntraced(function* (
    asked: Asked & { readonly actor: Actor; readonly trace: string },
  ) {
    const { env, collection, op, id, actor, trace } = asked

    if (actor.rules === "bypass") return

    const denial = yield* decide(
      asked,
      actor.rules === "public"
        ? { audience: "public" }
        : { audience: "workspace", me: meOf(actor.writer), groups: actor.groups },
    )

    if (denial === undefined) return

    const who =
      actor.rules === "public"
        ? "anyone, on the public host"
        : (meOf(actor.writer) ?? "anonymous (nobody signed in)")

    const where = env === undefined ? "on live" : `in preview ${env}`

    yield* log(
      "info",
      trace,
      `rule denied ${op} ${collection}/${id} as ${who} ${where}: ${deniedBy(denial)}`,
    )

    yield* new Denied({
      message: `denied by ${deniedBy(denial)}`,
      rule: denial.rule,
      hint:
        denial.rule === UNREADABLE
          ? `as ${who}: deploy the app again (deploy_app) so this OpenBelt can read its openbelt.json`
          : denial.rule === PUBLIC_RULE
            ? `as ${who}: openbelt.json "public".collections lists what anyone may do in each collection; nothing else is reachable from the public host, whatever the rules say`
            : `as ${who}: openbelt.json "rules" decide who may ${op} in ${collection} (app_info shows the whole rule). Hiding a button is not security; this rule is. If this person should be allowed, change the rule.`,
      visitor: actor.rules === "public" ? VISITORS_CANT[op] : undefined,
    })
  })

  /**
   * A page of a collection as `reader` may read it: null reads everything (the owner's agent, an admin's); anyone else gets
   * what the collection's read rule gives their page.
   */
  const list = Effect.fn("AppDO.list")(function* (
    env: string | undefined,
    reader: Reader | null,
    collection: string,
    range: ListRange,
  ) {
    const { dataOf } = deps.access()
    const data = yield* dataOf(env)

    if (!hasQueryOptions(range)) {
      const page = yield* data.list(collection, range)

      return reader === null ? page : { ...page, docs: yield* readable(env, reader, page.docs) }
    }

    const stored = yield* configOf(env)

    if (stored.kind === "unreadable") return yield* new Refused({ message: stored.problem })

    const collections = stored.config.collections ?? {}
    const entry = Object.hasOwn(collections, collection) ? collections[collection] : undefined

    if (reader === null) {
      return yield* data.query({
        collection,
        entry,
        range,
        author: undefined,
        checkStorage: () => storageCommit(),
      })
    }

    if (reader.audience === "public" && !publicReads(stored, collection)) {
      return { docs: [], cursor: null }
    }

    const viewer = reader.audience === "public" ? null : reader.me

    const pushdown = yield* queryReadPushdown(stored.config.rules, collection, {
      me: viewer,
      groups: reader.audience === "public" ? [] : reader.groups,
    })

    if (pushdown.kind === "none") return { docs: [], cursor: null }

    return yield* data.query({
      collection,
      entry,
      range,
      author: pushdown.kind === "owner" ? pushdown.author : undefined,
      checkStorage: () => storageCommit(),
      allow: pushdown.kind === "judge" ? (doc) => mayRead(env, reader, doc) : undefined,
    })
  })

  const changes = (
    env: string | undefined,
    reader: Reader | null,
    ask: {
      readonly collection: string
      readonly since: number | undefined
      readonly waitMs: number
      readonly limit: number
      readonly waiterId?: string | undefined
      readonly viewer?: string | null | undefined
      readonly via?: string | undefined
    },
  ) => changesFor(env, ask, reader)

  const cancelChanges = (waiterId: string) => Effect.sync(() => cancelWaiter(waiterId))

  /** One document as `reader` may read it: null for one the read rule hides from them, as for one that isn't there. */
  const get = Effect.fn("AppDO.get")(function* (
    env: string | undefined,
    reader: Reader | null,
    collection: string,
    id: string,
  ) {
    const { dataOf } = deps.access()
    const doc = yield* (yield* dataOf(env)).get(collection, id)

    return doc === null || reader === null || (yield* mayRead(env, reader, doc)) ? doc : null
  })

  const writeOps = openDataWriteOps(base, {
    access: deps.access,
    configOf,
    allow,
    storageFull,
    functionsOf: deps.functionsOf,
    functionCode: deps.functionCode,
  })

  const fileOps = openDataFileOps(base, {
    access: deps.access,
    bookSweep: deps.bookSweep,
    scheduleSweep: deps.scheduleSweep,
  })

  return {
    storageFull,
    storageCommit,
    configOf,
    fitSchema: writeOps.fitSchema,
    readAggregate,
    decide,
    mayRead,
    summaries,
    remixReading,
    changesFor,
    readable,
    details,
    allow,
    plan: writeOps.plan,
    writeOne: writeOps.writeOne,
    writeMany: writeOps.writeMany,
    clear: writeOps.clear,
    writeProblem: writeOps.writeProblem,
    sweepFiles: fileOps.sweepFiles,
    ownedByFunctions: writeOps.ownedByFunctions,
    list,
    changes,
    cancelChanges,
    get,
    remove: writeOps.remove,
    fileMeta: fileOps.fileMeta,
    fileAdded: fileOps.fileAdded,
    fileEnv: fileOps.fileEnv,
    filesPublic: fileOps.filesPublic,
    uploadLinkUse: fileOps.uploadLinkUse,
    uploadLinkGiveBack: fileOps.uploadLinkGiveBack,
    fileRemoved: fileOps.fileRemoved,
    filesList: fileOps.filesList,
  }
}
