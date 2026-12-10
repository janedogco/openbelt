import * as Config from "effect/Config"
import type * as Option from "effect/Option"
import type * as Redacted from "effect/Redacted"
import {
  AiPickerProviderIdSchema,
  AiProviderIdSchema,
  AiScopeSchema,
  type AiPickerProviderId,
  type AiProviderId,
  type AiScope,
} from "@openbelt/model"
import type { AiProviderMeta } from "../plugins/contracts/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"

export { AiPickerProviderIdSchema, AiProviderIdSchema, AiScopeSchema }

export type { AiPickerProviderId, AiProviderId, AiProviderMeta, AiScope }

const OPENROUTER_DEFAULT_AUTH_BASE = "https://openrouter.ai"

export const OPENROUTER_DEFAULT_API_BASE = "https://openrouter.ai/api/v1"

export const SIWC_RESOURCE = "https://api.openai.com/v1"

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

export const AI_CONFIG: Config.Config<AiRuntimeConfig> = Config.all({
  apiKey: Config.Redacted("OPENBELT_AI_API_KEY").pipe(Config.option),
  baseUrl: Config.String("OPENBELT_AI_BASE_URL").pipe(Config.withDefault(SIWC_RESOURCE)),
  modelFast: Config.String("OPENBELT_AI_MODEL_FAST").pipe(Config.withDefault("gpt-6.1-terra")),
  modelBalanced: Config.String("OPENBELT_AI_MODEL_BALANCED").pipe(
    Config.withDefault("gpt-6.2-sol"),
  ),
  modelDeep: Config.String("OPENBELT_AI_MODEL_DEEP").pipe(Config.withDefault("gpt-6.2-astra")),
  studioModel: Config.String("OPENBELT_STUDIO_MODEL").pipe(Config.withDefault("gpt-6-luna")),
  studioApi: Config.Literals(["responses", "completions"], "OPENBELT_AI_API").pipe(
    Config.withDefault("responses"),
  ),
  chatgpt: Config.Literals(["on", "off"], "OPENBELT_AI_CHATGPT").pipe(
    Config.withDefault("on" as const),
  ),
  openrouterAuthUrl: Config.String("OPENBELT_AI_OPENROUTER_AUTH_URL").pipe(
    Config.withDefault(OPENROUTER_DEFAULT_AUTH_BASE),
  ),
  openrouterApiUrl: Config.String("OPENBELT_AI_OPENROUTER_API_URL").pipe(
    Config.withDefault(OPENROUTER_DEFAULT_API_BASE),
  ),
  stub: Config.Literals(["off", "on"], "OPENBELT_AI_STUB").pipe(Config.withDefault("off")),
})

/** Studio-only keyless fallback for local OpenAI-compatible Chat Completions endpoints (OPENBELT_AI_API=completions + custom base URL). */
export const studioKeylessFallback = (cfg: AiRuntimeConfig): boolean =>
  cfg.studioApi === "completions" && cfg.baseUrl !== SIWC_RESOURCE

export type StoredAiMeta = {
  readonly limit?: number | null
  readonly limitRemaining?: number | null
  readonly usage?: number | null
}

export const aiProviders = (): ReadonlyArray<AiProviderMeta> =>
  platformPlugins.aiProviders().map((provider) => provider.meta)

export const findAiProviderMeta = (id: AiPickerProviderId): AiProviderMeta | undefined =>
  platformPlugins.aiProviders().find((provider) => provider.id === id)?.meta

/** True when an AI provider requires the person to supply an API base URL (built-in "custom" or empty defaultBaseUrl). */
export const aiProviderNeedsBaseUrl = (
  meta: Pick<AiProviderMeta, "id" | "defaultBaseUrl">,
): boolean => meta.id === "custom" || meta.defaultBaseUrl === ""

export const aiProviderName = (id: AiProviderId): string => {
  if (id === "chatgpt") return "ChatGPT"

  return findAiProviderMeta(id)?.name ?? id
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
