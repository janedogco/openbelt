import * as Runtime from "../runtime/index.ts"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { forget, forgetJson, type Nonces } from "../capabilities.ts"
import { Observed, type Unread } from "../contracts.ts"
import { DEFAULT_LIMIT, MAX_LIMIT, type Moved, type openDataset, type RunReads } from "../data.ts"
import { type Caller, type Op } from "../functions.ts"
import { type SocketInfo, Watching } from "../live.ts"
import {
  ANONYMOUS,
  type AppConfig,
  AUTO_UPDATE_HEADER,
  type BatchWrite,
  BrowserReport,
  type Change,
  contractOf,
  type Conflict,
  DatasetName,
  type Denied,
  type Doc,
  type ErrorCode,
  FunctionName,
  type Json,
  type LogLine,
  type Missing,
  type PublicBlock,
  type PublicOp,
  Refused,
  RunAuthority,
  Theme,
  THEME_HEADER,
  TRIGGERS,
  WorkspaceId,
  type Writer,
} from "../model.ts"
import {
  ADDRESS_HEADER,
  type Audience,
  AUDIENCE_HEADER,
  audienceOf,
  exposes,
  FRAMED_HEADER,
  publicFunction,
} from "../public.ts"
import { PUBLIC_ADDRESS_SHARE, PUBLIC_WRITES, type PublicOver } from "../rate.ts"
import type { RuleDoc, RuleOp } from "../rules.ts"
import type { SkillEntry, SkillSummary } from "../skills.ts"
import type { Tree } from "../trees.ts"
import type { Opener } from "../usage.ts"
import type { StoredConfig } from "../versions.ts"
import type WorkspaceDO from "../workspace.ts"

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

const decodeTheme = Schema.decodeUnknownOption(Theme)

/** An openbelt.json as written: a JSON object, its keys kept as they are when the panel changes only "public". */
export const decodeOpenbeltJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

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

