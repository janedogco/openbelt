// AI provider catalog, OpenRouter OAuth PKCE, and BYOK key validation.
import { createHash, randomBytes } from "node:crypto"
import { lookup } from "node:dns/promises"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import { privateAddress } from "@openbelt/runtime/egress"
import {
  aiProviderName,
  aiProviderNeedsBaseUrl,
  findAiProviderMeta,
  type AiPickerProviderId,
  type AiProviderId,
  type StoredAiMeta,
} from "../../../../lib/ai-shared.ts"
import { type Reach, urlProblem } from "../../../../lib/upstream-egress.ts"

/** Reserved owner key in `ai_credentials` for workspace-shared AI credentials (cannot collide with any email). */
export const WORKSPACE_AI_OWNER = "__workspace__"

const BUILTIN_OFFICIAL_AI_PROVIDERS = new Set<string>([
  "openrouter",
  "openai",
  "anthropic",
  "gemini",
  "opencode",
])

/** True for `"custom"` and non-built-in plugin AI providers whose endpoints must pass outbound reach/redirect checks. */
export const usesSafeCustomAiFetch = (provider: AiPickerProviderId): boolean =>
  !BUILTIN_OFFICIAL_AI_PROVIDERS.has(provider)

export const aiProviderManageUrl = (id: AiProviderId): string | null => {
  if (id === "chatgpt") return "https://chatgpt.com/settings/usage"

  return findAiProviderMeta(id)?.manageUrl ?? null
}

export const maskApiKey = (key: string): string => {
  const trimmed = key.trim()

  if (trimmed === "") return ""

  if (trimmed.length <= 10) return `${trimmed.slice(0, 3)}…`

  return `${trimmed.slice(0, 10)}…${trimmed.slice(-3)}`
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
  const meta = findAiProviderMeta(provider)

  if (meta === undefined) {
    return { ok: false, error: `Unknown AI provider "${provider}"` }
  }

  if (aiProviderNeedsBaseUrl(meta)) {
    if (trimmed === "")
      return { ok: false, error: "Enter a base URL (for example, https://api.example.com/v1)" }

    if (!URL.canParse(trimmed))
      return { ok: false, error: "Enter a valid http:// or https:// base URL" }

    const parsed = new URL(trimmed)

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return { ok: false, error: "Base URL must start with https:// or http://" }

    if (parsed.username !== "" || parsed.password !== "")
      return { ok: false, error: "Base URL must not include a username or password" }

    return { ok: true, baseUrl: trimmed }
  }

  if (trimmed !== "") {
    return {
      ok: false,
      error: `${aiProviderName(provider)} uses its official endpoint; choose Other for a custom URL`,
    }
  }

  return { ok: true, baseUrl: meta.defaultBaseUrl }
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
