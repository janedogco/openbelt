import { AGENT_MARK_CSS } from "../agents.ts"
import { DIALS_CSS } from "../dials.ts"
import { AGENT_CONNECT_CSS } from "../home.ts"
import { MARK_CSS } from "../marks.ts"

const SYNC_CSS = `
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

export const STYLE = `${SYNC_CSS}
[hidden] { display: none !important; }
form[aria-busy="true"] { cursor: progress; }
form[aria-busy="true"] :is(button, select, input, textarea, .select) { pointer-events: none; }
form[aria-busy="true"] :is(button, select, .input)[aria-busy="true"] { opacity: 0.6; animation: busy 1.1s ease-in-out infinite; }
@keyframes busy { 50% { opacity: 0.35; } }
main { min-width: 0; width: 100%; max-width: 864px; padding: var(--openbelt-space-lg) var(--openbelt-space-xl) var(--openbelt-space-3xl); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-xl); align-content: start; }
.top { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
.head h1 { font: var(--openbelt-type-h2); letter-spacing: var(--openbelt-tracking-h2); }
@media (max-width: 820px) { .head h1 { font: var(--openbelt-type-h3); letter-spacing: var(--openbelt-tracking-h3); } }
.select select { text-overflow: ellipsis; }
.head p { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
.head-act { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--openbelt-space-md); }
.head-act > div { flex: 1 1 auto; min-width: 0; }
.head-act > .btn { flex: none; }
.head-act > .actions { flex: none; display: flex; gap: var(--openbelt-space-xs); }
.addform { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
.addform fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
.addform legend { padding: 0; margin-bottom: var(--openbelt-space-2xs); }
.addform .field .small { font-weight: 400; }
.setup { display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); justify-items: start; }
.setup > .field { width: 100%; }
#catalog .list { margin-top: var(--openbelt-space-xs); }
#catalog .crow .name small { white-space: normal; }

.head h1 .state { height: 24px; padding: 0 10px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: color-mix(in srgb, var(--tone) 16%, transparent); color: var(--tone); font-weight: 550; letter-spacing: 0; }
.head .act { flex: none; display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.head .act form { margin: 0; }
.lack { display: flex; gap: var(--openbelt-space-sm); align-items: flex-start; padding: var(--openbelt-space-md); }
.lack > .icon { flex: none; margin-top: 2px; color: var(--openbelt-color-warning); }
#problem > .icon { color: var(--openbelt-color-error); }
.lack > div { flex: 1; min-width: 0; display: grid; gap: var(--openbelt-space-sm); justify-items: start; }
.lack p { color: var(--openbelt-color-muted); }
.lack p b { color: var(--openbelt-color-primary); font-weight: 550; }
.lack code, .steps code { font: var(--openbelt-type-mono-sm); overflow-wrap: anywhere; }
.steps { margin: 0; padding: 0; list-style: none; counter-reset: step; display: grid; gap: var(--openbelt-space-sm); width: 100%; }
.steps li { position: relative; counter-increment: step; padding-left: 32px; display: grid; gap: var(--openbelt-space-xs); justify-items: start; }
.steps li::before { content: counter(step); position: absolute; left: 0; top: 0; width: 22px; height: 22px; display: grid; place-items: center; border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); corner-shape: round; font: var(--openbelt-type-label); font-size: 11px; color: var(--openbelt-color-muted); }
.steps li .copy-field { width: 100%; }
form.setup { max-width: 640px; }
.clientform { display: grid; gap: var(--openbelt-space-md); width: 100%; }
.keys { display: grid; grid-template-columns: 1fr 1fr; gap: var(--openbelt-space-sm); width: 100%; }
.keys .input { width: 100%; }
@media (max-width: 640px) { .keys { grid-template-columns: minmax(0, 1fr); } }
.app-row { width: 100%; display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.app-row:hover { background: var(--openbelt-color-subtle); }
.app-row:active { transform: translateY(1px); }
.app-row > b { flex: 1; min-width: 0; font-weight: 550; }
.app-row .icon { width: 16px; height: 16px; flex: none; color: var(--openbelt-color-muted); }
#app-keys { width: min(520px, calc(100vw - 32px)); }
#app-keys .clientform { margin-top: var(--openbelt-space-md); }
#app-keys .actions { justify-content: flex-end; }
.recipes { border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); }
.recipe + .recipe { border-top: 1px solid var(--openbelt-color-border); }
.recipe > summary { list-style: none; cursor: pointer; display: flex; align-items: center; gap: var(--openbelt-space-sm); min-height: 44px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); }
.recipe > summary::-webkit-details-marker { display: none; }
.recipe > summary > span { flex: 1; min-width: 0; }
.recipe > summary b { margin-right: var(--openbelt-space-xs); font: var(--openbelt-type-label); }
.recipe > summary .icon { flex: none; color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.recipe[open] > summary .icon { transform: rotate(180deg); }
.recipe > div { display: grid; gap: var(--openbelt-space-xs); padding: 0 var(--openbelt-space-md) var(--openbelt-space-md); }
#token .row + .row { padding-top: var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); }
#signins .row { flex-wrap: nowrap; gap: var(--openbelt-space-sm); }
#signins .row > :is(form, .btn) { flex: none; }
@media (max-width: 560px) {
  #signins .row { flex-wrap: wrap; align-items: flex-start; }
  #signins .row > .state { margin-top: 6px; }
  #signins .row > .about { flex: 1 1 calc(100% - 28px); }
  #signins .row > :is(form, .btn) { width: 100%; }
  #signins .row > form .btn, #signins .row > .btn { width: 100%; justify-content: center; }
  #signins .row > form:has(.btn-ghost) { order: 1; margin-top: calc(-1 * var(--openbelt-space-xs)); }
}
section { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-md); align-content: start; }
section > header h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
section > header p { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
section > header code, .head code { font: var(--openbelt-type-mono-sm); overflow-wrap: anywhere; }
.small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.row { display: flex; align-items: center; gap: var(--openbelt-space-md); }
.row .about { flex: 1; min-width: 0; display: grid; gap: 2px; }
.row .about b { font-weight: 550; overflow-wrap: anywhere; }
.row .about code { font: var(--openbelt-type-mono-sm); }
.row form { flex: none; }
#consents .ntile { width: 28px; height: 28px; font-size: 13px; }
.cgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 160px), 1fr)); gap: var(--openbelt-space-sm); }
@media (max-width: 480px) { .ccard { padding: var(--openbelt-space-sm); } .ccard-top > .mark { width: 40px; height: 40px; border-radius: 10px; } }
.ccard { display: grid; gap: 2px; align-content: start; min-width: 0; padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); }
.ccard[hidden] { display: none; }
.ccard-top { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-xs); }
.ccard-top > .mark { width: 48px; height: 48px; border-radius: 12px; }
.ccard-name { font-weight: 600; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.ccard-name:hover { text-decoration: underline; text-underline-offset: 3px; }
.ccard > .small { color: var(--openbelt-color-muted); }
.btn.add { flex: none; gap: 4px; height: 32px; padding: 0 12px 0 10px; }
.btn.add .icon { width: 14px; height: 14px; }
.requested { flex: none; display: inline-flex; align-items: center; height: 32px; padding: 0 12px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
.tools-off { display: grid; gap: var(--openbelt-space-sm); }
.asked-act { display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.tgroups { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: var(--openbelt-space-sm); }
.tgroup { padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); }
.tgroup h3 { margin: 0 0 var(--openbelt-space-xs); font: var(--openbelt-type-label); color: var(--openbelt-color-muted); }
.tgroup h3 .n { margin-left: 4px; font: var(--openbelt-type-mono-sm); }
.tgroup ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
.tgroup li[hidden] { display: none; }
.tgroup .tname { font-weight: 400; }
.tools-off > [data-showall] { justify-self: start; }
#browse-foot { display: flex; justify-content: center; }
#browse-foot:empty { display: none; }
#browse-foot > .small { margin: 0; color: var(--openbelt-color-muted); }
.showmore { min-width: 160px; justify-content: center; }
.showmore[aria-busy="true"] { opacity: 0.6; pointer-events: none; animation: busy 1.1s ease-in-out infinite; }
.adddlg .addform { display: grid; gap: var(--openbelt-space-md); }
.add-head { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
.add-head h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); margin: 0; }
.add-head .small { margin: 2px 0 0; color: var(--openbelt-color-muted); }
.add-mark .mark { width: 48px; height: 48px; border-radius: 12px; }
.levels { display: grid; gap: var(--openbelt-space-xs); }
.level { display: flex; gap: var(--openbelt-space-sm); align-items: flex-start; padding: var(--openbelt-space-sm) var(--openbelt-space-md); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); cursor: pointer; }
.level[hidden] { display: none; }
.level:has(input:checked) { box-shadow: inset 0 0 0 2px var(--openbelt-color-primary); }
.level input { margin-top: 3px; accent-color: var(--openbelt-color-action); }
.level > span { display: grid; gap: 2px; }
.level .small { color: var(--openbelt-color-muted); }
.adddlg textarea { resize: vertical; min-height: 64px; padding-top: 10px; }
.adddlg .actions { display: flex; justify-content: flex-end; gap: var(--openbelt-space-xs); }
#consents .marks { flex: none; display: flex; gap: 4px; }
#consents .marks .mark { width: 22px; height: 22px; border-radius: 6px; }
@media (max-width: 640px) { #consents .marks { display: none; } }
.mark { flex: none; width: 32px; height: 32px; display: grid; place-items: center; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-tile-radius); background: var(--openbelt-color-surface); color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
#consents .ntile, .nrow .ntile { flex: none; width: 32px; height: 32px; border-radius: var(--openbelt-radius-sm); display: grid; place-items: center; font: 600 15px/1 var(--openbelt-font-body); }
.named { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
.named > div { flex: 1; min-width: 0; display: grid; gap: 2px; }
.named > .acts { flex: none; display: flex; gap: var(--openbelt-space-xs); }
.named a { font-weight: 550; color: inherit; text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.named a:hover, .crow:hover .name { text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; }
.crow { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; min-height: 52px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); color: inherit; text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.crow:hover { background: var(--openbelt-color-surface); }
.crow .mark { width: 28px; height: 28px; }
${MARK_CSS}.ws-named { display: flex; align-items: end; gap: var(--openbelt-space-sm); }
.ws-named > .make { flex: 1; min-width: 0; flex-wrap: nowrap; }
.ws-named > .make .grow { flex-basis: 0; min-width: 0; }
.ws-icon-edit .mark-edit { border-radius: calc(44px * 0.26); }
.crow .name { flex: 1; min-width: 0; display: grid; gap: 1px; }
.crow .name b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.crow .name small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.crow > .icon { color: var(--openbelt-color-muted); }
#withheld .list { margin-top: var(--openbelt-space-xs); }
.list-of { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-sm); }
.list-of > header { display: flex; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-md); flex-wrap: wrap; }
.list-of h2, details > summary h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); display: flex; align-items: baseline; gap: var(--openbelt-space-xs); }
.n { font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); font-weight: 400; }
details.list-of > summary { list-style: none; cursor: pointer; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: var(--openbelt-space-2xs) var(--openbelt-space-sm); }
details.list-of > summary::-webkit-details-marker, details.names > summary::-webkit-details-marker { display: none; }
@media (max-width: 640px) { details.list-of > summary { grid-template-columns: minmax(0, 1fr) auto; } details.list-of > summary > .small { grid-area: 2 / 1 / 3 / -1; } }
details.list-of > summary > .icon { color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
details[open].list-of > summary > .icon { transform: rotate(180deg); }
#connections { gap: var(--openbelt-space-xl); }
#connections:has(> .tabs) { gap: var(--openbelt-space-md); }
section.empty, #connections.empty { gap: var(--openbelt-space-2xs); }
.crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-2xs); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.crumbs a { color: var(--openbelt-color-muted); text-decoration: none; }
.crumbs a:hover { color: var(--openbelt-color-primary); text-decoration: underline; text-underline-offset: 3px; }
.crumbs .icon { width: 14px; height: 14px; color: var(--openbelt-color-border-strong); }
.crumbs [aria-current] { color: var(--openbelt-color-primary); font-weight: 550; }
.lvpick { display: inline-flex; gap: 2px; width: fit-content; padding: 2px; border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); }
.lvpick .btn { height: calc(var(--openbelt-control-height) - 6px); padding: 0 var(--openbelt-space-sm); color: var(--openbelt-color-muted); }
.lvpick .btn[aria-pressed="true"] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font-weight: 550; }
.lvpick .btn:disabled { opacity: 0.6; cursor: not-allowed; }
.lvpick .btn .icon { width: 14px; height: 14px; }
.askform { display: grid; gap: var(--openbelt-space-sm); }
.askform details.why > summary { width: fit-content; cursor: pointer; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-decoration: underline; text-underline-offset: 3px; list-style: none; }
.askform details.why > summary::-webkit-details-marker { display: none; }
.askform details.why[open] > summary { display: none; }
.askform details.why .input { width: 100%; }
.askform .list, .askform .trows > .trow { border: 0; padding: 0; background: none; }
.askform .trows { gap: var(--openbelt-space-2xs); }
.askform .trow .tname { font-weight: 400; }
.askform .field { color: var(--openbelt-color-primary); gap: 2px; }
.askform .field .small { font-weight: 400; }
.askform .field .input { margin-top: var(--openbelt-space-xs); }
.count { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); letter-spacing: normal; }
.asked { display: grid; gap: var(--openbelt-space-xs); justify-items: start; }
.trows > .trow { display: flex; align-items: center; gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-md); }
.trow .about { flex: 1; min-width: 0; display: grid; gap: 2px; }
:is(#tools, .agent-list) .trow .about { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px var(--openbelt-space-sm); }
:is(#tools, .agent-list) .trows > .trow { padding-block: var(--openbelt-space-xs); min-height: 48px; }
:is(#tools, .agent-list) .tbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-sm); }
:is(#tools, .agent-list) .tbar .find { flex: 1 1 220px; max-width: none; }
:is(#tools, .agent-list) .tbar .chips > button { height: 32px; }
:is(#tools, .agent-list) .tbar .tn { font-weight: 400; opacity: 0.7; }
.trow .tname { font-weight: 550; overflow-wrap: anywhere; }
.trow code { font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); }
.trow .small { display: flex; align-items: flex-start; gap: 4px; overflow-wrap: anywhere; }
.trow .small .icon { width: 12px; height: 12px; flex: none; margin-top: 3px; }
.trow.locked code, .trow.locked .tname { color: var(--openbelt-color-muted); }
.trow[hidden], .tool-group[hidden] { display: none; }
.field > legend { padding: 0; margin-bottom: var(--openbelt-space-xs); }
/* An agent's pages (pages/agent-access.ts): rows that open a page, with what each holds as small tiles */
#access .crow .name small { white-space: nowrap; }
.crow .marks { flex: none; display: flex; gap: 4px; }
.crow .marks :is(.mark, .app-tile) { --size: 22px; width: 22px; height: 22px; border-radius: 6px; font-size: 11px; }
.crow .marks .mark svg { width: 13px; height: 13px; }
.crow .marks .more { width: auto; min-width: 22px; padding: 0 5px; box-sizing: border-box; display: grid; place-items: center; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: 600 11px/1 var(--openbelt-font-body); font-variant-numeric: tabular-nums; }
#activity { margin-top: var(--openbelt-space-lg); }
.choices.with-icons > label { align-items: center; }
.choices.with-icons input { margin: 0; }
.choice-ic { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.choice-ic .icon { width: 16px; height: 16px; }
.choices.with-icons > label:has(input:checked) .choice-ic { background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
.choices > label:active { background: var(--openbelt-color-border); }
form.autosave[aria-busy="true"] { opacity: 0.7; pointer-events: none; }
fieldset.field { margin: 0; padding: 0; border: 0; min-width: 0; }
.agent-apps, .agent-level { display: grid; gap: var(--openbelt-space-xl); }
.agent-level { gap: var(--openbelt-space-md); }
.connection-head { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
.connection-head > .mark { width: 40px; height: 40px; flex: none; }
.agent-list { display: grid; gap: var(--openbelt-space-xl); }
.agent-list > .tbar { margin-bottom: calc(var(--openbelt-space-lg) - var(--openbelt-space-xl)); }
.tool-group { display: grid; gap: var(--openbelt-space-xs); }
.tool-group-head { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); }
.tool-group-head h3 { margin: 0; font: var(--openbelt-type-label); color: var(--openbelt-color-muted); }
.tool-group-head .btn { height: 28px; margin-block: -6px; }
.agent-list .trow .app-tile { --size: 28px; flex: none; }
.agent-list .trow > form, .tool-group-head > form { display: flex; align-items: center; }
.switch:disabled { opacity: 0.4; cursor: not-allowed; }
.qlabel { font: var(--openbelt-type-label); color: var(--openbelt-color-primary); letter-spacing: normal; }
.mark.xs { width: 24px; height: 24px; border-radius: var(--openbelt-radius-full); corner-shape: round; }
.mark.xs .icon { width: 13px; height: 13px; }
.tail { color: var(--openbelt-color-primary); }
.verdict { display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-lg); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-lg); }
.verdict .line { display: flex; gap: var(--openbelt-space-sm); align-items: flex-start; }
.verdict .big { flex: none; width: 36px; height: 36px; display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; }
.verdict.is-yes .big { color: var(--openbelt-color-success); background: color-mix(in srgb, var(--openbelt-color-success) 14%, transparent); }
.verdict.is-no .big { color: var(--openbelt-color-error); background: color-mix(in srgb, var(--openbelt-color-error) 14%, transparent); }
.verdict .line p { color: var(--openbelt-color-muted); }
.verdict > :not(.line) { margin-left: 48px; }
.trail { list-style: none; margin: 0; padding: 0; display: grid; }
.trail li { position: relative; display: grid; grid-template-columns: 20px 52px minmax(0, 1fr); gap: var(--openbelt-space-sm); padding: 6px 0; line-height: 20px; }
.trail li::before { content: ""; position: absolute; left: 9.5px; top: 28px; bottom: -6px; width: 1px; background: var(--openbelt-color-border); }
.trail li:last-child::before { display: none; }
.trail li > :last-child { min-width: 0; overflow-wrap: anywhere; }
.trail .st { width: 20px; height: 20px; display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; border: 1px solid color-mix(in srgb, var(--openbelt-color-success) 45%, transparent); color: var(--openbelt-color-success); }
.trail .st .icon { width: 12px; height: 12px; }
.layer { font: var(--openbelt-type-body-sm); line-height: 20px; color: var(--openbelt-color-muted); }
.verdict .line p.why { color: var(--openbelt-color-primary); margin-top: var(--openbelt-space-2xs); }
.verdict .tech ol { list-style: none; margin: var(--openbelt-space-xs) 0 0; padding: 0; display: grid; gap: var(--openbelt-space-2xs); }
.verdict .tech li { display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: var(--openbelt-space-sm); font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); }
.verdict .tech li > :last-child { min-width: 0; overflow-wrap: anywhere; }
.verdict .tech .layer { font: var(--openbelt-type-body-sm); line-height: inherit; }
#directory-requests .tech ol { list-style: none; margin: var(--openbelt-space-xs) 0 0; padding: 0; display: grid; gap: var(--openbelt-space-2xs); }
#directory-requests .tech li { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow-wrap: anywhere; }
#directory-requests .tech code { font: var(--openbelt-type-mono-sm); }
#directory-requests .more-rows > summary { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); cursor: pointer; padding: var(--openbelt-space-xs) var(--openbelt-space-md); }
#directory-requests .more-rows > summary:hover { color: var(--openbelt-color-primary); }
/* Settings on a wide screen: each section's title on the left, its controls on the right at a width they read well at. */
@media (min-width: 821px) {
  main:has(> #joining) > section { grid-template-columns: 220px minmax(0, 560px); column-gap: var(--openbelt-space-2xl); }
  main:has(> #joining) > section > header { grid-column: 1; grid-row: 1; }
  main:has(> #joining) > section > :not(header) { grid-column: 2; }
}
details.names > .trail { margin-top: var(--openbelt-space-xs); }
.grants { display: grid; margin-top: var(--openbelt-space-sm); border-top: 1px solid var(--openbelt-color-border); }
.grant { display: flex; align-items: flex-start; gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) 0; border-bottom: 1px solid var(--openbelt-color-border); }
.grant .about { flex: 1; min-width: 0; display: grid; gap: 2px; }
.grant b { font-weight: 550; }
details.names > summary { list-style: none; cursor: pointer; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); text-decoration: underline; text-underline-offset: 3px; width: fit-content; }
details.names > .list { margin-top: var(--openbelt-space-xs); }
.nope { color: var(--openbelt-color-error); }
.kept .row > span:first-child { flex: none; display: inline-flex; align-self: flex-start; margin-top: 2px; }
.kept a { color: inherit; text-decoration: none; }
.kept a:hover b { text-decoration: underline; text-underline-offset: 3px; }
.kept code { font: var(--openbelt-type-mono-sm); }
main:has(.reqs) { max-width: 1160px; }
.reqs { --req-cols: minmax(0, 1.1fr) 136px minmax(0, 1.6fr) 96px 16px; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); overflow: hidden; }
.req-cols, .req-row { display: grid; grid-template-columns: var(--req-cols); align-items: center; gap: var(--openbelt-space-md); padding: 0 var(--openbelt-space-md); }
.req-cols { height: 36px; background: var(--openbelt-color-surface); border-bottom: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-body-sm); font-weight: 500; color: var(--openbelt-color-muted); }
.req + .req { border-top: 1px solid var(--openbelt-color-border); }
.req-row { min-height: 52px; padding-top: var(--openbelt-space-xs); padding-bottom: var(--openbelt-space-xs); color: inherit; text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
a.req-row:hover { background: var(--openbelt-color-surface); }
a.req-row:active { background: var(--openbelt-color-subtle); }
.req-row > .icon { color: var(--openbelt-color-muted); }
.req-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.req-conn, .req-who { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
.req-conn .mark { width: 24px; height: 24px; }
.req-conn b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.req-level { justify-self: start; padding: 2px var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); font: var(--openbelt-type-body-sm); white-space: nowrap; }
.req-level.is-all { color: var(--openbelt-color-warning); background: color-mix(in srgb, var(--openbelt-color-warning) 12%, transparent); }
.req-faces { display: flex; flex: none; }
.req-faces > .avatar { --size: 26px; }
.req-faces > .avatar + .avatar { margin-left: -4px; }
.req-when { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
@media (max-width: 760px) {
  .req-cols { display: none; }
  .req-row { grid-template-columns: minmax(0, 1fr) auto; gap: var(--openbelt-space-2xs) var(--openbelt-space-sm); padding-top: var(--openbelt-space-sm); padding-bottom: var(--openbelt-space-sm); }
  .req-conn { grid-column: 1; grid-row: 1; }
  .req-row > .icon { grid-column: 2; grid-row: 1 / 4; }
  .req-level { grid-column: 1; grid-row: 2; margin-left: calc(24px + var(--openbelt-space-sm)); }
  .req-who { grid-column: 1 / -1; grid-row: 3; padding-left: calc(24px + var(--openbelt-space-sm)); font: var(--openbelt-type-body-sm); }
  .req-when { display: none; }
}
main:has(> #requests) { gap: var(--openbelt-space-lg); }
.list > .nrow { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-height: 60px; padding: 10px var(--openbelt-space-sm) 10px var(--openbelt-space-md); }
.nrow > .mark, .nrow > .ntile { width: 32px; height: 32px; }
.nrow .t { flex: 1; min-width: 0; display: grid; gap: 2px; }
.nrow .t b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nrow .t span { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.nrow .t .warn { color: var(--openbelt-color-error); }
.nrow .acts, .rv-row .acts { flex: none; display: flex; align-items: center; gap: var(--openbelt-space-2xs); }
.nrow .acts .btn, .rv-row .acts .btn { height: 30px; padding: 0 var(--openbelt-space-sm); font: var(--openbelt-type-body-sm); font-weight: 550; }
.nrow .acts .btn-square { width: 30px; padding: 0; }
main:has(.rv) { max-width: 1160px; }
.back { display: inline-flex; align-items: center; gap: 4px; width: fit-content; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-decoration: none; transition: color var(--openbelt-duration) var(--openbelt-ease); }
.back:hover { color: var(--openbelt-color-primary); }
.back .icon { width: 14px; height: 14px; }
.rv-head { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
.rv-head .mark { width: 40px; height: 40px; }
.rv-head h1 { font: var(--openbelt-type-h3); letter-spacing: var(--openbelt-tracking-h3); }
.rv-head p { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.rv { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: var(--openbelt-space-lg); align-items: start; }
.rv-main { display: grid; gap: var(--openbelt-space-sm); min-width: 0; }
.rv-tools { display: flex; gap: var(--openbelt-space-xs); }
.rv-tools .find { flex: 1; }
.rv-pick { position: relative; flex: none; }
.rv-pick > summary { list-style: none; }
.rv-pick > summary::-webkit-details-marker { display: none; }
.rv-pick > summary .gi { width: 15px; height: 15px; color: var(--openbelt-color-muted); }
.rv-pick > summary > .icon:last-child { width: 14px; height: 14px; color: var(--openbelt-color-muted); }
.rv-pick > .menu { position: absolute; z-index: 5; right: 0; top: calc(100% + 6px); width: 260px; max-height: 360px; overflow: auto; box-shadow: 0 0 0 1px var(--openbelt-color-border), 0 12px 32px rgb(0 0 0 / 0.16); }
.rv-pick .menu-item { height: 36px; font: var(--openbelt-type-body-sm); }
.rv-pick .menu-item .gi { width: 14px; height: 14px; color: var(--openbelt-color-muted); }
.rv-pick .menu-item .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-pick .menu-item[aria-checked="true"] { background: var(--openbelt-color-subtle); font-weight: 550; }
.ck { flex: none; width: 18px; height: 18px; margin: 5px 2px 0 0; accent-color: var(--openbelt-color-primary); cursor: pointer; }
.list > .rv-all { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-height: 40px; padding: 0 var(--openbelt-space-md); background: var(--openbelt-color-surface); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); cursor: pointer; }
.rv-all .ck { margin: 0 2px 0 0; }
.list > .rv-row { display: flex; align-items: flex-start; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-sm) var(--openbelt-space-md); cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.rv-row:hover { background: var(--openbelt-color-surface); }
.rv-row.sel { background: var(--openbelt-color-subtle); }
.rv-row > .avatar { --size: 28px; margin-top: 2px; font-size: 10px; }
.rv-row .t { flex: 1; min-width: 0; display: grid; gap: 4px; }
.rv-row .l1 { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.rv-row .l1 b { margin-right: 2px; font-weight: 550; }
.rv-row .acts { align-self: center; }
.rv-row .why { font: var(--openbelt-type-body-sm); }
.rv-row .why.none { color: var(--openbelt-color-muted); }
.p-groups .gl.none { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--openbelt-space-xs); border: 1px dashed var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.list > .rv-done { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-height: 44px; padding: 0 var(--openbelt-space-md); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.rv-done .icon, .rv-res .icon { flex: none; width: 16px; height: 16px; }
.rv-done .ok, .rv-res .ok { color: var(--openbelt-color-success); }
.rv-done b { color: var(--openbelt-color-primary); font-weight: 550; }
.rv-done .said { flex: 1; min-width: 0; }
.rv-done.bad .said { color: var(--openbelt-color-error); }
.lnk { padding: 0; border: 0; background: none; color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); font-weight: 550; text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; cursor: pointer; }
.lnk:hover { text-decoration-color: currentColor; }
.lnk:active { opacity: 0.7; }
.rv-access { position: sticky; top: 76px; display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); }
.rv-access > h3 { font: var(--openbelt-type-label); font-weight: 600; }
.rv-access > p { margin-top: calc(-1 * var(--openbelt-space-sm)); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.rv-lvl { display: grid; gap: 6px; }
.rv-lvl + .rv-lvl { padding-top: var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); }
.rv-lvl h4 { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.rv-g { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-height: 32px; font: var(--openbelt-type-body-sm); }
.rv-g .gtile { --size: 28px; background: var(--openbelt-color-neutral); }
.rv-g .gtile .icon { width: 15px; height: 15px; }
.rv-g .nm { min-width: 0; display: grid; }
.rv-g b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-g i { font-style: normal; color: var(--openbelt-color-muted); }
.morelink { justify-self: start; padding: 0; border: 0; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; cursor: pointer; }
.morelink:hover { color: var(--openbelt-color-primary); }
.rv-access-m { display: none; }
.rv-bar { position: fixed; z-index: 8; left: 50%; bottom: var(--openbelt-space-lg); transform: translate(-50%, 12px); opacity: 0; pointer-events: none; display: flex; align-items: center; gap: 6px; padding: 6px; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-surface); box-shadow: 0 0 0 1px var(--openbelt-color-border), 0 12px 32px rgb(0 0 0 / 0.18); white-space: nowrap; transition: opacity var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.rv-bar.on { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }
.rv-bar .btn { height: 32px; }
.rv-bar .btn-square { width: 32px; }
@media (max-width: 820px) {
  .rv-bar { left: 12px; right: 12px; bottom: calc(72px + env(safe-area-inset-bottom)); transform: translateY(12px); justify-content: space-between; }
  .rv-bar.on { transform: none; }
  .rv-bar .btn { height: 40px; }
  .rv-bar .btn-square { width: 40px; }
  .rv-bar .btn-primary { flex: 1; }
}
@media (max-width: 760px) {
  .rv { grid-template-columns: minmax(0, 1fr); }
  .rv-access { display: none; }
  .rv-access-m { display: block; margin-bottom: var(--openbelt-space-2xs); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); }
  .rv-access-m > summary { list-style: none; display: flex; align-items: center; gap: var(--openbelt-space-sm); min-height: 56px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); cursor: pointer; }
  .rv-access-m > summary::-webkit-details-marker { display: none; }
  .rv-access-m .tt { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .rv-access-m .tt b { font: var(--openbelt-type-label); font-weight: 600; }
  .rv-access-m .tt span { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
  .rv-access-m .stack { display: flex; gap: 0; padding-left: 6px; }
  .rv-access-m .stack .gtile { --size: 26px; margin-left: -6px; background: var(--openbelt-color-neutral); box-shadow: 0 0 0 2px var(--openbelt-color-subtle); }
  .rv-access-m .stack .gtile .icon { width: 14px; height: 14px; }
  .rv-access-m > summary > .icon { color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
  .rv-access-m[open] > summary > .icon { transform: rotate(90deg); }
  .rv-access-m .body { display: grid; gap: var(--openbelt-space-md); padding: 0 var(--openbelt-space-md) var(--openbelt-space-md); }
  .list > .rv-row { display: grid; grid-template-columns: auto 28px minmax(0, 1fr); column-gap: 10px; row-gap: var(--openbelt-space-sm); padding: var(--openbelt-space-md); }
  .rv-row > .ck { grid-column: 1; grid-row: 1; margin: 5px 0 0; }
  .rv-row > .avatar { grid-column: 2; grid-row: 1; margin: 0; }
  .rv-row > .t { grid-column: 3; grid-row: 1; }
  .rv-row > .acts { grid-column: 3; grid-row: 2; gap: var(--openbelt-space-xs); }
  .rv-row .acts .btn { height: 36px; padding: 0 var(--openbelt-space-md); font-size: 14px; }
  .list > .rv-all { min-height: 48px; }
  .list > .rv-done { min-height: 52px; }
  .list > .nrow { flex-wrap: wrap; }
  .nrow .t { flex-basis: calc(100% - 48px); }
  .nrow > .acts { margin-left: 44px; }
}
.never { display: inline-flex; align-items: center; gap: var(--openbelt-space-2xs); color: var(--openbelt-color-warning); }
.never .icon { width: 12px; height: 12px; }
.state { flex: none; display: inline-flex; align-items: center; gap: 6px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); white-space: nowrap; }
.state::before { content: ""; width: 7px; height: 7px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--tone); }
.is-success { --tone: var(--openbelt-color-success); }
.is-error { --tone: var(--openbelt-color-error); }
.is-muted { --tone: var(--openbelt-color-muted); }
.is-warning { --tone: var(--openbelt-color-warning); }

main:has(> .event-feed) { max-width: 1160px; }
.event-controls { display: grid; gap: var(--openbelt-space-sm); }
.event-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs); }
.find.event-search { flex: 1 1 280px; max-width: 420px; }
.event-count { margin-left: auto; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.event-shortcuts, .event-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.event-shortcuts .btn { font: var(--openbelt-type-label); font-weight: 500; padding: 0 10px; gap: 6px; color: var(--openbelt-color-muted); }
.event-shortcuts .btn:hover, .event-filter[open] > summary { color: var(--openbelt-color-primary); background: var(--openbelt-color-surface); }
.event-shortcuts .icon { width: 14px; height: 14px; flex: 0 0 14px; }
.event-filter { position: relative; }
.event-filter > summary { list-style: none; cursor: pointer; }
.event-filter > summary::-webkit-details-marker { display: none; }
.event-picker { position: absolute; z-index: 5; top: calc(100% + 6px); left: 0; width: min(320px, calc(100vw - 32px)); padding: var(--openbelt-space-xs); background: var(--openbelt-color-neutral); border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); box-shadow: 0 16px 48px rgb(0 0 0 / 0.18); }
.event-picker.is-end { left: auto; right: 0; }
.event-picker .input { width: 100%; margin-bottom: var(--openbelt-space-2xs); }
.event-values { max-height: 280px; overflow: auto; display: grid; }
.event-values a { display: flex; align-items: center; gap: var(--openbelt-space-xs); padding: 6px var(--openbelt-space-xs); min-height: 34px; border-radius: var(--openbelt-radius-sm); text-decoration: none; overflow-wrap: anywhere; }
.event-values a:hover, .event-values a:focus-visible { background: var(--openbelt-color-subtle); }
.event-values a[aria-current="true"] { font-weight: 550; }
.event-values a[aria-current="true"]::after { content: "✓"; margin-left: auto; }
.event-picker .small { display: block; color: var(--openbelt-color-muted); padding: var(--openbelt-space-2xs) var(--openbelt-space-xs) 0; }
.event-chip { height: 28px; padding: 0 6px 0 10px; gap: 6px; background: none; border-color: var(--openbelt-color-border-strong); corner-shape: round; font: var(--openbelt-type-body-sm); max-width: 100%; overflow-wrap: anywhere; }
.event-chip .muted { color: var(--openbelt-color-muted); }
.event-chip .icon { width: 12px; height: 12px; color: var(--openbelt-color-muted); }
.event-chips .btn-ghost { height: 28px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.event-values [hidden], .event-chips:empty { display: none; }
.event-feed { --event-cols: minmax(0, 1.3fr) minmax(0, .9fr) minmax(0, .9fr) minmax(0, 1fr) 84px 64px 72px 16px; display: grid; gap: 0; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); overflow: hidden; background: var(--openbelt-color-neutral); }
.event-cols, .event summary { display: grid; grid-template-columns: var(--event-cols); align-items: center; gap: var(--openbelt-space-md); padding: 0 var(--openbelt-space-md); }
.event-cols { height: 36px; background: var(--openbelt-color-surface); border-bottom: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-body-sm); font-weight: 500; color: var(--openbelt-color-muted); }
.event-cols .num, .event .num { text-align: right; justify-self: end; }
.event-list { list-style: none; padding: 0; margin: 0; }
.event + .event { border-top: 1px solid var(--openbelt-color-border); }
.event summary { min-height: 44px; padding-top: 6px; padding-bottom: 6px; cursor: pointer; list-style: none; font: var(--openbelt-type-body-md); }
.event summary::-webkit-details-marker { display: none; }
.event summary:active { background: var(--openbelt-color-subtle); }
.event summary:hover, .event details[open] > summary { background: var(--openbelt-color-surface); }
.event summary:focus-visible { outline: 2px solid var(--openbelt-color-primary); outline-offset: -2px; }
.event-action, .event-person, .event-client { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; }
.event-action > .brand-mark { width: 14px; height: 14px; flex: 0 0 15px; color: var(--openbelt-color-muted); }
.event-action > .mark { width: 18px; height: 18px; flex: 0 0 18px; margin: 0 -1.5px; display: inline-grid; place-items: center; border-radius: 5px; font-size: 10px; font-weight: 600; }
.event-action code { font: var(--openbelt-type-mono-sm); font-weight: 500; color: var(--openbelt-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.event-app { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; color: var(--openbelt-color-muted); }
.event-app > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.event-app .agent-mark, .event-client .agent-mark { --size: 20px; border-radius: 6px; }
.event-app .agent-mark .icon, .event-client .agent-mark .icon { width: 12px; height: 12px; color: var(--openbelt-color-muted); }
.event-sub { display: none; }
.event-none { padding-left: 4px; opacity: .6; }
.event-person span:last-child, .event-client { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.event-client { display: flex; color: var(--openbelt-color-muted); }
.event-client > span:last-child { overflow: hidden; text-overflow: ellipsis; }
.event-client .agent-mark { color: var(--openbelt-color-primary); }
.event .state { font: var(--openbelt-type-body-md); color: var(--openbelt-color-muted); }
.event .state.is-error, .event .state.is-warning { color: var(--tone); }
.event-duration, .event-when { font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; color: var(--openbelt-color-muted); white-space: nowrap; }
.event-duration.is-slow { color: var(--openbelt-color-warning); }
.event summary > .icon { width: 16px; height: 16px; color: var(--openbelt-color-muted); transition: transform .15s; }
.event details[open] > summary > .icon { transform: rotate(180deg); }
.event-detail { display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-md) var(--openbelt-space-lg) calc(var(--openbelt-space-md) + 23px); background: var(--openbelt-color-surface); border-top: 1px dashed var(--openbelt-color-border); }
.event-detail dl { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: var(--openbelt-space-sm) var(--openbelt-space-lg); margin: 0; }
.event-detail dt, .event-detail h3 { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); margin: 0 0 2px; }
.event-detail dd { margin: 0; overflow-wrap: anywhere; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-primary); }
.event-detail dd code { font: var(--openbelt-type-mono-sm); }
.event-detail pre { margin: 0; max-height: 320px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: var(--openbelt-type-mono-sm); padding: var(--openbelt-space-sm); background: var(--openbelt-color-neutral); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-sm); }
.event-detail .is-error pre { color: var(--openbelt-color-error); }
.event-empty { padding: var(--openbelt-space-2xl) var(--openbelt-space-xl); text-align: center; }
.event-empty h2 { font: var(--openbelt-type-h5); }
.event-footer { display: flex; justify-content: space-between; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-xs) var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); background: var(--openbelt-color-surface); color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.event-footer .btn { height: 28px; }
.event-chart { display: grid; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-md) var(--openbelt-space-md) var(--openbelt-space-xs); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); }
.event-chart .chart-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--openbelt-space-xs) var(--openbelt-space-md); }
.event-chart h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); display: flex; flex-wrap: wrap; align-items: baseline; column-gap: var(--openbelt-space-xs); }
.event-chart h2 small { font: var(--openbelt-type-body-sm); letter-spacing: 0; color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.event-chart .chart-sub { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-sm) var(--openbelt-space-lg); }
.event-chart [data-tone] { --tone-c: color-mix(in srgb, var(--openbelt-color-muted) 55%, transparent); }
.event-chart [data-tone="1"] { --tone-c: var(--openbelt-color-art-blue); }
.event-chart [data-tone="2"] { --tone-c: var(--openbelt-color-art-coral); }
.event-chart [data-tone="3"] { --tone-c: var(--openbelt-color-art-teal); }
.event-chart [data-tone="4"] { --tone-c: var(--openbelt-color-art-violet); }
.chart-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font: var(--openbelt-type-body-sm); min-width: 0; }
.chart-legend .lg-i { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; color: var(--openbelt-color-primary); text-decoration: none; }
.chart-legend a.lg-i { padding: 2px 8px 2px 6px; margin: -2px -8px -2px -6px; border-radius: var(--openbelt-radius-sm); }
.chart-legend a.lg-i:hover { background: var(--openbelt-color-subtle); }
.chart-legend .lg-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chart-legend .lg-n { color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.chart-sw { width: 10px; height: 10px; border-radius: 3px; flex: none; background: var(--tone-c); }
.chart { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-rows: 132px 22px; column-gap: var(--openbelt-space-xs); }
.chart-y { display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; margin: -7px 0; min-width: 24px; font-size: 11px; line-height: 14px; color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.chart-plot { position: relative; touch-action: pan-y; }
.chart-grid { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: space-between; pointer-events: none; }
.chart-grid i { border-top: 1px dashed var(--openbelt-color-border); }
.chart-grid i:last-child { border-top: 1px solid var(--openbelt-color-border-strong); }
.chart-bars { position: absolute; inset: 0; display: flex; align-items: flex-end; }
.chart-bars > div { flex: 1; height: 100%; display: flex; align-items: flex-end; justify-content: center; padding: 0 1px; }
.chart-stack { width: 100%; max-width: 12px; display: flex; flex-direction: column-reverse; gap: 1px; }
.chart-stack i { display: block; min-height: 1px; background: var(--tone-c); }
.chart-stack i:last-child { border-radius: 3px 3px 0 0; }
.chart-plot.is-on .chart-bars > div:not(.is-on) .chart-stack { opacity: .45; }
.chart-x { grid-column: 2; position: relative; font-size: 11px; color: var(--openbelt-color-muted); }
.chart-x span { position: absolute; top: 6px; white-space: nowrap; }
.chart-x span::before { content: ""; position: absolute; left: 0; top: -6px; height: 4px; border-left: 1px solid var(--openbelt-color-border-strong); }
.chart-none { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.chart-tip { position: absolute; z-index: 3; top: -6px; min-width: 176px; max-width: 280px; pointer-events: none; display: grid; gap: 3px; padding: 8px 10px; border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-surface); box-shadow: 0 8px 24px rgb(0 0 0 / .25); font: var(--openbelt-type-body-sm); }
.chart-tip b { font-weight: 550; margin-bottom: 2px; }
.chart-tip span { display: flex; align-items: center; gap: 6px; color: var(--openbelt-color-muted); min-width: 0; }
.chart-tip span > em { font-style: normal; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chart-tip span > strong { margin-left: auto; padding-left: 12px; font-weight: 500; color: var(--openbelt-color-primary); font-variant-numeric: tabular-nums; }
.chart-tip .chart-sw:not([data-tone]) { visibility: hidden; }
@media (max-width: 700px) {
  .event-chart .chart-head .seg { margin-left: auto; }
  .chart-x span:nth-child(even) { display: none; }
}
@media (max-width: 1100px) {
  .event-feed { --event-cols: minmax(0, 1.4fr) minmax(0, .9fr) minmax(0, 1.1fr) 88px 60px 64px 16px; }
  .event-client { display: none; }
}
@media (max-width: 700px) {
  .find.event-search { max-width: none; flex-basis: 100%; }
  .event-shortcuts { position: relative; }
  .event-filter { position: static; }
  .event-cols { display: none; }
  .event summary { grid-template-columns: minmax(0, 1fr) auto auto 16px; gap: 2px var(--openbelt-space-xs); padding: 10px var(--openbelt-space-md); }
  .event-action { grid-column: 1; grid-row: 1; }
  .event .state { grid-column: 2; grid-row: 1; font-size: 12px; }
  .event-when { grid-column: 3; grid-row: 1; }
  .event summary > .icon { grid-column: 4; grid-row: 1; }
  .event-app, .event-person, .event-duration { display: none; }
  .event-sub { display: flex; grid-column: 1 / -1; grid-row: 2; padding-left: 23px; min-width: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
  .event-sub span { flex: none; max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .event-sub span + span::before { content: "\\00a0·\\00a0"; }
  .event-detail { padding-left: var(--openbelt-space-md); }
  .event-detail dl { grid-template-columns: 1fr 1fr; }
  .event .state.is-success { font-size: 0; gap: 0; }
  .event-shortcuts { gap: 4px; }
  .event-shortcuts .btn { padding: 0 8px; gap: 4px; }
  .event-shortcuts .icon { display: none; }
  .event-duration { display: none; }
  .event-detail { padding-left: var(--openbelt-space-md); }
}

.verdict .line b { font-weight: 600; }
.verdict .why b { font-weight: 600; }
.verdict.answer { gap: var(--openbelt-space-sm); padding: 0; border: 0; border-radius: 0; }
.verdict.answer > * { margin-left: 0; }
.answer .reason { font-weight: 550; }
.answer .fixrow { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs) var(--openbelt-space-md); }
.answer .fixrow > details[open] { flex-basis: 100%; }
.answer .grants { margin: 0; border: 0; gap: var(--openbelt-space-xs); }
.answer .grant { align-items: center; gap: var(--openbelt-space-sm); padding: 0; border: 0; flex-wrap: wrap; }
.answer .grant .small { color: var(--openbelt-color-muted); }
#who tr:not(.add) td:last-child { width: 200px; }
#who .subj { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
#who .subj > span:last-child { display: grid; gap: 1px; }
#who .subj b { font: var(--openbelt-type-body-md); font-weight: 550; }
#who .subj-icon { flex: none; width: 28px; height: 28px; display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); }
#who .subj-icon .icon { width: 14px; height: 14px; }
#who tr:not(.add) td { padding-block: var(--openbelt-space-xs); }
.offpanel { padding: var(--openbelt-space-lg); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); gap: var(--openbelt-space-sm); }
.offpanel h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.offpanel h2 .icon { width: 18px; height: 18px; color: var(--openbelt-color-muted); }
.offpanel .askform { max-width: 520px; }
#mine[open] > section + section { margin-top: var(--openbelt-space-lg); }
@media (max-width: 820px) {
  #who tr:not(.add) { grid-template-columns: minmax(0, 1fr) 192px; align-items: center; }
  #who tr:not(.add) > td { min-width: 0; }
  #who tr:not(.add) > td:last-child { width: auto; padding-left: 0; }
  #who td form, #who td .select { min-width: 0; }
}
#who .select, #who .select .input { width: 100%; }
#who td form { display: flex; gap: var(--openbelt-space-xs); }
#who tr.add .add-who { flex-wrap: wrap; }
#who tr.add .select { width: auto; }
#who tr.add span.select:nth-of-type(1) { flex: 1; min-width: 12rem; }
#who tr.add span.select:nth-of-type(2) { flex: none; width: 200px; }
#who td a { color: inherit; }
@media (max-width: 640px) {
  #who tr:not(.add) { display: grid; padding: var(--openbelt-space-xs) 0; border-bottom: 1px solid var(--openbelt-color-border); }
  #who tr:not(.add) > td { border: 0; width: auto; padding: 2px var(--openbelt-space-sm); }
  #who table, #who tbody { display: block; }
}
.find { max-width: 360px; }
.pair { display: flex; gap: var(--openbelt-space-xs); width: 100%; max-width: 520px; }
.pair .input { flex: 1 1 auto; min-width: 0; }
.pair .btn { flex: none; }
.make { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-sm); align-items: end; }
.make .grow { flex: 1 1 220px; }
.make .input { width: 100%; }
.make .select { width: 148px; }
.ask { padding: var(--openbelt-space-lg); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-md); border-color: var(--openbelt-color-border-strong); }
.ask h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.ask.bare { padding: 0; }
.ask h2.qlabel { display: block; font: var(--openbelt-type-label); letter-spacing: normal; }
.ask header p { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
.ask .list { border: 0; }
.ask .asked-tools { margin: 0; padding: 0; list-style: none; display: grid; gap: 2px; color: var(--openbelt-color-muted); overflow-wrap: anywhere; }
.ask .list > *, .ask .list > :not([hidden]) ~ :not([hidden]), .askform .list > :not([hidden]) ~ :not([hidden]) { padding: var(--openbelt-space-2xs) 0; display: grid; gap: 2px; border: 0; }
main:has(.ppl) { max-width: 1160px; }
.ppl { --ppl-cols: minmax(0, 1.5fr) 96px minmax(0, 1fr) 112px 104px 16px; overflow: hidden; }
.p-seen { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); white-space: nowrap; }
.ppl > .ppl-cols, .ppl > .person { display: grid; grid-template-columns: var(--ppl-cols); align-items: center; gap: var(--openbelt-space-md); }
.ppl > .ppl-cols { padding: 0 var(--openbelt-space-md); height: 36px; background: var(--openbelt-color-surface); font: var(--openbelt-type-body-sm); font-weight: 500; color: var(--openbelt-color-muted); }
.ppl > .person { position: relative; min-height: 52px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); }
.ppl > .person:hover { background: var(--openbelt-color-surface); }
.ppl > .person:active, details.list-of > summary:active, .recipe > summary:active { background: var(--openbelt-color-subtle); }
.ppl > .person > .icon { color: var(--openbelt-color-muted); }
.ppl a.p-open { color: inherit; text-decoration: none; min-width: 0; }
.ppl a.p-open::after { content: ""; position: absolute; inset: 0; }
.ppl a.p-open:focus-visible { outline: none; }
.ppl > .person:has(a.p-open:focus-visible) { outline: 2px solid var(--openbelt-color-primary); outline-offset: -2px; }
.ppl .p-groups a.gl { position: relative; }
.pp-head { display: flex; align-items: center; gap: var(--openbelt-space-md); min-width: 0; }
.pp-head .avatar { --size: 56px; flex: none; font-size: 20px; }
.pp-head > div { min-width: 0; }
.pp-head h1 { overflow-wrap: anywhere; }
.pp-head h1 .you { font: var(--openbelt-type-body-md); color: var(--openbelt-color-muted); }
.pp-head p { overflow-wrap: anywhere; }
#role .setting .mark .icon { width: 14px; height: 14px; }
#role .setting > .lvl { justify-self: end; }
#role .setting > form { display: flex; gap: var(--openbelt-space-xs); }
#role .setting > form .select { flex: 1; min-width: 0; }
.gline { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs); margin-top: 4px; }
.gchip { display: inline-flex; align-items: center; gap: 2px; height: 28px; padding: 0 4px 0 var(--openbelt-space-sm); border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); corner-shape: round; }
.gchip:not(:has(form)) { padding-right: var(--openbelt-space-sm); }
.gchip a.gl { display: inline-flex; align-items: center; gap: 4px; color: var(--openbelt-color-primary); }
.gchip a.gl .icon { width: 12px; height: 12px; color: var(--openbelt-color-muted); }
.gchip form { display: contents; }
.gchip button { display: grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: var(--openbelt-radius-full); corner-shape: round; background: none; color: var(--openbelt-color-muted); cursor: pointer; }
.gchip button:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.gchip button .icon { width: 12px; height: 12px; }
#levels .small.exc { color: var(--openbelt-color-warning); }
@media (max-width: 820px) { :is(#levels, #role).pp-levels .setting { grid-template-columns: minmax(0, 1fr); } }
.row.use { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) auto 112px; }
.row.use code { font: var(--openbelt-type-mono-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row.use > .small { color: var(--openbelt-color-muted); }
.row.use > :last-child { text-align: right; }
@media (max-width: 640px) {
  .pp-head .avatar { --size: 44px; font-size: 16px; }
  .row.use { grid-template-columns: minmax(0, 1fr) auto; row-gap: 2px; }
  .row.use > :nth-child(2) { grid-row: 2; }
  .row.use > :last-child { grid-row: 2; grid-column: 2; }
}
.ppl .who .avatar { --size: 28px; }
.p-role { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.p-role.is-admin { justify-self: start; padding: 2px var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font-weight: 500; }
.p-groups { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-2xs); min-width: 0; }
.p-groups a.gl { display: inline-flex; align-items: center; gap: 2px; height: 22px; padding: 0 var(--openbelt-space-xs); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-full); corner-shape: round; color: var(--openbelt-color-primary); }
.p-groups a.gl .icon { width: 11px; height: 11px; color: var(--openbelt-color-muted); }
.p-none, .p-exc { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.p-exc { color: var(--openbelt-color-warning); }
@media (max-width: 820px) {
  .ppl > .ppl-cols { display: none; }
  .ppl > .person { grid-template-columns: minmax(0, 1fr) auto 16px; row-gap: var(--openbelt-space-2xs); }
  .ppl .who { grid-column: 1; grid-row: 1; }
  .ppl .p-role { grid-column: 2; grid-row: 1; }
  .ppl > .person > .icon { grid-column: 3; grid-row: 1; }
  .ppl .p-groups { grid-column: 1 / -1; grid-row: 2; padding-left: calc(28px + var(--openbelt-space-sm)); }
  .ppl .p-exc { grid-column: 1 / -1; grid-row: 3; padding-left: calc(28px + var(--openbelt-space-sm)); }
  .ppl .p-exc:empty, .ppl .p-groups:has(.p-none), .ppl .p-seen { display: none; }
}
.ask .list b { font-weight: 550; }
.ask .list code { font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); overflow-wrap: anywhere; }
.ask .list span { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.ask .when { color: var(--openbelt-color-muted); }
.appname { white-space: nowrap; }
.head h1.says { display: block; }
.askform h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
.askform .actions { gap: var(--openbelt-space-xs) var(--openbelt-space-sm); }
.askform .actions .small { color: var(--openbelt-color-muted); }
#technical > div { display: grid; gap: var(--openbelt-space-2xs); margin-top: var(--openbelt-space-xs); color: var(--openbelt-color-muted); }
.actions { display: flex; gap: var(--openbelt-space-xs); flex-wrap: wrap; align-items: center; }
.made { width: min(560px, calc(100vw - 2 * var(--openbelt-space-md))); max-height: calc(100vh - 2 * var(--openbelt-space-md)); overflow-y: auto; margin: auto; padding: var(--openbelt-space-lg); color: inherit; border-radius: var(--openbelt-radius-lg); }
.made[open] { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-md); }
.made { background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border-strong); }
.made::backdrop { background: rgb(0 0 0 / 0.6); }
.made .actions { justify-content: flex-end; }
.make-group { display: grid; gap: var(--openbelt-space-md); }
.make-group .input { width: 100%; }
.made h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
.made header p { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
.scroll { position: relative; overflow-x: auto; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); }
table { width: 100%; border-collapse: collapse; font: var(--openbelt-type-body-sm); }
th, td { text-align: left; padding: var(--openbelt-space-xs) var(--openbelt-space-sm); border-bottom: 1px solid var(--openbelt-color-border); vertical-align: middle; white-space: nowrap; }
tbody tr:last-child td { border-bottom: 0; }
th { font: var(--openbelt-type-label); color: var(--openbelt-color-muted); background: var(--openbelt-color-surface); vertical-align: bottom; }
td code { font: var(--openbelt-type-mono-sm); }
td.why { white-space: normal; min-width: 240px; color: var(--openbelt-color-muted); }
.yes { color: var(--openbelt-color-success); }
.held { color: var(--openbelt-color-muted); }
.denied { display: grid; justify-items: center; gap: var(--openbelt-space-xs); max-width: 26rem; margin: clamp(var(--openbelt-space-xl), 14vh, var(--openbelt-space-4xl)) auto 0; padding: var(--openbelt-space-xl) var(--openbelt-space-lg); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); text-align: center; }
.denied-icon { display: grid; place-items: center; width: 44px; height: 44px; margin-bottom: var(--openbelt-space-xs); border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); }
.denied h1 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); text-wrap: balance; }
.denied p { color: var(--openbelt-color-muted); overflow-wrap: anywhere; text-wrap: pretty; }
.denied > .btn { margin-top: var(--openbelt-space-md); }
.denied .trace { margin-top: var(--openbelt-space-md); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.denied .trace summary { width: max-content; margin: 0 auto; cursor: pointer; list-style: none; text-decoration: underline; text-underline-offset: 3px; }
.denied .trace summary::-webkit-details-marker { display: none; }
.denied .trace summary:hover { color: var(--openbelt-color-primary); }
.denied .trace p { margin-top: var(--openbelt-space-2xs); font: var(--openbelt-type-mono-sm); }
@media (max-width: 560px) { .denied { margin-top: var(--openbelt-space-lg); padding: var(--openbelt-space-lg) var(--openbelt-space-md); } .denied > .btn { width: 100%; justify-content: center; } }
.crumb { display: inline-flex; align-items: center; gap: var(--openbelt-space-2xs); width: fit-content; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-decoration: none; }
.crumb:hover { color: var(--openbelt-color-primary); }
.head h1 { display: flex; align-items: center; gap: var(--openbelt-space-sm); flex-wrap: wrap; }
main .who { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
main .who > span:last-child { min-width: 0; display: grid; }
main .who b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main .who small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chips { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-2xs); align-items: center; }
.chip { display: inline-flex; align-items: center; gap: var(--openbelt-space-2xs); height: 24px; padding: 0 var(--openbelt-space-xs); border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); corner-shape: round; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); text-decoration: none; white-space: nowrap; }
a.chip:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.chip .icon { width: 12px; height: 12px; }
.role { margin-left: 6px; font-weight: 400; font-size: 12px; color: var(--openbelt-color-muted); }
header.sect { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-xs) var(--openbelt-space-md); margin-bottom: var(--openbelt-space-sm); }
header.sect h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); display: flex; align-items: baseline; gap: var(--openbelt-space-xs); }
.lvls { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-2xs); }
.lvl { padding: 2px var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); white-space: nowrap; }
.lvl.is-all { color: var(--openbelt-color-warning); background: color-mix(in srgb, var(--openbelt-color-warning) 12%, transparent); }
.lvl.is-read { color: var(--openbelt-color-primary); }
#levels .setting[data-level="none"] b { color: var(--openbelt-color-muted); font-weight: 500; }
#levels details.others { margin-top: var(--openbelt-space-sm); }
#levels .list > .setting { padding-block: var(--openbelt-space-xs); }
:is(#levels, #role) .setting > .conn { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
:is(#levels, #role) .setting > .conn > div { display: grid; gap: 2px; min-width: 0; }
:is(#levels, #role) .setting .mark { width: 24px; height: 24px; }
:is(#levels, #role) .setting { grid-template-columns: minmax(0, 1fr) 240px; }
@media (max-width: 820px) { :is(#levels, #role) .setting { grid-template-columns: minmax(0, 1fr) 132px; } }
#members .member .who .avatar { --size: 28px; }
#members header.sect { align-items: center; }
.add-people .picks { max-height: min(50vh, 420px); overflow-y: auto; }
.add-people .pick { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-md); cursor: pointer; }
.add-people .pick[hidden] { display: none; }
.add-people .pick:hover { background: var(--openbelt-color-surface); }
.add-people .pick input { flex: none; width: 18px; height: 18px; margin: 0; accent-color: var(--openbelt-color-primary); cursor: pointer; }
.add-people .pick .avatar { --size: 28px; }
.add-people .pick.is-in { cursor: default; opacity: 0.6; }
.add-people .pick.is-in:hover { background: none; }
.add-people .picks:empty { display: none; }
.add-people .find { max-width: none; }
.add-people form { display: grid; gap: var(--openbelt-space-sm); }
.add-people textarea { width: 100%; resize: vertical; min-height: 72px; padding-top: 10px; }
.add-people textarea[hidden], .add-people [data-note][hidden] { display: none; }
.add-people .picked { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-2xs); }
.add-people .picked[hidden] { display: none; }
.add-people .picked .chip { height: 28px; padding-right: 4px; }
.add-people .picked .chip button { display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: var(--openbelt-radius-full); background: none; color: var(--openbelt-color-muted); cursor: pointer; }
.add-people .picked .chip button:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.add-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); flex-wrap: wrap; }
.add-foot .actions { margin-left: auto; }
.add-foot [data-paste-open][hidden] { display: none; }
.g-head .gtile.lg { --size: 56px; }
.g-head .gtile.lg .icon { width: 26px; height: 26px; }
.g-head .gtile-btn { align-self: center; }
.g-head h1 { display: flex; align-items: center; gap: var(--openbelt-space-sm); flex-wrap: wrap; }
.g-head p { color: var(--openbelt-color-muted); }
#members .mfind { margin-bottom: var(--openbelt-space-sm); }
#members .mfind .find { max-width: none; }
#members .member.nobody .mark { width: 28px; height: 28px; }
#members .member.nobody .mark .icon { width: 14px; height: 14px; }
.mfoot { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); margin-top: var(--openbelt-space-sm); }
#delete-group .setting { grid-template-columns: minmax(0, 1fr) auto; }
#delete-group details.danger { justify-items: end; }
#delete-group details.danger[open] { grid-column: 1 / -1; justify-items: start; }
#levels details.others > summary { display: flex; align-items: center; gap: var(--openbelt-space-sm); width: auto; padding: var(--openbelt-space-sm) var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-md); text-decoration: none; }
#levels details.others > summary b { flex: 1; font-weight: 550; }
#levels details.others > summary .icon { color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
#levels details.others[open] > summary .icon { transform: rotate(90deg); }
.head-act > #delete { flex: none; }
.head-act > #delete .btn-danger { height: 28px; }
a.gl { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-decoration: none; }
a.gl:hover { color: var(--openbelt-color-primary); text-decoration: underline; text-underline-offset: 3px; }
.fieldhead { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); }
.fieldhead .copy-cmd { height: 24px; padding: 0 var(--openbelt-space-xs); font: var(--openbelt-type-body-sm); }
.row .apps-of { color: var(--openbelt-color-primary); }
.row .acts { flex: none; display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.row .acts form { display: contents; }
dialog.appsd { width: min(560px, calc(100vw - 2 * var(--openbelt-space-md))); max-height: calc(100dvh - 2 * var(--openbelt-space-md)); margin: max(var(--openbelt-space-md), 8dvh) auto auto; padding: 0; overflow: hidden; }
dialog.appsd:has(.pick:not([hidden])) { height: min(720px, calc(100dvh - 2 * var(--openbelt-space-md))); }
dialog.appsd[open] { display: block; }
.appsd form { height: 100%; display: flex; flex-direction: column; }
.appsd header { padding: var(--openbelt-space-lg) var(--openbelt-space-lg) var(--openbelt-space-md); }
.appsd header h2 { display: block; }
.appsd header .who { color: var(--openbelt-color-muted); overflow-wrap: anywhere; }
.appsd header .who:not(:empty)::before { content: " · "; }
.appsd .choices { margin: 0 var(--openbelt-space-lg); }
.appsd .pick { flex: 1; display: grid; grid-template-rows: auto auto minmax(0, 1fr); gap: var(--openbelt-space-sm); min-height: 0; padding: var(--openbelt-space-md) var(--openbelt-space-lg) 0; }
.appsd .pick[hidden] { display: none; }
.appsd .every-note { padding: var(--openbelt-space-md) var(--openbelt-space-lg); color: var(--openbelt-color-muted); }
.appsd .filters { display: flex; gap: var(--openbelt-space-2xs); overflow-x: auto; scrollbar-width: none; }
.appsd .filters button { flex: none; height: 30px; padding: 0 var(--openbelt-space-sm); border: 0; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); cursor: pointer; }
.appsd .filters button:hover { background: var(--openbelt-color-border); }
.appsd .filters button:active { transform: scale(0.97); }
@supports not (corner-shape: squircle) { .appsd .filters button:not(:focus-visible) { border-radius: 0; mask: var(--openbelt-squircle-capsule); } }
.appsd .filters button span { color: var(--openbelt-color-muted); margin-left: 4px; }
.appsd .filters button[aria-pressed="true"] { background: var(--openbelt-color-primary); color: var(--openbelt-color-neutral); }
.appsd .filters button[aria-pressed="true"] span { color: inherit; opacity: 0.7; }
.appsd .found { overflow-y: auto; margin: 0 calc(-1 * var(--openbelt-space-xs)); padding-bottom: var(--openbelt-space-sm); }
.appsd .found label { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); cursor: pointer; }
.appsd .found label:hover { background: var(--openbelt-color-subtle); }
.appsd .found label span { flex: 1; min-width: 0; display: grid; }
.appsd .found label b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.appsd .found label small { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.appsd .found input { appearance: none; flex: none; order: 2; display: grid; place-items: center; width: 18px; height: 18px; margin: 0; border: 1px solid var(--openbelt-color-border-strong); border-radius: 5px; background: transparent; }
.appsd .found input:checked { background: var(--openbelt-color-primary); border-color: var(--openbelt-color-primary); }
.appsd .found input:checked::before { content: ""; width: 9px; height: 5px; margin-top: -2px; border: solid var(--openbelt-color-neutral); border-width: 0 0 2px 2px; transform: rotate(-45deg); }
.appsd .found .more { padding: var(--openbelt-space-xs); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.appsd footer { display: flex; align-items: center; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-lg); border-top: 1px solid var(--openbelt-color-border); }
.appsd footer .count { flex: 1; font-weight: 550; }
.appsd footer .count span { color: var(--openbelt-color-muted); font-weight: 400; }
@media (max-width: 640px) {
  dialog.appsd, dialog.appsd:has(.pick:not([hidden])) { width: 100vw; max-width: 100vw; height: 92dvh; margin: auto 0 0; border-radius: var(--openbelt-radius-md) var(--openbelt-radius-md) 0 0; }
  .appsd header, .appsd .pick, .appsd footer { padding-inline: var(--openbelt-space-md); }
  .appsd .choices { margin-inline: var(--openbelt-space-md); }
}
.nowrap { white-space: nowrap; }
main .btn-ghost:not(.btn-square) { color: var(--openbelt-color-primary); }
.ppl > .person:hover a.p-open b { text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; }
.more-of { display: grid; gap: var(--openbelt-space-md); margin-top: var(--openbelt-space-md); padding-top: var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); }
.more-of h3 { font: var(--openbelt-type-label); }
.more-of > div > p { margin-top: 2px; }
.setting { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: var(--openbelt-space-xs) var(--openbelt-space-md); align-items: center; }
.setting > div:first-child { display: grid; gap: 2px; min-width: 0; }
.setting b { font-weight: 550; }
.setting form { display: flex; gap: var(--openbelt-space-xs); }
.setting .select { flex: 1; min-width: 0; }
a.group { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto 16px; gap: var(--openbelt-space-md); align-items: center; color: inherit; text-decoration: none; }
a.group:hover { background: var(--openbelt-color-surface); }
a.group:first-child { border-radius: var(--openbelt-radius-md) var(--openbelt-radius-md) 0 0; }
a.group:last-child { border-radius: 0 0 var(--openbelt-radius-md) var(--openbelt-radius-md); }
a.group:only-child { border-radius: var(--openbelt-radius-md); }
a.group > div { display: grid; gap: 2px; min-width: 0; }
a.group b { display: flex; align-items: center; gap: var(--openbelt-space-xs); font-weight: 600; }
a.group > .icon { color: var(--openbelt-color-muted); }
.stack { display: flex; gap: 2px; }
.gtile { --size: 36px; width: var(--size); height: var(--size); flex: none; display: grid; place-items: center; border-radius: var(--openbelt-tile-radius); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.gtile .icon { width: 18px; height: 18px; color: inherit; }
.gtile.lg { --size: 44px; border-radius: var(--openbelt-tile-radius); }
.gtile.lg .icon { width: 22px; height: 22px; }
.gtile-btn { flex: none; display: inline-flex; padding: 0; border: 0; background: none; color: inherit; cursor: pointer; border-radius: var(--openbelt-radius-md); anchor-name: --gtile; transition: box-shadow var(--openbelt-duration) var(--openbelt-ease); }
.gtile-btn:hover .gtile { background: var(--openbelt-color-sidebar-selected); }
.gtile-btn:focus-visible, body:has(.gpicker:popover-open) .gtile-btn { box-shadow: 0 0 0 2px var(--openbelt-color-backdrop), 0 0 0 4px var(--openbelt-color-primary); outline: none; }
.gpicker { width: min(344px, calc(100vw - 2 * var(--openbelt-space-md))); padding: var(--openbelt-space-sm); color: var(--openbelt-color-primary); font: var(--openbelt-type-body); letter-spacing: normal; background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); box-shadow: 0 12px 32px rgb(0 0 0 / 0.35); }
.gpicker:popover-open { display: grid; gap: var(--openbelt-space-sm); }
@supports (position-area: bottom) { .gpicker { position-anchor: --gtile; position-area: bottom span-right; position-try-fallbacks: flip-block, flip-inline; inset: auto; margin: var(--openbelt-space-xs) 0; } }
.gpicker .find { max-width: none; }
.ggrid { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 2px; max-height: 220px; overflow-y: auto; }
.gpick { aspect-ratio: 1; display: grid; place-items: center; padding: 0; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-primary); cursor: pointer; }
.gpick[hidden] { display: none; }
.gpick .icon { width: 18px; height: 18px; color: inherit; }
.gpick:hover { background: var(--openbelt-color-subtle); }
.gpick[aria-pressed="true"] { background: var(--openbelt-color-subtle); box-shadow: inset 0 0 0 1.5px var(--openbelt-color-primary); }
.gpicker .gfoot { display: flex; justify-content: flex-end; padding-top: var(--openbelt-space-2xs); border-top: 1px solid var(--openbelt-color-border); }
.name-row { display: flex; align-items: flex-end; gap: var(--openbelt-space-sm); }
.name-row .field { flex: 1; min-width: 0; }
.name-row .gtile { --size: var(--openbelt-control-height); }
.make .gtile { --size: var(--openbelt-control-height); }
.make .gtile-btn { align-self: flex-end; }
.p-groups a.gl .icon.gi { width: 12px; height: 12px; margin-right: 2px; }
.done { display: grid; justify-items: center; align-content: center; gap: var(--openbelt-space-xs); min-height: 60vh; text-align: center; }
.done .ok { width: 40px; height: 40px; margin-bottom: var(--openbelt-space-xs); display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; color: var(--openbelt-color-success); background: color-mix(in srgb, var(--openbelt-color-success) 14%, transparent); }
.done h1 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.done p { color: var(--openbelt-color-muted); }
.done a { margin-top: var(--openbelt-space-sm); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); text-underline-offset: 3px; }
.crew { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
details.others > .list { margin-top: var(--openbelt-space-sm); }
.member { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); }
#members .list > .member { padding-block: var(--openbelt-space-sm); }
.add { display: flex; gap: var(--openbelt-space-xs); flex-wrap: wrap; }
.add .select { flex: 1 1 240px; min-width: 0; }
details.danger { display: grid; gap: var(--openbelt-space-sm); justify-items: start; }
details.danger > summary { list-style: none; }
details.danger > summary::-webkit-details-marker { display: none; }
details.danger:not([open]) .opened, details.danger[open] .closed { display: none; }
details.danger form { display: grid; gap: var(--openbelt-space-sm); justify-items: start; }
.btn-danger { color: var(--openbelt-color-error); }
@media (max-width: 820px) {
  .setting { grid-template-columns: minmax(0, 1fr); }
  a.group { grid-template-columns: auto minmax(0, 1fr) auto 16px; }
  a.group .stack { display: none; }
}
@media (max-width: 820px) {
  main { padding: var(--openbelt-space-lg) var(--openbelt-space-md) var(--openbelt-space-3xl); gap: var(--openbelt-space-xl); }
  .ask, .made { padding: var(--openbelt-space-md); }
  .ask-q, .verdict { padding: var(--openbelt-space-md); }
  .verdict > :not(.line) { margin-left: 0; }
  .sentence { display: grid; gap: var(--openbelt-space-sm); }
  .sentence .w, .sentence .tail { display: none; }
  .qf, .from.qf { display: grid; gap: var(--openbelt-space-2xs); }
  .sentence .qlabel, .from .qlabel { display: block; font: var(--openbelt-type-label); color: var(--openbelt-color-primary); }
  .slot-of, .qslot, .slot-of .input { width: 100%; }
  .qslot { justify-content: space-between; }
  main:has(> #ask) { gap: var(--openbelt-space-lg); }
  .from .seg { display: none; }
  .from .select { display: flex; width: 100%; }
  .grant { flex-wrap: wrap; }
  .agrp > :not(.named) { margin-left: 0; }
  .row { flex-wrap: wrap; }
  .crow .name small { white-space: normal; }
  .crow:has(> .state) { display: grid; grid-template-columns: auto minmax(0, 1fr) 16px; column-gap: var(--openbelt-space-sm); row-gap: 2px; }
  .crow:has(> .state) > .mark { grid-row: 1 / span 2; align-self: start; }
  .crow:has(> .state) > .state { grid-column: 2; grid-row: 2; }
  .crow:has(> .state) > .icon { grid-column: 3; grid-row: 1 / span 2; align-self: center; }
}
`

export const WSL_CSS = `
.wsl.alone { width: 100%; max-width: 1000px; margin: 0 auto; padding: var(--openbelt-space-lg) var(--openbelt-space-xl) var(--openbelt-space-3xl); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
.wsl.alone > main { max-width: 900px; padding-left: 0; padding-right: 0; }
.adm-shell { min-height: 100dvh; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
.adm-bar { position: sticky; top: 0; z-index: 20; background: var(--openbelt-color-neutral); border-bottom: 1px solid var(--openbelt-color-border); padding-top: env(safe-area-inset-top); }
.adm-bar-in { max-width: 1240px; margin: 0 auto; height: 54px; padding: 0 var(--openbelt-space-xl); display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: var(--openbelt-space-xl); align-items: center; }
.adm-back { flex: none; width: auto; justify-self: start; gap: 8px; padding: 0 var(--openbelt-space-sm); font-weight: 550; }
.adm-bar-col2 { max-width: 900px; width: 100%; display: flex; align-items: center; justify-content: flex-end; }
.adm-crumb { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-weight: 500; white-space: nowrap; }
.wsl.adm-wsl { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: var(--openbelt-space-xl); max-width: 1240px; margin: 0 auto; padding: 0 var(--openbelt-space-xl) var(--openbelt-space-3xl); }
.wsl.adm-wsl > main { max-width: 900px; padding: var(--openbelt-space-lg) 0 var(--openbelt-space-3xl); }
.wsnav { position: sticky; top: 54px; align-self: start; display: grid; gap: 2px; padding-top: var(--openbelt-space-lg); }
.wsnav-label { padding: var(--openbelt-space-xs) var(--openbelt-space-sm) 4px; color: var(--openbelt-color-muted); font: 550 11.5px/1.2 var(--openbelt-font-body); }
.wsnav a { display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 var(--openbelt-space-sm); border-radius: var(--openbelt-radius-sm); color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.wsnav a:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.wsnav a:active { transform: translateY(1px); }
.wsnav a[aria-current] { background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-primary); }
.wsnav .icon { width: 16px; height: 16px; flex: none; }
.wsnav .avatar { --size: 20px; flex: none; font-size: 9px; }
.wsnav .count { margin-left: auto; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; }
.wsnav a[aria-current] .count { color: var(--openbelt-color-primary); }
.wsnav-sep { height: 1px; margin: var(--openbelt-space-sm); background: var(--openbelt-color-border); }
.wsnav-btn { display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 var(--openbelt-space-sm); border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-align: left; cursor: pointer; white-space: nowrap; anchor-name: --vas; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.wsnav-btn:hover, .wsnav-btn:has(+ :popover-open) { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.wsnav-btn:active { transform: translateY(1px); }
@media (max-width: 820px) {
  .wsl.alone { gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-md) var(--openbelt-space-2xl); }
  .adm-bar-in { display: flex; justify-content: space-between; gap: 8px; padding: 0 var(--openbelt-space-md); }
  .adm-back { padding: 0 8px 0 4px; margin-left: -4px; }
  .adm-bar-col2 { width: auto; max-width: none; }
  .wsl.adm-wsl { grid-template-columns: minmax(0, 1fr); gap: 0; padding: 0 var(--openbelt-space-md) var(--openbelt-space-2xl); }
  .wsl.adm-wsl > main { padding: var(--openbelt-space-md) 0 var(--openbelt-space-2xl); }
  .wsnav { position: static; display: flex; align-items: center; gap: var(--openbelt-space-2xs); overflow-x: auto; margin: 0 calc(-1 * var(--openbelt-space-md)); padding: var(--openbelt-space-sm) var(--openbelt-space-md); border-bottom: 1px solid var(--openbelt-color-border); scrollbar-width: none; }
  .wsnav-label, .wsnav-sep { display: none; }
  .wsnav a { flex: none; height: var(--openbelt-control-height); border-radius: var(--openbelt-radius-full); }
  .wsnav a .icon, .wsnav a .avatar { display: none; }
  .wsnav .count { margin-left: 0; }
  .wsnav-btn { flex: none; height: var(--openbelt-control-height); border-radius: var(--openbelt-radius-full); background: none; }
  .wsnav-btn .icon { display: none; }
}
.vas-pick { position: fixed; position-anchor: --vas; top: anchor(bottom); left: anchor(left); width: 300px; max-height: min(420px, 70vh); margin: 6px 0 0; padding: var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); box-shadow: 0 12px 32px rgb(0 0 0 / 0.16), 0 0 0 1px var(--openbelt-color-border); overflow: auto; }
.vas-find { position: relative; display: block; margin-bottom: var(--openbelt-space-xs); }
.vas-find .icon { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); width: 16px; height: 16px; color: var(--openbelt-color-muted); }
.vas-find .input { width: 100%; padding-left: 32px; }
.vas-row { display: flex; align-items: center; gap: 10px; width: 100%; height: 48px; padding: 0 var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-primary); font: var(--openbelt-type-label); text-align: left; cursor: pointer; }
.vas-row:hover, .vas-row:focus-visible { background: var(--openbelt-color-subtle); }
.vas-row:active { transform: translateY(1px); }
.vas-row[aria-busy="true"] { opacity: 0.6; }
.vas-who { display: grid; min-width: 0; line-height: 1.25; }
.vas-who b, .vas-who small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vas-who small { color: var(--openbelt-color-muted); font: var(--openbelt-type-small); font-weight: 400; }
.vas-note { padding: var(--openbelt-space-xs); color: var(--openbelt-color-muted); }
.vas-top { position: sticky; top: calc(-1 * var(--openbelt-space-xs)); z-index: 1; margin: calc(-1 * var(--openbelt-space-xs)) calc(-1 * var(--openbelt-space-xs)) 0; padding: var(--openbelt-space-xs) var(--openbelt-space-xs) 0; background: var(--openbelt-color-neutral); }
.vas-top:not(:has(> :not([hidden]))) { display: none; }
.vas-tabs { display: flex; gap: 2px; margin-bottom: var(--openbelt-space-xs); padding: 3px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); }
.vas-tabs button { flex: 1; height: 30px; border: 0; border-radius: 6px; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.vas-tabs button:hover { color: var(--openbelt-color-primary); }
.vas-tabs button:active { transform: translateY(1px); }
.vas-tabs button[aria-selected="true"] { background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); box-shadow: 0 1px 2px rgb(0 0 0 / 0.12); }
.vas-tabs .n { margin-left: 6px; color: var(--openbelt-color-muted); font: var(--openbelt-type-mono-sm); }
.vas-sec { margin: 0; padding: var(--openbelt-space-xs) var(--openbelt-space-xs) 2px; color: var(--openbelt-color-muted); font: var(--openbelt-type-small); }
.vas-row:not(:has(small)) { height: 44px; }
.vas-who > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--openbelt-type-body-md); }
.vas-tile { display: inline-grid; flex: none; place-items: center; width: 28px; height: 28px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.vas-tile .icon { width: 15px; height: 15px; }
@media (max-width: 820px) {
  .vas-pick { inset: 112px 12px auto 12px; width: auto; margin: 0; }
}
/* Capsules this page draws itself: squircle where corner-shape isn't drawn (components.css). */
@supports not (corner-shape: squircle) {
  @media (max-width: 820px) {
    :is(.wsnav a, .wsnav-btn):not(:focus-visible) { border-radius: 0; mask: var(--openbelt-squircle-capsule); }
  }
}
`

export const AGENTS_CSS = `${AGENT_CONNECT_CSS}
.agent-connect .make { display: grid; gap: var(--openbelt-space-lg); }
.agent-connect .make .two { display: grid; grid-template-columns: minmax(0, 1fr) 160px; gap: var(--openbelt-space-md); align-items: start; }
.agent-connect .make .field .input, .agent-connect .make .select { width: 100%; }
.agent-connect .make .select { display: flex; }
.made-tabs { display: grid; gap: var(--openbelt-space-xs); }
.made-tabs .seg { display: flex; }
.made-tabs .seg > button { flex: 1; }
.made-panel { display: grid; gap: var(--openbelt-space-sm); }
#agents .crow { padding: var(--openbelt-space-xs) var(--openbelt-space-xs) var(--openbelt-space-xs) var(--openbelt-space-md); min-height: 52px; }
#agents a.crow { padding-right: var(--openbelt-space-md); }
#agents .crow .agent-mark { --size: 36px; border-radius: var(--openbelt-tile-radius); }
#agents .crow .acts { flex: none; display: flex; align-items: center; gap: 2px; }
#agents .crow .acts form { display: contents; }
#agents div.crow:hover { background: none; }
#agents div.crow:hover .name { text-decoration: none; }
@media (max-width: 560px) {
  .agent-connect .make .two { grid-template-columns: minmax(0, 1fr); }
  .head-act > .actions .long { display: none; }
}
@media (min-width: 561px) { .head-act > .actions .short { display: none; } }
.pp-head > .agent-mark { --size: 56px; }
.facts { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--openbelt-space-xs) var(--openbelt-space-xl); margin: 0; font: var(--openbelt-type-body-sm); }
.facts dt { color: var(--openbelt-color-muted); }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.facts code { font: var(--openbelt-type-mono-sm); }
.change h2 { margin: 0 0 var(--openbelt-space-lg); font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); outline: none; }
.change footer { display: flex; justify-content: flex-end; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-md); }
${DIALS_CSS}`

export const ALONE = `
body { background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
.alone { box-sizing: border-box; max-width: 24rem; min-height: 100dvh; margin: 0 auto; padding: calc(env(safe-area-inset-top) + var(--openbelt-space-xl)) var(--openbelt-space-md) calc(env(safe-area-inset-bottom) + var(--openbelt-space-lg)); display: flex; flex-direction: column; gap: var(--openbelt-space-xs); text-align: center; }
.alone::before { content: ""; flex: 1 0 0; }
.alone h1 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); text-wrap: balance; }
.alone .lead { max-width: 34ch; margin-inline: auto; color: var(--openbelt-color-muted); overflow-wrap: anywhere; text-wrap: balance; }
.alone .small { margin-top: var(--openbelt-space-xs); color: var(--openbelt-color-muted); }
.alone .actions, .alone .choose { display: grid; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-md); }
.alone .actions .btn, .alone .choose .btn, .alone > .btn { width: 100%; height: 40px; justify-content: center; }
.alone > .btn { margin-top: var(--openbelt-space-md); }
.alone .notice { text-align: left; }
.alone .trace { margin-top: var(--openbelt-space-xl); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.alone .trace summary { width: max-content; margin: 0 auto; cursor: pointer; list-style: none; text-decoration: underline; text-underline-offset: 3px; }
.alone .trace summary::-webkit-details-marker { display: none; }
.alone .trace p { overflow-wrap: anywhere; }
.alone .trace p { margin-top: var(--openbelt-space-2xs); }
.alone .pair { display: flex; align-items: center; justify-content: center; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-lg); }
.alone .pair > .mark, .alone .pair > .ntile { flex: none; width: 48px; height: 48px; border-radius: var(--openbelt-tile-radius); }
.alone .ntile { display: grid; place-items: center; font: 600 21px/1 var(--openbelt-font-body); }
.alone .pair-link { display: grid; color: var(--openbelt-color-muted); }
.alone .pair-link .icon { width: 18px; height: 18px; }
.alone .alone-foot { flex: 1 0 auto; display: flex; align-items: flex-end; justify-content: center; padding-top: var(--openbelt-space-xl); }
.alone .brand-logo.foot { --logo-size: 14px; color: var(--openbelt-color-muted); }
`

export const OUTCOME = `
.alone.outcome { gap: var(--openbelt-space-xs); }
.outcome .mark { width: 44px; height: 44px; margin: 0 auto var(--openbelt-space-sm); border-radius: var(--openbelt-radius-full); corner-shape: round; display: grid; place-items: center; color: var(--openbelt-color-success); background: color-mix(in srgb, var(--openbelt-color-success) 16%, transparent); }
.outcome .mark.failed { color: var(--openbelt-color-error); background: color-mix(in srgb, var(--openbelt-color-error) 16%, transparent); }
.outcome .mark.neutral { color: var(--openbelt-color-muted); background: var(--openbelt-color-subtle); }
.outcome .mark svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2.25; stroke-linecap: round; stroke-linejoin: round; }
.outcome .actions { display: flex; justify-content: center; margin-top: var(--openbelt-space-md); }
`

export const CLIENT_HEAD_CSS = `${AGENT_MARK_CSS}
.agent-mark.ob-mark svg { width: 46%; height: 46%; }
.alone .pair { margin-bottom: var(--openbelt-space-md); }
.alone .pair > .agent-mark { --size: 48px; border-radius: var(--openbelt-tile-radius); }
.alone .head-block { display: grid; justify-items: center; gap: 6px; margin-bottom: var(--openbelt-space-xs); }
.alone .client-sub { margin: 0; font: var(--openbelt-type-body-md); color: var(--openbelt-color-muted); overflow-wrap: anywhere; text-wrap: balance; max-width: 100%; }
.alone .choose.quiet { gap: var(--openbelt-space-sm); margin-top: var(--openbelt-space-lg); }
.alone .choose.quiet .btn-ghost { color: var(--openbelt-color-muted); }
`
