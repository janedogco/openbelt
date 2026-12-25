import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { DEFAULT_LIMIT, MAX_LIMIT } from "./data.ts"
import { type SocketInfo, Watching } from "./live.ts"
import {
  ANONYMOUS,
  AUTO_UPDATE_HEADER,
  type BatchWrite,
  BrowserReport,
  type Change,
  type Conflict,
  DatasetName,
  type Denied,
  type ErrorCode,
  type Json,
  type LogLine,
  type Missing,
  type PublicOp,
  Refused,
  Theme,
  THEME_HEADER,
  type Writer,
} from "@openbelt/model"
import {
  ADDRESS_HEADER,
  AUDIENCE_HEADER,
  audienceOf,
  exposes,
  FRAMED_HEADER,
} from "../../lib/public.ts"
import { PUBLIC_ADDRESS_SHARE, PUBLIC_WRITES, type PublicOver } from "../../lib/rate.ts"
import type { Opener } from "./usage.ts"
import type { StoredConfig } from "./versions.ts"

export type LogRow = { at: string; level: string; trace: string; message: string }

export const KEEP_LOGS = 500

/** The newest log lines an app's panel shows (AppDO.panel). */
export const PANEL_LOGS = 40

/** Lines (and runs, runs.ts) written between trims of the table to its size. */
export const TRIM_EVERY = 50

export const BROWSER_LINES_PER_MINUTE = 30

export const BROWSER_REPEAT_MS = 60_000

export const MAX_REPORT_BYTES = 8000

export const decodeReport = Schema.decodeUnknownOption(Schema.fromJsonString(BrowserReport))

export const decodeInput = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

export const decodeWhere = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

const decodeTheme = Schema.decodeUnknownOption(Theme)

export const CHECK_AGENT = /OpenBeltCheck\/([a-z0-9]{1,40})/

/** User agent tokens that aren't the browser's name: Safari says Version/26, Edge says Edg/141. */
const BROWSER_NAMES = new Map([
  ["Version", "Safari"],
  ["Edg", "Edge"],
])

export const browserName = (ua: string) => {
  if (CHECK_AGENT.test(ua)) return "check"

  const match = /(Edg|Firefox|HeadlessChrome|Chrome|Version)\/(\d+)/.exec(ua)

  if (match === null) return ua.slice(0, 60) || "unknown browser"

  const name = BROWSER_NAMES.get(match[1] ?? "") ?? match[1]

  return `${name} ${match[2]}${/Mobile/.test(ua) ? " mobile" : ""}`
}

