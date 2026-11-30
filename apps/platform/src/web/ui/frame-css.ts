import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }

const sectionOf = (name: string) => {
  const start = `/* ${name}: start */`
  const end = `/* ${name}: end */`
  const from = componentsCss.indexOf(start)
  const to = componentsCss.indexOf(end)

  if (from === -1 || to < from)
    throw new Error(
      `frame-css.ts: brand/css/components.css has no ${name} section between ${start} and ${end}`,
    )

  return componentsCss.slice(from, to + end.length)
}

/** The overlay and menu kit rules (brand/css/components.css), for the standalone public frame that doesn't load all of components.css. */
export const PUBLIC_MENU_KIT_CSS = `${sectionOf("overlay")}\n${sectionOf("menu")}`

/** Shared iframe surface rules for both the workspace-framed app and the public host bar. */
export const SHARED_FRAME_CSS = `
.frame { height: 100%; min-height: 0; overflow: clip; background: transparent; }
iframe { border: 0; width: 100%; height: 100%; display: block; color-scheme: light; background: transparent; }
:root[data-theme="dark"] iframe { color-scheme: dark; }
@media (prefers-color-scheme: dark) { :root[data-theme="system"] iframe { color-scheme: dark; } }
`

/** An app in a focused full-width frame: top bar (back button, centered name menu, details toggle) over the rounded canvas. */
export const APP_FRAME_CSS = `
body { height: 100dvh; overflow: clip; background: var(--openbelt-color-sidebar); }
body:has(.ob-app-shell:not(.ag-mode)) { --toast-offset: 0px; }
.ob-app-shell { display: grid; grid-template-columns: minmax(0, 1fr); height: 100dvh; min-height: 0; overflow: clip; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
.ob-app-shell.panel-open { grid-template-columns: minmax(0, 1fr) 292px; }
.ob-app-shell.panel-open .ob-canvas-wrap { padding-right: 0; }
.ob-app-shell.panel-open .panel-toggle { display: none; }
.ob-app-shell .ob-bar { display: none; }
.ob-app-shell .ob-sb { display: none; height: 100%; }
.ob-app-shell .ob-canvas-wrap { flex-direction: column; height: 100%; min-height: 0; }
.ob-app-shell .ob-canvas { position: relative; flex: 1; height: auto; min-height: 0; overflow: hidden; clip-path: none; }
.ob-app-shell .ob-canvas::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 0.5px var(--openbelt-color-border); pointer-events: none; z-index: 1; }
.ob-app-shell header.head { display: grid; grid-template-columns: minmax(36px, 1fr) minmax(0, auto) minmax(36px, 1fr); align-items: center; gap: 8px; height: 54px; padding: 12px 0 8px; flex: none; background: transparent; }
.app-back { grid-column: 1; justify-self: start; width: 32px; height: 32px; padding: 0; }
.app-back .icon { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.ob-app-shell .namemenu { grid-column: 2; justify-self: center; margin-right: 0; max-width: 100%; }
.ob-app-shell .namebtn { height: 34px; padding: 0 8px 0 6px; gap: 7px; font-weight: 600; }
.ob-app-shell .namebtn .app-tile { --size: 20px; flex: none; }
.ob-app-shell .namebtn .app-tile > .icon { width: 54%; height: 54%; stroke-width: 2; color: inherit; }
.ob-app-shell .namemenu .menu { left: 50%; translate: -50% 0; min-width: 220px; }
.ob-app-shell .sharepop { left: 50%; translate: -50% 0; }
.ob-app-shell .panel-toggle { grid-column: 3; justify-self: end; }
.stage { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); }
${SHARED_FRAME_CSS}
.ob-app-shell .frame iframe { opacity: 0; transition: opacity 100ms cubic-bezier(0.22, 1, 0.36, 1); }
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
  .app-back { width: 36px; height: 36px; }
}
@media (max-width: 560px) {
  .ob-app-shell header.head { height: 48px; }
}
`

/** The app's name in the frame's header, a menu: Fullscreen (the page in a new tab on the app's own host, without the frame) and Copy link. */
export const NAME_MENU_CSS = `
.namemenu { position: relative; min-width: 0; margin-right: auto; }
.namebtn { display: flex; align-items: center; gap: 5px; max-width: 100%; height: 32px; padding: 0 8px; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: inherit; font: inherit; font-weight: 600; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.namebtn span { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.namebtn:hover, .namebtn:focus-visible { background: var(--openbelt-color-subtle); }
.namebtn[aria-expanded="true"] { background: var(--openbelt-color-sidebar-selected); }
.namebtn[aria-expanded="true"]:focus-visible { outline-offset: -2px; }
.namebtn:active, .namemenu .mi:active { transform: translateY(1px); }
.namemenu .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; flex: none; color: var(--openbelt-color-muted); }
.namebtn > .icon { width: 14px; height: 14px; transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.namebtn[aria-expanded="true"] > .icon { transform: rotate(180deg); }
@media (max-width: 820px), (pointer: coarse) { .home { width: 40px; height: 40px; } .namebtn { height: 40px; } }
.namemenu .menu { position: absolute; top: calc(100% + 6px); left: 0; z-index: 20; gap: 2px; min-width: 172px; clip-path: none; box-shadow: 0 4px 12px rgb(0 0 0 / 0.08), 0 14px 32px rgb(0 0 0 / 0.18); }
:root:not([data-theme="light"]) .namemenu .menu { background: var(--openbelt-color-surface); border-color: var(--openbelt-color-border-strong); box-shadow: 0 4px 12px rgb(0 0 0 / 0.28), 0 16px 36px rgb(0 0 0 / 0.45); }
@media (prefers-color-scheme: light) { :root[data-theme="system"] .namemenu .menu { background: var(--openbelt-color-neutral); border-color: var(--openbelt-color-border); box-shadow: 0 4px 12px rgb(0 0 0 / 0.08), 0 14px 32px rgb(0 0 0 / 0.18); } }
.namemenu .mi { gap: 9px; padding: 0 10px; white-space: nowrap; }
.namemenu .mi:hover, .namemenu .mi:focus-visible { background: var(--openbelt-color-subtle); outline: none; }
:root:not([data-theme="light"]) .namemenu .mi:hover, :root:not([data-theme="light"]) .namemenu .mi:focus-visible { background: var(--openbelt-color-sidebar-selected); }
@media (prefers-color-scheme: light) { :root[data-theme="system"] .namemenu .mi:hover, :root[data-theme="system"] .namemenu .mi:focus-visible { background: var(--openbelt-color-subtle); } }
.namemenu .mi[data-pinned="1"] .icon { color: var(--openbelt-color-primary); }
.namemenu .mi[aria-busy="true"] { opacity: 0.55; cursor: progress; pointer-events: none; }
@media (max-width: 820px), (pointer: coarse) { .namemenu .mi { height: 40px; } }
`

export const OPT_FRAME_CSS = `${APP_FRAME_CSS}${NAME_MENU_CSS}`
