import * as Runtime from "@openbelt/runtime"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import { blobLimits } from "@openbelt/runtime/data-limits"
import * as Effect from "effect/Effect"
import { Refused } from "@openbelt/model"
import { externalBlobKey } from "../../lib/files.ts"
import { OWN_MANIFEST } from "../../lib/public.ts"
import { contentType } from "./shared.ts"
import { CONFIG, type Entry, type Version } from "./versions-config.ts"

const UPLOAD_CONCURRENCY = 16

/** Files that must remain inline in SQLite so AppDO turns stay synchronous (config, functions, skills, HTML, web manifest). */
export const isInlineControlPath = (path: string): boolean => {
  if (path === CONFIG || path === OWN_MANIFEST) return true

  if (path.startsWith("functions/") || path.startsWith("skills/")) return true

  const lower = path.toLowerCase()

  return lower.endsWith(".html") || lower.endsWith(".htm")
}

const bytesStream = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.byteLength > 0) controller.enqueue(bytes)
      controller.close()
    },
  })

type ExternalUploadItem = {
  readonly hash: string
  readonly bytes: Uint8Array
  readonly contentType: string
}

/** Upload content-addressed deploy blobs to Runtime.fileStore (R2/S3 or disk) and warm the local NVMe cache. */
const uploadExternalBlobs = (
  workspaceId: string,
  appId: string,
  items: ReadonlyArray<ExternalUploadItem>,
): Effect.Effect<void, Error> =>
  items.length === 0
    ? Effect.void
    : Effect.forEach(
        items,
        (item) =>
          Effect.tryPromise({
            try: async () => {
              const key = externalBlobKey(workspaceId, appId, item.hash)

              const put = await Runtime.fileStore.put(
                key,
                bytesStream(item.bytes),
                item.contentType,
                item.bytes.byteLength,
                item.bytes.byteLength,
              )

              if ("error" in put) {
                Runtime.recordFileStoreError("put")
                throw new Error(put.error)
              }

              await Runtime.blobCacheWrite(item.hash, item.bytes)
            },
            catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
          }),
        { concurrency: UPLOAD_CONCURRENCY, discard: true },
      )

