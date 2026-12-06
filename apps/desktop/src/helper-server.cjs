const http = require("node:http")

const { app } = require("electron")

const { scanAgentMcpServers } = require("./agent-mcp-servers.cjs")

const { errorFields } = require("./debug.cjs")

const {
  isAllowedTargetOrigin,
  isTrustedHelperHost,
  isTrustedHelperOrigin,
} = require("./helper-policy.cjs")

const { parseClickAt, parseClickCenter, safeOrigin } = require("./util.cjs")

/**
 * @param {import("node:http").IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<string>}
 */
async function readBody(req, maxBytes) {
  let body = ""

  for await (const chunk of req) {
    body += chunk

    if (body.length > maxBytes) break
  }

  return body
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   writeDebugToken: () => void
 *   handleDebugRequest: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL) => Promise<void>
 *   syncForOrigin: (origin: string | null | undefined) => import("./types.d.ts").DeviceSyncHandle | null
 *   canonicalOrigin: (origin: string) => string
 *   getWorkspaceSession: (origin: string) => import("electron").Session
 *   prefetchDesktopMetadata: (origin: string) => Promise<import("./types.d.ts").FetchedDesktopMetadata>
 *   ensureWorkspaceSync: (workspaceUrl: string) => import("./types.d.ts").DeviceSyncHandle
 *   runInstallFlow: (origin: string, opts?: import("./types.d.ts").RunInstallOptions) => Promise<import("./types.d.ts").InstallFlowResult>
 *   onWorkspaceConnected: (workspaceOrigin: string, nextPath?: string) => void
 *   studioMgr: import("./types.d.ts").StudioAgentManager
 * }} deps
 */
