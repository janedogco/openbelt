import { PWA_HEAD } from "./pwa.ts"
import { DEVICE_CSS, DEVICE_SCRIPT } from "./frame-device.ts"
import markSvg from "../../../brand/logo/tile-light.svg" with { type: "text" }
import { THEME_SCRIPT } from "./theme.ts"
import baseCss from "../../../brand/css/base.css" with { type: "text" }
import tokensCss from "../../../brand/css/tokens.css" with { type: "text" }
import { TINT_STYLE_JS } from "./colors.ts"
import {
  escape,
  icon,
  MAIN_CSS,
  MAIN_SCRIPT,
  NAV_PREFETCH,
  switcherPreconnect,
  workspaceShell,
  type Top,
} from "./home.ts"
import type { Standing } from "./door.ts"
import { FRAMED_QUERY } from "./public.ts"

/** What the frame knows of its viewer and the app's panel when it's served; the panel's pages load the rest when opened. */
export type FramePanel = {
  readonly access: Standing
  /** The viewer's form token, for saving panel changes (auto-update for any signed-in viewer; view/public/history for owners and admins). */
  readonly form: string | null
  /** The workspace's name, which the "Who can view it" choices say. */
  readonly workspace: string
  /** Whether the viewer has pinned this app to their workspace sidebar. */
  readonly pinned?: boolean
}

/** Workspace shell chrome around an app framed inside a workspace (shared with Today, Apps and Settings). */
export type FrameShell = {
  readonly top: Top
  readonly admin: boolean
  /** The app's 18px tile in the centered shell bar: its colour and Lucide icon SVG (or null for its initial). */
  readonly tile: { readonly color: string; readonly icon: string | null }
}

const PANEL_ICONS = {
  panel: icon("panelRight"),
  info: icon("info"),
  history: icon("history"),
  data: icon("database"),
  logs: icon("fileText"),
  stats: icon("activity"),
  users: icon("users"),
  globe: icon("globe"),
  lock: icon("lock"),
  building: icon("building"),
  check: icon("check"),
  left: icon("chevronLeft"),
  right: icon("chevronRight"),
  x: icon("x"),
  copy: icon("copy"),
  pencil: icon("pencil"),
  bell: icon("bell"),
  refresh: icon("refreshCw"),
  eye: icon("eye"),
  undo: icon("undo"),
  remix: icon("gitFork"),
  alert: icon("alert"),
  download: icon("download"),
}

/** What the panel's script starts from: the frame's panel and the icons it draws. */
type PanelConfig = FramePanel & { readonly app: string; readonly icons: typeof PANEL_ICONS }

/** The panel's config as JSON in a <script>: no "</script>" can end it early. */
const scriptJson = (config: PanelConfig) => JSON.stringify(config).replaceAll("<", "\\u003c")

/** Shared iframe surface rules for both the workspace-framed app and the public host bar. */
const SHARED_FRAME_CSS = `
.frame { height: 100%; min-height: 0; overflow: clip; background: transparent; }
iframe { border: 0; width: 100%; height: 100%; display: block; color-scheme: light; background: transparent; }
:root[data-theme="dark"] iframe { color-scheme: dark; }
@media (prefers-color-scheme: dark) { :root[data-theme="system"] iframe { color-scheme: dark; } }
`

/** An app inside the shared two-tone workspace shell: centered shell bar (aligned with the sidebar switcher) over the squircle canvas. */
const APP_FRAME_CSS = `
body { height: 100dvh; overflow: clip; background: var(--openbelt-color-sidebar); }
.ob-app-shell { height: 100dvh; min-height: 0; overflow: clip; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
.ob-app-shell.panel-open { grid-template-columns: var(--sb-w, 240px) minmax(0, 1fr) 292px; }
.ob-app-shell.panel-open .ob-canvas-wrap { padding-right: 0; }
.ob-app-shell.panel-open .panel-toggle { display: none; }
.ob-app-shell .ob-sb { height: 100%; }
.ob-app-shell .ob-canvas-wrap { flex-direction: column; height: 100%; min-height: 0; padding: 0 8px 8px 0; }
.ob-app-shell .ob-canvas { position: relative; flex: 1; height: auto; min-height: 0; overflow: hidden; clip-path: none; }
.ob-app-shell .ob-canvas::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 0.5px var(--openbelt-color-border); pointer-events: none; z-index: 1; }
.ob-app-shell header.head { display: grid; grid-template-columns: minmax(36px, 1fr) minmax(0, auto) minmax(36px, 1fr); align-items: center; gap: 8px; height: 54px; padding: 12px 2px 8px 2px; flex: none; background: transparent; }
.app-mob-menu { display: none; grid-column: 1; justify-self: start; }
.ob-app-shell .namemenu { grid-column: 2; justify-self: center; margin-right: 0; max-width: 100%; }
.ob-app-shell .namebtn { height: 34px; padding: 0 8px 0 6px; gap: 7px; font-weight: 600; }
.ob-app-shell .namebtn .app-tile { --size: 20px; flex: none; }
.ob-app-shell .namebtn .app-tile > .icon { width: 54%; height: 54%; stroke-width: 2; color: inherit; }
.ob-app-shell .namemenu .menu { left: 50%; translate: -50% 0; }
.ob-app-shell .sharepop { left: 50%; translate: -50% 0; }
.ob-app-shell .panel-toggle { grid-column: 3; justify-self: end; }
.stage { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); }
${SHARED_FRAME_CSS}
.ob-app-shell .frame iframe { opacity: 0; transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1); }
.ob-app-shell .frame iframe.ready { opacity: 1; }
@media (max-width: 820px) {
  body { background: var(--openbelt-color-neutral); }
  .ob-app-shell { display: flex; flex-direction: column; height: 100dvh; background: var(--openbelt-color-neutral); }
  .ob-app-shell.panel-open .panel-toggle { display: grid; }
  .ob-app-shell .ob-sb { height: 100dvh; }
  .ob-app-shell .ob-canvas-wrap { flex: 1; height: auto; min-height: 0; padding: 0; }
  .ob-app-shell .ob-canvas { height: 100%; min-height: 0; }
  .ob-app-shell .ob-canvas::after { display: none; }
  .ob-app-shell header.head { grid-template-columns: minmax(44px, 1fr) minmax(0, auto) minmax(44px, 1fr); height: 52px; padding: 0 6px; background: var(--openbelt-color-neutral); box-shadow: inset 0 -0.5px 0 var(--openbelt-color-border); }
  .ob-app-shell .namebtn { height: 44px; padding: 0 8px 0 6px; }
  .ob-app-shell .sharepop { left: 0; translate: none; }
  .ob-app-shell .panel-toggle { width: 36px; height: 36px; }
  .app-mob-menu { display: inline-grid; width: 44px; height: 44px; }
}
@media (max-width: 560px) {
  .ob-app-shell header.head { height: 48px; }
}
`

/** The standalone bar around a public app on the public host (no workspace sidebar). */
const PUBLIC_FRAME_CSS = `
body { padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); height: 100dvh; display: grid; grid-template-rows: auto 1fr; overflow: clip; background: var(--openbelt-color-surface); }
header.head { display: flex; align-items: center; gap: 0; height: 52px; padding: 0 14px; }
.home { display: inline-flex; align-items: center; justify-content: center; gap: 8px; width: 36px; height: 36px; padding: 0; border-radius: var(--openbelt-radius-sm); flex: none; color: var(--openbelt-color-muted); text-decoration: none; }
.home-logo { width: 16px; height: 16px; flex: none; }
.home-logo .t { fill: currentColor; }
.home-logo .s { fill: var(--openbelt-color-surface); }
.home:hover, .home:focus-visible { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.home:active { transform: translateY(1px); }
.divider { width: 8px; height: 18px; color: var(--openbelt-color-border-strong); flex: none; }
.stage { min-height: 0; padding: 0 10px 10px; }
${SHARED_FRAME_CSS}
.frame { border-radius: var(--openbelt-radius-lg); box-shadow: 0 0 0 0.5px var(--openbelt-color-border); }
@media (max-width: 560px) {
header.head { height: 48px; padding: 0 var(--openbelt-space-xs); }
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
.sharepop[hidden], .share-scrim[hidden] { display: none; }
.share-scrim { display: none; }
.sp-h { display: flex; align-items: center; gap: 2px; margin: 0 0 10px; }
.sp-h h3 { margin: 0; font: 600 14px/1.2 var(--openbelt-font-body); letter-spacing: 0; }
.sp-h .iconbtn { margin-left: -8px; }
.sharepop .link { display: flex; gap: 6px; margin-top: 10px; }
.sharepop .row { padding-left: 6px; }
.sp-sep { height: 1px; margin: 10px 0 6px; background: var(--openbelt-color-border); }
.namemenu .mi .mv { margin-left: auto; padding-left: 16px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.namemenu .mi .mv:empty { display: none; }
@media (max-width: 820px) {
  .share-scrim { display: block; position: fixed; inset: 0; z-index: 44; background: rgb(0 0 0 / 0.32); }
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
.pvbtn.primary { background: var(--openbelt-color-action); color: var(--openbelt-color-on-action); box-shadow: none; }
.pvbtn.primary:hover, .pvbtn.primary:focus-visible { opacity: 0.88; }
.pvbtn:disabled { opacity: 0.6; cursor: default; }
@media (max-width: 820px) {
.pvbar .s { display: none; }
.side-panel { position: fixed; inset: 0; z-index: 40; border-left: 0; border-radius: 0; box-shadow: none; padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left)); }
}
`

