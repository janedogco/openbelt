import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import FAVICON_SVG from "../../../../../brand/logo/favicon.svg" with { type: "text" }

/** Short content hash for cache-busting `<link rel="icon">` URLs when the favicon changes. */
export const FAVICON_VERSION = createHash("sha256").update(FAVICON_SVG).digest("hex").slice(0, 12)

export const FAVICON_URL = `/favicon.svg?v=${FAVICON_VERSION}`

/** A multi-resolution ICO wrapping PNG payloads (16px and 32px) so /favicon.ico is a real .ico, not raw SVG. */
const buildIco = (entries: ReadonlyArray<readonly [size: number, png: Uint8Array]>) => {
  const dirSize = 6 + entries.length * 16
  const total = dirSize + entries.reduce((sum, [, png]) => sum + png.length, 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)

  out.set([0, 0, 1, 0], 0)
  view.setUint16(4, entries.length, true)

  let offset = dirSize

  for (const [index, [size, png]] of entries.entries()) {
    const at = 6 + index * 16

    out[at] = size >= 256 ? 0 : size
    out[at + 1] = size >= 256 ? 0 : size
    out[at + 2] = 0
    out[at + 3] = 0
    view.setUint16(at + 4, 1, true)
    view.setUint16(at + 6, 32, true)
    view.setUint32(at + 8, png.length, true)
    view.setUint32(at + 12, offset, true)
    out.set(png, offset)
    offset += png.length
  }

  return out
}

const FAVICON_ICO = buildIco([
  [
    16,
    new Uint8Array(
      readFileSync(new URL("../../../../../brand/logo/png/favicon-16.png", import.meta.url)),
    ),
  ],
  [
    32,
    new Uint8Array(
      readFileSync(new URL("../../../../../brand/logo/png/favicon-32.png", import.meta.url)),
    ),
  ],
])

const APPLE_TOUCH_ICON_PNG = new Uint8Array(
  readFileSync(new URL("../../../../../brand/logo/png/apple-touch-icon.png", import.meta.url)),
)

/** Short content hash for cache-busting `<link rel="apple-touch-icon">` URLs when the touch icon changes. */
const APPLE_TOUCH_ICON_VERSION = createHash("sha256")
  .update(APPLE_TOUCH_ICON_PNG)
  .digest("hex")
  .slice(0, 12)

export const APPLE_TOUCH_ICON_URL = `/apple-touch-icon.png?v=${APPLE_TOUCH_ICON_VERSION}`

export const faviconResponse = (path: string, version: string | null = null) => {
  if (path === "/favicon.ico")
    return HttpServerResponse.uint8Array(FAVICON_ICO, {
      contentType: "image/x-icon",
      headers: { "cache-control": "public, max-age=86400" },
    })

  if (path === "/favicon.svg")
    return HttpServerResponse.text(FAVICON_SVG, {
      contentType: "image/svg+xml",
      headers: {
        "cache-control":
          version === FAVICON_VERSION
            ? "public, max-age=31536000, immutable"
            : "public, max-age=86400",
      },
    })

  if (path === "/apple-touch-icon.png" || path === "/apple-touch-icon-precomposed.png")
    return HttpServerResponse.uint8Array(APPLE_TOUCH_ICON_PNG, {
      contentType: "image/png",
      headers: {
        "cache-control":
          version === APPLE_TOUCH_ICON_VERSION
            ? "public, max-age=31536000, immutable"
            : "public, max-age=86400",
      },
    })

  return null
}
