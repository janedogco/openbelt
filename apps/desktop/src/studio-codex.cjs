const { spawn } = require("node:child_process")

const { performance } = require("node:perf_hooks")

const { filesOfToolInput } = require("./studio-claude.cjs")

/**
 * @param {unknown} raw
 * @returns {Record<string, unknown> | null}
 */
function asRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null

  return Object.fromEntries(Object.entries(raw))
}

/**
 * Format a string safely as a TOML basic string for `codex exec -c key=value`.
 * @param {string} value
 * @returns {string}
 */
function tomlString(value) {
  return JSON.stringify(value)
}

/**
 * @param {unknown} raw
 * @returns {import("./types.d.ts").StudioUsageSummary | null}
 */
function parseCodexUsage(raw) {
  if (!raw || typeof raw !== "object") return null

  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0

  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "number") continue

    if (k === "input_tokens") inputTokens = v
    else if (k === "output_tokens") outputTokens = v
    else if (k === "cached_input_tokens") cacheReadTokens = v
    else if (k === "cache_write_input_tokens") cacheWriteTokens = v
  }

  if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0) {
    return null
  }

  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
}

/**
 * Run a live Studio turn via `codex exec --json` and stream raw normalized runner events
 * back to AgentDO. Supports multi-turn resume with automatic fresh-session fallback.
 *
 * @param {{
 *   executable: string
 *   env: Record<string, string>
 *   cwd: string
 *   prompt: string
 *   instructions: string
 *   appSlug: string | null
 *   mcpUrl?: string
 *   mcpToken?: string
 *   requestedModel: string | null
 *   resumeSessionId: string | null
 *   abort: AbortController
 *   t0: number
 *   run: import("./types.d.ts").StudioRunRecord
 *   pushEvent: (ev: import("./types.d.ts").StudioRunnerEvent) => void
 *   studioEvents: import("./types.d.ts").EventLog
 *   recordStderrLine: (line: string) => void
 * }} ctx
 * @returns {Promise<void>}
 */
