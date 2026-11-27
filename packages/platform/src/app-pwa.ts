// Per-app PWA assets on an app's own host (<app>--<workspace>): manifest, rendered PNG tile icons,
// standalone launch entry (/_app) and the compact install page (/_install) opened from the app panel.
// Every app lives on its own origin so installing an app works even when the workspace PWA (scope "/")
// is already installed, and each installed app keeps its own icon, window and browser isolation.
import { createHash } from "node:crypto"
import { crc32, deflateSync } from "node:zlib"
import baseCss from "../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../brand/css/components.css" with { type: "text" }
import tokensCss from "../../../brand/css/tokens.css" with { type: "text" }
import appInstallSource from "./client/app-install.browser.js" with { type: "text" }
import { renderClient } from "./client/inline.ts"
import { appIconSvg } from "./app-icons.ts"
import { nameOfSlug } from "./cards.ts"
import { colorOfName } from "./colors.ts"
import { html, rawHtml, renderHtml } from "./html.ts"
import { INSTALL_GUIDE_CSS, INSTALL_GUIDE_PATHS } from "./install.ts"
import type { DesktopBlock, Theme } from "./model.ts"
import { THEME_DATA, THEME_SCRIPT } from "./theme.ts"

export type AppPwaInfo = {
  readonly slug: string
  readonly title?: string | null
  readonly description: string
  readonly color: string
  readonly iconName: string | null
  readonly workspace: string
}

export type AppDesktopMeta = {
  readonly version: string | null
  readonly updatedBy?: string | null
  readonly desktop: DesktopBlock | null
}

export const APP_PWA_HEAD = `<link rel="manifest" href="/_pwa/manifest.webmanifest" crossorigin="use-credentials"><link rel="apple-touch-icon" href="/_pwa/icon-180.png">`

const ICON_CACHE_MAX = 256

const iconCache = new Map<string, Uint8Array>()

/** Display name for an installed app: its openbelt.json "title" when set, else from its slug ("expense-tracker" -> "Expense tracker"). */
export const appDisplayName = (slug: string, title?: string | null) =>
  title !== null && title !== undefined && title !== "" ? title : nameOfSlug(slug)

const appInitial = (info: AppPwaInfo) =>
  ((info.title && info.title.charAt(0)) || info.slug.charAt(0) || "A").toUpperCase()

/** Parse #rrggbb or hsl(h s% l%) into [r, g, b] in 0..255. */
const parseColorRgb = (color: string): readonly [number, number, number] => {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    return [
      Number.parseInt(color.slice(1, 3), 16),
      Number.parseInt(color.slice(3, 5), 16),
      Number.parseInt(color.slice(5, 7), 16),
    ]
  }

  const hsl = /^hsl\(\s*([0-9.]+)\s+([0-9.]+)%\s+([0-9.]+)%\s*\)$/i.exec(color)

  if (hsl !== null) {
    const h = Number(hsl[1])
    const s = Number(hsl[2]) / 100
    const l = Number(hsl[3]) / 100
    const a = s * Math.min(l, 1 - l)

    const ch = (n: number) => {
      const k = (n + h / 30) % 12

      return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255)
    }

    return [ch(0), ch(8), ch(4)]
  }

  return parseColorRgb(colorOfName(color))
}

const rgbToHex = ([r, g, b]: readonly [number, number, number]) =>
  `#${[r, g, b].map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, "0")).join("")}`

type Segment = readonly [number, number, number, number]

/** Sample a cubic Bézier curve into line segments. */
const cubicSegments = (
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  out: Array<Segment>,
) => {
  const steps = 12
  let px = x0
  let py = y0

  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const mt = 1 - t
    const nx = mt * mt * mt * x0 + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3
    const ny = mt * mt * mt * y0 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3

    out.push([px, py, nx, ny])
    px = nx
    py = ny
  }
}

/** Sample a quadratic Bézier curve into line segments. */
const quadSegments = (
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  out: Array<Segment>,
) => {
  const steps = 10
  let px = x0
  let py = y0

  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const mt = 1 - t
    const nx = mt * mt * x0 + 2 * mt * t * x1 + t * t * x2
    const ny = mt * mt * y0 + 2 * mt * t * y1 + t * t * y2

    out.push([px, py, nx, ny])
    px = nx
    py = ny
  }
}

