// Built-in S3-compatible file store plugin (scheme "s3", OPENBELT_FILES=s3://key:secret@host/bucket, R2 and MinIO too):
// uploads use aws4fetch 8 MB multipart PUT (PARALLEL = 3) and downloads use ranged Bun.S3Client pull-streams
// (highWaterMark: 0, 4 ranges ahead) so RSS stays bounded on large files.
import { AssetDO } from "../../../../lib/asset-owners.ts"
import { sharedAssets } from "./assets.ts"
import { createHash } from "node:crypto"
import type {
  PluginFileStore,
  PluginFileStoreFailed,
  PluginFileStoreFailure,
} from "@openbelt/plugin"
import * as Runtime from "@openbelt/runtime"
import { AwsClient } from "aws4fetch"
import * as Effect from "effect/Effect"
import { define } from "../../../kernel/host.ts"

const MB = 1024 * 1024

class Stopped extends Error {
  constructor(
    readonly failed: PluginFileStoreFailed,
    message: string,
  ) {
    super(message)
  }
}

/** A store's refusal: its HTTP status and the <Code> of its S3 error body. */
class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    body: string,
  ) {
    super(`storage answered ${status} ${code}: ${body.slice(0, 300)}`)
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

  if (error instanceof Refused)
    return {
      failed: "store_error",
      error: error.message,
      store: { status: error.status, code: error.code },
    }

  // Anything else on the way to a store is the network: fetch rejects only when nothing answered.
  return {
    failed: "store_error",
    error: error.message,
    store: "unreachable",
  }
}

/** A store's answer, or an error with its status and what it said. */
const ok = async (response: Response) => {
  if (response.ok) return response

  const body = await response.text()

  throw new Refused(response.status, /<Code>([^<]+)<\/Code>/.exec(body)?.[1] ?? "", body)
}

/** What an S3 store's refusal means for OPENBELT_FILES, in front of what it said. */
const formatS3Failure = (put: PluginFileStoreFailure) => {
  const said = put.error.slice(0, 200)

  if (put.store === "unreachable")
    return `nothing answered at the host in OPENBELT_FILES: check its name and port, and ?tls=off for a plain-HTTP one (${said})`

  if (put.store?.code === "NoSuchBucket" || put.store?.code === "InvalidBucketName")
    return `there's no such bucket: make it, or fix the bucket's name, the path in OPENBELT_FILES (${said})`

  if (put.store?.status === 401 || put.store?.status === 403)
    return `the access key or secret in OPENBELT_FILES is wrong, or the key may not write to this bucket (${said})`

  return said
}

const parseS3Url = (): URL => {
  const raw = Runtime.text("OPENBELT_FILES", "").trim()

  if (!raw.startsWith("s3://"))
    throw new Error(
      "OPENBELT_FILES must be an s3://key:secret@host/bucket URL when using the s3 file store.",
    )

  return new URL(raw)
}

