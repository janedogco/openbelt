const fs = require("node:fs")

const path = require("node:path")

const { performance } = require("node:perf_hooks")

const { createEventLog, errorFields } = require("./debug.cjs")

const { runClaudeTurn } = require("./studio-claude.cjs")

const { runCodexTurn } = require("./studio-codex.cjs")

const { cleanAgentEnv, resolveExecutable } = require("./studio-env.cjs")

const { probeClaude, probeCodex } = require("./studio-probe.cjs")

/**
 * Pick the default local Studio provider from override + env + availability.
 * @param {import("./types.d.ts").ClaudeProviderStatus} claude
 * @param {import("./types.d.ts").CodexProviderStatus} codex
 * @param {"auto" | "claude" | "codex"} [override]
 * @returns {"claude" | "codex" | null}
 */
function pickDefaultProvider(claude, codex, override = "auto") {
  if (override === "codex" && codex.available) return "codex"

  if (override === "claude" && claude.available) return "claude"

  const pref = (process.env.OPENBELT_DESKTOP_STUDIO_PROVIDER || "").trim().toLowerCase()

  if (pref === "codex" && codex.available) return "codex"

  if (pref === "claude" && claude.available) return "claude"

  if (claude.available) return "claude"

  if (codex.available) return "codex"

  return null
}

/**
 * @param {string} text
 * @param {number} [max]
 * @returns {string}
 */
function clipText(text, max = 180) {
  const clean = text.replace(/\s+/g, " ").trim()

  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean
}

/**
 * Create the thin local Studio agent manager inside Electron's main process.
 * Handles zero-token Claude/Codex probing, provider selection, executing turns dispatched
 * from AgentDO via studio-runner.cjs, abort/stop, run history, and studio.jsonl audit logging.
 *
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{ mirror?: boolean; onProvidersChanged?: () => void }} [managerOpts]
 * @returns {import("./types.d.ts").StudioAgentManager}
 */
