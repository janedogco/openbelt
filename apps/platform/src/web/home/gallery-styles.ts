import { THEMED_PICTURES } from "./icons.ts"

const contours = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 410 272" fill="none" stroke="white" stroke-width="1.6">${Array.from(
    { length: 23 },
    (_, i) =>
      `<path opacity="${(0.2 + 0.6 * Math.sin((i * Math.PI) / 22)).toFixed(2)}" d="M-5 ${20 + i * 10} C85 ${-105 + i * 14} 78 ${245 + i * 5} 164 ${230 + i * 4} S316 ${-68 + i * 7} 420 ${58 + i * 9}"/>`,
  ).join("")}</svg>`,
)

export const STYLE = `
.device-filter-label{padding:6px 10px;font:var(--openbelt-type-body-sm);color:var(--openbelt-color-muted)}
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
/* About three times more room above a heading than under it, so each heading reads as part of what follows. */
.all { margin: 40px 0 var(--openbelt-space-xs); font: 650 20px/1.2 var(--openbelt-font-display); letter-spacing: var(--openbelt-tracking-h5); color: var(--openbelt-color-primary); }
.toolbar + .jump .all { margin-top: var(--openbelt-space-xs); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--card-min), 1fr)); gap: var(--openbelt-space-xl) var(--card-gap); }
.app { position: relative; container-type: inline-size; display: flex; flex-direction: column; min-width: 0; color: var(--openbelt-color-primary); text-decoration: none; }
.panel { --pad: var(--openbelt-space-sm); --corner: max(var(--openbelt-radius-lg), 10cqi); position: relative; aspect-ratio: 16 / 11; overflow: hidden; padding: var(--pad) var(--pad) 0; border: 1px solid var(--openbelt-color-border); border-radius: var(--corner); background: light-dark(color-mix(in oklab, var(--app) 14%, var(--openbelt-color-surface)), color-mix(in oklab, var(--app) 28%, var(--openbelt-color-surface))); transition: transform var(--openbelt-duration) var(--openbelt-ease), background-color var(--openbelt-duration) var(--openbelt-ease); }
.app { -webkit-tap-highlight-color: transparent; }
.picture { --inner: max(var(--openbelt-radius-sm), calc(var(--corner) - var(--pad))); position: relative; aspect-ratio: 4 / 3; overflow: hidden; border-radius: var(--inner) var(--inner) 0 0; background: var(--openbelt-color-surface); box-shadow: 0 2px 10px rgb(0 0 0 / 0.12), 0 0 0 0.5px rgb(0 0 0 / 0.06); }
.picture img { display: block; position: absolute; top: 0; left: -32.5%; width: 165%; max-width: none; height: auto; }
${THEMED_PICTURES}
.app .body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; padding: var(--openbelt-space-xs) 2px 0; }
.app .name { font: var(--openbelt-type-body-md); font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app .name > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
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
/* A soft diagonal sheen of the app's colour with a subtle outer hairline. */
.app.pictured { --lift: 0 10px 28px rgb(0 0 0 / 0.42); --lift-hover: 0 14px 34px rgb(0 0 0 / 0.50); --pic-dim: 0.96; }
:root[data-theme="light"] .app.pictured { --lift: 0 10px 26px rgb(0 0 0 / 0.14); --lift-hover: 0 14px 32px rgb(0 0 0 / 0.19); --pic-dim: 0.985; }
@media (prefers-color-scheme: light) { :root[data-theme="system"] .app.pictured { --lift: 0 10px 26px rgb(0 0 0 / 0.14); --lift-hover: 0 14px 32px rgb(0 0 0 / 0.19); --pic-dim: 0.985; } }
.app.pictured .panel { aspect-ratio: 4 / 3; padding: 0; border: 0; border-radius: 14px; corner-shape: round; isolation: isolate; color: #fff; background: linear-gradient(145deg, light-dark(oklch(from var(--app) 0.915 min(c, 0.052) h), oklch(from var(--app) 0.37 min(c, 0.062) h)), light-dark(oklch(from var(--app) 0.865 min(c, 0.074) h), oklch(from var(--app) 0.29 min(c, 0.072) h))); transition: background-color var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.app.pictured .panel::after { content: ""; position: absolute; inset: 0; z-index: 4; border-radius: inherit; corner-shape: inherit; pointer-events: none; box-shadow: inset 0 0 0 0.5px light-dark(rgb(12 11 10 / 0.08), rgb(255 255 255 / 0.10)); }
.app.pictured .cover:hover .panel { background: linear-gradient(145deg, light-dark(oklch(from var(--app) 0.89 min(c, 0.070) h), oklch(from var(--app) 0.42 min(c, 0.080) h)), light-dark(oklch(from var(--app) 0.835 min(c, 0.092) h), oklch(from var(--app) 0.34 min(c, 0.088) h))); transform: none; }
.app.pictured .picture { position: absolute; z-index: 1; inset: auto; top: max(23%, 52px); left: max(18.5%, 52px); right: -9%; bottom: -13%; aspect-ratio: auto; border-radius: 8px; corner-shape: round; transform: rotate(-1.8deg); box-shadow: var(--lift); transition: transform 0.22s var(--openbelt-ease), box-shadow 0.22s var(--openbelt-ease); }
.app.pictured .picture img { top: 0; left: 0; width: 100%; height: 100%; object-fit: cover; object-position: left top; filter: brightness(var(--pic-dim)); transition: filter var(--openbelt-duration) var(--openbelt-ease); }
.app.pictured .cover:hover .picture { box-shadow: var(--lift-hover); }
.app.pictured .cover:hover .picture img { filter: brightness(1); }
/* No picture yet: the window says why, in its corner the card shows. */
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
.empty.start { padding: var(--openbelt-space-3xl) 0; }
.start .steps { display: grid; gap: var(--openbelt-space-xs); width: min(480px, 100%); margin: var(--openbelt-space-sm) 0 0; padding: 0; list-style: none; text-align: left; }
.start .step { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-subtle); }
.start .step .n { display: grid; place-items: center; flex: none; width: 26px; height: 26px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); font-weight: 600; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.start .step.done .n { background: var(--openbelt-color-success); color: var(--openbelt-color-on-primary); }
.start .step .what { flex: 1; min-width: 0; }
.start .step .what b { display: block; color: var(--openbelt-color-primary); font-weight: 550; }
.start .step .btn { flex: none; }
.start .more-starters { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
/* Apps' two tabs, under the bar on every visit: the workspace's apps, and the starters anyone in it can add. */
.tabs { margin: 0 0 var(--openbelt-space-sm); }
.tabs + .jump .all, .tabs + .shelf, .tabs + #all { margin-top: var(--openbelt-space-xl); }
.add { position: relative; flex: none; }
.what { flex: 1; min-width: 0; }
.what b { display: block; font-weight: 550; color: var(--openbelt-color-primary); }
.what span { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.srow { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-xs) 6px; border-radius: var(--openbelt-radius-md); color: var(--openbelt-color-primary); text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.srow:hover { background: var(--openbelt-color-subtle); }
.srow > .icon { flex: none; color: var(--openbelt-color-muted); }
.srow .added { padding: 0 var(--openbelt-space-sm); color: var(--openbelt-color-muted); font-weight: 550; }
.srow > .app-tile { --size: 36px; }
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
.sp-pic .picture.glyph > .app-tile { --size: 22cqi; }
.sp-head { display: flex; gap: var(--openbelt-space-sm); align-items: center; }
.sp-head > .app-tile { --size: 56px; }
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
.asks { margin: var(--openbelt-space-md) 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.asks a { color: var(--openbelt-color-primary); }
.plugin-banner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-md) 0 0; padding: var(--openbelt-space-sm) var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-primary); }
.plugin-banner-warn { border-color: var(--openbelt-color-warn, var(--openbelt-color-border-strong)); }
.plugin-banner-text { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--openbelt-space-2xs) var(--openbelt-space-xs); min-width: 0; }
.plugin-banner-text strong { font-weight: 600; }
.plugin-banner-text span { color: var(--openbelt-color-muted); }
.plugin-banner-link { flex: none; color: var(--openbelt-color-primary); font-weight: 550; text-decoration: underline; text-underline-offset: 2px; }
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
  :where(:root:not([data-focus="pointer"])) .tools .select:has(select:focus-visible) .shown { box-shadow: 0 0 0 3px color-mix(in srgb, var(--openbelt-color-primary) 14%, transparent); }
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
  .search .input { padding-right: 10px; }
  .grid { row-gap: var(--openbelt-space-lg); }
  .shelf header .btn { display: none; }
  /* The featured app's name, description and owner beside a small Open, not stacked over a full-width button. */
  .sp { grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
  .sp-pic .panel { --pad: var(--openbelt-space-sm); --corner: 20px; }
  .add .label { display: none; }
  .add > .btn { width: 36px; height: 36px; padding: 0; }
}
@media (max-width: 560px) {
  .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .panel { --pad: var(--openbelt-space-xs); }
  .track { grid-auto-columns: 46%; }
}
`

/** Apps page over the gallery's older rules (STYLE). */
export const STORE_CSS = `
#launch-pin[aria-pressed=true] svg {fill:currentColor;color:light-dark(var(--openbelt-color-primary),var(--openbelt-color-muted))}
.app.pictured .name small {display:block;overflow:hidden;text-overflow:ellipsis;color:var(--openbelt-color-muted);font:var(--openbelt-type-body-sm);margin-top:2px}
.app.pictured .line .name {padding-inline:1px;font-weight:580}
.grid .app.pictured .panel {aspect-ratio:16 / 10;border-radius:11px;background:var(--openbelt-color-surface);box-shadow:light-dark(0 1px 2px rgb(12 11 10 / 0.06),0 1px 2px rgb(0 0 0 / 0.35)),light-dark(0 6px 18px -4px rgb(12 11 10 / 0.095),0 10px 24px -6px rgb(0 0 0 / 0.55));transition:transform 0.2s var(--openbelt-ease),box-shadow 0.2s var(--openbelt-ease)}
.grid .app.pictured .panel::after {box-shadow:inset 0 0 0 0.5px light-dark(rgb(12 11 10 / 0.03),rgb(255 255 255 / 0.10))}
.grid .app.pictured .picture {inset:0;border-radius:inherit;transform:none;box-shadow:none}
.grid .app.pictured .picture img {object-fit:cover;object-position:center top;filter:none}
@media (prefers-reduced-motion:no-preference) {
  @media (hover:hover) {
    .grid .app.pictured .cover:hover .panel {transform:translateY(-2px);background:var(--openbelt-color-surface);box-shadow:light-dark(0 2px 4px rgb(12 11 10 / 0.07),0 2px 6px rgb(0 0 0 / 0.45)),light-dark(0 12px 26px -6px rgb(12 11 10 / 0.14),0 16px 32px -8px rgb(0 0 0 / 0.65))}
  }
  .grid .app.pictured .cover:active .panel {transform:none;box-shadow:light-dark(0 1px 2px rgb(12 11 10 / 0.08),0 1px 2px rgb(0 0 0 / 0.45));transition-duration:90ms}
}
.grid .app.pictured .panel > .picture:has(.wait) { inset: 0; border-radius: inherit; box-shadow: none; }
.wait { position: absolute; inset: 0; display: grid; place-items: center; align-content: center; gap: 3cqi; color: oklch(from var(--app) .94 min(c, .04) h); background: linear-gradient(150deg, oklch(from var(--app) .35 min(c, .08) h), oklch(from var(--app) .215 min(c, .04) h)); }
.wait::before { content: ""; position: absolute; inset: 0; scale: var(--flip); background: oklch(from var(--app) .78 min(c, .15) h); mask: url("data:image/svg+xml,${contours}") center / cover; }
.wait > span { position: relative; font: 600 20cqi/1 var(--openbelt-font-display); }
.wait .icon { display: block; width: 23cqi; height: 23cqi; }
.wait small { position: relative; font: var(--openbelt-type-body-sm); text-align: center; }

