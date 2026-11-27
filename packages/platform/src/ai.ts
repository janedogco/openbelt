// Platform AI engine: unified composable streaming & buffered inference over OpenAI Responses API
// (supporting per-person Sign in with ChatGPT OAuth tokens, instance/workspace API keys, and
// deterministic stub mode for previews/checks).
import { createHash, createPublicKey, createVerify, randomBytes } from "node:crypto"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { type JsonSchema, JsonSchemaCodec, misfit } from "./contracts.ts"
import type { ErrorCode, Json } from "./model.ts"

const SIWC_ISSUER = "https://auth.openai.com"

const SIWC_AUTHORIZE = `${SIWC_ISSUER}/api/accounts/authorize`

const SIWC_TOKEN = `${SIWC_ISSUER}/api/accounts/oauth/token`

const SIWC_REVOKE = `${SIWC_ISSUER}/api/accounts/oauth/revoke`

const SIWC_JWKS = `${SIWC_ISSUER}/.well-known/jwks.json`

const SIWC_RESOURCE = "https://api.openai.com/v1"

const SIWC_DYNAMIC_CLIENT = "dynamic_agent_client"

const SIWC_DIRECT_SCOPE = "chatgpt.tokens.use.direct"

const SIWC_SCOPES = `openid profile email offline_access resource.invoke ${SIWC_DIRECT_SCOPE}`

export const SIWC_MANAGE_URL = "https://chatgpt.com/settings/usage"

const AI_TIMEOUT_MS = 60_000

const ANSWER_TOOL = "__openbelt_answer"

const MAX_INLINE_FILE_BYTES = 10 * 1024 * 1024

export const AI_CONFIG = Config.all({
  apiKey: Config.Redacted("OPENBELT_AI_API_KEY").pipe(Config.option),
  baseUrl: Config.String("OPENBELT_AI_BASE_URL").pipe(Config.withDefault(SIWC_RESOURCE)),
  modelFast: Config.String("OPENBELT_AI_MODEL_FAST").pipe(Config.withDefault("gpt-6.1-terra")),
  modelBalanced: Config.String("OPENBELT_AI_MODEL_BALANCED").pipe(
    Config.withDefault("gpt-6.2-sol"),
  ),
  modelDeep: Config.String("OPENBELT_AI_MODEL_DEEP").pipe(Config.withDefault("gpt-6.2-astra")),
  stub: Config.Literals(["off", "on"], "OPENBELT_AI_STUB").pipe(Config.withDefault("off")),
})

type AiRuntimeConfig = Config.Success<typeof AI_CONFIG>

type AiTier = "fast" | "balanced" | "deep"

const AiTierSchema = Schema.Literals(["fast", "balanced", "deep"])

const AiFileInputSchema = Schema.Union([
  Schema.String,
  Schema.Struct({ id: Schema.String }),
  Schema.Struct({
    name: Schema.optionalKey(Schema.String),
    type: Schema.String,
    data: Schema.String,
  }),
])

type AiFileInput = typeof AiFileInputSchema.Type

const AiToolCallRecordSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  input: Schema.Json,
})

const AiMessageSchema = Schema.Union([
  Schema.Struct({
    role: Schema.Literal("user"),
    content: Schema.String,
    files: Schema.optionalKey(Schema.Array(AiFileInputSchema)),
  }),
  Schema.Struct({
    role: Schema.Literal("assistant"),
    content: Schema.String,
    calls: Schema.optionalKey(Schema.Array(AiToolCallRecordSchema)),
  }),
  Schema.Struct({
    role: Schema.Literal("tool"),
    callId: Schema.String,
    name: Schema.String,
    result: Schema.Json,
    isError: Schema.optionalKey(Schema.Boolean),
  }),
])

type AiMessage = typeof AiMessageSchema.Type

export const AiStepBodySchema = Schema.Struct({
  messages: Schema.Array(AiMessageSchema),
  system: Schema.optionalKey(Schema.String),
  schema: Schema.optionalKey(JsonSchemaCodec),
  functions: Schema.optionalKey(Schema.Array(Schema.String)),
  toolChoice: Schema.optionalKey(Schema.String),
  webSearch: Schema.optionalKey(Schema.Boolean),
  tier: Schema.optionalKey(AiTierSchema),
  model: Schema.optionalKey(Schema.String),
  step: Schema.optionalKey(Schema.Int),
})

type AiStepBody = typeof AiStepBodySchema.Type

export const AiFunctionBodySchema = Schema.Struct({
  prompt: Schema.optionalKey(Schema.String),
  messages: Schema.optionalKey(Schema.Array(AiMessageSchema)),
  files: Schema.optionalKey(Schema.Array(AiFileInputSchema)),
  system: Schema.optionalKey(Schema.String),
  schema: Schema.optionalKey(JsonSchemaCodec),
  functions: Schema.optionalKey(Schema.Array(Schema.String)),
  toolChoice: Schema.optionalKey(Schema.String),
  maxSteps: Schema.optionalKey(Schema.Int),
  webSearch: Schema.optionalKey(Schema.Boolean),
  tier: Schema.optionalKey(AiTierSchema),
  model: Schema.optionalKey(Schema.String),
})

type AiFunctionBody = typeof AiFunctionBodySchema.Type

type AiUsage = {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly totalTokens: number
  readonly costUsd: number | null
}

type AiSource = {
  readonly title: string
  readonly url: string
}

type AiFunctionTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: JsonSchema
  readonly readOnly: boolean
}

export type ResolvedAiAuth =
  | {
      readonly kind: "siwc"
      readonly accessToken: string
      readonly baseUrl: string
      readonly email: string | null
    }
  | {
      readonly kind: "api_key"
      readonly apiKey: string
      readonly baseUrl: string
    }
  | {
      readonly kind: "stub"
    }

export type ResolvedAttachment = {
  readonly mime: string
  readonly dataBase64: string
  readonly name: string
}

type AiStatusPayload = {
  readonly ready: boolean
  readonly provider: "chatgpt" | "api_key" | "stub" | null
  readonly email?: string | null
  readonly code?: ErrorCode
  readonly message?: string
  readonly fix?: string
  readonly url?: string
  readonly manageUrl?: string
  readonly capabilities: {
    readonly vision: boolean
    readonly pdf: boolean
    readonly webSearch: boolean
    readonly webSearchWithTools: boolean
    readonly jsonSchema: boolean
    readonly tools: boolean
  }
  readonly tiers: {
    readonly fast: string
    readonly balanced: string
    readonly deep: string
  }
  readonly contextWindow: number
}

const tiersOf = (cfg: AiRuntimeConfig) => ({
  fast: cfg.modelFast,
  balanced: cfg.modelBalanced,
  deep: cfg.modelDeep,
})

const modelFor = (cfg: AiRuntimeConfig, tier: AiTier | undefined, explicit: string | undefined) =>
  explicit !== undefined && explicit.trim() !== ""
    ? explicit.trim()
    : tier === "fast"
      ? cfg.modelFast
      : tier === "deep"
        ? cfg.modelDeep
        : cfg.modelBalanced

