// Build page (/build) and Studio CSS: minimal prompt-only Build page and the Studio left-panel/header styles,
// built exclusively on OpenBelt's brand tokens and components.css.
import { accountSlot, accountCss, accountScript } from "../../../../../web/home/ai-accounts.ts"
import mercurySource from "@openbelt/client/studio-mercury.browser.js" with { type: "text" }
import studioBuildSource from "@openbelt/client/studio-build.browser.js" with { type: "text" }
import {
  MAIN_CSS,
  MAIN_SCRIPT,
  navPrefetch,
  switcherPreconnect,
  workspaceShell,
  type Top,
} from "../../../../../web/home/index.ts"
import { html, rawHtml, renderHtml } from "../../../../../web/ui/html.ts"
import { PWA_HEAD } from "../../../../../web/ui/pwa.ts"
import { THEME_SCRIPT } from "../../../../../web/ui/theme.ts"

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
.ob-app-shell.ag-mode header.head { grid-template-columns: minmax(0, 1fr); gap: 6px; height: 56px; padding: var(--openbelt-space-sm) 0; }
.ob-app-shell.ag-mode .st-ctl { grid-column: 1; }
@keyframes st-in { from { opacity: 0; transform: translateX(-8px); } }

.st-card { display: contents; }
.st-grip { display: none; }
.st-sb-head { display: flex; align-items: center; gap: 6px; height: 56px; padding: var(--openbelt-space-sm) 0; flex: none; min-width: 0; }
.st-sb-head .st-done-btn { height: 32px; padding: 0 12px; }
.st-sb-head .st-done-btn .icon { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.st-back { display: none; align-items: center; grid-column: 1; justify-self: start; }
.st-back .btn { height: 44px; padding: 0 9px 0 6px; gap: 3px; }
.st-back .icon { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }

.st-ctl-l { display: inline-flex; align-items: center; gap: 8px; flex: none; min-width: 0; }
.st-ctl-r { display: inline-flex; align-items: center; gap: 8px; flex: none; min-width: 0; }
.st-ver-seg > button { gap: 6px; padding: 0 10px; }
.st-ver-seg .seg-ic { width: 13px; height: 13px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.85; stroke-linecap: round; stroke-linejoin: round; opacity: 0.72; transition: opacity var(--openbelt-duration) var(--openbelt-ease); }
.st-ver-seg button[aria-pressed="true"] .seg-ic { opacity: 1; }
.st-dev-btn { display: inline-grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: var(--openbelt-radius-full); background: transparent; color: var(--openbelt-color-muted); cursor: pointer; flex: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease), transform 70ms ease; }
.st-dev-btn:hover, .st-dev-btn:focus-visible { background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-primary); }
.st-dev-btn:active { transform: scale(0.95); }
.st-dev-btn[aria-pressed="true"] { background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-primary); }
.st-ghost-act { display: inline-flex; align-items: center; gap: 5px; height: 32px; padding: 0 11px; border: 0; border-radius: var(--openbelt-radius-full); background: transparent; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); cursor: pointer; flex: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease), transform 70ms ease; }
.st-ghost-act .icon { width: 14px; height: 14px; flex: none; }
.st-ghost-act:hover, .st-ghost-act:focus-visible { background: color-mix(in srgb, var(--openbelt-color-error) 10%, transparent); color: var(--openbelt-color-error); }
.st-ghost-act:active { transform: scale(0.97); }
.st-ghost-act:disabled { opacity: 0.45; cursor: default; }
.st-confirm-label { font: 550 12.5px/1 var(--openbelt-font-body); color: var(--openbelt-color-muted); white-space: nowrap; }
.st-confirm-cancel { height: 32px; padding: 0 11px; border: 0; border-radius: var(--openbelt-radius-full); background: transparent; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.st-confirm-cancel:hover, .st-confirm-cancel:focus-visible { background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-primary); }
.st-confirm-cancel:disabled { opacity: 0.5; cursor: default; }
.st-confirm-go { height: 32px; padding: 0 12px; border: 0; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-error); color: var(--openbelt-color-on-primary); font: var(--openbelt-type-label); cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), transform 70ms ease; }
.st-confirm-go:hover, .st-confirm-go:focus-visible { background: color-mix(in srgb, var(--openbelt-color-error) 88%, var(--openbelt-color-neutral)); }
.st-confirm-go:active { transform: scale(0.97); }
.st-confirm-go:disabled { opacity: 0.55; cursor: default; }

