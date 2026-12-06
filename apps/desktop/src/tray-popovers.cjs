const fs = require("node:fs")

const path = require("node:path")

const {
  app,
  BrowserWindow,
  globalShortcut,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  Tray,
} = require("electron")

const { errorFields } = require("./debug.cjs")

const { shimKey } = require("./shims.cjs")

const { createTrayMenus } = require("./tray-menus.cjs")

const { createTrayPermissions } = require("./tray-permissions.cjs")

const {
  clampPopoverSize,
  computePopoverBounds,
  defaultTrayIcon,
  normalizeAppPath,
} = require("./util.cjs")

/**
 * @param {import("./types.d.ts").PopoverEntry} entry
 */
function placePopover(entry) {
  if (!entry || entry.win.isDestroyed()) return

  const anchor = entry.anchor || { ...screen.getCursorScreenPoint(), width: 0, height: 0 }
  const display = screen.getDisplayMatching(anchor) || screen.getPrimaryDisplay()
  const bounds = computePopoverBounds(anchor, entry.size, display.workArea)

  entry.win.setBounds(bounds)
}

/**
 * @param {import("electron").Rectangle | null} bounds
 * @returns {boolean}
 */
function isTrayBoundsVisible(bounds) {
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return false

  return screen.getAllDisplays().some((d) => {
    const b = d.bounds

    return (
      bounds.x + bounds.width > b.x &&
      bounds.x < b.x + b.width &&
      bounds.y + bounds.height > b.y &&
      bounds.y < b.y + b.height
    )
  })
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   getWorkspaceSession: (origin: string) => import("electron").Session
 *   fetchDesktopMetadata: (origin: string) => Promise<import("./types.d.ts").FetchedDesktopMetadata>
 *   attachNavigationGuard: (win: BrowserWindow, origin: string) => void
 *   getLoginItemEnabled: () => boolean
 *   setLoginItemEnabled: (enabled: boolean) => boolean
 *   openWorkspace: (source?: string, options?: { focusExisting?: boolean }) => Promise<{ ok: boolean; url: string; skipped?: boolean }>
 *   syncForOrigin: (origin: string | null | undefined) => import("./types.d.ts").DeviceSyncHandle | null
 *   showPermissionSheet: (options: {
 *     meta: import("./types.d.ts").AppMeta
 *     iconPng: Buffer | null
 *     reason?: string
 *     previousVersion?: string | null
 *     previousGrant?: import("./types.d.ts").GrantRecord | null
 *   }) => Promise<string>
 *   launchInstalledApp: (origin: string, opts?: { path?: string }) => Promise<BrowserWindow | null>
 *   runInstallFlow: (origin: string, opts?: import("./types.d.ts").RunInstallOptions) => Promise<import("./types.d.ts").InstallFlowResult>
 *   removeInstalledApp: (origin: string) => void
 * }} deps
 */