/**
 * The panel's pages, drawn in the browser from GET /a/<app>/_panel when it opens. A page swaps in place, with no motion. Plain
 * string concatenation, no template literals: this is a template literal itself.
 */
const PANEL_SCRIPT = `(() => {
const C = JSON.parse(document.getElementById("panel-config").textContent)
const I = C.icons
const panel = document.getElementById("panel")
const shell = document.getElementById("ob-shell")
const toggle = document.getElementById("panel-toggle")
const S = { open: false, nav: [], data: null, error: null, saving: false, busy: null, saveError: null, copied: null, range: "30", everyone: false, notify: null, notifying: false, updating: false, installing: false, installed: false, share: false, vis: false, pending: null, secrets: null, prompted: false, fresh: false, flash: false, seen: null, seeing: false, making: false, made: null, versionError: null }
// The Share popover hangs under the app's name (the name menu's Share opens it); a sheet on a phone.
const pop = document.createElement("div")
pop.className = "sharepop"
pop.setAttribute("role", "dialog")
pop.setAttribute("aria-label", "Share")
pop.hidden = true
const scrim = document.createElement("div")
scrim.className = "share-scrim"
scrim.hidden = true
document.querySelector(".namemenu")?.append(pop)
document.body.append(scrim)
const shareValue = () => { const v = document.querySelector("#name-share .mv"); if (v) v.textContent = S.data ? VIEW[S.data.view].title : "" }
document.getElementById("name-btn")?.addEventListener("click", () => { if (S.data) shareValue(); else if (manage) load().then(shareValue) })
const openShare = () => { S.share = true; S.vis = false; S.pending = null; S.secrets = null; S.saveError = null; if (!S.data) load(); render() }
const closeShare = () => { S.share = false; S.vis = false; S.pending = null; S.secrets = null; S.saveError = null }
document.addEventListener("pointerdown", (e) => { if (S.share && !S.saving && !e.target.closest(".sharepop, #name-share")) { closeShare(); render() } })
// A click into the app's frame gives it the focus, and this window none: that closes it too, as the name menu does. A save that
// deploys (who can view it, what visitors can use) reloads the frame, which takes the focus too: that one keeps it open.
let reloading = 0
addEventListener("blur", () => { if (S.share && !S.saving && Date.now() > reloading) { closeShare(); render() } })
const frame = document.querySelector(".frame")
const inner = frame.querySelector("iframe")
const bar = document.createElement("div")
bar.className = "pvbar"
const narrow = matchMedia("(max-width: 720px)")
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
const mobile = ios || /Android/.test(navigator.userAgent)
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
const units = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]]
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })
const ago = (iso) => {
  if (!iso) return ""
  const s = (new Date(iso).getTime() - Date.now()) / 1000
  for (const [u, n] of units) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u)
  return "just now"
}
const day = (iso) => iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : ""
const manage = C.access === "manage"
const PAGES = [
  { id: "about", icon: "info", title: "About" },
  { id: "stats", icon: "stats", title: "Stats", manage: true },
  { id: "history", icon: "history", title: "History", manage: true },
  { id: "data", icon: "data", title: "Data", manage: true },
  { id: "logs", icon: "logs", title: "Logs", manage: true },
].filter((p) => manage || !p.manage)
const VIEW = {
  private: { icon: "lock", title: "Private", value: "Private", sub: "Only you and workspace admins" },
  workspace: { icon: "building", title: "Workspace", value: "Workspace", sub: "Anyone with a link and in the " + C.workspace + " workspace" },
  public: { icon: "globe", title: "Public", value: "Public", sub: "Anyone with the link, no sign-in" },
}
const OPS = [["read", "Read"], ["create", "Add"], ["update", "Edit"], ["delete", "Delete"]]
const chev = I.right.replace('class="icon"', 'class="icon chev"')
const close = '<button class="iconbtn" data-act="close" aria-label="Close">' + I.panel + "</button>"
const back = '<button class="iconbtn" data-act="back" aria-label="Back">' + I.left + "</button>"
const errors = () => S.data && S.data.details ? S.data.details.logs.filter((l) => l.level === "error").length : 0
const valueOf = (id) => {
  const d = S.data
  if (!d) return ""
  if (id === "about") return d.live ? "Live " + esc(ago(d.live.at)) : "Not live yet"
  if (id === "remixes") return String(d.remixes.count)
  if (id === "history") return d.details.versions.length + (d.details.versions.length === 1 ? " version" : " versions")
  if (id === "data") return d.details.collections.length + (d.details.collections.length === 1 ? " collection" : " collections")
  if (id === "stats") { const p = d.details.usage.windows["7"].people; return p ? p + (p === 1 ? " person" : " people") + " this week" : "No opens this week" }
  if (id === "logs") return errors() ? errors() + (errors() === 1 ? " error" : " errors") : '<span class="okdot"></span>No errors'
  return ""
}
const row = (p) => '<button class="row" data-act="go" data-page="' + p.id + '">' + I[p.icon] + '<span class="l">' + p.title + '</span><span class="v' + (p.id === "logs" && errors() ? " warn" : "") + '">' + valueOf(p.id) + "</span>" + I.right.replace('class="icon"', 'class="icon chev"') + "</button>"
const tile = () => { const d = S.data; return '<div class="app-tile" style="--tile:' + esc(d ? d.color : "var(--openbelt-color-muted)") + '">' + (d && d.icon ? d.icon : esc(C.app.slice(0, 1))) + "</div>" }
const byline = () => { const d = S.data; if (!d) return S.error ? "" : "Loading"; return "By " + esc(d.owner.name || d.owner.email) }
const copy = (url, key) => '<button class="btn btn-secondary" data-act="copy" data-url="' + esc(url) + '" data-key="' + key + '">' + I.copy + (S.copied === key ? "Copied" : S.fresh ? "Copy new link" : "Copy") + "</button>"
const chevDown = I.right.replace('class="icon"', 'class="icon chev down"')
/** The button that saves a change of who can view it, named for what it does from the saved choice. */
const confirmOf = (from, to) => to === "public" ? "Make public" : to === "private" ? "Make private" : from === "public" ? "Turn off public link" : "Share with workspace"
/** What making it public does, said before it is saved. */
const effectOf = () => "Anyone can view this app and remix it: its code and the data visitors can read."

/** Who can view it, for the owner or an admin, in the Share popover: radio rows, then what a change does and the button that saves it. */
function whoChoices(d) {
  const chosen = S.pending || d.view
  const views = ["private", "workspace"].concat(d.publicHost ? ["public"] : [])
  const changing = S.pending !== null && S.pending !== d.view
  // Each choice says what it means; the saved one says Now while another is picked.
  const opts = views.map((k) => { const c = VIEW[k]; const on = chosen === k; const now = changing && k === d.view ? '<span class="who-now">Now</span>' : ""; return '<button class="row" role="radio" data-act="pick" data-value="' + k + '" aria-checked="' + on + '"' + (S.saving ? " disabled" : "") + ">" + I[c.icon] + '<span class="l"><span class="wtt">' + esc(c.title) + now + '</span><span class="sub">' + esc(c.sub) + '</span></span><span class="who-dot" aria-hidden="true"></span></button>' }).join("")
  // Public means anyone can remix it too, so the choice says so before it is saved.
  const note = changing && S.pending === "public" && !S.secrets ? '<p class="who-note">' + esc(effectOf()) + "</p>" : ""
  // A key written in its code (the server looked when Make public was pressed): shown with its line, fixed first or made public anyway.
  const found = changing && S.secrets ? '<div class="found"><div class="h">' + I.alert + "<span>" + esc(S.secrets.found.length === 1 ? "This looks like " + S.secrets.found[0].kind : "These look like keys") + "</span></div><div>" + S.secrets.found.map((f) => '<div class="codeline"><div class="f"><span>' + esc(f.file) + "</span><span>line " + f.line + '</span></div><div class="ln">' + esc(f.excerpt) + "</div></div>").join("") + "</div><p>A remix copies this file. Move the key to a secret first.</p></div>" : ""
  const buttons = S.secrets
    ? '<button class="btn btn-secondary' + (S.saving ? " busy" : "") + '" data-act="anyway"' + (S.saving ? " disabled" : "") + ">" + (S.saving ? "Saving…" : "Make public anyway") + '</button><button class="btn btn-primary" data-act="fixprompt">' + (S.prompted ? "Copied" : "Copy fix prompt") + "</button>"
    : '<button class="btn btn-secondary" data-act="cancel"' + (S.saving ? " disabled" : "") + ">Cancel</button>" + '<button class="btn btn-primary' + (S.saving ? " busy" : "") + '" data-act="confirm"' + (S.saving ? " disabled" : "") + ">" + (S.saving ? "Saving…" : confirmOf(d.view, S.pending)) + "</button>"
  const confirm = changing ? note + found + (S.saveError ? '<p class="note error who-err">' + esc(S.saveError) + "</p>" : "") + '<div class="who-confirm">' + buttons + "</div>" : ""
  return '<div class="who-opts" role="radiogroup" aria-label="Who can view it">' + opts + "</div>" + confirm
}

/** The Share popover under the app's name: who can view it, the link, and what visitors can use (a page inside it). */
function sharePop() {
  const d = S.data
  if (S.vis) return '<div class="sp-h"><button class="iconbtn" data-act="vback" aria-label="Back">' + I.left + "</button><h3>What visitors can use</h3></div>" + (d ? visitors(d) : "")
  const head = '<div class="sp-h"><h3>Share</h3></div>'
  if (S.error) return head + '<p class="note error">' + esc(S.error) + "</p>"
  if (!d) return head + '<p class="note">Loading</p>'
  const changing = S.pending !== null && S.pending !== d.view
  if (changing) return head + whoChoices(d)
  const link = d.publicUrl || d.url
  const linkRow = '<div class="link"><input readonly value="' + esc(link) + '" aria-label="Link"' + (S.flash ? ' class="flash"' : "") + ">" + copy(link, "share") + "</div>"
  const vis = d.view === "public" && d.publicUrl !== null && d.details ? '<div class="sp-sep"></div><button class="row" data-act="vis">' + I.data + '<span class="l">What visitors can use</span><span class="v">' + exposed(d) + "</span>" + chev + "</button>" : ""
  return head + whoChoices(d) + linkRow + vis
}

function root() {
  const d = S.data
  const status = d ? (d.live ? '<span class="okdot"></span>Live ' + esc(ago(d.live.at)) : "Not live yet") : S.error ? "" : "Loading"
  const head = '<button class="headcard" data-act="go" data-page="about" aria-label="About ' + esc(C.app) + '">' + tile() + '<span class="l"><span class="t">' + esc(C.app) + '</span><span class="s">' + status + "</span></span></button>"
  let body = '<p class="note">Loading</p>'
  if (S.error) body = '<p class="note error">' + esc(S.error) + "</p>"
  else if (d) {
    // Where a remix came from, and the remixes of this app (remix.ts): rows like the rest, for anyone who can open the app.
    const from = d.remixedFrom ? '<a class="row" href="' + esc(d.remixedFrom.url) + '">' + I.remix + '<span class="l">Remixed from</span><span class="v">' + esc(d.remixedFrom.app + (d.remixedFrom.by ? " by " + d.remixedFrom.by : "")) + "</span>" + chev + "</a>" : ""
    const remixes = d.remixes && d.remixes.count > 0 ? row(TITLES.remixes) : ""
    const rows = (manage ? ["stats", "logs", "data", "history"] : []).map((id) => row(TITLES[id])).join("") + from + remixes
    const installTitle = mobile ? "Add to Home Screen" : "Install app"
    const installRow = '<button class="row' + (S.installing ? " busy" : "") + (S.installed ? " on" : "") + '" data-act="install"' + (S.installing ? " disabled" : "") + ">" + (S.installed ? I.check : I.download) + '<span class="l">' + (S.installed ? "Installed" : S.installing ? "Opening installer…" : installTitle) + "</span>" + chev + "</button>"
    const device = '<div class="list">' + installRow + prefsRows(d) + "</div>"
    body = (rows ? '<div class="list">' + rows + "</div>" : "") + '<div class="gapped">' + device + "</div>"
  }
  return '<div class="page"><div class="ph">' + head + close + '</div><div class="pb">' + body + "</div></div>"
}

/** Per-app viewer preferences: Notifications on this device (pwa.ts openbeltNotify) and Auto-update (saved per account). */
function prefsRows(d) {
  const rows = []
  const n = S.notify
  if (n) {
    const sub = n.blocked ? "Blocked in this browser's settings" : n.on ? "On for this device" : ""
    const label = sub
      ? '<span class="l one"><span class="tt">Notifications</span><span class="sub">' + sub + "</span></span>"
      : '<span class="l">Notifications</span>'
    rows.push('<div class="row">' + I.bell + label + '<button class="switch' + (S.notifying ? " busy" : "") + '" role="switch" data-act="notify" aria-checked="' + n.on + '" aria-label="Notifications from ' + esc(C.app) + '"' + (S.notifying || n.blocked ? " disabled" : "") + "></button></div>")
  }
  if (typeof d.autoUpdate === "boolean") {
    const on = d.autoUpdate
    rows.push('<div class="row">' + I.refresh + '<span class="l">Auto-update</span><button class="switch' + (S.updating ? " busy" : "") + '" role="switch" data-act="auto-update" aria-checked="' + on + '" aria-label="Auto-update ' + esc(C.app) + '"' + (S.updating ? " disabled" : "") + "></button></div>")
  }
  return rows.join("")
}

/** How many ops and functions visitors may use: the Share page's count for What visitors can use. */
function exposed(d) {
  const block = d.details.public || {}
  const n = Object.values(block.collections || {}).reduce((sum, ops) => sum + ops.length, 0) + Object.keys(block.functions || {}).length
  return n === 0 ? "Pages only" : n + (n === 1 ? " thing" : " things")
}

function visitors(d) {
  const block = d.details.public || {}
  const files = '<div class="row">' + I.logs + '<span class="l">Pages and files<span class="sub">Always, when public</span></span></div>'
  const collections = d.details.collections.map((c) => {
    const has = (block.collections && block.collections[c.name]) || []
    return '<div class="row">' + I.data + '<span class="l mono">' + esc(c.name) + '</span><div class="ops">' + OPS.map(([op, label]) => '<button class="op' + (S.busy === "op:" + c.name + ":" + op ? " busy" : "") + '" data-act="op" data-c="' + esc(c.name) + '" data-op="' + op + '" aria-pressed="' + has.includes(op) + '"' + (S.saving ? " disabled" : "") + ">" + label + "</button>").join("") + "</div></div>"
  }).join("")
  const functions = d.details.functions.map((f) => {
    const on = Boolean(block.functions && block.functions[f])
    return '<div class="row">' + I.stats + '<span class="l mono">' + esc(f) + '</span><button class="switch' + (S.busy === "fn:" + f ? " busy" : "") + '" role="switch" data-act="fn" data-f="' + esc(f) + '" aria-checked="' + on + '" aria-label="Visitors can run ' + esc(f) + '"' + (S.saving ? " disabled" : "") + "></button></div>"
  }).join("")
  return '<div class="list">' + files + collections + functions + "</div>" + (S.saveError ? '<p class="note error">' + esc(S.saveError) + "</p>" : "")
}

const PAGE = {
  about(d) {
    const live = d.live
    return (d.description ? "<p>" + esc(d.description) + "</p>" : '<p class="note">No description yet.</p>') +
      '<dl class="kv"><dt>Owner</dt><dd>' + esc(d.owner.name || d.owner.email) + (d.owner.name ? '<span class="note" style="display:block;padding:0">' + esc(d.owner.email) + "</span>" : "") + "</dd>" +
      "<dt>Live version</dt><dd>" + (live ? '<span class="mono">' + esc(live.version) + '</span> <span class="pill live">Live</span>' : "Not live yet") + "</dd>" +
      (live ? "<dt>Went live</dt><dd>" + esc(ago(live.at)) + "</dd>" : "") +
      "<dt>Created</dt><dd>" + esc(day(d.created)) + "</dd></dl>"
  },
  visitors,
  /** The remixes of this app: the ones this viewer can open, then how many more there are. */
  remixes(d) {
    const hidden = d.remixes.looked - d.remixes.shown.length
    const older = d.remixes.count - d.remixes.looked
    const rows = d.remixes.shown.map((r) => '<a class="row" href="' + esc(r.url) + '"><span class="app-tile" style="--tile:var(--openbelt-color-muted)">' + esc(r.app.slice(0, 1)) + '</span><span class="l"><span class="t">' + esc(r.app) + '</span><span class="s">' + esc((r.by ? r.by + " · " : "") + ago(r.at)) + "</span></span>" + chev + "</a>").join("")
    // Private: looked at, and not this viewer's to open. Older: past the newest ones the panel asks about.
    const notes = [hidden > 0 ? (rows ? hidden + " more " + (hidden === 1 ? "is" : "are") + " private." : (hidden === 1 ? "1 remix, and it is private." : hidden + " remixes, all private.")) : "", older > 0 ? older + " older " + (older === 1 ? "one is" : "ones are") + " not listed." : ""].filter(Boolean).join(" ")
    return (rows ? '<div class="rlist">' + rows + "</div>" : "") + (notes ? '<p class="note">' + notes + "</p>" : "")
  },
  history(d) {
    const live = d.live ? d.live.version : null
    const who = (by) => by === d.owner.email && d.owner.name ? d.owner.name : by
    const versions = d.details.versions.slice().sort((x, y) => y.deployedAt.localeCompare(x.deployedAt)).map((v) => {
      const on = S.seen === v.version
      const text = '<span class="l">' + esc(when(v.deployedAt)) + '<span class="sub">' + esc(who(v.by)) + "</span></span>"
      if (v.version === live) return '<div class="vrow">' + (S.seen ? '<button class="row" data-act="unsee" aria-label="Back to the live version">' + text + '<span class="pill live">Live</span></button>' : '<div class="row">' + text + '<span class="pill live">Live</span></div>') + "</div>"
      const right = on ? (S.seeing ? '<span class="spin" aria-label="Opening"></span>' : '<span class="pill seen">' + I.eye + "Viewing</span>") : ""
      const act = on ? '<div class="vact">' + (S.versionError ? '<p class="note error">' + esc(S.versionError) + "</p>" : "") + makeButton("btn btn-primary") + "</div>" : ""
      return '<div class="vrow' + (on ? " on" : "") + '"><button class="row" data-act="see" data-version="' + esc(v.version) + '"' + (S.making ? " disabled" : "") + ">" + text + right + "</button>" + act + "</div>"
    }).join("")
    const made = S.made ? '<div class="made"><span class="okdot"></span><span class="l">' + esc(S.made.label) + " is live. Open pages reloaded.</span>" + (S.made.was ? '<button class="textbtn" data-act="undo"' + (S.making ? " disabled" : "") + ">" + I.undo + (S.making ? "Undoing…" : "Undo") + "</button>" : "") + "</div>" : ""
    const envs = d.details.environments.filter((e) => !e.env.startsWith("history-")).map((e) => '<div class="row"><span class="l">' + esc(e.env) + '<span class="sub">' + [esc(e.note), esc(ago(e.lastWrite)), esc(e.by)].filter((x) => x).join(" · ") + "</span></span></div>").join("")
    return made + (S.versionError && !S.seen ? '<p class="note error">' + esc(S.versionError) + "</p>" : "") + (versions ? '<div class="list">' + versions + "</div>" : '<p class="note">No versions yet.</p>') +
      (envs ? '<div><div class="glabel">Preview environments</div><div class="list">' + envs + "</div></div>" : "")
  },
  data(d) {
    const cs = d.details.collections
    if (!cs.length) return '<p class="note">No collections yet.</p>'
    return '<div class="list">' + cs.map((c) => '<div class="row">' + I.data + '<span class="l"><span class="mono">' + esc(c.name) + '</span><span class="sub">' + [c.lastWrite ? "Last write " + esc(ago(c.lastWrite)) : "No writes yet", c.ruled ? "rules set" : "", c.writable ? "other apps can write" : ""].filter((x) => x).join(" · ") + '</span></span><span class="v">' + c.docs + (c.docs === 1 ? " doc" : " docs") + "</span></div>").join("") + "</div>"
  },
  stats(d) {
    const u = d.details.usage
    const r = S.range
    const w = u.windows[r]
    const was = u.before[r]
    const num = (n) => Number(n || 0).toLocaleString()
    const plural = (n, one, many) => num(n) + " " + (n === 1 ? one : many)
    const change = (now, before) => {
      if (!was || !before) return ""
      const p = Math.round(((now - before) / before) * 100)
      return (p >= 0 ? "\u25B2 " : "\u25BC ") + Math.abs(p) + "% on the " + r + " days before"
    }
    const tile = (k, n, line, cls) => '<div class="kpi"><div class="k">' + k + '</div><div class="n">' + n + '</div>' + (line ? '<div class="d' + (cls ? " " + cls : "") + '">' + line + "</div>" : "") + "</div>"
    const seg = '<div class="seg" role="group" aria-label="Days shown">' + ["7", "30", "90"].map((n) => '<button data-act="range" data-value="' + n + '" aria-pressed="' + (r === n) + '">' + n + " days</button>").join("") + "</div>"
    const peopleChange = was ? change(w.people, was.people) : ""
    const opensChange = was ? change(w.opens, was.opens) : ""
    const tiles = '<div class="kpis">' +
      tile("People", num(w.people), peopleChange, peopleChange.startsWith("\u25B2") ? "up" : "") +
      tile("Opens", num(w.opens), opensChange, opensChange.startsWith("\u25B2") ? "up" : "") +
      tile("Function runs", num(w.runs), w.failed ? plural(w.failed, "failed", "failed") : "none failed", w.failed ? "bad" : "") +
      tile("Last opened", u.lastOpened ? esc(u.lastOpened.length === 10 ? new Date(u.lastOpened + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }) : ago(u.lastOpened)) : "Never", w.visitors ? plural(w.visitors, "public visitor", "public visitors") : "", "") +
      "</div>"
    const count = Number(r)
    const byDay = new Map(u.days.map((x) => [x.day, x]))
    const series = []
    for (let i = count - 1; i >= 0; i--) {
      const at = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10)
      const x = byDay.get(at)
      series.push({ at, n: x ? x.people + x.visitors : 0, opens: x ? x.opens : 0 })
    }
    const most = Math.max(1, ...series.map((x) => x.n))
    const W = 300, H = 96, gap = count > 30 ? 1 : 2, bw = (W - gap * (count - 1)) / count
    const md = (at) => new Date(at + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })
    const bars = series.map((x, i) => {
      const h = x.n ? Math.max(2, (x.n / most) * (H - 4)) : 0
      return '<rect class="bar' + (i === count - 1 ? " now" : "") + '" x="' + (i * (bw + gap)).toFixed(2) + '" y="' + (H - h).toFixed(2) + '" width="' + bw.toFixed(2) + '" height="' + h.toFixed(2) + '" rx="1.5"><title>' + esc(md(x.at)) + ": " + plural(x.n, "person", "people") + ", " + plural(x.opens, "open", "opens") + "</title></rect>"
    }).join("")
    const chart = '<div class="chart"><div class="top"><b>People a day</b><span>Most: ' + num(most) + '</span></div><svg viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" role="img" aria-label="People who opened it each day">' +
      '<line class="grid" x1="0" x2="' + W + '" y1="' + H / 2 + '" y2="' + H / 2 + '"/>' + bars + '</svg><div class="axis"><span>' + esc(md(series[0].at)) + "</span><span>Today</span></div></div>"
    const people = u.people.filter((p) => p.opens[r] > 0)
    const shown = S.everyone ? people : people.slice(0, 5)
    const tint = ${TINT_STYLE_JS}
    const initials = (p) => esc((p.name || p.email).split(/[\\s@.]+/).filter((x) => x).slice(0, 2).map((x) => x[0]).join(""))
    const who = people.length ? '<div><div class="glabel">Who opens it</div><div class="list">' + shown.map((p) => '<div class="row"><span class="avatar" style="' + tint(p.email) + '">' + initials(p) + '</span><span class="l">' + esc(p.name) + '<span class="sub">' + plural(p.opens[r], "open", "opens") + '</span></span><span class="v">' + esc(ago(p.last)) + "</span></div>").join("") +
      (people.length > 5 && !S.everyone ? '<button class="row" data-act="everyone">' + I.users + '<span class="l">All ' + plural(people.length, "person", "people") + "</span>" + I.right.replace('class="icon"', 'class="icon chev"') + "</button>" : "") + "</div></div>" : ""
    const sources = u.sources.filter((x) => x.visitors[r] > 0)
    const linked = sources.reduce((a, x) => a + x.visitors[r], 0)
    const label = (x) => x.source === "direct" ? "Direct" : x.source === "other" ? "Other links" : esc(x.source)
    const from = sources.length ? '<div><div class="glabel">Public link</div><div class="list"><div class="row">' + I.globe + '<span class="l">Visitors</span><span class="v">' + num(w.visitors) + "</span></div>" +
      sources.map((x) => { const p = Math.round((x.visitors[r] / linked) * 100); return '<div class="row"><span class="l">' + label(x) + '<span class="meter"><i style="width:' + p + '%"></i></span></span><span class="v">' + p + "%</span></div>" }).join("") + "</div></div>" : ""
    const none = !w.opens && !w.runs ? '<p class="note">Nobody opened it in the last ' + r + " days.</p>" : ""
    return seg + tiles + chart + none + who + from
  },
  logs(d) {
    const lines = d.details.logs
    if (!lines.length) return '<p class="note">No log lines yet.</p>'
    const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    return "<p>" + (errors() ? '<span class="okdot bad"></span>' + errors() + (errors() === 1 ? " error" : " errors") : '<span class="okdot"></span>No errors') + "</p>" +
      '<pre class="log">' + lines.map((l) => '<span class="' + esc(l.level) + '">' + esc(time(l.at)) + " " + esc(l.level.padEnd(5)) + " " + esc(l.message) + "</span>").join("\\n") + "</pre>"
  },
}
/** A version's date and time: Today, 9:12 AM; Yesterday, 4:30 PM; Nov 15, 2:05 PM (and the year when it isn't this one). */
function when(iso) {
  const at = new Date(iso)
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5)
  if (days === 0) return "Today, " + time
  if (days === 1) return "Yesterday, " + time
  return at.toLocaleDateString(undefined, { month: "short", day: "numeric", year: at.getFullYear() === new Date().getFullYear() ? undefined : "numeric" }) + ", " + time
}
const makeButton = (cls) => '<button class="' + cls + (S.making ? " busy" : "") + '" data-act="make"' + (S.making || S.seeing ? " disabled" : "") + ">" + (S.making ? "Making live…" : "Make live") + "</button>"
const versionOf = (v) => S.data && S.data.details ? S.data.details.versions.find((x) => x.version === v) : undefined

/** The bar over the app while it shows a version that isn't live; on a phone, where the panel covers the app, it has Make live too. */
function drawBar() {
  if (!S.seen) { bar.remove(); frame.classList.remove("previewing"); return }
  const v = versionOf(S.seen)
  bar.innerHTML = I.eye + '<span class="l"><b>Viewing</b> · ' + esc(v ? when(v.deployedAt) : "") + ' <span class="s">· a copy of the live data</span></span>' +
    (narrow.matches ? '<button class="pvbtn" data-act="versions">Versions</button>' + makeButton("pvbtn primary") : '<button class="pvbtn" data-act="unsee">Close</button>')
  if (!bar.isConnected) frame.prepend(bar)
  frame.classList.add("previewing")
}

/** POST a History change ({ preview } or { live }) with the form token: the answer, or it throws the error. */
async function versionPost(change) {
  const answer = await fetch("/a/" + encodeURIComponent(C.app) + "/_panel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.assign({ form: C.form }, change)) })
  const body = await answer.json().catch(() => null)
  if (!answer.ok) throw new Error(body && body.error ? body.error : "Couldn't do that. Try again.")
  return body
}

/** History's POSTs, one at a time: two quick clicks land in the order they were made, so the frame shows the last one clicked. */
let queue = Promise.resolve()
const queued = (change) => { const next = queue.then(() => versionPost(change)); queue = next.catch(() => {}); return next }

/** The app shows a version from the viewer's own preview environment, beside the panel. */
async function see(version) {
  S.seen = version
  S.seeing = true
  S.versionError = null
  S.made = null
  if (narrow.matches) S.open = false
  render()
  try {
    const body = await queued({ preview: version })
    if (S.seen !== version) return
    frame.dataset.previewing = "1"
    inner.addEventListener("load", () => { if (S.seen === version) { S.seeing = false; render() } }, { once: true })
    inner.src = new URL(inner.dataset.src).origin + body.previewUrl
  } catch (e) {
    S.seen = null
    S.seeing = false
    S.versionError = e.message
    S.open = true
    render()
  }
}

/** Back to the live app. */
function unsee() {
  S.seen = null
  S.seeing = false
  delete frame.dataset.previewing
  inner.src = inner.dataset.src
  render()
}

/** A version goes live, as promote_app; with undo, the one before is put back and no note is left. */
async function makeLive(version, undo) {
  if (S.making) return
  const v = versionOf(version)
  S.making = true
  S.versionError = null
  render()
  try {
    const body = await queued({ live: version, from: S.data && S.data.live ? S.data.live.version : undefined })
    S.making = false
    S.made = undo ? null : { label: v ? when(v.deployedAt) : "It", was: body.previous }
    S.seen = null
    S.seeing = false
    delete frame.dataset.previewing
    inner.src = inner.dataset.src
    S.open = true
    S.nav = ["history"]
    await load()
  } catch (e) {
    S.making = false
    S.versionError = e.message
    render()
  }
}

const TITLES = { visitors: { id: "visitors", icon: "data", title: "What visitors can use" }, remixes: { id: "remixes", icon: "remix", title: "Remixes" } }
for (const p of PAGES) TITLES[p.id] = p

function page(id) {
  const t = TITLES[id]
  const body = S.error ? '<p class="note error">' + esc(S.error) + "</p>" : !S.data ? '<p class="note">Loading</p>' : PAGE[id](S.data)
  return '<div class="page"><div class="ph">' + back + "<h2>" + I[t.icon] + t.title + "</h2>" + close + '</div><div class="pb">' + body + "</div></div>"
}

function render() {
  toggle.setAttribute("aria-expanded", String(S.open))
  if (shell) shell.classList.toggle("panel-open", S.open)
  panel.classList.toggle("open", S.open)
  panel.innerHTML = S.open ? (S.nav.length ? page(S.nav[S.nav.length - 1]) : root()) : ""
  pop.hidden = !S.share
  scrim.hidden = !S.share
  pop.innerHTML = S.share ? sharePop() : ""
  shareValue()
  drawBar()
}
narrow.addEventListener("change", () => render())

async function load() {
  S.error = null
  try {
    const answer = await fetch("/a/" + encodeURIComponent(C.app) + "/_panel", { headers: { accept: "application/json" } })
    const body = await answer.json().catch(() => null)
    if (!answer.ok || !body) throw new Error(body && body.error ? body.error : "Couldn't load this app's details. Reload the page to try again.")
    S.data = body
    if (window.openbeltNotify) S.notify = await window.openbeltNotify.state(C.app).catch(() => null)
  } catch (e) {
    S.error = e.message
  }
  render()
}

/** Who can view the app ({ view }) or what visitors can use ({ public }), saved; then the panel loads again. */
async function save(change, key) {
  if (S.saving) return
  S.saving = true
  S.busy = key
  S.saveError = null
  reloading = Date.now() + 8000
  render()
  try {
    const answer = await fetch("/a/" + encodeURIComponent(C.app) + "/_panel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.assign({ form: C.form }, change)) })
    const body = await answer.json().catch(() => null)
    if (!answer.ok && body && body.secrets) { S.saving = false; S.busy = null; S.secrets = { found: body.secrets, prompt: body.prompt }; S.prompted = false; render(); return }
    if (!answer.ok) throw new Error(body && body.error ? body.error : "Couldn't save. Try again.")
    S.saving = false
    S.busy = null
    S.secrets = null
    reloading = Date.now() + 4000
    await load()
  } catch (e) {
    S.saving = false
    S.busy = null
    S.saveError = e.message
    render()
  }
}

/** The live "public" block with one collection's op, or one function, turned on or off. */
function toggled(kind, name, op) {
  const block = JSON.parse(JSON.stringify(S.data.details.public || {}))
  const part = kind === "op" ? "collections" : "functions"
  const all = block[part] || {}
  if (kind === "op") {
    const has = all[name] || []
    const next = has.includes(op) ? has.filter((x) => x !== op) : has.concat([op])
    if (next.length > 0) all[name] = next
    else delete all[name]
  } else if (all[name]) delete all[name]
  else all[name] = { secrets: [], uses: [] }
  if (Object.keys(all).length > 0) block[part] = all
  else delete block[part]
  return block
}

document.addEventListener("click", (event) => {
  const t = event.target.closest("[data-act]")
  if (!t) return
  const act = t.dataset.act
  if (act === "toggle") { S.open = !S.open; S.nav = []; closeShare(); if (S.open) load(); render() }
  else if (act === "close") { S.open = false; S.nav = []; render() }
  else if (act === "back") { S.nav.pop(); S.saveError = null; render() }
  else if (act === "go") { S.nav.push(t.dataset.page); render() }
  else if (act === "share") openShare()
  else if (act === "vis") { S.vis = true; render() }
  else if (act === "vback") { S.vis = false; S.saveError = null; render() }
  else if (act === "fixprompt" && S.secrets) navigator.clipboard.writeText(S.secrets.prompt).then(() => { S.prompted = true; render(); setTimeout(() => { S.prompted = false; render() }, 1500) })
  else if (act === "pick" && S.data && !S.saving) { const k = t.dataset.value; S.pending = k === S.data.view ? null : k; S.secrets = null; S.saveError = null; render() }
  else if (act === "cancel" && !S.saving) { S.pending = null; S.secrets = null; S.saveError = null; render() }
  else if ((act === "confirm" || act === "anyway") && S.data && S.pending) {
    const before = S.data.publicUrl || S.data.url
    save(act === "anyway" ? { view: S.pending, anyway: true } : { view: S.pending }, "view").then(() => {
      if (S.saveError || S.secrets) return
      S.pending = null
      if ((S.data.publicUrl || S.data.url) !== before) { S.fresh = true; S.flash = true; setTimeout(() => { S.flash = false; render() }, 1700) }
      render()
    })
  }
  else if (act === "op" && S.data) save({ public: toggled("op", t.dataset.c, t.dataset.op) }, "op:" + t.dataset.c + ":" + t.dataset.op)
  else if (act === "fn" && S.data) save({ public: toggled("fn", t.dataset.f) }, "fn:" + t.dataset.f)
  else if (act === "see" && !S.making) see(t.dataset.version)
  else if (act === "unsee" && !S.making) unsee()
  else if (act === "make" && S.seen) makeLive(S.seen, false)
  else if (act === "undo" && S.made && S.made.was) makeLive(S.made.was, true)
  else if (act === "versions") { S.open = true; S.nav = ["history"]; load(); render() }
  else if (act === "range") { S.range = t.dataset.value; S.everyone = false; render() }
  else if (act === "everyone") { S.everyone = true; render() }
  else if (act === "notify" && S.notify && window.openbeltNotify && !S.notifying) {
    S.notifying = true
    render()
    window.openbeltNotify.answer(C.app, !S.notify.on).then((n) => { S.notify = n }, () => {}).finally(() => { S.notifying = false; render() })
  }
  else if (act === "auto-update" && S.data && typeof S.data.autoUpdate === "boolean" && !S.updating) {
    const next = !S.data.autoUpdate
    S.updating = true
    render()
    fetch("/a/" + encodeURIComponent(C.app) + "/_panel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ form: C.form, autoUpdate: next }) })
      .then((r) => r.json().then((body) => ({ ok: r.ok, body })).catch(() => ({ ok: false, body: null })))
      .then(({ ok, body }) => {
        if (!ok || !body || typeof body.autoUpdate !== "boolean") return
        S.data.autoUpdate = body.autoUpdate
        try { inner.contentWindow.postMessage({ openbelt: "autoUpdate", value: body.autoUpdate }, new URL(inner.dataset.src).origin) } catch {}
      }, () => {})
      .finally(() => { S.updating = false; render() })
  }
  else if (act === "install" && !S.installing) {
    const appOrigin = new URL(inner.dataset.src).origin
    const openPopup = () => {
      const target = appOrigin + "/_install"
      const opened = mobile ? window.open(target, "_blank") : window.open(target, "openbelt-install-" + C.app, "popup,width=460,height=540")
      if (!opened) location.href = target
    }
    if (typeof navigator.install === "function") {
      S.installing = true
      render()
      navigator.install({ manifest: appOrigin + "/_pwa/manifest.webmanifest", manifestId: appOrigin + "/" })
        .then(() => { S.installed = true }, (e) => { if (!e || e.name !== "AbortError") openPopup() })
        .finally(() => { S.installing = false; render() })
    } else {
      openPopup()
    }
  }
  else if (act === "copy") navigator.clipboard.writeText(t.dataset.url).then(() => { S.copied = t.dataset.key; S.fresh = false; render(); setTimeout(() => { S.copied = null; render() }, 1500) })
})
addEventListener("openbelt:notify", (event) => { S.notify = event.detail; render() })
// ⌘K opens one of the panel's pages, or Who can view it on its first page (palette.ts).
window.openbeltPanel = (id) => { if (id === "who") { openShare(); return } S.open = true; closeShare(); S.saveError = null; S.nav = [id]; load(); render() }
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return
  if (S.share) { if (!S.saving) { closeShare(); render() } return }
  if (!S.open) return
  if (S.nav.length) S.nav.pop()
  else S.open = false
  render()
})
})()`

