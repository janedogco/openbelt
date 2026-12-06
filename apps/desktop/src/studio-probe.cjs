const { spawn } = require("node:child_process")

const { performance } = require("node:perf_hooks")

const { cleanAgentEnv, resolveExecutable } = require("./studio-env.cjs")

/** @type {Promise<any> | null} */
let sdkPromise = null

function loadClaudeSdk() {
  if (!sdkPromise) {
    sdkPromise = import("@anthropic-ai/claude-agent-sdk")
  }

  return sdkPromise
}

/**
 * Never-yielding async iterable used for zero-token Claude SDK `initializationResult()` probing.
 */
function neverYieldingPrompt() {
  return {
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise(() => {}),
      }
    },
  }
}

/**
 * Probe local Claude Code CLI & subscription with zero LLM tokens via `initializationResult()`.
 * @returns {Promise<import("./types.d.ts").ClaudeProviderStatus>}
 */
async function probeClaude() {
  const t0 = performance.now()
  const env = cleanAgentEnv()
  const executable = resolveExecutable("claude", env)

  if (!executable) {
    return {
      available: false,
      executable: null,
      email: null,
      subscriptionType: null,
      apiProvider: null,
      models: [],
      latencyMs: Math.round(performance.now() - t0),
      error: "claude CLI not found on PATH",
    }
  }

  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 12_000)

  try {
    const { query } = await loadClaudeSdk()

    const q = query({
      prompt: neverYieldingPrompt(),
      options: {
        pathToClaudeCodeExecutable: executable,
        abortController: abort,
        env: {
          ...env,
          ENABLE_CLAUDEAI_MCP_SERVERS: "false",
          CLAUDE_CODE_ENTRYPOINT: "openbelt",
        },
        persistSession: false,
        settingSources: ["user"],
        settings: { disableAllHooks: true },
        allowedTools: [],
        mcpServers: {},
        strictMcpConfig: true,
      },
    })

    const init = await q.initializationResult()

    abort.abort()

    if (typeof q.close === "function") q.close()

    /** @type {{ email?: string; subscriptionType?: string; apiProvider?: string } | undefined} */
    const account = init?.account

    /** @type {Array<{ value: string; displayName: string }>} */
    const models = Array.isArray(init?.models)
      ? init.models.slice(0, 8).map(
          /** @param {{ value?: unknown; displayName?: unknown }} m */ (m) => {
            const value = typeof m.value === "string" ? m.value : ""
            const displayName = typeof m.displayName === "string" ? m.displayName : value

            return { value, displayName }
          },
        )
      : []

    const hasAuth = Boolean(
      account?.email ||
      account?.subscriptionType ||
      account?.apiProvider ||
      env.ANTHROPIC_API_KEY ||
      env.ANTHROPIC_AUTH_TOKEN,
    )

    return {
      available: hasAuth,
      executable,
      email: account?.email ?? null,
      subscriptionType: account?.subscriptionType ?? null,
      apiProvider: account?.apiProvider ?? null,
      models,
      latencyMs: Math.round(performance.now() - t0),
      error: null,
    }
  } catch (err) {
    abort.abort()

    return {
      available: false,
      executable,
      email: null,
      subscriptionType: null,
      apiProvider: null,
      models: [],
      latencyMs: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Probe local Codex CLI & account via `codex app-server` JSON-RPC over stdio.
 * @returns {Promise<import("./types.d.ts").CodexProviderStatus>}
 */
async function probeCodex() {
  const t0 = performance.now()
  const env = cleanAgentEnv()
  const executable = resolveExecutable("codex", env)

  if (!executable) {
    return {
      available: false,
      executable: null,
      email: null,
      planType: null,
      latencyMs: Math.round(performance.now() - t0),
      error: "codex CLI not found on PATH",
    }
  }

  return new Promise((resolve) => {
    let settled = false

    /** @type {import("node:child_process").ChildProcessWithoutNullStreams | null} */
    let proc = null

    /** @param {import("./types.d.ts").CodexProviderStatus} result */
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)

      try {
        proc?.kill()
      } catch {}

      resolve(result)
    }

    const timer = setTimeout(() => {
      finish({
        available: false,
        executable,
        email: null,
        planType: null,
        latencyMs: Math.round(performance.now() - t0),
        error: "codex app-server probe timed out",
      })
    }, 8000)

    try {
      proc = spawn(executable, ["app-server"], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      })

      /** @param {unknown} msg */
      const send = (msg) => {
        proc?.stdin.write(`${JSON.stringify(msg)}\n`)
      }

      let buf = ""

      proc.stdout.setEncoding("utf8")
      proc.stdout.on("data", (chunk) => {
        buf += String(chunk)
        let nl = buf.indexOf("\n")

        while (nl >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)

          if (line) {
            try {
              const msg = JSON.parse(line)

              if (msg.id === 1) {
                send({ jsonrpc: "2.0", method: "initialized", params: {} })
                send({ jsonrpc: "2.0", id: 2, method: "account/read", params: {} })
              } else if (msg.id === 2) {
                const acc = msg.result?.account ?? msg.result
                const email = typeof acc?.email === "string" ? acc.email : null
                const requiresAuth = msg.result?.requiresOpenaiAuth

                const planType =
                  typeof acc?.planType === "string"
                    ? acc.planType
                    : typeof acc?.type === "string"
                      ? acc.type
                      : requiresAuth === false
                        ? "custom-provider"
                        : null

                const available = Boolean(email || planType || requiresAuth === false)

                finish({
                  available,
                  executable,
                  email,
                  planType,
                  latencyMs: Math.round(performance.now() - t0),
                  error: available ? null : "codex installed but not signed in",
                })

                return
              }
            } catch {
              // Ignore non-JSON startup lines.
            }
          }

          nl = buf.indexOf("\n")
        }
      })

      proc.on("error", (err) => {
        finish({
          available: false,
          executable,
          email: null,
          planType: null,
          latencyMs: Math.round(performance.now() - t0),
          error: err.message,
        })
      })

      proc.on("exit", () => {
        finish({
          available: false,
          executable,
          email: null,
          planType: null,
          latencyMs: Math.round(performance.now() - t0),
          error: "codex app-server exited before account/read",
        })
      })

      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "openbelt-desktop", version: "0.2.7" } },
      })
    } catch (err) {
      finish({
        available: false,
        executable,
        email: null,
        planType: null,
        latencyMs: Math.round(performance.now() - t0),
        error: err instanceof Error ? err.message : String(err),
      })
    }
  })
}

module.exports = { loadClaudeSdk, probeClaude, probeCodex }