const EMPTY_CAPABILITIES = {
  vision: false,
  pdf: false,
  webSearch: false,
  webSearchWithTools: false,
  jsonSchema: false,
  tools: false,
} as const

export const aiStatusOf = (
  cfg: AiRuntimeConfig,
  auth: ResolvedAiAuth | null,
  webSearchAllowed: boolean,
  connectUrl: string | undefined,
  problem?: { readonly code: ErrorCode; readonly message: string; readonly fix: string },
): AiStatusPayload => {
  const tiers = tiersOf(cfg)

  if (problem !== undefined) {
    const base = {
      ready: false as const,
      provider: null,
      code: problem.code,
      message: problem.message,
      fix: problem.fix,
      capabilities: EMPTY_CAPABILITIES,
      tiers,
      contextWindow: 128_000,
    }

    return connectUrl === undefined ? base : { ...base, url: connectUrl }
  }

  if (auth === null) {
    const base = {
      ready: false as const,
      provider: null,
      code: "needs_token" as const,
      message: "Connect your ChatGPT account (or set OPENBELT_AI_API_KEY) to use AI in this app",
      fix: "Sign in with ChatGPT on the connect page, or ask the operator to configure OPENBELT_AI_API_KEY",
      capabilities: EMPTY_CAPABILITIES,
      tiers,
      contextWindow: 128_000,
    }

    return connectUrl === undefined ? base : { ...base, url: connectUrl }
  }

  const base = {
    ready: true as const,
    provider: auth.kind === "siwc" ? ("chatgpt" as const) : auth.kind,
    capabilities: {
      vision: true,
      pdf: true,
      webSearch: webSearchAllowed,
      webSearchWithTools: webSearchAllowed,
      jsonSchema: true,
      tools: true,
    },
    tiers,
    contextWindow: 128_000,
  }

  return auth.kind === "siwc" ? { ...base, email: auth.email, manageUrl: SIWC_MANAGE_URL } : base
}

// ---------------------------------------------------------------------------
// OpenBelt JSON Schema -> OpenAI strict JSON Schema translation
// ---------------------------------------------------------------------------

const withNull = (schema: JsonSchema): JsonSchema => {
  if (schema.type !== undefined) {
    const types = Predicate.isString(schema.type) ? [schema.type] : [...schema.type]

    return types.includes("null") ? schema : { ...schema, type: [...types, "null"] }
  }

  if (schema.anyOf !== undefined) {
    return { ...schema, anyOf: [...schema.anyOf, { type: "null" }] }
  }

  return { anyOf: [schema, { type: "null" }] }
}

type StrictJsonSchema = {
  type?: string | ReadonlyArray<string>
  description?: string
  enum?: ReadonlyArray<Json>
  const?: Json
  anyOf?: ReadonlyArray<StrictJsonSchema>
  items?: StrictJsonSchema
  properties?: Readonly<Record<string, StrictJsonSchema>>
  required?: ReadonlyArray<string>
  additionalProperties?: boolean
}

/**
 * Translate OpenBelt's JSON Schema subset into OpenAI's strict JSON Schema dialect:
 * every object gets `additionalProperties: false`, every property is listed in `required`
 * (optional ones become nullable), and unsupported numeric/string length bounds are stripped
 * from the provider hint while OpenBelt still enforces the original schema via `misfit()`.
 */
const toStrictSchema = (schema: JsonSchema): StrictJsonSchema => {
  const out: StrictJsonSchema = {}

  if (schema.type !== undefined) out.type = schema.type

  if (schema.description !== undefined) out.description = schema.description

  if (schema.enum !== undefined) out.enum = schema.enum

  if (schema.const !== undefined) out.const = schema.const

  if (schema.anyOf !== undefined) out.anyOf = schema.anyOf.map(toStrictSchema)

  if (schema.items !== undefined) out.items = toStrictSchema(schema.items)

  if (schema.properties !== undefined) {
    const requiredSet = new Set(schema.required ?? [])
    const props: Record<string, StrictJsonSchema> = {}
    const allKeys = Object.keys(schema.properties)

    for (const key of allKeys) {
      const prop = schema.properties[key]

      if (prop === undefined) continue
      const normalized = requiredSet.has(key) ? prop : withNull(prop)

      props[key] = toStrictSchema(normalized)
    }

    out.type = schema.type ?? "object"
    out.properties = props
    out.required = allKeys
    out.additionalProperties = false
  } else if (schema.type === "object") {
    out.properties = {}
    out.required = []
    out.additionalProperties = false
  }

  return out
}

const stripOptionalNulls = (s: JsonSchema, v: Json): Json => {
  if (v === null || Predicate.isString(v) || Predicate.isNumber(v) || Predicate.isBoolean(v))
    return v

  if (Array.isArray(v)) {
    const itemSchema = s.items

    return itemSchema === undefined ? v : v.map((item) => stripOptionalNulls(itemSchema, item))
  }

  const props = s.properties

  if (props === undefined) return v

  const requiredSet = new Set(s.required ?? [])
  const result: Record<string, Json> = {}

  for (const [key, val] of Object.entries(v)) {
    const prop = props[key]

    if (prop === undefined) {
      result[key] = val
      continue
    }

    const allowsNull =
      prop.type === "null" ||
      (Array.isArray(prop.type) && prop.type.includes("null")) ||
      prop.anyOf?.some((sub) => sub.type === "null") === true

    if (val === null && !requiredSet.has(key) && !allowsNull) continue

    result[key] = stripOptionalNulls(prop, val)
  }

  return result
}

/**
 * Strip `null` values for keys that were optional (not in original `required`) and not nullable
 * in the original OpenBelt schema, then validate with OpenBelt's `misfit()`.
 */
const normalizeAndValidateSchema = (
  schema: JsonSchema,
  raw: Json,
): { readonly ok: true; readonly data: Json } | { readonly ok: false; readonly error: string } => {
  const cleaned = stripOptionalNulls(schema, raw)
  const problem = misfit(schema, cleaned, "output")

  return problem === undefined ? { ok: true, data: cleaned } : { ok: false, error: problem }
}

// ---------------------------------------------------------------------------
// Clean-room Sign in with ChatGPT (SIWC) OAuth helpers
// ---------------------------------------------------------------------------

export const siwcPkce = () => {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const state = randomBytes(24).toString("base64url")
  const nonce = randomBytes(24).toString("base64url")

  return { verifier, challenge, state, nonce }
}

