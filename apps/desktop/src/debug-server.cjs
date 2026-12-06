const crypto = require("node:crypto")

const fs = require("node:fs")

const path = require("node:path")

const { app, BrowserWindow, globalShortcut, screen } = require("electron")

const { inspectApp, listCrashDumps } = require("./debug.cjs")

const { CAPABILITY_LABELS, displayOf, isMacTranslocated, safeOrigin } = require("./util.cjs")

/**
 * @param {import("node:http").IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<string>}
 */
async function readRequestBody(req, maxBytes) {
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
 *   getLoginItemEnabled: () => boolean
 *   toggleAppCapability: (origin: string, cap: string) => { ok: boolean; [key: string]: unknown }
 *   togglePopover: (origin: string, forceShow?: boolean | null) => boolean
 *   quitBackgroundApp: (origin: string) => boolean
 *   studioMgr: import("./types.d.ts").StudioAgentManager
 *   openWorkspaceWindow: (url: string) => Promise<{ ok: boolean; url: string; origin?: string; error?: string }>
 * }} deps
 */
function createDebugServer(state, deps) {
  function writeDebugToken() {
    state.debugToken = crypto.randomBytes(24).toString("hex")
    const file = path.join(state.configDir, "debug-token")
    fs.mkdirSync(state.configDir, { recursive: true })
    fs.writeFileSync(file, `${state.debugToken}\n`, { mode: 0o600 })
    fs.chmodSync(file, 0o600)
  }

  /**
   * /debug: what the host holds, for an agent on this computer. Only with the token from <configDir>/debug-token (0600),
   * never from a browser page (any Origin header) and never under another Host name (DNS rebinding).
   * @param {import("node:http").IncomingMessage} req
   * @returns {[number, string] | null}
   */
  function debugRefusal(req) {
    if (req.headers.origin !== undefined) return [403, "ORIGIN_NOT_ALLOWED"]

    const host = req.headers.host || ""

    if (![`127.0.0.1:${state.helperPort}`, `localhost:${state.helperPort}`].includes(host)) {
      return [403, "HOST_NOT_ALLOWED"]
    }

    const given = String(req.headers["x-openbelt-debug-token"] || "")

    if (
      !state.debugToken ||
      given.length !== state.debugToken.length ||
      !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(state.debugToken))
    ) {
      return [401, "DEBUG_TOKEN_REQUIRED"]
    }

    return null
  }

  /**
   * @param {BrowserWindow} win
   * @returns {import("./types.d.ts").AppWindowEntry | null}
   */
  function appEntryForWindow(win) {
    for (const entry of state.appWindows.values()) {
      if (entry.win === win) return entry
    }

    return null
  }

  /**
   * @param {BrowserWindow} win
   * @returns {string}
   */
  function windowKind(win) {
    if (
      state.introWindow &&
      !state.introWindow.isDestroyed() &&
      state.introWindow.webContents.id === win.webContents.id
    ) {
      return "intro"
    }

    if (state.openSheets.has(win.webContents.id)) return "sheet"

    if (state.openingSheets.has(win.webContents.id)) return "opening-sheet"

    if (
      state.warmSheet &&
      !state.warmSheet.win.isDestroyed() &&
      state.warmSheet.win.webContents.id === win.webContents.id
    ) {
      return "warm-sheet"
    }

    if (state.popoverWebContents.has(win.webContents.id)) return "popover"

    if (appEntryForWindow(win) || state.windowOrigins.has(win.webContents.id)) return "app"

    return "other"
  }

  /**
   * @param {BrowserWindow} win
   */
  function describeWindow(win) {
    const bounds = win.getBounds()
    const kind = windowKind(win)
    const where = displayOf(bounds)
    const appEntry = appEntryForWindow(win)

    return {
      id: win.id,
      kind,
      title: win.getTitle(),
      origin: appEntry
        ? (state.windowOrigins.get(appEntry.webContents.id) ?? appEntry.meta.origin ?? null)
        : kind === "app" || kind === "popover"
          ? (state.windowOrigins.get(win.webContents.id) ?? null)
          : null,
      titlebarMode: appEntry?.titlebarMode ?? null,
      titlebarColor: appEntry?.titlebarColor ?? null,
      bounds,
      displayId: where.id,
      fullyOnDisplay: where.fullyOn,
      visible: win.isVisible(),
      focused: win.isFocused(),
      alwaysOnTop: win.isAlwaysOnTop(),
      destroyed: win.isDestroyed(),
    }
  }

  /**
   * @param {number} eventCount
   */
  function debugSnapshot(eventCount) {
    const primary = screen.getPrimaryDisplay().id

    /** @type {string | null} */
    let crashDir = null

    try {
      crashDir = app.getPath("crashDumps")
    } catch {}

    return {
      host: {
        version: state.hostVersion,
        electron: process.versions.electron,
        platform: process.platform,
        arch: process.arch,
        packaged: app.isPackaged,
        translocated: isMacTranslocated(),
        openAtLogin: deps.getLoginItemEnabled(),
        execPath: process.execPath,
        bundle:
          process.platform === "darwin"
            ? (/^(.*?\.app)\//.exec(process.execPath)?.[1] ?? null)
            : null,
        appShimServer: state.appShimServerActive,
        pid: process.pid,
        uptimeSec: Math.round(process.uptime()),
        configDir: state.configDir,
        logFile: state.events.file,
        studioLogFile: deps.studioMgr.logFile,
        debugAct: state.debugAct,
      },
      displays: screen.getAllDisplays().map((d) => ({
        id: d.id,
        bounds: d.bounds,
        workArea: d.workArea,
        scale: d.scaleFactor,
        primary: d.id === primary,
      })),
      cursor: screen.getCursorScreenPoint(),
      windows: BrowserWindow.getAllWindows().map(describeWindow),
      shims: [...state.connectedShims.entries()].map(([origin, shim]) => ({
        app: origin,
        bundleId: shim.bundleId,
        bundlePath: shim.bundlePath,
        pid: shim.pid,
        connected: shim.isConnected(),
      })),
      sheets: [...state.openSheets.values()].map((s) => ({
        windowId: s.win.isDestroyed() ? null : s.win.id,
        app: s.app,
        version: s.version,
        reason: s.reason,
        openedAt: s.openedAt,
      })),
      apps: state.store.listApps().map((rec) => inspectApp(rec)),
      grants: Object.entries(state.store.loadGrants()).map(([origin, g]) => ({
        origin,
        caps: g.caps,
        shortcuts: g.shortcuts,
        mode: g.mode,
        version: g.version,
        approvedAt: g.approvedAt,
      })),
      syncs: [...state.deviceSyncs.values()].map((s) => Object.assign({}, s.state)),
      shortcuts: [...state.registeredShortcuts.entries()].map(([accelerator, info]) => ({
        accelerator,
        app: info.origin,
        registered: globalShortcut.isRegistered(accelerator),
      })),
      tray: {
        host: state.hostTray ? { destroyed: state.hostTray.isDestroyed() } : null,
        apps: [...state.appWindows.entries()].flatMap(([origin, e]) =>
          e.tray
            ? [{ app: origin, destroyed: e.tray.isDestroyed(), menuLabels: e.trayMenuLabels ?? [] }]
            : [],
        ),
        popovers: [...state.appPopovers.entries()].map(([origin, p]) => ({
          app: origin,
          windowId: p.win.isDestroyed() ? null : p.win.id,
          path: p.path,
          visible: !p.win.isDestroyed() && p.win.isVisible(),
          bounds: p.win.isDestroyed() ? null : p.win.getBounds(),
          size: p.size,
          title: p.title,
          tooltip: p.tooltip,
          trayDestroyed: p.tray.isDestroyed(),
          startAtLoginEnabled: state.store.getApp(origin)?.startAtLoginEnabled ?? false,
        })),
      },
      studio: {
        logFile: deps.studioMgr.logFile,
        providers: deps.studioMgr.getCachedProviders(),
        runs: deps.studioMgr.listRuns().slice(0, 10),
      },
      crashDumps: { dir: crashDir, files: crashDir ? listCrashDumps(crashDir) : [] },
      installTimings: state.events
        .recent(500)
        .filter((e) => e.event === "install.timing")
        .slice(-10),
      events: state.events.recent(eventCount),
    }
  }

  /**
   * @param {string} which
   * @returns {BrowserWindow | null}
   */
  function findWindow(which) {
    if (which === "intro") {
      return state.introWindow && !state.introWindow.isDestroyed() ? state.introWindow : null
    }

    if (which === "workspace") {
      return state.workspaceWindow && !state.workspaceWindow.isDestroyed()
        ? state.workspaceWindow
        : null
    }

    if (which === "sheet") {
      return [...state.openSheets.values()].find((s) => !s.win.isDestroyed())?.win ?? null
    }

    if (typeof which === "string" && which.startsWith("popover:")) {
      const origin = safeOrigin(which.slice("popover:".length))
      const pop = origin ? state.appPopovers.get(origin) : null

      return pop && !pop.win.isDestroyed() ? pop.win : null
    }

    return BrowserWindow.fromId(Number(which)) ?? null
  }

  /**
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   * @param {URL} url
   */
  async function handleDebugRequest(req, res, url) {
    /** @param {number} status @param {unknown} body */
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
      res.end(JSON.stringify(body, null, 2))
    }

    const refused = debugRefusal(req)

    if (refused) {
      send(refused[0], { ok: false, error: refused[1] })

      return
    }

    if (req.method === "GET" && url.pathname === "/debug") {
      send(200, debugSnapshot(Number(url.searchParams.get("events") || 100)))

      return
    }

    if (req.method === "GET" && url.pathname === "/debug/shot") {
      const which = url.searchParams.get("window") || "sheet"
      const win = which === "host" ? null : findWindow(which)

      if (!win || win.isDestroyed()) {
        send(404, {
          ok: false,
          error: which === "host" ? "HOST_HAS_NO_WINDOW" : "NO_SUCH_WINDOW",
        })

        return
      }

      const appEntry = appEntryForWindow(win)
      const wantChrome = url.searchParams.get("chrome") === "1"

      const captureTarget =
        !wantChrome && appEntry?.contentView && !appEntry.webContents.isDestroyed()
          ? appEntry.webContents
          : win.webContents

      const png = (await captureTarget.capturePage()).toPNG()
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" })
      res.end(png)

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/act") {
      if (!state.debugAct) {
        send(403, { ok: false, error: "DEBUG_ACT_DISABLED" })

        return
      }

      const body = await readRequestBody(req, 4096)

      /** @type {{ window?: unknown; action?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const action = typeof parsed?.action === "string" ? parsed.action : ""

      /** @type {Record<string, string>} */
      const buttons = { allow: "btn-allow", cancel: "btn-cancel" }
      const button = buttons[action]

      if (parsed?.window !== "sheet" || !button) {
        send(400, { ok: false, error: "EXPECTED_SHEET_ALLOW_OR_CANCEL" })

        return
      }

      const sheet = [...state.openSheets.values()].find((s) => !s.win.isDestroyed())

      if (!sheet) {
        send(404, { ok: false, error: "NO_OPEN_SHEET" })

        return
      }

      state.log("debug.act", { window: "sheet", action, app: sheet.app })

      const clicked = await sheet.win.webContents
        .executeJavaScript(
          `(() => { const b = document.getElementById(${JSON.stringify(button)}); if (!b) return false; b.click(); return true })()`,
        )
        .catch(() => true)

      send(clicked ? 200 : 409, { ok: Boolean(clicked), app: sheet.app, action })

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/toggle-cap") {
      if (!state.debugAct) {
        send(403, { ok: false, error: "DEBUG_ACT_DISABLED" })

        return
      }

      const body = await readRequestBody(req, 4096)

      /** @type {{ origin?: unknown; cap?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const origin = typeof parsed?.origin === "string" ? safeOrigin(parsed.origin) : null
      const cap = typeof parsed?.cap === "string" ? parsed.cap : null

      if (!origin || !cap || !(cap in CAPABILITY_LABELS)) {
        send(400, { ok: false, error: "INVALID_ORIGIN_OR_CAP" })

        return
      }

      const result = deps.toggleAppCapability(origin, cap)
      send(result.ok ? 200 : 404, result)

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/toggle-popover") {
      if (!state.debugAct) {
        send(403, { ok: false, error: "DEBUG_ACT_DISABLED" })

        return
      }

      const body = await readRequestBody(req, 4096)

      /** @type {{ origin?: unknown; show?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const origin = typeof parsed?.origin === "string" ? safeOrigin(parsed.origin) : null

      if (!origin) {
        send(400, { ok: false, error: "INVALID_ORIGIN" })

        return
      }

      const force = typeof parsed?.show === "boolean" ? parsed.show : null
      const ok = deps.togglePopover(origin, force)
      const pop = state.appPopovers.get(origin)

      send(ok ? 200 : 404, {
        ok,
        visible: Boolean(pop && !pop.win.isDestroyed() && pop.win.isVisible()),
        bounds: pop && !pop.win.isDestroyed() ? pop.win.getBounds() : null,
      })

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/quit-background") {
      if (!state.debugAct) {
        send(403, { ok: false, error: "DEBUG_ACT_DISABLED" })

        return
      }

      const body = await readRequestBody(req, 4096)

      /** @type {{ origin?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const origin = typeof parsed?.origin === "string" ? safeOrigin(parsed.origin) : null

      if (!origin) {
        send(400, { ok: false, error: "INVALID_ORIGIN" })

        return
      }

      deps.quitBackgroundApp(origin)
      send(200, { ok: true })

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/fire-shortcut") {
      if (!state.debugAct) {
        send(403, { ok: false, error: "DEBUG_ACT_DISABLED" })

        return
      }

      const body = await readRequestBody(req, 4096)

      /** @type {{ accelerator?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const accelerator = typeof parsed?.accelerator === "string" ? parsed.accelerator : null
      const info = accelerator ? state.registeredShortcuts.get(accelerator) : null

      if (!info || info.webContents.isDestroyed()) {
        send(404, { ok: false, error: "SHORTCUT_NOT_REGISTERED" })

        return
      }

      info.webContents.send("ob:shortcutFired", accelerator)
      send(200, { ok: true, accelerator, origin: info.origin })

      return
    }

    if (req.method === "GET" && url.pathname === "/debug/studio") {
      const providers = await deps.studioMgr.getProviders()

      send(200, {
        ok: true,
        logFile: deps.studioMgr.logFile,
        providerOverride: deps.studioMgr.getProviderOverride(),
        providers,
        runners: Array.from(state.studioRunners.values(), (r) => r.status()),
        runs: deps.studioMgr.listRuns(),
        workspaceWindow:
          state.workspaceWindow && !state.workspaceWindow.isDestroyed()
            ? {
                url: state.workspaceWindow.webContents.getURL(),
                origin: state.workspaceWindowOrigin,
                bounds: state.workspaceWindow.getBounds(),
              }
            : null,
      })

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/studio/provider") {
      const body = await readRequestBody(req, 4096)

      /** @type {{ provider?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {
        send(400, { ok: false, error: "INVALID_JSON" })

        return
      }

      const next =
        parsed?.provider === "claude" || parsed?.provider === "codex" ? parsed.provider : "auto"

      send(200, { ok: true, ...deps.studioMgr.setProviderOverride(next) })

      return
    }

    if (req.method === "GET" && url.pathname === "/debug/studio/log") {
      const rawN = Number(url.searchParams.get("n") || 50)
      const n = Number.isFinite(rawN) ? Math.max(1, Math.min(500, Math.round(rawN))) : 50

      send(200, {
        ok: true,
        file: deps.studioMgr.logFile,
        entries: deps.studioMgr.recentLogs(n),
      })

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/studio/probe") {
      const providers = await deps.studioMgr.refreshProviders()

      send(200, { ok: true, providers })

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/studio/prompt") {
      if (!state.debugAct) {
        send(403, { ok: false, error: "DEBUG_ACT_DISABLED" })

        return
      }

      const body = await readRequestBody(req, 65_536)

      /** @type {{ prompt?: unknown; app?: unknown; preview?: unknown; instructions?: unknown; provider?: unknown; mcpUrl?: unknown; mcpToken?: unknown; model?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {
        send(400, { ok: false, error: "INVALID_JSON" })

        return
      }

      const prompt = typeof parsed?.prompt === "string" ? parsed.prompt.trim() : ""

      if (!prompt) {
        send(400, { ok: false, error: "PROMPT_REQUIRED" })

        return
      }

      try {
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

        if (typeof parsed?.mcpUrl === "string") studioReq.mcpUrl = parsed.mcpUrl

        if (typeof parsed?.mcpToken === "string") studioReq.mcpToken = parsed.mcpToken

        if (typeof parsed?.model === "string") studioReq.model = parsed.model

        const run = await deps.studioMgr.runPrompt(studioReq)

        send(run.status === "error" ? 500 : 200, { ok: run.status === "done", run })
      } catch (err) {
        send(500, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/studio/stop") {
      if (!state.debugAct) {
        send(403, { ok: false, error: "DEBUG_ACT_DISABLED" })

        return
      }

      const body = await readRequestBody(req, 4096)

      /** @type {{ runId?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const stopped = deps.studioMgr.stopRun(
        typeof parsed?.runId === "string" ? parsed.runId : undefined,
      )

      send(200, { ok: true, stopped })

      return
    }

    if (req.method === "POST" && url.pathname === "/debug/open-workspace") {
      if (!state.debugAct) {
        send(403, { ok: false, error: "DEBUG_ACT_DISABLED" })

        return
      }

      const body = await readRequestBody(req, 4096)

      /** @type {{ url?: unknown } | null} */
      let parsed = null

      try {
        parsed = JSON.parse(body)
      } catch {}

      const target = typeof parsed?.url === "string" ? parsed.url : ""
      const result = await deps.openWorkspaceWindow(target)

      send(result.ok ? 200 : 400, result)

      return
    }

    send(404, { ok: false, error: "NOT_FOUND" })
  }

  return {
    writeDebugToken,
    handleDebugRequest,
  }
}

module.exports = { createDebugServer }
