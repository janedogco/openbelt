// The journal's sweep, on a thread of its own (journal-window.ts starts this file as a Worker every OPENBELT_JOURNAL_SWEEP_S):
// listing, reading headers and unlinking thousands of files takes seconds on a big machine (5,000 objects: ~1.3 s), and none of it
// may hold the platform's event loop. One process of the machine sweeps at a time (a lock file).
import { closeSync, existsSync, openSync, readFileSync, statSync, unlinkSync } from "node:fs"
import { readdir, stat, unlink } from "node:fs/promises"
import { basename, join, relative } from "node:path"
import { dlopen, FFIType } from "bun:ffi"
import { CAP_BYTES, isAlive, readHeader, undoDirOf, WINDOW_MS } from "./journal-segment.ts"
import { dropUndoBefore, undoSegments } from "./undo.ts"

const libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
})

const LOCK_EX = 2

const LOCK_NB = 4

const LOCK_UN = 8

type Pin = { readonly until: number; readonly paths: ReadonlyArray<string> }

const pinsOf = async (dir: string): Promise<Set<string>> => {
  const pinned = new Set<string>()
  const now = Date.now()

  for (const name of await readdir(join(dir, "pins")).catch(() => [])) {
    const path = join(dir, "pins", name)

    try {
      // SAFETY: a pin journal-bundle.ts wrote.
      const pin = JSON.parse(readFileSync(path, "utf8")) as Pin

      if (pin.until < now) await unlink(path)
      else for (const p of pin.paths) pinned.add(p)
    } catch {
      // half written: next time
    }
  }

  return pinned
}

/** Open object segment paths reported by alive processes (<dir>/p/<pid>.open): never age-deleted while their instance is awake. */
const openOf = async (dir: string): Promise<Set<string>> => {
  const open = new Set<string>()

  for (const name of await readdir(join(dir, "p")).catch(() => [])) {
    if (!name.endsWith(".open")) continue

    const pid = name.slice(0, -5)
    const path = join(dir, "p", name)

    if (!isAlive(pid)) {
      // oxlint-disable-next-line no-await-in-loop -- one dead file at a time
      await unlink(path).catch(() => undefined)
      continue
    }

    try {
      // SAFETY: JSON string array written atomically by journal-writer.ts.
      const paths = JSON.parse(readFileSync(path, "utf8")) as ReadonlyArray<string>

      for (const p of paths) open.add(p)
    } catch {
      // concurrent rename or partial write: next sweep reads it
    }
  }

  return open
}

type Kept = {
  readonly path: string
  readonly size: number
  readonly mtime: number
  readonly actor: string
}

export type SweepReport = {
  readonly bytes: number
  readonly segments: number
  readonly undo: number
  readonly freed: number
  readonly evicted: number
  readonly aged: number
}

