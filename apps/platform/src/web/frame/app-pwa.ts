// Per-app PWA assets on an app's own host (<app>--<workspace>): manifest, rendered PNG tile icons,
// standalone launch entry (/_app) and the compact install page (/_install) opened from the app panel.
// Every app lives on its own origin so installing an app works even when the workspace PWA (scope "/")
// is already installed, and each installed app keeps its own icon, window and browser isolation.
import { createHash } from "node:crypto"
import { Option, Schema } from "effect"
import baseCss from "../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import appInstallSource from "@openbelt/client/app-install.browser.js" with { type: "text" }
import { renderClient } from "@openbelt/client/inline"
import { appIconSvg } from "@openbelt/model/app-icons"
import { nameOfSlug } from "../../lib/app-cards.ts"
import { html, rawHtml, renderHtml } from "../ui/html.ts"
import { FONTS_CSS } from "../ui/fonts.ts"
import { INSTALL_GUIDE_CSS, INSTALL_GUIDE_PATHS } from "../ui/install.ts"
import type { DesktopBlock, Theme } from "@openbelt/model"
import { THEME_DATA, THEME_SCRIPT } from "../ui/theme.ts"
import { appIconPng, appInitial, parseColorRgb, rgbToHex, type AppPwaInfo } from "./app-icon-png.ts"

export { appIconPng, type AppPwaInfo }

export type AppDesktopMeta = {
  readonly version: string | null
  readonly updatedBy?: string | null
  readonly desktop: DesktopBlock | null
}

/** Display name for an installed app: its openbelt.json "title" when set, else from its slug ("expense-tracker" -> "Expense tracker"). */
export const appDisplayName = (slug: string, title?: string | null) =>
  title !== null && title !== undefined && title !== "" ? title : nameOfSlug(slug)

/** Stable short tag for an app's icon inputs so icon updates refresh manifest caches. */
export const appIconVersion = (info: AppPwaInfo) =>
  createHash("sha256")
    .update(`${info.color}|${info.iconName ?? appInitial(info)}`)
    .digest("hex")
    .slice(0, 12)

/** The manifest OpenBelt makes from openbelt.json: its title, a tile of its icon and colour, standalone from /_app. */
const generatedManifest = (info: AppPwaInfo) => {
  const name = appDisplayName(info.slug, info.title)
  const v = appIconVersion(info)
  const themeColor = rgbToHex(parseColorRgb(info.color))
  const description = info.description.trim().slice(0, 200)

  const icons = [
    {
      src: `/_pwa/icon-192.png?v=${v}`,
      sizes: "192x192",
      type: "image/png",
      purpose: "any",
    },
    {
      src: `/_pwa/icon-512.png?v=${v}`,
      sizes: "512x512",
      type: "image/png",
      purpose: "any",
    },
    {
      src: `/_pwa/icon-512.png?v=${v}`,
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ]

  const base = {
    id: "/",
    name,
    short_name: name,
    start_url: "/_app",
    scope: "/",
    display: "standalone",
    theme_color: themeColor,
    icons,
  }

  return description === "" ? base : { ...base, description }
}

const Text = Schema.optionalKey(Schema.String)

/** What OpenBelt takes from an app's own manifest.webmanifest; a field of another type makes the whole file unreadable. */
const OwnManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Text,
      short_name: Text,
      description: Text,
      start_url: Text,
      display: Text,
      orientation: Text,
      theme_color: Text,
      background_color: Text,
      lang: Text,
      dir: Text,
      icons: Schema.optionalKey(
        Schema.Array(Schema.Struct({ src: Schema.String, sizes: Text, type: Text, purpose: Text })),
      ),
    }),
  ),
)

const ROOT = "https://app.invalid/"

/** A URL in the app's manifest, read from its root as a browser reads it there: a path on the app's own host, or another origin's URL as is. */
const fromRoot = (at: string) => {
  const url = URL.parse(at, ROOT)

  if (url === null) return undefined

  return url.origin === new URL(ROOT).origin ? url.pathname + url.search : url.href
}

/**
 * The installed app's start: always through /_app, which opens the page from the app's own host (an outside launch of "/" is sent
 * under the workspace's bar), at the page the app's manifest names.
 */
const startAt = (start: string | undefined) => {
  const at = start === undefined ? "/" : fromRoot(start)

  return at === undefined || !at.startsWith("/") || at === "/"
    ? "/_app"
    : `/_app?to=${encodeURIComponent(at)}`
}

/**
 * Web App Manifest for an individual app on its own origin (<app>--<workspace>). An app that ships its own `manifest.webmanifest`
 * (`own`) gets its name, icons, colours, display and start page; id, scope and the start through /_app stay OpenBelt's, so an
 * install made before keeps its identity.
 */
