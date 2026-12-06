const path = require("node:path")

const { app, BrowserWindow, shell } = require("electron")

const { errorFields } = require("./debug.cjs")

const { safeOrigin } = require("./util.cjs")

const WORKSPACE_TRAFFIC_LIGHT_POSITION = { x: 16, y: 21 }

// Reserves space for macOS traffic lights integrated into the 54-56px workspace top bar
// and makes the empty bar chrome draggable without shifting non-macOS or web layouts.
const WORKSPACE_MAC_TITLEBAR_CSS = `
:root { --ob-tl-inset: 88px; }
:root[data-ob-fullscreen="1"] { --ob-tl-inset: 0px; }
.ob-bar,
.st-sb-head,
.ob-app-shell header.head,
.vas { -webkit-app-region: drag; }
.ob-bar :is(a, button, input, select, textarea, summary, [role="button"], [role="menuitem"], .you, .menu),
.st-sb-head :is(a, button, input, select, textarea, summary, [role="button"], [role="menuitem"], .namemenu, .menu, .sharepop),
.ob-app-shell header.head :is(a, button, input, select, textarea, summary, [role="button"], [role="menuitem"], .namemenu, .st-ver-seg, .menu, .sharepop),
.vas :is(a, button, input, select, textarea, [role="button"], .vas-menu) { -webkit-app-region: no-drag; }
.ob-bar-in { padding-left: max(var(--openbelt-space-xl, 32px), calc(var(--ob-tl-inset, 0px) - max(10px, (100vw - 1280px) / 2) + 6px)) !important; }
.st-sb-head { padding-left: max(0px, calc(var(--ob-tl-inset, 0px) - var(--openbelt-space-sm, 12px))) !important; }
.ob-app-shell:not(.ag-mode) .app-back { margin-left: max(0px, calc(var(--ob-tl-inset, 0px) - 10px)) !important; }
.vas { padding-left: max(var(--openbelt-space-md, 16px), var(--ob-tl-inset, 0px)) !important; padding-right: max(var(--openbelt-space-md, 16px), var(--ob-tl-inset, 0px)) !important; }
@media (max-width: 820px) {
  .ob-bar-in { padding-left: max(14px, calc(var(--ob-tl-inset, 0px) + 4px)) !important; }
  .ob-app-shell.ag-mode header.head { padding-left: max(4px, var(--ob-tl-inset, 0px)) !important; }
  .ob-app-shell:not(.ag-mode) .app-back { margin-left: max(0px, calc(var(--ob-tl-inset, 0px) - 6px)) !important; }
}
body:not(:has(.ob-bar, .ob-app-shell))::before {
  content: "";
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 44px;
  -webkit-app-region: drag;
  z-index: 1;
}
`

/**
 * Manages the native OpenBelt Workspace BrowserWindow inside Electron.
 * Loads OpenBelt's real web UI (Home, Build, App Frame, Studio, ⌘K) with
 * preload access to the local Studio agent (`window.openbeltDesktop.studio`).
 *
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   getWorkspaceSession: (origin: string) => import("electron").Session
 *   ensureWorkspaceSync: (workspaceUrl: string) => import("./types.d.ts").DeviceSyncHandle
 *   onStudioUiLog?: (level: string, message: string) => void
 * }} deps
 */
