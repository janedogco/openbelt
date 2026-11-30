import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  SIWC_MANAGE_URL,
  apiKeyFromConfig,
  siwcAuthorizeUrl,
  siwcExchangeCode,
  siwcPkce,
  siwcRevokeToken,
} from "../../ai/index.ts"
import {
  AiPickerProviderIdSchema,
  WORKSPACE_AI_OWNER,
  aiProviderManageUrl,
  maskApiKey,
  normalizeProviderBaseUrl,
  openRouterAuthorizeUrl,
  openRouterExchangeCode,
  openRouterKeyInfo,
  openRouterPkce,
  parseStoredAiMeta,
  validateAiProviderKey,
  type AiPickerProviderId,
  type AiProviderId,
  type AiScope,
} from "../../ai/providers.ts"
import type { Viewer } from "@openbelt/model"
import type { WorkspaceBase } from "./context.ts"

type StoredAiSummary = {
  readonly provider: AiProviderId
  readonly label: string | null
  readonly email: string | null
  readonly baseUrl: string | null
  readonly model: string | null
  readonly manageUrl: string | null
  readonly creditRemaining: number | null
  readonly creditLimit: number | null
  readonly updated: string
}

const decodePickerProvider = Schema.decodeUnknownOption(AiPickerProviderIdSchema)

