// Asynchronous, crash-safe upload of sealed incident bundles (.obb + plain .manifest.json sidecar) to S3 / Cloudflare R2
// (OPENBELT_JOURNAL_UPLOAD_URL=s3://<bucket>/<prefix>?endpoint=<url> with OPENBELT_JOURNAL_UPLOAD_KEY_ID and
// OPENBELT_JOURNAL_UPLOAD_SECRET, or file:///<dir> in tests).
//
// Guarantees:
//   1. Off the request and capture hot paths: capture() returns as soon as the local .obb is renamed; uploads run in the
//      background with bounded concurrency (1 at a time) and exponential backoff on transient failures.
//   2. Single-uploader per machine: a non-blocking flock on <dir>/bundles/.upload.lock prevents duplicate PUTs across worker
//      processes.
//   3. Atomic publication: <id>.obb is uploaded first; <id>.manifest.json is uploaded only after <id>.obb succeeds, so a remote
//      poller that watches .manifest.json only ever sees complete bundles.
//   4. Encryption fence: refuses to upload unsealed bundles (manifest.sealedTo === null) to remote s3:// URLs unless
//      OPENBELT_JOURNAL_UPLOAD_UNSEALED=1 is explicitly set.
//   5. Crash durability: upload state is tracked on disk via <dir>/bundles/<id>.uploaded markers; a crash or outage leaves the
//      .obb unmarked so the next retry or process startup completes the upload idempotently.
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { S3Client } from "bun"
import { unyieldedFetch } from "./fetch.ts"
import { dlopen, FFIType } from "bun:ffi"
import { bundleManifest, trimUploadedBundles, type Manifest } from "./journal-bundle.ts"
import { recordJournalUpload } from "./metrics.ts"
import { say } from "./observe.ts"
import { positive } from "./settings.ts"

const libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
})

const LOCK_EX = 2

const LOCK_NB = 4

const LOCK_UN = 8

/** Base retry backoff on a failed upload (OPENBELT_JOURNAL_UPLOAD_RETRY_MS, default 1000 ms; caps at 60 s). */
const BASE_RETRY_MS = positive("OPENBELT_JOURNAL_UPLOAD_RETRY_MS", 1000)

const MAX_RETRY_MS = 60_000

/** How often the background uploader scans for bundles left by a crash or another process (ms). */
const SCAN_MS = positive("OPENBELT_JOURNAL_UPLOAD_SCAN_MS", 5000)

/** Per-PUT timeout so a blackholed endpoint cannot wedge the uploader forever. */
const UPLOAD_TIMEOUT_MS = positive("OPENBELT_JOURNAL_UPLOAD_TIMEOUT_MS", 30_000)

export type BundleStore = {
  readonly remote: boolean
  readonly putFile: (name: string, path: string, contentType: string) => Promise<void>
  readonly putBytes: (name: string, data: Uint8Array, contentType: string) => Promise<void>
  readonly get: (name: string) => Promise<Uint8Array>
  readonly list: (suffix?: string) => Promise<ReadonlyArray<string>>
}

