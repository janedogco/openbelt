const fs = require("node:fs")

const { app, Menu } = require("electron")

const { capabilitiesFromDesktop } = require("./grants.cjs")

const { installUpdate } = require("./updater.cjs")

const { CAPABILITY_LABELS } = require("./util.cjs")

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {import("electron").BrowserWindow | undefined} browserWindow
 * @returns {import("electron").WebContents | null}
 */
function targetWebContentsFor(state, browserWindow) {
  if (!browserWindow || browserWindow.isDestroyed()) return null

  for (const entry of state.appWindows.values()) {
    if (entry.win === browserWindow && !entry.webContents.isDestroyed()) {
      return entry.webContents
    }
  }

  return browserWindow.webContents.isDestroyed() ? null : browserWindow.webContents
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @returns {import("electron").MenuItemConstructorOptions}
 */
function buildViewSubmenu(state) {
  return {
    label: "View",
    submenu: [
      {
        label: "Reload",
        accelerator: "CmdOrCtrl+R",
        click: (_item, win) => {
          targetWebContentsFor(state, win)?.reload()
        },
      },
      {
        label: "Force Reload",
        accelerator: "CmdOrCtrl+Shift+R",
        click: (_item, win) => {
          targetWebContentsFor(state, win)?.reloadIgnoringCache()
        },
      },
      {
        label: "Toggle Developer Tools",
        accelerator: process.platform === "darwin" ? "Alt+Command+I" : "Ctrl+Shift+I",
        click: (_item, win) => {
          targetWebContentsFor(state, win)?.toggleDevTools()
        },
      },
      { type: "separator" },
      {
        label: "Actual Size",
        accelerator: "CmdOrCtrl+0",
        click: (_item, win) => {
          targetWebContentsFor(state, win)?.setZoomLevel(0)
        },
      },
      {
        label: "Zoom In",
        accelerator: "CmdOrCtrl+Plus",
        click: (_item, win) => {
          const wc = targetWebContentsFor(state, win)

          if (wc) wc.setZoomLevel(wc.getZoomLevel() + 0.5)
        },
      },
      {
        label: "Zoom Out",
        accelerator: "CmdOrCtrl+-",
        click: (_item, win) => {
          const wc = targetWebContentsFor(state, win)

          if (wc) wc.setZoomLevel(wc.getZoomLevel() - 0.5)
        },
      },
    ],
  }
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @returns {import("electron").MenuInstance}
 */
function buildHostApplicationMenu(state) {
  /** @type {Array<import("electron").MenuItemConstructorOptions>} */
  const template = [
    ...(process.platform === "darwin"
      ? [
          {
            label: "OpenBelt",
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
    buildViewSubmenu(state),
    { role: "windowMenu" },
  ]

  return Menu.buildFromTemplate(template)
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   getLoginItemEnabled: () => boolean
 *   setLoginItemEnabled: (enabled: boolean) => boolean
 *   openWorkspace: (source?: string, options?: { focusExisting?: boolean }) => Promise<{ ok: boolean; url: string; skipped?: boolean }>
 *   syncForOrigin: (origin: string | null | undefined) => import("./types.d.ts").DeviceSyncHandle | null
 *   launchInstalledApp: (origin: string, opts?: { path?: string }) => Promise<import("electron").BrowserWindow | null>
 *   runInstallFlow: (origin: string, opts?: import("./types.d.ts").RunInstallOptions) => Promise<import("./types.d.ts").InstallFlowResult>
 *   removeInstalledApp: (origin: string) => void
 *   hasPendingUpdate: (origin: string) => boolean
 *   togglePopover: (origin: string, forceShow?: boolean | null) => boolean
 *   setAppStartAtLogin: (origin: string, enabled: boolean) => boolean
 *   quitBackgroundApp: (origin: string) => boolean
 *   toggleAppCapability: (origin: string, cap: string) => {
 *     ok: boolean
 *     error?: string
 *     granted?: boolean
 *     grant?: import("./types.d.ts").GrantRecord | null
 *   }
 *   setAppSandbox: (origin: string) => {
 *     ok: boolean
 *     error?: string
 *     grant?: import("./types.d.ts").GrantRecord | null
 *   }
 *   reviewAppPermissions: (origin: string, options?: { reloadOnApprove?: boolean }) => Promise<{
 *     ok: boolean
 *     error?: string
 *     mode?: string
 *     caps?: Array<string>
 *   }>
 * }} deps
 */
function createTrayMenus(state, deps) {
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
      ...(deps.hasPendingUpdate(origin)
        ? [
            {
              label: "Approve update…",
              click: () => {
                void deps.reviewAppPermissions(origin, { reloadOnApprove: true }).catch(() => {})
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
                deps.setAppStartAtLogin(origin, menuItem.checked)
              },
            },
          ]
        : []),
      {
        label: "Permissions…",
        click: () => {
          void deps.reviewAppPermissions(origin, { reloadOnApprove: true }).catch(() => {})
        },
      },
      { type: "separator" },
      {
        label: `Quit ${appName}`,
        click: () => {
          deps.quitBackgroundApp(origin)
        },
      },
    ]

    return Menu.buildFromTemplate(template)
  }

  /**
   * @param {string} origin
   */
  function refreshAppTrayMenu(origin) {
    const entry = state.appWindows.get(origin)

    if (!entry?.tray || entry.tray.isDestroyed()) return

    const updatePending = deps.hasPendingUpdate(origin)

    const headerTitle =
      typeof entry.trayTitle === "string" && entry.trayTitle !== ""
        ? entry.trayTitle
        : entry.meta.name || entry.meta.slug

    const appItems =
      !updatePending && Array.isArray(entry.trayItems)
        ? entry.trayItems.map((item) => ({
            label: item.label,
            click: () => {
              if (deps.hasPendingUpdate(origin)) return

              state.log("tray.action", {
                app: origin,
                item: item.id,
              })

              if (!entry.win.isDestroyed() && !entry.webContents.isDestroyed()) {
                entry.webContents.send("ob:trayAction", item.id)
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
                void deps.reviewAppPermissions(origin, { reloadOnApprove: true }).catch(() => {})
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
          void deps.reviewAppPermissions(origin, { reloadOnApprove: true }).catch(() => {})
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
                    void deps
                      .reviewAppPermissions(origin, { reloadOnApprove: true })
                      .catch(() => {})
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
      buildViewSubmenu(state),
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
            const updatePending = deps.hasPendingUpdate(item.origin)

            /** @type {Array<import("electron").MenuItemConstructorOptions>} */
            const permItems = [
              ...declared.caps.map((cap) => ({
                label: CAPABILITY_LABELS[cap] || cap,
                type: /** @type {"checkbox"} */ ("checkbox"),
                checked: grantedSet.has(cap),
                click: () => {
                  deps.toggleAppCapability(item.origin, cap)
                },
              })),
              ...(declared.caps.length > 0
                ? [{ type: /** @type {"separator"} */ ("separator") }]
                : []),
              {
                label: "Review permissions…",
                click: () => {
                  void deps
                    .reviewAppPermissions(item.origin, { reloadOnApprove: true })
                    .catch(() => {})
                },
              },
              ...(grantedSet.size > 0
                ? [
                    {
                      label: "Sandbox (revoke all)",
                      click: () => {
                        deps.setAppSandbox(item.origin)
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
                          void deps
                            .reviewAppPermissions(item.origin, { reloadOnApprove: true })
                            .catch(() => {})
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
                          deps.togglePopover(item.origin)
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
                          deps.setAppStartAtLogin(item.origin, menuItem.checked)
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
                          deps.quitBackgroundApp(item.origin)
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
      { label: "OpenBelt", enabled: false },
      ...(state.updateReady
        ? [
            {
              label: "Restart to update",
              click: () => {
                state.log("tray.action", { item: "restart_to_update", version: state.updateReady })
                installUpdate(state.log)
              },
            },
          ]
        : []),
      {
        label: "Open workspace",
        click: () => {
          state.log("tray.action", { item: "open_workspace" })
          void deps.openWorkspace("tray", { focusExisting: true })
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
        label: "Quit OpenBelt",
        click: () => {
          state.log("tray.action", { item: "quit" })
          app.quit()
        },
      },
    ]

    state.hostTray.setContextMenu(Menu.buildFromTemplate(hostTemplate))
  }

  return {
    buildAppTrayMenu,
    refreshAppTrayMenu,
    buildShimMenu,
    buildHostApplicationMenu: () => buildHostApplicationMenu(state),
    refreshHostTrayMenu,
  }
}

module.exports = { createTrayMenus }