const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
  const dot = ux * vx + uy * vy
  const len = Math.hypot(ux, uy) * Math.hypot(vx, vy)
  const sign = ux * vy - uy * vx < 0 ? -1 : 1

  return sign * Math.acos(Math.max(-1, Math.min(1, len > 1e-9 ? dot / len : 1)))
}

const isSvgCmd = (t: string | undefined) => t !== undefined && /^[a-zA-Z]$/.test(t)

/** Sample an SVG elliptical arc (endpoint parameterization) into line segments. */
const arcSegments = (
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  angleDeg: number,
  largeArc: number,
  sweep: number,
  x2: number,
  y2: number,
  out: Array<Segment>,
) => {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-6) return

  let rx = Math.abs(rxIn)
  let ry = Math.abs(ryIn)

  if (rx < 1e-6 || ry < 1e-6) {
    out.push([x1, y1, x2, y2])

    return
  }

  const phi = (angleDeg * Math.PI) / 180
  const cosPhi = Math.cos(phi)
  const sinPhi = Math.sin(phi)
  const dx = (x1 - x2) / 2
  const dy = (y1 - y2) / 2
  const x1p = cosPhi * dx + sinPhi * dy
  const y1p = -sinPhi * dx + cosPhi * dy
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)

  if (lambda > 1) {
    const s = Math.sqrt(lambda)

    rx *= s
    ry *= s
  }

  const rx2 = rx * rx
  const ry2 = ry * ry
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p)
  const den = rx2 * y1p * y1p + ry2 * x1p * x1p
  const factor = (largeArc === sweep ? -1 : 1) * (den > 1e-9 ? Math.sqrt(num / den) : 0)
  const cxp = (factor * rx * y1p) / ry
  const cyp = (-factor * ry * x1p) / rx
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2

  const theta1 = vecAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)

  let dTheta = vecAngle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)

  if (sweep === 0 && dTheta > 0) dTheta -= Math.PI * 2
  else if (sweep === 1 && dTheta < 0) dTheta += Math.PI * 2

  const steps = Math.max(8, Math.ceil((Math.abs(dTheta) / (Math.PI / 2)) * 8))
  let px = x1
  let py = y1

  for (let i = 1; i <= steps; i++) {
    const theta = theta1 + (dTheta * i) / steps
    const ex = rx * Math.cos(theta)
    const ey = ry * Math.sin(theta)
    const nx = cosPhi * ex - sinPhi * ey + cx
    const ny = sinPhi * ex + cosPhi * ey + cy

    out.push([px, py, nx, ny])
    px = nx
    py = ny
  }
}

