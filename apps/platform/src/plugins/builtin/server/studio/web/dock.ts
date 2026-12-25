// Studio's floating "In progress" dock slot: styles, host element, and self-contained client script.
// Rendered into workspaceShell only when OPENBELT_STUDIO is enabled for the workspace.
import studioDockSource from "@openbelt/client/studio-dock.browser.js" with { type: "text" }
import { html, rawHtml, type SafeHtml } from "../../../../../web/ui/html.ts"

const STUDIO_DOCK_CSS = `
.st-dock-host { position: fixed; right: 24px; bottom: 24px; z-index: 25; pointer-events: none; }
.st-dock-host[hidden] { display: none; }
#ob-shell.panel-open .st-dock-host { display: none; }
.st-dock, .st-dock-pill { pointer-events: auto; background: color-mix(in srgb, var(--openbelt-color-surface) 78%, transparent); backdrop-filter: blur(20px) saturate(140%); -webkit-backdrop-filter: blur(20px) saturate(140%); border: 0.5px solid color-mix(in srgb, var(--openbelt-color-primary) 11%, transparent); box-shadow: inset 0 0.5px 0 color-mix(in srgb, var(--openbelt-color-primary) 9%, transparent), 0 6px 20px -8px rgb(0 0 0 / 0.24); color: var(--openbelt-color-primary); }
.st-dock { width: 320px; border-radius: 14px; overflow: hidden; }
.st-dock-grab { display: none; justify-content: center; padding: 7px 0 1px; }
.st-dock-grab span { width: 34px; height: 4px; border-radius: 2px; background: var(--openbelt-color-border-strong); }
.st-dock-head { display: flex; align-items: center; gap: 8px; width: 100%; padding: 10px 12px 10px 14px; border: 0; border-bottom: 0.5px solid color-mix(in srgb, var(--openbelt-color-primary) 8%, transparent); background: transparent; color: var(--openbelt-color-primary); font: 600 13px/1.2 var(--openbelt-font-body); cursor: pointer; text-align: left; }
.st-dock-cnt { font: 500 11.5px/1 var(--openbelt-font-mono); color: var(--openbelt-color-muted); padding: 2px 6px; border-radius: 6px; background: color-mix(in srgb, var(--openbelt-color-primary) 9%, transparent); }
.st-dock-sp { flex: 1; }
.st-dock-chev { width: 15px; height: 15px; color: var(--openbelt-color-muted); flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.st-dock-chev-up { transform: rotate(180deg); }
.st-dock-list { display: flex; flex-direction: column; padding: 6px; gap: 2px; max-height: min(360px, 52dvh); overflow-y: auto; overscroll-behavior: contain; }
.st-dock-sec { flex: none; padding: 6px 10px 3px; font: 600 10.5px/1.2 var(--openbelt-font-body); letter-spacing: 0.04em; text-transform: uppercase; color: color-mix(in srgb, var(--openbelt-color-muted) 72%, transparent); }
.st-dock-sep { height: 1px; margin: 4px 10px 2px; background: color-mix(in srgb, var(--openbelt-color-primary) 7%, transparent); flex: none; }
.st-dock-slot { flex: none; overflow: hidden; max-height: 64px; opacity: 1; transition: max-height 220ms var(--openbelt-ease), opacity 180ms var(--openbelt-ease); }
.st-dock-slot.exiting { max-height: 0; opacity: 0; }
.st-dock-row { display: grid; grid-template-columns: 28px minmax(0, 1fr) 28px; align-items: center; column-gap: 10px; padding: 7px 9px; border-radius: 10px; color: inherit; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.st-dock-row:hover { background: color-mix(in srgb, var(--openbelt-color-primary) 6%, transparent); }
.st-dock-row.restored { animation: st-dock-restore 420ms ease-out; }
@keyframes st-dock-restore { 0% { background: color-mix(in srgb, var(--openbelt-color-success) 16%, transparent); } 100% { background: transparent; } }
.st-dock-link { grid-column: 1 / 3; display: grid; grid-template-columns: 28px minmax(0, 1fr); align-items: center; column-gap: 10px; min-width: 0; color: inherit; text-decoration: none; }
.st-dock-tile { width: 28px; height: 28px; border-radius: 7px; color: #fff; font: 700 12px/28px var(--openbelt-font-body); text-align: center; flex: none; }
.st-dock-info { min-width: 0; }
.st-dock-name { font: 600 13.5px/1.2 var(--openbelt-font-body); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-dock-sub { display: flex; align-items: center; gap: 6px; margin-top: 2px; font: 450 12px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
.st-dock-sub.live { color: var(--openbelt-color-primary); }
.st-dock-act { width: 28px; height: 28px; display: grid; place-items: center; }
.st-dock-arch { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 999px; background: transparent; color: var(--openbelt-color-muted); opacity: 0.52; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease), opacity var(--openbelt-duration) var(--openbelt-ease); }
.st-dock-arch svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.st-dock-row:hover .st-dock-arch { opacity: 0.8; }
.st-dock-arch:hover, .st-dock-arch:focus-visible { opacity: 1; background: color-mix(in srgb, var(--openbelt-color-error) 15%, transparent); color: var(--openbelt-color-error); }
.st-dock-undos { display: flex; flex-direction: column; gap: 2px; padding: 6px; border-top: 0.5px solid color-mix(in srgb, var(--openbelt-color-primary) 8%, transparent); }
.st-dock-undos:empty { display: none; }
.st-dock-list:empty { display: none; }
.st-dock-undo-row { position: relative; display: flex; align-items: center; gap: 8px; min-height: 42px; padding: 7px 10px; border-radius: 10px; background: color-mix(in srgb, var(--openbelt-color-primary) 5%, transparent); overflow: hidden; }
.st-dock-undo-row svg { width: 14px; height: 14px; color: var(--openbelt-color-muted); fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.st-dock-undo-txt { flex: 1; min-width: 0; font: 450 12.5px/1.2 var(--openbelt-font-body); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-dock-undo-txt b { color: var(--openbelt-color-primary); font-weight: 550; }
.st-dock-undo-btn { height: 24px; padding: 0 9px; border: 0; border-radius: 999px; background: color-mix(in srgb, var(--openbelt-color-primary) 12%, transparent); color: var(--openbelt-color-primary); font: 600 11.5px/1 var(--openbelt-font-body); cursor: pointer; flex: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.st-dock-undo-btn:hover, .st-dock-undo-btn:focus-visible { background: color-mix(in srgb, var(--openbelt-color-primary) 18%, transparent); }
.st-dock-bar { position: absolute; left: 8px; right: 8px; bottom: 2px; height: 2px; border-radius: 2px; background: color-mix(in srgb, var(--openbelt-color-primary) 10%, transparent); overflow: hidden; }
.st-dock-bar span { display: block; height: 100%; width: 100%; transform-origin: left center; background: color-mix(in srgb, var(--openbelt-color-primary) 42%, transparent); animation: st-dock-drain 4000ms linear forwards; }
@keyframes st-dock-drain { from { transform: scaleX(1); } to { transform: scaleX(0); } }
.st-dock-spin { width: 11px; height: 11px; border-radius: 50%; corner-shape: round; border: 1.5px solid color-mix(in srgb, var(--openbelt-color-warning) 30%, transparent); border-top-color: var(--openbelt-color-warning); flex: none; animation: st-dock-rot 0.8s linear infinite; }
@keyframes st-dock-rot { to { transform: rotate(360deg); } }
.st-dock-dot { width: 7px; height: 7px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-warning); flex: none; }
.st-dock-dot.stopped { background: var(--openbelt-color-error); }
.st-dock-pill { display: inline-flex; align-items: center; gap: 8px; height: 38px; padding: 0 12px 0 13px; border-radius: 999px; font: 550 12.5px/1 var(--openbelt-font-body); white-space: nowrap; cursor: pointer; }
.st-dock-pill-sub { color: var(--openbelt-color-muted); font-weight: 450; }
@media (max-width: 820px) {
  .st-dock-host { left: 10px; right: 10px; bottom: max(10px, env(safe-area-inset-bottom)); display: flex; justify-content: flex-end; }
  .st-dock { width: 100%; }
  .st-dock-grab { display: flex; }
  .st-dock-row { grid-template-columns: 28px minmax(0, 1fr) 36px; padding: 8px 6px 8px 9px; }
  .st-dock-act, .st-dock-arch { width: 36px; height: 36px; }
}
`

export const studioDockSlot = (form: string | null): SafeHtml =>
  html`<style>
      ${rawHtml(STUDIO_DOCK_CSS)}
    </style>
    <div class="st-dock-host" id="ob-studio-dock" data-form="${form ?? ""}" hidden></div>
    <script>
      ${rawHtml(studioDockSource)}
    </script>`
