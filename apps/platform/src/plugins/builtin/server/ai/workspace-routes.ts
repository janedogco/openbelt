import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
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
import { aiProviderName, aiProviders, findAiProviderMeta } from "../../../../lib/ai-shared.ts"
import type { WorkspaceManagementCaller } from "../../../contracts/quota.ts"
import { normalizeProviderBaseUrl } from "./providers.ts"
import type { openWorkspaceAiConnect } from "./workspace-connect.ts"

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

const AiKeyManagementBody = Schema.fromJsonString(
  Schema.Struct({
    target: Schema.optionalKey(Schema.String),
    apiKey: Schema.String,
    baseUrl: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String),
  }),
)

const AiOpenRouterFinishBody = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.String,
    state: Schema.String,
  }),
)

const AiChatgptStartBody = Schema.fromJsonString(
  Schema.Struct({
    redirectUri: Schema.String,
    returnTo: Schema.String,
  }),
)

const AiChatgptFinishBody = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.String,
    state: Schema.String,
    clientId: Schema.NullOr(Schema.String),
  }),
)

const decodeAiPickerProvider = Schema.decodeUnknownOption(AiPickerProviderIdSchema)

const unsupportedAiProviderMessage = (provider: string): string => {
  const available = aiProviders()
    .filter((p) => p.id !== "openrouter")
    .map((p) => p.id)
    .join(", ")

  return available === ""
    ? `unsupported AI provider "${provider}": no BYOK AI providers are registered`
    : `unsupported AI provider "${provider}": use ${available}`
}

const hasControl = (s: string) => {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i)

    if (code <= 0x1f || code === 0x7f) return true
  }

  return false
}

export type WorkspaceAiConnect = ReturnType<typeof openWorkspaceAiConnect>

export const openWorkspaceAiRoutes = (authAiConnect: WorkspaceAiConnect) => {
  const status = Effect.fnUntraced(function* (
    scope: AiScope,
    origin: string,
    caller: WorkspaceManagementCaller,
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
    caller: WorkspaceManagementCaller,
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
    caller: WorkspaceManagementCaller,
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
    caller: WorkspaceManagementCaller,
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
              'send {"provider":"<id>"} for a registered BYOK AI provider (never pass apiKey over MCP)',
          }),
      ),
    )

    if (asked.provider === "openrouter")
      return yield* new Refused({
        message: `OpenRouter connects via OAuth PKCE: call ${scope === "workspace" ? "ai_workspace_openrouter_connect" : "ai_openrouter_connect"} instead`,
      })

    const provider = asked.provider

    if (findAiProviderMeta(provider) === undefined)
      return yield* new Refused({
        message: unsupportedAiProviderMessage(provider),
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
    check: Held & { readonly person: WorkspaceManagementCaller },
    scope: AiScope,
    rawProvider: string,
    apiKey: string,
    opts: {
      readonly target?: string | undefined
      readonly baseUrl?: string | undefined
      readonly model?: string | undefined
    },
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
      return fail(400, "invalid", unsupportedAiProviderMessage(rawProvider))

    const saved = yield* authAiConnect.aiKeySaveForMember(check.person, {
      scope,
      provider,
      apiKey,
      baseUrl: opts.baseUrl,
      model: opts.model,
      target: opts.target,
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
    check: Held & { readonly person: WorkspaceManagementCaller },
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

  const keyManagement = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    check: Held & { readonly person: WorkspaceManagementCaller },
    scope: AiScope,
    rawProvider: string,
    text: string,
    trace: string,
  ) {
    const parsed = Schema.decodeUnknownOption(AiKeyManagementBody)(text)

    if (Option.isNone(parsed)) {
      return {
        status: 400,
        body: {
          error: "Choose a provider and enter your API key",
          code: "invalid" as const,
          trace,
        },
      }
    }

    return yield* keyUpload(
      workspace,
      check,
      scope,
      rawProvider,
      parsed.value.apiKey,
      { baseUrl: parsed.value.baseUrl, model: parsed.value.model, target: parsed.value.target },
      trace,
    )
  })

  const openRouterFinish = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    within: Held["apps"],
    text: string,
    trace: string,
  ) {
    if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

    const asked = yield* Schema.decodeUnknownEffect(AiOpenRouterFinishBody)(text).pipe(
      Effect.mapError(() => new Refused({ message: "Missing OpenRouter authorization code" })),
    )

    const finished = yield* authAiConnect.aiOpenRouterFinishForMember(caller, asked)

    if (!finished.ok)
      return {
        status: 400,
        body: { error: finished.error, code: "invalid" as const, trace },
      }

    return {
      status: 200,
      body: {
        ok: true,
        scope: finished.scope,
        label: finished.label,
        returnTo: finished.returnTo,
        trace,
      },
    }
  })

  const chatgptStart = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    within: Held["apps"],
    text: string,
    trace: string,
  ) {
    if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

    const asked = yield* Schema.decodeUnknownEffect(AiChatgptStartBody)(text).pipe(
      Effect.mapError(() => new Refused({ message: "send redirectUri and returnTo" })),
    )

    const started = yield* authAiConnect.aiSiwcStartForMember(
      caller,
      asked.redirectUri,
      asked.returnTo,
    )

    if (!started.ok)
      return {
        status: 400,
        body: { error: started.error, code: "invalid" as const, trace },
      }

    return {
      status: 200,
      body: { authorizeUrl: started.authorizeUrl, state: started.state, trace },
    }
  })

  const chatgptFinish = Effect.fnUntraced(function* (
    caller: WorkspaceManagementCaller,
    within: Held["apps"],
    text: string,
    trace: string,
  ) {
    if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

    const asked = yield* Schema.decodeUnknownEffect(AiChatgptFinishBody)(text).pipe(
      Effect.mapError(() => new Refused({ message: "Missing code or state" })),
    )

    const finished = yield* authAiConnect.aiSiwcFinishForMember(caller, asked)

    if (!finished.ok)
      return {
        status: 400,
        body: { error: finished.error, code: "invalid" as const, trace },
      }

    return {
      status: 200,
      body: { ok: true, email: finished.email, returnTo: finished.returnTo, trace },
    }
  })

  return {
    status,
    openRouterStart,
    openRouterFinish,
    chatgptStart,
    chatgptFinish,
    disconnect,
    keyMcp,
    keyUpload,
    keyDirectJson,
    keyManagement,
  }
}