const openS3FileStore = (url: URL) => {
  const client = Runtime.openS3Client({
    accessKeyId: decodeURIComponent(url.username),
    secretAccessKey: decodeURIComponent(url.password),
    endpoint: `${url.searchParams.get("tls") === "off" ? "http" : "https"}://${url.host}`,
    bucket: url.pathname.replace(/^\//, ""),
    region: url.searchParams.get("region") ?? "auto",
  })

  // Bun's S3 writer buffers a fast request body whole (1 GB in: 2.6 GB RSS), so uploads are our own multipart: 8 MB parts, up
  // to PARALLEL in flight, the request body read only as parts go out.
  const aws = new AwsClient({
    accessKeyId: decodeURIComponent(url.username),
    secretAccessKey: decodeURIComponent(url.password),
    service: "s3",
    region: url.searchParams.get("region") ?? "auto",
  })

  const base = `${url.searchParams.get("tls") === "off" ? "http" : "https"}://${url.host}${url.pathname.replace(/\/?$/, "/")}`
  const PART = 8 * MB
  const PARALLEL = 3

  const store: PluginFileStore = {
    kind: "s3",
    put: async (key, body, type, expected, max) => {
      const hasher = createHash("sha256")
      let size = 0

      if (expected <= PART) {
        try {
          const chunks: Array<Uint8Array> = []

          for await (const chunk of chunksOf(body)) {
            size += chunk.length

            if (size > expected)
              throw new Stopped("too_large", `more than the ${expected} bytes it said`)

            chunks.push(chunk)
          }

          if (size !== expected)
            throw new Stopped("cut_off", `${size} of ${expected} bytes arrived`)

          const bytes = new Uint8Array(size)
          let at = 0

          for (const chunk of chunks) {
            bytes.set(chunk, at)
            at += chunk.length
          }

          await ok(
            await aws.fetch(base + key, {
              method: "PUT",
              body: bytes,
              headers: { "content-type": type },
            }),
          )

          return { size, sha256: hasher.update(bytes).digest("hex") }
        } catch (error) {
          return failure(error instanceof Error ? error : new Error(String(error)))
        }
      }

      let started: string

      try {
        started = await (
          await ok(
            await aws.fetch(`${base}${key}?uploads`, {
              method: "POST",
              headers: { "content-type": type },
            }),
          )
        ).text()
      } catch (error) {
        return failure(error instanceof Error ? error : new Error(String(error)))
      }

      const uploadId = encodeURIComponent(/<UploadId>([^<]+)<\/UploadId>/.exec(started)?.[1] ?? "")
      const etags: Array<string> = []
      const flying = new Set<Promise<void>>()
      let part = 0

      const send = async (bytes: Uint8Array<ArrayBuffer>) => {
        const n = ++part

        const sending = (async () => {
          const response = await ok(
            await aws.fetch(`${base}${key}?partNumber=${n}&uploadId=${uploadId}`, {
              method: "PUT",
              body: bytes,
            }),
          )

          etags[n - 1] = response.headers.get("etag") ?? ""
        })()

        flying.add(sending)
        void sending.finally(() => flying.delete(sending)).catch(() => {})

        if (flying.size >= PARALLEL) await Promise.race(flying)
      }

      try {
        let buffer = new Uint8Array(PART)
        let fill = 0

        for await (const chunk of chunksOf(body)) {
          size += chunk.length

          if (size > max) throw new Stopped("too_large", `files are limited to ${max} bytes`)

          hasher.update(chunk)

          for (let at = 0; at < chunk.length;) {
            const take = Math.min(PART - fill, chunk.length - at)

            buffer.set(chunk.subarray(at, at + take), fill)
            fill += take
            at += take

            if (fill === PART) {
              await send(buffer)
              buffer = new Uint8Array(PART)
              fill = 0
            }
          }
        }

        if (size !== expected) throw new Stopped("cut_off", `${size} of ${expected} bytes arrived`)

        if (fill > 0) await send(buffer.subarray(0, fill))

        await Promise.all(flying)

        const parts = etags.map(
          (etag, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${etag}</ETag></Part>`,
        )

        await ok(
          await aws.fetch(`${base}${key}?uploadId=${uploadId}`, {
            method: "POST",
            body: `<CompleteMultipartUpload>${parts.join("")}</CompleteMultipartUpload>`,
          }),
        )

        return { size, sha256: hasher.digest("hex") }
      } catch (error) {
        await Promise.allSettled(flying)
        await aws.fetch(`${base}${key}?uploadId=${uploadId}`, { method: "DELETE" }).catch(() => {})

        return failure(error instanceof Error ? error : new Error(String(error)))
      }
    },
    head: async (key) => {
      let found: Awaited<ReturnType<ReturnType<typeof client.file>["stat"]>>

      try {
        found = await client.file(key).stat()
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "NoSuchKey") return null

        throw error
      }

      return { size: found.size, type: found.type }
    },
    // Bun's S3 stream reads ahead of a slow client without limit (1 GB to a 100 MB/s client: 2.4 GB RSS): ranges of 8 MB, each
    // asked for only when the client has taken the last.
    read: (key, start = 0, end) => {
      let at = start
      let known = end
      const ahead: Array<Promise<Uint8Array>> = []

      return new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            known ??= (await client.file(key).stat()).size - 1
            const last = known

            while (ahead.length < 4 && at <= last) {
              const upTo = Math.min(at + PART, last + 1)

              ahead.push(client.file(key).slice(at, upTo).bytes())
              at = upTo
            }

            const next = ahead.shift()

            if (next === undefined) return controller.close()

            controller.enqueue(await next)
          },
        },
        { highWaterMark: 0 },
      )
    },
    // One ranged GET of the first part (all of a file up to 8 MB) answers what a head would, with the bytes; the rest, if any,
    // comes as read does.
    open: async (key) => {
      const first = await aws.fetch(base + key, { headers: { range: `bytes=0-${PART - 1}` } })

      if (first.status === 404) return null

      const type = first.headers.get("content-type") ?? "application/octet-stream"

      // An empty file has no first byte to range over.
      if (first.status === 416)
        return { size: 0, type, body: new ReadableStream({ start: (c) => c.close() }) }

      await ok(first)

      const size = Number(
        /\/(\d+)$/.exec(first.headers.get("content-range") ?? "")?.[1] ??
          first.headers.get("content-length"),
      )

      const head = new Uint8Array(await first.arrayBuffer())

      const rest = size > head.length ? store.read(key, head.length, size - 1).getReader() : null
      let sent = false

      const body = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            if (!sent) {
              sent = true

              if (head.length > 0) controller.enqueue(head)

              if (rest === null) controller.close()

              return
            }

            const next = rest === null ? null : await rest.read()

            if (next === null || next.done) controller.close()
            else controller.enqueue(next.value)
          },
        },
        { highWaterMark: 0 },
      )

      return { size, type, body }
    },
    remove: async (key) => {
      await client.delete(key)
    },
    copy: async (fromKey, toKey) => {
      const bucket = url.pathname.replace(/^\/|\/$/g, "")

      const encodedSource = fromKey
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/")

      const response = await ok(
        await aws.fetch(base + toKey, {
          method: "PUT",
          headers: { "x-amz-copy-source": `/${bucket}/${encodedSource}` },
        }),
      )

      // CopyObject can report a failure in the XML body of a successful HTTP response.
      const body = await response.text()

      if (!body.includes("<CopyObjectResult") || body.includes("<Error"))
        throw new Error("S3 did not confirm the copy")
    },
    sweep: async (ms) => {
      const listed = await (await ok(await aws.fetch(`${base}?uploads`))).text()
      let removed = 0

      for (const [, upload = ""] of listed.matchAll(/<Upload>([\s\S]*?)<\/Upload>/g)) {
        const key = /<Key>([^<]+)<\/Key>/.exec(upload)?.[1]
        const id = /<UploadId>([^<]+)<\/UploadId>/.exec(upload)?.[1]
        const initiated = Date.parse(/<Initiated>([^<]+)<\/Initiated>/.exec(upload)?.[1] ?? "")

        if (key !== undefined && id !== undefined && Date.now() - initiated > ms) {
          await aws.fetch(`${base}${key}?uploadId=${encodeURIComponent(id)}`, { method: "DELETE" })
          removed++
        }
      }

      return removed
    },
    diskFree: () => Promise.resolve(undefined),
    describe: () => `the bucket in OPENBELT_FILES (${url.host}${url.pathname})`,
    sweepAgeMs: (orphanMs) => Math.min(86_400_000, orphanMs),
    formatError: formatS3Failure,
  }

  // Without ListBucket, S3 answers HEAD for absent keys with 403. Only a reuse probe
  // may fall back to a verified upload. Reads and writes still enforce their own permissions.
  const probe = async (key: string) => {
    const response = await fetch(await aws.sign(base + key, { method: "HEAD" }), {
      redirect: "error",
    })

    if (response.status === 403 || response.status === 404) return null
    await ok(response)

    return Number(response.headers.get("content-length"))
  }

  return { store, probe, failure }
}

export const filesS3Plugin = define({
  id: "files-s3",
  effect: Effect.fn("plugin.files-s3")(function* (host) {
    const owners = yield* AssetDO
    const run = Effect.runPromiseWith(yield* Effect.context())
    yield* host.files.registerStore("s3", () =>
      sharedAssets(openS3FileStore(parseS3Url()), owners, run),
    )
  }),
})
