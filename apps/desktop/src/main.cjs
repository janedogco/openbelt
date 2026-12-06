const fs = require("node:fs")

const path = require("node:path")

const {
  app,
  BrowserWindow,
  crashReporter,
  dialog,
  globalShortcut,
  Menu,
  powerMonitor,
  protocol,
  screen,
  shell,
  Tray,
} = require("electron")

const { closeAllRecordingFrames } = require("./capture.cjs")

const { codeVersion, createEventLog, errorFields } = require("./debug.cjs")

const { createDebugServer } = require("./debug-server.cjs")

const { deviceIdentity } = require("./devices.cjs")

const { GrantStore, resolveConfigDir } = require("./grants.cjs")

const { createHelperServer } = require("./helper-server.cjs")

const { createIntroManager } = require("./intro.cjs")

const { wireDesktopIpc } = require("./ipc.cjs")

const { createSessionManager } = require("./session.cjs")

const { createSheetManager } = require("./sheets.cjs")

const { createShimHostManager } = require("./shim-host.cjs")

const { createStudioAgentManager } = require("./studio-agent.cjs")

const { createTrayAndPopoverManager } = require("./tray-popovers.cjs")

const { createWorkspaceWindowManager } = require("./workspace-window.cjs")

const { startUpdater } = require("./updater.cjs")

const {
  defaultTrayIcon,
  isMacTranslocated,
  parseArgValue,
  parseProtocolUrl,
  safeOrigin,
} = require("./util.cjs")

const DESKTOP_ROOT = path.resolve(__dirname, "..")

const DEFAULT_PORT = Number(process.env.OPENBELT_DESKTOP_PORT || 47821)

if (process.env.OPENBELT_HOST_RESOLVER_RULES) {
  app.commandLine.appendSwitch("host-resolver-rules", process.env.OPENBELT_HOST_RESOLVER_RULES)
}

if (process.platform === "linux") {
  app.commandLine.appendSwitch("enable-transparent-visuals")
}

// Allow the first-run intro to autoplay audio without requiring a click first.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required")

