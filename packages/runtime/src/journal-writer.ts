// The journal's disk work, on a thread of its own (journal-window.ts `offThread`): a segment's start (its header line, and the WAL
// it started on), then its chunks, each compressed (zstd), sealed to the owner's key when one is set, and appended with its length.
// Each chunk is answered with how many characters it took off the queue and whether it was written. The platform's thread never
// waits on a disk or a compressor: a slow or full disk holds this thread, and the queue behind it is bounded by the sender.
//
// OPENBELT_JOURNAL_FAULT, to check that a bad disk never slows the platform: `slow:<ms>` sleeps that long before each write,
// `fail` fails each. (A slow disk is slow once per flush: one message holds every segment's chunk.)
import {
  closeSync,
  constants,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { dirname } from "node:path"
import { lengthPrefixed, type SegmentHeader, segmentMagic } from "./journal-segment.ts"
import { type Sealer, sealerFor } from "./seal.ts"

declare const self: Worker

/**
 * Records for a segment (frames joined by newlines, a newline last). When the last write to it failed, `gap` (a line) goes first,
 * so a reader knows records are missing before it.
 */
export type Chunk = { readonly path: string; readonly text: string; readonly gap?: string }

export type WriterMessage =
  /** A segment starts: its header (the sealer's public half is filled in here) and the WAL its file started on, if any. */
  | {
      readonly start: string
      readonly header: Omit<SegmentHeader, "seal">
      readonly key?: string
      readonly wal?: Uint8Array
    }
  /** One flush: a chunk for each segment with records (one message, one wait on a slow disk, per flush). */
  | { readonly chunks: ReadonlyArray<Chunk> }
  /** A segment ends: nothing more is written to it. */
  | { readonly end: string }
  /** Answered once everything before it is written. */
  | { readonly barrier: number }
  /** The sender is stopping: set its flag once everything before it is written. */
  | { readonly done: Int32Array }

/** A chunk's outcome. */
export type Written = {
  readonly path: string
  readonly n: number
  /** Bytes put on disk (compressed, sealed, with the length). */
  readonly wrote: number
  readonly error?: string
  /** The segment is gone (rolled away under its instance): nothing more of it is kept. */
  readonly gone?: boolean
}

export type WriterAnswer =
  | { readonly written: ReadonlyArray<Written> }
  | { readonly barrier: number }

const FAULT = process.env["OPENBELT_JOURNAL_FAULT"] ?? ""

const SLOW_MS = FAULT.startsWith("slow:") ? Number(FAULT.slice("slow:".length)) : 0

/** Each open segment's sealer (undefined: plain). */
const sealers = new Map<string, Sealer | undefined>()

/** Segments whose last write failed. */
const failed = new Set<string>()

/** Currently open object segments for this process; written to <dir>/p/<pid>.open so sweep never age-deletes a live segment. */
const openPaths = new Set<string>()

let openFile: string | undefined

const syncOpenFile = () => {
  if (openFile === undefined) return

  const tmp = `${openFile}.tmp`

  try {
    mkdirSync(dirname(openFile), { recursive: true })
    writeFileSync(tmp, JSON.stringify([...openPaths]))
    renameSync(tmp, openFile)
  } catch {
    // Disk full or unavailable: leave any previous list intact.
  }
}

const pack = (sealer: Sealer | undefined, bytes: Uint8Array) =>
  lengthPrefixed(sealer === undefined ? bytes : sealer.seal(bytes))

const answer = (a: WriterAnswer) => {
  self.postMessage(a)
}

self.addEventListener("message", (event: MessageEvent<WriterMessage>) => {
  const message = event.data

  if ("done" in message) {
    openPaths.clear()

    if (openFile !== undefined) {
      try {
        unlinkSync(openFile)
      } catch {
        // already gone
      }
    }

    Atomics.store(message.done, 0, 1)
    Atomics.notify(message.done, 0)

    return
  }

  if ("barrier" in message) {
    answer({ barrier: message.barrier })

    return
  }

  if ("end" in message) {
    sealers.delete(message.end)
    failed.delete(message.end)

    if (openPaths.delete(message.end)) syncOpenFile()

    return
  }

  if ("start" in message) {
    const sealer = message.key === undefined ? undefined : sealerFor(message.key)

    const seal = sealer === undefined ? null : Buffer.from(sealer.header).toString("base64")

    sealers.set(message.start, sealer)

    if (message.header.actor === null) {
      openFile = message.start.replace(/\.seg$/, ".open")
      syncOpenFile()
    } else {
      openPaths.add(message.start)
      syncOpenFile()
    }

    try {
      mkdirSync(dirname(message.start), { recursive: true })
      writeFileSync(
        message.start,
        `${segmentMagic}${JSON.stringify({ ...message.header, seal })}\n`,
      )

      if (message.wal !== undefined)
        writeFileSync(
          message.start.replace(/\.seg$/, ".wal"),
          pack(sealer, Bun.zstdCompressSync(message.wal)),
        )
    } catch {
      // The chunks that follow find no segment and are counted as dropped.
    }

    return
  }

  if (SLOW_MS > 0) Bun.sleepSync(SLOW_MS)

  answer({ written: message.chunks.map(writeChunk) })
})

const writeChunk = ({ path, text, gap }: Chunk): Written => {
  const sealer = sealers.get(path)

  try {
    if (FAULT === "fail") throw new Error("OPENBELT_JOURNAL_FAULT=fail")

    const before = failed.has(path) && gap !== undefined ? `${gap}\n` : ""
    const chunk = pack(sealer, Bun.zstdCompressSync(Buffer.from(before + text), { level: 1 }))
    // No O_CREAT: a segment the sweep rolled away isn't made again headless.
    const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND)

    try {
      writeSync(fd, chunk)
    } finally {
      closeSync(fd)
    }

    failed.delete(path)

    return { path, n: text.length, wrote: chunk.length }
  } catch (error) {
    const gone = error instanceof Error && "code" in error && error.code === "ENOENT"

    if (!gone) failed.add(path)

    return { path, n: text.length, wrote: 0, error: String(error), gone }
  }
}
