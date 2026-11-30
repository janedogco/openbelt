const { execFileSync } = require("node:child_process")

const fs = require("node:fs")

const path = require("node:path")

const { nativeImage, screen } = require("electron")

const { contains } = require("./debug.cjs")

/** @type {Record<string, string>} */
const CAPABILITY_LABELS = {
  "desktop.floating": "Float above windows",
  "desktop.tray": "Tray icon",
  "desktop.menubar": "Menu-bar popover",
  "desktop.startAtLogin": "Start at login",
  "desktop.shortcut": "Global shortcuts",
  "desktop.notify": "Notifications",
  "desktop.capture": "Capture screen & windows",
  "desktop.clipboard": "Read & write clipboard",
}

/**
 * @param {ReadonlyArray<string>} argv
 * @param {string} prefix
 * @returns {string | null}
 */
function parseArgValue(argv, prefix) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = argv[i + 1]

    if (arg === prefix && next) return next

    if (arg && arg.startsWith(`${prefix}=`)) return arg.slice(prefix.length + 1)
  }

  return null
}

/**
 * @param {ReadonlyArray<string>} argv
 * @returns {string | null}
 */
function parseProtocolUrl(argv) {
  for (const arg of argv) {
    if (typeof arg === "string" && arg.startsWith("openbelt://")) return arg
  }

  return null
}

/**
 * Origin only: a URL's path and query can carry page state, so logs keep just where it was.
 * @param {string} url
 * @returns {string | null}
 */
function safeOrigin(url) {
  try {
    const u = new URL(url)

    return u.protocol === "data:" ? "data:" : u.origin
  } catch {
    return null
  }
}

/**
 * @param {string} origin
 * @returns {string | null}
 */
function workspaceOriginOf(origin) {
  try {
    const parsed = new URL(origin)
    const sep = parsed.host.indexOf("--")

    if (sep === -1) return parsed.origin

    return `${parsed.protocol}//${parsed.host.slice(sep + 2)}`
  } catch {
    return null
  }
}

/**
 * @param {import("electron").Rectangle} bounds
 */
function displayOf(bounds) {
  const d = screen.getDisplayMatching(bounds)

  return {
    id: d.id,
    bounds: d.bounds,
    fullyOn: screen.getAllDisplays().some((x) => contains(x.bounds, bounds)),
  }
}

/**
 * @param {import("electron").Rectangle} bounds
 * @param {import("electron").Rectangle} wa
 * @returns {import("electron").Rectangle}
 */
function clampBoundsToWorkArea(bounds, wa) {
  const width = Math.max(40, Math.min(Math.round(bounds.width), wa.width))
  const height = Math.max(32, Math.min(Math.round(bounds.height), wa.height))
  const x = Math.max(wa.x, Math.min(wa.x + wa.width - width, Math.round(bounds.x)))
  const y = Math.max(wa.y, Math.min(wa.y + wa.height - height, Math.round(bounds.y)))

  return { x, y, width, height }
}

/**
 * @param {import("electron").Rectangle} bounds
 * @returns {import("electron").Rectangle}
 */
function clampBoundsToDisplays(bounds) {
  const display = screen.getDisplayMatching(bounds) || screen.getPrimaryDisplay()

  return clampBoundsToWorkArea(bounds, display.workArea)
}

/**
 * @param {{ width?: number; height?: number } | null | undefined} size
 * @returns {{ width: number; height: number }}
 */
function clampPopoverSize(size) {
  const rawW = size?.width
  const rawH = size?.height
  const w = typeof rawW === "number" && Number.isFinite(rawW) ? Math.round(rawW) : 340
  const h = typeof rawH === "number" && Number.isFinite(rawH) ? Math.round(rawH) : 380

  return {
    width: Math.max(200, Math.min(800, w)),
    height: Math.max(140, Math.min(900, h)),
  }
}

/**
 * @param {import("electron").Rectangle} anchor
 * @param {{ width?: number; height?: number }} size
 * @param {import("electron").Rectangle} workArea
 * @returns {import("electron").Rectangle}
 */