/** Parse an SVG path `d` attribute into polyline segments in 24×24 coordinates. */
const parsePath = (d: string, out: Array<Segment>) => {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g)

  if (tokens === null) return

  let idx = 0
  let cmd = ""
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let lastC2x = 0
  let lastC2y = 0
  let lastQ1x = 0
  let lastQ1y = 0
  let prevCmd = ""

  const nextNum = () => Number(tokens[idx++] ?? 0)

  while (idx < tokens.length) {
    if (isSvgCmd(tokens[idx])) {
      cmd = tokens[idx++] ?? ""
    } else if (cmd === "M") {
      cmd = "L"
    } else if (cmd === "m") {
      cmd = "l"
    }

    const rel = cmd === cmd.toLowerCase()
    const upper = cmd.toUpperCase()

    if (upper === "M") {
      const nx = nextNum() + (rel ? cx : 0)
      const ny = nextNum() + (rel ? cy : 0)

      cx = nx
      cy = ny
      sx = nx
      sy = ny
      prevCmd = upper
    } else if (upper === "L") {
      const nx = nextNum() + (rel ? cx : 0)
      const ny = nextNum() + (rel ? cy : 0)

      out.push([cx, cy, nx, ny])
      cx = nx
      cy = ny
      prevCmd = upper
    } else if (upper === "H") {
      const nx = nextNum() + (rel ? cx : 0)

      out.push([cx, cy, nx, cy])
      cx = nx
      prevCmd = upper
    } else if (upper === "V") {
      const ny = nextNum() + (rel ? cy : 0)

      out.push([cx, cy, cx, ny])
      cy = ny
      prevCmd = upper
    } else if (upper === "C") {
      const x1 = nextNum() + (rel ? cx : 0)
      const y1 = nextNum() + (rel ? cy : 0)
      const x2 = nextNum() + (rel ? cx : 0)
      const y2 = nextNum() + (rel ? cy : 0)
      const nx = nextNum() + (rel ? cx : 0)
      const ny = nextNum() + (rel ? cy : 0)

      cubicSegments(cx, cy, x1, y1, x2, y2, nx, ny, out)
      lastC2x = x2
      lastC2y = y2
      cx = nx
      cy = ny
      prevCmd = upper
    } else if (upper === "S") {
      const x1 = prevCmd === "C" || prevCmd === "S" ? 2 * cx - lastC2x : cx
      const y1 = prevCmd === "C" || prevCmd === "S" ? 2 * cy - lastC2y : cy
      const x2 = nextNum() + (rel ? cx : 0)
      const y2 = nextNum() + (rel ? cy : 0)
      const nx = nextNum() + (rel ? cx : 0)
      const ny = nextNum() + (rel ? cy : 0)

      cubicSegments(cx, cy, x1, y1, x2, y2, nx, ny, out)
      lastC2x = x2
      lastC2y = y2
      cx = nx
      cy = ny
      prevCmd = upper
    } else if (upper === "Q") {
      const x1 = nextNum() + (rel ? cx : 0)
      const y1 = nextNum() + (rel ? cy : 0)
      const nx = nextNum() + (rel ? cx : 0)
      const ny = nextNum() + (rel ? cy : 0)

      quadSegments(cx, cy, x1, y1, nx, ny, out)
      lastQ1x = x1
      lastQ1y = y1
      cx = nx
      cy = ny
      prevCmd = upper
    } else if (upper === "T") {
      const x1 = prevCmd === "Q" || prevCmd === "T" ? 2 * cx - lastQ1x : cx
      const y1 = prevCmd === "Q" || prevCmd === "T" ? 2 * cy - lastQ1y : cy
      const nx = nextNum() + (rel ? cx : 0)
      const ny = nextNum() + (rel ? cy : 0)

      quadSegments(cx, cy, x1, y1, nx, ny, out)
      lastQ1x = x1
      lastQ1y = y1
      cx = nx
      cy = ny
      prevCmd = upper
    } else if (upper === "A") {
      const rx = nextNum()
      const ry = nextNum()
      const rot = nextNum()
      const large = nextNum()
      const sweep = nextNum()
      const nx = nextNum() + (rel ? cx : 0)
      const ny = nextNum() + (rel ? cy : 0)

      arcSegments(cx, cy, rx, ry, rot, large, sweep, nx, ny, out)
      cx = nx
      cy = ny
      prevCmd = upper
    } else if (upper === "Z") {
      if (Math.hypot(cx - sx, cy - sy) > 1e-6) out.push([cx, cy, sx, sy])
      cx = sx
      cy = sy
      prevCmd = upper
    } else {
      break
    }
  }
}

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag)

  return m?.[1] ?? null
}