async function runCodexTurn(ctx) {
  const {
    executable,
    env,
    cwd,
    prompt,
    instructions,
    appSlug,
    mcpUrl,
    mcpToken,
    requestedModel,
    resumeSessionId,
    abort,
    t0,
    run,
    pushEvent,
    studioEvents,
    recordStderrLine,
  } = ctx

  /**
   * @param {string | null} resumeId
   * @returns {Promise<boolean>}
   */
  const execute = (resumeId) =>
    new Promise((resolve, reject) => {
      /** @type {Array<string>} */
      const args = [
        "exec",
        "--json",
        "--skip-git-repo-check",
        "-c",
        'sandbox_mode="read-only"',
        "-c",
        'approval_policy="never"',
        "-c",
        "apps._default.enabled=false",
        "-c",
        "mcp_servers.openbelt.enabled=false",
      ]

      /** @type {Record<string, string>} */
      const childEnv = { ...env }

      if (mcpUrl) {
        args.push("-c", `mcp_servers.openbelt_studio.url=${tomlString(mcpUrl)}`)
        args.push("-c", "mcp_servers.openbelt_studio.enabled=true")
        args.push("-c", 'mcp_servers.openbelt_studio.default_tools_approval_mode="approve"')

        if (mcpToken) {
          args.push(
            "-c",
            'mcp_servers.openbelt_studio.bearer_token_env_var="OPENBELT_STUDIO_MCP_TOKEN"',
          )
          childEnv.OPENBELT_STUDIO_MCP_TOKEN = mcpToken
        }

        run.mcpServers = [{ name: "openbelt_studio", status: "configured", source: "cli" }]
      }

      if (requestedModel) {
        args.push("-m", requestedModel)
        run.model = requestedModel
      }

      if (resumeId) {
        args.push("resume", resumeId, "-")
      } else {
        args.push("-C", cwd, "-")
      }

      run.cwd = cwd
      run.permissionMode = "read-only"

      const proc = spawn(executable, args, {
        cwd,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
      })

      const onAbort = () => {
        try {
          proc.kill("SIGTERM")
        } catch {}
      }

      if (abort.signal.aborted) {
        onAbort()
      } else {
        abort.signal.addEventListener("abort", onAbort, { once: true })
      }

      let stdoutBuf = ""
      let stderrBuf = ""
      let turns = 0
      let receivedOutput = false

      /** @param {string} line */
      const handleJsonLine = (line) => {
        if (!line.trim()) return

        /** @type {Record<string, unknown>} */
        let msg

        try {
          msg = JSON.parse(line)
        } catch {
          return
        }

        const type = typeof msg.type === "string" ? msg.type : ""

        if (type === "thread.started") {
          if (typeof msg.thread_id === "string") run.sessionId = msg.thread_id

          studioEvents.log("studio.run.init", {
            runId: run.id,
            app: appSlug,
            provider: run.provider,
            sessionId: run.sessionId,
            resumed: Boolean(resumeId),
            model: run.model,
            apiKeySource: run.account?.subscriptionType ?? "codex",
            permissionMode: run.permissionMode,
            cwd: run.cwd,
            toolsCount: run.mcpServers.length > 0 ? 1 : 0,
            mcpServers: run.mcpServers.map((s) => `${s.name}:${s.status}`),
          })

          pushEvent({
            kind: "meta",
            provider: run.provider,
            model: run.model,
            sessionId: run.sessionId,
            apiKeySource: run.account?.subscriptionType ?? "codex",
            subscriptionType: run.account?.subscriptionType ?? null,
            toolsCount: run.tools.length,
          })

          return
        }

        if (type === "item.started") {
          const item = asRecord(msg.item)

          if (item?.type === "mcp_tool_call") {
            receivedOutput = true

            if (run.ttftMs === null) {
              run.ttftMs = Math.round(performance.now() - t0)
            }

            const server = typeof item.server === "string" ? item.server : "mcp"
            const tool = typeof item.tool === "string" ? item.tool : "tool"
            const toolName = `${server}__${tool}`
            const toolUseId = typeof item.id === "string" ? item.id : ""
            const files = filesOfToolInput(tool, item.arguments)

            const inputKeys =
              item.arguments && typeof item.arguments === "object"
                ? Object.keys(item.arguments)
                : []

            if (!run.tools.includes(toolName)) run.tools.push(toolName)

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
              tool,
            }

            if (files.length > 0) toolUseEv.files = files
            pushEvent(toolUseEv)
          }

          return
        }

        if (type === "item.completed") {
          const item = asRecord(msg.item)

          if (item?.type === "reasoning" && typeof item.text === "string" && item.text.trim()) {
            pushEvent({ kind: "thinking_delta", text: item.text.trim() })
          } else if (item?.type === "mcp_tool_call") {
            receivedOutput = true
            const tool = typeof item.tool === "string" ? item.tool : "tool"
            const toolUseId = typeof item.id === "string" ? item.id : ""
            const files = filesOfToolInput(tool, item.arguments)
            const errRec = asRecord(item.error)

            const errDetail =
              typeof errRec?.message === "string"
                ? errRec.message
                : typeof item.error === "string"
                  ? item.error
                  : null

            const isError = item.status === "failed" || Boolean(item.error)

            run.steps.push(
              files.length > 0
                ? { label: tool, tool, ok: !isError, files }
                : { label: tool, tool, ok: !isError },
            )

            /** @type {Record<string, import("./types.d.ts").EventFieldValue>} */
            const toolResultFields = {
              runId: run.id,
              app: appSlug,
              tool,
              toolUseId,
              isError,
            }

            if (errDetail) toolResultFields.error = errDetail

            studioEvents.log("studio.run.tool_result", toolResultFields)

            pushEvent({
              kind: "tool_result",
              toolUseId,
              tool,
              isError,
            })
          } else if (item?.type === "agent_message" && typeof item.text === "string" && item.text) {
            receivedOutput = true

            if (run.ttftMs === null) {
              run.ttftMs = Math.round(performance.now() - t0)
              studioEvents.log("studio.run.first_token", {
                runId: run.id,
                app: appSlug,
                ttftMs: run.ttftMs,
              })
            }

            const delta = run.text.length > 0 ? `\n\n${item.text}` : item.text

            run.text += delta
            pushEvent({ kind: "text_delta", text: delta })
          }

          return
        }

        if (type === "turn.completed") {
          turns += 1
          run.numTurns = turns
          run.stopReason = "end_turn"
          run.usage = parseCodexUsage(msg.usage) ?? run.usage

          return
        }

        if (type === "turn.failed") {
          const errObj = asRecord(msg.error)
          const errMsg = typeof errObj?.message === "string" ? errObj.message : "Codex turn failed"

          run.status = "error"
          run.error = errMsg

          return
        }

        if (type === "error" && typeof msg.message === "string") {
          if (!run.error) run.error = msg.message
        }
      }

      proc.stdout.setEncoding("utf8")
      proc.stdout.on("data", (chunk) => {
        stdoutBuf += String(chunk)
        let nl = stdoutBuf.indexOf("\n")

        while (nl >= 0) {
          handleJsonLine(stdoutBuf.slice(0, nl))
          stdoutBuf = stdoutBuf.slice(nl + 1)
          nl = stdoutBuf.indexOf("\n")
        }
      })

      proc.stderr.setEncoding("utf8")
      proc.stderr.on("data", (chunk) => {
        stderrBuf += String(chunk)
        let nl = stderrBuf.indexOf("\n")

        while (nl >= 0) {
          recordStderrLine(stderrBuf.slice(0, nl))
          stderrBuf = stderrBuf.slice(nl + 1)
          nl = stderrBuf.indexOf("\n")
        }
      })

      proc.on("error", (err) => {
        abort.signal.removeEventListener("abort", onAbort)
        reject(err)
      })

      proc.on("close", (code) => {
        abort.signal.removeEventListener("abort", onAbort)

        if (stdoutBuf) {
          handleJsonLine(stdoutBuf)
          stdoutBuf = ""
        }

        if (stderrBuf) {
          recordStderrLine(stderrBuf)
          stderrBuf = ""
        }

        if (abort.signal.aborted) {
          resolve(receivedOutput)

          return
        }

        if (code !== 0 && run.status !== "error") {
          run.status = "error"
          run.error = run.error || `codex exited with code ${code}`
        }

        resolve(receivedOutput)
      })

      const combinedPrompt = resumeId
        ? `${prompt}\n`
        : instructions
          ? `${instructions}\n\nUser request:\n${prompt}\n`
          : `${prompt}\n`

      proc.stdin.end(combinedPrompt)
    })

  if (resumeSessionId) {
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

    return
  }

  await execute(null)
}

module.exports = { runCodexTurn }
