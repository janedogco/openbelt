// Exclusive/shared locks on a data directory so a live platform and `data restore` never collide,
// and two platforms never serve the same namespace simultaneously.
//
// - <data>/.data.lock: shared (LOCK_SH) by every running platform; exclusive (LOCK_EX) by `data restore`.
// - <data>/<namespace>/.platform.lock: exclusive (LOCK_EX) per running platform namespace.
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { dlopen, FFIType } from "bun:ffi"

const LOCK_SH = 1

const LOCK_EX = 2

const LOCK_NB = 4

const LOCK_UN = 8

const F_SETFD = 2

const FD_CLOEXEC = 1

const DATA_LOCK = ".data.lock"

const NAMESPACE_LOCK = ".platform.lock"

const WAIT_MS = Number(process.env["OPENBELT_LOCK_WAIT_MS"] ?? "10000")

const libc = () =>
  dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  })

/** A lock another process holds past the wait: who holds which file, and to stop it first. */
export class LockHeld extends Error {
  override readonly name = "LockHeld"
}

const holderOf = (path: string) => {
  try {
    return readFileSync(path, "utf8").trim() || "a process"
  } catch {
    return "a process"
  }
}

const acquire = (path: string, mode: "shared" | "exclusive", what: string, waitMs: number) => {
  mkdirSync(dirname(path), { recursive: true })

  const fd = openSync(path, "a+")
  const lib = libc()
  const until = Date.now() + waitMs

  // Close-on-exec so child sandboxes/browsers never inherit the lock descriptors.
  lib.symbols.fcntl(fd, F_SETFD, FD_CLOEXEC)

  try {
    while (lib.symbols.flock(fd, (mode === "shared" ? LOCK_SH : LOCK_EX) | LOCK_NB) !== 0) {
      if (Date.now() >= until) {
        closeSync(fd)
        throw new LockHeld(`${what}: ${holderOf(path)} holds ${path}: stop it first`)
      }

      Bun.sleepSync(100)
    }
  } finally {
    lib.close()
  }

  return fd
}

const held: Array<number> = []

/** Hold the data directory (shared) and namespace (exclusive) for the lifetime of this platform process. */
export const holdForServing = (data: string, namespace: string) => {
  const root = resolve(data)
  const dataFd = acquire(join(root, DATA_LOCK), "shared", "openbelt", WAIT_MS)

  try {
    const nsPath = join(root, namespace, NAMESPACE_LOCK)
    const nsFd = acquire(nsPath, "exclusive", "openbelt", WAIT_MS)

    ftruncateSync(nsFd, 0)
    writeSync(nsFd, `pid ${process.pid}\n`)
    held.push(dataFd, nsFd)
  } catch (error) {
    closeSync(dataFd)
    throw error
  }
}

/** Run `work` while holding `<data>/.data.lock` exclusively (fails immediately if any platform is running on `data`). */
export const withDataExclusive = <A>(data: string, what: string, work: () => A): A => {
  const root = resolve(data)
  const fd = acquire(join(root, DATA_LOCK), "exclusive", what, 0)
  const lib = libc()

  try {
    return work()
  } finally {
    lib.symbols.flock(fd, LOCK_UN)
    lib.close()
    closeSync(fd)
  }
}