main.page { padding-top: var(--openbelt-space-xl); }
.page h1 { font: var(--openbelt-type-h2); letter-spacing: var(--openbelt-tracking-h2); }
.page > .head { display: flex; align-items: center; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-lg); }
.page > .head .grow { flex: 1; }
.page > .head .head-acts, .library-head .head-acts { display: inline-flex; align-items: center; gap: var(--openbelt-space-xs); flex: none; }
.head-acts .btn-connect { flex: none; gap: 6px; padding: 0 14px; }
.head-acts .btn-connect .icon { width: 15px; height: 15px; color: var(--openbelt-color-muted); transition: color var(--openbelt-duration) var(--openbelt-ease); }
.head-acts .btn-connect:hover .icon { color: var(--openbelt-color-primary); }
.btn-connect .short, .btn-new .short { display: none; }
.head-acts .btn-new { flex: none; gap: 6px; padding: 0 14px; }
.head-acts .btn-new .icon { width: 15px; height: 15px; stroke-width: 2.2; }
.apps-bar { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); margin-bottom: var(--openbelt-space-lg); }
.apps-bar .tabs { margin: 0; flex: 1 1 auto; min-width: 0; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; flex-wrap: nowrap; }
.apps-bar .tabs::-webkit-scrollbar { display: none; }
.apps-bar .tabs a { white-space: nowrap; }
.apps-tools { display: flex; align-items: center; gap: var(--openbelt-space-xs); flex: 0 1 auto; }
.apps-tools .search { width: 256px; flex: 0 1 256px; }
.apps-tools .sort { flex: none; }
#spotlight .jump { margin-top: 0; margin-bottom: var(--openbelt-space-xl); }
#spotlight .jump .all { margin-top: 0; }
#spotlight .shelf-used { margin-bottom: var(--openbelt-space-2xl); }
.sh.all-head { align-items: center; margin-bottom: var(--openbelt-space-sm); }
.sort-wrap { position: relative; display: inline-flex; align-items: center; margin-left: auto; flex: none; }
.sort-btn { display: inline-flex; align-items: center; gap: 4px; padding: 4px 2px; margin: -4px -2px; border: 0; border-radius: var(--openbelt-radius-sm); background: transparent; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); cursor: pointer; white-space: nowrap; transition: color var(--openbelt-duration) var(--openbelt-ease); }
.sort-btn:hover, .sort-btn:focus-visible, .sort-btn[aria-expanded="true"] { color: var(--openbelt-color-primary); }
.sort-btn:active { opacity: 0.7; }
.sort-btn .icon { width: 14px; height: 14px; color: currentColor; flex: none; transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.sort-btn[aria-expanded="true"] .icon { transform: rotate(180deg); }
.sort-menu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 60; min-width: 164px; }
.sort-menu .sort-lbl { flex: 1; min-width: 0; white-space: nowrap; }
.sort-menu .is-active { background: var(--openbelt-color-subtle); font-weight: 560; }
.sort-menu .ck { width: 14px; height: 14px; color: var(--openbelt-color-primary); opacity: 0; flex: none; }
.sort-menu [aria-checked="true"] .ck { opacity: 1; }
@media (max-width: 820px), (pointer: coarse) { .sort-btn { min-height: var(--openbelt-control-height); margin: calc((var(--openbelt-control-height) - 1.4em) / -2) -2px; padding: 0 2px; font-size: 13.5px; } }
.sh { display: flex; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-sm); }
.sh h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.sh a { color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-decoration: none; }
.sh a:hover { color: var(--openbelt-color-primary); }
.sh a:active { opacity: 0.6; }
@media (max-width: 820px), (pointer: coarse) { .sh a { display: inline-flex; align-items: center; min-height: var(--openbelt-control-height); margin: calc((var(--openbelt-control-height) - 1.4em) / -2) 0; padding: 0 2px; } }
.app { position: relative; }
.app .body { flex: 1; min-width: 0; display: grid; gap: 1px; padding: 0; }
.app .name { display: block; font: var(--openbelt-type-label); font-size: 14px; color: var(--openbelt-color-primary); }
.app .name > span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app .about { overflow: hidden; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-overflow: ellipsis; white-space: nowrap; -webkit-line-clamp: unset; display: block; min-height: 0; }
/* An app as a card: clicking its preview opens the app; clicking the title row underneath opens its info page. */
.cards, .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--openbelt-space-xl) var(--openbelt-space-lg); }
.app.pictured { display: flex; flex-direction: column; gap: 10px; min-width: 0; -webkit-tap-highlight-color: transparent; }
.app.pictured .cover { display: block; color: inherit; text-decoration: none; border-radius: 14px; }
.app.pictured .line { display: flex; align-items: center; min-width: 0; color: inherit; text-decoration: none; border-radius: var(--openbelt-radius-sm); }
.app.pictured .line:hover .name { text-decoration: underline; text-underline-offset: 3px; }
.app.pictured .line:active { opacity: 0.7; }
.app.pictured .name { flex: 1; min-width: 0; font: 500 14px/1.35 var(--openbelt-font-body); letter-spacing: -0.005em; }
@media (max-width: 820px), (pointer: coarse) { .app.pictured .line { padding: 8px 0; margin: -8px 0; } }
.btn[aria-busy="true"] { opacity: 0.7; pointer-events: none; }
.starters-rail { margin-top: var(--openbelt-space-2xl); }
/* The Starters tab: scannable icon-row list (two columns on desktop, one on a phone), with readable descriptions and compact Add buttons. */
.starters-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 var(--openbelt-space-2xl); margin-top: var(--openbelt-space-xs); }
.app.starter { display: flex; flex-direction: row; align-items: center; gap: 14px; padding: 14px 0; border-bottom: 0.5px solid var(--openbelt-color-border); min-width: 0; color: inherit; text-decoration: none; }
.app.starter[hidden] { display: none; }
.app.starter:hover .name { text-decoration: underline; text-underline-offset: 3px; }
.app.starter > .app-tile { --size: 52px; }
.app.starter .body { flex: 1; min-width: 0; display: grid; gap: 3px; }
.app.starter .name { font: 600 15px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-primary); }
.app.starter .about { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.app.starter > .btn { flex: none; padding: 0 16px; }
.app.starter > .added { flex: none; display: inline-flex; align-items: center; height: 32px; padding: 0 8px; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
@media (max-width: 780px) {
  .starters-grid { grid-template-columns: 1fr; }
  .app.starter { padding: 13px 0; gap: 12px; }
  .app.starter > .app-tile { --size: 48px; }
}
.starter-tile { display: grid; align-content: start; gap: var(--openbelt-space-2xs); padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); color: inherit; text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.starter-tile:hover { background: var(--openbelt-color-subtle); }
.starter-tile > .app-tile { --size: 48px; margin-bottom: var(--openbelt-space-xs); }
.starter-tile b { font: var(--openbelt-type-label); font-size: 14px; }
.starter-tile .about { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.9em; }
.starter-tile .foot { margin-top: var(--openbelt-space-xs); }
.starter-tile .foot .added { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.sheet-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--openbelt-space-sm); margin-bottom: 14px; }
.sheet-head-center { align-items: center; }
.sheet-head-stack { display: grid; gap: 3px; min-width: 0; }
.sheet-sub { margin: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
dialog.choice-dialog { width: min(408px, calc(100vw - 32px)); padding: 20px 22px 22px; }
dialog.choice-dialog:has([data-pane="agent"]:not([hidden])) { width: min(436px, calc(100vw - 32px)); }
.new-app-back-bar { display: flex; align-items: center; justify-content: space-between; margin: -4px 0 8px; }
.new-app-back { display: inline-flex; align-items: center; gap: 4px; padding: 4px 0; border: 0; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-weight: 500; cursor: pointer; }
.new-app-back:hover { color: var(--openbelt-color-primary); }
.new-app-back .icon { width: 15px; height: 15px; }
.change-app [data-pane][hidden] { display: none; }
.change-app h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.change-app .field { margin-bottom: 6px; }
.change-app textarea.input { width: 100%; height: auto; min-height: 104px; padding: 11px 13px; resize: vertical; line-height: 1.5; }
.agents-line { display: flex; align-items: center; gap: var(--openbelt-space-sm); margin-top: var(--openbelt-space-md); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.agents-line .marks { display: flex; gap: 4px; flex: none; }
.sheet-acts { display: flex; align-items: center; justify-content: flex-end; gap: var(--openbelt-space-xs); margin-top: 16px; }
.sheet-acts.split { justify-content: space-between; }
.sheet-acts.split .btn-ghost { color: var(--openbelt-color-muted); padding: 0 10px; margin-left: -10px; }
.sheet-acts.split .btn-ghost:hover { color: var(--openbelt-color-primary); }
@media (max-width: 740px) {
  dialog.choice-dialog, dialog.choice-dialog:has([data-pane="agent"]:not([hidden])) { width: 100%; padding: 20px 18px 26px; }
  .sheet-acts.split .btn-ghost { margin-left: 0; }
}
/* Borderless unified left index for Apps categories (uses components.css's .page-split). */
.apps-split .apps-main { min-width: 0; }
.apps-split .grid, .apps-split .cards { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--openbelt-space-xl) var(--openbelt-space-lg); }
#spotlight .grid { grid-template-columns: none; grid-auto-flow: column; grid-auto-columns: calc((100% - 3 * var(--openbelt-space-lg)) / 4); overflow-x: auto; overflow-y: hidden; scroll-snap-type: x mandatory; scroll-padding-inline: 4px; padding: 4px 4px 10px; margin: -4px -4px -10px; scrollbar-width: none; }
#spotlight .grid::-webkit-scrollbar { display: none; }
#spotlight .grid > .app { scroll-snap-align: start; }
.apps-split #spotlight .grid { grid-template-columns: none; grid-auto-columns: calc((100% - 2 * var(--openbelt-space-lg)) / 3); }
.r12-group + .r12-group { margin-top: var(--openbelt-space-2xl); }
#spotlight:not([hidden]) + .sh.all-head { margin-top: var(--openbelt-space-2xl); }
.page-rail.borderless { position: sticky; top: 72px; display: flex; flex-direction: column; gap: var(--openbelt-space-lg); }
.rail-sec { display: flex; flex-direction: column; gap: 2px; }
.rail-head { display: flex; align-items: center; justify-content: space-between; padding: 0 var(--openbelt-space-xs) var(--openbelt-space-xs); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-weight: 550; }
.rail-btn { display: flex; align-items: center; gap: var(--openbelt-space-xs); height: var(--openbelt-control-height); padding: 0 var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: transparent; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); font-weight: 500; text-align: left; text-decoration: none; cursor: pointer; width: 100%; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.rail-btn .icon { width: 14px; height: 14px; flex: none; opacity: 0.78; }
.rail-btn .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rail-btn .n { font: var(--openbelt-type-body-sm); opacity: 0.65; font-variant-numeric: tabular-nums; }
.rail-btn:hover { background: var(--openbelt-color-surface); color: var(--openbelt-color-primary); }
.rail-btn[aria-current="true"], .rail-btn[aria-current="page"] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font-weight: 550; }
.rail-btn[aria-current="true"] .icon, .rail-btn[aria-current="page"] .icon { opacity: 1; }
.m-scope-bar { display: none; }
.scope-wrap { position: relative; display: inline-flex; align-items: center; min-width: 0; }
.m-scope-btn { display: inline-flex; align-items: center; gap: 5px; height: 38px; padding: 0 8px 0 4px; border: 0; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: transparent; color: var(--openbelt-color-primary); font: 650 22px/1 var(--openbelt-font-display); letter-spacing: -0.02em; cursor: pointer; white-space: nowrap; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.m-scope-btn:hover, .m-scope-btn[aria-expanded="true"] { background: var(--openbelt-color-subtle); }
.m-scope-btn .icon { width: 16px; height: 16px; color: var(--openbelt-color-muted); flex: none; }
.scope-menu { position: absolute; top: calc(100% + 6px); left: 0; z-index: 60; width: 252px; max-height: min(420px, 70dvh); overflow: auto; }
.scope-menu .sp { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.scope-menu .ct { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; }
.scope-menu .is-active { background: var(--openbelt-color-subtle); font-weight: 560; }
.scope-lbl { padding: 6px 8px 3px; font: 550 11px/1.2 var(--openbelt-font-body); color: var(--openbelt-color-muted); }
@media (max-width: 1080px) { .grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } .apps-split .grid, .apps-split .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } #spotlight .grid { grid-template-columns: none; grid-auto-columns: calc((100% - 2 * var(--openbelt-space-lg)) / 3); } .apps-split #spotlight .grid { grid-template-columns: none; grid-auto-columns: calc((100% - var(--openbelt-space-lg)) / 2); } }
@media (max-width: 980px) {
  .apps-bar { flex-wrap: wrap; gap: var(--openbelt-space-sm); }
  .apps-bar .tabs { flex: 1 1 100%; }
  .apps-tools { flex: 1 1 100%; }
  .apps-tools .search { flex: 1 1 auto; width: auto; }
}
@media (max-width: 820px) {
  main.page { padding-top: 14px; }
  .page h1 { font: var(--openbelt-type-h3); letter-spacing: var(--openbelt-tracking-h3); }
  .page > .head { flex-wrap: nowrap; }
  .page > .head.apps-head, .sh-desk > h2 { display: none; }
  .sh.all-head.sh-desk:has(> .sort-wrap[hidden]) { display: none; }
  .page > .head .btn-connect { height: 36px; padding: 0 12px; font-size: 13.5px; gap: 5px; }
  .btn-connect .long { display: none; }
  .btn-connect .short { display: inline; }
  .page > .head .btn-new { height: 36px; padding: 0 14px; font-size: 13.5px; }
  .m-scope-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 14px; }
  .m-scope-acts { display: inline-flex; align-items: center; gap: 6px; flex: none; }
  .m-scope-bar .btn-connect-compact { height: 36px; padding: 0 12px; font-size: 13.5px; gap: 5px; flex: none; }
  .m-scope-bar .btn-connect-compact .icon { width: 14px; height: 14px; color: var(--openbelt-color-muted); }
  .m-scope-bar .btn-connect-compact:hover .icon { color: var(--openbelt-color-primary); }
  .m-scope-bar .btn-new-compact { height: 36px; padding: 0 14px; font-size: 13.5px; gap: 5px; flex: none; }
  .m-scope-bar .btn-new-compact .icon { width: 15px; height: 15px; stroke-width: 2.2; }
  .page-rail.borderless { display: none; }
  .r12-group + .r12-group, #spotlight:not([hidden]) + .sh.all-head { margin-top: 22px; }
  .apps-bar { gap: 10px; margin-bottom: var(--openbelt-space-md); }
  .apps-bar .tabs { gap: 2px; }
  .apps-bar .tabs a { padding: 0 10px; font-size: 13.5px; }
  .apps-tools { width: 100%; }
  .apps-tools .search { flex: 1 1 auto; min-width: 0; }
  .apps-tools .search .kbd { display: none; }
  .cards, .grid, .apps-split .grid, .apps-split .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px 12px; }
  #spotlight .grid, .apps-split #spotlight .grid { grid-template-columns: none; grid-auto-columns: 44%; gap: 12px; margin: -4px calc(-1 * var(--openbelt-space-md)) -10px; padding: 4px var(--openbelt-space-md) 10px; scroll-padding-inline: var(--openbelt-space-md); }
  /* A phone's cards are small, so their corner, glyph, and picture inset scale together. */
  .app.pictured .cover, .app.pictured .panel { border-radius: 12px; }
  .app.pictured .picture { top: max(26.5%, 39px); left: max(22%, 39px); border-radius: 6px; }
  .app.pictured .name { font-size: 13.5px; }
  .agents-line { align-items: flex-start; flex-direction: column; }
  .sheet-acts { flex-direction: column-reverse; }
  .sheet-acts .btn { width: 100%; }
  .empty.start { padding: var(--openbelt-space-2xl) 0; }
}
.ob-shell:has(main.apps) .tb-brand { display:none; }
.ob-shell:has(.co-find) .ob-bar [data-palette] { display:none; }
main.apps:has(.library-head) { padding-top:12px;padding-bottom:70px; }
.library-head {display:flex;align-items:center;gap:10px;margin-bottom:18px}
.library-head h1 {font:650 36px/1.1 var(--openbelt-font-display);letter-spacing:-.03em;margin:0 auto 0 0}
.library-head #co-search {width:260px;height:40px;border:none;box-shadow:none;border-radius:10px;background:var(--openbelt-color-subtle);padding:0 15px;font-size:14px}
.library-head #co-search:focus-visible {outline:2px solid var(--openbelt-color-accent)}
.library-filter {position:relative}
.library-filter #scope-btn {gap:8px;min-width:82px}
.library-filter #scope-menu {left:auto;right:0;width:230px;border-radius:15px;padding:6px;max-height:min(480px,74dvh)}
.library-filter a {text-decoration:none;justify-content:space-between}
.library-filter a[aria-current=page] {background:var(--openbelt-color-subtle)}
.library-links {border-top:1px solid var(--openbelt-color-border);margin-top:5px;padding-top:5px}
.library-head + #grid {grid-template-columns:repeat(4,minmax(0,1fr));column-gap:18px;row-gap:20px;align-items:start}
.library-head + #grid.mosaic-packed {row-gap:0;grid-auto-rows:4px;grid-auto-flow:row dense}
.library-head + #grid .app {gap:8px;align-self:start}
.library-head + #grid .panel {aspect-ratio:var(--tile-ar, 16 / 10);border-radius:11px}
.library-head + #grid .picture {inset:0;border-radius:inherit;box-shadow:none;z-index:2}
.library-head + #grid .picture img {object-fit:cover;object-position:center top;filter:none}
.library-head + #grid .line {padding:0 1px;margin:0;min-height:0;align-items:start}
.library-head + #grid .line .name {padding:0;font:560 14px/18px var(--openbelt-font-body);letter-spacing:-.015em}
.app.pictured .name:has(.unopened)>span {display:inline-block;max-width:calc(100% - 16px);vertical-align:top}
.unopened {display:inline-block;width:7px;height:7px;border-radius:50%;corner-shape:round;background:var(--openbelt-color-accent);vertical-align:middle;margin-left:7px}
@supports(corner-shape:squircle){
.grid .app.pictured .panel {corner-shape:squircle;border-radius:17px}
.library-head + #grid .panel {corner-shape:squircle;border-radius:17px}
}
@media(max-width:1020px){
.library-head + #grid {grid-template-columns:repeat(3,minmax(0,1fr));column-gap:18px}
}
@media(max-width:740px){
.ob-bar-right .head-acts {display:inline-flex;align-items:center;gap:4px;flex:none}
.ob-bar-right .head-acts .btn-connect {width:40px;height:40px;padding:0;border-color:transparent;--btn-border:transparent;background:transparent;color:var(--openbelt-color-primary)}
.ob-bar-right .head-acts .btn-connect:hover {--btn-border:transparent;background:var(--openbelt-color-sidebar-selected)}
.ob-bar-right .head-acts .btn-connect span {display:none}
.ob-bar-right .head-acts .btn-connect .icon {width:19px;height:19px;color:currentColor}
.ob-bar-right .head-acts .btn-new {height:36px;padding:0 13px;gap:5px;font-size:13.5px}
.ob-bar-right .head-acts .btn-new .long {display:none}
.ob-bar-right .head-acts .btn-new .short {display:inline}
.ob-bar-right .head-acts .btn-new .icon {width:15px;height:15px;stroke-width:2.2}
main.apps:has(.library-head) {padding-top:6px;padding-bottom:60px}
.library-head {gap:6px;margin-bottom:14px;min-height:44px}
.library-head h1 {font:650 28px/1.1 var(--openbelt-font-display);letter-spacing:-.03em}
.library-head #co-search {width:52%;min-width:0;height:38px;font-size:15px;padding:0 10px}
.library-filter #scope-btn {padding:0;width:38px;min-width:38px;height:38px}
.library-filter #scope-btn span {display:none}
.library-filter #scope-btn[data-active] {color:var(--openbelt-color-accent);border-color:currentColor}
.library-head + #grid {grid-template-columns:repeat(2,minmax(0,1fr));column-gap:12px;row-gap:18px}
.library-head + #grid.mosaic-packed {row-gap:0}
.library-head + #grid .app {gap:7px}
.library-head + #grid .panel {border-radius:9px}
.library-head + #grid .line {padding:0 1px;min-height:0}
.library-head + #grid .line .name {font-size:14px;line-height:17px;letter-spacing:-.3px}
.library-head + #grid .name > span {display:inline-block;max-width:100%;vertical-align:top}
@supports(corner-shape:squircle){
.library-head + #grid .panel {border-radius:14px}
}
}
`
