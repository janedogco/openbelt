// Pi AI Models adapter for OpenBelt's built-in Studio agent.
// Resolves per-request credentials from WorkspaceDO (Sign in with ChatGPT OAuth token with automatic
// refresh, OPENBELT_AI_API_KEY, or deterministic OPENBELT_AI_STUB=on) and calls OpenAI Responses API
// with SIWC-compatible settings (store: false, top-level tools, unsupported fields omitted).
import type {
  AssistantMessage,
  Context,
  Model,
  SimpleStreamOptions,
  TextContent,
} from "@earendil-works/pi-ai"
import { createModels, type Models } from "@earendil-works/pi-ai/models"
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai"
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"
import * as Predicate from "effect/Predicate"
import { findAiProviderMeta, type StudioAiApi } from "../../../../../lib/ai-shared.ts"
import type { Reach } from "../../../../../lib/upstream-egress.ts"
import type { ResolvedAiAuth } from "../../../../contracts/ai.ts"
import { platformPlugins } from "../../../../kernel/index.ts"
import { createDeployHtmlExtractor, formatBytes, toolStreamLabel } from "./stream.ts"

export type AgentAuthResult =
  | {
      readonly ok: true
      readonly auth: ResolvedAiAuth
      readonly model: string
      readonly api?: StudioAiApi
      readonly connectUrl: string | null
    }
  | {
      readonly ok: false
      readonly code: "needs_token" | "denied"
      readonly message: string
      readonly connectUrl?: string | null
    }

const STREAM_MS = 180_000

const OPENAI_DEFAULT_BASE = "https://api.openai.com/v1"

const zeroUsage = () => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
})

const failed = (
  model: { readonly api: AssistantMessage["api"]; readonly provider: string; readonly id: string },
  why: string,
  aborted: boolean,
): AssistantMessage => ({
  role: "assistant",
  content: [],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: zeroUsage(),
  stopReason: aborted ? "aborted" : "error",
  errorMessage: why,
  timestamp: Date.now(),
})

type UserContent = string | ReadonlyArray<{ readonly type: string; readonly text?: string }>

const textFromContent = (content: UserContent): string => {
  if (Predicate.isString(content)) return content

  return content
    .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
    .join(" ")
}

const escapeHtml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")

const waitWithSignal = (ms: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new Error("Aborted"))

      return
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)

    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error("Aborted"))
    }

    signal?.addEventListener("abort", onAbort, { once: true })
  })

const makeStubPartial = (requested: Model<"openai-responses">, text: string): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text } satisfies TextContent],
  api: requested.api,
  provider: requested.provider,
  model: requested.id,
  usage: {
    input: 180,
    output: 32,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 212,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
  timestamp: Date.now(),
})

const stubPageHtml = (app: string, prompt: string, versionNum: number) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(app)}</title>
  <style>
    :root { font-family: system-ui, -apple-system, sans-serif; color-scheme: light dark; }
    body { margin: 0; padding: 32px 24px; max-width: 720px; margin-inline: auto; line-height: 1.5; }
    .card { border: 1px solid color-mix(in srgb, currentColor 14%, transparent); border-radius: 12px; padding: 20px; margin-top: 16px; }
    h1 { margin: 0 0 8px; font-size: 28px; letter-spacing: -0.02em; }
    .meta { opacity: 0.65; font-size: 13px; }
    button { padding: 8px 14px; border-radius: 8px; border: 1px solid color-mix(in srgb, currentColor 20%, transparent); background: transparent; color: inherit; cursor: pointer; font: inherit; }
  </style>
</head>
<body>
  <h1 id="title">${escapeHtml(app)}</h1>
  <div class="meta">Draft build #${versionNum}</div>
  <div class="card">
    <p id="prompt-echo">${escapeHtml(prompt)}</p>
    <button id="ping" type="button">Add item</button>
    <ul id="items"></ul>
  </div>
  <script>
    let n = 0;
    document.getElementById("ping").addEventListener("click", () => {
      n += 1;
      const li = document.createElement("li");
      li.textContent = "Item " + n;
      document.getElementById("items").appendChild(li);
    });
  </script>
