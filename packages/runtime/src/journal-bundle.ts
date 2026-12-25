// Capture: an incident's windows, pinned before they roll away and bundled into one file a person downloads (`POST
// /_ops/journal/capture`, `bun run drive capture`), and opened again on the owner's machine to replay (`bun scripts/ops/replay/index.ts
// <bundle>`). Also the reader of a journal directory (journal-sink.ts openSource).
//
// A bundle (.obb): "OBBUNDLE1\n", then entries (a 4-byte name length, the name, an 8-byte length, the bytes), the last one
// `manifest.json`. Its entries are the journal's own files as they are on disk (still sealed): each object's segments and WAL copies
// in the window, the processes' own records, the object's undo log from its oldest segment's mark, and the object's file as it is now
// (`db/<actor>.sqlite`: chunks of 4 MB, each zstd-compressed and sealed to the owner's key; a copy taken while the file is written,
// made whole by the undo records copied after it). The manifest says, in plain text, what is in it: the commit and code fingerprint
// it was recorded on, why it was taken, the objects and sizes.
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { open as openFile, readFile, type FileHandle } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join, relative } from "node:path"
import { dlopen, FFIType } from "bun:ffi"
import type { Frame } from "./journal-format.ts"
import type { Source } from "./journal-sink.ts"
import {
  codeFingerprint,
  framesOf,
  readChunks,
  readHeader,
  type SegmentHeader,
  segmentMagic,
  undoDirOf,
} from "./journal-segment.ts"
import { windowSink } from "./journal-window.ts"
import { openerFor, sealerFor } from "./seal.ts"
import {
  brokenAt,
  type Cut,
  fileChanged,
  nextUndoSeq,
  rollBack,
  undoCuts,
  undoRecords,
  undoSegmentsFor,
  type Unsealer,
} from "./undo.ts"

const BUNDLE_MAGIC = "OBBUNDLE1\n"

const CHUNK = 4 * 1024 * 1024

const mb = (name: string, fallback: number) => {
  const v = Number(process.env[name] ?? "")

  return Number.isFinite(v) && v > 0 ? v : fallback
}

/** The bundles a machine keeps (OPENBELT_JOURNAL_BUNDLES_GB, default 4): the oldest go first. */
const BUNDLES_BYTES = mb("OPENBELT_JOURNAL_BUNDLES_GB", 4) * 1024 ** 3

/** Already-uploaded bundles kept locally (OPENBELT_JOURNAL_UPLOADED_MB, default 128): remote R2 holds the rest. */
const UPLOADED_BUNDLES_BYTES = mb("OPENBELT_JOURNAL_UPLOADED_MB", 128) * 1024 ** 2

/** Captures a trigger may take across all processes (a person asking is not counted): 4 per 10 minutes, 1 per reason per 10 minutes, 1 per object per 5 minutes. */
const AUTO_PER_10_MIN = mb("OPENBELT_JOURNAL_CAPTURES", 4)

const AUTO_WINDOW_MS = 10 * 60_000

const WHY_GAP_MS = 10 * 60_000

const OBJECT_GAP_MS = 5 * 60_000

const libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
})

const LOCK_EX = 2

const LOCK_UN = 8

/** At most this many objects in one capture (a time range over a busy machine names hundreds). */
const MAX_OBJECTS = 64

export type Manifest = {
  readonly v: 1
  readonly id: string
  readonly why: string
  readonly at: number
  readonly commit: string
  readonly fingerprint: string
  /** The owner's key the parts are sealed to (its public half), or null: not sealed. */
  readonly sealedTo: string | null
  /** The db copies' sealer header (base64), or null. */
  readonly dbSeal: string | null
  readonly objects: ReadonlyArray<{
    readonly actor: string
    readonly segments: ReadonlyArray<string>
    readonly db: string | null
    readonly dbBytes: number
    /** The undo log's next record when the copy of the file ended: every record it crossed is in the bundle. */
    readonly undoUpTo: number
    readonly undo: ReadonlyArray<string>
    /** The object's file on the recording machine: segments recorded on another (another data directory) can't be rebuilt. */
    readonly file: string | null
    /** Where the file changed outside its undo log: windows starting at or before a cut's `breaks` can't be rebuilt. */
    readonly cuts: ReadonlyArray<Cut>
  }>
  /** Each recorded process and the code it ran: a window across a deploy holds two. */
  readonly processes: ReadonlyArray<{
    readonly pid: string
    readonly commit: string
    readonly fingerprint: string
  }>
  readonly bytes: number
  readonly ms: number
}

