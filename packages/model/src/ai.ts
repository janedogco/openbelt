import * as Schema from "effect/Schema"

export const AiKeyProvider = Schema.Literals([
  "openai",
  "anthropic",
  "gemini",
  "opencode",
  "custom",
]).annotate({
  description:
    'BYOK AI provider: "openai", "anthropic", "gemini", "opencode", or "custom" (OpenAI-compatible endpoint). For OpenRouter, use ai_openrouter_connect.',
})

export type AiKeyProvider = typeof AiKeyProvider.Type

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
