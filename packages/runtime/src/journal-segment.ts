// A rolling journal's segments on disk (journal-window.ts writes them, journal-sweep.ts rolls them away, journal-bundle.ts reads
// them): the settings they share, a segment's header and chunks, and the code they were recorded on.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from "node:fs"
import { join } from "node:path"
import type { Frame } from "./journal-format.ts"

export const mb = (name: string, fallback: number) => {
  const v = Number(process.env[name] ?? "")

  return Number.isFinite(v) && v > 0 ? v : fallback
}

/** The machine's cap for the journal (segments and undo logs of every process): OPENBELT_JOURNAL_CAP_MB, else OPENBELT_JOURNAL_GB (default 8). */
const capMb = Number(process.env["OPENBELT_JOURNAL_CAP_MB"] ?? "")

export const CAP_BYTES =
  Number.isFinite(capMb) && capMb > 0 ? capMb * 1024 ** 2 : mb("OPENBELT_JOURNAL_GB", 8) * 1024 ** 3

/** How long a segment is kept after its last record: OPENBELT_JOURNAL_WINDOW_MIN, default 60. */
export const WINDOW_MS = mb("OPENBELT_JOURNAL_WINDOW_MIN", 60) * 60_000

export const segmentMagic = "OBSEG1 "

export type SegmentHeader = {
  readonly v: 1
  /** The recording process: runName. */
  readonly pid: string
  readonly o: number
  readonly actor: string | null
  /** The object's file on the machine that recorded it. */
  readonly file: string | null
  readonly start: number
  /** The undo log's next record when the instance started: its file then is the main file rolled back to here. */
  readonly mark: number | null
  readonly wal: boolean
  /** The sealer's public half (base64), or null: not sealed. */
  readonly seal: string | null
  readonly commit: string
  readonly fingerprint: string
}

// ---- the code a journal was recorded on ----

const SOURCE_DIRS = [
  "packages/model/src",
  "packages/runtime/src",
  "packages/client/src",
  "apps/platform/src",
] as const

/**
 * What the platform's code is, by content: a hash of every source file under packages/{model,runtime,client}/src and
 * apps/platform/src. A clean checkout of the recorded commit (with or without .git: `git archive`) gives the same; a
 * different commit or a changed file doesn't.
 */
export const codeFingerprint = (repoRoot = join(import.meta.dir, "../../..")) => {
  const hasher = new Bun.CryptoHasher("sha256")

  for (const rel of SOURCE_DIRS) {
    const src = join(repoRoot, rel)

    if (!existsSync(src)) continue

    // SAFETY: readdirSync with a string path (no withFileTypes) lists names as strings.
    const files = (readdirSync(src, { recursive: true }) as Array<string>)
      .filter((f) => /\.(?:ts|tsx|js|json)$/.test(f) && !f.includes("node_modules"))
      .toSorted()

    for (const f of files) {
      hasher.update(`${rel}/${f}`)
      hasher.update(readFileSync(join(src, f)))
    }
  }

  return hasher.digest("hex").slice(0, 20)
}

// ---- segments ----

export const lengthPrefixed = (bytes: Uint8Array) => {
  const head = Buffer.alloc(4)

  head.writeUInt32LE(bytes.byteLength, 0)

  return Buffer.concat([head, bytes])
}

/** A segment's header, read from its first line. */
export const readHeader = (path: string): { header: SegmentHeader; start: number } | undefined => {
  let fd: number

  try {
    fd = openSync(path, "r")
  } catch {
    return undefined
  }

  try {
    const head = Buffer.alloc(4096)
    const got = readSync(fd, head, 0, head.length, 0)
    const nl = head.subarray(0, got).indexOf(10)

    if (nl < 0 || head.subarray(0, segmentMagic.length).toString() !== segmentMagic)
      return undefined

    return {
      // SAFETY: the line this module wrote.
      header: JSON.parse(head.subarray(segmentMagic.length, nl).toString()) as SegmentHeader,
      start: nl + 1,
    }
  } finally {
    closeSync(fd)
  }
}

/** A segment's chunks, opened (unsealed and decompressed) by `open`; a chunk cut short by a kill ends it. */
export const readChunks = (
  path: string,
  from: number,
  openChunk: (chunk: Uint8Array) => Uint8Array,
): Array<Uint8Array> => {
  const bytes = readFileSync(path)
  const chunks: Array<Uint8Array> = []

  for (let at = from; at + 4 <= bytes.length;) {
    const length = bytes.readUInt32LE(at)

    if (at + 4 + length > bytes.length) break

    chunks.push(openChunk(bytes.subarray(at + 4, at + 4 + length)))
    at += 4 + length
  }

  return chunks
}

/** Split a chunk's records (UTF-8 text, a newline between). */
export const framesOf = function* (chunk: Uint8Array): Iterable<Frame> {
  const text = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("utf8")

  let from = 0

  for (;;) {
    const at = text.indexOf("\n", from)
    const end = at < 0 ? text.length : at

    if (end > from) yield text.slice(from, end)

    if (at < 0) return

    from = at + 1
  }
}

/** An object's undo log for one file (an actor's file at another path, e.g. another data directory, has a log of its own). */
export const undoDirOf = (dir: string, actor: string, file: string) =>
  join(dir, "undo", actor, Bun.hash(file).toString(36))

/**
 * A process's name in the journal: its pid and when it started. A container's pids repeat on every restart (the server is pid 36
 * each time), so a pid alone names every run of it, and each run's statement texts (p/<pid>.seg) replace the last run's.
 */
export const runName = (pid = process.pid, at = Math.round(performance.timeOrigin)) =>
  `${pid}_${at.toString(36)}`

/** This process's run: journal-window.ts sets it when it opens a sink; its sweep thread inherits the environment. */
const RUN = "OPENBELT_JOURNAL_RUN"

export const setOwnRun = (run: string) => {
  process.env[RUN] = run
}

/** Whether a run still goes: its pid answers and, when that pid is this process's, it is this run. */
export const isAlive = (run: string) => {
  const pid = Number.parseInt(run, 10)

  if (!Number.isInteger(pid)) return false

  if (pid === process.pid) return run === process.env[RUN]

  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}
