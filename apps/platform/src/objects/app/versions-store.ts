import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { dataLimits, dataDiskFree } from "@openbelt/runtime/data-limits"
import { recordRefused } from "@openbelt/runtime/metrics"
import { sizeOf } from "../../lib/files.ts"
import { Refused, type LogLine, type VersionEntry } from "@openbelt/model"
import {
  asText,
  CONFIG,
  type Entry,
  type Files,
  fromBase64,
  readConfig,
  sha256,
  type StoredConfig,
  type Version,
} from "./versions-config.ts"

const KEEP = 20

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

  const forget = Effect.sync(() => known.clear())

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

  const bytesOf = Effect.fnUntraced(function* (
    files: Map<string, Entry>,
    fresh: Map<string, Uint8Array>,
    path: string,
  ) {
    const entry = files.get(path)

    if (entry === undefined) return undefined

    return fresh.get(entry.hash) ?? (yield* body(entry.hash))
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

  /** Bytes of the live version's files, by hash, for a remix's chunk (base64: it crosses processes as JSON). Others are left out. */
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
   * A remix's chunk of bytes, each checked against its hash, written before the deploy that names them (refs). Its files count
   * toward this app's budget as a deploy's do: a chunk that would pass it, or the disk's floor, is refused and nothing of it kept.
   */
  const blobsIn = Effect.fn("Versions.blobsIn")(function* (
    chunk: ReadonlyArray<{ readonly hash: string; readonly base64: string }>,
  ) {
    const decoded: Array<{ readonly hash: string; readonly bytes: Uint8Array }> = []

    for (const c of chunk) {
      const bytes = fromBase64(c.base64)

      if (bytes === undefined || (yield* sha256(bytes)) !== c.hash)
        return yield* new Refused({
          message: `a remix's file (${c.hash.slice(0, 12)}) didn't arrive as it left; nothing was copied`,
        })

      decoded.push({ hash: c.hash, bytes })
    }

    yield* storage.transaction(
      Effect.gen(function* () {
        for (const d of decoded)
          yield* sql.exec("INSERT OR IGNORE INTO blobs (hash, body) VALUES (?, ?)", d.hash, d.bytes)

        const [row] = yield* (yield* sql.exec<{ n: number }>(
          "SELECT COALESCE(SUM(length(body)), 0) AS n FROM blobs",
        )).toArray()

        const held = row?.n ?? 0
        const free = yield* Effect.promise(dataDiskFree)

        const problem =
          dataLimits.versions > 0 && held > dataLimits.versions
            ? `its files are more than this app's ${sizeOf(dataLimits.versions)} budget for deploy files (OPENBELT_VERSIONS_APP_MB). Ask the operator to raise the budget.`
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
    bytesOf,
    prune,
    movedSince,
    history,
    config,
    blobsOut,
    blobsIn,
  }
})

export type VersionStore = Effect.Success<ReturnType<typeof openVersionStore>>
