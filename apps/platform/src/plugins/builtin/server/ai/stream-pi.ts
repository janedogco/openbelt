import type {
  Context,
  ImageContent,
  JsonObject,
  JsonValue,
  Message,
  SimpleStreamOptions,
  TextContent,
  Tool,
  ToolCall,
} from "@earendil-works/pi-ai"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import type { Json } from "@openbelt/model"
import { createPlatformPiModels, resolvePlatformPiModel } from "./pi.ts"
import { createSafeCustomFetch, usesSafeCustomAiFetch } from "./providers.ts"
import {
  AI_TIMEOUT_MS,
  ANSWER_TOOL,
  type AiMessage,
  type AiUsage,
  type MappedProviderError,
  modelFor,
  type ResolvedAiAuth,
  type ResolvedAttachment,
  type SseOutEvent,
  sseLine,
  type StepStreamParams,
} from "./schemas.ts"
import {
  decodeJsonFromString,
  normalizeAndValidateSchema,
  stripJsonCodeFence,
  toStrictSchema,
} from "./strict-schema.ts"

const PI_MODELS = createPlatformPiModels()

const mapPiErrorMessage = (msg: string): MappedProviderError => {
  const lower = msg.toLowerCase()

  if (/\b401\b|\b403\b|invalid api key|unauthorized|authentication|api_key_invalid/.test(lower))
    return { code: "needs_token", message: msg, retryable: false }

  if (/\b402\b|insufficient|credit|quota|billing/.test(lower))
    return { code: "quota_exceeded", message: msg, retryable: false }

  if (/\b429\b|rate.?limit|too many requests/.test(lower))
    return { code: "rate_limited", message: msg, retryable: true }

  if (/context.?length|maximum context|too many tokens/.test(lower))
    return { code: "context_too_long", message: msg, retryable: false }

  return {
    code: "provider_error",
    message: msg,
    retryable: /\b5\d\d\b|timeout|network/.test(lower),
  }
}

const toPiJsonValue = (v: Json): JsonValue => {
  if (v === null || Predicate.isString(v) || Predicate.isNumber(v) || Predicate.isBoolean(v))
    return v

  if (Array.isArray(v)) return v.map(toPiJsonValue)

  const out: JsonObject = {}

  for (const [k, val] of Object.entries(v)) out[k] = toPiJsonValue(val)

  return out
}

const toPiJsonObject = (v: Json): JsonObject => {
  if (
    v === null ||
    Predicate.isString(v) ||
    Predicate.isNumber(v) ||
    Predicate.isBoolean(v) ||
    Array.isArray(v)
  )
    return {}

  const out: JsonObject = {}

  for (const [k, val] of Object.entries(v)) out[k] = toPiJsonValue(val)

  return out
}

const toPiMessages = (
  messages: ReadonlyArray<AiMessage>,
  attachmentsByMessage: ReadonlyMap<number, ReadonlyArray<ResolvedAttachment>>,
  api: "anthropic-messages" | "google-generative-ai" | "openai-completions" | "openai-responses",
  provider: string,
  modelId: string,
): Array<Message> => {
  const out: Array<Message> = []
  const now = Date.now()

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]

    if (msg === undefined) continue

    if (msg.role === "user") {
      const files = attachmentsByMessage.get(i) ?? []

      if (files.length === 0) {
        out.push({ role: "user", content: msg.content, timestamp: now })
      } else {
        const parts: Array<TextContent | ImageContent> = [{ type: "text", text: msg.content }]

        for (const f of files) {
          if (f.mime.startsWith("image/")) {
            parts.push({ type: "image", data: f.dataBase64, mimeType: f.mime })
          }
        }

        out.push({ role: "user", content: parts, timestamp: now })
      }

      continue
    }

    if (msg.role === "assistant") {
      const content: Array<TextContent | ToolCall> = []

      if (msg.content !== "") content.push({ type: "text", text: msg.content })

      for (const call of msg.calls ?? []) {
        content.push({
          type: "toolCall",
          id: call.id,
          name: call.name,
          arguments: toPiJsonObject(call.input),
        })
      }

      out.push({
        role: "assistant",
        content,
        api,
        provider,
        model: modelId,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: (msg.calls?.length ?? 0) > 0 ? "toolUse" : "stop",
        timestamp: now,
      })

      continue
    }

    out.push({
      role: "toolResult",
      toolCallId: msg.callId,
      toolName: msg.name,
      content: [
        {
          type: "text",
          text: Predicate.isString(msg.result) ? msg.result : JSON.stringify(msg.result),
        },
      ],
      isError: msg.isError === true,
      timestamp: now,
    })
  }

  return out
}

