// An app's link preview cards (Open Graph images, 1200×630): drawn in the browser that takes its picture (shots.ts, check.ts),
// right after the picture, from it. Two per app: its own (name, description, picture, a colour of its own), shown to link
// previewers only when openbelt.json says "card": "public", and the private one (its workspace's name only), shown otherwise.
//
// The colour, first that gives one: openbelt.json "color", the page's <meta name="theme-color">, the colour this version had
// before (so a write that changes the picture doesn't change it), the picture's commonest strong colour, a hue from the app's
// name. The card paints a soft pastel wash and hue-matched ink from it in OKLCH (matching the gallery cards and .app-tile), while
// the colour kept for the version is the one chosen. Title and line sit centred under the brand; the title steps down through fixed
// sizes until it fits in two lines, then three, and only at the smallest is cut.
import cardsScriptSource from "@openbelt/client/cards.browser.js" with { type: "text" }
import logoCss from "../../../../brand/css/logo.css" with { type: "text" }
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { hueOf } from "../lib/colors.ts"
import type { Browser } from "playwright-core"
import wordmarkSvg from "../../../../brand/logo/openbelt.svg" with { type: "text" }

const CARD = { width: 1200, height: 630 } as const

/** What the app knows when its picture is booked; the page's own title and theme-color come from the browser. */
export type CardAsk = {
  /** The app's name (its slug): the title when its page has none, and the seed of a colour when nothing else gives one. */
  readonly app: string
  /** openbelt.json "title" when set: wins over the page's <title> on its link preview card. */
  readonly title?: string | null
  readonly workspace: string
  readonly description: string
  /** openbelt.json "color", else the colour this version was given before; null to find one. */
  readonly color: Chosen | null
}

export type Chosen = { readonly color: string; readonly source: ColorSource }

export const ColorSource = Schema.Literals(["config", "theme", "picture", "name"])

export type ColorSource = typeof ColorSource.Type

