// Public provider, transport, catalog, CDN, OIDC, and front-door contracts shared by
// OpenBelt's built-in plugins and external @openbelt/plugin authors.
import {
  isValidAiProviderSlug,
  type AiPickerProviderId,
  type AppFile,
  type BatchWrite,
  type Json,
  type Refused,
  type Writer,
} from "@openbelt/model"
import type { AppCategory } from "@openbelt/model/categories"
import type * as Effect from "effect/Effect"
import type * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import type * as Redacted from "effect/Redacted"
import type * as Schema from "effect/Schema"

// ---------------------------------------------------------------------------
// Mail
// ---------------------------------------------------------------------------

export type CloudflareMailer = {
  readonly kind: "cloudflare"
  readonly token: Redacted.Redacted
  readonly account: string
  readonly from: string
  readonly api: string
}

export type Mailer = { readonly kind: "log" } | CloudflareMailer

export type MailOutcome =
  | { readonly kind: "sent" }
  | { readonly kind: "logged" }
  | { readonly kind: "failed"; readonly why: string }

export type MailMessage = {
  readonly to: ReadonlyArray<string>
  readonly subject: string
  readonly text: string
  readonly html?: string | undefined
  readonly fromName?: string | undefined
  readonly replyTo?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
}

export type MailSent = {
  readonly sent: boolean
  readonly logged: boolean
  readonly messageId: string | null
  readonly delivered: ReadonlyArray<string>
  readonly queued: ReadonlyArray<string>
  readonly bounced: ReadonlyArray<string>
  readonly error?: string | undefined
}

export type MailCodeInput = {
  readonly email: string
  readonly where: string
  readonly code: string
  readonly subject: string
  readonly text: string
  readonly html: string
}

export type MailTransportPlugin = {
  readonly id: string
  readonly priority: number
  readonly sendCode: (
    mailer: Mailer,
    input: MailCodeInput,
  ) => Effect.Effect<MailOutcome | undefined>
  readonly sendMail: (mailer: Mailer, message: MailMessage) => Effect.Effect<MailSent | undefined>
}

// ---------------------------------------------------------------------------
// Push notifications
// ---------------------------------------------------------------------------

export type PushSubscription = {
  readonly endpoint: string
  readonly keys: { readonly p256dh: string; readonly auth: string }
}

export type PushMessage = {
  readonly title: string
  readonly body: string
  readonly navigate: string
}

export type NotificationKeyPair = {
  readonly publicKey: string
  readonly privateKey: string
}

export type NotificationSendInput = {
  readonly subscription: PushSubscription
  readonly message: PushMessage
  readonly subject: string
  readonly keyPair: NotificationKeyPair
}

export type NotificationSendOutcome = {
  readonly ok: boolean
  readonly gone: boolean
  readonly why: string
}

export type NotificationTransportPlugin = {
  readonly id: string
  readonly validateSubscription: (sub: PushSubscription) => string | undefined
  readonly generateKeyPair: () => Effect.Effect<NotificationKeyPair>
  readonly deliver: (input: NotificationSendInput) => Effect.Effect<NotificationSendOutcome>
}

// ---------------------------------------------------------------------------
// AI providers & content classifier
// ---------------------------------------------------------------------------

export { isValidAiProviderSlug }

export type AiProviderMeta = {
  readonly id: AiPickerProviderId
  readonly name: string
  readonly tag: string
  readonly authKind: "oauth" | "api_key"
  readonly defaultBaseUrl: string
  readonly keyUrl: string | null
  readonly keyUrlLabel: string | null
  readonly keyPlaceholder: string
  readonly manageUrl: string | null
  readonly defaultModels: {
    readonly fast: string
    readonly balanced: string
    readonly deep: string
    readonly studio: string
  }
  readonly capabilities: {
    readonly vision: boolean
    readonly pdf: boolean
    readonly webSearch: boolean
  }
}

export type AiProviderPlugin = {
  readonly id: AiPickerProviderId
  readonly meta: AiProviderMeta
}

