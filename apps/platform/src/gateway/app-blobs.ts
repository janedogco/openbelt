import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Runtime from "@openbelt/runtime"
import {
  EXTERNAL_BLOB_HASH_HEADER,
  EXTERNAL_BLOB_KEY_HEADER,
  EXTERNAL_BLOB_SIZE_HEADER,
} from "../lib/files.ts"
import { json } from "../lib/http.ts"

const etagMatches = (ifNoneMatch: string | undefined, etag: string | undefined): boolean => {
  if (ifNoneMatch === undefined || etag === undefined) return false

  const target = etag.replace(/^W\//, "").trim()

  return ifNoneMatch
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || part.replace(/^W\//, "") === target)
}

/**
 * Intercepts an AppDO static-file response carrying internal external-blob handoff headers and streams
 * the bytes from the local NVMe blob cache or Runtime.fileStore (with ETag 304 and HTTP Range 206 support).
 */
export const serveExternalBlobIfTagged = Effect.fnUntraced(function* (
  response: HttpServerResponse.HttpServerResponse,
  noteError: (message: string) => Effect.Effect<void>,
  trace: string,
) {
  const key = response.headers[EXTERNAL_BLOB_KEY_HEADER]
  const hash = response.headers[EXTERNAL_BLOB_HASH_HEADER]

  if (key === undefined || hash === undefined) return response

  const request = yield* HttpServerRequest
  const size = Number(response.headers[EXTERNAL_BLOB_SIZE_HEADER] ?? Number.NaN)

  const outHeaders: Record<string, string> = {}

  for (const [k, v] of Object.entries(response.headers)) {
    const lower = k.toLowerCase()

    if (
      lower === EXTERNAL_BLOB_KEY_HEADER ||
      lower === EXTERNAL_BLOB_HASH_HEADER ||
      lower === EXTERNAL_BLOB_SIZE_HEADER ||
      lower === "content-length"
    )
      continue

    if (v !== undefined) outHeaders[k] = v
  }

  outHeaders["accept-ranges"] = "bytes"

  if (request.method === "GET" || request.method === "HEAD") {
    if (etagMatches(request.headers["if-none-match"], outHeaders["etag"])) {
      return HttpServerResponse.empty({ status: 304, headers: outHeaders })
    }
  }

  if (request.method === "HEAD" && Number.isFinite(size)) {
    return HttpServerResponse.empty({
      status: 200,
      headers: { ...outHeaders, "content-length": String(size) },
    })
  }

  const rangeHeader = request.headers["range"] ?? ""
  const range = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader)

  if (range !== null && Number.isFinite(size) && size > 0) {
    const [, from = "", to = ""] = range
    const start = from === "" ? Math.max(0, size - Number(to)) : Number(from)
    const end = from === "" || to === "" ? size - 1 : Math.min(Number(to), size - 1)

    if (start > end || start >= size) {
      return HttpServerResponse.empty({
        status: 416,
        headers: { ...outHeaders, "content-range": `bytes */${size}` },
      })
    }

    const cached = yield* Effect.promise(() => Runtime.blobCacheStat(hash))
    const length = end - start + 1

    const body =
      request.method === "HEAD"
        ? null
        : cached !== undefined
          ? Runtime.openHostFile(cached.path)
              .slice(start, end + 1)
              .stream()
          : Runtime.fileStore.read(key, start, end)

    if (request.method === "GET") Runtime.recordFileDownload(length)

    return HttpServerResponse.fromWeb(
      new Response(body, {
        status: 206,
        headers: {
          ...outHeaders,
          "content-range": `bytes ${start}-${end}/${size}`,
          "content-length": String(length),
        },
      }),
    )
  }

  const fetched = yield* Effect.tryPromise(() => Runtime.blobCacheFetch(key, hash)).pipe(
    Effect.catch((failed) =>
      Effect.gen(function* () {
        Runtime.recordFileStoreError("open")
        yield* noteError(
          `external deploy blob read failed for ${hash.slice(0, 12)}: ${failed.cause instanceof Error ? failed.cause.message : String(failed.cause)}`,
        )

        return "unreadable" as const
      }),
    ),
  )

  if (fetched === "unreadable") {
    return json(
      {
        error: "the file store couldn't be read for this app file: try again",
        code: "storage",
        trace,
      },
      502,
    )
  }

  if (fetched === null) {
    yield* noteError(
      `external deploy blob ${hash.slice(0, 12)} is missing from ${Runtime.fileStore.kind}`,
    )

    return HttpServerResponse.text("Internal error: a file of this version is missing\n", {
      status: 500,
    })
  }

  if (request.method === "GET") Runtime.recordFileDownload(fetched.size)

  const webBody =
    request.method === "HEAD"
      ? null
      : fetched.kind === "file"
        ? Runtime.openHostFile(fetched.path)
        : fetched.kind === "bytes"
          ? fetched.bytes
          : fetched.body

  return HttpServerResponse.fromWeb(
    new Response(webBody, {
      status: 200,
      headers: { ...outHeaders, "content-length": String(fetched.size) },
    }),
  )
})
