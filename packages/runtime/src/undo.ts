// The undo log: an object's SQLite file as it was at an earlier mark, without a copy of it. The file's database thread owns every
// checkpoint (localdb-worker.ts, wal_autocheckpoint 0). Before one writes the WAL's pages into the main file, the old content of each
// of those pages (a before-image, read from the main file) is appended to the object's undo log and synced. The file at a mark is
// then the main file rolled back through the records after the mark, newest first: each puts back its pages and the file's old
// length. Pages a checkpoint appends past the old end need no before-image (the length cuts them off).
//
// Kept per write: one page per page changed between two checkpoints (a page changed by many commits is kept once), compressed. Never
// on a commit's path: the work is at a checkpoint, on the database thread, before SQLite's own.
//
// Crash safety: a record is synced before its checkpoint starts, so a checkpoint that a kill interrupts has its before-images on
// disk; the next checkpoint (after SQLite recovers the WAL) writes a record of its own over the half-written pages, and rolling back
// through both ends at the pages before the first. A record a kill cut short fails its checksum and is cut off when the log opens:
// its checkpoint never started. The set of pages read from the WAL may be larger than what the checkpoint writes (frames of a
// transaction that never committed): an extra before-image is harmless. A copy of the main file taken while checkpoints run (a
// fuzzy copy) is made whole by rolling back through every record up to the copy's end, the ones it crossed included.
//
// On disk: <dir>/<first seq, 12 digits>.undo segments. A segment starts with its header ("UNDH", length, the sealer's header: empty
// when not sealed). A record: header (magic, seq, time, old length in pages, page size, page count, body length, flags, crc32 of the
// body), the body (page numbers then pages; zstd-compressed, then sealed, as flagged), its own length again (so a log is read from
// its end back). Sealed (runtime/seal.ts), each segment has a key of its own, so a process opening the log starts a new segment.
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"
import type { Sealer } from "./seal.ts"

const MAGIC = 0x4f444e55 // "UNDO" little-endian

const SEGMENT_MAGIC = 0x48444e55 // "UNDH"

const HEADER = 40

const TRAILER = 4

const WAL_HEADER = 32

const FRAME_HEADER = 24

const ZSTD = 1

const SEALED = 2

/** A segment is closed past this many bytes and a new one started (retention drops whole segments). */
const SEGMENT_BYTES = 64 * 1024 * 1024

export type UndoLog = {
  readonly dir: string
  /** The next record's number. */
  seq: number
  fd: number
  /** The open segment's size. */
  size: number
  readonly sealer: Sealer | undefined
}

export type UndoRecord = {
  readonly seq: number
  readonly time: number
  readonly oldPages: number
  readonly pageSize: number
  readonly pages: ReadonlyArray<number>
  /** The before-images, page after page, in `pages`' order. */
  readonly images: Uint8Array
}

/** How a reader opens a sealed segment: from the segment's header, a function that opens each sealed body. */
export type Unsealer = (header: Uint8Array) => (sealed: Uint8Array) => Uint8Array

const segmentName = (seq: number) => `${String(seq).padStart(12, "0")}.undo`

/** The log's segments, oldest first, with the seq of their first record. */
export const undoSegments = (
  dir: string,
): Array<{ readonly first: number; readonly path: string }> =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith(".undo"))
        .map((name) => ({ first: Number(name.slice(0, -5)), path: join(dir, name) }))
        .toSorted((a, b) => a.first - b.first)
    : []

const readAt = (fd: number, length: number, position: number) => {
  const buffer = Buffer.alloc(length)
  const got = readSync(fd, buffer, 0, length, position)

  return got === length ? buffer : undefined
}

/** A segment's header: where its records start, and its sealer's header (empty when not sealed). */
const segmentHeader = (fd: number) => {
  const head = readAt(fd, 8, 0)

  if (head === undefined || head.readUInt32LE(0) !== SEGMENT_MAGIC) return undefined

  const length = head.readUInt32LE(4)
  const sealed = length === 0 ? Buffer.alloc(0) : readAt(fd, length, 8)

  return sealed === undefined ? undefined : { start: 8 + length, sealed }
}