export type ClassifierConfig = {
  readonly mode: "auto" | "cloudflare" | "ai" | "clef" | "off"
  readonly cfAccount: string
  readonly cfToken: Option.Option<Redacted.Redacted>
  readonly cfModel: string
  readonly cfApi: string
  readonly url: string
  readonly token: Option.Option<Redacted.Redacted>
}

export type ClassifyInput = {
  readonly name: string
  readonly title: string | null
  readonly description: string
  readonly collections: ReadonlyArray<{ readonly name: string; readonly about: string | null }>
  readonly functions: ReadonlyArray<{ readonly name: string; readonly about: string }>
  readonly skills: ReadonlyArray<{ readonly name: string; readonly about: string }>
  readonly tools: ReadonlyArray<string>
  readonly snippet: string | null
}

export type ClassifyResult = {
  readonly category: AppCategory | null
  readonly tags: ReadonlyArray<string>
}

export type AiFallbackAuth = {
  readonly apiKey: string
  readonly baseUrl: string
  readonly model: string
}

export type ContentClassifierPlugin = {
  readonly id: string
  readonly loadConfig: () => Effect.Effect<ClassifierConfig>
  readonly available: (cfg: ClassifierConfig, aiFallback: AiFallbackAuth | null) => boolean
  readonly classify: (
    cfg: ClassifierConfig,
    aiFallback: AiFallbackAuth | null,
    input: ClassifyInput,
  ) => Effect.Effect<ClassifyResult | null>
}

// ---------------------------------------------------------------------------
// OIDC & Front-door authentication
// ---------------------------------------------------------------------------

/** Valid OIDC provider slug: lowercase letter, then up to 31 lowercase letters, digits, or single dashes. */
export type OidcProviderSlug = string

const OIDC_SLUG_PATTERN = /^[a-z](?:[a-z0-9]|-[a-z0-9]){0,31}$/

/** Reserved /_signin/<segment> paths owned by OpenBelt's core sign-in flow. */
export const RESERVED_OIDC_SLUGS: ReadonlySet<string> = new Set([
  "carry",
  "return",
  "app-ticket",
  "code",
  "link",
])

export const isValidOidcSlug = (slug: string): boolean =>
  OIDC_SLUG_PATTERN.test(slug) && !RESERVED_OIDC_SLUGS.has(slug)

export type OidcProviderConfig = {
  readonly slug: OidcProviderSlug
  readonly name: string
  readonly client: string
  readonly secret: Redacted.Redacted
  readonly issuer: string
}

export type OidcProviderPlugin = {
  readonly id: string
  readonly slug: OidcProviderSlug
  readonly load: () => Effect.Effect<OidcProviderConfig | null>
}

export type FrontDoorRequest = {
  readonly signIn: "local" | "tailscale" | "email"
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly remoteAddress: string | undefined
  readonly frontDoorProved: boolean
  readonly host: string
  readonly path: string
}

export type FrontDoorIdentity = {
  readonly email: string
  readonly name: string
}

export type FrontDoorPlugin = {
  readonly id: string
  readonly priority: number
  readonly authenticate: (
    req: FrontDoorRequest,
  ) => Effect.Effect<FrontDoorIdentity | null | undefined>
}

// ---------------------------------------------------------------------------
// Starters, catalog feeds, and connection protocols
// ---------------------------------------------------------------------------

export const STARTER_WRITER: Writer = { author: "OpenBelt", name: "OpenBelt" }

export type StarterInside = {
  readonly data: ReadonlyArray<{ readonly name: string; readonly fields: ReadonlyArray<string> }>
  readonly agents: ReadonlyArray<{ readonly name: string; readonly about: string }>
  readonly runs: ReadonlyArray<{ readonly when: string; readonly about: string }>
  readonly prompt: string | null
}

export type StarterRecord = {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly color: string
  readonly icon: string | null
  readonly files: ReadonlyArray<AppFile>
  readonly seed: ReadonlyArray<{
    readonly collection: string
    readonly writes: ReadonlyArray<BatchWrite>
  }>
  readonly next: string | null
  readonly inside: StarterInside
  readonly hash: string
  readonly picture:
    | { readonly kind: "current"; readonly light: Uint8Array; readonly dark: Uint8Array }
    | { readonly kind: "unpictured" | "missing" | "stale" }
}

