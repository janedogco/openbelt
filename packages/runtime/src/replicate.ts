// Backups of every object's SQLite off the machine (OPENBELT_BACKUP_URL): file:///<dir>, or s3://<bucket>/<prefix>?endpoint=<url>
// with OPENBELT_BACKUP_KEY_ID and OPENBELT_BACKUP_SECRET (Backblaze B2, MinIO, any S3). Each database thread sends a file's new WAL
// frames after every commit and, when it opens, closes or changed in the last few minutes, a snapshot of it (localdb-worker.ts).
// This process gathers them and uploads one batch every OPENBELT_BACKUP_SECONDS (1): one PUT a second however many files changed,
// and no listing while it runs. Litestream watched each file on its own: at 20,000 files it held 8.6 GB and 120,000 open files,
// uploaded nothing, and listed each file's copy every 17 s (about $3,000 a month of B2 class C calls). A batch nothing needs any more
// (every file in it has a newer snapshot) is deleted. Each start takes a base (backUpAll): every file once, from a copy, after which
// every batch made before the copy is deleted, the ones an earlier process left included, so the bucket holds about the data once
// plus what changed since. Asynchronous: a commit never waits for the upload, so losing the machine loses at most the last interval
// or so. `bun run data restore-backup` puts the files back (runtime/backups.ts).
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { gzip } from "node:zlib"
import { Database } from "bun:sqlite"
import { S3Client } from "bun"
import { Schema } from "effect"
import { say } from "./observe.ts"
import { positive } from "./settings.ts"
import { copyNamespaces, namespacesOf } from "./snapshot.ts"

/** One piece from a database thread: a file's new WAL frames, or the file whole. */
export type Piece = {
  readonly db: string
  readonly cls: string
  readonly name: string
  /** wakes: a wake file's rows as JSON (backUpAll), for the objects whose snapshots don't name them. */
  readonly kind: "frames" | "snapshot" | "wakes"
  readonly time: number
  readonly pageSize: number | undefined
  /** WAL generation salt (hex) and byte range covered by these frames, or folded into a base snapshot. */
  readonly walSalt?: string
  readonly walOffset?: number
  readonly walEnd?: number
  readonly data: Uint8Array
}

const WAL_HEADER = 32

const FRAME_HEADER = 24

/** The active WAL generation salt and committed end byte offset in `walPath`, or undefined when empty/absent. */
export const readWalTip = (
  walPath: string,
): { readonly walSalt: string; readonly walEnd: number } | undefined => {
  let fd: number

  try {
    fd = openSync(walPath, "r")
  } catch {
    return undefined
  }

  try {
    const size = fstatSync(fd).size

    if (size < WAL_HEADER) return undefined

    const header = Buffer.alloc(WAL_HEADER)

    readSync(fd, header, 0, WAL_HEADER, 0)

    const pageSize = header.readUInt32BE(8)

    if (pageSize < 512) return undefined

    const walSalt = header.subarray(16, 24).toString("hex")
    const length = size - WAL_HEADER

    if (length <= 0) return undefined

    const body = Buffer.alloc(length)

    readSync(fd, body, 0, length, WAL_HEADER)

    const frame = FRAME_HEADER + pageSize
    let end = 0

    for (let at = 0; at + frame <= length; at += frame) {
      if (body.subarray(at + 8, at + 16).toString("hex") !== walSalt) break

      if (body.readUInt32BE(at + 4) !== 0) end = at + frame
    }

    return end === 0 ? undefined : { walSalt, walEnd: WAL_HEADER + end }
  } finally {
    closeSync(fd)
  }
}

const WakeRowSchema = Schema.Struct({
  key: Schema.String,
  cls: Schema.String,
  name: Schema.String,
  at: Schema.Number,
})

/** A wake file's row (actor.ts wakeRow), as backUpAll sends a wake file's rows. */
export type WakeRow = typeof WakeRowSchema.Type

export const WakeRows = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(WakeRowSchema)))

/** An object's soonest job (jobs.ts __jobs), null with none. */
export const SoonestJob = Schema.decodeUnknownSync(Schema.NullOr(Schema.Number))

/** Where batches go: put, get, list, delete by name. */
export type Store = {
  readonly put: (name: string, data: Uint8Array) => Promise<void>
  readonly get: (name: string) => Promise<Uint8Array>
  readonly list: () => Promise<ReadonlyArray<string>>
  readonly delete: (name: string) => Promise<void>
}

