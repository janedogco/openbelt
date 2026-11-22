// The colour a name gives something that has none of its own: an app (its gallery card, its link preview card) or a connection
// with no logo (its mark). Twelve hues 30° apart, so two names land on colours people can tell apart; any hue on the wheel put six of
// ten seeded apps in one purple. The same name is the same colour everywhere.

/** One of twelve hues (in degrees) for `name`, from an FNV-1a hash of it. */
export const hueOf = (name: string) => (fnv(name) % 12) * 30 + 8

const fnv = (name: string) => {
  let hash = 2166136261

  for (const ch of name) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0

  return hash
}

// A workspace's tile and a person's avatar: ten OKLCH hues, each as readable as the next in light and dark (an even
// lightness), so a list reads as ten colours, not twelve shades that lean blue and green.
const TINT_HUES = [25, 50, 80, 140, 170, 200, 245, 280, 315, 350]

/** The `style` of a workspace's tile (from its name) or a person's avatar (from their email, which outlives a rename), for TINT_CSS. */
export const tintStyle = (key: string) => `--hue:${TINT_HUES[fnv(key) % TINT_HUES.length]}`

/** tintStyle for a page's own script, where the panel draws avatars in the browser. */
export const TINT_STYLE_JS = `(key) => { let h = 2166136261; for (const ch of key) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return "--hue:" + ${JSON.stringify(TINT_HUES)}[h % ${TINT_HUES.length}] }`

/** Letters on a pale tint of the hue tintStyle gives, deep letters of the same hue; in dark, the other way round. */
export const TINT_CSS = `background: light-dark(oklch(0.93 0.05 var(--hue)), oklch(0.32 0.07 var(--hue))); color: light-dark(oklch(0.45 0.15 var(--hue)), oklch(0.86 0.1 var(--hue)));`

/** An .avatar (brand/css/components.css) with a --hue (tintStyle): its letters on its tint. Each page that draws avatars includes it. */
export const AVATAR_CSS = `.avatar[style*="--hue"] { ${TINT_CSS} }`

/** `name`'s colour as CSS, at the saturation and lightness the link preview card draws it with. */
export const colorOfName = (name: string) => `hsl(${hueOf(name)} 62% 52%)`