export type StarterCatalogPlugin = {
  readonly id: string
  readonly list: () => ReadonlyArray<StarterRecord>
  readonly load: (name: string) => StarterInside | undefined
}

export type RawCatalogFeedEntry = {
  readonly family: string
  readonly icon?: string
  readonly provider: Json
}

export type CatalogRefreshStatus = {
  readonly configured: boolean
  readonly status: "off" | "updated" | "unchanged" | "failed"
  readonly overlay: number
  readonly etag?: string
  readonly error?: string
}

export type CatalogFeedPlugin = {
  readonly id: string
  readonly start: (apply: (entries: ReadonlyArray<RawCatalogFeedEntry>) => void) => void
  readonly refreshNow: (
    apply: (entries: ReadonlyArray<RawCatalogFeedEntry>) => void,
  ) => Effect.Effect<CatalogRefreshStatus>
}

export type ProtocolAuth =
  | { readonly in: "header"; readonly name: string; readonly prefix: string }
  | { readonly in: "query"; readonly name: string }

export type ProtocolParam = {
  readonly key: string
  readonly name: string
  readonly in: "path" | "query" | "header"
}

export type ProtocolBinding =
  | {
      readonly kind: "http"
      readonly method: string
      readonly path: string
      readonly params: ReadonlyArray<ProtocolParam>
      readonly body: "json" | "form" | "text" | null
      readonly required: ReadonlyArray<string>
    }
  | {
      readonly kind: "graphql"
      readonly operation: "query" | "mutation"
      readonly field: string
      readonly args: ReadonlyArray<{ readonly name: string; readonly type: string }>
      readonly select: string
    }

export type ProtocolTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: Json
  readonly annotations: Json
  readonly readOnly: boolean
  readonly binding: ProtocolBinding
  readonly tags: ReadonlyArray<string>
}

export type ProtocolRead = {
  readonly tools: ReadonlyArray<ProtocolTool>
  readonly base: string | undefined
  readonly auth: ProtocolAuth | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly title: string
}

export type ProtocolReadOptions = {
  readonly connection?: string | undefined
  readonly tags?: ReadonlyArray<string> | null | undefined
  readonly query?: ((body: Json) => Effect.Effect<string, Refused>) | undefined
}

export type ConnectionProtocolAdapter = {
  readonly id: string
  readonly kind: "openapi" | "graphql"
  readonly introspectionQuery?: string | undefined
  readonly read: (
    specText: string,
    specUrl: string | undefined,
    baseOverride: string | undefined,
    options?: ProtocolReadOptions,
  ) => Effect.Effect<ProtocolRead, Refused>
}

export type JsonNode = Schema.JsonObject

const EMPTY_NODE: JsonNode = {}

export const isJsonNode = (v: Json | undefined): v is JsonNode =>
  v !== undefined &&
  v !== null &&
  !Predicate.isString(v) &&
  !Predicate.isNumber(v) &&
  !Predicate.isBoolean(v) &&
  !Array.isArray(v)

export const jsonNode = (v: Json | undefined): JsonNode => (isJsonNode(v) ? v : EMPTY_NODE)

export const jsonList = (v: Json | undefined): ReadonlyArray<Json> => (Array.isArray(v) ? v : [])

export const jsonText = (v: Json | undefined): string | undefined =>
  Predicate.isString(v) ? v : undefined

export const tagCounts = (tools: ReadonlyArray<{ readonly tags: ReadonlyArray<string> }>) => {
  const counts = new Map<string, number>()

  for (const t of tools)
    for (const tag of t.tags.length === 0 ? ["(untagged)"] : t.tags)
      counts.set(tag, (counts.get(tag) ?? 0) + 1)

  return [...counts].toSorted((a, b) => b[1] - a[1])
}

// ---------------------------------------------------------------------------
// CDN purgers
// ---------------------------------------------------------------------------

export const EDGE_SECONDS = 60

