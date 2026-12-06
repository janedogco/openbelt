// Authenticated outbound WebSocket client connecting OpenBelt Desktop's local Claude/Codex
// runner to a workspace's WorkspaceDO (/_desktop/studio-runner/ticket -> /_desktop/studio-runner/ws).
// Dispatches AgentDO turns to studioMgr and forwards normalized runner events back over the socket.

const HEARTBEAT_MS = 25_000

const RECONNECT_BASE_MS = 1000

const RECONNECT_MAX_MS = 15_000

const SIGNED_OUT_RETRY_MS = 15_000

/**
 * @param {string} workspaceOrigin
 * @returns {string}
 */
function clipOrigin(workspaceOrigin) {
  try {
    return new URL(workspaceOrigin).origin
  } catch {
    return workspaceOrigin
  }
}

/**
 * @param {{
 *   workspaceUrl: string
 *   device: import("./types.d.ts").DeviceIdentity
 *   session: import("electron").Session
 *   studioMgr: import("./types.d.ts").StudioAgentManager
 *   log?: import("./types.d.ts").LogFn
 * }} opts
 * @returns {import("./types.d.ts").StudioRunnerHandle}
 */
function startStudioRunner({
  workspaceUrl,
  device,
  session,
  studioMgr,
  log = () => ({ t: "", event: "" }),
}) {
  const workspace = clipOrigin(workspaceUrl)
  const ticketUrl = `${workspace}/_desktop/studio-runner/ticket`

  /** @type {WebSocket | null} */
  let ws = null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let retryTimer = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let pingTimer = null
  let stopped = false
  let connecting = false
  let backoffMs = RECONNECT_BASE_MS

  /** @type {import("./types.d.ts").StudioRunnerConnectionState} */
  const conn = {
    workspace,
    deviceId: device.id,
    state: "idle",
    connectedAt: null,
    lastHelloAt: null,
    lastError: null,
    lastCloseCode: null,
    runsDispatched: 0,
  }

  /** @param {Record<string, unknown>} payload */
  function sendFrame(payload) {
    if (!ws || ws.readyState !== 1) return false

    try {
      ws.send(JSON.stringify(payload))

      return true
    } catch {
      return false
    }
  }

  async function sendHello() {
    if (!ws || ws.readyState !== 1) return false

    const snap = await studioMgr.getProviders()
    const defaultProvider = studioMgr.getEffectiveDefaultProvider(snap)

    const ok = sendFrame({
      type: "hello",
      deviceName: device.name,
      defaultProvider,
      claude: {
        available: snap.claude.available,
        email: snap.claude.email,
        subscriptionType: snap.claude.subscriptionType,
        apiProvider: snap.claude.apiProvider,
      },
      codex: {
        available: snap.codex.available,
        email: snap.codex.email,
        planType: snap.codex.planType,
      },
    })

    if (ok) {
      conn.lastHelloAt = new Date().toISOString()
      studioMgr.recordRunnerLog("studio.runner.hello", {
        workspace,
        deviceId: device.id,
        defaultProvider,
        claudeOk: snap.claude.available,
        codexOk: snap.codex.available,
      })
    }

    return ok
  }

  /** @param {number} delayMs */
  function scheduleReconnect(delayMs) {
    if (stopped || retryTimer !== null) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      void connect()
    }, delayMs)
  }

  function clearHeartbeat() {
    if (pingTimer !== null) {
      clearInterval(pingTimer)
      pingTimer = null
    }
  }

  /** @param {Record<string, unknown>} msg */
  function handleServerMessage(msg) {
    const type = typeof msg.type === "string" ? msg.type : ""

    if (type === "pong") return

    if (type === "welcome") {
      studioMgr.recordRunnerLog("studio.runner.welcome", {
        workspace,
        deviceId: device.id,
        personId: typeof msg.personId === "string" ? msg.personId : null,
        email: typeof msg.email === "string" ? msg.email : null,
      })

      return
    }

    if (type === "stop") {
      const runId = typeof msg.runId === "string" ? msg.runId : undefined
      const didStop = studioMgr.stopRun(runId)

      studioMgr.recordRunnerLog("studio.runner.stop", {
        workspace,
        runId: runId ?? null,
        stopped: didStop,
      })

      return
    }

    if (type === "run") {
      const runId = typeof msg.runId === "string" ? msg.runId : ""
      const actorId = typeof msg.actorId === "string" ? msg.actorId : ""
      const prompt = typeof msg.prompt === "string" ? msg.prompt : ""

      if (!runId || !actorId || !prompt) return

      conn.runsDispatched += 1

      /** @type {Parameters<import("./types.d.ts").StudioAgentManager["runPrompt"]>[0]} */
      const req = {
        runId,
        prompt,
        workspaceOrigin: workspace,
        onEvent: (ev) => {
          sendFrame({
            type: "event",
            actorId,
            runId,
            event: ev,
          })
        },
      }

      if (typeof msg.app === "string") req.app = msg.app

      if (typeof msg.preview === "string") req.preview = msg.preview

      if (typeof msg.instructions === "string") req.instructions = msg.instructions

      if (typeof msg.mcpUrl === "string") req.mcpUrl = msg.mcpUrl

      if (typeof msg.mcpToken === "string") req.mcpToken = msg.mcpToken

      if (msg.provider === "claude" || msg.provider === "codex" || msg.provider === "auto") {
        req.provider = msg.provider
      }

      if (typeof msg.resumeSessionId === "string" && msg.resumeSessionId.trim()) {
        req.resumeSessionId = msg.resumeSessionId.trim()
      }

      studioMgr.recordRunnerLog("studio.runner.dispatch", {
        workspace,
        runId,
        app: req.app ?? null,
        provider: req.provider ?? "auto",
        hasResume: Boolean(req.resumeSessionId),
      })

      void studioMgr.runPrompt(req).catch((err) => {
        const message = err instanceof Error ? err.message : String(err)

        studioMgr.recordRunnerLog("studio.runner.run_error", {
          workspace,
          runId,
          app: req.app ?? null,
          error: message,
        })
        sendFrame({
          type: "event",
          actorId,
          runId,
          event: {
            kind: "done",
            status: "error",
            text: "",
            error: message,
            sessionId: null,
          },
        })
      })
    }
  }

  async function connect() {
    if (stopped || connecting) return

    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return

    connecting = true
    conn.state = "connecting"

    try {
      const snap = await studioMgr.getProviders()

      if (stopped) return

      if (!snap.claude.available && !snap.codex.available) {
        conn.state = "no_providers"
        conn.lastError = "No local Claude or Codex CLI available"
        studioMgr.recordRunnerLog("studio.runner.idle", {
          workspace,
          reason: "no_providers",
        })

        return
      }

      const res = await session.fetch(ticketUrl, {
        method: "POST",
        credentials: "include",
        headers: {
          "x-openbelt-desktop": "1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ device: device.id }),
      })

      /** @type {{ ok?: boolean; wsUrl?: string; error?: string }} */
      const data = await res.json().catch(() => ({}))

      if (!res.ok || !data.wsUrl) {
        const errMsg = data.error || `HTTP ${res.status}`

        conn.state = res.status === 401 || res.status === 403 ? "signed_out" : "error"
        conn.lastError = errMsg

        if (res.status === 401 || res.status === 403) {
          scheduleReconnect(SIGNED_OUT_RETRY_MS)
        } else {
          studioMgr.recordRunnerLog("studio.runner.ticket_failed", {
            workspace,
            status: res.status,
            error: errMsg,
          })
          const wait = backoffMs

          backoffMs = Math.min(RECONNECT_MAX_MS, backoffMs * 2)
          scheduleReconnect(wait)
        }

        return
      }

      if (stopped) return

      const socket = new globalThis.WebSocket(data.wsUrl)

      ws = socket

      socket.addEventListener("open", () => {
        if (ws !== socket || stopped) {
          try {
            socket.close()
          } catch {}

          return
        }

        backoffMs = RECONNECT_BASE_MS
        conn.state = "connected"
        conn.connectedAt = new Date().toISOString()
        conn.lastError = null
        conn.lastCloseCode = null
        log("studio.runner.connected", { workspace, deviceId: device.id })
        studioMgr.recordRunnerLog("studio.runner.connected", { workspace, deviceId: device.id })

        clearHeartbeat()
        pingTimer = setInterval(() => {
          sendFrame({ type: "ping" })
        }, HEARTBEAT_MS)

        void sendHello()
      })

      socket.addEventListener("message", (ev) => {
        if (ws !== socket || stopped) return

        try {
          const parsed = JSON.parse(String(ev.data))

          if (parsed && typeof parsed === "object") {
            handleServerMessage(parsed)
          }
        } catch {}
      })

      socket.addEventListener("error", () => {
        if (ws !== socket) return
        conn.lastError = "WebSocket error"
      })

      socket.addEventListener("close", (ev) => {
        if (ws === socket) ws = null
        clearHeartbeat()

        if (stopped) return

        conn.state = "disconnected"
        conn.lastCloseCode = typeof ev.code === "number" ? ev.code : null
        studioMgr.recordRunnerLog("studio.runner.disconnected", {
          workspace,
          code: conn.lastCloseCode,
          reason: typeof ev.reason === "string" && ev.reason ? ev.reason : null,
        })

        // 4000 means superseded by a newer socket from this same device; don't fight it.
        if (ev.code === 4000) return

        const wait = backoffMs

        backoffMs = Math.min(RECONNECT_MAX_MS, backoffMs * 2)
        scheduleReconnect(wait)
      })
    } catch (err) {
      conn.state = "error"
      conn.lastError = err instanceof Error ? err.message : String(err)
      studioMgr.recordRunnerLog("studio.runner.connect_error", {
        workspace,
        error: conn.lastError,
      })

      const wait = backoffMs

      backoffMs = Math.min(RECONNECT_MAX_MS, backoffMs * 2)
      scheduleReconnect(wait)
    } finally {
      connecting = false
    }
  }

  function wake() {
    if (stopped) return

    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }

    backoffMs = RECONNECT_BASE_MS

    if (ws && ws.readyState === 1) {
      void sendHello()

      return
    }

    void connect()
  }

  function announceProviders() {
    if (stopped) return

    if (ws && ws.readyState === 1) {
      void sendHello()
    } else {
      wake()
    }
  }

  function status() {
    return { ...conn }
  }

  function stop() {
    stopped = true
    clearHeartbeat()

    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }

    if (ws) {
      try {
        ws.close(1000, "shutdown")
      } catch {}

      ws = null
    }

    conn.state = "stopped"
  }

  void connect()

  return {
    workspace,
    wake,
    announceProviders,
    status,
    stop,
  }
}

module.exports = { startStudioRunner }