export type CaptureRequest = {
  readonly why: string
  readonly actors?: ReadonlyArray<string>
  /** Objects with a segment written in this range (ms since the epoch). */
  readonly from?: number
  readonly to?: number
  /** A trigger (not a person): rate-limited. */
  readonly auto?: boolean
  /** A stop's or a crash's: not held back by an earlier capture of the same objects (only by the count per 10 minutes). */
  readonly last?: boolean
}

type CaptureState = {
  readonly auto: Array<number>
  readonly byObject: Record<string, number>
  readonly byWhy: Record<string, number>
}

const readCaptureState = (path: string): CaptureState => {
  if (!existsSync(path)) return { auto: [], byObject: {}, byWhy: {} }

  try {
    // SAFETY: state written atomically by allowed() under flock.
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<CaptureState>

    return {
      auto: Array.isArray(parsed.auto) ? parsed.auto.filter((n) => typeof n === "number") : [],
      byObject:
        parsed.byObject !== null && typeof parsed.byObject === "object"
          ? { ...parsed.byObject }
          : {},
      byWhy: parsed.byWhy !== null && typeof parsed.byWhy === "object" ? { ...parsed.byWhy } : {},
    }
  } catch {
    return { auto: [], byObject: {}, byWhy: {} }
  }
}

/** Whether a trigger may capture these objects now across all processes; records the capture when it may. */
const allowed = (
  dir: string,
  why: string,
  actors: ReadonlyArray<string>,
  now: number,
  last: boolean,
) => {
  const bundlesDir = join(dir, "bundles")

  mkdirSync(bundlesDir, { recursive: true })

  const lockPath = join(bundlesDir, ".capture.lock")

  if (!existsSync(lockPath)) closeSync(openSync(lockPath, "a"))

  const lock = openSync(lockPath, "r")

  libc.symbols.flock(lock, LOCK_EX)

  try {
    const statePath = join(bundlesDir, ".capture-state.json")
    const state = readCaptureState(statePath)
    const auto = state.auto.filter((at) => now - at <= AUTO_WINDOW_MS)

    const byObject: Record<string, number> = {}

    for (const [k, at] of Object.entries(state.byObject))
      if (now - at <= OBJECT_GAP_MS) byObject[k] = at

    const byWhy: Record<string, number> = {}

    for (const [k, at] of Object.entries(state.byWhy)) if (now - at <= WHY_GAP_MS) byWhy[k] = at

    if (!last && now - (byWhy[why] ?? 0) <= WHY_GAP_MS) return []

    const fresh = last ? actors : actors.filter((a) => now - (byObject[a] ?? 0) > OBJECT_GAP_MS)

    if (auto.length >= AUTO_PER_10_MIN || fresh.length === 0) return []

    auto.push(now)
    byWhy[why] = now

    for (const a of fresh) byObject[a] = now

    const tmp = `${statePath}.${process.pid}.tmp`

    writeFileSync(tmp, JSON.stringify({ auto, byObject, byWhy }))
    renameSync(tmp, statePath)

    return fresh
  } finally {
    libc.symbols.flock(lock, LOCK_UN)
    closeSync(lock)
  }
}

const segmentsOf = (dir: string, actor: string) =>
  existsSync(join(dir, "o", actor))
    ? readdirSync(join(dir, "o", actor))
        .filter((n) => n.endsWith(".seg"))
        .map((n) => join("o", actor, n))
        .toSorted((a, b) => Number(basename(a).split("-")[0]) - Number(basename(b).split("-")[0]))
    : []