/** Read an external deploy blob's bytes (local NVMe cache hit first, otherwise fileStore with cache write-through). */
export const readExternalBlobBytes = (
  workspaceId: string,
  appId: string,
  hash: string,
): Effect.Effect<Uint8Array | undefined, Error> =>
  Effect.tryPromise({
    try: async () => {
      const cached = await Runtime.blobCacheRead(hash)

      if (cached !== undefined) return cached

      const key = externalBlobKey(workspaceId, appId, hash)
      const opened = await Runtime.fileStore.open(key)

      if (opened === null) return undefined

      const bytes = new Uint8Array(await new Response(opened.body).arrayBuffer())

      await Runtime.blobCacheWrite(hash, bytes)

      return bytes
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  })

/** Remove external deploy blobs from Runtime.fileStore (best-effort per key; returns hashes that succeeded). */
export const removeExternalBlobs = (
  workspaceId: string,
  appId: string,
  hashes: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>> =>
  hashes.length === 0
    ? Effect.succeed([])
    : Effect.forEach(
        hashes,
        (hash) =>
          Effect.tryPromise(() =>
            Runtime.fileStore.remove(externalBlobKey(workspaceId, appId, hash)),
          ).pipe(
            Effect.match({
              onSuccess: () => hash,
              onFailure: () => {
                Runtime.recordFileStoreError("remove")

                return undefined
              },
            }),
          ),
        { concurrency: 8 },
      ).pipe(Effect.map((done) => done.filter((h): h is string => h !== undefined)))

type SpilloverCandidate = {
  readonly hash: string
  readonly size: number
  readonly control: boolean
}

/**
 * Hybrid spillover partition:
 * 1. Control hashes (referenced by openbelt.json, manifest.webmanifest, functions/*, skills/*, *.html) always stay inline.
 * 2. Non-control hashes >= OPENBELT_BLOB_SPILL_KB spill to external storage.
 * 3. If remaining inline bytes exceed the app's inline cap (OPENBELT_BLOB_INLINE_APP_MB or override), spill the largest
 *    non-control hashes until inline bytes fit under the cap.
 */
const chooseExternalHashes = (
  allInlineCandidates: ReadonlyArray<SpilloverCandidate>,
  inlineLimitBytes: number,
  spillBytes = blobLimits.spillBytes,
): ReadonlySet<string> => {
  const external = new Set<string>()
  const keptCandidates: Array<SpilloverCandidate> = []
  let inlineTotal = 0

  for (const item of allInlineCandidates) {
    if (item.control) {
      inlineTotal += item.size
      continue
    }

    if (item.size >= spillBytes) {
      external.add(item.hash)
      continue
    }

    keptCandidates.push(item)
  }

  if (inlineLimitBytes <= 0) return external

  // Keep smallest non-control blobs inline first so the fewest objects spill to R2 when the inline cap triggers.
  keptCandidates.sort((a, b) => a.size - b.size)

  for (const item of keptCandidates) {
    if (inlineTotal + item.size <= inlineLimitBytes) {
      inlineTotal += item.size
    } else {
      external.add(item.hash)
    }
  }

  return external
}

export type SpillPlanDeps = {
  readonly sql: DurableObjectStorage["sql"]
  readonly appId: string
  readonly workspaceId: string | undefined
  readonly inlineCap: number
  readonly currentVersion: string | undefined
  readonly liveName: () => string | undefined
  readonly getVersion: (version: string) => Effect.Effect<Version | undefined, never, HoldingTurn>
  readonly body: (hash: string) => Effect.Effect<Uint8Array | undefined, never, HoldingTurn>
  readonly activeExternal: () => Effect.Effect<ReadonlyMap<string, number>, never, HoldingTurn>
  readonly waitForGcIfDeleting: (hashes: Iterable<string>) => Promise<void> | undefined
  readonly logError: (message: string) => Effect.Effect<void, never, HoldingTurn>
}

/**
 * Selects which inline/incoming non-control blobs should spill to external storage and uploads any missing
 * ones inside one Runtime.away block before the atomic SQLite deploy transaction begins.
 */
export const prepareExternalSpillover = Effect.fnUntraced(function* (
  deps: SpillPlanDeps,
  result: ReadonlyMap<string, Entry>,
  hashed: ReadonlyArray<{
    readonly path: string
    readonly hash: string
    readonly bytes: Uint8Array
  }>,
  sentBytes: ReadonlyMap<string, Uint8Array>,
) {
  const chosenExternal = new Map<string, number>()
  const uploaded: Array<{ readonly hash: string; readonly size: number }> = []
  const ws = deps.workspaceId

  if (ws === undefined) return { chosenExternal, uploaded }

  const controlHashes = new Set<string>()
  const pathByHash = new Map<string, string>()

  for (const [path, entry] of result) {
    if (isInlineControlPath(path)) controlHashes.add(entry.hash)

    if (!pathByHash.has(entry.hash)) pathByHash.set(entry.hash, path)
  }

  const existingVersions = yield* (yield* deps.sql.exec<{ version: string }>(
    "SELECT version FROM versions",
  )).toArray()

  for (const row of existingVersions) {
    const ver = yield* deps.getVersion(row.version)

    if (ver === undefined) continue

    for (const [path, entry] of ver.files) {
      if (isInlineControlPath(path)) controlHashes.add(entry.hash)

      if (!pathByHash.has(entry.hash)) pathByHash.set(entry.hash, path)
    }
  }

  const activeExt = yield* deps.activeExternal()

  const existingInline = yield* (yield* deps.sql.exec<{ hash: string; size: number }>(
    "SELECT hash, length(body) AS size FROM blobs",
  )).toArray()

  const candidates = new Map<string, SpilloverCandidate>()

  for (const row of existingInline) {
    if (activeExt.has(row.hash) && !controlHashes.has(row.hash)) continue
    candidates.set(row.hash, {
      hash: row.hash,
      size: row.size,
      control: controlHashes.has(row.hash),
    })
  }

  for (const file of hashed) {
    if (activeExt.has(file.hash) && !controlHashes.has(file.hash)) continue
    candidates.set(file.hash, {
      hash: file.hash,
      size: file.bytes.byteLength,
      control: controlHashes.has(file.hash),
    })
  }

  const spilled = chooseExternalHashes([...candidates.values()], deps.inlineCap)

  for (const hash of spilled) {
    const c = candidates.get(hash)

    if (c !== undefined) chosenExternal.set(hash, c.size)
  }

  const allNeededExt = new Set<string>(chosenExternal.keys())

  for (const entry of result.values()) {
    if (!sentBytes.has(entry.hash) && !controlHashes.has(entry.hash)) allNeededExt.add(entry.hash)
  }

  const gcWait = deps.waitForGcIfDeleting(allNeededExt)

  if (gcWait !== undefined) {
    yield* Runtime.away(Effect.promise(() => gcWait))
  }

  const extRows =
    chosenExternal.size === 0
      ? []
      : yield* (yield* deps.sql.exec<{ hash: string; deleted_at: string | null }>(
          "SELECT hash, deleted_at FROM external_blobs WHERE hash IN (SELECT value FROM json_each(?))",
          JSON.stringify([...chosenExternal.keys()]),
        )).toArray()

  const safetyMargin = Math.min(60_000, Math.floor(blobLimits.gcMs / 2))
  const safeCutoff = Date.now() - Math.max(0, blobLimits.gcMs - safetyMargin)
  const alreadyStored = new Set<string>()

  for (const row of extRows) {
    if (row.deleted_at === null || Date.parse(row.deleted_at) > safeCutoff)
      alreadyStored.add(row.hash)
  }

  const uploadItems: Array<ExternalUploadItem> = []

  for (const hash of chosenExternal.keys()) {
    if (alreadyStored.has(hash)) continue

    const bytes = sentBytes.get(hash) ?? (yield* deps.body(hash))

    if (bytes === undefined) continue

    uploadItems.push({ hash, bytes, contentType: contentType(pathByHash.get(hash) ?? "blob.bin") })
  }

  if (uploadItems.length > 0) {
    const failed = yield* Runtime.away(
      uploadExternalBlobs(ws, deps.appId, uploadItems).pipe(
        Effect.match({
          onSuccess: () => undefined,
          onFailure: (err) => err.message,
        }),
      ),
    )

    if (failed !== undefined) {
      yield* deps.logError(`deploy failed storing external blobs: ${failed}`)

      return yield* new Refused({
        message: `couldn't store deploy files in the file store (${Runtime.fileStore.kind}): ${failed}. Nothing was deployed; live and preview versions are unchanged.`,
      })
    }

    for (const item of uploadItems) {
      uploaded.push({ hash: item.hash, size: item.bytes.byteLength })
    }

    if (deps.liveName() !== deps.currentVersion) {
      return yield* new Refused({
        message: "another deploy landed while uploading deploy files; try again",
      })
    }
  }

  return { chosenExternal, uploaded }
})
