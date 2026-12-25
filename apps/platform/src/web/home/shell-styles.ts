import baseCss from "../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import { AVATAR_CSS } from "../../lib/colors.ts"
import { FONTS_CSS } from "../ui/fonts.ts"
import { PALETTE_CSS } from "../ui/palette.ts"

const TOP_CSS = `
[hidden] { display: none !important; }
[id] { scroll-margin-top: 80px; }
.vas { position: sticky; top: 0; z-index: 9; display: flex; align-items: center; justify-content: center; gap: var(--openbelt-space-sm); min-height: 44px; padding: 6px var(--openbelt-space-md); background: var(--openbelt-color-action); color: var(--openbelt-color-on-action); font: var(--openbelt-type-label); }
.vas .avatar { --size: 22px; font-size: 10px; }
.vas-label { font-weight: 400; white-space: nowrap; }
.vas-person { display: inline-flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; height: var(--openbelt-control-height); padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.vas-person:hover .vas-name, .vas-person:focus-visible .vas-name { text-decoration: underline; text-underline-offset: 3px; }
.vas-person:active { transform: translateY(1px); }
.vas-person[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.vas .btn[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.vas-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vas-switch { display: inline-flex; align-items: center; gap: 6px; min-width: 0; height: 32px; padding: 0 8px 0 10px; border: 0; border-radius: var(--openbelt-radius-sm); background: rgb(255 255 255 / 0.14); color: inherit; font: inherit; cursor: pointer; anchor-name: --vas-switch; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.vas-switch:hover, .vas-switch:has(+ :popover-open), .vas:has(+ form + :popover-open) .vas-switch { background: rgb(255 255 255 / 0.24); }
.vas-switch:active { transform: translateY(1px); }
.vas-switch .icon { flex: none; width: 15px; height: 15px; }
.vas-menu { position: fixed; position-anchor: --vas-switch; top: anchor(bottom); left: anchor(center); translate: -50% 0; width: 240px; max-height: min(380px, 60vh); margin: 8px 0 0; padding: var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); box-shadow: 0 12px 32px rgb(0 0 0 / 0.16), 0 0 0 1px var(--openbelt-color-border); overflow: auto; }
.vas-menu .vas-find { position: sticky; top: calc(-1 * var(--openbelt-space-xs)); z-index: 1; display: block; margin: calc(-1 * var(--openbelt-space-xs)) calc(-1 * var(--openbelt-space-xs)) var(--openbelt-space-xs); padding: var(--openbelt-space-xs) var(--openbelt-space-xs) 0; background: var(--openbelt-color-neutral); }
.vas-menu .vas-find .icon { position: absolute; left: 18px; top: calc(50% + 4px); transform: translateY(-50%); width: 16px; height: 16px; color: var(--openbelt-color-muted); }
.vas-menu .vas-find .input { width: 100%; padding-left: 32px; }
.vas-items { display: grid; gap: 2px; }
.vas-items button { display: flex; align-items: center; gap: 10px; height: 38px; padding: 0 var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: inherit; font: var(--openbelt-type-body-md); text-align: left; cursor: pointer; }
.vas-items button[hidden] { display: none; }
.vas-items button:hover, .vas-items button:focus-visible { background: var(--openbelt-color-subtle); }
.vas-items button:active { transform: translateY(1px); }
.vas-items button[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.vas-items button .icon { flex: none; width: 16px; height: 16px; color: var(--openbelt-color-muted); }
.vas-items button span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vas-items button[aria-checked="true"] .icon:last-child { color: var(--openbelt-color-primary); }
/* Two-tone workspace shell: warm tinted top bar on --openbelt-color-sidebar over the inset rounded canvas. */
.ob-shell { min-height: 100dvh; background: var(--openbelt-color-sidebar); display: flex; flex-direction: column; }
body:has(.ob-shell) { --toast-offset: 0px; }
.ob-bar { position: sticky; top: 0; z-index: 30; background: var(--openbelt-color-sidebar); padding: 0 10px; }
.ob-bar-in { max-width: 1280px; margin: 0 auto; height: 54px; padding: 0 var(--openbelt-space-xl); display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); }
.ob-bar-left { display: flex; align-items: center; min-width: 0; margin-left: -6px; }
.ob-bar-right { display: flex; align-items: center; justify-content: flex-end; gap: 6px; margin-right: -3px; flex: none; }
.tb-brand { display: inline-flex; align-items: center; height: var(--openbelt-control-height); padding: 0 6px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); color: var(--openbelt-color-muted); text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.tb-brand:hover { background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-primary); }
.tb-brand:active { transform: translateY(1px); }
.tb-brand .brand-logo { --logo-size: 16px; }
.ws-mark { --size: 22px; width: var(--size); height: var(--size); flex: none; display: inline-grid; place-items: center; overflow: hidden; border-radius: var(--openbelt-tile-radius); font: 600 calc(var(--size) * 0.5)/1 var(--openbelt-font-display); background: light-dark(oklch(0.93 0.05 var(--hue)), oklch(0.32 0.07 var(--hue))); color: light-dark(oklch(0.45 0.15 var(--hue)), oklch(0.86 0.1 var(--hue))); }
.ws-mark:has(img) { background: var(--openbelt-color-neutral); }
.ws-mark img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ws-mark.lg { --size: 44px; margin: 0; }
.ob-bar .btn-ghost:hover { background: var(--openbelt-color-sidebar-selected); }
.ob-bar .btn-square .icon { width: 15px; height: 15px; vertical-align: 0; }
.ob-bar-gear { position: relative; text-decoration: none; }
.ob-bar-gear .gear-badge { position: absolute; top: 5px; right: 5px; width: 7px; height: 7px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-primary); box-shadow: 0 0 0 2px var(--openbelt-color-sidebar); }
.avatar-btn { display: inline-grid; place-items: center; width: 34px; height: 34px; padding: 0; border: 0; border-radius: var(--openbelt-radius-full); corner-shape: round; background: transparent; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), transform 70ms ease; }
.avatar-btn:hover, .avatar-btn[aria-expanded="true"] { background: var(--openbelt-color-sidebar-selected); }
.avatar-btn:active { transform: scale(0.95); }
.avatar-btn .avatar { --size: 28px; }
.avatar-guest { display: grid; place-items: center; width: 28px; height: 28px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-muted); }
.avatar-guest .icon { width: 15px; height: 15px; }
/* Studio pane mounted only on framed apps when Studio is enabled (.ob-app-shell.ag-mode). */
.ob-sb { display: none; position: sticky; top: 0; z-index: 15; height: 100dvh; flex-direction: column; overflow-y: auto; overflow-x: hidden; scrollbar-width: none; background: var(--openbelt-color-sidebar); }
.fb-scrim { position: fixed; inset: 0; z-index: 55; background: rgb(0 0 0 / 0.36); backdrop-filter: blur(2px); }
.fb-pop { position: fixed; top: 60px; right: 16px; z-index: 60; width: min(370px, calc(100vw - 32px)); padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); box-shadow: 0 0 0 1px var(--openbelt-color-border-strong), 0 18px 48px rgb(0 0 0 / 0.24); display: grid; gap: var(--openbelt-space-sm); }
.fb-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--openbelt-space-xs); }
.fb-head h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); font-size: 16px; }
.fb-sub { margin-top: 2px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.fb-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.fb-pill { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border: 0; border-radius: var(--openbelt-radius-full); background: color-mix(in srgb, var(--openbelt-color-primary) 7%, transparent); color: var(--openbelt-color-muted); font: var(--openbelt-type-label); font-size: 12.5px; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.fb-pill:hover { background: color-mix(in srgb, var(--openbelt-color-primary) 12%, transparent); color: var(--openbelt-color-primary); }
.fb-pill[aria-pressed="true"] { background: var(--openbelt-color-primary); color: var(--openbelt-color-on-primary); }
.fb-pill .icon { width: 13px; height: 13px; }
.fb-ta { width: 100%; height: auto; min-height: 92px; padding: 10px 12px; resize: vertical; line-height: 1.5; }
.fb-img { display: flex; align-items: center; gap: var(--openbelt-space-xs); padding: 5px 6px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-surface); }
.fb-img img { width: 40px; height: 28px; object-fit: cover; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); flex: none; background: var(--openbelt-color-neutral); }
.fb-img span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--openbelt-type-body-sm); }
.fb-img-rm { display: inline-grid; place-items: center; width: 24px; height: 24px; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); cursor: pointer; flex: none; }
.fb-img-rm:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.fb-img-rm .icon { width: 13px; height: 13px; }
.fb-err { color: var(--openbelt-color-error); font: var(--openbelt-type-body-sm); }
.fb-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-xs); }
.fb-attach { display: inline-flex; align-items: center; gap: 6px; height: var(--openbelt-control-height); padding: 0 10px; border: 0; border-radius: var(--openbelt-radius-full); background: transparent; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-weight: 550; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.fb-attach:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.fb-attach .icon { width: 14px; height: 14px; }
.fb-send .kbd { margin-left: 4px; padding: 0 4px; background: color-mix(in srgb, var(--openbelt-color-on-accent) 16%, transparent); color: var(--openbelt-color-on-accent); font-size: 11px; }
.fb-send:disabled .kbd { background: color-mix(in srgb, var(--openbelt-color-primary) 8%, transparent); color: inherit; }
.fb-send[aria-busy="true"] { opacity: 0.7; cursor: progress; }
.ob-canvas-wrap { flex: 1; padding: 0 10px 10px; min-width: 0; display: flex; }
.ob-canvas { flex: 1; min-width: 0; background: var(--openbelt-color-neutral); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); min-height: calc(100dvh - 64px); display: flex; flex-direction: column; }
.ob-shell:has(.library-head, .wsl) { background:var(--openbelt-color-neutral); }
.ob-shell:has(.library-head, .wsl) .ob-canvas { clip-path:none; border-radius:0; }
.ob-shell:has(.library-head, .wsl) .ob-bar { background:var(--openbelt-color-neutral); }
.you { position: relative; display: inline-flex; align-items: center; }
.you .menu { position: absolute; z-index: 60; top: calc(100% + 6px); left: 0; right: auto; width: 260px; max-height: min(640px, 84dvh); overflow: auto; }
.you .menu.align-right { left: auto; right: 0; }
.you .menu form { margin: 0; }
.you button.menu-item { font: inherit; }
.you .menu-item.danger, .you .menu-item.danger > .icon { color: var(--openbelt-color-error); }
.you .menu-item.danger:hover { background: color-mix(in srgb, var(--openbelt-color-error) 10%, transparent); }
.you .menu-choice .options .icon { vertical-align: 0; }
.you .head { display: flex; align-items: center; gap: 10px; padding: var(--openbelt-space-xs) var(--openbelt-space-xs) var(--openbelt-space-sm); }
.you .head .avatar { --size: 32px; flex: none; }
.you .head .guest { display: grid; place-items: center; width: 32px; height: 32px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); flex: none; }
.you .head b { display: block; font: var(--openbelt-type-label); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you .head > div span { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you .head > div { min-width: 0; flex: 1; }
.you .ws-lbl { padding: 6px 10px 3px; color: var(--openbelt-color-muted); font: 550 11px/1.2 var(--openbelt-font-body); }
.you .ws-list { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.you .ws-item[hidden] { display: none; }
.you .ws-item .ws-mark { --size: 20px; }
.you .ws-item .ws-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you .ws-item.two-line { height: auto; min-height: 44px; padding-block: 6px; align-items: center; }
.you .ws-item.two-line .ws-mark { --size: 26px; font-size: 12px; }
.you .ws-item.two-line .ws-stack { flex: 1; min-width: 0; display: grid; gap: 1px; line-height: 1.25; }
.you .ws-item.two-line .ws-stack .ws-name { flex: none; font: 550 13.5px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-primary); }
.you .ws-item.two-line .ws-stack .ws-sub { font: 400 11.5px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you .ws-item .ws-check { width: 15px; height: 15px; color: var(--openbelt-color-primary); margin-left: auto; flex: none; }
.you .ws-item.is-active { background: var(--openbelt-color-subtle); font-weight: 550; }
.you .ws-item[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.you .ws-more { color: var(--openbelt-color-muted); height: 30px; font-size: 12.5px; font-weight: 500; }
.you .ws-more:hover { color: var(--openbelt-color-primary); }
.you .ws-more .icon { width: 15px; height: 15px; color: inherit; transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.you .ws-more[aria-expanded="true"] .icon { transform: rotate(180deg); }
.you .ws-new { color: var(--openbelt-color-muted); }
.you .ws-new:hover { color: var(--openbelt-color-primary); }
.you [data-theme-status]:empty { display: none; }
.you a.head, .you-page a.head { color: var(--openbelt-color-primary); text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.you a.head { border-radius: var(--openbelt-radius-sm); }
.you a.head:hover, .you a.head:focus, .you-page a.head:hover { background: var(--openbelt-color-subtle); }
.you a.head:active, .you-page a.head:active { background: var(--openbelt-color-border); }
.you-page a.head > div { flex: 1; }
.avatar-wrap { position: relative; display: inline-grid; flex: none; }
.avatar-form { margin: 0; }
.avatar-edit { position: relative; display: inline-grid; border-radius: var(--openbelt-radius-full); cursor: pointer; transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.avatar-edit:active { transform: scale(0.96); }
.avatar-edit input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font-size: 0; }
.avatar-edit .edit, .avatar-edit .spin { position: absolute; inset: 0; display: grid; place-items: center; border-radius: inherit; background: rgb(0 0 0 / 0.5); color: var(--openbelt-color-on-action); opacity: 0; pointer-events: none; transition: opacity var(--openbelt-duration) var(--openbelt-ease); }
.avatar-edit .edit .icon { width: 16px; height: 16px; }
.avatar-edit:hover .edit, .avatar-edit:focus-within .edit { opacity: 1; }
.avatar-edit:focus-within { outline: var(--openbelt-focus-ring); outline-offset: 2px; }
@media (max-width: 820px), (pointer: coarse) {
  .avatar-edit .edit { inset: auto -3px -3px auto; width: 22px; height: 22px; opacity: 1; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); box-shadow: 0 0 0 2px var(--openbelt-color-surface); }
  .avatar-edit .edit .icon { width: 12px; height: 12px; }
}
.avatar-edit .edit, .avatar-edit .spin, .avatar-clear .reset { corner-shape: round; }
.avatar-edit .spin::after { content: ""; width: 18px; height: 18px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; corner-shape: round; animation: spin 0.7s linear infinite; }
.avatar-form[aria-busy] .avatar-edit { pointer-events: none; }
.avatar-form[aria-busy] .edit { opacity: 0; }
.avatar-form[aria-busy] .spin { opacity: 1; }
.avatar-clear { position: absolute; top: -4px; right: -4px; margin: 0; }
.avatar-clear .reset { display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-primary); color: var(--openbelt-color-neutral); cursor: pointer; transition: transform var(--openbelt-duration) var(--openbelt-ease), opacity var(--openbelt-duration) var(--openbelt-ease); }
.avatar-clear .reset:hover { opacity: 0.85; }
.avatar-clear .reset:active { transform: scale(0.92); }
.avatar-clear[aria-busy] .reset { opacity: 0.5; cursor: progress; }
.avatar-clear .reset .icon { width: 12px; height: 12px; }
.avatar-more { display: none; }
.avatar-menu:not(:popover-open) { display: none; }
.avatar-menu { position: fixed; inset: auto; width: 220px; margin: 0; border: 0; box-shadow: 0 12px 32px rgb(0 0 0 / 0.16), 0 0 0 1px var(--openbelt-color-border); }
.avatar-wrap .avatar-menu .menu-item { height: 44px; padding: 0 var(--openbelt-space-xs); border-radius: calc(var(--openbelt-radius-sm) - var(--openbelt-space-2xs)); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-md); }
.avatar-wrap .avatar-menu .menu-item > .icon { color: var(--openbelt-color-muted); }
.avatar-wrap .avatar-menu .menu-item[type="submit"], .avatar-wrap .avatar-menu .menu-item[type="submit"] > .icon { color: var(--openbelt-color-error); }
@media (min-width: 821px) and (pointer: fine) {
  .avatar-clear { opacity: 0; transition: opacity var(--openbelt-duration) var(--openbelt-ease); }
  .avatar-wrap:hover .avatar-clear, .avatar-clear:focus-within { opacity: 1; }
}
@media (max-width: 820px), (pointer: coarse) {
  .avatar-clear .reset { display: none; }
  .avatar-more { display: block; position: absolute; inset: 0; padding: 0; border: 0; border-radius: var(--openbelt-radius-full); background: none; cursor: pointer; }
  .avatar-wrap:has(.avatar-more:active) .avatar-edit { transform: scale(0.96); }
}
@keyframes spin { to { transform: rotate(360deg); } }
.you .menu-item[aria-current] { background: var(--openbelt-color-subtle); }
.menu-group { display: contents; }
.you-page { display: grid; gap: var(--openbelt-space-md); max-width: 560px; min-width: 0; padding: 0; background: none; border-radius: 0; }
.you-page form { margin: 0; }
.you-page button.menu-item { font: inherit; }
.you-page .head { display: flex; align-items: center; gap: 14px; min-width: 0; padding: var(--openbelt-space-md); background: var(--openbelt-color-surface); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); }
.you-page .head .avatar, .you-page .head .guest { --size: 52px; width: 52px; height: 52px; font-size: 20px; }
.you-page .head .guest { display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); }
.you-page .head > div { display: grid; gap: 2px; min-width: 0; }
.you-page .head b { font: var(--openbelt-type-label); font-size: 17px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you-page .head > div > span { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you-page .menu-group { display: grid; background: var(--openbelt-color-surface); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); overflow: hidden; }
.you-page .menu-group:empty { display: none; }
.you-page .menu-item, .you-page .menu-choice { gap: 12px; height: 52px; padding: 0 var(--openbelt-space-md); border-radius: 0; }
.you-page .menu-choice { padding-right: var(--openbelt-space-xs); }
.you-page .menu-group > * + *, .you-page .menu-group > form + *, .you-page .menu-group > * + form { box-shadow: inset 0 1px 0 var(--openbelt-color-subtle); }
.you-page .menu-item .go, .you-page .head .go { margin-left: auto; color: var(--openbelt-color-muted); }
.you-page .menu-choice .options { padding: 3px; background: var(--openbelt-color-subtle); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); }
.you-page .menu-choice [role="menuitemradio"] { width: 44px; }
.you-page .menu-choice [role="menuitemradio"][aria-checked="true"] { background: var(--openbelt-color-neutral); }
.you-page [data-theme-status]:empty { display: none; }
.you-page form .menu-item, .you-page form .menu-item > .icon { color: var(--openbelt-color-error); }
.page { width: 100%; max-width: 1280px; margin: 0 auto; padding: var(--openbelt-space-xl) var(--openbelt-space-xl) var(--openbelt-space-3xl); }
@media (max-width: 820px) {
  .ob-shell { background: var(--openbelt-color-neutral); }
  .ob-bar { padding: env(safe-area-inset-top) 0 0; }
  .ob-bar-in { height: 50px; padding: 0 14px; display: flex; justify-content: space-between; }
  .ob-bar-left { margin-left: -4px; }
  .ob-bar-right { margin-right: 0; gap: 2px; }
  .ob-bar .btn-square { width: 36px; height: 36px; }
  .ob-bar-gear .gear-badge { top: 6px; right: 6px; box-shadow: 0 0 0 2px var(--openbelt-color-neutral); }
  .ob-canvas-wrap { padding: 0; }
  .ob-canvas { border-radius: 0; clip-path: none; min-height: auto; }
  .page { padding: 14px 16px 48px; }
  .vas { top: calc(50px + env(safe-area-inset-top)); }
  .you .menu { width: min(260px, calc(100vw - 24px)); }
  .fb-pop { top: auto; left: 0; right: 0; bottom: 0; width: auto; border-radius: var(--openbelt-radius-lg) var(--openbelt-radius-lg) 0 0; padding: 18px var(--openbelt-space-md) max(20px, env(safe-area-inset-bottom)); }
  .fb-pill { height: 36px; padding: 0 12px; font-size: 13.5px; }
  .fb-send .kbd { display: none; }
}
@view-transition { navigation: auto; }
@keyframes ob-vt-in { from { opacity: 0; } to { opacity: 1; } }
::view-transition { background: var(--openbelt-color-sidebar); pointer-events: none; }
::view-transition-group(*), ::view-transition-image-pair(*), ::view-transition-old(*), ::view-transition-new(*) { pointer-events: none; }
::view-transition-old(root) { animation: none; mix-blend-mode: normal; }
::view-transition-new(root) { animation: 220ms cubic-bezier(0.4, 0, 0.2, 1) both ob-vt-in; mix-blend-mode: normal; }
@media (min-width: 821px) {
  .ob-bar { view-transition-name: ob-bar; }
  ::view-transition-group(ob-bar) { animation-duration: 160ms; animation-timing-function: cubic-bezier(0.4, 0, 0.2, 1); }
  ::view-transition-old(ob-bar) { animation: none; mix-blend-mode: normal; }
  ::view-transition-new(ob-bar) { animation: 160ms cubic-bezier(0.4, 0, 0.2, 1) both ob-vt-in; mix-blend-mode: normal; }
}
@media (prefers-reduced-motion: reduce) {
  @view-transition { navigation: none; }
  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 0ms !important; }
}
`

export const MAIN_CSS = `${FONTS_CSS}${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${TOP_CSS}${PALETTE_CSS}`
