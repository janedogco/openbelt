const path = require("node:path")

const { BrowserWindow, ipcMain } = require("electron")

const {
  buildLiveRegionPickerHtml,
  buildRecordingFrameHtml,
  buildRegionOverlayHtml,
} = require("./capture-overlays.cjs")

const {
  captureScreen,
  clampInt,
  cropForDisplay,
  getCaptureSources,
  grabNativeImage,
  pickDisplay,
  resolveDisplaySourceId,
  sleep,
} = require("./capture-sources.cjs")

/** @typedef {{ ok: boolean; rect?: import("electron").Rectangle }} CaptureOverlayResult */

/** @typedef {import("./capture-sources.cjs").CaptureScreenOptions} CaptureScreenOptions */

/** @type {Map<number, { finish: (result: CaptureOverlayResult) => void }>} */
const overlaySessions = new Map() // webContentsId -> { finish }

/** @type {Map<number, { win: BrowserWindow; displayId: string; owner: import("electron").WebContents }>} */
const recordingFrames = new Map() // ownerWebContentsId -> entry

/** @type {Map<number, number>} */
const recordingFrameOwners = new Map() // frameWebContentsId -> ownerWebContentsId

let overlayIpcWired = false

function wireOverlayIpc() {
  if (overlayIpcWired) return
  overlayIpcWired = true

  ipcMain.handle(
    "ob:captureOverlay:result",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {CaptureOverlayResult} payload */ (
      event,
      payload,
    ) => {
      const entry = overlaySessions.get(event.sender.id)

      if (!entry) return { ok: false }

      entry.finish(payload)

      return { ok: true }
    },
  )

  ipcMain.handle(
    "ob:recordingFrame:ignoreMouse",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {unknown} ignore */ (
      event,
      ignore,
    ) => {
      const ownerId = recordingFrameOwners.get(event.sender.id)

      if (ownerId === undefined) return { ok: false }

      const entry = recordingFrames.get(ownerId)

      if (!entry || entry.win.isDestroyed()) return { ok: false }

      entry.win.setIgnoreMouseEvents(Boolean(ignore), { forward: true })

      return { ok: true }
    },
  )

  ipcMain.handle(
    "ob:recordingFrame:action",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {unknown} action */ (
      event,
      action,
    ) => {
      const ownerId = recordingFrameOwners.get(event.sender.id)

      if (ownerId === undefined) return { ok: false }

      const entry = recordingFrames.get(ownerId)

      if (!entry || entry.owner.isDestroyed()) return { ok: false }

      const normalized =
        action === "stop" || action === "pause" || action === "cancel" ? action : "stop"

      entry.owner.send("ob:recordingFrameAction", { action: normalized })

      return { ok: true }
    },
  )
}

/**
 * @param {BrowserWindow | null} win
 * @param {CaptureScreenOptions} [options]
 */
async function captureRegion(win, options = {}) {
  // Programmatic crop (used by automation, E2E checks, and MCP-driven capture workflows).
  if (
    options?.bounds &&
    typeof options.bounds === "object" &&
    Number.isFinite(Number(options.bounds.width)) &&
    Number.isFinite(Number(options.bounds.height))
  ) {
    return captureScreen(win, options)
  }

  wireOverlayIpc()

  const hideSelf = options?.hideSelf !== false
  const display = pickDisplay(options?.displayId)
  const shouldHide = Boolean(hideSelf && win && !win.isDestroyed() && win.isVisible())

  if (shouldHide && win) {
    win.hide()
    await sleep(90)
  }

  try {
    const grabbed = await grabNativeImage(options, display)

    if (!grabbed) {
      return { ok: false, error: "CAPTURE_UNAVAILABLE" }
    }

    const bgDataUrl = grabbed.img.toDataURL()
    const html = buildRegionOverlayHtml(bgDataUrl, display.bounds.width, display.bounds.height)

    /** @type {CaptureOverlayResult} */
    const selection = await new Promise((resolve) => {
      let settled = false

      const overlay = new BrowserWindow({
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
        frame: false,
        transparent: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: false,
        show: false,
        backgroundColor: "#000000",
        title: "OpenBelt Capture Region",
        webPreferences: {
          preload: path.join(__dirname, "capture-preload.cjs"),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
        },
      })

      overlay.setAlwaysOnTop(true, "screen-saver")
      overlay.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      })

      const id = overlay.webContents.id

      /** @param {CaptureOverlayResult} result */
      const finish = (result) => {
        if (settled) return
        settled = true
        overlaySessions.delete(id)

        if (!overlay.isDestroyed()) overlay.close()
        resolve(result)
      }

      overlaySessions.set(id, { finish })
      overlay.on("closed", () => finish({ ok: false }))
      overlay.once("ready-to-show", () => {
        if (!overlay.isDestroyed()) {
          overlay.show()
          overlay.focus()
        }
      })

      void overlay
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
        .catch(() => finish({ ok: false }))
    })

    if (!selection?.ok || !selection.rect) {
      return { ok: false, error: "CANCELLED" }
    }

    const { cropped, bounds } = cropForDisplay(grabbed.img, display, selection.rect)
    const size = cropped.getSize()

    return {
      ok: true,
      dataUrl: cropped.toDataURL(),
      width: size.width,
      height: size.height,
      bounds,
      displayId: String(display.id),
      sourceId: grabbed.sourceId,
      sourceName: grabbed.sourceName,
    }
  } finally {
    if (shouldHide && win && !win.isDestroyed()) {
      win.show()
      win.focus()
    }
  }
}

