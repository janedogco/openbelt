import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import wordmarkSvg from "../../../../../brand/logo/openbelt.svg" with { type: "text" }
import tileSvg from "../../../../../brand/logo/tile-ink.svg" with { type: "text" }
import { renderClient } from "@openbelt/client/inline"
import paletteSource from "@openbelt/client/palette.bundle.txt" with { type: "text" }
import pwaNotifySource from "@openbelt/client/pwa-notify.browser.js" with { type: "text" }
import pwaRefreshSource from "@openbelt/client/pwa-refresh.browser.js" with { type: "text" }
import pwaSwSource from "@openbelt/client/pwa-sw.browser.js" with { type: "text" }
import pwaToastSource from "@openbelt/client/pwa-toast.browser.js" with { type: "text" }
import studioBundle from "@openbelt/client/studio.bundle.txt" with { type: "text" }
import themeSource from "@openbelt/client/theme.browser.js" with { type: "text" }
import { INSTALL_SCRIPT } from "./install.ts"
import { FONTS_VERSION, INTER_FONT_URL } from "./fonts.ts"
import { TIMING_JS } from "../../lib/timing.ts"
import { TOAST_CSS } from "./toast.ts"

/** Lucide icons for toasts (brand/css/components.css "toast"). */
const lucide = (paths: string) =>
  `<svg class="toast-icon" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`

const BELL = lucide(
  '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
)