const TYPES = new Map([
  ["html", "text/html; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["mjs", "text/javascript; charset=utf-8"],
  ["json", "application/json"],
  ["webmanifest", "application/manifest+json"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["ico", "image/x-icon"],
  ["pdf", "application/pdf"],
  ["txt", "text/plain; charset=utf-8"],
  ["md", "text/markdown; charset=utf-8"],
])

export const contentType = (path: string) =>
  TYPES.get(path.slice(path.lastIndexOf(".") + 1).toLowerCase()) ?? "application/octet-stream"

export const LOG_LEVEL = { info: "Info", warn: "Warn", error: "Error" } as const

export const level = (value: string): LogLine["level"] =>
  value === "error" || value === "warn" ? value : "info"

export const decoded = (segment: string) => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

export const MISSING_HEADER = "x-openbelt-missing"

/** A list's answer: the data's seq when the read began (the SDK's watch() reads it). */
export const SEQ_HEADER = "x-openbelt-seq"

/** A run that didn't start (busy, the server restarting) answers 503 with this Retry-After, in seconds. */
export const RETRY_AFTER_S = 5

export const failure = (status: number, code: ErrorCode, message: string, trace: string) =>
  HttpServerResponse.jsonUnsafe({ error: message, code, trace }, { status })

export const takes = (query: URLSearchParams, allowed: ReadonlyArray<string>, usage: string) => {
  const unknown = [...query.keys()].filter((key) => !allowed.includes(key))

  return unknown.length === 0
    ? Effect.succeed(query)
    : Effect.fail(
        new Refused({
          message: `unknown parameter ${unknown.map((k) => `"${k}"`).join(", ")}: ${usage}`,
        }),
      )
}

export const LIST_USAGE = `a list takes limit (1-${MAX_LIMIT}, default ${DEFAULT_LIMIT}), cursor (from the previous page), where (JSON object), orderBy (field or -field), and search (full-text query)`

export const limitOf = (raw: string | null) => {
  if (raw === null) return Effect.succeed(DEFAULT_LIMIT)

  const limit = /^\d{1,7}$/.test(raw) ? Number(raw) : Number.NaN

  return limit >= 1 && limit <= MAX_LIMIT
    ? Effect.succeed(limit)
    : Effect.fail(
        new Refused({
          message: `limit must be a whole number from 1 to ${MAX_LIMIT}; got "${raw.slice(0, 20)}". For more, page: pass each result's cursor as cursor until it's null. To read a whole collection, use watch().`,
        }),
      )
}

export const ifSeqOf = (raw: string | null) => {
  if (raw === null) return Effect.succeed(undefined)

  return /^\d{1,15}$/.test(raw)
    ? Effect.succeed(Number(raw))
    : Effect.fail(
        new Refused({
          message: `ifSeq must be the seq of the document as you read it (a whole number); got "${raw.slice(0, 20)}"`,
        }),
      )
}

export const respond = <A, R>(
  trace: string,
  effect: Effect.Effect<A, Refused | Denied | Missing | Conflict, R>,
) =>
  effect.pipe(
    Effect.map((body) => HttpServerResponse.jsonUnsafe(body)),
    Effect.catchTags({
      Refused: (e) =>
        Effect.succeed(
          failure(e.code === "storage_full" ? 507 : 400, e.code ?? "invalid", e.message, trace),
        ),
      Denied: (e) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            {
              error: e.message,
              code: "denied",
              rule: e.rule,
              hint: e.hint,
              visitor: e.visitor,
              trace,
            },
            { status: 403 },
          ),
        ),
      Missing: (e) => Effect.succeed(failure(404, "missing", e.message, trace)),
      Conflict: (e) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: e.message, code: "conflict", seq: e.seq, trace },
            { status: 409 },
          ),
        ),
    }),
  )

/**
 * What's sent past a refused body is still read, up to this, and dropped: a reply sent while the
 * sender is still uploading resets the connection, and the sender may lose the reply with it.
 */
const DRAIN_BYTES = 16_000_000

type Body =
  | { readonly kind: "read"; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly kind: "over" }
  | { readonly kind: "cut" }

export const CUT_OFF =
  "the body was cut off before all of it arrived, so nothing ran and nothing was written: send it again"

export const cappedBody = Effect.fnUntraced(function* (
  request: HttpServerRequest,
  limit: number,
): Effect.fn.Return<Body> {
  const length = request.headers["content-length"]

  if (Number(length ?? 0) > limit + DRAIN_BYTES) return { kind: "over" }

  if (request.source instanceof Request && request.source.body === null)
    return { kind: "read", bytes: new Uint8Array() }

  const chunks: Array<Uint8Array> = []
  let size = 0

  const read = yield* Stream.runForEachWhile(request.stream, (chunk) =>
    Effect.sync(() => {
      size += chunk.length

      if (size <= limit) chunks.push(chunk)

      return size <= limit + DRAIN_BYTES
    }),
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  )

  if (size > limit) return { kind: "over" }

  if (!read || (length !== undefined && Number(length) !== size)) return { kind: "cut" }

  const bytes = new Uint8Array(size)
  let at = 0

  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.length
  }

  return { kind: "read", bytes }
})

export const drainBody = (request: HttpServerRequest) => {
  const body = request.source instanceof Request ? request.source.body : null

  if (body === null || body.locked) return Effect.void

  let size = 0

  return Stream.runForEachWhile(request.stream, (chunk) =>
    Effect.sync(() => {
      size += chunk.length

      return size <= DRAIN_BYTES
    }),
  ).pipe(Effect.ignore)
}

export const MAX_WRITE_BODY = 256_000

export const bodyOf = (request: HttpServerRequest, limit: number) =>
  request.headers["x-openbelt-body"] === "over"
    ? Effect.succeed<Body>({ kind: "over" })
    : cappedBody(request, limit)

