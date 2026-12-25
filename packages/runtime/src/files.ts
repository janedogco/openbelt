// Where apps' files live (sealed at boot by the active file-store plugin: files-local for disk, files-s3 for S3/R2/MinIO, or an
// external onFileStore plugin). The gateway streams uploads and downloads through `fileStore`; no object ever holds the bytes.
import { say } from "./observe.ts"
import { positive, text } from "./settings.ts"

export type Stored = { readonly size: number; readonly type: string }

/** A file with its bytes, from one call to the store. */
export type Opened = Stored & { readonly body: ReadableStream<Uint8Array> }

/** Why an upload kept nothing: the client stopped sending, it sent more than allowed, or the store failed. */
export type FileFailed = "cut_off" | "too_large" | "store_error"

/**
 * Why a write to the store kept nothing: `failed` says whose doing; for the store's own, `store` is what it said (its HTTP status
 * and S3 error code, like 403 SignatureDoesNotMatch or 404 NoSuchBucket) or "unreachable" when nothing answered.
 */
export type StoreFailure = {
  readonly failed: FileFailed
  readonly error: string
  readonly store?: { readonly status: number; readonly code: string } | "unreachable" | undefined
}

export type FileStore = {
  readonly kind: string
  /** Streams `body` in as `key`; refuses (and keeps nothing) past `max` bytes or when fewer than `expected` arrive. */
  readonly put: (
    key: string,
    body: ReadableStream<Uint8Array>,
    type: string,
    expected: number,
    max: number,
  ) => Promise<{ readonly size: number; readonly sha256: string } | StoreFailure>
  /** The file at `key`, or null when there's none; rejects when the store can't say (unreachable, refused). */
  readonly head: (key: string) => Promise<Stored | null>
  /** The bytes from `start` to `end` inclusive (or all). */
  readonly read: (key: string, start?: number, end?: number) => ReadableStream<Uint8Array>
  /** The whole file in one call to the store: its size and type with its bytes, or null when there's none. */
  readonly open: (key: string) => Promise<Opened | null>
  readonly remove: (key: string) => Promise<void>
  /** Copies an existing object inside the store (native server-side copy when supported, else open + put). */
  readonly copy?: ((fromKey: string, toKey: string) => Promise<void>) | undefined
  /** What uploads left half done, older than `ms`, removed (a disk's temporary files, a bucket's unfinished multipart uploads): how many. */
  readonly sweep: (ms: number) => Promise<number>
  /** Bytes free where this store writes, or undefined when capacity isn't tracked on local disk. */
  readonly diskFree?: (() => Promise<number | undefined>) | undefined
  /** Human-readable description of the store target for startup diagnostics. */
  readonly describe?: (() => string) | undefined
  /** Computes the idle threshold (ms) passed to `sweep` given the configured orphan window. */
  readonly sweepAgeMs?: ((orphanMs: number) => number) | undefined
  /** Turns a store failure into an operator-facing hint for startup diagnostics. */
  readonly formatError?: ((failure: StoreFailure) => string) | undefined
}

const MB = 1024 * 1024

/** Opens a local host file handle (used by the built-in disk file-store plugin). */
export const openHostFile = (path: string) => Bun.file(path)

/** Opens a Bun S3 client handle (used by the built-in S3 file-store plugin). */
export const openS3Client = (options: ConstructorParameters<typeof Bun.S3Client>[0]) =>
  new Bun.S3Client(options)

/** Extracts the file store scheme from OPENBELT_FILES (empty/"disk" -> "disk", "s3://..." -> "s3", "<scheme>" or "<scheme>://..." -> "<scheme>"). */
export const fileStoreSchemeFromEnv = (raw?: string): string => {
  const value = (raw ?? text("OPENBELT_FILES", "")).trim()

  if (value === "") return "disk"

  const sep = value.indexOf("://")

  if (sep !== -1) return value.slice(0, sep).toLowerCase()

  return value.toLowerCase()
}

/** No-op file store used only under OPENBELT_REPLAY=1 when the recorded scheme belonged to an unloaded external plugin. */
export const makeReplayStubFileStore = (scheme: string): FileStore => ({
  kind: scheme,
  put: () =>
    Promise.resolve({
      failed: "store_error",
      error: `replay stub file store (${scheme}) does not accept writes`,
    }),
  head: () => Promise.resolve(null),
  read: () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error(`replay stub file store (${scheme}) does not support reads`))
      },
    }),
  open: () => Promise.resolve(null),
  remove: () => Promise.resolve(),
  sweep: () => Promise.resolve(0),
  diskFree: () => Promise.resolve(undefined),
  describe: () => scheme,
  sweepAgeMs: (ms) => ms,
})

let activeFileStore: FileStore | undefined

const requireActiveFileStore = (): FileStore => {
  if (activeFileStore === undefined)
    throw new Error(
      "File store has not been sealed yet: boot the platform profile and call sealFileStore() before using fileStore.",
    )

  return activeFileStore
}

/** Seals the active file store used by `fileStore`, `diskFree`, `checkFileStore`, and `sweepStoreEvery`. */
export const setActiveFileStore = (store: FileStore): void => {
  activeFileStore = store
}