.st-feed { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: var(--openbelt-space-md); padding: var(--openbelt-space-xs) 2px var(--openbelt-space-md); scrollbar-width: none; }
.st-feed > * { flex: none; }
.st-feed-pad { flex: none; }
.st-connect-card { display: grid; gap: var(--openbelt-space-xs); padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-subtle); }
.st-connect-title { margin: 0; font: var(--openbelt-type-label); }
.st-connect-sub { margin: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.st-connect-card .btn { justify-self: start; margin-top: var(--openbelt-space-2xs); text-decoration: none; }

.st-turn-me { align-self: flex-end; max-width: 88%; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; animation: st-up 140ms var(--openbelt-ease); }
.st-me { align-self: flex-end; max-width: 88%; padding: 10px var(--openbelt-space-sm); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-subtle); font: var(--openbelt-type-body-md); white-space: pre-wrap; word-break: break-word; animation: st-up 140ms var(--openbelt-ease); }
.st-turn-me .st-me { max-width: 100%; animation: none; }
.st-sent-thumbs { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.st-sent-tile { position: relative; width: 84px; height: 62px; padding: 0; border: 0; border-radius: 10px; overflow: hidden; background: var(--openbelt-color-surface); box-shadow: 0 0 0 1px var(--openbelt-color-border-strong); cursor: pointer; transition: transform 120ms var(--openbelt-ease), box-shadow 120ms var(--openbelt-ease); }
.st-sent-tile:hover, .st-sent-tile:focus-visible { box-shadow: 0 0 0 1.5px var(--openbelt-color-primary); }
.st-sent-tile img { display: block; width: 100%; height: 100%; object-fit: cover; }
.st-matches { display:grid; gap:8px; list-style:none; padding:0; margin:0; }
.st-matches li { display:grid; grid-template-columns:38% minmax(0,1fr); align-items:center; gap:14px; padding:8px; background:var(--openbelt-color-surface); border:1px solid var(--openbelt-color-border); border-radius:14px; overflow-wrap:anywhere; }
.st-thumb { position:relative; display:grid; place-items:center; aspect-ratio:16/10; overflow:hidden; border-radius:8px; background:var(--openbelt-color-subtle); font-size:24px; }
.st-thumb img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; object-position:top; }
.st-matches strong, .st-matches span { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
.st-matches strong { font:var(--openbelt-type-body-md); font-weight:600; }
.st-matches span { margin-top:4px; font:var(--openbelt-type-body-sm); color:var(--openbelt-color-muted); }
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
.st-box { position: relative; display: grid; gap: var(--openbelt-space-xs); padding: 10px var(--openbelt-space-sm) var(--openbelt-space-xs); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: color-mix(in srgb, var(--openbelt-color-primary) 8%, transparent); transition: background-color var(--openbelt-duration) var(--openbelt-ease), box-shadow var(--openbelt-duration) var(--openbelt-ease); }
.st-box:focus-within { background: color-mix(in srgb, var(--openbelt-color-primary) 11%, transparent); }
.st-box.is-drag { box-shadow: inset 0 0 0 1.5px var(--openbelt-color-accent); background: color-mix(in srgb, var(--openbelt-color-accent) 9%, var(--openbelt-color-sidebar)); }
.st-drop-veil { position: absolute; inset: 0; z-index: 6; display: grid; place-items: center; border-radius: inherit; background: color-mix(in srgb, var(--openbelt-color-neutral) 90%, transparent); backdrop-filter: blur(4px); color: var(--openbelt-color-accent); font: var(--openbelt-type-label); pointer-events: none; }
.st-drop-veil span { display: inline-flex; align-items: center; gap: 6px; }
.st-drop-veil .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.st-att-strip { display: flex; align-items: flex-start; gap: 8px; overflow-x: auto; scrollbar-width: none; padding: 7px 7px 2px 2px; margin: -5px -5px 0 -2px; }
.st-thumb-tile { position: relative; width: 58px; height: 58px; flex: none; border-radius: 9px; overflow: visible; background: var(--openbelt-color-neutral); }
.st-thumb-open { position: relative; display: block; width: 100%; height: 100%; padding: 0; border: 0; border-radius: 9px; overflow: hidden; box-shadow: 0 0 0 1px var(--openbelt-color-border-strong); background: var(--openbelt-color-surface); cursor: pointer; transition: transform 110ms var(--openbelt-ease), box-shadow 110ms var(--openbelt-ease); }
.st-thumb-open:hover, .st-thumb-open:focus-visible { box-shadow: 0 0 0 1.5px var(--openbelt-color-primary); }
.st-thumb-open img { display: block; width: 100%; height: 100%; object-fit: cover; }
.st-prog-veil { position: absolute; inset: 0; display: grid; place-items: center; background: rgb(12 11 10 / 0.42); backdrop-filter: blur(1.5px); pointer-events: none; }
.st-prog-disc { width: 26px; height: 26px; border-radius: 50%; corner-shape: round; display: grid; place-items: center; background: rgb(12 11 10 / 0.68); box-shadow: 0 2px 8px rgb(0 0 0 / 0.28); }
.st-ring { width: 20px; height: 20px; transform: rotate(-90deg); }
.st-ring-bg { fill: none; stroke: rgb(255 255 255 / 0.28); stroke-width: 2.6; }
.st-ring-fg { fill: none; stroke: #fffefb; stroke-width: 2.6; stroke-linecap: round; stroke-dasharray: 62.83; transition: stroke-dashoffset 140ms linear; }
.st-thumb-rm { position: absolute; top: -5px; right: -5px; z-index: 2; display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-primary); color: var(--openbelt-color-on-primary); box-shadow: 0 1px 4px rgb(0 0 0 / 0.25); cursor: pointer; opacity: 0; transition: opacity 110ms var(--openbelt-ease), transform 110ms var(--openbelt-ease); }
.st-thumb-tile:hover .st-thumb-rm, .st-thumb-tile:focus-within .st-thumb-rm, .st-thumb-rm:focus-visible { opacity: 1; }
.st-thumb-rm:active { transform: scale(0.9); }
.st-thumb-rm .icon { width: 11px; height: 11px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; vertical-align: 0; }
.st-box textarea { all: unset; font: var(--openbelt-type-body-md); color: var(--openbelt-color-primary); min-height: 44px; max-height: 160px; overflow-y: auto; white-space: pre-wrap; word-break: break-word; }
.st-box:has(textarea:focus-visible) { outline: var(--openbelt-focus-ring); outline-color: color-mix(in srgb, var(--openbelt-color-primary) 45%, transparent); outline-offset: -2px; }
.st-box textarea::placeholder { color: var(--openbelt-color-muted); }
.st-row { display: flex; align-items: center; gap: var(--openbelt-space-2xs); }
.st-send { width: 32px; height: 32px; padding: 0; }
.st-send .icon, .st-ctl .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }

