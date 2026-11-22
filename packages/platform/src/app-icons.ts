// An app's icon: any Lucide icon, named in openbelt.json "icon" (lucide-static, the release brand/icons uses; ISC). The tile
// draws it white on the app's colour (brand/css/components.css .app-tile); an app without one shows its first letter.
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ICONS = join(
  dirname(fileURLToPath(import.meta.resolve("lucide-static/package.json"))),
  "icons",
)

/** Every icon's name, read once: what openbelt.json "icon" may be. */
export const APP_ICON_NAMES: ReadonlySet<string> = new Set(
  readdirSync(ICONS)
    .filter((file) => file.endsWith(".svg"))
    .map((file) => file.slice(0, -4)),
)

const drawn = new Map<string, string | null>()

/** The icon's `<svg>`, for the tile to hold as it is; null for a name Lucide doesn't have (one a later release dropped). */
export const appIconSvg = (name: string | null): string | null => {
  if (name === null || !APP_ICON_NAMES.has(name)) return null

  const known = drawn.get(name)

  if (known !== undefined) return known

  const file = readFileSync(join(ICONS, `${name}.svg`), "utf8")
  const body = file.slice(file.indexOf(">", file.indexOf("<svg")) + 1, file.lastIndexOf("</svg>"))
  const svg = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${body.replaceAll(/\s*\n\s*/g, "")}</svg>`

  drawn.set(name, svg)

  return svg
}