export const storeOf = (url: string): Store => {
  if (url.startsWith("file://")) {
    const dir = new URL(url).pathname

    return {
      put: async (name, data) => {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, `.${name}.partial`), data)
        renameSync(join(dir, `.${name}.partial`), join(dir, name))
      },
      get: async (name) => new Uint8Array(readFileSync(join(dir, name))),
      list: async () => {
        try {
          return readdirSync(dir).filter((name) => !name.startsWith("."))
        } catch {
          return []
        }
      },
      delete: async (name) => rmSync(join(dir, name), { force: true }),
    }
  }

  const parsed = new URL(url)
  const prefix = parsed.pathname.replace(/^\/+/, "").replace(/\/*$/, "/").replace(/^\/$/, "")

  const endpoint = parsed.searchParams.get("endpoint")
  const region = parsed.searchParams.get("region")

  const client = new S3Client({
    bucket: parsed.hostname,
    ...(endpoint === null ? {} : { endpoint }),
    ...(region === null ? {} : { region }),
    accessKeyId: process.env["OPENBELT_BACKUP_KEY_ID"] ?? "",
    secretAccessKey: process.env["OPENBELT_BACKUP_SECRET"] ?? "",
  })

  return {
    put: async (name, data) => {
      await client.write(`${prefix}${name}`, data)
    },
    get: async (name) => await client.file(`${prefix}${name}`).bytes(),
    list: async () => {
      const names: Array<string> = []
      let token: string | undefined

      do {
        // oxlint-disable-next-line no-await-in-loop -- pages in order
        const page = await client.list({
          prefix,
          ...(token === undefined ? {} : { continuationToken: token }),
        })

        for (const item of page.contents ?? []) names.push(item.key.slice(prefix.length))

        token = page.isTruncated === true ? page.nextContinuationToken : undefined
      } while (token !== undefined)

      return names
    },
    delete: async (name) => {
      await client.delete(`${prefix}${name}`)
    },
  }
}

// A batch: gzip of records, each a u32 header length, its JSON header, a u32 data length and the data.

type Header = Omit<Piece, "data"> & { readonly seq: number }

const pack = (pieces: ReadonlyArray<Piece & { readonly seq: number }>) => {
  const parts: Array<Uint8Array> = []

  for (const { data, ...header } of pieces) {
    const json = Buffer.from(JSON.stringify(header))
    const lengths = Buffer.alloc(4)

    lengths.writeUInt32BE(json.length)
    parts.push(lengths, json)

    const size = Buffer.alloc(4)

    size.writeUInt32BE(data.length)
    parts.push(size, data)
  }

  return Buffer.concat(parts)
}

/** A batch's records, from the batch gunzipped: each one's data a view of `raw`. */
export const records = (raw: Buffer): Array<Header & { readonly data: Uint8Array }> => {
  const out: Array<Header & { readonly data: Uint8Array }> = []

  for (let at = 0; at < raw.length;) {
    const headerLength = raw.readUInt32BE(at)
    // SAFETY: pack wrote this JSON from a Header.
    const header = JSON.parse(raw.subarray(at + 4, at + 4 + headerLength).toString()) as Header

    at += 4 + headerLength

    const dataLength = raw.readUInt32BE(at)

    out.push({ ...header, data: raw.subarray(at + 4, at + 4 + dataLength) })
    at += 4 + dataLength
  }

  return out
}

/** A batch's name: when it was made, so names sort in time order, and which process made it. */
const batchName = (at: number, seq: number) =>
  `${String(at).padStart(14, "0")}-${hostname()}-${process.pid}-${seq}.batch`

/** When a batch was made, from its name; undefined for a name batchName didn't make. */
const madeAt = (name: string) => {
  const found = /^(\d{14})-.+\.batch$/.exec(name)

  return found === null ? undefined : Number(found[1])
}

const url = process.env["OPENBELT_BACKUP_URL"] ?? ""

export const backingUp = url !== ""

const SECONDS = positive("OPENBELT_BACKUP_SECONDS", 1)

/** How often a file that changed gets a snapshot, at the most: a restore replays at most this long of its frames. */
export const SNAPSHOT_SECONDS = positive("OPENBELT_BACKUP_SNAPSHOT_SECONDS", 300)

let pending: Array<Piece & { readonly seq: number }> = []

const zip = promisify(gzip)

let seq = 0

let batches = 0

/** The batches this process made that something may still need, oldest first, and the files each holds. */
const kept: Array<{ readonly name: string; readonly dbs: ReadonlySet<string> }> = []

/** The batch each file's newest snapshot is in. */
const newestSnapshot = new Map<string, string>()

/** What this process sent, said once a minute: what a bucket charges for (puts, deletes, bytes) and how far behind it is. */
const sent = { puts: 0, deletes: 0, bytes: 0, pieces: 0, failures: 0, slowestMs: 0 }

export const collect = (piece: Piece) => {
  startUploading()
  pending.push({ ...piece, seq: seq++ })
}

/** Whether `data` holds at least one object SQLite file (ignoring wake files and other dotfiles). */
const hasObjectFiles = (data: string): boolean => {
  for (const namespace of namespacesOf(data)) {
    const dir = join(data, namespace)

    for (const file of readdirSync(dir))
      if (file.endsWith(".sqlite") && !file.startsWith(".")) return true
  }

  return false
}

/**
 * Refuse to start on an empty data directory when the backup bucket already holds batches (a new volume, OPENBELT_DATA wrong):
 * letting the platform serve would create empty objects, upload them over the backup, and wipe the bucket on the next start.
 * When the data directory already holds object files (a normal restart or after `restore-backup`), returns at once without listing.
 */
export const checkBackupStart = async (data: string) => {
  if (!backingUp || hasObjectFiles(data)) return

  const existing = await storeOf(url).list()

  if (existing.length > 0)
    throw new Error(
      `backup: ${data} holds no object file, but the backup bucket already has ${existing.length} batches; refusing to start so the bucket is not overwritten or wiped (start on the existing data directory, or restore first: data restore-backup)`,
    )
}

/**
 * The base: every file in the data directory once, then every batch made before it deleted (the supervisor, at each start, beside the
 * processes). A file only goes out when opened, and most of 20,000 objects sleep for days, so without a base their newest snapshot
 * would stay in batches an earlier process made, which nothing else deletes. It reads a copy taken under the snapshot lock
 * (snapshot.ts), so the processes write on meanwhile: each file's snapshot is stamped with the moment before the copy, and what a
 * process captured after it is newer, so a restore lays it over the base (frames are pages, so one the copy already held is written
 * again, unchanged). The wake files' rows go with it, since an object never opened since doesn't say which object it is. Batches of
 * about 32 MB, gzipped off the event loop. Nothing is deleted unless the whole base went up: a start that fails or stops leaves the
 * bucket as it was, and the next base deletes what it left.
 */
export const backUpAll = async (data: string) => {
  if (!backingUp) return

  const began = performance.now()
  const store = storeOf(url)
  const copied = join(data, `.backup-base-${process.pid}`)
  let batch: Array<Piece & { readonly seq: number }> = []
  const wakesPieces: Array<Piece & { readonly seq: number }> = []
  let size = 0
  let files = 0
  let made = 0

  // A copy a stopped start left, and the marker the base once kept (it was taken only once per bucket).
  for (const left of existsSync(data) ? readdirSync(data) : [])
    if (left.startsWith(".backup-base")) rmSync(join(data, left), { recursive: true, force: true })

  const flush = async () => {
    if (batch.length === 0) return

    const body = await zip(pack(batch))

    await store.put(batchName(Date.now(), made++), body)
    batch = []
    size = 0
  }

  const startedAt = Date.now()
  let copiedAt = startedAt

  try {
    copiedAt = copyNamespaces(data, copied)

    for (const namespace of namespacesOf(copied)) {
      const dir = join(copied, namespace)

      for (const file of readdirSync(dir)) {
        if (file.startsWith(".wakes-") && file.endsWith(".sqlite")) {
          const wakes = new Database(join(dir, file), { readonly: true })
          const rows = wakes.query("SELECT key, cls, name, at FROM wakes").all()

          wakes.close()
          wakesPieces.push({
            db: join(namespace, file),
            cls: "",
            name: "",
            kind: "wakes",
            time: copiedAt,
            pageSize: undefined,
            data: new Uint8Array(Buffer.from(JSON.stringify(rows))),
            seq: seq++,
          })
          continue
        }

        if (!file.endsWith(".sqlite") || file.startsWith(".")) continue

        const path = join(dir, file)
        const walPath = `${path}-wal`
        const tip = existsSync(walPath) ? readWalTip(walPath) : undefined

        // The copy of a file a process has open has a WAL: opening the copy recovers it, and the checkpoint folds it in.
        if (existsSync(walPath)) {
          const db = new Database(path)

          db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
          db.close()
        }

        const bytes = new Uint8Array(readFileSync(path))

        batch.push({
          db: join(namespace, file),
          cls: "",
          name: "",
          kind: "snapshot",
          time: copiedAt,
          pageSize: undefined,
          ...(tip === undefined ? {} : { walSalt: tip.walSalt, walEnd: tip.walEnd }),
          data: bytes,
          seq: seq++,
        })
        files++
        size += bytes.length

        // oxlint-disable-next-line no-await-in-loop -- one batch at a time
        if (size > 32 * 1024 * 1024) await flush()
      }
    }

    // A base of no object file is either a first-ever start or a wrong/empty data directory: never upload an empty wakes-only batch
    // and never delete existing batches in the bucket.
    if (files === 0) {
      const before = (await store.list()).filter((name) => (madeAt(name) ?? startedAt) < startedAt)

      if (before.length > 0)
        say(
          "error",
          `backup: ${data} holds no object file; the bucket's ${before.length} older batches kept (start on the data they back up, or restore it: data restore-backup)`,
        )

      return
    }

    batch.push(...wakesPieces)
    await flush()
  } finally {
    rmSync(copied, { recursive: true, force: true })
  }

  // Every batch made before the copy began: whatever it held for a file, the base holds that or newer.
  const before = (await store.list()).filter((name) => (madeAt(name) ?? startedAt) < startedAt)
  let next = 0

  await Promise.all(
    Array.from({ length: 16 }, async () => {
      for (let i = next++; i < before.length; i = next++)
        // oxlint-disable-next-line no-await-in-loop -- 16 at a time
        await store.delete(before[i] ?? "")
    }),
  )

  say(
    "info",
    `backup: a base of ${files} files in ${made} batches; ${before.length} older batches deleted`,
    {
      ms: Math.round(performance.now() - began),
    },
  )
}

/** Delete the batches no file needs: each file in it has a snapshot in a later batch, and none has its newest snapshot in it. */
const prune = async (store: Store) => {
  const order = new Map(kept.map((k, i) => [k.name, i]))
  const homes = new Set(newestSnapshot.values())

  const done = kept.filter(
    (k, i) =>
      !homes.has(k.name) &&
      [...k.dbs].every((db) => (order.get(newestSnapshot.get(db) ?? "") ?? -1) > i),
  )

  for (const k of done) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, few
    await store.delete(k.name).catch(() => undefined)
    sent.deletes++
    kept.splice(kept.indexOf(k), 1)
  }
}