/** Extract all stroke segments from a Lucide SVG string (24×24 viewBox). */
const svgSegments = (svg: string): Array<Segment> => {
  const out: Array<Segment> = []

  for (const [tag, kind] of svg.matchAll(
    /<(path|circle|ellipse|rect|line|polyline|polygon)\b[^>]*>/g,
  )) {
    if (kind === "path") {
      const d = attr(tag, "d")

      if (d !== null) parsePath(d, out)
    } else if (kind === "line") {
      out.push([
        Number(attr(tag, "x1") ?? 0),
        Number(attr(tag, "y1") ?? 0),
        Number(attr(tag, "x2") ?? 0),
        Number(attr(tag, "y2") ?? 0),
      ])
    } else if (kind === "circle" || kind === "ellipse") {
      const cx = Number(attr(tag, "cx") ?? 0)
      const cy = Number(attr(tag, "cy") ?? 0)
      const rx = Number(attr(tag, kind === "circle" ? "r" : "rx") ?? 0)
      const ry = Number(attr(tag, kind === "circle" ? "r" : "ry") ?? rx)
      const steps = 28

      for (let i = 0; i < steps; i++) {
        const a0 = (i / steps) * Math.PI * 2
        const a1 = ((i + 1) / steps) * Math.PI * 2

        out.push([
          cx + rx * Math.cos(a0),
          cy + ry * Math.sin(a0),
          cx + rx * Math.cos(a1),
          cy + ry * Math.sin(a1),
        ])
      }
    } else if (kind === "rect") {
      const x = Number(attr(tag, "x") ?? 0)
      const y = Number(attr(tag, "y") ?? 0)
      const w = Number(attr(tag, "width") ?? 0)
      const h = Number(attr(tag, "height") ?? 0)
      const rx = Math.min(Number(attr(tag, "rx") ?? 0), w / 2)
      const ry = Math.min(Number(attr(tag, "ry") ?? rx), h / 2)

      if (rx <= 0 && ry <= 0) {
        out.push(
          [x, y, x + w, y],
          [x + w, y, x + w, y + h],
          [x + w, y + h, x, y + h],
          [x, y + h, x, y],
        )
      } else {
        parsePath(
          `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`,
          out,
        )
      }
    } else if (kind === "polyline" || kind === "polygon") {
      const nums = (attr(tag, "points") ?? "").match(/[-+]?(?:\d*\.\d+|\d+)/g)?.map(Number) ?? []

      for (let i = 0; i + 3 < nums.length; i += 2) {
        out.push([nums[i] ?? 0, nums[i + 1] ?? 0, nums[i + 2] ?? 0, nums[i + 3] ?? 0])
      }

      if (kind === "polygon" && nums.length >= 4) {
        out.push([
          nums[nums.length - 2] ?? 0,
          nums[nums.length - 1] ?? 0,
          nums[0] ?? 0,
          nums[1] ?? 0,
        ])
      }
    }
  }

  return out
}

/** Clean geometric uppercase stroke glyphs in a 24×24 box for apps without a Lucide icon. */
const LETTER_PATHS = new Map<string, string>(
  Object.entries({
    A: "M6 19L12 5L18 19M8.2 14.5H15.8",
    B: "M7 5H13.5A3.2 3.2 0 0 1 13.5 11.4H7M7 11.4H14.2A3.8 3.8 0 0 1 14.2 19H7V5",
    C: "M17.5 8.5A6.5 7 0 1 0 17.5 15.5",
    D: "M7 5H12A6 7 0 0 1 12 19H7V5",
    E: "M17 5H7V19H17M7 12H15",
    F: "M17 5H7V19M7 12H15",
    G: "M17.5 8.5A6.5 7 0 1 0 17.5 15.5V12.5H12.5",
    H: "M7 5V19M17 5V19M7 12H17",
    I: "M9 5H15M12 5V19M9 19H15",
    J: "M15.5 5V14.5A4 4.5 0 0 1 7.5 15",
    K: "M7 5V19M17 5L8 12L17 19",
    L: "M7 5V19H17",
    M: "M6 19V5L12 14L18 5V19",
    N: "M7 19V5L17 19V5",
    O: "M12 5A6 7 0 1 0 12 19A6 7 0 1 0 12 5",
    P: "M7 19V5H13.5A4 3.8 0 0 1 13.5 12.6H7",
    Q: "M12 5A6 7 0 1 0 12 19A6 7 0 1 0 12 5M14 15.5L18.5 19.5",
    R: "M7 19V5H13.5A4 3.6 0 0 1 13.5 12.2H7M13 12.2L17.5 19",
    S: "M16.5 8A4.2 3 0 0 0 8 8C8 11.5 16.5 11.5 16.5 15.5A4.2 3.5 0 0 1 7.5 16",
    T: "M6 5H18M12 5V19",
    U: "M7 5V14A5 5 0 0 0 17 14V5",
    V: "M6 5L12 19L18 5",
    W: "M5 5L8.5 19L12 10L15.5 19L19 5",
    X: "M6.5 5L17.5 19M17.5 5L6.5 19",
    Y: "M6 5L12 12.5L18 5M12 12.5V19",
    Z: "M6.5 5H17.5L6.5 19H17.5",
    "0": "M12 5A5.5 7 0 1 0 12 19A5.5 7 0 1 0 12 5",
    "1": "M9 8.5L12.5 5V19M9 19H16",
    "2": "M7.5 8.5A4.5 3.5 0 0 1 16.5 8.5C16.5 12 7.5 15 7.5 19H17",
    "3": "M7.5 8A4.5 3 0 0 1 16 8.5A3.5 3.2 0 0 1 12 11.8A4 3.6 0 0 1 16.5 15.5A4.5 3.5 0 0 1 7.5 16",
    "4": "M15 19V5L6.5 14.5H17.5",
    "5": "M16.5 5H8.5L8 11.2A4.5 3.5 0 0 1 16.5 14.8A4.5 4.2 0 0 1 7.5 16",
    "6": "M15.5 6.5A5.5 6.5 0 0 0 7.5 13A4.5 4.5 0 1 0 16.5 14.5A4.5 4 0 0 0 7.5 14.5",
    "7": "M7 5H17L10 19",
    "8": "M12 5A3.6 3.2 0 1 0 12 11.5A3.6 3.2 0 1 0 12 5M12 11.5A4.4 3.8 0 1 0 12 19A4.4 3.8 0 1 0 12 11.5",
    "9": "M8.5 17.5A5.5 6.5 0 0 0 16.5 11A4.5 4.5 0 1 0 7.5 9.5A4.5 4 0 0 0 16.5 9.5",
  }),
)

