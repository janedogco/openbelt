import { renderClient } from "./client/inline.ts"
import paletteSource from "./client/palette.browser.js" with { type: "text" }
import { KEYS_FONT_URL } from "./pwa.ts"
import { typos } from "./words.ts"

/**
 * ⌘K: one box to go anywhere in the workspace, on every page of OpenBelt's own and over every app (the app's page passes the keys up to
 * its frame, reporter.ts). It lists the apps you use most (directory.ts usage), the workspace's pages and the theme; over an app, that app's panel first.
 * Typing searches the workspace's apps (`/?palette=1&q=`, the directory's own search) and filters the rest. On a wide screen the row
 * picked shows a preview beside the list (an app's picture, who made it, who uses it; a panel page's data, logs or versions; else its
 * icon and name). The box keeps one size while you type and move. On a phone it fills the screen, with no preview.
 */
export const PALETTE_CSS = `
@font-face { font-family: "OpenBelt Keys"; font-weight: 100 800; font-display: block; src: url("${KEYS_FONT_URL}") format("woff2"); }
.pal { position: fixed; inset: 12vh auto auto 50%; translate: -50% 0; width: min(640px, calc(100vw - 32px)); max-width: none; max-height: min(560px, 76vh); margin: 0; padding: 0; border: 0; border-radius: 14px; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); box-shadow: 0 0 0 0.5px var(--openbelt-color-border-strong), 0 24px 80px rgb(0 0 0 / 0.28); overflow: hidden; }
.pal[open] { display: flex; flex-direction: column; }
.pal::backdrop { background: rgb(12 11 10 / 0.28); }
:root[data-theme="dark"] .pal::backdrop { background: rgb(0 0 0 / 0.6); }
@media (prefers-color-scheme: dark) { :root[data-theme="system"] .pal::backdrop { background: rgb(0 0 0 / 0.6); } }
.pal .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.pal-in { display: flex; align-items: center; gap: 10px; height: 56px; padding: 0 14px 0 18px; border-bottom: 1px solid var(--openbelt-color-border); flex: none; }
.pal-in > .icon { width: 18px; height: 18px; color: var(--openbelt-color-muted); }
.pal-q { flex: 1; min-width: 0; height: 100%; border: 0; outline: 0; background: none; color: inherit; font: 400 17px/1.2 var(--openbelt-font-body); }
.pal-q::placeholder { color: var(--openbelt-color-muted); }
.pal-q::-webkit-search-cancel-button { display: none; }
.pal-cancel { display: none; height: 40px; padding: 0 4px; border: 0; background: none; color: inherit; font: var(--openbelt-type-label); font-weight: 500; cursor: pointer; }
.pal-body { display: flex; flex: 1; min-height: 0; }
.pal-list { flex: 1; min-width: 0; padding: 6px; overflow: auto; overscroll-behavior: contain; }
.pal-h { display: flex; align-items: center; gap: 6px; padding: 10px 10px 4px; color: var(--openbelt-color-muted); font: 500 12px/1.2 var(--openbelt-font-body); }
.pal-h:first-child { padding-top: 6px; }
.pal-h .app-tile { --size: 14px; border-radius: 4px; font-size: 8px; }
.pal-row { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 40px; padding: 6px 10px; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; text-align: left; text-decoration: none; cursor: pointer; }
.pal-row[aria-selected="true"] { background: var(--openbelt-color-subtle); }
.pal-row:active { background: var(--openbelt-color-border); }
.pal-row > .icon { width: 18px; height: 18px; margin: 0 5px; color: var(--openbelt-color-muted); }
.pal-row .app-tile { --size: 28px; }
.pal-row .t { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 10px; }
.pal-row .t b { font: 500 14px/1.3 var(--openbelt-font-body); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: none; max-width: 100%; }
.pal-row .t span { min-width: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pal-row .t > * { max-width: 100%; }
.pal-row .end { display: flex; align-items: center; gap: 6px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); flex: none; }
.pal-row[aria-selected="false"] .end .enter { visibility: hidden; }
.pal-row .busy { width: 14px; height: 14px; border-radius: 50%; corner-shape: round; border: 2px solid var(--openbelt-color-border-strong); border-top-color: var(--openbelt-color-primary); animation: pal-spin 0.7s linear infinite; }
@keyframes pal-spin { to { rotate: 1turn; } }
.pal-none { padding: 28px 16px; color: var(--openbelt-color-muted); text-align: center; }
.pal-prev { flex: 1; min-width: 0; padding: 16px; display: none; flex-direction: column; gap: 12px; overflow: auto; }
.pal-shot { position: relative; aspect-ratio: 16 / 10; border-radius: 10px; overflow: hidden; flex: none; background: var(--openbelt-color-subtle); box-shadow: 0 0 0 0.5px var(--openbelt-color-border-strong); }
.pal-shot img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: top; }
.pal-shot img.dark, :root[data-theme="light"] .pal-shot img.dark { display: none; }
:root[data-theme="dark"] .pal-shot img.dark { display: block; }
@media (prefers-color-scheme: dark) { :root[data-theme="system"] .pal-shot img.dark { display: block; } }
.pal-shot .wait { position: absolute; inset: 0; display: grid; place-items: center; background: linear-gradient(150deg, color-mix(in oklab, var(--app) 70%, white), var(--app)); color: #fff; font: 650 44px/1 var(--openbelt-font-display); }
.pal-prev h3 { display: flex; align-items: center; gap: 10px; font: var(--openbelt-type-h5); font-weight: 600; letter-spacing: var(--openbelt-tracking-h5); }
.pal-prev h3 .app-tile { --size: 28px; }
.pal-prev h3 > .icon { width: 20px; height: 20px; color: var(--openbelt-color-muted); }
.pal-prev p { margin: 0; color: var(--openbelt-color-muted); }
.pal-meta { display: grid; grid-template-columns: auto 1fr; gap: 6px 16px; margin: 0; font: var(--openbelt-type-body-sm); }
.pal-meta dt { color: var(--openbelt-color-muted); }
.pal-meta dd { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pal-lines { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; font: var(--openbelt-type-body-sm); }
.pal-lines li { display: flex; justify-content: space-between; gap: 12px; padding: 7px 10px; border-radius: 6px; background: var(--openbelt-color-surface); }
.pal-lines li span { color: var(--openbelt-color-muted); white-space: nowrap; }
.pal-lines li b { font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pal-log { margin: 0; padding: 10px; border-radius: 8px; background: var(--openbelt-color-surface); font: var(--openbelt-type-mono-sm); white-space: pre-wrap; word-break: break-word; }
.pal-log .error { color: var(--openbelt-color-error); }
.pal-log .warn { color: var(--openbelt-color-warning); }
.pal-foot { display: flex; align-items: center; gap: 16px; height: 38px; padding: 0 16px; border-top: 1px solid var(--openbelt-color-border); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); flex: none; }
.pal-foot .kbd { margin-right: 4px; }
.pal-blank { flex: 1; display: grid; place-content: center; justify-items: center; gap: 10px; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); font-weight: 500; }
.pal-blank .icon { width: 28px; height: 28px; stroke-width: 1.25; }
/* One size, whatever is picked or typed: the list and a preview beside it on a wide screen, the list alone on a narrow one. */
@media (min-width: 701px) { .pal { height: min(560px, 76vh); } }
@media (min-width: 900px) {
  .pal { width: min(880px, calc(100vw - 32px)); }
  .pal-list { flex: 0 0 400px; border-right: 1px solid var(--openbelt-color-border); }
  .pal-prev { display: flex; }
  .pal-row .t { flex-direction: column; gap: 1px; }
}
.pal-open { display: inline-flex; align-items: center; gap: 8px; width: 260px; height: var(--openbelt-control-height); padding: 0 6px 0 10px; border: 0; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-md); text-decoration: none; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.pal-open:hover { background: var(--openbelt-color-sidebar-selected); }
.pal-open:active { transform: translateY(1px); }
@supports not (corner-shape: squircle) { .pal-open:not(:focus-visible) { border-radius: 0; mask: var(--openbelt-squircle-capsule); } }
.pal-open > span:not(.kbd) { flex: 1; text-align: left; }
.pal-open .kbd { padding: 0 4px; background: none; white-space: nowrap; }
@media (max-width: 820px) {
  .pal-open { width: 40px; height: 40px; justify-content: center; padding: 0; color: var(--openbelt-color-primary); }
  .pal-open > span, .pal-open .kbd { display: none; }
  .pal-open .icon { width: 18px; height: 18px; }
}
@media (max-width: 700px) {
  .pal { inset: 0; translate: none; width: 100%; height: 100dvh; max-height: none; border-radius: 0; box-shadow: none; }
  .pal-in { box-sizing: border-box; height: calc(60px + env(safe-area-inset-top)); padding: env(safe-area-inset-top) max(12px, env(safe-area-inset-right)) 0 max(16px, env(safe-area-inset-left)); }
  .pal-list { padding: 6px max(6px, env(safe-area-inset-right)) max(6px, env(safe-area-inset-bottom)) max(6px, env(safe-area-inset-left)); }
  .pal-cancel { display: block; }
  .pal-in .kbd, .pal-foot, .pal-row .end .enter { display: none; }
  .pal-row { min-height: 48px; }
  .pal-row .t { flex-direction: column; gap: 1px; }
}
`

