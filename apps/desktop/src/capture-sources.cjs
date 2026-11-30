const { execFileSync } = require("node:child_process")

const { desktopCapturer, nativeImage, screen } = require("electron")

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
 * @param {import("electron").BrowserWindow | null} win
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
 * @param {import("electron").Display} display
 * @returns {Promise<string>}
 */
async function resolveDisplaySourceId(display) {
  if (isLinuxWayland()) return `screen:${display.id}:0`

  try {
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: 1, height: 1 },
      fetchWindowIcons: false,
    })

    const matched = sources.find((s) => s.display_id === String(display.id)) || sources[0]

    if (matched) return matched.id
  } catch {}

  return `screen:${display.id}:0`
}

module.exports = {
  clampInt,
  sleep,
  pickDisplay,
  getCaptureSources,
  grabNativeImage,
  cropForDisplay,
  captureScreen,
  resolveDisplaySourceId,
}