</body>
</html>`

/** Deterministic stub model for OPENBELT_AI_STUB=on: calls deploy_app on turn 1, then replies with streamed text. */
const streamStub = (
  requested: Model<"openai-responses">,
  context: Context,
  options: SimpleStreamOptions | undefined,
  appName: string,
  preview: string,
) => {
  const output = createAssistantMessageEventStream()

  const go = async () => {
    const messages = context.messages

    let lastUserIdx = -1

    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "user") {
        lastUserIdx = i
        break
      }
    }

    const lastUser = lastUserIdx >= 0 ? messages[lastUserIdx] : undefined

    const imageCount =
      lastUser !== undefined && lastUser.role === "user" && !Predicate.isString(lastUser.content)
        ? lastUser.content.filter((part) => part.type === "image").length
        : 0

    const rawPrompt =
      lastUser !== undefined && lastUser.role === "user"
        ? textFromContent(lastUser.content).trim()
        : "New app"

    const prompt =
      rawPrompt !== ""
        ? rawPrompt
        : imageCount > 0
          ? `Attached ${imageCount} ${imageCount === 1 ? "image" : "images"}`
          : "New app"

    let toolResultsSinceUser = 0
    let totalUserTurns = 0

    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i]

      if (m?.role === "user") totalUserTurns += 1

      if (i > lastUserIdx && m?.role === "toolResult") toolResultsSinceUser += 1
    }

    const link = /^connect app ([a-z0-9-]+)$/.exec(prompt)?.[1]
    const reference = /^(app_info|app_files) (.+)$/.exec(prompt)
    const lookup = /^find apps (.+)$/i.exec(prompt)?.[1]
    const slowMatch = /\[slow:(\d+)\]/i.exec(prompt)
    const delayMs = slowMatch === null ? 25 : Math.min(Number(slowMatch[1]), 10_000)

    await waitWithSignal(delayMs, options?.signal)

    if (toolResultsSinceUser === 0) {
      const callId = `stub_deploy_${totalUserTurns}`

      const name = reference ? (reference[1] ?? "app_info") : lookup ? "find_apps" : "deploy_app"

      const args = prompt.startsWith("edit metadata ")
        ? {
            app: appName,
            preview,
            keep_others: true,
            files: [{ path: "note.txt", content: prompt }],
          }
        : link
          ? { app: appName, preview, keep_others: true, connected_apps: [link] }
          : reference
            ? { app: reference[2] ?? "" }
            : lookup
              ? { query: lookup }
              : {
                  app: appName,
                  preview,
                  description: prompt.slice(0, 120),
                  files: [
                    {
                      path: "index.html",
                      content: stubPageHtml(appName, prompt, totalUserTurns),
                    },
                  ],
                }

      const message: AssistantMessage = {
        role: "assistant",
        content: [{ type: "toolCall", id: callId, name, arguments: args }],
        api: requested.api,
        provider: requested.provider,
        model: requested.id,
        usage: {
          input: 120,
          output: 45,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 165,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse",
        timestamp: Date.now(),
      }

      output.push({ type: "start", partial: { ...message, content: [] } })
      output.push({ type: "toolcall_start", contentIndex: 0, partial: message })

      const rawArgs = JSON.stringify(args)
      const mid = Math.floor(rawArgs.length / 2)

      output.push({
        type: "toolcall_delta",
        contentIndex: 0,
        delta: rawArgs.slice(0, mid),
        partial: message,
      })
      output.push({
        type: "toolcall_delta",
        contentIndex: 0,
        delta: rawArgs.slice(mid),
        partial: message,
      })
      output.push({
        type: "toolcall_end",
        contentIndex: 0,
        toolCall: { type: "toolCall", id: callId, name, arguments: args },
        partial: message,
      })
      output.push({ type: "done", reason: "toolUse", message })
      output.end(message)

      return
    }

    const imageNote =
      imageCount > 0 && rawPrompt !== ""
        ? ` (${imageCount} ${imageCount === 1 ? "image" : "images"})`
        : ""

    const errorCount = [...rawPrompt.matchAll(/^- browser error on /gm)].length

    const errorNote =
      errorCount > 0 ? ` (${errorCount} browser ${errorCount === 1 ? "error" : "errors"})` : ""

    const reply =
      lookup || reference
        ? "I checked the workspace."
        : `Updated ${appName} in draft for "${prompt.slice(0, 80)}"${imageNote}${errorNote}. Review the preview and click Save when ready.`

    const words = reply.split(" ")
    let acc = ""

    output.push({ type: "start", partial: makeStubPartial(requested, "") })
    output.push({ type: "text_start", contentIndex: 0, partial: makeStubPartial(requested, "") })

    for (let i = 0; i < words.length; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential simulated token stream
      await waitWithSignal(12, options?.signal)
      const chunk = (i === 0 ? "" : " ") + (words[i] ?? "")

      acc += chunk
      output.push({
        type: "text_delta",
        contentIndex: 0,
        delta: chunk,
        partial: makeStubPartial(requested, acc),
      })
    }

    const finalMsg = makeStubPartial(requested, acc)

    output.push({ type: "text_end", contentIndex: 0, content: acc, partial: finalMsg })
    output.push({ type: "done", reason: "stop", message: finalMsg })
    output.end(finalMsg)
  }

  void go().catch((error: Error) => {
    const aborted = options?.signal?.aborted === true
    const errMsg = failed(requested, aborted ? "Stopped." : error.message, aborted)

    output.push({ type: "error", reason: aborted ? "aborted" : "error", error: errMsg })
    output.end(errMsg)
  })

  return output
}

export type AgentStreamActivity = {
  readonly step: string
  readonly meta: string | null
  readonly thinking: string
  readonly detail: string
}

const DRAFT_THROTTLE_MS = 150

const resolveCompletionsModel = (id: string, baseUrl: string): Model<"openai-completions"> =>
  platformPlugins.ai().runtime.buildCompletionsModel(id, baseUrl, "openai-compatible")

export const agentModels = (
  ask: () => Promise<AgentAuthResult>,
  meta: () => { readonly app: string; readonly preview: string },
  reach: Reach,
  onDebug?: (info: {
    readonly model: string
    readonly provider: string
    readonly authKind: string
    readonly error?: string
  }) => void,
  onStream?: {
    readonly onDraftHtml?: (html: string | null) => void
    readonly onActivity?: (activity: AgentStreamActivity | null) => void
  },
): Models => {
  let cachedBase:
    | ReturnType<ReturnType<typeof platformPlugins.ai>["runtime"]["createPlatformPiModels"]>
    | undefined

  const getBase = () => (cachedBase ??= platformPlugins.ai().runtime.createPlatformPiModels())

  const resolveModel = (id: string, baseUrl: string): Model<"openai-responses"> => {
    const base = getBase()
    const template = base.getModel("openai", "gpt-6.1-sol") ?? base.getModel("openai", "gpt-5.4")
    const known = base.getModel("openai", id) ?? template

    if (known === undefined) throw new Error(`OpenAI model template missing for ${id}`)

    // Keep standard top-level `tools` and `store: false` across SIWC, API keys, and custom base URLs.
    // Keep baseUrl === "https://api.openai.com/v1" when rewriting fetch so pi-ai's isChatGPTSignIn() matches.
    return {
      ...known,
      id,
      name: id,
      api: "openai-responses",
      provider: "openai",
      baseUrl,
      compat: {
        supportsStrictMode: true,
        supportsMidConvoSystemMessages: true,
        supportsAdditionalTools: false,
        supportsToolSearch: false,
        supportsExplicitPromptCacheMode: false,
        supportsMidConvoEffort: false,
      },
    }
  }

  const all = createModels()

  all.setProvider(openaiProvider())

  all.getModel = (provider, id) =>
    provider === "openai" ? resolveModel(id, OPENAI_DEFAULT_BASE) : undefined

  all.streamSimple = (requested, context, options) => {
    const output = createAssistantMessageEventStream()

    const go = async () => {
      options?.signal?.throwIfAborted()

      const asked = await ask()

      if (!asked.ok) {
        const message = failed(requested, asked.message, false)

        onDebug?.({
          model: requested.id,
          provider: "openai",
          authKind: "none",
          error: asked.message,
        })
        output.push({ type: "error", reason: "error", error: message })
        output.end(message)

        return
      }

      const { auth } = asked
      const modelId = asked.model

      onDebug?.({ model: modelId, provider: "openai", authKind: auth.kind })

      const onDraftHtml = onStream?.onDraftHtml
      const onActivity = onStream?.onActivity

      const forwardEvents = async (events: AsyncIterable<Parameters<typeof output.push>[0]>) => {
        const extractor = createDeployHtmlExtractor()
        let activeToolIdx: number | null = null
        let activeToolName: string | null = null
        let lastDraftAt = 0
        let lastActivityAt = 0
        let emittedDraft = false
        let thinkingAcc = ""
        let toolArgBytes = 0

        const flushDraft = (force: boolean) => {
          if (onDraftHtml === undefined) return
          const now = Date.now()

          if (!force && now - lastDraftAt < DRAFT_THROTTLE_MS) return
          const html = extractor.html()

          if (html === null || html.length < 80) return
          lastDraftAt = now
          emittedDraft = true
          onDraftHtml(html)
        }

        const flushActivity = (force: boolean) => {
          if (onActivity === undefined) return
          const now = Date.now()

          if (!force && now - lastActivityAt < DRAFT_THROTTLE_MS) return
          lastActivityAt = now

          if (activeToolName !== null) {
            const isDeploy = activeToolName === "deploy_app"
            const file = isDeploy ? extractor.currentFile() : null
            const bytes = isDeploy ? extractor.bytes() : toolArgBytes

            onActivity({
              step: toolStreamLabel(activeToolName, file),
              meta: bytes > 0 ? formatBytes(bytes) : null,
              thinking: thinkingAcc,
              detail: isDeploy ? extractor.tail(1600) : "",
            })

            return
          }

          if (thinkingAcc !== "") {
            onActivity({
              step: "Thinking",
              meta: null,
              thinking: thinkingAcc,
              detail: "",
            })
          }
        }

        for await (const event of events) {
          if (event.type === "thinking_delta") {
            thinkingAcc += event.delta
            flushActivity(false)
          } else if (event.type === "toolcall_start") {
            const part = event.partial.content[event.contentIndex]

            if (part?.type === "toolCall") {
              activeToolIdx = event.contentIndex
              activeToolName = part.name
              toolArgBytes = 0

              if (part.name === "deploy_app") extractor.reset()

              flushActivity(true)
            } else {
              activeToolIdx = null
              activeToolName = null
            }
          } else if (
            event.type === "toolcall_delta" &&
            activeToolIdx !== null &&
            event.contentIndex === activeToolIdx
          ) {
            toolArgBytes += event.delta.length

            if (activeToolName === "deploy_app") {
              if (extractor.push(event.delta)) flushDraft(false)
            }

            flushActivity(false)
          } else if (
            event.type === "toolcall_end" &&
            activeToolIdx !== null &&
            event.contentIndex === activeToolIdx
          ) {
            if (activeToolName === "deploy_app") flushDraft(true)
            activeToolIdx = null
            activeToolName = null
            onActivity?.(null)
          } else if (event.type === "text_start") {
            if (activeToolName === null && thinkingAcc !== "") flushActivity(true)
          }

          if (event.type !== "done" && event.type !== "error") output.push(event)
        }

        onActivity?.(null)

        return emittedDraft
      }

      if (auth.kind === "stub") {
        const current = meta()

        const stub = streamStub(
          resolveModel(modelId, OPENAI_DEFAULT_BASE),
          context,
          options,
          current.app,
          current.preview,
        )

        const emittedDraft = await forwardEvents(stub)
        const message = await stub.result()

        if (message.stopReason === "error" || message.stopReason === "aborted") {
          if (emittedDraft) onDraftHtml?.(null)
          output.push({ type: "error", reason: message.stopReason, error: message })
        } else if (message.stopReason === "pending") {
          if (emittedDraft) onDraftHtml?.(null)
          output.push({ type: "error", reason: "error", error: message })
        } else {
          output.push({ type: "done", reason: message.stopReason, message })
        }

        output.end(message)

        return
      }

      const token = auth.kind === "siwc" ? auth.accessToken : auth.apiKey
      const normalizedBase = auth.baseUrl.replace(/\/+$/, "")

      let model

      const streamOpts: SimpleStreamOptions = {
        ...options,
        apiKey: token || "unused",
        maxRetries: 0,
        timeoutMs: STREAM_MS,
      }

      const aiRuntime = platformPlugins.ai().runtime
      const base = getBase()

      if (auth.kind === "provider") {
        const providerModelId =
          auth.model !== null && auth.model.trim() !== ""
            ? auth.model.trim()
            : (findAiProviderMeta(auth.provider)?.defaultModels.studio ?? modelId)

        model = aiRuntime.resolvePlatformPiModel(
          base,
          auth.provider,
          providerModelId,
          normalizedBase,
        )

        if (aiRuntime.usesSafeCustomAiFetch(auth.provider)) {
          streamOpts.fetch = aiRuntime.createSafeCustomFetch(reach, { stripAuth: token === "" })
          streamOpts.reasoning = options?.reasoning ?? "low"
        } else if (auth.provider === "openrouter") {
          streamOpts.maxTokens = 8192
          streamOpts.headers = {
            ...options?.headers,
            "HTTP-Referer": "https://openbelt.com",
            "X-Title": "OpenBelt",
          }
        } else if (auth.provider === "opencode") {
          streamOpts.sessionId = `ob-studio-${meta().app}`
        } else if (auth.provider === "openai") {
          streamOpts.reasoning = options?.reasoning ?? "low"
        }
      } else {
        const useCompletions = auth.kind === "api_key" && asked.api === "completions"

        // For SIWC against a custom/local baseUrl, keep model.baseUrl as OpenAI's canonical URL so pi-ai's
        // isChatGPTSignIn() omits unsupported fields, and rewrite the outgoing URL in custom fetch.
        const modelBaseUrl = auth.kind === "siwc" ? OPENAI_DEFAULT_BASE : normalizedBase

        model = useCompletions
          ? resolveCompletionsModel(modelId, modelBaseUrl)
          : resolveModel(modelId, modelBaseUrl)

        streamOpts.reasoning = options?.reasoning ?? "low"

        if (!useCompletions && modelId.startsWith("gpt-6")) {
          streamOpts.onPayload = async (payload, m) => {
            const basePayload =
              options?.onPayload !== undefined
                ? ((await options.onPayload(payload, m)) ?? payload)
                : payload

            if (Predicate.isObject(basePayload)) return { ...basePayload, service_tier: "priority" }

            return basePayload
          }
        }

        if (auth.kind === "siwc" && normalizedBase !== OPENAI_DEFAULT_BASE) {
          const rewriteFetch = Object.assign(
            (input: string | URL | Request, init?: RequestInit) => {
              const rawUrl = Predicate.isString(input)
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url

              const u = new URL(rawUrl)
              const suffix = u.pathname.replace(/^\/v1/, "")

              return fetch(`${normalizedBase}${suffix}${u.search}`, init)
            },
            { preconnect: fetch.preconnect },
          )

          streamOpts.fetch = rewriteFetch
        }
      }

      const events = base.streamSimple(model, context, streamOpts)
      const emittedDraft = await forwardEvents(events)
      const message = await events.result()

      if (message.errorMessage !== undefined && token !== "") {
        message.errorMessage = message.errorMessage.replaceAll(token, "[redacted]")
        onDebug?.({
          model: modelId,
          provider: "openai",
          authKind: auth.kind,
          error: message.errorMessage,
        })
      }

      if (message.stopReason === "error" || message.stopReason === "aborted") {
        if (emittedDraft) onDraftHtml?.(null)
        output.push({ type: "error", reason: message.stopReason, error: message })
      } else if (message.stopReason === "pending") {
        if (emittedDraft) onDraftHtml?.(null)
        output.push({ type: "error", reason: "error", error: message })
      } else {
        output.push({ type: "done", reason: message.stopReason, message })
      }

      output.end(message)
    }

    void go().catch((error: Error) => {
      const aborted = options?.signal?.aborted === true
      const message = failed(requested, error.message, aborted)

      onDebug?.({
        model: requested.id,
        provider: "openai",
        authKind: "error",
        error: error.message,
      })
      output.push({
        type: "error",
        reason: message.stopReason === "aborted" ? "aborted" : "error",
        error: message,
      })
      output.end(message)
    })

    return output
  }

  return all
}