function computePopoverBounds(anchor, size, workArea) {
  const clamped = clampPopoverSize(size)
  const w = Math.min(clamped.width, Math.max(200, workArea.width - 12))
  const h = Math.min(clamped.height, Math.max(140, workArea.height - 12))
  const centeredX = Math.round(anchor.x + (anchor.width || 0) / 2 - w / 2)
  const x = Math.max(workArea.x + 6, Math.min(workArea.x + workArea.width - w - 6, centeredX))
  const isTop = anchor.y + (anchor.height || 0) / 2 < workArea.y + workArea.height / 2

  const y = isTop
    ? Math.max(anchor.y + (anchor.height || 0) + 4, workArea.y + 4)
    : Math.min(anchor.y - 4, workArea.y + workArea.height - 4) - h

  return {
    x,
    y: Math.max(workArea.y + 4, Math.min(workArea.y + workArea.height - h - 4, y)),
    width: w,
    height: h,
  }
}

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
function normalizeAppPath(raw) {
  if (raw === undefined || raw === null || raw === "") return "/"

  if (typeof raw !== "string" || raw.length > 512) return null

  if (!raw.startsWith("/") || raw.startsWith("//") || /[\\\s]/.test(raw)) return null

  return raw
}

/**
 * @param {import("electron").Display} display
 * @param {import("./types.d.ts").AppMeta | null | undefined} meta
 * @param {boolean} canFloat
 * @returns {import("electron").Rectangle}
 */
function computeTargetBounds(display, meta, canFloat) {
  const wa = display.workArea
  const rawW = meta?.desktop?.width ?? (canFloat ? 260 : 960)
  const rawH = meta?.desktop?.height ?? (canFloat ? 260 : 680)

  if (canFloat && rawW >= 800 && rawH >= 500) {
    return { x: wa.x, y: wa.y, width: wa.width, height: wa.height }
  }

  const w = Math.max(120, Math.min(Math.round(rawW), wa.width))
  const h = Math.max(120, Math.min(Math.round(rawH), wa.height))

  if (canFloat && w <= 520 && h <= 160) {
    return clampBoundsToWorkArea(
      {
        x: Math.round(wa.x + (wa.width - w) / 2),
        y: Math.round(wa.y + 12),
        width: w,
        height: h,
      },
      wa,
    )
  }

  return clampBoundsToWorkArea(
    {
      x: Math.round(wa.x + (wa.width - w) / 2),
      y: Math.round(wa.y + Math.max(0, (wa.height - h) / 2)),
      width: w,
      height: h,
    },
    wa,
  )
}

/**
 * @param {string} desktopRoot
 * @returns {import("electron").NativeImage}
 */
function defaultTrayIcon(desktopRoot) {
  if (process.platform === "darwin") {
    const templatePath = path.join(desktopRoot, "assets", "tray-iconTemplate.png")

    if (fs.existsSync(templatePath)) {
      const img = nativeImage.createFromPath(templatePath)

      if (!img.isEmpty()) {
        img.setTemplateImage(true)

        return img
      }
    }
  }

  const candidates = [
    path.join(desktopRoot, "assets", "tray-icon.png"),
    path.resolve(desktopRoot, "../..", "brand", "logo", "png", "favicon-32.png"),
  ]

  for (const iconPath of candidates) {
    if (fs.existsSync(iconPath)) {
      return nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 })
    }
  }

  return nativeImage.createFromDataURL(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAHklEQVR42mNgGAWjYBSMglEwCkbBKBgFo2AUjAIAAAYAABAAAY3n2mUAAAAASUVORK5CYII=",
  )
}

/**
 * @returns {boolean}
 */
function isMacTranslocated() {
  if (process.platform !== "darwin") return false

  return (
    process.env.OPENBELT_SIMULATE_TRANSLOCATION === "1" ||
    process.execPath.includes("/AppTranslocation/")
  )
}

/**
 * @param {unknown} raw
 * @returns {number | null}
 */
function parseClickAt(raw) {
  const clickAt = Number(raw)

  return Number.isFinite(clickAt) && Math.abs(Date.now() - clickAt) <= 30_000 ? clickAt : null
}

/**
 * @param {unknown} raw
 * @returns {import("electron").Point | null}
 */
