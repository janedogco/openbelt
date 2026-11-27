import { THEMED_PICTURES } from "./icons.ts"

export const STYLE = `
.address { display: flex; align-items: center; gap: var(--openbelt-space-xs); height: 32px; padding: 0 2px 0 var(--openbelt-space-xs); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-surface); font: var(--openbelt-type-mono-sm); }
.address span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.address .btn { height: 26px; width: 26px; }
main { --card-min: 280px; --card-gap: var(--openbelt-space-lg); min-width: 0; padding: 0 var(--openbelt-space-xl) var(--openbelt-space-3xl); }
.toolbar { position: sticky; top: 0; z-index: 2; display: flex; gap: var(--openbelt-space-xs); align-items: center; margin: 0 calc(-1 * var(--openbelt-space-xl)); padding: var(--openbelt-space-lg) var(--openbelt-space-xl) var(--openbelt-space-md); border-bottom: 1px solid transparent; background: var(--openbelt-color-neutral); transition: border-color var(--openbelt-duration) var(--openbelt-ease); }
.toolbar.stuck { border-bottom-color: var(--openbelt-color-border); }
#all[hidden] + .grid { margin-top: var(--openbelt-space-xs); }
.search { flex: 0 1 440px; }
.search #clear { position: absolute; right: 3px; top: 3px; height: 26px; gap: 6px; padding: 0 6px; font: var(--openbelt-type-body-sm); }
.search #clear .kbd { position: static; }
.search:has(#clear:not([hidden])) > .kbd { display: none; }
.search:has(#clear:not([hidden])) .input { padding-right: 76px; }
.toolbar .grow { flex: 1; }
.tools { display: contents; }
.select .shown { display: none; }
.toolbar > .select { flex: none; }
.shelf { margin: var(--openbelt-space-sm) 0 var(--openbelt-space-xl); }
.shelf header { display: flex; align-items: center; gap: var(--openbelt-space-xs); margin-bottom: var(--openbelt-space-sm); }
/* Section titles are headings (Jump back in, Just updated, All apps): the page's order is heading, then pictures. */
.shelf h2 { margin-right: auto; font: 650 20px/1.2 var(--openbelt-font-display); letter-spacing: var(--openbelt-tracking-h5); color: var(--openbelt-color-primary); }
.shelf header .btn { height: 26px; width: 26px; }
.track { display: grid; grid-auto-flow: column; grid-auto-columns: calc((100% - (var(--cols, 3) - 1) * var(--card-gap)) / var(--cols, 3)); gap: var(--card-gap); overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding-inline: 4px; padding: 4px 4px var(--openbelt-space-xs); margin: -4px -4px 0; scrollbar-width: none; }
.track::-webkit-scrollbar { display: none; }
.track > .app { scroll-snap-align: start; }
.heading { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; }
.heading h1 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.count { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; }
.seg .btn[aria-pressed="true"] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.seg .btn[aria-pressed="false"] { color: var(--openbelt-color-muted); }
/* About three times more room above a heading than under it, so each heading reads as part of what follows. */
.all { margin: 40px 0 var(--openbelt-space-xs); font: 650 20px/1.2 var(--openbelt-font-display); letter-spacing: var(--openbelt-tracking-h5); color: var(--openbelt-color-primary); }
.toolbar + .jump .all { margin-top: var(--openbelt-space-xs); }
.heading .signed-out { display: none; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--card-min), 1fr)); gap: var(--openbelt-space-xl) var(--card-gap); }
.app { position: relative; container-type: inline-size; display: flex; flex-direction: column; min-width: 0; color: var(--openbelt-color-primary); text-decoration: none; }
.panel { --pad: var(--openbelt-space-sm); --corner: max(var(--openbelt-radius-lg), 10cqi); position: relative; aspect-ratio: 16 / 11; overflow: hidden; padding: var(--pad) var(--pad) 0; border-radius: var(--corner); background: light-dark(color-mix(in oklab, var(--app) 14%, var(--openbelt-color-surface)), color-mix(in oklab, var(--app) 28%, var(--openbelt-color-surface))); transition: transform var(--openbelt-duration) var(--openbelt-ease), background-color var(--openbelt-duration) var(--openbelt-ease); }
.app:hover .panel { transform: translateY(-2px); }
/* Pressed, a card's tint deepens and it gives slightly. */
.app { -webkit-tap-highlight-color: transparent; }
.app:active .panel { transform: scale(0.985); background: light-dark(color-mix(in oklab, var(--app) 30%, var(--openbelt-color-surface)), color-mix(in oklab, var(--app) 46%, var(--openbelt-color-surface))); transition-duration: 60ms; }
@media (prefers-reduced-motion: reduce) { .app:active .panel { transform: none; } }
.picture { --inner: max(var(--openbelt-radius-sm), calc(var(--corner) - var(--pad))); position: relative; aspect-ratio: 4 / 3; overflow: hidden; border-radius: var(--inner) var(--inner) 0 0; background: var(--openbelt-color-surface); box-shadow: 0 2px 10px rgb(0 0 0 / 0.12), 0 0 0 0.5px rgb(0 0 0 / 0.06); }
.picture img { display: block; position: absolute; top: 0; left: -32.5%; width: 165%; max-width: none; height: auto; }
${THEMED_PICTURES}
.picture .wait { position: absolute; inset: 0; display: grid; place-items: center; align-content: center; gap: var(--openbelt-space-xs); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.app .body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; padding: var(--openbelt-space-xs) 2px 0; }
.app .name { font: var(--openbelt-type-body-md); font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The name line holds the app's ⋯ at its end: shown on hover (always on a touch screen), centred on the name, adding no height. */
.app .name:has(.card-more) { display: flex; align-items: center; gap: 4px; overflow: visible; }
.app .name > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.card-more { display: inline-grid; place-items: center; flex: none; width: 28px; height: 28px; margin: -6px -4px -6px 0; padding: 0; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); cursor: pointer; opacity: 0;
  transition: opacity var(--openbelt-duration) var(--openbelt-ease), background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.app:hover .card-more, .card-more:focus-visible, .card-more[aria-expanded="true"] { opacity: 1; }
.card-more:hover, .card-more[aria-expanded="true"] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.card-more:active { transform: scale(0.92); }
@media (hover: none) { .card-more { opacity: 1; } }
.app-menu { position: fixed; z-index: 20; min-width: 200px; }
.app-menu .menu-item[aria-busy="true"] { opacity: 0.55; cursor: progress; pointer-events: none; }
.app-menu .danger, .app-menu .danger > .icon { color: var(--openbelt-color-error); }
.app-menu .danger:hover, .app-menu .danger:focus { background: color-mix(in srgb, var(--openbelt-color-error) 10%, transparent); }
.app-menu .head { display: none; }
.menu-scrim { position: fixed; inset: 0; z-index: 19; }
.menu-scrim[hidden] { display: none; }
@keyframes spin { to { transform: rotate(360deg); } }
.about { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.about:empty { display: none; }
.none-q:not([hidden]), .none-mine:not([hidden]) { display: grid; justify-items: center; gap: var(--openbelt-space-sm); }
.none-q > b, .none-mine > b { color: var(--openbelt-color-primary); font-weight: 550; }
.app .foot { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-xs); min-width: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.author { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app .foot time, .app .status { flex-shrink: 0; white-space: nowrap; }
.jump { margin-bottom: 0; }
/* The heading's chevron moves the row along (and back to the start at its end), as a store's section heading does. */
.row-more { display: inline-flex; align-items: center; gap: 2px; padding: 0; border: 0; background: none; color: inherit; font: inherit; letter-spacing: inherit; cursor: pointer; }
.row-more .icon { width: 20px; height: 20px; color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.row-more:hover, .row-more:focus-visible { color: var(--openbelt-color-primary); }
.row-more:hover .icon, .row-more:focus-visible .icon { color: var(--openbelt-color-primary); transform: translateX(2px); }
.row-more:active .icon { transform: translateX(4px); }
@media (max-width: 820px), (pointer: coarse) { .row-more { min-height: 44px; margin: -10px 0; } }
.jumps { display: grid; grid-auto-flow: column; grid-auto-columns: 168px; gap: var(--openbelt-space-sm); overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding-inline: 4px; padding: 4px; margin: -4px; scrollbar-width: none; }
.jumps::-webkit-scrollbar { display: none; }
.jumps > .app { scroll-snap-align: start; }
.app.mini .name { font: 600 14px/1.3 var(--openbelt-font-body); }
.app.mini time { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
/* Under the card, the app's name and when it was opened. */
.app.mini .line { display: flex; align-items: center; gap: 10px; padding-top: var(--openbelt-space-xs); }
/* Every card (Jump back in's, Today's and Apps') is its app's colour with its icon and a ripple; the deploy's picture is a
   window tilted in from the bottom right, running past both edges, so a blank or dark picture is never the whole card. The
   colour is a step darker in dark mode so the row doesn't glow. Hovered, the full colour and the window turns straight and
   rises; pressed, the card gives slightly. */
@property --l { syntax: "<number>"; inherits: true; initial-value: 0.82; }
.app:is(.mini, .pictured) { --rest: 0.82; --lit: 1; --lift: 0 10px 30px rgb(0 0 0 / 0.4); }
:root[data-theme="light"] .app:is(.mini, .pictured) { --rest: 0.92; --lit: 1.02; --lift: 0 10px 30px rgb(0 0 0 / 0.28); }
@media (prefers-color-scheme: light) { :root[data-theme="system"] .app:is(.mini, .pictured) { --rest: 0.92; --lit: 1.02; --lift: 0 10px 30px rgb(0 0 0 / 0.28); } }
.app:is(.mini, .pictured) .panel { --l: var(--rest); aspect-ratio: 4 / 3; padding: 0; border-radius: 14px; corner-shape: round; isolation: isolate; color: #fff; background: oklch(from var(--app) calc(l * var(--l)) c h); transition: --l var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.app:is(.mini, .pictured):hover .panel { --l: var(--lit); transform: none; }
.app:is(.mini, .pictured):active .panel { --l: var(--lit); transform: scale(0.985); transition-duration: 60ms; }
/* The app's tile, as in the sidebar, in the card's corner. */
.app:is(.mini, .pictured) .glyph { --size: 32px; position: absolute; z-index: 2; top: 14px; left: 14px; }
.app.mini .glyph { --size: 28px; top: 12px; left: 12px; }
.app.pictured.big .glyph { --size: 48px; top: 24px; left: 24px; }
/* The ripple: rings from past the bottom right, in a 4:3 box at the card's full height, so a taller card shows it as a 4:3 one does. */
.ripbox { position: absolute; z-index: 0; right: 0; bottom: 0; height: 100%; aspect-ratio: 4 / 3; pointer-events: none; }
.ripbox::before { content: ""; position: absolute; right: -45%; bottom: -70%; width: 120%; aspect-ratio: 1; border-radius: 50%; corner-shape: round; background: radial-gradient(circle, rgb(255 255 255 / 0.3) 0 30%, rgb(255 255 255 / 0.18) 30% 50%, rgb(255 255 255 / 0.09) 50% 70%, transparent 70%); }
.app:is(.mini, .pictured) .picture { position: absolute; z-index: 1; inset: 34% -30% -30% 30%; aspect-ratio: auto; border-radius: 8px; corner-shape: round; transform: rotate(-3deg); box-shadow: var(--lift), 0 0 0 1px rgb(255 255 255 / 0.18); transition: transform 0.2s var(--openbelt-ease); }
.app:is(.mini, .pictured) .picture img { top: 0; left: 0; width: 100%; height: 100%; object-fit: cover; object-position: left top; }
.app:is(.mini, .pictured):hover .picture { transform: translate(-6%, -6%); }
/* No picture yet: the window says why, in its corner the card shows. */
.app:is(.mini, .pictured) .picture .wait { place-items: start; align-content: start; padding: 10px 12px; }
@media (prefers-reduced-motion: reduce) { .app:is(.mini, .pictured):hover .picture, .app:is(.mini, .pictured):active .panel { transform: none; } .app:is(.mini, .pictured):hover .picture { transform: rotate(-3deg); } }
/* The corner grows with the card (as an app icon's does), so a phone's narrow card and the wide hero read as one shape; the
   picture's corner is the panel's less its padding. Where the browser draws corner-shape, it's iOS's continuous corner
   (superellipse(1.3), 13% of the width, measured off an iOS 26 alert); elsewhere a round one a little smaller. */
@supports (corner-shape: superellipse(1.3)) {
  .panel { --corner: max(var(--openbelt-radius-lg), 13cqi); corner-shape: superellipse(1.3); }
  .picture { corner-shape: superellipse(1.3); }
}
.more { display: flex; margin: var(--openbelt-space-lg) auto 0; }
.more[hidden] { display: none; }
mark { background: var(--openbelt-color-subtle); color: inherit; border-radius: 2px; }
.tiles.app-mock > i:nth-child(3) { display: grid; grid-template-rows: auto auto auto 1fr; place-items: stretch; gap: 5px; padding: 12px; }
.tiles.app-mock b { justify-self: start; }
.tiles b { width: 46%; height: 6px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-border-strong); }
.tiles u { display: block; height: 4px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-border); }
.tiles > i > u:nth-of-type(2) { width: 70%; }
.tiles s { display: flex; align-items: end; gap: 4px; min-height: 0; }
.tiles s u { flex: 1; height: 55%; border-radius: 2px; background: var(--openbelt-color-border); }
.tiles s u:nth-child(2) { height: 100%; background: var(--openbelt-color-border-strong); }
.tiles s u:nth-child(3) { height: 35%; }
/* No apps yet: two steps in order, each a solid row with its one action. Connect turns step 1 done. */
.start .steps { display: grid; gap: var(--openbelt-space-xs); width: min(480px, 100%); margin: var(--openbelt-space-sm) 0 0; padding: 0; list-style: none; text-align: left; }
.start .step { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-subtle); }
.start .step .n { display: grid; place-items: center; flex: none; width: 26px; height: 26px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); font-weight: 600; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.start .step.done .n { background: var(--openbelt-color-success); color: var(--openbelt-color-on-primary); }
.start .step .what { flex: 1; min-width: 0; }
.start .step .what b { display: block; color: var(--openbelt-color-primary); font-weight: 550; }
.start .step .what span { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow-wrap: anywhere; }
.start .step .btn { flex: none; }
.start .step .btn-plain { background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
.start .more-starters { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
/* Apps' two tabs, under the bar on every visit: the workspace's apps, and the starters anyone in it can add. */
.tabs { margin: 0 0 var(--openbelt-space-sm); }
.tabs + .jump .all, .tabs + .shelf, .tabs + #all { margin-top: var(--openbelt-space-xl); }
.add { position: relative; flex: none; }
.mark svg { display: block; width: 100%; height: 100%; }
.what { flex: 1; min-width: 0; }
.what b { display: block; font-weight: 550; color: var(--openbelt-color-primary); }
.what span { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.srow { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-xs) 6px; border-radius: var(--openbelt-radius-md); color: var(--openbelt-color-primary); text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.srow:hover { background: var(--openbelt-color-subtle); }
.srow > .icon { flex: none; color: var(--openbelt-color-muted); }
.srow .added { padding: 0 var(--openbelt-space-sm); color: var(--openbelt-color-muted); font-weight: 550; }
.srow .mark { flex: none; width: 36px; height: 36px; }
.srow .what span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.srow .btn, .starter > .btn { flex: none; }
[data-starter] .spin { display: none; width: 12px; height: 12px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; corner-shape: round; animation: spin 0.7s linear infinite; }
[data-starter][aria-busy="true"] { pointer-events: none; opacity: 0.8; }
[data-starter][aria-busy="true"] .spin { display: inline-block; }
.starter-error { margin: var(--openbelt-space-xs) 0 0; color: var(--openbelt-color-error); font: var(--openbelt-type-body-sm); }
/* A starter's page: its picture beside what it is, Add (or Open and Remove), and what's inside; one column on a phone. */
.crumb { display: inline-flex; align-items: center; gap: 2px; margin: var(--openbelt-space-md) 0; color: var(--openbelt-color-muted); font-weight: 550; text-decoration: none; }
.crumb:hover { color: var(--openbelt-color-primary); }
.sp { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: var(--openbelt-space-2xl); align-items: start; }
.sp-pic .panel { --pad: var(--openbelt-space-lg); --corner: 28px; aspect-ratio: 16 / 11; padding: var(--pad) 10% 0; }
.app.sp-pic:hover .panel { transform: none; }
.sp-pic .picture.glyph { display: grid; place-items: center; background: color-mix(in oklab, var(--app) 8%, var(--openbelt-color-surface)); }
.sp-pic .picture.glyph svg { width: 22cqi; height: 22cqi; }
.sp-head { display: flex; gap: var(--openbelt-space-sm); align-items: center; }
.sp-head .mark { flex: none; width: 56px; height: 56px; }
.sp-head h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.sp-head p { margin: 2px 0 0; color: var(--openbelt-color-muted); }
.sp-acts { display: flex; gap: var(--openbelt-space-xs); margin: var(--openbelt-space-lg) 0 0; }
.sp-acts .btn { flex: 1; justify-content: center; }
.sp-acts .remove { flex: none; color: var(--openbelt-color-error); }
/* The app that already has the starter's name, above Add as journal-2 (or Open and Remove, once added). */
.taken { display: flex; align-items: center; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-lg) 0 0; padding: var(--openbelt-space-sm); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); }
.taken + .sp-acts { margin-top: var(--openbelt-space-xs); }
.taken .initial { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: light-dark(color-mix(in oklab, var(--app) 22%, var(--openbelt-color-surface)), color-mix(in oklab, var(--app) 40%, var(--openbelt-color-surface))); color: var(--openbelt-color-primary); font-weight: 650; }
.taken .what span { display: block; }
.facts { display: grid; gap: var(--openbelt-space-md); margin: var(--openbelt-space-xl) 0 0; }
.facts dt { margin-bottom: 4px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-weight: 550; }
.facts dd { margin: 0; line-height: 1.6; }
.facts code { padding: 1px 6px; border-radius: 6px; background: var(--openbelt-color-subtle); font: var(--openbelt-type-mono-sm); }
.prompt { display: flex; gap: var(--openbelt-space-sm); align-items: flex-start; padding: var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-md); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); }
.prompt p { flex: 1; margin: 0; font: var(--openbelt-type-body-sm); }
.prompt .btn { flex: none; }
.frows { display: grid; gap: 2px; }
.frows > .srow { min-width: 0; }
.srow .what { flex: 1; min-width: 0; }
.srow:active { background: var(--openbelt-color-border); }
.start .step .btn-plain:hover { background: color-mix(in srgb, var(--openbelt-color-neutral) 70%, var(--openbelt-color-border)); }
.asks { margin: var(--openbelt-space-md) 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.asks a { color: var(--openbelt-color-primary); }
@media (max-width: 820px) {
  main { padding: 0 var(--openbelt-space-md) var(--openbelt-space-3xl); }
  main { --card-min: 200px; --card-gap: var(--openbelt-space-sm); }
  /* One bar on a phone, as the app frame's panel has: menu, Apps and the count, sticky, over a hairline; search and sort share the row under it. */
  .toolbar { display: contents; }
  .heading { position: sticky; top: 0; z-index: 3; min-height: 52px; margin: 0 calc(-1 * var(--openbelt-space-md)); padding: 0 var(--openbelt-space-md) 0 var(--openbelt-space-2xs); gap: var(--openbelt-space-2xs); border-bottom: 1px solid var(--openbelt-color-border); background: var(--openbelt-color-neutral); }
  .heading h1 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); margin-left: 2px; }
  .tools { display: flex; gap: var(--openbelt-space-xs); padding: var(--openbelt-space-sm) 0 var(--openbelt-space-2xs); }
  .tools .input { height: 36px; }
  /* The sort shows its choice at 13 px over a see-through 16 px select: under 16 px, iOS Safari zooms into a field it opens. */
  .tools .select { flex: none; }
  .tools .select .shown { display: flex; align-items: center; height: 36px; padding: 0 32px 0 12px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); font: var(--openbelt-type-label); font-weight: 400; }
  .tools .select select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; }
  .tools .select:has(select:focus-visible) .shown { box-shadow: 0 0 0 3px color-mix(in srgb, var(--openbelt-color-primary) 14%, transparent); }
  .search #clear { top: 0; height: var(--openbelt-control-height); }
  .toolbar + .jump .all { margin-top: var(--openbelt-space-md); }
  .jump { margin: 0 calc(-1 * var(--openbelt-space-md)); }
  .jump .all { margin-left: var(--openbelt-space-md); margin-right: var(--openbelt-space-md); }
  .jumps { grid-auto-columns: 148px; padding: 4px var(--openbelt-space-md); margin: -4px 0; scroll-padding-inline: var(--openbelt-space-md); }
  .app .name { font: 600 14px/1.3 var(--openbelt-font-body); }
  .toolbar .grow { display: none; }
  .search { flex: 1 1 auto; }
  .search .kbd, .heading .kbd { display: none; }
  .heading { flex-wrap: wrap; row-gap: var(--openbelt-space-2xs); }
  .heading #clear { margin-left: auto; }
  .heading .signed-out { display: block; flex-basis: 100%; padding: 0 0 var(--openbelt-space-xs) 6px; color: var(--openbelt-color-muted); }
  .search .input { padding-right: 10px; }
  .grid { row-gap: var(--openbelt-space-lg); }
  .shelf header .btn { display: none; }
  /* The featured app's name, description and owner beside a small Open, not stacked over a full-width button. */
  .sp { grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
  .sp-pic .panel { --pad: var(--openbelt-space-sm); --corner: 20px; }
  .add .label { display: none; }
  .add > .btn { width: 36px; height: 36px; padding: 0; }
}
@media (max-width: 820px) {
  .card-more { opacity: 1; }
}
/* On a phone the menu is a sheet from the bottom, under the app's name, and the question to delete is one too. */
@media (max-width: 560px) {
  .app-menu { left: 0 !important; right: 0; top: auto !important; bottom: 0; min-width: 0; padding: var(--openbelt-space-xs) var(--openbelt-space-xs) calc(var(--openbelt-space-sm) + env(safe-area-inset-bottom)); border-radius: var(--openbelt-radius-lg) var(--openbelt-radius-lg) 0 0; }
  .app-menu .head { display: grid; gap: 2px; padding: var(--openbelt-space-xs) var(--openbelt-space-sm) var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-2xs); border-bottom: 1px solid var(--openbelt-color-border); }
  .app-menu .head b { font: 600 15px/1.3 var(--openbelt-font-body); overflow-wrap: anywhere; }
  .app-menu .head span { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
  .app-menu .menu-item { height: 48px; padding: 0 var(--openbelt-space-sm); font-size: 16px; }
  .app-menu .menu-sep { display: none; }
  .menu-scrim { background: rgb(12 11 10 / 0.32); }
  .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .panel { --pad: var(--openbelt-space-xs); }
  .track { grid-auto-columns: 46%; }
}
`

