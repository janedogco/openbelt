import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  type AgentApps,
  type AgentConnections,
  type AgentLevel,
  type Json,
  PersonId,
} from "@openbelt/model"

export const ACCESS_PREFIX = "pra_"

export const REFRESH_PREFIX = "prr_"

export const CODE_PREFIX = "prc_"

export const SCOPE = "mcp"

export const WORKSPACE_READ_SCOPE = "workspace:read"

export const STUDIO_SCOPE = "studio"

export const APP_OPEN_SCOPE = "apps:open"

const SUPPORTED_SCOPES = [SCOPE, WORKSPACE_READ_SCOPE, STUDIO_SCOPE, APP_OPEN_SCOPE] as const

const KNOWN_SCOPES: ReadonlySet<string> = new Set(SUPPORTED_SCOPES)

/** Canonical granted scope string from a client's requested `scope` parameter; defaults to `"mcp"`. */
export const resolveScope = (requested: string | undefined): string => {
  const tokens = (requested ?? "")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => KNOWN_SCOPES.has(s))

  const picked = SUPPORTED_SCOPES.filter((s) => tokens.includes(s))

  return picked.length === 0 ? SCOPE : picked.join(" ")
}

/** Space-separated stored scope string back into known scope names. */
export const scopesOf = (stored: string): ReadonlyArray<string> => {
  const tokens = stored.split(/\s+/).filter((s) => KNOWN_SCOPES.has(s))

  return tokens.length === 0 ? [SCOPE] : tokens
}

/** Whether a requested scope string includes any headless frontend scope beyond plain `mcp`. */
export const hasHeadlessScope = (requested: string | undefined): boolean =>
  scopesOf(resolveScope(requested)).some((s) => s !== SCOPE)

export const CODE_MS = 5 * 60_000

export const REFRESH_MS = 30 * 86_400_000

export const USED_EVERY_MS = 60_000

export const EXPIRED_KEPT_MS = 7 * 86_400_000

export const PENDING_MS = 10 * 60_000

export const DOCUMENT_MS = 60 * 60_000

export const UNUSED_CLIENT_MS = 86_400_000

/** A device sign-in (RFC 8628): how long the person has to approve it, and how often its client asks. */
export const DEVICE_MS = 10 * 60_000

export const DEVICE_POLL_S = 5

export const DEVICE_PREFIX = "prd_"

/** The page a device sign-in is approved on, and where its authorization code comes back to (this host's own). */
export const DEVICE_PATH = "/_oauth/device"

export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"

/** Consonants only: a code a person reads off a terminal spells no word, and no letter looks like a digit. */
const USER_CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ"

const USER_CODE_LENGTH = 8

const USER_CODE = new RegExp(`^[${USER_CODE_LETTERS}]{${USER_CODE_LENGTH}}$`)

/** A typed user code, any case, with or without its dash: the 8 letters, or undefined. */
export const userCodeOf = (typed: string) => {
  const letters = typed.toUpperCase().replaceAll(/[^A-Z]/g, "")

  return USER_CODE.test(letters) ? letters : undefined
}