function createHelperServer(state, deps) {
  /**
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   */
  async function handleHelperRequest(req, res) {
    const url = new URL(req.url || "/", "http://127.0.0.1")

    // Defense-in-depth: validate Host before dispatching ANY route, including /debug/*.
    if (!isTrustedHelperHost(req.headers.host, state.helperPort)) {
      res.writeHead(403, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: false, error: "HOST_NOT_ALLOWED" }))

      return
    }

    if (url.pathname === "/debug" || url.pathname.startsWith("/debug/")) {
      try {
        await deps.handleDebugRequest(req, res, url)
      } catch (err) {
        state.log("debug.error", errorFields(err))

        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: String(err) }))
      }

      return
    }

    const originHeader = typeof req.headers.origin === "string" ? req.headers.origin : null

    if (originHeader !== null && !isTrustedHelperOrigin(originHeader, state.deviceSyncs)) {
      res.writeHead(403, { "content-type": "application/json", vary: "Origin" })
      res.end(JSON.stringify({ ok: false, error: "ORIGIN_NOT_ALLOWED" }))

      return
    }

    const reqHeaders = req.headers["access-control-request-headers"]

    if (originHeader) res.setHeader("access-control-allow-origin", originHeader)
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS")
    res.setHeader(
      "access-control-allow-headers",
      typeof reqHeaders === "string" && reqHeaders !== "" ? reqHeaders : "content-type",
    )
    res.setHeader("access-control-allow-private-network", "true")
    res.setHeader("vary", "Origin")

    if (req.method === "OPTIONS") {
      res.writeHead(204)
      res.end()

      return
    }

    if (req.method === "GET" && url.pathname === "/health") {
      const cachedStudio = deps.studioMgr.getCachedProviders()

      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          ok: true,
          host: "openbelt-desktop",
          version: (state.hostVersion ?? "0.0.0").split("+")[0],
          platform: process.platform,
          arch: process.arch,
          installed: state.store.listApps().map((a) => a.origin),
          device: state.hostDevice.id,
          deviceName: state.hostDevice.name,
          workspaces: [...state.deviceSyncs.keys()],
          studio: {
            probed: cachedStudio !== null,
            defaultProvider: cachedStudio?.defaultProvider ?? null,
            claudeAvailable: cachedStudio?.claude.available ?? false,
            codexAvailable: cachedStudio?.codex.available ?? false,
          },
        }),
      )

      return
    }

    if (req.method === "GET" && url.pathname === "/agent-mcp-servers") {
      if (originHeader === null) {
        res.writeHead(403, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "ORIGIN_REQUIRED" }))

        return
      }

      const servers = scanAgentMcpServers()

      res.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      })
      res.end(JSON.stringify({ ok: true, servers }))

      return
    }

    if (req.method === "GET" && url.pathname === "/studio/providers") {
      if (originHeader === null) {
        res.writeHead(403, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "ORIGIN_REQUIRED" }))

        return
      }

      const snap = await deps.studioMgr.getProviders()

      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, ...snap }))

      return
    }

    if (req.method === "GET" && url.pathname === "/studio/runs") {
      if (originHeader === null) {
        res.writeHead(403, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "ORIGIN_REQUIRED" }))

        return
      }

      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, runs: deps.studioMgr.listRuns() }))

      return
    }

    // All state-changing POST routes require a trusted workspace Origin header.
    if (req.method === "POST" && originHeader === null) {
      res.writeHead(403, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: false, error: "ORIGIN_REQUIRED" }))

      return
    }

    if (req.method === "POST" && url.pathname === "/connect") {
      const body = await readBody(req, 8192)

      /** @type {{ workspace?: unknown; ticket?: unknown; next?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "INVALID_JSON" }))

        return
      }

      const workspaceOrigin =
        typeof parsed?.workspace === "string" ? safeOrigin(parsed.workspace) : null

      const rawTicket = parsed?.ticket

      if (
        rawTicket !== undefined &&
        rawTicket !== null &&
        (typeof rawTicket !== "string" || rawTicket.trim() === "")
      ) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "INVALID_TICKET" }))

        return
      }

      const ticket = typeof rawTicket === "string" ? rawTicket.trim() : null

      const nextPath =
        typeof parsed?.next === "string" &&
        parsed.next.startsWith("/") &&
        !parsed.next.startsWith("//")
          ? parsed.next
          : "/"

      if (
        !workspaceOrigin ||
        !originHeader ||
        workspaceOrigin !== safeOrigin(originHeader) ||
        new URL(workspaceOrigin).hostname.includes("--")
      ) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "INVALID_WORKSPACE" }))

        return
      }

      if (ticket) {
        try {
          const ses = deps.getWorkspaceSession(workspaceOrigin)

          const redeemRes = await ses.fetch(`${workspaceOrigin}/_desktop/redeem`, {
            method: "POST",
            credentials: "include",
            headers: { "x-openbelt-desktop": "1", "content-type": "application/json" },
            body: JSON.stringify({ ticket, device: state.hostDevice.id }),
          })

          if (!redeemRes.ok) {
            state.log("connect.redeem_failed", {
              workspace: workspaceOrigin,
              status: redeemRes.status,
            })
            res.writeHead(401, { "content-type": "application/json" })
            res.end(JSON.stringify({ ok: false, error: "REDEEM_FAILED" }))

            return
          }
        } catch (err) {
          state.log("connect.redeem_error", { workspace: workspaceOrigin, ...errorFields(err) })
          res.writeHead(502, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: false, error: "REDEEM_ERROR" }))

          return
        }
      }

      const existed = state.deviceSyncs.has(workspaceOrigin)
      const sync = deps.ensureWorkspaceSync(workspaceOrigin)

      const registered = await Promise.race([
        sync.registerNow(),
        new Promise((resolve) => setTimeout(() => resolve(false), 8000)),
      ])

      if (!registered) {
        if (!existed && state.deviceSyncs.get(workspaceOrigin) === sync) {
          sync.stop()
          state.deviceSyncs.delete(workspaceOrigin)
        }

        state.log("connect.failed", {
          workspace: workspaceOrigin,
          device: state.hostDevice.id,
          hadTicket: Boolean(ticket),
        })
        res.writeHead(401, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            ok: false,
            error: "REGISTER_FAILED",
            device: state.hostDevice.id,
            name: state.hostDevice.name,
            workspace: workspaceOrigin,
            registered: false,
          }),
        )

        return
      }

      state.store.addWorkspace(workspaceOrigin)
      deps.onWorkspaceConnected(workspaceOrigin, nextPath)
      state.log("connect.done", {
        workspace: workspaceOrigin,
        device: state.hostDevice.id,
        registered,
      })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          ok: true,
          device: state.hostDevice.id,
          name: state.hostDevice.name,
          workspace: workspaceOrigin,
          registered: true,
        }),
      )

      return
    }

    if (req.method === "POST" && url.pathname === "/prefetch") {
      const body = await readBody(req, 4096)

      /** @type {{ origin?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const origin = typeof parsed?.origin === "string" ? safeOrigin(parsed.origin) : null

      if (!origin || !isAllowedTargetOrigin(origin, state.deviceSyncs, deps.syncForOrigin)) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "INVALID_ORIGIN" }))

        return
      }

      const canonical = deps.canonicalOrigin(origin)
      void deps.prefetchDesktopMetadata(canonical).catch(() => {})
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))

      return
    }

    if (req.method === "POST" && url.pathname === "/open-install") {
      const body = await readBody(req, 16_384)

      /** @type {{ origin?: unknown; clickAt?: unknown; center?: unknown; fx?: { clickAt?: unknown; center?: unknown } | null } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "INVALID_JSON" }))

        return
      }

      const origin = typeof parsed?.origin === "string" ? safeOrigin(parsed.origin) : null

      if (!origin || !isAllowedTargetOrigin(origin, state.deviceSyncs, deps.syncForOrigin)) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "INVALID_ORIGIN" }))

        return
      }

      const canonical = deps.canonicalOrigin(origin)

      const alreadyOpenSheet = [...state.openSheets.values()].find(
        (s) => s.app === canonical && !s.win.isDestroyed(),
      )

      if (alreadyOpenSheet) {
        state.log("install.start", {
          app: canonical,
          requested: origin === canonical ? undefined : origin,
          fromSync: false,
        })
        state.log("install.cancelled", { app: canonical, decision: "already-installing" })
        app.focus({ steal: true })
        alreadyOpenSheet.win.show()
        alreadyOpenSheet.win.focus()
        res.writeHead(202, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true, status: "prompting", shown: true }))

        return
      }

      if (state.queuedInstalls >= state.maxQueuedInstalls) {
        res.writeHead(429, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "TOO_MANY_PROMPTS", shown: false }))

        return
      }

      const clickAt = parseClickAt(parsed?.clickAt ?? parsed?.fx?.clickAt)
      const center = parseClickCenter(parsed?.center ?? parsed?.fx?.center)

      // Always opens the native confirmation/permission sheet; never installs silently. Wait until the sheet is on screen so
      // the browser page can clear its loading spinner without guessing.
      /** @type {((shown: boolean) => void) | null} */
      let resolveShown = null

      /** @type {Promise<boolean>} */
      const shownNow = new Promise((resolve) => {
        resolveShown = resolve
        setTimeout(() => resolve(false), 8000)
      })

      void deps
        .runInstallFlow(origin, {
          clickAt,
          center,
          onShown: (ok) => resolveShown?.(ok),
        })
        .then((r) => {
          if (r?.decision === "already-installing") {
            const openSheet = [...state.openSheets.values()].find(
              (s) => s.app === canonical && !s.win.isDestroyed(),
            )

            resolveShown?.(Boolean(openSheet || state.activeInstallPromises.has(canonical)))
          }

          return undefined
        })
        .catch(() => resolveShown?.(false))

      const shown = await shownNow

      if (!shown) {
        res.writeHead(502, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, status: "failed", shown: false }))

        return
      }

      res.writeHead(202, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, status: "prompting", shown: true }))

      return
    }

    // Wait for an active local install prompt to finish and report to the workspace so the browser panel flips
    // from "Approve on <device>" to "Installed" (or back to "Install") immediately without waiting for its 3 s poll.
    if (req.method === "POST" && url.pathname === "/wait-install") {
      const body = await readBody(req, 4096)

      /** @type {{ origin?: unknown; app?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const origin = typeof parsed?.origin === "string" ? safeOrigin(parsed.origin) : null
      const canonical = origin ? deps.canonicalOrigin(origin) : origin
      let pending = canonical ? (state.activeInstallPromises.get(canonical) ?? null) : null

      if (!pending && typeof parsed?.app === "string" && parsed.app.trim() !== "") {
        const slug = parsed.app.trim().toLowerCase()

        for (const [activeOrigin, promise] of state.activeInstallPromises.entries()) {
          try {
            if ((new URL(activeOrigin).host.split("--")[0] ?? "").toLowerCase() === slug) {
              pending = promise
              break
            }
          } catch {}
        }
      }

      const outcome = pending
        ? await Promise.race([
            pending,
            new Promise((resolve) =>
              setTimeout(() => resolve({ ok: false, decision: "timeout" }), 60_000),
            ),
          ])
        : { ok: true, decision: "idle" }

      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, decision: outcome?.decision ?? "done" }))

      return
    }

    // Wake deviceSync immediately (e.g., right after Remove or Add in Settings).
    if (req.method === "POST" && url.pathname === "/sync-now") {
      const targetSync = originHeader ? deps.syncForOrigin(safeOrigin(originHeader)) : null
      const targets = targetSync ? [targetSync] : [...state.deviceSyncs.values()]

      const ok =
        targets.length > 0
          ? await Promise.race([
              Promise.all(targets.map((s) => s.syncNow())).then((rs) => rs.some(Boolean)),
              new Promise((resolve) => setTimeout(() => resolve(false), 8000)),
            ])
          : false

      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok }))

      return
    }

    if (req.method === "POST" && url.pathname === "/studio/providers/probe") {
      const snap = await deps.studioMgr.refreshProviders()

      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, ...snap }))

      return
    }

    if (req.method === "POST" && url.pathname === "/studio/prompt") {
      const body = await readBody(req, 65_536)

      /** @type {{ prompt?: unknown; app?: unknown; preview?: unknown; instructions?: unknown; provider?: unknown; mcpUrl?: unknown; mcpToken?: unknown; model?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "INVALID_JSON" }))

        return
      }

      const prompt = typeof parsed?.prompt === "string" ? parsed.prompt.trim() : ""

      if (!prompt) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "PROMPT_REQUIRED" }))

        return
      }

      const useStream = url.searchParams.get("stream") === "1"
      const resolvedOrigin = originHeader ? safeOrigin(originHeader) : null

      /** @type {Parameters<typeof deps.studioMgr.runPrompt>[0]} */
      const studioReq = { prompt }

      if (typeof parsed?.app === "string") studioReq.app = parsed.app

      if (typeof parsed?.preview === "string") studioReq.preview = parsed.preview

      if (typeof parsed?.instructions === "string") studioReq.instructions = parsed.instructions

      if (
        parsed?.provider === "claude" ||
        parsed?.provider === "codex" ||
        parsed?.provider === "auto"
      ) {
        studioReq.provider = parsed.provider
      }

      if (resolvedOrigin) studioReq.workspaceOrigin = resolvedOrigin

      if (typeof parsed?.mcpUrl === "string") studioReq.mcpUrl = parsed.mcpUrl

      if (typeof parsed?.mcpToken === "string") studioReq.mcpToken = parsed.mcpToken

      if (typeof parsed?.model === "string") studioReq.model = parsed.model

      if (useStream) {
        res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" })

        try {
          studioReq.onEvent = (ev) => {
            if (!res.writableEnded) res.write(`${JSON.stringify(ev)}\n`)
          }

          await deps.studioMgr.runPrompt(studioReq)
        } catch (err) {
          if (!res.writableEnded) {
            res.write(
              `${JSON.stringify({ type: "error", message: err instanceof Error ? err.message : String(err) })}\n`,
            )
          }
        } finally {
          if (!res.writableEnded) res.end()
        }

        return
      }

      try {
        const run = await deps.studioMgr.runPrompt(studioReq)

        res.writeHead(run.status === "error" ? 500 : 200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: run.status === "done", run }))
      } catch (err) {
        res.writeHead(500, { "content-type": "application/json" })
        res.end(
          JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
        )
      }

      return
    }

    if (req.method === "POST" && url.pathname === "/studio/stop") {
      const body = await readBody(req, 4096)

      /** @type {{ runId?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const stopped = deps.studioMgr.stopRun(
        typeof parsed?.runId === "string" ? parsed.runId : undefined,
      )

      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, stopped }))

      return
    }

    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: false, error: "NOT_FOUND" }))
  }

  /**
   * @returns {Promise<number>}
   */
  function startHelperServer() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void handleHelperRequest(req, res)
      })

      server.on("error", (err) => {
        state.log("helper.failed", { port: state.defaultPort, ...errorFields(err) })
        reject(err)
      })
      server.listen(state.defaultPort, "127.0.0.1", () => {
        state.helperServer = server
        const addr = server.address()
        const port = addr && typeof addr === "object" ? addr.port : state.defaultPort
        state.helperPort = port
        deps.writeDebugToken()
        state.log("helper.listening", { port })
        resolve(port)
      })
    })
  }

  return {
    startHelperServer,
  }
}

module.exports = { createHelperServer }
