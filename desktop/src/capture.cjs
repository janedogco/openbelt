const { execFileSync } = require("node:child_process")

const path = require("node:path")

const { BrowserWindow, desktopCapturer, ipcMain, nativeImage, screen } = require("electron")

/** @typedef {{ ok: boolean; rect?: import("electron").Rectangle }} CaptureOverlayResult */

/** @type {Map<number, { finish: (result: CaptureOverlayResult) => void }>} */
const overlaySessions = new Map() // webContentsId -> { finish }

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
}

/**
 * @param {unknown} val
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val))

  if (!Number.isFinite(n)) return fallback

  return Math.max(min, Math.min(max, n))
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * @param {string | number | null | undefined} displayId
 * @returns {import("electron").Display}
 */
function pickDisplay(displayId) {
  const all = screen.getAllDisplays()

  if (displayId !== undefined && displayId !== null && String(displayId).trim() !== "") {
    const found = all.find((d) => String(d.id) === String(displayId))

    if (found) return found
  }

  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
}

function isLinuxWayland() {
  return process.platform === "linux" && Boolean(process.env.WAYLAND_DISPLAY)
}

/**
 * @param {import("electron").Display} display
 * @returns {import("electron").NativeImage | null}
 */
function tryGrimCapture(display) {
  if (!isLinuxWayland()) return null

  try {
    const args = ["-t", "png"]

    if (display && display.bounds) {
      const b = display.bounds
      args.push(
        "-g",
        `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}x${Math.round(b.height)}`,
      )
    }

    args.push("-")

    const buf = execFileSync("grim", args, {
      encoding: "buffer",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
      maxBuffer: 64 * 1024 * 1024,
    })

    if (!buf || buf.length < 32) return null

    const img = nativeImage.createFromBuffer(buf)

    return img.isEmpty() ? null : img
  } catch {
    return null
  }
}

/**
 * @param {number} thumbW
 */
function waylandScreenSources(thumbW) {
  const displays = screen.getAllDisplays()
  const mapped = []

  for (let i = 0; i < displays.length; i++) {
    const d = displays[i]

    if (!d) continue
    const grimImg = tryGrimCapture(d)
    const thumb = grimImg ? grimImg.resize({ width: thumbW, quality: "good" }) : null

    mapped.push({
      id: `screen:${d.id}:0`,
      name: displays.length === 1 ? "Entire Screen" : `Display ${i + 1}`,
      kind: "screen",
      displayId: String(d.id),
      thumbnailDataUrl: thumb && !thumb.isEmpty() ? thumb.toDataURL() : null,
      appIconDataUrl: null,
    })
  }

  return mapped
}

/**
 * @typedef {{
 *   types?: ReadonlyArray<string>
 *   thumbnailSize?: { width?: number; height?: number }
 *   fetchWindowIcons?: boolean
 * }} CaptureSourcesOptions
 */

/**
 * @typedef {{
 *   sourceId?: string | null
 *   maxWidth?: number
 *   maxHeight?: number
 *   hideSelf?: boolean
 *   displayId?: string | number | null
 *   bounds?: { x?: number; y?: number; width?: number; height?: number } | null
 * }} CaptureScreenOptions
 */

/**
 * @param {CaptureSourcesOptions} [options]
 */
async function getCaptureSources(options = {}) {
  const rawTypes = Array.isArray(options?.types) ? options.types : ["screen", "window"]

  /** @type {Array<"screen" | "window">} */
  const types = []

  for (const t of rawTypes) {
    if (t === "screen" || t === "window") types.push(t)
  }

  /** @type {Array<"screen" | "window">} */
  const effectiveTypes = types.length > 0 ? [...new Set(types)] : ["screen", "window"]

  const thumbW = clampInt(options?.thumbnailSize?.width, 64, 1920, 360)
  const thumbH = clampInt(options?.thumbnailSize?.height, 64, 1080, 225)
  const fetchWindowIcons = options?.fetchWindowIcons !== false

  // On Linux Wayland (e.g. Hyprland), desktopCapturer.getSources blocks on an XDG portal prompt
  // for ~25s before timing out; use grim directly for fast zero-prompt screen capture.
  if (isLinuxWayland()) {
    const mapped = effectiveTypes.includes("screen") ? waylandScreenSources(thumbW) : []

    if (mapped.length > 0) return { ok: true, sources: mapped }
  }

  /** @type {Array<import("electron").DesktopCapturerSource>} */
  let sources = []

  try {
    sources = await desktopCapturer.getSources({
      types: effectiveTypes,
      thumbnailSize: { width: thumbW, height: thumbH },
      fetchWindowIcons,
    })
  } catch {
    sources = []
  }

  const mapped = sources.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.id.startsWith("screen:") ? "screen" : "window",
    displayId: s.display_id || null,
    thumbnailDataUrl: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
    appIconDataUrl: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
  }))

  return { ok: true, sources: mapped }
}

