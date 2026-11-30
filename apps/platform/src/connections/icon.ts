import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { getDomain } from "tldts"
import { iconProblem } from "../lib/icons.ts"
import { holdingTimeout } from "@openbelt/runtime/wait"
import { lookedUp, type Reach, urlProblem } from "./upstream.ts"

/**
 * The icon a connection added by address gets when we have no logo for it, found with no token: the icons its server card lists
 * (/.well-known/mcp/server-card.json, else /.well-known/mcp.json), else its website's: the MCP host's home page, then its registrable
 * domain's (mcp.apify.com, then apify.com; never vercel.app for someone.vercel.app). An SVG first, else the biggest image. Never
 * the domain of the server's sign-in: a server that signs in through Auth0, Clerk or WorkOS would get theirs.
 */

type FoundIcon = {
  readonly type: string
  readonly bytes: Uint8Array<ArrayBuffer>
  readonly from: string
}

const AGENT = "OpenBelt-Icons/1 (+https://openbelt.com)"

/** All of it, past which the connection keeps its letter. */
const LOOKING = Duration.seconds(6)

const EACH_MS = 4_000

/** A home page is read this far, then cut: big ones (PostHog's, Supabase's) put their icon links a megabyte in. */
const PAGE_MOST = 2_000_000

/** Narrower than this, and the domain's icon is looked at too: an mcp. host's 16 px favicon.ico loses to its website's 192 px. */
const SHARP = 64

/** Read past an icon's 64 KB: an .ico of several sizes is often bigger, and the PNG inside it isn't. */
const IMAGE_MOST = 300_000