/** A user code as people see it: BCDF-GHJK. */
export const shownUserCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`

export const randomUserCode = () => {
  // Bytes past the last whole multiple of the alphabet are dropped, so every letter is as likely.
  const limit = 256 - (256 % USER_CODE_LETTERS.length)
  const letters: Array<string> = []

  while (letters.length < USER_CODE_LENGTH)
    for (const byte of crypto.getRandomValues(new Uint8Array(USER_CODE_LENGTH)))
      if (byte < limit && letters.length < USER_CODE_LENGTH)
        letters.push(USER_CODE_LETTERS[byte % USER_CODE_LETTERS.length] ?? "")

  return letters.join("")
}

export const UNUSED_CLIENTS_KEPT = 500

export const DOCUMENT_BYTES = 10_000

export const hex = (bytes: number) => crypto.getRandomValues(new Uint8Array(bytes)).toHex()

const sha256 = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) => new Uint8Array(digest)),
  )

export const hashOf = (token: string) => Effect.map(sha256(token), (bytes) => bytes.toHex())

export const challengeOf = (verifier: string) =>
  Effect.map(sha256(verifier), (bytes) =>
    bytes.toBase64({ alphabet: "base64url", omitPadding: true }),
  )

export const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/

export const CHALLENGE = /^[A-Za-z0-9_-]{43}$/

export const decodePersonId = Schema.decodeUnknownSync(PersonId)

type McpPath = "/mcp" | "/mcp/directory"

export const metadataOf = (
  origin: string,
  workspace: string,
  mcpPath: McpPath = "/mcp",
  oauthDevicesEnabled = true,
) => {
  const resource = {
    resource: `${origin}${mcpPath}`,
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: `OpenBelt (${workspace})`,
    resource_documentation: `${origin}/agents`,
  }

  const serverBase = {
    issuer: origin,
    authorization_endpoint: `${origin}/_oauth/authorize`,
    token_endpoint: `${origin}/_oauth/token`,
    registration_endpoint: `${origin}/_oauth/register`,
    revocation_endpoint: `${origin}/_oauth/revoke`,
    scopes_supported: [...SUPPORTED_SCOPES],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: oauthDevicesEnabled
      ? ["authorization_code", "refresh_token", DEVICE_GRANT]
      : ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: [
      "none",
      "client_secret_post",
      "client_secret_basic",
    ],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }

  return {
    resource,
    server: oauthDevicesEnabled
      ? { ...serverBase, device_authorization_endpoint: `${origin}/_oauth/device_authorization` }
      : serverBase,
  }
}

/** The workspace an MCP address names (`/mcp?workspace=<name>` on the base host), or undefined. */
export const workspaceHintOf = (address: string | undefined) => {
  const at = address === undefined ? null : URL.parse(address)
  const hint = at?.searchParams.get("workspace")?.trim().toLowerCase()

  return hint === undefined || hint === "" ? undefined : hint
}

/** Whether `address` is `origin`'s MCP server: `<origin>/mcp` or `<origin>/mcp/directory`, with at most a `?workspace=` hint. */
export const isMcpOf = (origin: string, address: string) => {
  const at = URL.parse(address)

  if (at === null) return false

  const base = `${at.origin}${at.pathname.replace(/\/$/, "")}`

  return (
    (base === `${origin}/mcp` || base === `${origin}/mcp/directory`) &&
    [...at.searchParams.keys()].every((key) => key === "workspace")
  )
}

export const challengeHeader = (
  origin: string,
  failed: string | undefined,
  hint?: string,
  mcpPath: McpPath = "/mcp",
) =>
  [
    `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${mcpPath}${hint === undefined ? "" : `?workspace=${encodeURIComponent(hint)}`}"`,
    `scope="${SCOPE}"`,
    ...(failed === undefined
      ? []
      : [`error="invalid_token"`, `error_description="${failed.replaceAll(/["\\]/g, "'")}"`]),
  ].join(", ")

const ClientMetadata = Schema.Struct({
  /** Left out by a client that signs in with a device code only (the CLI): it has nowhere to be sent back to. */
  redirect_uris: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(512))).check(Schema.isMaxLength(5)),
  ),
  client_name: Schema.optionalKey(Schema.String),
  client_uri: Schema.optionalKey(Schema.String),
  logo_uri: Schema.optionalKey(Schema.String),
  grant_types: Schema.optionalKey(Schema.Array(Schema.String)),
  response_types: Schema.optionalKey(Schema.Array(Schema.String)),
  token_endpoint_auth_method: Schema.optionalKey(Schema.String),
  scope: Schema.optionalKey(Schema.String),
  software_id: Schema.optionalKey(Schema.String),
  software_version: Schema.optionalKey(Schema.String),
})

export const decodeMetadata = Schema.decodeUnknownOption(Schema.fromJsonString(ClientMetadata))

const MetadataDocument = Schema.Struct({ client_id: Schema.String, ...ClientMetadata.fields })

export const decodeDocument = Schema.decodeUnknownOption(Schema.fromJsonString(MetadataDocument))

const decodeUris = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)))

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

const NEVER = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:", "ftp:"])

export const nameOf = (said: string | undefined, fallback: string) =>
  (said ?? "").replaceAll(/\s+/g, " ").trim().slice(0, 100) || fallback

export const redirectProblem = (uri: string) => {
  if (!URL.canParse(uri)) return `"${uri.slice(0, 100)}" isn't a URL`

  const url = new URL(uri)

  if (url.hash !== "") return `${uri.slice(0, 100)} has a fragment (#), which a redirect URI can't`

  if (NEVER.has(url.protocol)) return `${url.protocol} can't be a redirect URI`

  if (url.protocol === "http:" && !LOOPBACK.has(url.hostname))
    return `${uri.slice(0, 100)} is plain http to another machine: use https, or http to localhost or 127.0.0.1`

  return undefined
}

/** A loopback http URI (RFC 8252 7.3): this machine by any of its names, on any port. */
const loopbackOf = (uri: string) => {
  if (!URL.canParse(uri)) return undefined

  const url = new URL(uri)

  return url.protocol === "http:" && LOOPBACK.has(url.hostname) ? url : undefined
}

