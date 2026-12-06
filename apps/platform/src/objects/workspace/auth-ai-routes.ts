import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  AiKeyProvider,
  AiPickerProviderIdSchema,
  type AiScope,
  CONNECTIONS_LIMITED_CANT_MANAGE,
  type ErrorCode,
  type Held,
  holdsEveryConnection,
  type Json,
  levelRefusal,
  LIMITED_CANT_MANAGE,
  Refused,
  type WorkspaceName,
} from "@openbelt/model"
import { aiProviderName, normalizeProviderBaseUrl } from "../../ai/providers.ts"
import type { Member } from "../../people/index.ts"
import type { openWorkspaceAuthAiConnect } from "./auth-ai-connect.ts"

const AiOpenRouterBody = Schema.fromJsonString(
  Schema.Struct({ returnTo: Schema.optionalKey(Schema.String) }),
)

const AiKeyMcpBody = Schema.fromJsonString(
  Schema.Struct({
    provider: AiPickerProviderIdSchema,
    baseUrl: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String),
    apiKey: Schema.optionalKey(Schema.String),
  }),
)

const AiKeyDirectBody = Schema.fromJsonString(
  Schema.Struct({
    provider: AiPickerProviderIdSchema,
    apiKey: Schema.String,
    baseUrl: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String),
  }),
)

const decodeAiKeyProvider = Schema.decodeUnknownOption(AiKeyProvider)

const decodeAiPickerProvider = Schema.decodeUnknownOption(AiPickerProviderIdSchema)

const hasControl = (s: string) => {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i)

    if (code <= 0x1f || code === 0x7f) return true
  }

  return false
}

export type AuthAiConnect = ReturnType<typeof openWorkspaceAuthAiConnect>