/** The objects with a segment written between `from` and `to`. */
const actorsBetween = (dir: string, from: number, to: number) =>
  readdirSync(join(dir, "o")).filter((actor) =>
    segmentsOf(dir, actor).some((rel) => {
      const s = statSync(join(dir, rel))
      const start = Number(basename(rel).split("-")[0])

      return s.mtimeMs >= from && start <= to
    }),
  )

/** A bundle being written: entries appended through the file's handle, off the main thread (a capture never stalls events). */
class Writer {
  size = 0

  private constructor(private readonly handle: FileHandle) {}

  static async open(path: string) {
    const writer = new Writer(await openFile(path, "w"))

    await writer.raw(Buffer.from(BUNDLE_MAGIC))

    return writer
  }

  async raw(bytes: Uint8Array) {
    await this.handle.write(bytes, 0, bytes.byteLength, this.size)
    this.size += bytes.byteLength
  }

  /** An entry's head; returns where its length is, for an entry streamed in (`patch`). */
  async begin(name: string, length: number) {
    const head = Buffer.alloc(4 + Buffer.byteLength(name) + 8)

    head.writeUInt32LE(Buffer.byteLength(name), 0)
    head.write(name, 4)
    head.writeBigUInt64LE(BigInt(length), 4 + Buffer.byteLength(name))
    await this.raw(head)

    return this.size - 8
  }

  async patch(at: number, length: number) {
    const bytes = Buffer.alloc(8)

    bytes.writeBigUInt64LE(BigInt(length), 0)
    await this.handle.write(bytes, 0, 8, at)
  }

  async entry(name: string, bytes: Uint8Array) {
    await this.begin(name, bytes.byteLength)
    await this.raw(bytes)
  }

  async file(name: string, path: string) {
    await this.entry(name, await readFile(path))
  }

  async close() {
    await this.handle.close()
  }
}

/** Keep the bundles under their cap: already-uploaded oldest go first, then un-uploaded oldest. */
const trimBundles = (dir: string) => {
  const bundles = readdirSync(join(dir, "bundles"))
    .filter((n) => n.endsWith(".obb"))
    .map((n) => {
      const path = join(dir, "bundles", n)
      const uploaded = existsSync(path.replace(/\.obb$/, ".uploaded"))

      return { path, uploaded, s: statSync(path) }
    })
    .toSorted((a, b) => Number(b.uploaded) - Number(a.uploaded) || a.s.mtimeMs - b.s.mtimeMs)

  let total = bundles.reduce((sum, b) => sum + b.s.size, 0)

  for (const b of bundles) {
    if (total <= BUNDLES_BYTES) break

    unlinkSync(b.path)
    rmSync(b.path.replace(/\.obb$/, ".uploaded"), { force: true })
    rmSync(b.path.replace(/\.obb$/, ".upload-refused"), { force: true })
    total -= b.s.size
  }
}

/** Cap locally retained bundles that already finished uploading, removing oldest first. */
export const trimUploadedBundles = (dir: string, limitBytes = UPLOADED_BUNDLES_BYTES) => {
  const bundlesDir = join(dir, "bundles")

  if (!existsSync(bundlesDir)) return 0

  const uploaded = readdirSync(bundlesDir)
    .filter((n) => n.endsWith(".obb"))
    .flatMap((n) => {
      const path = join(bundlesDir, n)

      return existsSync(path.replace(/\.obb$/, ".uploaded")) ? [{ path, s: statSync(path) }] : []
    })
    .toSorted((a, b) => a.s.mtimeMs - b.s.mtimeMs)

  let total = uploaded.reduce((sum, b) => sum + b.s.size, 0)
  let removed = 0

  for (const b of uploaded) {
    if (total <= limitBytes) break

    rmSync(b.path, { force: true })
    rmSync(b.path.replace(/\.obb$/, ".uploaded"), { force: true })
    rmSync(b.path.replace(/\.obb$/, ".upload-refused"), { force: true })
    total -= b.s.size
    removed++
  }

  return removed
}

