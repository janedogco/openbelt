export const CARD = { width: 1200, height: 630 } as const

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