function createStudioAgentManager(state, managerOpts = {}) {
  const studioEvents = createEventLog(path.join(state.configDir, "logs", "studio.jsonl"), {
    mirror: managerOpts.mirror === true,
    prefix: "studio",
  })

  /** @type {import("./types.d.ts").StudioProviderSnapshot | null} */
  let providers = null

  /** @type {Promise<import("./types.d.ts").StudioProviderSnapshot> | null} */
  let probeInFlight = null

  /** @type {"auto" | "claude" | "codex"} */
  let providerOverride = "auto"

  /** @type {Array<import("./types.d.ts").StudioRunRecord>} */
  const runs = []

  /** @type {Map<string, AbortController>} */
  const activeAborts = new Map()

  let nextRunId = 1

  /**
   * @param {string} level
   * @param {string} message
   */
  function recordUiLog(level, message) {
    studioEvents.log("studio.ui", { level, message: clipText(message, 400) })
  }

  /**
   * @param {string} event
   * @param {Record<string, import("./types.d.ts").EventFieldValue>} [fields]
   */
  function recordRunnerLog(event, fields) {
    studioEvents.log(event, fields)
  }

  /**
   * @param {import("./types.d.ts").StudioProviderSnapshot | null} [snap]
   * @returns {"claude" | "codex" | null}
   */
  function getEffectiveDefaultProvider(snap = providers) {
    if (!snap) return null

    return pickDefaultProvider(snap.claude, snap.codex, providerOverride)
  }

  /** @returns {"auto" | "claude" | "codex"} */
  function getProviderOverride() {
    return providerOverride
  }

  /**
   * @param {"auto" | "claude" | "codex"} next
   * @returns {{ override: "auto" | "claude" | "codex"; defaultProvider: "claude" | "codex" | null }}
   */
  function setProviderOverride(next) {
    providerOverride = next === "claude" || next === "codex" ? next : "auto"
    const effective = getEffectiveDefaultProvider(providers)

    if (providers) {
      providers = { ...providers, defaultProvider: effective }
    }

    studioEvents.log("studio.provider.set", {
      override: providerOverride,
      defaultProvider: effective,
    })

    if (typeof managerOpts.onProvidersChanged === "function") {
      try {
        managerOpts.onProvidersChanged()
      } catch {}
    }

    return { override: providerOverride, defaultProvider: effective }
  }

  /**
   * @returns {Promise<import("./types.d.ts").StudioProviderSnapshot>}
   */
  async function refreshProviders() {
    if (probeInFlight) return probeInFlight

    probeInFlight = (async () => {
      state.log("studio.probe.start")
      studioEvents.log("studio.probe.start")
      const [claude, codex] = await Promise.all([probeClaude(), probeCodex()])

      const snap = {
        probedAt: new Date().toISOString(),
        defaultProvider: pickDefaultProvider(claude, codex, providerOverride),
        claude,
        codex,
      }

      providers = snap
      state.log("studio.probe.done", {
        defaultProvider: snap.defaultProvider,
        claudeOk: claude.available,
        claudeSub: claude.subscriptionType,
        claudeMs: claude.latencyMs,
        codexOk: codex.available,
        codexMs: codex.latencyMs,
      })
      studioEvents.log("studio.probe.done", {
        defaultProvider: snap.defaultProvider,
        claudeOk: claude.available,
        claudeExec: claude.executable,
        claudeEmail: claude.email,
        claudeSub: claude.subscriptionType,
        claudeApiProvider: claude.apiProvider,
        claudeModels: claude.models.map((m) => m.value),
        claudeMs: claude.latencyMs,
        claudeError: claude.error,
        codexOk: codex.available,
        codexExec: codex.executable,
        codexEmail: codex.email,
        codexPlan: codex.planType,
        codexMs: codex.latencyMs,
        codexError: codex.error,
      })
      probeInFlight = null

      if (typeof managerOpts.onProvidersChanged === "function") {
        try {
          managerOpts.onProvidersChanged()
        } catch {}
      }

      return snap
    })()

    return probeInFlight
  }

  async function getProviders() {
    return providers ?? (await refreshProviders())
  }

  function getCachedProviders() {
    return providers
  }

  function listRuns() {
    return runs
  }

  /**
   * @param {string} [runId]
   * @returns {boolean}
   */
  function stopRun(runId) {
    const targetId = runId || runs.find((r) => r.status === "running")?.id

    if (!targetId) return false
    const ctrl = activeAborts.get(targetId)

    if (!ctrl) return false
    ctrl.abort()
    activeAborts.delete(targetId)

    const run = runs.find((r) => r.id === targetId)

    if (run && run.status === "running") {
      run.status = "stopped"
    }

    state.log("studio.run.stopped", { runId: targetId })
    studioEvents.log("studio.run.stopped", { runId: targetId, app: run?.app ?? null })

    return true
  }

  /**
   * Execute a live Studio prompt turn via local Claude Code SDK or Codex CLI.
   * Always emits a terminal `{ kind: "done", ... }` event to `opts.onEvent`.
   * @param {{
   *   runId?: string
   *   prompt: string
   *   app?: string
   *   preview?: string
   *   instructions?: string
   *   provider?: "claude" | "codex" | "auto"
   *   resumeSessionId?: string
   *   workspaceOrigin?: string
   *   mcpUrl?: string
   *   mcpToken?: string
   *   model?: string
   *   onEvent?: (ev: import("./types.d.ts").StudioRunnerEvent) => void
   * }} opts
   * @returns {Promise<import("./types.d.ts").StudioRunRecord>}
   */
  async function runPrompt(opts) {
    const prompt = (opts.prompt || "").trim()

    if (!prompt) throw new Error("prompt is required")

    const t0 = performance.now()
    const env = cleanAgentEnv()
    const snap = providers ?? (await refreshProviders())

    /** @type {"claude" | "codex"} */
    let chosenProvider = "claude"

    if (opts.provider === "codex" || opts.provider === "claude") {
      chosenProvider = opts.provider
    } else {
      chosenProvider = getEffectiveDefaultProvider(snap) ?? "claude"
    }

    const binName = chosenProvider === "codex" ? "codex" : "claude"
    const executable = resolveExecutable(binName, env)

    if (!executable) {
      throw new Error(`${binName} CLI not found on PATH`)
    }

    const studioCwd = path.join(state.configDir, "studio-cwd")
    fs.mkdirSync(studioCwd, { recursive: true })

    const appSlug = typeof opts.app === "string" && opts.app.trim() ? opts.app.trim() : null

    const previewEnv =
      typeof opts.preview === "string" && opts.preview.trim() ? opts.preview.trim() : null

    const requestedModel =
      typeof opts.model === "string" && opts.model.trim() ? opts.model.trim() : null

    const resumeSessionId =
      typeof opts.resumeSessionId === "string" && opts.resumeSessionId.trim()
        ? opts.resumeSessionId.trim()
        : null

    const customInstructions =
      typeof opts.instructions === "string" && opts.instructions.trim()
        ? opts.instructions.trim()
        : appSlug
          ? `You are OpenBelt Studio's embedded app builder agent inside OpenBelt Desktop, currently editing app "${appSlug}".`
          : "You are OpenBelt Studio's embedded app builder agent inside OpenBelt Desktop."

    const account =
      chosenProvider === "codex"
        ? {
            email: snap.codex.email,
            subscriptionType: snap.codex.planType,
            apiProvider: "codex",
          }
        : {
            email: snap.claude.email,
            subscriptionType: snap.claude.subscriptionType,
            apiProvider: snap.claude.apiProvider,
          }

    const runId =
      typeof opts.runId === "string" && opts.runId.trim() ? opts.runId.trim() : `run-${nextRunId++}`

    /** @type {import("./types.d.ts").StudioRunRecord} */
    const run = {
      id: runId,
      app: appSlug,
      prompt,
      provider: chosenProvider === "codex" ? "codex-cli" : "claude-agent-sdk",
      executable,
      account,
      requestedModel,
      model: null,
      apiKeySource: null,
      claudeCodeVersion: null,
      permissionMode: null,
      cwd: studioCwd,
      tools: [],
      mcpServers: [],
      status: "running",
      startedAt: new Date().toISOString(),
      ttftMs: null,
      durationMs: null,
      durationApiMs: null,
      numTurns: null,
      stopReason: null,
      costUsd: null,
      usage: null,
      modelUsage: null,
      text: "",
      steps: [],
      stderr: [],
      sessionId: null,
      error: null,
    }

    runs.unshift(run)

    if (runs.length > 30) runs.pop()

    const abort = new AbortController()
    activeAborts.set(run.id, abort)

    /** @param {import("./types.d.ts").StudioRunnerEvent} ev */
    const pushEvent = (ev) => {
      if (typeof opts.onEvent === "function") {
        try {
          opts.onEvent(ev)
        } catch {}
      }
    }

    /** @type {Record<string, { type: "http"; url: string; headers?: Record<string, string> }>} */
    const mcpServers = {}

    if (opts.mcpUrl) {
      /** @type {{ type: "http"; url: string; headers?: Record<string, string> }} */
      const openbeltMcp = {
        type: "http",
        url: opts.mcpUrl,
      }

      if (opts.mcpToken) {
        openbeltMcp.headers = { Authorization: `Bearer ${opts.mcpToken}` }
      }

      mcpServers.openbelt_studio = openbeltMcp
    }

    const hasMcp = Object.keys(mcpServers).length > 0
    const allowedTools = hasMcp ? ["mcp__openbelt_studio__*"] : []
    const maxTurns = hasMcp ? 12 : 1

    state.log("studio.run.start", {
      runId: run.id,
      app: appSlug,
      preview: previewEnv,
      provider: run.provider,
      promptLen: prompt.length,
      hasMcp,
      hasResume: resumeSessionId !== null,
    })

    studioEvents.log("studio.run.start", {
      runId: run.id,
      app: appSlug,
      preview: previewEnv,
      workspaceOrigin: opts.workspaceOrigin ?? null,
      provider: run.provider,
      executable,
      email: account?.email ?? null,
      sub: account?.subscriptionType ?? null,
      apiProvider: account?.apiProvider ?? null,
      requestedModel,
      hasResume: resumeSessionId !== null,
      hasMcp,
      mcpServers: Object.keys(mcpServers),
      hasMcpAuth: Boolean(opts.mcpToken),
      allowedTools,
      maxTurns,
      cwd: studioCwd,
      promptLen: prompt.length,
      promptPreview: clipText(prompt, 160),
    })

    /** @param {string} rawLine */
    const recordStderrLine = (rawLine) => {
      const line = rawLine.trim()

      if (!line) return

      if (run.stderr.length < 20) run.stderr.push(line)
      studioEvents.log("studio.run.stderr", {
        runId: run.id,
        app: appSlug,
        line: clipText(line, 240),
      })
    }

    try {
      if (chosenProvider === "codex") {
        /** @type {Parameters<typeof runCodexTurn>[0]} */
        const codexCtx = {
          executable,
          env,
          cwd: studioCwd,
          prompt,
          instructions: customInstructions,
          appSlug,
          requestedModel,
          resumeSessionId,
          abort,
          t0,
          run,
          pushEvent,
          studioEvents,
          recordStderrLine,
        }

        if (opts.mcpUrl) codexCtx.mcpUrl = opts.mcpUrl

        if (opts.mcpToken) codexCtx.mcpToken = opts.mcpToken

        await runCodexTurn(codexCtx)
      } else {
        await runClaudeTurn({
          executable,
          env,
          cwd: studioCwd,
          prompt,
          instructions: customInstructions,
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
        })
      }

      run.durationMs = Math.round(performance.now() - t0)

      if (abort.signal.aborted) {
        run.status = "stopped"
      } else if (run.status === "running") {
        run.status = "done"
      }

      pushEvent({
        kind: "done",
        status: run.status === "done" || run.status === "stopped" ? run.status : "error",
        text: run.text,
        error: run.error,
        sessionId: run.sessionId,
        ttftMs: run.ttftMs,
        durationMs: run.durationMs,
        numTurns: run.numTurns,
        costUsd: run.costUsd,
      })

      state.log("studio.run.done", {
        runId: run.id,
        status: run.status,
        model: run.model,
        apiKeySource: run.apiKeySource,
        turns: run.numTurns,
        ttftMs: run.ttftMs,
        durationMs: run.durationMs,
        costUsd: run.costUsd,
        chars: run.text.length,
      })

      studioEvents.log("studio.run.done", {
        runId: run.id,
        app: appSlug,
        provider: run.provider,
        status: run.status,
        model: run.model,
        apiKeySource: run.apiKeySource,
        sub: run.account?.subscriptionType ?? null,
        email: run.account?.email ?? null,
        claudeCodeVersion: run.claudeCodeVersion,
        toolsCount: run.tools.length,
        mcpCount: run.mcpServers.length,
        turns: run.numTurns,
        stopReason: run.stopReason,
        ttftMs: run.ttftMs,
        durationMs: run.durationMs,
        durationApiMs: run.durationApiMs,
        inTokens: run.usage?.inputTokens ?? null,
        outTokens: run.usage?.outputTokens ?? null,
        cacheRead: run.usage?.cacheReadTokens ?? null,
        cacheWrite: run.usage?.cacheWriteTokens ?? null,
        costUsd: run.costUsd,
        chars: run.text.length,
        stderrLines: run.stderr.length,
        error: run.error,
        replyPreview: clipText(run.text, 160),
      })

      return run
    } catch (err) {
      run.durationMs = Math.round(performance.now() - t0)

      if (abort.signal.aborted) {
        run.status = "stopped"
        studioEvents.log("studio.run.stopped", {
          runId: run.id,
          app: appSlug,
          durationMs: run.durationMs,
        })
      } else {
        run.status = "error"
        run.error = err instanceof Error ? err.message : String(err)
        state.log("studio.run.error", { runId: run.id, ...errorFields(err) })
        studioEvents.log("studio.run.error", {
          runId: run.id,
          app: appSlug,
          provider: run.provider,
          model: run.model,
          durationMs: run.durationMs,
          stderrTail: run.stderr.slice(-3),
          ...errorFields(err),
        })
      }

      pushEvent({
        kind: "done",
        status: run.status === "stopped" ? "stopped" : "error",
        text: run.text,
        error: run.error,
        sessionId: run.sessionId,
        ttftMs: run.ttftMs,
        durationMs: run.durationMs,
        numTurns: run.numTurns,
        costUsd: run.costUsd,
      })

      return run
    } finally {
      activeAborts.delete(run.id)
    }
  }

  function dispose() {
    for (const ctrl of activeAborts.values()) {
      try {
        ctrl.abort()
      } catch {}
    }

    activeAborts.clear()
  }

  return {
    logFile: studioEvents.file,
    recentLogs: studioEvents.recent,
    recordUiLog,
    recordRunnerLog,
    getEffectiveDefaultProvider,
    getProviderOverride,
    setProviderOverride,
    refreshProviders,
    getProviders,
    getCachedProviders,
    listRuns,
    runPrompt,
    stopRun,
    dispose,
  }
}

module.exports = { createStudioAgentManager }
