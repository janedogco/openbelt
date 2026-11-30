const { spawn } = require("node:child_process")

const fs = require("node:fs")

const path = require("node:path")

const {
  app,
  BrowserWindow,
  globalShortcut,
  nativeImage,
  screen,
  shell,
  WebContentsView,
} = require("electron")

const { errorFields, realPath } = require("./debug.cjs")

const { capabilitiesFromDesktop } = require("./grants.cjs")

const { PREFETCH_TTL_MS } = require("./session.cjs")

const { createShimInstaller } = require("./shim-install.cjs")

const { appShimServerName, registerMacShim, shimKey } = require("./shims.cjs")

const {
  buildTitlebarUrl,
  DEFAULT_TITLEBAR_BG,
  HIDDEN_TRAFFIC_LIGHT_POSITION,
  syncTitlebarNow,
  TITLEBAR_HEIGHT,
  TRAFFIC_LIGHT_POSITION,
  updateTitlebar,
} = require("./titlebar.cjs")

const {
  clampBoundsToDisplays,
  computeTargetBounds,
  defaultTrayIcon,
  displayOf,
  normalizeAppPath,
} = require("./util.cjs")

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   syncForOrigin: (origin: string | null | undefined) => import("./types.d.ts").DeviceSyncHandle | null
 *   getWorkspaceSession: (origin: string) => import("electron").Session
 *   fetchWithSession: (url: string, origin: string, extraHeaders?: Record<string, string>) => Promise<Response>
 *   fetchDesktopMetadata: (origin: string) => Promise<import("./types.d.ts").FetchedDesktopMetadata>
 *   consumePrefetchedMetadata: (origin: string) => Promise<import("./types.d.ts").FetchedDesktopMetadata>
 *   attachNavigationGuard: (target: BrowserWindow | import("electron").WebContents, origin: string) => void
 *   closePendingSheet: (origin: string | null) => void
 *   openPermissionSheet: (options: {
 *     meta: import("./types.d.ts").AppMeta
 *     iconPng: Buffer | null
 *     reason?: string
 *     previousVersion?: string | null
 *     previousGrant?: import("./types.d.ts").GrantRecord | null
 *     center?: import("electron").Point | null
 *     timing?: import("./types.d.ts").InstallTiming | null
 *     onShown?: ((ok: boolean) => void) | null
 *     holdUntilWindow?: boolean
 *   }) => Promise<string>
 *   showPermissionSheet: (options: {
 *     meta: import("./types.d.ts").AppMeta
 *     iconPng: Buffer | null
 *     reason?: string
 *     previousVersion?: string | null
 *     previousGrant?: import("./types.d.ts").GrantRecord | null
 *   }) => Promise<string>
 *   ensureMenuBarApp: (meta: import("./types.d.ts").AppMeta, iconPng: Buffer | null) => Promise<import("./types.d.ts").PopoverEntry | null>
 *   destroyPopover: (origin: string) => boolean
 *   buildShimMenu: (appName: string, origin?: string | null) => import("electron").MenuInstance
 *   refreshHostTrayMenu: () => void
 * }} deps
 */