export const siwcAuthorizeUrl = (p: {
  readonly clientId: string | null
  readonly redirectUri: string
  readonly hostId: string
  readonly state: string
  readonly nonce: string
  readonly challenge: string
  readonly appName?: string
}) => {
  const url = new URL(SIWC_AUTHORIZE)

  const params = new URLSearchParams({
    client_id: p.clientId ?? SIWC_DYNAMIC_CLIENT,
    response_type: "code",
    redirect_uri: p.redirectUri,
    scope: SIWC_SCOPES,
    resource: SIWC_RESOURCE,
    state: p.state,
    nonce: p.nonce,
    code_challenge_method: "S256",
    code_challenge: p.challenge,
    ext_agent_host_id: p.hostId.startsWith("urn:uuid:") ? p.hostId : `urn:uuid:${p.hostId}`,
  })

  if (p.clientId === null) params.set("agent_name_hint", p.appName ?? "OpenBelt")
  url.search = params.toString()

  return url.toString()
}

const TokenResponseSchema = Schema.decodeUnknownOption(
  Schema.Struct({
    access_token: Schema.String,
    refresh_token: Schema.optionalKey(Schema.String),
    id_token: Schema.optionalKey(Schema.String),
    expires_in: Schema.Number,
    scope: Schema.optionalKey(Schema.String),
  }),
)

const JwtClaimsSchema = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      iss: Schema.String,
      aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
      exp: Schema.Number,
      nonce: Schema.optionalKey(Schema.String),
      sub: Schema.String,
      email: Schema.optionalKey(Schema.String),
    }),
  ),
)

const JwtHeaderSchema = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ kid: Schema.optionalKey(Schema.String), alg: Schema.String }),
  ),
)