/**
 * @param {CaptureScreenOptions} options
 * @param {import("electron").Display} display
 */
async function grabNativeImage(options, display) {
  const sourceId =
    typeof options?.sourceId === "string" && options.sourceId.trim() !== ""
      ? options.sourceId.trim()
      : null

  // Fast zero-prompt Wayland capture via grim before touching desktopCapturer's PipeWire portal.
  if (isLinuxWayland() && (!sourceId || sourceId.startsWith("screen:"))) {
    const grimImg = tryGrimCapture(display)

    if (grimImg) {
      return {
        img: grimImg,
        sourceId: sourceId || `screen:${display.id}:0`,
        sourceName: `Display ${display.id}`,
      }
    }
  }

  const scale = display.scaleFactor || 1

  const targetW = clampInt(
    options?.maxWidth,
    240,
    7680,
    Math.min(3840, Math.round(display.size.width * scale)),
  )

  const targetH = clampInt(
    options?.maxHeight,
    240,
    4320,
    Math.min(2160, Math.round(display.size.height * scale)),
  )

  /** @type {Array<"screen" | "window">} */
  const types = sourceId ? [sourceId.startsWith("window:") ? "window" : "screen"] : ["screen"]

  /** @type {import("electron").DesktopCapturerSource | null} */
  let matched = null

  try {
    const sources = await desktopCapturer.getSources({
      types,
      thumbnailSize: { width: targetW, height: targetH },
      fetchWindowIcons: false,
    })

    if (sourceId) {
      matched = sources.find((s) => s.id === sourceId) || null
    } else {
      matched = sources.find((s) => s.display_id === String(display.id)) || sources[0] || null
    }
  } catch {
    matched = null
  }

  if (matched && matched.thumbnail && !matched.thumbnail.isEmpty()) {
    return {
      img: matched.thumbnail,
      sourceId: matched.id,
      sourceName: matched.name,
    }
  }

  return null
}

/**
 * @param {import("electron").NativeImage} img
 * @param {import("electron").Display} display
 * @param {{ x?: number; y?: number; width?: number; height?: number }} rawBounds
 */
function cropForDisplay(img, display, rawBounds) {
  const size = img.getSize()
  const scaleX = size.width / Math.max(1, display.bounds.width)
  const scaleY = size.height / Math.max(1, display.bounds.height)

  const lx = clampInt(rawBounds.x, 0, Math.max(0, display.bounds.width - 1), 0)
  const ly = clampInt(rawBounds.y, 0, Math.max(0, display.bounds.height - 1), 0)
  const lw = clampInt(rawBounds.width, 1, Math.max(1, display.bounds.width - lx), 1)
  const lh = clampInt(rawBounds.height, 1, Math.max(1, display.bounds.height - ly), 1)

  const px = Math.max(0, Math.min(size.width - 1, Math.round(lx * scaleX)))
  const py = Math.max(0, Math.min(size.height - 1, Math.round(ly * scaleY)))
  const pw = Math.max(1, Math.min(size.width - px, Math.round(lw * scaleX)))
  const ph = Math.max(1, Math.min(size.height - py, Math.round(lh * scaleY)))

  return {
    cropped: img.crop({ x: px, y: py, width: pw, height: ph }),
    bounds: { x: lx, y: ly, width: lw, height: lh },
  }
}

/**
 * @param {BrowserWindow | null} win
 * @param {CaptureScreenOptions} [options]
 */
