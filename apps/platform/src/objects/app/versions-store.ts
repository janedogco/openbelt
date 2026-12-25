import { createHash } from "node:crypto"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { blobLimits, dataDiskFree, dataLimits } from "@openbelt/runtime/data-limits"
import { recordRefused } from "@openbelt/runtime/metrics"
import { sizeOf } from "../../lib/files.ts"
import { type AppStorageView, Refused, type LogLine, type VersionEntry } from "@openbelt/model"
import type { AppLimits } from "./limits.ts"
import {
  asText,
  CONFIG,
  type Entry,
  type Files,
  fromBase64,
  readConfig,
  type StoredConfig,
  type Version,
} from "./versions-config.ts"
import { readExternalBlobBytes, removeExternalBlobs } from "./versions-external.ts"

const KEEP = 20

const GC_BATCH = 500

export const COLUMNS =
  "version, files, kind, anchor, deployed_at, deployed_by, promoted_at, promoted_by"

type Row = {
  version: string
  files: string
  kind: string
  anchor: string | null
  deployed_at: string
  deployed_by: string
  promoted_at: string | null
  promoted_by: string | null
}

const FileList = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ path: Schema.String, hash: Schema.String, size: Schema.Number })),
)

const decodeFiles = Schema.decodeUnknownSync(FileList)

export const encodeFiles = Schema.encodeSync(FileList)

/**
 * A version's files, decoded once per stored list: every page and data request reads the live version, and decoding its list each
 * time (JSON and its schema) was about 2% of a platform's CPU under load. The list is a pure function of the stored text, and the
 * map is read-only, so one decoded copy is shared.
 */
const filesSeen = new Map<string, Files>()

const FILES_KEPT = 512

const filesOf = (text: string): Files => {
  const seen = filesSeen.get(text)

  if (seen !== undefined) return seen

  const files: Files = new Map(
    decodeFiles(text).map((f) => [f.path, { hash: f.hash, size: f.size }]),
  )

  if (filesSeen.size >= FILES_KEPT) filesSeen.delete(filesSeen.keys().next().value ?? "")

  filesSeen.set(text, files)

  return files
}

/**
 * Files' bytes by hash, for this process: a page, a function's code and openbelt.json were read from the object's database on every
 * request (a write's live queries read 8 a request). A blob's hash is of its bytes, so a kept copy is never stale, and one copy serves
 * every object that lists it (an object only asks for hashes its own versions list). Bounded by bytes, oldest first out; callers
 * read the bytes, never change them.
 */
const bodies = new Map<string, Uint8Array>()

const BODY_BYTES = 64 * 1024 * 1024

let bodyBytes = 0

const keepBody = (hash: string, bytes: Uint8Array) => {
  if (bytes.byteLength > BODY_BYTES / 8 || bodies.has(hash)) return

  bodies.set(hash, bytes)
  bodyBytes += bytes.byteLength

  for (const [oldest, kept] of bodies) {
    if (bodyBytes <= BODY_BYTES) break

    bodies.delete(oldest)
    bodyBytes -= kept.byteLength
  }
}

const toVersion = (row: Row): Version => ({
  version: row.version,
  kind: row.kind === "patch" ? "patch" : "full",
  anchor: row.anchor,
  deployedAt: row.deployed_at,
  deployedBy: row.deployed_by,
  promotedAt: row.promoted_at,
  promotedBy: row.promoted_by,
  files: filesOf(row.files),
})

type StoreHooks = {
  readonly appId: string
  readonly workspaceId: () => string | undefined
  readonly limits: AppLimits
  readonly bookBlobGc: (afterMs?: number) => Effect.Effect<void, never, HoldingTurn>
  readonly log: (
    level: LogLine["level"],
    trace: string,
    message: string,
  ) => Effect.Effect<void, never, HoldingTurn>
  readonly pinned: () => Effect.Effect<ReadonlyArray<string>, never, HoldingTurn>
}

