const { app, BrowserWindow, ipcMain, nativeImage, screen, Tray } = require("electron")

const { pickDisplay } = require("./capture.cjs")

const { normalizeHexColor, updateTitlebar } = require("./titlebar.cjs")

const {
  clampPopoverSize,
  composeTrayIcon,
  defaultTrayIcon,
  getCursorPoint,
  normalizeAppPath,
  resolveTrayDotColor,
} = require("./util.cjs")

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   refreshAppTrayMenu: (origin: string) => void
 *   togglePopover: (origin: string, forceShow?: boolean | null) => boolean
 *   placePopover: (entry: import("./types.d.ts").PopoverEntry) => void
 *   launchInstalledApp: (origin: string, opts?: { path?: string }) => Promise<BrowserWindow | null>
 * }} deps
 * @param {{
 *   checkIpcGrant: (
 *     event: import("electron").IpcMainInvokeEvent,
 *     cap: string,
 *     accelerator?: string,
 *   ) => import("./types.d.ts").VerifyGrantResult
 *   checkIpcGrantAny: (
 *     event: import("electron").IpcMainInvokeEvent,
 *     caps: ReadonlyArray<string>,
 *   ) => import("./types.d.ts").VerifyGrantResult
 *   anyDesktopCaps: ReadonlyArray<string>
 * }} auth
 */
