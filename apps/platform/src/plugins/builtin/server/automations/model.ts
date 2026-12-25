import { Refused, AutomationProvider } from "@openbelt/model"
import type { AiResolveAgentResult } from "../../../contracts/ai.ts"
import { platformPlugins } from "../../../kernel/index.ts"
import * as Schema from "effect/Schema"

const KeyName = Schema.String.check(Schema.isPattern(/^OPENBELT_ROUTINE_[A-Z][A-Z0-9_]*$/))

export const Connection = Schema.Union([
  Schema.Struct({
    provider: AutomationProvider,
    source: Schema.Literal("personal"),
    account: Schema.optional(Schema.String),
  }),
  Schema.Struct({ provider: Schema.Literals(["opencode", "openai"]), source: KeyName }),
  Schema.Struct({
    provider: Schema.Literal("local"),
    source: KeyName,
    port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  }),
])

export type Transcript = { prompt: string; response?: string; stopReason?: string }

export const generator =
  (params: {
    connection: typeof Connection.Type
    model: string
    session: string
    timeoutMs?: number
    secret: (name: string) => string
    personal: () => Promise<AiResolveAgentResult>
    capture?: (transcript: Transcript) => void
    usage: (input: number, output: number) => void
  }) =>
  async (prompt: string) => {
    const { connection, session, model } = params
    let apiKey: string
    let baseUrl = "https://api.openai.com/v1"

    if (connection.source === "personal") {
      const result = await params.personal()

      if (!result.ok) throw new Refused({ message: "Connect the requested personal provider." })
      const auth = result.auth

      if (auth.kind === "siwc" && connection.provider === "chatgpt") apiKey = auth.accessToken
      else if (
        auth.kind === "provider" &&
        auth.scope === "personal" &&
        auth.provider === connection.provider
      ) {
        apiKey = auth.apiKey
        baseUrl = auth.baseUrl
      } else throw new Refused({ message: "The personal provider changed. No fallback was used." })
    } else apiKey = params.secret(connection.source)
    const runtime = platformPlugins.ai().runtime
    const models = runtime.createPlatformPiModels()

    const provider =
      connection.provider === "local" || connection.provider === "chatgpt"
        ? "openai"
        : connection.provider

    const base = runtime.resolvePlatformPiModel(models, provider, model, baseUrl)

    const target =
      connection.provider === "local"
        ? { ...base, baseUrl: `http://127.0.0.1:${connection.port}/v1` }
        : base

    const timeoutMs = params.timeoutMs ?? 180000
    const signal = AbortSignal.timeout(timeoutMs)

    params.capture?.({ prompt })

    const stream = models.streamSimple(
      target,
      { messages: [{ role: "user", content: prompt, timestamp: Date.now() }] },
      {
        apiKey,
        sessionId: session,
        maxRetries: 0,
        timeoutMs,
        signal,
        headers: { "User-Agent": "OpenBelt/1.0" },
      },
    )

    const result = await stream.result()

    const response = result.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("")

    params.capture?.({ prompt, response, stopReason: result.stopReason })
    params.usage(result.usage.input, result.usage.output)

    if (result.stopReason !== "stop")
      throw new Refused({
        message: signal.aborted
          ? "Model deadline expired."
          : `Model stopped with ${result.stopReason}. No partial response was used.`,
      })

    return response.trim()
  }