function createWorkspaceWindowManager(state, deps) {
  /**
   * @param {string} targetUrl
   * @param {{ focusExisting?: boolean }} [options]
   * @returns {Promise<{ ok: boolean; url: string; origin?: string; error?: string }>}
   */
  async function openWorkspaceWindow(targetUrl, { focusExisting = false } = {}) {
    /** @type {URL} */
    let parsed

    try {
      parsed = new URL(targetUrl)
    } catch {
      return { ok: false, url: targetUrl, error: "INVALID_URL" }
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, url: targetUrl, error: "INVALID_PROTOCOL" }
    }

    const origin = parsed.origin

    if (state.workspaceWindow && !state.workspaceWindow.isDestroyed()) {
      if (!focusExisting && state.workspaceWindow.webContents.getURL() !== parsed.toString()) {
        state.workspaceWindowOrigin = origin
        await state.workspaceWindow.loadURL(parsed.toString()).catch(() => {})
      }

      if (state.workspaceWindow.isMinimized()) state.workspaceWindow.restore()

      if (process.platform === "darwin") app.focus({ steal: true })

      state.workspaceWindow.show()
      state.workspaceWindow.focus()

      return {
        ok: true,
        url: state.workspaceWindow.webContents.getURL() || parsed.toString(),
        origin: state.workspaceWindowOrigin || origin,
      }
    }

    const ses = deps.getWorkspaceSession(origin)

    /** @type {import("electron").BrowserWindowConstructorOptions} */
    const winOpts = {
      width: 1280,
      height: 820,
      minWidth: 820,
      minHeight: 560,
      show: true,
      backgroundColor: "#141311",
      title: "OpenBelt",
      webPreferences: {
        session: ses,
        preload: path.join(state.desktopRoot, "src", "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    }

    if (process.platform === "darwin") {
      winOpts.titleBarStyle = "hidden"
      winOpts.trafficLightPosition = WORKSPACE_TRAFFIC_LIGHT_POSITION
    }

    const win = new BrowserWindow(winOpts)

    if (process.platform === "darwin") {
      const syncFullscreenAttr = () => {
        if (win.isDestroyed() || win.webContents.isDestroyed()) return

        const value = win.isFullScreen() ? "1" : "0"

        void win.webContents
          .executeJavaScript(`document.documentElement.dataset.obFullscreen = "${value}"`)
          .catch(() => {})
      }

      win.webContents.on("dom-ready", () => {
        if (win.isDestroyed() || win.webContents.isDestroyed()) return

        void win.webContents.insertCSS(WORKSPACE_MAC_TITLEBAR_CSS).catch(() => {})
        syncFullscreenAttr()
      })
      win.on("enter-full-screen", syncFullscreenAttr)
      win.on("leave-full-screen", syncFullscreenAttr)
    }

    state.workspaceWindow = win
    state.workspaceWindowOrigin = origin

    win.webContents.on("did-navigate", (_event, navUrl) => {
      try {
        const nav = new URL(navUrl)

        if (
          nav.hostname.endsWith(".openbelt.app") ||
          nav.hostname.endsWith(".openbelt.dev") ||
          nav.hostname.endsWith(".localhost")
        ) {
          state.workspaceWindowOrigin = nav.origin

          try {
            deps.ensureWorkspaceSync(nav.origin)
          } catch {}
        }
      } catch {}
    })

    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const next = new URL(url)

        if (next.origin === origin) {
          void win.loadURL(next.toString()).catch(() => {})
        } else if (next.protocol === "http:" || next.protocol === "https:") {
          void shell.openExternal(url).catch(() => {})
        }
      } catch {}

      return { action: "deny" }
    })

    win.webContents.on("console-message", (details) => {
      const msg = typeof details?.message === "string" ? details.message : ""

      if (!msg.startsWith("[openbelt:studio]")) return

      const level = typeof details?.level === "string" ? details.level : "info"

      try {
        deps.onStudioUiLog?.(level, msg)
      } catch {}
    })

    win.on("closed", () => {
      if (state.workspaceWindow === win) {
        state.workspaceWindow = null
        state.workspaceWindowOrigin = null
      }
    })

    state.log("workspace_window.open", { origin, url: safeOrigin(parsed.toString()) })

    try {
      deps.ensureWorkspaceSync(origin)
    } catch {}

    try {
      await win.loadURL(parsed.toString())
    } catch (err) {
      state.log("workspace_window.load_error", { origin, ...errorFields(err) })
    }

    if (!win.isDestroyed()) {
      if (process.platform === "darwin") app.focus({ steal: true })

      win.show()
      win.focus()
    }

    return { ok: true, url: parsed.toString(), origin }
  }

  /**
   * Called after a browser sign-in handoff (`POST /connect`) redeems a session
   * for `workspaceOrigin`: navigate the waiting workspace window straight in and focus it.
   *
   * @param {string} workspaceOrigin
   * @param {string} [nextPath]
   */
  function onWorkspaceConnected(workspaceOrigin, nextPath = "/") {
    if (!state.workspaceWindow || state.workspaceWindow.isDestroyed()) return

    if (
      state.workspaceWindowOrigin !== workspaceOrigin &&
      state.workspaceWindowOrigin !== "https://openbelt.com"
    ) {
      return
    }

    state.workspaceWindowOrigin = workspaceOrigin

    const safeNext =
      typeof nextPath === "string" && nextPath.startsWith("/") && !nextPath.startsWith("//")
        ? nextPath
        : "/"

    const target = `${workspaceOrigin}${safeNext}`

    state.log("workspace_window.signed_in", { origin: workspaceOrigin, next: safeNext })

    try {
      deps.ensureWorkspaceSync(workspaceOrigin)
    } catch {}

    void state.workspaceWindow.loadURL(target).catch(() => {})

    if (state.workspaceWindow.isMinimized()) state.workspaceWindow.restore()
    state.workspaceWindow.show()
    state.workspaceWindow.focus()
  }

  return { openWorkspaceWindow, onWorkspaceConnected }
}

module.exports = { createWorkspaceWindowManager }