/**
 * @param {BrowserWindow | null} win
 * @param {{
 *   displayId?: string | number | null
 *   hideSelf?: boolean
 *   confirmLabel?: string
 *   bounds?: { x?: number; y?: number; width?: number; height?: number } | null
 * }} [options]
 */
async function pickRegion(win, options = {}) {
  const display = pickDisplay(options?.displayId)
  const scaleFactor = display.scaleFactor || 1
  const sourceId = await resolveDisplaySourceId(display)

  if (
    options?.bounds &&
    typeof options.bounds === "object" &&
    Number.isFinite(Number(options.bounds.width)) &&
    Number.isFinite(Number(options.bounds.height))
  ) {
    const lx = clampInt(options.bounds.x, 0, Math.max(0, display.bounds.width - 1), 0)
    const ly = clampInt(options.bounds.y, 0, Math.max(0, display.bounds.height - 1), 0)
    const lw = clampInt(options.bounds.width, 1, Math.max(1, display.bounds.width - lx), 1)
    const lh = clampInt(options.bounds.height, 1, Math.max(1, display.bounds.height - ly), 1)

    return {
      ok: true,
      displayId: String(display.id),
      sourceId,
      bounds: { x: lx, y: ly, width: lw, height: lh },
      scaleFactor,
    }
  }

  wireOverlayIpc()

  const hideSelf = options?.hideSelf === true
  const shouldHide = Boolean(hideSelf && win && !win.isDestroyed() && win.isVisible())

  if (shouldHide && win) {
    win.hide()
    await sleep(60)
  }

  const confirmLabel =
    typeof options?.confirmLabel === "string" && options.confirmLabel.trim() !== ""
      ? options.confirmLabel.trim().slice(0, 24)
      : "Record"

  try {
    const html = buildLiveRegionPickerHtml(
      display.bounds.width,
      display.bounds.height,
      confirmLabel,
    )

    /** @type {CaptureOverlayResult} */
    const selection = await new Promise((resolve) => {
      let settled = false

      const overlay = new BrowserWindow({
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
        frame: false,
        transparent: true,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: false,
        show: false,
        title: "OpenBelt Pick Region",
        webPreferences: {
          preload: path.join(__dirname, "capture-preload.cjs"),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
        },
      })

      overlay.setAlwaysOnTop(true, "screen-saver")
      overlay.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      })

      const id = overlay.webContents.id

      /** @param {CaptureOverlayResult} result */
      const finish = (result) => {
        if (settled) return
        settled = true
        overlaySessions.delete(id)

        if (!overlay.isDestroyed()) overlay.close()
        resolve(result)
      }

      overlaySessions.set(id, { finish })
      overlay.on("closed", () => finish({ ok: false }))
      overlay.once("ready-to-show", () => {
        if (!overlay.isDestroyed()) {
          overlay.show()
          overlay.focus()
        }
      })

      void overlay
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
        .catch(() => finish({ ok: false }))
    })

    if (!selection?.ok || !selection.rect) {
      return { ok: false, error: "CANCELLED" }
    }

    const r = selection.rect
    const lx = clampInt(r.x, 0, Math.max(0, display.bounds.width - 1), 0)
    const ly = clampInt(r.y, 0, Math.max(0, display.bounds.height - 1), 0)
    const lw = clampInt(r.width, 1, Math.max(1, display.bounds.width - lx), 1)
    const lh = clampInt(r.height, 1, Math.max(1, display.bounds.height - ly), 1)

    return {
      ok: true,
      displayId: String(display.id),
      sourceId,
      bounds: { x: lx, y: ly, width: lw, height: lh },
      scaleFactor,
    }
  } finally {
    if (shouldHide && win && !win.isDestroyed()) {
      win.show()
      win.focus()
    }
  }
}

