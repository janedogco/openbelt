import { renderClient } from "@openbelt/client/inline"
import frameHostSource from "@openbelt/client/frame-host.browser.js" with { type: "text" }
import frameNameMenuSource from "@openbelt/client/frame-name-menu.browser.js" with { type: "text" }
import framePanelSource from "@openbelt/client/frame-panel.bundle.txt" with { type: "text" }
import framePublicHostSource from "@openbelt/client/frame-public-host.browser.js" with { type: "text" }
import framePublicMenuSource from "@openbelt/client/frame-public-menu.browser.js" with { type: "text" }
import frameRemixedSource from "@openbelt/client/frame-remixed.browser.js" with { type: "text" }
import studioLoaderSource from "@openbelt/client/studio-loader.browser.js" with { type: "text" }
import { APPLE_TOUCH_ICON_URL, FAVICON_URL } from "../ui/favicon.ts"
import { FONTS_CSS } from "../ui/fonts.ts"
import { PWA_HEAD, STUDIO_SCRIPT_URL } from "../ui/pwa.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { DEVICE_SCRIPT } from "./device.ts"
import markSvg from "../../../../../brand/logo/tile-light.svg" with { type: "text" }
import { THEME_SCRIPT } from "../ui/theme.ts"
import baseCss from "../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import { TINT_STYLE_JS } from "../../lib/colors.ts"
import {
  APP_FRAME_CSS,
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
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import type { Standing } from "../../auth/door.ts"
import { appTitleOf } from "@openbelt/model"
import { FRAMED_QUERY } from "../../lib/public.ts"

/** What the frame knows of its viewer and the app's panel when it's served; the panel's pages load the rest when opened. */
export type FramePanel = {
  /** The app's display name (openbelt.json "title"), or null when unset. */
  readonly title?: string | null
  readonly access: Standing
  /** The viewer's form token, for saving panel changes (auto-update for any signed-in viewer; view/public/history for owners and admins). */
  readonly form: string | null
  /** The workspace's name, which the "Who can view it" choices say. */
  readonly workspace: string
  /** Whether the viewer has pinned this app to their workspace sidebar. */
  readonly pinned?: boolean
  /** Studio editing metadata for owners/admins: lazy-loaded Solid 2.0 island config. */
  readonly studio?: {
    readonly preview: string
    readonly appOrigin: string
    readonly draftOnly: boolean
    readonly initialOpen: boolean
  }
}

/** Workspace shell chrome around an app framed inside a workspace (shared with Today, Apps and Settings). */
export type FrameShell = {
  readonly top: Top
  readonly admin: boolean
  /** The app's 18px tile in the centered shell bar: its colour and Lucide icon SVG (or null for its initial). */
  readonly tile: { readonly color: string; readonly icon: string | null }
}

const PANEL_ICONS = {
  panel: renderHtml(icon("panelRight")),
  info: renderHtml(icon("info")),
  history: renderHtml(icon("history")),
  data: renderHtml(icon("database")),
  logs: renderHtml(icon("fileText")),
  stats: renderHtml(icon("activity")),
  users: renderHtml(icon("users")),
  globe: renderHtml(icon("globe")),
  lock: renderHtml(icon("lock")),
  building: renderHtml(icon("building")),
  check: renderHtml(icon("check")),
  left: renderHtml(icon("chevronLeft")),
  right: renderHtml(icon("chevronRight")),
  x: renderHtml(icon("x")),
  copy: renderHtml(icon("copy")),
  pencil: renderHtml(icon("pencil")),
  bell: renderHtml(icon("bell")),
  refresh: renderHtml(icon("refreshCw")),
  eye: renderHtml(icon("eye")),
  undo: renderHtml(icon("undo")),
  remix: renderHtml(icon("gitFork")),
  alert: renderHtml(icon("alert")),
  download: renderHtml(icon("download")),
  laptop: renderHtml(icon("laptop")),
  monitor: renderHtml(icon("monitor")),
  settings: renderHtml(icon("settings")),
}

/** What the panel's script starts from: the frame's panel and the icons it draws. */
type PanelConfig = FramePanel & { readonly app: string; readonly icons: typeof PANEL_ICONS }

/** The panel's config as JSON in a <script>: no "</script>" can end it early. */
const scriptJson = (config: PanelConfig) => JSON.stringify(config).replaceAll("<", "\\u003c")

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

const PANEL_CSS = `
.panel-toggle { width: max(32px, var(--openbelt-control-height)); height: max(32px, var(--openbelt-control-height)); display: grid; place-items: center; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); cursor: pointer; flex: none; }
.panel-toggle:hover, .panel-toggle:focus-visible, .panel-toggle[aria-expanded="true"] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.side-panel { display: none; height: 100dvh; min-height: 0; flex-direction: column; background: var(--openbelt-color-sidebar); padding: 12px 10px; overflow: hidden; }
.side-panel.open { display: flex; }
.side-panel .page { flex: 1; min-height: 0; display: flex; flex-direction: column; max-width: none; margin: 0; padding: 0; background: transparent; }
.ph { display: flex; align-items: center; gap: 4px; min-height: 34px; padding: 0; margin-bottom: 6px; flex: none; }
.ph h2 { font: 600 14px/1.2 var(--openbelt-font-body); letter-spacing: 0; flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; }
.ph h2 .icon { color: var(--openbelt-color-muted); }
.iconbtn { width: 32px; height: 32px; display: grid; place-items: center; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); cursor: pointer; flex: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.iconbtn:hover, .iconbtn:focus-visible { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.iconbtn:active { background: var(--openbelt-color-border); }
@media (max-width: 820px), (pointer: coarse) { .iconbtn { width: 44px; height: 44px; } }
.side-panel .icon, .panel-toggle .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.side-panel .app-tile > .icon { width: 54%; height: 54%; stroke-width: 2; }
.pb { flex: 1; min-height: 0; overflow: auto; padding: 0; scrollbar-width: none; overscroll-behavior: contain; }
.pb > * + * { margin-top: 8px; }
.side-panel .list { border: 0; background: none; gap: 2px; }
.side-panel .list > :not([hidden]) ~ :not([hidden]) { border-top: 0; }
.side-panel .list > :not(.row) { padding: 0; }
.side-panel .seg { display: flex; }
.pill { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border: 0; border-radius: 11px; background: none; box-shadow: inset 0 0 0 1px var(--openbelt-color-border-strong); color: var(--openbelt-color-muted); font: 550 11px/1 var(--openbelt-font-body); cursor: pointer; flex: none; }
.pill .icon { width: 11px; height: 11px; }
.pill:hover, .pill:focus-visible { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.pill.on, .pill.live { color: var(--openbelt-color-primary); }
.pill.live { color: var(--openbelt-color-success); box-shadow: inset 0 0 0 1px currentColor; cursor: default; height: 20px; }
.row { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 34px; padding: 5px 8px 5px 9px; border: 0; border-radius: var(--openbelt-radius-sm); background: none; text-align: left; color: inherit; font: var(--openbelt-type-label); font-weight: 500; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
button.row, a.row { cursor: pointer; }
a.row { text-decoration: none; }
button.row:hover, button.row:focus-visible, a.row:hover, a.row:focus-visible { background: var(--openbelt-color-subtle); }
a.row:active { background: var(--openbelt-color-border); }
.row > .icon:first-child { color: var(--openbelt-color-muted); }
.row .l { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.row .v { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); white-space: nowrap; }
.row .v.warn { color: var(--openbelt-color-error); }
.row .chev { color: var(--openbelt-color-border-strong); width: 14px; height: 14px; }
.row .sub { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); margin-top: 1px; }
.row .tick { width: 18px; height: 18px; stroke-width: 2; color: var(--openbelt-color-primary); }
.mono { font: var(--openbelt-type-mono-sm); }
.note { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); line-height: 1.5; padding: 0 9px; }
.note.error { color: var(--openbelt-color-error); }
.glabel { font: 550 11.5px/1.2 var(--openbelt-font-body); color: var(--openbelt-color-muted); padding: 10px 9px 5px; margin: 0; }
.okdot { width: 7px; height: 7px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-success); display: inline-block; margin-right: 6px; }
.okdot.bad { background: var(--openbelt-color-error); }
dl.kv { display: grid; grid-template-columns: auto 1fr; gap: 8px 16px; margin-left: 0; margin-right: 0; margin-bottom: 0; padding: 0 9px; }
dl.kv dt { color: var(--openbelt-color-muted); }
dl.kv dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.link { display: flex; gap: 6px; }
.link input { flex: 1; min-width: 0; height: 30px; padding: 0 9px; border: 0; border-radius: var(--openbelt-radius-sm); background: color-mix(in srgb, var(--openbelt-color-primary) 6%, transparent); color: inherit; font: var(--openbelt-type-mono-sm); }
.link .btn { height: 30px; padding: 0 10px; font-size: 12px; }
.row .dbtn { flex: none; height: 28px; padding: 0 12px; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
.row .dbtn.loading { opacity: 1; }
.row .dbtn .dspin { width: 11px; height: 11px; border-radius: 50%; corner-shape: round; border: 1.6px solid color-mix(in srgb, currentColor 24%, transparent); border-top-color: currentColor; animation: ob-dspin .7s linear infinite; flex: none; }
@keyframes ob-dspin { to { transform: rotate(360deg); } }
.row .sub.err { color: var(--openbelt-color-error); }
@media (max-width: 820px), (pointer: coarse) { .row .dbtn { height: 36px; padding: 0 14px; font-size: 14px; } }
pre.log { margin-left: 0; margin-right: 0; margin-bottom: 0; padding: 10px; border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-neutral); box-shadow: 0 0 0 0.5px var(--openbelt-color-border); font: var(--openbelt-type-mono-sm); white-space: pre-wrap; overflow-wrap: anywhere; color: var(--openbelt-color-muted); }
pre.log .error { color: var(--openbelt-color-error); }
pre.log .warn { color: var(--openbelt-color-warning); }
.kpis { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.kpi { padding: 10px 12px; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); box-shadow: 0 0 0 0.5px var(--openbelt-color-border); min-width: 0; }
.kpi .k { font: 550 12px/1.2 var(--openbelt-font-body); color: var(--openbelt-color-muted); }
.kpi .n { font: 600 22px/1.15 var(--openbelt-font-display); margin-top: 6px; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kpi .d { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); margin-top: 2px; }
.kpi .d.up { color: var(--openbelt-color-success); }
.kpi .d.bad { color: var(--openbelt-color-error); }
.chart { padding: 12px 12px 8px; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); box-shadow: 0 0 0 0.5px var(--openbelt-color-border); }
.chart svg { display: block; width: 100%; height: 96px; }
.chart .bar { fill: var(--openbelt-color-primary); opacity: 0.35; }
.chart .bar.now { opacity: 1; }
.chart .grid { stroke: var(--openbelt-color-border); stroke-width: 1; stroke-dasharray: 2 3; }
.chart .axis, .chart .top span { display: flex; justify-content: space-between; font: var(--openbelt-type-body-sm); font-size: 11px; color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.chart .axis { margin-top: 6px; }
.chart .top { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px; }
.chart .top b { font: 600 13px/1.2 var(--openbelt-font-body); }
.meter { display: block; height: 4px; border-radius: 2px; background: var(--openbelt-color-subtle); margin-top: 6px; overflow: hidden; }
.meter i { display: block; height: 100%; background: var(--openbelt-color-primary); opacity: 0.6; border-radius: 2px; }
.headcard { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; padding: 4px 6px; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.headcard:hover, .headcard:focus-visible { background: var(--openbelt-color-subtle); }
.headcard:active { transform: translateY(1px); }
.headcard .s .okdot { margin-right: 5px; }
.pb > .gapped { margin-top: 18px; }
/* The Share popover under the app's name (sharePop), a sheet on a phone. */
.sharepop { position: absolute; top: calc(100% + 6px); left: 0; z-index: 25; width: 340px; padding: 14px; border-radius: var(--openbelt-radius-lg); background: var(--openbelt-color-neutral); box-shadow: 0 0 0 0.5px var(--openbelt-color-border-strong), 0 16px 40px rgb(0 0 0 / 0.18); }
.share-scrim { position: fixed; inset: 0; z-index: 24; }
.sharepop[hidden], .share-scrim[hidden] { display: none; }
.sp-h { display: flex; align-items: center; gap: 2px; margin: 0 0 10px; }
.sp-h h3 { margin: 0; font: 600 14px/1.2 var(--openbelt-font-body); letter-spacing: 0; }
.sp-h .iconbtn { margin-left: -8px; }
.sharepop .link { display: flex; gap: 6px; margin-top: 10px; }
.sharepop .row { padding-left: 6px; }
.sp-sep { height: 1px; margin: 10px 0 6px; background: var(--openbelt-color-border); }
.namemenu .mi .mv { margin-left: auto; padding-left: 16px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.namemenu .mi .mv:empty { display: none; }
@media (max-width: 820px) {
  .share-scrim { z-index: 44; background: rgb(0 0 0 / 0.32); }
  .sharepop { position: fixed; top: auto; left: 0; right: 0; bottom: 0; z-index: 45; width: auto; max-height: 85dvh; overflow: auto; padding: 18px 16px max(20px, env(safe-area-inset-bottom)); border-radius: 18px 18px 0 0; box-shadow: 0 -10px 40px rgb(0 0 0 / 0.2); }
  .sp-h h3 { font-size: 16px; }
}
.headcard .app-tile { --size: 26px; }
button.row:active, .op:active { transform: translateY(1px); }
.headcard .l { flex: 1; min-width: 0; }
.headcard .t { display: block; font: 600 13.5px/1.2 var(--openbelt-font-body); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.headcard .s { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 1px; }
.row .v { max-width: 50%; overflow: hidden; text-overflow: ellipsis; }
.row .l.one { overflow: hidden; }
.row .l.one .tt, .row .l.one .sub { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.row[aria-pressed="true"] .l.one .tt, .row[aria-pressed="true"] .l.one .sub { white-space: normal; overflow-wrap: break-word; }
.row.on > .icon:first-child { color: var(--openbelt-color-success); }
button.row:disabled, .op:disabled { cursor: default; }
.busy { opacity: 0.55; }
.textbtn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 9px; border: 0; background: none; color: var(--openbelt-color-muted); font: 550 12px/1 var(--openbelt-font-body); cursor: pointer; }
.pb > .textbtn { margin-top: 2px; }
.side-panel .textbtn .icon { width: 13px; height: 13px; }
.textbtn:hover, .textbtn:focus-visible { color: var(--openbelt-color-primary); }
.textbtn:active { transform: translateY(1px); }
.ops { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
.op { height: 26px; padding: 0 9px; border: 0; border-radius: 13px; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: 550 12px/1 var(--openbelt-font-body); cursor: pointer; }
.op:hover, .op:focus-visible { color: var(--openbelt-color-primary); }
.op[aria-pressed="true"] { background: color-mix(in srgb, var(--openbelt-color-success) 18%, transparent); color: var(--openbelt-color-success); }
.row .chev.down { transform: rotate(90deg); }
.who-opts { display: grid; gap: 4px; }
.who-opts .row { gap: 11px; min-height: 52px; padding: 8px 10px; border-radius: var(--openbelt-radius-md); }
.who-opts .row[aria-checked="true"] { background: var(--openbelt-color-sidebar-selected); }
.who-opts .wtt { display: flex; align-items: center; gap: 8px; font: 600 13.5px/1.25 var(--openbelt-font-body); }
.who-now { padding: 1px 6px; border-radius: 9px; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: 550 10.5px/1.4 var(--openbelt-font-body); }
.who-dot { width: 18px; height: 18px; flex: none; border-radius: 50%; corner-shape: round; box-shadow: inset 0 0 0 1.5px var(--openbelt-color-border-strong); transition: box-shadow var(--openbelt-duration) var(--openbelt-ease); }
.who-opts .row[aria-checked="true"] .who-dot { box-shadow: inset 0 0 0 5px var(--openbelt-color-primary); }
.who-confirm { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding-top: 12px; }
.who-confirm .btn { width: 100%; height: 36px; }
@media (max-width: 820px), (pointer: coarse) { .who-confirm .btn { height: 44px; } }
.who-err { padding: 10px 2px 0; }
.who-note { margin: 0; padding: 10px 10px 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-md); line-height: 1.45; }
.found { display: grid; gap: 10px; margin: 0 4px 8px; padding: 12px; border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: color-mix(in srgb, var(--openbelt-color-error) 8%, var(--openbelt-color-neutral)); }
.found .h { display: flex; align-items: flex-start; gap: 10px; font-weight: 600; }
.found .h .icon { margin-top: 2px; color: var(--openbelt-color-error); }
.found p { margin: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.codeline { border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-neutral); box-shadow: 0 0 0 0.5px var(--openbelt-color-border); font: var(--openbelt-type-mono-sm); overflow: hidden; }
.codeline + .codeline { margin-top: 6px; }
.codeline .f { display: flex; justify-content: space-between; gap: 8px; padding: 6px 10px; color: var(--openbelt-color-muted); border-bottom: 1px solid var(--openbelt-color-border); }
.codeline .f span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.codeline .f span:last-child { flex: none; }
.codeline .ln { padding: 4px 10px; white-space: pre; overflow: hidden; text-overflow: ellipsis; background: color-mix(in srgb, var(--openbelt-color-error) 14%, transparent); }
.rlist { display: grid; gap: 2px; padding: 4px; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); box-shadow: 0 0 0 0.5px var(--openbelt-color-border); }
.rlist .row { border-radius: var(--openbelt-radius-sm); padding: 6px 8px; }
.rlist .app-tile { --size: 30px; }
.rlist .t { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rlist .s { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.link input.flash { animation: link-flash 1.6s ease-out; }
@keyframes link-flash { 0%, 40% { background: color-mix(in srgb, var(--openbelt-color-success) 22%, var(--openbelt-color-surface)); } }
/* A preview is honey: a soft tint of it in each theme's own colours, its text and eye a shade that reads on that tint. */
:root { --preview: #eab45c; --preview-mix: 30%; --preview-text: #eab45c; }
:root[data-theme="light"] { --preview: #d99a2b; --preview-mix: 22%; --preview-text: #7a5512; }
@media (prefers-color-scheme: light) { :root[data-theme="system"] { --preview: #d99a2b; --preview-mix: 22%; --preview-text: #7a5512; } }
.vrow { border-radius: var(--openbelt-radius-sm); }
.vrow.on { background: var(--openbelt-color-sidebar-selected); }
.vrow.on button.row:hover { background: none; }
.vact { padding: 0 8px 10px; display: grid; gap: 8px; }
.vact .btn { width: 100%; justify-content: center; }
.pill.seen { box-shadow: none; background: color-mix(in srgb, var(--preview) 28%, var(--openbelt-color-neutral)); color: var(--preview-text); cursor: default; }
.spin { width: 14px; height: 14px; border-radius: 50%; corner-shape: round; border: 2px solid var(--openbelt-color-border-strong); border-top-color: var(--openbelt-color-primary); animation: spin 0.8s linear infinite; flex: none; }
@keyframes spin { to { transform: rotate(360deg); } }
.made { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 12px; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); box-shadow: 0 0 0 0.5px var(--openbelt-color-border); font: var(--openbelt-type-body-sm); }
.made .l { flex: 1; min-width: 0; }
.made .okdot { margin: 0; flex: none; }
.made .textbtn { color: var(--openbelt-color-primary); padding: 6px 8px; }
.frame.previewing { display: flex; flex-direction: column; }
.frame.previewing iframe { flex: 1; min-height: 0; height: auto; }
.pvbar { display: flex; align-items: center; gap: 8px; min-height: 48px; padding: 6px 8px 6px 14px; background: color-mix(in srgb, var(--preview) var(--preview-mix), var(--openbelt-color-surface)); box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--preview) 30%, transparent); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); flex: none; }
.pvbar .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; flex: none; color: var(--preview-text); }
.pvbar .l { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pvbar b { font-weight: 600; }
.pvbar .s { color: var(--openbelt-color-muted); }
.pvbtn { height: 32px; padding: 0 12px; border: 0; border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-neutral); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--preview) 25%, transparent); color: inherit; font: 550 13px/1 var(--openbelt-font-body); cursor: pointer; flex: none; }
.pvbtn:hover, .pvbtn:focus-visible { background: var(--openbelt-color-subtle); }
.pvbtn:active { transform: translateY(1px); }
.pvbtn.primary { background: var(--openbelt-color-accent); color: var(--openbelt-color-on-accent); box-shadow: none; }
.pvbtn.primary:hover, .pvbtn.primary:focus-visible { opacity: 0.88; }
.pvbtn:disabled { opacity: 0.6; cursor: default; }
@media (max-width: 820px) {
.pvbar .s { display: none; }
.side-panel { position: fixed; inset: 0; z-index: 40; border-left: 0; border-radius: 0; box-shadow: none; padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left)); }
}
`

/** The panel's pages, drawn in the browser from GET /a/<app>/_panel when it opens. A page swaps in place, with no motion. */
const PANEL_SCRIPT = renderClient(framePanelSource, {
  __TINT_STYLE_FN__: TINT_STYLE_JS,
})

/**
 * The frame's own script: the app's page loads with the address's hash (a server never sees it) and has the keyboard at once, unless the
 * person already moved it elsewhere; the address bar and the tab follow the page as it moves (its path, query, hash and title, as the
 * page says in a message only the app's own origin, in this frame, can send). The theme reaches the page without one: the server tells
 * it (reporter.ts), and the frame's color-scheme sets its prefers-color-scheme where the browser lets it.
 */
const FRAME_SCRIPT = frameHostSource

const nameMenu = (
  name: string,
  title: string,
  src: string,
  canShare: boolean,
  canEdit: boolean,
  tile: FrameShell["tile"],
  workspaceName: string,
): SafeHtml => {
  const page = new URL(src)

  const editItem = canEdit
    ? html`<button class="menu-item mi" id="name-edit" role="menuitem">
          ${icon("pencil")}<span>Edit</span><span class="kbd"><span class="cmd">⌘</span>E</span>
        </button>
        <div class="menu-sep" role="separator"></div>`
    : ""

  // Share opens the panel script's Share popover under the name; its value (who can view it) comes from the panel's data.
  const shareItem = canShare
    ? html`<button class="menu-item mi" id="name-share" role="menuitem" data-act="share">
        ${icon("share")}<span>Share</span><span class="mv"></span>
      </button>`
    : ""

  const appTile = html`<span class="app-tile" style="--tile:${tile.color}" aria-hidden="true"
    >${tile.icon === null ? title.charAt(0) : rawHtml(tile.icon)}</span
  >`

  return html`<div class="namemenu">
    <button
      class="namebtn"
      id="name-btn"
      aria-haspopup="menu"
      aria-expanded="false"
      aria-controls="name-menu"
    >
      ${appTile}<span class="name-label">${title}</span>${icon("chevronDown")}
    </button>
    <div class="menu overlay" id="name-menu" role="menu" hidden>
      ${editItem}${shareItem}<button class="menu-item mi" id="name-copy" role="menuitem">
        ${icon("copy")}<span>Copy link</span>
      </button>
      <div class="menu-sep" role="separator"></div>
      ${rawHtml(
        platformPlugins
          .internalUiSlots("app-panel-section")
          .map((slot) =>
            slot.render({
              appName: name,
              workspaceName,
              canManage: canShare,
            }),
          )
          .filter((part): part is string => part !== undefined)
          .join(""),
      )}<a
        class="menu-item mi"
        id="name-open"
        role="menuitem"
        href="${`${page.origin}/_open?to=${encodeURIComponent(page.pathname + page.search)}`}"
        target="_blank"
        rel="noopener"
        >${icon("maximize")}<span>Fullscreen</span></a
      >
    </div>
  </div>`
}

/**
 * The name menu's script. Fullscreen names the page shown now: the address bar follows the app's page (FRAME_SCRIPT). Pinning
 * delegates to the shared workspace sidebar (`openbeltTogglePin`) and stays in sync when toggled from the sidebar rows. The menu
 * closes on a pick, Escape, a click outside it, or a click into the app (its frame takes the focus from this window).
 */
const NAME_MENU_SCRIPT = frameNameMenuSource

const toastIcon = (name: "circleCheck" | "key") => renderHtml(icon(name, "toast-icon"))

/**
 * A remix just made (the remix page lands on /a/<app>?_ob_remixed=<the secrets it still needs, comma separated>). With nothing
 * missing, a one-line status toast says it's ready. Otherwise an ask, like the notification and device asks, names the
 * secrets its functions need, with Add secret, which opens the first one's page (settings.ts secretPage; that page leads
 * to the next). The address loses the query.
 */
const REMIXED_SCRIPT = renderClient(frameRemixedSource, {
  __ICON_CIRCLE_CHECK__: JSON.stringify(toastIcon("circleCheck")),
  __ICON_KEY__: JSON.stringify(toastIcon("key")),
})

const STUDIO_LOADER_SCRIPT = renderClient(studioLoaderSource, {
  __STUDIO_SCRIPT_URL__: JSON.stringify(STUDIO_SCRIPT_URL),
})

export const appFrame = (name: string, src: string, panel: FramePanel, shell: FrameShell) => {
  const displayTitle = appTitleOf(name, panel.title)
  const shown = panel.access !== "none"
  const studio = panel.access === "manage" && panel.form !== null ? panel.studio : undefined

  const config: PanelConfig = { ...panel, app: name, icons: PANEL_ICONS }

  const studioConfigJson =
    studio === undefined
      ? ""
      : JSON.stringify({
          app: name,
          form: panel.form ?? "",
          liveSrc: src,
          appOrigin: studio.appOrigin,
          preview: studio.preview,
          draftOnly: studio.draftOnly,
          initialOpen: studio.initialOpen,
        }).replaceAll("<", "\\u003c")

  const appBack = html`<a
    class="btn btn-ghost btn-square app-back"
    id="app-back"
    href="/"
    aria-label="Back to Apps"
    title="Back to Apps"
  >
    ${icon("chevronLeft")}
  </a>`

  const canvasHeader = html`<header class="head">
    ${appBack}${studio !== undefined ? html`<div class="st-back" id="studio-back"></div>` : ""}${nameMenu(name, displayTitle, src, panel.access === "manage", studio !== undefined, shell.tile, panel.workspace)}${studio !== undefined ? html`<div class="st-ctl" id="studio-header"></div>` : ""}${shown ? html`<button class="panel-toggle" id="panel-toggle" data-act="toggle" aria-expanded="false" aria-controls="panel" aria-label="App details" title="App details">${icon("panelRight")}</button>` : ""}
  </header>`

  const content = html`${studio !== undefined ? html`<div class="st-banner-slot" id="studio-banner"></div>` : ""}
    <main class="stage">
      <div class="frame">
        ${studio?.draftOnly ? html`<div class="st-blank" id="studio-blank"><span class="st-spin"></span><span>Building draft…</span></div>` : ""}
        <iframe
          title="${displayTitle}"
          data-src="${studio?.draftOnly ? "about:blank" : src}"
          data-origin="${new URL(src).origin}"
          allow="clipboard-write; fullscreen"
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

  return renderHtml(html`<!doctype html>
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
          ${rawHtml(MAIN_CSS)}${rawHtml(APP_FRAME_CSS)}${rawHtml(NAME_MENU_CSS)}${shown ? rawHtml(PANEL_CSS) : ""}${
            studio !== undefined
              ? rawHtml(
                  platformPlugins
                    .internalUiSlots("frame-css")
                    .map((slot) => slot.css)
                    .join(""),
                )
              : ""
          }
        </style>
      </head>
      <body>
        ${workspaceShell(
          {
            ...shell.top,
            workspace: panel.workspace,
            admin: shell.admin,
            here: null,
            activeApp: name,
            mobileHeader: false,
            shellClass: studio?.initialOpen ? "ob-app-shell ag-mode" : "ob-app-shell",
            canvasHeader,
            studio: studio !== undefined,
            aside: shown
              ? html`<aside class="side-panel" id="panel" aria-label="App details"></aside>`
              : undefined,
            paletteApp: {
              name,
              title: panel.title ?? null,
              panel: shown,
              manage: panel.access === "manage",
            },
          },
          content,
        )}
        <script>
          {
            ${rawHtml(MAIN_SCRIPT)}
          }
        </script>
        <script>
          ${rawHtml(NAME_MENU_SCRIPT)}
        </script>
        <script>
          ${rawHtml(REMIXED_SCRIPT)}
        </script>
        ${
          shown
            ? html`<script type="application/json" id="panel-config">
                  ${rawHtml(scriptJson(config))}
                </script>
                <script>
                  ${rawHtml(PANEL_SCRIPT)}
                </script>`
            : ""
        }
        ${
          studio !== undefined
            ? html`<script type="application/json" id="studio-config">
                  ${rawHtml(studioConfigJson)}
                </script>
                <script>
                  ${rawHtml(STUDIO_LOADER_SCRIPT)}
                </script>`
            : ""
        }
      </body>
    </html>`)
}

/**
 * The public host's page load of a public app: the OpenBelt bar (the logo to OpenBelt, then the app's name, a menu with Remix
 * and Copy link), then the app's page in a frame on the same address. The frame's own request (Sec-Fetch-Dest: iframe)
 * gets the page itself, so does anything that isn't a browser opening the page; the address bar follows the page.
 */
export const publicFrame = (name: string, home: string, remix: string) =>
  renderHtml(html`<!doctype html>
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
            <iframe title="${name}" allow="clipboard-write; fullscreen" allowfullscreen></iframe>
          </div>
        </main>
        <script>
          ${rawHtml(PUBLIC_FRAME_SCRIPT)}
        </script>
        <script>
          ${rawHtml(PUBLIC_MENU_SCRIPT)}
        </script>
      </body>
    </html>`)

/** The public bar's name menu: Remix (a link) and Copy link. It closes on a pick, Escape, a click outside it, or a click into the app. */
const PUBLIC_MENU_SCRIPT = framePublicMenuSource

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
  renderHtml(html`<!doctype html>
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
    </html>`)
