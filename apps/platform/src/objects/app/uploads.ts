// Storing a file in an app's files, for each way one arrives: a page's files.put (POST /_files), an upload link an agent got from
// file_upload_url, and a public URL file_from_url fetched. The bytes stream to the file store (runtime/files.ts) in the process doing
// this, never through an object: WorkspaceDO holds the workspace's room for it first, AppDO keeps its record.
import * as http from "node:http"
import * as https from "node:https"
import { isIP } from "node:net"
import type { Readable } from "node:stream"
import * as zlib from "node:zlib"
import { Effect, Predicate } from "effect"
import type AppDO from "./index.ts"
import { sizeOf } from "../../lib/files.ts"
import { type ErrorCode, Refused, type WorkspaceId } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import {
  type Reach,
  type ResolvedPublic,
  resolvePublic,
  urlProblem,
} from "../../connections/upstream.ts"
import type WorkspaceDO from "../workspace/index.ts"

type Apps = typeof AppDO extends Effect.Effect<infer A, infer _E, infer _R> ? A : never

type Workspaces = typeof WorkspaceDO extends Effect.Effect<infer A, infer _E, infer _R> ? A : never

export type Upload = {
  readonly workspaceId: WorkspaceId
  readonly appId: string
  readonly appName: string
  /** "" for live, else the preview environment the file belongs to. */
  readonly env: string
  readonly author: string
  readonly trace: string
  readonly name: string | null
  readonly type: string
  /** The body's length as the sender declared it (NaN when it gave none). */
  readonly length: number
  readonly body: ReadableStream<Uint8Array> | null
  /** The upload link it came through (file_upload_url): AppDO counts it against the link before any byte is stored. */
  readonly link: { readonly id: string; readonly count: number } | undefined
}

type Stored = {
  readonly id: string
  readonly url: string
  readonly name: string | null
  readonly type: string
  readonly size: number
  readonly sha256: string
}

type Uploaded =
  | { readonly ok: true; readonly file: Stored }
  | {
      readonly ok: false
      readonly status: number
      readonly code: ErrorCode
      readonly error: string
      readonly headers: Record<string, string>
    }

/** Uploads in flight in this process (Runtime.fileLimits.inFlight at most). */
let uploading = 0

/** How long an upload's hold on the workspace's room lasts unless renewed: what a process killed mid-upload keeps held. */
export const HOLD_MS = 30_000

/** Renews hold `id` every third of HOLD_MS, forever: raced against the upload it holds room for. */
const renewing = (workspace: ReturnType<Workspaces["getByName"]>, id: string) =>
  Effect.sleep(HOLD_MS / 3).pipe(
    Effect.andThen(workspace.filesRenew(id, HOLD_MS)),
    Effect.ignore,
    Effect.forever,
  )

/** The path a file is served at on its app's host (and every app's host in the workspace). */
const filePath = (appName: string, env: string, id: string) =>
  `/a/${appName}${env === "" ? "" : `/_preview/${encodeURIComponent(env)}`}/_files/${id}`