type Body = (body: Buffer, flags: number) => Buffer

/** One record at `at`, or undefined when what's there isn't a whole, sound record. `body` undefined: the header only. */
const recordAt = (
  fd: number,
  at: number,
  size: number,
  body: Body | undefined,
): { record: UndoRecord; next: number } | undefined => {
  if (at + HEADER + TRAILER > size) return undefined

  const head = readAt(fd, HEADER, at)

  if (head === undefined || head.readUInt32LE(0) !== MAGIC) return undefined

  const bodyLength = head.readUInt32LE(28)
  const end = at + HEADER + bodyLength + TRAILER

  if (end > size) return undefined

  const stored = readAt(fd, bodyLength, at + HEADER)

  if (stored === undefined || Bun.hash.crc32(stored) !== head.readUInt32LE(36)) return undefined

  const pageCount = head.readUInt32LE(24)
  const raw = body === undefined ? Buffer.alloc(pageCount * 4) : body(stored, head.readUInt32LE(32))

  return {
    record: {
      seq: Number(head.readBigUInt64LE(4)),
      time: head.readDoubleLE(12),
      oldPages: head.readUInt32LE(16),
      pageSize: head.readUInt32LE(20),
      pages: Array.from({ length: pageCount }, (_, i) => raw.readUInt32LE(i * 4)),
      images: raw.subarray(pageCount * 4),
    },
    next: end,
  }
}

/** Every sound record of a segment, in order, and where the sound part ends. `unseal` undefined: headers only. */
const scan = (path: string, unseal?: Unsealer, headersOnly = false) => {
  const fd = openSync(path, "r")

  try {
    const size = fstatSync(fd).size
    const header = segmentHeader(fd)
    const records: Array<UndoRecord> = []

    if (header === undefined) return { records, end: 0, size }

    const opened =
      header.sealed.length > 0 && unseal !== undefined ? unseal(header.sealed) : undefined

    const body: Body = (stored, flags) => {
      if ((flags & SEALED) === SEALED && opened === undefined)
        throw new Error(`${path} is sealed: its records need the owner's private key`)

      const plain =
        (flags & SEALED) === SEALED && opened !== undefined ? Buffer.from(opened(stored)) : stored

      return (flags & ZSTD) === ZSTD ? Buffer.from(Bun.zstdDecompressSync(plain)) : plain
    }

    let at = header.start

    for (;;) {
      const found = recordAt(fd, at, size, headersOnly ? undefined : body)

      if (found === undefined) break

      records.push(found.record)
      at = found.next
    }

    return { records, end: at, size }
  } finally {
    closeSync(fd)
  }
}

/** The number the log's next record will get: a mark. Read from the log's end back; the whole last segment after a crash. */
export const nextUndoSeq = (dir: string): number => {
  const last = undoSegments(dir).at(-1)

  if (last === undefined) return 0

  const fd = openSync(last.path, "r")

  try {
    const size = fstatSync(fd).size
    const header = segmentHeader(fd)

    if (header !== undefined && size === header.start) return last.first

    const tail = readAt(fd, TRAILER, size - TRAILER)

    const found =
      tail === undefined ? undefined : recordAt(fd, size - tail.readUInt32LE(0), size, undefined)

    if (found !== undefined && found.next === size) return found.record.seq + 1
  } finally {
    closeSync(fd)
  }

  // A torn tail (a kill while writing a record): its sound part.
  return (scan(last.path, undefined, true).records.at(-1)?.seq ?? last.first - 1) + 1
}

const startSegment = (dir: string, seq: number, sealer: Sealer | undefined) => {
  const path = join(dir, segmentName(seq))
  const fd = openSync(path, "w")
  const head = Buffer.alloc(8)
  const sealed = sealer?.header ?? new Uint8Array(0)

  head.writeUInt32LE(SEGMENT_MAGIC, 0)
  head.writeUInt32LE(sealed.length, 4)
  writeSync(fd, Buffer.concat([head, sealed]))

  return { fd, size: 8 + sealed.length }
}

