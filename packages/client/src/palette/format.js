/**
 * @typedef {{
 *   readonly name: string
 *   readonly href: string
 *   readonly title?: string | null
 *   readonly color: string
 *   readonly icon?: string
 *   readonly description?: string
 *   readonly shot?: string
 *   readonly owner?: string
 *   readonly people?: number
 *   readonly updated?: string
 * }} PaletteAppEntry
 *
 * @typedef {{
 *   readonly q: string
 *   readonly apps: ReadonlyArray<PaletteAppEntry>
 *   readonly used: ReadonlyArray<PaletteAppEntry>
 *   readonly pages: ReadonlyArray<{ readonly name: string; readonly href: string; readonly glyph: string }>
 *   readonly switcher: string
 * }} PaletteSearchResult
 *
 * @typedef {{
 *   readonly color?: string
 *   readonly icon?: string
 *   readonly description?: string
 *   readonly owner: { readonly name?: string; readonly email: string }
 *   readonly live?: { readonly version: string; readonly at: string } | null
 *   readonly details?: {
 *     readonly collections: ReadonlyArray<{ readonly name: string; readonly docs: number }>
 *     readonly versions: ReadonlyArray<{ readonly version: string; readonly deployedAt: string; readonly by: string }>
 *     readonly logs: ReadonlyArray<{ readonly level: string; readonly at: string; readonly message: string }>
 *     readonly usage: {
 *       readonly windows: {
 *         readonly "7": { readonly people: number; readonly opens: number }
 *         readonly "30": { readonly people: number; readonly opens: number; readonly runs: number; readonly failed: number }
 *       }
 *     }
 *   }
 * }} PalettePanelData
 *
 * @typedef {{
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "app"
 *   readonly app: PaletteAppEntry
 *   title: string
 *   readonly href: string
 *   readonly words?: string
 * } | {
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "go"
 *   title: string
 *   readonly href: string
 *   readonly glyph: string
 *   readonly words?: string
 * } | {
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "panel"
 *   readonly id: string
 *   title: string
 *   readonly glyph: string
 *   readonly words?: string
 * } | {
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "theme"
 *   readonly value: string
 *   title: string
 *   readonly glyph: string
 *   readonly words?: string
 * } | {
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "full" | "copy"
 *   title: string
 *   readonly glyph: string
 *   readonly words?: string
 * }} PaletteRow
 *
 * @typedef {{
 *   q: string
 *   rows: PaletteRow[]
 *   at: number
 *   asked: number
 *   found: PaletteSearchResult | null
 *   home: PaletteSearchResult | null
 *   panel: PalettePanelData | null
 *   panelAsked: boolean
 *   busy: number | null
 * }} PaletteState
 */

/** @type {Record<string, string>} */
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }

/** @param {unknown} s */
export const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ESC_MAP[c] ?? c)

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })

/** @type {ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]>} */
const UNITS = [
  ["year", 31536000],
  ["month", 2592000],
  ["week", 604800],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
]

/** @param {string | undefined} iso */
export const ago = (iso) => {
  if (!iso) return ""

  const s = (new Date(iso).getTime() - Date.now()) / 1000

  for (const [u, n] of UNITS) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u)

  return "just now"
}

/** @param {{ readonly name: string; readonly title?: string | null | undefined; readonly color: string; readonly icon?: string | undefined }} a */
export const tile = (a) =>
  '<span class="app-tile" style="--tile:' +
  esc(a.color) +
  '" aria-hidden="true">' +
  (a.icon || esc((a.title || a.name).charAt(0))) +
  "</span>"

/** @param {string} k */
export const kbd = (k) => '<span class="kbd">' + k + "</span>"

/**
 * @param {PalettePanelData | null} panel
 * @param {string} id
 */
export const panelValue = (panel, id) => {
  if (!panel || !panel.details) return ""

  /**
   * @param {number} x
   * @param {string} one
   * @param {string} many
   */
  const n = (x, one, many) => x + " " + (x === 1 ? one : many)

  if (id === "data") return n(panel.details.collections.length, "collection", "collections")

  if (id === "history") return n(panel.details.versions.length, "version", "versions")

  if (id === "logs") {
    const e = panel.details.logs.filter((l) => l.level === "error").length

    return e ? n(e, "error", "errors") : "No errors"
  }

  if (id === "stats") {
    const p = panel.details.usage.windows["7"].people

    return p ? n(p, "person", "people") + " this week" : "No opens this week"
  }

  if (id === "about") return panel.live ? "Live " + esc(ago(panel.live.at)) : "Not live yet"

  return ""
}