export const storeUpload = Effect.fn("uploads.store")(function* (
  apps: Apps,
  workspaces: Workspaces,
  upload: Upload,
) {
  const app = apps.getByName(upload.appId)
  const workspace = workspaces.getByName(upload.workspaceId)
  const { length, type, name, author, trace } = upload
  const what = `${name === null ? "a file" : `"${name}"`} (${type}, ${Number.isFinite(length) ? sizeOf(length) : "no length"})`

  const refuse = Effect.fnUntraced(function* (
    status: number,
    code: ErrorCode,
    outcome: string,
    message: string,
    headers: Record<string, string> = {},
  ) {
    Runtime.recordFileUpload(outcome, 0, 0)
    yield* app.note("warn", trace, `file upload refused: ${what} by ${author}: ${message}`)

    return { ok: false, status, code, error: message, headers } satisfies Uploaded
  })

  if (!Number.isFinite(length))
    return yield* refuse(
      411,
      "invalid",
      "invalid",
      "a file upload needs its Content-Length: send a Blob or File as the body (curl --data-binary @file sends it)",
    )

  if (length > Runtime.fileLimits.file)
    return yield* refuse(
      413,
      "file_too_large",
      "too_large",
      `files are limited to ${sizeOf(Runtime.fileLimits.file)}; this one is ${sizeOf(length)}. Make it smaller (resize an image, compress a video) or split it.`,
    )

  if (uploading >= Runtime.fileLimits.inFlight)
    return yield* refuse(
      503,
      "busy",
      "busy",
      `${uploading} uploads are under way on this server, its most at once: try again in a few seconds`,
      { "retry-after": "5", "x-openbelt-busy": "1" },
    )

  const free = yield* Effect.promise(Runtime.diskFree)

  if (free !== undefined && free - length < Runtime.fileLimits.floor)
    return yield* refuse(
      507,
      "disk_low",
      "disk_low",
      `the server's disk has ${sizeOf(free)} free, and uploads stop ${sizeOf(Runtime.fileLimits.floor)} before it fills: ask whoever runs OpenBelt to free space or move files to S3 (OPENBELT_FILES)`,
    )

  // An upload through a link counts against it before anything is stored or reserved: past its count, uploads stop here.
  if (upload.link !== undefined && !(yield* app.uploadLinkUse(upload.link.id, upload.link.count)))
    return yield* refuse(
      409,
      "conflict",
      "used",
      `this upload link has stored its ${upload.link.count === 1 ? "file" : `${upload.link.count} files`}: ask for a new one with file_upload_url (count: how many files)`,
    )

  const fileId = crypto.randomUUID()
  const unclaim = upload.link === undefined ? Effect.void : app.uploadLinkGiveBack(upload.link.id)

  const room = yield* workspace.filesReserve(
    upload.appId,
    fileId,
    length,
    Runtime.fileLimits.workspace,
    HOLD_MS,
  )

  if (!room.ok) {
    yield* unclaim

    return yield* refuse(
      507,
      "workspace_storage_full",
      "workspace_full",
      room.message ??
        `the workspace has used ${sizeOf(room.used)} of its ${sizeOf(Runtime.fileLimits.workspace)} for files, and this one is ${sizeOf(length)}: delete files it no longer needs (files.delete(id) in a page, file_delete for an agent; /settings shows which apps use the most)`,
    )
  }

  const began = performance.now()

  uploading++
  Runtime.recordFilesInFlight(uploading)

  const put = yield* Effect.promise(() =>
    Runtime.fileStore.put(
      `${upload.workspaceId}/${upload.appId}/${fileId}`,
      upload.body ?? new Blob([]).stream(),
      type,
      length,
      Runtime.fileLimits.file,
    ),
  ).pipe(
    Effect.withSpan("files.put", {
      attributes: { "file.bytes": length, "file.store": Runtime.fileStore.kind },
    }),
    // The hold renewed while the bytes arrive; if this process dies, it lapses within HOLD_MS.
    (putting) => Effect.race(putting, renewing(workspace, fileId)),
    Effect.ensuring(
      Effect.sync(() => {
        uploading--
        Runtime.recordFilesInFlight(uploading)
      }),
    ),
  )

  const ms = Math.round(performance.now() - began)

  if ("error" in put) {
    yield* workspace.filesUnhold(fileId)
    // A link's upload that didn't finish is given back: an upload that fails keeps nothing, so sending it again sends it whole.
    yield* unclaim

    const cut = put.failed === "cut_off"

    if (put.failed === "store_error") Runtime.recordFileStoreError("put")
    Runtime.recordFileUpload(put.failed, 0, ms)
    yield* app.note(
      put.failed === "store_error" ? "error" : "warn",
      trace,
      put.failed === "store_error"
        ? `file upload failed: ${what} by ${author}: the file store (${Runtime.fileStore.kind}) said ${put.error}`
        : `file upload ${cut ? "cut off" : "refused"}: ${what} by ${author}: ${put.error} after ${ms} ms, so nothing was kept${cut ? " (the client stopped sending: a closed tab, a lost network)" : ""}`,
    )

    return {
      ok: false,
      status: put.failed === "store_error" ? 502 : cut ? 400 : 413,
      code: put.failed === "store_error" ? "storage" : cut ? "invalid" : "file_too_large",
      error:
        put.failed === "store_error"
          ? `the file couldn't be stored: ${put.error}`
          : `${put.error}, so nothing was kept: send it again`,
      headers: {},
    } satisfies Uploaded
  }

  yield* app.fileAdded(
    { id: fileId, env: upload.env, name, type, size: put.size, sha256: put.sha256, author },
    trace,
    `${ms} ms on ${Runtime.fileStore.kind}`,
  )
  yield* workspace.filesSettle(fileId, put.size)
  Runtime.recordFileUpload("stored", put.size, ms)

  return {
    ok: true,
    file: {
      id: fileId,
      url: filePath(upload.appName, upload.env, fileId),
      name,
      type,
      size: put.size,
      sha256: put.sha256,
    },
  } satisfies Uploaded
})

