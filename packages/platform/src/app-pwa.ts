// Per-app PWA assets on an app's own host (<app>--<workspace>): manifest, rendered PNG tile icons,
// standalone launch entry (/_app) and the compact install page (/_install) opened from the app panel.
// Every app lives on its own origin so installing an app works even when the workspace PWA (scope "/")
// is already installed, and each installed app keeps its own icon, window and browser isolation.
import { createHash } from "node:crypto"
import { crc32, deflateSync } from "node:zlib"
import baseCss from "../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../brand/css/components.css" with { type: "text" }
import tokensCss from "../../../brand/css/tokens.css" with { type: "text" }
import { appIconSvg } from "./app-icons.ts"
import { nameOfSlug } from "./cards.ts"
import { colorOfName } from "./colors.ts"
import { escape } from "./home.ts"
import { INSTALL_GUIDE_CSS, INSTALL_GUIDE_PATHS } from "./install.ts"
import type { Theme } from "./model.ts"
import { THEME_DATA, THEME_SCRIPT } from "./theme.ts"

export type AppPwaInfo = {
  readonly slug: string
  readonly description: string
  readonly color: string
  readonly iconName: string | null
  readonly workspace: string
}

export const APP_PWA_HEAD = `<link rel="manifest" href="/_pwa/manifest.webmanifest" crossorigin="use-credentials"><link rel="apple-touch-icon" href="/_pwa/icon-180.png">`

const ICON_CACHE_MAX = 256

const iconCache = new Map<string, Uint8Array>()

/** Display name for an installed app, from its slug ("expense-tracker" → "Expense tracker"). */
const appDisplayName = (slug: string) => nameOfSlug(slug)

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
  const glyphKey = info.iconName ?? `letter:${(info.slug.charAt(0) || "A").toUpperCase()}`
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
    const ch = (info.slug.charAt(0) || "A").toUpperCase()

    parsePath(LETTER_PATHS.get(ch) ?? LETTER_PATHS.get("A") ?? "", segments)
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
    .update(`${info.color}|${info.iconName ?? info.slug.charAt(0).toUpperCase()}`)
    .digest("hex")
    .slice(0, 12)