export const appManifestJson = (info: AppPwaInfo, own: string | null) => {
  const generated = generatedManifest(info)
  const theirs = own === null ? Option.none() : OwnManifest(own)

  if (Option.isNone(theirs)) return JSON.stringify(generated)

  const { icons, start_url, ...rest } = theirs.value

  // Only icons a browser can fetch for an install: a path on the app's host or an https URL. With none left, OpenBelt's own.
  const resolved = (icons ?? []).flatMap((icon) => {
    const src = fromRoot(icon.src)

    return src !== undefined && (src.startsWith("/") || src.startsWith("https://"))
      ? [{ ...icon, src }]
      : []
  })

  return JSON.stringify({
    ...generated,
    ...rest,
    short_name: rest.short_name ?? rest.name ?? generated.short_name,
    id: "/",
    scope: "/",
    start_url: startAt(start_url),
    icons: resolved.length === 0 ? generated.icons : resolved,
  })
}

const APP_INSTALL_CSS = `
body {
  min-height: 100dvh;
  margin: 0;
  display: grid;
  place-items: center;
  padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  background: var(--openbelt-color-surface);
  color: var(--openbelt-color-primary);
  font: var(--openbelt-type-body-md);
}
.pwa-install-guide {
  width: min(390px, 100%);
  padding: 20px;
  background: var(--openbelt-color-neutral);
  color: var(--openbelt-color-primary);
  border: 1px solid var(--openbelt-color-border-strong);
  border-radius: 16px;
  font: var(--openbelt-type-body-md);
}
.pwa-install-guide .brand-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 14px;
}
.pwa-install-guide .brand-top-right {
  display: flex;
  align-items: center;
  gap: 6px;
}
.pwa-install-guide .eyebrow-brand {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font: 600 12px/1 var(--openbelt-font-body);
  color: var(--openbelt-color-primary);
  letter-spacing: -0.01em;
}
.pwa-install-guide .slot-mark {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  background: var(--openbelt-color-primary);
  color: var(--openbelt-color-on-primary);
  flex: none;
}
.pwa-install-guide .slot-mark svg {
  width: 10px;
  height: 10px;
  display: block;
}
.pwa-install-guide header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  margin-bottom: 18px;
  border-radius: var(--openbelt-radius-md);
  clip-path: var(--openbelt-squircle-md);
  background: var(--openbelt-color-subtle);
}
.pwa-install-guide header .app-tile {
  --size: 32px;
  border-radius: 9px;
  font-size: 15px;
  flex: none;
}
.pwa-install-guide header .app-tile > .icon {
  width: 56%;
  height: 56%;
  stroke-width: 2;
}
.pwa-install-guide h1 {
  margin: 0;
  flex: 1;
  min-width: 0;
  font: var(--openbelt-type-h5);
  letter-spacing: var(--openbelt-tracking-h5);
  overflow-wrap: anywhere;
}
.pwa-install-guide.desktop-5c header {
  width: 100%;
  padding: 12px 0 8px;
  display: grid;
  justify-items: center;
  text-align: center;
  gap: 12px;
}
.pwa-install-guide.desktop-5c header .app-tile {
  --size: 56px;
  border-radius: var(--openbelt-tile-radius);
  font-size: 24px;
}
.pwa-install-guide :where(button:not(.btn):not(.ob-btn):not(.quiet-btn)) {
  cursor: pointer;
  font: var(--openbelt-type-label);
  padding: 10px 12px;
  border-radius: var(--openbelt-radius-sm);
  border: 1px solid var(--openbelt-color-border);
  background: var(--openbelt-color-neutral);
  color: var(--openbelt-color-primary);
}
.pwa-install-guide button:focus-visible,
.pwa-install-guide a:focus-visible,
.pwa-install-guide summary:focus-visible {
  outline: 2px solid var(--openbelt-color-primary);
  outline-offset: 2px;
}
.pwa-install-guide button:disabled {
  opacity: 0.4;
  cursor: default;
}
.pwa-install-guide .install-close {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--openbelt-radius-sm);
  background: transparent;
  color: var(--openbelt-color-muted);
  font-size: 20px;
  line-height: 1;
  display: grid;
  place-items: center;
  flex: none;
}
.pwa-install-guide .install-close:hover {
  color: var(--openbelt-color-primary);
  background: var(--openbelt-color-subtle);
}
.pwa-install-guide footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-top: 24px;
}
.pwa-install-guide footer[hidden] {
  display: none;
}
.pwa-install-guide footer > .install-previous[hidden] ~ .install-next {
  margin-left: auto;
}
.pwa-install-guide .install-next {
  background: var(--openbelt-color-accent);
  color: var(--openbelt-color-on-accent);
  border-color: var(--openbelt-color-accent);
}
${INSTALL_GUIDE_CSS}
.guide-app-preview {
  display: grid;
  justify-items: center;
  gap: 8px;
  padding: 24px 12px 12px;
  text-align: center;
}
.guide-app-preview .guide-app-icon {
  width: 44px;
  height: 44px;
  border-radius: 11px;
}
.guide-app-preview strong {
  font-size: 11px;
  font-weight: 600;
}
.guide-app-preview .guide-bars {
  display: grid;
  gap: 6px;
  width: 100%;
  margin-top: 8px;
}
.guide-app-preview .guide-bars i {
  display: block;
  height: 18px;
  border-radius: 6px;
  background: var(--openbelt-color-neutral);
  border: 1px solid var(--openbelt-color-border);
}
.install-actions {
  display: grid;
  gap: 8px;
  margin-top: 20px;
}
.install-actions .btn {
  width: 100%;
  justify-content: center;
}
.done {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  border-radius: var(--openbelt-radius-md);
  clip-path: var(--openbelt-squircle-md);
  background: color-mix(in srgb, var(--openbelt-color-success) 12%, transparent);
  color: var(--openbelt-color-primary);
  font-weight: 500;
}
.done svg {
  width: 18px;
  height: 18px;
  color: var(--openbelt-color-success);
  flex: none;
}
.ob-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 36px;
  padding: 0 16px;
  border-radius: var(--openbelt-radius-full);
  border: 1px solid var(--openbelt-color-border-strong);
  background: var(--openbelt-color-neutral);
  color: var(--openbelt-color-primary);
  font: var(--openbelt-type-label);
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  transition: opacity 140ms ease, background-color 140ms ease;
}
.ob-btn.primary {
  background: var(--openbelt-color-primary);
  color: var(--openbelt-color-on-primary);
  border-color: var(--openbelt-color-primary);
}
.ob-btn.primary:hover {
  opacity: 0.9;
}
.ob-btn.full {
  width: 100%;
}
.ob-btn svg {
  width: 15px;
  height: 15px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.desktop-actions {
  display: grid;
  gap: 8px;
  margin-top: 14px;
}
.quiet-btn {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
  text-align: center;
  font: var(--openbelt-type-body-sm);
  color: var(--openbelt-color-muted);
  padding: 4px 0;
  cursor: pointer;
}
.quiet-btn:hover {
  color: var(--openbelt-color-primary);
}
`