/**
 * Bundle the windows of `request`'s objects (by id, or every object written in a time range) into `<dir>/bundles/<id>.obb`.
 * Undefined when a trigger's rate limit refuses it or no object has a window. Call after every process flushed (machineCapture).
 */
export const capture = async (dir: string, request: CaptureRequest) => {
  const began = Date.now()

  const named =
    request.actors ??
    (request.from === undefined ? [] : actorsBetween(dir, request.from, request.to ?? began))

  const withWindow = [...new Set(named)].filter((a) => segmentsOf(dir, a).length > 0)

  const actors = (
    request.auto === true
      ? allowed(dir, request.why, withWindow, began, request.last === true)
      : withWindow
  ).slice(0, MAX_OBJECTS)

  if (actors.length === 0) return undefined

  await windowSink()?.drain()

  const id = `${new Date(began).toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}`
  const key = process.env["OPENBELT_JOURNAL_KEY"] || undefined
  const sealer = key === undefined ? undefined : sealerFor(key)

  const chosen = actors.map((actor) => ({
    actor,
    segments: segmentsOf(dir, actor),
  }))

  const pin = join(dir, "pins", `${id}.json`)

  // Pinned: the sweep keeps them while they're copied.
  writeFileSync(
    pin,
    JSON.stringify({
      until: began + 30 * 60_000,
      paths: chosen.flatMap((c) => c.segments.map((s) => join(dir, s))),
    }),
  )

  const partial = join(dir, "bundles", `${id}.obb.partial`)
  const out = await Writer.open(partial)
  const pids = new Map<string, { commit: string; fingerprint: string }>()
  const objects: Array<Manifest["objects"][number]> = []

  try {
    for (const { actor, segments } of chosen) {
      const headers = segments.flatMap((rel) => {
        const h = readHeader(join(dir, rel))

        return h === undefined ? [] : [{ rel, header: h.header }]
      })

      for (const { rel, header } of headers) {
        pids.set(header.pid, {
          commit: header.commit,
          fingerprint: header.fingerprint,
        })
        // oxlint-disable-next-line no-await-in-loop -- one entry after another, in the bundle's order
        await out.file(rel, join(dir, rel))

        const wal = join(dir, rel.replace(/\.seg$/, ".wal"))

        // oxlint-disable-next-line no-await-in-loop -- as above
        if (existsSync(wal)) await out.file(rel.replace(/\.seg$/, ".wal"), wal)
      }

      const file = headers.at(-1)?.header.file ?? null
      let dbBytes = 0

      // The file as it is now, copied while it's written: the undo records copied after it make it whole.
      if (file !== null && existsSync(file)) {
        // oxlint-disable-next-line no-await-in-loop -- one object after another
        const source = await openFile(file, "r")
        // oxlint-disable-next-line no-await-in-loop -- as above
        const lengthAt = await out.begin(`db/${actor}.sqlite`, 0)
        const from = out.size

        try {
          const buffer = Buffer.alloc(CHUNK)

          for (let at = 0; ; at += CHUNK) {
            // oxlint-disable-next-line no-await-in-loop -- one chunk after another: a file of any size in 4 MB of memory
            const { bytesRead } = await source.read(buffer, 0, CHUNK, at)

            if (bytesRead === 0) break

            // oxlint-disable-next-line no-await-in-loop -- as above
            const packed = await Bun.zstdCompress(buffer.subarray(0, bytesRead))

            const sealed = sealer === undefined ? packed : sealer.seal(packed)
            const head = Buffer.alloc(4)

            head.writeUInt32LE(sealed.byteLength, 0)
            // oxlint-disable-next-line no-await-in-loop -- as above
            await out.raw(Buffer.concat([head, sealed]))
            dbBytes += bytesRead
          }
        } finally {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await source.close()
        }

        // oxlint-disable-next-line no-await-in-loop -- as above
        await out.patch(lengthAt, out.size - from)
      }

      const undoDir = undoDirOf(dir, actor, file ?? "")

      const marks = headers
        .filter((h) => h.header.file === file)
        .map((h) => h.header.mark ?? Number.POSITIVE_INFINITY)

      // Changed outside the log since its last checkpoint (and no instance started since to say so): every window is broken.
      const changed = file === null ? undefined : fileChanged(undoDir, file)

      const cuts = [
        ...undoCuts(undoDir),
        ...(changed === undefined
          ? []
          : [{ breaks: Number.MAX_SAFE_INTEGER, at: began, why: changed }]),
      ]

      const upTo = nextUndoSeq(undoDir)

      const undo: Array<string> = []

      for (const s of undoSegmentsFor(undoDir, Math.min(...marks), Number.POSITIVE_INFINITY)) {
        const rel = relative(dir, s.path)

        // oxlint-disable-next-line no-await-in-loop -- one entry after another
        await out.file(rel, s.path)
        undo.push(rel)
      }

      objects.push({
        actor,
        segments: headers.map((h) => h.rel),
        db: file === null ? null : `db/${actor}.sqlite`,
        dbBytes,
        undoUpTo: upTo,
        undo,
        file,
        cuts,
      })
    }

    for (const pid of pids.keys()) {
      const own = join("p", `${pid}.seg`)

      // oxlint-disable-next-line no-await-in-loop -- one entry after another
      if (existsSync(join(dir, own))) await out.file(own, join(dir, own))

      if (existsSync(join(dir, "p", `${pid}.closed`)))
        // oxlint-disable-next-line no-await-in-loop -- as above
        await out.file(join("p", `${pid}.closed`), join(dir, "p", `${pid}.closed`))
    }

    // The incident's code: the newest process's.
    const newest = [...pids.values()].at(-1)

    const manifest: Manifest = {
      v: 1,
      id,
      why: request.why,
      at: began,
      commit: newest?.commit ?? "",
      fingerprint: newest?.fingerprint ?? "",
      sealedTo: key ?? null,
      dbSeal: sealer === undefined ? null : Buffer.from(sealer.header).toString("base64"),
      objects,
      processes: [...pids].map(([pid, code]) => ({ pid, ...code })),
      bytes: 0,
      ms: 0,
    }

    const finished = { ...manifest, bytes: out.size, ms: Date.now() - began }

    await out.entry("manifest.json", Buffer.from(JSON.stringify(finished)))
    await out.close()
    renameSync(partial, join(dir, "bundles", `${id}.obb`))
    trimBundles(dir)

    return {
      ...finished,
      path: join(dir, "bundles", `${id}.obb`),
      bytes: out.size,
    }
  } catch (error) {
    await out.close()
    rmSync(partial, { force: true })
    throw error
  } finally {
    rmSync(pin, { force: true })
  }
}

