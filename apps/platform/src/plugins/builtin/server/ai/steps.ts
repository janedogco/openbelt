import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { ErrorCode, Json } from "@openbelt/model"
import type { JsonSchema } from "@openbelt/model/contracts"
import type { AiRuntimeConfig } from "../../../../lib/ai-shared.ts"
import type { Reach } from "../../../../lib/upstream-egress.ts"
import {
  type AiFunctionBody,
  type AiFunctionTool,
  type AiMessage,
  type AiSource,
  type AiTier,
  type AiUsage,
  type ResolvedAiAuth,
  type ResolvedAttachment,
  type SseOutEvent,
  sseLine,
  type StepStreamParams,
} from "./schemas.ts"
import { streamPiAiStep } from "./stream-pi.ts"
import { streamResponsesStep } from "./stream-responses.ts"

const buildStubValue = (s: JsonSchema, filesCount: number): Json => {
  if (s.enum !== undefined && s.enum.length > 0) return s.enum[0] ?? null

  if (s.const !== undefined) return s.const
  const primary = Array.isArray(s.type) ? s.type[0] : s.type

  if (primary === "integer") return 1875

  if (primary === "number") return 18.75

  if (primary === "boolean") return true

  if (primary === "null") return null

  if (primary === "array") return s.items === undefined ? [] : [buildStubValue(s.items, filesCount)]

  if (primary === "object" || s.properties !== undefined) {
    const out: Record<string, Json> = {}

    for (const [k, prop] of Object.entries(s.properties ?? {}))
      out[k] = buildStubValue(prop, filesCount)

    return out
  }

  return filesCount > 0 ? `stub-from-${filesCount}-file` : "stub"
}

/**
 * Deterministic stub stream for offline checks / `OPENBELT_AI_STUB=on` so `check_app`
 * can verify AI apps end-to-end without network calls or paid tokens.
 */
const stubStepStream = (params: StepStreamParams): ReadableStream<Uint8Array> => {
  const { body, tools, attachmentsByMessage } = params
  const step = body.step ?? 0
  const lastUserIdx = body.messages.findLastIndex((m) => m.role === "user")
  const lastUser = lastUserIdx === -1 ? undefined : body.messages[lastUserIdx]
  const turnMessages = lastUserIdx === -1 ? body.messages : body.messages.slice(lastUserIdx + 1)
  const turnTool = turnMessages.toReversed().find((m) => m.role === "tool")

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (ev: SseOutEvent) => controller.enqueue(sseLine(ev))

      const usage: AiUsage = {
        inputTokens: 12,
        outputTokens: 8,
        reasoningTokens: 0,
        totalTokens: 20,
        costUsd: 0,
      }

      if (body.webSearch === true && step === 0) {
        emit({ type: "status", stage: "searching", detail: "Searching the web" })
        emit({ type: "source", title: "OpenBelt Stub Source", url: "https://openbelt.com/docs" })
      }

      if (tools.length > 0 && turnTool === undefined && step === 0) {
        const chosen =
          body.toolChoice !== undefined &&
          body.toolChoice !== "auto" &&
          body.toolChoice !== "required"
            ? (tools.find((t) => t.name === body.toolChoice) ?? tools[0])
            : tools[0]

        if (chosen !== undefined) {
          emit({ type: "status", stage: "calling_tool", detail: chosen.name })
          const props = chosen.inputSchema.properties ?? {}
          const sampleInput: Record<string, Json> = {}

          for (const [k, s] of Object.entries(props)) {
            if (s.enum !== undefined && s.enum.length > 0) sampleInput[k] = s.enum[0] ?? "value"
            else if (s.type === "integer" || s.type === "number") sampleInput[k] = 1
            else if (s.type === "boolean") sampleInput[k] = true
            else
              sampleInput[k] =
                lastUser !== undefined && lastUser.role === "user"
                  ? lastUser.content.slice(0, 60)
                  : "stub"
          }

          emit({
            type: "tool_call",
            id: `stub_call_${step}`,
            name: chosen.name,
            input: sampleInput,
            readOnly: chosen.readOnly,
          })
          emit({ type: "step_done", usage })
          controller.close()

          return
        }
      }

      if (body.schema !== undefined) {
        const filesCount = [...attachmentsByMessage.values()].reduce(
          (n, list) => n + list.length,
          0,
        )

        const stubJson = buildStubValue(body.schema, filesCount)

        emit({ type: "delta", text: JSON.stringify(stubJson) })
        emit({ type: "step_done", data: stubJson, usage })
        controller.close()

        return
      }

      const reply =
        turnTool !== undefined
          ? `Completed ${turnTool.name}: ${Predicate.isString(turnTool.result) ? turnTool.result : JSON.stringify(turnTool.result)}`
          : `Stub reply to: ${lastUser !== undefined && lastUser.role === "user" ? lastUser.content : ""}`

      emit({ type: "delta", text: reply })
      emit({ type: "step_done", usage })
      controller.close()
    },
  })
}