export type CdnPurgerConfig =
  | { readonly kind: "off" }
  | {
      readonly kind: "cloudflare"
      readonly token: Redacted.Redacted
      readonly zone: string
      readonly api: string
    }

export type CdnPurgeInput = {
  readonly host: string
  readonly config: CdnPurgerConfig
}

export type CdnPurgerPlugin = {
  readonly id: string
  readonly priority: number
  readonly canPurge?: ((config: CdnPurgerConfig) => boolean) | undefined
  readonly purge: (input: CdnPurgeInput) => Effect.Effect<boolean | undefined>
}

// ---------------------------------------------------------------------------
// Plugin workspace KV storage
// ---------------------------------------------------------------------------

export type PluginKvEntry = {
  readonly key: string
  readonly value: Json
}

export type PluginWorkspaceStorage = {
  readonly get: (key: string) => Effect.Effect<Json | null>
  readonly set: (key: string, value: Json) => Effect.Effect<void>
  readonly remove: (key: string) => Effect.Effect<void>
  readonly list: (prefix?: string, limit?: number) => Effect.Effect<ReadonlyArray<PluginKvEntry>>
}

export type PromiseStorage = {
  readonly get: (key: string) => Promise<Json | null>
  readonly set: (key: string, value: Json) => Promise<void>
  readonly remove: (key: string) => Promise<void>
  readonly list: (prefix?: string, limit?: number) => Promise<ReadonlyArray<PluginKvEntry>>
}

// ---------------------------------------------------------------------------
// Workspace data & app file handles (MCP tool context)
// ---------------------------------------------------------------------------

export type PluginListDocsInput = {
  readonly app: string
  readonly collection: string
  readonly preview?: string | undefined
  readonly limit?: number | undefined
  readonly cursor?: string | undefined
  readonly where?: Readonly<Record<string, Json>> | undefined
  readonly orderBy?: string | ReadonlyArray<string> | undefined
  readonly search?: string | undefined
}

export type PluginDoc = {
  readonly id: string
  readonly data: Json
  readonly seq: number
  readonly author: string
  readonly created: string
  readonly updated: string
  readonly updatedBy: string
}

export type PluginDocPage = {
  readonly docs: ReadonlyArray<PluginDoc>
  readonly cursor: string | null
}

export type PluginAddDocEntry = {
  readonly id?: string | undefined
  readonly data: Json
}

export type PluginAddDocsInput = {
  readonly app: string
  readonly collection: string
  readonly docs: ReadonlyArray<PluginAddDocEntry>
  readonly preview?: string | undefined
  readonly as?: string | undefined
}

export type PluginAddedDocs = {
  readonly written: number
  readonly docs: ReadonlyArray<{ readonly id: string; readonly seq: number }>
}

export type PluginReadAppFilesInput = {
  readonly app: string
  readonly paths?: ReadonlyArray<string> | undefined
  readonly preview?: string | undefined
  readonly version?: string | undefined
}

export type PluginAppFileContent = {
  readonly path: string
  readonly size: number
  readonly content?: string | undefined
  readonly base64?: string | undefined
  readonly omitted?: string | undefined
}

export type PluginReadAppFilesResult = {
  readonly app: string
  readonly version: string
  readonly files: ReadonlyArray<PluginAppFileContent>
}

export type PluginDeployFilesInput = {
  readonly app: string
  readonly files: ReadonlyArray<AppFile>
  readonly preview?: string | undefined
  readonly keepOthers?: boolean | undefined
  readonly baseVersion?: string | undefined
  readonly description?: string | undefined
}

export type PluginDeployFilesResult = {
  readonly app: string
  readonly version: string
  readonly url: string
  readonly previewUrl?: string | undefined
  readonly env?: string | undefined
  readonly changed: ReadonlyArray<string>
}

export type PluginWorkspaceAccess = {
  readonly listDocs: (input: PluginListDocsInput) => Effect.Effect<PluginDocPage, Refused>
  readonly addDocs: (input: PluginAddDocsInput) => Effect.Effect<PluginAddedDocs, Refused>
  readonly readAppFiles: (
    input: PluginReadAppFilesInput,
  ) => Effect.Effect<PluginReadAppFilesResult, Refused>
  readonly deployFiles: (
    input: PluginDeployFilesInput,
  ) => Effect.Effect<PluginDeployFilesResult, Refused>
}

