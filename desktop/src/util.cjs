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
  const width = Math.max(120, Math.min(Math.round(bounds.width), wa.width))
  const height = Math.max(120, Math.min(Math.round(bounds.height), wa.height))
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
    path.resolve(desktopRoot, "..", "brand", "logo", "png", "favicon-32.png"),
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
  isMacTranslocated,
  parseClickAt,
  parseClickCenter,
}
