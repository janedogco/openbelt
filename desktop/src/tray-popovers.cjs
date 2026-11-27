const fs = require("node:fs")

const path = require("node:path")

const {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  Tray,
} = require("electron")

const { errorFields } = require("./debug.cjs")

const { capabilitiesFromDesktop } = require("./grants.cjs")

const { shimKey } = require("./shims.cjs")

const {
  CAPABILITY_LABELS,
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
 * @returns {import("electron").MenuItemConstructorOptions}
 */
function buildViewSubmenu() {
  return {
    label: "View",
    submenu: [
      { role: "reload" },
      { role: "forceReload" },
      { role: "toggleDevTools" },
      { type: "separator" },
      { role: "resetZoom" },
      { role: "zoomIn" },
      { role: "zoomOut" },
    ],
  }
}

/**
 * @returns {import("electron").MenuInstance}
 */
function buildHostApplicationMenu() {
  /** @type {Array<import("electron").MenuItemConstructorOptions>} */
  const template = [
    ...(process.platform === "darwin"
      ? [
          {
            label: "OpenBelt Desktop",
            submenu: [
              { role: "about" },
              { type: /** @type {"separator"} */ ("separator") },
              { role: "hide" },
              { role: "hideOthers" },
              { type: /** @type {"separator"} */ ("separator") },
              { role: "quit" },
            ],
          },
        ]
      : []),
    { role: "editMenu" },
    buildViewSubmenu(),
    { role: "windowMenu" },
  ]

  return Menu.buildFromTemplate(template)
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   getWorkspaceSession: (origin: string) => import("electron").Session
 *   fetchDesktopMetadata: (origin: string) => Promise<import("./types.d.ts").FetchedDesktopMetadata>
 *   attachNavigationGuard: (win: BrowserWindow, origin: string) => void
 *   getLoginItemEnabled: () => boolean
 *   setLoginItemEnabled: (enabled: boolean) => boolean
 *   openWorkspace: (source?: string) => Promise<{ ok: boolean; url: string; skipped?: boolean }>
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
      entry && !entry.win.isDestroyed() ? state.liveVersions.get(entry.win.webContents.id) : null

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
    refreshHostTrayMenu()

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
    refreshHostTrayMenu()

    return true
  }

  /**
   * @param {string} origin
   * @returns {import("electron").MenuInstance}
   */
  function buildAppTrayMenu(origin) {
    const rec = state.store.getApp(origin)
    const pop = state.appPopovers.get(origin)
    const grant = state.store.getGrant(origin)
    const appName = rec?.name || pop?.meta?.name || rec?.slug || "OpenBelt App"
    const appEntry = state.appWindows.get(origin)
    const hasMain = Boolean(appEntry && !appEntry.win.isDestroyed())

    const hasStartAtLogin = Boolean(
      rec?.desktop?.startAtLogin &&
      Array.isArray(grant?.caps) &&
      grant.caps.includes("desktop.startAtLogin"),
    )

    /** @type {Array<import("electron").MenuItemConstructorOptions>} */
    const template = [
      { label: `${appName} · ${hasMain ? "Running" : "Running in background"}`, enabled: false },
      { type: "separator" },
      ...(hasPendingUpdate(origin)
        ? [
            {
              label: "Approve update…",
              click: () => {
                void reviewAppPermissions(origin, { reloadOnApprove: true }).catch(() => {})
              },
            },
            { type: /** @type {"separator"} */ ("separator") },
          ]
        : []),
      {
        label: `Open ${appName}`,
        click: () => {
          void deps.launchInstalledApp(origin).catch(() => {})
        },
      },
      ...(hasStartAtLogin
        ? [
            {
              label: "Start at login",
              type: /** @type {"checkbox"} */ ("checkbox"),
              checked: rec?.startAtLoginEnabled !== false,
              click: (/** @type {{ checked: boolean }} */ menuItem) => {
                setAppStartAtLogin(origin, menuItem.checked)
              },
            },
          ]
        : []),
      {
        label: "Permissions…",
        click: () => {
          void reviewAppPermissions(origin, { reloadOnApprove: true }).catch(() => {})
        },
      },
      { type: "separator" },
      {
        label: `Quit ${appName}`,
        click: () => {
          quitBackgroundApp(origin)
        },
      },
    ]

    return Menu.buildFromTemplate(template)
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
        refreshHostTrayMenu()
      }
    })

    tray.on("click", () => {
      togglePopover(origin)
    })

    tray.on("right-click", () => {
      if (!tray.isDestroyed()) tray.popUpContextMenu(buildAppTrayMenu(origin))
    })

    state.log("popover.created", { app: origin, path: menuPath, size })
    refreshHostTrayMenu()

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

  /**
   * @param {string} origin
   * @param {string} revokedCap
   */
  function applyCapabilityRevocation(origin, revokedCap) {
    const entry = state.appWindows.get(origin)

    if (revokedCap === "desktop.shortcut") {
      for (const [accel, info] of state.registeredShortcuts.entries()) {
        if (info.origin === origin) {
          globalShortcut.unregister(accel)
          state.registeredShortcuts.delete(accel)
        }
      }
    }

    if (revokedCap === "desktop.tray" && entry?.tray && !entry.tray.isDestroyed()) {
      entry.tray.destroy()
      entry.tray = null
    }

    if (revokedCap === "desktop.menubar") {
      destroyPopover(origin)
    }

    if (revokedCap === "desktop.startAtLogin") {
      const rec = state.store.getApp(origin)

      if (rec) state.store.saveApp(origin, { ...rec, startAtLoginEnabled: false })
    }

    if (revokedCap === "desktop.floating" && entry?.win && !entry.win.isDestroyed()) {
      entry.win.setAlwaysOnTop(false)
      entry.win.setIgnoreMouseEvents(false)
    }
  }

  /**
   * @param {string} origin
   * @param {string} cap
   */
  function toggleAppCapability(origin, cap) {
    const rec = state.store.getApp(origin)
    const grant = state.store.getGrant(origin)

    if (!grant) return { ok: false, error: "NO_GRANT" }

    const declared = capabilitiesFromDesktop(rec?.desktop)
    const has = Array.isArray(grant.caps) && grant.caps.includes(cap)
    const nextCaps = has ? grant.caps.filter((c) => c !== cap) : [...grant.caps, cap]
    const nextShortcuts = nextCaps.includes("desktop.shortcut") ? declared.shortcuts : []

    const updated = state.store.updateGrantCaps(origin, {
      caps: nextCaps,
      shortcuts: nextShortcuts,
      mode: nextCaps.length > 0 ? "granted" : "sandbox",
    })

    if (has) {
      applyCapabilityRevocation(origin, cap)
    } else if (cap === "desktop.menubar" && rec?.desktop?.menuBar?.path) {
      /** @type {Buffer | null} */
      let iconPng = null

      if (rec.iconPath && fs.existsSync(rec.iconPath)) {
        try {
          iconPng = fs.readFileSync(rec.iconPath)
        } catch {}
      }

      void ensureMenuBarApp(rec, iconPng).catch(() => {})
    } else if (cap === "desktop.startAtLogin" && rec?.desktop?.startAtLogin) {
      state.store.saveApp(origin, { ...rec, startAtLoginEnabled: true })
    }

    state.log("permissions.toggled", { app: origin, cap, granted: !has, caps: updated?.caps ?? [] })
    refreshHostTrayMenu()

    return { ok: true, granted: !has, grant: updated }
  }

  /**
   * @param {string} origin
   */
  function setAppSandbox(origin) {
    const grant = state.store.getGrant(origin)

    if (!grant) return { ok: false, error: "NO_GRANT" }

    const prevCaps = Array.isArray(grant.caps) ? [...grant.caps] : []

    const updated = state.store.updateGrantCaps(origin, {
      caps: [],
      shortcuts: [],
      mode: "sandbox",
    })

    for (const cap of prevCaps) applyCapabilityRevocation(origin, cap)

    state.log("permissions.sandboxed", { app: origin })
    refreshHostTrayMenu()

    return { ok: true, grant: updated }
  }

  /**
   * @param {string} origin
   */
  function refreshAppTrayMenu(origin) {
    const entry = state.appWindows.get(origin)

    if (!entry?.tray || entry.tray.isDestroyed()) return

    const updatePending = hasPendingUpdate(origin)

    const headerTitle =
      typeof entry.trayTitle === "string" && entry.trayTitle !== ""
        ? entry.trayTitle
        : entry.meta.name || entry.meta.slug

    const appItems =
      !updatePending && Array.isArray(entry.trayItems)
        ? entry.trayItems.map((item) => ({
            label: item.label,
            click: () => {
              if (hasPendingUpdate(origin)) return

              state.log("tray.action", {
                app: origin,
                item: item.id,
              })

              if (!entry.win.isDestroyed()) {
                entry.win.webContents.send("ob:trayAction", item.id)
              }
            },
          }))
        : []

    /** @type {Array<import("electron").MenuItemConstructorOptions>} */
    const template = [
      { label: headerTitle, enabled: false },
      ...(updatePending
        ? [
            {
              label: "Approve update…",
              click: () => {
                void reviewAppPermissions(origin, { reloadOnApprove: true }).catch(() => {})
              },
            },
          ]
        : []),
      ...(appItems.length > 0
        ? [{ type: /** @type {"separator"} */ ("separator") }, ...appItems]
        : []),
      { type: "separator" },
      {
        label: "Permissions…",
        click: () => {
          void reviewAppPermissions(origin, { reloadOnApprove: true }).catch(() => {})
        },
      },
      {
        label: `Show ${entry.meta.name || entry.meta.slug}`,
        click: () => {
          if (!entry.win.isDestroyed()) {
            entry.win.show()
            entry.win.focus()
          }
        },
      },
      {
        label: "Close",
        click: () => {
          if (!entry.win.isDestroyed()) entry.win.close()
        },
      },
    ]

    entry.trayMenuLabels = template.flatMap((item) =>
      typeof item.label === "string" ? [item.label] : [],
    )

    entry.tray.setContextMenu(Menu.buildFromTemplate(template))
  }

  /**
   * @param {string} origin
   * @param {{ reloadOnApprove?: boolean }} [options]
   */
  async function reviewAppPermissions(origin, { reloadOnApprove = false } = {}) {
    const { meta, iconPng } = await deps.fetchDesktopMetadata(origin)
    const existing = state.store.getGrant(origin)

    const versionChanged = Boolean(
      existing?.version && meta.version && existing.version !== meta.version,
    )

    const decision = await deps.showPermissionSheet({
      meta,
      iconPng,
      reason: existing && existing.version !== meta.version ? "version_changed" : "install",
      previousVersion: existing?.version || null,
      previousGrant: existing || null,
    })

    if (decision === "cancel") return { ok: false, error: "CANCELLED" }

    const { caps, shortcuts } =
      decision === "allow" ? capabilitiesFromDesktop(meta.desktop) : { caps: [], shortcuts: [] }

    const grant = state.store.saveGrant(origin, {
      version: meta.version,
      caps,
      shortcuts,
      mode: decision === "allow" ? "granted" : "sandbox",
    })

    const prevRec = state.store.getApp(origin)

    if (prevRec) {
      state.store.saveApp(origin, {
        ...prevRec,
        name: meta.name ?? prevRec.name ?? prevRec.slug,
        version: meta.version ?? prevRec.version ?? null,
        desktop: meta.desktop ?? null,
        description: meta.description ?? prevRec.description ?? null,
        color: meta.color ?? prevRec.color ?? null,
      })
    }

    const winEntry = state.appWindows.get(origin)

    if (winEntry) winEntry.meta = meta

    if (decision === "sandbox") {
      for (const cap of Object.keys(CAPABILITY_LABELS)) applyCapabilityRevocation(origin, cap)
    } else if (meta.desktop?.menuBar?.path) {
      await ensureMenuBarApp(meta, iconPng)
    } else {
      destroyPopover(origin)
    }

    state.log("permissions.updated", {
      app: origin,
      mode: grant.mode,
      version: grant.version,
      caps: grant.caps,
    })
    refreshHostTrayMenu()

    if (reloadOnApprove && versionChanged) {
      if (winEntry && !winEntry.win.isDestroyed()) {
        winEntry.win.webContents.reload()
      }

      const popEntry = state.appPopovers.get(origin)

      if (popEntry && !popEntry.win.isDestroyed()) {
        popEntry.win.webContents.reload()
      }
    }

    return { ok: true, mode: grant.mode, caps: grant.caps }
  }

  /**
   * @param {string} appName
   * @param {string | null} [origin]
   * @returns {import("electron").MenuInstance}
   */
  function buildShimMenu(appName, origin = null) {
    /** @type {Array<import("electron").MenuItemConstructorOptions>} */
    const template = [
      {
        label: appName,
        submenu: [
          { role: "about" },
          ...(origin
            ? [
                { type: /** @type {"separator"} */ ("separator") },
                {
                  label: "Permissions…",
                  click: () => {
                    void reviewAppPermissions(origin, { reloadOnApprove: true }).catch(() => {})
                  },
                },
              ]
            : []),
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      { role: "editMenu" },
      buildViewSubmenu(),
      { role: "windowMenu" },
    ]

    return Menu.buildFromTemplate(template)
  }

  function refreshHostTrayMenu() {
    for (const origin of state.appWindows.keys()) {
      refreshAppTrayMenu(origin)
    }

    if (!state.hostTray || state.hostTray.isDestroyed()) return

    const installed = state.store.listApps()

    /** @type {Array<import("electron").MenuItemConstructorOptions>} */
    const appItems =
      installed.length === 0
        ? [{ label: "No apps installed yet", enabled: false }]
        : installed.map((item) => {
            const grant = state.store.getGrant(item.origin)
            const declared = capabilitiesFromDesktop(item.desktop)
            const grantedSet = new Set(Array.isArray(grant?.caps) ? grant.caps : [])
            const updatePending = hasPendingUpdate(item.origin)

            /** @type {Array<import("electron").MenuItemConstructorOptions>} */
            const permItems = [
              ...declared.caps.map((cap) => ({
                label: CAPABILITY_LABELS[cap] || cap,
                type: /** @type {"checkbox"} */ ("checkbox"),
                checked: grantedSet.has(cap),
                click: () => {
                  toggleAppCapability(item.origin, cap)
                },
              })),
              ...(declared.caps.length > 0
                ? [{ type: /** @type {"separator"} */ ("separator") }]
                : []),
              {
                label: "Review permissions…",
                click: () => {
                  void reviewAppPermissions(item.origin, { reloadOnApprove: true }).catch(() => {})
                },
              },
              ...(grantedSet.size > 0
                ? [
                    {
                      label: "Sandbox (revoke all)",
                      click: () => {
                        setAppSandbox(item.origin)
                      },
                    },
                  ]
                : []),
            ]

            const hasPopover = state.appPopovers.has(item.origin)
            const winEntry = state.appWindows.get(item.origin)
            const hasMainWin = Boolean(winEntry && !winEntry.win.isDestroyed())

            const statusSuffix = updatePending
              ? " • Update"
              : hasPopover && !hasMainWin
                ? " • Background"
                : hasMainWin
                  ? " • Running"
                  : ""

            const canStartAtLogin = Boolean(
              item.desktop?.startAtLogin && grantedSet.has("desktop.startAtLogin"),
            )

            return {
              label: `${item.name || item.slug} (${item.workspace || "workspace"})${statusSuffix}`,
              submenu: [
                ...(updatePending
                  ? [
                      {
                        label: "Approve update…",
                        click: () => {
                          void reviewAppPermissions(item.origin, { reloadOnApprove: true }).catch(
                            () => {},
                          )
                        },
                      },
                      { type: /** @type {"separator"} */ ("separator") },
                    ]
                  : []),
                {
                  label: "Open window",
                  click: () => {
                    state.log("tray.action", { item: "open", app: item.origin })

                    if (item.shimPath && fs.existsSync(item.shimPath)) {
                      void deps.launchInstalledApp(item.origin).catch(() => {})
                    } else {
                      deps.runInstallFlow(item.origin).catch(() => {})
                    }
                  },
                },
                ...(hasPopover
                  ? [
                      {
                        label: "Toggle popover",
                        click: () => {
                          state.log("tray.action", { item: "toggle_popover", app: item.origin })
                          togglePopover(item.origin)
                        },
                      },
                    ]
                  : []),
                ...(canStartAtLogin
                  ? [
                      { type: /** @type {"separator"} */ ("separator") },
                      {
                        label: "Start at login",
                        type: /** @type {"checkbox"} */ ("checkbox"),
                        checked: item.startAtLoginEnabled !== false,
                        click: (/** @type {{ checked: boolean }} */ menuItem) => {
                          setAppStartAtLogin(item.origin, menuItem.checked)
                        },
                      },
                    ]
                  : []),
                {
                  label: "Permissions",
                  submenu: permItems,
                },
                ...(hasPopover || hasMainWin
                  ? [
                      { type: /** @type {"separator"} */ ("separator") },
                      {
                        label: hasPopover && !hasMainWin ? "Quit background app" : "Quit app",
                        click: () => {
                          state.log("tray.action", { item: "quit_app", app: item.origin })
                          quitBackgroundApp(item.origin)
                        },
                      },
                    ]
                  : []),
                { type: "separator" },
                {
                  label: "Remove",
                  click: () => {
                    state.log("tray.action", { item: "remove", app: item.origin })
                    deps.removeInstalledApp(item.origin)
                    void deps
                      .syncForOrigin(item.origin)
                      ?.removedHere(item.origin)
                      .catch(() => {})
                  },
                },
              ],
            }
          })

    /** @type {Array<import("electron").MenuItemConstructorOptions>} */
    const hostTemplate = [
      { label: "OpenBelt Desktop", enabled: false },
      {
        label: "Open workspace",
        click: () => {
          state.log("tray.action", { item: "open_workspace" })
          void deps.openWorkspace("tray")
        },
      },
      { type: "separator" },
      ...appItems,
      { type: "separator" },
      ...(app.isPackaged && process.env.OPENBELT_DESKTOP_EPHEMERAL !== "1"
        ? [
            {
              label: "Launch at login",
              type: /** @type {"checkbox"} */ ("checkbox"),
              checked: deps.getLoginItemEnabled(),
              click: (/** @type {{ checked: boolean }} */ menuItem) => {
                deps.setLoginItemEnabled(menuItem.checked)
                refreshHostTrayMenu()
              },
            },
            { type: /** @type {"separator"} */ ("separator") },
          ]
        : []),
      {
        label: "Quit OpenBelt Desktop",
        click: () => {
          state.log("tray.action", { item: "quit" })
          app.quit()
        },
      },
    ]

    state.hostTray.setContextMenu(Menu.buildFromTemplate(hostTemplate))
  }

  return {
    hasPendingUpdate,
    destroyPopover,
    placePopover,
    togglePopover,
    ensureMenuBarApp,
    quitBackgroundApp,
    restoreStartAtLoginApps,
    toggleAppCapability,
    reviewAppPermissions,
    refreshAppTrayMenu,
    buildShimMenu,
    buildHostApplicationMenu,
    refreshHostTrayMenu,
  }
}

module.exports = { createTrayAndPopoverManager }
