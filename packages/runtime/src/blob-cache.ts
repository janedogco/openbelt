// Content-addressed local NVMe read/write-through cache for remote external deploy blobs (R2/S3).
// Immutable by SHA-256 hash: atomic tmp+rename writes are safe across OPENBELT_PROCESSES workers,
// and mtime LRU sweeps keep disk usage bounded by OPENBELT_BLOB_CACHE_MB.
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { hostNamespace } from "./actor.ts"
import { blobLimits } from "./data-limits.ts"
import { fileStore } from "./files.ts"
import { dataDir } from "./localdb.ts"
import { say } from "./observe.ts"

const HASH_RE = /^[0-9a-f]{64}$/

const TOUCH_INTERVAL_MS = 10 * 60_000

const SWEEP_INTERVAL_MS = 5 * 60_000

const MAX_SINGLE_CACHE_BYTES = 64 * 1024 * 1024

const touchedAt = new Map<string, number>()

const inflight = new Map<string, Promise<BlobCacheResult | null>>()

export type BlobCacheResult =
  | { readonly kind: "file"; readonly path: string; readonly size: number }
  | { readonly kind: "bytes"; readonly bytes: Uint8Array; readonly size: number }
  | { readonly kind: "stream"; readonly body: ReadableStream<Uint8Array>; readonly size: number }

const cacheEnabled = (): boolean => blobLimits.cacheBytes > 0 && fileStore.kind !== "disk"

const cacheRoot = (): string => join(dataDir(), hostNamespace(), "blob-cache")

const pathFor = (hash: string): string => join(cacheRoot(), hash.slice(0, 2), hash)

const maxCacheableSize = (): number =>
  Math.min(MAX_SINGLE_CACHE_BYTES, Math.floor(blobLimits.cacheBytes / 4))

const touchLazy = (hash: string, path: string): void => {
  const now = Date.now()
  const prev = touchedAt.get(hash) ?? 0

  if (now - prev < TOUCH_INTERVAL_MS) return

  touchedAt.set(hash, now)

  if (touchedAt.size > 50_000) touchedAt.clear()

  const date = new Date(now)

  void utimes(path, date, date).catch(() => {})
}

/** Write immutable SHA-256 bytes into the local NVMe blob cache (atomic tmp + rename). */
export const blobCacheWrite = async (hash: string, bytes: Uint8Array): Promise<void> => {
  if (!cacheEnabled() || !HASH_RE.test(hash) || bytes.byteLength > maxCacheableSize()) return

  const dest = pathFor(hash)

  try {
    const existing = await stat(dest).catch(() => null)

    if (existing !== null && existing.size === bytes.byteLength) {
      touchLazy(hash, dest)

      return
    }

    await mkdir(dirname(dest), { recursive: true })
    const tmp = `${dest}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`

    await writeFile(tmp, bytes)
    await rename(tmp, dest)
    touchedAt.set(hash, Date.now())
  } catch {
    // Cache writes are best-effort: R2/fileStore remains source of truth.
  }
}

/** Read cached bytes for `hash`, or undefined on miss (or when cache is disabled). */
export const blobCacheRead = async (hash: string): Promise<Uint8Array | undefined> => {
  if (!cacheEnabled() || !HASH_RE.test(hash)) return undefined

  const dest = pathFor(hash)

  try {
    const bytes = await readFile(dest)

    touchLazy(hash, dest)

    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  } catch {
    return undefined
  }
}

/** Check local cache for a file path suitable for zero-copy streaming (`Bun.file`). */
export const blobCacheStat = async (
  hash: string,
): Promise<{ readonly path: string; readonly size: number } | undefined> => {
  if (!cacheEnabled() || !HASH_RE.test(hash)) return undefined

  const dest = pathFor(hash)

  try {
    const found = await stat(dest)

    if (!found.isFile()) return undefined

    touchLazy(hash, dest)

    return { path: dest, size: found.size }
  } catch {
    return undefined
  }
}

/**
 * Serve an external deploy blob: local NVMe cache hit first, otherwise singleflight-deduped read from `fileStore`
 * with atomic write-through into the cache (objects above the single-file cache cap stream directly).
 */
export const blobCacheFetch = async (
  key: string,
  hash: string,
): Promise<BlobCacheResult | null> => {
  const hit = await blobCacheStat(hash)

  if (hit !== undefined) return { kind: "file", path: hit.path, size: hit.size }

  if (!cacheEnabled()) {
    const opened = await fileStore.open(key)

    return opened === null ? null : { kind: "stream", body: opened.body, size: opened.size }
  }

  const existing = inflight.get(hash)

  if (existing !== undefined) {
    const shared = await existing

    if (shared === null) return null

    if (shared.kind === "stream") {
      const opened = await fileStore.open(key)

      return opened === null ? null : { kind: "stream", body: opened.body, size: opened.size }
    }

    return shared
  }

  const task = (async (): Promise<BlobCacheResult | null> => {
    const opened = await fileStore.open(key)

    if (opened === null) return null

    if (opened.size > maxCacheableSize())
      return { kind: "stream", body: opened.body, size: opened.size }

    const bytes = new Uint8Array(await new Response(opened.body).arrayBuffer())

    await blobCacheWrite(hash, bytes)

    return { kind: "bytes", bytes, size: bytes.byteLength }
  })()

  inflight.set(hash, task)

  try {
    return await task
  } finally {
    inflight.delete(hash)
  }
}

/** Evict oldest cached blobs (by mtime) and stale `.tmp` files so the cache stays under OPENBELT_BLOB_CACHE_MB. */
export const sweepBlobCache = async (): Promise<number> => {
  if (!cacheEnabled()) return 0

  const root = cacheRoot()
  const shards = await readdir(root).catch(() => [])

  const entries: Array<{ readonly path: string; readonly size: number; readonly mtime: number }> =
    []

  let total = 0
  let evicted = 0
  const staleTmpCutoff = Date.now() - 10 * 60_000

  for (const shard of shards) {
    const shardDir = join(root, shard)
    const names = await readdir(shardDir).catch(() => [])

    for (const name of names) {
      const fp = join(shardDir, name)
      const st = await stat(fp).catch(() => null)

      if (st === null || !st.isFile()) continue

      if (name.endsWith(".tmp")) {
        if (st.mtimeMs < staleTmpCutoff) {
          await rm(fp, { force: true }).catch(() => {})
          evicted++
        }

        continue
      }

      entries.push({ path: fp, size: st.size, mtime: st.mtimeMs })
      total += st.size
    }
  }

  const cap = blobLimits.cacheBytes

  if (total <= cap) return evicted

  entries.sort((a, b) => a.mtime - b.mtime)

  for (const entry of entries) {
    if (total <= cap) break

    await rm(entry.path, { force: true }).catch(() => {})
    total -= entry.size
    evicted++
  }

  return evicted
}

const runBlobCacheSweep = async (): Promise<void> => {
  try {
    const removed = await sweepBlobCache()

    if (removed > 0)
      say("info", `blob-cache: evicted ${removed} cached blob(s) to stay under cap`, { removed })
  } catch (error) {
    say(
      "warn",
      `blob-cache: sweep failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** Periodically sweeps the local NVMe blob cache (started once per process at boot). */
export const sweepBlobCacheEvery = (): void => {
  if (!cacheEnabled()) return

  void runBlobCacheSweep()
  setInterval(() => void runBlobCacheSweep(), SWEEP_INTERVAL_MS).unref()
}