export type PromiseWorkspaceAccess = {
  readonly listDocs: (input: PluginListDocsInput) => Promise<PluginDocPage>
  readonly addDocs: (input: PluginAddDocsInput) => Promise<PluginAddedDocs>
  readonly readAppFiles: (input: PluginReadAppFilesInput) => Promise<PluginReadAppFilesResult>
  readonly deployFiles: (input: PluginDeployFilesInput) => Promise<PluginDeployFilesResult>
}

// ---------------------------------------------------------------------------
// Telemetry & Audit sinks
// ---------------------------------------------------------------------------

export type TelemetryLogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal"

export type TelemetrySpanRecord = {
  readonly trace: string
  readonly span: string
  readonly parent: string | null
  readonly name: string
  readonly at: number
  readonly ms: number
  readonly ok: boolean
  readonly error?: string | undefined
  readonly attributes: Readonly<Record<string, string>>
}

export type TelemetryLogRecord = {
  readonly at: string
  readonly level: TelemetryLogLevel
  readonly message: string
  readonly trace?: string | undefined
  readonly span?: string | undefined
  readonly in?: string | undefined
  readonly cause?: string | undefined
  readonly attributes?: Readonly<Record<string, string>> | undefined
}

export type TelemetryRecordSink = {
  readonly id?: string | undefined
  readonly onSpanEnd?: ((record: TelemetrySpanRecord) => void) | undefined
  readonly onLog?: ((record: TelemetryLogRecord) => void) | undefined
}

export type AuditSource = "mcp" | "http" | "connection"

export type AuditRecord = {
  readonly at: string
  readonly workspaceId: string
  readonly source: AuditSource
  readonly actor: string
  readonly tool: string
  readonly app?: string | undefined
  readonly connection?: string | undefined
  readonly ok: boolean
  readonly ms: number
  readonly summary?: string | undefined
}

export type AuditSink = {
  readonly id?: string | undefined
  readonly onAudit: (record: AuditRecord) => Effect.Effect<void>
}

export type PromiseAuditSink = {
  readonly id?: string | undefined
  readonly onAudit: (record: AuditRecord) => Promise<void> | void
}

// ---------------------------------------------------------------------------
// File stores
// ---------------------------------------------------------------------------

export type PluginFileStoreStored = {
  readonly size: number
  readonly type: string
}

export type PluginFileStoreOpened = PluginFileStoreStored & {
  readonly body: ReadableStream<Uint8Array>
}

export type PluginFileStoreFailed = "cut_off" | "too_large" | "store_error"

export type PluginFileStoreFailure = {
  readonly failed: PluginFileStoreFailed
  readonly error: string
  readonly store?: { readonly status: number; readonly code: string } | "unreachable" | undefined
}

/**
 * Custom file store implementation registered via `host.files.registerStore` / `host.onFileStore`.
 *
 * At startup, OpenBelt seals the store matching `OPENBELT_FILES` and runs a write + read + remove
 * self-check (`put` → `read` → `remove`) before accepting traffic.
 */