const APP_INSTALL_SCRIPT = renderClient(appInstallSource, {
  __INSTALL_GUIDE_PATHS__: JSON.stringify(INSTALL_GUIDE_PATHS),
})

/** Compact standalone install page served at https://<app>--<workspace>/_install. */
export const appInstallPage = (
  info: AppPwaInfo,
  frameHref: string,
  theme: Theme = "system",
  iconToken?: string,
  desktopMeta?: AppDesktopMeta,
) => {
  const name = appDisplayName(info.slug, info.title)
  const svg = appIconSvg(info.iconName)
  const iconContent = svg === null ? appInitial(info) : rawHtml(svg)
  const v = appIconVersion(info)
  const iconSrc = `/_pwa/icon-192.png?v=${v}`

  const appleIconHref =
    iconToken === undefined
      ? `/_pwa/icon-180.png?v=${v}`
      : `/_pwa/icon-180.png?v=${v}&t=${encodeURIComponent(iconToken)}`

  const themeScript = THEME_SCRIPT.replace(THEME_DATA, JSON.stringify({ theme, form: null }))

  const configJson = JSON.stringify({
    slug: info.slug,
    workspace: info.workspace,
    name,
    iconSrc,
    frameHref,
    version: desktopMeta?.version ?? null,
    desktop: desktopMeta?.desktop ?? null,
  }).replaceAll("<", "\\u003c")

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="${theme}">
      <head>
        <script>
          ${rawHtml(themeScript)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>Install ${name} · OpenBelt</title>
        <link rel="icon" href="${iconSrc}" type="image/png" />
        <link rel="manifest" href="/_pwa/manifest.webmanifest" crossorigin="use-credentials" />
        <link rel="apple-touch-icon" href="${appleIconHref}" />
        <style>
          ${rawHtml(FONTS_CSS)}${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(APP_INSTALL_CSS)}
        </style>
      </head>
      <body>
        <main class="pwa-install-guide" aria-labelledby="pwa-install-title">
          <div class="brand-top">
            <span class="eyebrow-brand"
              ><span class="slot-mark"
                ><svg viewBox="0 0 3 3" fill="currentColor" aria-hidden="true">
                  <path d="M0 0H3V3H0V2H2V1H0Z" /></svg></span
              >OpenBelt</span
            >
            <span class="brand-top-right">
              <button type="button" class="install-close" aria-label="Close install guide">
                ×
              </button>
            </span>
          </div>
          <header>
            <span class="app-tile" style="--tile:${info.color}" aria-hidden="true"
              >${iconContent}</span
            >
            <h1 id="pwa-install-title">${name}</h1>
          </header>
          <div class="install-body"></div>
          <footer>
            <button type="button" class="install-previous">Back</button>
            <span class="install-progress"></span>
            <button type="button" class="install-next">Next</button>
          </footer>
        </main>
        <script type="application/json" id="install-config">
          ${rawHtml(configJson)}
        </script>
        <script>
          ${rawHtml(APP_INSTALL_SCRIPT)}
        </script>
      </body>
    </html>`)
}
