const {
  BrowserWindow,
  clipboard: electronClipboard,
  ClipboardItem: ElectronClipboardItem,
  globalShortcut,
  ipcMain,
  nativeImage,
  Notification,
  screen,
  Tray,
} = require("electron")

const { captureRegion, captureScreen, getCaptureSources, pickDisplay } = require("./capture.cjs")

const { errorFields } = require("./debug.cjs")

const { clampPopoverSize, defaultTrayIcon, normalizeAppPath } = require("./util.cjs")

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   refreshAppTrayMenu: (origin: string) => void
 *   reviewAppPermissions: (origin: string) => Promise<unknown>
 *   togglePopover: (origin: string, forceShow?: boolean | null) => boolean
 *   placePopover: (entry: import("./types.d.ts").PopoverEntry) => void
 *   launchInstalledApp: (origin: string, opts?: { path?: string }) => Promise<BrowserWindow | null>
 * }} deps
 */
function wireDesktopIpc(state, deps) {
  /**
   * @param {import("electron").IpcMainInvokeEvent} event
   * @param {string} cap
   * @param {string} [accelerator]
   * @returns {import("./types.d.ts").VerifyGrantResult}
   */
  function checkIpcGrant(event, cap, accelerator) {
    const frameUrl = event.senderFrame && event.senderFrame.url

    if (!frameUrl) return { ok: false, error: "NO_FRAME_URL" }

    /** @type {string} */
    let origin

    try {
      origin = new URL(frameUrl).origin
    } catch {
      return { ok: false, error: "INVALID_ORIGIN" }
    }

    const expectedOrigin = state.windowOrigins.get(event.sender.id)

    if (!expectedOrigin || expectedOrigin !== origin) {
      return { ok: false, error: "PERMISSION_DENIED", origin, cap }
    }

    const liveVersion = state.liveVersions.get(event.sender.id) || null

    /** @type {Parameters<import("./types.d.ts").GrantStoreLike["verifyGrant"]>[0]} */
    const check = { origin, cap, liveVersion }

    if (accelerator !== undefined) check.accelerator = accelerator

    return state.store.verifyGrant(check)
  }

  /**
   * @param {import("electron").IpcMainInvokeEvent} event
   * @param {ReadonlyArray<string>} caps
   * @returns {import("./types.d.ts").VerifyGrantResult}
   */
  function checkIpcGrantAny(event, caps) {
    /** @type {import("./types.d.ts").VerifyGrantResult} */
    let lastResult = { ok: false, error: "CAPABILITY_NOT_GRANTED" }

    for (const cap of caps) {
      const res = checkIpcGrant(event, cap)

      if (res.ok) return res

      lastResult = res

      if (res.error !== "CAPABILITY_NOT_GRANTED") return res
    }

    return lastResult
  }

  ipcMain.handle("ob:capabilities", (event) => {
    const frameUrl = event.senderFrame && event.senderFrame.url

    if (!frameUrl) return []

    /** @type {string} */
    let origin

    try {
      origin = new URL(frameUrl).origin
    } catch {
      return []
    }

    if (state.windowOrigins.get(event.sender.id) !== origin) return []

    const grant = state.store.getGrant(origin)
    const liveVersion = state.liveVersions.get(event.sender.id) || null

    if (!grant) return []

    if (liveVersion && grant.version && liveVersion !== grant.version) return []

    return grant.caps || []
  })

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
            ? Math.max(120, Math.min(3840, Math.round(bounds.width)))
            : current.width,
        height:
          typeof bounds?.height === "number"
            ? Math.max(120, Math.min(2160, Math.round(bounds.height)))
            : current.height,
      }

      win.setBounds(next)

      return { ok: true, bounds: win.getBounds() }
    },
  )

  ipcMain.handle(
    "ob:tray",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ tooltip?: unknown; title?: unknown; menu?: unknown } | null | undefined} opts */ (
      event,
      opts,
    ) => {
      const auth = checkIpcGrantAny(event, ["desktop.menubar", "desktop.tray"])

      if (!auth.ok) return auth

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

          return { ok: true, mode: "menubar", destroyed: popEntry.tray.isDestroyed() }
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
          const icon =
            entry.iconPng && entry.iconPng.length > 0
              ? nativeImage.createFromBuffer(entry.iconPng).resize({ width: 18, height: 18 })
              : defaultTrayIcon(state.desktopRoot)

          entry.tray = new Tray(icon)
          state.log("tray.created", { app: auth.origin })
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

        return { ok: true, destroyed: entry.tray.isDestroyed() }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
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

  ipcMain.handle(
    "ob:registerShortcut",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {string} accelerator */ (
      event,
      accelerator,
    ) => {
      const auth = checkIpcGrant(event, "desktop.shortcut", accelerator)

      if (!auth.ok) return auth

      try {
        const existing = state.registeredShortcuts.get(accelerator)

        if (existing && existing.origin !== auth.origin) {
          return { ok: false, error: "SHORTCUT_IN_USE", accelerator }
        }

        if (!existing) {
          const ok = globalShortcut.register(accelerator, () => {
            if (event.sender.isDestroyed()) return

            const liveVersion = state.liveVersions.get(event.sender.id) || null

            const check = state.store.verifyGrant({
              origin: auth.origin,
              cap: "desktop.shortcut",
              liveVersion,
              accelerator,
            })

            if (!check.ok) return

            event.sender.send("ob:shortcutFired", accelerator)
          })

          state.log(ok ? "shortcut.registered" : "shortcut.failed", {
            app: auth.origin,
            accelerator,
          })

          if (!ok) return { ok: false, error: "SHORTCUT_REGISTER_FAILED", accelerator }

          state.registeredShortcuts.set(accelerator, {
            origin: auth.origin,
            webContents: event.sender,
          })
        }

        return { ok: true, accelerator, isRegistered: globalShortcut.isRegistered(accelerator) }
      } catch (err) {
        state.log("shortcut.failed", { app: auth.origin, accelerator, ...errorFields(err) })

        return { ok: false, error: String(err), accelerator }
      }
    },
  )

  ipcMain.handle(
    "ob:unregisterShortcut",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {string} accelerator */ (
      event,
      accelerator,
    ) => {
      const existing = state.registeredShortcuts.get(accelerator)

      if (existing && existing.webContents === event.sender) {
        globalShortcut.unregister(accelerator)
        state.registeredShortcuts.delete(accelerator)
      }

      return { ok: true }
    },
  )

  ipcMain.handle(
    "ob:notify",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ title?: unknown; body?: unknown } | null | undefined} opts */ (
      event,
      opts,
    ) => {
      const auth = checkIpcGrant(event, "desktop.notify")

      if (!auth.ok) return auth

      if (!Notification.isSupported()) {
        return { ok: false, error: "NOTIFICATIONS_UNSUPPORTED" }
      }

      const title = (
        typeof opts?.title === "string" && opts.title !== "" ? opts.title : "OpenBelt"
      ).slice(0, 120)

      const body = (typeof opts?.body === "string" ? opts.body : "").slice(0, 300)
      const notification = new Notification({ title, body })
      notification.show()

      return { ok: true, supported: true }
    },
  )

  ipcMain.handle(
    "ob:captureSources",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {Record<string, unknown> | undefined} options */ async (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      try {
        return await getCaptureSources(options)
      } catch (err) {
        state.log("capture.sources_failed", { app: auth.origin, ...errorFields(err) })

        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:captureScreen",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {Record<string, unknown> | undefined} options */ async (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      const win = BrowserWindow.fromWebContents(event.sender)

      try {
        const result = await captureScreen(win, options)
        state.log("capture.screen", { app: auth.origin, ok: result.ok })

        return result
      } catch (err) {
        state.log("capture.screen_failed", { app: auth.origin, ...errorFields(err) })

        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:captureRegion",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {Record<string, unknown> | undefined} options */ async (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      const win = BrowserWindow.fromWebContents(event.sender)

      try {
        const result = await captureRegion(win, options)
        state.log("capture.region", {
          app: auth.origin,
          ok: result.ok,
          error: "error" in result ? (result.error ?? null) : null,
        })

        return result
      } catch (err) {
        state.log("capture.region_failed", { app: auth.origin, ...errorFields(err) })

        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:capturePrepareStream",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ sourceId?: unknown; audio?: unknown } | null | undefined} options */ (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      const sourceId =
        typeof options?.sourceId === "string" && options.sourceId.trim() !== ""
          ? options.sourceId.trim()
          : null

      const audio = Boolean(options?.audio)

      state.pendingCaptureStreams.set(event.sender.id, {
        sourceId,
        audio,
        expiresAt: Date.now() + 15_000,
      })

      return { ok: true, sourceId, audio }
    },
  )

  ipcMain.handle(
    "ob:clipboardRead",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ includeImage?: unknown } | null | undefined} options */ async (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.clipboard")

      if (!auth.ok) return auth

      try {
        const includeImage = options?.includeImage !== false
        const items = await electronClipboard.read()

        /** @type {Set<string>} */
        const formatSet = new Set()
        let text = ""
        let html = ""

        /** @type {string | null} */
        let imageDataUrl = null

        /** @type {import("electron").Size | null} */
        let imageSize = null

        for (const item of items) {
          for (const mime of item.types) formatSet.add(mime)

          if (!text && item.types.includes("text/plain")) {
            const blob = await item.getType("text/plain")
            text = await blob.text()
          }

          if (!html && item.types.includes("text/html")) {
            const blob = await item.getType("text/html")
            html = await blob.text()
          }

          if (includeImage && !imageDataUrl) {
            const imgMime =
              item.types.find((t) => t === "image/png") ||
              item.types.find((t) => t.startsWith("image/"))

            if (imgMime) {
              const blob = await item.getType(imgMime)
              const buf = Buffer.from(await blob.arrayBuffer())
              const img = nativeImage.createFromBuffer(buf)

              if (!img.isEmpty()) {
                imageSize = img.getSize()
                imageDataUrl = img.toDataURL()
              }
            }
          }
        }

        if (!text) {
          try {
            text = (await electronClipboard.readText()) || ""
          } catch {}
        }

        return { ok: true, formats: [...formatSet], text, html, imageDataUrl, imageSize }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:clipboardWrite",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ text?: unknown; html?: unknown; imageDataUrl?: unknown } | null | undefined} payload */ async (
      event,
      payload,
    ) => {
      const auth = checkIpcGrant(event, "desktop.clipboard")

      if (!auth.ok) return auth

      if (!payload || typeof payload !== "object") {
        return { ok: false, error: "INVALID_CLIPBOARD_PAYLOAD" }
      }

      try {
        /** @type {Record<string, string | Blob>} */
        const entries = {}

        if (typeof payload.text === "string") entries["text/plain"] = payload.text

        if (typeof payload.html === "string") entries["text/html"] = payload.html

        if (typeof payload.imageDataUrl === "string" && payload.imageDataUrl.trim() !== "") {
          if (!payload.imageDataUrl.startsWith("data:image/")) {
            return { ok: false, error: "INVALID_IMAGE_DATA_URL" }
          }

          const img = nativeImage.createFromDataURL(payload.imageDataUrl)

          if (img.isEmpty()) return { ok: false, error: "INVALID_IMAGE" }

          const pngBuf = img.toPNG()
          entries["image/png"] = new Blob([new Uint8Array(pngBuf)], { type: "image/png" })
        }

        const types = Object.keys(entries)

        if (types.length === 0) {
          return { ok: false, error: "EMPTY_CLIPBOARD_PAYLOAD" }
        }

        const plain = entries["text/plain"]

        if (types.length === 1 && types[0] === "text/plain" && typeof plain === "string") {
          await electronClipboard.writeText(plain)
        } else {
          await electronClipboard.write([new ElectronClipboardItem(entries)])
        }

        return { ok: true, formats: types }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle("ob:getDisplay", (event) => {
    const auth = checkIpcGrantAny(event, ["desktop.floating", "desktop.capture"])

    if (!auth.ok) return auth

    const win = BrowserWindow.fromWebContents(event.sender)

    if (!win || win.isDestroyed()) return { ok: false, error: "WINDOW_GONE" }

    const windowBounds = win.getBounds()
    const display = screen.getDisplayMatching(windowBounds) || pickDisplay(null)

    return {
      ok: true,
      display: {
        id: String(display.id),
        bounds: display.bounds,
        workArea: display.workArea,
        scaleFactor: display.scaleFactor,
      },
      windowBounds,
    }
  })

  ipcMain.handle("ob:show", (event) => {
    const auth = checkIpcGrantAny(event, [
      "desktop.floating",
      "desktop.shortcut",
      "desktop.tray",
      "desktop.menubar",
      "desktop.capture",
      "desktop.clipboard",
    ])

    if (!auth.ok) return auth

    const win = BrowserWindow.fromWebContents(event.sender)

    if (!win || win.isDestroyed()) return { ok: false, error: "WINDOW_GONE" }

    win.show()
    win.focus()

    return { ok: true, visible: win.isVisible() }
  })

  ipcMain.handle("ob:hide", (event) => {
    const auth = checkIpcGrantAny(event, [
      "desktop.floating",
      "desktop.shortcut",
      "desktop.tray",
      "desktop.menubar",
      "desktop.capture",
      "desktop.clipboard",
    ])

    if (!auth.ok) return auth

    const win = BrowserWindow.fromWebContents(event.sender)

    if (!win || win.isDestroyed()) return { ok: false, error: "WINDOW_GONE" }

    win.hide()

    return { ok: true, visible: win.isVisible() }
  })

  ipcMain.handle("ob:requestPermissions", async (event) => {
    const expectedOrigin = state.windowOrigins.get(event.sender.id)

    if (!expectedOrigin) return { ok: false, error: "PERMISSION_DENIED" }

    try {
      return await deps.reviewAppPermissions(expectedOrigin)
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })
}

module.exports = { wireDesktopIpc }
