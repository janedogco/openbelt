import type { Json, Viewer } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  AiPickerProviderIdSchema,
  aiProviderName,
  findAiProviderMeta,
  formatCreditSummary,
  type AiPickerProviderId,
  type AiRuntimeConfig,
  type AiScope,
} from "../../../../lib/ai-shared.ts"
import type { Reach } from "../../../../lib/upstream-egress.ts"
import type { AiConnectInfo, StoredAiSummary, WorkspaceAiAdmission } from "../../../contracts/ai.ts"
import type { WorkspaceManagementCaller } from "../../../contracts/quota.ts"
import {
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
} from "./providers.ts"
import { apiKeyFromConfig } from "./schemas.ts"
import {
  SIWC_MANAGE_URL,
  siwcAuthorizeUrl,
  siwcExchangeCode,
  siwcPkce,
  siwcRevokeToken,
} from "./siwc.ts"
import { accountRows, saveKey, activate, targetFromReturn } from "./accounts.ts"
import type { AiSealer } from "./workspace-auth.ts"

const AI_ENV_HINTS = new Map<string, string>([
  ["openai", "OPENAI_API_KEY"],
  ["anthropic", "ANTHROPIC_API_KEY"],
  ["gemini", "GEMINI_API_KEY"],
  ["opencode", "OPENCODE_API_KEY"],
  ["custom", "AI_API_KEY"],
])

const aiEnvHint = (provider: string): string =>
  AI_ENV_HINTS.get(provider) ?? `${provider.toUpperCase().replaceAll("-", "_")}_API_KEY`

const decodePickerProvider = Schema.decodeUnknownOption(AiPickerProviderIdSchema)

const summaryJson = (summary: StoredAiSummary | null): Json =>
  summary === null
    ? null
    : {
        provider: summary.provider,
        name: aiProviderName(summary.provider),
        label: summary.label,
        email: summary.email,
        baseUrl: summary.baseUrl,
        model: summary.model,
        manageUrl: summary.manageUrl,
        creditSummary: formatCreditSummary({
          limit: summary.creditLimit,
          limitRemaining: summary.creditRemaining,
        }),
        creditRemaining: summary.creditRemaining,
        creditLimit: summary.creditLimit,
        updated: summary.updated,
      }

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

const aiKeyCommands = (
  scope: AiScope,
  provider: Exclude<AiPickerProviderId, "openrouter">,
  origin: string,
  opts?: { readonly baseUrl?: string | undefined; readonly model?: string | undefined },
) => {
  const wsFlag = scope === "workspace" ? " --workspace" : ""

  const extraFlags = [
    opts?.baseUrl !== undefined && opts.baseUrl.trim() !== ""
      ? ` --base-url ${shellQuote(opts.baseUrl.trim())}`
      : "",
    opts?.model !== undefined && opts.model.trim() !== ""
      ? ` --model ${shellQuote(opts.model.trim())}`
      : "",
  ].join("")

  const url = `${origin}/_ai/connect?provider=${encodeURIComponent(provider)}${scope === "workspace" ? "&scope=workspace" : ""}`
  const cli = `echo "$API_KEY" | openbelt ai key ${provider}${wsFlag}${extraFlags}`
  const fromEnvCli = `openbelt ai key ${provider} --from-env ${aiEnvHint(provider)}${wsFlag}${extraFlags}`

  return { url, cli, fromEnvCli }
}

export type WorkspaceAiConnectEnv = {
  readonly sql: Runtime.DurableObjectStorage["sql"]
  readonly aiConfig: AiRuntimeConfig
  readonly reach: Reach
  readonly aiSealer: AiSealer
  readonly admitViewer: (
    viewer: Viewer | null,
  ) => Effect.Effect<WorkspaceAiAdmission, never, Runtime.HoldingTurn>
}

