import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import {
  buildResponsesInput,
  mapProviderError,
  type MutableProviderErrorBody,
  parseUsage,
  ProviderErrorBodySchema,
  ProviderSseEventSchema,
  type ResponsesApiPayload,
  type ResponsesApiTool,
} from "./responses-wire.ts"
import {
  AI_TIMEOUT_MS,
  ANSWER_TOOL,
  type AiUsage,
  modelFor,
  type ResolvedAiAuth,
  type SseOutEvent,
  sseLine,
  type StepStreamParams,
} from "./schemas.ts"
import {
  decodeJsonFromString,
  decodeJsonObject,
  normalizeAndValidateSchema,
  toStrictSchema,
} from "./strict-schema.ts"

export const streamResponsesStep = (
  params: StepStreamParams,
  auth: Exclude<ResolvedAiAuth, { readonly kind: "stub" }>,
): ReadableStream<Uint8Array> => {
  const { cfg, body, tools, attachmentsByMessage, signal } = params
  const model = modelFor(cfg, auth, body.tier, body.model)
  const isOpenRouter = auth.kind === "provider" && auth.provider === "openrouter"
  const useAnswerTool = body.schema !== undefined && (tools.length > 0 || body.webSearch === true)

  const apiTools: Array<ResponsesApiTool> = tools.map((t) => ({
    type: "function" as const,
    name: t.name,
    description: t.description,
    parameters: toStrictSchema(t.inputSchema),
    strict: true as const,
  }))

  if (body.webSearch === true) apiTools.push({ type: "web_search" })

  if (useAnswerTool && body.schema !== undefined) {
    apiTools.push({
      type: "function",
      name: ANSWER_TOOL,
      description: "Submit the final structured answer matching the required schema.",
      parameters: toStrictSchema(body.schema),
      strict: true,
    })
  }

  const payload: ResponsesApiPayload = {
    model,
    input: buildResponsesInput(body.messages, attachmentsByMessage),
    store: false,
    stream: true,
  }

  if (isOpenRouter) payload.max_output_tokens = 8192

  const baseSystem = body.system?.trim() ?? ""

  const answerHint = useAnswerTool
    ? `When you have your final answer, call the ${ANSWER_TOOL} tool with the structured JSON result.`
    : ""

  const instructions = [baseSystem, answerHint].filter(Boolean).join("\n\n")

  if (instructions !== "") payload.instructions = instructions

  if (apiTools.length > 0) payload.tools = apiTools

  if (body.toolChoice !== undefined && body.toolChoice !== "auto") {
    payload.tool_choice =
      body.toolChoice === "required" ? "required" : { type: "function", name: body.toolChoice }
  }

  if (body.schema !== undefined && !useAnswerTool) {
    payload.text = {
      format: {
        type: "json_schema",
        name: "openbelt_output",
        strict: true,
        schema: toStrictSchema(body.schema),
      },
    }
  }

  if (body.tier === "fast" && model.includes("6.2")) {
    payload.reasoning = { effort: "low" }
  }

  const token = auth.kind === "siwc" ? auth.accessToken : auth.apiKey
  const endpoint = `${auth.baseUrl.replace(/\/+$/, "")}/responses`
  const toolByName = new Map(tools.map((t) => [t.name, t]))

  const headers = new Headers({
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "text/event-stream",
  })

  if (isOpenRouter) {
    headers.set("http-referer", "https://openbelt.com")
    headers.set("x-title", "OpenBelt")
  }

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
        const res = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal: reqSignal,
        })

        if (!res.ok || res.body === null) {
          const text = await res.text().catch(() => "")

          const parsedBody = Option.getOrElse(
            Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(text).pipe(
              Option.flatMap((j) => ProviderErrorBodySchema(j)),
            ),
            () => ({ detail: text }),
          )

          const mapped = mapProviderError(res.status, parsedBody)

          emit({ type: "error", ...mapped })
          controller.close()

          return
        }

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        let accumulatedText = ""
        let completed = false
        let emittedError = false
        let emittedToolCalls = 0

        let usage: AiUsage = {
          inputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          costUsd: auth.kind === "siwc" ? 0 : null,
        }

        let answerToolRaw: string | undefined
        const seenSources = new Set<string>()

        const pushSource = (title: string, url: string) => {
          if (!/^https?:\/\//i.test(url) || seenSources.has(url)) return
          seenSources.add(url)
          emit({ type: "source", title: title || url, url })
        }

        const handleEvent = (
          ev: Option.Option.Value<ReturnType<typeof ProviderSseEventSchema>>,
        ) => {
          const kind = ev.type

          if (kind === "response.output_text.delta") {
            if (Predicate.isString(ev.delta) && ev.delta !== "") {
              accumulatedText += ev.delta
              emit({ type: "delta", text: ev.delta })
            }

            return
          }

          if (
            kind === "response.web_search_call.in_progress" ||
            kind === "response.web_search_call.searching"
          ) {
            emit({ type: "status", stage: "searching", detail: "Searching the web" })

            return
          }

          if (
            kind === "response.reasoning_summary_text.delta" ||
            kind === "response.reasoning.delta"
          ) {
            emit({ type: "status", stage: "thinking" })

            return
          }

          if (kind === "response.output_text.annotation.added") {
            const ann = ev.annotation

            if (
              ann !== undefined &&
              ann !== null &&
              ann.type === "url_citation" &&
              ann.url !== undefined &&
              ann.url !== null
            ) {
              pushSource(ann.title ?? ann.url, ann.url)
            }

            return
          }

          if (kind === "response.output_item.done") {
            const item = ev.item

            if (item === undefined || item === null) return

            if (item.type === "function_call") {
              const name = item.name ?? ""
              const id = item.call_id ?? item.id ?? `call_${Date.now()}`
              const rawArgs = item.arguments ?? "{}"

              if (name === ANSWER_TOOL) {
                answerToolRaw = rawArgs

                return
              }

              if (!toolByName.has(name)) {
                emittedToolCalls += 1
                emit({ type: "tool_call_raw_error", id, name, raw: rawArgs })

                return
              }

              emittedToolCalls += 1
              const parsedArgs = decodeJsonObject(rawArgs)

              if (Option.isNone(parsedArgs)) {
                emit({ type: "tool_call_raw_error", id, name, raw: rawArgs })
              } else {
                emit({
                  type: "tool_call",
                  id,
                  name,
                  input: parsedArgs.value,
                  readOnly: toolByName.get(name)?.readOnly ?? false,
                })
              }

              return
            }

            if (item.type === "message") {
              for (const part of item.content ?? []) {
                if (part.type === "refusal") {
                  emittedError = true
                  emit({
                    type: "error",
                    code: "refused",
                    message: part.refusal ?? "The model refused to answer",
                    retryable: false,
                  })
                }

                for (const ann of part.annotations ?? []) {
                  if (ann.type === "url_citation" && ann.url !== undefined && ann.url !== null) {
                    pushSource(ann.title ?? ann.url, ann.url)
                  }
                }
              }
            }

            return
          }

          if (kind === "response.failed" || kind === "error") {
            const errPayload: MutableProviderErrorBody = {}

            const pickError = (
              field:
                | string
                | {
                    readonly code?: string | number | null
                    readonly message?: string | null
                  }
                | null
                | undefined,
            ) => {
              if (field === undefined || field === null) return

              if (Predicate.isString(field)) {
                errPayload.error = field

                return
              }

              const hasCode = field.code !== undefined && field.code !== null
              const hasMessage = field.message !== undefined && field.message !== null

              if (hasCode && hasMessage)
                errPayload.error = { code: field.code, message: field.message }
              else if (hasCode) errPayload.error = { code: field.code }
              else if (hasMessage) errPayload.error = { message: field.message }
              else errPayload.error = {}
            }

            if (
              kind === "response.failed" &&
              ev.response?.error !== undefined &&
              ev.response.error !== null
            ) {
              pickError(ev.response.error)
            } else {
              pickError(ev.error)

              if (ev.detail !== undefined && ev.detail !== null) errPayload.detail = ev.detail

              if (ev.code !== undefined && ev.code !== null) errPayload.code = ev.code

              if (ev.message !== undefined && ev.message !== null) errPayload.message = ev.message
            }

            const mapped = mapProviderError(500, errPayload)

            emittedError = true
            emit({ type: "error", ...mapped })
            completed = true

            return
          }

          if (kind === "response.incomplete") {
            emittedError = true
            emit({
              type: "error",
              code: "stream_interrupted",
              message: "The model stopped before finishing its response",
              retryable: true,
            })
            completed = true

            return
          }

          if (kind === "response.completed") {
            completed = true
            usage = parseUsage(ev.response?.usage, auth.kind === "siwc")
          }
        }

        while (true) {
          const { done, value } = await reader.read()

          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf("\n")

          while (nl !== -1) {
            const line = buffer.slice(0, nl).trim()

            buffer = buffer.slice(nl + 1)

            if (line.startsWith("data: ")) {
              const raw = line.slice(6).trim()

              if (raw !== "" && raw !== "[DONE]") {
                const parsedEv = ProviderSseEventSchema(raw)

                if (Option.isSome(parsedEv)) handleEvent(parsedEv.value)
              }
            }

            nl = buffer.indexOf("\n")
          }
        }

        if (emittedError) {
          controller.close()

          return
        }

        if (!completed) {
          emit({
            type: "error",
            code: "stream_interrupted",
            message: "The AI stream ended before completion",
            retryable: true,
          })
          controller.close()

          return
        }

        if (body.schema !== undefined) {
          const rawJsonText = useAnswerTool
            ? (answerToolRaw ??
              (emittedToolCalls === 0 && accumulatedText.trim() !== ""
                ? accumulatedText
                : undefined))
            : accumulatedText

          if (rawJsonText !== undefined) {
            const parsedJson = decodeJsonFromString(rawJsonText)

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

            const checked = normalizeAndValidateSchema(body.schema, parsedJson.value)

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