function parseClickCenter(raw) {
  if (!raw || typeof raw !== "object") return null

  const obj = /** @type {{ x?: unknown; y?: unknown }} */ (raw)
  const x = Number(obj.x)
  const y = Number(obj.y)

  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

/** @type {Record<string, string>} */
const TRAY_DOT_PALETTE = {
  green: "#22c55e",
  amber: "#f59e0b",
  red: "#ef4444",
  blue: "#3b82f6",
  purple: "#a855f7",
}

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
function resolveTrayDotColor(raw) {
  if (raw === null || raw === undefined || raw === "" || raw === false) return null

  if (typeof raw !== "string") return null

  const trimmed = raw.trim().toLowerCase()

  if (trimmed in TRAY_DOT_PALETTE) return TRAY_DOT_PALETTE[trimmed] ?? null

  return /^#[0-9a-f]{6}$/.test(trimmed) ? trimmed : null
}

/**
 * Overlay an anti-aliased status dot onto a tray icon's BGRA bitmap.
 * @param {import("electron").NativeImage} baseIcon
 * @param {string | null} dotHex
 * @returns {import("electron").NativeImage}
 */
function composeTrayIcon(baseIcon, dotHex) {
  if (!dotHex) return baseIcon

  const size = baseIcon.getSize()
  const width = Math.max(18, size.width || 18)
  const height = Math.max(18, size.height || 18)

  const sized =
    size.width === width && size.height === height ? baseIcon : baseIcon.resize({ width, height })

  const buf = Buffer.from(sized.toBitmap())

  if (buf.length < width * height * 4) return baseIcon

  const r = Number.parseInt(dotHex.slice(1, 3), 16)
  const g = Number.parseInt(dotHex.slice(3, 5), 16)
  const b = Number.parseInt(dotHex.slice(5, 7), 16)
  const radius = Math.max(3, Math.round(Math.min(width, height) * 0.24))
  const rim = radius + 1.2
  const cx = width - radius - 1
  const cy = height - radius - 1

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)

      if (dist > rim + 0.75) continue

      const idx = (y * width + x) * 4

      // Soft dark rim around the colored dot keeps it legible on both light and dark bars.
      const fillAlpha = Math.max(0, Math.min(1, radius + 0.5 - dist))
      const rimAlpha = Math.max(0, Math.min(1, rim + 0.5 - dist))

      const srcR = fillAlpha > 0 ? Math.round(r * fillAlpha + 16 * (1 - fillAlpha)) : 16
      const srcG = fillAlpha > 0 ? Math.round(g * fillAlpha + 16 * (1 - fillAlpha)) : 16
      const srcB = fillAlpha > 0 ? Math.round(b * fillAlpha + 16 * (1 - fillAlpha)) : 16
      const srcA = rimAlpha

      const dstB = buf[idx] ?? 0
      const dstG = buf[idx + 1] ?? 0
      const dstR = buf[idx + 2] ?? 0
      const dstA = (buf[idx + 3] ?? 0) / 255

      const outA = srcA + dstA * (1 - srcA)

      if (outA <= 0) continue

      // Electron nativeImage bitmaps are premultiplied BGRA.
      const outB = Math.round(srcB * srcA + dstB * (1 - srcA))
      const outG = Math.round(srcG * srcA + dstG * (1 - srcA))
      const outR = Math.round(srcR * srcA + dstR * (1 - srcA))

      buf[idx] = Math.min(255, outB)
      buf[idx + 1] = Math.min(255, outG)
      buf[idx + 2] = Math.min(255, outR)
      buf[idx + 3] = Math.min(255, Math.round(outA * 255))
    }
  }

  return nativeImage.createFromBitmap(buf, { width, height })
}

/**
 * Global cursor point, with a Hyprland fallback on Linux Wayland where Electron reports (0, 0).
 * @returns {import("electron").Point}
 */
function getCursorPoint() {
  const pt = screen.getCursorScreenPoint()

  if (
    process.platform === "linux" &&
    pt.x === 0 &&
    pt.y === 0 &&
    Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE)
  ) {
    try {
      const out = execFileSync("hyprctl", ["cursorpos", "-j"], {
        encoding: "utf8",
        timeout: 150,
      })

      const parsed = JSON.parse(out)

      if (typeof parsed?.x === "number" && typeof parsed?.y === "number") {
        return { x: Math.round(parsed.x), y: Math.round(parsed.y) }
      }
    } catch {}
  }

  return pt
}

module.exports = {
  CAPABILITY_LABELS,
  parseArgValue,
  parseProtocolUrl,
  safeOrigin,
  workspaceOriginOf,
  displayOf,
  clampBoundsToDisplays,
  clampPopoverSize,
  computePopoverBounds,
  normalizeAppPath,
  computeTargetBounds,
  defaultTrayIcon,
  resolveTrayDotColor,
  composeTrayIcon,
  getCursorPoint,
  isMacTranslocated,
  parseClickAt,
  parseClickCenter,
}