export const jsonBody = Effect.fnUntraced(function* (what: string) {
  const request = yield* HttpServerRequest
  const bytes = yield* bodyOf(request, MAX_WRITE_BODY)

  if (bytes.kind === "over")
    return yield* new Refused({
      message: `the body is over ${MAX_WRITE_BODY / 1000} KB, and a document is at most 64 KB of JSON: ${what}`,
    })

  if (bytes.kind === "cut") return yield* new Refused({ message: `${CUT_OFF}: ${what}` })

  const text = new TextDecoder().decode(bytes.bytes)

  try {
    const parsed: Json = JSON.parse(text)

    return parsed
  } catch {
    return yield* new Refused({ message: `the body must be JSON: ${what}` })
  }
})

/** The ops a write method may be on the public host (a PUT creates a missing document, else updates it). */
export const PUBLIC_WRITE_OPS: ReadonlyMap<string, ReadonlyArray<PublicOp>> = new Map([
  ["POST", ["create"]],
  ["PATCH", ["update"]],
  ["DELETE", ["delete"]],
  ["PUT", ["create", "update"]],
])

export const DOC_WRITES = new Map<
  string,
  {
    readonly usage: string
    readonly body: string | undefined
    readonly write: (id: string, ifSeq: number | undefined, body: Json) => BatchWrite
  }
>([
  [
    "PUT",
    {
      usage: "set takes ifSeq (the seq you read; 0: create only)",
      body: "the document's data",
      write: (id, ifSeq, data) => ({ op: "set", id, data, ifSeq }),
    },
  ],
  [
    "PATCH",
    {
      usage: "update takes ifSeq (the seq you read)",
      body: "an object of the fields to change",
      write: (id, ifSeq, patch) => ({ op: "update", id, patch, ifSeq }),
    },
  ],
  [
    "DELETE",
    {
      usage: "delete takes ifSeq (the seq you read)",
      body: undefined,
      write: (id, ifSeq) => ({ op: "delete", id, ifSeq }),
    },
  ],
])

export const meOf = (by: Writer) => (by.author === ANONYMOUS.author ? null : by.author)

const writerOf = (email: string | undefined, name: string | undefined): Writer =>
  email === undefined || email === ""
    ? ANONYMOUS
    : { author: email, name: decoded(name ?? "") || email }

/**
 * Who a request to an app's object is from, as the gateway says (it removes what a client sent): someone on the workspace host, signed in
 * or not, or anyone on the public host, who is nobody, ever. Read once per request; each route then answers the one it was given.
 */
export type Asker =
  | {
      readonly audience: "workspace"
      readonly writer: Writer
      readonly groups: ReadonlyArray<string>
      readonly testFor: string | undefined
    }
  | { readonly audience: "public"; readonly address: string | undefined }

/** A browser opening a page: in its tab or window, or in a frame (the public host's bar says so itself, FRAMED_HEADER). */
export const navigates = (request: HttpServerRequest) =>
  request.method === "GET" &&
  (request.headers["sec-fetch-dest"] === "document" ||
    request.headers["sec-fetch-dest"] === "iframe" ||
    request.headers[FRAMED_HEADER] !== undefined)

export const opensPage = (type: string, request: HttpServerRequest) =>
  type.startsWith("text/html") && navigates(request)

/**
 * What a request for `path` gets: its own file; a folder asked for without its slash (/deals/black-friday), `moved` to the slash; or
 * for a page a browser opens at a route with no file of its own (/issue/ENG-12, no dot in its last part), the nearest index.html
 * above it, so an app that routes by its path opens at any of them. `base` is the <base> its relative links need from there: relative
 * too, so it's right under /_preview/<env>/ as well, and null where none is needed.
 */
