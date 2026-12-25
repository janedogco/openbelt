// A thread that runs objects' SQLite files for the process (runtime/localdb.ts): bun:sqlite is synchronous, and a commit's fsync, a
// write waiting on the filesystem's journal, or a wait for another process's lock blocked the whole event loop (a lab at 500 req/s:
// 35% of the main thread's time in fsync and write, /_health taking seconds). Here they block only this thread. Messages in order:
// open, exec, close, checkpoint; each answered by id.
import { Database, SQLiteError } from "bun:sqlite"
import { dlopen, FFIType } from "bun:ffi"
import { closeSqlite } from "./sqlite-close.ts"
import { DamagedFile } from "./damaged.ts"
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs"
import { dirname } from "node:path"
import { sealerFor } from "./seal.ts"
import { beforeCheckpoint, checkFile, closeUndo, noteFile, openUndo, type UndoLog } from "./undo.ts"

declare const self: Worker

type Open = {
  readonly op: "open"
  readonly id: number
  readonly key: string
  readonly path: string
  /** FULL: each commit synced; SECOND: commits synced together about once a second (syncWritten). */
  readonly sync: "FULL" | "SECOND"
  readonly waitMs: number
  /** Backed up (runtime/replicate.ts): its file's path under the data directory, and the object it holds, else undefined. */
  readonly backup?: { readonly rel: string; readonly cls: string; readonly name: string }
  /** Kept for the journal's window (journal-window.ts): the file's undo log, sealed to `key` when set. */
  readonly undo?: { readonly dir: string; readonly key: string | undefined }
  readonly lock: string
}

type Exec = {
  readonly op: "exec"
  readonly id: number
  readonly key: string
  readonly query: string
  readonly bindings: ReadonlyArray<unknown>
}

type Batch = {
  readonly op: "batch"
  readonly id: number
  readonly key: string
  readonly statements: ReadonlyArray<{
    readonly query: string
    readonly bindings: ReadonlyArray<unknown>
  }>
}

type Close = {
  readonly op: "close"
  readonly id: number
  readonly key: string
  readonly lock: string
}

type Checkpoint = { readonly op: "checkpoint"; readonly id: number; readonly lock: string }

/** A snapshot of every backed-up file that changed since its last (runtime/replicate.ts, every few minutes). */
type Snapshots = { readonly op: "snapshots"; readonly id: number; readonly lock: string }

type Message = (Open | Exec | Batch | Close | Checkpoint | Snapshots) & { readonly timed?: true }

const CHECKPOINT_EVERY = 1000

/**
 * What the backup has of each backed-up file: the WAL bytes read so far (offset, in the generation salt names) and whether it
 * changed since its last snapshot. Each commit's new WAL frames go out after it (capture), a snapshot is the file itself after a
 * checkpoint that empties the WAL (snapshot); a restore is the newest snapshot with the frames after it replayed in order.
 */
type Backed = {
  readonly rel: string
  readonly cls: string
  readonly name: string
  salt: string | undefined
  offset: number
  changed: boolean
}

type SyncState = { readonly t: "full" } | { readonly t: "second"; unsynced: boolean }

/** Everything this worker holds for one open SQLite file, in one place so close and corruption drop all of it together. */
type OpenFile = {
  readonly db: Database
  readonly path: string
  readonly sync: SyncState
  written: number
  readonly backup: Backed | undefined
  undo: UndoLog | undefined
}

const files = new Map<string, OpenFile>()

/**
 * A checkpoint of `file`. Journaled: the file checked to be the one its undo log left (else a cut), the old content of the
 * pages it will write kept first, and the file as it leaves it noted after (undo.ts).
 */
const checkpoint = (file: OpenFile, mode: "PASSIVE" | "TRUNCATE") => {
  if (file.undo === undefined) {
    file.db.exec(`PRAGMA wal_checkpoint(${mode})`)

    return
  }

  checkFile(file.undo.dir, file.path, true)
  beforeCheckpoint(file.undo, file.path)
  noteFile(file.undo, file.path, true)
  file.db.exec(`PRAGMA wal_checkpoint(${mode})`)
  noteFile(file.undo, file.path, false)
}

