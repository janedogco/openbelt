// AI provider catalog, OpenRouter OAuth PKCE, and BYOK key validation.
import { createHash, randomBytes } from "node:crypto"
import { lookup } from "node:dns/promises"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import { privateAddress } from "@openbelt/runtime/egress"
import { type Reach, urlProblem } from "../connections/upstream.ts"

export const AiPickerProviderIdSchema = Schema.Literals([
  "openrouter",
  "opencode",
  "openai",
  "anthropic",
  "gemini",
  "custom",
])

export type AiPickerProviderId = typeof AiPickerProviderIdSchema.Type

export const AiProviderIdSchema = Schema.Literals([
  "openrouter",
  "opencode",
  "openai",
  "anthropic",
  "gemini",
  "custom",
  "chatgpt",
])

export type AiProviderId = typeof AiProviderIdSchema.Type

export const AiScopeSchema = Schema.Literals(["personal", "workspace"])

export type AiScope = typeof AiScopeSchema.Type

/** Reserved owner key in `ai_credentials` for workspace-shared AI credentials (cannot collide with any email). */
export const WORKSPACE_AI_OWNER = "__workspace__"

export const OPENROUTER_DEFAULT_AUTH_BASE = "https://openrouter.ai"

export const OPENROUTER_DEFAULT_API_BASE = "https://openrouter.ai/api/v1"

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

const PROVIDER_BY_ID: Readonly<Record<AiPickerProviderId, AiProviderMeta>> = {
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    tag: "Sign in",
    authKind: "oauth",
    defaultBaseUrl: OPENROUTER_DEFAULT_API_BASE,
    keyUrl: "https://openrouter.ai/settings/keys",
    keyUrlLabel: "openrouter.ai/settings/keys",
    keyPlaceholder: "sk-or-v1-…",
    manageUrl: "https://openrouter.ai/settings/keys",
    defaultModels: {
      fast: "openai/gpt-6.1-terra",
      balanced: "openai/gpt-6.1-sol",
      deep: "openai/gpt-6-astra",
      studio: "openai/gpt-6-luna",
    },
    capabilities: { vision: true, pdf: true, webSearch: true },
  },
  opencode: {
    id: "opencode",
    name: "OpenCode Go",
    tag: "API key",
    authKind: "api_key",
    defaultBaseUrl: "https://opencode.ai/inference/go/openai/v1",
    keyUrl: "https://opencode.ai/auth",
    keyUrlLabel: "opencode.ai/auth",
    keyPlaceholder: "sk-…",
    manageUrl: "https://opencode.ai/auth",
    defaultModels: {
      fast: "glm-5.3-flash",
      balanced: "glm-5.3",
      deep: "kimi-k3.1-pro",
      studio: "gpt-6-luna",
    },
    capabilities: { vision: true, pdf: false, webSearch: false },
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    tag: "API key",
    authKind: "api_key",
    defaultBaseUrl: "https://api.openai.com/v1",
    keyUrl: "https://platform.openai.com/api-keys",
    keyUrlLabel: "platform.openai.com/api-keys",
    keyPlaceholder: "sk-…",
    manageUrl: "https://platform.openai.com/usage",
    defaultModels: {
      fast: "gpt-6.1-terra",
      balanced: "gpt-6.1-sol",
      deep: "gpt-6-astra",
      studio: "gpt-6-luna",
    },
    capabilities: { vision: true, pdf: true, webSearch: true },
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    tag: "API key",
    authKind: "api_key",
    defaultBaseUrl: "https://api.anthropic.com",
    keyUrl: "https://console.anthropic.com/settings/keys",
    keyUrlLabel: "console.anthropic.com",
    keyPlaceholder: "sk-ant-…",
    manageUrl: "https://console.anthropic.com/settings/usage",
    defaultModels: {
      fast: "claude-haiku-5-5",
      balanced: "claude-sonnet-5-5",
      deep: "claude-opus-5-5",
      studio: "claude-sonnet-5-5",
    },
    capabilities: { vision: true, pdf: false, webSearch: false },
  },
  gemini: {
    id: "gemini",
    name: "Gemini",
    tag: "API key",
    authKind: "api_key",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    keyUrl: "https://aistudio.google.com/apikey",
    keyUrlLabel: "aistudio.google.com/apikey",
    keyPlaceholder: "AIza…",
    manageUrl: "https://aistudio.google.com/apikey",
    defaultModels: {
      fast: "gemini-flash-latest",
      balanced: "gemini-pro-latest",
      deep: "gemini-4-argon",
      studio: "gemini-pro-latest",
    },
    capabilities: { vision: true, pdf: false, webSearch: false },
  },
  custom: {
    id: "custom",
    name: "Other",
    tag: "Base URL",
    authKind: "api_key",
    defaultBaseUrl: "",
    keyUrl: null,
    keyUrlLabel: null,
    keyPlaceholder: "Optional API key",
    manageUrl: null,
    defaultModels: {
      fast: "gpt-6.1-terra",
      balanced: "gpt-6.1-sol",
      deep: "gpt-6-astra",
      studio: "gpt-6-luna",
    },
    capabilities: { vision: true, pdf: false, webSearch: false },
  },
}

