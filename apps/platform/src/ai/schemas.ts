import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { type JsonSchema, JsonSchemaCodec } from "@openbelt/model/contracts"
import type { ErrorCode, Json } from "@openbelt/model"
import type { Reach } from "../connections/upstream.ts"
import {
  aiProviderMeta,
  type AiPickerProviderId,
  type AiProviderId,
  type AiScope,
} from "./providers.ts"
import { SIWC_MANAGE_URL, SIWC_RESOURCE } from "./siwc.ts"

export const AI_TIMEOUT_MS = 60_000

export const ANSWER_TOOL = "__openbelt_answer"

const MAX_INLINE_FILE_BYTES = 10 * 1024 * 1024

export type StudioAiApi = "responses" | "completions"

export type AiRuntimeConfig = {
  readonly apiKey: Option.Option<Redacted.Redacted>
  readonly baseUrl: string
  readonly modelFast: string
  readonly modelBalanced: string
  readonly modelDeep: string
  readonly studioModel: string
  readonly studioApi: StudioAiApi
  readonly chatgpt: "on" | "off"
  readonly openrouterAuthUrl: string
  readonly openrouterApiUrl: string
  readonly stub: "off" | "on"
}

export type AiTier = "fast" | "balanced" | "deep"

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

export type AiMessage = typeof AiMessageSchema.Type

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

export type AiFunctionBody = typeof AiFunctionBodySchema.Type

export type AiUsage = {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly totalTokens: number
  readonly costUsd: number | null
}

export type AiSource = {
  readonly title: string
  readonly url: string
}

export type AiFunctionTool = {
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

export type ResolvedAttachment = {
  readonly mime: string
  readonly dataBase64: string
  readonly name: string
}

export type StepStreamParams = {
  readonly cfg: AiRuntimeConfig
  readonly reach: Reach
  readonly auth: ResolvedAiAuth
  readonly body: AiStepBody
  readonly tools: ReadonlyArray<AiFunctionTool>
  readonly attachmentsByMessage: ReadonlyMap<number, ReadonlyArray<ResolvedAttachment>>
  readonly signal?: AbortSignal
}

export type SseOutEvent =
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

export const sseLine = (payload: SseOutEvent) =>
  new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`)

export type MappedProviderError = {
  readonly code: ErrorCode
  readonly message: string
  readonly retryable: boolean
}

type AiStatusPayload = {
  readonly ready: boolean
  readonly provider: AiProviderId | "api_key" | "stub" | null
  readonly scope?: AiScope
  readonly email?: string | null
  readonly label?: string | null
  readonly creditRemaining?: number | null
  readonly creditLimit?: number | null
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

const tiersOf = (cfg: AiRuntimeConfig, auth: ResolvedAiAuth | null = null) => {
  if (auth !== null && auth.kind === "provider") {
    const defaults = aiProviderMeta(auth.provider).defaultModels

    if (auth.model !== null && auth.model.trim() !== "") {
      const m = auth.model.trim()

      return { fast: m, balanced: m, deep: m }
    }

    return { fast: defaults.fast, balanced: defaults.balanced, deep: defaults.deep }
  }

  return {
    fast: cfg.modelFast,
    balanced: cfg.modelBalanced,
    deep: cfg.modelDeep,
  }
}

export const modelFor = (
  cfg: AiRuntimeConfig,
  auth: ResolvedAiAuth,
  tier: AiTier | undefined,
  explicit: string | undefined,
) => {
  if (explicit !== undefined && explicit.trim() !== "") {
    const raw = explicit.trim()

    if (
      auth.kind === "provider" &&
      auth.provider === "openrouter" &&
      !raw.includes("/") &&
      /^(gpt-|o1|o3|o4)/.test(raw)
    ) {
      return `openai/${raw}`
    }

    return raw
  }

  const t = tiersOf(cfg, auth)

  return Match.value(tier).pipe(
    Match.when("fast", () => t.fast),
    Match.when("deep", () => t.deep),
    Match.orElse(() => t.balanced),
  )
}

const EMPTY_CAPABILITIES = {
  vision: false,
  pdf: false,
  webSearch: false,
  webSearchWithTools: false,
  jsonSchema: false,
  tools: false,
} as const

type MutableProviderStatus = {
  ready: true
  provider: AiPickerProviderId
  scope: AiScope
  label: string | null
  manageUrl?: string
  creditRemaining?: number
  creditLimit?: number
  capabilities: AiStatusPayload["capabilities"]
  tiers: AiStatusPayload["tiers"]
  contextWindow: number
}

export const aiStatusOf = (
  cfg: AiRuntimeConfig,
  auth: ResolvedAiAuth | null,
  webSearchAllowed: boolean,
  connectUrl: string | undefined,
  problem?: { readonly code: ErrorCode; readonly message: string; readonly fix: string },
): AiStatusPayload => {
  const tiers = tiersOf(cfg, auth)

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
      message: "Connect an AI provider (or set OPENBELT_AI_API_KEY) to use AI in this app",
      fix: "Connect OpenRouter or add an API key on the Connect AI page, or ask the operator to configure OPENBELT_AI_API_KEY",
      capabilities: EMPTY_CAPABILITIES,
      tiers,
      contextWindow: 128_000,
    }

    return connectUrl !== undefined ? { ...base, url: connectUrl } : base
  }

  if (auth.kind === "provider") {
    const caps = aiProviderMeta(auth.provider).capabilities
    const ws = caps.webSearch && webSearchAllowed

    const payload: MutableProviderStatus = {
      ready: true,
      provider: auth.provider,
      scope: auth.scope,
      label: auth.label,
      capabilities: {
        vision: caps.vision,
        pdf: caps.pdf,
        webSearch: ws,
        webSearchWithTools: ws,
        jsonSchema: true,
        tools: true,
      },
      tiers,
      contextWindow: 128_000,
    }

    if (auth.manageUrl !== null) payload.manageUrl = auth.manageUrl

    if (auth.creditRemaining !== null) payload.creditRemaining = auth.creditRemaining

    if (auth.creditLimit !== null) payload.creditLimit = auth.creditLimit

    return payload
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

export const apiKeyFromConfig = (cfg: AiRuntimeConfig): string | null =>
  Option.match(cfg.apiKey, {
    onNone: () => null,
    onSome: (k) => {
      const val = Redacted.value(k).trim()

      return val === "" ? null : val
    },
  })

/** Studio-only keyless fallback for local OpenAI-compatible Chat Completions endpoints (OPENBELT_AI_API=completions + custom base URL). */
export const studioKeylessFallback = (cfg: AiRuntimeConfig): boolean =>
  cfg.studioApi === "completions" && cfg.baseUrl !== SIWC_RESOURCE
