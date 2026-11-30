// Build page (/build) and Studio CSS: minimal prompt-only Build page and the Studio left-panel/header styles,
// built exclusively on OpenBelt's brand tokens and components.css.
import studioBuildSource from "@openbelt/client/studio-build.browser.js" with { type: "text" }
import {
  MAIN_CSS,
  MAIN_SCRIPT,
  NAV_PREFETCH,
  switcherPreconnect,
  workspaceShell,
  type Top,
} from "../home/index.ts"
import { html, rawHtml, renderHtml } from "../ui/html.ts"
import { PWA_HEAD } from "../ui/pwa.ts"
import { THEME_SCRIPT } from "../ui/theme.ts"

/** Studio styles for the app frame (left panel swap, header controls, feed, composer, phone sheet). */
export const STUDIO_CSS = `
.ob-shell { transition: grid-template-columns 240ms var(--openbelt-ease); }
.ob-shell.ag-mode { --sb-w: 400px; }
.ob-app-shell.ag-mode { grid-template-columns: var(--sb-w, 400px) minmax(0, 1fr); }
.ob-app-shell.ag-mode .ob-sb { display: flex; }
.sbn { display: contents; }
.agc { display: none; }
.ag-mode .sbn { display: none; }
.ag-mode .agc { display: flex; flex-direction: column; flex: 1; min-height: 0; animation: st-in 240ms var(--openbelt-ease); }
.ag-mode .ob-sb { padding: 0 var(--openbelt-space-sm) var(--openbelt-space-sm); gap: 0; }
.ob-app-shell.ag-mode .ob-canvas-wrap { padding: 0 var(--openbelt-space-sm) var(--openbelt-space-sm) 0; }
.ag-mode .panel-toggle, .ag-mode .app-back { display: none; }
.ob-app-shell.ag-mode header.head { grid-template-columns: minmax(0, 1fr); gap: 6px; height: 56px; padding: var(--openbelt-space-sm) 0; }
.ob-app-shell.ag-mode .st-ctl { grid-column: 1; }
@keyframes st-in { from { opacity: 0; transform: translateX(-8px); } }

.st-card { display: contents; }
.st-grip { display: none; }
.st-sb-head { display: flex; align-items: center; gap: 6px; height: 56px; padding: var(--openbelt-space-sm) 0; flex: none; min-width: 0; }
.st-sb-head .st-done-btn { width: 32px; height: 32px; padding: 0; flex: none; }
.st-sb-head .st-done-btn .icon { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.st-sb-name { display: flex; align-items: center; min-width: 0; flex: 0 1 auto; }
.st-sb-name .namemenu { max-width: 100%; }
.st-sb-name .namebtn { max-width: 100%; }
.st-sb-name .namemenu .menu, .st-sb-name .sharepop { left: 0; translate: none; }
.st-back { display: none; align-items: center; grid-column: 1; justify-self: start; }
.st-back .btn { width: 32px; height: 32px; padding: 0; }
.st-back .icon { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }

.st-banner-slot { flex: none; }
.st-banner-slot:empty { display: none; }
.ob-app-shell .ob-canvas:has(#st-draft-strip) { background: repeating-linear-gradient(-45deg, transparent 0 7px, color-mix(in srgb, var(--openbelt-color-warning) 5%, transparent) 7px 14px), color-mix(in srgb, var(--openbelt-color-warning) 7%, var(--openbelt-color-neutral)); }
.ob-app-shell .ob-canvas:has(#st-draft-strip) > .stage { border-radius: var(--openbelt-radius-lg) var(--openbelt-radius-lg) 0 0; overflow: hidden; background: var(--openbelt-color-neutral); box-shadow: 0 -0.5px 0 var(--openbelt-color-border), 0 -2px 8px rgb(0 0 0 / 0.035); }
.ob-app-shell .ob-canvas:has(#st-draft-strip) > .stage.studio-narrow { background: var(--openbelt-color-subtle); }
.st-draft-strip { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 32px; padding: 4px 10px 4px 14px; background: transparent; color: var(--openbelt-color-warning); font: 550 12px/1.25 var(--openbelt-font-body); }
.st-draft-strip-l { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
.st-draft-strip-r { display: inline-flex; align-items: center; gap: 8px; flex: none; }
.st-draft-dot { width: 7px; height: 7px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-warning); flex: none; }
.st-draft-strip-sub { font-weight: 450; opacity: 0.84; }
.st-hood-sep { opacity: 0.42; }
.st-hood-action { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 9px; border: 0; border-radius: 999px; background: color-mix(in srgb, var(--openbelt-color-warning) 14%, transparent); color: var(--openbelt-color-warning); font: 550 11.5px/1 var(--openbelt-font-body); cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.st-hood-action .icon { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.st-hood-action:hover, .st-hood-action:focus-visible { background: color-mix(in srgb, var(--openbelt-color-warning) 22%, transparent); }
.st-hood-action:disabled { opacity: 0.5; cursor: default; }
.st-hood-cancel { height: 24px; padding: 0 9px; border: 0; border-radius: 999px; background: transparent; color: color-mix(in srgb, var(--openbelt-color-warning) 85%, var(--openbelt-color-primary)); font: 500 11.5px/1 var(--openbelt-font-body); cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.st-hood-cancel:hover, .st-hood-cancel:focus-visible { background: color-mix(in srgb, var(--openbelt-color-warning) 14%, transparent); }
.st-hood-confirm { height: 24px; padding: 0 10px; border: 0; border-radius: 999px; background: var(--openbelt-color-error); color: var(--openbelt-color-on-primary); font: 600 11.5px/1 var(--openbelt-font-body); cursor: pointer; transition: opacity var(--openbelt-duration) var(--openbelt-ease); }
.st-hood-confirm:hover, .st-hood-confirm:focus-visible { opacity: 0.9; }
.st-hood-cancel:disabled, .st-hood-confirm:disabled { opacity: 0.55; cursor: default; }

.st-feed { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: var(--openbelt-space-md); padding: var(--openbelt-space-xs) 2px var(--openbelt-space-md); scrollbar-width: none; }
.st-feed > * { flex: none; }
.st-feed-pad { flex: none; }
.st-empty { margin: auto 0; text-align: center; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-md); padding: var(--openbelt-space-lg) var(--openbelt-space-sm); }
.st-connect-card { display: grid; gap: var(--openbelt-space-xs); padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-subtle); }
.st-connect-title { margin: 0; font: var(--openbelt-type-label); }
.st-connect-sub { margin: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.st-connect-card .btn { justify-self: start; margin-top: var(--openbelt-space-2xs); text-decoration: none; }

.st-me { align-self: flex-end; max-width: 88%; padding: 10px var(--openbelt-space-sm); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-subtle); font: var(--openbelt-type-body-md); white-space: pre-wrap; word-break: break-word; animation: st-up 140ms var(--openbelt-ease); }
.st-ai { display: grid; gap: var(--openbelt-space-xs); padding: 0 2px; font: var(--openbelt-type-body-md); line-height: 1.55; animation: st-up 140ms var(--openbelt-ease); }
.st-ai p { margin: 0; white-space: pre-wrap; word-break: break-word; }
.st-ai code { font: var(--openbelt-type-mono-sm); padding: 1px 5px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); }
@keyframes st-up { from { opacity: 0; transform: translateY(4px); } }

.st-steps { border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); overflow: hidden; }
.st-steps > summary { display: flex; align-items: center; gap: var(--openbelt-space-xs); height: 32px; padding: 0 var(--openbelt-space-sm); border-radius: var(--openbelt-radius-md); list-style: none; cursor: pointer; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.st-steps > summary:hover { color: var(--openbelt-color-primary); background-color: color-mix(in srgb, var(--openbelt-color-primary) 5%, transparent); }
.st-steps > summary:active { background-color: color-mix(in srgb, var(--openbelt-color-primary) 9%, transparent); }
.st-steps > summary::-webkit-details-marker { display: none; }
.st-steps > summary .chev { width: 14px; height: 14px; transition: transform var(--openbelt-duration) var(--openbelt-ease); color: var(--openbelt-color-muted); fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.st-steps[open] > summary .chev { transform: rotate(90deg); }
.st-steps ul { list-style: none; margin: 0; padding: 0 var(--openbelt-space-sm) var(--openbelt-space-xs); display: grid; gap: 2px; }
.st-steps li { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-height: 26px; font: var(--openbelt-type-body-sm); }
.st-steps li .st-step-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-steps li .tool, .st-working-row .tool { margin-left: auto; font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); flex: none; }
.st-steps li .icon { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.st-steps li .ok { color: var(--openbelt-color-success); }
.st-steps li .err, .st-ended .err { color: var(--openbelt-color-error); }
.st-think, .st-working { border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); overflow: hidden; }
.st-think > summary { display: flex; align-items: center; gap: var(--openbelt-space-xs); height: 30px; padding: 0 var(--openbelt-space-sm); border-radius: var(--openbelt-radius-md); list-style: none; cursor: pointer; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.st-think > summary:hover { color: var(--openbelt-color-primary); background-color: color-mix(in srgb, var(--openbelt-color-primary) 5%, transparent); }
.st-think > summary:active { background-color: color-mix(in srgb, var(--openbelt-color-primary) 9%, transparent); }
.st-think > summary::-webkit-details-marker, .st-working > summary::-webkit-details-marker { display: none; }
.st-think > summary .chev, .st-working > summary .chev { width: 14px; height: 14px; flex: none; transition: transform var(--openbelt-duration) var(--openbelt-ease); color: var(--openbelt-color-muted); fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.st-think[open] > summary .chev, .st-working[open] > summary .chev { transform: rotate(90deg); }
.st-think-body { padding: 0 var(--openbelt-space-sm) var(--openbelt-space-xs); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); line-height: 1.5; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow-y: auto; }
.st-working > summary { list-style: none; cursor: pointer; border-radius: var(--openbelt-radius-md); transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.st-working > summary:hover { background-color: color-mix(in srgb, var(--openbelt-color-primary) 5%, transparent); }
.st-working > summary:active { background-color: color-mix(in srgb, var(--openbelt-color-primary) 9%, transparent); }
.st-working-body { display: grid; gap: var(--openbelt-space-xs); padding: 0 var(--openbelt-space-sm) var(--openbelt-space-xs); }
.st-working-body .st-think-body { padding: 0; }
.st-working-code { margin: 0; padding: var(--openbelt-space-xs) var(--openbelt-space-sm); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-neutral); font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); white-space: pre-wrap; word-break: break-word; max-height: 180px; overflow-y: auto; }
.st-working-row { display: flex; align-items: center; gap: var(--openbelt-space-xs); padding: 6px var(--openbelt-space-sm); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); font: var(--openbelt-type-body-sm); }
.st-spin { width: 14px; height: 14px; flex: none; border-radius: 50%; corner-shape: round; border: 1.5px solid var(--openbelt-color-border-strong); border-top-color: var(--openbelt-color-primary); animation: st-rot 0.8s linear infinite; }
@keyframes st-rot { to { transform: rotate(360deg); } }
.st-ended { display: flex; align-items: center; gap: var(--openbelt-space-xs); padding: var(--openbelt-space-xs) var(--openbelt-space-sm); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); font: var(--openbelt-type-body-sm); }
.st-ended .icon { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; }

.st-foot { display: grid; gap: var(--openbelt-space-xs); padding-top: var(--openbelt-space-xs); }
.st-box { display: grid; gap: var(--openbelt-space-xs); padding: 10px var(--openbelt-space-sm) var(--openbelt-space-xs); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: color-mix(in srgb, var(--openbelt-color-primary) 8%, transparent); transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.st-box:focus-within { background: color-mix(in srgb, var(--openbelt-color-primary) 11%, transparent); }
.st-box textarea { all: unset; font: var(--openbelt-type-body-md); color: var(--openbelt-color-primary); min-height: 44px; max-height: 160px; overflow-y: auto; white-space: pre-wrap; word-break: break-word; }
.st-box textarea::placeholder { color: var(--openbelt-color-muted); }
.st-row { display: flex; align-items: center; gap: var(--openbelt-space-2xs); }
.st-send { width: 32px; height: 32px; padding: 0; }
.st-send .icon, .st-ctl .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }

.st-ctl { display: none; align-items: center; gap: var(--openbelt-space-xs); grid-column: 3; min-width: 0; }
.ag-mode .st-ctl { display: flex; }
.st-gap { flex: 1; }
.namemenu .menu .kbd { margin-left: auto; }

.stage.studio-narrow { background: var(--openbelt-color-subtle); padding: var(--openbelt-space-lg); display: flex; align-items: center; justify-content: center; container-type: size; overflow: hidden; }
.stage.studio-narrow .frame { width: min(393px, 100cqw, calc(100cqh * 393 / 852)); height: auto; aspect-ratio: 393 / 852; border-radius: 44px; corner-shape: round; box-shadow: 0 0 0 6px var(--openbelt-color-surface), 0 0 0 7px var(--openbelt-color-border-strong), 0 24px 48px -20px rgb(0 0 0 / 0.35); background: var(--openbelt-color-neutral); }
.frame.st-framed { position: relative; }
.frame.st-framed > iframe.st-slot { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; z-index: 1; visibility: hidden; }
.frame.st-framed > iframe.st-slot.st-slot-active { z-index: 2; visibility: visible; }
.frame > iframe.st-draft-frame { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; z-index: 3; opacity: 0; pointer-events: none; transition: opacity 160ms var(--openbelt-ease); background: var(--openbelt-color-neutral); }
.frame > iframe.st-draft-frame.visible { opacity: 1; }
.st-blank { position: absolute; inset: 0; display: grid; place-items: center; gap: var(--openbelt-space-xs); align-content: center; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-md); background: var(--openbelt-color-neutral); z-index: 4; }
.st-blank[hidden] { display: none; }

@media (max-width: 820px) {
  .ob-app-shell.ag-mode .ob-canvas-wrap { padding: 0; }
  .ob-app-shell.ag-mode header.head { grid-template-columns: auto minmax(0, 1fr) auto; gap: 4px; height: 52px; padding: 0 10px 0 4px; }
  .ob-app-shell.ag-mode .st-back { display: flex; grid-column: 1; }
  .ob-app-shell.ag-mode .st-back .btn { width: 36px; height: 36px; }
  .ob-app-shell.ag-mode .namemenu { grid-column: 2; justify-self: start; min-width: 0; max-width: 100%; }
  .ob-app-shell.ag-mode .namebtn { max-width: 100%; }
  .ob-app-shell.ag-mode .st-ctl { grid-column: 3; justify-self: end; }
  .st-sb-head { display: none; }
  .ob-app-shell.ag-mode .st-ctl .st-gap { display: none; }
  .ob-app-shell.ag-mode .st-ctl .btn { height: 32px; padding: 0 12px; font-size: 13px; }
  .ob-shell.ag-mode .ob-sb { display: flex; position: fixed; left: 0; right: 0; bottom: 0; top: auto; height: 84dvh; width: 100%; padding: 0; background: var(--openbelt-color-sidebar); border-radius: var(--openbelt-radius-lg) var(--openbelt-radius-lg) 0 0; box-shadow: 0 -8px 28px rgb(0 0 0 / 0.2), 0 0 0 0.5px var(--openbelt-color-border), 0 300px 0 0 var(--openbelt-color-sidebar); transform: translate3d(0, 0, 0); will-change: transform; visibility: visible; pointer-events: auto; overflow: visible; z-index: 30; transition: none; }
  .ob-shell.ag-mode .agc { animation: none; height: 100%; overflow: visible; }
  .st-card { display: flex; flex-direction: column; flex: 1; min-height: 0; height: 100%; position: relative; padding: 0 var(--openbelt-space-sm) 0; overflow: visible; }
  .st-grip { display: flex; align-items: center; justify-content: center; position: relative; width: 100%; height: 24px; padding: 0; border: 0; background: none; cursor: grab; flex: none; touch-action: none; outline: none; }
  .st-grip::before { content: ""; position: absolute; inset: -10px 0; }
  .st-grip-bar { width: 38px; height: 4px; border-radius: 2px; background: var(--openbelt-color-border-strong); transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
  .st-grip:focus-visible .st-grip-bar { background: var(--openbelt-color-primary); }
  .st-feed { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; -webkit-overflow-scrolling: touch; }
  .st-foot { position: relative; z-index: 3; flex: none; background: var(--openbelt-color-sidebar); padding: 4px 0 max(var(--openbelt-space-sm), env(safe-area-inset-bottom)); will-change: transform; touch-action: none; }
  .st-box { padding: 8px var(--openbelt-space-sm); }
  .st-box textarea { min-height: 24px; font-size: 16px; line-height: 1.4; }
  .bp .st-box textarea { font-size: 16px; line-height: 1.45; }
  .st-ctl .seg { display: none; }
  .st-draft-strip { padding: 6px 12px; }
  .st-draft-hide-sm { display: none; }
  .stage.studio-narrow { padding: 0; background: var(--openbelt-color-neutral); container-type: normal; }
  .stage.studio-narrow .frame { width: 100%; height: 100%; aspect-ratio: auto; border-radius: 0; box-shadow: none; }
}
@media (pointer: coarse) {
  .st-box textarea, .bp .st-box textarea { font-size: 16px; }
}
`

