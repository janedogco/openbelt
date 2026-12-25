import { REMIXED_SCRIPT } from "../home/panel.ts"
import { renderClient } from "@openbelt/client/inline"
import frameHostSource from "@openbelt/client/frame-host.browser.js" with { type: "text" }
import framePublicHostSource from "@openbelt/client/frame-public-host.browser.js" with { type: "text" }
import framePublicMenuSource from "@openbelt/client/frame-public-menu.browser.js" with { type: "text" }
import studioLoaderSource from "@openbelt/client/studio-loader.browser.js" with { type: "text" }
import { APPLE_TOUCH_ICON_URL, FAVICON_URL } from "../ui/favicon.ts"
import { FONTS_CSS } from "../ui/fonts.ts"
import { PWA_HEAD, STUDIO_SCRIPT_URL } from "../ui/pwa.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { DEVICE_SCRIPT } from "../home/device.ts"
import markSvg from "../../../../../brand/logo/tile-light.svg" with { type: "text" }
import focusSource from "@openbelt/client/focus.browser.js" with { type: "text" }
import { THEME_SCRIPT } from "../ui/theme.ts"
import baseCss from "../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import {
  STUDIO_FRAME_CSS,
  NAME_MENU_CSS,
  PUBLIC_MENU_KIT_CSS,
  SHARED_FRAME_CSS,
} from "../ui/frame-css.ts"
import {
  icon,
  MAIN_CSS,
  MAIN_SCRIPT,
  tabSwitch,
  switcherPreconnect,
  workspaceShell,
  type Top,
} from "../home/index.ts"
import { appTitleOf } from "@openbelt/model"
import { html, rawHtml, renderHtml } from "../ui/html.ts"
import { FRAMED_QUERY } from "../../lib/public.ts"

type StudioFrame = {
  readonly top: Top
  readonly admin: boolean
  readonly title: string | null
  readonly form: string
  readonly workspace: string
  readonly crossOriginIsolated: boolean
  readonly preview: string
  readonly draftOnly: boolean
}

/** The standalone bar around a public app on the public host (no workspace sidebar). */
const PUBLIC_FRAME_CSS = `
body { padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); height: 100dvh; display: grid; grid-template-rows: auto 1fr; overflow: clip; background: var(--openbelt-color-sidebar); }
header.head { display: flex; align-items: center; gap: 0; height: 52px; padding: 0 12px; }
.home { display: inline-flex; align-items: center; justify-content: center; gap: 8px; width: 34px; height: 34px; padding: 0; border-radius: var(--openbelt-radius-sm); flex: none; color: var(--openbelt-color-muted); text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.home-logo { width: 16px; height: 16px; flex: none; }
.home-logo .t { fill: currentColor; }
.home-logo .s { fill: var(--openbelt-color-sidebar); }
.home:hover, .home:focus-visible { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.home:active { transform: translateY(1px); }
.divider { width: 8px; height: 18px; color: var(--openbelt-color-border-strong); flex: none; }
.stage { min-height: 0; padding: 0 8px 8px; }
${SHARED_FRAME_CSS}
.frame { border-radius: var(--openbelt-radius-lg); box-shadow: 0 0 0 0.5px var(--openbelt-color-border); }
@media (max-width: 560px) {
header.head { height: 48px; padding: 0 6px; }
.stage { padding: 0 6px 6px; }
}
`

/**
 * The frame's own script: the app's page loads with the address's hash (a server never sees it) and has the keyboard at once, unless the
 * person already moved it elsewhere; the address bar and the tab follow the page as it moves (its path, query, hash and title, as the
 * page says in a message only the app's own origin, in this frame, can send). The theme reaches the page without one: the server tells
 * it (reporter.ts), and the frame's color-scheme sets its prefers-color-scheme where the browser lets it.
 */
const FRAME_SCRIPT = frameHostSource

const STUDIO_LOADER_SCRIPT = renderClient(studioLoaderSource, {
  __STUDIO_SCRIPT_URL__: JSON.stringify(STUDIO_SCRIPT_URL),
})