export const openWorkspaceAuthAiConnect = (base: WorkspaceBase) => {
  const { sql, config, aiSealer, people } = base
  const { aiConfig } = config

  const readStoredSummary = Effect.fnUntraced(function* (
    ownerKey: string,
    allowChatgpt: boolean,
  ): Effect.fn.Return<StoredAiSummary | null, never, Runtime.HoldingTurn> {
    const [row] = yield* (yield* sql.exec<{
      provider: string
      email: string | null
      base_url: string | null
      model: string | null
      label: string | null
      meta: string | null
      updated: string
    }>(
      "SELECT provider, email, base_url, model, label, meta, updated FROM ai_credentials WHERE person = ?",
      ownerKey,
    )).toArray()

    if (row === undefined) return null

    if (row.provider === "chatgpt") {
      if (!allowChatgpt) return null

      return {
        provider: "chatgpt",
        label: row.email,
        email: row.email,
        baseUrl: null,
        model: null,
        manageUrl: SIWC_MANAGE_URL,
        creditRemaining: null,
        creditLimit: null,
        updated: row.updated,
      }
    }

    const parsedProvider = decodePickerProvider(row.provider)

    if (Option.isNone(parsedProvider)) return null

    const parsedMeta = parseStoredAiMeta(row.meta)

    return {
      provider: parsedProvider.value,
      label: row.label,
      email: row.email,
      baseUrl: row.base_url,
      model: row.model,
      manageUrl: aiProviderManageUrl(parsedProvider.value),
      creditRemaining: parsedMeta?.limitRemaining ?? null,
      creditLimit: parsedMeta?.limit ?? null,
      updated: row.updated,
    }
  })

  const aiConnectInfo = Effect.fn("WorkspaceDO.aiConnectInfo")(function* (viewer: Viewer | null) {
    if (viewer === null) return { ok: false as const }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member") return { ok: false as const }
    const person = admission.person.email
    const admin = admission.person.role === "admin"
    const chatgptEnabled = aiConfig.chatgpt === "on"

    const personal = yield* readStoredSummary(person, chatgptEnabled)
    const workspace = yield* readStoredSummary(WORKSPACE_AI_OWNER, false)
    const active = personal ?? workspace

    return {
      ok: true as const,
      person,
      admin,
      chatgptEnabled,
      personal,
      workspace,
      connected: active !== null,
      chatgptEmail: personal?.provider === "chatgpt" ? personal.email : null,
      updated: active?.updated ?? null,
      apiKeyConfigured: apiKeyFromConfig(aiConfig) !== null,
      stub: aiConfig.stub === "on",
      manageUrl: active?.manageUrl ?? SIWC_MANAGE_URL,
    }
  })

  const aiOpenRouterStart = Effect.fn("WorkspaceDO.aiOpenRouterStart")(function* (
    viewer: Viewer | null,
    scope: AiScope,
    callbackBaseUrl: string,
    returnTo: string,
  ) {
    if (viewer === null) return { ok: false as const, error: "Sign in to this workspace first" }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return { ok: false as const, error: "Only workspace members can connect AI" }

    if (scope === "workspace" && admission.person.role !== "admin")
      return { ok: false as const, error: "Only workspace admins can configure workspace AI" }

    const person = admission.person.email
    const pkce = openRouterPkce()
    const callbackUrl = `${callbackBaseUrl.replace(/\/+$/, "")}/${pkce.state}`

    yield* sql.exec("DELETE FROM ai_pending WHERE created < ?", Date.now() - 15 * 60_000)
    yield* sql.exec(
      `INSERT INTO ai_pending (state, person, verifier, nonce, redirect_uri, client_id, host_id, return_to, created, provider, scope)
       VALUES (?, ?, ?, '', ?, NULL, '', ?, ?, 'openrouter', ?)`,
      pkce.state,
      person,
      pkce.verifier,
      callbackUrl,
      returnTo,
      Date.now(),
      scope,
    )

    const authorizeUrl = openRouterAuthorizeUrl({
      authBase: aiConfig.openrouterAuthUrl,
      callbackUrl,
      challenge: pkce.challenge,
    })

    return { ok: true as const, authorizeUrl, state: pkce.state }
  })

  const aiOpenRouterFinish = Effect.fn("WorkspaceDO.aiOpenRouterFinish")(function* (
    viewer: Viewer | null,
    params: { readonly code: string; readonly state: string },
  ) {
    if (viewer === null) return { ok: false as const, error: "Sign in to this workspace first" }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return { ok: false as const, error: "Only workspace members can connect AI" }
    const person = admission.person.email

    const [pending] = yield* (yield* sql.exec<{
      state: string
      person: string
      verifier: string
      return_to: string
      created: number
      scope: string
    }>(
      "SELECT state, person, verifier, return_to, created, scope FROM ai_pending WHERE state = ? AND person = ? AND provider = 'openrouter'",
      params.state,
      person,
    )).toArray()

    if (pending === undefined)
      return { ok: false as const, error: "Sign-in state expired or did not match; start again" }

    yield* sql.exec("DELETE FROM ai_pending WHERE state = ?", params.state)

    if (Date.now() - pending.created > 15 * 60_000)
      return { ok: false as const, error: "Sign-in session expired; start again" }

    const scope: AiScope = pending.scope === "workspace" ? "workspace" : "personal"

    if (scope === "workspace" && admission.person.role !== "admin")
      return { ok: false as const, error: "Only workspace admins can configure workspace AI" }

    const exchanged = yield* Runtime.away(
      Effect.promise(() =>
        openRouterExchangeCode({
          apiBase: aiConfig.openrouterApiUrl,
          code: params.code,
          verifier: pending.verifier,
        }),
      ),
    )

    if (!exchanged.ok) return { ok: false as const, error: exchanged.error }

    const keyInfo = yield* Runtime.away(
      Effect.promise(() =>
        openRouterKeyInfo({
          apiBase: aiConfig.openrouterApiUrl,
          apiKey: exchanged.apiKey,
        }),
      ),
    )

    const ownerKey = scope === "workspace" ? WORKSPACE_AI_OWNER : person
    const sealed = yield* aiSealer.seal(exchanged.apiKey, ownerKey)
    const label = keyInfo.label ?? maskApiKey(exchanged.apiKey)
    const metaJson = keyInfo.meta !== null ? JSON.stringify(keyInfo.meta) : null

    yield* sql.exec(
      `INSERT INTO ai_credentials (person, provider, client_id, host_id, email, scopes, access_token, refresh_token, expires_at, updated, base_url, model, label, meta)
       VALUES (?, 'openrouter', '', '', NULL, '', ?, '', 0, ?, ?, NULL, ?, ?)
       ON CONFLICT(person) DO UPDATE SET
         provider = 'openrouter',
         client_id = '',
         host_id = '',
         email = NULL,
         scopes = '',
         access_token = excluded.access_token,
         refresh_token = '',
         expires_at = 0,
         updated = excluded.updated,
         base_url = excluded.base_url,
         model = NULL,
         label = excluded.label,
         meta = excluded.meta`,
      ownerKey,
      sealed,
      new Date().toISOString(),
      aiConfig.openrouterApiUrl.replace(/\/+$/, ""),
      label,
      metaJson,
    )

    return { ok: true as const, scope, label, returnTo: pending.return_to }
  })

  const aiKeySave = Effect.fn("WorkspaceDO.aiKeySave")(function* (
    viewer: Viewer | null,
    params: {
      readonly scope: AiScope
      readonly provider: AiPickerProviderId
      readonly apiKey: string
      readonly baseUrl?: string | undefined
      readonly model?: string | undefined
    },
  ) {
    if (viewer === null) return { ok: false as const, error: "Sign in to this workspace first" }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return { ok: false as const, error: "Only workspace members can connect AI" }

    if (params.scope === "workspace" && admission.person.role !== "admin")
      return { ok: false as const, error: "Only workspace admins can configure workspace AI" }

    if (params.provider === "openrouter") {
      return { ok: false as const, error: "Connect OpenRouter with Sign in on /_ai/connect" }
    }

    const provider = params.provider

    const normalizedBase = normalizeProviderBaseUrl(provider, params.baseUrl)

    if (!normalizedBase.ok) return { ok: false as const, error: normalizedBase.error }

    const trimmedModel = (params.model ?? "").trim()
    const model = trimmedModel === "" ? null : trimmedModel

    if (provider === "custom" && model === null) {
      return { ok: false as const, error: "Enter a model name for this endpoint" }
    }

    const validated = yield* Runtime.away(
      Effect.promise(() =>
        validateAiProviderKey({
          provider,
          apiKey: params.apiKey,
          baseUrl: normalizedBase.baseUrl,
          reach: config.reach,
        }),
      ),
    )

    if (!validated.ok) return { ok: false as const, error: validated.error }

    const ownerKey = params.scope === "workspace" ? WORKSPACE_AI_OWNER : admission.person.email
    const cleanKey = params.apiKey.trim()
    const sealed = cleanKey === "" ? "" : yield* aiSealer.seal(cleanKey, ownerKey)
    const metaJson = validated.meta !== null ? JSON.stringify(validated.meta) : null

    yield* sql.exec(
      `INSERT INTO ai_credentials (person, provider, client_id, host_id, email, scopes, access_token, refresh_token, expires_at, updated, base_url, model, label, meta)
       VALUES (?, ?, '', '', NULL, '', ?, '', 0, ?, ?, ?, ?, ?)
       ON CONFLICT(person) DO UPDATE SET
         provider = excluded.provider,
         client_id = '',
         host_id = '',
         email = NULL,
         scopes = '',
         access_token = excluded.access_token,
         refresh_token = '',
         expires_at = 0,
         updated = excluded.updated,
         base_url = excluded.base_url,
         model = excluded.model,
         label = excluded.label,
         meta = excluded.meta`,
      ownerKey,
      params.provider,
      sealed,
      new Date().toISOString(),
      normalizedBase.baseUrl,
      model,
      validated.label,
      metaJson,
    )

    return {
      ok: true as const,
      scope: params.scope,
      provider: params.provider,
      label: validated.label,
    }
  })

  const aiDisconnect = Effect.fn("WorkspaceDO.aiDisconnect")(function* (
    viewer: Viewer | null,
    scope: AiScope,
  ) {
    if (viewer === null) return { ok: false as const }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member") return { ok: false as const }

    if (scope === "workspace" && admission.person.role !== "admin") return { ok: false as const }

    const ownerKey = scope === "workspace" ? WORKSPACE_AI_OWNER : admission.person.email

    const [row] = yield* (yield* sql.exec<{
      provider: string
      client_id: string
      refresh_token: string
    }>(
      "SELECT provider, client_id, refresh_token FROM ai_credentials WHERE person = ?",
      ownerKey,
    )).toArray()

    yield* sql.exec("DELETE FROM ai_credentials WHERE person = ?", ownerKey)

    if (scope === "personal")
      yield* sql.exec("DELETE FROM ai_pending WHERE person = ? AND scope = 'personal'", ownerKey)
    else yield* sql.exec("DELETE FROM ai_pending WHERE scope = 'workspace'")

    if (row !== undefined && row.provider === "chatgpt" && row.refresh_token !== "") {
      const refresh = yield* aiSealer.open(row.refresh_token, ownerKey)

      if (refresh !== undefined)
        yield* Runtime.away(Effect.promise(() => siwcRevokeToken(row.client_id, refresh)))
    }

    return { ok: true as const }
  })

  const aiSiwcStart = Effect.fn("WorkspaceDO.aiSiwcStart")(function* (
    viewer: Viewer | null,
    redirectUri: string,
    returnTo: string,
  ) {
    if (aiConfig.chatgpt !== "on")
      return { ok: false as const, error: "Sign in with ChatGPT is disabled on this server" }

    if (viewer === null) return { ok: false as const, error: "Sign in to this workspace first" }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return { ok: false as const, error: "Only workspace members can connect ChatGPT" }
    const person = admission.person.email

    const [existing] = yield* (yield* sql.exec<{ client_id: string; host_id: string }>(
      "SELECT client_id, host_id FROM ai_credentials WHERE person = ? AND provider = 'chatgpt'",
      person,
    )).toArray()

    const pkce = siwcPkce()
    const hostId = existing?.host_id ?? `urn:uuid:${crypto.randomUUID()}`
    const clientId = existing?.client_id ?? null

    yield* sql.exec("DELETE FROM ai_pending WHERE created < ?", Date.now() - 15 * 60_000)
    yield* sql.exec(
      `INSERT INTO ai_pending (state, person, verifier, nonce, redirect_uri, client_id, host_id, return_to, created)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      pkce.state,
      person,
      pkce.verifier,
      pkce.nonce,
      redirectUri,
      clientId,
      hostId,
      returnTo,
      Date.now(),
    )

    const authorizeUrl = siwcAuthorizeUrl({
      clientId,
      redirectUri,
      hostId,
      state: pkce.state,
      nonce: pkce.nonce,
      challenge: pkce.challenge,
    })

    return { ok: true as const, authorizeUrl, state: pkce.state }
  })

  const aiSiwcFinish = Effect.fn("WorkspaceDO.aiSiwcFinish")(function* (
    viewer: Viewer | null,
    params: {
      readonly code: string
      readonly state: string
      readonly clientId: string | null
    },
  ) {
    if (aiConfig.chatgpt !== "on")
      return { ok: false as const, error: "Sign in with ChatGPT is disabled on this server" }

    if (viewer === null) return { ok: false as const, error: "Sign in to this workspace first" }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return { ok: false as const, error: "Only workspace members can connect ChatGPT" }
    const person = admission.person.email

    const [pending] = yield* (yield* sql.exec<{
      state: string
      person: string
      verifier: string
      nonce: string
      redirect_uri: string
      client_id: string | null
      host_id: string
      return_to: string
      created: number
    }>(
      "SELECT state, person, verifier, nonce, redirect_uri, client_id, host_id, return_to, created FROM ai_pending WHERE state = ? AND person = ?",
      params.state,
      person,
    )).toArray()

    if (pending === undefined)
      return {
        ok: false as const,
        error: "Sign-in state expired or did not match; start again",
      }

    yield* sql.exec("DELETE FROM ai_pending WHERE state = ?", params.state)

    if (Date.now() - pending.created > 15 * 60_000)
      return { ok: false as const, error: "Sign-in session expired; start again" }

    const effectiveClientId =
      params.clientId !== null && params.clientId.trim() !== ""
        ? params.clientId.trim()
        : pending.client_id

    if (effectiveClientId === null || effectiveClientId === "")
      return {
        ok: false as const,
        error: "Missing ChatGPT client_id in callback; reconnect from the connect page",
      }

    const exchanged = yield* Runtime.away(
      Effect.promise(() =>
        siwcExchangeCode({
          clientId: effectiveClientId,
          code: params.code,
          verifier: pending.verifier,
          redirectUri: pending.redirect_uri,
          nonce: pending.nonce,
        }),
      ),
    )

    if (!exchanged.ok) return { ok: false as const, error: exchanged.error }

    const sealedAccess = yield* aiSealer.seal(exchanged.accessToken, person)
    const sealedRefresh = yield* aiSealer.seal(exchanged.refreshToken, person)

    yield* sql.exec(
      `INSERT INTO ai_credentials (person, provider, client_id, host_id, email, scopes, access_token, refresh_token, expires_at, updated, base_url, model, label, meta)
       VALUES (?, 'chatgpt', ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL)
       ON CONFLICT(person) DO UPDATE SET
         provider = 'chatgpt',
         client_id = excluded.client_id,
         host_id = excluded.host_id,
         email = excluded.email,
         scopes = excluded.scopes,
         access_token = excluded.access_token,
         refresh_token = excluded.refresh_token,
         expires_at = excluded.expires_at,
         updated = excluded.updated,
         base_url = NULL,
         model = NULL,
         label = excluded.label,
         meta = NULL`,
      person,
      effectiveClientId,
      pending.host_id,
      exchanged.email,
      exchanged.scopes.join(" "),
      sealedAccess,
      sealedRefresh,
      exchanged.expiresAt,
      new Date().toISOString(),
      exchanged.email,
    )

    return { ok: true as const, email: exchanged.email, returnTo: pending.return_to }
  })

  return {
    aiConnectInfo,
    aiOpenRouterStart,
    aiOpenRouterFinish,
    aiKeySave,
    aiDisconnect,
    aiSiwcStart,
    aiSiwcFinish,
  }
}
