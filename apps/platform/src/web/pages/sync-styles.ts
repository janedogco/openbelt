import { AI_CHIP_CSS } from "../ui/ai-chips.ts"

export const SYNC_CSS = `${AI_CHIP_CSS}
.dir-logo { display: grid; place-items: center; justify-content: center; align-items: center; flex: none; width: 40px; height: 40px; border-radius: 10px; background: #fff; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.06), 0 1px 2px rgb(0 0 0 / 0.08); }
.dir-logo svg { width: 22px; height: 22px; }
.dir-logo.other { background: var(--openbelt-color-surface); color: var(--openbelt-color-muted); }
.dir-logo.other .icon { width: 20px; height: 20px; }
.dir-logo.sm { width: 32px; height: 32px; border-radius: 8px; }
.dir-logo.sm svg { width: 18px; height: 18px; }
.dir-logo.sm .icon { width: 16px; height: 16px; }
.dir-stack { display: inline-flex; flex: none; }
.dir-stack > span { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; corner-shape: round; background: #fff; box-shadow: 0 0 0 2px var(--ring); }
.dir-stack > span + span { margin-left: -5px; }
.dir-stack svg { width: 16px; height: 16px; }
.sync-strip { --ring: var(--openbelt-color-surface); display: flex; align-items: center; gap: var(--openbelt-space-sm); width: 100%; min-height: 56px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); color: inherit; font: var(--openbelt-type-body-sm); text-align: left; cursor: pointer; transition: background var(--openbelt-duration) var(--openbelt-ease), transform 120ms var(--openbelt-ease); }
.sync-strip:hover { --ring: var(--openbelt-color-subtle); background: var(--openbelt-color-subtle); }
.sync-strip:active { --ring: var(--openbelt-color-border); background: var(--openbelt-color-border); transform: scale(0.995); }
.sync-strip, .sync-strip:hover { text-decoration: none; }
.sync-strip > b { flex: 1; min-width: 0; font-weight: 600; text-decoration: none; }
.sync-strip > .icon { width: 16px; height: 16px; color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.sync-strip:hover > .icon { transform: translateX(2px); }
.sync-strip-text { flex: 1; min-width: 0; display: grid; gap: 1px; }
.sync-strip-text b { font-weight: 600; color: var(--openbelt-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sync-strip-text small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sync-strip-right { display: inline-flex; align-items: center; gap: 6px; flex: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.sync-strip-right .icon { width: 16px; height: 16px; transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.sync-strip:hover .sync-strip-right .icon { transform: translateX(2px); }
.sync-strip:focus-visible, .dir-pick button:focus-visible { outline: 2px solid var(--openbelt-color-primary); outline-offset: 2px; }
.sdot { display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-success); }
.sdot.wait { background: var(--openbelt-color-warning); }
.sdot.bad { background: var(--openbelt-color-error); }
.tabs .sdot { margin-left: 6px; vertical-align: 1px; }
.dir-start .dir-pick { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.dir-logo.xs { width: 20px; height: 20px; border-radius: 5px; }
.dir-logo.xs svg, .dir-logo.xs .icon { width: 12px; height: 12px; }
.event-feed.sync-history { --event-cols: minmax(0, 1fr) 92px 72px 16px; }
.event-feed.sync-history.several { --event-cols: minmax(0, 2fr) minmax(0, 1fr) 92px 72px 16px; }
.sync-history .event-what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.sync-history .event:has(.is-error) .event-action > .icon { color: var(--openbelt-color-error); }
.sync-history .event-dir { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.sync-history .event-dir > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dir-row { padding: 0; }
.dir-row > summary { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; min-height: 52px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); list-style: none; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.dir-row > summary::-webkit-details-marker { display: none; }
.dir-row > summary:hover { background: var(--openbelt-color-surface); }
.dir-row > summary:active { background: var(--openbelt-color-subtle); }
.dir-row > summary:focus-visible { outline: 2px solid var(--openbelt-color-primary); outline-offset: -2px; }
.dir-row .name { flex: 1; min-width: 0; display: grid; gap: 1px; }
.dir-row .name b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dir-row .name small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.dir-row .state.is-success { --tone: var(--openbelt-color-success); }
.dir-row .state.is-warning { --tone: var(--openbelt-color-warning); }
.dir-row .state.is-error { --tone: var(--openbelt-color-error); color: var(--openbelt-color-error); }
.dir-row > summary > .icon { width: 16px; height: 16px; color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.dir-row[open] > summary > .icon { transform: rotate(180deg); }
.dir-row .dir-logo.row { display: grid; width: 28px; height: 28px; border-radius: 7px; }
.dir-logo.row svg, .dir-logo.row .icon { width: 16px; height: 16px; }
.dir-more { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md) var(--openbelt-space-md) var(--openbelt-space-md) calc(var(--openbelt-space-md) + 28px + var(--openbelt-space-sm)); border-top: 1px solid var(--openbelt-color-border); }
.dir-more dl { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-xs) var(--openbelt-space-xl); margin: 0; min-width: 0; }
.dir-more dl > div { display: grid; gap: 2px; min-width: 0; }
.dir-more dt { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.dir-more dd { margin: 0; font: var(--openbelt-type-body-md); overflow-wrap: anywhere; }
.dir-more details.danger { justify-items: end; }
.dir-more details.danger[open] { grid-column: 1 / -1; justify-items: start; padding-top: var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); }
.dir-more details.danger[open] form { width: 100%; }
.dir-pick { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--openbelt-space-xs); }
.dir-pick button { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: 14px; min-height: 112px; padding: 14px; border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-subtle); color: inherit; font: var(--openbelt-type-body-sm); font-weight: 600; text-align: left; cursor: pointer; transition: background var(--openbelt-duration) var(--openbelt-ease), transform 120ms var(--openbelt-ease); }
.dir-pick button:hover { background: var(--openbelt-color-border); }
.dir-pick button:active { transform: scale(0.97); }
.dir-pick button > .icon { position: absolute; top: 14px; right: 12px; width: 16px; height: 16px; color: var(--openbelt-color-muted); opacity: 0; transform: translateX(-4px); transition: opacity var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.dir-pick button:hover > .icon, .dir-pick button:focus-visible > .icon { opacity: 1; transform: none; }
.sync-pick h2 { outline: none; }
.sync-made header { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
.sync-made .dir-also { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--openbelt-space-sm); }
.sync-made .val { display: flex; align-items: center; min-height: var(--openbelt-control-height); padding: 0 12px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); font: var(--openbelt-type-mono-sm); }
.sync-made .once { display: flex; align-items: center; gap: 6px; margin-top: var(--openbelt-space-xs); color: var(--openbelt-color-warning); font: var(--openbelt-type-body-sm); }
.sync-made .once .icon { width: 14px; height: 14px; flex: none; }
.sync-made .actions { display: flex; justify-content: space-between; }
@media (max-width: 560px) { .dir-more { grid-template-columns: minmax(0, 1fr); } .dir-more details.danger { justify-items: stretch; } .dir-more details.danger > summary { justify-content: center; } }
@media (max-width: 700px) { .dir-more { padding-left: var(--openbelt-space-md); } .sync-history .event-dir { grid-column: 1 / -1; grid-row: 2; padding-left: 23px; } }
@media (max-width: 640px) { .sync-made .dir-also, .dir-start .dir-pick { grid-template-columns: repeat(2, minmax(0, 1fr)); } .sync-made .dir-also { grid-template-columns: minmax(0, 1fr); } }
`
