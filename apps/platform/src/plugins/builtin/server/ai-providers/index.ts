import * as Effect from "effect/Effect"
import type { AiProviderPlugin } from "../../../contracts/ai.ts"
import { define } from "../../../kernel/host.ts"

const OPENROUTER_DEFAULT_API_BASE = "https://openrouter.ai/api/v1"

const BUILTIN_AI_PROVIDERS: ReadonlyArray<AiProviderPlugin> = [
  {
    id: "openrouter",
    meta: {
      id: "openrouter",
      name: "OpenRouter",
      tag: "Sign in",
      authKind: "oauth",
      defaultBaseUrl: OPENROUTER_DEFAULT_API_BASE,
      keyUrl: "https://openrouter.ai/settings/keys",
      keyUrlLabel: "openrouter.ai/settings/keys",
      keyPlaceholder: "sk-or-v1-…",
      manageUrl: "https://openrouter.ai/settings/keys",
      defaultModels: {
        fast: "openai/gpt-6.1-terra",
        balanced: "openai/gpt-6.1-sol",
        deep: "openai/gpt-6-astra",
        studio: "openai/gpt-6-luna",
      },
      capabilities: { vision: true, pdf: true, webSearch: true },
    },
  },
  {
    id: "opencode",
    meta: {
      id: "opencode",
      name: "OpenCode Go",
      tag: "API key",
      authKind: "api_key",
      defaultBaseUrl: "https://opencode.ai/inference/go/openai/v1",
      keyUrl: "https://opencode.ai/auth",
      keyUrlLabel: "opencode.ai/auth",
      keyPlaceholder: "sk-…",
      manageUrl: "https://opencode.ai/auth",
      defaultModels: {
        fast: "glm-5.3-flash",
        balanced: "glm-5.3",
        deep: "kimi-k3.1-pro",
        studio: "gpt-6-luna",
      },
      capabilities: { vision: true, pdf: false, webSearch: false },
    },
  },
  {
    id: "openai",
    meta: {
      id: "openai",
      name: "OpenAI",
      tag: "API key",
      authKind: "api_key",
      defaultBaseUrl: "https://api.openai.com/v1",
      keyUrl: "https://platform.openai.com/api-keys",
      keyUrlLabel: "platform.openai.com/api-keys",
      keyPlaceholder: "sk-…",
      manageUrl: "https://platform.openai.com/usage",
      defaultModels: {
        fast: "gpt-6.1-terra",
        balanced: "gpt-6.1-sol",
        deep: "gpt-6-astra",
        studio: "gpt-6-luna",
      },
      capabilities: { vision: true, pdf: true, webSearch: true },
    },
  },
  {
    id: "anthropic",
    meta: {
      id: "anthropic",
      name: "Anthropic",
      tag: "API key",
      authKind: "api_key",
      defaultBaseUrl: "https://api.anthropic.com",
      keyUrl: "https://console.anthropic.com/settings/keys",
      keyUrlLabel: "console.anthropic.com",
      keyPlaceholder: "sk-ant-…",
      manageUrl: "https://console.anthropic.com/settings/usage",
      defaultModels: {
        fast: "claude-haiku-5-5",
        balanced: "claude-sonnet-5-5",
        deep: "claude-opus-5-5",
        studio: "claude-sonnet-5-5",
      },
      capabilities: { vision: true, pdf: false, webSearch: false },
    },
  },
  {
    id: "gemini",
    meta: {
      id: "gemini",
      name: "Gemini",
      tag: "API key",
      authKind: "api_key",
      defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
      keyUrl: "https://aistudio.google.com/apikey",
      keyUrlLabel: "aistudio.google.com/apikey",
      keyPlaceholder: "AIza…",
      manageUrl: "https://aistudio.google.com/apikey",
      defaultModels: {
        fast: "gemini-flash-latest",
        balanced: "gemini-pro-latest",
        deep: "gemini-4-argon",
        studio: "gemini-pro-latest",
      },
      capabilities: { vision: true, pdf: false, webSearch: false },
    },
  },
  {
    id: "custom",
    meta: {
      id: "custom",
      name: "Other",
      tag: "Base URL",
      authKind: "api_key",
      defaultBaseUrl: "",
      keyUrl: null,
      keyUrlLabel: null,
      keyPlaceholder: "Optional API key",
      manageUrl: null,
      defaultModels: {
        fast: "gpt-6.1-terra",
        balanced: "gpt-6.1-sol",
        deep: "gpt-6-astra",
        studio: "gpt-6-luna",
      },
      capabilities: { vision: true, pdf: false, webSearch: false },
    },
  },
]

export const aiProvidersPlugin = define({
  id: "ai-providers",
  effect: Effect.fn("plugin.ai-providers")(function* (host) {
    for (const provider of BUILTIN_AI_PROVIDERS) {
      yield* host.ai.registerProvider(provider)
    }
  }),
})
