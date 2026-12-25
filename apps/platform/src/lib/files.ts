// What an app's files may be and how they're served (runtime/files.ts stores them): a size as a person reads it, and the types a
// browser may show in place. Everything else is a download, and every file is served nosniff in a sandbox, so a file someone
// uploaded (an SVG or HTML with a script, say) never runs as the app.
import * as Config from "effect/Config"
import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * Whether apps' pages may upload files (OPENBELT_UPLOADS=on|off; off by default): who may read a file, limits per workspace, taking one
 * down and backing them up are still open (docs/running.md "Files"). Off, an upload or delete is refused, the files already
 * stored are still read, and nothing an agent reads (the MCP instructions, the docs tool, app_info) mentions uploads.
 */
export const UPLOADS = Config.Literals(["on", "off"], "OPENBELT_UPLOADS").pipe(
  Config.withDefault("off" as const),
)

const KB = 1024

const MB = 1024 * KB

export const EXTERNAL_BLOB_KEY_HEADER = "x-openbelt-external-blob"

export const EXTERNAL_BLOB_HASH_HEADER = "x-openbelt-external-hash"

export const EXTERNAL_BLOB_SIZE_HEADER = "x-openbelt-external-size"

export const SHA256_HEX = /^[0-9a-f]{64}$/

export const externalBlobKey = (workspaceId: string, appId: string, hash: string) =>
  `blobs/${workspaceId}/${appId}/${hash}`

export const stagedBlobKey = (workspaceId: string, hash: string) =>
  `blobs/${workspaceId}/_staged/${hash}`

/** "1.2 MB": a size as a person reads it. */
export const sizeOf = (bytes: number) => {
  if (bytes < KB) return `${bytes} B`

  if (bytes < MB) return `${(bytes / KB).toFixed(1)} KB`

  if (bytes < 1024 * MB) return `${(bytes / MB).toFixed(1)} MB`

  return `${(bytes / 1024 / MB).toFixed(2)} GB`
}

/** The types a browser shows in place; anything else downloads (Content-Disposition: attachment). */
const SHOWN =
  /^(image\/(png|jpeg|gif|webp|avif)|video\/|audio\/|application\/pdf$|text\/plain|model\/vnd\.usdz\+zip$)/

/** The headers a file is served with: its type, never sniffed, sandboxed, cached for good (its id never names other bytes). */
export const fileHeaders = (id: string, type: string) => {
  const headers = {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
    "cache-control": "private, max-age=31536000, immutable",
    etag: `"${id}"`,
    "accept-ranges": "bytes",
  }

  return SHOWN.test(type) ? headers : { ...headers, "content-disposition": "attachment" }
}

/** The most `ctx.files.read` hands a function (it crosses into the sandbox whole, and a fetch sends at most as much). */
export const FILE_READ_BYTES = 10 * MB

/** How long a signed file url works: an hour unless the function says, a week at most. */
export const FILE_URL_MS = { default: 60 * 60 * 1000, most: 7 * 24 * 60 * 60 * 1000 } as const

/** What a signed url signs: the file's key in the store (workspace, app, id) and when it stops working, in seconds since 1970. */
const signed = (secretsKey: string, key: string, expires: number) =>
  createHmac("sha256", `openbelt file url\n${secretsKey}`)
    .update(`${key}\n${expires}`)
    .digest("base64url")

/** The query a file's url carries to be read by anyone who has it, until `expires` (seconds since 1970): `?expires=…&sig=…`. */
export const fileUrlQuery = (secretsKey: string, key: string, expires: number) =>
  `expires=${expires}&sig=${signed(secretsKey, key, expires)}`

/** Whether `expires` and `sig` from a url sign the file at `key` and haven't run out. */
export const fileUrlValid = (
  secretsKey: string,
  key: string,
  expires: string | null,
  sig: string | null,
) => {
  if (expires === null || sig === null || !/^\d{1,12}$/.test(expires)) return false

  if (Number(expires) * 1000 < Date.now()) return false

  const want = Buffer.from(signed(secretsKey, key, Number(expires)))
  const got = Buffer.from(sig)

  return want.length === got.length && timingSafeEqual(want, got)
}

/** How long an upload link (file_upload_url) works: long enough to start sending large files, short enough not to lie around. */
export const UPLOAD_LINK_MS = 10 * 60 * 1000