/** The icons the palette draws (home.ts ICONS): its rows, the workspace's pages, the theme. */
export const PALETTE_ICONS = [
  "search",
  "inbox",
  "grid",
  "settings",
  "users",
  "plug",
  "bot",
  "activity",
  "building",
  "sun",
  "moon",
  "monitor",
  "arrowLeftRight",
  "info",
  "history",
  "database",
  "fileText",
  "lock",
  "maximize",
  "link",
  "arrowRight",
] as const

/** The app a frame shows: its name, whether its panel shows (anyone who can see more than the page) and whether they manage it. */
export type PaletteApp = {
  readonly name: string
  readonly title?: string | null
  readonly panel: boolean
  readonly manage: boolean
}

/**
 * The palette's script, on any page with `[data-palette]` or a frame: installed once per window (a tab switch runs a page's scripts
 * again), drawn into the page on its first open. `app` is the app a frame shows, or null on OpenBelt's own pages.
 */
export const paletteJs = (app: PaletteApp | null, icons: Readonly<Record<string, string>>) =>
  renderClient(paletteSource, {
    __PALETTE_APP__: JSON.stringify(app).replaceAll("<", "\\u003c"),
    __PALETTE_ICONS__: JSON.stringify(icons).replaceAll("<", "\\u003c"),
    __PALETTE_TYPOS__: typos.toString(),
  })