const JwksSchema = Schema.decodeUnknownOption(
  Schema.Struct({
    keys: Schema.Array(
      Schema.Struct({
        kid: Schema.optionalKey(Schema.String),
        kty: Schema.String,
        n: Schema.optionalKey(Schema.String),
        e: Schema.optionalKey(Schema.String),
        alg: Schema.optionalKey(Schema.String),
        use: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
)

const verifySiwcIdToken = async (
  idToken: string,
  expectedClientId: string,
  expectedNonce: string | undefined,
): Promise<
  | { readonly ok: true; readonly sub: string; readonly email: string | null }
  | { readonly ok: false; readonly error: string }
> => {
  const parts = idToken.split(".")

  if (parts.length !== 3) return { ok: false, error: "malformed ID token" }
  const [headerB64, payloadB64, sigB64] = parts

  if (headerB64 === undefined || payloadB64 === undefined || sigB64 === undefined)
    return { ok: false, error: "malformed ID token" }

  const headerOpt = JwtHeaderSchema(Buffer.from(headerB64, "base64url").toString("utf8"))
  const claimsOpt = JwtClaimsSchema(Buffer.from(payloadB64, "base64url").toString("utf8"))

  if (Option.isNone(headerOpt) || Option.isNone(claimsOpt))
    return { ok: false, error: "unreadable ID token claims" }

  const header = headerOpt.value
  const claims = claimsOpt.value

  const jwksRes = await fetch(SIWC_JWKS, { signal: AbortSignal.timeout(10_000) }).catch(() => null)

  if (jwksRes === null || !jwksRes.ok) return { ok: false, error: "could not fetch OpenAI JWKS" }
  const jwksRaw: unknown = await jwksRes.json().catch(() => null)
  const jwksOpt = JwksSchema(jwksRaw)

  if (Option.isNone(jwksOpt)) return { ok: false, error: "invalid OpenAI JWKS document" }

  const jwk = jwksOpt.value.keys.find((k) =>
    k.kid === undefined
      ? header.kid === undefined
      : header.kid !== undefined && k.kid === header.kid,
  )

  if (jwk === undefined || jwk.n === undefined || jwk.e === undefined)
    return { ok: false, error: "no matching signing key in OpenAI JWKS" }

  const key = createPublicKey({
    key: { kty: "RSA", n: jwk.n, e: jwk.e },
    format: "jwk",
  })

  const verifier = createVerify("RSA-SHA256")

  verifier.update(`${headerB64}.${payloadB64}`)

  if (!verifier.verify(key, Buffer.from(sigB64, "base64url")))
    return { ok: false, error: "ID token signature did not verify" }

  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]

  if (claims.iss !== SIWC_ISSUER) return { ok: false, error: `ID token issuer was ${claims.iss}` }

  if (!aud.includes(expectedClientId)) return { ok: false, error: "ID token audience mismatch" }

  if (claims.exp * 1000 < Date.now() - 5_000) return { ok: false, error: "ID token expired" }

  if (expectedNonce !== undefined && claims.nonce !== expectedNonce)
    return { ok: false, error: "ID token nonce mismatch" }

  return { ok: true, sub: claims.sub, email: claims.email ?? null }
}

type SiwcTokenResult =
  | {
      readonly ok: true
      readonly accessToken: string
      readonly refreshToken: string
      readonly expiresAt: number
      readonly scopes: ReadonlyArray<string>
      readonly email: string | null
    }
  | { readonly ok: false; readonly error: string }

export const siwcExchangeCode = async (p: {
  readonly clientId: string
  readonly code: string
  readonly verifier: string
  readonly redirectUri: string
  readonly nonce: string
}): Promise<SiwcTokenResult> => {
  const res = await fetch(SIWC_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: p.clientId,
      code: p.code,
      code_verifier: p.verifier,
      redirect_uri: p.redirectUri,
      resource: SIWC_RESOURCE,
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)

  if (res === null) return { ok: false, error: "could not reach auth.openai.com" }
  const raw: unknown = await res.json().catch(() => null)

  if (!res.ok) return { ok: false, error: `OpenAI token exchange answered HTTP ${res.status}` }

  const parsed = TokenResponseSchema(raw)

  if (Option.isNone(parsed))
    return { ok: false, error: "OpenAI returned an incomplete token response" }

  const { access_token, refresh_token, id_token, expires_in, scope } = parsed.value
  const scopes = (scope ?? "").split(/\s+/).filter(Boolean)

  if (!scopes.includes(SIWC_DIRECT_SCOPE))
    return {
      ok: false,
      error: "ChatGPT plan usage was not granted; reconnect and allow plan usage",
    }

  if (refresh_token === undefined || refresh_token === "")
    return { ok: false, error: "OpenAI did not return a refresh token" }

  if (id_token === undefined || id_token === "")
    return { ok: false, error: "OpenAI did not return an ID token" }

  const verified = await verifySiwcIdToken(id_token, p.clientId, p.nonce)

  if (!verified.ok) return { ok: false, error: verified.error }

  return {
    ok: true,
    accessToken: access_token,
    refreshToken: refresh_token,
    expiresAt: Date.now() + expires_in * 1000,
    scopes,
    email: verified.email,
  }
}

export const siwcRefreshToken = async (p: {
  readonly clientId: string
  readonly refreshToken: string
  readonly previousScopes: ReadonlyArray<string>
  readonly previousEmail: string | null
}): Promise<SiwcTokenResult> => {
  const res = await fetch(SIWC_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: p.clientId,
      refresh_token: p.refreshToken,
      resource: SIWC_RESOURCE,
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)

  if (res === null) return { ok: false, error: "could not reach auth.openai.com to refresh token" }
  const raw: unknown = await res.json().catch(() => null)

  if (!res.ok) return { ok: false, error: `ChatGPT refresh answered HTTP ${res.status}` }

  const parsed = TokenResponseSchema(raw)

  if (Option.isNone(parsed))
    return { ok: false, error: "OpenAI returned an invalid refresh response" }

  const { access_token, refresh_token, id_token, expires_in, scope } = parsed.value
  const scopes = scope !== undefined ? scope.split(/\s+/).filter(Boolean) : p.previousScopes
  let email = p.previousEmail

  if (id_token !== undefined && id_token !== "") {
    const verified = await verifySiwcIdToken(id_token, p.clientId, undefined)

    if (verified.ok && verified.email !== null) email = verified.email
  }

  return {
    ok: true,
    accessToken: access_token,
    refreshToken: refresh_token ?? p.refreshToken,
    expiresAt: Date.now() + expires_in * 1000,
    scopes,
    email,
  }
}

export const siwcRevokeToken = async (clientId: string, refreshToken: string): Promise<boolean> => {
  const res = await fetch(SIWC_REVOKE, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      token: refreshToken,
      token_type_hint: "refresh_token",
      client_id: clientId,
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)

  return res !== null && res.status === 200
}

// ---------------------------------------------------------------------------
// Responses API request builder + SSE stream normalizer
// ---------------------------------------------------------------------------

const ProviderErrorBodySchema = Schema.decodeUnknownOption(
  Schema.Struct({
    detail: Schema.optionalKey(Schema.String),
    code: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(
      Schema.Union([
        Schema.String,
        Schema.Struct({
          code: Schema.optionalKey(Schema.String),
          message: Schema.optionalKey(Schema.String),
        }),
      ]),
    ),
  }),
)

type ProviderErrorBody = NonNullable<
  Option.Option.Value<ReturnType<typeof ProviderErrorBodySchema>>
>

type MappedProviderError = {
  readonly code: ErrorCode
  readonly message: string
  readonly retryable: boolean
}

type MutableProviderErrorBody = {
  error?: ProviderErrorBody["error"]
  detail?: string
  code?: string
  message?: string
}

const mapProviderError = (status: number, body: MutableProviderErrorBody): MappedProviderError => {
  const errField = body.error

  const errCode =
    (Predicate.isObject(errField)
      ? errField.code
      : Predicate.isString(errField)
        ? errField
        : undefined) ??
    body.code ??
    ""

  const detail =
    (Predicate.isObject(errField) ? errField.message : undefined) ??
    body.message ??
    body.detail ??
    `AI provider answered HTTP ${status}`

  if (
    errCode === "subscription_sharing_usage_limit_exceeded" ||
    errCode === "subscription_sharing_workplace_individual_usage_limit_exceeded" ||
    errCode === "insufficient_quota"
  ) {
    return { code: "quota_exceeded", message: detail, retryable: false }
  }

  if (
    errCode === "subscription_sharing_user_not_eligible" ||
    errCode === "subscription_sharing_unsupported_capability" ||
    errCode === "subscription_sharing_route_not_supported" ||
    errCode === "unsupported_value"
  ) {
    return { code: "unsupported_feature", message: detail, retryable: false }
  }

  if (
    errCode === "subscription_sharing_invalid_user" ||
    errCode === "chatpass_v2_scope_not_authorized" ||
    errCode === "chatpass_v2_invalid_authorization_context" ||
    status === 401
  ) {
    return { code: "needs_token", message: detail, retryable: false }
  }

  if (errCode === "context_length_exceeded") {
    return { code: "context_too_long", message: detail, retryable: false }
  }

  if (status === 429) return { code: "rate_limited", message: detail, retryable: true }

  return { code: "provider_error", message: detail, retryable: status >= 500 }
}

type ResponsesInputPart =
  | { readonly type: "input_text"; readonly text: string }
  | { readonly type: "input_image"; readonly image_url: string }
  | { readonly type: "input_file"; readonly filename: string; readonly file_data: string }

type ResponsesInputItem =
  | { readonly role: "user"; readonly content: string | ReadonlyArray<ResponsesInputPart> }
  | { readonly role: "assistant"; readonly content: string }
  | {
      readonly type: "function_call"
      readonly call_id: string
      readonly name: string
      readonly arguments: string
    }
  | { readonly type: "function_call_output"; readonly call_id: string; readonly output: string }

const buildResponsesInput = (
  messages: ReadonlyArray<AiMessage>,
  attachmentsByMessage: ReadonlyMap<number, ReadonlyArray<ResolvedAttachment>>,
): Array<ResponsesInputItem> => {
  const items: Array<ResponsesInputItem> = []

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]

    if (msg === undefined) continue

    if (msg.role === "user") {
      const files = attachmentsByMessage.get(i) ?? []

      if (files.length === 0) {
        items.push({ role: "user", content: msg.content })
      } else {
        const parts: Array<ResponsesInputPart> = [{ type: "input_text", text: msg.content }]

        for (const f of files) {
          if (f.mime.startsWith("image/")) {
            parts.push({ type: "input_image", image_url: `data:${f.mime};base64,${f.dataBase64}` })
          } else {
            parts.push({
              type: "input_file",
              filename: f.name,
              file_data: `data:${f.mime};base64,${f.dataBase64}`,
            })
          }
        }

        items.push({ role: "user", content: parts })
      }

      continue
    }

    if (msg.role === "assistant") {
      if (msg.content !== "") items.push({ role: "assistant", content: msg.content })

      for (const call of msg.calls ?? []) {
        items.push({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.input),
        })
      }

      continue
    }

    items.push({
      type: "function_call_output",
      call_id: msg.callId,
      output: Predicate.isString(msg.result) ? msg.result : JSON.stringify(msg.result),
    })
  }

  return items
}

const ProviderUsageSchema = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  output_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  total_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  output_tokens_details: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({ reasoning_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)) }),
    ),
  ),
})

type ProviderUsage = typeof ProviderUsageSchema.Type

const parseUsage = (raw: ProviderUsage | null | undefined, isSubscription: boolean): AiUsage => {
  const inputTokens = raw?.input_tokens ?? 0
  const outputTokens = raw?.output_tokens ?? 0
  const reasoningTokens = raw?.output_tokens_details?.reasoning_tokens ?? 0
  const totalTokens = raw?.total_tokens ?? inputTokens + outputTokens

  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    costUsd: isSubscription ? 0 : null,
  }
}

