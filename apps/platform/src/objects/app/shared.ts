import * as Runtime from "@openbelt/runtime"
import type * as Effect from "effect/Effect"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import { forget, forgetJson, type Nonces } from "./capabilities-secrets.ts"
import { Observed, type Unread } from "@openbelt/model/contracts"
import type { Moved, openDataset, RunReads } from "./data.ts"
import type { Filtered } from "./data-codec.ts"
import type { Caller, Op } from "./functions.ts"
import {
  type AppConfig,
  contractOf,
  type Doc,
  type ErrorCode,
  FunctionName,
  type Json,
  type PublicBlock,
  type RunAuthority,
  TRIGGERS,
  WorkspaceId,
} from "@openbelt/model"
import { type Audience, publicFunction } from "../../lib/public.ts"
import type { RuleDoc, RuleOp } from "@openbelt/model/rules"
import type { SkillEntry, SkillSummary } from "../../lib/skills.ts"
import type { Tree } from "./trees.ts"
import type WorkspaceDO from "../workspace/index.ts"

export * from "./shared-http.ts"

export * from "./shared-later.ts"

/** An openbelt.json as written: a JSON object, its keys kept as they are when the panel changes only "public". */
export const decodeOpenbeltJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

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

const MINIFIED_SOURCE_EXT = /\.(?:html?|css|m?js)$/i

const VENDOR_OR_MIN_PATH =
  /\.min\.[^/]+$|(?:^|\/)(?:vendor|vendors|lib|libs|dist|node_modules|third[-_]?party)\//i

const BASE64_DATA_URI = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi

const MINIFIED_MIN_BYTES = 2000

const MINIFIED_AVG_LINE = 500

export const minifiedSourceIn = (path: string, text: string): ReadonlyArray<string> => {
  if (!MINIFIED_SOURCE_EXT.test(path) || VENDOR_OR_MIN_PATH.test(path)) return []

  const cleaned = text.replaceAll(BASE64_DATA_URI, "").trim()

  if (cleaned.length <= MINIFIED_MIN_BYTES) return []

  const lines = cleaned.split("\n").length

  if (cleaned.length / lines <= MINIFIED_AVG_LINE) return []

  return [
    `${path} looks minified (${lines} ${lines === 1 ? "line" : "lines"}, ${text.length} bytes), which makes future deploy_app edits brittle: format HTML, CSS and JS across multiple lines`,
  ]
}

/** What an app tells others of its own skills (the directory, search). */
export const skillSummaries = (entries: ReadonlyArray<SkillEntry>): Array<SkillSummary> =>
  entries.map((e) => ({ name: e.frontmatter.name, about: e.frontmatter.description }))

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

export type Dataset = Effect.Success<ReturnType<typeof openDataset>>

export type Announced = Effect.Effect<void, never, Runtime.HoldingTurn>

/** How many of a collection's newest documents app_info looks through for one its caller may read, as its sample. */
export const SAMPLE_SCAN = 20