export const AI_PROVIDERS: ReadonlyArray<AiProviderMeta> = [
  PROVIDER_BY_ID.openrouter,
  PROVIDER_BY_ID.opencode,
  PROVIDER_BY_ID.openai,
  PROVIDER_BY_ID.anthropic,
  PROVIDER_BY_ID.gemini,
  PROVIDER_BY_ID.custom,
]

export const aiProviderMeta = (id: AiPickerProviderId): AiProviderMeta => PROVIDER_BY_ID[id]

export const aiProviderName = (id: AiProviderId): string => {
  if (id === "chatgpt") return "ChatGPT"

  return aiProviderMeta(id).name
}

export const aiProviderManageUrl = (id: AiProviderId): string | null => {
  if (id === "chatgpt") return "https://chatgpt.com/settings/usage"

  return aiProviderMeta(id).manageUrl
}

export const maskApiKey = (key: string): string => {
  const trimmed = key.trim()

  if (trimmed === "") return ""

  if (trimmed.length <= 10) return `${trimmed.slice(0, 3)}…`

  return `${trimmed.slice(0, 10)}…${trimmed.slice(-3)}`
}

export type StoredAiMeta = {
  readonly limit?: number | null
  readonly limitRemaining?: number | null
  readonly usage?: number | null
}

const StoredAiMetaSchema = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      limit: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      limitRemaining: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      usage: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    }),
  ),
)

export const parseStoredAiMeta = (raw: string | null | undefined): StoredAiMeta | null => {
  if (raw === null || raw === undefined || raw === "") return null

  return Option.getOrNull(StoredAiMetaSchema(raw))
}

export const formatCreditSummary = (meta: StoredAiMeta | null): string | null => {
  if (meta === null) return null

  const rem = meta.limitRemaining
  const lim = meta.limit

  if (rem !== null && rem !== undefined && lim !== null && lim !== undefined && lim > 0) {
    return `$${rem.toFixed(2)} of $${lim.toFixed(2)} left`
  }

  if (rem !== null && rem !== undefined) return `$${rem.toFixed(2)} left`

  return null
}

// ---------------------------------------------------------------------------
// OpenRouter OAuth PKCE
// ---------------------------------------------------------------------------

export const openRouterPkce = () => {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const state = randomBytes(24).toString("base64url")

  return { verifier, challenge, state }
}

export const openRouterAuthorizeUrl = (p: {
  readonly authBase: string
  readonly callbackUrl: string
  readonly challenge: string
}): string => {
  const base = p.authBase.replace(/\/+$/, "")
  const url = new URL(`${base}/auth`)

  url.searchParams.set("callback_url", p.callbackUrl)
  url.searchParams.set("code_challenge", p.challenge)
  url.searchParams.set("code_challenge_method", "S256")

  return url.toString()
}

const OpenRouterExchangeSchema = Schema.decodeUnknownOption(
  Schema.Struct({
    key: Schema.String,
  }),
)

const OpenRouterKeyInfoSchema = Schema.decodeUnknownOption(
  Schema.Struct({
    data: Schema.Struct({
      label: Schema.optionalKey(Schema.NullOr(Schema.String)),
      limit: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      limit_remaining: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      usage: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    }),
  }),
)

export const openRouterExchangeCode = async (p: {
  readonly apiBase: string
  readonly code: string
  readonly verifier: string
}): Promise<
  { readonly ok: true; readonly apiKey: string } | { readonly ok: false; readonly error: string }