const ProviderAnnotationSchema = Schema.Struct({
  type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const ProviderContentPartSchema = Schema.Struct({
  type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  refusal: Schema.optionalKey(Schema.NullOr(Schema.String)),
  annotations: Schema.optionalKey(Schema.NullOr(Schema.Array(ProviderAnnotationSchema))),
})

const ProviderItemSchema = Schema.Struct({
  type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  call_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  arguments: Schema.optionalKey(Schema.NullOr(Schema.String)),
  content: Schema.optionalKey(Schema.NullOr(Schema.Array(ProviderContentPartSchema))),
})

const ProviderErrorFieldSchema = Schema.NullOr(
  Schema.Union([
    Schema.String,
    Schema.Struct({
      code: Schema.optionalKey(Schema.NullOr(Schema.String)),
      message: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ]),
)

const ProviderSseEventSchema = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      delta: Schema.optionalKey(Schema.Json),
      annotation: Schema.optionalKey(Schema.NullOr(ProviderAnnotationSchema)),
      item: Schema.optionalKey(Schema.NullOr(ProviderItemSchema)),
      error: Schema.optionalKey(ProviderErrorFieldSchema),
      detail: Schema.optionalKey(Schema.NullOr(Schema.String)),
      code: Schema.optionalKey(Schema.NullOr(Schema.String)),
      message: Schema.optionalKey(Schema.NullOr(Schema.String)),
      response: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            usage: Schema.optionalKey(Schema.NullOr(ProviderUsageSchema)),
            error: Schema.optionalKey(ProviderErrorFieldSchema),
          }),
        ),
      ),
    }),
  ),
)

type StepStreamParams = {
  readonly cfg: AiRuntimeConfig
  readonly auth: ResolvedAiAuth
  readonly body: AiStepBody
  readonly tools: ReadonlyArray<AiFunctionTool>
  readonly attachmentsByMessage: ReadonlyMap<number, ReadonlyArray<ResolvedAttachment>>
  readonly signal?: AbortSignal
}

type SseOutEvent =
  | { readonly type: "delta"; readonly text: string }
  | {
      readonly type: "status"
      readonly stage: "thinking" | "searching" | "calling_tool"
      readonly detail?: string
    }
  | { readonly type: "source"; readonly title: string; readonly url: string }
  | {
      readonly type: "tool_call"
      readonly id: string
      readonly name: string
      readonly input: Json
      readonly readOnly: boolean
    }
  | {
      readonly type: "tool_call_raw_error"
      readonly id: string
      readonly name: string
      readonly raw: string
    }
  | { readonly type: "step_done"; readonly data?: Json; readonly usage: AiUsage }
  | {
      readonly type: "error"
      readonly code: ErrorCode
      readonly message: string
      readonly retryable: boolean
    }