/** One sweep, if no other process of the machine is sweeping: drop what aged out, then the oldest until under the cap. */
export const sweep = async (dir: string, now = Date.now()): Promise<SweepReport | undefined> => {
  const lockPath = join(dir, ".sweep.lock")

  if (!existsSync(lockPath)) closeSync(openSync(lockPath, "a"))

  const lock = openSync(lockPath, "r")

  if (libc.symbols.flock(lock, LOCK_EX | LOCK_NB) !== 0) {
    closeSync(lock)

    return undefined
  }

  try {
    const pinned = await pinsOf(dir)
    const open = await openOf(dir)
    const segments: Array<Kept> = []
    let freed = 0
    let aged = 0
    let evicted = 0

    for (const actor of await readdir(join(dir, "o")).catch(() => [])) {
      for (const name of await readdir(join(dir, "o", actor)).catch(() => [])) {
        if (!name.endsWith(".seg")) continue

        const path = join(dir, "o", actor, name)
        const s = await stat(path).catch(() => undefined)

        if (s === undefined) continue

        const wal = path.replace(/\.seg$/, ".wal")
        const walSize = existsSync(wal) ? statSync(wal).size : 0

        segments.push({
          path,
          size: s.size + walSize,
          mtime: s.mtimeMs,
          actor,
        })
      }
    }

    const remove = async (k: Kept) => {
      await unlink(k.path).catch(() => undefined)
      await unlink(k.path.replace(/\.seg$/, ".wal")).catch(() => undefined)
      freed += k.size
    }

    // Aged out: no record for a window. Open segments of awake instances stay alive until the instance sleeps or rotates.
    const kept: Array<Kept> = []

    for (const k of segments) {
      if (now - k.mtime > WINDOW_MS && !pinned.has(k.path) && !open.has(k.path)) {
        // oxlint-disable-next-line no-await-in-loop -- one file after another
        await remove(k)
        aged++
      } else kept.push(k)
    }

    // Each undo log's kept segments' marks (a log per object and file: undo/<actor>/<file's hash>).
    const marksOf = new Map<string, Array<{ readonly path: string; readonly mark: number }>>()
    const logOf = new Map<string, string>()

    for (const k of kept) {
      const header = readHeader(k.path)?.header
      const log = relative(join(dir, "undo"), undoDirOf(dir, k.actor, header?.file ?? ""))

      logOf.set(k.path, log)
      marksOf.set(log, [
        ...(marksOf.get(log) ?? []),
        { path: k.path, mark: header?.mark ?? Number.POSITIVE_INFINITY },
      ])
    }

    // An undo log from its oldest kept segment's mark; none kept: all but a log still being written. Its bytes after.
    const trimUndo = (log: string) => {
      const undo = join(dir, "undo", log)
      const marks = marksOf.get(log) ?? []

      freed += dropUndoBefore(undo, Math.min(...marks.map((m) => m.mark)))

      const last = undoSegments(undo).at(-1)

      if (
        marks.length === 0 &&
        last !== undefined &&
        now - statSync(last.path).mtimeMs > WINDOW_MS
      ) {
        freed += statSync(last.path).size
        unlinkSync(last.path)
      }

      return undoSegments(undo).reduce((sum, s) => sum + statSync(s.path).size, 0)
    }

    const undoOf = new Map<string, number>()

    for (const actor of await readdir(join(dir, "undo")).catch(() => []))
      for (const file of await readdir(join(dir, "undo", actor)).catch(() => []))
        undoOf.set(join(actor, file), trimUndo(join(actor, file)))

    // The machine's cap: the oldest segments go first, pinned ones never.
    let total =
      kept.reduce((sum, k) => sum + k.size, 0) + [...undoOf.values()].reduce((a, b) => a + b, 0)

    const byAge = kept
      .filter((k) => !pinned.has(k.path))
      .toSorted((a, b) => Number(open.has(a.path)) - Number(open.has(b.path)) || a.mtime - b.mtime)

    for (const oldest of byAge) {
      if (total <= CAP_BYTES) break

      // oxlint-disable-next-line no-await-in-loop -- one file after another, until under the cap
      await remove(oldest)
      kept.splice(kept.indexOf(oldest), 1)
      total -= oldest.size
      evicted++
      const log = logOf.get(oldest.path) ?? ""

      marksOf.set(
        log,
        (marksOf.get(log) ?? []).filter((m) => m.path !== oldest.path),
      )

      // Its undo log goes back no further than the object's oldest kept segment now.
      const before = undoOf.get(log) ?? 0
      const after = trimUndo(log)

      undoOf.set(log, after)
      total -= before - after
    }

    const undo = [...undoOf.values()].reduce((a, b) => a + b, 0)

    // A process's own records go once no segment of it is kept and it has stopped.
    for (const name of await readdir(join(dir, "p")).catch(() => [])) {
      if (name.endsWith(".tmp")) continue

      const pid = name.split(".")[0] ?? ""

      if (isAlive(pid) || kept.some((k) => basename(k.path).split("-")[1] === pid)) continue

      const path = join(dir, "p", name)

      freed += (await stat(path).catch(() => undefined))?.size ?? 0
      await unlink(path).catch(() => undefined)
    }

    const own = (await readdir(join(dir, "p")).catch(() => [])).reduce(
      (sum, name) =>
        sum + (existsSync(join(dir, "p", name)) ? statSync(join(dir, "p", name)).size : 0),
      0,
    )

    return {
      bytes: total + own,
      segments: kept.length,
      undo,
      freed,
      evicted,
      aged,
    }
  } finally {
    libc.symbols.flock(lock, LOCK_UN)
    closeSync(lock)
  }
}

declare const self: Worker

// As a thread: one sweep per message, its report back.
if (!Bun.isMainThread)
  self.addEventListener("message", (event: MessageEvent<{ readonly dir: string }>) => {
    void sweep(event.data.dir).then(
      (report) => {
        self.postMessage(report ?? null)

        return report
      },
      (error: unknown) => {
        self.postMessage({ error: String(error) })
      },
    )
  })