const pngChunk = (type: string, data: Uint8Array) => {
  const body = new Uint8Array(4 + data.length)

  body.set(new TextEncoder().encode(type), 0)
  body.set(data, 4)

  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)

  view.setUint32(0, data.length)
  out.set(body, 4)
  view.setUint32(8 + data.length, crc32(body))

  return out
}

const srgbLinear = (c: number) => {
  const v = c / 255

  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

/**
 * Render an app's full-bleed square PNG icon at `size`×`size` (180, 192 or 512): its colour tile with a gentle
 * vertical gradient and its Lucide icon (or uppercase initial letter) anti-aliased in the center.
 */
export const appIconPng = (info: AppPwaInfo, size: 180 | 192 | 512): Uint8Array => {
  const initial = appInitial(info)
  const glyphKey = info.iconName ?? `letter:${initial}`
  const cacheKey = `${info.color}|${glyphKey}|${size}`
  const cached = iconCache.get(cacheKey)

  if (cached !== undefined) return cached

  const [br, bg, bb] = parseColorRgb(info.color)
  const lum = 0.2126 * srgbLinear(br) + 0.7152 * srgbLinear(bg) + 0.0722 * srgbLinear(bb)

  // On light tiles (yellow, lime) match .app-tile: a deep shade of the tile's own hue instead of white.
  const [fr, fg, fb] =
    lum > 0.42
      ? [Math.round(br * 0.22), Math.round(bg * 0.22), Math.round(bb * 0.22)]
      : [255, 255, 255]

  const svg = appIconSvg(info.iconName)
  const segments: Array<Segment> = []

  if (svg !== null) {
    segments.push(...svgSegments(svg))
  } else {
    parsePath(LETTER_PATHS.get(initial) ?? LETTER_PATHS.get("A") ?? "", segments)
  }

  // Paint into an alpha coverage buffer for the foreground strokes, then composite over the colour tile.
  const alpha = new Float32Array(size * size)
  const iconBox = size * 0.54
  const pad = (size - iconBox) / 2
  const scale = iconBox / 24
  const strokeHalf = (svg !== null ? 1.05 : 1.15) * scale

  for (const [ax0, ay0, ax1, ay1] of segments) {
    const x0 = pad + ax0 * scale
    const y0 = pad + ay0 * scale
    const x1 = pad + ax1 * scale
    const y1 = pad + ay1 * scale
    const dx = x1 - x0
    const dy = y1 - y0
    const lenSq = dx * dx + dy * dy
    const r = strokeHalf + 1.25
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r))
    const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1) + r))
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r))
    const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1) + r))

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5
      const rowOff = py * size

      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5

        const t =
          lenSq > 1e-6 ? Math.max(0, Math.min(1, ((cx - x0) * dx + (cy - y0) * dy) / lenSq)) : 0

        const dist = Math.hypot(cx - (x0 + t * dx), cy - (y0 + t * dy))
        const cov = Math.max(0, Math.min(1, strokeHalf + 0.65 - dist))

        if (cov > (alpha[rowOff + px] ?? 0)) alpha[rowOff + px] = cov
      }
    }
  }

  const rowLen = 1 + size * 3
  const raw = new Uint8Array(size * rowLen)

  for (let y = 0; y < size; y++) {
    const off = y * rowLen
    const aRow = y * size
    // Gentle top-light to bottom-shade lift (matches modern OS icon tiles without losing the chosen colour).
    const lift = 1.06 - (y / Math.max(1, size - 1)) * 0.12
    const tr = Math.min(255, Math.round(br * lift))
    const tg = Math.min(255, Math.round(bg * lift))
    const tb = Math.min(255, Math.round(bb * lift))

    raw[off] = 0

    for (let x = 0; x < size; x++) {
      const a = alpha[aRow + x] ?? 0
      const p = off + 1 + x * 3

      if (a <= 0) {
        raw[p] = tr
        raw[p + 1] = tg
        raw[p + 2] = tb
      } else {
        const inv = 1 - a

        raw[p] = Math.round(tr * inv + fr * a)
        raw[p + 1] = Math.round(tg * inv + fg * a)
        raw[p + 2] = Math.round(tb * inv + fb * a)
      }
    }
  }

  const ihdr = new Uint8Array(13)
  const hv = new DataView(ihdr.buffer)

  hv.setUint32(0, size)
  hv.setUint32(4, size)
  ihdr.set([8, 2, 0, 0, 0], 8)

  const png = new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...pngChunk("IHDR", ihdr),
    ...pngChunk("IDAT", new Uint8Array(deflateSync(raw))),
    ...pngChunk("IEND", new Uint8Array()),
  ])

  if (iconCache.size >= ICON_CACHE_MAX) {
    const oldest = iconCache.keys().next().value

    if (oldest !== undefined) iconCache.delete(oldest)
  }

  iconCache.set(cacheKey, png)

  return png
}