/**
 * The frame's own script: the app's page loads with the address's hash (a server never sees it) and has the keyboard at once, unless the
 * person already moved it elsewhere; the address bar and the tab follow the page as it moves (its path, query, hash and title, as the
 * page says in a message only the app's own origin, in this frame, can send). The theme reaches the page without one: the server tells
 * it (reporter.ts), and the frame's color-scheme sets its prefers-color-scheme where the browser lets it.
 */
const FRAME_SCRIPT = `(() => {
  const frame = document.querySelector("iframe");
  const origin = new URL(frame.dataset.src).origin;
  const base = "/a/" + location.pathname.split("/")[2];
  const named = document.title;
  // The frame's own focus() alone leaves the keys with this page in Chrome: its window's (one of the few calls another origin's window takes) moves them in.
  const focus = () => { if (document.activeElement === document.body || document.activeElement === frame) { frame.focus(); frame.contentWindow.focus(); } };
  const reveal = () => frame.classList.add("ready");
  frame.src = frame.dataset.src + location.hash;
  focus();
  frame.addEventListener("load", () => { reveal(); focus(); });
  setTimeout(reveal, 1200);
  addEventListener("openbelt:theme", (e) => {
    try { frame.contentWindow.postMessage({ openbelt: "theme", value: e.detail }, origin); } catch {}
  });
  // WebMCP: agents read this page's tools, so the app's functions are registered here and each call goes to the app's /sdk.js,
  // which runs it as the viewer. A page that says hello replaces the tools of the page before it.
  const tools = document.modelContext || navigator.modelContext;
  if (tools && typeof tools.registerTool === "function") {
    let current = null;
    let calls = 0;
    const waiting = new Map();
    const send = (body) => frame.contentWindow.postMessage({ openbelt: "webmcp", ...body }, origin);
    const call = (name, input) => new Promise((resolve) => {
      const id = ++calls;
      const late = setTimeout(() => { waiting.delete(id); resolve({ error: name + " got no answer from the app's page in 60 s: it has left the page, or the page has no /sdk.js", code: "no_answer" }); }, 60000);
      waiting.set(id, (value) => { clearTimeout(late); resolve(value); });
      send({ op: "call", id, name, input });
    });
    addEventListener("message", (e) => {
      if (e.source !== frame.contentWindow || e.origin !== origin || !e.data || e.data.openbelt !== "webmcp") return;
      if (e.data.op === "hello") { if (current) current.abort(); current = null; send({ op: "list" }); }
      if (e.data.op === "result") { const done = waiting.get(e.data.id); waiting.delete(e.data.id); if (done) done(e.data.value); }
      if (e.data.op !== "tools" || !Array.isArray(e.data.tools)) return;
      if (current) current.abort();
      current = new AbortController();
      for (const t of e.data.tools) {
        try {
          Promise.resolve(tools.registerTool({
            name: String(t.name), description: String(t.description), inputSchema: t.inputSchema,
            ...(t.readOnly ? { annotations: { readOnlyHint: true } } : {}),
            execute: (input) => call(String(t.name), input),
          }, { signal: current.signal })).catch(() => {});
        } catch {}
      }
    });
  }
  addEventListener("message", (e) => {
    if (e.source !== frame.contentWindow || e.origin !== origin) return;
    if (e.data && e.data.openbelt === "palette") { window.openbeltPalette && window.openbeltPalette.open(); return; }
    if (frame.parentElement.dataset.previewing) return;
    const page = e.data && e.data.openbelt === "page" ? e.data : null;
    if (page === null) return;
    if (typeof page.title === "string") document.title = page.title.trim().slice(0, 200) || named;
    const at = page.at;
    if (typeof at !== "string" || !at.startsWith("/") || at.startsWith("//")) return;
    const to = new URL(base + (at.startsWith("/?") || at.startsWith("/#") || at === "/" ? at.slice(1) : at), location.href);
    if (to.origin !== location.origin || (to.pathname !== base && !to.pathname.startsWith(base + "/"))) return;
    const next = to.pathname + to.search + to.hash;
    if (next !== location.pathname + location.search + location.hash) history.replaceState(history.state, "", next);
  });
})()`

