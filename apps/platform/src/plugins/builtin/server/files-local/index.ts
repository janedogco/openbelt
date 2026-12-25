// Built-in local disk file store plugin (scheme "disk"): stores uploaded app files under
// <dataDir>/<namespace>/files/ with atomic rename, periodic partial-file touch, and orphan sweep.
import { createHash } from "node:crypto"
import {
  constants as fsConstants,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  utimes,
  writeFile,
} from "node:fs/promises"
import { dirname, join } from "node:path"
import type {
  PluginFileStore,
  PluginFileStoreFailed,
  PluginFileStoreFailure,
  PluginFileStoreStored,
} from "@openbelt/plugin"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { define } from "../../../kernel/host.ts"

const MB = 1024 * 1024

/** How often a disk upload touches its temporary file; one idle ten times as long belongs to no live upload. */
const DISK_TOUCH_MS = 60_000

class Stopped extends Error {
  constructor(
    readonly failed: PluginFileStoreFailed,
    message: string,
  ) {
    super(message)
  }
}

/** The body's chunks; a read that fails (the client went away) is the client's doing, not the store's. */
async function* chunksOf(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()

  for (;;) {
    let next: Awaited<ReturnType<typeof reader.read>>

    try {
      next = await reader.read()
    } catch (error) {
      throw new Stopped(
        "cut_off",
        `the connection closed (${error instanceof Error ? error.message : String(error)})`,
      )
    }

    if (next.done) return

    yield next.value
  }
}

const failure = (error: Error): PluginFileStoreFailure => {
  if (error instanceof Stopped) return { failed: error.failed, error: error.message }

  return {
    failed: "store_error",
    error: error.message,
    store: "unreachable",
  }
}

const openDiskFileStore = (namespace: string): PluginFileStore => {
  const nsDir = join(Runtime.dataDir(), namespace)
  const root = join(nsDir, "files")
  const path = (key: string) => join(root, key)

  const headOf = async (key: string): Promise<PluginFileStoreStored | null> => {
    let found: Awaited<ReturnType<typeof stat>>

    try {
      found = await stat(path(key))
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null

      throw error
    }

    return { size: found.size, type: await readFile(`${path(key)}.type`, "utf8") }
  }

  return {
    kind: "disk",
    put: async (key, body, type, expected, max) => {
      const final = path(key)
      const temp = join(root, ".partial", crypto.randomUUID())

      await mkdir(dirname(temp), { recursive: true })
      await mkdir(dirname(final), { recursive: true })

      const writer = Runtime.openHostFile(temp).writer()
      const hasher = createHash("sha256")
      let size = 0

      // The temporary file touched while this upload lives, however slowly its bytes come: the sweep takes only idle ones.
      const alive = setInterval(() => {
        const now = new Date()

        void utimes(temp, now, now).catch(() => {})
      }, DISK_TOUCH_MS)

      alive.unref()

      try {
        for await (const chunk of chunksOf(body)) {
          size += chunk.length

          if (size > max) throw new Stopped("too_large", `files are limited to ${max} bytes`)

          hasher.update(chunk)
          // A FileSink takes the chunk at once (a number) or once its buffer drains (a promise): waiting is the backpressure.
          await writer.write(chunk)

          if (size % (8 * MB) < chunk.length) await writer.flush()
        }

        await writer.end()

        if (size !== expected) throw new Stopped("cut_off", `${size} of ${expected} bytes arrived`)

        await writeFile(`${final}.type`, type)
        await rename(temp, final)

        return { size, sha256: hasher.digest("hex") }
      } catch (error) {
        await Promise.resolve(writer.end()).catch(() => {})
        await rm(temp, { force: true })

        return failure(error instanceof Error ? error : new Error(String(error)))
      } finally {
        clearInterval(alive)
      }
    },
    head: (key) => headOf(key),
    // On a disk there's nothing to save: the head, then the bytes.
    open: async (key) => {
      const found = await headOf(key)

      return found === null ? null : { ...found, body: Runtime.openHostFile(path(key)).stream() }
    },
    read: (key, start, end) =>
      (start === undefined
        ? Runtime.openHostFile(path(key))
        : Runtime.openHostFile(path(key)).slice(start, (end ?? 0) + 1)
      ).stream(),
    remove: async (key) => {
      await rm(path(key), { force: true })
      await rm(`${path(key)}.type`, { force: true })
    },
    copy: async (fromKey, toKey) => {
      const src = path(fromKey)
      const dst = path(toKey)
      const temp = join(root, ".partial", crypto.randomUUID())

      await mkdir(dirname(temp), { recursive: true })
      await mkdir(dirname(dst), { recursive: true })

      try {
        await copyFile(src, temp, fsConstants.COPYFILE_FICLONE).catch(() => copyFile(src, temp))
        await copyFile(`${src}.type`, `${dst}.type`).catch(() =>
          writeFile(`${dst}.type`, "application/octet-stream"),
        )
        await rename(temp, dst)
      } catch (error) {
        await rm(temp, { force: true }).catch(() => {})
        throw error
      }
    },
    sweep: async (ms) => {
      const partial = join(root, ".partial")
      const names = await readdir(partial).catch(() => [])
      let removed = 0

      for (const name of names) {
        const found = await stat(join(partial, name)).catch(() => null)

        if (found !== null && Date.now() - found.mtimeMs > ms) {
          await rm(join(partial, name), { force: true })
          removed++
        }
      }

      return removed
    },
    diskFree: async () => {
      await mkdir(nsDir, { recursive: true })

      const fs = await statfs(nsDir)

      return fs.bavail * fs.bsize
    },
    describe: () => `the disk under ${root}`,
    sweepAgeMs: (orphanMs) => Math.min(DISK_TOUCH_MS * 10, orphanMs),
  }
}

export const filesLocalPlugin = define({
  id: "files-local",
  effect: Effect.fn("plugin.files-local")(function* (host) {
    yield* host.files.registerStore("disk", ({ namespace }) => openDiskFileStore(namespace))
  }),
})