protocol.registerSchemesAsPrivileged([
  {
    scheme: "openbelt-intro",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
])

const cliInstallUrl = parseArgValue(process.argv, "--install-url")

const cliOpenApp = parseArgValue(process.argv, "--open-app")

const cliWorkspaceUrl = parseArgValue(process.argv, "--workspace")

const cliIntro = process.argv.includes("--intro")

const cliBackground = process.argv.includes("--background") || process.argv.includes("--hidden")

const cliIntroQuery =
  parseArgValue(process.argv, "--intro-query") || process.env.OPENBELT_INTRO_QUERY || ""

const configDir = resolveConfigDir()

const store = new GrantStore(configDir)

app.setName("OpenBelt")

app.setPath("userData", path.join(configDir, "profiles", "host"))

const HOST_VERSION = codeVersion(DESKTOP_ROOT)

const logMode = (process.env.OPENBELT_DESKTOP_LOG || "").trim().toLowerCase()

const mirrorStudio =
  logMode === "0" || logMode === "false"
    ? false
    : logMode === "1" || logMode === "true" || logMode === "studio" || !app.isPackaged

const mirrorHost =
  logMode === "0" || logMode === "false" || logMode === "studio"
    ? false
    : logMode === "1" || logMode === "true" || !app.isPackaged

const events = createEventLog(path.join(configDir, "logs", "host.jsonl"), {
  mirror: mirrorHost,
  mirrorFilter: (event) => !event.startsWith("studio."),
  prefix: "desktop",
})

const log = events.log

crashReporter.start({ uploadToServer: false })

process.on("uncaughtException", (err) => log("uncaughtException", errorFields(err)))

process.on("unhandledRejection", (err) => log("unhandledRejection", errorFields(err)))

app.on("render-process-gone", (_e, wc, details) =>
  log("render-process-gone", {
    webContents: wc.id,
    url: safeOrigin(wc.getURL()),
    reason: details.reason,
    exitCode: details.exitCode,
  }),
)

app.on("child-process-gone", (_e, details) =>
  log("child-process-gone", {
    type: details.type,
    reason: details.reason,
    exitCode: details.exitCode,
    name: details.name,
  }),
)

app.on("will-quit", () => log("will-quit"))

app.on("quit", (_e, exitCode) => log("quit", { exitCode }))

// Single-host Electron: one host process serves every installed app. A second invocation forwards its args via second-instance.
const gotLock = app.requestSingleInstanceLock({ argv: process.argv })

if (!gotLock) {
  app.quit()
  process.exit(0)
}

/** @type {import("./types.d.ts").DesktopState} */
const state = {
  desktopRoot: DESKTOP_ROOT,
  defaultPort: DEFAULT_PORT,
  configDir,
  store,
  hostVersion: HOST_VERSION,
  events,
  log,
  hostDevice: deviceIdentity(configDir),
  debugAct:
    process.env.OPENBELT_DESKTOP_EPHEMERAL === "1" ||
    process.env.OPENBELT_DESKTOP_DEBUG_ACT === "1",
  maxQueuedInstalls: 6,
  appWindows: new Map(),
  appPopovers: new Map(),
  popoverWebContents: new Set(),
  connectedShims: new Map(),
  prefetchCache: new Map(),
  justInstalledMeta: new Map(),
  activeInstallTimings: new Map(),
  activeInstallPromises: new Map(),
  cancelledPendingInstalls: new Set(),
  pendingSheetClosers: new Map(),
  openingSheets: new Set(),
  liveVersions: new Map(),
  windowOrigins: new Map(),
  registeredShortcuts: new Map(),
  activeNotifications: new Map(),
  systemSubscribers: new Map(),
  appBadges: new Map(),
  pendingCaptureStreams: new Map(),
  pendingOpenPaths: new Map(),
  openSheets: new Map(),
  deviceSyncs: new Map(),
  studioRunners: new Map(),
  wiredSessions: new WeakSet(),
  systemLocked: false,
  sheetQueue: Promise.resolve(),
  queuedInstalls: 0,
  warmSheet: null,
  introWindow: null,
  workspaceWindow: null,
  workspaceWindowOrigin: null,
  introFinishHandler: null,
  introProtocolRegistered: false,
  startupComplete: false,
  appQuitting: false,
  hostTray: null,
  updateReady: null,
  helperServer: null,
  helperPort: null,
  debugToken: null,
  appShimServerActive: null,
}

const introMgr = createIntroManager(state)

const sheetMgr = createSheetManager(state)

// Forward-referenced callbacks break initialization order cycles while keeping every module self-contained.
/** @type {ReturnType<typeof createTrayAndPopoverManager>} */
let trayMgr

/** @type {ReturnType<typeof createShimHostManager>} */
let shimMgr

/** @type {ReturnType<typeof createWorkspaceWindowManager>} */
let workspaceWinMgr

/** @type {import("./types.d.ts").StudioAgentManager | null} */
let studioMgrRef = null

const sessionMgr = createSessionManager(state, {
  refreshHostTrayMenu: () => trayMgr.refreshHostTrayMenu(),
  runInstallFlow: (origin, options) => shimMgr.runInstallFlow(origin, options),
  removeInstalledApp: (origin) => shimMgr.removeInstalledApp(origin),
  cancelPermissionSheet: (origin) => sheetMgr.cancelPermissionSheet(origin),
  openWorkspaceWindow: (url, opts) => workspaceWinMgr.openWorkspaceWindow(url, opts),
  studioMgr: () => studioMgrRef,
})

trayMgr = createTrayAndPopoverManager(state, {
  getWorkspaceSession: sessionMgr.getWorkspaceSession,
  fetchDesktopMetadata: sessionMgr.fetchDesktopMetadata,
  attachNavigationGuard: sessionMgr.attachNavigationGuard,
  getLoginItemEnabled: sessionMgr.getLoginItemEnabled,
  setLoginItemEnabled: sessionMgr.setLoginItemEnabled,
  openWorkspace: sessionMgr.openWorkspace,
  syncForOrigin: sessionMgr.syncForOrigin,
  showPermissionSheet: sheetMgr.showPermissionSheet,
  launchInstalledApp: (origin, opts) => shimMgr.launchInstalledApp(origin, opts),
  runInstallFlow: (origin, opts) => shimMgr.runInstallFlow(origin, opts),
  removeInstalledApp: (origin) => shimMgr.removeInstalledApp(origin),
})

shimMgr = createShimHostManager(state, {
  syncForOrigin: sessionMgr.syncForOrigin,
  getWorkspaceSession: sessionMgr.getWorkspaceSession,
  fetchWithSession: sessionMgr.fetchWithSession,
  fetchDesktopMetadata: sessionMgr.fetchDesktopMetadata,
  consumePrefetchedMetadata: sessionMgr.consumePrefetchedMetadata,
  attachNavigationGuard: sessionMgr.attachNavigationGuard,
  closePendingSheet: sheetMgr.closePendingSheet,
  openPermissionSheet: sheetMgr.openPermissionSheet,
  showPermissionSheet: sheetMgr.showPermissionSheet,
  ensureMenuBarApp: trayMgr.ensureMenuBarApp,
  destroyPopover: trayMgr.destroyPopover,
  buildShimMenu: trayMgr.buildShimMenu,
  refreshHostTrayMenu: trayMgr.refreshHostTrayMenu,
})

const studioMgr = createStudioAgentManager(state, {
  mirror: mirrorStudio,
  onProvidersChanged: () => {
    for (const runner of state.studioRunners.values()) {
      runner.announceProviders()
    }
  },
})

studioMgrRef = studioMgr

workspaceWinMgr = createWorkspaceWindowManager(state, {
  getWorkspaceSession: sessionMgr.getWorkspaceSession,
  ensureWorkspaceSync: sessionMgr.ensureWorkspaceSync,
  onStudioUiLog: studioMgr.recordUiLog,
})

const debugSrv = createDebugServer(state, {
  getLoginItemEnabled: sessionMgr.getLoginItemEnabled,
  toggleAppCapability: trayMgr.toggleAppCapability,
  togglePopover: trayMgr.togglePopover,
  quitBackgroundApp: trayMgr.quitBackgroundApp,
  studioMgr,
  openWorkspaceWindow: workspaceWinMgr.openWorkspaceWindow,
})

const helperSrv = createHelperServer(state, {
  writeDebugToken: debugSrv.writeDebugToken,
  handleDebugRequest: debugSrv.handleDebugRequest,
  syncForOrigin: sessionMgr.syncForOrigin,
  canonicalOrigin: sessionMgr.canonicalOrigin,
  getWorkspaceSession: sessionMgr.getWorkspaceSession,
  prefetchDesktopMetadata: sessionMgr.prefetchDesktopMetadata,
  ensureWorkspaceSync: sessionMgr.ensureWorkspaceSync,
  runInstallFlow: shimMgr.runInstallFlow,
  onWorkspaceConnected: workspaceWinMgr.onWorkspaceConnected,
  studioMgr,
})

introMgr.wireIntroIpc()

sheetMgr.wireSheetIpc()

/**
 * @param {string} rawUrl
 */
async function handleProtocolUrl(rawUrl) {
  /** @type {URL} */
  let parsed

  try {
    parsed = new URL(rawUrl)
  } catch {
    return
  }

  const origin = parsed.searchParams.get("origin")

  if (!origin) return

  if (parsed.hostname === "install") {
    await shimMgr.runInstallFlow(origin)
  } else if (parsed.hostname === "open") {
    await shimMgr.launchInstalledApp(origin)
  }
}

app.on("open-url", (event, url) => {
  event.preventDefault()
  handleProtocolUrl(url).catch(() => {})
})

app.on("second-instance", (_event, argv) => {
  if (argv.includes("--intro")) {
    const query = parseArgValue(argv, "--intro-query") || ""

    void introMgr
      .showFirstRunIntro({ replay: true, query })
      .then((res) => {
        if (!state.appQuitting && res?.reason === "get-started") {
          return sessionMgr.openWorkspace("intro")
        }

        return undefined
      })
      .catch(() => {})

    return
  }

  const protocolUrl = parseProtocolUrl(argv)

  if (protocolUrl) {
    handleProtocolUrl(protocolUrl).catch(() => {})

    return
  }

  const openAppUrl = parseArgValue(argv, "--open-app")

  if (openAppUrl) {
    void shimMgr.launchInstalledApp(openAppUrl).catch(() => {})

    return
  }

  const installUrl = parseArgValue(argv, "--install-url")

  if (installUrl) {
    shimMgr.runInstallFlow(installUrl).catch(() => {})

    return
  }

  const wsUrl = parseArgValue(argv, "--workspace")

  if (wsUrl) {
    void workspaceWinMgr.openWorkspaceWindow(wsUrl).catch(() => {})

    return
  }

  if (
    !argv.includes("--background") &&
    !argv.includes("--hidden") &&
    process.env.OPENBELT_DESKTOP_EPHEMERAL !== "1"
  ) {
    void sessionMgr.openWorkspace("relaunch", { focusExisting: true }).catch(() => {})
  }
})

app.on("activate", (_event, hasVisibleWindows) => {
  if (
    !state.startupComplete ||
    state.appQuitting ||
    hasVisibleWindows ||
    (state.introWindow && !state.introWindow.isDestroyed()) ||
    state.openSheets.size > 0 ||
    state.openingSheets.size > 0 ||
    process.env.OPENBELT_DESKTOP_EPHEMERAL === "1"
  ) {
    return
  }

  void sessionMgr.openWorkspace("activate", { focusExisting: true }).catch(() => {})
})

app.on("window-all-closed", () => {
  // Single host stays alive in the menu bar / tray even when all app windows are closed.
})

app.on("before-quit", () => {
  state.appQuitting = true
  log("before-quit", {
    windows: BrowserWindow.getAllWindows().length,
    shims: state.connectedShims.size,
    sheets: state.openSheets.size,
  })
  globalShortcut.unregisterAll()
  closeAllRecordingFrames()

  for (const item of state.activeNotifications.values()) {
    try {
      item.notification.close()
    } catch {}
  }

  state.activeNotifications.clear()
  state.systemSubscribers.clear()
  studioMgr.dispose()
  state.appBadges.clear()

  if (state.workspaceWindow && !state.workspaceWindow.isDestroyed()) {
    state.workspaceWindow.destroy()
    state.workspaceWindow = null
    state.workspaceWindowOrigin = null
  }

  for (const sync of state.deviceSyncs.values()) {
    sync.stop()
  }

  for (const runner of state.studioRunners.values()) {
    runner.stop()
  }

  for (const origin of state.pendingSheetClosers.keys()) {
    sheetMgr.closePendingSheet(origin)
  }

  if (state.introWindow && !state.introWindow.isDestroyed()) {
    state.introWindow.destroy()
    state.introWindow = null
  }

  if (state.warmSheet && !state.warmSheet.win.isDestroyed()) {
    state.warmSheet.win.destroy()
    state.warmSheet = null
  }

  for (const origin of state.appPopovers.keys()) {
    trayMgr.destroyPopover(origin)
  }

  for (const shim of state.connectedShims.values()) {
    if (shim.isConnected()) shim.quit()
  }

  state.connectedShims.clear()

  if (state.appShimServerActive && typeof app.stopAppShimServer === "function") {
    try {
      app.stopAppShimServer()
    } catch {}

    state.appShimServerActive = null
  }

  if (state.helperServer) {
    try {
      state.helperServer.close()
    } catch {}
  }

  if (state.hostTray && !state.hostTray.isDestroyed()) state.hostTray.destroy()
})

function reapStaleTempDirs() {
  for (const name of [".staging", ".removing"]) {
    const dir = path.join(configDir, name)

    if (!fs.existsSync(dir)) continue

    try {
      fs.rmSync(dir, { recursive: true, force: true })
      log("cleanup.reaped", { dir: name })
    } catch {}
  }
}

/**
 * @param {"suspend" | "resume" | "lock" | "unlock" | "on-battery" | "on-ac"} type
 */
function broadcastSystemEvent(type) {
  const payload = { type, at: Date.now() }

  for (const [wcId, wc] of state.systemSubscribers.entries()) {
    if (wc.isDestroyed()) {
      state.systemSubscribers.delete(wcId)
      continue
    }

    try {
      wc.send("ob:systemEvent", payload)
    } catch {}
  }
}

function wirePowerResume() {
  powerMonitor.on("suspend", () => {
    log("power.suspend")
    broadcastSystemEvent("suspend")
  })

  powerMonitor.on("lock-screen", () => {
    state.systemLocked = true
    log("power.lock")
    broadcastSystemEvent("lock")
  })

  powerMonitor.on("unlock-screen", () => {
    state.systemLocked = false
    log("power.unlock")
    broadcastSystemEvent("unlock")
  })

  powerMonitor.on("on-battery", () => {
    log("power.on_battery")
    broadcastSystemEvent("on-battery")
  })

  powerMonitor.on("on-ac", () => {
    log("power.on_ac")
    broadcastSystemEvent("on-ac")
  })

  powerMonitor.on("resume", () => {
    let restored = 0

    for (const [accel, info] of state.registeredShortcuts.entries()) {
      if (info.webContents.isDestroyed()) {
        state.registeredShortcuts.delete(accel)
        continue
      }

      if (!globalShortcut.isRegistered(accel)) {
        try {
          const ok = globalShortcut.register(accel, () => {
            if (info.webContents.isDestroyed()) return

            const liveVersion = state.liveVersions.get(info.webContents.id) || null

            const check = state.store.verifyGrant({
              origin: info.origin,
              cap: "desktop.shortcut",
              liveVersion,
              accelerator: accel,
            })

            if (!check.ok) return

            info.webContents.send("ob:shortcutFired", accel)
          })

          if (ok) restored += 1
        } catch {}
      }
    }

    for (const sync of state.deviceSyncs.values()) sync.wakeAfterResume()

    for (const runner of state.studioRunners.values()) runner.wake()
    log("power.resume", { shortcuts: state.registeredShortcuts.size, restored })
    broadcastSystemEvent("resume")
  })
}

async function startDesktopApp() {
  await app.whenReady()

  if (isMacTranslocated()) {
    log("startup.translocated", { execPath: process.execPath })

    if (process.env.OPENBELT_DESKTOP_EPHEMERAL !== "1") {
      const picked = dialog.showMessageBoxSync({
        type: "warning",
        buttons: ["Open Applications Folder", "Quit"],
        defaultId: 0,
        cancelId: 1,
        title: "Move OpenBelt to Applications",
        message: "OpenBelt needs to run from your Applications folder.",
        detail:
          "macOS opened OpenBelt from a temporary location (App Translocation). Drag OpenBelt into Applications and open it from there so installed apps keep working after restart.",
      })

      if (picked === 0) {
        void shell.openPath("/Applications").catch(() => {})
      }
    }

    app.quit()

    return
  }

  introMgr.registerIntroProtocol()
  reapStaleTempDirs()
  Menu.setApplicationMenu(trayMgr.buildHostApplicationMenu())
  wirePowerResume()
  log("startup", {
    mode: "single-host",
    version: HOST_VERSION,
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
    pid: process.pid,
    configDir,
    hostLogFile: events.file,
    studioLogFile: studioMgr.logFile,
    introSeen: store.hasSeenIntro(),
    displays: screen
      .getAllDisplays()
      .map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scale: d.scaleFactor })),
  })

  startUpdater({
    log,
    onReady: (version) => {
      state.updateReady = version
      trayMgr.refreshHostTrayMenu()
    },
  })

  // Invisible host daemon: hide Dock icon on macOS, sit quietly in the menu bar while each app gets its own AppShimHost Dock icon.
  if (process.platform === "darwin" && app.dock) {
    app.dock.hide()
  }

  const shouldShowIntro =
    cliIntro || (!store.hasSeenIntro() && process.env.OPENBELT_DESKTOP_EPHEMERAL !== "1")

  /** @type {{ reason: string } | null} */
  let introResult = null

  if (shouldShowIntro) {
    introResult = await introMgr.showFirstRunIntro({ replay: cliIntro, query: cliIntroQuery })

    if (state.appQuitting) return
  }

  // Register the login item only after the intro is gone (on Get started or Esc), never before or during it.
  if (
    !shouldShowIntro ||
    introResult?.reason === "get-started" ||
    introResult?.reason === "escape"
  ) {
    sessionMgr.ensureFirstRunLoginItem()
  }

  wireDesktopIpc(state, {
    refreshAppTrayMenu: trayMgr.refreshAppTrayMenu,
    reviewAppPermissions: trayMgr.reviewAppPermissions,
    togglePopover: trayMgr.togglePopover,
    placePopover: trayMgr.placePopover,
    launchInstalledApp: shimMgr.launchInstalledApp,
    studioMgr,
  })
  void studioMgr.refreshProviders().catch(() => {})
  sheetMgr.createWarmSheet()
  shimMgr.wireAppShimServer()

  try {
    app.setAsDefaultProtocolClient("openbelt")
  } catch {}

  try {
    state.hostTray = new Tray(defaultTrayIcon(DESKTOP_ROOT))
    state.hostTray.setToolTip("OpenBelt")
    trayMgr.refreshHostTrayMenu()
  } catch {}

  try {
    await helperSrv.startHelperServer()
  } catch {}

  await trayMgr.restoreStartAtLoginApps().catch((err) => {
    log("popover.restore_failed", errorFields(err))
  })

  const wasOpenedAtLogin = (() => {
    if (cliBackground) return true

    if (process.platform !== "darwin") return false

    try {
      return Boolean(app.getLoginItemSettings().wasOpenedAtLogin)
    } catch {
      return false
    }
  })()

  const protocolUrl = parseProtocolUrl(process.argv)

  if (protocolUrl) {
    await handleProtocolUrl(protocolUrl)
  } else if (cliWorkspaceUrl) {
    await workspaceWinMgr.openWorkspaceWindow(cliWorkspaceUrl)
  } else if (cliOpenApp) {
    await shimMgr.launchInstalledApp(cliOpenApp)
  } else if (cliInstallUrl) {
    await shimMgr.runInstallFlow(cliInstallUrl)
  } else if (introResult?.reason === "get-started") {
    await sessionMgr.openWorkspace("intro")
  } else if (
    !shouldShowIntro &&
    !wasOpenedAtLogin &&
    process.env.OPENBELT_DESKTOP_EPHEMERAL !== "1"
  ) {
    await sessionMgr.openWorkspace("launch", { focusExisting: true })
  }

  state.startupComplete = true

  const initialWorkspaces = new Set(store.listWorkspaces())

  if (process.env.OPENBELT_DESKTOP_WORKSPACE) {
    try {
      initialWorkspaces.add(new URL(process.env.OPENBELT_DESKTOP_WORKSPACE).origin)
    } catch {}
  }

  for (const ws of initialWorkspaces) {
    try {
      sessionMgr.ensureWorkspaceSync(ws)
    } catch (err) {
      log("sync.start_failed", { workspace: ws, ...errorFields(err) })
    }
  }
}

void startDesktopApp()