async function captureScreen(win, options = {}) {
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

    let finalImg = grabbed.img

    let finalBounds = {
      x: 0,
      y: 0,
      width: display.bounds.width,
      height: display.bounds.height,
    }

    if (
      options?.bounds &&
      typeof options.bounds === "object" &&
      Number.isFinite(Number(options.bounds.width)) &&
      Number.isFinite(Number(options.bounds.height))
    ) {
      const res = cropForDisplay(grabbed.img, display, options.bounds)
      finalImg = res.cropped
      finalBounds = res.bounds
    }

    const size = finalImg.getSize()

    return {
      ok: true,
      dataUrl: finalImg.toDataURL(),
      width: size.width,
      height: size.height,
      bounds: finalBounds,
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
 * @param {string} bgDataUrl
 * @param {number} width
 * @param {number} height
 * @returns {string}
 */
function buildRegionOverlayHtml(bgDataUrl, width, height) {
  const safeBg = JSON.stringify(bgDataUrl)

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>OpenBelt Capture Region</title>
<style>
  * { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
  html, body {
    margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden;
    background: #000; cursor: crosshair;
    font: 500 12px/1.3 -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif;
  }
  #stage {
    position: fixed; inset: 0; width: 100%; height: 100%; display: block;
  }
  .hint {
    position: fixed; top: 18px; left: 50%; transform: translateX(-50%);
    display: inline-flex; align-items: center; gap: 10px;
    padding: 7px 14px; border-radius: 999px;
    background: rgba(18, 18, 20, 0.86); color: #f4f3ef;
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
    pointer-events: none; letter-spacing: -0.01em;
  }
  .hint kbd {
    font: 600 11px/1 ui-monospace, "SF Mono", Menlo, monospace;
    padding: 2px 6px; border-radius: 5px;
    background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.18);
  }
  .badge {
    position: fixed; display: none; pointer-events: none;
    padding: 3px 8px; border-radius: 6px;
    background: rgba(16, 16, 18, 0.9); color: #fff;
    border: 1px solid rgba(255, 255, 255, 0.18);
    font: 600 11px/1.2 ui-monospace, "SF Mono", Menlo, monospace;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
  }
</style></head>
<body>
<canvas id="stage" width="${width}" height="${height}"></canvas>
<div class="hint" id="hint">
  <span>Drag to capture region</span>
  <span><kbd>Space</kbd> Full screen</span>
  <span><kbd>Esc</kbd> Cancel</span>
</div>
<div class="badge" id="badge"></div>
<script>
  const canvas = document.getElementById("stage");
  const ctx = canvas.getContext("2d");
  const badge = document.getElementById("badge");
  const hint = document.getElementById("hint");
  const dpr = window.devicePixelRatio || 1;
  const W = window.innerWidth;
  const H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.scale(dpr, dpr);

  const img = new Image();
  let ready = false;
  let dragging = false;
  let sx = 0, sy = 0, cx = W / 2, cy = H / 2;

  function draw() {
    ctx.clearRect(0, 0, W, H);
    if (ready) ctx.drawImage(img, 0, 0, W, H);
    ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
    ctx.fillRect(0, 0, W, H);

    if (dragging) {
      const x = Math.min(sx, cx);
      const y = Math.min(sy, cy);
      const w = Math.abs(cx - sx);
      const h = Math.abs(cy - sy);
      if (w > 1 && h > 1) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        if (ready) ctx.drawImage(img, 0, 0, W, H);
        ctx.restore();

        ctx.strokeStyle = "rgba(255, 255, 255, 0.96)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 0.75, y + 0.75, Math.max(0, w - 1.5), Math.max(0, h - 1.5));

        badge.style.display = "block";
        badge.textContent = Math.round(w) + " × " + Math.round(h);
        badge.style.left = Math.min(W - 110, Math.max(8, x)) + "px";
        badge.style.top = (y > 32 ? y - 28 : y + h + 8) + "px";
      }
    } else {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + 0.5, 0); ctx.lineTo(cx + 0.5, H);
      ctx.moveTo(0, cy + 0.5); ctx.lineTo(W, cy + 0.5);
      ctx.stroke();
      badge.style.display = "block";
      badge.textContent = Math.round(cx) + ", " + Math.round(cy);
      badge.style.left = Math.min(W - 100, cx + 14) + "px";
      badge.style.top = Math.min(H - 30, cy + 14) + "px";
    }
  }

  img.onload = () => { ready = true; draw(); };
  img.src = ${safeBg};

  addEventListener("pointerdown", (e) => {
    if (e.button !== 0) { window.openbeltCapture.cancel(); return; }
    dragging = true;
    sx = cx = e.clientX;
    sy = cy = e.clientY;
    hint.style.opacity = "0";
    draw();
  });

  addEventListener("pointermove", (e) => {
    cx = e.clientX;
    cy = e.clientY;
    draw();
  });

  addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    cx = e.clientX;
    cy = e.clientY;
    const x = Math.min(sx, cx);
    const y = Math.min(sy, cy);
    const w = Math.abs(cx - sx);
    const h = Math.abs(cy - sy);
    if (w < 6 || h < 6) {
      window.openbeltCapture.cancel();
    } else {
      window.openbeltCapture.finish({ x, y, width: w, height: h });
    }
  });

  addEventListener("contextmenu", (e) => {
    e.preventDefault();
    window.openbeltCapture.cancel();
  });

  addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      window.openbeltCapture.cancel();
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      window.openbeltCapture.finish({ x: 0, y: 0, width: W, height: H });
    }
  });
</script>
</body></html>`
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

module.exports = {
  getCaptureSources,
  captureScreen,
  captureRegion,
  pickDisplay,
}