/** The app's name in the frame's header, a menu: Fullscreen (the page in a new tab on the app's own host, without the frame) and Copy link. */
const NAME_MENU_CSS = `
.namemenu { position: relative; min-width: 0; margin-right: auto; }
.namebtn { display: flex; align-items: center; gap: 4px; max-width: 100%; height: 32px; padding: 0 6px 0 8px; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }
.namebtn span { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.namebtn:hover, .namebtn:focus-visible, .namebtn[aria-expanded="true"] { background: var(--openbelt-color-subtle); }
.namebtn:active, .namemenu .mi:active { transform: translateY(1px); }
.namemenu .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; flex: none; color: var(--openbelt-color-muted); }
.namebtn .icon { width: 14px; height: 14px; }
@media (max-width: 820px), (pointer: coarse) { .home { width: 44px; height: 44px; } .namebtn { height: 44px; } }
.namemenu .menu { position: absolute; top: calc(100% + 6px); left: 0; z-index: 20; min-width: 220px; padding: 6px; background: var(--openbelt-color-neutral); box-shadow: 0 0 0 0.5px var(--openbelt-color-border-strong), 0 16px 40px rgba(0, 0, 0, 0.18); }
.namemenu .menu[hidden] { display: none; }
.namemenu .mi { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 36px; padding: 6px 10px; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: inherit; font: inherit; text-align: left; text-decoration: none; white-space: nowrap; cursor: pointer; }
.namemenu .mi:hover, .namemenu .mi:focus-visible { background: var(--openbelt-color-subtle); outline: none; }
.namemenu .mi[data-pinned="1"] .icon { color: var(--openbelt-color-primary); }
.namemenu .mi[aria-busy="true"] { opacity: 0.55; cursor: progress; pointer-events: none; }
.namemenu .msep { height: 1px; margin: 4px 2px; background: var(--openbelt-color-border); }
@media (max-width: 560px) { .namemenu .mi { min-height: 44px; } }
`