/** One piece of a backup for runtime/replicate.ts: a file's new WAL frames, or a snapshot of the file. */
const send = (
  b: Backed,
  kind: "frames" | "snapshot",
  data: Uint8Array<ArrayBuffer>,
  pageSize: number | undefined,
  wal?: { readonly salt: string; readonly offset: number; readonly end: number },
) =>
  self.postMessage(
    {
      backup: {
        db: b.rel,
        cls: b.cls,
        name: b.name,
        kind,
        time: Date.now(),
        pageSize,
        ...(wal === undefined ? {} : { walSalt: wal.salt, walOffset: wal.offset, walEnd: wal.end }),
        data,
      },
    },
    [data.buffer],
  )

const WAL_HEADER = 32

const FRAME_HEADER = 24

/**
 * The frames committed since the last capture, read from the WAL right after a commit (this thread holds the file: nothing writes
 * meanwhile). Only whole transactions go out: up to the last commit frame (one whose header gives the database's size), never the
 * frames of a rolled-back transaction a later one overwrites. A checkpoint that emptied the WAL starts it again under a new salt:
 * reading starts over at its first frame.
 */
const capture = (file: OpenFile) => {
  const b = file.backup

  if (b === undefined) return

  let fd: number

  try {
    fd = openSync(`${file.path}-wal`, "r")
  } catch {
    return
  }

  try {
    const size = fstatSync(fd).size

    if (size < WAL_HEADER) return

    const header = Buffer.alloc(WAL_HEADER)

    readSync(fd, header, 0, WAL_HEADER, 0)

    const pageSize = header.readUInt32BE(8)
    const salt = header.subarray(16, 24).toString("hex")

    if (salt !== b.salt) {
      b.salt = salt
      b.offset = WAL_HEADER
    }

    if (size <= b.offset) return

    const length = size - b.offset
    const read = Buffer.alloc(length)

    readSync(fd, read, 0, length, b.offset)

    const frame = FRAME_HEADER + pageSize
    let end = 0

    for (let at = 0; at + frame <= length; at += frame) {
      // A frame of an older generation, past the new one's end: stop.
      if (read.subarray(at + 8, at + 16).toString("hex") !== salt) break

      if (read.readUInt32BE(at + 4) !== 0) end = at + frame
    }

    if (end === 0) return

    const offset = b.offset

    send(b, "frames", new Uint8Array(read.subarray(0, end)), pageSize, {
      salt,
      offset,
      end: offset + end,
    })
    b.offset += end
    b.changed = true
  } finally {
    closeSync(fd)
  }
}

/** The file whole, its WAL checkpointed into it and emptied first: the base a restore replays later frames onto. */
const snapshot = (file: OpenFile) => {
  const b = file.backup

  if (b === undefined) return

  capture(file)
  checkpoint(file, "TRUNCATE")
  send(b, "snapshot", new Uint8Array(readFileSync(file.path)), undefined)
  b.salt = undefined
  b.offset = WAL_HEADER
  b.changed = false
}

const LOCK_SH = 1

const LOCK_NB = 4

const LOCK_UN = 8

const libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
})

/** A value bun:sqlite binds: null for a missing one, bytes as a Uint8Array (it refuses a bare ArrayBuffer and undefined). */
const bindable = (v: unknown) =>
  v === undefined
    ? null
    : v instanceof ArrayBuffer
      ? new Uint8Array(v)
      : ArrayBuffer.isView(v) && !(v instanceof Uint8Array)
        ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
        : v

// SAFETY: every value bindable gives back is one bun:sqlite binds (string, number, bigint, boolean, null, Uint8Array).
const bindings = (values: ReadonlyArray<unknown>) => values.map(bindable) as Array<never>

const DEFAULT_MMAP_MB = 64

const MAX_MMAP_MB = 2048

