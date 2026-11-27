const path = require("node:path")

const { app, BrowserWindow, ipcMain, screen } = require("electron")

const { buildPermissionSheetCard, buildPermissionSheetHtml } = require("./sheet.cjs")

const { displayOf } = require("./util.cjs")

const SHEET_WIDTH = 308

const SHEET_INITIAL_HEIGHT = 360

const WARM_SHEET_TITLE = "OpenBelt Desktop (warm)"

/**
 * @param {{ x: number; y: number; title: string }} opts
 * @returns {BrowserWindow}
 */
function createSheetBrowserWindow({ x, y, title }) {
  const win = new BrowserWindow({
    width: SHEET_WIDTH,
    height: SHEET_INITIAL_HEIGHT,
    x,
    y,
    useContentSize: true,
    frame: false,
    transparent: true,
    hasShadow: true,
    roundedCorners: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    title,
    show: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "sheet-preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })

  // The host runs in the background (no Dock icon), and an install asked from Settings comes with no click here: without
  // this the sheet opens behind whatever the person is using and they never see it.
  win.setAlwaysOnTop(true, "pop-up-menu")
  win.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  })

  return win
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 */
function createSheetManager(state) {
  /**
   * @param {string | null} origin
   */
  function closePendingSheet(origin) {
    if (!origin) return

    const closer = state.pendingSheetClosers.get(origin)

    if (!closer) return

    state.pendingSheetClosers.delete(origin)
    closer()
  }

  /**
   * @param {string} origin
   * @returns {boolean}
   */
  function cancelPermissionSheet(origin) {
    let cancelled = false

    for (const sheet of state.openSheets.values()) {
      if (sheet.app === origin) {
        sheet.finish("cancel")
        cancelled = true
      }
    }

    if (!cancelled && state.activeInstallPromises.has(origin)) {
      state.cancelledPendingInstalls.add(origin)
      cancelled = true
    }

    return cancelled
  }

  /**
   * @returns {import("./types.d.ts").WarmSheetEntry | null}
   */
  function createWarmSheet() {
    if (!app.isReady()) return null

    if (state.warmSheet && !state.warmSheet.win.isDestroyed()) return state.warmSheet

    const area = screen.getPrimaryDisplay().workArea

    const win = createSheetBrowserWindow({
      x: Math.round(area.x + (area.width - SHEET_WIDTH) / 2),
      y: Math.round(area.y + Math.max(0, (area.height - SHEET_INITIAL_HEIGHT) / 3)),
      title: WARM_SHEET_TITLE,
    })

    const shellHtml = buildPermissionSheetHtml(
      {
        meta: {
          slug: "warm",
          name: "OpenBelt App",
          workspace: "workspace",
          origin: "https://warm.invalid",
          version: "0",
          desktop: {},
        },
        reason: "install",
        previousVersion: null,
        previousGrant: null,
        iconDataUrl: null,
        platform: process.platform,
      },
      { title: WARM_SHEET_TITLE },
    )

    const ready = win
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(shellHtml)}`)
      .then(() => true)
      .catch(() => false)

    state.warmSheet = { win, ready }
    win.once("closed", () => {
      if (state.warmSheet?.win === win) state.warmSheet = null
    })

    return state.warmSheet
  }

  /**
   * @returns {import("./types.d.ts").WarmSheetEntry | null}
   */
  function takeWarmSheet() {
    const entry = state.warmSheet
    state.warmSheet = null

    if (!entry || entry.win.isDestroyed()) return null

    return entry
  }

  function wireSheetIpc() {
    ipcMain.handle(
      "ob:sheet:payload",
      (event) => state.openSheets.get(event.sender.id)?.payload ?? null,
    )
    ipcMain.handle(
      "ob:sheet:decide",
      /** @param {import("electron").IpcMainInvokeEvent} event @param {unknown} decision */ (
        event,
        decision,
      ) => {
        const sheet = state.openSheets.get(event.sender.id)

        if (!sheet) return { ok: false }

        sheet.finish(typeof decision === "string" ? decision : "cancel")

        return { ok: true }
      },
    )
    ipcMain.handle(
      "ob:sheet:resize",
      /** @param {import("electron").IpcMainInvokeEvent} event @param {number | string | null | undefined} rawHeight */ (
        event,
        rawHeight,
      ) => state.openSheets.get(event.sender.id)?.resize(rawHeight) ?? { ok: false },
    )
  }

  /**
   * @param {{
   *   meta: import("./types.d.ts").AppMeta
   *   iconPng: Buffer | null
   *   reason?: string
   *   previousVersion?: string | null
   *   previousGrant?: import("./types.d.ts").GrantRecord | null
   *   center?: import("electron").Point | null
   *   timing?: import("./types.d.ts").InstallTiming | null
   *   onShown?: ((ok: boolean) => void) | null
   *   holdUntilWindow?: boolean
   * }} options
   * @returns {Promise<string>}
   */
  function openPermissionSheet({
    meta,
    iconPng,
    reason = "install",
    previousVersion = null,
    previousGrant = null,
    center = null,
    timing = null,
    onShown = null,
    holdUntilWindow = false,
  }) {
    return new Promise((resolve) => {
      let settled = false
      let closed = false

      /** @type {number | null} */
      let sheetId = null
      let signaledShown = false

      /** @type {ReturnType<typeof setTimeout> | null} */
      let holdTimer = null

      /** @param {boolean} ok */
      const notifyShown = (ok) => {
        if (signaledShown) return
        signaledShown = true
        onShown?.(ok)
      }

      /** @type {BrowserWindow | null} */
      let sheetWin = null

      const closeSheet = () => {
        if (closed) return
        closed = true

        if (holdTimer) {
          clearTimeout(holdTimer)
          holdTimer = null
        }

        if (sheetId !== null) state.openingSheets.delete(sheetId)

        if (state.pendingSheetClosers.get(meta.origin) === closeSheet) {
          state.pendingSheetClosers.delete(meta.origin)
        }

        if (sheetWin && !sheetWin.isDestroyed()) sheetWin.close()

        setTimeout(() => {
          if (app.isReady()) createWarmSheet()
        }, 20)
      }

      /** @param {string} decision */
      const finish = (decision) => {
        if (settled) return

        settled = true

        if (sheetId !== null) state.openSheets.delete(sheetId)
        notifyShown(false)
        state.log("sheet.decision", { app: meta.origin, reason, decision })

        if (decision === "allow" && holdUntilWindow && sheetWin && !sheetWin.isDestroyed()) {
          // Keep the sheet showing its "Opening…" spinner until the app window paints, renaming its title so
          // prompt-detection helpers never confuse it with an unanswered permission sheet.
          sheetWin.setTitle("OpenBelt Desktop (opening)")

          if (sheetId !== null) state.openingSheets.add(sheetId)
          closePendingSheet(meta.origin)
          state.pendingSheetClosers.set(meta.origin, closeSheet)
          holdTimer = setTimeout(closeSheet, 2500)
        } else {
          // After this turn, so the sheet's own call (decide) is answered before its window goes.
          setImmediate(closeSheet)
        }

        resolve(decision)
      }

      const iconDataUrl =
        iconPng && iconPng.length > 0 ? `data:image/png;base64,${iconPng.toString("base64")}` : null

      /** @type {import("./types.d.ts").SheetPayload} */
      const payload = {
        meta,
        reason,
        previousVersion,
        previousGrant,
        iconDataUrl,
        platform: process.platform,
      }

      /** @param {unknown} rawHeight */
      const resize = (rawHeight) => {
        if (!sheetWin || sheetWin.isDestroyed()) return { ok: false }

        const target = Math.max(
          220,
          Math.min(620, Math.round(Number(rawHeight) || SHEET_INITIAL_HEIGHT)),
        )

        const [, currentHeight] = sheetWin.getContentSize()

        if (Math.abs(currentHeight - target) > 2) {
          sheetWin.setContentSize(SHEET_WIDTH, target)
        }

        return { ok: true, height: target }
      }

      // Center the 60 px icon slot (50 px below the card's top) on the page center when triggered from a click, clamped inside
      // the active display's workArea so the sheet is always fully visible on screen.
      const display = center
        ? screen.getDisplayNearestPoint({ x: Math.round(center.x), y: Math.round(center.y) })
        : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())

      const area = display.workArea

      const desiredX = center
        ? Math.round(center.x - SHEET_WIDTH / 2)
        : Math.round(area.x + (area.width - SHEET_WIDTH) / 2)

      const desiredY = center
        ? Math.round(center.y - 50)
        : Math.round(area.y + Math.max(0, (area.height - SHEET_INITIAL_HEIGHT) / 3))

      const initialX = Math.max(
        area.x + 12,
        Math.min(area.x + area.width - SHEET_WIDTH - 12, desiredX),
      )

      const initialY = Math.max(
        area.y + 12,
        Math.min(area.y + area.height - SHEET_INITIAL_HEIGHT - 12, desiredY),
      )

      /** @param {BrowserWindow} win */
      const attachSheetWindow = (win) => {
        sheetWin = win
        sheetId = win.webContents.id
        state.openSheets.set(sheetId, {
          payload,
          finish,
          resize,
          win,
          app: meta.origin,
          version: meta.version ?? null,
          reason,
          openedAt: new Date().toISOString(),
        })
        win.on("closed", () => {
          if (sheetWin === win) finish("cancel")
        })
      }

      /** @param {boolean} wasPrewarmed */
      const revealSheet = (wasPrewarmed) => {
        if (settled || !sheetWin || sheetWin.isDestroyed()) return

        app.focus({ steal: true })
        sheetWin.show()
        sheetWin.focus()

        const shownBounds = sheetWin.getBounds()

        state.log("sheet.shown", {
          app: meta.origin,
          version: meta.version ?? null,
          reason,
          prewarmed: wasPrewarmed,
          bounds: shownBounds,
          display: displayOf(shownBounds),
          cursor: screen.getCursorScreenPoint(),
          alwaysOnTop: sheetWin.isAlwaysOnTop(),
        })
        timing?.mark("sheet_shown")
        timing?.report("sheet")
        notifyShown(true)
      }

      const loadFreshSheet = () => {
        const freshWin = createSheetBrowserWindow({
          x: initialX,
          y: initialY,
          title: "OpenBelt Desktop",
        })

        attachSheetWindow(freshWin)

        const html = buildPermissionSheetHtml(payload)

        /** @type {Promise<string>} */
        const firstPaint = new Promise((painted) => {
          freshWin.once("ready-to-show", () => painted("ready-to-show"))
          setTimeout(() => painted("timeout-1500ms"), 1500)
        })

        void freshWin
          .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
          .then(() => {
            timing?.mark("sheet_loaded")

            return firstPaint
          })
          .then((via) => {
            timing?.mark("sheet_painted", via)
            revealSheet(false)

            return null
          })
          .catch(() => {
            finish("cancel")
          })
      }

      const warm = takeWarmSheet()
      timing?.mark("sheet_window", warm ? "prewarmed" : "fresh")

      if (warm) {
        warm.win.setTitle("OpenBelt Desktop")
        warm.win.setBounds({
          x: initialX,
          y: initialY,
          width: SHEET_WIDTH,
          height: SHEET_INITIAL_HEIGHT,
        })
        attachSheetWindow(warm.win)

        const card = buildPermissionSheetCard(payload)

        const updateArg = JSON.stringify({
          title: "OpenBelt Desktop",
          version: card.version,
          reason: card.reason,
          innerHtml: card.innerHtml,
        })

        void warm.ready
          .then((ok) => {
            if (!ok || settled || warm.win.isDestroyed()) throw new Error("WARM_SHEET_UNAVAILABLE")

            return warm.win.webContents.executeJavaScript(`window.__obUpdateSheet(${updateArg})`)
          })
          .then(() => {
            timing?.mark("sheet_loaded", "prewarmed")
            timing?.mark("sheet_painted", "prewarmed")
            revealSheet(true)

            return null
          })
          .catch(() => {
            if (settled) return

            // Fall back to a fresh BrowserWindow rather than cancelling the user's install if the warm sheet failed.
            const oldId = sheetId

            if (oldId !== null) state.openSheets.delete(oldId)
            sheetWin = null
            sheetId = null

            if (!warm.win.isDestroyed()) warm.win.destroy()
            state.log("sheet.warm_fallback", { app: meta.origin })
            loadFreshSheet()
          })
      } else {
        loadFreshSheet()
      }
    })
  }

  /**
   * One sheet at a time: the next app asks when the person has answered this one.
   * @param {Parameters<typeof openPermissionSheet>[0]} options
   * @returns {Promise<string>}
   */
  function showPermissionSheet(options) {
    const shown = state.sheetQueue.then(() => openPermissionSheet(options))
    state.sheetQueue = shown.catch(() => {})

    return shown
  }

  return {
    closePendingSheet,
    cancelPermissionSheet,
    createWarmSheet,
    wireSheetIpc,
    openPermissionSheet,
    showPermissionSheet,
  }
}

module.exports = { createSheetManager }