/**
 * Open an object's undo log for appending: a record a kill cut short is cut off; numbering carries on from the last sound one.
 * Sealed, a new segment starts (its key is this process's); a last segment with no records is replaced.
 */
export const openUndo = (dir: string, sealer?: Sealer): UndoLog => {
  mkdirSync(dir, { recursive: true })

  const last = undoSegments(dir).at(-1)

  if (last === undefined) return { dir, seq: 0, ...startSegment(dir, 0, sealer), sealer }

  const { records, end, size } = scan(last.path, undefined, true)
  const seq = (records.at(-1)?.seq ?? last.first - 1) + 1

  if (records.length > 0 && end < size) {
    const fd = openSync(last.path, "r+")

    ftruncateSync(fd, end)
    closeSync(fd)
  }

  if (records.length === 0 || sealer !== undefined) {
    if (records.length === 0) unlinkSync(last.path)

    return { dir, seq, ...startSegment(dir, seq, sealer), sealer }
  }

  return { dir, seq, fd: openSync(last.path, "a"), size: end, sealer }
}

export const closeUndo = (log: UndoLog) => {
  closeSync(log.fd)
}

/** The pages the WAL holds now (every frame of its current generation) and the smallest length a commit in it gave the file. */
const walPages = (walPath: string) => {
  if (!existsSync(walPath)) return undefined

  const fd = openSync(walPath, "r")

  try {
    const size = fstatSync(fd).size

    if (size < WAL_HEADER) return undefined

    const header = readAt(fd, WAL_HEADER, 0)

    if (header === undefined) return undefined

    const pageSize = header.readUInt32BE(8)
    const salt = header.subarray(16, 24)
    const frame = FRAME_HEADER + pageSize
    const pages = new Set<number>()
    let minCommit = Number.POSITIVE_INFINITY
    const head = Buffer.alloc(FRAME_HEADER)

    for (let at = WAL_HEADER; at + frame <= size; at += frame) {
      readSync(fd, head, 0, FRAME_HEADER, at)

      if (!head.subarray(8, 16).equals(salt)) break

      pages.add(head.readUInt32BE(0))

      const commit = head.readUInt32BE(4)

      if (commit !== 0) minCommit = Math.min(minCommit, commit)
    }

    return pages.size === 0 ? undefined : { pageSize, pages, minCommit }
  } finally {
    closeSync(fd)
  }
}

/**
 * Before a checkpoint of `dbPath`: the old content of every page its WAL will write (and of the pages a shorter commit length would
 * cut off) appended to the log and synced. Returns what was kept, or undefined when the WAL holds nothing to checkpoint.
 */
export const beforeCheckpoint = (
  log: UndoLog,
  dbPath: string,
  options: { readonly compress?: boolean; readonly sync?: boolean } = {},
) => {
  const wal = walPages(`${dbPath}-wal`)

  if (wal === undefined) return undefined

  const { pageSize } = wal
  const fileSize = existsSync(dbPath) ? statSync(dbPath).size : 0
  const oldPages = Math.floor(fileSize / pageSize)
  const kept = [...wal.pages].filter((p) => p <= oldPages)

  for (let p = Math.min(wal.minCommit, oldPages) + 1; p <= oldPages; p++)
    if (!wal.pages.has(p)) kept.push(p)

  const pages = kept.toSorted((a, b) => a - b)
  const raw = Buffer.alloc(pages.length * (4 + pageSize))
  const db = openSync(dbPath, "r")

  try {
    pages.forEach((p, i) => {
      raw.writeUInt32LE(p, i * 4)
      readSync(db, raw, pages.length * 4 + i * pageSize, pageSize, (p - 1) * pageSize)
    })
  } finally {
    closeSync(db)
  }

  const compress = options.compress ?? true
  const packed = compress ? Buffer.from(Bun.zstdCompressSync(raw, { level: 1 })) : raw
  const body = log.sealer === undefined ? packed : Buffer.from(log.sealer.seal(packed))
  const head = Buffer.alloc(HEADER)

  head.writeUInt32LE(MAGIC, 0)
  head.writeBigUInt64LE(BigInt(log.seq), 4)
  head.writeDoubleLE(Date.now(), 12)
  head.writeUInt32LE(oldPages, 16)
  head.writeUInt32LE(pageSize, 20)
  head.writeUInt32LE(pages.length, 24)
  head.writeUInt32LE(body.length, 28)
  head.writeUInt32LE((compress ? ZSTD : 0) | (log.sealer === undefined ? 0 : SEALED), 32)
  head.writeUInt32LE(Bun.hash.crc32(body), 36)

  const tail = Buffer.alloc(TRAILER)

  tail.writeUInt32LE(HEADER + body.length + TRAILER, 0)

  if (log.size >= SEGMENT_BYTES) {
    closeSync(log.fd)

    const started = startSegment(log.dir, log.seq, log.sealer)

    log.fd = started.fd
    log.size = started.size
  }

  writeSync(log.fd, Buffer.concat([head, body, tail]))

  if (options.sync ?? true) fsyncSync(log.fd)

  log.size += HEADER + body.length + TRAILER
  log.seq++

  return { pages: pages.length, bytes: HEADER + body.length + TRAILER, raw: raw.length }
}

