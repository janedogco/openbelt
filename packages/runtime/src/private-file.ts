import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs"
import { randomBytes } from "node:crypto"
import { basename, dirname, join } from "node:path"

/**
 * Write a secret or private config file atomically: created with mode 0600 (never world-readable
 * during the write), synced to disk, renamed into place, and its parent directory synced.
 */
export const writePrivateAtomic = (path: string, content: string) => {
  const dir = dirname(path)
  const name = basename(path)

  mkdirSync(dir, { recursive: true, mode: 0o700 })

  const tmp = join(dir, `.${name}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`)
  const bytes = Buffer.from(content, "utf8")

  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)

  try {
    fchmodSync(fd, 0o600)

    let offset = 0

    while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset)

    fsyncSync(fd)
  } catch (error) {
    closeSync(fd)
    rmSync(tmp, { force: true })
    throw error
  }

  closeSync(fd)

  try {
    renameSync(tmp, path)
    chmodSync(path, 0o600)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }

  try {
    const dirFd = openSync(dir, constants.O_RDONLY)

    try {
      fsyncSync(dirFd)
    } finally {
      closeSync(dirFd)
    }
  } catch {
    // Some filesystems do not support fsync on directories.
  }
}