const nameMenu = (
  name: string,
  src: string,
  canPin: boolean,
  pinned: boolean,
  canShare: boolean,
  tile: FrameShell["tile"],
) => {
  const page = new URL(src)

  const pinItem = canPin
    ? `<button class="mi" id="name-pin" role="menuitem" data-pinned="${pinned ? "1" : "0"}">${icon("pin")}<span>${pinned ? "Unpin from sidebar" : "Pin to sidebar"}</span></button>`
    : ""

  // Share opens the panel script's Share popover under the name; its value (who can view it) comes from the panel's data.
  const shareItem = canShare
    ? `<button class="mi" id="name-share" role="menuitem" data-act="share">${icon("share")}<span>Share</span><span class="mv"></span></button>`
    : ""

  const appTile = `<span class="app-tile" style="--tile:${escape(tile.color)}" aria-hidden="true">${tile.icon ?? escape(name.charAt(0))}</span>`

  return `<div class="namemenu"><button class="namebtn" id="name-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="name-menu">${appTile}<span class="name-label">${escape(name)}</span>${icon("chevronDown")}</button><div class="menu" id="name-menu" role="menu" hidden>${shareItem}<button class="mi" id="name-copy" role="menuitem">${icon("copy")}<span>Copy link</span></button><div class="msep" role="separator"></div>${pinItem}<a class="mi" role="menuitem" href="${escape(`/remix?from=${encodeURIComponent(name)}`)}">${icon("gitFork")}Remix</a><a class="mi" id="name-open" role="menuitem" href="${escape(`${page.origin}/_open?to=${encodeURIComponent(page.pathname + page.search)}`)}" target="_blank" rel="noopener">${icon("maximize")}Fullscreen</a></div></div>`
}

