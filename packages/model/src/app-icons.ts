// An app's icon: any Lucide icon, named in openbelt.json "icon" (generated from lucide-static by `bun run brand sync`; ISC).
// The tile draws it white on the app's colour (brand/css/components.css .app-tile); an app without one shows its first letter.
import icons from "./app-icons.json" with { type: "json" }

const BODIES: ReadonlyMap<string, string> = new Map(Object.entries(icons))

/** Every icon's name, read once: what openbelt.json "icon" may be. */
export const APP_ICON_NAMES: ReadonlySet<string> = new Set(BODIES.keys())

const drawn = new Map<string, string>()

/** The icon's `<svg>`, for the tile to hold as it is; null for a name Lucide doesn't have (one a later release dropped). */
export const appIconSvg = (name: string | null): string | null => {
  if (name === null) return null

  const known = drawn.get(name)

  if (known !== undefined) return known

  const body = BODIES.get(name)

  if (body === undefined) return null

  const svg = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`

  drawn.set(name, svg)

  return svg
}