// ---- on the owner's machine: open a bundle ----

/** A bundle's entries: name, offset and length, without reading them. */
const bundleEntries = (path: string) => {
  const fd = openSync(path, "r")
  const size = statSync(path).size
  const entries = new Map<string, { at: number; length: number }>()

  try {
    const magic = Buffer.alloc(BUNDLE_MAGIC.length)

    readSync(fd, magic, 0, magic.length, 0)

    if (magic.toString() !== BUNDLE_MAGIC) throw new Error(`${path} is not a journal bundle`)

    for (let at = BUNDLE_MAGIC.length; at + 4 <= size;) {
      const n = Buffer.alloc(4)

      readSync(fd, n, 0, 4, at)

      const nameLength = n.readUInt32LE(0)
      const head = Buffer.alloc(nameLength + 8)

      readSync(fd, head, 0, head.length, at + 4)

      const name = head.subarray(0, nameLength).toString()
      const length = Number(head.readBigUInt64LE(nameLength))

      entries.set(name, { at: at + 4 + nameLength + 8, length })
      at += 4 + nameLength + 8 + length
    }
  } finally {
    closeSync(fd)
  }

  return entries
}

const readEntry = (path: string, entry: { at: number; length: number }) => {
  const fd = openSync(path, "r")

  try {
    const bytes = Buffer.alloc(entry.length)

    readSync(fd, bytes, 0, entry.length, entry.at)

    return bytes
  } finally {
    closeSync(fd)
  }
}