/** A file deleted by whoever uploaded it: its record, its bytes, and the workspace's room for it. Anyone else's delete changes nothing. */
export const deleteUpload = Effect.fn("uploads.delete")(function* (
  apps: Apps,
  workspaces: Workspaces,
  doomed: {
    readonly workspaceId: WorkspaceId
    readonly appId: string
    readonly id: string
    readonly by: string
    readonly trace: string
    readonly env?: string
  },
) {
  const removed = yield* apps
    .getByName(doomed.appId)
    .fileRemoved(doomed.id, doomed.by, doomed.trace, doomed.env)

  if (removed.kind !== "deleted") return removed

  yield* Effect.tryPromise(() =>
    Runtime.fileStore.remove(`${doomed.workspaceId}/${doomed.appId}/${doomed.id}`),
  ).pipe(
    Effect.tapError(() => Effect.sync(() => Runtime.recordFileStoreError("remove"))),
    Effect.ignore,
  )
  yield* workspaces.getByName(doomed.workspaceId).filesRelease(doomed.appId, removed.size)

  return removed
})

class FileTooLargeError extends Error {
  override readonly name = "FileTooLargeError"
}

const noop = () => {}

const pinnedGet = (
  url: string,
  pinned: ResolvedPublic | undefined,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Response> =>
  new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const isHttps = parsed.protocol === "https:"
    const bareHost = parsed.hostname.replace(/^\[|\]$/g, "")
    const servername = isIP(bareHost) === 0 ? bareHost : undefined

    const lookup: http.RequestOptions["lookup"] =
      pinned === undefined
        ? undefined
        : (_host, opts, cb) => {
            if (Predicate.isFunction(opts)) {
              opts(null, pinned.address, pinned.family)

              return
            }

            if (opts.all) {
              cb(null, [{ address: pinned.address, family: pinned.family }])

              return
            }

            cb(null, pinned.address, pinned.family)
          }

    const baseHeaders = {
      "user-agent": "OpenBelt-Files/1 (+https://openbelt.com)",
      "accept-encoding": "gzip, deflate, br",
    }

    const onResponse = (res: http.IncomingMessage) => {
      const status = res.statusCode ?? 502
      const headers = new Headers()

      for (const [k, v] of Object.entries(res.headers)) {
        if (v === undefined) continue

        if (Array.isArray(v)) for (const item of v) headers.append(k, item)
        else headers.set(k, v)
      }

      if (status === 204 || status === 304 || (status >= 300 && status < 400)) {
        res.resume()
        resolve(new Response(null, { status, headers }))

        return
      }

      const encoding = (headers.get("content-encoding") ?? "").toLowerCase().trim()
      const maxOutputLength = maxBytes + 1
      let bodyStream: Readable = res

      if (encoding === "gzip" || encoding === "x-gzip")
        bodyStream = res.pipe(zlib.createGunzip({ maxOutputLength }))
      else if (encoding === "deflate")
        bodyStream = res.pipe(zlib.createInflate({ maxOutputLength }))
      else if (encoding === "br")
        bodyStream = res.pipe(zlib.createBrotliDecompress({ maxOutputLength }))

      if (bodyStream !== res) res.on("error", (err) => bodyStream.destroy(err))

      let closed = false
      let totalBytes = 0

      const webStream = new ReadableStream<Uint8Array>({
        start(controller) {
          const detach = () => {
            bodyStream.off("data", onData)
            bodyStream.off("end", onEnd)
            bodyStream.off("error", onError)
            bodyStream.on("error", noop)
            res.on("error", noop)
          }

          const onData = (chunk: Buffer | Uint8Array) => {
            if (closed) return

            totalBytes += chunk.byteLength

            if (totalBytes > maxBytes) {
              closed = true
              detach()
              controller.error(new FileTooLargeError())
              bodyStream.destroy()
              res.destroy()

              return
            }

            controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))

            if ((controller.desiredSize ?? 0) <= 0) bodyStream.pause()
          }

          const onEnd = () => {
            if (closed) return

            closed = true
            detach()
            controller.close()
          }

          const onError = (err: Error) => {
            if (closed) return

            closed = true
            detach()
            controller.error(err)
            res.destroy()
          }

          bodyStream.on("data", onData)
          bodyStream.on("end", onEnd)
          bodyStream.on("error", onError)
        },
        pull() {
          if (!closed) bodyStream.resume()
        },
        cancel() {
          closed = true
          bodyStream.removeAllListeners("data")
          bodyStream.removeAllListeners("end")
          bodyStream.removeAllListeners("error")
          bodyStream.on("error", noop)
          res.on("error", noop)
          bodyStream.destroy()
          res.destroy()
        },
      })

      resolve(new Response(webStream, { status, headers }))
    }

    const httpsOpts: https.RequestOptions = {
      method: "GET",
      headers: baseHeaders,
      lookup,
      signal,
    }

    if (servername !== undefined) httpsOpts.servername = servername

    const req = isHttps
      ? https.request(parsed, httpsOpts, onResponse)
      : http.request(parsed, { method: "GET", headers: baseHeaders, lookup, signal }, onResponse)

    req.on("error", reject)
    req.end()
  })