/** What a card's page says it chose (window.card). */
const Made = Schema.Struct({
  color: Schema.String.pipe(Schema.check(Schema.isPattern(/^#[0-9a-f]{6}$/))),
  source: ColorSource,
})

/** What the card's page script is told. */
type PageAsk = {
  readonly color: string | null
  readonly source: ColorSource | null
  readonly picture: boolean
  /** The hue the name gives (colors.ts), when nothing else gives a colour. */
  readonly hue: number
}

/** The cards a picture's browser drew, or why it drew none. */
export type CardsDrawn =
  | { readonly kind: "drawn"; readonly cards: Cards }
  | { readonly kind: "none"; readonly why: string }

export type Cards = {
  readonly card: Uint8Array
  readonly private: Uint8Array
  readonly title: string
  readonly color: string
  readonly source: ColorSource
}

const FONTS = join(import.meta.dir, "../../../../brand/fonts")

let fontFaces: string | undefined

/** Inter Tight and JetBrains Mono as data: URLs, so the card's page loads nothing. */
const fonts = () =>
  (fontFaces ??= [
    ["Inter Tight", "inter-tight.woff2", "500 800"],
    ["JetBrains Mono", "jetbrains-mono.woff2", "400 600"],
  ]
    .map(
      ([family, file, weight]) =>
        `@font-face{font-family:"${family}";font-weight:${weight};src:url(data:font/woff2;base64,${readFileSync(join(FONTS, file ?? "")).toBase64()}) format("woff2")}`,
    )
    .join("\n"))

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  )

const WORDMARK = wordmarkSvg
  .replace(/<title>[^<]*<\/title>/, "")
  .replace("<svg ", '<svg class="brand-logo" aria-hidden="true" ')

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

const STYLE = `${logoCss}
*{box-sizing:border-box;margin:0}
html,body{width:${CARD.width}px;height:${CARD.height}px;overflow:hidden}
body{font-family:"Inter Tight",sans-serif;position:relative;color:oklch(from var(--app) 0.30 min(c, 0.11) h);background:linear-gradient(145deg,oklch(from var(--app) 0.895 min(c, 0.068) h),oklch(from var(--app) 0.935 min(c, 0.052) h))}
.ripbox{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.ripbox::before{content:"";position:absolute;right:-220px;bottom:-440px;width:1120px;height:1120px;border-radius:50%;corner-shape:round;background:radial-gradient(circle,rgb(255 255 255 / 0.52) 0 30%,rgb(255 255 255 / 0.30) 30% 50%,rgb(255 255 255 / 0.14) 50% 70%,transparent 70%)}
.pad{position:absolute;z-index:2;inset:0;padding:78px 78px 60px;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:22px;max-width:600px}
.brand-logo{--logo-size:40px}
.sep{width:3px;height:41px;background:currentColor;opacity:.24;flex:none}
.workspace{font-size:34px;font-weight:650;opacity:.74;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.mid{flex:1;min-height:0;display:flex;align-items:center}
.text{width:516px}
.title{font-size:84px;font-weight:750;letter-spacing:-.03em;line-height:1.04;overflow-wrap:normal}
.title.cut{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.about{font-size:34px;font-weight:500;line-height:1.3;opacity:.78;margin-top:22px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.shot{position:absolute;z-index:1;left:650px;top:124px;width:760px;height:546px;transform:rotate(-3deg);transform-origin:left top;border-radius:18px;corner-shape:superellipse(1.3);overflow:hidden;background:#fff;box-shadow:0 24px 60px rgb(0 0 0 / 0.16),0 4px 16px rgb(0 0 0 / 0.06)}
.shot img{display:block;width:100%;height:100%;object-fit:cover;object-position:left top;filter:brightness(0.96)}
.lock{position:absolute;z-index:1;right:120px;top:50%;width:280px;height:280px;margin-top:-140px;transform:rotate(-3deg);border-radius:62px;corner-shape:superellipse(1.3);display:grid;place-items:center;background:linear-gradient(oklch(from var(--app) 0.85 min(c, 0.085) h),oklch(from var(--app) 0.78 min(c, 0.105) h));box-shadow:inset 0 2px 0 rgb(255 255 255 / 0.55),inset 0 0 0 1px oklch(from var(--app) 0.5 min(c, 0.08) h / 0.16),0 18px 44px rgb(0 0 0 / 0.12),0 4px 12px rgb(0 0 0 / 0.06);color:oklch(from var(--app) 0.33 min(c, 0.11) h)}
.lock svg{width:124px;height:124px}
`

// The page's script: the colour (when none was given) and the title's size. Its result is window.card.
const SCRIPT = cardsScriptSource

const LOCK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`

const page = (body: string, ask: PageAsk) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${fonts()}${STYLE}</style></head><body>${body}<script type="application/json" id="ask">${JSON.stringify(ask).replaceAll("<", "\\u003c")}</script><script>${SCRIPT}</script></body></html>`

const brand = (workspace: string) =>
  `<div class="brand">${WORDMARK}<i class="sep"></i><span class="workspace">${escape(workspace)}</span></div>`

/** The app's own card's page: its picture's colour comes out of it as window.card. */
const cardPage = (
  ask: CardAsk,
  title: string,
  color: Chosen | null,
  picture: Uint8Array | undefined,
) =>
  page(
    `<div class="ripbox" aria-hidden="true"></div><div class="pad">${brand(ask.workspace)}<div class="mid"><div class="text"><div class="title">${escape(title)}</div>${ask.description === "" ? "" : `<div class="about">${escape(ask.description)}</div>`}</div></div></div>${picture === undefined ? "" : `<div class="shot"><img src="data:image/webp;base64,${picture.toBase64()}"></div>`}`,
    {
      color: color?.color ?? null,
      source: color?.source ?? null,
      picture: picture !== undefined,
      hue: hueOf(ask.app),
    },
  )

/** The card a link previewer gets for an app that isn't "card": "public": its workspace's name, and a colour from the workspace's. */
const privatePage = (workspace: string) =>
  page(
    `<div class="ripbox" aria-hidden="true"></div><div class="pad">${brand(workspace)}<div class="mid"><div class="text"><div class="title">An app in ${escape(workspace)}</div><div class="about">Sign in with your ${escape(workspace)} account to open it.</div></div></div></div><div class="lock">${LOCK}</div>`,
    { color: null, source: null, picture: false, hue: hueOf(workspace) },
  )

const shoot = async (browser: Browser, html: string) => {
  const pending = browser.newContext({ serviceWorkers: "block" })
  let timedOut = false

  const context = await Promise.race([
    pending,
    new Promise<never>((_, reject) =>
      setTimeout(() => {
        timedOut = true
        reject(new Error("opening card context timed out"))
      }, 10_000),
    ),
  ]).catch((cause: unknown) => {
    if (timedOut)
      void pending.then(
        (late) => late.close().catch(() => undefined),
        () => undefined,
      )
    throw cause
  })

  try {
    await context.route("**/*", (route) => route.abort().catch(() => undefined))
    await context.addInitScript(() => {
      Object.defineProperty(globalThis, "SharedWorker", {
        value: undefined,
        writable: false,
        configurable: false,
      })
    })

    const tab = await context.newPage()

    await tab.setViewportSize({ width: CARD.width, height: CARD.height })
    await tab.setContent(html, { waitUntil: "load", timeout: 10_000 })
    await tab.evaluate("document.fonts.ready.then(() => true)")
    await tab.waitForFunction("window.card !== undefined", undefined, { timeout: 5000 })

    const made: unknown = await tab.evaluate("window.card")
    const bytes = await tab.screenshot({ type: "jpeg", quality: 88 })

    return { made, bytes: new Uint8Array(bytes) }
  } finally {
    await context.close().catch(() => undefined)
  }
}

const HEX = /^#[0-9a-f]{6}$/i

/**
 * Both cards, in a tab each of the browser that took the picture. `title` and `theme` are what the page showed (its <title>, its
 * theme-color); `picture` is the light picture.
 */
export const renderCards = async (
  browser: Browser,
  ask: CardAsk,
  shown: { readonly title: string; readonly theme: string | null },
  picture: Uint8Array,
): Promise<Cards> => {
  const explicit = ask.title?.trim() ?? ""

  const title =
    explicit !== ""
      ? explicit
      : shown.title.trim() === ""
        ? nameOfSlug(ask.app)
        : shown.title.trim().slice(0, 200)

  const given: Chosen | null =
    ask.color !== null
      ? ask.color
      : shown.theme !== null && HEX.test(shown.theme)
        ? { color: shown.theme.toLowerCase(), source: "theme" as const }
        : null

  const own = await shoot(
    browser,
    cardPage({ ...ask, description: aboutOf(title, ask.description) }, title, given, picture),
  )

  const other = await shoot(browser, privatePage(ask.workspace))

  const made = Option.getOrUndefined(Schema.decodeUnknownOption(Made)(own.made))

  if (made === undefined)
    throw new Error(`the card's page gave no colour (${JSON.stringify(own.made)})`)

  return { card: own.bytes, private: other.bytes, title, color: made.color, source: made.source }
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