/**
 * Execute one stateless provider step through Pi AI for non-Responses providers
 * (OpenCode Go, Anthropic, Google Gemini, and custom OpenAI-compatible endpoints).
 */
export const streamPiAiStep = (
  params: StepStreamParams,
  auth: Extract<ResolvedAiAuth, { readonly kind: "provider" }>,
): ReadableStream<Uint8Array> => {
  const { cfg, reach, body, tools, attachmentsByMessage, signal } = params
  const modelId = modelFor(cfg, auth, body.tier, body.model)
  const model = resolvePlatformPiModel(PI_MODELS, auth.provider, modelId, auth.baseUrl)
  const useAnswerTool = body.schema !== undefined

  const piTools: Array<Tool> = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: toStrictSchema(t.inputSchema),
  }))

  if (useAnswerTool && body.schema !== undefined) {
    piTools.push({
      name: ANSWER_TOOL,
      description: "Submit the final structured answer matching the required schema.",
      parameters: toStrictSchema(body.schema),
    })
  }

  const baseSystem = body.system?.trim() ?? ""

  const answerHint = useAnswerTool
    ? `When you have your final answer, call the ${ANSWER_TOOL} tool with the structured JSON result.`
    : ""

  const systemPrompt = [baseSystem, answerHint].filter(Boolean).join("\n\n")

  const piApi:
    | "anthropic-messages"
    | "google-generative-ai"
    | "openai-completions"
    | "openai-responses" = Match.value(model.api).pipe(
    Match.when("anthropic-messages", () => "anthropic-messages" as const),
    Match.when("google-generative-ai", () => "google-generative-ai" as const),
    Match.when("openai-responses", () => "openai-responses" as const),
    Match.orElse(() => "openai-completions" as const),
  )

  const context: Context = {
    messages: toPiMessages(body.messages, attachmentsByMessage, piApi, model.provider, model.id),
  }

  if (systemPrompt !== "") context.systemPrompt = systemPrompt

  if (piTools.length > 0) context.tools = piTools

  const toolByName = new Map(tools.map((t) => [t.name, t]))

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (ev: SseOutEvent) => {
        try {
          controller.enqueue(sseLine(ev))
        } catch {
          // stream already closed by client
        }
      }

      const reqSignal =
        signal !== undefined
          ? AbortSignal.any([signal, AbortSignal.timeout(AI_TIMEOUT_MS)])
          : AbortSignal.timeout(AI_TIMEOUT_MS)

      try {
        const piOpts: SimpleStreamOptions = {
          apiKey: auth.apiKey || "unused",
          signal: reqSignal,
          maxRetries: 0,
          timeoutMs: AI_TIMEOUT_MS,
        }

        if (usesSafeCustomAiFetch(auth.provider)) {
          piOpts.fetch = createSafeCustomFetch(reach, { stripAuth: auth.apiKey === "" })
        }

        if (auth.provider === "opencode") piOpts.sessionId = `ob-ai-${Date.now()}`

        if (body.toolChoice === "none") {
          piOpts.toolChoice = "none"
        } else if (body.toolChoice !== undefined && body.toolChoice !== "auto") {
          const forcedChoice = body.toolChoice

          piOpts.onPayload = (payload) => {
            if (!Predicate.isObject(payload)) return payload

            if (piApi === "openai-completions") {
              return {
                ...payload,
                tool_choice:
                  forcedChoice === "required"
                    ? "required"
                    : { type: "function", function: { name: forcedChoice } },
              }
            }

            if (piApi === "openai-responses") {
              return {
                ...payload,
                tool_choice:
                  forcedChoice === "required"
                    ? "required"
                    : { type: "function", name: forcedChoice },
              }
            }

            if (piApi === "anthropic-messages") {
              return {
                ...payload,
                tool_choice:
                  forcedChoice === "required"
                    ? { type: "any" }
                    : { type: "tool", name: forcedChoice },
              }
            }

            const existingConfig =
              "config" in payload && Predicate.isObject(payload.config) ? payload.config : {}

            return {
              ...payload,
              config: {
                ...existingConfig,
                toolConfig: {
                  functionCallingConfig:
                    forcedChoice === "required"
                      ? { mode: "ANY" }
                      : { mode: "ANY", allowedFunctionNames: [forcedChoice] },
                },
              },
            }
          }
        }

        const events = PI_MODELS.streamSimple(model, context, piOpts)

        let accumulatedText = ""
        let emittedToolCalls = 0
        let answerToolValue: Json | undefined

        for await (const ev of events) {
          if (ev.type === "text_delta" && ev.delta !== "") {
            accumulatedText += ev.delta
            emit({ type: "delta", text: ev.delta })
          } else if (ev.type === "thinking_delta") {
            emit({ type: "status", stage: "thinking" })
          } else if (ev.type === "toolcall_end") {
            const call = ev.toolCall

            if (call.name === ANSWER_TOOL) {
              answerToolValue = call.arguments
              continue
            }

            if (!toolByName.has(call.name) || call.argumentsError !== undefined) {
              emittedToolCalls += 1
              emit({
                type: "tool_call_raw_error",
                id: call.id,
                name: call.name,
                raw: call.argumentsError ?? JSON.stringify(call.arguments),
              })
              continue
            }

            emittedToolCalls += 1
            emit({
              type: "tool_call",
              id: call.id,
              name: call.name,
              input: call.arguments,
              readOnly: toolByName.get(call.name)?.readOnly ?? false,
            })
          }
        }

        const result = await events.result()

        if (result.stopReason === "aborted") {
          emit({
            type: "error",
            code: "aborted",
            message: "Request was cancelled",
            retryable: false,
          })
          controller.close()

          return
        }

        if (result.stopReason === "error") {
          const mapped = mapPiErrorMessage(result.errorMessage ?? "AI provider request failed")

          emit({ type: "error", ...mapped })
          controller.close()

          return
        }

        const usage: AiUsage = {
          inputTokens: result.usage.input,
          outputTokens: result.usage.output,
          reasoningTokens: result.usage.reasoning ?? 0,
          totalTokens: result.usage.totalTokens,
          costUsd: result.usage.cost.total > 0 ? result.usage.cost.total : null,
        }

        if (body.schema !== undefined) {
          let candidate: Json | undefined = answerToolValue

          if (candidate === undefined && emittedToolCalls === 0 && accumulatedText.trim() !== "") {
            const parsedJson = decodeJsonFromString(stripJsonCodeFence(accumulatedText))

            if (Option.isNone(parsedJson)) {
              emit({
                type: "error",
                code: "invalid_output",
                message: "Model output was not valid JSON",
                retryable: true,
              })
              controller.close()

              return
            }

            candidate = parsedJson.value
          }

          if (candidate !== undefined) {
            const checked = normalizeAndValidateSchema(body.schema, candidate)

            if (!checked.ok) {
              emit({
                type: "error",
                code: "invalid_output",
                message: `Model output did not match schema: ${checked.error}`,
                retryable: true,
              })
              controller.close()

              return
            }

            emit({ type: "step_done", data: checked.data, usage })
            controller.close()

            return
          }

          if (emittedToolCalls === 0) {
            emit({
              type: "error",
              code: "invalid_output",
              message: "Model returned no structured output",
              retryable: true,
            })
            controller.close()

            return
          }
        }

        emit({ type: "step_done", usage })
        controller.close()
      } catch (error) {
        const aborted = signal?.aborted === true

        emit({
          type: "error",
          code: aborted ? "aborted" : "provider_error",
          message: aborted
            ? "Request was cancelled"
            : error instanceof Error
              ? error.message
              : String(error),
          retryable: !aborted,
        })
        controller.close()
      }
    },
  })
}