export const studioFrame = (name: string, src: string, shell: StudioFrame) => {
  const { title, form, workspace, preview, draftOnly, crossOriginIsolated } = shell
  const displayTitle = appTitleOf(name, title)

  const studioConfig = {
    app: name,
    form,
    liveSrc: src,
    appOrigin: new URL(src).origin,
    preview,
    draftOnly,
  }

  const canvasHeader = html`<header class="head">
    <div class="st-back" id="studio-back"></div>
    <div class="st-ctl" id="studio-header"></div>
  </header>`

  const content = html`<main class="stage">
    <div class="frame">
      ${draftOnly ? html`<div class="st-blank" id="studio-blank"><canvas class="st-orb" aria-hidden="true"></canvas><span class="st-blank-label" role="status">Building…</span></div>` : ""}
      <iframe
        title="${displayTitle}"
        data-src="${draftOnly ? "about:blank" : src}"
        data-origin="${new URL(src).origin}"
        allow="${crossOriginIsolated ? "clipboard-write; fullscreen; cross-origin-isolated" : "clipboard-write; fullscreen"}"
        allowfullscreen
      ></iframe>
      <script>
        ${rawHtml(FRAME_SCRIPT)}
      </script>
      <script>
        ${rawHtml(DEVICE_SCRIPT)}
      </script>
    </div>
  </main>`

  return renderHtml(
    html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <script>
            ${rawHtml(THEME_SCRIPT)}
          </script>
          ${switcherPreconnect(shell.top.switcher)}
          <link rel="preconnect" href="${new URL(src).origin}" />
          <script>
            ${rawHtml(tabSwitch())}
          </script>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <title>${displayTitle} · OpenBelt</title>
          <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
          ${rawHtml(PWA_HEAD)}
          <style data-page-style>
            ${rawHtml(MAIN_CSS)}${rawHtml(STUDIO_FRAME_CSS)}${rawHtml(
              platformPlugins
                .internalUiSlots("frame-css")
                .map((slot) => slot.css)
                .join(""),
            )}
          </style>
        </head>
        <body>
          ${workspaceShell(
            {
              ...shell.top,
              workspace,
              admin: shell.admin,
              here: null,
              activeApp: name,
              mobileHeader: false,
              shellClass: "ob-app-shell ag-mode",
              canvasHeader,
              studio: true,
            },
            content,
          )}
          <script>
            {
              ${rawHtml(MAIN_SCRIPT)}
            }
          </script>
          <script>
            ${rawHtml(REMIXED_SCRIPT)}
          </script>
          <script type="application/json" id="studio-config">
            ${rawHtml(JSON.stringify(studioConfig).replaceAll("<", "\\u003c"))}
          </script>
          <script>
            ${rawHtml(STUDIO_LOADER_SCRIPT)}
          </script>
        </body>
      </html>`,
  )
}

/**
 * The public host's page load of a public app: the OpenBelt bar (the logo to OpenBelt, then the app's name, a menu with Remix
 * and Copy link), then the app's page in a frame on the same address. The frame's own request (Sec-Fetch-Dest: iframe)
 * gets the page itself, so does anything that isn't a browser opening the page; the address bar follows the page.
 */
export const publicFrame = (name: string, home: string, remix: string, isolated = false) =>
  renderHtml(
    html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <title>${name}</title>
          <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
          <link rel="apple-touch-icon" href="${APPLE_TOUCH_ICON_URL}" />
          <style>
            ${rawHtml(FONTS_CSS)}${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(PUBLIC_MENU_KIT_CSS)}${rawHtml(PUBLIC_FRAME_CSS)}${rawHtml(NAME_MENU_CSS)}
          </style>
        </head>
        <body>
          <header class="head">
            <a class="home" href="${home}" aria-label="OpenBelt"
              >${rawHtml(markSvg.replace("<svg ", '<svg class="home-logo" aria-hidden="true" '))}</a
            ><svg class="divider" viewBox="0 0 8 18" aria-hidden="true">
              <path d="M6 2 2 16" fill="none" stroke="currentColor" stroke-width="1" />
            </svg>
            <div class="namemenu">
              <button
                class="namebtn"
                id="name-btn"
                aria-haspopup="menu"
                aria-expanded="false"
                aria-controls="name-menu"
              >
                <span>${name}</span>${icon("chevronDown")}
              </button>
              <div class="menu overlay" id="name-menu" role="menu" hidden>
                <a class="menu-item mi" role="menuitem" href="${remix}"
                  >${icon("gitFork")}<span>Remix</span></a
                ><button class="menu-item mi" id="name-copy" role="menuitem">
                  ${icon("copy")}<span>Copy link</span>
                </button>
              </div>
            </div>
          </header>
          <main class="stage">
            <div class="frame">
              <iframe
                title="${name}"
                allow="${isolated ? "clipboard-write; fullscreen; cross-origin-isolated" : "clipboard-write; fullscreen"}"
                allowfullscreen
              ></iframe>
            </div>
          </main>
          <script>
            ${rawHtml(PUBLIC_FRAME_SCRIPT)}
          </script>
          <script>
            ${rawHtml(PUBLIC_MENU_SCRIPT)}
          </script>
        </body>
      </html>`,
  )

/** The public bar's name menu: Remix (a link) and Copy link. It closes on a pick, Escape, a click outside it, or a click into the app. */
const PUBLIC_MENU_SCRIPT = focusSource + "\n" + framePublicMenuSource

/**
 * The public frame's script: the page loads at this address (with its hash) with the keyboard, and the address bar and title follow it.
 * The page is on this same origin (the public host sends no reporter), so the frame watches its history and title itself.
 */
const PUBLIC_FRAME_SCRIPT = renderClient(framePublicHostSource, {
  __FRAMED_QUERY__: JSON.stringify(FRAMED_QUERY),
})

const FRAME_SIGNIN_CSS = `
html, body { height: 100%; }
body { margin: 0; min-height: 100dvh; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: var(--openbelt-space-xl) var(--openbelt-space-md) calc(var(--openbelt-space-xl) + 4vh); text-align: center; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
main { width: 100%; max-width: 24rem; display: flex; flex-direction: column; align-items: center; gap: var(--openbelt-space-xs); }
.mark { width: 44px; height: 44px; margin-bottom: var(--openbelt-space-xs); border-radius: var(--openbelt-radius-full); corner-shape: round; display: grid; place-items: center; color: var(--openbelt-color-muted); background: var(--openbelt-color-subtle); }
.mark .icon { width: 20px; height: 20px; stroke-width: 1.75; vertical-align: 0; }
h1 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.actions { margin-top: var(--openbelt-space-sm); display: flex; justify-content: center; width: 100%; }
.actions .btn { min-width: 196px; }
@media (max-width: 820px) { .actions .btn { width: 100%; max-width: 300px; } }
`

export const frameSignIn = (url: string) =>
  renderHtml(
    html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <title>Sign in · OpenBelt</title>
          <script>
            ${rawHtml(THEME_SCRIPT)}
          </script>
          <style>
            ${rawHtml(FONTS_CSS)}${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(FRAME_SIGNIN_CSS)}
          </style>
        </head>
        <body>
          <main>
            <div class="mark" aria-hidden="true">${icon("lock")}</div>
            <h1>Your session ended</h1>
            <div class="actions">
              <a class="btn btn-primary btn-lg" href="${url}" target="_top">Sign in to continue</a>
            </div>
          </main>
        </body>
      </html>`,
  )