/** The bundle's manifest. */
export const bundleManifest = (path: string): Manifest => {
  const found = bundleEntries(path).get("manifest.json")

  if (found === undefined) throw new Error(`${path} has no manifest: cut short?`)

  // SAFETY: the manifest capture wrote.
  return JSON.parse(readEntry(path, found).toString()) as Manifest
}

/** The recording process of a bundle entry: `p/<pid>.seg`, `o/<actor>/<start>-<pid>-<o>.seg`. */
const pidOf = (name: string) => basename(name).split(/[-.]/)[name.startsWith("p/") ? 0 : 1] ?? ""

/** The owner's private key: OPENBELT_JOURNAL_PRIVATE_KEY, else ~/.config/openbelt/journal.key. */
export const privateKey = (given?: string) => {
  if (given !== undefined) return readFileSync(given, "utf8").trim()

  const env = process.env["OPENBELT_JOURNAL_PRIVATE_KEY"]

  if (env !== undefined && env !== "") return env

  const file = join(homedir(), ".config", "openbelt", "journal.key")

  return existsSync(file) ? readFileSync(file, "utf8").trim() : undefined
}

/** The chunks of a segment or WAL copy, unsealed (with `unseal`, when sealed) and decompressed. */
const plainChunks = (
  path: string,
  from: number,
  open: ((c: Uint8Array) => Uint8Array) | undefined,
) =>
  readChunks(path, from, (chunk) =>
    Bun.zstdDecompressSync(open === undefined ? chunk : open(chunk)),
  )

const opener = (key: string | undefined, header: string | null, what: string) => {
  if (header === null) return undefined

  if (key === undefined)
    throw new Error(
      `${what} is sealed: unsealing needs the owner's private key (OPENBELT_JOURNAL_PRIVATE_KEY or ~/.config/openbelt/journal.key)`,
    )

  return openerFor(key, Buffer.from(header, "base64"))
}

/**
 * Open a bundle into `out` as a plain journal directory a replay reads: segments unsealed, and each object's file at each of its
 * segments' starts (`snap/<segment>.sqlite`, + `-wal`), rebuilt from the file's copy rolled back through its undo log. Refuses a
 * bundle recorded on other code than this checkout's, naming the commit to check out.
 */
