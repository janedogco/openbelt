import { appDevices } from "./devices.ts"
import { DEVICE_SCRIPT } from "./device.ts"
import { REMIXED_SCRIPT, PANEL_CSS, PANEL_SCRIPT, PANEL_ICONS } from "./panel.ts"
import { renderClient } from "@openbelt/client/inline"
import homeLaunchSource from "@openbelt/client/home-launch.browser.js" with { type: "text" }
import frameHostSource from "@openbelt/client/frame-host.browser.js" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import { launchUrl } from "@openbelt/model/hosts"
import { appTitleOf } from "@openbelt/model"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { html, rawHtml, type SafeHtml } from "../ui/html.ts"
import { appTile, galleryCards } from "./cards.ts"
import { icon } from "./icons.ts"
import type { Store } from "./types.ts"

export const LAUNCH_SCRIPT = renderClient(homeLaunchSource, {
  "/* @panel */": PANEL_SCRIPT,
  "/* @host */": [frameHostSource, DEVICE_SCRIPT, REMIXED_SCRIPT].join("\n"),
})

export const launchView = (
  {
    app,
    form,
    workspaceOrigin,
    workspace,
    live,
    top,
  }: Pick<Store, "app" | "form" | "workspaceOrigin" | "workspace" | "live"> & {
    readonly top: Pick<Store["top"], "band">
  },
  launch: Store["launch"],
  by: string,
  openTo: string,
  day: (iso: string) => string,
  information: SafeHtml,
) => {
  const label = appTitleOf(app.name, app.title)
  const manage = form !== null && app.manage
  const starAction = launch.pinned ? "Unstar" : "Star"

  return html`<dialog
    class="launcher overlay${launch.expanded ? " is-expanded" : ""}"
    aria-label="${label}"
    data-page-title="${label} · ${workspace} · OpenBelt"
  >
    <nav>
      <a class="btn btn-ghost" href="/">${icon("chevronLeft")} Apps</a>
      <button
        type="button"
        class="btn btn-ghost btn-square"
        id="launch-expand"
        aria-label="${launch.expanded ? "Show app info" : "Expand app"}"
        title="${launch.expanded ? "Show app info" : "Expand app"}"
      >
        ${icon("expand")}${icon("shrink")}
      </button>
    </nav>
    <div class="launch-body">
      <div class="launch-frame frame">
        <iframe
          title="${label}"
          data-src="${launch.src}"
          ${launch.expanded ? "" : html`src="${launch.src}"`}
          allow="${launch.crossOriginIsolated ? "clipboard-write; fullscreen; cross-origin-isolated" : "clipboard-write; fullscreen"}"
        ></iframe>
      </div>
      <aside
        id="launch-info"
        data-panel="${JSON.stringify({ app: app.name, title: app.title, form, workspace, access: manage ? "manage" : "read", icons: PANEL_ICONS })}"
      >
        <button
          class="btn btn-ghost btn-square"
          id="launch-actions"
          aria-label="More actions"
          aria-expanded="false"
          aria-controls="launch-info"
        >
          ${icon("moreHorizontal")}
        </button>
        <div class="launch-grip" aria-hidden="true"></div>
        <div class="launch-content">
          <div class="launch-overview">
            <header>
              ${appTile(app, 46)}
              <div>
                <h1>${label}</h1>
                <small>By ${by}</small>
              </div>
            </header>
            ${app.description ? html`<p>${app.description}</p>` : ""}
            <div class="launch-actions">
              ${manage ? html`<a class="btn btn-primary" href="${launch.edit}">${icon("pencil")}Edit</a>` : ""}
              <button
                class="btn btn-secondary btn-square"
                data-copy="${launchUrl(workspaceOrigin, app.name)}"
                aria-label="Copy link"
                title="Copy link"
              >
                ${icon("link", "icon copy-link")}${icon("check", "icon copy-check")}
              </button>
              ${form === null ? "" : html`<button class="btn btn-secondary btn-square" id="launch-pin" data-app="${app.name}" data-form="${form}" aria-pressed="${launch.pinned ? "true" : "false"}" aria-label="${starAction} app" title="${starAction}">${icon("star")}<span>Star</span><span>Unstar</span></button>`}
              ${form && !top.band ? html`<button class="btn btn-secondary btn-square" id="launch-collections" data-app="${app.name}" aria-label="Add to collection" title="Add to collection">${icon("folder")}<span>Add to collection</span></button>` : ""}
              <div class="launch-more">
                <button
                  class="btn btn-secondary btn-square"
                  aria-expanded="false"
                  aria-controls="launch-menu"
                  aria-label="More actions"
                >
                  ${icon("moreHorizontal")}
                </button>
                <div id="launch-menu">
                  <button type="button" class="btn btn-ghost" data-act="go" data-page="about">
                    ${icon("info")}About
                  </button>
                  ${rawHtml(
                    platformPlugins
                      .internalUiSlots("app-panel-section")
                      .map((slot) =>
                        slot.render({
                          appName: app.name,
                          workspaceName: workspace,
                          canManage: manage,
                        }),
                      )
                      .join(""),
                  )}
                  <a
                    class="btn btn-ghost standalone"
                    href="${new URL(launch.src).origin}/_open?to=${encodeURIComponent(new URL(launch.src).pathname + new URL(launch.src).search)}"
                    target="_blank"
                    rel="noopener"
                    >${icon("maximize")}Fullscreen</a
                  >
                  ${manage ? html`<button class="btn btn-ghost" data-delete-app>${icon("trash")}Delete app</button>` : ""}
                </div>
              </div>
            </div>
            <p id="pin-error" role="alert" hidden>Couldn't update the star. Try again.</p>
            <dl>
              <dt>Open to</dt>
              <dd data-audience>${openTo}</dd>
              ${
                live
                  ? html`<dt>Updated</dt>
                      <dd>${day(live.at)}</dd>`
                  : ""
              }
              <dt>Created</dt>
              <dd>${day(app.created)}</dd>
            </dl>
            <div class="launch-links">
              ${form !== null && launch.devices.length ? appDevices(app.name, form, launch.devices) : ""}
              <button class="btn btn-ghost" data-act="go" data-page="preferences">
                ${icon("settings")}Preferences${icon("chevronRight")}
              </button>
              ${manage ? html`<button class="btn btn-ghost" data-act="go" data-page="manage">${icon("users")}Manage app${icon("chevronRight")}</button>` : ""}
            </div>
            ${
              launch.related.length
                ? html`<h2>More like this</h2>
                    <div class="grid">${galleryCards(launch.related, workspaceOrigin)}</div>`
                : ""
            }
          </div>
          <div class="side-panel" id="panel"></div>
          ${information}
          ${manage ? html`<button class="btn btn-ghost" id="store-delete" data-app="${app.name}" data-form="${form}">${icon("trash")}Delete app</button>` : ""}
        </div>
      </aside>
    </div>
  </dialog>`
}