/**
 * Execute one stateless provider step against OpenAI Responses API (SIWC, API key, OpenAI, OpenRouter)
 * or Pi AI (OpenCode Go, Anthropic, Gemini, custom OpenAI-compatible) and emit normalized SSE frames.
 */
export const streamAiStep = (params: StepStreamParams): ReadableStream<Uint8Array> => {
  if (params.auth.kind === "stub") return stubStepStream(params)

  if (
    params.auth.kind === "provider" &&
    params.auth.provider !== "openai" &&
    params.auth.provider !== "openrouter"
  ) {
    return streamPiAiStep(params, params.auth)
  }

  return streamResponsesStep(params, params.auth)
}

const AiErrorCodeSchema = Schema.Literals([
  "aborted",
  "refused",
  "invalid_output",
  "unsupported_feature",
  "quota_exceeded",
  "context_too_long",
  "stream_interrupted",
  "provider_error",
  "rate_limited",
  "needs_token",
  "needs_consent",
  "not_allowed",
])

const SseFrameSchema = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ type: Schema.Literal("delta"), text: Schema.String }),
      Schema.Struct({ type: Schema.Literal("status"), stage: Schema.String }),
      Schema.Struct({ type: Schema.Literal("source"), title: Schema.String, url: Schema.String }),
      Schema.Struct({
        type: Schema.Literal("tool_call"),
        id: Schema.String,
        name: Schema.String,
        input: Schema.Json,
        readOnly: Schema.Boolean,
      }),
      Schema.Struct({
        type: Schema.Literal("tool_call_raw_error"),
        id: Schema.String,
        name: Schema.String,
        raw: Schema.String,
      }),
      Schema.Struct({
        type: Schema.Literal("step_done"),
        data: Schema.optionalKey(Schema.Json),
        usage: Schema.Struct({
          inputTokens: Schema.Number,
          outputTokens: Schema.Number,
          reasoningTokens: Schema.Number,
          totalTokens: Schema.Number,
          costUsd: Schema.NullOr(Schema.Number),
        }),
      }),
      Schema.Struct({
        type: Schema.Literal("error"),
        code: AiErrorCodeSchema,
        message: Schema.String,
        retryable: Schema.Boolean,
      }),
    ]),
  ),
)

const consumeStepStream = async (
  stream: ReadableStream<Uint8Array>,
): Promise<
  | {
      readonly ok: true
      readonly text: string
      readonly data?: Json
      readonly sources: ReadonlyArray<AiSource>
      readonly toolCalls: ReadonlyArray<{
        readonly id: string
        readonly name: string
        readonly input: Json
        readonly rawError?: string
      }>
      readonly usage: AiUsage
    }
  | {
      readonly ok: false
      readonly code: ErrorCode
      readonly message: string
      readonly retryable: boolean
    }
> => {
  const reader = stream.getReader()
  const dec = new TextDecoder()
  let buf = ""
  let text = ""
  let data: Json | undefined
  let done = false

  let usage: AiUsage = {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    costUsd: null,
  }

  const sources: Array<AiSource> = []
  const toolCalls: Array<{ id: string; name: string; input: Json; rawError?: string }> = []

  while (true) {
    const chunk = await reader.read()

    if (chunk.done) break
    buf += dec.decode(chunk.value, { stream: true })
    let nl = buf.indexOf("\n")

    while (nl !== -1) {
      const line = buf.slice(0, nl).trim()

      buf = buf.slice(nl + 1)

      if (line.startsWith("data: ")) {
        const frame = SseFrameSchema(line.slice(6))

        if (Option.isSome(frame)) {
          const ev = frame.value

          if (ev.type === "delta") text += ev.text
          else if (ev.type === "source") sources.push({ title: ev.title, url: ev.url })
          else if (ev.type === "tool_call")
            toolCalls.push({ id: ev.id, name: ev.name, input: ev.input })
          else if (ev.type === "tool_call_raw_error")
            toolCalls.push({
              id: ev.id,
              name: ev.name,
              input: {},
              rawError: `Invalid tool arguments: not valid JSON (${ev.raw})`,
            })
          else if (ev.type === "step_done") {
            done = true
            data = ev.data
            usage = ev.usage
          } else if (ev.type === "error") {
            return { ok: false, code: ev.code, message: ev.message, retryable: ev.retryable }
          }
        }
      }

      nl = buf.indexOf("\n")
    }
  }

  if (!done) {
    return {
      ok: false,
      code: "stream_interrupted",
      message: "The AI stream ended before completion",
      retryable: true,
    }
  }

  return data === undefined
    ? { ok: true, text, sources, toolCalls, usage }
    : { ok: true, text, data, sources, toolCalls, usage }
}

type MutableStepBody = {
  messages: ReadonlyArray<AiMessage>
  step: number
  system?: string
  schema?: JsonSchema
  functions?: ReadonlyArray<string>
  toolChoice?: string
  webSearch?: boolean
  tier?: AiTier
  model?: string
}