const mmapBytes = () => {
  const raw = process.env["OPENBELT_LOCAL_DB_MMAP_MB"]?.trim()

  if (raw === undefined || raw === "") return DEFAULT_MMAP_MB * 1024 * 1024

  if (!/^\d+$/.test(raw))
    throw new Error(
      `the setting OPENBELT_LOCAL_DB_MMAP_MB=${process.env["OPENBELT_LOCAL_DB_MMAP_MB"] ?? ""} isn't one OpenBelt can use: a whole number of megabytes (0 to disable)`,
    )

  const value = Number(raw)

  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(
      `the setting OPENBELT_LOCAL_DB_MMAP_MB=${process.env["OPENBELT_LOCAL_DB_MMAP_MB"] ?? ""} isn't one OpenBelt can use: a whole number of megabytes (0 to disable)`,
    )

  return Math.min(value, MAX_MMAP_MB) * 1024 * 1024
}

const MMAP_BYTES = mmapBytes()

const setUp = (db: Database, message: Open) => {
  db.exec(`PRAGMA busy_timeout = ${message.waitMs}`)
  db.exec("PRAGMA locking_mode = EXCLUSIVE")
  db.exec("PRAGMA journal_mode = WAL")
  db.exec(`PRAGMA synchronous = ${message.sync === "FULL" ? "FULL" : "NORMAL"}`)
  db.exec(`PRAGMA mmap_size = ${MMAP_BYTES}`)
  db.exec("PRAGMA temp_store = MEMORY")
  // Checkpoints are this thread's, never SQLite's own: a backup copies each file's database and its WAL, which only hold together if
  // no checkpoint rewrites the database between the two copies (checkpointAll, under the snapshot lock).
  db.exec("PRAGMA wal_autocheckpoint = 0")
}

const statPart = (p: string) => {
  try {
    const s = statSync(p)

    return `${s.size}:${s.mtimeMs}`
  } catch {
    return "none"
  }
}

/** File size + mtime stamp (main + WAL) used to skip re-running integrity_check on unchanged closed files and cache refusals. */
const stampOf = (path: string) => `${statPart(path)}|${statPart(`${path}-wal`)}`

type PathHealth =
  | { readonly t: "verified"; readonly stamp: string }
  | { readonly t: "damaged"; readonly stamp: string; readonly reason: string }

/** Per-path integrity cache: either cleanly verified at `stamp` or refused as damaged until disk changes. */
const health = new Map<string, PathHealth>()

const isCorruptionError = (error: unknown): boolean => {
  if (error instanceof SQLiteError) {
    const code = error.code ?? ""

    if (code === "SQLITE_CORRUPT" || code === "SQLITE_NOTADB") return true
  }

  const text = error instanceof Error ? error.message : String(error)

  return (
    text.includes("database disk image is malformed") || text.includes("file is not a database")
  )
}

const openFile = (message: Open) => {
  mkdirSync(dirname(message.path), { recursive: true })

  if (!existsSync(message.path) && existsSync(`${message.path}-wal`))
    throw new DamagedFile(
      `${message.path} is missing while its WAL (${message.path}-wal) still exists`,
    )

  const stamp = stampOf(message.path)
  const cached = health.get(message.path)

  if (cached?.t === "damaged" && cached.stamp === stamp) throw new DamagedFile(cached.reason)

  let db: Database

  try {
    db = new Database(message.path, { create: true, strict: false })
  } catch (error) {
    if (isCorruptionError(error)) {
      const reason = `${message.path}: ${error instanceof Error ? error.message : String(error)}`

      health.set(message.path, { t: "damaged", stamp, reason })
      throw new DamagedFile(reason)
    }

    throw error
  }

  try {
    setUp(db, message)

    // The lock now (a write takes it; EXCLUSIVE keeps it until close): fail here, not mid-event, if another process holds the file.
    db.exec("BEGIN IMMEDIATE")
    db.exec("COMMIT")

    if (cached?.t !== "verified" || cached.stamp !== stamp) {
      const check = db.query("PRAGMA integrity_check").values()[0]?.[0]

      if (check !== "ok") {
        const reason = `${message.path} failed integrity_check: ${String(check).slice(0, 300)}`

        health.set(message.path, { t: "damaged", stamp, reason })
        throw new DamagedFile(reason)
      }
    }
  } catch (error) {
    closeSqlite(db)

    if (error instanceof DamagedFile) throw error

    if (isCorruptionError(error)) {
      const reason = `${message.path}: ${error instanceof Error ? error.message : String(error)}`

      health.set(message.path, { t: "damaged", stamp, reason })
      throw new DamagedFile(reason)
    }

    throw error
  }

  health.set(message.path, { t: "verified", stamp })

  const file: OpenFile = {
    db,
    path: message.path,
    sync: message.sync === "SECOND" ? { t: "second", unsynced: false } : { t: "full" },
    written: 0,
    backup:
      message.backup === undefined
        ? undefined
        : {
            ...message.backup,
            salt: undefined,
            offset: WAL_HEADER,
            changed: false,
          },
    undo:
      message.undo === undefined
        ? undefined
        : openUndo(
            message.undo.dir,
            message.undo.key === undefined ? undefined : sealerFor(message.undo.key),
          ),
  }

  files.set(message.key, file)

  if (file.backup !== undefined) {
    // The file as it opened (after what a crash left in its WAL is recovered): every later frame applies onto it.
    underLock(message.lock, true, () => snapshot(file))
  }
}

