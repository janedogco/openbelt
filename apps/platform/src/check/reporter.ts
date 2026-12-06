import { createHash } from "node:crypto"
import appFrameSource from "@openbelt/client/app-frame.browser.js" with { type: "text" }
import appThemeSource from "@openbelt/client/app-theme.browser.js" with { type: "text" }
import { inlineJs } from "@openbelt/client/inline"
import reporterSource from "@openbelt/client/reporter.browser.js" with { type: "text" }
import routeSource from "@openbelt/client/route.browser.js" with { type: "text" }
import unframedSource from "@openbelt/client/unframed.browser.js" with { type: "text" }
import type { Theme } from "@openbelt/model"
import { APP_PWA_HEAD, FRAMED_QUERY, PUBLIC_TOUCH_ICON_HEAD } from "../lib/public.ts"
import { TIMING_JS } from "../lib/timing.ts"

export type Inserted = { readonly line: number; readonly column: number; readonly length: number }

export const INSERTED_HEADER = "x-openbelt-reporter"

const LOCATION = /(https?:\/\/[^\s()]+?):(\d+):(\d+)/g

const REPORTER_JS = inlineJs(reporterSource)

/**
 * Every app page a browser opens: a double tap doesn't zoom (a pinch still does), at zero specificity so the app's own CSS
 * (`touch-action: none` on a canvas, `auto` on html to opt out) wins.
 */
const PAGE_STYLE = `<style>/* OpenBelt: no double-tap zoom; not in your files */:where(html){touch-action:manipulation}</style>`

/**
 * In the workspace's frame (<workspace>/a/<app>/<path>), a page tells the frame where it is and its title, so the address bar follows it
 * (paths, query, hash, history) and the tab shows its title; only the workspace's own origin is sent it. ⌘K (Ctrl K) the page leaves
 * alone opens the workspace's palette in the frame. A link to the workspace or another app opens in the whole window, never inside this
 * app's frame.
 */
const FRAME_JS = inlineJs(appFrameSource)

/**
 * The person's OpenBelt theme on the page's root before it paints: data-theme="light" or "dark", unless the page set its own data-theme
 * (then it's the page's), kept in step while "system" follows the device. The SDK's `theme` reads it (window.__openbeltTheme) and hears
 * its changes (openbelt:theme).
 */
const THEME_JS = inlineJs(appThemeSource)

/** The bar's ask for the page (public.ts FRAMED_QUERY) taken off the page's address before its own scripts read it. */
const UNFRAMED_JS = inlineJs(unframedSource).replace("__FRAMED_QUERY__", () =>
  JSON.stringify(FRAMED_QUERY),
)

/**
 * A route with no file of its own gets the nearest index.html above it (app.ts routed), whose relative links then need a <base>. With
 * one, a link within the page ("#notes", "#") would go to the base's page: it stays on this one, as it would without a <base>.
 */
const ROUTE_JS = inlineJs(routeSource)

/** The browser fetches /sdk.js beside the page's own scripts, not only once one of them imports it: a round trip less. */
const SDK_PRELOAD = `<link rel="modulepreload" href="/sdk.js">`

/** How a page is served: the person's theme, auto-update preference, and for a route served its folder's index.html, the <base> its relative links need. */
export type PageServed = {
  readonly theme: Theme
  readonly autoUpdate?: boolean
  readonly base: string | null
}

const baseTag = (base: string | null) =>
  base === null ? "" : `<base href="${base}"><script>${ROUTE_JS}</script>`

const tagFor = (
  version: string,
  served: PageServed,
  line: number,
  column: number,
  length: number,
) =>
  `${baseTag(served.base)}${APP_PWA_HEAD}${SDK_PRELOAD}<script>/* OpenBelt: reports this page's errors to app_logs and how long it took to load, shows the person's theme, and keeps the frame's address and title in step; not in your files */${REPORTER_JS.replace("__REPORTER_CFG__", () => JSON.stringify({ v: version, at: [line, column, length], au: served.autoUpdate !== false }))};${THEME_JS.replace("__APP_THEME__", () => JSON.stringify(served.theme))};${FRAME_JS};${TIMING_JS}</script>${PAGE_STYLE}`

/** Where OpenBelt's tags go: first in <head>, else after the doctype, else first. */
const headEnd = (html: string) => {
  const head = /<head(?:\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html)

  return head === null ? 0 : head.index + head[0].length
}

/** A page's own <base> wins: a route's isn't added to one that has it. */
const servedTo = (html: string, served: PageServed): PageServed =>
  served.base !== null && /<base[\s>]/i.test(html) ? { ...served, base: null } : served

/** A page opened on the public host: the page style, fallback 180px touch icon and the device's theme, no reporter (the public host takes no /_log) and no frame. */
export const withPageStyle = (html: string, base: string | null) => {
  const index = headEnd(html)
  const served = servedTo(html, { theme: "system", base })

  const touchIcon = /<link\b[^>]*\brel\s*=\s*["']?apple-touch-icon\b/i.test(html)
    ? ""
    : PUBLIC_TOUCH_ICON_HEAD

  return `${html.slice(0, index)}${baseTag(served.base)}${touchIcon}${SDK_PRELOAD}<script>${UNFRAMED_JS};${THEME_JS.replace("__APP_THEME__", () => '"system"')}</script>${PAGE_STYLE}${html.slice(index)}`
}

/** What OpenBelt adds to a page, as a tag for its ETag: a browser holding the page from before a change to them gets the new tags, not a 304. */
export const PAGE_TAGS_VERSION = createHash("sha256")
  .update(
    [
      APP_PWA_HEAD,
      PUBLIC_TOUCH_ICON_HEAD,
      SDK_PRELOAD,
      PAGE_STYLE,
      REPORTER_JS,
      THEME_JS,
      ROUTE_JS,
      FRAME_JS,
      TIMING_JS,
      UNFRAMED_JS,
    ].join("\n"),
  )
  .digest("hex")
  .slice(0, 12)

/** A page a person opens on the workspace host (in its frame, or a check_app or screenshot tab): the reporter, the theme, the frame script and the page style, and where they went (to fix error columns). */
export const withReporter = (html: string, version: string, asked: PageServed) => {
  const index = headEnd(html)
  const before = html.slice(0, index)
  const line = before.split("\n").length
  const column = index - before.lastIndexOf("\n")
  const served = servedTo(html, asked)
  let tag = tagFor(version, served, line, column, 0)

  for (let i = 0; i < 3 && !tag.includes(`,${tag.length}]`); i += 1) {
    tag = tagFor(version, served, line, column, tag.length)
  }

  return {
    html: before + tag + html.slice(index),
    inserted: { line, column, length: tag.length } satisfies Inserted,
  }
}

export const insertedOf = (header: string | undefined): Inserted | undefined => {
  const match = /^(\d+):(\d+):(\d+)$/.exec(header ?? "")

  return match === null
    ? undefined
    : { line: Number(match[1]), column: Number(match[2]), length: Number(match[3]) }
}

export const appLocations = (text: string, root: string, pages: ReadonlyMap<string, Inserted>) =>
  text.replaceAll(LOCATION, (_, url: string, line: string, column: string) => {
    const at = pages.get(url)
    const col = Number(column)

    const fixed =
      at !== undefined && Number(line) === at.line && col >= at.column + at.length
        ? col - at.length
        : col

    const path = url.split(/[?#]/)[0] ?? url

    if (!path.startsWith(root)) return `${path.replace(new URL(root).origin, "")}:${line}:${fixed}`

    const file = path.slice(root.length)

    return `${file === "" || file.endsWith("/") ? `${file}index.html` : file}:${line}:${fixed}`
  })
