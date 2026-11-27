import * as Runtime from "../runtime/index.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as Result from "effect/Result"
import { misfit, typeOf } from "../contracts.ts"
import {
  checkSeq,
  MAX_LIMIT,
  mergeInto,
  missing,
  type PlannedWrite,
  sized,
  type Stamp,
  stampOf,
} from "../data.ts"
import { sizeOf } from "../files.ts"
import {
  type Actor,
  type AppConfig,
  type BatchWrite,
  type ChangePage,
  collectionLineOf,
  collectionProblem,
  collectionSchemaOf,
  type CollectionDetail,
  type CollectionSummary,
  Denied,
  type Doc,
  envDataset,
  type FunctionContract,
  type FunctionSummary,
  type Json,
  Missing,
  Refused,
  writeAuthority,
} from "../model.ts"
import { type Audience, exposes } from "../public.ts"
import {
  aggregateReadScope,
  deniedBy,
  judge,
  matchKey,
  PUBLIC_RULE,
  publicDenial,
  UNREADABLE,
  unreadableDenial,
} from "../rules.ts"
import { settingsOf } from "../versions.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import {
  type Asked,
  CHANGES_BYTES,
  type Dataset,
  joinHint,
  meOf,
  publicReads,
  type Reader,
  SAMPLE_SCAN,
  sampleOf,
  type Target,
  toPage,
  workspaceStub,
} from "./shared.ts"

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
    workspaceOf,
    log,
    changeWaiters,
    cancelWaiter,
    opened,
    envVersion,
    fullLogged,
  } = base

  let reported = { bytes: -1, at: 0, workspace: 0 }

  const storageFull: (
    trace: string,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn> = Effect.fnUntraced(function* (
    trace: string,
  ) {
    const { live } = deps.access()
    const limits = Runtime.dataLimits
    const free = yield* Effect.promise(Runtime.dataDiskFree)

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
      (limits.app > 0 && before >= limits.app) ||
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

    const full =
      free !== undefined && free < limits.floor
        ? {
            why: "disk",
            message: `the server's disk has ${sizeOf(free)} free, and writes stop ${sizeOf(limits.floor)} before it fills (OPENBELT_DATA_DISK_FLOOR_MB). Nothing was written; deleting still works. Ask whoever runs OpenBelt to free space.`,
          }
        : limits.app > 0 && bytes >= limits.app
          ? {
              why: "app",
              message: `"${name()}" holds ${sizeOf(bytes)} of data, the most an app may (${sizeOf(limits.app)}, OPENBELT_DATA_APP_MB). Nothing was written: delete documents it no longer needs (deleting always works), or keep less per document.`,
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

  const storageCommit: () => Effect.Effect<void, Refused, Runtime.HoldingTurn> = Effect.fnUntraced(
    function* () {
      const { live } = deps.access()
      const limits = Runtime.dataLimits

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
        (limits.app > 0 && bytes > limits.app) ||
        (limits.workspace > 0 && reported.workspace + bytes - reported.bytes > limits.workspace)
      ) {
        yield* Effect.forEach([live, ...opened.values()], (data) => data.compact())
        bytes = yield* used
      }

      const workspace = workspaceId()
      const free = yield* Effect.promise(Runtime.dataDiskFree)
      let message: string | undefined

      if (free === undefined || free < limits.floor)
        message =
          "the server cannot reserve disk space (OPENBELT_DATA_DISK_FLOOR_MB). Ask the operator to check disk space."
      else if (limits.app > 0 && bytes > limits.app)
        message = `"${name()}" would hold ${sizeOf(bytes)}, over its data cap (OPENBELT_DATA_APP_MB). Nothing was written; use a smaller batch or delete documents.`
      else if (workspace !== undefined) {
        const reserved = yield* workspaceStub(workspace).dataReserve(
          state.id.toString(),
          bytes,
          limits.workspace,
        )

        if (!reserved.ok)
          message =
            reserved.message ??
            `the workspace's apps hold or would hold ${sizeOf(reserved.total)}, over the workspace cap (OPENBELT_DATA_WORKSPACE_MB). Nothing was written; use a smaller batch or delete documents.`
      }

      if (message !== undefined) {
        Runtime.recordRefused("storage", "commit")

        return yield* new Refused({ message, code: "storage_full" })
      }

      return undefined
    },
  )

  const configOf = Effect.fnUntraced(function* (env: string | undefined) {
    const { versions, dataOf } = deps.access()
    const version = env === undefined ? undefined : yield* envVersion(env)

    const stored = yield* versions.config(version)

    if (stored.kind === "read")
      yield* (yield* dataOf(env)).aggregates.prune(stored.config.aggregates ?? {})

    return stored
  })

  /** A write's data against its collection's openbelt.json schema, if it has one: refused, naming each field that doesn't fit. */
  const fitSchema = Effect.fnUntraced(function* (
    env: string | undefined,
    collection: string,
    data: Json,
  ) {
    const stored = yield* configOf(env)

    if (stored.kind === "unreadable") return

    const schema = collectionSchemaOf(matchKey(stored.config.collections ?? {}, collection)?.value)

    const problem = schema === undefined ? undefined : misfit(schema, data, collection)

    if (problem === undefined) return

    yield* new Refused({
      message: `${problem}. openbelt.json "collections".${collection}.schema says what a document there holds: change the data to fit it, or the schema (app_info shows it as a type).`,
    })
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

    const scope = aggregateReadScope(stored.config.rules, definition.collection, viewer)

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
      const schema = collectionSchemaOf(entry)

      const summary: CollectionSummary = {
        name: collection,
        about: entry === undefined ? null : collectionLineOf(entry),
        docs: counts.get(collection)?.docs ?? 0,
        lastWrite: counts.get(collection)?.lastWrite ?? null,
        writable: writable.has(collection),
        rules: ruled === undefined ? null : { key: ruled.key, ...ruled.value },
      }

      if (schema === undefined) return summary

      return { ...summary, holds: typeOf(schema) }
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
      const woken = Promise.withResolvers<void>()
      let revoked = false

      const waiter = {
        id: ask.waiterId,
        dataset,
        collection: ask.collection,
        viewer: waiterViewer,
        audience: waiterAudience,
        via: waiterVia,
        revoke: () => {
          revoked = true
        },
        wake: () => woken.resolve(),
      }

      changeWaiters.add(waiter)

      let cancelled = false

      yield* Runtime.idle(
        Effect.promise(async () => {
          let timer: ReturnType<typeof setTimeout> | undefined

          await Promise.race([
            woken.promise,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, left)
            }),
          ])
          clearTimeout(timer)
        }),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (!changeWaiters.delete(waiter) && ask.waiterId !== undefined) cancelled = true
          }),
        ),
      )

      if (revoked) {
        return yield* new Denied({
          message: "access to this app changed while watching its changes",
          rule: "revoked",
          hint: "Sign in again or reopen the app to keep watching changes",
        })
      }

      if (cancelled && data.seq() === since) {
        const result: ChangePage = { changes: [], cursor: since }

        return reset ? { ...result, reset: true as const } : result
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
        : { audience: "workspace", me: meOf(actor.writer) },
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
    })
  })

  const plan = Effect.fnUntraced(function* (
    env: string | undefined,
    data: Dataset,
    collection: string,
    id: string,
    write: BatchWrite,
    actor: Actor,
    trace: string,
  ) {
    const before = yield* data.get(collection, id)

    if (write.op === "delete") {
      if (before === null) return yield* missing(collection, id)

      yield* allow({
        env,
        collection,
        op: "delete",
        id,
        doc: before,
        newDoc: null,
        actor,
        trace,
      })
      yield* checkSeq(collection, id, before, write.ifSeq)

      const planned: PlannedWrite = { op: "delete", id, before }

      return planned
    }

    if (write.op === "update" && before === null && write.ifSeq !== 0) {
      return yield* missing(collection, id)
    }

    const next =
      write.op === "update" ? yield* mergeInto(collection, id, before, write.patch) : write.data

    const stamp: Stamp = { by: actor.writer, author: write.author, updatedBy: write.updatedBy }

    yield* allow({
      env,
      collection,
      op: before === null ? "create" : "update",
      id,
      doc: before,
      newDoc: { id, data: next, ...stampOf(stamp, before) },
      actor,
      trace,
    })

    if (write.op !== "add") yield* checkSeq(collection, id, before, write.ifSeq)

    yield* sized(next)

    yield* fitSchema(env, collection, next)

    const planned: PlannedWrite = { op: "put", id, data: next, before, stamp }

    return planned
  })

  const writeOne = Effect.fn("AppDO.write")(function* (
    env: string | undefined,
    collection: string,
    one: BatchWrite,
    actor: Actor,
    trace: string,
  ) {
    const { dataOf } = deps.access()
    const data = yield* dataOf(env)
    const full = one.op === "delete" ? undefined : yield* storageFull(trace)

    if (full !== undefined) return yield* new Refused({ message: full })

    const id = one.op === "add" ? crypto.randomUUID() : one.id
    const planned = yield* plan(env, data, collection, id, one, actor, trace)

    const [doc] = yield* data.writeMany(
      collection,
      [planned],
      actor.writer,
      trace,
      writeAuthority(actor),
    )

    return doc ?? (yield* Effect.die("a write of one document wrote none"))
  })

  const writeMany = Effect.fn("AppDO.writeMany")(function* (
    env: string | undefined,
    collection: string,
    writes: ReadonlyArray<BatchWrite>,
    actor: Actor,
    trace: string,
  ) {
    const { dataOf } = deps.access()
    const data = yield* dataOf(env)
    const full = writes.every((w) => w.op === "delete") ? undefined : yield* storageFull(trace)

    if (full !== undefined) return yield* new Refused({ message: full })

    const first = new Map<string, number>()
    const planned: Array<PlannedWrite> = []
    const problems: Array<string> = []

    for (const [i, write] of writes.entries()) {
      const id = write.op === "add" ? crypto.randomUUID() : write.id
      const which = write.op === "add" ? `docs[${i}]` : `docs[${i}] (${id})`
      const earlier = first.get(id)

      if (earlier !== undefined) {
        problems.push(
          `${which}: docs[${earlier}] has the same id; a batch writes each document once`,
        )
        continue
      }

      first.set(id, i)

      const result = yield* Effect.result(
        plan(env, data, collection, id, write, actor, trace).pipe(
          Effect.catchTags({
            Denied: (e) => Effect.fail(`${e.message} (403): ${e.hint}`),
            Refused: (e) => Effect.fail(e.message),
            Missing: (e) => Effect.fail(e.message),
            Conflict: (e) => Effect.fail(e.message),
          }),
        ),
      )

      if (Result.isSuccess(result)) planned.push(result.success)
      else problems.push(`${which}: ${result.failure}`)
    }

    if (problems.length > 0) {
      const one = writes.length === 1

      return yield* new Refused({
        message: one
          ? (problems[0] ?? "")
          : `${problems.length} of ${writes.length} documents can't be written, so none were:\n${problems.join("\n")}`,
      })
    }

    return yield* data.writeMany(collection, planned, actor.writer, trace, writeAuthority(actor))
  })

  const clear = Effect.fn("AppDO.clear")(function* (
    env: string | undefined,
    collection: string,
    actor: Actor,
    trace: string,
  ) {
    const { dataOf } = deps.access()
    const data = yield* dataOf(env)

    if (actor.rules === "apply") {
      let cursor: string | undefined

      do {
        const page = yield* data.list(collection, { limit: MAX_LIMIT, cursor })

        for (const doc of page.docs) {
          yield* allow({
            env,
            collection,
            op: "delete",
            id: doc.id,
            doc,
            newDoc: null,
            actor,
            trace,
          })
        }

        cursor = page.cursor ?? undefined
      } while (cursor !== undefined)
    }

    return yield* data.clear(collection, actor.writer, trace, writeAuthority(actor))
  })

  const writeProblem = Effect.fnUntraced(function* (target: Target, collection: string) {
    const { versions } = deps.access()
    const here = name()

    if (target.kind === "outside") {
      return {
        code: "live_from_preview" as const,
        message: `"${here}" isn't deployed into preview environment "${target.env}", so pages there read its live data, read-only: a preview page never changes live data. To test writes to "${here}", ${joinHint(here, target.env)}`,
      }
    }

    const request = yield* HttpServerRequest
    const caller = request.headers["x-openbelt-caller"]
    const callerEnv = request.headers["x-openbelt-caller-env"]

    if (caller === undefined) {
      return {
        code: "not_writable" as const,
        message: `this write to "${here}" didn't come through an app's host, so OpenBelt can't tell which app's page sent it, and refused it: pages write from their own app's host (db.collection, or db.app("${here}") from another app)`,
      }
    }

    if (target.kind === "live" && callerEnv !== undefined) {
      return {
        code: "live_from_preview" as const,
        message: `a page in preview environment "${callerEnv}" never changes live data, and this is "${here}"'s live "${collection}". To test writes to "${here}", ${joinHint(here, callerEnv)}`,
      }
    }

    if (caller === here) return undefined

    const config = settingsOf(
      yield* versions.config(target.kind === "env" ? target.version : undefined),
    )

    if ((config.writable ?? []).includes(collection)) return undefined

    return {
      code: "not_writable" as const,
      message: `pages of "${caller}" can't change "${here}"'s "${collection}": another app's collections are read-only. To accept writes from other apps, "${here}" lists the collection in its openbelt.json: {"writable": ["${collection}"]}`,
    }
  })

  /**
   * Files no document of their app names, OPENBELT_FILES_ORPHAN_HOURS after they were uploaded: a tab closed between
   * files.put and the document's write, or a document deleted without its file. Each environment's documents are read once
   * for the file ids in them (one pass, however many files), and every unnamed file older than the grace period is deleted
   * with its bytes, and its room given back to the workspace. Then it books itself again while the app has files.
   */
  const sweepFiles: () => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fn(
    "AppDO.sweepFiles",
  )(function* () {
    const workspace = workspaceId()

    if (workspace === undefined) return

    const graceMs = Runtime.fileLimits.orphanMs
    const cutoff = new Date(Date.now() - graceMs).toISOString()

    const due = yield* (yield* sql.exec<{
      id: string
      env: string
      size: number
      name: string | null
    }>(
      "SELECT id, env, size, name FROM files WHERE created <= ? ORDER BY created LIMIT 5000",
      cutoff,
    )).toArray()

    const named = new Map<string, Set<string>>()
    const FILE_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

    for (const env of new Set(due.map((file) => file.env))) {
      const table = `docs_${env === "" ? "live" : envDataset(env)}`
      const ids = new Set<string>()

      const [exists] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?",
        table,
      )).toArray()

      if ((exists?.n ?? 0) > 0) {
        // A document names a file in its data (a field holding it, its id or its url) or as its own id (set(file.id, ...)).
        const docs = yield* (yield* sql.exec<{ id: string; data: string }>(
          `SELECT id, data FROM ${table} WHERE gone = 0`,
        )).toArray()

        for (const doc of docs)
          for (const id of [...(doc.id.match(FILE_ID) ?? []), ...(doc.data.match(FILE_ID) ?? [])])
            ids.add(id)
      }

      named.set(env, ids)
    }

    const unnamed = due.filter((file) => !(named.get(file.env)?.has(file.id) ?? false))
    const self = state.id.toString()

    for (const file of unnamed) {
      yield* sql.exec("DELETE FROM files WHERE id = ?", file.id)
      yield* Effect.tryPromise(() =>
        Runtime.fileStore.remove(`${workspace}/${self}/${file.id}`),
      ).pipe(
        Effect.tapError(() => Effect.sync(() => Runtime.recordFileStoreError("remove"))),
        Effect.ignore,
      )
      yield* log(
        "info",
        "-",
        `file deleted as unused: ${file.id}${file.name === null ? "" : ` "${file.name}"`} (${sizeOf(file.size)})${file.env === "" ? "" : ` in ${file.env}`}: no document of this app names it, ${graceMs >= 3_600_000 ? `${Math.round(graceMs / 3_600_000)} h` : `${Math.round(graceMs / 1000)} s`} or more after its upload`,
      )
    }

    if (unnamed.length > 0)
      yield* workspaceStub(workspace).filesRelease(
        self,
        unnamed.reduce((n, file) => n + file.size, 0),
      )

    Runtime.recordFilesSwept(unnamed.length)

    const [left] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM files",
    )).toArray()

    if ((left?.n ?? 0) > 0) yield* deps.scheduleSweep(graceMs)
  })

  const ownedByFunctions = Effect.fn("AppDO.ownedByFunctions")(function* (
    collection: string,
    ops: ReadonlyArray<"create" | "update" | "delete">,
    via: string,
  ) {
    const { versions } = deps.access()
    const rule = matchKey(settingsOf(yield* versions.config()).rules ?? {}, collection)?.value

    const closed = ops.filter(
      (op) => rule !== undefined && ["nobody", "false"].includes(rule[op].trim()),
    )

    if (closed.length === 0) return undefined

    const current = versions.liveName()

    if (collectionProblem(collection) !== undefined) return undefined

    const uses = new RegExp(`\\bcollection\\(\\s*["'\`]${collection}["'\`]\\s*\\)`)

    const writers =
      current === undefined
        ? []
        : yield* Effect.filter(
            (yield* deps.functionsOf(undefined)).filter((f) => f.kind === "function"),
            (f) =>
              Effect.map(
                deps.functionCode(current, f.name),
                (found) => found !== undefined && uses.test(found.code),
              ),
          )

    if (writers.length === 0) return undefined

    const named = writers.map((m) => m.name).join(", ")

    return `"${collection}" in "${name()}" is written only by its functions (its rules let nobody ${closed.join(" or ")} there), so ${via} would go around the checks they make, and OpenBelt refused it. Call the function that does this, call_function({ app: "${name()}", function: "<one of: ${named}>", input }) (app_info says what each takes); to seed or fix data, add a function that does it (e.g. "seed") and call that. In a preview environment, test data can be written directly.`
  })

  /**
   * A page of a collection as `reader` may read it: null reads everything (the owner's agent, an admin's); anyone else gets
   * what the collection's read rule gives their page.
   */
  const list = Effect.fn("AppDO.list")(function* (
    env: string | undefined,
    reader: Reader | null,
    ...args: Parameters<Dataset["list"]>
  ) {
    const { dataOf } = deps.access()
    const page = yield* (yield* dataOf(env)).list(...args)

    return reader === null ? page : { ...page, docs: yield* readable(env, reader, page.docs) }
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

  const remove = (
    env: string | undefined,
    collection: string,
    id: string,
    actor: Actor,
    trace: string,
  ) => writeOne(env, collection, { op: "delete", id }, actor, trace)

  const fileMeta = Effect.fn("AppDO.fileMeta")(function* (id: string, env = "") {
    const { workspace } = workspaceOf()

    if (workspace === undefined) return null

    const [foundFile] = yield* (yield* sql.exec<{
      id: string
      name: string | null
      type: string
      size: number
    }>("SELECT id, name, type, size FROM files WHERE id = ? AND env = ?", id, env)).toArray()

    if (foundFile === undefined) return null

    return {
      id: foundFile.id,
      name: foundFile.name,
      type: foundFile.type,
      size: foundFile.size,
      key: `${workspace}/${state.id.toString()}/${foundFile.id}`,
    }
  })

  const fileAdded = Effect.fn("AppDO.fileAdded")(function* (
    added: {
      readonly id: string
      readonly env: string
      readonly name: string | null
      readonly type: string
      readonly size: number
      readonly sha256: string
      readonly author: string
    },
    trace: string,
    took: string,
  ) {
    yield* sql.exec(
      "INSERT INTO files (id, env, name, type, size, sha256, author, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      added.id,
      added.env,
      added.name,
      added.type,
      added.size,
      added.sha256,
      added.author,
      new Date().toISOString(),
    )

    yield* deps.bookSweep()

    yield* log(
      "info",
      trace,
      `file stored: ${added.id}${added.name === null ? "" : ` "${added.name}"`} (${added.type}, ${sizeOf(added.size)}) by ${added.author}${added.env === "" ? "" : ` in ${added.env}`}, ${took}`,
    )
  })

  /** Which environment a stored file belongs to ("" for live), or null when the app has no such file. */
  const fileEnv = Effect.fn("AppDO.fileEnv")(function* (id: string) {
    const [row] = yield* (yield* sql.exec<{ env: string }>(
      "SELECT env FROM files WHERE id = ?",
      id,
    )).toArray()

    return row?.env ?? null
  })

  /** Whether the live openbelt.json lets the public host serve the app's files ("public": { "files": true }). */
  const filesPublic = Effect.fn("AppDO.filesPublic")(function* () {
    const { versions } = deps.access()

    return (
      versions.liveName() !== undefined &&
      settingsOf(yield* versions.config()).public?.files === true
    )
  })

  /**
   * Take one of an upload link's files before its bytes are stored: true while it has stored fewer than its count, counting
   * the uploads under way. Links older than an hour are cleared first: a link works 10 minutes.
   */
  const uploadLinkUse = Effect.fn("AppDO.uploadLinkUse")(function* (id: string, count: number) {
    yield* sql.exec("DELETE FROM upload_links WHERE created < ?", Date.now() - 60 * 60 * 1000)

    const [row] = yield* (yield* sql.exec<{ used: number }>(
      "SELECT used FROM upload_links WHERE id = ?",
      id,
    )).toArray()

    if ((row?.used ?? 0) >= count) return false

    yield* sql.exec(
      "INSERT INTO upload_links (id, used, created) VALUES (?, 1, ?) ON CONFLICT (id) DO UPDATE SET used = used + 1",
      id,
      Date.now(),
    )

    return true
  })

  /** An upload link's file given back when its upload didn't finish, so the link can store another. */
  const uploadLinkGiveBack = Effect.fn("AppDO.uploadLinkGiveBack")(function* (id: string) {
    yield* sql.exec("UPDATE upload_links SET used = used - 1 WHERE id = ? AND used > 0", id)
  })

  /** The file's record gone, and its size (to give back to the workspace), or null if there was none. */
  const fileRemoved = Effect.fn("AppDO.fileRemoved")(function* (
    id: string,
    by: string,
    trace: string,
    env?: string,
  ) {
    const [row] = yield* (
      env === undefined
        ? yield* sql.exec<{
            size: number
            name: string | null
            author: string
          }>("SELECT size, name, author FROM files WHERE id = ?", id)
        : yield* sql.exec<{
            size: number
            name: string | null
            author: string
          }>("SELECT size, name, author FROM files WHERE id = ? AND env = ?", id, env)
    ).toArray()

    if (row === undefined) {
      yield* log(
        "warn",
        trace,
        `file delete by ${by}: there's no file ${id} (deleted before, or never stored)`,
      )

      return { kind: "missing" as const }
    }

    const what = `${id}${row.name === null ? "" : ` "${row.name}"`} (${sizeOf(row.size)})`

    // Only whoever uploaded a file deletes it: a page's delete button for someone else's file is refused, whatever it shows.
    if (row.author !== by) {
      yield* log(
        "warn",
        trace,
        `file delete refused: ${what} was uploaded by ${row.author}, not ${by}`,
      )

      return { kind: "theirs" as const, author: row.author }
    }

    if (env === undefined) yield* sql.exec("DELETE FROM files WHERE id = ?", id)
    else yield* sql.exec("DELETE FROM files WHERE id = ? AND env = ?", id, env)

    yield* log("info", trace, `file deleted: ${what} by ${by}`)

    return { kind: "deleted" as const, size: row.size }
  })

  const filesList = Effect.fn("AppDO.filesList")(function* (env: string | undefined) {
    return yield* (yield* sql.exec<{
      id: string
      env: string
      name: string | null
      type: string
      size: number
      sha256: string
      author: string
      created: string
    }>(
      env === undefined
        ? "SELECT * FROM files ORDER BY created DESC"
        : "SELECT * FROM files WHERE env = ? ORDER BY created DESC",
      ...(env === undefined ? [] : [env]),
    )).toArray()
  })

  return {
    storageFull,
    storageCommit,
    configOf,
    fitSchema,
    readAggregate,
    decide,
    mayRead,
    summaries,
    remixReading,
    changesFor,
    readable,
    details,
    allow,
    plan,
    writeOne,
    writeMany,
    clear,
    writeProblem,
    sweepFiles,
    ownedByFunctions,
    list,
    changes,
    cancelChanges,
    get,
    remove,
    fileMeta,
    fileAdded,
    fileEnv,
    filesPublic,
    uploadLinkUse,
    uploadLinkGiveBack,
    fileRemoved,
    filesList,
  }
}