export const openVersionStore = Effect.fnUntraced(function* (
  storage: DurableObjectStorage,
  hooks: StoreHooks,
) {
  const { sql, kv } = storage

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, body BLOB NOT NULL)`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS external_blobs (
    hash TEXT PRIMARY KEY, size INTEGER NOT NULL, deleted_at TEXT)`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS versions (
    version TEXT PRIMARY KEY, files TEXT NOT NULL, kind TEXT NOT NULL, anchor TEXT,
    deployed_at TEXT NOT NULL, deployed_by TEXT NOT NULL, promoted_at TEXT, promoted_by TEXT,
    n INTEGER NOT NULL)`)

  /**
   * The versions read since the last write to the table. Every request reads its version (its openbelt.json, rules, functions) many
   * times: a data list 23 times and a write 17, each a SQL statement through the object's queue. A version's files never change (its
   * name is their hash); its other columns change only by the writes below, which forget them, as does the end of each turn that
   * writes (deploy, promote, restore), so a version a failed deploy inserted and rolled back isn't remembered.
   */
  const known = new Map<string, Version>()

  /** Active external_blobs rows (deleted_at IS NULL), invalidated on every write or rollback via forget. */
  let externalActive: Map<string, number> | undefined

  /** Hashes currently being removed from Runtime.fileStore during sweepExternalBlobs' Runtime.away. */
  const gcDeleting = new Set<string>()
  let gcWaiter: Promise<void> | undefined

  const forget = Effect.sync(() => {
    known.clear()
    externalActive = undefined
  })

  const activeExternal = Effect.fnUntraced(function* () {
    if (externalActive !== undefined) return externalActive

    const rows = yield* (yield* sql.exec<{ hash: string; size: number }>(
      "SELECT hash, size FROM external_blobs WHERE deleted_at IS NULL",
    )).toArray()

    const map = new Map<string, number>()

    for (const r of rows) map.set(r.hash, r.size)

    externalActive = map

    return map
  })

  const isExternal = Effect.fnUntraced(function* (hash: string) {
    return (yield* activeExternal()).has(hash)
  })

  const waitForGcIfDeleting = (hashes: Iterable<string>) => {
    for (const h of hashes) {
      if (gcDeleting.has(h) && gcWaiter !== undefined) return gcWaiter
    }

    return undefined
  }

  const get = Effect.fnUntraced(function* (version: string) {
    const seen = known.get(version)

    if (seen !== undefined) return seen

    const [row] = yield* (yield* sql.exec<Row>(
      `SELECT ${COLUMNS} FROM versions WHERE version = ?`,
      version,
    )).toArray()

    if (row === undefined) return undefined

    const found = toVersion(row)

    known.set(version, found)

    return found
  })

  const liveName = () => kv.get<string>("live")

  const live = Effect.fnUntraced(function* () {
    const name = liveName()

    return name === undefined ? undefined : yield* get(name)
  })

  const next = Effect.fnUntraced(function* () {
    const [row] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COALESCE(MAX(n), 0) + 1 AS n FROM versions",
    )).toArray()

    return row?.n ?? 1
  })

  const body = Effect.fnUntraced(function* (hash: string) {
    const kept = bodies.get(hash)

    if (kept !== undefined) return kept

    const [row] = yield* (yield* sql.exec<{ body: ArrayBuffer }>(
      "SELECT body FROM blobs WHERE hash = ?",
      hash,
    )).toArray()

    if (row === undefined) return undefined

    const bytes = new Uint8Array(row.body)

    keepBody(hash, bytes)

    return bytes
  })

  /** Read bytes for either an inline SQLite blob or an external fileStore blob (outside transactions). */
  const readAny = Effect.fnUntraced(function* (hash: string) {
    const inline = yield* body(hash)

    if (inline !== undefined) return inline

    const ws = hooks.workspaceId()

    if (ws === undefined || !(yield* isExternal(hash))) return undefined

    return yield* Runtime.away(
      readExternalBlobBytes(ws, hooks.appId, hash).pipe(
        Effect.catch(() => Effect.succeed(undefined)),
      ),
    )
  })

  const bytesOf = Effect.fnUntraced(function* (
    files: Map<string, Entry>,
    fresh: Map<string, Uint8Array>,
    path: string,
  ) {
    const entry = files.get(path)

    if (entry === undefined) return undefined

    return fresh.get(entry.hash) ?? (yield* body(entry.hash))
  })

  const storageUsage = Effect.fnUntraced(function* (): Effect.fn.Return<
    AppStorageView,
    never,
    HoldingTurn
  > {
    const [inlineRow] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COALESCE(SUM(length(body)), 0) AS n FROM blobs",
    )).toArray()

    const [extRow] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COALESCE(SUM(size), 0) AS n FROM external_blobs WHERE deleted_at IS NULL",
    )).toArray()

    const inlineBytes = inlineRow?.n ?? 0
    const externalBytes = extRow?.n ?? 0

    return {
      inlineBytes,
      externalBytes,
      retainedBytes: inlineBytes + externalBytes,
    }
  })

  const markUnreferencedExternal = Effect.fnUntraced(function* () {
    const now = new Date().toISOString()

    const marked = yield* sql.exec(
      `UPDATE external_blobs SET deleted_at = ?
       WHERE deleted_at IS NULL
         AND (
           hash IN (SELECT hash FROM blobs)
           OR hash NOT IN (SELECT json_extract(f.value, '$.hash') FROM versions, json_each(versions.files) AS f)
         )`,
      now,
    )

    if ((yield* marked.rowsWritten) > 0) {
      yield* hooks.bookBlobGc()
    }
  })

  const prune = Effect.fnUntraced(function* () {
    yield* sql.exec(
      `DELETE FROM versions WHERE version NOT IN (SELECT version FROM versions ORDER BY n DESC LIMIT ?) AND version NOT IN (SELECT value FROM json_each(?))`,
      KEEP,
      JSON.stringify([liveName() ?? "", ...(yield* hooks.pinned())]),
    )
    yield* forget
    yield* sql.exec(
      `DELETE FROM blobs WHERE hash NOT IN (SELECT json_extract(f.value, '$.hash') FROM versions, json_each(versions.files) AS f)`,
    )
    yield* markUnreferencedExternal()
  })

  /** Hard-delete soft-deleted external blobs past the grace period (OPENBELT_BLOB_GC_HOURS) from Runtime.fileStore. */
  const sweepExternalBlobs = Effect.fn("Versions.sweepExternalBlobs")(function* () {
    const ws = hooks.workspaceId()

    if (ws === undefined) return 0

    const graceMs = blobLimits.gcMs
    const cutoff = new Date(Date.now() - graceMs).toISOString()

    const due = yield* (yield* sql.exec<{ hash: string }>(
      "SELECT hash FROM external_blobs WHERE deleted_at IS NOT NULL AND deleted_at <= ? ORDER BY deleted_at LIMIT ?",
      cutoff,
      GC_BATCH,
    )).toArray()

    if (due.length > 0) {
      const hashes = due.map((r) => r.hash)
      const done = Promise.withResolvers<void>()

      gcWaiter = done.promise

      for (const h of hashes) gcDeleting.add(h)

      let removed: ReadonlyArray<string> = []

      try {
        removed = yield* Runtime.away(removeExternalBlobs(ws, hooks.appId, hashes))
      } finally {
        for (const h of hashes) gcDeleting.delete(h)
        gcWaiter = undefined
        done.resolve()
      }

      for (const h of removed) {
        // Only remove rows still marked deleted: a concurrent deploy that resurrected `h` cleared deleted_at.
        yield* sql.exec("DELETE FROM external_blobs WHERE hash = ? AND deleted_at IS NOT NULL", h)
      }

      yield* forget
    }

    const [remaining] = yield* (yield* sql.exec<{ earliest: string | null }>(
      "SELECT MIN(deleted_at) AS earliest FROM external_blobs WHERE deleted_at IS NOT NULL",
    )).toArray()

    if (remaining?.earliest !== null && remaining?.earliest !== undefined) {
      const waitMs = Math.max(1000, Date.parse(remaining.earliest) + graceMs - Date.now() + 1000)

      yield* hooks.bookBlobGc(waitMs)
    }

    return due.length
  })

  const haveHashes = Effect.fn("Versions.haveHashes")(function* (hashes: ReadonlyArray<string>) {
    if (hashes.length === 0) return Array<string>()

    const jsonHashes = JSON.stringify(hashes)

    const inlineRows = yield* (yield* sql.exec<{ hash: string }>(
      "SELECT hash FROM blobs WHERE hash IN (SELECT value FROM json_each(?))",
      jsonHashes,
    )).toArray()

    // Any active or recently staged external blob (not currently being GC-deleted) counts as present.
    const extRows = yield* (yield* sql.exec<{ hash: string; deleted_at: string | null }>(
      "SELECT hash, deleted_at FROM external_blobs WHERE hash IN (SELECT value FROM json_each(?))",
      jsonHashes,
    )).toArray()

    const safetyMargin = Math.min(60_000, Math.floor(blobLimits.gcMs / 2))
    const safeCutoff = Date.now() - Math.max(0, blobLimits.gcMs - safetyMargin)
    const present = new Set<string>(inlineRows.map((r) => r.hash))

    for (const r of extRows) {
      if (gcDeleting.has(r.hash)) continue

      if (r.deleted_at === null || Date.parse(r.deleted_at) > safeCutoff) present.add(r.hash)
    }

    return hashes.filter((h) => !present.has(h))
  })

  /** Record a pre-uploaded deploy blob (staged with deleted_at = now so uncommitted uploads auto-GC). */
  const stageExternalBlob = Effect.fn("Versions.stageExternalBlob")(function* (
    hash: string,
    size: number,
  ) {
    const now = new Date().toISOString()

    yield* sql.exec(
      `INSERT INTO external_blobs (hash, size, deleted_at) VALUES (?, ?, ?)
       ON CONFLICT (hash) DO UPDATE SET size = excluded.size,
         deleted_at = CASE WHEN external_blobs.deleted_at IS NULL THEN NULL ELSE excluded.deleted_at END`,
      hash,
      size,
      now,
    )
    yield* hooks.bookBlobGc()
    yield* forget
  })

  /** Register external blobs copied into this app during a remix and enforce this app's deploy budget. */
  const externalBlobsIn = Effect.fn("Versions.externalBlobsIn")(function* (
    refs: ReadonlyArray<{ readonly hash: string; readonly size: number }>,
  ) {
    if (refs.length === 0) return 0

    const versionsCap = hooks.limits.versions().bytes

    yield* storage.transaction(
      Effect.gen(function* () {
        for (const ref of refs) {
          yield* sql.exec(
            `INSERT INTO external_blobs (hash, size, deleted_at) VALUES (?, ?, NULL)
             ON CONFLICT (hash) DO UPDATE SET size = excluded.size, deleted_at = NULL`,
            ref.hash,
            ref.size,
          )
        }

        const usage = yield* storageUsage()
        const free = yield* Effect.promise(dataDiskFree)
        const diskOnly = Runtime.fileStore.kind === "disk"

        const problem =
          versionsCap > 0 && usage.retainedBytes > versionsCap
            ? `its files are more than this app's ${sizeOf(versionsCap)} budget for deploy files (OPENBELT_VERSIONS_APP_MB). Ask the operator to raise the budget.`
            : diskOnly && (free === undefined || free < dataLimits.floor)
              ? "the server cannot reserve disk space for its files (OPENBELT_DATA_DISK_FLOOR_MB). Ask the operator to check disk space."
              : undefined

        if (problem !== undefined) {
          recordRefused("storage", "versions")
          yield* new Refused({ message: `${problem} Nothing was remixed.` })
        }
      }),
    )
    yield* forget

    return refs.length
  })

  const movedSince = Effect.fnUntraced(function* (version: string) {
    const target = yield* get(version)
    const current = yield* live()

    if (target === undefined || current === undefined) return undefined

    if (current.version === version || current.version === target.anchor) return undefined

    return {
      anchor: target.anchor,
      live: current.version,
      by: current.promotedBy ?? current.deployedBy,
      at: current.promotedAt ?? current.deployedAt,
    }
  })

  const history = Effect.fn("Versions.history")(function* () {
    const rows = yield* (yield* sql.exec<Row>(
      `SELECT ${COLUMNS} FROM versions ORDER BY n DESC LIMIT ?`,
      KEEP,
    )).toArray()

    return rows.map(toVersion).map((v): VersionEntry => ({
      version: v.version,
      kind: v.kind,
      by: v.deployedBy,
      deployedAt: v.deployedAt,
      promotedAt: v.promotedAt,
      files: v.files.size,
    }))
  })

  const configs = new Map<string, StoredConfig>()

  const config = Effect.fnUntraced(function* (version?: string) {
    const manifest = yield* version === undefined ? live() : get(version)
    const entry = manifest?.files.get(CONFIG)

    if (manifest === undefined || entry === undefined) {
      const none: StoredConfig = { kind: "read", config: {}, skipped: [] }

      return none
    }

    const cached = configs.get(entry.hash)

    if (cached !== undefined) return cached

    const bytes = yield* body(entry.hash)
    const stored = readConfig(asText(bytes ?? new Uint8Array()) ?? "", manifest.version)

    if (stored.kind === "unreadable") yield* hooks.log("error", "-", stored.problem)

    configs.set(entry.hash, stored)

    return stored
  })

  /** Bytes of the live version's inline files, by hash, for a remix's chunk (base64: crosses processes as JSON). */
  const blobsOut = Effect.fn("Versions.blobsOut")(function* (hashes: ReadonlyArray<string>) {
    const current = yield* live()
    const named = new Set([...(current?.files.values() ?? [])].map((f) => f.hash))

    const rows = yield* (yield* sql.exec<{ hash: string; body: ArrayBuffer }>(
      "SELECT hash, body FROM blobs WHERE hash IN (SELECT value FROM json_each(?))",
      JSON.stringify(hashes.filter((h) => named.has(h))),
    )).toArray()

    return rows.map((r) => ({ hash: r.hash, base64: new Uint8Array(r.body).toBase64() }))
  })

  /**
   * A remix's chunk of inline bytes, each checked against its hash, written before the deploy that names them (refs).
   */
  const blobsIn = Effect.fn("Versions.blobsIn")(function* (
    chunk: ReadonlyArray<{ readonly hash: string; readonly base64: string }>,
  ) {
    const decoded: Array<{ readonly hash: string; readonly bytes: Uint8Array }> = []

    for (const c of chunk) {
      const bytes = fromBase64(c.base64)

      if (bytes === undefined || createHash("sha256").update(bytes).digest("hex") !== c.hash)
        return yield* new Refused({
          message: `a remix's file (${c.hash.slice(0, 12)}) didn't arrive as it left; nothing was copied`,
        })

      decoded.push({ hash: c.hash, bytes })
    }

    const versionsCap = hooks.limits.versions().bytes

    yield* storage.transaction(
      Effect.gen(function* () {
        for (let i = 0; i < decoded.length; i += 64) {
          const batch = decoded.slice(i, i + 64)
          yield* sql.exec(
            `INSERT OR IGNORE INTO blobs (hash, body) VALUES ${batch.map(() => "(?, ?)").join(", ")}`,
            ...batch.flatMap((d) => [d.hash, d.bytes]),
          )
        }

        const usage = yield* storageUsage()
        const free = yield* Effect.promise(dataDiskFree)

        const problem =
          versionsCap > 0 && usage.retainedBytes > versionsCap
            ? `its files are more than this app's ${sizeOf(versionsCap)} budget for deploy files (OPENBELT_VERSIONS_APP_MB). Ask the operator to raise the budget.`
            : free === undefined || free < dataLimits.floor
              ? "the server cannot reserve disk space for its files (OPENBELT_DATA_DISK_FLOOR_MB). Ask the operator to check disk space."
              : undefined

        if (problem !== undefined) {
          recordRefused("storage", "versions")
          yield* new Refused({ message: `${problem} Nothing was remixed.` })
        }
      }),
    )

    return decoded.length
  })

  return {
    forget,
    get,
    liveName,
    live,
    next,
    body,
    readAny,
    isExternal,
    activeExternal,
    waitForGcIfDeleting,
    bytesOf,
    storageUsage,
    markUnreferencedExternal,
    prune,
    sweepExternalBlobs,
    haveHashes,
    stageExternalBlob,
    externalBlobsIn,
    movedSince,
    history,
    config,
    blobsOut,
    blobsIn,
  }
})

export type VersionStore = Effect.Success<ReturnType<typeof openVersionStore>>
