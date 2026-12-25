// An app's link preview cards (Open Graph images, 1200×630): drawn in the browser that takes its picture (shots.ts, check.ts),
// right after the picture, from it. Two per app: its own (name, workspace, picture, a colour of its own), shown to link
// previewers only when openbelt.json says "card": "public", and the private one (its workspace's name only), shown otherwise.
//
// The colour, first that gives one: openbelt.json "color", the page's <meta name="theme-color">, the colour this version had
// before (so a write that changes the picture doesn't change it), the picture's commonest strong colour, a hue from the app's
// name.
import cardsScriptSource from "@openbelt/client/cards.browser.js" with { type: "text" }
import logoCss from "../../../../../../../brand/css/logo.css" with { type: "text" }
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { CARD, nameOfSlug } from "../../../../lib/app-cards.ts"
import { hueOf } from "../../../../lib/colors.ts"
import type { Browser } from "playwright-core"
import wordmarkSvg from "../../../../../../../brand/logo/openbelt.svg" with { type: "text" }
import { ColorSource, type CardAsk, type Cards, type Chosen } from "../../../contracts/check.ts"

/** What a card's page says it chose (window.card). */
const Made = Schema.Struct({
  backgrounds: Schema.NullOr(
    Schema.String.pipe(Schema.check(Schema.isPattern(/^#[0-9a-f]{6} #[0-9a-f]{6}$/))),
  ),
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

const FONTS = join(import.meta.dir, "../../../../../../../brand/fonts")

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

const STYLE = `${logoCss}
*{box-sizing:border-box;margin:0}
html,body{width:${CARD.width}px;height:${CARD.height}px;overflow:hidden}
body{font-family:"Inter Tight",sans-serif;position:relative;background:var(--app)}
.brand-logo{--logo-size:35px;position:absolute;left:70px;top:66px}
.text{position:absolute;left:70px;top:146px;width:537px;height:430px;display:flex;flex-direction:column;justify-content:center;gap:30px}
.title{font-size:142px;font-weight:760;letter-spacing:-.052em;line-height:.99;text-wrap:balance;flex:none}
.title.wrap{overflow-wrap:anywhere}
.title.cut{display:-webkit-box;-webkit-line-clamp:8;-webkit-box-orient:vertical;overflow:hidden}
.label{font:500 28px/1.2 "JetBrains Mono",monospace;display:flex;align-items:center;gap:14px;overflow-wrap:anywhere}
.label svg{width:32px}
.shot{position:absolute;right:-150px;top:79px;width:650px;height:566px;transform:rotate(8deg);border-radius:28px;overflow:hidden;box-shadow:0 20px 60px #00105a88}
.shot img{width:100%;height:100%;object-fit:cover}
.print{position:absolute;right:-185px;top:-80px;transform:rotate(25deg);width:680px;height:800px}
.print i{position:absolute;border:3px solid;border-radius:26%;opacity:.67}
.shot + .print{display:none}
`

// The page's script: the colour (when none was given) and the title's size. Its result is window.card.
const SCRIPT = cardsScriptSource

const LOCK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`

const page = (body: string, ask: PageAsk) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${fonts()}${STYLE}</style></head><body>${body}<script type="application/json" id="ask">${JSON.stringify(ask).replaceAll("<", "\\u003c")}</script><script>${SCRIPT}</script></body></html>`

const PRINT = `<div class="print">${Array.from({ length: 29 }, (_, i) => `<i style="inset:${i * 11}px;transform:rotate(${i * 2.5}deg)"></i>`).join("")}</div>`

const layout = (title: string, label: string, picture?: Uint8Array) =>
  `${WORDMARK}<div class="text"><div class="title">${escape(title).replace(/([a-z])([A-Z])/g, "$1<wbr>$2")}</div><div class="label">${label}</div></div>${picture === undefined ? "" : `<div class="shot"><img src="data:image/webp;base64,${picture.toBase64()}"></div>`}${PRINT}`

/** The app's own card's page: its picture's colour comes out of it as window.card. */
const cardPage = (
  ask: CardAsk,
  title: string,
  color: Chosen | null,
  picture: Uint8Array,
  dark: Uint8Array | undefined,
) =>
  page(
    layout(title, escape(ask.workspace), picture) +
      (dark ? `<img hidden id="dark" src="data:image/webp;base64,${dark.toBase64()}">` : ""),
    {
      color: color?.color ?? null,
      source: color?.source ?? null,
      picture: true,
      hue: hueOf(ask.app),
    },
  )

/** The card a link previewer gets for an app that isn't "card": "public": its workspace's name, and a colour from the workspace's. */
const privatePage = (workspace: string) =>
  page(layout(workspace, `${LOCK}Private app`), {
    color: null,
    source: null,
    picture: false,
    hue: hueOf(workspace),
  })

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
  dark: Uint8Array | undefined,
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

  const own = await shoot(browser, cardPage(ask, title, given, picture, dark))

  const other = await shoot(browser, privatePage(ask.workspace))

  const made = Option.getOrUndefined(Schema.decodeUnknownOption(Made)(own.made))

  if (made === undefined)
    throw new Error(`the card's page gave no colour (${JSON.stringify(own.made)})`)

  return { card: own.bytes, private: other.bytes, title, ...made }
}