/** Every sound record from `mark` on (before `upTo`), oldest first. */
export const undoRecords = (
  dir: string,
  mark: number,
  unseal?: Unsealer,
  upTo = Number.POSITIVE_INFINITY,
): Array<UndoRecord> => {
  const segments = undoSegments(dir)

  return segments.flatMap((segment, i) => {
    const nextFirst = segments[i + 1]?.first ?? Number.POSITIVE_INFINITY

    if (nextFirst <= mark || segment.first >= upTo) return []

    return scan(segment.path, unseal).records.filter((r) => r.seq >= mark && r.seq < upTo)
  })
}

/** The segments holding records from `mark` to `upTo` (exclusive), whole, as files to copy. */
export const undoSegmentsFor = (dir: string, mark: number, upTo: number) => {
  const segments = undoSegments(dir)

  return segments.filter((segment, i) => {
    const nextFirst = segments[i + 1]?.first ?? Number.POSITIVE_INFINITY

    return nextFirst > mark && segment.first < upTo
  })
}

/**
 * Roll `file` (a copy of the main file, taken between checkpoints or across them: a fuzzy copy is made whole by the records it
 * crossed) back to `mark` through `records` (every record from `mark` through the last one written before the copy ended).
 */
export const rollBack = (file: string, records: ReadonlyArray<UndoRecord>, mark: number) => {
  const fd = openSync(file, "r+")
  let applied = 0

  try {
    for (const r of records.toReversed()) {
      if (r.seq < mark) continue

      r.pages.forEach((p, i) => {
        writeSync(fd, r.images, i * r.pageSize, r.pageSize, (p - 1) * r.pageSize)
      })
      ftruncateSync(fd, r.oldPages * r.pageSize)
      applied++
    }
  } finally {
    closeSync(fd)
  }

  return applied
}

/** Drop the segments whose every record is before `mark` (no window needs them). Returns the bytes freed. */
export const dropUndoBefore = (dir: string, mark: number) => {
  const segments = undoSegments(dir)
  let freed = 0

  segments.forEach((segment, i) => {
    const next = segments[i + 1]

    if (next === undefined || next.first > mark) return

    freed += statSync(segment.path).size
    unlinkSync(segment.path)
  })

  return freed
}

// ---- continuity: changes to the file the log never saw ----
//
// The log is right only if every change to the main file since a mark went through a checkpoint that logged first. Anything else
// (the file replaced or written while no platform had it open: a restore, workspace-upgrade, sqlite3 by hand, the journal off for a
// while; or deleted and made again) breaks every window that starts before it. Each time the log's owner has written the file (after
// a checkpoint, at a close) it keeps the file's identity: inode, size and ctime (which no tool can set back, unlike mtime). The next
// checkpoint, and the next instance's start, compare: a different file is a cut, kept in `cuts.jsonl` and said; a window whose mark
// is at or before a cut's `breaks` is not rebuilt (journal-bundle.ts says it is broken, and why), never rebuilt wrong.
//
// A kill between the before-image and the state written after the checkpoint leaves the state `pending`: the file then differs by
// what that checkpoint wrote, which its record covers, so it is taken as it is (an outside change right after a kill goes unseen).