export const forgotten = (op: Op, nonces: Nonces): Op => {
  const text = (t: string) => forget(t, nonces)
  const json = (j: Json) => forgetJson(j, nonces)

  switch (op.op) {
    case "list": {
      let out = { ...op, collection: text(op.collection) }

      if (op.where !== undefined) {
        out = {
          ...out,
          where: Object.fromEntries(Object.entries(op.where).map(([k, v]) => [text(k), json(v)])),
        }
      }

      if (op.search !== undefined) out = { ...out, search: text(op.search) }

      return out
    }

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

    case "laterCancel":
      return { ...op, key: text(op.key) }

    case "laterList": {
      let out = { ...op }

      if (op.prefix !== undefined) out = { ...out, prefix: text(op.prefix) }

      if (op.fn !== undefined) out = { ...out, fn: text(op.fn) }

      return out
    }

    case "cacheCheck":
      return { ...op, key: text(op.key) }

    case "cachePut":
      return { ...op, value: json(op.value) }

    case "cacheInvalidate":
      return { ...op, key: text(op.key) }

    case "call": {
      const out = { ...op, fn: text(op.fn) }

      return op.input === undefined ? out : { ...out, input: json(op.input) }
    }

    case "hmac":
      return { ...op, secret: text(op.secret) }

    case "pluginCapability":
      return { ...op, input: json(op.input) }

    case "internalCapability": {
      const cleaned = Object.fromEntries(
        Object.entries(op.payload).map(([k, v]) => [
          k,
          k === "op" ? op.opName : v === undefined ? undefined : json(v),
        ]),
      )

      return { ...op, payload: { ...cleaned, op: op.opName } }
    }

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
  laterCancel: "cancel a later run (ctx.later.cancel)",
  laterList: "list later runs (ctx.later.list)",
  cacheCheck: "use the cache (ctx.cache)",
  cachePut: "use the cache (ctx.cache)",
  cacheAbort: "use the cache (ctx.cache)",
  cacheInvalidate: "invalidate the cache (ctx.cache.invalidate)",
  call: "call another function (ctx.call)",
  fetch: "fetch",
  fileUrl: "make a file url (ctx.files.url): its expiry changes with the clock",
  fileFromUrl: "save a file from a URL (ctx.files.fromUrl)",
  webhookUrl: "make a webhook callback url (ctx.webhooks.url): its expiry changes with the clock",
  pluginCapability: "call a plugin capability",
}

/**
 * Ops blocked when a function is invoked as a model tool inside an owner-authorized schedule's
 * ctx.ai.run: only app-local db reads and writes are allowed (no network, connections, email,
 * notify, later, cache, nested calls, or nested AI).
 */
export const AI_DB_ONLY_MAY_NOT: Partial<Record<Op["op"], string>> = {
  later: "book a later run (ctx.later)",
  laterCancel: "cancel a later run (ctx.later.cancel)",
  laterList: "list later runs (ctx.later.list)",
  cacheCheck: "use the cache (ctx.cache)",
  cachePut: "use the cache (ctx.cache)",
  cacheAbort: "use the cache (ctx.cache)",
  cacheInvalidate: "invalidate the cache (ctx.cache.invalidate)",
  call: "call another function (ctx.call)",
  fetch: "fetch",
  fileUrl: "make a file url (ctx.files.url)",
  fileFromUrl: "save a file from a URL (ctx.files.fromUrl)",
  webhookUrl: "make a webhook callback url (ctx.webhooks.url)",
  pluginCapability: "call a plugin capability",
}

/** What a run in a read-only check_app may not do: write, book or change anything outside. Reads, GETs and ctx.call (read-only too) run. */
export const readonlyRefusal = (op: Op): string | undefined =>
  op.op === "add" || op.op === "set" || op.op === "update" || op.op === "delete"
    ? `${op.op} documents`
    : op.op === "later"
      ? "book a later run (ctx.later)"
      : op.op === "laterCancel"
        ? "cancel a later run (ctx.later.cancel)"
        : op.op === "cacheInvalidate"
          ? "invalidate the cache (ctx.cache.invalidate)"
          : op.op === "fileFromUrl"
            ? "save a file from a URL (ctx.files.fromUrl)"
            : op.op === "pluginCapability"
              ? `call plugin capability (ctx.${op.capability})`
              : op.op === "fetch" && !["GET", "HEAD"].includes(op.method.toUpperCase())
                ? `send a ${op.method.toUpperCase()} (only GET and HEAD go out)`
                : undefined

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

export type Unseen = {
  readonly by: string
  readonly docs: ReadonlySet<string>
  readonly collections: ReadonlySet<string>
}

export const NONE_UNSEEN: Unseen = { by: "", docs: new Set(), collections: new Set() }

export const NO_READS: RunReads = { docs: [], collections: [], filtered: [], everything: null }

export type ByHand = "schedule" | "webhook" | "data" | "later"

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

export type HttpRunSpec = {
  readonly env: string | undefined
  readonly fn: string
  readonly subpath: string
  readonly url: string
  readonly origin: string
  readonly method: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly bodyBase64: string | null
  readonly audience: Audience
  readonly originAuthority?: RunAuthority | undefined
  readonly caller: Caller | null
  readonly trace: string
  readonly readonly?: boolean | undefined
}

export type HttpOutcome =
  | {
      readonly ok: true
      readonly response: HttpServerResponse.HttpServerResponse
      readonly status: number
      readonly contentType: string
      readonly bytes: number
      readonly run: string
    }
  | {
      readonly ok: false
      readonly status: number
      readonly code: ErrorCode
      readonly error: string
      readonly run: string | null
      readonly retryAfter?: number | undefined
      readonly allow?: string | undefined
      readonly url?: string | undefined
      readonly tool?: string | undefined
    }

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
  readonly parentTrace?: string | null | undefined
  readonly chain?: ReadonlyArray<string> | undefined
  readonly depth?: number | undefined
  readonly tree?: Tree | undefined
  readonly unseen?: Unseen | undefined
  readonly turn?: boolean | undefined
  readonly committed?: (() => void) | undefined
  readonly readonly?: boolean | undefined
  readonly aiDbOnly?: boolean | undefined
  readonly expect?: "query" | undefined
  readonly laterBooking?: string | undefined
  readonly forceRefreshKey?: string | undefined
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
  readonly filtered: ReadonlyArray<Filtered>
  readonly everything: boolean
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

  if (contractOf(config, fn)?.http !== undefined)
    return `"${fn}" is an HTTP route (openbelt.json "functions": {"${fn}": {..., "http": true}}), reached at /_http/${fn} with a Web Request, so it can't be called with db.fn or call_function: fetch /_http/${fn} instead`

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

export type Delivered = {
  readonly status: number
  readonly body: Json
  readonly run: string | null
  readonly replayed: boolean
}

export type WakeReason = "change" | "cancelled" | "revoked"

export type ChangeWaiter = {
  readonly id: string | undefined
  readonly dataset: string
  readonly collection: string
  readonly viewer: string | null
  readonly audience: Audience
  readonly via: string
  readonly wake: (reason: WakeReason) => void
}