const BUILD_PAGE_CSS = `
.ob-canvas:has(.page.bp) { background: light-dark(#edeae1, var(--openbelt-color-neutral)); }
.page.bp { min-height: calc(100dvh - 48px); display: grid; place-items: center; align-content: center; padding: var(--openbelt-space-lg); max-width: none; gap: var(--openbelt-space-sm); }
.bp-wrap { width: min(640px, 100%); display: grid; gap: var(--openbelt-space-sm); }
.bp .st-box { border-radius: 32px; clip-path: none; padding: 20px 16px 14px 24px; background: light-dark(#f8f7f3, #191815); box-shadow: 0 1px 2px light-dark(rgba(12, 11, 10, 0.04), rgba(0, 0, 0, 0.3)), 0 10px 28px -18px light-dark(rgba(46, 38, 26, 0.12), rgba(0, 0, 0, 0.55)); }
.bp .st-box:focus-within { background: light-dark(#fbfaf6, #1f1e1a); }
@supports (corner-shape: squircle) {
  .bp .st-box { border-radius: 54px; }
}
.bp .st-box textarea { min-height: 78px; font: var(--openbelt-type-body-lg); }
.bp-go { width: 38px; height: 38px; padding: 0; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-primary); color: var(--openbelt-color-on-primary); }
.bp-go:hover:not(:disabled) { background: color-mix(in srgb, var(--openbelt-color-primary) 86%, var(--openbelt-color-on-primary)); }
.bp-go:disabled { opacity: 0.28; }
.bp-go .icon { width: 18px; height: 18px; stroke-width: 2; }
.bp-go-spin { display: none; width: 15px; height: 15px; border-radius: 50%; corner-shape: round; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: st-rot 0.8s linear infinite; }
.bp-go[data-busy="1"] .bp-go-ic { display: none; }
.bp-go[data-busy="1"] .bp-go-spin { display: block; }
@media (max-width: 820px) {
  .ob-shell:has(.page.bp), .ob-canvas:has(.page.bp) { background: light-dark(#edeae1, var(--openbelt-color-neutral)); }
  .bp .st-box { border-radius: 28px; padding: 18px 14px 12px 20px; }
  @supports (corner-shape: squircle) {
    .bp .st-box { border-radius: 44px; }
  }
  .bp-go { width: 40px; height: 40px; }
}
.bp-err { margin: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-error); }
`