function createShimHostManager(state, deps) {
  /**
   * @param {import("./types.d.ts").AppMeta} meta
   * @param {Buffer | null} iconPng
   * @param {{ appShim?: import("electron").AppShimHost | null; appPath?: string }} [options]
   * @returns {Promise<BrowserWindow>}
   */
  async function openInstalledAppWindow(meta, iconPng, { appShim = null, appPath = "/" } = {}) {
    const origin = new URL(meta.origin).origin
    const safePath = normalizeAppPath(appPath) || "/"
    const existing = state.appWindows.get(origin)

    if (existing && !existing.win.isDestroyed()) {
      existing.win.show()
      existing.win.focus()

      if (!existing.webContents.isDestroyed()) {
        existing.webContents.focus()

        if (safePath !== "/") {
          void existing.webContents.loadURL(`${origin}${safePath}`).catch(() => {})
        }
      }

      deps.closePendingSheet(origin)

      const activeTiming = state.activeInstallTimings.get(origin)

      if (activeTiming) {
        state.activeInstallTimings.delete(origin)
        activeTiming.mark("app_window_shown")
        activeTiming.report("app_shown")
      }

      return existing.win
    }

    const grant = state.store.getGrant(origin)

    const canFloat =
      Boolean(meta.desktop?.floating) &&
      Boolean(grant) &&
      grant?.version === meta.version &&
      Array.isArray(grant?.caps) &&
      grant.caps.includes("desktop.floating")

    /** @type {import("./types.d.ts").WindowTitlebarMode} */
    const titlebarMode = canFloat
      ? "floating"
      : process.platform === "darwin"
        ? meta.desktop?.titleBar === "hidden"
          ? "hidden"
          : "matched"
        : "native"

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const defaultTarget = computeTargetBounds(display, meta, canFloat)

    const isFullOverlay =
      canFloat && (meta?.desktop?.width ?? 0) >= 800 && (meta?.desktop?.height ?? 0) >= 500

    const savedBounds = isFullOverlay ? null : state.store.getWindowBounds(origin)
    const target = savedBounds ? clampBoundsToDisplays(savedBounds) : defaultTarget
    const ses = deps.getWorkspaceSession(origin)

    const winIcon =
      iconPng && iconPng.length > 0
        ? nativeImage.createFromBuffer(iconPng)
        : defaultTrayIcon(state.desktopRoot)

    const activeShim = appShim && appShim.isConnected() ? appShim : null
    const initialTitle = meta.name || meta.slug

    const appWebPreferences = {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      session: ses,
    }

    /** @type {import("electron").BrowserWindowConstructorOptions} */
    const winOptions = {
      x: target.x,
      y: target.y,
      width: target.width,
      height: target.height,
      title: initialTitle,
      icon: winIcon,
      transparent: canFloat,
      frame: !canFloat,
      resizable: !canFloat,
      alwaysOnTop: canFloat,
      hasShadow: !canFloat,
      show: false,
      backgroundColor: canFloat ? "#00000000" : DEFAULT_TITLEBAR_BG,
      webPreferences:
        titlebarMode === "matched"
          ? {
              contextIsolation: true,
              sandbox: true,
              nodeIntegration: false,
              webSecurity: true,
            }
          : appWebPreferences,
    }

    if (titlebarMode === "matched") {
      winOptions.titleBarStyle = "hidden"
      winOptions.trafficLightPosition = TRAFFIC_LIGHT_POSITION
    } else if (titlebarMode === "hidden") {
      winOptions.titleBarStyle = "hiddenInset"
      winOptions.titleBarOverlay = true
      winOptions.trafficLightPosition = HIDDEN_TRAFFIC_LIGHT_POSITION
    }

    if (activeShim) winOptions.appShim = activeShim

    const win = new BrowserWindow(winOptions)

    if (canFloat && process.platform === "darwin") {
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      })
    }

    /** @type {WebContentsView | null} */
    let contentView = null

    /** @type {import("electron").WebContents} */
    let appWc = win.webContents

    if (titlebarMode === "matched") {
      contentView = new WebContentsView({ webPreferences: appWebPreferences })
      contentView.setBackgroundColor(DEFAULT_TITLEBAR_BG)
      win.contentView.addChildView(contentView)
      appWc = contentView.webContents
    }

    const layoutContentView = () => {
      if (!contentView || win.isDestroyed()) return

      const [cw, ch] = win.getContentSize()
      const topOffset = win.isFullScreen() ? 0 : TITLEBAR_HEIGHT
      contentView.setBounds({
        x: 0,
        y: topOffset,
        width: Math.max(0, cw),
        height: Math.max(0, ch - topOffset),
      })
    }

    layoutContentView()

    const contentsId = appWc.id
    state.windowOrigins.set(contentsId, origin)

    /** @type {import("./types.d.ts").AppWindowEntry} */
    const entry = {
      win,
      webContents: appWc,
      contentView,
      titlebarMode,
      titlebarColor: titlebarMode === "matched" ? DEFAULT_TITLEBAR_BG : null,
      titlebarTitle: initialTitle,
      titlebarFocused: true,
      titlebarReady: false,
      meta,
      iconPng,
      tray: null,
      appShim: activeShim,
    }

    state.appWindows.set(origin, entry)
    state.log("app.window.open", {
      app: origin,
      id: win.id,
      floating: canFloat,
      titlebarMode,
      shimPid: activeShim?.pid ?? null,
      bounds: win.getBounds(),
      display: displayOf(win.getBounds()),
    })

    if (titlebarMode === "matched") {
      win.webContents.once("did-finish-load", () => {
        entry.titlebarReady = true
        syncTitlebarNow(entry)
      })
      void win.loadURL(buildTitlebarUrl(initialTitle, DEFAULT_TITLEBAR_BG)).catch(() => {})

      win.on("resize", layoutContentView)
      win.on("enter-full-screen", layoutContentView)
      win.on("leave-full-screen", layoutContentView)
      win.on("focus", () => {
        updateTitlebar(entry, { focused: true })

        if (!appWc.isDestroyed()) appWc.focus()
      })
      win.on("blur", () => {
        updateTitlebar(entry, { focused: false })
      })
      appWc.on("page-title-updated", (_event, title) => {
        const nextTitle = title || initialTitle

        if (!win.isDestroyed()) win.setTitle(nextTitle)

        updateTitlebar(entry, { title: nextTitle })
      })
      appWc.on("destroyed", () => {
        if (!win.isDestroyed()) win.close()
      })
    }

    // Keep external links opening in the person's system browser.
    deps.attachNavigationGuard(appWc, origin)
    // Each page starts clickable: after an update, its desktop calls wait for re-approval, so it
    // couldn't turn off click-through that the page before it left on.
    appWc.on("did-navigate", () => {
      if (!win.isDestroyed()) win.setIgnoreMouseEvents(false)
    })
    appWc.setWindowOpenHandler(({ url }) => {
      if (url.startsWith("http://") || url.startsWith("https://")) {
        shell.openExternal(url).catch(() => {})
      }

      return { action: "deny" }
    })

    /** @type {ReturnType<typeof setTimeout> | null} */
    let saveBoundsTimer = null

    const persistBoundsNow = () => {
      if (isFullOverlay || win.isDestroyed() || win.isMinimized()) return

      try {
        state.store.saveWindowBounds(origin, win.getBounds())
      } catch {}
    }

    const scheduleBoundsSave = () => {
      if (isFullOverlay) return

      if (saveBoundsTimer) clearTimeout(saveBoundsTimer)
      saveBoundsTimer = setTimeout(() => {
        saveBoundsTimer = null
        persistBoundsNow()
      }, 350)
    }

    win.on("move", scheduleBoundsSave)
    win.on("resize", scheduleBoundsSave)
    win.on("close", () => {
      if (saveBoundsTimer) {
        clearTimeout(saveBoundsTimer)
        saveBoundsTimer = null
      }

      persistBoundsNow()
    })

    win.on("closed", () => {
      if (saveBoundsTimer) {
        clearTimeout(saveBoundsTimer)
        saveBoundsTimer = null
      }

      state.log("app.window.close", { app: origin, backgroundAlive: state.appPopovers.has(origin) })
      const closing = state.appWindows.get(origin)

      if (closing?.tray && !closing.tray.isDestroyed()) closing.tray.destroy()

      // Only unregister shortcuts owned by this main window; menu-bar popover shortcuts stay alive in the background.
      for (const [accel, info] of state.registeredShortcuts.entries()) {
        if (info.webContents.id === contentsId) {
          globalShortcut.unregister(accel)
          state.registeredShortcuts.delete(accel)
        }
      }

      state.windowOrigins.delete(contentsId)
      state.liveVersions.delete(contentsId)
      state.pendingCaptureStreams.delete(contentsId)
      state.systemSubscribers.delete(contentsId)

      for (const [notifId, item] of state.activeNotifications.entries()) {
        if (item.webContentsId === contentsId) state.activeNotifications.delete(notifId)
      }

      state.appWindows.delete(origin)

      // When the app's window closes on macOS, quit its AppShimHost so no empty Dock icon remains.
      if (closing?.appShim && closing.appShim.isConnected()) {
        closing.appShim.quit()
      }

      deps.refreshHostTrayMenu()
    })

    let shown = false

    const showNow = () => {
      if (shown) return

      shown = true

      if (!win.isDestroyed()) {
        layoutContentView()
        win.show()
        win.focus()

        if (titlebarMode === "matched" && !appWc.isDestroyed()) {
          appWc.focus()
        }
      }

      deps.closePendingSheet(origin)

      const activeTiming = state.activeInstallTimings.get(origin)

      if (activeTiming) {
        state.activeInstallTimings.delete(origin)
        activeTiming.mark("app_window_shown")
        activeTiming.report("app_shown")
      }
    }

    if (titlebarMode !== "matched") {
      win.once("ready-to-show", showNow)
    }

    try {
      await appWc.loadURL(`${origin}${safePath}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      state.log("app.window.load_failed", { app: origin, message: msg })

      const retryHtml = `<!doctype html><meta charset="utf-8"><title>${meta.name || meta.slug} offline</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111110;color:#f3f2ee;font:14px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;padding:24px}main{max-width:360px;background:#1a1918;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:20px}h1{margin:0 0 6px;font-size:16px}p{margin:0 0 14px;color:#a19e96;font-size:13px;word-break:break-word}a{display:inline-block;padding:8px 14px;border-radius:8px;background:#f3f2ee;color:#111110;text-decoration:none;font-weight:600}</style>
<main><h1>Couldn't reach ${(meta.name || meta.slug).replaceAll("<", "&lt;")}</h1><p>${msg.replaceAll("<", "&lt;")}</p><a href="${origin}${safePath}">Retry</a></main>`

      await appWc
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(retryHtml)}`)
        .catch(() => {})
    }

    showNow()

    if (meta.desktop?.menuBar?.path) {
      void deps.ensureMenuBarApp(meta, iconPng).catch(() => {})
    }

    deps.refreshHostTrayMenu()

    return win
  }

  /**
   * Open an installed app inside the single host (bound to `appShim` on macOS). Checks live metadata and re-prompts if
   * the app's deployed version changed since it was last approved.
   * @param {string} originUrl
   * @param {{ appShim?: import("electron").AppShimHost | null; appPath?: string }} [options]
   * @returns {Promise<BrowserWindow | null>}
   */
  async function openAppInHost(originUrl, { appShim = null, appPath = "/" } = {}) {
    const origin = new URL(originUrl).origin
    const safePath = normalizeAppPath(appPath) || "/"
    const existing = state.appWindows.get(origin)

    if (existing && !existing.win.isDestroyed()) {
      existing.win.show()
      existing.win.focus()

      if (!existing.webContents.isDestroyed()) {
        existing.webContents.focus()

        if (safePath !== "/") {
          void existing.webContents.loadURL(`${origin}${safePath}`).catch(() => {})
        }
      }

      return existing.win
    }

    const saved = state.store.getApp(origin)

    /** @type {import("./types.d.ts").AppMeta | null} */
    let meta = saved

    /** @type {Buffer | null} */
    let iconPng = null

    const fresh = state.justInstalledMeta.get(origin)
    state.justInstalledMeta.delete(origin)

    if (fresh && Date.now() - fresh.at < PREFETCH_TTL_MS) {
      meta = fresh.meta
      iconPng = fresh.iconPng
    } else {
      try {
        const fetched = await deps.fetchDesktopMetadata(origin)
        meta = fetched.meta
        iconPng = fetched.iconPng
      } catch {
        if (!meta) {
          meta = {
            slug: "app",
            name: "OpenBelt App",
            workspace: "workspace",
            origin,
            version: null,
            desktop: null,
          }
        }

        const iconFile =
          saved?.iconPath || path.join(state.configDir, "icons", `${shimKey(meta)}.png`)

        if (fs.existsSync(iconFile)) {
          iconPng = fs.readFileSync(iconFile)
        }
      }
    }

    const grant = state.store.getGrant(origin)

    const needsPrompt =
      Boolean(meta.desktop) &&
      (!grant || (meta.version && grant.version && grant.version !== meta.version))

    if (needsPrompt) {
      const decision = await deps.showPermissionSheet({
        meta,
        iconPng,
        reason: grant ? "version_changed" : "install",
        previousVersion: grant?.version || null,
        previousGrant: grant || null,
      })

      if (decision === "cancel") {
        if (appShim && appShim.isConnected()) appShim.quit()

        return null
      }

      const { caps, shortcuts } =
        decision === "allow" ? capabilitiesFromDesktop(meta.desktop) : { caps: [], shortcuts: [] }

      state.store.saveGrant(origin, {
        version: meta.version,
        caps,
        shortcuts,
        mode: decision === "allow" ? "granted" : "sandbox",
      })
    }

    return openInstalledAppWindow(meta, iconPng, { appShim, appPath: safePath })
  }

  /**
   * @param {string} shimPath
   * @param {string | null} [execName]
   */
  function spawnMacAppShim(shimPath, execName = null) {
    const childEnv = { ...process.env }
    delete childEnv.ELECTRON_RUN_AS_NODE

    const resolvedExec = execName || path.basename(shimPath, ".app")
    const directBin = path.join(shimPath, "Contents", "MacOS", resolvedExec)
    const useDirect = fs.existsSync(directBin)

    const spawnViaOpen = () => {
      const fallback = spawn("open", ["-n", shimPath], {
        detached: true,
        stdio: "ignore",
        env: childEnv,
      })

      fallback.on("error", (err) =>
        state.log("shim.launch_failed", { shimPath, ...errorFields(err) }),
      )
      fallback.on("exit", (code) => {
        if (code !== 0) state.log("shim.launch_failed", { shimPath, exitCode: code })
      })
      fallback.unref()
      state.log("shim.launch", { shimPath, direct: false, pid: fallback.pid })
    }

    if (!useDirect) {
      spawnViaOpen()

      return
    }

    // Spawning Contents/MacOS/<appName> directly skips the `open -n` LaunchServices hop (~100 ms faster) while macOS
    // still registers the bundle as a Foreground app with its own Dock icon, Cmd+Tab identity, and menu bar.
    const child = spawn(directBin, [], {
      detached: true,
      stdio: "ignore",
      env: childEnv,
    })

    child.on("error", (err) => {
      state.log("shim.launch_fallback", { shimPath, directBin, ...errorFields(err) })
      spawnViaOpen()
    })
    child.unref()
    state.log("shim.launch", { shimPath, direct: true, pid: child.pid })
  }

  /**
   * Launch or focus an installed app.
   * - macOS: reuses a connected AppShimHost, or opens its lightweight app_shim_loader `.app` bundle so macOS gives it its
   *   own Dock icon, Cmd+Tab identity, and menu bar while rendering inside this single host.
   * - Linux: opens/focuses its window directly inside this single host.
   * @param {string} originUrl
   * @param {{ path?: string }} [options]
   * @returns {Promise<BrowserWindow | null>}
   */
  async function launchInstalledApp(originUrl, { path: appPath = "/" } = {}) {
    const origin = new URL(originUrl).origin
    const safePath = normalizeAppPath(appPath) || "/"
    const existing = state.appWindows.get(origin)

    if (existing && !existing.win.isDestroyed()) {
      existing.win.show()
      existing.win.focus()

      if (!existing.webContents.isDestroyed()) {
        existing.webContents.focus()

        if (safePath !== "/") {
          void existing.webContents.loadURL(`${origin}${safePath}`).catch(() => {})
        }
      }

      return existing.win
    }

    if (process.platform === "darwin" && state.appShimServerActive) {
      const connected = state.connectedShims.get(origin)

      if (connected && connected.isConnected()) {
        return openAppInHost(origin, { appShim: connected, appPath: safePath })
      }

      const rec = state.store.getApp(origin)

      if (rec?.shimPath && fs.existsSync(rec.shimPath)) {
        if (safePath !== "/") state.pendingOpenPaths.set(origin, safePath)
        spawnMacAppShim(rec.shimPath, rec.execName ?? null)

        return null
      }
    }

    return openAppInHost(origin, { appPath: safePath })
  }

  function wireAppShimServer() {
    if (process.platform !== "darwin" || typeof app.startAppShimServer !== "function") return

    const serverName = appShimServerName(state.configDir)

    app.on("app-shim-connected", (_event, shim) => {
      const rec = state.store
        .listApps()
        .find(
          (a) =>
            a.bundleId === shim.bundleId &&
            (!a.shimPath || realPath(a.shimPath) === realPath(shim.bundlePath)),
        )

      if (!rec || !rec.cdhash) {
        state.log("appshim.rejected", {
          reason: "unknown_or_unsigned",
          bundleId: shim.bundleId,
          bundlePath: shim.bundlePath,
          pid: shim.pid,
        })
        shim.quit()

        return
      }

      let trusted = false

      try {
        trusted = shim.satisfiesCodeRequirement(`cdhash H"${rec.cdhash}"`)
      } catch (err) {
        state.log("appshim.rejected", {
          reason: "requirement_error",
          bundleId: shim.bundleId,
          ...errorFields(err),
        })
        shim.quit()

        return
      }

      if (!trusted) {
        state.log("appshim.rejected", {
          reason: "cdhash_mismatch",
          app: rec.origin,
          bundleId: shim.bundleId,
          pid: shim.pid,
        })
        shim.quit()

        return
      }

      const previous = state.connectedShims.get(rec.origin)

      if (previous && previous !== shim && previous.isConnected()) {
        // Already running in another shim instance: focus its existing window and quit the duplicate.
        const existing = state.appWindows.get(rec.origin)

        if (existing && !existing.win.isDestroyed()) {
          existing.win.show()
          existing.win.focus()
        }

        shim.quit()

        return
      }

      state.connectedShims.set(rec.origin, shim)
      state.activeInstallTimings.get(rec.origin)?.mark("shim_connected")
      state.log("appshim.connected", { app: rec.origin, bundleId: shim.bundleId, pid: shim.pid })

      // Register with LaunchServices after the shim has connected so lsregister never contends with launch.
      if (rec.shimPath) {
        const shimPath = rec.shimPath
        setTimeout(() => registerMacShim(shimPath), 50)
      }

      try {
        shim.setApplicationMenu(deps.buildShimMenu(rec.name || rec.slug, rec.origin))
      } catch {}

      shim.on("activate", () => {
        void openAppInHost(rec.origin, { appShim: shim }).catch(() => {})
      })

      shim.on("disconnected", () => {
        if (state.connectedShims.get(rec.origin) === shim) {
          state.connectedShims.delete(rec.origin)
        }

        state.log("appshim.disconnected", { app: rec.origin, pid: shim.pid })
      })

      const openPath = state.pendingOpenPaths.get(rec.origin) || "/"
      state.pendingOpenPaths.delete(rec.origin)
      void openAppInHost(rec.origin, { appShim: shim, appPath: openPath }).catch((err) => {
        state.log("appshim.open_failed", { app: rec.origin, ...errorFields(err) })

        if (shim.isConnected()) shim.quit()
      })
    })

    app.on("app-shim-version-mismatch", (_event, bundlePath) => {
      state.log("appshim.version_mismatch", { bundlePath })
    })

    try {
      app.startAppShimServer({ name: serverName })
      state.appShimServerActive = serverName
      state.log("appshim.server_started", { name: serverName })
    } catch (err) {
      state.log("appshim.server_failed", { name: serverName, ...errorFields(err) })
    }
  }

  const { runInstallFlow, removeInstalledApp } = createShimInstaller(state, {
    syncForOrigin: deps.syncForOrigin,
    fetchWithSession: deps.fetchWithSession,
    consumePrefetchedMetadata: deps.consumePrefetchedMetadata,
    closePendingSheet: deps.closePendingSheet,
    openPermissionSheet: deps.openPermissionSheet,
    ensureMenuBarApp: deps.ensureMenuBarApp,
    destroyPopover: deps.destroyPopover,
    refreshHostTrayMenu: deps.refreshHostTrayMenu,
    launchInstalledApp,
  })

  return {
    launchInstalledApp,
    wireAppShimServer,
    runInstallFlow,
    removeInstalledApp,
  }
}

module.exports = { createShimHostManager }