export const openWorkspaceAuthAiRoutes = (authAiConnect: AuthAiConnect) => {
  const status = Effect.fnUntraced(function* (
    scope: AiScope,
    origin: string,
    caller: Member,
    trace: string,
  ) {
    if (scope === "workspace" && caller.role !== "admin")
      return {
        status: 403,
        body: {
          error: "reading workspace AI status requires a workspace admin",
          code: "not_admin" as const,
          trace,
        },
      }

    const body = yield* authAiConnect.aiStatusForMember(caller, scope, origin)

    return { status: 200, body: { ...body, trace } }
  })

  const openRouterStart = Effect.fnUntraced(function* (
    scope: AiScope,
    origin: string,
    caller: Member,
    within: Held["apps"],
    text: string,
    trace: string,
  ) {
    if (scope === "workspace" && caller.role !== "admin")
      return {
        status: 403,
        body: {
          error: "connecting workspace AI requires a workspace admin",
          code: "not_admin" as const,
          trace,
        },
      }

    if (scope === "personal" && within !== "every")
      return yield* new Refused({ message: LIMITED_CANT_MANAGE })

    const parsed =
      text.trim() === ""
        ? { returnTo: undefined }
        : yield* Schema.decodeUnknownEffect(AiOpenRouterBody)(text).pipe(
            Effect.mapError(
              () => new Refused({ message: 'send {} or {"returnTo":"/_ai/connect"}' }),
            ),
          )

    const fallback = scope === "workspace" ? "/_ai/connect?scope=workspace" : "/_ai/connect"

    const returnTo =
      parsed.returnTo !== undefined && parsed.returnTo.trim() !== ""
        ? parsed.returnTo.trim()
        : fallback

    const started = yield* authAiConnect.aiOpenRouterStartForMember(
      caller,
      scope,
      `${origin}/_ai/connect/openrouter/callback`,
      returnTo,
    )

    return {
      status: 200,
      body: { scope, authorizeUrl: started.authorizeUrl, state: started.state, trace },
    }
  })

  const disconnect = Effect.fnUntraced(function* (
    scope: AiScope,
    workspace: WorkspaceName,
    caller: Member,
    within: Held["apps"],
    trace: string,
  ) {
    if (scope === "workspace" && caller.role !== "admin")
      return {
        status: 403,
        body: {
          error: "disconnecting workspace AI requires a workspace admin",
          code: "not_admin" as const,
          trace,
        },
      }

    if (scope === "personal" && within !== "every")
      return yield* new Refused({ message: LIMITED_CANT_MANAGE })

    yield* authAiConnect.aiDisconnectForMember(caller, scope)

    yield* Effect.logInfo(`${caller.email} disconnected ${scope} AI credentials`).pipe(
      Effect.annotateLogs({ trace, workspace }),
    )

    return {
      status: 200,
      body: { ok: true, scope, disconnected: true, trace },
    }
  })

  const keyMcp = Effect.fnUntraced(function* (
    scope: AiScope,
    origin: string,
    caller: Member,
    within: Held["apps"],
    text: string,
    trace: string,
  ) {
    if (scope === "workspace" && caller.role !== "admin")
      return {
        status: 403,
        body: {
          error: "configuring workspace AI requires a workspace admin",
          code: "not_admin" as const,
          trace,
        },
      }

    if (scope === "personal" && within !== "every")
      return yield* new Refused({ message: LIMITED_CANT_MANAGE })

    const asked = yield* Schema.decodeUnknownEffect(AiKeyMcpBody)(text).pipe(
      Effect.mapError(
        () =>
          new Refused({
            message:
              'send {"provider":"openai" | "anthropic" | "gemini" | "opencode" | "custom"} (never pass apiKey over MCP)',
          }),
      ),
    )

    if (asked.provider === "openrouter")
      return yield* new Refused({
        message: `OpenRouter connects via OAuth PKCE: call ${scope === "workspace" ? "ai_workspace_openrouter_connect" : "ai_openrouter_connect"} instead`,
      })

    const provider = Option.getOrUndefined(decodeAiKeyProvider(asked.provider))

    if (provider === undefined)
      return yield* new Refused({
        message: `unsupported AI provider "${asked.provider}": use openai, anthropic, gemini, opencode, or custom`,
      })

    if (asked.baseUrl !== undefined && hasControl(asked.baseUrl))
      return yield* new Refused({
        message: "baseUrl must not contain control characters or newlines",
      })

    if (asked.model !== undefined && (hasControl(asked.model) || asked.model.trim().length > 200))
      return yield* new Refused({
        message: "model must be at most 200 characters with no control characters or newlines",
      })

    let safeBaseUrl: string | undefined

    if (asked.baseUrl !== undefined && asked.baseUrl.trim() !== "") {
      const normalized = normalizeProviderBaseUrl(provider, asked.baseUrl)

      if (!normalized.ok) return yield* new Refused({ message: normalized.error })

      safeBaseUrl = normalized.baseUrl
    }

    const safeModel =
      asked.model !== undefined && asked.model.trim() !== "" ? asked.model.trim() : undefined

    if (asked.apiKey !== undefined) {
      const { url, cli, fromEnvCli } = authAiConnect.aiKeyCommands(scope, provider, origin, {
        baseUrl: safeBaseUrl,
        model: safeModel,
      })

      const toolName = scope === "workspace" ? "ai_workspace_key_set" : "ai_key_set"

      return yield* new Refused({
        message: `${toolName} never accepts apiKey over MCP, so the value you sent was not stored: an agent never holds API keys. Give the person this browser link (${url}) or have them run this CLI command in their terminal: ${cli} (or ${fromEnvCli}). If the value came from them in this chat, tell them to rotate the key because it is now in the transcript.`,
      })
    }

    const guide = yield* authAiConnect.aiKeyGuideForMember(caller, scope, provider, origin, {
      baseUrl: safeBaseUrl,
      model: safeModel,
    })

    return {
      status: 200,
      body: { ...guide, trace },
    }
  })

  const keyUpload = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    check: Held & { readonly person: Member },
    scope: AiScope,
    rawProvider: string,
    apiKey: string,
    opts: { readonly baseUrl?: string | undefined; readonly model?: string | undefined },
    trace: string,
  ): Effect.fn.Return<
    { readonly status: number; readonly body: Readonly<Record<string, Json>> },
    never,
    Runtime.HoldingTurn
  > {
    const fail = (httpStatus: number, code: ErrorCode, error: string) => ({
      status: httpStatus,
      body: { error, code, trace },
    })

    if (check.apps !== "every") return fail(403, "not_allowed", LIMITED_CANT_MANAGE)

    if (!holdsEveryConnection(check))
      return fail(403, "not_allowed", CONNECTIONS_LIMITED_CANT_MANAGE)

    if (check.level !== "all")
      return fail(
        403,
        "not_allowed",
        levelRefusal(check.level, "all", "configure an AI provider key", check.person.email),
      )

    if (scope === "workspace" && check.person.role !== "admin")
      return fail(403, "not_admin", "Only workspace admins can configure workspace AI")

    const provider = Option.getOrUndefined(decodeAiPickerProvider(rawProvider))

    if (provider === undefined)
      return fail(
        400,
        "invalid",
        `unsupported AI provider "${rawProvider}": use openai, anthropic, gemini, opencode, or custom`,
      )

    const saved = yield* authAiConnect.aiKeySaveForMember(check.person, {
      scope,
      provider,
      apiKey,
      baseUrl: opts.baseUrl,
      model: opts.model,
    })

    if (!saved.ok) return fail(400, "invalid", saved.error)

    yield* Effect.logInfo(`${check.person.email} saved ${scope} AI key for ${saved.provider}`).pipe(
      Effect.annotateLogs({ trace, workspace }),
    )

    return {
      status: 200,
      body: {
        ok: true,
        scope: saved.scope,
        provider: saved.provider,
        name: aiProviderName(saved.provider),
        label: saved.label,
        trace,
      },
    }
  })

  const keyDirectJson = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    check: Held & { readonly person: Member },
    scope: AiScope,
    text: string,
    trace: string,
  ) {
    const direct = Schema.decodeUnknownOption(AiKeyDirectBody)(text)

    if (Option.isNone(direct)) return undefined

    return yield* keyUpload(
      workspace,
      check,
      scope,
      direct.value.provider,
      direct.value.apiKey,
      { baseUrl: direct.value.baseUrl, model: direct.value.model },
      trace,
    )
  })

  return { status, openRouterStart, disconnect, keyMcp, keyUpload, keyDirectJson }
}