const withTimeout = async <A>(promise: Promise<A>, ms: number, label: string): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms)
        timer.unref()
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export const bundleStoreOf = (
  url: string,
  creds: { readonly keyId?: string; readonly secret?: string } = {},
): BundleStore => {
  if (url.startsWith("file://")) {
    const dir = new URL(url).pathname

    return {
      remote: false,
      putFile: async (name, path) => {
        mkdirSync(dir, { recursive: true })
        copyFileSync(path, join(dir, `.${name}.partial`))
        renameSync(join(dir, `.${name}.partial`), join(dir, name))
      },
      putBytes: async (name, data) => {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, `.${name}.partial`), data)
        renameSync(join(dir, `.${name}.partial`), join(dir, name))
      },
      get: async (name) => new Uint8Array(readFileSync(join(dir, name))),
      list: async (suffix = "") => {
        try {
          return readdirSync(dir)
            .filter((n) => !n.startsWith(".") && (suffix === "" || n.endsWith(suffix)))
            .toSorted()
        } catch {
          return []
        }
      },
    }
  }

  const parsed = new URL(url)
  const prefix = parsed.pathname.replace(/^\/+/, "").replace(/\/*$/, "/").replace(/^\/$/, "")
  const endpoint = parsed.searchParams.get("endpoint")
  const region = parsed.searchParams.get("region") ?? "auto"

  const client = new S3Client({
    bucket: parsed.hostname,
    ...(endpoint === null ? {} : { endpoint }),
    region,
    accessKeyId: creds.keyId ?? process.env["OPENBELT_JOURNAL_UPLOAD_KEY_ID"] ?? "",
    secretAccessKey: creds.secret ?? process.env["OPENBELT_JOURNAL_UPLOAD_SECRET"] ?? "",
  })

  return {
    remote: true,
    // One presigned PUT of the file as a stream, not client.write(key, Bun.file(path)): Bun 1.4's multipart upload of a file
    // body never finishes on some sizes (76 MiB hangs, 72 MiB doesn't), and the uploader retried the same bundle forever. A
    // Bun.file body would be read whole into memory (150 MiB: +320 MB RSS); a stream with its length stays at about +12 MB.
    // The abort really ends the request, and the time allowed grows with the bundle (at least 1 MB/s).
    putFile: async (name, path, contentType) => {
      const file = Bun.file(path)
      const ms = UPLOAD_TIMEOUT_MS + Math.ceil(file.size / 1000)

      const signed = client.presign(`${prefix}${name}`, {
        method: "PUT",
        type: contentType,
        expiresIn: 3600,
      })

      const answer = await unyieldedFetch(signed, {
        method: "PUT",
        body: file.stream(),
        headers: { "content-type": contentType, "content-length": String(file.size) },
        signal: AbortSignal.timeout(ms),
      }).catch((error: unknown) => {
        throw new Error(
          `upload ${name} failed after at most ${ms} ms: ${error instanceof Error ? error.message : String(error)}`,
        )
      })

      if (!answer.ok)
        throw new Error(`upload ${name}: ${answer.status} ${(await answer.text()).slice(0, 200)}`)
    },
    putBytes: async (name, data, contentType) => {
      await withTimeout(
        client.write(`${prefix}${name}`, data, { type: contentType }),
        UPLOAD_TIMEOUT_MS,
        `upload ${name}`,
      )
    },
    get: async (name) => await client.file(`${prefix}${name}`).bytes(),
    list: async (suffix = "") => {
      const names: Array<string> = []
      let token: string | undefined

      do {
        // oxlint-disable-next-line no-await-in-loop -- pages in order
        const page = await client.list({
          prefix,
          ...(token === undefined ? {} : { continuationToken: token }),
        })

        for (const item of page.contents ?? []) {
          const rel = item.key.slice(prefix.length)

          if (suffix === "" || rel.endsWith(suffix)) names.push(rel)
        }

        token = page.isTruncated === true ? page.nextContinuationToken : undefined
      } while (token !== undefined)

      return names.toSorted()
    },
  }
}

const markerOf = (obbPath: string) => obbPath.replace(/\.obb$/, ".uploaded")

const refusedMarkerOf = (obbPath: string) => obbPath.replace(/\.obb$/, ".upload-refused")

const pendingBundles = (dir: string) => {
  const bundlesDir = join(dir, "bundles")

  if (!existsSync(bundlesDir)) return []

  return readdirSync(bundlesDir)
    .filter((name) => name.endsWith(".obb"))
    .map((name) => {
      const path = join(bundlesDir, name)

      return { name, path, mtime: statSync(path).mtimeMs }
    })
    .filter((b) => !existsSync(markerOf(b.path)) && !existsSync(refusedMarkerOf(b.path)))
    .toSorted((a, b) => a.mtime - b.mtime)
}

/** Try to hold the machine-wide upload lock without blocking; undefined if another process is uploading. */
const tryLock = (dir: string): (() => void) | undefined => {
  const bundlesDir = join(dir, "bundles")

  mkdirSync(bundlesDir, { recursive: true })

  const fd = openSync(join(bundlesDir, ".upload.lock"), "a")

  if (libc.symbols.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
    closeSync(fd)

    return undefined
  }

  return () => {
    try {
      libc.symbols.flock(fd, LOCK_UN)
    } finally {
      closeSync(fd)
    }
  }
}

type UploaderPhase =
  | { readonly t: "idle"; readonly interval: ReturnType<typeof setInterval> }
  | {
      readonly t: "draining"
      readonly interval: ReturnType<typeof setInterval>
      readonly run: Promise<void>
    }
  | {
      readonly t: "backoff"
      readonly interval: ReturnType<typeof setInterval>
      readonly timer: ReturnType<typeof setTimeout>
    }
  | { readonly t: "flushing"; readonly run: Promise<void> }
  | { readonly t: "stopped" }

type UploaderState = {
  readonly dir: string
  readonly store: BundleStore
  readonly allowUnsealed: boolean
  phase: UploaderPhase
  failures: number
  uploaded: number
  failed: number
  refused: number
  lastError: string | undefined
}

let active: UploaderState | undefined

const stopTimers = (phase: UploaderPhase) => {
  switch (phase.t) {
    case "idle":
    case "draining":
      clearInterval(phase.interval)
      break

    case "backoff":
      clearInterval(phase.interval)
      clearTimeout(phase.timer)
      break

    case "flushing":
    case "stopped":
      break
  }
}

const uploadOne = async (state: UploaderState, name: string, path: string): Promise<boolean> => {
  if (!existsSync(path) || existsSync(markerOf(path))) return true

  const manifest: Manifest = bundleManifest(path)

  if (state.store.remote && manifest.sealedTo === null && !state.allowUnsealed) {
    writeFileSync(refusedMarkerOf(path), JSON.stringify({ at: Date.now(), why: "unsealed" }))
    state.refused++
    recordJournalUpload("refused-unsealed")
    say(
      "error",
      `journal-upload: refused to upload unsealed bundle ${name} to remote store (set OPENBELT_JOURNAL_KEY to seal bundles, or OPENBELT_JOURNAL_UPLOAD_UNSEALED=1 to override)`,
      { bundle: name },
    )

    return true
  }

  const id = name.replace(/\.obb$/, "")
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2))

  // Atomic publication: upload the sealed .obb first, then publish the plain .manifest.json sidecar.
  await state.store.putFile(name, path, "application/octet-stream")
  await state.store.putBytes(`${id}.manifest.json`, manifestBytes, "application/json")
  writeFileSync(markerOf(path), JSON.stringify({ at: Date.now(), bytes: manifest.bytes }))
  state.uploaded++
  state.failures = 0
  state.lastError = undefined
  recordJournalUpload("ok")
  say("info", `journal-upload: uploaded ${name} (${manifest.bytes} bytes, ${manifest.why})`, {
    bundle: name,
    bytes: manifest.bytes,
    why: manifest.why,
  })

  return true
}