let uploading = false

/** The uploader, from the first piece on (a platform process's; never the supervisor's or a script's). */
const startUploading = () => {
  if (uploading || !backingUp) return

  uploading = true

  const store = storeOf(url)
  let busy = false
  let failures = 0
  /** Batch names whose PUT threw ambiguously (e.g. dropped response after store): deleted once their replacement lands. */
  const maybeOrphans: Array<string> = []

  const upload = async () => {
    if (busy || pending.length === 0) return

    busy = true

    const taking = pending

    pending = []

    const name = batchName(Date.now(), batches++)

    try {
      const began = performance.now()
      // Off the event loop: a big file's snapshot took seconds to gzip, and every request to the process waited meanwhile.
      const batch = await zip(pack(taking))

      await store.put(name, batch)
      sent.puts++
      sent.bytes += batch.length
      sent.pieces += taking.length
      sent.slowestMs = Math.max(sent.slowestMs, Math.round(performance.now() - began))
      failures = 0
      kept.push({ name, dbs: new Set(taking.map((p) => p.db)) })

      for (const p of taking) if (p.kind === "snapshot") newestSnapshot.set(p.db, name)

      if (maybeOrphans.length > 0) {
        const stale = maybeOrphans.splice(0)

        for (const orphan of stale) {
          // oxlint-disable-next-line no-await-in-loop -- few, cleanup after recovery
          await store.delete(orphan).catch(() => undefined)
          sent.deletes++
        }
      }

      await prune(store)
    } catch (error) {
      // Sent again with the next batch: nothing is dropped, the loss window only grows meanwhile.
      pending = [...taking, ...pending]
      failures++
      sent.failures++

      // If the response dropped after the store wrote `name`, remember it so the succeeding replacement cleans it up.
      const rawStatus =
        error instanceof Error && "statusCode" in error ? error.statusCode : undefined

      const status = Number.isInteger(rawStatus) ? Number(rawStatus) : 0

      if ((status === 0 || status >= 500) && maybeOrphans.length < 64) maybeOrphans.push(name)

      if (failures === 1 || failures % 30 === 0)
        say("warn", `backup: couldn't upload a batch (${failures} in a row); keeping it`, {
          said: String(error).slice(0, 300),
        })
    } finally {
      busy = false
    }
  }

  setInterval(() => void upload(), SECONDS * 1000).unref()

  setInterval(() => {
    if (sent.puts + sent.failures === 0) return

    say("info", "backup: the last minute", {
      ...sent,
      kept: kept.length,
      waiting: pending.length,
    })
    Object.assign(sent, { puts: 0, deletes: 0, bytes: 0, pieces: 0, failures: 0, slowestMs: 0 })
  }, 60_000).unref()

  say("info", `backup: every ${SECONDS} s to ${url.replace(/\?.*$/, "")}`, {})
}