/** The file as its log last left it. */
type FileState = {
  /** The log's next record when this was written. */
  readonly seq: number
  /** A checkpoint was under way (its record written, the file being written). */
  readonly pending: boolean
  readonly id: string | null
}

export type Cut = {
  /** Every window whose mark is at or before this is broken. */
  readonly breaks: number
  readonly at: number
  readonly why: string
}

const stateOf = (dir: string) => join(dir, "state.json")

const cutsOf = (dir: string) => join(dir, "cuts.jsonl")

/** A file's identity: inode, size and change time (ns); null when it doesn't exist. */
const fileId = (path: string) => {
  try {
    const s = statSync(path, { bigint: true })

    return `${s.ino}:${s.size}:${s.ctimeNs}`
  } catch {
    return null
  }
}

const readState = (dir: string): FileState | undefined => {
  try {
    // SAFETY: the file noteFile wrote.
    return JSON.parse(readFileSync(stateOf(dir), "utf8")) as FileState
  } catch {
    return undefined
  }
}

const writeState = (dir: string, state: FileState) => {
  writeFileSync(stateOf(dir), JSON.stringify(state))
}

const addCut = (dir: string, cut: Cut) => {
  appendFileSync(cutsOf(dir), `${JSON.stringify(cut)}\n`)
}

/** The log's cuts, oldest first. */
export const undoCuts = (dir: string): ReadonlyArray<Cut> =>
  existsSync(cutsOf(dir))
    ? readFileSync(cutsOf(dir), "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => {
          // SAFETY: lines addCut wrote.
          return JSON.parse(line) as Cut
        })
    : []

/** Why a window starting at `mark` can't be rebuilt, or undefined when it can. */
export const brokenAt = (cuts: ReadonlyArray<Cut>, mark: number) =>
  cuts.find((c) => c.breaks >= mark)

/** Why `dbPath` isn't the file its log last left, or undefined when it is (or can't be told: no state, a kill mid-checkpoint). */
export const fileChanged = (dir: string, dbPath: string): string | undefined => {
  const state = readState(dir)
  const id = fileId(dbPath)

  // No state, or the file absent when the log last looked: whatever SQLite made of nothing, the first record's old length covers.
  if (state === undefined || state.pending || state.id === null || state.id === id) return undefined

  return id === null
    ? "the file was deleted or moved"
    : "the file changed outside the platform's checkpoints (a restore, an upgrade, a copy, or the journal off meanwhile)"
}

/**
 * Whether `dbPath` is still the file the log last left (an instance's start, before it opens; a checkpoint, before it logs). When
 * it isn't, a cut: windows before it can't be rebuilt. `during`: found at a checkpoint (the instance under way is broken too).
 * Returns the cut made, if any.
 */
export const checkFile = (dir: string, dbPath: string, during: boolean): Cut | undefined => {
  const why = fileChanged(dir, dbPath)

  if (why === undefined) return undefined

  const next = nextUndoSeq(dir)
  const cut: Cut = { breaks: during ? next : next - 1, at: Date.now(), why }

  addCut(dir, cut)
  writeState(dir, { seq: next, pending: false, id: fileId(dbPath) })

  return cut
}

/** The file as the log's owner leaves it: after a checkpoint or a close (pending: a checkpoint is about to write it). */
export const noteFile = (log: UndoLog, dbPath: string, pending: boolean) => {
  writeState(log.dir, { seq: log.seq, pending, id: pending ? null : fileId(dbPath) })
}

/** An instance's start with no state yet: the file as it is is the baseline. */
export const baseline = (dir: string, dbPath: string) => {
  if (readState(dir) === undefined) {
    mkdirSync(dir, { recursive: true })
    writeState(dir, { seq: nextUndoSeq(dir), pending: false, id: fileId(dbPath) })
  }
}