> => {
  const base = p.apiBase.replace(/\/+$/, "")

  const res = await fetch(`${base}/auth/keys`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      code: p.code,
      code_verifier: p.verifier,
      code_challenge_method: "S256",
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)

  if (res === null) return { ok: false, error: "Could not reach OpenRouter to finish sign-in" }
  const raw: unknown = await res.json().catch(() => null)

  if (!res.ok) return { ok: false, error: `OpenRouter token exchange answered HTTP ${res.status}` }

  const parsed = OpenRouterExchangeSchema(raw)

  if (Option.isNone(parsed) || parsed.value.key.trim() === "")
    return { ok: false, error: "OpenRouter did not return an API key" }

  return { ok: true, apiKey: parsed.value.key.trim() }
}

export const openRouterKeyInfo = async (p: {
  readonly apiBase: string
  readonly apiKey: string
}): Promise<{
  readonly ok: boolean
  readonly status: number
  readonly label: string | null
  readonly meta: StoredAiMeta | null
}> => {
  const base = p.apiBase.replace(/\/+$/, "")

  const res = await fetch(`${base}/key`, {
    method: "GET",
    headers: {
      authorization: `Bearer ${p.apiKey}`,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)

  if (res === null) return { ok: false, status: 0, label: null, meta: null }

  if (!res.ok) return { ok: false, status: res.status, label: null, meta: null }

  const raw: unknown = await res.json().catch(() => null)
  const parsed = OpenRouterKeyInfoSchema(raw)

  if (Option.isNone(parsed)) return { ok: true, status: res.status, label: null, meta: null }

  const d = parsed.value.data

  return {
    ok: true,
    status: res.status,
    label: d.label ?? null,
    meta: {
      limit: d.limit ?? null,
      limitRemaining: d.limit_remaining ?? null,
      usage: d.usage ?? null,
    },
  }
}

// ---------------------------------------------------------------------------
// BYOK key + custom endpoint live validation and SSRF-safe fetch
// ---------------------------------------------------------------------------

const LOCAL_HOST_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"])

/** Check that a custom AI endpoint URL is allowed by OpenBelt's outbound reach rules and resolves only to public IPs. */
const checkCustomAiUrl = async (url: string, reach: Reach): Promise<string | undefined> => {
  const problem = urlProblem(url, reach, "connection")

  if (problem !== undefined) return problem

  const host = new URL(url).hostname

  if (LOCAL_HOST_NAMES.has(host) || /^[\d.]+$/.test(host) || host.startsWith("[")) return undefined

  const addresses = await Promise.race([
    lookup(host, { all: true }).catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000)),
  ])

  if (addresses === null || addresses.length === 0) {
    return `couldn't look up ${host}, so OpenBelt can't verify it is a public host`
  }

  const inside = addresses.find((a) => privateAddress(a.address))

  if (inside !== undefined) {
    return `${host} points at ${inside.address}, a private or local address, which OpenBelt doesn't send to`
  }

  return undefined
}

/**
 * Fetch wrapper for custom OpenAI-compatible AI endpoints: enforces OpenBelt's outbound reach/DNS rules,
 * refuses HTTP redirects (closing redirect-based SSRF), and strips Authorization for keyless endpoints.
 */
export const createSafeCustomFetch = (
  reach: Reach,
  opts: { readonly stripAuth: boolean },
): typeof globalThis.fetch =>
  Object.assign(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const targetUrl = Predicate.isString(input)
        ? input
        : input instanceof URL
          ? input.href
          : input.url

      const problem = await checkCustomAiUrl(targetUrl, reach)

      if (problem !== undefined) throw new Error(problem)

      const headers = new Headers(input instanceof Request ? input.headers : undefined)

      if (init?.headers !== undefined) {
        new Headers(init.headers).forEach((value, name) => {
          headers.set(name, value)
        })
      }

      if (opts.stripAuth) headers.delete("authorization")

      const res = await fetch(input, { ...init, headers, redirect: "manual" })

      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {})
        throw new Error("The endpoint redirected; enter the direct API base URL")
      }

      return res
    },
    { preconnect: fetch.preconnect },
  )