export const copyFileInStore = async (fromKey: string, toKey: string): Promise<void> => {
  const store = requireActiveFileStore()

  if (store.copy !== undefined) {
    await store.copy(fromKey, toKey)

    return
  }

  const opened = await store.open(fromKey)

  if (opened === null) throw new Error(`source object ${fromKey} not found in file store`)

  const put = await store.put(toKey, opened.body, opened.type, opened.size, opened.size)

  if ("error" in put) throw new Error(put.error)
}

export const fileStore: FileStore = {
  get kind() {
    return requireActiveFileStore().kind
  },
  put: (key, body, type, expected, max) =>
    requireActiveFileStore().put(key, body, type, expected, max),
  head: (key) => requireActiveFileStore().head(key),
  read: (key, start, end) => requireActiveFileStore().read(key, start, end),
  open: (key) => requireActiveFileStore().open(key),
  remove: (key) => requireActiveFileStore().remove(key),
  copy: (fromKey, toKey) => copyFileInStore(fromKey, toKey),
  sweep: (ms) => requireActiveFileStore().sweep(ms),
  diskFree: () => {
    const store = requireActiveFileStore()

    return store.diskFree === undefined ? Promise.resolve(undefined) : store.diskFree()
  },
  describe: () => {
    const store = requireActiveFileStore()

    return store.describe?.() ?? `the ${store.kind} file store`
  },
  sweepAgeMs: (orphanMs) => {
    const store = requireActiveFileStore()

    return store.sweepAgeMs !== undefined ? store.sweepAgeMs(orphanMs) : orphanMs
  },
  formatError: (fail) => requireActiveFileStore().formatError?.(fail) ?? fail.error.slice(0, 200),
}

const hours = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback)

  if (!Number.isFinite(value) || value <= 0)
    throw new Error(
      `the setting ${name}=${process.env[name] ?? ""} isn't one OpenBelt can use: a number of hours above 0`,
    )

  return Math.round(value * 3_600_000)
}

const mb = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback)

  if (!Number.isFinite(value) || value < 0)
    throw new Error(
      `the setting ${name}=${process.env[name] ?? ""} isn't one OpenBelt can use: a number of megabytes`,
    )

  return Math.round(value * MB)
}

/** The limits on apps' files: one file's size, a workspace's total (0: none), the disk's free space kept, uploads at once here. */
export const fileLimits = {
  file: mb("OPENBELT_FILES_MAX_MB", 100),
  workspace: mb("OPENBELT_FILES_WORKSPACE_MB", 10 * 1024),
  floor: mb("OPENBELT_FILES_DISK_FLOOR_MB", 2048),
  inFlight: positive("OPENBELT_FILES_IN_FLIGHT", 16),
  orphanMs: hours("OPENBELT_FILES_ORPHAN_HOURS", 24),
}

const sweepActiveStore = async () => {
  const store = requireActiveFileStore()

  const olderThan =
    store.sweepAgeMs !== undefined ? store.sweepAgeMs(fileLimits.orphanMs) : fileLimits.orphanMs

  try {
    const removed = await store.sweep(olderThan)

    if (removed > 0)
      say("info", `files: ${removed} upload(s) left half done removed from the store`, {
        removed,
      })
  } catch (error) {
    say(
      "warn",
      `files: sweeping the store failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * At start and every OPENBELT_FILES_SWEEP_SECONDS (an hour), what uploads left half done goes: a process that died mid-upload
 * leaves a disk's temporary file, or a bucket's multipart upload, that nothing else removes. Each process sweeps; a second sweep
 * of the same leftovers finds them gone.
 */
export const sweepStoreEvery = () => {
  const every = positive("OPENBELT_FILES_SWEEP_SECONDS", 3600) * 1000

  void sweepActiveStore()
  setInterval(() => void sweepActiveStore(), every).unref()
}

/** Bytes free where the active store writes, or undefined when the store does not track local disk capacity. */
export const diskFree = async (): Promise<number | undefined> => {
  const store = requireActiveFileStore()

  return store.diskFree === undefined ? undefined : await store.diskFree()
}

/**
 * The store can be written, read and emptied, or why not, naming the part to fix: checked when the platform starts, so a wrong
 * OPENBELT_FILES stops it with a line saying so instead of failing each upload.
 */
export const checkFileStore = async (): Promise<string | undefined> => {
  const store = requireActiveFileStore()
  const key = `.openbelt-check/${crypto.randomUUID()}`
  const where = store.describe?.() ?? `the ${store.kind} file store`

  try {
    const put = await store.put(key, new Blob(["ok"]).stream(), "text/plain", 2, 2)

    if ("error" in put) {
      const detail = store.formatError?.(put) ?? put.error.slice(0, 200)

      return `OpenBelt couldn't write a file to ${where}: ${detail}`
    }

    const back = await new Response(store.read(key)).text()

    if (back !== "ok")
      return `OpenBelt wrote a file to ${where} but read back ${JSON.stringify(back.slice(0, 40))}`

    await store.remove(key)

    return undefined
  } catch (error) {
    return `OpenBelt couldn't use ${where}: ${error instanceof Error ? error.message : String(error)}`
  }
}
