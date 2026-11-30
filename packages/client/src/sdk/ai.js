import { ownApi } from "./db.js"
import { previewPath } from "./env.js"
import { showSheet } from "./sheets.js"
import { withReturn } from "./transport.js"

/**
 * @typedef {import("./transport.js").SdkError} SdkError
 * @typedef {{
 *   prompt?: string
 *   files?: unknown[]
 *   messages?: Array<Record<string, unknown>>
 *   system?: string
 *   schema?: unknown
 *   functions?: unknown
 *   toolChoice?: unknown
 *   webSearch?: boolean
 *   tier?: string
 *   model?: string
 *   maxSteps?: number
 *   signal?: AbortSignal
 *   connectPrompt?: boolean
 *   onToolCall?: (call: { id: string; name: string; input: unknown; readOnly: boolean }, ctx: { signal: AbortSignal | undefined }) => unknown
 * }} AiRequest
 */

// Built-in AI primitives: ai.stream, ai.run, ai.status.
// Streaming runs directly against /_ai/step on the host (bypassing QuickJS) and drives multi-step
// tool calls from the browser so onToolCall can pause arbitrarily long for human approval.
/** @param {Uint8Array} bytes */
const bytesToBase64 = (bytes) => {
  let binary = ""
  const chunk = 0x8000

  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }

  return btoa(binary)
}

/** @param {unknown} f */
const encodeAiFile = async (f) => {
  if (typeof f === "string") return { id: f }

  if (f && typeof f === "object" && "id" in f && typeof f.id === "string" && !(f instanceof Blob))
    return { id: f.id }

  if (f instanceof Blob) {
    const bytes = new Uint8Array(await f.arrayBuffer())
    const namedBlob = /** @type {Blob & { name?: string }} */ (f)

    return {
      name: typeof namedBlob.name === "string" && namedBlob.name ? namedBlob.name : "attachment",
      type: f.type || "application/octet-stream",
      data: bytesToBase64(bytes),
    }
  }

  return f
}

/** @param {AiRequest} req */
const normalizeAiMessages = async (req) => {
  const raw = Array.isArray(req.messages)
    ? req.messages
    : [
        {
          role: "user",
          content: req.prompt ?? "",
          ...(req.files ? { files: req.files } : {}),
        },
      ]

  /** @type {Array<Record<string, unknown>>} */
  const out = []

  for (const m of raw) {
    if (m.role === "user" && Array.isArray(m.files) && m.files.length > 0) {
      const encodedFiles = []

      for (const f of m.files) encodedFiles.push(await encodeAiFile(f))

      out.push({ role: "user", content: String(m.content ?? ""), files: encodedFiles })
    } else if (m.role === "user") {
      out.push({ role: "user", content: String(m.content ?? "") })
    } else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: String(m.content ?? ""),
        ...(Array.isArray(m.calls) && m.calls.length > 0 ? { calls: m.calls } : {}),
      })
    } else if (m.role === "tool") {
      out.push({
        role: "tool",
        callId: String(m.callId ?? ""),
        name: String(m.name ?? ""),
        result: m.result ?? null,
        ...(m.isError ? { isError: true } : {}),
      })
    }
  }

  return out
}