/**
 * @param {number} ownerId
 */
function hideRecordingFrame(ownerId) {
  const existing = recordingFrames.get(ownerId)

  if (!existing) return { ok: true, visible: false }

  recordingFrames.delete(ownerId)

  if (!existing.win.isDestroyed()) {
    recordingFrameOwners.delete(existing.win.webContents.id)
    existing.win.destroy()
  }

  return { ok: true, visible: false }
}

function closeAllRecordingFrames() {
  for (const ownerId of recordingFrames.keys()) {
    hideRecordingFrame(ownerId)
  }
}

/**
 * @param {import("electron").WebContents} owner
 * @param {{
 *   displayId?: string | number | null
 *   bounds?: { x?: number; y?: number; width?: number; height?: number } | null
 *   elapsedText?: string
 * }} [options]
 */
function showRecordingFrame(owner, options = {}) {
  wireOverlayIpc()

  const display = pickDisplay(options?.displayId)
  const displayId = String(display.id)
  const rawBounds = options?.bounds

  const bounds =
    rawBounds &&
    typeof rawBounds === "object" &&
    Number.isFinite(Number(rawBounds.width)) &&
    Number.isFinite(Number(rawBounds.height))
      ? {
          x: clampInt(rawBounds.x, 0, Math.max(0, display.bounds.width - 1), 0),
          y: clampInt(rawBounds.y, 0, Math.max(0, display.bounds.height - 1), 0),
          width: clampInt(rawBounds.width, 1, display.bounds.width, display.bounds.width),
          height: clampInt(rawBounds.height, 1, display.bounds.height, display.bounds.height),
        }
      : { x: 0, y: 0, width: 0, height: 0 }

  const elapsedText =
    typeof options?.elapsedText === "string" ? options.elapsedText.slice(0, 24) : "00:00"

  const existing = recordingFrames.get(owner.id)

  if (existing && !existing.win.isDestroyed() && existing.displayId === displayId) {
    existing.win.webContents.send("ob:recordingFrame:update", { bounds, elapsedText })

    return { ok: true, visible: true, displayId, contentProtected: true }
  }

  hideRecordingFrame(owner.id)

  const overlay = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    title: "OpenBelt Recording Frame",
    webPreferences: {
      preload: path.join(__dirname, "capture-preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })

  overlay.setContentProtection(true)
  overlay.setAlwaysOnTop(true, "screen-saver")
  overlay.setIgnoreMouseEvents(true, { forward: true })
  overlay.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  })

  const frameWcId = overlay.webContents.id
  recordingFrames.set(owner.id, { win: overlay, displayId, owner })
  recordingFrameOwners.set(frameWcId, owner.id)

  overlay.on("closed", () => {
    recordingFrameOwners.delete(frameWcId)

    if (recordingFrames.get(owner.id)?.win === overlay) {
      recordingFrames.delete(owner.id)
    }
  })

  owner.once("destroyed", () => {
    hideRecordingFrame(owner.id)
  })

  overlay.once("ready-to-show", () => {
    if (!overlay.isDestroyed()) overlay.showInactive()
  })

  const html = buildRecordingFrameHtml(bounds, elapsedText)

  void overlay.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {})

  return { ok: true, visible: true, displayId, contentProtected: true }
}

module.exports = {
  getCaptureSources,
  captureScreen,
  captureRegion,
  pickRegion,
  showRecordingFrame,
  hideRecordingFrame,
  closeAllRecordingFrames,
  pickDisplay,
}