/** The update notice's icon for each of its messages. */
const NOTICE_ICONS = {
  update: lucide('<circle cx="12" cy="12" r="10"/><path d="m16 12-4-4-4 4"/><path d="M12 16V8"/>'),
  editing: lucide(
    '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  ),
  failed: lucide('<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>'),
  offline: lucide(
    '<path d="M12 20h.01"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/><path d="M5 12.859a10 10 0 0 1 5.17-2.69"/><path d="M19 12.859a10 10 0 0 0-2.007-1.523"/><path d="M2 8.82a15 15 0 0 1 4.177-2.643"/><path d="M22 8.82a15 15 0 0 0-11.288-3.764"/><path d="m2 2 20 20"/>',
  ),
  done: lucide('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>'),
}

/**
 * Notifications, one app at a time (push.ts). `window.openbeltNotify` says where the viewer stands with an app's notifications on this
 * device and answers for them; turning one on asks the browser's permission and subscribes this device first (GET /_push for the
 * workspace's key, POST /_push). In an app's frame, an app that tried to notify the viewer (state "asked") gets a toast: Allow or Not now.
 * Where a browser can't take a push (Safari on an iPhone before the workspace is on the Home Screen), none of it shows.
 */
const NOTIFY_SCRIPT = renderClient(pwaNotifySource, {
  __PWA_BELL__: JSON.stringify(BELL),
})

/** The toast component, for the app frame: the workspace's own pages load it with components.css, and an injected copy is the same rules. */
const TOAST_STYLE = renderClient(pwaToastSource, {
  __TOAST_CSS__: JSON.stringify(TOAST_CSS),
})

const CLOSE =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'

const PWA_REFRESH_SCRIPT = renderClient(pwaRefreshSource, {
  __PWA_NOTICE_ICONS__: JSON.stringify(NOTICE_ICONS),
  __PWA_CLOSE__: JSON.stringify(CLOSE),
})

const SCRIPT = [
  TOAST_STYLE,
  renderClient(INSTALL_SCRIPT, {
    __OPENBELT_WORDMARK__: JSON.stringify(wordmarkSvg),
    __OPENBELT_TILE__: JSON.stringify(tileSvg.trim()),
  }),
  TIMING_JS,
  PWA_REFRESH_SCRIPT,
  NOTIFY_SCRIPT,
].join(";\n")

/** The worker that shows a push (push.ts) and opens its page on a tap. No fetch handler: pages load as they did without it. */
const SERVICE_WORKER = pwaSwSource

const webRoot = new URL("../", import.meta.url)

const hash = createHash("sha256")

for (const name of readdirSync(webRoot, { recursive: true, encoding: "utf8" })
  .filter((entry) => entry.endsWith(".ts"))
  .toSorted()) {
  hash.update(name).update(readFileSync(new URL(name, webRoot)))
}

for (const layer of ["hosted", "builtin"]) {
  const layerRoot = new URL(`../../plugins/${layer}/`, import.meta.url)

  if (!existsSync(layerRoot)) continue

  for (const mod of readdirSync(layerRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted()) {
    const pluginWeb = new URL(`${mod}/web/`, layerRoot)

    if (!existsSync(pluginWeb)) continue

    for (const name of readdirSync(pluginWeb, { recursive: true, encoding: "utf8" })
      .filter((entry) => entry.endsWith(".ts"))
      .toSorted()) {
      hash
        .update(`plugins/${layer}/${mod}/web/${name}`)
        .update(readFileSync(new URL(name, pluginWeb)))
    }
  }
}

for (const name of ["tokens", "base", "components"]) {
  hash.update(readFileSync(new URL(`../../../../../brand/css/${name}.css`, import.meta.url)))
}

// Hash bundled browser scripts directly so VERSION updates on client/ edits in both dev and compiled binaries.
hash
  .update(SCRIPT)
  .update(SERVICE_WORKER)
  .update(paletteSource)
  .update(themeSource)
  .update(studioBundle)

// The keys' font (brand/fonts/keys.woff2): JetBrains Mono cut to what a key shows, with the ⌘ ⌥ ⇧ ⌃ the brand's mono subset
// drops. Made with: pyftsubset 'JetBrainsMono[wght].ttf' --text="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 /acehilnorst⌘⌥⇧⌃↑↓←→"
//   --layout-features='' --no-hinting --desubroutinize --flavor=woff2 --output-file=keys.woff2
const KEYS_FONT = new Uint8Array(
  readFileSync(new URL("../../../../../brand/fonts/keys.woff2", import.meta.url)),
)

hash.update(KEYS_FONT).update(FONTS_VERSION)

const VERSION = hash.digest("hex").slice(0, 20)

/** Where pages load the keys' font from (palette.ts), kept by the browser until the next build changes it. */
export const KEYS_FONT_URL = `/_pwa/keys.woff2?v=${VERSION}`

/** Lazy-loaded Solid 2.0 Studio island bundle, fetched only when a user opens Edit / ⌘E. */
export const STUDIO_SCRIPT_URL = `/_pwa/studio.js?v=${VERSION}`

// iOS takes the full square apple-touch-icon and rounds it itself; Android masks the maskable one.
const icons = new Map(
  ["icon-192", "icon-512", "icon-maskable-512", "apple-touch-icon"].map((name) => [
    `/_pwa/${name}.png`,
    new Uint8Array(
      readFileSync(new URL(`../../../../../brand/logo/png/${name}.png`, import.meta.url)),
    ),
  ]),
)

export const PWA_HEAD = `<link rel="manifest" href="/_pwa/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="/_pwa/apple-touch-icon.png">
<link rel="preload" as="font" type="font/woff2" crossorigin href="${INTER_FONT_URL}">
<meta name="openbelt-version" content="${VERSION}">
<script defer src="/_pwa/client.js?v=${VERSION}"></script>`

/**
 * The version and the worker are asked fresh each time. The page's script is the same for a whole build, so a page asks for it
 * by this build's version (PWA_HEAD) and keeps it: each page after the first runs it from the cache, with no request and no
 * compile (a 51 KB script fetched and compiled again on every page, a round trip before each page's load). The manifest and
 * icons change with the brand only: a day.
 */
export const pwaResponse = (path: string, version: string | null) => {
  const headers = { "cache-control": "private, no-store" }

  const kept = { "cache-control": "private, max-age=31536000, immutable" }

  const day = { "cache-control": "private, max-age=86400" }

  if (path === "/_pwa/version") return HttpServerResponse.text(VERSION, { headers })

  if (path === "/_pwa/sw.js")
    return HttpServerResponse.text(SERVICE_WORKER, {
      contentType: "text/javascript; charset=utf-8",
      headers: { ...headers, "service-worker-allowed": "/" },
    })

  if (path === "/_pwa/client.js")
    return HttpServerResponse.text(SCRIPT, {
      contentType: "text/javascript; charset=utf-8",
      headers: version === VERSION ? kept : headers,
    })

  if (path === "/_pwa/studio.js")
    return HttpServerResponse.text(studioBundle, {
      contentType: "text/javascript; charset=utf-8",
      headers: version === VERSION ? kept : headers,
    })

  if (path === "/_pwa/manifest.webmanifest")
    return HttpServerResponse.text(
      JSON.stringify({
        id: "/",
        name: "OpenBelt",
        short_name: "OpenBelt",
        start_url: "/",
        scope: "/",
        display: "standalone",
        icons: [
          ...[192, 512].map((size) => ({
            src: `/_pwa/icon-${size}.png`,
            sizes: `${size}x${size}`,
            type: "image/png",
            purpose: "any",
          })),
          {
            src: "/_pwa/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      }),
      { contentType: "application/manifest+json", headers: day },
    )

  if (path === "/_pwa/keys.woff2")
    return HttpServerResponse.uint8Array(KEYS_FONT, {
      contentType: "font/woff2",
      headers: version === VERSION ? kept : day,
    })

  const icon = icons.get(path)

  return icon === undefined
    ? null
    : HttpServerResponse.uint8Array(icon, { contentType: "image/png", headers: day })
}