/** Today, Apps and New app, over the gallery's older rules (STYLE). */
export const STORE_CSS = `
main.page { padding-top: var(--openbelt-space-xl); }
.page h1 { font: var(--openbelt-type-h2); letter-spacing: var(--openbelt-tracking-h2); }
.page > .head { display: flex; align-items: center; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-md); }
.page > .head .grow { flex: 1; }
.page > .head .search { flex: 0 1 320px; }
.page > .head .sort { flex: none; }
.page .chips { margin-bottom: var(--openbelt-space-lg); }
.chips .count { margin-left: 6px; color: inherit; opacity: 0.7; font: inherit; }
.sh { display: flex; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-xs); }
.sh h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.sh a { color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-decoration: none; }
.sh a:hover { color: var(--openbelt-color-primary); }
.sh a:active { opacity: 0.6; }
@media (max-width: 820px), (pointer: coarse) { .sh a { display: inline-flex; align-items: center; min-height: var(--openbelt-control-height); margin: calc((var(--openbelt-control-height) - 1.4em) / -2) 0; padding: 0 2px; } }
.cover { position: absolute; inset: 0; z-index: 0; border-radius: inherit; }
.cover:focus-visible { outline-offset: -2px; }
.app { position: relative; }
.app > :not(.cover) { position: relative; z-index: 1; pointer-events: none; }
.app .btn, .app .card-more { pointer-events: auto; }
.app .body { flex: 1; min-width: 0; display: grid; gap: 1px; padding: 0; }
.app .name { display: block; font: var(--openbelt-type-label); font-size: 14px; color: var(--openbelt-color-primary); }
.app .name > span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app .about { overflow: hidden; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-overflow: ellipsis; white-space: nowrap; -webkit-line-clamp: unset; display: block; min-height: 0; }
/* An app as a card (Today and Apps): its picture on its colour, then its name and how long ago, and on Apps its ⋯, on one line. */
.cards, .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--openbelt-space-xl) var(--openbelt-space-lg); }
.app.pictured { display: flex; flex-direction: column; gap: 10px; min-width: 0; -webkit-tap-highlight-color: transparent; }
.app.pictured .line { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
.app.pictured .name { flex: 1; min-width: 0; font: 600 15px/1.3 var(--openbelt-font-body); }
.app.pictured.small .name { font-size: 14px; }
.app.pictured.big .name { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
.app.pictured .line time, .app.pictured .line .status { flex: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); white-space: nowrap; }
.rank-n { position: absolute; z-index: 2; top: 13px; right: 13px; display: grid; place-items: center; min-width: 26px; height: 26px; padding: 0 7px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: rgb(12 11 10 / 0.72); color: #fff; font: 650 13px/1 var(--openbelt-font-display); font-variant-numeric: tabular-nums; }
.app.pictured.big .rank-n { top: 24px; right: 24px; min-width: 32px; height: 32px; font-size: 15px; }
/* Most used's mosaic: the first spans two rows of the others, its card filling the height. */
.mosaic { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: var(--openbelt-space-lg); }
.mosaic > .big { grid-row: span 2; }
.mosaic > .big .panel { flex: 1; aspect-ratio: auto; min-height: 0; }
.shelf-new + .shelf-used { margin-top: var(--openbelt-space-2xl); }
.app .card-more { position: relative; flex: none; width: 32px; height: 32px; margin: 0; }
.app .card-more:active { background: var(--openbelt-color-border); }
@media (max-width: 820px), (pointer: coarse) { .app .card-more { width: var(--openbelt-control-height); height: var(--openbelt-control-height); } }
@media (hover: hover) { .app .card-more { opacity: 0; } .app:hover .card-more, .app .card-more:focus-visible, .app .card-more[aria-expanded="true"] { opacity: 1; } }
.btn[aria-busy="true"] { opacity: 0.7; pointer-events: none; }
.btn[disabled] { opacity: 0.5; cursor: default; }
/* New and Most used sit under Jump back in with a heading's room above them (.all's 40 px), or under the title without it. */
.jump + .shelf-new { margin-top: 40px; }
h1 + .jump .all { margin-top: var(--openbelt-space-lg); }
h1 + .shelf-new { margin-top: var(--openbelt-space-lg); }
.starters-rail { margin-top: var(--openbelt-space-2xl); }
/* The Starters tab: scannable icon-row list (two columns on desktop, one on a phone), with readable descriptions and compact Add buttons. */
.starters-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 var(--openbelt-space-2xl); margin-top: var(--openbelt-space-xs); }
.app.starter { display: flex; flex-direction: row; align-items: center; gap: 14px; padding: 14px 0; border-bottom: 0.5px solid var(--openbelt-color-border); min-width: 0; color: inherit; text-decoration: none; }
.app.starter[hidden] { display: none; }
.app.starter:hover .name { text-decoration: underline; text-underline-offset: 3px; }
.app.starter > .mark { flex: none; width: 52px; height: 52px; }
.app.starter > .mark svg { display: block; width: 100%; height: 100%; }
.app.starter .body { flex: 1; min-width: 0; display: grid; gap: 3px; }
.app.starter .name { font: 600 15px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-primary); }
.app.starter .about { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.app.starter > .btn { flex: none; padding: 0 16px; }
.app.starter > .added { flex: none; display: inline-flex; align-items: center; height: 32px; padding: 0 8px; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
@media (max-width: 780px) {
  .starters-grid { grid-template-columns: 1fr; }
  .app.starter { padding: 13px 0; gap: 12px; }
  .app.starter > .mark { width: 48px; height: 48px; }
}
.starter-tile { display: grid; align-content: start; gap: var(--openbelt-space-2xs); padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); color: inherit; text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.starter-tile:hover { background: var(--openbelt-color-subtle); }
.starter-tile .mark svg { width: 48px; height: 48px; margin-bottom: var(--openbelt-space-xs); }
.starter-tile b { font: var(--openbelt-type-label); font-size: 14px; }
.starter-tile .about { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.9em; }
.starter-tile .foot { margin-top: var(--openbelt-space-xs); }
.starter-tile .foot .added { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.sheet-head { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-md); }
.change-app h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.change-app .field { margin-bottom: 6px; }
.change-app textarea.input { width: 100%; height: auto; min-height: 112px; padding: 10px 12px; resize: vertical; line-height: 1.5; }
.agents-line { display: flex; align-items: center; gap: var(--openbelt-space-sm); margin-top: var(--openbelt-space-md); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.agents-line .marks { display: flex; gap: 4px; flex: none; }
.sheet-acts { display: flex; justify-content: flex-end; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-lg); }
.signed-out { margin-bottom: var(--openbelt-space-md); color: var(--openbelt-color-muted); }
@media (max-width: 1080px) { .grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 820px) {
  main.page { padding-top: var(--openbelt-space-lg); }
  .page h1 { font: var(--openbelt-type-h3); letter-spacing: var(--openbelt-tracking-h3); }
  .page > .head { flex-wrap: wrap; }
  .page > .head .search { flex: 1 1 100%; order: 3; }
  .cards, .grid, .mosaic { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--openbelt-space-lg) var(--openbelt-space-sm); }
  .mosaic > .big { grid-column: span 2; grid-row: auto; }
  .mosaic > .big .panel { flex: none; aspect-ratio: 4 / 3; }
  .app.pictured.big .glyph { --size: 32px; top: 14px; left: 14px; }
  .app.pictured.big .rank-n { top: 13px; right: 13px; min-width: 26px; height: 26px; font-size: 13px; }
  /* A phone's cards are small, so their corner is too. */
  .app:is(.mini, .pictured) .panel { border-radius: 12px; }
  .app.pictured .name { font-size: 14px; }
  .app.pictured.big .name { font: 600 17px/1.3 var(--openbelt-font-body); }
  .agents-line { align-items: flex-start; flex-direction: column; }
  .sheet-acts { flex-direction: column-reverse; }
  .sheet-acts .btn { width: 100%; }
}
`
