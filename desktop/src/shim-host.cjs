const { spawn, spawnSync } = require("node:child_process")

const fs = require("node:fs")

const path = require("node:path")

const { app, BrowserWindow, globalShortcut, nativeImage, screen, shell } = require("electron")

const { errorFields, installTiming, realPath } = require("./debug.cjs")

const { capabilitiesFromDesktop } = require("./grants.cjs")

const { PREFETCH_TTL_MS } = require("./session.cjs")

const {
  appShimServerName,
  installShim,
  LSREGISTER,
  registerMacShim,
  shimKey,
  stageMacShim,
} = require("./shims.cjs")

const {
  clampBoundsToDisplays,
  computeTargetBounds,
  defaultTrayIcon,
  displayOf,
  normalizeAppPath,
  parseClickAt,
  safeOrigin,
} = require("./util.cjs")

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   syncForOrigin: (origin: string | null | undefined) => import("./types.d.ts").DeviceSyncHandle | null
 *   getWorkspaceSession: (origin: string) => import("electron").Session
 *   fetchWithSession: (url: string, origin: string, extraHeaders?: Record<string, string>) => Promise<Response>
 *   fetchDesktopMetadata: (origin: string) => Promise<import("./types.d.ts").FetchedDesktopMetadata>
 *   consumePrefetchedMetadata: (origin: string) => Promise<import("./types.d.ts").FetchedDesktopMetadata>
 *   attachNavigationGuard: (win: BrowserWindow, origin: string) => void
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

      if (safePath !== "/") {
        void existing.win.loadURL(`${origin}${safePath}`).catch(() => {})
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

    /** @type {import("electron").BrowserWindowConstructorOptions} */
    const winOptions = {
      x: target.x,
      y: target.y,
      width: target.width,
      height: target.height,
      title: meta.name || meta.slug,
      icon: winIcon,
      transparent: canFloat,
      frame: !canFloat,
      resizable: !canFloat,
      alwaysOnTop: canFloat,
      hasShadow: !canFloat,
      show: false,
      backgroundColor: canFloat ? "#00000000" : "#111110",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        session: ses,
      },
    }

    if (activeShim) winOptions.appShim = activeShim

    const win = new BrowserWindow(winOptions)

    if (canFloat && process.platform === "darwin") {
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      })
    }

    const contentsId = win.webContents.id
    state.windowOrigins.set(contentsId, origin)
    state.appWindows.set(origin, { win, meta, iconPng, tray: null, appShim: activeShim })
    state.log("app.window.open", {
      app: origin,
      id: win.id,
      floating: canFloat,
      shimPid: activeShim?.pid ?? null,
      bounds: win.getBounds(),
      display: displayOf(win.getBounds()),
    })

    // Keep external links opening in the person's system browser.
    deps.attachNavigationGuard(win, origin)
    // Each page starts clickable: after an update, its desktop calls wait for re-approval, so it
    // couldn't turn off click-through that the page before it left on.
    win.webContents.on("did-navigate", () => {
      if (!win.isDestroyed()) win.setIgnoreMouseEvents(false)
    })
    win.webContents.setWindowOpenHandler(({ url }) => {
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
      const entry = state.appWindows.get(origin)

      if (entry?.tray && !entry.tray.isDestroyed()) entry.tray.destroy()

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
      state.appWindows.delete(origin)

      // When the app's window closes on macOS, quit its AppShimHost so no empty Dock icon remains.
      if (entry?.appShim && entry.appShim.isConnected()) {
        entry.appShim.quit()
      }

      deps.refreshHostTrayMenu()
    })

    let shown = false

    const showNow = () => {
      if (shown) return

      shown = true

      if (!win.isDestroyed()) {
        win.show()
        win.focus()
      }

      deps.closePendingSheet(origin)

      const activeTiming = state.activeInstallTimings.get(origin)

      if (activeTiming) {
        state.activeInstallTimings.delete(origin)
        activeTiming.mark("app_window_shown")
        activeTiming.report("app_shown")
      }
    }

    win.once("ready-to-show", showNow)

    try {
      await win.loadURL(`${origin}${safePath}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      state.log("app.window.load_failed", { app: origin, message: msg })

      const retryHtml = `<!doctype html><meta charset="utf-8"><title>${meta.name || meta.slug} offline</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111110;color:#f3f2ee;font:14px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;padding:24px}main{max-width:360px;background:#1a1918;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:20px}h1{margin:0 0 6px;font-size:16px}p{margin:0 0 14px;color:#a19e96;font-size:13px;word-break:break-word}a{display:inline-block;padding:8px 14px;border-radius:8px;background:#f3f2ee;color:#111110;text-decoration:none;font-weight:600}</style>
<main><h1>Couldn't reach ${(meta.name || meta.slug).replaceAll("<", "&lt;")}</h1><p>${msg.replaceAll("<", "&lt;")}</p><a href="${origin}${safePath}">Retry</a></main>`

      await win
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

      if (safePath !== "/") void existing.win.loadURL(`${origin}${safePath}`).catch(() => {})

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

      if (safePath !== "/") void existing.win.loadURL(`${origin}${safePath}`).catch(() => {})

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

  /**
   * @param {string} originUrl
   * @param {{
   *   launchAfter?: boolean
   *   center?: import("electron").Point | null
   *   onShown?: ((ok: boolean) => void) | null
   *   timing?: import("./types.d.ts").InstallTiming | null
   * }} [options]
   * @returns {Promise<import("./types.d.ts").InstallFlowResult>}
   */
  async function installFlow(
    originUrl,
    { launchAfter = true, center = null, onShown = null, timing = null } = {},
  ) {
    // Serialize permission sheets across concurrent install requests so two prompts never stack on top of each other.
    state.queuedInstalls += 1

    /** @type {{ release: (() => void) | null }} */
    const turnHolder = { release: null }

    const turn = state.sheetQueue.then(
      () =>
        new Promise((resolve) => {
          turnHolder.release = () => resolve(undefined)
        }),
    )

    const waitMyTurn = state.sheetQueue
    state.sheetQueue = turn.catch(() => {})

    await waitMyTurn
    timing?.mark("turn")

    /** @type {{ current: ReturnType<typeof stageMacShim> | null }} */
    const stagedRef = { current: null }

    /** @type {ReturnType<typeof setTimeout> | null} */
    let stageTimer = null
    let committed = false

    try {
      const normalizedOrigin = new URL(originUrl).origin
      const existingGrant = state.store.getGrant(normalizedOrigin)

      /** @type {import("./types.d.ts").FetchedDesktopMetadata} */
      let fetched

      try {
        fetched = await deps.consumePrefetchedMetadata(originUrl)
      } catch (err) {
        onShown?.(false)
        throw err
      }

      const { meta, iconPng } = fetched
      timing?.mark("metadata")

      if (state.cancelledPendingInstalls.delete(normalizedOrigin)) {
        onShown?.(false)

        return { ok: false, cancelled: true }
      }

      const needsReapproval = Boolean(existingGrant && existingGrant.version !== meta.version)

      // On macOS, build and ad-hoc sign the .app bundle in a hidden staging dir while the person reads the sheet
      // (30 ms delay so the sheet paints first). Cancelled installs discard the staging dir with zero side effects.
      if (process.platform === "darwin") {
        stageTimer = setTimeout(() => {
          try {
            stagedRef.current = stageMacShim({
              meta,
              iconPng,
              configDir: state.configDir,
              desktopRoot: state.desktopRoot,
              execPath: process.execPath,
              isPackaged: app.isPackaged,
            })
          } catch {}
        }, 30)
      }

      const decision = await deps.openPermissionSheet({
        meta,
        iconPng,
        reason: needsReapproval ? "version_changed" : "install",
        previousVersion: existingGrant?.version || null,
        previousGrant: existingGrant || null,
        center,
        timing,
        onShown,
        holdUntilWindow: launchAfter,
      })

      if (stageTimer) {
        clearTimeout(stageTimer)
        stageTimer = null
      }

      timing?.mark("decision", decision)

      if (decision === "cancel") {
        stagedRef.current?.discard()
        stagedRef.current = null
        deps.closePendingSheet(meta.origin)

        return { ok: false, cancelled: true }
      }

      const { caps, shortcuts } =
        decision === "allow" ? capabilitiesFromDesktop(meta.desktop) : { caps: [], shortcuts: [] }

      const grant = state.store.saveGrant(meta.origin, {
        version: meta.version,
        caps,
        shortcuts,
        mode: decision === "allow" ? "granted" : "sandbox",
      })

      const shim = stagedRef.current
        ? stagedRef.current.commit({
            meta,
            iconPng,
            configDir: state.configDir,
            registerNow: !launchAfter,
          })
        : installShim({
            meta,
            iconPng,
            configDir: state.configDir,
            desktopRoot: state.desktopRoot,
            execPath: process.execPath,
            isPackaged: app.isPackaged,
            registerNow: !launchAfter,
          })

      committed = true
      timing?.mark("shim_built", stagedRef.current ? "prestaged" : "cold")

      const prevRec = state.store.getApp(meta.origin)

      const startAtLoginEnabled =
        decision === "allow" && meta.desktop?.startAtLogin === true
          ? (prevRec?.startAtLoginEnabled ?? true)
          : false

      state.store.saveApp(meta.origin, {
        slug: meta.slug,
        name: meta.name ?? meta.slug,
        workspace: meta.workspace ?? "workspace",
        version: meta.version ?? null,
        desktop: meta.desktop ?? null,
        description: meta.description ?? null,
        color: meta.color ?? null,
        shimPath: shim.shimPath,
        execName: shim.execName ?? null,
        iconPath: shim.iconPath ?? null,
        bundleId: shim.bundleId ?? null,
        serverName: shim.serverName ?? null,
        cdhash: shim.cdhash ?? null,
        uniqueBytes: shim.uniqueBytes,
        hostApp: shim.hostApp ?? null,
        startAtLoginEnabled,
      })
      state.log("install.shim", {
        app: meta.origin,
        shimPath: shim.shimPath,
        signed: shim.signed,
        cdhash: shim.cdhash ?? null,
        uniqueBytes: shim.uniqueBytes,
      })

      if (decision === "allow" && meta.desktop?.menuBar?.path) {
        await deps.ensureMenuBarApp(meta, iconPng)
      }

      deps.refreshHostTrayMenu()

      if (launchAfter) {
        state.justInstalledMeta.set(meta.origin, { at: Date.now(), meta, iconPng })
        await launchInstalledApp(meta.origin)

        // On macOS, warm the app's URL in Electron's session while the AppShimHost connects (~430 ms).
        if (process.platform === "darwin" && state.appShimServerActive) {
          void deps
            .fetchWithSession(`${meta.origin}/`, meta.origin)
            .then((r) => r.arrayBuffer())
            .catch(() => {})
        }

        state.log("install.launched", {
          app: meta.origin,
          mode: state.appShimServerActive ? "appshim" : "single-host",
        })
      }

      return { ok: true, decision, grant, shim, meta }
    } catch (err) {
      deps.closePendingSheet(safeOrigin(originUrl))
      throw err
    } finally {
      if (stageTimer) clearTimeout(stageTimer)

      if (stagedRef.current && !committed) {
        try {
          stagedRef.current.discard()
        } catch {}
      }

      state.queuedInstalls = Math.max(0, state.queuedInstalls - 1)
      turnHolder.release?.()
    }
  }

  /**
   * @param {string} requestedUrl
   * @param {import("./types.d.ts").RunInstallOptions} [options]
   * @returns {Promise<import("./types.d.ts").InstallFlowResult>}
   */
  async function runInstallFlow(requestedUrl, options = {}) {
    // One app, one install: the same app opened at another address of the synced workspace is installed under the
    // address the sync uses, and a click while the sync is already installing it doesn't start a second one.
    const requested = safeOrigin(requestedUrl)
    const sync = deps.syncForOrigin(requested)
    const origin = requested && sync ? sync.canonical(requested) : requested
    const originUrl = origin ?? requestedUrl
    state.log("install.start", {
      app: origin,
      requested: requested === origin ? undefined : requested,
      fromSync: Boolean(options.fromSync),
    })

    if (!options.fromSync && origin && sync?.installing(origin)) {
      state.log("install.cancelled", { app: origin, decision: "already-installing" })

      return { ok: false, decision: "already-installing" }
    }

    const finishClaim = !options.fromSync && origin ? sync?.claimLocalInstall(origin) : null
    const clickAt = parseClickAt(options.clickAt ?? options.fx?.clickAt)
    const timing = installTiming(state.log, origin, clickAt)

    if (origin) state.activeInstallTimings.set(origin, timing)

    /** @type {{ resolve: ((val: { ok: boolean; decision: string }) => void) | null }} */
    const waiter = { resolve: null }

    /** @type {Promise<{ ok: boolean; decision: string }>} */
    const waitPromise = new Promise((resolve) => {
      waiter.resolve = resolve
    })

    if (origin) state.activeInstallPromises.set(origin, waitPromise)

    try {
      /** @type {Parameters<typeof installFlow>[1]} */
      const flowOpts = { timing }

      if (options.launchAfter !== undefined) flowOpts.launchAfter = options.launchAfter

      if (options.center !== undefined) flowOpts.center = options.center

      if (options.onShown !== undefined) flowOpts.onShown = options.onShown

      const result = await installFlow(originUrl, flowOpts)
      timing.mark("finished", result.decision ?? (result.ok ? "allow" : "cancel"))
      timing.report("done")

      if (
        origin &&
        state.activeInstallTimings.get(origin) === timing &&
        (!result.ok || options.launchAfter === false)
      ) {
        state.activeInstallTimings.delete(origin)
      }

      await finishClaim?.(result.ok || Boolean(origin && state.store.getApp(origin)))
      state.log(result.ok ? "install.done" : "install.cancelled", {
        app: origin,
        decision: result.decision ?? "cancel",
      })
      waiter.resolve?.({ ok: result.ok, decision: result.decision ?? "cancel" })

      return result
    } catch (err) {
      if (origin && state.activeInstallTimings.get(origin) === timing) {
        state.activeInstallTimings.delete(origin)
      }

      await finishClaim?.(Boolean(origin && state.store.getApp(origin)))
      state.log("install.failed", { app: origin, ...errorFields(err) })
      waiter.resolve?.({ ok: false, decision: "error" })
      throw err
    } finally {
      if (origin) state.cancelledPendingInstalls.delete(origin)

      if (origin && state.activeInstallPromises.get(origin) === waitPromise) {
        state.activeInstallPromises.delete(origin)
      }
    }
  }

  /**
   * Uninstall: close its window, quit its macOS AppShimHost (if connected), free shortcuts, unregister and delete its shim and grant.
   * @param {string} origin
   */
  function removeInstalledApp(origin) {
    const rec = state.store.getApp(origin)
    const entry = state.appWindows.get(origin)
    const shim = state.connectedShims.get(origin) ?? entry?.appShim ?? null

    const started = Date.now()
    let shimQuitPid = null

    if (entry?.win && !entry.win.isDestroyed()) entry.win.close()

    deps.destroyPopover(origin)

    for (const [accel, info] of state.registeredShortcuts.entries()) {
      if (info.origin === origin) {
        globalShortcut.unregister(accel)
        state.registeredShortcuts.delete(accel)
      }
    }

    if (shim && shim.isConnected()) {
      shimQuitPid = shim.pid
      shim.quit()
    }

    /** @type {string | number | null} */
    let lsregister = null

    if (rec?.shimPath && fs.existsSync(rec.shimPath)) {
      if (process.platform === "darwin") {
        const origPath = realPath(rec.shimPath)
        const trashDir = path.join(state.configDir, ".removing")

        const trashPath = path.join(
          trashDir,
          `${Date.now()}-${Math.random().toString(16).slice(2, 8)}-${path.basename(rec.shimPath)}`,
        )

        try {
          fs.mkdirSync(trashDir, { recursive: true })
          fs.renameSync(rec.shimPath, trashPath)

          const bg = spawn(
            "/bin/sh",
            [
              "-c",
              '"$1" -u "$2" >/dev/null 2>&1; "$1" -u "$3" >/dev/null 2>&1; rm -rf "$3"',
              "_",
              LSREGISTER,
              origPath,
              trashPath,
            ],
            { detached: true, stdio: "ignore" },
          )

          bg.unref()
          lsregister = "async"
        } catch {
          lsregister = spawnSync(LSREGISTER, ["-u", origPath], { timeout: 30_000 }).status
          fs.rmSync(rec.shimPath, { recursive: true, force: true })
        }
      } else {
        fs.rmSync(rec.shimPath, { recursive: true, force: true })
      }
    }

    if (rec?.iconPath) fs.rmSync(rec.iconPath, { force: true })

    state.log("app.remove", {
      app: origin,
      shimQuitPid,
      waitedMs: Date.now() - started,
      lsregister,
    })

    deps.closePendingSheet(origin)
    state.prefetchCache.delete(origin)
    state.justInstalledMeta.delete(origin)
    state.activeInstallTimings.delete(origin)
    state.store.revokeGrant(origin)
    state.store.removeApp(origin)
    state.store.removeWindowBounds(origin)
    deps.refreshHostTrayMenu()
  }

  return {
    launchInstalledApp,
    wireAppShimServer,
    runInstallFlow,
    removeInstalledApp,
  }
}

module.exports = { createShimHostManager }