.st-lb { position: fixed; inset: 0; z-index: 80; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 56px 24px 86px; background: rgb(10 10 9 / 0.8); backdrop-filter: blur(8px); }
.st-lb-close { position: absolute; top: 16px; right: 16px; width: 36px; height: 36px; padding: 0; border: 0; display: grid; place-items: center; border-radius: 50%; corner-shape: round; background: rgb(255 255 255 / 0.14); color: #fffefb; cursor: pointer; }
.st-lb-close:hover { background: rgb(255 255 255 / 0.24); }
.st-lb-close .icon { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; vertical-align: 0; }
.st-lb-nav { position: absolute; top: 50%; transform: translateY(-50%); width: 38px; height: 38px; padding: 0; border: 0; display: grid; place-items: center; border-radius: 50%; corner-shape: round; background: rgb(255 255 255 / 0.14); color: #fffefb; cursor: pointer; }
.st-lb-nav:hover { background: rgb(255 255 255 / 0.24); }
.st-lb-prev { left: 18px; }
.st-lb-next { right: 18px; }
.st-lb-nav .icon { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; vertical-align: 0; }
.st-lb-stage { position: relative; max-width: min(860px, 100%); max-height: 100%; display: flex; align-items: center; justify-content: center; }
.st-lb-stage img { display: block; max-width: 100%; max-height: calc(100dvh - 156px); border-radius: 12px; box-shadow: 0 20px 64px rgb(0 0 0 / 0.55), 0 0 0 1px rgb(255 255 255 / 0.14); background: #141716; }
.st-lb-bar { position: absolute; bottom: 18px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 24px); padding: 6px 8px 6px 14px; border-radius: var(--openbelt-radius-full); background: rgb(24 23 20 / 0.92); color: #f8f7f3; box-shadow: 0 8px 32px rgb(0 0 0 / 0.45), 0 0 0 1px rgb(255 255 255 / 0.14); font: var(--openbelt-type-body-sm); }
.st-lb-meta { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.st-lb-name { font-weight: 550; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 220px; }
.st-lb-dim { font: var(--openbelt-type-mono-sm); font-size: 11px; color: #a39e91; white-space: nowrap; }
.st-lb-sep { width: 1px; height: 16px; background: rgb(255 255 255 / 0.16); flex: none; }
.st-lb-act { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border: 0; border-radius: var(--openbelt-radius-full); background: rgb(255 255 255 / 0.1); color: #f8f7f3; font: var(--openbelt-type-label); font-size: 12px; cursor: pointer; white-space: nowrap; }
.st-lb-act:hover { background: rgb(255 255 255 / 0.2); }
.st-lb-act.danger { color: #ff8e81; }
.st-lb-act.danger:hover { background: rgb(255 122 107 / 0.2); }
.st-lb-act .icon { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; vertical-align: 0; }

.st-ctl { display: none; align-items: center; gap: var(--openbelt-space-xs); grid-column: 3; min-width: 0; }
.ag-mode .st-ctl { display: flex; }
.st-gap { flex: 1; }

.stage.studio-narrow { background: var(--openbelt-color-subtle); padding: var(--openbelt-space-lg); display: flex; align-items: center; justify-content: center; container-type: size; overflow: hidden; }
.stage.studio-narrow .frame { width: min(393px, 100cqw, calc(100cqh * 393 / 852)); height: auto; aspect-ratio: 393 / 852; border-radius: 44px; corner-shape: round; box-shadow: 0 0 0 6px var(--openbelt-color-surface), 0 0 0 7px var(--openbelt-color-border-strong), 0 24px 48px -20px rgb(0 0 0 / 0.35); background: var(--openbelt-color-neutral); }
.frame.st-framed { position: relative; }
.frame.st-framed > iframe.st-slot { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; z-index: 1; visibility: hidden; }
.frame.st-framed > iframe.st-slot.st-slot-active { z-index: 2; visibility: visible; }
.frame > iframe.st-draft-frame { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; z-index: 3; opacity: 0; pointer-events: none; transition: opacity 160ms var(--openbelt-ease); background: var(--openbelt-color-neutral); }
.frame > iframe.st-draft-frame.visible { opacity: 1; }
.st-blank { position: absolute; inset: 0; display: grid; place-items: center; gap: var(--openbelt-space-xs); align-content: center; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-md); background: var(--openbelt-color-neutral); z-index: 4; }
.st-blank[hidden] { display: none; }
.st-blank.st-idle > * { display: none; }
.st-blank.st-building { background: transparent; pointer-events: none; }
.st-orb { position: absolute; inset: 0; width: 100%; height: 100%; color: var(--openbelt-color-primary); }
.st-blank-label { position: absolute; top: calc(50% + 96px); left: 0; right: 0; text-align: center; }

@media (max-width: 820px) {
  .ob-app-shell.ag-mode .ob-canvas-wrap { padding: 0; }
  .ob-app-shell.ag-mode header.head { position: relative; grid-template-columns: auto minmax(0, 1fr) auto; gap: 4px; height: 52px; padding: 0 10px 0 4px; }
  .ob-app-shell.ag-mode .st-back { display: flex; grid-column: 1; }
  .ob-app-shell.ag-mode .st-ctl { grid-column: 3; justify-self: end; }
  .st-sb-head, .ob-app-shell.ag-mode .st-dock-host { display: none; }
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
  .st-thumb-rm { opacity: 1; }
  .st-lb { padding: 56px 12px 92px; }
  .st-lb-nav { display: none; }
  .st-lb-bar { width: calc(100vw - 24px); justify-content: space-between; padding: 6px 8px 6px 12px; }
  .st-lb-dim { display: none; }
  .st-lb-name { max-width: 140px; }
  .bp .st-box textarea { font-size: 16px; line-height: 1.45; }
  .st-ctl-l { position: absolute; left: 50%; translate: -50% 0; }
  #st-save[aria-busy="true"] .icon, .st-dev-btn, .st-ver-seg .seg-ic, .st-ctl:has(.st-confirm-go) .st-ctl-l { display: none; }
  .st-ctl .st-ver-seg > button { height: 28px; padding: 0 10px; font-size: 12.5px; }
  .st-ctl-r { gap: 4px; }
  .st-ghost-act:has(.icon) { width: 32px; padding: 0; justify-content: center; }
  .st-ghost-act:has(.icon) span { display: none; }
  .st-confirm-label { display: none; }
  .stage.studio-narrow { padding: 0; background: var(--openbelt-color-neutral); container-type: normal; }
  .stage.studio-narrow .frame { width: 100%; height: 100%; aspect-ratio: auto; border-radius: 0; box-shadow: none; }
}
@media (max-width: 379px) {
  .ob-app-shell.ag-mode .st-ctl .btn { padding: 0 8px; }
  #st-save .icon { display: none; }
  .st-ctl .st-ver-seg > button { padding: 0 7px; }
  .st-ctl-r { gap: 0; }
}
@media (pointer: coarse) {
  .st-box textarea, .bp .st-box textarea { font-size: 16px; }
  .st-thumb-rm { opacity: 1; }
}
`

const BUILD_PAGE_CSS = `
.ob-shell:has(.page.bp) { background: light-dark(#f8f6f1, #0a0a0b); }
.ob-canvas-wrap:has(.page.bp) { padding: 0; }
.ob-canvas:has(.page.bp) { background: transparent; clip-path: none; border-radius: 0; }
.page.bp { flex: 1; position: relative; display: grid; place-items: center; padding: 42px 5%; max-width: none; isolation: isolate; background: radial-gradient(ellipse at center, transparent 35%, light-dark(#d9d6df55, #41414955) 75%, transparent); }
.bp-mercury { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; opacity: 0; z-index: -1; }
.bp-wrap { width: min(740px, 100%); min-width: 0; display: grid; gap: var(--openbelt-space-sm); }
.bp h1 { font: 610 clamp(40px, 5vw, 68px)/1.04 var(--openbelt-font-display); letter-spacing: -0.045em; text-align: center; margin: 0 auto calc(36px - var(--openbelt-space-sm)); }
.bp .st-box { border-radius: 23px; corner-shape: round; clip-path: none; padding: 20px; gap: 0; background: light-dark(#fffefbe8, #19191be8); backdrop-filter: blur(22px); box-shadow: 0 10px 45px light-dark(#352b2210, #0006); }
.bp .st-box textarea { min-height: 76px; padding: 4px; font: 400 18px/1.4 var(--openbelt-font-body); }
.bp .bp-go, .bp .bp-go:disabled { width: 44px; height: 44px; padding: 0; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-primary); color: var(--openbelt-color-on-primary); }
.bp-go:hover:not(:disabled) { background: color-mix(in srgb, var(--openbelt-color-primary) 86%, var(--openbelt-color-on-primary)); }
.bp-go:disabled { opacity: 0.28; }
.bp-go .icon { width: 22px; height: 22px; stroke-width: 2; }
.bp-go-spin { display: none; width: 15px; height: 15px; border-radius: 50%; corner-shape: round; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: st-rot 0.8s linear infinite; }
.bp-go[data-busy="1"] .bp-go-ic { display: none; }
.bp-go[data-busy="1"] .bp-go-spin { display: block; }
@media (max-width: 720px) {
  .bp h1 { max-width: 320px; }
  .bp .st-box { padding: 16px; }
  .page.bp { padding-bottom: 100px; }
}
.bp-err { margin: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-error); }
`

export const buildPage = (p: {
  readonly top: Top
  readonly workspace: string
  readonly admin: boolean
  readonly form: string
}) => {
  const content = html`<main class="page bp">
    <canvas class="bp-mercury" aria-hidden="true"></canvas>
    <div class="bp-wrap">
      <h1>What should we build?</h1>
      <div class="st-box">
        <textarea
          id="build-prompt"
          rows="3"
          placeholder="Describe your app…"
          aria-label="Describe your app"
        ></textarea>
        <div class="st-row">
          ${accountSlot(p.form, "studio-draft")}<span class="st-gap"></span>
          <button
            class="btn btn-primary bp-go"
            type="button"
            id="build-go"
            data-form="${p.form}"
            aria-label="Build"
            disabled
          >
            <svg class="icon bp-go-ic" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 12h16m-7-7 7 7-7 7" />
            </svg>
            <span class="bp-go-spin" aria-hidden="true"></span>
          </button>
        </div>
      </div>
      <p class="bp-err" id="build-error" role="alert" hidden></p>
    </div>
  </main>`

  return renderHtml(
    html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <script>
            ${rawHtml(THEME_SCRIPT)}
          </script>
          ${switcherPreconnect(p.top.switcher)} ${navPrefetch()}
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <title>Build · ${p.workspace} · OpenBelt</title>
          <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
          ${rawHtml(PWA_HEAD)}
          <style>
            ${rawHtml(MAIN_CSS)}${rawHtml(STUDIO_CSS)}${rawHtml(BUILD_PAGE_CSS)}${rawHtml(accountCss)}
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
            ${rawHtml(accountScript)}
          </script>
          <script>
            ${rawHtml(mercurySource)}
          </script>
        </body>
      </html>`,
  )
}