/**
 * The name menu's script. Fullscreen names the page shown now: the address bar follows the app's page (FRAME_SCRIPT). Pinning
 * delegates to the shared workspace sidebar (`openbeltTogglePin`) and stays in sync when toggled from the sidebar rows. The menu
 * closes on a pick, Escape, a click outside it, or a click into the app (its frame takes the focus from this window).
 */
const NAME_MENU_SCRIPT = `(() => {
  const btn = document.getElementById("name-btn");
  const menu = document.getElementById("name-menu");
  const open = document.getElementById("name-open");
  const copy = document.getElementById("name-copy");
  const pin = document.getElementById("name-pin");
  const share = document.getElementById("name-share");
  const said = copy.querySelector("span");
  const origin = new URL(open.href).origin;
  const slug = location.pathname.split("/")[2] || "";
  const app = decodeURIComponent(slug);
  const base = "/a/" + slug;
  const items = () => [...menu.querySelectorAll(".mi")];
  const syncPin = () => {
    if (!pin || !window.openbeltPinned) return;
    const pinned = window.openbeltPinned().has(app);
    pin.dataset.pinned = pinned ? "1" : "0";
    pin.querySelector("span").textContent = pinned ? "Unpin from sidebar" : "Pin to sidebar";
  };
  const show = (on, keys) => {
    menu.hidden = !on;
    btn.setAttribute("aria-expanded", String(on));
    if (!on) return;
    const at = location.pathname.slice(base.length) || "/";
    open.href = origin + "/_open?to=" + encodeURIComponent(at + location.search + location.hash);
    said.textContent = "Copy link";
    syncPin();
    if (keys) items()[0].focus();
  };
  btn.addEventListener("click", (e) => show(menu.hidden, e.detail === 0));
  open.addEventListener("click", () => show(false));
  share?.addEventListener("click", () => show(false));
  pin?.addEventListener("click", () => {
    if (pin.getAttribute("aria-busy") === "true") return;
    const next = pin.dataset.pinned !== "1";
    window.openbeltTogglePin?.(app, next, pin).then((ok) => {
      if (!ok) return;
      syncPin();
      show(false);
    });
  });
  addEventListener("openbelt:sidebar", syncPin);
  copy.addEventListener("click", () => {
    navigator.clipboard.writeText(location.href).then(
      () => { said.textContent = "Copied"; setTimeout(() => show(false), 700); },
      () => { said.textContent = "Couldn't copy"; },
    );
  });
  document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !e.target.closest(".namemenu")) show(false); });
  addEventListener("blur", () => show(false));
  document.addEventListener("keydown", (e) => {
    if (menu.hidden) return;
    if (e.key === "Escape") { show(false); btn.focus(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const list = items();
    const i = list.indexOf(document.activeElement);
    list[(i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length].focus();
  });
})()`