const dropCorrupted = (key: string, file: OpenFile, reason: string) => {
  closeSqlite(file.db)

  if (file.undo !== undefined) {
    closeUndo(file.undo)
    file.undo = undefined
  }

  files.delete(key)
  health.set(file.path, { t: "damaged", stamp: stampOf(file.path), reason })
}

const isDdl = /^\s*(?:DROP|CREATE|ALTER)\b/i

const clearQueryCache = (db: Database & { clearQueryCache?: () => void }) => {
  db.clearQueryCache?.()
}

const execOne = (
  file: OpenFile,
  query: string,
  rawBindings: ReadonlyArray<unknown>,
  shouldCapture: boolean,
) => {
  const { db } = file
  const ddl = isDdl.test(query)

  if (ddl) clearQueryCache(db)

  const args = bindings(rawBindings)

  if (ddl && args.length === 0) {
    db.exec(query)

    if (shouldCapture && !db.inTransaction) capture(file)

    return { columns: [], rows: [], changes: 0 }
  }

  const statement = db.query(query)

  if (statement.columnNames.length > 0) {
    // SAFETY: values() returns one array of column values per row, in columnNames' order.
    const rows = statement.values(...args) as Array<Array<unknown>>

    // A write outside a transaction (INSERT ... RETURNING) committed on its own: its frames go now, not with a later COMMIT.
    if (shouldCapture && !db.inTransaction) capture(file)

    return { columns: statement.columnNames, rows }
  }

  const ran = statement.run(...args)

  // wording: the statement sql.ts sends to end a transaction, not an error
  if (/^\s*COMMIT\b/i.test(query)) {
    file.written += 1

    if (file.sync.t === "second") file.sync.unsynced = true
  }

  // Every commit's frames, a COMMIT's or a statement's on its own (outside a transaction) alike.
  if (shouldCapture && !db.inTransaction) capture(file)

  return { columns: [], rows: [], changes: ran.changes }
}

const exec = (message: Exec) => {
  const file = files.get(message.key)

  // wording: SQLite's own, for a database closed under a call
  if (file === undefined) throw new Error("Database is closed")

  try {
    return execOne(file, message.query, message.bindings, true)
  } catch (error) {
    if (isCorruptionError(error)) {
      const reason = `${file.path}: ${error instanceof Error ? error.message : String(error)}`

      dropCorrupted(message.key, file, reason)
      throw new DamagedFile(reason)
    }

    throw error
  }
}

const execBatch = (message: Batch) => {
  const file = files.get(message.key)

  if (file === undefined) throw new Error("Database is closed")

  try {
    const results: Array<{
      readonly columns: ReadonlyArray<string>
      readonly rows: ReadonlyArray<ReadonlyArray<unknown>>
      readonly changes?: number
    }> = []

    for (const s of message.statements) {
      results.push(execOne(file, s.query, s.bindings, false))
    }

    if (!file.db.inTransaction) capture(file)

    return results
  } catch (error) {
    if (isCorruptionError(error)) {
      const reason = `${file.path}: ${error instanceof Error ? error.message : String(error)}`

      dropCorrupted(message.key, file, reason)
      throw new DamagedFile(reason)
    }

    throw error
  }
}

