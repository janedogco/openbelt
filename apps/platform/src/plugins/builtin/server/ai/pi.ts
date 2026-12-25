// Shared Pi AI Models registry for multi-provider inference (used by both app AI steps and Studio).
import type { Api, Model, OpenAICompletionsCompat } from "@earendil-works/pi-ai"
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy"
import { createModels, createProvider, type Models } from "@earendil-works/pi-ai/models"
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic"
import { googleProvider } from "@earendil-works/pi-ai/providers/google"
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai"
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go"
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter"
import {
  findAiProviderMeta,
  OPENROUTER_DEFAULT_API_BASE,
  type AiPickerProviderId,
} from "../../../../lib/ai-shared.ts"

const OPENAI_DEFAULT_BASE = "https://api.openai.com/v1"

const COMPLETIONS_COMPAT: OpenAICompletionsCompat = {
  supportsStore: false,
  supportsDeveloperRole: false,
  supportsReasoningEffort: true,
  supportsUsageInStreaming: true,
  supportsStrictMode: false,
  maxTokensField: "max_tokens",
  supportsMidConvoSystemMessages: false,
}

export const buildCompletionsModel = (
  id: string,
  baseUrl: string,
  provider = "openai-compatible",
): Model<"openai-completions"> => ({
  id,
  name: id,
  api: "openai-completions",
  provider,
  baseUrl: baseUrl.replace(/\/+$/, ""),
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
  compat: COMPLETIONS_COMPAT,
})

export const createPlatformPiModels = (): Models => {
  const models = createModels()

  models.setProvider(openaiProvider())
  models.setProvider(openrouterProvider())
  models.setProvider(opencodeGoProvider())
  models.setProvider(anthropicProvider())
  models.setProvider(googleProvider())
  models.setProvider(
    createProvider({
      id: "openai-compatible",
      name: "OpenAI Compatible",
      baseUrl: OPENAI_DEFAULT_BASE,
      auth: {
        apiKey: {
          name: "API key",
          resolve: () => Promise.resolve({ auth: {} }),
        },
      },
      models: [],
      api: openAICompletionsApi(),
    }),
  )

  return models
}

const firstCatalogModel = (models: Models, providerId: string): Model<Api> | undefined => {
  const list = models.getModels(providerId)

  return list[0]
}

/**
 * Resolve a Pi AI `Model` for any OpenBelt picker provider.
 * Preserves per-model catalog base URLs (e.g. OpenCode Go and OpenRouter Anthropic models)
 * and falls back to openai-completions for unknown model IDs on multi-backend routers.
 */
export const resolvePlatformPiModel = (
  models: Models,
  provider: AiPickerProviderId,
  modelId: string,
  baseUrl: string,
): Model<Api> => {
  const normalizedBase = baseUrl.replace(/\/+$/, "")

  if (provider === "custom") {
    return buildCompletionsModel(modelId, normalizedBase, "openai-compatible")
  }

  if (provider === "opencode") {
    const known = models.getModel("opencode-go", modelId)

    if (known !== undefined) {
      return { ...known, id: modelId, name: modelId }
    }

    return buildCompletionsModel(
      modelId,
      findAiProviderMeta("opencode")?.defaultBaseUrl ?? normalizedBase,
      "opencode-go",
    )
  }

  if (provider === "openrouter") {
    const known = models.getModel("openrouter", modelId)

    if (known !== undefined) {
      const resolvedBase =
        known.api === "anthropic-messages"
          ? normalizedBase === "" || normalizedBase === OPENROUTER_DEFAULT_API_BASE
            ? known.baseUrl
            : normalizedBase.replace(/\/v1$/, "")
          : normalizedBase || known.baseUrl

      return {
        ...known,
        id: modelId,
        name: modelId,
        baseUrl: resolvedBase,
      }
    }

    return buildCompletionsModel(
      modelId,
      normalizedBase || OPENROUTER_DEFAULT_API_BASE,
      "openrouter",
    )
  }

  if (provider === "anthropic") {
    const known = models.getModel("anthropic", modelId) ?? firstCatalogModel(models, "anthropic")

    if (known !== undefined) {
      return { ...known, id: modelId, name: modelId }
    }

    return {
      id: modelId,
      name: modelId,
      api: "anthropic-messages",
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: 16_384,
    }
  }

  if (provider === "gemini") {
    const known = models.getModel("google", modelId) ?? firstCatalogModel(models, "google")

    if (known !== undefined) {
      return { ...known, id: modelId, name: modelId }
    }

    return {
      id: modelId,
      name: modelId,
      api: "google-generative-ai",
      provider: "google",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1_000_000,
      maxTokens: 16_384,
    }
  }

  if (provider === "openai") {
    const known = models.getModel("openai", modelId) ?? firstCatalogModel(models, "openai")

    if (known !== undefined) {
      return {
        ...known,
        id: modelId,
        name: modelId,
        api: "openai-responses",
        provider: "openai",
        baseUrl: OPENAI_DEFAULT_BASE,
      }
    }

    return buildCompletionsModel(modelId, OPENAI_DEFAULT_BASE, "openai-compatible")
  }

  const pluginBase = normalizedBase || findAiProviderMeta(provider)?.defaultBaseUrl || ""

  return buildCompletionsModel(modelId, pluginBase, "openai-compatible")
}