const toastIcon = (name: "circleCheck" | "key") =>
  icon(name).replace('class="icon"', 'class="toast-icon"')

/**
 * A remix just made (the remix page lands on /a/<app>?remixed=<the secrets it still needs, comma separated>). With nothing
 * missing, a one-line status toast says it's ready. Otherwise an ask, like the notification and device asks, names the
 * secrets its functions need, with Add secret, which opens the first one's page (settings.ts secretPage; that page leads
 * to the next). The address loses the query.
 */
const REMIXED_SCRIPT = `(() => {
  const at = new URL(location.href);
  if (!at.searchParams.has("remixed")) return;
  const needs = at.searchParams.get("remixed").split(",").filter((n) => /^[A-Za-z0-9_]+$/.test(n));
  at.searchParams.delete("remixed");
  history.replaceState(history.state, "", at.pathname + at.search + at.hash);
  const app = decodeURIComponent(location.pathname.split("/")[2] || "");
  const toast = document.createElement("div");
  toast.setAttribute("role", "status");
  const close = () => toast.remove();
  if (needs.length === 0) {
    toast.className = "toast toast-status";
    toast.innerHTML = ${JSON.stringify(toastIcon("circleCheck"))} + '<span class="toast-title">Your remix is ready</span>';
    document.body.append(toast);
    setTimeout(close, 4000);
    return;
  }
  toast.className = "toast";
  toast.innerHTML = ${JSON.stringify(toastIcon("key"))} + '<h2 class="toast-title"></h2><div class="toast-actions"><a class="btn btn-primary">Add secret</a><button type="button" class="btn btn-ghost">Not now</button></div>';
  toast.querySelector(".toast-title").textContent = "Add your " + needs.join(", ") + " to finish your remix?";
  toast.querySelector(".btn-primary").href = "/secrets/" + encodeURIComponent(app) + "/" + encodeURIComponent(needs[0]);
  toast.querySelector(".btn-ghost").addEventListener("click", close);
  document.body.append(toast);
})()`