const SniffedTypes: ReadonlyArray<readonly [string, (b: Uint8Array) => boolean]> = [
  ["image/png", (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
  ["image/jpeg", (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ["image/gif", (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46],
  [
    "image/webp",
    (b) =>
      new TextDecoder().decode(b.slice(0, 4)) === "RIFF" &&
      new TextDecoder().decode(b.slice(8, 12)) === "WEBP",
  ],
  ["image/x-icon", (b) => b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0],
  ["image/svg+xml", (b) => /<svg[\s>]/.test(new TextDecoder().decode(b.slice(0, 2000)))],
]

/** What the bytes are, whatever the server's content-type says. */
const sniff = (bytes: Uint8Array) => SniffedTypes.find(([, is]) => is(bytes))?.[0]

/** The biggest PNG an .ico holds (modern ones keep their large sizes as PNG), so it's sharp and small. */
const pngInIco = (bytes: Uint8Array<ArrayBuffer>) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = bytes.length >= 6 ? view.getUint16(4, true) : 0
  let best: { readonly width: number; readonly png: Uint8Array<ArrayBuffer> } | undefined

  for (let at = 6; at + 16 <= bytes.length && at < 6 + count * 16; at += 16) {
    const width = bytes[at] || 256
    const size = view.getUint32(at + 8, true)
    const offset = view.getUint32(at + 12, true)
    const body = bytes.subarray(offset, offset + size)

    if (sniff(body) === "image/png" && (best === undefined || width > best.width))
      best = { width, png: body }
  }

  return best?.png
}

/** How wide it is, for picking the sharpest: an SVG beats any size. */
const widthOf = (type: string, bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (type === "image/svg+xml") return Number.POSITIVE_INFINITY

  if (type === "image/png" && bytes.length >= 24) return view.getUint32(16)

  if (type === "image/gif" && bytes.length >= 8) return view.getUint16(6, true)

  if (type === "image/x-icon")
    return Math.max(
      0,
      ...Array.from({ length: bytes.length >= 6 ? view.getUint16(4, true) : 0 }, (_, i) =>
        6 + i * 16 < bytes.length ? bytes[6 + i * 16] || 256 : 0,
      ),
    )

  return 0
}

/**
 * A public URL's body, through 3 redirects at most, each hop held to the rule connections are; else none. Past `most` bytes it's
 * none, or with `cut` the first `most` bytes (a page, whose head is what's read).
 */
const fetched = Effect.fn("connectionIcon.fetched")(
  function* (first: string, reach: Reach, accept: string, most: number, cut = false) {
    let at = first

    for (let hop = 0; hop <= 3; hop++) {
      if (urlProblem(at, reach, "icon") !== undefined) return Option.none()

      if ((yield* lookedUp(at)) !== undefined) return Option.none()

      const answer = yield* Effect.tryPromise(() =>
        fetch(at, {
          redirect: "manual",
          signal: AbortSignal.timeout(EACH_MS),
          headers: { "user-agent": AGENT, accept },
        }),
      )

      const next = answer.headers.get("location")

      if (answer.status >= 300 && answer.status < 400 && next !== null) {
        yield* Effect.promise(() => answer.body?.cancel() ?? Promise.resolve())
        at = new URL(next, at).href
        continue
      }

      if (!answer.ok) {
        yield* Effect.promise(() => answer.body?.cancel() ?? Promise.resolve())

        return Option.none()
      }

      const body = yield* Effect.tryPromise(async () => {
        const chunks: Array<Uint8Array> = []
        let size = 0

        for await (const chunk of answer.body ?? new Blob([]).stream()) {
          size += chunk.byteLength

          if (size > most) {
            await answer.body?.cancel()

            if (!cut) return undefined

            chunks.push(chunk.subarray(0, chunk.byteLength - (size - most)))
            size = most
            break
          }

          chunks.push(chunk)
        }

        const out = new Uint8Array(size)
        let offset = 0

        for (const chunk of chunks) {
          out.set(chunk, offset)
          offset += chunk.byteLength
        }

        return out
      })

      return body === undefined ? Option.none() : Option.some({ at, body })
    }

    return Option.none()
  },
  Effect.catchCause(() => Effect.succeed(Option.none())),
)

/** The image at a URL as an icon can be: an .ico's PNG when it has one, and only what iconProblem takes. */
const imageAt = Effect.fn("connectionIcon.imageAt")(function* (url: string, reach: Reach) {
  const got = yield* fetched(url, reach, "image/*,*/*;q=0.5", IMAGE_MOST)

  if (Option.isNone(got)) return undefined

  const sniffed = sniff(got.value.body)
  const inner = sniffed === "image/x-icon" ? pngInIco(got.value.body) : undefined
  const [type, bytes] = inner === undefined ? [sniffed, got.value.body] : ["image/png", inner]

  if (type === undefined || iconProblem(type, bytes) !== undefined) return undefined

  return { type, bytes, from: url, width: widthOf(type, bytes) }
})

const best = (found: ReadonlyArray<(FoundIcon & { readonly width: number }) | undefined>) =>
  found
    .filter((icon) => icon !== undefined)
    .reduce<(FoundIcon & { readonly width: number }) | undefined>(
      (sharpest, icon) => (sharpest === undefined || icon.width > sharpest.width ? icon : sharpest),
      undefined,
    )

const CardIcons = Schema.Struct({
  icons: Schema.Array(
    Schema.Struct({ src: Schema.String, mimeType: Schema.optionalKey(Schema.String) }),
  ),
})

const decodeCard = Schema.decodeUnknownOption(Schema.fromJsonString(CardIcons))

/** The icons the server's card lists (SEP-1649's server card, and the older /.well-known/mcp.json), SVGs first. */
const fromCard = Effect.fn("connectionIcon.fromCard")(function* (mcp: URL, reach: Reach) {
  for (const path of ["/.well-known/mcp/server-card.json", "/.well-known/mcp.json"]) {
    const got = yield* fetched(`${mcp.origin}${path}`, reach, "application/json", 100_000)

    if (Option.isNone(got)) continue

    const card = decodeCard(new TextDecoder().decode(got.value.body))

    if (Option.isNone(card)) continue

    const srcs = card.value.icons
      .toSorted(
        (a, b) => Number(b.mimeType === "image/svg+xml") - Number(a.mimeType === "image/svg+xml"),
      )
      .flatMap((icon) =>
        URL.canParse(icon.src, got.value.at) ? [new URL(icon.src, got.value.at).href] : [],
      )
      .slice(0, 4)

    for (const src of srcs) {
      const image = yield* imageAt(src, reach)

      if (image !== undefined) return image
    }
  }

  return undefined
})

const ICON_RELS = /(^|\s)(icon|shortcut icon|apple-touch-icon|apple-touch-icon-precomposed)(\s|$)/

const attribute = (tag: string, name: string) => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)

  return match?.[1] ?? match?.[2] ?? match?.[3]
}

/** The icons a page's <link> tags name, as absolute URLs. */
const linkedIcons = (html: string, base: string) =>
  (html.match(/<link\b[^>]*>/gi) ?? []).flatMap((tag) => {
    const rel = attribute(tag, "rel")?.toLowerCase() ?? ""
    const href = attribute(tag, "href")?.replaceAll("&amp;", "&")

    return href !== undefined && ICON_RELS.test(rel) && URL.canParse(href, base)
      ? [new URL(href, base).href]
      : []
  })

/** A website's icon: what its home page links, and its /favicon.ico, the sharpest of them. */
const fromHomePage = Effect.fn("connectionIcon.fromHomePage")(function* (
  home: string,
  reach: Reach,
) {
  const page = yield* fetched(home, reach, "text/html", PAGE_MOST, true)
  const base = Option.isSome(page) ? page.value.at : home
  const html = Option.isSome(page) ? new TextDecoder().decode(page.value.body) : ""

  const urls = [
    ...new Set([
      ...linkedIcons(html, base)
        .filter((url) => url.startsWith("https://") || url.startsWith("http://"))
        .slice(0, 7),
      new URL("/favicon.ico", base).href,
    ]),
  ]

  return best(yield* Effect.forEach(urls, (url) => imageAt(url, reach)))
})

export const findIcon = Effect.fn("connectionIcon.find")(
  function* (url: string, reach: Reach) {
    const mcp = new URL(url)
    const card = yield* fromCard(mcp, reach)

    if (card !== undefined) return card

    const domain = getDomain(mcp.hostname, { allowPrivateDomains: true })

    const homes = [
      ...new Set([
        `${mcp.origin}/`,
        ...(domain === null || domain === mcp.hostname ? [] : [`https://${domain}/`]),
      ]),
    ]

    const found: Array<(FoundIcon & { readonly width: number }) | undefined> = []

    for (const home of homes) {
      const icon = yield* fromHomePage(home, reach)

      if (icon !== undefined && icon.width >= SHARP) return icon

      found.push(icon)
    }

    return best(found)
  },
  Effect.map((found): FoundIcon | undefined =>
    found === undefined ? undefined : { type: found.type, bytes: found.bytes, from: found.from },
  ),
  holdingTimeout(LOOKING),
  Effect.map(Option.getOrUndefined),
  Effect.catchCause(() => Effect.succeed(undefined)),
)