/** Fetches a public file URL (following up to 5 SSRF-checked redirects) and determines its exact byte length and stream. */
export const fetchPublicFile = Effect.fn("uploads.fetchPublicFile")(function* (
  first: string,
  reach: Reach,
) {
  let at = first

  for (let hop = 0; hop <= 5; hop++) {
    const problem = urlProblem(at, reach, "file")

    if (problem !== undefined) return yield* new Refused({ message: problem })

    const pinned = yield* resolvePublic(at)

    const answer = yield* Effect.tryPromise({
      try: () => pinnedGet(at, pinned, Runtime.fileLimits.file, AbortSignal.timeout(60_000)),
      catch: (cause) =>
        new Refused({
          message: `couldn't fetch ${at.slice(0, 200)}: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    })

    const next = answer.headers.get("location")

    if (answer.status >= 300 && answer.status < 400 && next !== null) {
      yield* Effect.promise(() => answer.body?.cancel() ?? Promise.resolve())

      if (!URL.canParse(next, at))
        return yield* new Refused({ message: `${at.slice(0, 200)} redirected to an invalid URL` })

      at = new URL(next, at).href
      continue
    }

    if (!answer.ok) {
      yield* Effect.promise(() => answer.body?.cancel() ?? Promise.resolve())

      return yield* new Refused({
        message:
          answer.status === 429 || answer.status >= 500
            ? `${at.slice(0, 200)} answered ${answer.status}${answer.status === 429 ? " (too many requests)" : ", a problem on its side"}: try again in a minute`
            : `${at.slice(0, 200)} answered ${answer.status}, not the file: check the URL is public (open it signed out)`,
      })
    }

    const declared = answer.headers.has("content-encoding")
      ? NaN
      : Number(answer.headers.get("content-length") ?? NaN)

    if (Number.isFinite(declared) && declared > Runtime.fileLimits.file) {
      yield* Effect.promise(() => answer.body?.cancel() ?? Promise.resolve())

      return yield* new Refused({
        message: `files are limited to ${sizeOf(Runtime.fileLimits.file)}; this one is ${sizeOf(declared)}. Make it smaller or split it.`,
      })
    }

    if (Number.isFinite(declared)) {
      return {
        at,
        contentType: answer.headers.get("content-type") ?? undefined,
        length: declared,
        body: answer.body,
      }
    }

    const tooLarge = new Refused({
      message: `the file is over ${sizeOf(Runtime.fileLimits.file)}, the most a file may be here: make it smaller or split it`,
    })

    const read = yield* Effect.tryPromise({
      try: async () => {
        if (answer.body === null) return { length: 0, body: new Blob([]).stream() }

        const reader = answer.body.getReader()
        const chunks: Array<Uint8Array> = []
        let size = 0

        try {
          for (;;) {
            // oxlint-disable-next-line no-await-in-loop -- streaming chunks sequentially up to size cap
            const chunk = await reader.read()

            if (chunk.done) break

            size += chunk.value.byteLength

            if (size > Runtime.fileLimits.file) {
              await reader.cancel()

              return undefined
            }

            chunks.push(chunk.value)
          }

          return { length: size, body: new Blob(chunks).stream() }
        } finally {
          reader.releaseLock()
        }
      },
      catch: (cause) => {
        if (
          cause instanceof FileTooLargeError ||
          (cause instanceof Error && "code" in cause && cause.code === "ERR_BUFFER_TOO_LARGE")
        )
          return tooLarge

        return new Refused({
          message: `couldn't read the file: ${cause instanceof Error ? cause.message : String(cause)}`,
        })
      },
    })

    if (read === undefined) return yield* tooLarge

    return {
      at,
      contentType: answer.headers.get("content-type") ?? undefined,
      length: read.length,
      body: read.body,
    }
  }

  return yield* new Refused({ message: `${first.slice(0, 200)} redirects more than 5 times` })
})

