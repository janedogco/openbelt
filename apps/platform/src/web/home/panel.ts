import frameRemixedSource from "@openbelt/client/frame-remixed.browser.js" with { type: "text" }
import framePanelSource from "@openbelt/client/frame-panel.bundle.txt" with { type: "text" }
import { TINT_STYLE_JS } from "../../lib/colors.ts"
import { renderClient } from "@openbelt/client/inline"
import { renderHtml } from "../ui/html.ts"
import { icon } from "./icons.ts"

export const PANEL_ICONS = {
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

export const PANEL_CSS = `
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
.side-panel .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; flex: none; }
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
.row .sub.err { color: var(--openbelt-color-error); }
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
.pb > .gapped { margin-top: 18px; }
/* The Share popover under the app's name (sharePop), a sheet on a phone. */
.sp-h { display: flex; align-items: center; gap: 2px; margin: 0 0 10px; }
.sp-h h3 { margin: 0; font: 600 14px/1.2 var(--openbelt-font-body); letter-spacing: 0; }
.sp-h .iconbtn { margin-left: -8px; }
.sp-sep { height: 1px; margin: 10px 0 6px; background: var(--openbelt-color-border); }
@media (max-width: 820px) {
  .sp-h h3 { font-size: 16px; }
}
button.row:active, .op:active { transform: translateY(1px); }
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
.row.visit { flex-wrap: wrap; }
.row.visit .ops { flex-basis: 100%; justify-content: flex-start; }
.row.visit .note { flex-basis: 100%; margin: 0; padding: 0; }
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
export const PANEL_SCRIPT = renderClient(framePanelSource, {
  __TINT_STYLE_FN__: TINT_STYLE_JS,
})

const toastIcon = (name: "circleCheck" | "key") => renderHtml(icon(name, "toast-icon"))

/**
 * A remix just made (the remix page lands on /d/<app>?_ob_remixed=<the secrets it still needs, comma separated>). With nothing
 * missing, a one-line status toast says it's ready. Otherwise an ask, like the notification and device asks, names the
 * secrets its functions need, with Add secret, which opens the first one's page (settings.ts secretPage; that page leads
 * to the next). The address loses the query.
 */
export const REMIXED_SCRIPT = renderClient(frameRemixedSource, {
  __ICON_CIRCLE_CHECK__: JSON.stringify(toastIcon("circleCheck")),
  __ICON_KEY__: JSON.stringify(toastIcon("key")),
})