/** Web App Manifest for an individual app on its own origin (<app>--<workspace>). */
export const appManifestJson = (info: AppPwaInfo) => {
  const name = appDisplayName(info.slug)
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
  width: min(400px, 100%);
  padding: 24px;
  background: var(--openbelt-color-neutral);
  color: var(--openbelt-color-primary);
  border: 1px solid var(--openbelt-color-border);
  border-radius: var(--openbelt-radius-lg);
  font: var(--openbelt-type-body-md);
}
.pwa-install-guide header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 20px;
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
  overflow-wrap: anywhere;
}
.pwa-install-guide :where(button:not(.btn)) {
  cursor: pointer;
  font: var(--openbelt-type-label);
  padding: 10px 12px;
  border-radius: var(--openbelt-radius-sm);
  border: 1px solid var(--openbelt-color-border);
  background: var(--openbelt-color-neutral);
  color: var(--openbelt-color-primary);
}
.pwa-install-guide button:focus-visible,
.pwa-install-guide a:focus-visible {
  outline: 2px solid var(--openbelt-color-primary);
  outline-offset: 3px;
}
.pwa-install-guide button:disabled {
  opacity: 0.4;
  cursor: default;
}
.pwa-install-guide .install-close {
  min-width: 44px;
  min-height: 44px;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: var(--openbelt-color-muted);
  font-size: 24px;
  line-height: 24px;
  flex: none;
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
`

const APP_INSTALL_SCRIPT = `(() => {
  const mode = matchMedia("(display-mode: standalone)");
  if (mode.matches || navigator.standalone === true) {
    location.replace("/_app");
    return;
  }
  const cfg = JSON.parse(document.getElementById("install-config").textContent);
  const titleEl = document.getElementById("pwa-install-title");
  const body = document.querySelector(".install-body");
  const footer = document.querySelector(".pwa-install-guide > footer");
  const previous = document.querySelector(".install-previous");
  const next = document.querySelector(".install-next");
  const progress = document.querySelector(".install-progress");
  const closeBtn = document.querySelector(".install-close");
  const ua = navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const mobile = ios || /Android/.test(ua);
  const macSafari = !ios && /Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Brave|Firefox/.test(ua);
  const firefox = /Firefox/.test(ua);
  const paths = ${JSON.stringify(INSTALL_GUIDE_PATHS)};
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const icon = (name) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + paths[name] + '"/></svg>';
  const pointer = '<svg class="guide-pointer" viewBox="0 0 32 44"><path d="M12 3H20V25H29L16 41L3 25H12Z"/></svg>';
  const checkSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>';
  const downloadSvg = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg>';
  const iosSteps = [
    ["Open the Safari menu", "Tap ••• at the bottom right. Share already in your toolbar? Tap it and skip ahead."],
    ["Tap Share", "Choose Share at the top of the menu."],
    ["Add to Home Screen", "Tap the + action along the bottom of the share sheet."],
    ["Tap Add", "Leave Open as Web App on, then tap Add. Launch " + cfg.name + " from its new icon."],
  ];
  let nativePrompt = null;
  let installed = false;
  let busy = false;
  let step = 0;

  titleEl.textContent = mobile ? "Add " + cfg.name + " to your Home Screen" : "Install " + cfg.name;

  function leave() {
    const dest = installed ? "/_app" : cfg.frameHref;
    if (window.opener) {
      window.close();
      setTimeout(() => {
        if (!window.closed) location.href = dest;
      }, 150);
    } else {
      location.href = dest;
    }
  }

  function showStep(value) {
    step = value;
    body.querySelector(".install-phone").dataset.step = String(step);
    body.querySelector(".install-instruction strong").textContent = iosSteps[step][0];
    body.querySelector(".install-instruction p").textContent = iosSteps[step][1];
    previous.disabled = step === 0;
    next.textContent = step === iosSteps.length - 1 ? "Done" : "Next";
    progress.textContent = (step + 1) + " of " + iosSteps.length;
    body.querySelectorAll(".install-dots button").forEach((dot, i) => {
      dot.dataset.complete = String(i <= step);
      dot.setAttribute("aria-current", i === step ? "step" : "false");
    });
  }

  function phoneMarkup() {
    const row = (name, label, extra) => '<div class="guide-menu-row' + (extra || "") + '">' + icon(name) + label + (extra ? pointer : "") + "</div>";
    const action = (name, label, target) => '<div class="guide-action' + (target ? " guide-target" : "") + '"><span class="guide-action-circle">' + icon(name) + "</span>" + label + (target ? pointer : "") + "</div>";
    const keys = ["qwertyuiop", "asdfghjkl", "⇧zxcvbnm⌫"].map((k) => "<div>" + [...k].map((ch) => "<i>" + ch + "</i>").join("") + "</div>").join("");
    const safeName = esc(cfg.name);
    const safeIcon = esc(cfg.iconSrc);
    return '<div class="install-stage"><div class="install-phone" aria-hidden="true">'
      + '<div class="guide-status"><b>9:41</b><i class="guide-island"></i><span>•••</span></div>'
      + '<div class="guide-page"><div class="guide-app-preview"><img class="guide-app-icon" src="' + safeIcon + '" alt=""><strong>' + safeName + '</strong><div class="guide-bars"><i></i><i></i><i></i></div></div></div>'
      + '<div class="guide-toolbar"><span>‹</span><span class="guide-host"></span><span class="guide-menu-button guide-target">•••' + pointer + "</span></div>"
      + '<div class="guide-safari-menu">' + row("share", "Share", " guide-share guide-target") + row("book", "Add to Bookmarks") + row("list", "Add Bookmark to…") + '<div class="guide-menu-row guide-menu-divider"><span>+</span>New Tab</div>' + row("box", "New Private Tab")
      + '<div class="guide-menu-bottom"><span>' + icon("book") + "<small>Bookmarks</small></span><span>" + icon("tabs") + "<small>All Tabs</small></span></div></div>"
      + '<div class="guide-sheet"><div class="guide-share-head"><img class="guide-app-icon" src="' + safeIcon + '" alt=""><div><strong>' + safeName + '</strong><small class="guide-host"></small><span class="guide-options">Options ›</span></div></div>'
      + '<div class="guide-contacts">' + "<div><i></i><small>Contact</small></div>".repeat(4) + "</div>"
      + '<div class="guide-apps">' + [["wifi", "AirDrop"], ["note", "Messages"], ["mail", "Mail"], ["list", "Notes"]].map(([name, label], i) => '<div><i class="guide-app-' + i + '">' + icon(name) + "</i><small>" + label + "</small></div>").join("") + "</div>"
      + '<div class="guide-actions">' + action("note", "Copy") + action("book", "Add Bookmark") + action("home", "Add to Home Screen", true) + action("list", "Edit Actions") + "</div></div>"
      + '<div class="guide-confirm"><div class="guide-confirm-head"><span class="guide-cancel">×</span><strong>Add to Home Screen</strong><b class="guide-target">Add' + pointer + "</b></div>"
      + '<div class="guide-name"><img class="guide-app-icon" src="' + safeIcon + '" alt=""><div><span class="guide-name-text"><i class="guide-caret"></i></span><small class="guide-url"></small></div></div>'
      + '<div class="guide-webapp"><span>Open as Web App</span><i class="guide-switch"></i></div>'
      + '<p class="guide-confirm-note">An icon will be added to your Home Screen so you can open it quickly.</p>'
      + '<div class="guide-keyboard">' + keys + '<div><i>123</i><i class="guide-space">space</i><i class="guide-key-done">✓</i></div></div></div>'
      + '</div></div><div class="install-instruction" aria-live="polite"><strong></strong><p></p></div><div class="install-dots"></div>';
  }

  function stepList(items) {
    return '<ol class="install-steps">' + items.map(([ic, title, detail]) =>
      "<li><span>" + icon(ic) + "</span><div><strong>" + esc(title) + "</strong><p>" + esc(detail) + "</p></div></li>"
    ).join("") + "</ol>";
  }

  function render() {
    if (installed) {
      body.innerHTML =
        '<div class="done" role="status">' + checkSvg + "<span>" + esc(cfg.name) + " is installed on this device.</span></div>" +
        '<div class="install-actions"><a class="btn btn-primary" href="/_app">Open ' + esc(cfg.name) + "</a>" +
        (window.opener ? '<button type="button" class="btn btn-ghost" id="close-btn">Close window</button>' : "") +
        "</div>";
      body.querySelector("#close-btn")?.addEventListener("click", leave);
      footer.hidden = true;
      return;
    }

    if (!ios && (nativePrompt || typeof navigator.install === "function")) {
      body.innerHTML =
        stepList([
          ["home", "Runs in its own window", "Launch " + cfg.name + " from your Dock, taskbar or app launcher."],
        ]) +
        '<div class="install-actions">' +
        '<button type="button" class="btn btn-primary" id="install-btn"' + (busy ? ' disabled aria-busy="true"' : "") + ">" +
        downloadSvg + (busy ? "Installing…" : "Install " + esc(cfg.name)) + "</button>" +
        '<a class="btn btn-ghost" href="/_app">Open in browser instead</a>' +
        "</div>";
      body.querySelector("#install-btn")?.addEventListener("click", triggerInstall);
      footer.hidden = true;
      return;
    }

    if (ios) {
      body.innerHTML = phoneMarkup();
      body.querySelectorAll(".guide-host").forEach((node) => { node.textContent = location.host; });
      body.querySelector(".guide-name-text").prepend(cfg.name);
      body.querySelector(".guide-url").textContent = location.origin;
      body.querySelectorAll(".install-phone .guide-target").forEach((target, i) => target.addEventListener("click", () => {
        if (step === i && i < iosSteps.length - 1) showStep(i + 1);
      }));
      const dots = body.querySelector(".install-dots");
      iosSteps.forEach(([title], i) => {
        const dot = document.createElement("button");
        dot.type = "button";
        dot.setAttribute("aria-label", "Step " + (i + 1) + ": " + title);
        dot.addEventListener("click", () => showStep(i));
        dots.append(dot);
      });
      footer.hidden = false;
      previous.hidden = progress.hidden = false;
      showStep(step);
      return;
    }

    if (macSafari) {
      body.innerHTML = stepList([
        ["share", "Choose File → Add to Dock", "Or click the Share button in Safari's toolbar and choose Add to Dock."],
        ["check", "Click Add", "Then launch " + cfg.name + " from your Dock, Launchpad or Spotlight."],
      ]);
    } else if (firefox) {
      body.innerHTML = stepList([
        ["home", "Open in Chrome, Edge or Safari", "Desktop app installation isn't supported in this browser on this OS."],
        ["check", "Or open directly", "You can still use " + cfg.name + " full-screen in a browser tab."],
      ]) + '<div class="install-actions"><a class="btn btn-secondary" href="/_app">Open ' + esc(cfg.name) + "</a></div>";
    } else {
      body.innerHTML = stepList([
        ["home", "Open your browser menu", "Choose Install " + cfg.name + " or Add to Home Screen."],
        ["check", "Confirm installation", "Then launch " + cfg.name + " from its app icon."],
      ]);
    }
    footer.hidden = false;
    previous.hidden = progress.hidden = true;
    next.textContent = "Done";
  }

  async function triggerInstall() {
    if (busy) return;
    busy = true;
    render();
    try {
      if (nativePrompt) {
        const prompt = nativePrompt;
        nativePrompt = null;
        await prompt.prompt();
        const choice = await prompt.userChoice;
        if (choice && choice.outcome === "accepted") installed = true;
      } else if (typeof navigator.install === "function") {
        await navigator.install({
          manifest: location.origin + "/_pwa/manifest.webmanifest",
          manifestId: location.origin + "/",
        });
        installed = true;
      }
    } catch {}
    busy = false;
    render();
  }

  previous.addEventListener("click", () => showStep(Math.max(0, step - 1)));
  next.addEventListener("click", () => {
    if (!ios || step === iosSteps.length - 1) leave();
    else showStep(step + 1);
  });
  closeBtn.addEventListener("click", leave);

  addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    if (!ios) {
      nativePrompt = event;
      render();
    }
  });
  addEventListener("appinstalled", () => {
    installed = true;
    nativePrompt = null;
    render();
  });
  render();
})();`

/** Compact standalone install page served at https://<app>--<workspace>/_install. */
export const appInstallPage = (
  info: AppPwaInfo,
  frameHref: string,
  theme: Theme = "system",
  iconToken?: string,
) => {
  const name = appDisplayName(info.slug)
  const iconHtml = appIconSvg(info.iconName) ?? escape(info.slug.charAt(0).toUpperCase())
  const v = appIconVersion(info)
  const iconSrc = `/_pwa/icon-192.png?v=${v}`

  const appleIconHref =
    iconToken === undefined
      ? `/_pwa/icon-180.png?v=${v}`
      : `/_pwa/icon-180.png?v=${v}&t=${encodeURIComponent(iconToken)}`

  const themeScript = THEME_SCRIPT.replace(THEME_DATA, JSON.stringify({ theme, form: null }))

  const configJson = JSON.stringify({
    name,
    iconSrc,
    frameHref,
  }).replaceAll("<", "\\u003c")

  return `<!doctype html>
<html lang="en" data-theme="${theme}"><head>
<script>${themeScript}</script>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Install ${escape(name)} · OpenBelt</title>
<link rel="icon" href="${iconSrc}" type="image/png">
<link rel="manifest" href="/_pwa/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="${appleIconHref}">
<style>${tokensCss}${baseCss}${componentsCss}${APP_INSTALL_CSS}</style>
</head><body>
<main class="pwa-install-guide" aria-labelledby="pwa-install-title">
  <header>
    <span class="app-tile" style="--tile:${escape(info.color)}" aria-hidden="true">${iconHtml}</span>
    <h1 id="pwa-install-title">Install ${escape(name)}</h1>
    <button type="button" class="install-close" aria-label="Close install guide">×</button>
  </header>
  <div class="install-body"></div>
  <footer>
    <button type="button" class="install-previous">Back</button>
    <span class="install-progress"></span>
    <button type="button" class="install-next">Next</button>
  </footer>
</main>
<script type="application/json" id="install-config">${configJson}</script>
<script>${APP_INSTALL_SCRIPT}</script>
</body></html>`
}