export const openBundle = (path: string, out: string, key = privateKey()) => {
  const manifest = bundleManifest(path)
  const here = codeFingerprint()

  // A window across a deploy holds processes of two builds: this checkout replays the ones that ran its code.
  const mine = new Set(manifest.processes.filter((p) => p.fingerprint === here).map((p) => p.pid))

  const others = manifest.processes.filter((p) => !mine.has(p.pid))

  if (mine.size === 0) {
    const commits = [...new Set(manifest.processes.map((p) => p.commit || "(unknown)"))]

    throw new Error(
      `this bundle was recorded on commit ${commits.join(" and ")} (code ${[...new Set(manifest.processes.map((p) => p.fingerprint))].join(", ")}); this checkout's platform code is ${here}. Check out ${commits.at(-1)} (git worktree add <dir> ${commits.at(-1)}) and replay there.`,
    )
  }

  const entries = bundleEntries(path)

  const raw = (name: string) => {
    const e = entries.get(name)

    if (e === undefined) throw new Error(`${path} lacks ${name}`)

    return readEntry(path, e)
  }

  const unseal: Unsealer | undefined =
    key === undefined ? undefined : (header) => openerFor(key, header)

  mkdirSync(join(out, "snap"), { recursive: true })

  // Segments and processes' records, unsealed: a plain journal directory.
  const plainSegment = (name: string) => {
    const target = join(out, name)

    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, raw(name))

    const found = readHeader(target)

    if (found === undefined) throw new Error(`${name} in ${path} has no header`)

    const open = opener(key, found.header.seal, name)
    const chunks = plainChunks(target, found.start, open)
    const header: SegmentHeader = { ...found.header, seal: null }

    writeFileSync(
      target,
      Buffer.concat([
        Buffer.from(`${segmentMagic}${JSON.stringify(header)}\n`),
        ...chunks.flatMap((c) => {
          const z = Bun.zstdCompressSync(c)
          const n = Buffer.alloc(4)

          n.writeUInt32LE(z.byteLength, 0)

          return [n, z]
        }),
      ]),
    )

    return { header: found.header, open }
  }

  for (const name of entries.keys())
    if (!mine.has(pidOf(name))) continue
    else if (name.startsWith("p/") && name.endsWith(".seg")) plainSegment(name)
    else if (name.startsWith("p/") && name.endsWith(".closed"))
      writeFileSync(join(out, name), raw(name))

  for (const object of manifest.objects) {
    // Another build's segments aren't replayed here, but their marks still order the roll back.
    const segments = object.segments.map((name) => ({
      name,
      ...plainSegment(name),
      kept: mine.has(pidOf(name)),
    }))

    for (const s of segments) if (!s.kept) rmSync(join(out, s.name), { force: true })

    for (const u of object.undo) {
      mkdirSync(join(out, dirname(u)), { recursive: true })
      writeFileSync(join(out, u), raw(u))
    }

    if (object.db === null) continue

    // The file as captured, unsealed and decompressed, a chunk at a time.
    const work = join(out, "snap", `${object.actor}.now.sqlite`)
    const entry = entries.get(object.db)

    if (entry === undefined) throw new Error(`${path} lacks ${object.db}`)

    const dbOpen = opener(key, manifest.dbSeal, object.db)
    const fd = openSync(work, "w")

    try {
      for (let at = 0; at + 4 <= entry.length;) {
        const n = readEntry(path, {
          at: entry.at + at,
          length: 4,
        }).readUInt32LE(0)

        const chunk = readEntry(path, { at: entry.at + at + 4, length: n })

        writeSync(fd, Bun.zstdDecompressSync(dbOpen === undefined ? chunk : dbOpen(chunk)))
        at += 4 + n
      }
    } finally {
      closeSync(fd)
    }

    // Newest mark first: roll back to each segment's start in turn (the records between it and the newer one), keeping the file there.
    const records = undoRecords(
      undoDirOf(out, object.actor, object.file ?? ""),
      0,
      unseal,
      object.undoUpTo,
    )

    let upper = Number.POSITIVE_INFINITY

    for (const { name, header, open, kept } of segments.toReversed()) {
      const snap = join(out, "snap", `${basename(name, ".seg")}.sqlite`)
      const why = brokenWhy(header, object.file, object.cuts)

      // Said, never rebuilt wrong (a cut breaks every older window too).
      if (why !== undefined) {
        if (kept) writeFileSync(`${snap}.broken`, why)

        continue
      }

      const mark = header.mark ?? upper
      const below = upper

      rollBack(
        work,
        records.filter((r) => r.seq >= mark && r.seq < below),
        mark,
      )
      upper = mark

      if (!kept) continue

      copyFileSync(work, snap)

      if (header.wal)
        writeFileSync(
          `${snap}-wal`,
          Buffer.concat(walChunks(raw(name.replace(/\.seg$/, ".wal")), open)),
        )
    }

    unlinkSync(work)
  }

  return { manifest, others }
}

const walChunks = (bytes: Buffer, open: ((c: Uint8Array) => Uint8Array) | undefined) => {
  const parts: Array<Uint8Array> = []

  for (let at = 0; at + 4 <= bytes.length;) {
    const n = bytes.readUInt32LE(at)
    const chunk = bytes.subarray(at + 4, at + 4 + n)

    parts.push(Bun.zstdDecompressSync(open === undefined ? chunk : open(chunk)))
    at += 4 + n
  }

  return parts
}

// ---- the reader: a journal directory (a live window, or an opened bundle) ----

/** A window that can't be rebuilt, and why (replay says so instead of replaying a wrong file). */
export class WindowBroken extends Error {
  override readonly name = "WindowBroken"
}