const sseLine = (payload: SseOutEvent) =>
  new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`)

const buildStubValue = (s: JsonSchema, filesCount: number): Json => {
  if (s.enum !== undefined && s.enum.length > 0) return s.enum[0] ?? null

  if (s.const !== undefined) return s.const
  const primary = Array.isArray(s.type) ? s.type[0] : s.type

  if (primary === "integer") return 1875

  if (primary === "number") return 18.75

  if (primary === "boolean") return true

  if (primary === "null") return null

  if (primary === "array") return s.items === undefined ? [] : [buildStubValue(s.items, filesCount)]

  if (primary === "object" || s.properties !== undefined) {
    const out: Record<string, Json> = {}

    for (const [k, prop] of Object.entries(s.properties ?? {}))
      out[k] = buildStubValue(prop, filesCount)

    return out
  }

  return filesCount > 0 ? `stub-from-${filesCount}-file` : "stub"
}

/**
 * Deterministic stub stream for offline checks / `OPENBELT_AI_STUB=on` so `check_app`
 * can verify AI apps end-to-end without network calls or paid tokens.
 */
const stubStepStream = (params: StepStreamParams): ReadableStream<Uint8Array> => {
  const { body, tools, attachmentsByMessage } = params
  const step = body.step ?? 0
  const lastUserIdx = body.messages.findLastIndex((m) => m.role === "user")
  const lastUser = lastUserIdx === -1 ? undefined : body.messages[lastUserIdx]
  const turnMessages = lastUserIdx === -1 ? body.messages : body.messages.slice(lastUserIdx + 1)
  const turnTool = turnMessages.toReversed().find((m) => m.role === "tool")

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (ev: SseOutEvent) => controller.enqueue(sseLine(ev))

      const usage: AiUsage = {
        inputTokens: 12,
        outputTokens: 8,
        reasoningTokens: 0,
        totalTokens: 20,
        costUsd: 0,
      }

      if (body.webSearch === true && step === 0) {
        emit({ type: "status", stage: "searching", detail: "Searching the web" })
        emit({ type: "source", title: "OpenBelt Stub Source", url: "https://openbelt.com/docs" })
      }

      if (tools.length > 0 && turnTool === undefined && step === 0) {
        const chosen =
          body.toolChoice !== undefined &&
          body.toolChoice !== "auto" &&
          body.toolChoice !== "required"
            ? (tools.find((t) => t.name === body.toolChoice) ?? tools[0])
            : tools[0]

        if (chosen !== undefined) {
          emit({ type: "status", stage: "calling_tool", detail: chosen.name })
          const props = chosen.inputSchema.properties ?? {}
          const sampleInput: Record<string, Json> = {}

          for (const [k, s] of Object.entries(props)) {
            if (s.enum !== undefined && s.enum.length > 0) sampleInput[k] = s.enum[0] ?? "value"
            else if (s.type === "integer" || s.type === "number") sampleInput[k] = 1
            else if (s.type === "boolean") sampleInput[k] = true
            else
              sampleInput[k] =
                lastUser !== undefined && lastUser.role === "user"
                  ? lastUser.content.slice(0, 60)
                  : "stub"
          }

          emit({
            type: "tool_call",
            id: `stub_call_${step}`,
            name: chosen.name,
            input: sampleInput,
            readOnly: chosen.readOnly,
          })
          emit({ type: "step_done", usage })
          controller.close()

          return
        }
      }

      if (body.schema !== undefined) {
        const filesCount = [...attachmentsByMessage.values()].reduce(
          (n, list) => n + list.length,
          0,
        )

        const stubJson = buildStubValue(body.schema, filesCount)

        emit({ type: "delta", text: JSON.stringify(stubJson) })
        emit({ type: "step_done", data: stubJson, usage })
        controller.close()

        return
      }

      const reply =
        turnTool !== undefined
          ? `Completed ${turnTool.name}: ${Predicate.isString(turnTool.result) ? turnTool.result : JSON.stringify(turnTool.result)}`
          : `Stub reply to: ${lastUser !== undefined && lastUser.role === "user" ? lastUser.content : ""}`

      emit({ type: "delta", text: reply })
      emit({ type: "step_done", usage })
      controller.close()
    },
  })
}

type ResponsesApiTool =
  | {
      readonly type: "function"
      readonly name: string
      readonly description: string
      readonly parameters: StrictJsonSchema
      readonly strict: true
    }
  | { readonly type: "web_search" }

type ResponsesApiPayload = {
  model: string
  input: ReadonlyArray<ResponsesInputItem>
  store: false
  stream: true
  instructions?: string
  tools?: ReadonlyArray<ResponsesApiTool>
  tool_choice?: "required" | { readonly type: "function"; readonly name: string }
  text?: {
    readonly format: {
      readonly type: "json_schema"
      readonly name: string
      readonly strict: true
      readonly schema: StrictJsonSchema
    }
  }
  reasoning?: { readonly effort: "low" }
}

const decodeJsonObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

const decodeJsonFromString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

/**
 * Execute one stateless provider step against OpenAI Responses API (SIWC or API key)
 * and emit normalized SSE frames.
 */
export const streamAiStep = (params: StepStreamParams): ReadableStream<Uint8Array> => {
  if (params.auth.kind === "stub") return stubStepStream(params)

  const { cfg, auth, body, tools, attachmentsByMessage, signal } = params
  const model = modelFor(cfg, body.tier, body.model)
  const useAnswerTool = body.schema !== undefined && (tools.length > 0 || body.webSearch === true)

  const apiTools: Array<ResponsesApiTool> = tools.map((t) => ({
    type: "function" as const,
    name: t.name,
    description: t.description,
    parameters: toStrictSchema(t.inputSchema),
    strict: true as const,
  }))

  if (body.webSearch === true) apiTools.push({ type: "web_search" })

  if (useAnswerTool && body.schema !== undefined) {
    apiTools.push({
      type: "function",
      name: ANSWER_TOOL,
      description: "Submit the final structured answer matching the required schema.",
      parameters: toStrictSchema(body.schema),
      strict: true,
    })
  }

  const payload: ResponsesApiPayload = {
    model,
    input: buildResponsesInput(body.messages, attachmentsByMessage),
    store: false,
    stream: true,
  }

  const baseSystem = body.system?.trim() ?? ""

  const answerHint = useAnswerTool
    ? `When you have your final answer, call the ${ANSWER_TOOL} tool with the structured JSON result.`
    : ""

  const instructions = [baseSystem, answerHint].filter(Boolean).join("\n\n")

  if (instructions !== "") payload.instructions = instructions

  if (apiTools.length > 0) payload.tools = apiTools

  if (body.toolChoice !== undefined && body.toolChoice !== "auto") {
    payload.tool_choice =
      body.toolChoice === "required" ? "required" : { type: "function", name: body.toolChoice }
  }

  if (body.schema !== undefined && !useAnswerTool) {
    payload.text = {
      format: {
        type: "json_schema",
        name: "openbelt_output",
        strict: true,
        schema: toStrictSchema(body.schema),
      },
    }
  }

  if (body.tier === "fast" && model.includes("6.2")) {
    payload.reasoning = { effort: "low" }
  }

  const token = auth.kind === "siwc" ? auth.accessToken : auth.apiKey
  const endpoint = `${auth.baseUrl.replace(/\/+$/, "")}/responses`
  const toolByName = new Map(tools.map((t) => [t.name, t]))

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (ev: SseOutEvent) => {
        try {
          controller.enqueue(sseLine(ev))
        } catch {
          // stream already closed by client
        }
      }

      const reqSignal =
        signal !== undefined
          ? AbortSignal.any([signal, AbortSignal.timeout(AI_TIMEOUT_MS)])
          : AbortSignal.timeout(AI_TIMEOUT_MS)

      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "text/event-stream",
          },
          body: JSON.stringify(payload),
          signal: reqSignal,
        })

        if (!res.ok || res.body === null) {
          const text = await res.text().catch(() => "")

          const parsedBody = Option.getOrElse(
            Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(text).pipe(
              Option.flatMap((j) => ProviderErrorBodySchema(j)),
            ),
            () => ({ detail: text }),
          )

          const mapped = mapProviderError(res.status, parsedBody)

          emit({ type: "error", ...mapped })
          controller.close()

          return
        }

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        let accumulatedText = ""
        let completed = false
        let emittedError = false
        let emittedToolCalls = 0

        let usage: AiUsage = {
          inputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          costUsd: auth.kind === "siwc" ? 0 : null,
        }

        let answerToolRaw: string | undefined
        const seenSources = new Set<string>()

        const pushSource = (title: string, url: string) => {
          if (!/^https?:\/\//i.test(url) || seenSources.has(url)) return
          seenSources.add(url)
          emit({ type: "source", title: title || url, url })
        }

        const handleEvent = (
          ev: Option.Option.Value<ReturnType<typeof ProviderSseEventSchema>>,
        ) => {
          const kind = ev.type

          if (kind === "response.output_text.delta") {
            if (Predicate.isString(ev.delta) && ev.delta !== "") {
              accumulatedText += ev.delta
              emit({ type: "delta", text: ev.delta })
            }

            return
          }

          if (
            kind === "response.web_search_call.in_progress" ||
            kind === "response.web_search_call.searching"
          ) {
            emit({ type: "status", stage: "searching", detail: "Searching the web" })

            return
          }

          if (
            kind === "response.reasoning_summary_text.delta" ||
            kind === "response.reasoning.delta"
          ) {
            emit({ type: "status", stage: "thinking" })

            return
          }

          if (kind === "response.output_text.annotation.added") {
            const ann = ev.annotation

            if (
              ann !== undefined &&
              ann !== null &&
              ann.type === "url_citation" &&
              ann.url !== undefined &&
              ann.url !== null
            ) {
              pushSource(ann.title ?? ann.url, ann.url)
            }

            return
          }

          if (kind === "response.output_item.done") {
            const item = ev.item

            if (item === undefined || item === null) return

            if (item.type === "function_call") {
              const name = item.name ?? ""
              const id = item.call_id ?? item.id ?? `call_${Date.now()}`
              const rawArgs = item.arguments ?? "{}"

              if (name === ANSWER_TOOL) {
                answerToolRaw = rawArgs

                return
              }

              if (!toolByName.has(name)) {
                emittedToolCalls += 1
                emit({ type: "tool_call_raw_error", id, name, raw: rawArgs })

                return
              }

              emittedToolCalls += 1
              const parsedArgs = decodeJsonObject(rawArgs)

              if (Option.isNone(parsedArgs)) {
                emit({ type: "tool_call_raw_error", id, name, raw: rawArgs })
              } else {
                emit({
                  type: "tool_call",
                  id,
                  name,
                  input: parsedArgs.value,
                  readOnly: toolByName.get(name)?.readOnly ?? false,
                })
              }

              return
            }

            if (item.type === "message") {
              for (const part of item.content ?? []) {
                if (part.type === "refusal") {
                  emittedError = true
                  emit({
                    type: "error",
                    code: "refused",
                    message: part.refusal ?? "The model refused to answer",
                    retryable: false,
                  })
                }

                for (const ann of part.annotations ?? []) {
                  if (ann.type === "url_citation" && ann.url !== undefined && ann.url !== null) {
                    pushSource(ann.title ?? ann.url, ann.url)
                  }
                }
              }
            }

            return
          }

          if (kind === "response.failed" || kind === "error") {
            const errPayload: MutableProviderErrorBody = {}

            const pickError = (
              field:
                | string
                | {
                    readonly code?: string | null
                    readonly message?: string | null
                  }
                | null
                | undefined,
            ) => {
              if (field === undefined || field === null) return

              if (Predicate.isString(field)) {
                errPayload.error = field

                return
              }

              const hasCode = field.code !== undefined && field.code !== null
              const hasMessage = field.message !== undefined && field.message !== null

              if (hasCode && hasMessage)
                errPayload.error = { code: field.code, message: field.message }
              else if (hasCode) errPayload.error = { code: field.code }
              else if (hasMessage) errPayload.error = { message: field.message }
              else errPayload.error = {}
            }

            if (
              kind === "response.failed" &&
              ev.response?.error !== undefined &&
              ev.response.error !== null
            ) {
              pickError(ev.response.error)
            } else {
              pickError(ev.error)

              if (ev.detail !== undefined && ev.detail !== null) errPayload.detail = ev.detail

              if (ev.code !== undefined && ev.code !== null) errPayload.code = ev.code

              if (ev.message !== undefined && ev.message !== null) errPayload.message = ev.message
            }

            const mapped = mapProviderError(500, errPayload)

            emittedError = true
            emit({ type: "error", ...mapped })
            completed = true

            return
          }

          if (kind === "response.incomplete") {
            emittedError = true
            emit({
              type: "error",
              code: "stream_interrupted",
              message: "The model stopped before finishing its response",
              retryable: true,
            })
            completed = true

            return
          }

          if (kind === "response.completed") {
            completed = true
            usage = parseUsage(ev.response?.usage, auth.kind === "siwc")
          }
        }

        while (true) {
          const { done, value } = await reader.read()

          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf("\n")

          while (nl !== -1) {
            const line = buffer.slice(0, nl).trim()

            buffer = buffer.slice(nl + 1)

            if (line.startsWith("data: ")) {
              const raw = line.slice(6).trim()

              if (raw !== "" && raw !== "[DONE]") {
                const parsedEv = ProviderSseEventSchema(raw)

                if (Option.isSome(parsedEv)) handleEvent(parsedEv.value)
              }
            }

            nl = buffer.indexOf("\n")
          }
        }

        if (emittedError) {
          controller.close()

          return
        }

        if (!completed) {
          emit({
            type: "error",
            code: "stream_interrupted",
            message: "The AI stream ended before completion",
            retryable: true,
          })
          controller.close()

          return
        }

        if (body.schema !== undefined) {
          const rawJsonText = useAnswerTool
            ? (answerToolRaw ??
              (emittedToolCalls === 0 && accumulatedText.trim() !== ""
                ? accumulatedText
                : undefined))
            : accumulatedText

          if (rawJsonText !== undefined) {
            const parsedJson = decodeJsonFromString(rawJsonText)

            if (Option.isNone(parsedJson)) {
              emit({
                type: "error",
                code: "invalid_output",
                message: "Model output was not valid JSON",
                retryable: true,
              })
              controller.close()

              return
            }

            const checked = normalizeAndValidateSchema(body.schema, parsedJson.value)

            if (!checked.ok) {
              emit({
                type: "error",
                code: "invalid_output",
                message: `Model output did not match schema: ${checked.error}`,
                retryable: true,
              })
              controller.close()

              return
            }

            emit({ type: "step_done", data: checked.data, usage })
            controller.close()

            return
          }
        }

        emit({ type: "step_done", usage })
        controller.close()
      } catch (error) {
        const aborted = signal?.aborted === true

        emit({
          type: "error",
          code: aborted ? "aborted" : "provider_error",
          message: aborted
            ? "Request was cancelled"
            : error instanceof Error
              ? error.message
              : String(error),
          retryable: !aborted,
        })
        controller.close()
      }
    },
  })
}

export const resolveInlineAttachment = (
  input: AiFileInput,
):
  | { readonly kind: "id"; readonly id: string }
  | { readonly kind: "inline"; readonly attachment: ResolvedAttachment }
  | { readonly kind: "too_large" } => {
  if (Predicate.isString(input)) return { kind: "id", id: input }

  if ("id" in input) return { kind: "id", id: input.id }
  const approxBytes = Math.floor((input.data.length * 3) / 4)

  if (approxBytes > MAX_INLINE_FILE_BYTES) return { kind: "too_large" }

  return {
    kind: "inline",
    attachment: {
      mime: input.type,
      dataBase64: input.data,
      name: input.name ?? "attachment",
    },
  }
}

const AiErrorCodeSchema = Schema.Literals([
  "aborted",
  "refused",
  "invalid_output",
  "unsupported_feature",
  "quota_exceeded",
  "context_too_long",
  "stream_interrupted",
  "provider_error",
  "rate_limited",
  "needs_token",
  "needs_consent",
  "not_allowed",
])

const SseFrameSchema = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ type: Schema.Literal("delta"), text: Schema.String }),
      Schema.Struct({ type: Schema.Literal("status"), stage: Schema.String }),
      Schema.Struct({ type: Schema.Literal("source"), title: Schema.String, url: Schema.String }),
      Schema.Struct({
        type: Schema.Literal("tool_call"),
        id: Schema.String,
        name: Schema.String,
        input: Schema.Json,
        readOnly: Schema.Boolean,
      }),
      Schema.Struct({
        type: Schema.Literal("tool_call_raw_error"),
        id: Schema.String,
        name: Schema.String,
        raw: Schema.String,
      }),
      Schema.Struct({
        type: Schema.Literal("step_done"),
        data: Schema.optionalKey(Schema.Json),
        usage: Schema.Struct({
          inputTokens: Schema.Number,
          outputTokens: Schema.Number,
          reasoningTokens: Schema.Number,
          totalTokens: Schema.Number,
          costUsd: Schema.NullOr(Schema.Number),
        }),
      }),
      Schema.Struct({
        type: Schema.Literal("error"),
        code: AiErrorCodeSchema,
        message: Schema.String,
        retryable: Schema.Boolean,
      }),
    ]),
  ),
)

const consumeStepStream = async (
  stream: ReadableStream<Uint8Array>,
): Promise<
  | {
      readonly ok: true
      readonly text: string
      readonly data?: Json
      readonly sources: ReadonlyArray<AiSource>
      readonly toolCalls: ReadonlyArray<{
        readonly id: string
        readonly name: string
        readonly input: Json
        readonly rawError?: string
      }>
      readonly usage: AiUsage
    }
  | {
      readonly ok: false
      readonly code: ErrorCode
      readonly message: string
      readonly retryable: boolean
    }
> => {
  const reader = stream.getReader()
  const dec = new TextDecoder()
  let buf = ""
  let text = ""
  let data: Json | undefined
  let done = false

  let usage: AiUsage = {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    costUsd: null,
  }

  const sources: Array<AiSource> = []
  const toolCalls: Array<{ id: string; name: string; input: Json; rawError?: string }> = []

  while (true) {
    const chunk = await reader.read()

    if (chunk.done) break
    buf += dec.decode(chunk.value, { stream: true })
    let nl = buf.indexOf("\n")

    while (nl !== -1) {
      const line = buf.slice(0, nl).trim()

      buf = buf.slice(nl + 1)

      if (line.startsWith("data: ")) {
        const frame = SseFrameSchema(line.slice(6))

        if (Option.isSome(frame)) {
          const ev = frame.value

          if (ev.type === "delta") text += ev.text
          else if (ev.type === "source") sources.push({ title: ev.title, url: ev.url })
          else if (ev.type === "tool_call")
            toolCalls.push({ id: ev.id, name: ev.name, input: ev.input })
          else if (ev.type === "tool_call_raw_error")
            toolCalls.push({
              id: ev.id,
              name: ev.name,
              input: {},
              rawError: `Invalid tool arguments: not valid JSON (${ev.raw})`,
            })
          else if (ev.type === "step_done") {
            done = true
            data = ev.data
            usage = ev.usage
          } else if (ev.type === "error") {
            return { ok: false, code: ev.code, message: ev.message, retryable: ev.retryable }
          }
        }
      }

      nl = buf.indexOf("\n")
    }
  }

  if (!done) {
    return {
      ok: false,
      code: "stream_interrupted",
      message: "The AI stream ended before completion",
      retryable: true,
    }
  }

  return data === undefined
    ? { ok: true, text, sources, toolCalls, usage }
    : { ok: true, text, data, sources, toolCalls, usage }
}

type MutableStepBody = {
  messages: ReadonlyArray<AiMessage>
  step: number
  system?: string
  schema?: JsonSchema
  functions?: ReadonlyArray<string>
  toolChoice?: string
  webSearch?: boolean
  tier?: AiTier
  model?: string
}

/**
 * Run a full buffered multi-step AI call (used by `ctx.ai.run` inside server functions).
 */
export const runAiBuffered = Effect.fn("ai.runBuffered")(function* <RTool, RAway = never>(p: {
  readonly cfg: AiRuntimeConfig
  readonly auth: ResolvedAiAuth
  readonly body: AiFunctionBody
  readonly tools: ReadonlyArray<AiFunctionTool>
  readonly attachmentsByMessage: ReadonlyMap<number, ReadonlyArray<ResolvedAttachment>>
  readonly runTool: (
    name: string,
    input: Json,
  ) => Effect.Effect<{ readonly ok: boolean; readonly value: Json }, never, RTool>
  readonly away?: <A>(eff: Effect.Effect<A>) => Effect.Effect<A, never, RAway>
}) {
  const maxSteps = Math.min(Math.max(p.body.maxSteps ?? 5, 1), 20)

  const firstUser: AiMessage =
    p.body.files === undefined
      ? { role: "user", content: p.body.prompt ?? "" }
      : { role: "user", content: p.body.prompt ?? "", files: p.body.files }

  const history: Array<AiMessage> =
    p.body.messages !== undefined ? [...p.body.messages] : [firstUser]

  const newMessages: Array<AiMessage> = []
  const allSources: Array<AiSource> = []

  const allCalls: Array<{
    readonly id: string
    readonly name: string
    readonly input: Json
    readonly result: Json
    readonly isError: boolean
  }> = []

  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let totalTokens = 0
  let costUsd: number | null = p.auth.kind === "siwc" || p.auth.kind === "stub" ? 0 : null
  let currentToolChoice = p.body.toolChoice

  for (let step = 0; step < maxSteps; step += 1) {
    const stepBody: MutableStepBody = { messages: history, step }

    if (p.body.system !== undefined) stepBody.system = p.body.system

    if (p.body.schema !== undefined) stepBody.schema = p.body.schema

    if (p.body.functions !== undefined) stepBody.functions = p.body.functions

    if (currentToolChoice !== undefined) stepBody.toolChoice = currentToolChoice

    if (p.body.webSearch !== undefined) stepBody.webSearch = p.body.webSearch

    if (p.body.tier !== undefined) stepBody.tier = p.body.tier

    if (p.body.model !== undefined) stepBody.model = p.body.model

    const stepEff = Effect.promise(() =>
      consumeStepStream(
        streamAiStep({
          cfg: p.cfg,
          auth: p.auth,
          body: stepBody,
          tools: p.tools,
          attachmentsByMessage: p.attachmentsByMessage,
        }),
      ),
    )

    const res = yield* p.away !== undefined ? p.away(stepEff) : stepEff

    if (!res.ok) return res

    inputTokens += res.usage.inputTokens
    outputTokens += res.usage.outputTokens
    reasoningTokens += res.usage.reasoningTokens
    totalTokens += res.usage.totalTokens

    if (res.usage.costUsd === null) costUsd = null

    for (const s of res.sources) allSources.push(s)

    const assistantMsg: AiMessage =
      res.toolCalls.length > 0
        ? {
            role: "assistant",
            content: res.text,
            calls: res.toolCalls.map((c) => ({ id: c.id, name: c.name, input: c.input })),
          }
        : { role: "assistant", content: res.text }

    history.push(assistantMsg)
    newMessages.push(assistantMsg)

    if (res.toolCalls.length === 0) {
      const totalUsage: AiUsage = {
        inputTokens,
        outputTokens,
        reasoningTokens,
        totalTokens,
        costUsd,
      }

      return res.data === undefined
        ? {
            ok: true as const,
            text: res.text,
            sources: allSources,
            calls: allCalls,
            messages: newMessages,
            usage: totalUsage,
          }
        : {
            ok: true as const,
            text: res.text,
            data: res.data,
            sources: allSources,
            calls: allCalls,
            messages: newMessages,
            usage: totalUsage,
          }
    }

    if (currentToolChoice !== undefined && currentToolChoice !== "auto") currentToolChoice = "auto"

    for (const call of res.toolCalls) {
      let result: Json
      let isError: boolean

      if (call.rawError !== undefined) {
        result = { error: call.rawError }
        isError = true
      } else {
        const ran = yield* p.runTool(call.name, call.input)

        result = ran.value
        isError = !ran.ok
      }

      allCalls.push({ id: call.id, name: call.name, input: call.input, result, isError })

      const toolMsg: AiMessage = {
        role: "tool",
        callId: call.id,
        name: call.name,
        result,
        isError,
      }

      history.push(toolMsg)
      newMessages.push(toolMsg)
    }
  }

  return {
    ok: false as const,
    code: "provider_error" as const,
    message: `AI loop reached maxSteps (${maxSteps}) without finishing`,
    retryable: false,
  }
})

export const apiKeyFromConfig = (cfg: AiRuntimeConfig): string | null =>
  Option.match(cfg.apiKey, {
    onNone: () => null,
    onSome: (k) => {
      const val = Redacted.value(k).trim()

      return val === "" ? null : val
    },
  })