export const buildPage = (p: {
  readonly top: Top
  readonly workspace: string
  readonly admin: boolean
  readonly form: string
  readonly aiConnected: boolean
  readonly connectUrl: string | null
}) => {
  const connectBanner = p.aiConnected
    ? ""
    : p.connectUrl === null
      ? html`<div class="st-connect-card">
          <p class="st-connect-title">AI is not configured</p>
          <p class="st-connect-sub">Ask an operator to set OPENBELT_AI_API_KEY to build apps.</p>
        </div>`
      : html`<div class="st-connect-card">
          <p class="st-connect-title">Connect AI to build</p>
          <p class="st-connect-sub">
            Connect OpenRouter or paste an API key once to build and edit apps.
          </p>
          <a class="btn btn-primary" id="build-connect" href="${p.connectUrl}">Connect AI</a>
        </div>`

  const content = html`<main class="page bp">
    <div class="bp-wrap">
      ${connectBanner}
      <div class="st-box">
        <textarea
          id="build-prompt"
          rows="3"
          placeholder="What should we build?"
          aria-label="What should we build?"
        ></textarea>
        <div class="st-row">
          <span class="st-gap"></span>
          <button
            class="btn btn-primary bp-go"
            type="button"
            id="build-go"
            data-form="${p.form}"
            aria-label="Build"
            disabled
          >
            <svg class="icon bp-go-ic" viewBox="0 0 24 24" aria-hidden="true">
              <path d="m5 12 7-7 7 7" />
              <path d="M12 19V5" />
            </svg>
            <span class="bp-go-spin" aria-hidden="true"></span>
          </button>
        </div>
      </div>
      <p class="bp-err" id="build-error" role="alert" hidden></p>
    </div>
  </main>`

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        ${switcherPreconnect(p.top.switcher)} ${NAV_PREFETCH}
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>Build · ${p.workspace} · OpenBelt</title>
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        ${rawHtml(PWA_HEAD)}
        <style>
          ${rawHtml(MAIN_CSS)}${rawHtml(STUDIO_CSS)}${rawHtml(BUILD_PAGE_CSS)}
        </style>
      </head>
      <body>
        ${workspaceShell(
          {
            ...p.top,
            workspace: p.workspace,
            admin: p.admin,
            here: "build",
          },
          content,
        )}
        <script>
          ${rawHtml(MAIN_SCRIPT)}
        </script>
        <script>
          ${rawHtml(studioBuildSource)}
        </script>
      </body>
    </html>`)
}