/** Run `f` holding the snapshot lock shared (`wait`: until a snapshot lets go; otherwise skip and say so with undefined). */
const underLock = <A>(lock: string, wait: boolean, f: () => A): A | undefined => {
  if (!existsSync(lock)) closeSync(openSync(lock, "a"))

  const fd = openSync(lock, "r")

  try {
    if (libc.symbols.flock(fd, wait ? LOCK_SH : LOCK_SH | LOCK_NB) !== 0) return undefined

    try {
      return f()
    } finally {
      libc.symbols.flock(fd, LOCK_UN)
    }
  } finally {
    closeSync(fd)
  }
}

const closeFile = (key: string, lock: string) => {
  const file = files.get(key)

  if (file === undefined) return

  // Closing checkpoints the WAL into the database (the last connection's close does): not while a snapshot copies the files. A
  // backed-up file that changed since its last snapshot gets one first, so the process that opens it next starts from it.
  // `closeSqlite` rolls back any open transaction first and always closes the handle in `finally` so an error never leaves the
  // EXCLUSIVE lock held for the next instance.
  try {
    closeSqlite(file.db, {
      beforeClose: () => {
        underLock(lock, true, () => {
          if (file.backup?.changed === true) snapshot(file)

          // A close checkpoints: a journaled file's undo first, and the checkpoint done here so the close has none of its own to do.
          if (file.undo !== undefined) checkpoint(file, "TRUNCATE")

          file.db.close(false)

          if (file.undo !== undefined) {
            noteFile(file.undo, file.path, false)
            closeUndo(file.undo)
            file.undo = undefined
          }
        })
      },
    })
  } finally {
    if (file.undo !== undefined) {
      closeUndo(file.undo)
      file.undo = undefined
    }

    files.delete(key)

    if (health.get(file.path)?.t !== "damaged")
      health.set(file.path, { t: "verified", stamp: stampOf(file.path) })
  }
}

/** Checkpoint the files with enough writes, unless a snapshot holds the lock (then next time). */
const checkpointAll = (lock: string) =>
  underLock(lock, false, () => {
    let done = 0

    for (const file of files.values()) {
      if (file.written < CHECKPOINT_EVERY) continue

      checkpoint(file, "PASSIVE")
      file.written = 0
      done++
    }

    return done
  }) ?? 0

/**
 * Sync the WAL of every file committed to since the last time: what makes its commits survive a power cut. One sync per file a
 * second at most, however many commits it had (a closed file's close checkpointed and synced it already).
 */
const syncWritten = () => {
  for (const file of files.values()) {
    if (file.sync.t !== "second" || !file.sync.unsynced) continue

    file.sync.unsynced = false

    if (!existsSync(`${file.path}-wal`)) continue

    try {
      const fd = openSync(`${file.path}-wal`, "r")

      try {
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    } catch {
      // gone with a checkpoint or a close meanwhile: those synced it
    }
  }
}

setInterval(syncWritten, 1000)

const handle = (message: Message): unknown => {
  if (message.op === "exec") return exec(message)

  if (message.op === "batch") return execBatch(message)

  if (message.op === "checkpoint") return checkpointAll(message.lock)

  if (message.op === "snapshots")
    return (
      underLock(message.lock, false, () => {
        let done = 0

        for (const file of files.values()) {
          if (file.backup?.changed !== true) continue

          snapshot(file)
          done++
        }

        return done
      }) ?? 0
    )

  if (message.op === "open") openFile(message)
  else closeFile(message.key, message.lock)

  return null
}

self.addEventListener("message", (event: MessageEvent<Message>) => {
  const message = event.data

  const started = message.timed === true ? performance.timeOrigin + performance.now() : undefined

  const timing = () =>
    started === undefined ? {} : { started, finished: performance.timeOrigin + performance.now() }

  try {
    const result = handle(message)

    postMessage({ id: message.id, ok: true, result, ...timing() })
  } catch (error) {
    postMessage({
      id: message.id,
      ok: false,
      ...timing(),
      damaged: error instanceof DamagedFile,
      error: error instanceof Error ? error.message : String(error),
    })
  }
})