export const openWorkspaceAiConnect = (env: WorkspaceAiConnectEnv) => {
  const { sql, aiConfig, reach, aiSealer, admitViewer } = env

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
      "SELECT provider, email, base_url, model, label, meta, updated FROM ai_credentials WHERE owner = ? ORDER BY preferred DESC,rowid LIMIT 1",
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
        model: row.model,
        manageUrl: SIWC_MANAGE_URL,
        creditRemaining: null,
        creditLimit: null,
        updated: row.updated,
      }
    }

    const parsedProvider = decodePickerProvider(row.provider)

    if (Option.isNone(parsedProvider)) return null

    if (findAiProviderMeta(parsedProvider.value) === undefined) return null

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

  const aiStatusForMember = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    scope: AiScope,
    origin: string,
  ) {
    const serverConfigured = apiKeyFromConfig(aiConfig) !== null
    const stub = aiConfig.stub === "on"
    const workspace = yield* readStoredSummary(WORKSPACE_AI_OWNER, false)

    if (scope === "workspace") {
      const source = workspace !== null ? "workspace" : serverConfigured ? "server" : "none"

      return {
        configured: workspace !== null,
        source,
        provider: workspace?.provider ?? null,
        name: workspace === null ? null : aiProviderName(workspace.provider),
        label: workspace?.label ?? null,
        email: workspace?.email ?? null,
        model: workspace?.model ?? null,
        creditSummary:
          workspace === null
            ? null
            : formatCreditSummary({
                limit: workspace.creditLimit,
                limitRemaining: workspace.creditRemaining,
              }),
        workspace: summaryJson(workspace),
        serverConfigured,
        stub,
        connectUrl: `${origin}/_ai/connect?scope=workspace`,
      } satisfies Readonly<Record<string, Json>>
    }

    const personal = yield* readStoredSummary(caller.email, aiConfig.chatgpt === "on")
    const active = personal ?? workspace

    const source =
      personal !== null
        ? "personal"
        : workspace !== null
          ? "workspace"
          : serverConfigured
            ? "server"
            : "none"

    return {
      configured: source !== "none",
      source,
      provider: active?.provider ?? null,
      name: active === null ? null : aiProviderName(active.provider),
      label: active?.label ?? null,
      email: active?.email ?? null,
      model: active?.model ?? null,
      creditSummary:
        active === null
          ? null
          : formatCreditSummary({
              limit: active.creditLimit,
              limitRemaining: active.creditRemaining,
            }),
      personal: summaryJson(personal),
      workspace: summaryJson(workspace),
      serverConfigured,
      stub,
      connectUrl: `${origin}/_ai/connect`,
    } satisfies Readonly<Record<string, Json>>
  })

  const aiKeyGuideForMember = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    scope: AiScope,
    provider: Exclude<AiPickerProviderId, "openrouter">,
    origin: string,
    opts?: { readonly baseUrl?: string | undefined; readonly model?: string | undefined },
  ) {
    const { url, cli, fromEnvCli } = aiKeyCommands(scope, provider, origin, opts)
    const status = yield* aiStatusForMember(caller, scope, origin)
    const name = aiProviderName(provider)

    return {
      scope,
      provider,
      name,
      url,
      cli,
      fromEnvCli,
      status,
      next: `Give the person url (${url}) to enter their ${name} API key in the browser, or have them run \`${cli}\` (or \`${fromEnvCli}\`) in their terminal. Never ask for the key in chat.`,
    } satisfies Readonly<Record<string, Json>>
  })

  const aiConnectInfo = Effect.fn("WorkspaceDO.aiConnectInfo")(function* (
    viewer: Viewer | null,
  ): Effect.fn.Return<AiConnectInfo, never, Runtime.HoldingTurn> {
    if (viewer === null) return { ok: false as const }
    const admission = yield* admitViewer(viewer)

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

  const aiOpenRouterStartForMember = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    scope: AiScope,
    callbackBaseUrl: string,
    returnTo: string,
  ) {
    const person = caller.email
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

    return { authorizeUrl, state: pkce.state }
  })

  const aiOpenRouterFinishForMember = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    params: { readonly code: string; readonly state: string },
  ) {
    const person = caller.email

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

    if (scope === "workspace" && caller.role !== "admin")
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

    const owner = scope === "workspace" ? WORKSPACE_AI_OWNER : person
    const target = targetFromReturn(pending.return_to)
    const ownerKey = yield* saveKey(sql, owner, "openrouter", target)

    if (!ownerKey) return { ok: false as const, error: "Select the original account to reconnect." }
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
         model = CASE WHEN ai_credentials.provider=excluded.provider THEN ai_credentials.model END,
         label = excluded.label,
         meta = excluded.meta`,
      ownerKey,
      sealed,
      new Date().toISOString(),
      aiConfig.openrouterApiUrl.replace(/\/+$/, ""),
      label,
      metaJson,
    )

    yield* activate(sql, owner, ownerKey, target)

    return { ok: true as const, scope, label, returnTo: pending.return_to }
  })

  const aiKeySaveForMember = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    params: {
      readonly scope: AiScope
      readonly provider: AiPickerProviderId
      readonly target?: string | undefined
      readonly apiKey: string
      readonly baseUrl?: string | undefined
      readonly model?: string | undefined
    },
  ) {
    if (params.scope === "workspace" && caller.role !== "admin")
      return { ok: false as const, error: "Only workspace admins can configure workspace AI" }

    if (params.provider === "openrouter") {
      return {
        ok: false as const,
        error: "Connect OpenRouter with ai_openrouter_connect (or Sign in on /_ai/connect)",
      }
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
          reach,
        }),
      ),
    )

    if (!validated.ok) return { ok: false as const, error: validated.error }

    const owner = params.scope === "workspace" ? WORKSPACE_AI_OWNER : caller.email
    const target = params.target ?? ""
    const ownerKey = yield* saveKey(sql, owner, provider, target)

    if (!ownerKey) return { ok: false as const, error: "Select the original account to reconnect." }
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
         model = coalesce(excluded.model,CASE WHEN ai_credentials.provider=excluded.provider THEN ai_credentials.model END),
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

    yield* activate(sql, owner, ownerKey, target)

    return {
      ok: true as const,
      scope: params.scope,
      provider: params.provider,
      label: validated.label,
    }
  })

  const aiDisconnectForMember = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    scope: AiScope,
    account?: string,
  ) {
    const rows = yield* accountRows(sql, scope === "workspace" ? WORKSPACE_AI_OWNER : caller.email)
    const ownerKey = (account ? rows.find((r) => r.account_id === account) : rows[0])?.person

    if (!ownerKey) return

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
      yield* sql.exec(
        "DELETE FROM ai_pending WHERE person = ? AND scope = 'personal'",
        caller.email,
      )
    else yield* sql.exec("DELETE FROM ai_pending WHERE scope = 'workspace'")

    if (row !== undefined && row.provider === "chatgpt" && row.refresh_token !== "") {
      const refresh = yield* aiSealer.open(row.refresh_token, ownerKey)

      if (refresh !== undefined)
        yield* Runtime.away(Effect.promise(() => siwcRevokeToken(row.client_id, refresh)))
    }
  })

  const aiSiwcStartForMember = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    redirectUri: string,
    returnTo: string,
  ) {
    if (aiConfig.chatgpt !== "on")
      return { ok: false as const, error: "Sign in with ChatGPT is disabled on this server" }

    const person = caller.email

    const key = yield* saveKey(sql, person, "chatgpt", targetFromReturn(returnTo))

    if (!key) return { ok: false as const, error: "Account no longer exists." }

    const [existing] = yield* (yield* sql.exec<{ client_id: string; host_id: string }>(
      "SELECT client_id, host_id FROM ai_credentials WHERE person = ? AND provider = 'chatgpt'",
      key,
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

  const aiSiwcFinishForMember = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    params: {
      readonly code: string
      readonly state: string
      readonly clientId: string | null
    },
  ) {
    if (aiConfig.chatgpt !== "on")
      return { ok: false as const, error: "Sign in with ChatGPT is disabled on this server" }

    const person = caller.email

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

    const target = targetFromReturn(pending.return_to)
    const ownerKey = yield* saveKey(sql, person, "chatgpt", target)

    if (!ownerKey) return { ok: false as const, error: "Account no longer exists." }
    const sealedAccess = yield* aiSealer.seal(exchanged.accessToken, ownerKey)
    const sealedRefresh = yield* aiSealer.seal(exchanged.refreshToken, ownerKey)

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
         model = CASE WHEN ai_credentials.provider=excluded.provider THEN ai_credentials.model END,
         label = excluded.label,
         meta = NULL`,
      ownerKey,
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

    yield* activate(sql, person, ownerKey, target)

    return { ok: true as const, email: exchanged.email, returnTo: pending.return_to }
  })

  return {
    aiConnectInfo,
    aiStatusForMember,
    aiKeyCommands,
    aiKeyGuideForMember,
    aiOpenRouterStartForMember,
    aiOpenRouterFinishForMember,
    aiKeySaveForMember,
    aiDisconnectForMember,
    aiSiwcStartForMember,
    aiSiwcFinishForMember,
  }
}
