const { performance } = require("node:perf_hooks")

const { loadClaudeSdk } = require("./studio-probe.cjs")

/**
 * Extract unique file paths from a `deploy_app` tool input (`files` and `edits`).
 * @param {string} tool
 * @param {unknown} input
 * @returns {Array<string>}
 */
function filesOfToolInput(tool, input) {
  if (tool !== "deploy_app" || !input || typeof input !== "object") return []

  /** @type {Set<string>} */
  const paths = new Set()
  const rec = Object.fromEntries(Object.entries(input))

  for (const key of ["files", "edits"]) {
    const list = rec[key]

    if (!Array.isArray(list)) continue

    for (const entry of list) {
      if (entry && typeof entry === "object" && typeof entry.path === "string" && entry.path) {
        paths.add(entry.path)
      }
    }
  }

  return [...paths]
}

/**
 * @param {unknown} raw
 * @returns {import("./types.d.ts").StudioUsageSummary | null}
 */
function parseUsage(raw) {
  if (!raw || typeof raw !== "object") return null

  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0

  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "number") continue

    if (k === "input_tokens") inputTokens = v
    else if (k === "output_tokens") outputTokens = v
    else if (k === "cache_read_input_tokens") cacheReadTokens = v
    else if (k === "cache_creation_input_tokens") cacheWriteTokens = v
  }

  if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0) {
    return null
  }

  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
}

/**
 * @param {unknown} raw
 * @returns {Record<string, Record<string, number>> | null}
 */
function parseModelUsage(raw) {
  if (!raw || typeof raw !== "object") return null

  /** @type {Record<string, Record<string, number>>} */
  const out = {}

  const usageKeys = new Set([
    "inputTokens",
    "outputTokens",
    "cacheReadInputTokens",
    "cacheCreationInputTokens",
    "costUSD",
  ])

  for (const [model, val] of Object.entries(raw)) {
    if (!val || typeof val !== "object") continue

    /** @type {Record<string, number>} */
    const nums = {}

    for (const [k, v] of Object.entries(val)) {
      if (usageKeys.has(k) && typeof v === "number") nums[k] = v
    }

    if (Object.keys(nums).length > 0) out[model] = nums
  }

  return Object.keys(out).length > 0 ? out : null
}

/**
 * Run a live Studio turn via `@anthropic-ai/claude-agent-sdk` and stream raw normalized
 * runner events (`meta`, `thinking_*`, `tool_stream_*`, `text_delta`, `tool_use`, `tool_result`)
 * back to AgentDO. Supports multi-turn resume with automatic fresh-session fallback.
 *
 * @param {{
 *   executable: string
 *   env: Record<string, string>
 *   cwd: string
 *   prompt: string
 *   instructions: string
 *   appSlug: string | null
 *   requestedModel: string | null
 *   resumeSessionId: string | null
 *   allowedTools: Array<string>
 *   maxTurns: number
 *   mcpServers: Record<string, { type: "http"; url: string; headers?: Record<string, string> }>
 *   abort: AbortController
 *   t0: number
 *   run: import("./types.d.ts").StudioRunRecord
 *   pushEvent: (ev: import("./types.d.ts").StudioRunnerEvent) => void
 *   studioEvents: import("./types.d.ts").EventLog
 *   recordStderrLine: (line: string) => void
 * }} ctx
 * @returns {Promise<void>}
 */