export const ai = {
  async status() {
    /** @type {Response} */
    let response

    try {
      response = await fetch(previewPath + "/_ai/status", {
        cache: "no-store",
        credentials: "same-origin",
      })
    } catch (cause) {
      const errCause = /** @type {{ message?: string } | null | undefined} */ (cause)

      return {
        ready: false,
        provider: null,
        code: "unreachable",
        message: "Could not reach OpenBelt: " + (errCause?.message || String(cause)),
        fix: "Check the network and try again",
        capabilities: {
          vision: false,
          pdf: false,
          webSearch: false,
          webSearchWithTools: false,
          jsonSchema: false,
          tools: false,
        },
        tiers: { fast: "", balanced: "", deep: "" },
        contextWindow: 128000,
      }
    }

    const body = await response.json().catch(() => null)

    if (!body || typeof body !== "object") {
      return {
        ready: false,
        provider: null,
        code: "provider_error",
        message: response.status + " " + response.statusText,
        capabilities: {
          vision: false,
          pdf: false,
          webSearch: false,
          webSearchWithTools: false,
          jsonSchema: false,
          tools: false,
        },
        tiers: { fast: "", balanced: "", deep: "" },
        contextWindow: 128000,
      }
    }

    return body.url ? { ...body, url: withReturn(body.url) } : body
  },

  /** @param {AiRequest} [req] */
  async *stream(req = {}) {
    const signal = req.signal
    const maxSteps = Math.min(Math.max(req.maxSteps ?? 5, 1), 20)
    const connectPrompt = req.connectPrompt !== false
    const onToolCall = typeof req.onToolCall === "function" ? req.onToolCall : null
    /** @type {Array<{ title: string; url: string }>} */
    const allSources = []
    /** @type {Set<string>} */
    const seenSources = new Set()
    /** @type {Array<{ id: string; name: string; input: unknown; result: unknown; isError: boolean }>} */
    const allCalls = []
    /** @type {Array<Record<string, unknown>>} */
    const newMessages = []
    let partialText = ""

    /** @type {{ inputTokens: number; outputTokens: number; reasoningTokens: number; totalTokens: number; costUsd: number | null }} */
    const usage = {
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      costUsd: null,
    }

    let sawNonZeroCost = false
    let sawSubscriptionCost = false

    /**
     * @param {string} code
     * @param {string} message
     * @param {{ fix?: string | null; url?: string | null; retryable?: boolean }} [extra]
     */
    const makeError = (code, message, extra = {}) => {
      const url = extra.url ? withReturn(extra.url) : null

      if ((code === "needs_token" || code === "needs_consent") && url && connectPrompt) {
        showSheet({ tool: "ai", code, url, message }).catch(() => {})
      }

      return {
        type: "error",
        code,
        message,
        fix: extra.fix ?? null,
        url,
        retryable: Boolean(extra.retryable),
        partialText,
        sources: [...allSources],
        messages: [...newMessages],
        usage: usage.totalTokens > 0 ? { ...usage } : undefined,
      }
    }

    /** @type {Array<Record<string, unknown>>} */
    let history

    try {
      history = await normalizeAiMessages(req)
    } catch (e) {
      yield makeError("invalid", e instanceof Error ? e.message : String(e))

      return
    }

    let currentToolChoice = req.toolChoice

    for (let step = 0; step < maxSteps; step += 1) {
      if (signal && signal.aborted) {
        yield makeError("aborted", "Request was cancelled")

        return
      }

      yield { type: "step", index: step }

      const body = {
        messages: history,
        ...(req.system !== undefined ? { system: req.system } : {}),
        ...(req.schema !== undefined ? { schema: req.schema } : {}),
        ...(req.functions !== undefined ? { functions: req.functions } : {}),
        ...(currentToolChoice !== undefined ? { toolChoice: currentToolChoice } : {}),
        ...(req.webSearch !== undefined ? { webSearch: req.webSearch } : {}),
        ...(req.tier !== undefined ? { tier: req.tier } : {}),
        ...(req.model !== undefined ? { model: req.model } : {}),
        step,
      }

      /** @type {Response} */
      let response

      try {
        response = await fetch(previewPath + "/_ai/step", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          body: JSON.stringify(body),
          ...(signal === undefined ? {} : { signal }),
        })
      } catch (cause) {
        const errCause = /** @type {{ name?: string; message?: string } | null | undefined} */ (
          cause
        )

        if ((errCause && errCause.name === "AbortError") || (signal && signal.aborted)) {
          yield makeError("aborted", "Request was cancelled")

          return
        }

        yield makeError(
          "provider_error",
          "Could not reach OpenBelt AI: " + (errCause?.message || String(cause)),
          { retryable: true },
        )

        return
      }

      if (!response.ok || !response.body) {
        const errBody = await response.json().catch(() => null)

        yield makeError(
          (errBody && errBody.code) || (response.status === 401 ? "needs_token" : "provider_error"),
          (errBody && errBody.error) || response.status + " " + response.statusText,
          {
            fix: errBody && errBody.fix,
            url: errBody && errBody.url,
            retryable: response.status >= 500 || response.status === 429,
          },
        )

        return
      }

      const reader = response.body.getReader()
      const dec = new TextDecoder()
      let buf = ""
      let stepText = ""
      /** @type {unknown} */
      let stepData
      let stepDone = false
      /** @type {Array<{ id: string; name: string; input: unknown; readOnly: boolean; rawError?: string }>} */
      const stepToolCalls = []

      try {
        while (true) {
          const { done, value } = await reader.read()

          if (done) break

          buf += dec.decode(value, { stream: true })
          let nl = buf.indexOf("\n")

          while (nl !== -1) {
            const line = buf.slice(0, nl).trim()

            buf = buf.slice(nl + 1)

            if (line.startsWith("data: ")) {
              let ev

              try {
                ev = JSON.parse(line.slice(6))
              } catch {
                ev = null
              }

              if (ev && typeof ev === "object") {
                if (ev.type === "delta" && typeof ev.text === "string") {
                  stepText += ev.text
                  partialText += ev.text
                  yield { type: "delta", text: ev.text }
                } else if (ev.type === "status") {
                  yield {
                    type: "status",
                    stage: ev.stage,
                    ...(ev.detail ? { detail: ev.detail } : {}),
                  }
                } else if (ev.type === "source" && typeof ev.url === "string") {
                  if (!seenSources.has(ev.url)) {
                    seenSources.add(ev.url)
                    const src = { title: ev.title || ev.url, url: ev.url }

                    allSources.push(src)
                    yield { type: "source", ...src }
                  }
                } else if (ev.type === "tool_call") {
                  stepToolCalls.push({
                    id: ev.id,
                    name: ev.name,
                    input: ev.input ?? {},
                    readOnly: Boolean(ev.readOnly),
                  })
                } else if (ev.type === "tool_call_raw_error") {
                  stepToolCalls.push({
                    id: ev.id,
                    name: ev.name,
                    input: {},
                    readOnly: false,
                    rawError:
                      "Invalid tool arguments: not valid JSON (" + String(ev.raw || "") + ")",
                  })
                } else if (ev.type === "step_done") {
                  stepDone = true

                  if ("data" in ev) stepData = ev.data

                  if (ev.usage) {
                    usage.inputTokens += ev.usage.inputTokens || 0
                    usage.outputTokens += ev.usage.outputTokens || 0
                    usage.reasoningTokens += ev.usage.reasoningTokens || 0
                    usage.totalTokens += ev.usage.totalTokens || 0

                    if (ev.usage.costUsd === 0) sawSubscriptionCost = true
                    else if (typeof ev.usage.costUsd === "number") sawNonZeroCost = true

                    usage.costUsd = sawNonZeroCost ? null : sawSubscriptionCost ? 0 : null
                  }
                } else if (ev.type === "error") {
                  yield makeError(ev.code || "provider_error", ev.message || "AI request failed", {
                    fix: ev.fix,
                    url: ev.url,
                    retryable: ev.retryable,
                  })

                  return
                }
              }
            }

            nl = buf.indexOf("\n")
          }
        }
      } catch (cause) {
        const errCause = /** @type {{ name?: string; message?: string } | null | undefined} */ (
          cause
        )

        if ((errCause && errCause.name === "AbortError") || (signal && signal.aborted)) {
          yield makeError("aborted", "Request was cancelled")

          return
        }

        yield makeError("stream_interrupted", errCause?.message || "Stream interrupted", {
          retryable: true,
        })

        return
      }

      if (!stepDone) {
        yield makeError("stream_interrupted", "The AI stream ended before completion", {
          retryable: true,
        })

        return
      }

      const assistantMsg = {
        role: "assistant",
        content: stepText,
        ...(stepToolCalls.length > 0
          ? { calls: stepToolCalls.map((c) => ({ id: c.id, name: c.name, input: c.input })) }
          : {}),
      }

      if (stepToolCalls.length === 0) {
        history.push(assistantMsg)
        newMessages.push(assistantMsg)
        yield {
          type: "done",
          text: stepText,
          ...(stepData !== undefined ? { data: stepData } : {}),
          sources: [...allSources],
          calls: [...allCalls],
          messages: [...newMessages],
          usage: { ...usage },
        }

        return
      }

      if (currentToolChoice !== undefined && currentToolChoice !== "auto") {
        currentToolChoice = "auto"
      }

      const stepToolMessages = []

      for (const call of stepToolCalls) {
        if (signal && signal.aborted) {
          yield makeError("aborted", "Request was cancelled")

          return
        }

        yield {
          type: "tool_call",
          id: call.id,
          name: call.name,
          input: call.input,
          readOnly: call.readOnly,
        }

        /** @type {unknown} */
        let result
        let isError = false

        if (call.rawError) {
          result = { error: call.rawError }
          isError = true
        } else {
          let effectiveInput = call.input
          /** @type {string | null} */
          let deniedReason = null

          if (onToolCall) {
            try {
              const decision = await onToolCall(
                { id: call.id, name: call.name, input: call.input, readOnly: call.readOnly },
                { signal },
              )

              if (signal && signal.aborted) {
                yield makeError("aborted", "Request was cancelled")

                return
              }

              if (decision === "deny") {
                deniedReason = "User denied tool call"
              } else if (decision && typeof decision === "object" && "deny" in decision) {
                deniedReason = String(decision.deny || "User denied tool call")
              } else if (decision && typeof decision === "object" && "run" in decision) {
                effectiveInput = decision.run
              }
            } catch (e) {
              const errObj = /** @type {{ name?: string } | null | undefined} */ (e)

              if ((errObj && errObj.name === "AbortError") || (signal && signal.aborted)) {
                yield makeError("aborted", "Request was cancelled")

                return
              }

              deniedReason = e instanceof Error ? e.message : String(e)
            }
          }

          const allowedFunctions = new Set(Array.isArray(req.functions) ? req.functions : [])

          if (!allowedFunctions.has(call.name)) {
            result = {
              error: `function "${call.name}" was not declared in ai request functions`,
              code: "not_allowed",
            }
            isError = true
          } else if (deniedReason !== null) {
            result = { denied: true, reason: deniedReason }
            isError = true
          } else {
            try {
              result = await ownApi.fn(call.name, effectiveInput)
            } catch (e) {
              const errObj = /** @type {{ code?: string } | null | undefined} */ (e)

              result = {
                error: e instanceof Error ? e.message : String(e),
                ...(errObj?.code ? { code: errObj.code } : {}),
              }
              isError = true
            }
          }
        }

        allCalls.push({ id: call.id, name: call.name, input: call.input, result, isError })
        yield { type: "tool_result", id: call.id, name: call.name, result, isError }

        stepToolMessages.push({
          role: "tool",
          callId: call.id,
          name: call.name,
          result,
          isError,
        })
      }

      // Commit the assistant tool-call turn and all of its tool results atomically so an abort
      // mid-approval never leaves an orphan tool call in error.messages.
      history.push(assistantMsg, ...stepToolMessages)
      newMessages.push(assistantMsg, ...stepToolMessages)
    }

    yield makeError(
      "provider_error",
      "AI loop reached maxSteps (" + maxSteps + ") without finishing",
    )
  },

  /** @param {AiRequest} [req] */
  async run(req = {}) {
    for await (const ev of ai.stream(req)) {
      if (
        ev.type === "done" &&
        "text" in ev &&
        "sources" in ev &&
        "calls" in ev &&
        "messages" in ev &&
        "usage" in ev
      ) {
        return {
          text: ev.text,
          ...("data" in ev && ev.data !== undefined ? { data: ev.data } : {}),
          sources: ev.sources,
          calls: ev.calls,
          messages: ev.messages,
          usage: ev.usage,
        }
      }

      if (ev.type === "error" && "code" in ev) {
        /** @type {SdkError} */
        const err = new Error(ev.message)

        err.code = ev.code
        err.fix = ev.fix
        err.url = ev.url
        err.retryable = ev.retryable
        err.partialText = ev.partialText
        err.sources = ev.sources
        err.messages = ev.messages
        throw err
      }
    }

    /** @type {SdkError} */
    const err = new Error("AI stream ended without a terminal event")

    err.code = "stream_interrupted"
    err.retryable = true
    throw err
  },
}