const CLASSIC_SDK =
  /<script\b(?![^>]*\btype\s*=\s*["']?module)[^>]*\bsrc\s*=\s*["']\/sdk\.js["'][^>]*>/i

const GLOBAL_SDK = /(?<![\w$.])openbelt\.(?:db|tools|env|appUrl)\b/

const SDK_BOUND = /import\s*\*\s*as\s+openbelt\b|\bopenbelt\s*=\s*(?:await\s+)?import\s*\(/

export const sdkMisuseIn = (path: string, text: string): ReadonlyArray<string> => [
  ...(/\.html?$/.test(path) && CLASSIC_SDK.test(text)
    ? [
        `${path} loads /sdk.js as a classic script, so nothing in it runs: /sdk.js is a module. Import it in a module script: <script type="module">import { db } from "/sdk.js"</script> (docs({ page: "sdk" }))`,
      ]
    : []),
  ...(GLOBAL_SDK.test(text) && !SDK_BOUND.test(text)
    ? [
        `${path} calls openbelt.db (or openbelt.tools, openbelt.env), but /sdk.js defines no global openbelt: import what it uses, import { db } from "/sdk.js", in a module script (docs({ page: "sdk" }))`,
      ]
    : []),
]

const TYPES = new Map([
  ["html", "text/html; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["mjs", "text/javascript; charset=utf-8"],
  ["json", "application/json"],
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

/** What an app tells others of its own skills (the directory, search). */
export const skillSummaries = (entries: ReadonlyArray<SkillEntry>): Array<SkillSummary> =>
  entries.map((e) => ({ name: e.frontmatter.name, about: e.frontmatter.description }))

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

export const LIST_USAGE = `a list takes limit (1-${MAX_LIMIT}, default ${DEFAULT_LIMIT}) and cursor (from the previous page)`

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
            { error: e.message, code: "denied", rule: e.rule, hint: e.hint, trace },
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
  const body = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(text)

  if (Option.isNone(body)) {
    return yield* new Refused({ message: `the body must be JSON: ${what}` })
  }

  return body.value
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

const SAMPLE_CHARS = 1500

export const sampleOf = (data: Json): Json => {
  const text = JSON.stringify(data)

  return text.length <= SAMPLE_CHARS
    ? data
    : `${text.slice(0, SAMPLE_CHARS)}... (cut short; collection_list shows it whole)`
}

export const SEED_CAP = 5000

/** How many of a collection's documents a remix's count reads at a time, where its rules judge each one. */
export const REMIX_PAGE = 200

/** The largest file making an app public looks through for a key written into it. */
export const SCAN_FILE = 1_000_000

/** The collections the workspace's directory was last told of: a write to another one sends the entry again. */
export const LISTED_COLLECTIONS = "directory:collections"

/** The app's own skill as first written for the live version: what it says can't change between a manifest and a read. */
export const APP_SKILL = "skill:app"

export const joinHint = (app: string, env: string) =>
  `deploy it into "${env}" as it is: deploy_app({ app: "${app}", preview: "${env}", keep_others: true }). Then both apps use "${env}"'s data, and promote_app({ apps: [...], env: "${env}" }) takes them live together.`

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
 * The file a request for `path` gets: its own; or for a page a browser opens at a route with no file of its own (/issue/ENG-12, no dot
 * in its last part), the nearest index.html above it, so an app that routes by its path opens at any of them. `base` is the <base> its
 * relative links need from there: relative too, so it's right under /_preview/<env>/ as well, and null where none is needed.
 */
export const servedAt = (path: string, has: (file: string) => boolean, navigating: boolean) => {
  const filename = path === "" || path.endsWith("/") ? `${path}index.html` : path

  // A browser sends a name with a space or an accent percent-encoded ("Leave%20request.pdf"), and macOS may spell an accent in two
  // code points: the file is found by the name it was deployed as. Only names in the manifest match, so decoding reaches no other file.
  const named = [filename, decoded(filename), decoded(filename).normalize("NFC")].find(has)

  if (named !== undefined) return { file: named, base: null }

  const parts = path.split("/")

  // A path with an empty part ("//evil.test/login") is no route: a browser would read it as another host.
  if (
    !navigating ||
    (parts[parts.length - 1] ?? "").includes(".") ||
    parts.slice(0, -1).includes("")
  )
    return undefined

  const depth = parts.length - 1

  for (let up = depth; up >= 0; up -= 1) {
    const file = [...parts.slice(0, up), "index.html"].join("/")

    if (has(file)) return { file, base: up === depth ? null : "../".repeat(depth - up) }
  }

  return undefined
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
    : { audience: "workspace", me: meOf(asker.writer) }

export const previewOf = (path: string) => {
  const match = /^_preview\/([^/]+)(\/.*)?$/.exec(path)

  if (match === null) return undefined

  const env = decoded(match[1] ?? "")

  return env === "" ? undefined : { env, rest: match[2] }
}

export const DATA_ROUTE = /^_(db|ws|log|fn|aggregates|changes)(\/|$)/

export type Target =
  | { readonly kind: "live" }
  | { readonly kind: "env"; readonly env: string; readonly version: string }
  | { readonly kind: "outside"; readonly env: string }

export type Dataset = Effect.Success<ReturnType<typeof openDataset>>

export type Announced = Effect.Effect<void, never, Runtime.HoldingTurn>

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
  | { readonly audience: "workspace"; readonly me: string | null }
  | { readonly audience: "public" }

/** How many of a collection's newest documents app_info looks through for one its caller may read, as its sample. */
export const SAMPLE_SCAN = 20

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

export const forgotten = (op: Op, nonces: Nonces): Op => {
  const text = (t: string) => forget(t, nonces)
  const json = (j: Json) => forgetJson(j, nonces)

  switch (op.op) {
    case "add":
      return { ...op, collection: text(op.collection), data: json(op.data) }

    case "set":
    case "update":
      return {
        ...op,
        collection: text(op.collection),
        id: text(op.id),
        data: json(op.data),
      }

    case "delete":
      return { ...op, collection: text(op.collection), id: text(op.id) }

    case "later": {
      const { input, key, at } = op
      let out = { ...op, fn: text(op.fn) }

      if (input !== undefined) out = { ...out, input: json(input) }

      if (key !== undefined) out = { ...out, key: text(key) }

      if (Predicate.isString(at)) out = { ...out, at: text(at) }

      if (Predicate.isString(op.in)) out = { ...out, in: text(op.in) }

      return out
    }

    case "call": {
      const out = { ...op, fn: text(op.fn) }

      return op.input === undefined ? out : { ...out, input: json(op.input) }
    }

    case "tool":
      return {
        ...op,
        connection: text(op.connection),
        tool: text(op.tool),
        input: json(op.input),
      }

    case "hmac":
      return { ...op, secret: text(op.secret) }

    default:
      return op
  }
}

export const queryRefusal = (fn: string, tried: string) =>
  `"${fn}" is a query, and a query only reads this app's data: it can't ${tried}. Drop "kind": "query" from its openbelt.json entry to make it a function (which reads and writes, all or nothing), and keep the query for what pages watch`

export const QUERY_MAY_NOT: Partial<Record<Op["op"], string>> = {
  add: "add documents",
  set: "set documents",
  update: "update documents",
  delete: "delete documents",
  later: "book a later run (ctx.later)",
  call: "call another function (ctx.call)",
  fetch: "fetch",
  tool: "call a connection (ctx.connections)",
  notify: "send a notification (ctx.notify)",
  fileUrl: "make a file url (ctx.files.url): its expiry changes with the clock",
  ai: "call AI (ctx.ai.run)",
  aiStatus: "check AI status (ctx.ai.status)",
}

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

/** What a run in a read-only check_app may not do: write, book or change anything outside. Reads, GETs and ctx.call (read-only too) run. */
export const readonlyRefusal = (op: Op): string | undefined =>
  op.op === "add" || op.op === "set" || op.op === "update" || op.op === "delete"
    ? `${op.op} documents`
    : op.op === "later"
      ? "book a later run (ctx.later)"
      : op.op === "notify"
        ? "send a notification (ctx.notify)"
        : op.op === "fetch" && !["GET", "HEAD"].includes(op.method.toUpperCase())
          ? `send a ${op.method.toUpperCase()} (only GET and HEAD go out)`
          : undefined

/** Why ctx.notify(to, { title, body, path }) can't send, or undefined. */
export const noticeProblem = (op: Extract<Op, { op: "notify" }>) => {
  if (op.to.length === 0 || op.to.length > 50)
    return "send to 1 to 50 of the workspace's people, by email: notify(email or [emails], { title, body, path })"

  if (op.title.trim() === "" || op.title.length > 120)
    return "a title (1-120 characters) is required: notify(email, { title, body, path })"

  if (op.body.length > 500) return "body is the line under the title, up to 500 characters"

  if (!op.path.startsWith("/") || op.path.length > 500)
    return 'path is the page of this app a tap opens, starting with "/" (like "/orders/42")'

  return undefined
}

export const CHECKED_VIA = (via: string) => via !== "webhook" && via !== "data"

export const MAX_CALL_DEPTH = 4

export type Asked = {
  readonly env: string | undefined
  readonly collection: string
  readonly op: RuleOp
  readonly id: string
  readonly doc: Doc | null
  readonly newDoc: RuleDoc | null
}

export const TRIGGER_WRITERS: ReadonlySet<string> = new Set(TRIGGERS)

export const MAX_ATTEMPTS = 6

/** The longest a first attempt waits for a re-run, and a re-run for the first attempts in flight: past it, each goes on. */
const RERUN_WAIT_MS = 2000

/** Waits for a latch of the re-runs' gate, off its event's turn, RERUN_WAIT_MS at most. */
const gateWait = (latch: Deferred.Deferred<void>) =>
  Runtime.idle(Deferred.await(latch).pipe(Runtime.holdingTimeout(Duration.millis(RERUN_WAIT_MS))))

/** A first attempt's place among those a re-run waits for: not while it waits on its own ctx.calls (`away` of them). */
export type Seat = { away: number; left: boolean }

/**
 * What lets a re-run commit. A run that read what another run changed runs again (execute), one re-run at a time, and
 * lost again to any first attempt that committed meanwhile: under steady calls on one document, one run in 150 used up
 * MAX_ATTEMPTS and failed. So first attempts make way for a re-run. `first` seats an attempt, after the re-run going;
 * `alone` holds new attempts back, waits for the seated ones, then runs the re-run; `away` unseats an attempt while it
 * waits on a ctx.call, whose own re-run would otherwise wait for it. Every wait gives up its event's turn and ends by
 * itself after RERUN_WAIT_MS: a slow run delays the others that long at most, and what goes on anyway can only cost
 * the re-run another attempt.
 */
export const rerunGate = () => {
  let seated = 0
  let held: Deferred.Deferred<void> | undefined
  let emptied: Deferred.Deferred<void> | undefined

  const unseat = () => {
    seated -= 1

    if (seated === 0 && emptied !== undefined) Deferred.doneUnsafe(emptied, Exit.void)
  }

  return {
    first: <A, E, R>(attempt: (seat: Seat) => Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.gen(function* () {
          if (held !== undefined) yield* gateWait(held)

          const seat: Seat = { away: 0, left: false }

          seated += 1

          return seat
        }),
        attempt,
        (seat) =>
          Effect.sync(() => {
            seat.left = true

            if (seat.away === 0) unseat()
          }),
      ),
    away: <A, E, R>(seat: Seat, call: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          seat.away += 1

          if (seat.away === 1 && !seat.left) unseat()
        }),
        () => call,
        () =>
          Effect.sync(() => {
            seat.away -= 1

            if (seat.away === 0 && !seat.left) seated += 1
          }),
      ),
    alone: <A, E, R>(rerun: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.gen(function* () {
          const mine = Deferred.makeUnsafe<void>()

          held = mine

          if (seated > 0) {
            const empty = Deferred.makeUnsafe<void>()

            emptied = empty
            yield* gateWait(empty)

            if (emptied === empty) emptied = undefined
          }

          return mine
        }),
        () => rerun,
        (mine) =>
          Effect.sync(() => {
            if (held === mine) held = undefined

            Deferred.doneUnsafe(mine, Exit.void)
          }),
      ),
  }
}

export type RerunGate = ReturnType<typeof rerunGate>

export const MAX_CHAIN = 4

export const MAX_LATERS = 1000

const LATER_DAYS = 30

const LATER_SOONEST_MS = 1000

export type Unseen = {
  readonly by: string
  readonly docs: ReadonlySet<string>
  readonly collections: ReadonlySet<string>
}

export const NONE_UNSEEN: Unseen = { by: "", docs: new Set(), collections: new Set() }

export const NO_READS: RunReads = { docs: [], collections: [], everything: null }

export type ByHand = "schedule" | "webhook" | "data" | "later"

export type Later = {
  readonly fn: string
  readonly input: Json
  readonly at: number
  readonly key: string
  readonly booking: string
}

type LogEntry = {
  readonly level: "info" | "warn" | "error"
  readonly text: string
}

export type Outcome =
  | {
      readonly ok: true
      readonly result: Json
      readonly logs: ReadonlyArray<LogEntry>
      readonly calls: number
      readonly ms: number
      readonly version: string
      readonly run: string
      readonly attempts: number
      readonly reads: number
      readonly writes: number
      readonly replayed: boolean
      readonly replayOf: string | null
      readonly effects: ReadonlyArray<string>
      readonly read?: LiveReads | undefined
      readonly clock: boolean
      readonly checked: RunReads
      readonly committed: boolean
      readonly moves: ReadonlyArray<Moved>
      /** An agent's call only: keys its input had that the function never read. */
      readonly unread?: Unread | undefined
    }
  | {
      readonly ok: false
      readonly kind: string
      readonly error: string
      readonly code?: string | undefined
      readonly url?: string | undefined
      readonly tool?: string | undefined
      readonly logs: ReadonlyArray<LogEntry>
      readonly calls: number
      readonly ms: number
      readonly version: string
      readonly run: string
      readonly attempts: number
      readonly reads: number
      readonly replayed: false
      readonly effects?: ReadonlyArray<string> | undefined
      readonly checked: RunReads
      readonly moves: ReadonlyArray<Moved>
    }

/** Why a run anyone started on the public host can't use a secret or connection: what its public function lists, or a write's nothing. */
export const notListed = (fn: string | null, what: "secrets" | "uses", item: string) =>
  fn === null
    ? "this run follows a write anyone made on the public host, and those runs get no secrets or connections"
    : `this run follows a call anyone made to ${fn} on the public host, and openbelt.json "public".functions.${fn}.${what} doesn't list ${item}`

/** Whose share of the public budget a refused request or watch used up, and the setting that sets it. */
export const overMessage = (over: PublicOver) =>
  over.whose === "address"
    ? `one address may make at most ${over.limit} of the ${PUBLIC_WRITES} writes, function calls and live query runs a minute this app takes from the public host (OPENBELT_PUBLIC_ADDRESS_SHARE, ${PUBLIC_ADDRESS_SHARE}%)`
    : `this app takes at most ${PUBLIC_WRITES} writes and function calls a minute from the public host (live query runs too; OPENBELT_PUBLIC_APP_WRITES_PER_MINUTE)`

export const noPublicFunction = (fn: string) =>
  `there's no function "${fn.slice(0, 60)}" on the public host: openbelt.json "public".functions doesn't list it`

export type RunSpec = {
  readonly env: string | undefined
  readonly fn: string
  readonly input: Json
  readonly caller: Caller | null
  readonly via: string
  readonly trace: string
  readonly key?: string | undefined
  readonly keyedOn?: Uint8Array<ArrayBuffer> | undefined
  readonly manual?: string | undefined
  readonly origin?: RunAuthority | undefined
  readonly schedule?: { scheduledFor: string; lastOkAt: string | null; manual: boolean } | undefined
  readonly enqueuedBy?: string | null | undefined
  readonly chain?: ReadonlyArray<string> | undefined
  readonly depth?: number | undefined
  readonly tree?: Tree | undefined
  readonly unseen?: Unseen | undefined
  readonly turn?: boolean | undefined
  readonly committed?: (() => void) | undefined
  readonly readonly?: boolean | undefined
  readonly expect?: "query" | undefined
}

/** The workspace's WorkspaceDO as RPC sees it: AppDO reaches it by name, not as an imported class (WorkspaceDO imports AppDO). */
type WorkspaceMethods =
  typeof WorkspaceDO extends Effect.Effect<Runtime.Namespace<infer Methods, WorkspaceId>>
    ? Methods
    : never

type WorkspaceStub = Runtime.Stub<WorkspaceMethods>

export type CardText = {
  readonly workspace: string
  readonly origin: string
  readonly config: AppConfig
  readonly description: string
}

/** How often an app tells the workspace the same person opened it again (Jump back in shows minutes, not seconds). */
export const OPEN_SENT_MS = 60_000

export const workspaceStub = (workspace: WorkspaceId) =>
  Runtime.namespaceOf<WorkspaceMethods, WorkspaceId>("WorkspaceDO").getByName(workspace)

export type ToolCalled = Effect.Success<ReturnType<WorkspaceStub["functionTool"]>>

export type LiveReads = {
  readonly docs: ReadonlyArray<{ readonly collection: string; readonly id: string }>
  readonly collections: ReadonlyArray<string>
  readonly everything: boolean
}

const Job = Schema.Struct({
  kind: Schema.Literals(["data", "later"]),
  fn: Schema.String,
  input: Schema.Json,
  key: Schema.String,
  enqueuedBy: Schema.NullOr(Schema.String),
  chain: Schema.Array(Schema.String),
  env: Schema.optionalKey(Schema.NullOr(Schema.String)),
  booking: Schema.optionalKey(Schema.String),
  origin: Schema.optionalKey(RunAuthority),
  tree: Schema.optionalKey(Schema.NullOr(Schema.String)),
  heldSince: Schema.optionalKey(Schema.Number),
})

export const laterEnv = (env: string | undefined) => env ?? ""

export const laterBooking = (env: string | undefined, key: string) =>
  env === undefined ? key : `preview ${env}: ${key}`

export const decodeJob = Schema.decodeUnknownOption(Job)

/** A pending job's payload as it is stored (JSON text). */
export const decodeJobText = Schema.decodeUnknownOption(Schema.fromJsonString(Job))

export const decodeDataInput = Schema.decodeUnknownOption(
  Schema.Struct({
    collection: Schema.String,
    id: Schema.String,
    op: Schema.optionalKey(Schema.Literals(["add", "update", "delete"])),
    doc: Schema.optionalKey(Schema.Json),
    before: Schema.optionalKey(Schema.Json),
  }),
)

export const matches = (on: string, op: Change["op"], collection: string) => {
  const [want = "", name = ""] = on.split(":", 2)

  if (name !== collection) return false

  return want === "write" || want === op || (want === "set" && op !== "delete")
}

const UNITS = new Map([
  ["s", 1000],
  ["m", 60_000],
  ["h", 3600_000],
  ["d", 86_400_000],
])

export const inMs = (wait: string | number) => {
  if (Predicate.isNumber(wait)) return wait

  const [, count = "", unit = ""] = /^(\d+)\s*(s|m|h|d)$/.exec(wait.trim()) ?? []
  const ms = UNITS.get(unit)

  return ms === undefined ? undefined : Number(count) * ms
}

export const laterAt = (op: { readonly at?: string | number; readonly in?: string | number }) => {
  const now = Date.now()
  const wait = op.in === undefined ? 0 : inMs(op.in)

  const at =
    op.at === undefined ? now + (wait ?? 0) : Predicate.isNumber(op.at) ? op.at : Date.parse(op.at)

  if (Number.isNaN(at))
    return Result.fail(
      `ctx.later's at is a Date, an ISO time or ms since 1970; "${String(op.at).slice(0, 40)}" isn't one`,
    )

  if (op.at === undefined && wait === undefined)
    return Result.fail(
      `ctx.later's in is ms, or a string like "30s", "10m", "2h", "1d"; "${String(op.in).slice(0, 40)}" isn't one`,
    )

  if (Predicate.isNumber(op.in) && op.in > 0 && op.in < LATER_SOONEST_MS)
    return Result.fail(
      `ctx.later's in is ms, and a later runs at the soonest ${LATER_SOONEST_MS / 1000}s after it's booked: ${op.in} is ${op.in}ms. Write "${op.in}s" for seconds, or ${LATER_SOONEST_MS} or more`,
    )

  if (at > now + LATER_DAYS * 86_400_000)
    return Result.fail(`ctx.later books at most ${LATER_DAYS} days ahead`)

  return Result.succeed(Math.max(at, now + LATER_SOONEST_MS))
}

const Seen = Schema.Struct({
  input: Schema.optional(Observed),
  output: Schema.optional(Observed),
  /** Its input was learned from the keys runs read: one learned before, from every key callers sent, typos too, is learned again. */
  fromReads: Schema.optional(Schema.Boolean),
})

export type Seen = typeof Seen.Type

export const decodeSeen = Schema.decodeUnknownOption(Seen)

export const decodeWorkspaceId = Schema.decodeUnknownOption(WorkspaceId)

export const NOTHING_SEEN: Seen = { input: undefined, output: undefined, fromReads: true }

export const schemaJson = Schema.decodeUnknownSync(Schema.NullOr(Schema.Json))

export const onsOf = (on: string | ReadonlyArray<string>) => (Predicate.isString(on) ? [on] : on)

export const docKey = (collection: string, id: string) => `${collection}\u0000${id}`

const keyDataset = (env: string | undefined) => (env === undefined ? "live" : `env:${env}`)

export const keyScope = (
  fn: string,
  env: string | undefined,
  caller: Caller | null,
  via: string,
  manual: string | undefined,
) => {
  const whose =
    caller !== null
      ? `person:${caller.email}`
      : manual !== undefined
        ? `by-hand:${via}:${manual}`
        : TRIGGER_WRITERS.has(via)
          ? `trigger:${via}`
          : undefined

  return whose === undefined ? undefined : `${fn}@${keyDataset(env)}#${whose}`
}

export const notCallable = (config: AppConfig, app: string, fn: string) => {
  if (Object.hasOwn(config.webhooks ?? {}, fn))
    return `"${fn}" runs on its webhook's deliveries (openbelt.json "webhooks"), each checked for its signature first, so it can't be called directly: that would skip the check. To test it, webhook_test({ app: "${app}", function: "${fn}", body }) sends a signed delivery, or call_function({ app: "${app}", function: "${fn}", as: "webhook", input: <the body> }) runs it as one would`

  const trigger = Object.hasOwn(config.triggers ?? {}, fn) ? config.triggers?.[fn] : undefined

  if (trigger !== undefined)
    return `"${fn}" runs on ${onsOf(trigger.on).join(", ")} (openbelt.json "triggers"), with the change as its input, so it can't be called directly with made-up input. To test it, write the document, or call_function({ app: "${app}", function: "${fn}", as: "data", input: { collection, id } }) runs it on a document as it is now`

  if (contractOf(config, fn)?.internal === true)
    return `"${fn}" is internal (openbelt.json "functions": {"${fn}": {..., "internal": true}}): only ${app}'s own code runs it (ctx.call, ctx.later, its schedules and triggers), not a page, another app or an agent. Call the function of ${app} that calls it; to test it alone, call_function({ app: "${app}", function: "${fn}", as: "later", input }) runs it as ctx.later would (caller null). If pages should call it, drop "internal"`

  return undefined
}

export const aiCallableTools = (config: AppConfig, app: string) =>
  Object.keys(config.functions ?? {}).flatMap((fn) => {
    const contract = contractOf(config, fn)

    if (contract === undefined || notCallable(config, app, fn) !== undefined) return []

    return [
      {
        name: fn,
        description: contract.about,
        inputSchema: contract.input ?? { type: "object" as const },
        readOnly: contract.kind === "query",
      },
    ]
  })

/**
 * The functions a page may call, as WebMCP tools (GET /_webmcp, registered by /sdk.js): not internal, webhook or trigger functions;
 * on the public host only those its "public" block lists (`published`; null off it); outside the page's preview, only queries.
 */
export const webmcpTools = (
  config: AppConfig,
  app: string,
  published: PublicBlock | null,
  outside: boolean,
) =>
  Object.keys(config.functions ?? {}).flatMap((fn) => {
    const contract = contractOf(config, fn)

    if (contract === undefined || notCallable(config, app, fn) !== undefined) return []

    if (published !== null && publicFunction(published, fn) === undefined) return []

    if (outside && contract.kind !== "query") return []

    return [
      {
        name: fn,
        description: contract.about,
        inputSchema: schemaJson(contract.input ?? null) ?? { type: "object" },
        readOnly: contract.kind === "query",
      },
    ]
  })

export const lists = (config: AppConfig, fn: string) => Object.hasOwn(config.functions ?? {}, fn)

export const isFunctionName = Schema.is(FunctionName)

export const meOf = (by: Writer) => (by.author === ANONYMOUS.author ? null : by.author)

export type Delivered = {
  readonly status: number
  readonly body: Json
  readonly run: string | null
  readonly replayed: boolean
}

export type ChangeWaiter = {
  readonly id: string | undefined
  readonly dataset: string
  readonly collection: string
  readonly viewer: string | null
  readonly audience: Audience
  readonly via: string
  readonly revoke: () => void
  readonly wake: () => void
}