export const appFrame = (name: string, src: string, panel: FramePanel, shell: FrameShell) => {
  const shown = panel.access !== "none"
  const canPin = panel.form !== null

  const config: PanelConfig = { ...panel, app: name, icons: PANEL_ICONS }

  const mobMenu = `<button type="button" class="sb-icbtn app-mob-menu" data-open-drawer aria-label="Open sidebar">${icon("panelLeft")}</button>`

  const canvasHeader = `<header class="head">${mobMenu}${nameMenu(name, src, canPin, panel.pinned === true, panel.access === "manage", shell.tile)}${shown ? `<button class="panel-toggle" id="panel-toggle" data-act="toggle" aria-expanded="false" aria-controls="panel" aria-label="App details" title="App details">${PANEL_ICONS.panel}</button>` : ""}</header>`
  const content = `<main class="stage"><div class="frame"><iframe title="${escape(name)}" data-src="${escape(src)}" allow="clipboard-write; fullscreen" allowfullscreen></iframe><script>${FRAME_SCRIPT}</script><script>${DEVICE_SCRIPT}</script></div></main>`

  return `<!doctype html>
<html lang="en" data-theme="system"><head>
<script>${THEME_SCRIPT}</script>
${switcherPreconnect(shell.top.switcher)}
${NAV_PREFETCH}
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escape(name)} · OpenBelt</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">${PWA_HEAD}
<style>${MAIN_CSS}${APP_FRAME_CSS}${NAME_MENU_CSS}${shown ? PANEL_CSS : ""}${DEVICE_CSS}
</style></head><body>
${workspaceShell(
  {
    ...shell.top,
    workspace: panel.workspace,
    admin: shell.admin,
    here: null,
    activeApp: name,
    mobileHeader: false,
    shellClass: "ob-app-shell",
    canvasHeader,
    aside: shown ? `<aside class="side-panel" id="panel" aria-label="App details"></aside>` : "",
    paletteApp: { name, panel: shown, manage: panel.access === "manage" },
  },
  content,
)}
<script>${MAIN_SCRIPT}</script>
<script>${NAME_MENU_SCRIPT}</script>
<script>${REMIXED_SCRIPT}</script>
${shown ? `<script type="application/json" id="panel-config">${scriptJson(config)}</script><script>${PANEL_SCRIPT}</script>` : ""}
</body></html>`
}

/**
 * The public host's page load of a public app: the OpenBelt bar (the logo to OpenBelt, then the app's name, a menu with Remix
 * and Copy link), then the app's page in a frame on the same address. The frame's own request (Sec-Fetch-Dest: iframe)
 * gets the page itself, so does anything that isn't a browser opening the page; the address bar follows the page.
 */
export const publicFrame = (name: string, home: string, remix: string) => `<!doctype html>
<html lang="en" data-theme="system"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escape(name)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${PUBLIC_FRAME_CSS}${NAME_MENU_CSS}
</style></head><body>
<header class="head"><a class="home" href="${escape(home)}" aria-label="OpenBelt">${markSvg.replace("<svg ", '<svg class="home-logo" aria-hidden="true" ')}</a><svg class="divider" viewBox="0 0 8 18" aria-hidden="true"><path d="M6 2 2 16" fill="none" stroke="currentColor" stroke-width="1"/></svg><div class="namemenu"><button class="namebtn" id="name-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="name-menu"><span>${escape(name)}</span>${icon("chevronDown")}</button><div class="menu" id="name-menu" role="menu" hidden><a class="mi" role="menuitem" href="${escape(remix)}">${icon("gitFork")}Remix</a><button class="mi" id="name-copy" role="menuitem">${icon("copy")}<span>Copy link</span></button></div></div></header>
<main class="stage"><div class="frame"><iframe title="${escape(name)}" allow="clipboard-write; fullscreen" allowfullscreen></iframe></div></main>
<script>${PUBLIC_FRAME_SCRIPT}</script>
<script>${PUBLIC_MENU_SCRIPT}</script>
</body></html>`

/** The public bar's name menu: Remix (a link) and Copy link. It closes on a pick, Escape, a click outside it, or a click into the app. */
const PUBLIC_MENU_SCRIPT = `(() => {
  const btn = document.getElementById("name-btn");
  const menu = document.getElementById("name-menu");
  const copy = document.getElementById("name-copy");
  const said = copy.querySelector("span");
  const items = () => [...menu.querySelectorAll(".mi")];
  const show = (on, keys) => {
    menu.hidden = !on;
    btn.setAttribute("aria-expanded", String(on));
    if (!on) return;
    said.textContent = "Copy link";
    if (keys) items()[0].focus();
  };
  btn.addEventListener("click", (e) => show(menu.hidden, e.detail === 0));
  copy.addEventListener("click", () => {
    navigator.clipboard.writeText(location.href).then(
      () => { said.textContent = "Copied"; setTimeout(() => show(false), 700); },
      () => { said.textContent = "Couldn't copy"; },
    );
  });
  document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !e.target.closest(".namemenu")) show(false); });
  addEventListener("blur", () => show(false));
  document.addEventListener("keydown", (e) => {
    if (menu.hidden) return;
    if (e.key === "Escape") { show(false); btn.focus(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const list = items();
    const i = list.indexOf(document.activeElement);
    list[(i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length].focus();
  });
})()`

/**
 * The public frame's script: the page loads at this address (with its hash) with the keyboard, and the address bar and title follow it.
 * The page is on this same origin (the public host sends no reporter), so the frame watches its history and title itself.
 */
const PUBLIC_FRAME_SCRIPT = `(() => {
  const frame = document.querySelector("iframe");
  const named = document.title;
  // The whole address, never the path alone: a path starting "//" would read as another host. ${FRAMED_QUERY} last in its query asks
  // for the page itself, which a CDN may keep; the page takes it off its address, and so does follow() for a page that didn't.
  const [at, ...hash] = location.href.split("#");
  frame.src = at + (at.includes("?") ? "&" : "?") + "${FRAMED_QUERY}" + (hash.length === 0 ? "" : "#" + hash.join("#"));
  const focus = () => { if (document.activeElement === document.body || document.activeElement === frame) { frame.focus(); frame.contentWindow.focus(); } };
  focus();
  const follow = () => {
    try {
      const page = frame.contentWindow.location;
      const at = page.pathname + page.search.replace(/[?&]${FRAMED_QUERY}$/, "") + page.hash;
      if (page.origin === location.origin && at !== location.pathname + location.search + location.hash) history.replaceState(history.state, "", at);
      document.title = frame.contentDocument.title.trim().slice(0, 200) || named;
    } catch {}
  };
  frame.addEventListener("load", () => {
    focus();
    follow();
    try {
      const inner = frame.contentWindow;
      new inner.MutationObserver(follow).observe(frame.contentDocument.head, { subtree: true, childList: true, characterData: true });
      for (const k of ["pushState", "replaceState"]) {
        const original = inner.history[k];
        inner.history[k] = function (...args) { const r = original.apply(this, args); follow(); return r; };
      }
      inner.addEventListener("popstate", follow);
      inner.addEventListener("hashchange", follow);
    } catch {}
  });
})()`

export const frameSignIn = (
  url: string,
) => `<!doctype html><html lang="en" data-theme="system"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in · OpenBelt</title>
<script>${THEME_SCRIPT}</script><style>${tokensCss}${baseCss}body { padding: 24px; }</style></head>
<body><p>Your session ended.</p><a href="${escape(url)}" target="_top">Sign in to continue</a></body></html>`
