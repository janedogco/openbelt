// Storing a file in an app's files, for each way one arrives: a page's files.put (POST /_files), an upload link an agent got from
// file_upload_url, and a public URL file_from_url fetched. The bytes stream to the file store (runtime/files.ts) in the process doing
// this, never through an object: WorkspaceDO holds the workspace's room for it first, AppDO keeps its record.
import { Effect } from "effect"
import type AppDO from "./app.ts"
import { sizeOf } from "./files.ts"
import type { ErrorCode, WorkspaceId } from "./model.ts"
import * as Runtime from "./runtime/index.ts"
import type WorkspaceDO from "./workspace.ts"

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
  const room = yield* workspace.filesReserve(upload.appId, length, Runtime.fileLimits.workspace)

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
    Effect.ensuring(
      Effect.sync(() => {
        uploading--
        Runtime.recordFilesInFlight(uploading)
      }),
    ),
  )

  const ms = Math.round(performance.now() - began)

  if ("error" in put) {
    yield* workspace.filesRelease(upload.appId, length)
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
