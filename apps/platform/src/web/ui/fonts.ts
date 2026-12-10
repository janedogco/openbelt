import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import fontsCssSource from "../../../../../brand/fonts/fonts.css" with { type: "text" }

const loadFont = (file: string) => {
  const bytes = new Uint8Array(
    readFileSync(new URL(`../../../../../brand/fonts/${file}`, import.meta.url)),
  )

  const version = createHash("sha256").update(bytes).digest("hex").slice(0, 12)

  return { file, path: `/_fonts/${file}`, url: `/_fonts/${file}?v=${version}`, bytes, version }
}

const INTER = loadFont("inter.woff2")

const INTER_TIGHT = loadFont("inter-tight.woff2")

const JETBRAINS_MONO = loadFont("jetbrains-mono.woff2")

const FONTS = [INTER, INTER_TIGHT, JETBRAINS_MONO] as const

const byPath = new Map(FONTS.map((font) => [font.path, font]))

/** Short hash across fonts.css and the three brand font files for PWA cache busting. */
export const FONTS_VERSION = createHash("sha256")
  .update(fontsCssSource)
  .update(FONTS.map((font) => font.version).join(":"))
  .digest("hex")
  .slice(0, 12)

/** Preload URL for the variable body font (`Inter`), immutable for its content hash. */
export const INTER_FONT_URL = INTER.url

/** Brand @font-face rules (`Inter`, `Inter Tight`, `JetBrains Mono`) rewritten to `/_fonts/`. */
export const FONTS_CSS = FONTS.reduce(
  (css, font) => css.replace(`url("${font.file}")`, `url("${font.url}")`),
  fontsCssSource,
)

export const fontsResponse = (path: string, version: string | null = null) => {
  const font = byPath.get(path)

  if (font === undefined) return null

  return HttpServerResponse.uint8Array(font.bytes, {
    contentType: "font/woff2",
    headers: {
      "cache-control":
        version === font.version ? "public, max-age=31536000, immutable" : "public, max-age=86400",
    },
  })
}
