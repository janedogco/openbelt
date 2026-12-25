import type { Api, Model } from "@earendil-works/pi-ai"
import type { Models } from "@earendil-works/pi-ai/models"
import type {
  AiPickerProviderId,
  AiProviderId,
  AiScope,
  AppConfig,
  Json,
  ManagementAnswer,
  OperationName,
  OperationParams,
  Person,
  PersonId,
  Refused,
  Role,
  Viewer,
  Workspace,
  WorkspaceId,
} from "@openbelt/model"
import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"

export type {
  AiFallbackAuth,
  AiProviderMeta,
  AiProviderPlugin,
  ClassifierConfig,
  ClassifyInput,
  ClassifyResult,
  ContentClassifierPlugin,
} from "@openbelt/plugin"

export type AiReach = {
  readonly allowLocal: boolean
  readonly host: string
  readonly baseHost: string
  readonly ports: ReadonlyArray<string>
}

export type ResolvedAiAuth =
  | {
      readonly kind: "siwc"
      readonly model?: string | null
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
      readonly kind: "provider"
      readonly provider: AiPickerProviderId
      readonly scope: AiScope
      readonly apiKey: string
      readonly baseUrl: string
      readonly model: string | null
      readonly label: string | null
      readonly manageUrl: string | null
      readonly creditRemaining: number | null
      readonly creditLimit: number | null
    }
  | {
      readonly kind: "stub"
    }

export type StoredAiSummary = {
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

export type AiConnectInfo =
  | { readonly ok: false }
  | {
      readonly ok: true
      readonly person: string
      readonly admin: boolean
      readonly chatgptEnabled: boolean
      readonly personal: StoredAiSummary | null
      readonly workspace: StoredAiSummary | null
      readonly connected: boolean
      readonly chatgptEmail: string | null
      readonly updated: string | null
      readonly apiKeyConfigured: boolean
      readonly stub: boolean
      readonly manageUrl: string
    }

export type AiResolveAgentResult =
  | {
      readonly ok: false
      readonly code: "needs_token"
      readonly message: string
      readonly connectUrl: string
    }
  | {
      readonly ok: true
      readonly auth: ResolvedAiAuth
      readonly model: string
      readonly api: "responses" | "completions"
      readonly connectUrl: string
    }

export type AiRuntime = {
  readonly createPlatformPiModels: () => Models
  readonly resolvePlatformPiModel: (
    models: Models,
    provider: AiPickerProviderId,
    modelId: string,
    baseUrl: string,
  ) => Model<Api>
  readonly buildCompletionsModel: (
    id: string,
    baseUrl: string,
    provider?: string,
  ) => Model<"openai-completions">
  readonly createSafeCustomFetch: (
    reach: AiReach,
    opts: { readonly stripAuth: boolean },
  ) => typeof globalThis.fetch
  readonly usesSafeCustomAiFetch: (provider: AiPickerProviderId) => boolean
}

export type AiGatewayViewer = {
  readonly viewer: Viewer | null
  readonly person: { readonly email: string; readonly name: string } | null
  readonly checked: boolean
  readonly checkedBy: string | null
  readonly readonly: boolean
  readonly env: string | undefined
  readonly session: string | null
}

export type AiGatewayDeps = {
  readonly viewerOf: (
    inPreview: boolean,
    onHost: string,
  ) => Effect.Effect<AiGatewayViewer, never, HttpServerRequest>
  readonly formToken: (email: string, host: string) => Effect.Effect<string>
  readonly runOperation: <K extends OperationName>(
    workspace: Workspace,
    viewer: Viewer,
    name: K,
    params: OperationParams<K>,
    trace: string,
    origin: string,
  ) => Effect.Effect<ManagementAnswer, Refused>
}

export type AiGatewayHandle = {
  readonly routeSettingsAi: (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
  readonly routeAppAi: (
    workspace: Workspace,
    name: string,
    path: string,
    origin: string,
    workspaceOrigin: string,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
}

export type AiFeature = {
  readonly enabled: boolean
  readonly connectInfo: (
    workspaceId: WorkspaceId,
    viewer: Viewer | null,
  ) => Effect.Effect<AiConnectInfo>
  readonly resolveAgent: (
    workspaceId: WorkspaceId,
    personEmail: string,
    workspaceOrigin: string,
    returnTo: string,
    selection?: { provider: string; account?: string | undefined; model?: string },
  ) => Effect.Effect<AiResolveAgentResult>
  readonly runtime: AiRuntime
  readonly openGateway: (deps: AiGatewayDeps) => Effect.Effect<AiGatewayHandle>
}

export type WorkspaceOwnerSchedulePort = {
  readonly verifyForCall: (args: {
    readonly appId: string
    readonly scheduleFn: string
    readonly ownerPersonId: string
    readonly codeDigest: string
    readonly epoch: number
  }) => Effect.Effect<
    | {
        readonly ok: true
        readonly person: Person
        readonly tools: ReadonlyArray<string>
        readonly aiEnabled: boolean
        readonly aiFunctions: ReadonlyArray<string>
      }
    | { readonly ok: false; readonly reason: string },
    never,
    Runtime.HoldingTurn
  >
  readonly consumeDailyAiBudget: (appId: string, scheduleFn: string) => string | undefined
}

export type WorkspaceAiAdmission =
  | {
      readonly kind: "member"
      readonly person: {
        readonly id: PersonId
        readonly email: string
        readonly name: string
        readonly role: Role
        readonly groups: ReadonlyArray<string>
      }
    }
  | { readonly kind: "anonymous" }
  | { readonly kind: "not_invited"; readonly email: string }
  | {
      readonly kind: "removed"
      readonly email: string
      readonly removed: string
      readonly by: string
    }
  | { readonly kind: "signed_out" }
  | { readonly kind: "plan_limit"; readonly email: string; readonly message: string }
  | { readonly kind: "trial" }
  | { readonly kind: "stray"; readonly host: string }

export type AiNestedFunctionCaller = (args: {
  readonly fn: string
  readonly input: Json
  readonly via: string
  readonly label: string
  readonly asNobody?: boolean | undefined
  readonly aiDbOnly?: boolean | undefined
}) => Effect.Effect<
  { readonly ok: true; readonly value: Json } | { readonly ok: false; readonly error: string },
  never,
  Runtime.HoldingTurn
>

export type AiAppCapabilityHost = {
  readonly appConfig: AppConfig
  readonly sql: Runtime.DurableObjectStorage["sql"]
  readonly callNestedFunction: AiNestedFunctionCaller
}

const aiDisabledError = (): never => {
  throw new Error("AI runtime plugin is disabled on this server.")
}

export const NOOP_AI_FEATURE: AiFeature = {
  enabled: false,
  connectInfo: () => Effect.succeed({ ok: false }),
  resolveAgent: (_workspaceId, _personEmail, workspaceOrigin, returnTo) =>
    Effect.succeed({
      ok: false,
      code: "needs_token",
      message: "AI runtime plugin is disabled on this server.",
      connectUrl: `${workspaceOrigin}/_ai/connect?return=${encodeURIComponent(returnTo)}`,
    }),
  runtime: {
    createPlatformPiModels: aiDisabledError,
    resolvePlatformPiModel: aiDisabledError,
    buildCompletionsModel: aiDisabledError,
    createSafeCustomFetch: aiDisabledError,
    usesSafeCustomAiFetch: () => true,
  },
  openGateway: () =>
    Effect.succeed({
      routeSettingsAi: () => Effect.succeed(undefined),
      routeAppAi: () => Effect.succeed(undefined),
    }),
}