export const servedAt = (
  path: string,
  has: (file: string) => boolean,
  navigating: boolean,
):
  | { readonly file: string; readonly base: string | null }
  | { readonly moved: string }
  | undefined => {
  const filename = path === "" || path.endsWith("/") ? `${path}index.html` : path

  // A browser sends a name with a space or an accent percent-encoded ("Leave%20request.pdf"), and macOS may spell an accent in two
  // code points: the file is found by the name it was deployed as. Only names in the manifest match, so decoding reaches no other file.
  const named = (name: string) => [name, decoded(name), decoded(name).normalize("NFC")].find(has)
  const own = named(filename)

  if (own !== undefined) return { file: own, base: null }

  const parts = path.split("/")
  const last = parts[parts.length - 1] ?? ""

  // A path with an empty part ("//evil.test/login") is no route: a browser would read it as another host.
  if (parts.slice(0, -1).includes("")) return undefined

  // A folder's page answers at its slash, for a crawler as for a browser, the way static hosts do, so its relative links resolve
  // inside it. The move is relative ("./" keeps a name with a colon a path), so it holds under /a/<app>/ and /_preview/<env>/ too.
  if (last !== "" && named(`${path}/index.html`) !== undefined) return { moved: `./${last}/` }

  if (!navigating || last.includes(".")) return undefined

  const depth = parts.length - 1

  for (let up = depth - 1; up >= 0; up -= 1) {
    const file = [...parts.slice(0, up), "index.html"].join("/")

    if (has(file)) return { file, base: "../".repeat(depth - up) }
  }

  return undefined
}

/** The answer for a folder asked for without its slash: a permanent move to it, keeping the query. */
export const movedTo = (moved: string, url: string) => {
  const query = url.indexOf("?")

  return HttpServerResponse.redirect(query === -1 ? moved : `${moved}${url.slice(query)}`, {
    status: 308,
    headers: { "cache-control": "no-cache" },
  })
}

/** How the app works inside (openbelt.json, skills/, functions/) is never the public host's to serve. */
export const publicHides = (file: string) =>
  file === "openbelt.json" || file.startsWith("skills/") || file.startsWith("functions/")

/** The person's theme the gateway says (THEME_HEADER) for a page it serves; "system" when it says none. */
export const themeOf = (request: HttpServerRequest): Theme =>
  Option.getOrElse(decodeTheme(request.headers[THEME_HEADER]), () => "system" as const)

/** Whether the person wants this app's pages to reload automatically on deploy (AUTO_UPDATE_HEADER); on when it says nothing. */
export const autoUpdateOf = (request: HttpServerRequest): boolean =>
  request.headers[AUTO_UPDATE_HEADER] !== "0"

/** Who opens a page, as usage.ts counts them: a person signed in, or anyone on the public host; nobody for a check_app test person. */
export const openerOf = (asker: Asker, request: HttpServerRequest): Opener | undefined => {
  if (asker.audience === "workspace")
    return asker.testFor !== undefined || asker.writer.author === ANONYMOUS.author
      ? undefined
      : { kind: "person", email: asker.writer.author, name: asker.writer.name }

  // Under the OpenBelt bar (frame.ts publicFrame) the gateway counted the visit as it served the bar, with where it came from: the
  // bar's own load of the page (FRAMED_QUERY, which the gateway says as FRAMED_HEADER) isn't counted again.
  if (request.headers[FRAMED_HEADER] !== undefined) return undefined

  const referrer = URL.parse(request.headers["referer"] ?? "")

  // Nor is the framed page loading again at its own address (its reload, the SDK's after a deploy): the frame's request then names
  // the bar, at this same address, as where it came from.
  if (
    request.headers["sec-fetch-dest"] === "iframe" &&
    referrer !== null &&
    referrer.host === request.headers["host"] &&
    referrer.pathname + referrer.search === request.url
  )
    return undefined

  return publicOpener(
    asker.address,
    request.headers["user-agent"] ?? "",
    request.headers["referer"],
    request.headers["host"] ?? "",
  )
}

/** A visitor on the public host, and where they came from: "direct", the host of the page that linked here, or nothing for a page of this app. */
export const publicOpener = (
  address: string | undefined,
  agent: string,
  referer: string | undefined,
  host: string,
): Opener => {
  const referrer = URL.parse(referer ?? "")

  return {
    kind: "public",
    address: address ?? "",
    agent,
    source: referrer === null ? "direct" : referrer.host === host ? undefined : referrer.hostname,
  }
}