/** The most files one upload link stores. */
export const UPLOAD_LINK_FILES = 100

/** What an upload link signs: its key (workspace, app, the link's id), who uploads, the environment, how many files, when it stops. */
const linkSig = (
  secretsKey: string,
  key: string,
  by: string,
  env: string,
  count: number,
  expires: number,
) =>
  createHmac("sha256", `openbelt upload link\n${secretsKey}`)
    .update(`${key}\n${by}\n${env}\n${count}\n${expires}`)
    .digest("base64url")

/** The query an upload link carries: `?link=…&count=…&expires=…&by=…&env=…&sig=…` (env: "" for live, else the preview). */
export const uploadLinkQuery = (
  secretsKey: string,
  workspaceAppKey: string,
  link: string,
  by: string,
  env: string,
  count: number,
  expires: number,
) =>
  new URLSearchParams({
    link,
    count: String(count),
    expires: String(expires),
    by,
    env,
    sig: linkSig(secretsKey, `${workspaceAppKey}/${link}`, by, env, count, expires),
  }).toString()

/** The link an upload link's query names, when its signature holds for this workspace and app and it hasn't run out. */
export const uploadLinkOf = (
  secretsKey: string,
  workspaceAppKey: string,
  params: URLSearchParams,
) => {
  const link = params.get("link")
  const count = params.get("count")
  const expires = params.get("expires")
  const sig = params.get("sig")
  const by = params.get("by")
  const env = params.get("env")

  if (
    link === null ||
    count === null ||
    expires === null ||
    sig === null ||
    by === null ||
    env === null ||
    !/^[A-Za-z0-9-]{1,64}$/.test(link) ||
    !/^\d{1,3}$/.test(count) ||
    !/^\d{1,12}$/.test(expires)
  )
    return undefined

  if (Number(expires) * 1000 < Date.now()) return undefined

  const want = Buffer.from(
    linkSig(secretsKey, `${workspaceAppKey}/${link}`, by, env, Number(count), Number(expires)),
  )

  const got = Buffer.from(sig)

  return want.length === got.length && timingSafeEqual(want, got)
    ? { id: link, count: Number(count), by, env }
    : undefined
}

/** The types a file's name says, for an upload sent without one (curl --data-binary sends application/x-www-form-urlencoded). */
const BY_EXTENSION = new Map([
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["svg", "image/svg+xml"],
  ["pdf", "application/pdf"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  ["mov", "video/quicktime"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["txt", "text/plain"],
  ["csv", "text/csv"],
  ["json", "application/json"],
  ["zip", "application/zip"],
  ["glb", "model/gltf-binary"],
  ["gltf", "model/gltf+json"],
  ["usdz", "model/vnd.usdz+zip"],
  ["obj", "model/obj"],
  ["stl", "model/stl"],
])

/** The types that say nothing about a file: none, octet-stream, and curl's form default. */
const GENERIC = new Set(["", "application/octet-stream", "application/x-www-form-urlencoded"])

/** An upload's type: the one it was sent with, or its name's when it came with a generic one. */
export const uploadTypeOf = (sent: string | undefined, name: string | null) => {
  const given = sent?.split(";")[0]?.trim().toLowerCase() ?? ""

  if (!GENERIC.has(given)) return sent ?? "application/octet-stream"

  const extension = name?.split(".").pop()?.toLowerCase() ?? ""

  return BY_EXTENSION.get(extension) ?? "application/octet-stream"
}

/** Text sent as bytes, read as UTF-8 when they are UTF-8 (curl sends a header so), else as they came (one byte, one character). */
const utf8 = new TextDecoder("utf-8", { fatal: true })

/**
 * A file's name as a sender gave it: URL-encoded (what files.put sends) or as is. A header arrives one byte to a character, so a
 * name sent as UTF-8 ("ü" as two bytes) is read back as UTF-8; a "%" that encodes nothing stays a "%".
 */
export const fileNameOf = (sent: string | undefined) => {
  if (sent === undefined) return null

  const bytes = Buffer.from(sent, "latin1")

  const raw = (() => {
    try {
      return bytes.some((b) => b > 0x7f) ? utf8.decode(bytes) : sent
    } catch {
      return sent
    }
  })()

  const decoded = (() => {
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  })()

  return decoded === "" ? null : decoded.slice(0, 255)
}