/** Stable short tag for an app's icon inputs so icon updates refresh manifest caches. */
export const appIconVersion = (info: AppPwaInfo) =>
  createHash("sha256")
    .update(`${info.color}|${info.iconName ?? appInitial(info)}`)
    .digest("hex")
    .slice(0, 12)

/** Web App Manifest for an individual app on its own origin (<app>--<workspace>). */
export const appManifestJson = (info: AppPwaInfo) => {
  const name = appDisplayName(info.slug, info.title)
  const v = appIconVersion(info)
  const themeColor = rgbToHex(parseColorRgb(info.color))
  const description = info.description.trim().slice(0, 200)

  const icons = [
    {
      src: `/_pwa/icon-192.png?v=${v}`,
      sizes: "192x192",
      type: "image/png",
      purpose: "any",
    },
    {
      src: `/_pwa/icon-512.png?v=${v}`,
      sizes: "512x512",
      type: "image/png",
      purpose: "any",
    },
    {
      src: `/_pwa/icon-512.png?v=${v}`,
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ]

  const base = {
    id: "/",
    name,
    short_name: name,
    start_url: "/_app",
    scope: "/",
    display: "standalone",
    theme_color: themeColor,
    icons,
  }

  return JSON.stringify(description === "" ? base : { ...base, description })
}

const APP_INSTALL_CSS = `
body {
  min-height: 100dvh;
  margin: 0;
  display: grid;
  place-items: center;
  padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  background: var(--openbelt-color-surface);
  color: var(--openbelt-color-primary);
  font: var(--openbelt-type-body-md);
}
.pwa-install-guide {
  width: min(390px, 100%);
  padding: 20px;
  background: var(--openbelt-color-neutral);
  color: var(--openbelt-color-primary);
  border: 1px solid var(--openbelt-color-border-strong);
  border-radius: 16px;
  font: var(--openbelt-type-body-md);
}
.pwa-install-guide .brand-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 14px;
}
.pwa-install-guide .brand-top-right {
  display: flex;
  align-items: center;
  gap: 6px;
}
.pwa-install-guide .eyebrow-brand {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font: 600 12px/1 var(--openbelt-font-body);
  color: var(--openbelt-color-primary);
  letter-spacing: -0.01em;
}
.pwa-install-guide .slot-mark {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  background: var(--openbelt-color-primary);
  color: var(--openbelt-color-on-primary);
  flex: none;
}
.pwa-install-guide .slot-mark svg {
  width: 10px;
  height: 10px;
  display: block;
}
.pwa-install-guide header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  margin-bottom: 18px;
  border-radius: var(--openbelt-radius-md);
  clip-path: var(--openbelt-squircle-md);
  background: var(--openbelt-color-subtle);
}
.pwa-install-guide header .app-tile {
  --size: 32px;
  border-radius: 9px;
  font-size: 15px;
  flex: none;
}
.pwa-install-guide header .app-tile > .icon {
  width: 56%;
  height: 56%;
  stroke-width: 2;
}
.pwa-install-guide h1 {
  margin: 0;
  flex: 1;
  min-width: 0;
  font: var(--openbelt-type-h5);
  letter-spacing: var(--openbelt-tracking-h5);
  overflow-wrap: anywhere;
}
.pwa-install-guide.desktop-5c header {
  width: 100%;
  padding: 12px 0 8px;
  display: grid;
  justify-items: center;
  text-align: center;
  gap: 12px;
}
.pwa-install-guide.desktop-5c header .app-tile {
  --size: 56px;
  border-radius: var(--openbelt-tile-radius);
  font-size: 24px;
}
.pwa-install-guide :where(button:not(.btn):not(.ob-btn):not(.quiet-btn)) {
  cursor: pointer;
  font: var(--openbelt-type-label);
  padding: 10px 12px;
  border-radius: var(--openbelt-radius-sm);
  border: 1px solid var(--openbelt-color-border);
  background: var(--openbelt-color-neutral);
  color: var(--openbelt-color-primary);
}
.pwa-install-guide button:focus-visible,
.pwa-install-guide a:focus-visible,
.pwa-install-guide summary:focus-visible {
  outline: 2px solid var(--openbelt-color-primary);
  outline-offset: 2px;
}
.pwa-install-guide button:disabled {
  opacity: 0.4;
  cursor: default;
}
.pwa-install-guide .install-close {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--openbelt-radius-sm);
  background: transparent;
  color: var(--openbelt-color-muted);
  font-size: 20px;
  line-height: 1;
  display: grid;
  place-items: center;
  flex: none;
}
.pwa-install-guide .install-close:hover {
  color: var(--openbelt-color-primary);
  background: var(--openbelt-color-subtle);
}
.pwa-install-guide footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-top: 24px;
}
.pwa-install-guide footer[hidden] {
  display: none;
}
.pwa-install-guide footer > .install-previous[hidden] ~ .install-next {
  margin-left: auto;
}
.pwa-install-guide .install-next {
  background: var(--openbelt-color-action);
  color: var(--openbelt-color-on-action);
  border-color: var(--openbelt-color-action);
}
${INSTALL_GUIDE_CSS}
.guide-app-preview {
  display: grid;
  justify-items: center;
  gap: 8px;
  padding: 24px 12px 12px;
  text-align: center;
}
.guide-app-preview .guide-app-icon {
  width: 44px;
  height: 44px;
  border-radius: 11px;
}
.guide-app-preview strong {
  font-size: 11px;
  font-weight: 600;
}
.guide-app-preview .guide-bars {
  display: grid;
  gap: 6px;
  width: 100%;
  margin-top: 8px;
}
.guide-app-preview .guide-bars i {
  display: block;
  height: 18px;
  border-radius: 6px;
  background: var(--openbelt-color-neutral);
  border: 1px solid var(--openbelt-color-border);
}
.install-actions {
  display: grid;
  gap: 8px;
  margin-top: 20px;
}
.install-actions .btn {
  width: 100%;
  justify-content: center;
}
.done {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  border-radius: var(--openbelt-radius-md);
  clip-path: var(--openbelt-squircle-md);
  background: color-mix(in srgb, var(--openbelt-color-success) 12%, transparent);
  color: var(--openbelt-color-primary);
  font-weight: 500;
}
.done svg {
  width: 18px;
  height: 18px;
  color: var(--openbelt-color-success);
  flex: none;
}
.ob-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 36px;
  padding: 0 16px;
  border-radius: var(--openbelt-radius-full);
  border: 1px solid var(--openbelt-color-border-strong);
  background: var(--openbelt-color-neutral);
  color: var(--openbelt-color-primary);
  font: var(--openbelt-type-label);
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  transition: opacity 140ms ease, background-color 140ms ease;
}
.ob-btn.primary {
  background: var(--openbelt-color-primary);
  color: var(--openbelt-color-on-primary);
  border-color: var(--openbelt-color-primary);
}
.ob-btn.primary:hover {
  opacity: 0.9;
}
.ob-btn.full {
  width: 100%;
}
.ob-btn svg {
  width: 15px;
  height: 15px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.desktop-actions {
  display: grid;
  gap: 8px;
  margin-top: 14px;
}
.quiet-btn {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
  text-align: center;
  font: var(--openbelt-type-body-sm);
  color: var(--openbelt-color-muted);
  padding: 4px 0;
  cursor: pointer;
}
.quiet-btn:hover {
  color: var(--openbelt-color-primary);
}
`

const APP_INSTALL_SCRIPT = renderClient(appInstallSource, {
  __INSTALL_GUIDE_PATHS__: JSON.stringify(INSTALL_GUIDE_PATHS),
})

/** Compact standalone install page served at https://<app>--<workspace>/_install. */
export const appInstallPage = (
  info: AppPwaInfo,
  frameHref: string,
  theme: Theme = "system",
  iconToken?: string,
  desktopMeta?: AppDesktopMeta,
) => {
  const name = appDisplayName(info.slug, info.title)
  const svg = appIconSvg(info.iconName)
  const iconContent = svg === null ? appInitial(info) : rawHtml(svg)
  const v = appIconVersion(info)
  const iconSrc = `/_pwa/icon-192.png?v=${v}`

  const appleIconHref =
    iconToken === undefined
      ? `/_pwa/icon-180.png?v=${v}`
      : `/_pwa/icon-180.png?v=${v}&t=${encodeURIComponent(iconToken)}`

  const themeScript = THEME_SCRIPT.replace(THEME_DATA, JSON.stringify({ theme, form: null }))

  const configJson = JSON.stringify({
    slug: info.slug,
    workspace: info.workspace,
    name,
    iconSrc,
    frameHref,
    version: desktopMeta?.version ?? null,
    desktop: desktopMeta?.desktop ?? null,
  }).replaceAll("<", "\\u003c")

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="${theme}">
      <head>
        <script>
          ${rawHtml(themeScript)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>Install ${name} · OpenBelt</title>
        <link rel="icon" href="${iconSrc}" type="image/png" />
        <link rel="manifest" href="/_pwa/manifest.webmanifest" crossorigin="use-credentials" />
        <link rel="apple-touch-icon" href="${appleIconHref}" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(APP_INSTALL_CSS)}
        </style>
      </head>
      <body>
        <main class="pwa-install-guide" aria-labelledby="pwa-install-title">
          <div class="brand-top">
            <span class="eyebrow-brand"
              ><span class="slot-mark"
                ><svg viewBox="0 0 3 3" fill="currentColor" aria-hidden="true">
                  <path d="M0 0H3V3H0V2H2V1H0Z" /></svg></span
              >OpenBelt</span
            >
            <span class="brand-top-right">
              <button type="button" class="install-close" aria-label="Close install guide">
                ×
              </button>
            </span>
          </div>
          <header>
            <span class="app-tile" style="--tile:${info.color}" aria-hidden="true"
              >${iconContent}</span
            >
            <h1 id="pwa-install-title">${name}</h1>
          </header>
          <div class="install-body"></div>
          <footer>
            <button type="button" class="install-previous">Back</button>
            <span class="install-progress"></span>
            <button type="button" class="install-next">Next</button>
          </footer>
        </main>
        <script type="application/json" id="install-config">
          ${rawHtml(configJson)}
        </script>
        <script>
          ${rawHtml(APP_INSTALL_SCRIPT)}
        </script>
      </body>
    </html>`)
}