function wireTrayIpc(state, deps, { checkIpcGrant, checkIpcGrantAny, anyDesktopCaps }) {
  /**
   * @param {Buffer | null} iconPng
   * @param {string | null} dotHex
   * @returns {import("electron").NativeImage}
   */
  function buildTrayImage(iconPng, dotHex) {
    const base =
      iconPng && iconPng.length > 0
        ? nativeImage.createFromBuffer(iconPng).resize({ width: 18, height: 18 })
        : defaultTrayIcon(state.desktopRoot)

    return composeTrayIcon(base, dotHex)
  }

  ipcMain.on(
    "ob:surfaceColor",
    /** @param {import("electron").IpcMainEvent} event @param {unknown} rawColor */ (
      event,
      rawColor,
    ) => {
      const color = normalizeHexColor(rawColor)

      if (!color) return

      const origin = state.windowOrigins.get(event.sender.id)

      if (!origin) return

      const entry = state.appWindows.get(origin)

      if (!entry || entry.webContents.id !== event.sender.id) return

      updateTitlebar(entry, { bg: color })
    },
  )

  ipcMain.handle(
    "ob:clickThrough",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {unknown} enabled */ (
      event,
      enabled,
    ) => {
      const auth = checkIpcGrant(event, "desktop.floating")

      if (!auth.ok) return auth

      const win = BrowserWindow.fromWebContents(event.sender)

      if (!win || win.isDestroyed()) return { ok: false, error: "WINDOW_GONE" }

      win.setIgnoreMouseEvents(Boolean(enabled), { forward: true })

      return { ok: true, enabled: Boolean(enabled) }
    },
  )

  ipcMain.handle(
    "ob:alwaysOnTop",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {unknown} enabled */ (
      event,
      enabled,
    ) => {
      const auth = checkIpcGrant(event, "desktop.floating")

      if (!auth.ok) return auth

      const win = BrowserWindow.fromWebContents(event.sender)

      if (!win || win.isDestroyed()) return { ok: false, error: "WINDOW_GONE" }

      win.setAlwaysOnTop(Boolean(enabled), "floating")

      return { ok: true, isAlwaysOnTop: win.isAlwaysOnTop() }
    },
  )

  ipcMain.handle(
    "ob:bounds",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null | undefined} bounds */ (
      event,
      bounds,
    ) => {
      const auth = checkIpcGrant(event, "desktop.floating")

      if (!auth.ok) return auth

      const win = BrowserWindow.fromWebContents(event.sender)

      if (!win || win.isDestroyed()) return { ok: false, error: "WINDOW_GONE" }

      const current = win.getBounds()

      const next = {
        x: typeof bounds?.x === "number" ? Math.round(bounds.x) : current.x,
        y: typeof bounds?.y === "number" ? Math.round(bounds.y) : current.y,
        width:
          typeof bounds?.width === "number"
            ? Math.max(40, Math.min(3840, Math.round(bounds.width)))
            : current.width,
        height:
          typeof bounds?.height === "number"
            ? Math.max(32, Math.min(2160, Math.round(bounds.height)))
            : current.height,
      }

      win.setBounds(next)

      return { ok: true, bounds: win.getBounds() }
    },
  )

  ipcMain.handle(
    "ob:tray",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ tooltip?: unknown; title?: unknown; menu?: unknown; dot?: unknown } | null | undefined} opts */ (
      event,
      opts,
    ) => {
      const auth = checkIpcGrantAny(event, ["desktop.menubar", "desktop.tray"])

      if (!auth.ok) return auth

      const hasDot = Boolean(opts && typeof opts === "object" && "dot" in opts)
      const dotHex = hasDot ? resolveTrayDotColor(opts?.dot) : undefined
      const popEntry = state.appPopovers.get(auth.origin)

      if (popEntry && popEntry.tray && !popEntry.tray.isDestroyed()) {
        try {
          if (typeof opts?.tooltip === "string") {
            popEntry.tooltip = opts.tooltip.slice(0, 120)
            popEntry.tray.setToolTip(popEntry.tooltip)
          }

          if (typeof opts?.title === "string") {
            popEntry.title = opts.title.slice(0, 40)

            if (process.platform === "darwin") popEntry.tray.setTitle(popEntry.title)
          }

          if (hasDot && dotHex !== popEntry.trayDot) {
            popEntry.trayDot = dotHex ?? null
            popEntry.tray.setImage(buildTrayImage(popEntry.iconPng, popEntry.trayDot))
          }

          return {
            ok: true,
            mode: "menubar",
            dot: popEntry.trayDot ?? null,
            destroyed: popEntry.tray.isDestroyed(),
          }
        } catch (err) {
          return { ok: false, error: String(err) }
        }
      }

      const trayAuth = checkIpcGrant(event, "desktop.tray")

      if (!trayAuth.ok) return trayAuth

      const entry = state.appWindows.get(auth.origin)

      if (!entry) return { ok: false, error: "WINDOW_GONE" }

      try {
        if (!entry.tray) {
          entry.trayDot = hasDot ? (dotHex ?? null) : null
          entry.tray = new Tray(buildTrayImage(entry.iconPng, entry.trayDot))
          state.log("tray.created", { app: auth.origin })
        } else if (hasDot && dotHex !== entry.trayDot) {
          entry.trayDot = dotHex ?? null
          entry.tray.setImage(buildTrayImage(entry.iconPng, entry.trayDot))
        }

        if (typeof opts?.tooltip === "string") entry.tray.setToolTip(opts.tooltip.slice(0, 120))

        if (process.platform === "darwin" && typeof opts?.title === "string") {
          entry.tray.setTitle(opts.title.slice(0, 40))
        }

        entry.trayItems = Array.isArray(opts?.menu)
          ? opts.menu.slice(0, 12).map((/** @type {{ id?: unknown; label?: unknown }} */ item) => {
              const itemLabel =
                typeof item.label === "string" && item.label !== ""
                  ? item.label
                  : typeof item.id === "string" && item.id !== ""
                    ? item.id
                    : "Action"

              const itemId =
                typeof item.id === "string" && item.id !== ""
                  ? item.id
                  : typeof item.label === "string"
                    ? item.label
                    : ""

              return {
                id: itemId.slice(0, 60),
                label: itemLabel.slice(0, 60),
              }
            })
          : []

        entry.trayTitle =
          typeof opts?.title === "string" && opts.title !== "" ? opts.title.slice(0, 40) : null

        deps.refreshAppTrayMenu(auth.origin)

        return {
          ok: true,
          dot: entry.trayDot ?? null,
          destroyed: entry.tray.isDestroyed(),
        }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:setBadge",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {unknown} rawValue */ (
      event,
      rawValue,
    ) => {
      const auth = checkIpcGrantAny(event, [
        "desktop.notify",
        "desktop.tray",
        "desktop.menubar",
        "desktop.floating",
      ])

      if (!auth.ok) return auth

      let badge = ""
      let count = 0

      if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
        count = Math.max(0, Math.min(9999, Math.round(rawValue)))
        badge = count > 0 ? String(count) : ""
      } else if (typeof rawValue === "string") {
        badge = rawValue.trim().slice(0, 6)
        const parsed = Number.parseInt(badge, 10)
        count = Number.isFinite(parsed) && parsed > 0 ? Math.min(9999, parsed) : badge ? 1 : 0
      }

      if (badge) state.appBadges.set(auth.origin, badge)
      else state.appBadges.delete(auth.origin)

      let supported = false

      if (process.platform === "darwin" && app.dock && typeof app.dock.setBadge === "function") {
        try {
          app.dock.setBadge(badge)
          supported = true
        } catch {}
      }

      if (typeof app.setBadgeCount === "function") {
        try {
          const ok = app.setBadgeCount(count)

          if (ok) supported = true
        } catch {}
      }

      state.log("badge.set", { app: auth.origin, badge, count, supported })

      return { ok: true, badge, count, supported }
    },
  )

  ipcMain.handle("ob:popoverShow", (event) => {
    const auth = checkIpcGrant(event, "desktop.menubar")

    if (!auth.ok) return auth

    const ok = deps.togglePopover(auth.origin, true)

    return ok ? { ok: true, visible: true } : { ok: false, error: "POPOVER_NOT_ACTIVE" }
  })

  ipcMain.handle("ob:popoverHide", (event) => {
    const auth = checkIpcGrant(event, "desktop.menubar")

    if (!auth.ok) return auth

    const ok = deps.togglePopover(auth.origin, false)

    return ok ? { ok: true, visible: false } : { ok: false, error: "POPOVER_NOT_ACTIVE" }
  })

  ipcMain.handle(
    "ob:popoverResize",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ width?: number; height?: number } | null | undefined} size */ (
      event,
      size,
    ) => {
      const auth = checkIpcGrant(event, "desktop.menubar")

      if (!auth.ok) return auth

      const entry = state.appPopovers.get(auth.origin)

      if (!entry || entry.win.isDestroyed()) return { ok: false, error: "POPOVER_NOT_ACTIVE" }

      entry.size = clampPopoverSize({
        width: size?.width ?? entry.size.width,
        height: size?.height ?? entry.size.height,
      })
      entry.win.setSize(entry.size.width, entry.size.height)

      if (entry.win.isVisible()) {
        deps.placePopover(entry)
      }

      return { ok: true, size: entry.size }
    },
  )

  ipcMain.handle(
    "ob:openWindow",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {unknown} rawPath */ async (
      event,
      rawPath,
    ) => {
      const auth = checkIpcGrantAny(event, [
        "desktop.menubar",
        "desktop.floating",
        "desktop.shortcut",
        "desktop.tray",
        "desktop.capture",
        "desktop.clipboard",
        "desktop.notify",
      ])

      if (!auth.ok) return auth

      const appPath = normalizeAppPath(rawPath)

      if (!appPath) return { ok: false, error: "INVALID_PATH" }

      try {
        await deps.launchInstalledApp(auth.origin, { path: appPath })

        return { ok: true, path: appPath }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle("ob:getDisplay", (event) => {
    const auth = checkIpcGrantAny(event, ["desktop.floating", "desktop.capture"])

    if (!auth.ok) return auth

    const win =
      BrowserWindow.fromWebContents(event.sender) || state.appWindows.get(auth.origin)?.win || null

    if (!win || win.isDestroyed()) return { ok: false, error: "WINDOW_GONE" }

    const windowBounds = win.getBounds()
    const display = screen.getDisplayMatching(windowBounds) || pickDisplay(null)
    const primaryId = screen.getPrimaryDisplay().id

    const displays = screen.getAllDisplays().map((d) => ({
      id: String(d.id),
      bounds: d.bounds,
      workArea: d.workArea,
      scaleFactor: d.scaleFactor,
      primary: d.id === primaryId,
    }))

    return {
      ok: true,
      display: {
        id: String(display.id),
        bounds: display.bounds,
        workArea: display.workArea,
        scaleFactor: display.scaleFactor,
      },
      displays,
      cursor: getCursorPoint(),
      windowBounds,
    }
  })

  ipcMain.handle(
    "ob:show",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ focus?: unknown } | null | undefined} opts */ (
      event,
      opts,
    ) => {
      const auth = checkIpcGrantAny(event, anyDesktopCaps)

      if (!auth.ok) return auth

      const win =
        BrowserWindow.fromWebContents(event.sender) ||
        state.appWindows.get(auth.origin)?.win ||
        null

      if (!win || win.isDestroyed()) return { ok: false, error: "WINDOW_GONE" }

      const shouldFocus = opts?.focus !== false

      if (shouldFocus) {
        win.show()
        win.focus()
      } else {
        win.showInactive()
      }

      return { ok: true, visible: win.isVisible(), focused: win.isFocused() }
    },
  )

  ipcMain.handle(
    "ob:hide",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ restoreFocus?: unknown } | null | undefined} opts */ (
      event,
      opts,
    ) => {
      const auth = checkIpcGrantAny(event, anyDesktopCaps)

      if (!auth.ok) return auth

      const win =
        BrowserWindow.fromWebContents(event.sender) ||
        state.appWindows.get(auth.origin)?.win ||
        null

      if (!win || win.isDestroyed()) return { ok: false, error: "WINDOW_GONE" }

      win.hide()

      if (
        opts?.restoreFocus === true &&
        process.platform === "darwin" &&
        typeof app.hide === "function"
      ) {
        const anyOtherVisible = BrowserWindow.getAllWindows().some(
          (w) => !w.isDestroyed() && w.id !== win.id && w.isVisible(),
        )

        if (!anyOtherVisible) {
          try {
            app.hide()
          } catch {}
        }
      }

      return { ok: true, visible: win.isVisible() }
    },
  )
}

module.exports = { wireTrayIpc }