export const askerOf = (headers: Readonly<Record<string, string | undefined>>): Asker =>
  audienceOf(headers[AUDIENCE_HEADER]) === "public"
    ? { audience: "public", address: headers[ADDRESS_HEADER] }
    : {
        audience: "workspace",
        writer: writerOf(headers["x-openbelt-viewer"], headers["x-openbelt-viewer-name"]),
        groups: (headers["x-openbelt-viewer-groups"] ?? "").split(",").filter(Boolean),
        testFor: headers["x-openbelt-viewer-for"],
      }

export const readerOf = (asker: Asker): Reader =>
  asker.audience === "public"
    ? { audience: "public" }
    : { audience: "workspace", me: meOf(asker.writer), groups: asker.groups }

export const previewOf = (path: string) => {
  const match = /^_preview\/([^/]+)(\/.*)?$/.exec(path)

  if (match === null) return undefined

  const env = decoded(match[1] ?? "")

  return env === "" ? undefined : { env, rest: match[2] }
}

export const DATA_ROUTE = /^_(db|ws|log|fn|http|aggregates|changes)(\/|$)/

export type Target =
  | { readonly kind: "live" }
  | { readonly kind: "env"; readonly env: string; readonly version: string }
  | { readonly kind: "outside"; readonly env: string }

export const SocketTag = Schema.Struct({
  dataset: DatasetName,
  /** Absent on a socket opened before the public host: those were all the workspace host's. */
  audience: Schema.optionalKey(Schema.Literals(["workspace", "public"])),
  viewer: Schema.NullOr(Schema.String),
  name: Schema.optionalKey(Schema.String),
  groups: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(Schema.NullOr(Schema.String)),
  via: Schema.optionalKey(Schema.String),
  watching: Schema.optionalKey(Schema.Array(Watching)),
  address: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export type SocketTag = typeof SocketTag.Type

/** Who reads an app's data from a page: someone on the workspace host (`me` null when nobody is signed in), or anyone on the public host. */
export type Reader =
  | {
      readonly audience: "workspace"
      readonly me: string | null
      readonly groups: ReadonlyArray<string>
    }
  | { readonly audience: "public" }

/** Whether openbelt.json "public" lets anyone read `collection` (a version this OpenBelt can't read lets nobody). */
export const publicReads = (stored: StoredConfig, collection: string) =>
  stored.kind === "read" &&
  stored.config.public !== undefined &&
  exposes(stored.config.public, collection, "read")

export const infoOf = (tag: SocketTag): SocketInfo => ({
  dataset: tag.dataset,
  env: tag.env ?? undefined,
  audience: tag.audience ?? "workspace",
  viewer:
    tag.audience === "public" || tag.viewer === null
      ? null
      : { email: tag.viewer, name: tag.name ?? tag.viewer, groups: tag.groups ?? [] },
  via: tag.via ?? "page",
  watching: tag.watching ?? [],
  address: tag.address ?? undefined,
})

/** collection_changes and GET /_changes: the longest wait, and a page's size. */
export const CHANGES_WAIT_MAX_S = 50

export const CHANGES_DEFAULT_LIMIT = 100

export const CHANGES_BYTES = 100_000

/**
 * A change as pages get it: a delete says which document and when, never its last content. The rules are checked against that
 * content first, but anyone they let read it could ask for the delete again with ?since=0, long after it was gone.
 */
export const toPage = (change: Change): Change =>
  change.op === "delete" ? { ...change, doc: { ...change.doc, data: null } } : change

/** Whose share of the public budget a refused request or watch used up, and the setting that sets it. */
export const overMessage = (over: PublicOver) =>
  over.whose === "address"
    ? `one address may make at most ${over.limit} of the ${PUBLIC_WRITES} writes, function calls and live query runs a minute this app takes from the public host (OPENBELT_PUBLIC_ADDRESS_SHARE, ${PUBLIC_ADDRESS_SHARE}%)`
    : `this app takes at most ${PUBLIC_WRITES} writes and function calls a minute from the public host (live query runs too; OPENBELT_PUBLIC_APP_WRITES_PER_MINUTE)`

export const noPublicFunction = (fn: string) =>
  `there's no function "${fn.slice(0, 60)}" on the public host: openbelt.json "public".functions doesn't list it`