const fullScreenLayout = (gap: number) => `
  inset:0;border:none;row-gap:0;border-radius:0;
  padding:env(safe-area-inset-top) max(${gap}px,env(safe-area-inset-right)) max(${gap}px,env(safe-area-inset-bottom)) max(${gap}px,env(safe-area-inset-left));
`

const darkColors =
  tokensCss
    .split("}")[0]
    ?.match(/--openbelt-color-[^;]+;/g)
    ?.join("") ?? ""

export const LAUNCH_CSS = `
.device-choice .device-add,.device-choice .device-added{margin-left:auto;display:flex;align-items:center;gap:5px;color:var(--openbelt-color-muted)}
.device-choice[aria-pressed=false] .device-added,.device-choice[aria-pressed=true] .device-add{display:none}
#launch-menu .mi {display:flex;align-items:center;gap:8px;color:inherit;text-decoration:none;padding:8px 12px}
.launcher .app-facts {display:none;grid-template-columns:auto minmax(0,1fr);gap:12px 8px}
.launcher [data-current=about] + .app-facts {display:grid}
.launcher .app-facts dd {text-align:left;min-width:0}
.launcher .info-select {max-width:100%}
.launcher .side-panel .page,.launcher .side-panel .pb {overflow:visible;min-height:auto}
.launcher .side-panel {max-height:none}
@scope (.launcher) {
.info-edit-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.info-select { height: 28px; padding: 0 26px 0 8px; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); font: 500 13px/1 var(--openbelt-font-body); cursor: pointer; }
.auto-hint { display: inline-flex; align-items: center; gap: 4px; color: var(--openbelt-color-muted); font: 400 11.5px/1.3 var(--openbelt-font-body); }
.auto-hint .icon { width: 12px; height: 12px; }
.quiet-tags-wrap { display: flex; flex-direction: column; gap: 6px; }
.quiet-tags { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); line-height: 1.5; }
.quiet-edit-link { align-self: flex-start; border: 0; background: none; padding: 0; color: var(--openbelt-color-muted); font: 500 12px/1 var(--openbelt-font-body); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.quiet-edit-link:hover { color: var(--openbelt-color-primary); }
.tag-editor { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 2px; }
.tag-editor[hidden] { display: none; }
.tag-toggle { display: inline-flex; align-items: center; height: 24px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--openbelt-color-border); background: transparent; color: var(--openbelt-color-muted); font: 500 11.5px/1 var(--openbelt-font-body); cursor: pointer; }
.tag-toggle[aria-pressed="true"] { background: var(--openbelt-color-primary); color: var(--openbelt-color-on-primary); border-color: var(--openbelt-color-primary); }
.tag-toggle:hover { border-color: var(--openbelt-color-border-strong); }
.tag-custom-row { display: flex; gap: 6px; width: 100%; margin-top: 4px; }
.tag-custom-row .input { flex: 1; min-width: 0; height: 28px; font-size: 12px; }
.tag-custom-row .btn { height: 28px; padding: 0 10px; font-size: 12px; }
.run-failed { color: var(--openbelt-color-error); font-weight: 500; }
.run-error { display: block; color: var(--openbelt-color-error); font: var(--openbelt-type-body-sm); }

${PANEL_CSS}
}
.launcher .side-panel {position:static;padding:0;background:none;height:auto;--preview:#d99a2b;--preview-mix:22%;--preview-text:var(--openbelt-color-primary)}
.launcher .side-panel .ph {display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 8px;margin-bottom:14px}
.launcher .ph [data-act=back] {grid-row:1/3}
.launcher .side-panel .ph h2 {margin:0;font-size:17px;letter-spacing:-.02em}
.launcher .ph small {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.launcher .side-panel .pb {padding-bottom:8px}
.launcher .side-panel[data-current=manage] .pb {padding-bottom:14px;border-bottom:1px solid var(--openbelt-color-border)}
.launcher .side-panel .sp-h:has(h3:only-child) {display:none}
.launcher aside:has(.side-panel.open) .launch-overview,.launcher #store-delete,.launch-grip {display:none}
.launcher :where(.launch-content:has(> [data-current=manage])) #store-delete {display:flex;color:var(--openbelt-color-danger);margin-top:12px;padding-inline:9px;gap:9px}
.launch-links {padding-bottom:8px;border-bottom:1px solid var(--openbelt-color-border);margin-bottom:18px}
.launch-links .btn {display:flex;justify-content:flex-start;width:100%;gap:12px;padding:0 6px;min-height:42px}
.launch-links .icon:last-child {margin-left:auto;color:var(--openbelt-color-muted)}
.launcher .launch-overview dl {margin-bottom:8px}
.launcher .launch-overview .grid {display:grid}

html:has(.launcher[open]) {overflow:hidden;padding-right:var(--launch-scrollbar,0)}
.ob-shell:has(.launcher) .ob-bar {display:none}
.launcher::backdrop {background:rgb(12 11 10 / 0.32)}
@media (min-width:741px) and (prefers-reduced-motion:no-preference) {
  .launcher[open]:not([data-card]),.launcher[open]::backdrop {animation:launch-in 180ms ease-out}
  .launcher[data-returning]::backdrop {animation:launch-out 190ms ease-in both}
  @keyframes launch-out {to {opacity:0}}
  @keyframes launch-in {from {opacity:0}}
}
.launcher { position:fixed; margin:0; width:auto; height:auto; max-width:none; max-height:none; color:var(--openbelt-color-primary); inset: clamp(2.5dvh, 50dvh - 320px, 10dvh) clamp(2vw, 50vw - 420px, 4.5vw); --info-width:clamp(320px,22vw,400px);grid-template-columns:minmax(0,1fr) var(--info-width); grid-template-rows:auto minmax(0,1fr); row-gap:16px; border-radius:22px; background:var(--openbelt-color-neutral); padding:16px; overflow:hidden; }
.launcher[open] {display:grid}
.launcher nav,.launcher header,.launch-actions { display:flex; align-items:center; gap:8px; }
.launcher nav {justify-content:space-between}
.launch-body {display:contents}
.launch-frame {position:relative;z-index:0;isolation:isolate;width:100%;height:100%;overflow:clip}
.launch-frame::after {content:"";position:absolute;inset:0;z-index:1;border-radius:16px;box-shadow:0 0 0 24px var(--openbelt-color-neutral);pointer-events:none}
.launcher iframe {width:100%; height:100%; border:none; display:block; background:var(--openbelt-color-surface)}
.launch-frame {background:var(--openbelt-color-surface)}
.launcher iframe:not(.ready) {opacity:0}
@media(prefers-reduced-motion:no-preference){
  .launcher iframe.ready {transition:opacity 120ms ease-out}
}
.launcher aside {grid-column:2; grid-row:1/-1; padding:0 8px 16px 24px; overflow:auto; overflow-wrap:anywhere}
.launcher header {gap:12px}
.launcher h1 {font:var(--openbelt-type-h3);letter-spacing:-.03em}
.launcher small,.launcher dt {color:var(--openbelt-color-muted);font:var(--openbelt-type-body-sm)}
.launch-overview > p,.launch-actions {margin-top:20px}
.launch-overview > p {font:var(--openbelt-type-body-md)}
.launcher dl {display:grid;grid-template-columns:auto 1fr; gap:16px; margin:22px 0; padding:20px 0; border-block:1px solid var(--openbelt-color-border);font:var(--openbelt-type-body-sm)}
.launcher dd {text-align:right;margin:0}
.launch-overview h2 {font:var(--openbelt-type-label);margin-bottom:12px}
.launcher .grid {grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 10px}
.launcher .app.pictured .name {font-size:13px;padding:0}
.launcher .app.pictured .name small {font-size:12px}
.launcher .app.pictured {gap:6px}
.launch-actions > .btn-square span {display:none}
.launch-more {position:relative}
#launch-menu {position:absolute;right:0;top:calc(100% + 6px);z-index:5;background:var(--openbelt-color-neutral);border:1px solid var(--openbelt-color-border);border-radius:12px;box-shadow:0 6px 22px #0002;padding:4px;width:max-content}
#launch-menu [data-delete-app] {color:var(--openbelt-color-error)}
#launch-menu .btn {display:flex;width:100%;justify-content:flex-start}
#pin-error {color:var(--openbelt-color-danger)}
.launch-actions [data-done] .copy-link,.launch-actions :not([data-done]) > .copy-check {display:none}
.launch-actions [data-done] {color:var(--openbelt-color-success)}
@media(min-width:741px) and (max-height:899px){
.launcher aside {padding-bottom:4px}
.launch-overview > p,.launch-actions {margin-top:12px}
.launcher dl {gap:10px;margin:14px 0;padding:12px 0}
.launcher .grid {row-gap:10px}
}
#launch-actions,button[aria-expanded=false] + #launch-menu {display:none}
@media(min-width:741px){
.launcher.is-expanded {${fullScreenLayout(12)}box-shadow:none;grid-template-columns:minmax(0,1fr) 0px}
.launcher nav,.launcher .launch-frame {grid-column:1}
.launcher aside {width:var(--info-width);justify-self:start;overflow-x:hidden}
.launcher.is-expanded nav {padding:8px 0}
.launcher.is-expanded .launch-body {display:contents}
.launcher.is-expanded iframe {height:100%}
.launcher.is-expanded aside,
.launcher.is-expanded #launch-expand svg:first-child,
.launcher:not(.is-expanded) #launch-expand svg:last-child {display:none}
}
@media(min-width:741px) and (prefers-reduced-motion:no-preference){
  .launcher {--resize:240ms cubic-bezier(.22,.75,.2,1);transition:inset var(--resize),padding var(--resize),row-gap var(--resize),border-radius var(--resize),grid-template-columns var(--resize)}
  .launcher nav {transition:padding var(--resize)}
  .launcher aside {transition:opacity 165ms ease-out,display 240ms allow-discrete}
  .launcher.is-expanded aside {opacity:0;pointer-events:none}
  @starting-style { .launcher[open] aside {opacity:0} }
  .launcher[data-card][open] {animation:app-enter 250ms cubic-bezier(.2,.85,.24,1)}
  .launcher[data-card][data-returning] {animation:app-return 190ms cubic-bezier(.4,0,.24,1) both;pointer-events:none}
  @keyframes app-enter {
    from {transform:translate(var(--app-x),var(--app-y)) scale(var(--app-scale));clip-path:inset(var(--app-crop) round 32px);opacity:.25}
    32% {opacity:1}
    to {transform:none;clip-path:inset(0 round 0);opacity:1}
  }
  @keyframes app-return {
    from {transform:none;clip-path:inset(0 round 0);opacity:1}
    68% {opacity:1}
    to {transform:translate(var(--app-x),var(--app-y)) scale(var(--app-scale));clip-path:inset(var(--app-crop) round 32px);opacity:0}
  }
}
.launch-splash {display:none}
@media(max-width:740px){
  .launch-splash {display:grid;place-items:center;position:absolute;inset:0;pointer-events:none;opacity:0;animation:splash-show 100ms ease-out 300ms forwards}
  .launch-splash .app-tile {--size:68px!important;box-shadow:0 6px 18px #0001}
  .launch-splash::after {content:"";position:absolute;top:calc(50% + 60px);width:17px;height:17px;border:2px solid color-mix(in srgb,currentColor 18%,transparent);border-top-color:currentColor;border-radius:50%;corner-shape:round;opacity:0;animation:splash-show 120ms 1s forwards,splash-spin 850ms 1s linear infinite}
  .launcher iframe.ready + .launch-splash {display:none}
  .launcher iframe:not(.ready) {pointer-events:none}
  @keyframes splash-show {to {opacity:1}}
  @keyframes splash-spin {to {transform:rotate(1turn)}}
}
@media(prefers-reduced-motion:reduce){
  .launch-splash::after {content:"Loading…";width:auto;height:auto;border:none;font-size:13px;animation:splash-show 0s 1s forwards}
}
@media(max-width:740px) and (prefers-reduced-motion:no-preference){
  .launcher[data-card] {--enter:380ms;--exit:265ms;--card-transform:translate(var(--app-x),var(--app-y)) scale(var(--app-scale))}
  .launcher[data-card][open] {animation:app-enter var(--enter) ease-out}
  .launcher[data-card] nav {animation:bar-enter var(--enter) ease-out}
  .launcher[data-card] .launch-frame {animation:card-expand var(--enter) cubic-bezier(.333,1,.667,1)}
  .launcher[data-card] iframe.ready {transition:opacity 100ms ease-out}
  .launcher[data-card][data-returning] {animation:app-return var(--exit) ease-in both;pointer-events:none}
  .launcher[data-returning] nav {animation:bar-exit var(--exit) ease-out both}
  .launcher[data-returning] .launch-frame {animation:card-collapse var(--exit) cubic-bezier(.333,.667,.667,1) both}
  @keyframes app-enter {from {background-color:transparent}}
  @keyframes app-return {to {background-color:transparent}}
  @keyframes bar-enter {0%,40% {opacity:0}}
  @keyframes bar-exit {to {opacity:0}}
  @keyframes card-expand {
    from {transform:var(--card-transform);clip-path:inset(var(--app-crop) round 18px)}
    to {transform:none;clip-path:inset(0 round 12px)}
  }
  @keyframes card-collapse {
    from {transform:none;clip-path:inset(0 round 12px)}
    to {transform:var(--card-transform);clip-path:inset(var(--app-crop) round 18px)}
  }
}
@media(max-width:740px){
  .launcher[data-from]::backdrop {background:none}
  @media(pointer:coarse){
    .launcher[data-from]:not(:has(#launch-actions[aria-expanded=true],aside[data-closing])) .launch-frame::before {content:"";position:absolute;inset:0 auto 0 0;width:16px;z-index:2;touch-action:none}
  }
  .launcher {${fullScreenLayout(0)}height:100dvh;grid-template-columns:minmax(0,1fr);padding-top:0;padding-bottom:calc(8px + env(safe-area-inset-bottom))}
  :root:has(.launcher[open]),body:has(.launcher[open]) {color-scheme:dark;background:#0c0b0a}
  :root[data-theme="light"] :is(.ob-shell,.launcher iframe) {color-scheme:light}
  @media(prefers-color-scheme:light){
    :root[data-theme="system"] :is(.ob-shell,.launcher iframe) {color-scheme:light}
  }
  .launcher {${darkColors}color-scheme:dark}
  .launcher .launch-frame {background:var(--openbelt-color-neutral)}
  .launcher iframe {background:Canvas}
  .launcher nav {position:sticky;top:0;z-index:1;background:var(--openbelt-color-neutral);min-height:calc(24px + env(safe-area-inset-top));padding:env(safe-area-inset-top) 14px 3px}
  .launcher nav > a,.launcher nav #launch-actions {position:relative;height:auto;width:auto;padding:0;gap:2px;border:0;border-radius:0;background:none;color:var(--openbelt-color-muted);font:500 12px/1 var(--openbelt-font-body);letter-spacing:-.005em;-webkit-tap-highlight-color:transparent}
  .launcher nav > a:hover,.launcher nav > a:active,.launcher nav #launch-actions:hover,.launcher nav #launch-actions:active,.launcher nav #launch-actions[aria-expanded=true] {color:var(--openbelt-color-primary);background:none}
  .launcher nav > a::after,.launcher nav #launch-actions::after {content:"";position:absolute;inset:-14px -14px -2px -14px}
  .launcher nav > a .icon {width:12px;height:12px;stroke-width:1.9;margin-left:-3px;vertical-align:0}
  .launcher nav #launch-actions .icon {width:15px;height:15px}
  .launch-frame::after {border-radius:12px}
  .launch-body {display:block;position:relative;min-height:0}
  #launch-expand,.launcher aside,#launch-menu .btn.standalone {display:none}
  .launcher nav #launch-actions {display:inline-flex}
  .launcher:has(#launch-actions[aria-expanded=true],aside[data-closing]) .launch-body::before {content:"";opacity:var(--sheet-dim,1);position:absolute;inset:0;z-index:1;background:rgb(0 0 0 / 32%)}
  .launcher:has(#launch-actions[aria-expanded=true]) aside,.launcher aside[data-closing] {
    display:block;position:absolute;bottom:0;left:0;right:0;z-index:2;max-height:calc(100% - 72px);padding:0 20px 20px;
    background:var(--openbelt-color-sidebar);border-radius:var(--openbelt-radius-lg) var(--openbelt-radius-lg) 0 0;overscroll-behavior:contain;
    box-shadow:0 -8px 28px rgb(0 0 0 / 20%),0 0 0 .5px var(--openbelt-color-border),0 300px 0 var(--openbelt-color-sidebar);
  }
  .launcher aside:has(.side-panel.open) {height:var(--sheet-height,auto);overflow-x:hidden}
  .launcher aside:has(.side-panel.open) .launch-content {touch-action:pan-y pinch-zoom;min-height:calc(100% - 30px)}
  .launcher .launch-content:has(+ .launch-preview)::before {content:"";position:absolute;inset:-4px auto 0 -20px;width:1px;background:var(--openbelt-color-border);box-shadow:-6px 0 14px #0004}
  .launcher .launch-preview {position:absolute;left:0;right:0;overflow:hidden;padding:0 20px;pointer-events:none}
  .launcher aside .launch-preview .launch-overview {display:block}
  .launcher .launch-options {position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;background:transparent;color:inherit;border:0;overflow:clip}
  .launch-options::backdrop {background:rgb(0 0 0 / 42%);opacity:var(--sheet-dim,1)}
  .launch-options #launch-menu {position:absolute;inset:auto 0 0;width:100%;max-height:85dvh;overflow:auto;overscroll-behavior:contain;padding:0 16px max(16px,env(safe-area-inset-bottom));border:0;border-radius:var(--openbelt-radius-lg) var(--openbelt-radius-lg) 0 0;background:var(--openbelt-color-sidebar);box-shadow:0 -8px 28px #0003,0 300px 0 var(--openbelt-color-sidebar)}
  .launch-options #launch-menu .btn,.launch-options #launch-menu .mi {justify-content:flex-start;gap:12px;min-height:50px;font-size:16px;font-weight:500;padding:0 8px}
  .launch-options #launch-menu .icon {width:19px;height:19px;color:var(--openbelt-color-muted)}
  .launch-options #launch-menu .launch-grip {margin-inline:-16px}
  .launch-more > #launch-menu {display:none}
  .launcher aside[data-closing] {pointer-events:none}
  .launcher .launch-grip {position:sticky;top:0;z-index:3;display:grid;place-items:center;height:24px;margin:0 -20px 6px;cursor:grab;touch-action:none;background:var(--openbelt-color-sidebar)}
  .launcher .launch-grip::before {content:"";width:38px;height:4px;background:var(--openbelt-color-border-strong);border-radius:2px}
  .launcher .side-panel .ph {grid-template-columns:44px minmax(0,1fr) 44px;margin:0 -8px 18px;min-height:44px;column-gap:0;text-align:center}
  .launcher .ph h2,.launcher .ph small {grid-column:2;justify-content:center}
  .launcher .ph small {font-size:13px}
  .launcher .ph [data-act=back] {width:44px;height:44px;color:var(--openbelt-color-primary)}
  .launcher .ph [data-act=back] .icon {width:20px;height:20px}
  .launcher .side-panel .row,.launcher #store-delete {min-height:50px;font-size:16px;font-weight:500;gap:12px;padding-inline:4px}
  .launcher .row > .icon:first-child,.launcher #store-delete .icon {width:19px;height:19px}
  .launcher .who-opts .row {padding:10px}
  .launcher .who-opts .wtt {font-size:16px}
  .launcher .row .sub {font-size:13px}
  .launcher .side-panel .row .v {font-size:14px;white-space:normal;text-align:right;max-width:50%}
  .launcher .side-panel .row .chev {width:16px;height:16px;color:var(--openbelt-color-muted)}
  .launcher header div {min-width:0}
  .launcher h1 {font-size:18px}
  .launcher .launch-actions {gap:6px;margin-top:14px}
  .launcher .launch-actions .btn {height:40px}
  .launcher .launch-actions > .btn {flex:1}
  .launcher .launch-actions > .btn-primary {flex:1.6}
  .launcher .launch-links .btn {min-height:46px}
  .launch-overview > p {margin-top:14px}
  .launcher dl {margin-top:16px;padding:14px 0;gap:12px}
  .launcher .launch-overview .grid .app:nth-child(n+3) {display:none}
}
`