function createTrayAndPopoverManager(state, deps) {
  /** @type {ReturnType<typeof createTrayMenus>} */
  let menus

  /**
   * @param {string} origin
   * @returns {boolean}
   */
  function hasPendingUpdate(origin) {
    const entry = state.appWindows.get(origin)
    const popEntry = state.appPopovers.get(origin)
    const grant = state.store.getGrant(origin)

    if (!grant?.version) return false

    const liveWin =
      entry && !entry.win.isDestroyed() ? state.liveVersions.get(entry.webContents.id) : null

    const livePop =
      popEntry && !popEntry.win.isDestroyed()
        ? state.liveVersions.get(popEntry.win.webContents.id)
        : null

    const live = liveWin || livePop

    return Boolean(live && live !== grant.version)
  }

  /**
   * @param {string} origin
   * @returns {boolean}
   */
  function destroyPopover(origin) {
    const pop = state.appPopovers.get(origin)

    if (!pop) return false

    state.appPopovers.delete(origin)

    if (pop.win && !pop.win.isDestroyed()) {
      const wcId = pop.win.webContents.id

      for (const [accel, info] of state.registeredShortcuts.entries()) {
        if (info.webContents.id === wcId) {
          globalShortcut.unregister(accel)
          state.registeredShortcuts.delete(accel)
        }
      }

      state.popoverWebContents.delete(wcId)
      state.windowOrigins.delete(wcId)
      state.liveVersions.delete(wcId)
      state.pendingCaptureStreams.delete(wcId)
      state.systemSubscribers.delete(wcId)

      for (const [notifId, item] of state.activeNotifications.entries()) {
        if (item.webContentsId === wcId) state.activeNotifications.delete(notifId)
      }

      pop.win.destroy()
    }

    if (pop.tray && !pop.tray.isDestroyed()) {
      pop.tray.destroy()
    }

    state.log("popover.destroyed", { app: origin })

    return true
  }

  /**
   * @param {string} origin
   * @param {boolean} enabled
   * @returns {boolean}
   */
  function setAppStartAtLogin(origin, enabled) {
    const rec = state.store.getApp(origin)

    if (!rec) return false

    state.store.saveApp(origin, { ...rec, startAtLoginEnabled: enabled })
    state.log("app.start_at_login", { app: origin, enabled })
    menus.refreshHostTrayMenu()

    return true
  }

  /**
   * @param {string} origin
   * @param {boolean | null} [forceShow]
   * @returns {boolean}
   */
  function togglePopover(origin, forceShow = null) {
    const entry = state.appPopovers.get(origin)

    if (!entry || entry.win.isDestroyed()) return false

    const currentlyVisible = entry.win.isVisible()

    const shouldHide =
      forceShow === false ||
      (forceShow === null && (currentlyVisible || Date.now() - (entry.hiddenAt || 0) < 250))

    if (shouldHide) {
      entry.win.hide()
      state.log("popover.hide", { app: origin })

      return true
    }

    /** @type {import("electron").Rectangle | null} */
    let reported = null

    try {
      reported = entry.tray && !entry.tray.isDestroyed() ? entry.tray.getBounds() : null
    } catch {}

    if (isTrayBoundsVisible(reported)) {
      entry.anchor = reported
    } else {
      const display =
        screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay()

      const wa = display.workArea

      entry.anchor = { x: wa.x + wa.width - 24, y: wa.y, width: 0, height: 0 }
    }

    placePopover(entry)

    if (process.platform === "darwin") app.focus({ steal: true })

    entry.shownAt = Date.now()
    entry.win.show()
    entry.win.focus()
    entry.win.webContents.focus()
    state.log("popover.show", { app: origin, bounds: entry.win.getBounds() })

    return true
  }

  /**
   * @param {string} origin
   * @returns {boolean}
   */
  function quitBackgroundApp(origin) {
    const entry = state.appWindows.get(origin)
    const shim = state.connectedShims.get(origin) ?? entry?.appShim ?? null

    if (entry?.win && !entry.win.isDestroyed()) entry.win.close()

    destroyPopover(origin)

    for (const [accel, info] of state.registeredShortcuts.entries()) {
      if (info.origin === origin) {
        globalShortcut.unregister(accel)
        state.registeredShortcuts.delete(accel)
      }
    }

    if (shim && shim.isConnected()) shim.quit()

    state.log("app.background_quit", { app: origin })
    menus.refreshHostTrayMenu()

    return true
  }

  /**
   * @param {import("./types.d.ts").AppMeta} meta
   * @param {Buffer | null} iconPng
   * @returns {Promise<import("./types.d.ts").PopoverEntry | null>}
   */
  async function ensureMenuBarApp(meta, iconPng) {
    const origin = new URL(meta.origin).origin
    const mb = meta?.desktop?.menuBar

    if (!mb || typeof mb !== "object" || typeof mb.path !== "string") return null

    const grant = state.store.getGrant(origin)

    if (
      !grant ||
      (meta.version && grant.version && grant.version !== meta.version) ||
      !Array.isArray(grant.caps) ||
      !grant.caps.includes("desktop.menubar")
    ) {
      return null
    }

    const menuPath = normalizeAppPath(mb.path) || "/"

    /** @type {{ width?: number; height?: number }} */
    const rawSize = {}

    if (mb.width !== undefined) rawSize.width = mb.width

    if (mb.height !== undefined) rawSize.height = mb.height

    const size = clampPopoverSize(rawSize)
    const existing = state.appPopovers.get(origin)

    if (existing && !existing.win.isDestroyed() && existing.tray && !existing.tray.isDestroyed()) {
      existing.meta = meta

      if (iconPng) existing.iconPng = iconPng

      if (existing.path !== menuPath) {
        existing.path = menuPath
        void existing.win.loadURL(`${origin}${menuPath}`).catch(() => {})
      }

      existing.size = size
      existing.win.setSize(size.width, size.height)

      return existing
    }

    destroyPopover(origin)

    const ses = deps.getWorkspaceSession(origin)

    const icon =
      iconPng && iconPng.length > 0
        ? nativeImage.createFromBuffer(iconPng).resize({ width: 18, height: 18 })
        : defaultTrayIcon(state.desktopRoot)

    const tray = new Tray(icon)
    const tooltip = (mb.tooltip || meta.name || meta.slug || "OpenBelt App").slice(0, 120)
    tray.setToolTip(tooltip)

    const win = new BrowserWindow({
      width: size.width,
      height: size.height,
      minWidth: 200,
      minHeight: 140,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: true,
      roundedCorners: true,
      show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#181714" : "#ffffff",
      title: `${meta.name || meta.slug} (menu bar)`,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        session: ses,
      },
    })

    if (process.platform === "darwin") {
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      })
    }

    const wcId = win.webContents.id
    state.windowOrigins.set(wcId, origin)
    state.popoverWebContents.add(wcId)
    deps.attachNavigationGuard(win, origin)

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith("http://") || url.startsWith("https://")) {
        shell.openExternal(url).catch(() => {})
      }

      return { action: "deny" }
    })

    /** @type {import("./types.d.ts").PopoverEntry} */
    const entry = {
      tray,
      win,
      meta,
      iconPng,
      path: menuPath,
      size,
      shownAt: 0,
      hiddenAt: 0,
      anchor: null,
      title: "",
      tooltip,
    }

    state.appPopovers.set(origin, entry)

    win.on("blur", () => {
      if (state.appPopovers.get(origin) !== entry || win.isDestroyed()) return

      if (Date.now() - (entry.shownAt || 0) < 180) return
      entry.hiddenAt = Date.now()
      win.hide()
      state.log("popover.blur_hide", { app: origin })
    })

    win.on("closed", () => {
      state.popoverWebContents.delete(wcId)
      state.windowOrigins.delete(wcId)
      state.liveVersions.delete(wcId)
      state.pendingCaptureStreams.delete(wcId)

      for (const [accel, info] of state.registeredShortcuts.entries()) {
        if (info.webContents.id === wcId) {
          globalShortcut.unregister(accel)
          state.registeredShortcuts.delete(accel)
        }
      }

      if (state.appPopovers.get(origin) === entry) {
        state.appPopovers.delete(origin)

        if (entry.tray && !entry.tray.isDestroyed()) entry.tray.destroy()
        menus.refreshHostTrayMenu()
      }
    })

    tray.on("click", () => {
      togglePopover(origin)
    })

    tray.on("right-click", () => {
      if (!tray.isDestroyed()) tray.popUpContextMenu(menus.buildAppTrayMenu(origin))
    })

    state.log("popover.created", { app: origin, path: menuPath, size })
    menus.refreshHostTrayMenu()

    try {
      await win.loadURL(`${origin}${menuPath}`)
    } catch (err) {
      state.log("popover.load_failed", { app: origin, path: menuPath, ...errorFields(err) })
    }

    return entry
  }

  async function restoreStartAtLoginApps() {
    const apps = state.store.listApps()

    for (const rec of apps) {
      const grant = state.store.getGrant(rec.origin)

      const hasMenuBar =
        Boolean(rec.desktop?.menuBar?.path) &&
        Boolean(grant) &&
        Array.isArray(grant?.caps) &&
        grant.caps.includes("desktop.menubar")

      if (!hasMenuBar || !grant) continue

      const wantsRestore =
        rec.startAtLoginEnabled === true ||
        (rec.startAtLoginEnabled !== false &&
          Boolean(rec.desktop?.startAtLogin) &&
          Array.isArray(grant.caps) &&
          grant.caps.includes("desktop.startAtLogin"))

      if (!wantsRestore) continue

      /** @type {import("./types.d.ts").AppMeta} */
      let meta = rec

      /** @type {Buffer | null} */
      let iconPng = null

      try {
        const fetched = await deps.fetchDesktopMetadata(rec.origin)
        meta = fetched.meta
        iconPng = fetched.iconPng
      } catch {
        const iconFile = rec.iconPath || path.join(state.configDir, "icons", `${shimKey(rec)}.png`)

        if (fs.existsSync(iconFile)) {
          try {
            iconPng = fs.readFileSync(iconFile)
          } catch {}
        }
      }

      if (meta.version && grant.version && meta.version !== grant.version) {
        state.log("popover.restore_skipped_version_changed", {
          app: rec.origin,
          granted: grant.version,
          live: meta.version,
        })
        continue
      }

      await ensureMenuBarApp(meta, iconPng)
    }
  }

  const permissions = createTrayPermissions(state, {
    fetchDesktopMetadata: deps.fetchDesktopMetadata,
    showPermissionSheet: deps.showPermissionSheet,
    destroyPopover,
    ensureMenuBarApp,
    refreshHostTrayMenu: () => menus.refreshHostTrayMenu(),
  })

  menus = createTrayMenus(state, {
    getLoginItemEnabled: deps.getLoginItemEnabled,
    setLoginItemEnabled: deps.setLoginItemEnabled,
    openWorkspace: deps.openWorkspace,
    syncForOrigin: deps.syncForOrigin,
    launchInstalledApp: deps.launchInstalledApp,
    runInstallFlow: deps.runInstallFlow,
    removeInstalledApp: deps.removeInstalledApp,
    hasPendingUpdate,
    togglePopover,
    setAppStartAtLogin,
    quitBackgroundApp,
    toggleAppCapability: permissions.toggleAppCapability,
    setAppSandbox: permissions.setAppSandbox,
    reviewAppPermissions: permissions.reviewAppPermissions,
  })

  return {
    hasPendingUpdate,
    destroyPopover,
    placePopover,
    togglePopover,
    ensureMenuBarApp,
    quitBackgroundApp,
    restoreStartAtLoginApps,
    toggleAppCapability: permissions.toggleAppCapability,
    reviewAppPermissions: permissions.reviewAppPermissions,
    refreshAppTrayMenu: menus.refreshAppTrayMenu,
    buildShimMenu: menus.buildShimMenu,
    buildHostApplicationMenu: menus.buildHostApplicationMenu,
    refreshHostTrayMenu: menus.refreshHostTrayMenu,
  }
}

module.exports = { createTrayAndPopoverManager }
