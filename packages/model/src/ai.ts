import * as Schema from "effect/Schema"

const AI_PROVIDER_SLUG = /^[a-z](?:[a-z0-9]|-[a-z0-9]){0,31}$/

/** Valid picker AI provider slug: lowercase letter, then up to 31 lowercase letters, digits, or single dashes (excluding "chatgpt"). */
export const isValidAiProviderSlug = (slug: string): boolean =>
  AI_PROVIDER_SLUG.test(slug) && slug !== "chatgpt"

export const AiKeyProvider = Schema.String.annotate({
  description:
    'BYOK AI provider slug: built-in ("openai", "anthropic", "gemini", "opencode", or "custom") or a registered plugin AI provider. For OpenRouter, use ai_openrouter_connect.',
}).check(
  Schema.isPattern(AI_PROVIDER_SLUG),
  Schema.makeFilter((s: string) =>
    isValidAiProviderSlug(s) && s !== "openrouter"
      ? true
      : 'Expected a lowercase BYOK AI provider slug (not "openrouter" or "chatgpt")',
  ),
)

export type AiKeyProvider = typeof AiKeyProvider.Type

export const AiPickerProviderIdSchema = Schema.String.check(
  Schema.makeFilter((s: string) =>
    isValidAiProviderSlug(s) ? true : 'Expected a lowercase AI provider slug (not "chatgpt")',
  ),
)

export type AiPickerProviderId = typeof AiPickerProviderIdSchema.Type

export const AiProviderIdSchema = Schema.String.check(
  Schema.makeFilter((s: string) =>
    AI_PROVIDER_SLUG.test(s) ? true : "Expected a lowercase AI provider slug",
  ),
)

export type AiProviderId = typeof AiProviderIdSchema.Type

export const AutomationProvider = Schema.Literals([
  "chatgpt",
  "opencode",
  "openai",
  "openrouter",
  "anthropic",
  "gemini",
])

export const isAutomationProvider = Schema.is(AutomationProvider)

export const AiScopeSchema = Schema.Literals(["personal", "workspace"])

export type AiScope = typeof AiScopeSchema.Type
