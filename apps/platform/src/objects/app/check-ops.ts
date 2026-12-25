import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { checkOf, headerOf } from "./hooks.ts"
import {
  ANONYMOUS,
  type AppFile,
  aiEnabledOf,
  aiWebSearchOf,
  type CollectionDetail,
  type CollectionSummary,
  contractOf,
  crossOriginIsolatedOf,
  type Doc,
  type FunctionDetail,
  type LogLine,
  Refused,
  secretsOf as declaredSecrets,
} from "@openbelt/model"
import {
  REMIX_CHUNK,
  REMIX_CHUNK_DOCS,
  REMIXES_KEPT,
  REMIXES_SHOWN,
  type RemixDocs,
  type RemixRecord,
  type RemixRef,
  type RemixSource,
} from "./remix.ts"
import type { SkillEntry } from "../../lib/skills.ts"
import { refusedSignedOut } from "@openbelt/model/rules"
import { settingsOf } from "./versions.ts"
import type { AppBase, AppDataAccess, AppSchedules, AppShots } from "./context.ts"
import {
  type Dataset,
  decodeOpenbeltJson,
  level,
  type LogRow,
  PANEL_LOGS,
  type Reader,
  REMIX_PAGE,
} from "./shared.ts"

export type CheckOpsDeps = {
  readonly access: () => AppDataAccess
  readonly shots: () => AppShots
  readonly schedules: () => AppSchedules
  readonly summaries: (
    data: Dataset,
    version?: string,
  ) => Effect.Effect<Array<CollectionSummary>, never, Runtime.HoldingTurn>
  readonly details: (
    reader: Reader | null,
  ) => Effect.Effect<Array<CollectionDetail>, never, Runtime.HoldingTurn>
  readonly functionDetails: () => Effect.Effect<Array<FunctionDetail>, never, Runtime.HoldingTurn>
  readonly skills: () => Effect.Effect<Array<SkillEntry>, never, Runtime.HoldingTurn>
  readonly mayRead: (
    env: string | undefined,
    reader: Reader,
    doc: Doc,
  ) => Effect.Effect<boolean, never, Runtime.HoldingTurn>
  readonly readable: (
    env: string | undefined,
    reader: Reader,
    docs: ReadonlyArray<Doc>,
  ) => Effect.Effect<Array<Doc>, never, Runtime.HoldingTurn>
  readonly remixReading: (
    reader: Reader,
  ) => Effect.Effect<
    { readonly whole: Array<string>; readonly judged: Array<string> },
    never,
    Runtime.HoldingTurn
  >
  readonly storageFull: (
    trace: string,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn>
}

const BROWSER_ERRORS_SHOWN = 5

export const openCheckOps = (base: AppBase, deps: CheckOpsDeps) => {
  const { sql, kv, name, appUsage, envVersion, environments, sealed, hookSecrets } = base

  const studioSnapshot = Effect.fn("AppDO.studioSnapshot")(function* (env: string) {
    const { versions } = deps.access()
    const live = yield* versions.live()
    const previewVersion = (yield* envVersion(env)) ?? null
    const activeVersion = previewVersion ?? live?.version ?? null
    const active = activeVersion === null ? undefined : yield* versions.get(activeVersion)

    return {
      liveVersion: live?.version ?? null,
      previewVersion,
      files: [...(active?.files.keys() ?? [])].toSorted(),
    }
  })

  const logs = Effect.fn("AppDO.logs")(function* (trace: string | undefined, limit: number) {
    const rows = yield* (
      trace === undefined
        ? yield* sql.exec<LogRow>(
            "SELECT at, level, trace, message FROM logs ORDER BY id DESC LIMIT ?",
            limit,
          )
        : yield* sql.exec<LogRow>(
            "SELECT at, level, trace, message FROM logs WHERE trace = ? ORDER BY id DESC LIMIT ?",
            trace,
            limit,
          )
    ).toArray()

    const app = name()

    return rows.map((r): LogLine => ({
      at: r.at,
      level: level(r.level),
      trace: r.trace,
      app,
      message: r.message,
    }))
  })

  /** What browsers people opened `env` in (or live, before it has a version) reported about the version it's on, newest first. */
  const browserErrors = Effect.fn("AppDO.browserErrors")(function* (env: string) {
    const { versions } = deps.access()
    const preview = yield* envVersion(env)
    const version = preview ?? (yield* versions.live())?.version

    if (version === undefined) return []

    const seenIn = `, version ${version}, ${preview === undefined ? "live" : `preview ${env}`})`

    const rows = yield* (yield* sql.exec<{ message: string }>(
      `SELECT message FROM logs WHERE level = 'error' AND message LIKE 'browser error on %'
        AND substr(message, -length(?1)) = ?1 AND instr(message, '(check' || ?1) = 0
        GROUP BY message ORDER BY MAX(id) DESC LIMIT ${BROWSER_ERRORS_SHOWN}`,
      seenIn,
    )).toArray()

    return rows.map((row) => row.message)
  })

  const info = Effect.fn("AppDO.info")(function* (reader: Reader | null) {
    const { versions, envData } = deps.access()
    const schedules = deps.schedules()
    const current = yield* versions.live()
    const stored = yield* sealed.status()
    const read = yield* versions.config()
    const config = settingsOf(read)
    const listedSecrets = declaredSecrets(config)

    return {
      title: config.title ?? null,
      version: current?.version ?? null,
      deployedAt: current?.deployedAt ?? null,
      promotedAt: current?.promotedAt ?? null,
      files: [...(current?.files.keys() ?? [])].toSorted(),
      storage: yield* versions.storageUsage(),
      limits: base.appLimits.effective(),
      unreadable: read.kind === "unreadable" ? read.problem : null,
      collections: yield* deps.details(reader),
      functions: yield* deps.functionDetails(),
      webhooks: yield* Effect.forEach(Object.entries(config.webhooks ?? {}), ([fn, hook]) =>
        Effect.map(hookSecrets.get(fn, undefined), (secret) => {
          const check = checkOf(hook)

          return {
            function: fn,
            path: `_hook/${fn}`,
            verify: hook.verify,
            header: headerOf(check),
            secret:
              check.kind === "none"
                ? "none: anyone may POST it"
                : check.kind === "callback"
                  ? "none: only the signed links its functions make (ctx.webhooks.url) are run"
                  : hook.secret !== undefined
                    ? stored.has(hook.secret)
                      ? `the app secret ${hook.secret}, set ${stored.get(hook.secret)?.at}`
                      : `the app secret ${hook.secret}, not set yet: set_secret gives the link where a person pastes the sender's signing secret (deliveries are refused until then)`
                    : secret === undefined
                      ? "none yet: webhook_secret makes it (deliveries are refused until then)"
                      : `made ${secret.at}; webhook_secret with rotate: true makes a new one`,
            refused: hookSecrets.refusals(fn, undefined),
          }
        }),
      ),
      secrets: [...new Set([...listedSecrets.keys(), ...stored.keys()])].toSorted().map((n) => ({
        name: n,
        about: listedSecrets.get(n)?.for ?? null,
        hosts:
          [...(listedSecrets.get(n)?.hosts ?? [])].length === 0
            ? null
            : [...(listedSecrets.get(n)?.hosts ?? [])],
        set: stored.has(n),
        at: stored.get(n)?.at ?? null,
      })),
      network: [...(config.network ?? [])],
      ai: aiEnabledOf(config) ? { webSearch: aiWebSearchOf(config) } : (false as const),
      skills: (yield* deps.skills()).map((s) => ({
        uri: s.uri,
        name: s.frontmatter.name,
        description: s.frontmatter.description,
        files: s.resources.length,
      })),
      uses: Object.entries(config.uses ?? {}).map(([connection, why]) => ({ connection, why })),
      usage: yield* appUsage.summary(),
      later: (yield* (yield* sql.exec<{
        env: string
        fn: string
        at: number
        next_at: number
        key: string
        attempts: number
        max_retries: number
        state: string
        last_error: string | null
      }>(
        "SELECT env, fn, at, next_at, key, attempts, max_retries, state, last_error FROM laters ORDER BY next_at ASC, at ASC LIMIT 20",
      )).toArray()).map((r) => ({
        function: r.fn,
        at: new Date(r.next_at > 0 ? r.next_at : r.at).toISOString(),
        key: r.key,
        env: r.env === "" ? null : r.env,
        attempts: r.attempts,
        maxRetries: r.max_retries,
        state: r.state === "retrying" ? ("retrying" as const) : ("pending" as const),
        lastError: r.last_error,
      })),
      schedules: yield* schedules.list(),
      environments: yield* Effect.forEach(yield* environments(), ({ env, version }) =>
        Effect.map(
          Effect.flatMap(envData(env), (data) => deps.summaries(data, version)),
          (collections) => ({ env, version, collections }),
        ),
      ),
      versions: yield* versions.history(),
    }
  })

  /** The home page's picture of it, as app_picture sends it (base64 WebP), or null before the first is taken (booked here, as
   *  the home page's ask books one). */
  const picture = Effect.fn("AppDO.picture")(function* (
    theme: "light" | "dark",
    callerOrigin?: string,
  ) {
    const shots = deps.shots()
    const taken = yield* shots.get()

    if (taken === undefined) {
      yield* shots.missing(base.repairOrigin(callerOrigin))

      return null
    }

    yield* shots.outdated()

    const dark = theme === "dark" ? taken.dark : undefined

    return {
      image: (dark ?? taken.image).toBase64(),
      theme: dark === undefined ? ("light" as const) : ("dark" as const),
      version: taken.version,
      at: taken.at,
    }
  })

  const inventory = Effect.fn("AppDO.inventory")(function* () {
    const { live, versions } = deps.access()
    const docs = (yield* live.counts()).reduce((sum, c) => sum + c.docs, 0)
    const page = (yield* versions.live())?.files.get("index.html")

    return {
      version: versions.liveName() ?? null,
      docs,
      serves: page !== undefined && (yield* versions.body(page.hash)) !== undefined,
    }
  })

  /**
   * What the app's panel in its frame shows (frame.ts): its live version and whether it's public, and with `full` (its owner
   * or an admin is looking) its last versions, preview environments, collections and newest log lines.
   */
  const panel = Effect.fn("AppDO.panel")(function* (full: boolean, previewEnv?: string) {
    const { live, versions } = deps.access()
    const current = yield* versions.live()
    const settings = settingsOf(yield* versions.config())
    const previewVersion = previewEnv === undefined ? undefined : yield* envVersion(previewEnv)

    const previewSettings =
      previewVersion === undefined ? undefined : settingsOf(yield* versions.config(previewVersion))

    const isolated =
      previewSettings !== undefined
        ? crossOriginIsolatedOf(previewSettings)
        : current !== undefined && crossOriginIsolatedOf(settings)

    const shown = {
      live:
        current === undefined
          ? null
          : {
              version: current.version,
              at: current.promotedAt ?? current.deployedAt,
              by: current.promotedBy ?? current.deployedBy,
            },
      published: current !== undefined && settings.public !== undefined,
      crossOriginIsolated: isolated,
    }

    if (!full) return { ...shown, details: null }

    return {
      ...shown,
      details: {
        public: settings.public ?? null,
        functions: Object.keys(settings.functions ?? {}).filter(
          (fn) => contractOf(settings, fn)?.internal !== true,
        ),
        versions: yield* versions.history(),
        environments: yield* environments(),
        collections: (yield* deps.summaries(live)).map((c) => ({
          name: c.name,
          docs: c.docs,
          lastWrite: c.lastWrite,
          writable: c.writable,
          ruled: c.rules !== null,
          refusesVisitors: c.rules === null ? [] : refusedSignedOut(c.rules),
        })),
        logs: yield* logs(undefined, PANEL_LOGS),
        usage: yield* appUsage.stats(),
      },
    }
  })

  /** What the app's store page lists about it: the connections it uses, its schedules, its data and how many versions. */
  const storeFacts = Effect.fn("AppDO.storeFacts")(function* (manage: boolean) {
    const { live, versions } = deps.access()
    const settings = settingsOf(yield* versions.config())

    // What it keeps and runs is for whoever manages it, as in its panel; everyone sees what it connects to.
    const collections = manage ? yield* deps.summaries(live) : []
    const scheduled = manage ? yield* deps.schedules().list() : []

    return {
      // Its pages' connections ("tools": "github.list_pull_requests") and its functions' ("uses"), each once.
      uses: [
        ...new Set([
          ...Object.keys(settings.tools ?? {}).map((tool) => tool.split(".")[0] ?? tool),
          ...Object.keys(settings.uses ?? {}),
        ]),
      ],
      runs: scheduled.map((s) => ({
        fn: s.function,
        cron: s.cron,
        lastOk: s.last?.ok ?? null,
        lastError: s.last?.error ?? null,
        lastAt: s.last?.at ?? null,
      })),
      collections: collections.length,
      docs: collections.reduce((n, c) => n + c.docs, 0),
    }
  })

  /**
   * What a remix of this app copies (remix.ts), for `reader`: the live version's files by hash (openbelt.json whole, without its
   * "public": a remix starts as its remixer's own, not public), and how many documents of each collection `reader` may read,
   * all of which come across in chunks (remixDocs). Another workspace's person reads as the public does, so an app that isn't
   * public gives them nothing (null).
   */
  const remixSource = Effect.fn("AppDO.remixSource")(function* (reader: Reader) {
    const { live, versions } = deps.access()
    const current = yield* versions.live()
    const settings = settingsOf(yield* versions.config())

    // To the public an app that isn't public is no app: null, which its asker words as it does one that isn't there.
    if (reader.audience === "public" && (current === undefined || settings.public === undefined))
      return null

    if (current === undefined)
      return yield* new Refused({
        message: "it has no live version yet, so there's nothing to remix",
        said: "It has no live version yet, so there's nothing to remix.",
      })

    const files: Array<AppFile> = []
    const refs: Array<RemixRef> = []

    for (const [path, entry] of [...current.files].toSorted(([a], [b]) => a.localeCompare(b))) {
      if (path !== "openbelt.json") {
        const external = yield* versions.isExternal(entry.hash)

        const ref: RemixRef = external
          ? { path, hash: entry.hash, size: entry.size, store: "external" }
          : { path, hash: entry.hash, size: entry.size }

        refs.push(ref)
        continue
      }

      const [kept] = (yield* versions.contents(current.version, [path], undefined)).files

      const parsed = kept?.content === undefined ? Option.none() : decodeOpenbeltJson(kept.content)

      if (Option.isNone(parsed)) {
        if (kept !== undefined)
          files.push(
            kept.content === undefined
              ? { path, base64: kept.base64 ?? "" }
              : { path, content: kept.content },
          )
        continue
      }

      const { public: _public, ...rest } = parsed.value

      files.push({ path, content: `${JSON.stringify(rest, null, 2)}\n` })
    }

    const reading = yield* deps.remixReading(reader)
    const collections: Array<{ collection: string; docs: number }> = []

    for (const collection of reading.whole) {
      const [row] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM docs_live WHERE collection = ? AND gone = 0",
        collection,
      )).toArray()

      if ((row?.n ?? 0) > 0) collections.push({ collection, docs: row?.n ?? 0 })
    }

    for (const collection of reading.judged) {
      let docs = 0
      let cursor: string | undefined | null = undefined

      while (cursor !== null) {
        const page: { readonly docs: ReadonlyArray<Doc>; readonly cursor: string | null } =
          yield* live.list(collection, { limit: REMIX_PAGE, cursor })

        docs += (yield* deps.readable(undefined, reader, page.docs)).length
        cursor = page.cursor
      }

      if (docs > 0) collections.push({ collection, docs })
    }

    return {
      files,
      refs,
      sourceWorkspace: base.workspaceId(),
      sourceAppId: base.state.id.toString(),
      collections: collections.toSorted((a, b) => a.collection.localeCompare(b.collection)),
      description: settings.description,
      functions: Object.keys(settings.functions ?? {}),
      secrets: [...declaredSecrets(settings).keys()],
    } satisfies RemixSource
  })

  /** A remix's chunk of the live version's files' bytes (remix.ts REMIX_CHUNK), by hash. */
  const remixBlobs = (hashes: ReadonlyArray<string>) => deps.access().versions.blobsOut(hashes)

  /** A remix's chunk of bytes, written here before the remix's first deploy names them. */
  const blobsIn = (chunk: ReadonlyArray<{ readonly hash: string; readonly base64: string }>) =>
    deps.access().versions.blobsIn(chunk)

  /**
   * A remix's next chunk of the documents `reader` may read, after seq `after`, oldest first (remix.ts RemixDocs). A collection
   * whose read rule doesn't look at the document is copied by SQLite alone; one whose rule does has each document judged
   * here first. Another workspace's person gets each document with no author.
   */
  const remixDocs = Effect.fn("AppDO.remixDocs")(function* (reader: Reader, after: number) {
    const { live } = deps.access()
    const reading = yield* deps.remixReading(reader)
    const anonymous = reader.audience === "public"
    const limits = { maxBytes: REMIX_CHUNK, maxDocs: REMIX_CHUNK_DOCS }

    if (reading.judged.length === 0)
      return yield* live.remixRows(reading.whole, after, limits, anonymous)

    const judged = new Set(reading.judged)
    const chunk = yield* live.remixDocs([...reading.whole, ...reading.judged], after, limits)

    const kept = yield* Effect.filter(chunk.docs, (doc) =>
      judged.has(doc.collection) ? deps.mayRead(undefined, reader, doc) : Effect.succeed(true),
    )

    const rows = kept.map((doc) =>
      anonymous
        ? [
            doc.collection,
            doc.id,
            JSON.stringify(doc.data),
            ANONYMOUS.author,
            ANONYMOUS.name,
            ANONYMOUS.author,
            doc.created,
            doc.updated,
          ]
        : [
            doc.collection,
            doc.id,
            JSON.stringify(doc.data),
            doc.author,
            doc.authorName,
            doc.updatedBy,
            doc.created,
            doc.updated,
          ],
    )

    return {
      rows: JSON.stringify(rows),
      n: rows.length,
      last: chunk.last,
    } satisfies RemixDocs
  })

  /** A remix's chunk of documents (remixDocs), written here as they were there. */
  const remixDocsIn = Effect.fn("AppDO.remixDocsIn")(function* (chunk: RemixDocs, trace: string) {
    const { live } = deps.access()
    const full = yield* deps.storageFull(trace)

    if (full !== undefined) return yield* new Refused({ message: full })

    return yield* live.remixIn(chunk.rows, chunk.n, trace)
  })

  /** Someone remixed this app: it counts the remix and keeps it among its newest (its panel's Remixes). Told twice, kept once. */
  const remixed = (remix: RemixRecord) =>
    Effect.sync(() => {
      const kept = kv.get<ReadonlyArray<RemixRecord>>("remixes") ?? []

      if (kept.some((r) => r.id === remix.id)) return

      kv.put("remixes", [remix, ...kept].slice(0, REMIXES_KEPT))
      kv.put("remixCount", (kv.get<number>("remixCount") ?? 0) + 1)
    })

  /** Remixes of this app that are gone (deleted where they were): no longer kept or counted. */
  const remixesGone = (ids: ReadonlyArray<string>) =>
    Effect.sync(() => {
      const kept = kv.get<ReadonlyArray<RemixRecord>>("remixes") ?? []
      const left = kept.filter((r) => !ids.includes(r.id))

      if (left.length === kept.length) return

      kv.put("remixes", left)
      kv.put(
        "remixCount",
        Math.max(0, (kv.get<number>("remixCount") ?? 0) - (kept.length - left.length)),
      )
    })

  /** How many times this app was remixed, and its newest remixes. */
  const remixes = () =>
    Effect.sync(() => ({
      count: kv.get<number>("remixCount") ?? 0,
      newest: (kv.get<ReadonlyArray<RemixRecord>>("remixes") ?? []).slice(0, REMIXES_SHOWN),
    }))

  return {
    logs,
    info,
    studioSnapshot,
    browserErrors,
    picture,
    inventory,
    panel,
    storeFacts,
    remixSource,
    remixBlobs,
    blobsIn,
    remixDocs,
    remixDocsIn,
    remixed,
    remixesGone,
    remixes,
  }
}