/**
 * Whether `asked` is one of `registered`: exactly, or as a loopback http URI with any of
 * localhost, 127.0.0.1 or [::1] and any port, the path and query the same. Clients register
 * http://localhost/callback and come back on http://127.0.0.1:53124/callback, or the other way.
 */
export const redirectMatches = (asked: string, registered: ReadonlyArray<string>) => {
  const a = loopbackOf(asked)

  return registered.some((r) => {
    if (r === asked) return true

    const b = loopbackOf(r)

    return a !== undefined && b !== undefined && a.pathname === b.pathname && a.search === b.search
  })
}

/** What a grant says it went back to: a device sign-in (a code, on this host's page), else the redirect's host. */
export const DEVICE_HOST = "device"

export const hostOf = (uri: string) => new URL(uri).host || new URL(uri).protocol

export const destinationOf = (uri: string) => {
  const loopback = loopbackOf(uri)

  return loopback === undefined ? uri : `loopback:${loopback.pathname}${loopback.search}`
}

export type Client = {
  readonly id: string
  readonly name: string
  readonly redirectUris: ReadonlyArray<string>
  readonly kind: "registered" | "document"
  readonly secret: boolean
}

export type OAuthError = {
  readonly ok: false
  readonly status: number
  readonly error: string
  readonly description: string
}

export const oauthError = (error: string, description: string, status = 400): OAuthError => ({
  ok: false,
  status,
  error,
  description,
})

const AuthorizeRequestSchema = Schema.Struct({
  responseType: Schema.String,
  clientId: Schema.String,
  redirectUri: Schema.String,
  state: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  challenge: Schema.String,
  challengeMethod: Schema.String,
  resource: Schema.optional(Schema.Struct({ url: Schema.String, ours: Schema.Boolean })),
})

export type AuthorizeRequest = typeof AuthorizeRequestSchema.Type

export const decodePending = Schema.decodeUnknownOption(
  Schema.fromJsonString(AuthorizeRequestSchema),
)

export type Authorize =
  | { readonly kind: "page"; readonly title: string; readonly message: string }
  | { readonly kind: "redirect"; readonly location: string }
  | {
      readonly kind: "consent"
      readonly client: Client
      readonly redirectHost: string
      readonly scope: string
      /** A device sign-in's user code (BCDF-GHJK), for the person to check against their terminal; null for any other sign-in. */
      readonly userCode: string | null
    }

export type SignedIn = {
  readonly id: string
  readonly client: string
  readonly clientName: string
  readonly redirectHost: string
  readonly created: string
  readonly used: string
  readonly apps: AgentApps
  readonly level: AgentLevel
  readonly connections: AgentConnections
}

export type AccessCheck =
  | {
      readonly kind: "valid"
      readonly person: PersonId
      readonly grant: string
      readonly client: string
      readonly apps: AgentApps
      readonly level: AgentLevel
      readonly connections: AgentConnections
      readonly scopes: ReadonlyArray<string>
    }
  | { readonly kind: "unknown" }
  | { readonly kind: "expired"; readonly expired: string }
  | { readonly kind: "revoked"; readonly revoked: string; readonly why: string }

export type TokenAnswer = {
  readonly status: number
  readonly body: Readonly<Record<string, Json>>
}

export type ClientRow = {
  id: string
  name: string
  redirect_uris: string
  secret_hash: string | null
  kind: string
}

export const toClient = (row: ClientRow): Client => ({
  id: row.id,
  name: row.name,
  redirectUris: decodeUris(row.redirect_uris),
  kind: row.kind === "document" ? "document" : "registered",
  secret: row.secret_hash !== null,
})

export const tokenFail = (e: OAuthError): TokenAnswer => ({
  status: e.status,
  body: { error: e.error, error_description: e.description },
})

export type DevicePoll =
  | { readonly kind: "answer"; readonly answer: TokenAnswer }
  | { readonly kind: "code"; readonly code: string; readonly verifier: string }

export const deviceAnswer = (error: string, description: string): DevicePoll => ({
  kind: "answer",
  answer: tokenFail(oauthError(error, description)),
})

export type GrantRow = {
  id: string
  client: string
  client_name: string
  redirect_host: string
  person: string
  scope: string
  created: string
  used: string
  revoked: string | null
  revoked_why: string | null
  refresh_current: string | null
  refresh_previous: string | null
  apps: string
  level: string | null
  connections: string | null
}

export type Pair = {
  readonly access: string
  readonly refresh: string
  readonly accessHash: string
  readonly refreshHash: string
}