export type PluginFileStore = {
  readonly kind: string
  /** Streams `body` in as `key`; refuses (and keeps nothing) past `max` bytes or when fewer than `expected` arrive. */
  readonly put: (
    key: string,
    body: ReadableStream<Uint8Array>,
    type: string,
    expected: number,
    max: number,
  ) => Promise<{ readonly size: number; readonly sha256: string } | PluginFileStoreFailure>
  /** Metadata for `key`, or `null` when missing. */
  readonly head: (key: string) => Promise<PluginFileStoreStored | null>
  /**
   * Streams bytes from `key`. When `start`/`end` are provided, `end` is an inclusive byte offset
   * (matching HTTP `Range: bytes=start-end`, so `read(key, 0, 3)` returns 4 bytes).
   */
  readonly read: (key: string, start?: number, end?: number) => ReadableStream<Uint8Array>
  /** Opens `key` with its metadata and byte stream in one call, or `null` when missing. */
  readonly open: (key: string) => Promise<PluginFileStoreOpened | null>
  readonly remove: (key: string) => Promise<void>
  /** Copies an existing object from `fromKey` to `toKey` inside the store (optional: runtime falls back to open + put). */
  readonly copy?: ((fromKey: string, toKey: string) => Promise<void>) | undefined
  /** Removes unfinished uploads older than `ms` milliseconds and returns how many were removed. */
  readonly sweep: (ms: number) => Promise<number>
  /**
   * Free bytes available on the backing store. Returning a number triggers OpenBelt's 2 GiB
   * (`OPENBELT_FILES_DISK_FLOOR_MB`, default `2048`) free-space guard on uploads; returning
   * `undefined` bypasses the local disk free-space guard.
   */
  readonly diskFree: () => Promise<number | undefined>
  readonly describe: () => string
  readonly sweepAgeMs: (orphanMs: number) => number
  readonly formatError?: ((failure: PluginFileStoreFailure) => string) | undefined
}

/**
 * Context passed to a `PluginFileStoreFactory` when OpenBelt seals the active file store at boot.
 *
 * - `namespace`: active `OPENBELT_NAMESPACE` (default `"openbelt"`).
 * - `url`: configured `OPENBELT_FILES` value (trimmed), or `"disk"` when unset.
 *
 * Startup runs a write + read + remove self-check (`put` → `read` → `remove`) against the returned
 * store; `read(key, start, end)` uses inclusive `end` byte offsets; and `diskFree()` triggers the
 * 2 GiB free-space guard when returning a number and bypasses it when returning `undefined`.
 */
export type PluginFileStoreContext = {
  readonly namespace: string
  /** Configured `OPENBELT_FILES` value (trimmed), or `"disk"` when unset. */
  readonly url: string
}

export type PluginFileStoreFactory = (ctx: PluginFileStoreContext) => PluginFileStore

// ---------------------------------------------------------------------------
// App sandbox capabilities (ctx.<name>)
// ---------------------------------------------------------------------------

const APP_CAPABILITY_NAME_PATTERN = /^[a-z][a-zA-Z0-9_]{0,31}$/

/** Core and built-in `ctx.*` names that external plugins cannot override or shadow. */
export const RESERVED_APP_CAPABILITY_NAMES: ReadonlySet<string> = new Set([
  "db",
  "later",
  "cache",
  "call",
  "files",
  "webhooks",
  "secrets",
  "fetch",
  "hmac",
  "connections",
  "ai",
  "aiStatus",
  "email",
  "notify",
  "caller",
  "via",
  "env",
  "app",
  "run",
  "log",
  "trace",
  "me",
  "kind",
  "schedule",
  "path",
  "audience",
  "then",
  "constructor",
  "prototype",
  "__proto__",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
])

export const isValidAppCapabilityName = (name: string): boolean =>
  APP_CAPABILITY_NAME_PATTERN.test(name) && !RESERVED_APP_CAPABILITY_NAMES.has(name)

export type PluginAppCapabilityCaller = {
  readonly email: string
  readonly name: string
  readonly groups: ReadonlyArray<string>
  readonly agent?: string | undefined
}

export type PluginAppCapabilityContext = {
  readonly workspaceId: string
  readonly app: string
  readonly env: string | null
  readonly caller: PluginAppCapabilityCaller | null
  readonly trace: string
  readonly storage: PluginWorkspaceStorage
}

export type PluginAppCapability = {
  readonly name: string
  readonly description?: string | undefined
  readonly inputSchema?: Json | undefined
  readonly handle: (input: Json, ctx: PluginAppCapabilityContext) => Effect.Effect<Json>
}

export type PromisePluginAppCapability = {
  readonly name: string
  readonly description?: string | undefined
  readonly inputSchema?: Json | undefined
  readonly handle: (
    input: Json,
    ctx: Omit<PluginAppCapabilityContext, "storage"> & { readonly storage: PromiseStorage },
  ) => Promise<Json> | Json
}