/**
 * Run a full buffered multi-step AI call (used by `ctx.ai.run` inside server functions).
 */
export const runAiBuffered = Effect.fn("ai.runBuffered")(function* <RTool, RAway = never>(p: {
  readonly cfg: AiRuntimeConfig
  readonly reach: Reach
  readonly auth: ResolvedAiAuth
  readonly body: AiFunctionBody
  readonly tools: ReadonlyArray<AiFunctionTool>
  readonly attachmentsByMessage: ReadonlyMap<number, ReadonlyArray<ResolvedAttachment>>
  readonly runTool: (
    name: string,
    input: Json,
  ) => Effect.Effect<{ readonly ok: boolean; readonly value: Json }, never, RTool>
  readonly away?: <A>(eff: Effect.Effect<A>) => Effect.Effect<A, never, RAway>
}) {
  const maxSteps = Math.min(Math.max(p.body.maxSteps ?? 5, 1), 20)

  const firstUser: AiMessage =
    p.body.files === undefined
      ? { role: "user", content: p.body.prompt ?? "" }
      : { role: "user", content: p.body.prompt ?? "", files: p.body.files }

  const history: Array<AiMessage> =
    p.body.messages !== undefined ? [...p.body.messages] : [firstUser]

  const newMessages: Array<AiMessage> = []
  const allSources: Array<AiSource> = []

  const allCalls: Array<{
    readonly id: string
    readonly name: string
    readonly input: Json
    readonly result: Json
    readonly isError: boolean
  }> = []

  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let totalTokens = 0
  let costUsd: number | null = p.auth.kind === "siwc" || p.auth.kind === "stub" ? 0 : null
  let currentToolChoice = p.body.toolChoice

  for (let step = 0; step < maxSteps; step += 1) {
    const stepBody: MutableStepBody = { messages: history, step }

    if (p.body.system !== undefined) stepBody.system = p.body.system

    if (p.body.schema !== undefined) stepBody.schema = p.body.schema

    if (p.body.functions !== undefined) stepBody.functions = p.body.functions

    if (currentToolChoice !== undefined) stepBody.toolChoice = currentToolChoice

    if (p.body.webSearch !== undefined) stepBody.webSearch = p.body.webSearch

    if (p.body.tier !== undefined) stepBody.tier = p.body.tier

    if (p.body.model !== undefined) stepBody.model = p.body.model

    const stepEff = Effect.promise(() =>
      consumeStepStream(
        streamAiStep({
          cfg: p.cfg,
          reach: p.reach,
          auth: p.auth,
          body: stepBody,
          tools: p.tools,
          attachmentsByMessage: p.attachmentsByMessage,
        }),
      ),
    )

    const res = yield* p.away !== undefined ? p.away(stepEff) : stepEff

    if (!res.ok) return res

    inputTokens += res.usage.inputTokens
    outputTokens += res.usage.outputTokens
    reasoningTokens += res.usage.reasoningTokens
    totalTokens += res.usage.totalTokens

    if (res.usage.costUsd === null) costUsd = null

    for (const s of res.sources) allSources.push(s)

    const assistantMsg: AiMessage =
      res.toolCalls.length > 0
        ? {
            role: "assistant",
            content: res.text,
            calls: res.toolCalls.map((c) => ({ id: c.id, name: c.name, input: c.input })),
          }
        : { role: "assistant", content: res.text }

    history.push(assistantMsg)
    newMessages.push(assistantMsg)

    if (res.toolCalls.length === 0) {
      const totalUsage: AiUsage = {
        inputTokens,
        outputTokens,
        reasoningTokens,
        totalTokens,
        costUsd,
      }

      return res.data === undefined
        ? {
            ok: true as const,
            text: res.text,
            sources: allSources,
            calls: allCalls,
            messages: newMessages,
            usage: totalUsage,
          }
        : {
            ok: true as const,
            text: res.text,
            data: res.data,
            sources: allSources,
            calls: allCalls,
            messages: newMessages,
            usage: totalUsage,
          }
    }

    if (currentToolChoice !== undefined && currentToolChoice !== "auto") currentToolChoice = "auto"

    for (const call of res.toolCalls) {
      let result: Json
      let isError: boolean

      if (call.rawError !== undefined) {
        result = { error: call.rawError }
        isError = true
      } else {
        const ran = yield* p.runTool(call.name, call.input)

        result = ran.value
        isError = !ran.ok
      }

      allCalls.push({ id: call.id, name: call.name, input: call.input, result, isError })

      const toolMsg: AiMessage = {
        role: "tool",
        callId: call.id,
        name: call.name,
        result,
        isError,
      }

      history.push(toolMsg)
      newMessages.push(toolMsg)
    }
  }

  return {
    ok: false as const,
    code: "provider_error" as const,
    message: `AI loop reached maxSteps (${maxSteps}) without finishing`,
    retryable: false,
  }
})