export const normalizeProviderBaseUrl = (
  provider: Exclude<AiPickerProviderId, "openrouter">,
  rawBaseUrl: string | undefined,
):
  | { readonly ok: true; readonly baseUrl: string }
  | { readonly ok: false; readonly error: string } => {
  const trimmed = (rawBaseUrl ?? "").trim().replace(/\/+$/, "")

  if (provider === "custom") {
    if (trimmed === "")
      return { ok: false, error: "Enter a base URL (for example, https://api.example.com/v1)" }

    if (!URL.canParse(trimmed))
      return { ok: false, error: "Enter a valid http:// or https:// base URL" }

    const parsed = new URL(trimmed)

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return { ok: false, error: "Base URL must start with https:// or http://" }

    return { ok: true, baseUrl: trimmed }
  }

  if (trimmed !== "") {
    return {
      ok: false,
      error: `${aiProviderName(provider)} uses its official endpoint; choose Other for a custom URL`,
    }
  }

  return { ok: true, baseUrl: aiProviderMeta(provider).defaultBaseUrl }
}

export const validateAiProviderKey = async (p: {
  readonly provider: Exclude<AiPickerProviderId, "openrouter">
  readonly apiKey: string
  readonly baseUrl: string
  readonly reach: Reach
}): Promise<
  | {
      readonly ok: true
      readonly label: string
      readonly meta: StoredAiMeta | null
    }
  | { readonly ok: false; readonly error: string }
> => {
  const key = p.apiKey.trim()
  const base = p.baseUrl.replace(/\/+$/, "")

  if (p.provider !== "custom" && key === "") {
    return { ok: false, error: `Paste your ${aiProviderName(p.provider)} API key` }
  }

  if (p.provider === "openai") {
    const res = await fetch(`${base}/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)

    if (res === null) return { ok: false, error: "Could not reach OpenAI to verify that key" }

    if (res.status === 401 || res.status === 403)
      return { ok: false, error: "OpenAI rejected that API key" }

    if (!res.ok) return { ok: false, error: `OpenAI answered HTTP ${res.status}` }

    return { ok: true, label: maskApiKey(key), meta: null }
  }

  if (p.provider === "anthropic") {
    const res = await fetch(`${base}/v1/models`, {
      method: "GET",
      headers: {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        accept: "application/json",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)

    if (res === null) return { ok: false, error: "Could not reach Anthropic to verify that key" }

    if (res.status === 401 || res.status === 403)
      return { ok: false, error: "Anthropic rejected that API key" }

    if (!res.ok) return { ok: false, error: `Anthropic answered HTTP ${res.status}` }

    return { ok: true, label: maskApiKey(key), meta: null }
  }

  if (p.provider === "gemini") {
    const res = await fetch(`${base}/models`, {
      method: "GET",
      headers: { "x-goog-api-key": key, accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)

    if (res === null)
      return { ok: false, error: "Could not reach Google Gemini to verify that key" }

    if (res.status === 400 || res.status === 401 || res.status === 403)
      return { ok: false, error: "Google Gemini rejected that API key" }

    if (!res.ok) return { ok: false, error: `Google Gemini answered HTTP ${res.status}` }

    return { ok: true, label: maskApiKey(key), meta: null }
  }

  if (p.provider === "opencode") {
    const res = await fetch(`${base}/models`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${key}`,
        accept: "application/json",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)

    if (res === null) return { ok: false, error: "Could not reach OpenCode Go to verify that key" }

    if (res.status === 401 || res.status === 403)
      return { ok: false, error: "OpenCode Go rejected that API key" }

    if (res.status === 402)
      return { ok: false, error: "OpenCode Go reports no active subscription or quota" }

    if (!res.ok) return { ok: false, error: `OpenCode Go answered HTTP ${res.status}` }

    return { ok: true, label: maskApiKey(key), meta: null }
  }

  // custom OpenAI-compatible endpoint
  const headers = new Headers({ accept: "application/json" })

  if (key !== "") headers.set("authorization", `Bearer ${key}`)

  const safeFetch = createSafeCustomFetch(p.reach, { stripAuth: key === "" })

  let res: Response

  try {
    res = await safeFetch(`${base}/models`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(10_000),
    })
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error && err.message !== "" ? err.message : `Could not reach ${base}`,
    }
  }

  if (res.status === 401 || res.status === 403)
    return { ok: false, error: "The endpoint rejected that API key" }

  if (res.status >= 500) return { ok: false, error: `The endpoint answered HTTP ${res.status}` }

  const hostLabel = new URL(base).host

  return {
    ok: true,
    label: key === "" ? hostLabel : `${hostLabel} · ${maskApiKey(key)}`,
    meta: null,
  }
}
