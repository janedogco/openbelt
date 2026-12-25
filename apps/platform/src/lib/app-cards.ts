export const CARD = { width: 1200, height: 630 } as const

export const GALLERY_SHOT_FORMAT = 7

export type GalleryTileKind = "landscape" | "square" | "portrait"

export type GalleryTileSpec = {
  readonly kind: GalleryTileKind
  readonly aspectRatio: string
  readonly width: number
  readonly height: number
  readonly scale: number
}

const GALLERY_TILES: Readonly<Record<GalleryTileKind, GalleryTileSpec>> = {
  landscape: { kind: "landscape", aspectRatio: "16 / 10", width: 1280, height: 800, scale: 1.5 },
  square: { kind: "square", aspectRatio: "1 / 1", width: 720, height: 720, scale: 1.5 },
  portrait: { kind: "portrait", aspectRatio: "3 / 4", width: 480, height: 640, scale: 2 },
}

const GALLERY_TILE_RING: ReadonlyArray<GalleryTileKind> = ["landscape", "square", "portrait"]

const tileHash = (name: string) => {
  let hash = 2166136261

  for (const ch of name) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619)

  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x85ebca6b)
  hash ^= hash >>> 13
  hash = Math.imul(hash, 0xc2b2ae35)
  hash ^= hash >>> 16

  return hash >>> 0
}

/** Deterministic editorial gallery tile shape and capture viewport for `appName`. */
export const galleryTileOf = (appName: string): GalleryTileSpec =>
  GALLERY_TILES[GALLERY_TILE_RING[tileHash(appName) % GALLERY_TILE_RING.length] ?? "landscape"]

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  )

/** A slug as a name: dashes to spaces, the first letter capitalised ("lunch-votes" → "Lunch votes"). */
export const nameOfSlug = (slug: string) => {
  const spaced = slug.replaceAll("-", " ")

  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/**
 * The app's line under its title: without the title again when the line starts with it ("Koa's Numberblocks: Add them up. Tap…"
 * under the title "Koa's Numberblocks: Add them up" is "Tap…"), and as it is when that would leave nothing.
 */
export const aboutOf = (title: string, description: string) => {
  const line = description.trim()
  const head = title.trim()

  if (head === "" || !line.toLowerCase().startsWith(head.toLowerCase())) return line

  const rest = line.slice(head.length).replace(/^[\s.:;,!?\u2013\u2014-]+/, "")

  return rest === "" ? line : rest
}

/** The page a link previewer gets: Open Graph and X tags, nothing else (it never runs the app). */
export const cardTags = (card: {
  readonly url: string
  readonly title: string
  readonly description: string
  readonly image: string | null
}) => {
  const tag = (property: string, content: string) =>
    `<meta property="${property}" content="${escape(content)}">`

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(card.title)}</title>
<meta name="description" content="${escape(card.description)}">
${tag("og:site_name", "OpenBelt")}
${tag("og:type", "website")}
${tag("og:title", card.title)}
${tag("og:description", card.description)}
${card.url === "" ? "" : tag("og:url", card.url)}
${
  card.image === null
    ? '<meta name="twitter:card" content="summary">'
    : `${tag("og:image", card.image)}
${tag("og:image:type", "image/jpeg")}
${tag("og:image:width", String(CARD.width))}
${tag("og:image:height", String(CARD.height))}
${tag("og:image:alt", card.title)}
<meta name="twitter:card" content="summary_large_image">`
}
</head><body></body></html>
`
}