/** Why the window a segment starts can't be rebuilt from `file` with these cuts, or undefined when it can. */
const brokenWhy = (header: SegmentHeader, file: string | null, cuts: ReadonlyArray<Cut>) => {
  if (header.file !== file)
    return `recorded on another file (${header.file ?? "none"}) than the one kept (${file ?? "none"})`

  const cut = brokenAt(cuts, header.mark ?? 0)

  return cut === undefined ? undefined : `${cut.why}, at ${new Date(cut.at).toISOString()}`
}

/**
 * The file at a segment's start, for a live window (not a bundle): the object's file copied now and rolled back through its undo log.
 * Kept in `<dir>/.mat/`.
 */
const materialize = (dir: string, rel: string, key: string | undefined) => {
  const target = join(dir, ".mat", `${basename(rel, ".seg")}.sqlite`)

  if (existsSync(target)) return target

  const found = readHeader(join(dir, rel))

  if (found === undefined || found.header.file === null || found.header.actor === null)
    throw new Error(`${rel}: no header, or not an object's segment`)

  const { header } = found
  const file = header.file ?? ""
  const undo = undoDirOf(dir, header.actor ?? "", file)
  const changed = existsSync(file) ? fileChanged(undo, file) : "the file was deleted or moved"

  const why = brokenWhy(header, file, [
    ...undoCuts(undo),
    ...(changed === undefined
      ? []
      : [{ breaks: Number.MAX_SAFE_INTEGER, at: Date.now(), why: changed }]),
  ])

  if (why !== undefined) throw new WindowBroken(`${rel}: ${why}`)

  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(file, `${target}.part`)

  const unseal: Unsealer | undefined = key === undefined ? undefined : (h) => openerFor(key, h)

  const records = undoRecords(undo, header.mark ?? 0, unseal)

  rollBack(`${target}.part`, records, header.mark ?? 0)

  if (header.wal) {
    const open = opener(key, header.seal, rel)

    writeFileSync(
      `${target}-wal`,
      Buffer.concat(walChunks(readFileSync(join(dir, rel.replace(/\.seg$/, ".wal"))), open)),
    )
  }

  renameSync(`${target}.part`, target)

  return target
}

/** A journal directory as a replay reads it: each process's own records, then its objects' segments, oldest first. */
export const windowSource = (dir: string, key = privateKey()): Source => {
  const segmentsOfPid = (pid: string) =>
    (existsSync(join(dir, "o")) ? readdirSync(join(dir, "o")) : [])
      .flatMap((actor) =>
        readdirSync(join(dir, "o", actor))
          .filter((n) => n.endsWith(".seg") && n.split("-")[1] === pid)
          .map((n) => join(dir, "o", actor, n)),
      )
      .toSorted((a, b) => Number(basename(a).split("-")[0]) - Number(basename(b).split("-")[0]))

  const framesOfSegment = function* (path: string): Iterable<Frame> {
    const found = readHeader(path)

    if (found === undefined) return

    for (const chunk of plainChunks(path, found.start, opener(key, found.header.seal, path)))
      yield* framesOf(chunk)
  }

  return {
    processes: () =>
      readdirSync(join(dir, "p"))
        .filter((n) => n.endsWith(".seg"))
        .map((n) => n.slice(0, -4)),
    records: function* (pid) {
      yield* framesOfSegment(join(dir, "p", `${pid}.seg`))

      for (const path of segmentsOfPid(pid)) yield* framesOfSegment(path)
    },
    snapshotPath: (_pid, snap) => {
      const opened = join(dir, "snap", `${basename(snap, ".seg")}.sqlite`)

      if (existsSync(`${opened}.broken`))
        throw new WindowBroken(`${snap}: ${readFileSync(`${opened}.broken`, "utf8")}`)

      return existsSync(opened) ? opened : materialize(dir, snap, key)
    },
  }
}

/** Whether `path` is a bundle file (else a journal directory). */
export const isBundle = (path: string) => existsSync(path) && statSync(path).isFile()