async function runClaudeTurn(ctx) {
  const {
    executable,
    env,
    cwd,
    prompt,
    instructions,
    appSlug,
    requestedModel,
    resumeSessionId,
    allowedTools,
    maxTurns,
    mcpServers,
    abort,
    t0,
    run,
    pushEvent,
    studioEvents,
    recordStderrLine,
  } = ctx

  const { query } = await loadClaudeSdk()

  /** @param {string | null} resumeId */
  const execute = async (resumeId) => {
    let stderrBuf = ""
    let receivedOutput = false

    /** @type {Record<string, unknown>} */
    const queryOptions = {
      pathToClaudeCodeExecutable: executable,
      cwd,
      abortController: abort,
      env: {
        ...env,
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
        CLAUDE_CODE_ENTRYPOINT: "openbelt",
      },
      persistSession: true,
      settingSources: ["user"],
      settings: { disableAllHooks: true },
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: instructions,
      },
      includePartialMessages: true,
      maxTurns,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      tools: [],
      allowedTools,
      mcpServers,
      strictMcpConfig: true,
      /** @param {string} chunk */
      stderr: (chunk) => {
        stderrBuf += chunk
        let nl = stderrBuf.indexOf("\n")

        while (nl >= 0) {
          recordStderrLine(stderrBuf.slice(0, nl))
          stderrBuf = stderrBuf.slice(nl + 1)
          nl = stderrBuf.indexOf("\n")
        }
      },
    }

    if (requestedModel) queryOptions.model = requestedModel

    if (resumeId) queryOptions.resume = resumeId

    /** @type {number | null} */
    let activeToolIdx = null
    let loggedThinkingForTurn = false

    /** @type {Map<string, { shortName: string; step: import("./types.d.ts").StudioRunStep }>} */
    const toolUseMeta = new Map()

    const q = query({
      prompt,
      options: queryOptions,
    })

    try {
      for await (const msg of q) {
        if (typeof msg?.session_id === "string") run.sessionId = msg.session_id

        if (msg?.type === "system" && msg?.subtype === "init") {
          run.model = typeof msg.model === "string" ? msg.model : run.model
          run.apiKeySource =
            typeof msg.apiKeySource === "string" ? msg.apiKeySource : run.apiKeySource

          run.claudeCodeVersion =
            typeof msg.claude_code_version === "string"
              ? msg.claude_code_version
              : run.claudeCodeVersion

          run.permissionMode =
            typeof msg.permissionMode === "string" ? msg.permissionMode : run.permissionMode

          run.cwd = typeof msg.cwd === "string" ? msg.cwd : run.cwd
          run.tools = Array.isArray(msg.tools)
            ? msg.tools.map(/** @param {unknown} t */ (t) => String(t))
            : []

          run.mcpServers = Array.isArray(msg.mcp_servers)
            ? msg.mcp_servers.map(
                /** @param {{ name?: unknown; status?: unknown; source?: unknown }} s */ (s) => ({
                  name: typeof s?.name === "string" ? s.name : "",
                  status: typeof s?.status === "string" ? s.status : "unknown",
                  source: typeof s?.source === "string" ? s.source : null,
                }),
              )
            : []

          studioEvents.log("studio.run.init", {
            runId: run.id,
            app: appSlug,
            provider: run.provider,
            sessionId: run.sessionId,
            resumed: Boolean(resumeId),
            model: run.model,
            apiKeySource: run.apiKeySource,
            claudeCodeVersion: run.claudeCodeVersion,
            permissionMode: run.permissionMode,
            cwd: run.cwd,
            toolsCount: run.tools.length,
            tools: run.tools,
            mcpServers: run.mcpServers.map((s) => `${s.name}:${s.status}`),
          })

          pushEvent({
            kind: "meta",
            provider: run.provider,
            model: run.model,
            sessionId: run.sessionId,
            apiKeySource: run.apiKeySource,
            subscriptionType: run.account?.subscriptionType ?? null,
            toolsCount: run.tools.length,
          })
        } else if (msg?.type === "stream_event") {
          const ev = msg.event

          if (ev?.type === "message_start") {
            loggedThinkingForTurn = false
            activeToolIdx = null
          } else if (ev?.type === "content_block_start") {
            const blockType = ev.content_block?.type

            if (blockType === "thinking") {
              if (!loggedThinkingForTurn) {
                loggedThinkingForTurn = true
                studioEvents.log("studio.run.thinking", {
                  runId: run.id,
                  app: appSlug,
                  elapsedMs: Math.round(performance.now() - t0),
                })
              }

              pushEvent({ kind: "thinking_start" })
            } else if (blockType === "tool_use") {
              const rawName = String(ev.content_block?.name || "tool")
              const shortName = rawName.replace(/^mcp__openbelt(?:_studio)?__/, "")

              activeToolIdx = typeof ev.index === "number" ? ev.index : null
              receivedOutput = true

              studioEvents.log("studio.run.tool_stream", {
                runId: run.id,
                app: appSlug,
                tool: shortName,
                elapsedMs: Math.round(performance.now() - t0),
              })

              pushEvent({ kind: "tool_stream_start", tool: shortName })
            } else if (blockType === "text") {
              if (run.text.length > 0 && !run.text.endsWith("\n")) {
                run.text += "\n\n"
                pushEvent({ kind: "text_delta", text: "\n\n" })
              }
            }
          } else if (ev?.type === "content_block_delta") {
            if (
              ev.delta?.type === "thinking_delta" &&
              typeof ev.delta.thinking === "string" &&
              ev.delta.thinking
            ) {
              pushEvent({ kind: "thinking_delta", text: ev.delta.thinking })
            } else if (
              ev.delta?.type === "input_json_delta" &&
              activeToolIdx !== null &&
              ev.index === activeToolIdx &&
              typeof ev.delta.partial_json === "string"
            ) {
              receivedOutput = true
              pushEvent({ kind: "tool_stream_delta", partialJson: ev.delta.partial_json })
            } else if (ev.delta?.type === "text_delta" && ev.delta.text) {
              receivedOutput = true

              if (run.ttftMs === null) {
                run.ttftMs = Math.round(performance.now() - t0)
                studioEvents.log("studio.run.first_token", {
                  runId: run.id,
                  app: appSlug,
                  ttftMs: run.ttftMs,
                })
              }

              run.text += ev.delta.text
              pushEvent({ kind: "text_delta", text: ev.delta.text })
            }
          } else if (
            ev?.type === "content_block_stop" &&
            activeToolIdx !== null &&
            ev.index === activeToolIdx
          ) {
            activeToolIdx = null
            pushEvent({ kind: "tool_stream_end" })
          }
        } else if (msg?.type === "assistant" && Array.isArray(msg.message?.content)) {
          if (typeof msg.message?.model === "string" && !run.model) {
            run.model = msg.message.model
          }

          for (const block of msg.message.content) {
            if (block?.type === "tool_use") {
              receivedOutput = true

              if (run.ttftMs === null) {
                run.ttftMs = Math.round(performance.now() - t0)
              }

              const toolName = String(block.name || "tool")
              const toolUseId = typeof block.id === "string" ? block.id : ""

              const inputKeys =
                block.input && typeof block.input === "object" ? Object.keys(block.input) : []

              const shortName = toolName.replace(/^mcp__openbelt(?:_studio)?__/, "")
              const files = filesOfToolInput(shortName, block.input)

              /** @type {import("./types.d.ts").StudioRunStep} */
              const step =
                files.length > 0
                  ? { label: shortName, tool: shortName, ok: true, files }
                  : { label: shortName, tool: shortName, ok: true }

              run.steps.push(step)

              if (toolUseId) toolUseMeta.set(toolUseId, { shortName, step })

              studioEvents.log("studio.run.tool_use", {
                runId: run.id,
                app: appSlug,
                tool: toolName,
                toolUseId,
                inputKeys,
              })

              /** @type {Extract<import("./types.d.ts").StudioRunnerEvent, { kind: "tool_use" }>} */
              const toolUseEv = {
                kind: "tool_use",
                toolUseId,
                tool: shortName,
              }

              if (files.length > 0) toolUseEv.files = files
              pushEvent(toolUseEv)
            }
          }
        } else if (msg?.type === "user" && Array.isArray(msg.message?.content)) {
          for (const block of msg.message.content) {
            if (block?.type === "tool_result") {
              const toolUseId = typeof block.tool_use_id === "string" ? block.tool_use_id : ""
              const isError = block.is_error === true
              const meta = toolUseMeta.get(toolUseId)
              const shortName = meta?.shortName ?? ""

              if (meta) meta.step.ok = !isError

              studioEvents.log("studio.run.tool_result", {
                runId: run.id,
                app: appSlug,
                tool: shortName || null,
                toolUseId,
                isError,
              })

              pushEvent({
                kind: "tool_result",
                toolUseId,
                tool: shortName,
                isError,
              })
            }
          }
        } else if (msg?.type === "result") {
          if (typeof msg.result === "string" && run.text.length === 0) {
            run.text = msg.result
          }

          if (typeof msg.duration_api_ms === "number")
            run.durationApiMs = Math.round(msg.duration_api_ms)

          if (typeof msg.num_turns === "number") run.numTurns = msg.num_turns

          if (typeof msg.stop_reason === "string") run.stopReason = msg.stop_reason

          if (typeof msg.total_cost_usd === "number") run.costUsd = msg.total_cost_usd

          if (run.ttftMs === null && typeof msg.ttft_ms === "number") {
            run.ttftMs = Math.round(msg.ttft_ms)
          }

          run.usage = parseUsage(msg.usage) ?? run.usage
          run.modelUsage = parseModelUsage(msg.modelUsage) ?? run.modelUsage

          if (msg.is_error === true && run.status === "running") {
            run.status = "error"
            run.error =
              typeof msg.result === "string" && msg.result
                ? msg.result
                : Array.isArray(msg.errors) && msg.errors.length > 0
                  ? msg.errors.map(String).join("; ")
                  : String(msg.subtype || "claude error")
          }
        }
      }
    } finally {
      if (stderrBuf) {
        recordStderrLine(stderrBuf)
        stderrBuf = ""
      }
    }

    return receivedOutput
  }

  if (resumeSessionId) {
    try {
      const produced = await execute(resumeSessionId)

      if (run.status === "error" && !produced && !abort.signal.aborted) {
        studioEvents.log("studio.run.resume_fallback", {
          runId: run.id,
          app: appSlug,
          previousError: run.error,
        })
        run.status = "running"
        run.error = null
        await execute(null)
      }
    } catch (err) {
      if (abort.signal.aborted) throw err
      studioEvents.log("studio.run.resume_fallback", {
        runId: run.id,
        app: appSlug,
        previousError: err instanceof Error ? err.message : String(err),
      })
      run.status = "running"
      run.error = null
      await execute(null)
    }

    return
  }

  await execute(null)
}

module.exports = { filesOfToolInput, runClaudeTurn }