/** Returns the backoff delay (ms) if an upload failed and should be retried, else undefined. */
const drainOnce = async (state: UploaderState): Promise<number | undefined> => {
  const unlock = tryLock(state.dir)

  if (unlock === undefined) return undefined

  try {
    for (const bundle of pendingBundles(state.dir)) {
      if (state.phase.t === "stopped") return undefined

      try {
        // oxlint-disable-next-line no-await-in-loop -- strictly 1 upload at a time to bound memory and bandwidth
        await uploadOne(state, bundle.name, bundle.path)
        trimUploadedBundles(state.dir)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)

        state.failures++
        state.failed++
        state.lastError = message
        recordJournalUpload("error")
        say("warn", `journal-upload: failed to upload ${bundle.name} (will retry): ${message}`, {
          bundle: bundle.name,
          attempt: state.failures,
        })

        return Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** Math.min(state.failures - 1, 8))
      }
    }

    trimUploadedBundles(state.dir)

    return undefined
  } finally {
    unlock()
  }
}

/** Start the background bundle uploader for `dir` if OPENBELT_JOURNAL_UPLOAD_URL is configured. */
export const startBundleUploader = (dir: string) => {
  const url = process.env["OPENBELT_JOURNAL_UPLOAD_URL"] ?? ""

  if (url === "") return

  if (active !== undefined) {
    stopTimers(active.phase)
    active.phase = { t: "stopped" }
  }

  const interval = setInterval(() => nudgeBundleUpload(), SCAN_MS)

  interval.unref()

  const state: UploaderState = {
    dir,
    store: bundleStoreOf(url),
    allowUnsealed: process.env["OPENBELT_JOURNAL_UPLOAD_UNSEALED"] === "1",
    phase: { t: "idle", interval },
    failures: 0,
    uploaded: 0,
    failed: 0,
    refused: 0,
    lastError: undefined,
  }

  active = state
  nudgeBundleUpload()
}

