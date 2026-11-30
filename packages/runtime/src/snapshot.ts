// A copy of the data directory taken while the platform runs (`bun run data backup`, and the base backUpAll uploads).
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { dlopen, FFIType } from "bun:ffi"
import { Database } from "bun:sqlite"

const LOCK_EX = 2

const LOCK_UN = 8

/**
 * `work` holding the snapshot lock (<data>/.snapshot.lock) exclusively: no platform checkpoints or closes an object's file
 * meanwhile (runtime/localdb-worker.ts), so each database file stays as it was while its WAL only grows, and a copy of the two,
 * file by file, is one the next open recovers like a crash's: nothing acknowledged before the copy began is lost.
 */
export const holdingObjects = <A>(data: string, work: () => A): A => {
  const lock = join(data, ".snapshot.lock")

  if (!existsSync(lock)) closeSync(openSync(lock, "a"))

  const libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  })

  const fd = openSync(lock, "r")

  try {
    libc.symbols.flock(fd, LOCK_EX)

    try {
      return work()
    } finally {
      libc.symbols.flock(fd, LOCK_UN)
    }
  } finally {
    closeSync(fd)
    libc.close()
  }
}

/** `from` copied to `to`: a clone where the filesystem can (APFS, btrfs, XFS), so gigabytes take milliseconds; otherwise whole. */
export const copy = (from: string, to: string) => {
  const made = Bun.spawnSync(
    process.platform === "darwin"
      ? ["cp", "-c", "-R", from, to]
      : ["cp", "-a", "--reflink=auto", from, to],
    { stderr: "pipe" },
  )

  if (made.exitCode !== 0) {
    rmSync(to, { recursive: true, force: true })
    throw new Error(`couldn't copy ${from} to ${to}: ${made.stderr.toString().trim()}`)
  }
}

/** The data's namespaces: its folders, not the dot entries (the lock, a base being taken). */
export const namespacesOf = (data: string) =>
  existsSync(data)
    ? readdirSync(data, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => entry.name)
    : []

/**
 * Every namespace of `data` copied into `dest` (made here), under the snapshot lock, then each wake file again as one moment's.
 * Returns a timestamp taken under `LOCK_EX` strictly after any pre-lock worker snapshot/checkpoint released `LOCK_SH`.
 */
export const copyNamespaces = (data: string, dest: string): number => {
  mkdirSync(dest, { recursive: true })

  const copiedAt = holdingObjects(data, () => {
    // Ensure a strictly newer ms than any worker snapshot/frame committed before LOCK_EX was acquired.
    Bun.sleepSync(2)

    const at = Date.now()

    for (const namespace of namespacesOf(data)) copy(join(data, namespace), join(dest, namespace))

    return at
  })

  copyWakeFiles(data, dest)

  return copiedAt
}

/**
 * Each namespace's wake files (<namespace>/.wakes-<process>.sqlite, runtime/actor.ts) copied again, each as one moment's: the
 * platform checkpoints them on its own (they aren't under the snapshot lock), so the file-by-file copy may have caught one between
 * its database and its WAL. SQLite reads a consistent copy beside the platform's writes (VACUUM INTO).
 */
export const copyWakeFiles = (data: string, dest: string) => {
  for (const namespace of namespacesOf(data)) {
    for (const file of readdirSync(join(data, namespace))) {
      if (!file.startsWith(".wakes-") || !file.endsWith(".sqlite")) continue

      const to = join(dest, namespace, file)

      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${to}${suffix}`, { force: true })

      const db = new Database(join(data, namespace, file), { readonly: true })

      try {
        db.query("VACUUM INTO ?").run(to)
      } finally {
        db.close()
      }
    }
  }
}