/** Streams an already-reserved upload body into Runtime.fileStore, respecting in-flight and disk-floor guards. */
export const putReservedFile = Effect.fn("uploads.putReserved")(function* (
  key: string,
  body: ReadableStream<Uint8Array> | null,
  type: string,
  length: number,
) {
  if (uploading >= Runtime.fileLimits.inFlight) {
    yield* Effect.promise(() => body?.cancel() ?? Promise.resolve())

    return {
      ok: false as const,
      code: "busy" satisfies ErrorCode,
      error: `${uploading} uploads are under way on this server, its most at once: try again in a few seconds`,
    }
  }

  const free = yield* Effect.promise(Runtime.diskFree)

  if (free !== undefined && free - length < Runtime.fileLimits.floor) {
    yield* Effect.promise(() => body?.cancel() ?? Promise.resolve())

    return {
      ok: false as const,
      code: "disk_low" satisfies ErrorCode,
      error: `the server's disk has ${sizeOf(free)} free, and uploads stop ${sizeOf(Runtime.fileLimits.floor)} before it fills`,
    }
  }

  const began = performance.now()

  uploading++
  Runtime.recordFilesInFlight(uploading)

  const put = yield* Effect.promise(() =>
    Runtime.fileStore.put(
      key,
      body ?? new Blob([]).stream(),
      type,
      length,
      Runtime.fileLimits.file,
    ),
  ).pipe(
    Effect.withSpan("files.put", {
      attributes: { "file.bytes": length, "file.store": Runtime.fileStore.kind },
    }),
    Effect.ensuring(
      Effect.sync(() => {
        uploading--
        Runtime.recordFilesInFlight(uploading)
      }),
    ),
  )

  const ms = Math.round(performance.now() - began)

  if ("error" in put) {
    if (put.failed === "store_error") Runtime.recordFileStoreError("put")
    Runtime.recordFileUpload(put.failed, 0, ms)

    const codeByFailure: Record<typeof put.failed, ErrorCode> = {
      store_error: "storage",
      cut_off: "invalid",
      too_large: "file_too_large",
    }

    return {
      ok: false as const,
      code: codeByFailure[put.failed],
      error: put.error,
    }
  }

  Runtime.recordFileUpload("stored", put.size, ms)

  return { ok: true as const, size: put.size, sha256: put.sha256, ms }
})
