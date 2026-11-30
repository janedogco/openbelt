import * as Config from "effect/Config"
import { OPENROUTER_DEFAULT_API_BASE, OPENROUTER_DEFAULT_AUTH_BASE } from "./providers.ts"
import type { AiRuntimeConfig } from "./schemas.ts"
import { SIWC_RESOURCE } from "./siwc.ts"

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

export {
  AiFunctionBodySchema,
  AiStepBodySchema,
  aiStatusOf,
  apiKeyFromConfig,
  type ResolvedAiAuth,
  type ResolvedAttachment,
  resolveInlineAttachment,
  type StudioAiApi,
  studioKeylessFallback,
} from "./schemas.ts"

export {
  SIWC_MANAGE_URL,
  siwcAuthorizeUrl,
  siwcExchangeCode,
  siwcPkce,
  siwcRefreshToken,
  siwcRevokeToken,
} from "./siwc.ts"

export { runAiBuffered, streamAiStep } from "./steps.ts"