/** Trigger an asynchronous upload pass now (non-blocking; no-op when upload is off or already running). */
export const nudgeBundleUpload = () => {
  const state = active

  if (state === undefined) return

  if (state.phase.t !== "idle" && state.phase.t !== "backoff") return

  if (state.phase.t === "backoff") clearTimeout(state.phase.timer)

  const interval = state.phase.interval

  let run: Promise<void> | undefined

  const task = (async () => {
    let retryDelay: number | undefined

    try {
      retryDelay = await drainOnce(state)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)

      state.failures++
      state.failed++
      state.lastError = message
      recordJournalUpload("error")
      say("warn", `journal-upload: drain pass failed (will retry): ${message}`, {
        attempt: state.failures,
      })

      if (state.phase.t === "draining" && state.phase.run === run)
        state.phase = { t: "idle", interval }

      return
    }

    if (state.phase.t !== "draining" || state.phase.run !== run) return

    if (retryDelay === undefined) {
      state.phase = { t: "idle", interval }

      return
    }

    const timer = setTimeout(() => {
      if (state.phase.t === "backoff" && state.phase.timer === timer) {
        state.phase = { t: "idle", interval }
        nudgeBundleUpload()
      }
    }, retryDelay)

    timer.unref()
    state.phase = { t: "backoff", interval, timer }
  })()

  run = task
  state.phase = { t: "draining", interval, run }
}

/** Best-effort wait for any in-flight/pending bundle upload on clean process shutdown, bounded by `maxMs`. */
export const flushBundleUploads = async (maxMs = 3000) => {
  const state = active

  if (state === undefined) return

  const prev = state.phase

  stopTimers(prev)

  const run =
    prev.t === "draining" || prev.t === "flushing"
      ? prev.run
      : prev.t === "stopped"
        ? undefined
        : drainOnce(state).then(() => undefined)

  if (run !== undefined) {
    state.phase = { t: "flushing", run }
    await Promise.race([run.catch(() => undefined), Bun.sleep(maxMs)])
  }

  state.phase = { t: "stopped" }

  if (active === state) active = undefined
}

/** Upload status for GET /_ops/journal. */
export const uploadStatus = (dir: string) => {
  const url = process.env["OPENBELT_JOURNAL_UPLOAD_URL"] ?? ""

  if (url === "") return { on: false }

  const bundlesDir = join(dir, "bundles")

  const all = existsSync(bundlesDir)
    ? readdirSync(bundlesDir).filter((n) => n.endsWith(".obb"))
    : []

  const uploaded = all.filter((n) => existsSync(markerOf(join(bundlesDir, n)))).length
  const refused = all.filter((n) => existsSync(refusedMarkerOf(join(bundlesDir, n)))).length

  return {
    on: true,
    pending: all.length - uploaded - refused,
    uploaded,
    refused,
    failed: active?.failed ?? 0,
    ...(active?.lastError === undefined ? {} : { lastError: active.lastError }),
  }
}
