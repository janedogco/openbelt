import { MARK_CSS } from "../ui/marks.ts"

export const CONNECTIONS_CSS = `[hidden] { display: none !important; }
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
#connections:has(> .tabs), #connections:has(> .cbar) { gap: var(--openbelt-space-md); }
section.empty, #connections.empty { gap: var(--openbelt-space-2xs); }
.cbar { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); border-bottom: 1px solid var(--openbelt-color-border); flex-wrap: wrap; }
.cbar > .tabs { box-shadow: none; margin-bottom: -1px; }
.cbar > .find { width: 260px; max-width: 100%; margin-bottom: 8px; }
.cbar > .find .input { height: 32px; }
.c-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.c-card { position: relative; display: flex; flex-direction: column; justify-content: space-between; gap: 10px; padding: 13px 15px; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); color: inherit; min-width: 0; transition: background-color var(--openbelt-duration) var(--openbelt-ease), border-color var(--openbelt-duration) var(--openbelt-ease); }
.c-card[hidden] { display: none; }
.c-card:hover { background: var(--openbelt-color-surface); border-color: var(--openbelt-color-border-strong); }
.c-card:has(.c-card-link:focus-visible) { outline: 2px solid var(--openbelt-color-primary); outline-offset: 2px; }
.c-card-top { display: flex; align-items: flex-start; gap: 11px; min-width: 0; }
.c-card-top > .mark { width: 28px; height: 28px; margin-top: 1px; }
.c-card-txt { flex: 1; min-width: 0; display: grid; gap: 2px; }
.c-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.c-card-link { color: var(--openbelt-color-primary); text-decoration: none; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.c-card-link b { font: 600 14.5px/1.25 var(--openbelt-font-body); }
.c-card-link::after { content: ""; position: absolute; inset: 0; border-radius: inherit; z-index: 1; }
.c-card-link:focus-visible { outline: none; }
.c-card-head .state.is-error, .c-card-head .state.is-warning { color: var(--tone); }
.c-card-txt p { margin: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.c-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 26px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.c-card-meta { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.c-card-tools { flex: none; font-variant-numeric: tabular-nums; white-space: nowrap; }
.c-card-act { position: relative; z-index: 2; height: 26px; padding: 0 10px; font-size: 12px; flex: none; }
.ai-inherit { display: grid; gap: 14px; }
.ai-scope-card { border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); padding: 16px 18px; background: var(--openbelt-color-neutral); display: grid; gap: 12px; }
.ai-scope-card.is-muted { background: var(--openbelt-color-surface); }
.ai-scope-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.ai-scope-left { display: flex; align-items: center; gap: 11px; min-width: 0; flex: 1 1 220px; }
.ai-scope-left > div { min-width: 0; display: grid; gap: 1px; }
.ai-scope-left b { font: 600 14.5px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-scope-left small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-scope-acts { display: flex; align-items: center; gap: 10px; flex: none; }
.ai-scope-btn { height: 30px; padding: 0 12px; font-size: 13px; flex: none; }
.ai-scope-foot { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); padding-top: 10px; border-top: 1px solid var(--openbelt-color-border); }
.ai-chip-neutral { background: var(--openbelt-color-surface); color: var(--openbelt-color-primary); box-shadow: inset 0 0 0 1px var(--openbelt-color-border); }
.ai-chip-neutral .icon { width: 16px; height: 16px; }
@media (max-width: 820px) { .c-cards { grid-template-columns: minmax(0, 1fr); } .ai-scope-left small { white-space: normal; } }
@media (max-width: 560px) { .ai-scope-head { flex-direction: column; align-items: stretch; } .ai-scope-left { flex: none; } .ai-scope-acts { justify-content: space-between; } .ai-scope-acts:not(:has(.state)) { justify-content: flex-end; } }
.ct-groups { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
.ct-group { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-xs); }
.ct-group-head { display: flex; align-items: baseline; gap: var(--openbelt-space-xs); }
.ct-group-head h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); font-size: 15px; }
.ct-warn-n { color: var(--openbelt-color-error); font-weight: 600; }
.ct-table { overflow: hidden; }
.ct-head, .crow.ct-row { display: grid; align-items: center; column-gap: 14px; padding-left: var(--openbelt-space-md); padding-right: var(--openbelt-space-md); }
.ct-ws { grid-template-columns: 28px minmax(180px, 2.2fr) minmax(95px, 0.85fr) minmax(150px, 1.25fr) minmax(155px, 1.15fr) 16px; }
.ct-head { height: 36px; background: var(--openbelt-color-surface); font: 550 11.5px/1 var(--openbelt-font-body); color: var(--openbelt-color-muted); }
.ct-head > span:first-child { grid-column: 1 / span 2; }
.crow.ct-row { min-height: 54px; padding-block: 8px; }
.crow.ct-row:hover .name { text-decoration: none; }
.crow.ct-row:hover .name b { text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; }
.ct-cell { min-width: 0; }
.ct-acct, .ct-tools { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ct-access { display: grid; gap: 1px; }
.ct-access b { font: var(--openbelt-type-body-sm); font-weight: 550; color: var(--openbelt-color-primary); white-space: nowrap; }
.ct-access b.is-muted { font-weight: 400; color: var(--openbelt-color-muted); }
.ct-access small { font: 400 11.5px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-stat { display: flex; align-items: center; }
.ct-stat .state.is-error, .ct-stat .state.is-warning { color: var(--tone); }
.ct-adopt { display: inline-flex; align-items: center; gap: 8px; }
.ct-bar { width: 56px; height: 5px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); overflow: hidden; flex: none; }
.ct-bar i { display: block; height: 100%; border-radius: inherit; background: var(--openbelt-color-success); }
.ct-adopt-txt { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ct-issue-list { border-color: color-mix(in srgb, var(--openbelt-color-error) 28%, var(--openbelt-color-border)); overflow: hidden; }
.crow.ct-issue { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto auto; align-items: center; column-gap: 14px; row-gap: 2px; min-height: 56px; padding: 10px var(--openbelt-space-md); background: color-mix(in srgb, var(--openbelt-color-error) 3%, var(--openbelt-color-neutral)); }
.crow.ct-issue:hover { background: color-mix(in srgb, var(--openbelt-color-error) 5%, var(--openbelt-color-neutral)); }
.crow.ct-issue:hover .name { text-decoration: none; }
.crow.ct-issue .name a { color: inherit; text-decoration: none; width: fit-content; max-width: 100%; }
.crow.ct-issue .name a:hover { text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; }
.ct-act { height: 30px; padding: 0 12px; font-size: 13px; white-space: nowrap; }
.ct-ws-mmeta { display: none; }
.ob-tabs-scroll { overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
.ob-tabs-scroll::-webkit-scrollbar { display: none; }
.ob-tabs-scroll a { white-space: nowrap; flex: none; }
.tabs .tab-dot { width: 6px; height: 6px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-warning); flex: none; }
.tabs .tab-dot.is-ok { background: var(--openbelt-color-success); }
@media (max-width: 820px) {
  .ob-tabs-scroll { margin: 0 -16px; padding: 0 12px; }
  .ob-tabs-scroll a { padding: 0 10px; font-size: 13.5px; height: 38px; }
  .ct-head { display: none; }
  .crow.ct-row.ct-ws { grid-template-columns: 28px minmax(0, 1fr) auto 16px; column-gap: 10px; row-gap: 6px; padding: 12px 14px; }
  .crow.ct-row.ct-ws > .mark { grid-column: 1; grid-row: 1; align-self: start; margin-top: 1px; }
  .crow.ct-row.ct-ws > .name { grid-column: 2; grid-row: 1; }
  .crow.ct-row.ct-ws > .ct-acct, .crow.ct-row.ct-ws > .ct-access { display: none; }
  .crow.ct-row.ct-ws > .ct-stat { grid-column: 3; grid-row: 1; justify-content: flex-end; }
  .crow.ct-row.ct-ws > .icon:last-of-type { grid-column: 4; grid-row: 1; }
  .crow.ct-row.ct-ws .ct-bar { display: none; }
  .crow.ct-row.ct-ws .ct-ws-mmeta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; grid-column: 2 / -1; grid-row: 2; font: var(--openbelt-type-body-sm); font-size: 12px; color: var(--openbelt-color-muted); }
  .ct-ws-mmeta .sep { opacity: 0.45; }
  .ct-ws-mmeta .mbar { display: inline-block; width: 44px; height: 4px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); overflow: hidden; vertical-align: middle; }
  .ct-ws-mmeta .mbar i { display: block; height: 100%; background: var(--openbelt-color-success); border-radius: inherit; }
  .crow.ct-issue { grid-template-columns: 28px minmax(0, 1fr); column-gap: 10px; row-gap: 8px; padding: 12px 14px; }
  .crow.ct-issue > .mark { grid-column: 1; grid-row: 1; align-self: start; margin-top: 2px; }
  .crow.ct-issue > .name { grid-column: 2; grid-row: 1; }
  .crow.ct-issue > .name small { white-space: normal; }
  .crow.ct-issue > .ct-stat { grid-column: 2; grid-row: 2; }
  .crow.ct-issue > .ct-act { grid-column: 2; grid-row: 3; justify-self: start; }
}
.crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-2xs); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.crumbs a { color: var(--openbelt-color-muted); text-decoration: none; }
.crumbs a:hover { color: var(--openbelt-color-primary); text-decoration: underline; text-underline-offset: 3px; }
.crumbs .icon { width: 14px; height: 14px; color: var(--openbelt-color-border-strong); }
.crumbs [aria-current] { color: var(--openbelt-color-primary); font-weight: 550; }
.lvpick { display: inline-flex; gap: 2px; width: fit-content; padding: 2px; border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); }
.lvpick .btn { height: calc(var(--openbelt-control-height) - 6px); padding: 0 var(--openbelt-space-sm); color: var(--openbelt-color-muted); }
.lvpick .btn[aria-pressed="true"] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font-weight: 550; }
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
.connection-head, .tools-head h1 { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
.connection-head > .mark, .tools-head h1 > .mark { width: 40px; height: 40px; flex: none; }
.tools-head > p { margin-top: var(--openbelt-space-xs); }
.tools-head > p b, .act-lockup p b { color: var(--openbelt-color-primary); font-weight: 550; }
.act-lockup { display: flex; align-items: center; gap: var(--openbelt-space-md); min-width: 0; }
.act-lockup > .agent-mark { --size: 44px; flex: none; }
.act-lockup > div { min-width: 0; }
@media (max-width: 700px) { .act-lockup > .agent-mark { --size: 36px; } }
.agent-list { display: grid; gap: var(--openbelt-space-xl); }
.agent-list > .tbar { margin-bottom: calc(var(--openbelt-space-lg) - var(--openbelt-space-xl)); }
.tool-group { display: grid; gap: var(--openbelt-space-xs); }
#tools .acc-grp { padding: 0; overflow: hidden; gap: 0; }
#tools .acc-grp > .acc-head { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); padding: var(--openbelt-space-xs) var(--openbelt-space-md); background: var(--openbelt-color-subtle); min-height: 46px; }
#tools .acc-head > form, #tools .acc-body > .trow > form { display: flex; align-items: center; }
#tools .acc-trigger { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 6px 0; border: 0; background: none; cursor: pointer; text-align: left; color: var(--openbelt-color-primary); }
#tools .acc-trigger .icon { width: 15px; height: 15px; color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); flex: none; }
#tools .acc-grp[data-open="false"] .acc-trigger .icon { transform: rotate(-90deg); }
#tools .acc-trigger b { font: var(--openbelt-type-label); color: var(--openbelt-color-primary); }
#tools .acc-grp > .acc-body { padding: 0; border-top: 1px solid var(--openbelt-color-border); display: grid; }
#tools .acc-grp[data-open="false"] > .acc-body { display: none; }
#tools .acc-body > .trow { display: flex; align-items: center; gap: var(--openbelt-space-md); padding: var(--openbelt-space-xs) var(--openbelt-space-md); min-height: 48px; }
#tools .acc-body > .trow:not([hidden]) ~ .trow:not([hidden]) { border-top: 1px solid var(--openbelt-color-border); }
#tools .acc-body > .trow[hidden] { display: none; }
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
.rv-bar { position: fixed; z-index: 8; left: calc(50% + var(--toast-offset, 0px)); bottom: var(--openbelt-space-lg); transform: translate(-50%, 12px); opacity: 0; pointer-events: none; display: flex; align-items: center; gap: 6px; padding: 6px; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-surface); box-shadow: 0 0 0 1px var(--openbelt-color-border), 0 12px 32px rgb(0 0 0 / 0.18); white-space: nowrap; transition: opacity var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.rv-bar.on { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }
.rv-bar .btn { height: 32px; }
.rv-bar .btn-square { width: 32px; }
@media (max-width: 820px) {
  .rv-bar { left: var(--openbelt-space-sm); right: var(--openbelt-space-sm); bottom: calc(var(--openbelt-space-sm) + env(safe-area-inset-bottom)); transform: translateY(12px); justify-content: space-between; }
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
.ws-key-field { display: grid; gap: 6px; max-width: 520px; }
.ws-key-field .input { width: 100%; }
.key-label-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; width: 100%; }
.key-label-row label { font: var(--openbelt-type-label); color: var(--openbelt-color-primary); }
.opt { font-weight: 400; color: var(--openbelt-color-muted); margin-left: 4px; }
.key-help, .inline-link { display: inline-flex; align-items: center; gap: 3px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); text-decoration: none; }
.key-help:hover, .inline-link:hover { color: var(--openbelt-color-primary); text-decoration: underline; text-underline-offset: 3px; }
.key-help .icon, .inline-link .icon { width: 12px; height: 12px; }
#signins .token-card-row { flex-wrap: wrap; align-items: center; }
.token-inline-form { display: flex; align-items: center; gap: var(--openbelt-space-xs); flex: 1 1 260px; max-width: 360px; }
.token-inline-form .input { flex: 1 1 auto; min-width: 0; }
.token-inline-form .btn { flex: none; }
.row-acts { display: flex; align-items: center; gap: var(--openbelt-space-xs); flex: none; }
.row-acts form { margin: 0; }
#ws-token-replace { width: min(460px, calc(100vw - 32px)); }
#ws-token-replace .clientform { margin-top: var(--openbelt-space-md); }
#ws-token-replace .actions { justify-content: flex-end; }
#ws-token-replace .input { width: 100%; }
@media (max-width: 560px) {
  #signins .row > form.token-inline-form { width: 100%; max-width: none; }
  #signins .row > form.token-inline-form .btn { width: auto; }
  .row-acts { width: 100%; justify-content: flex-start; }
  #signins .row-acts .btn { width: auto; }
}
.wsnav-m-act .actions { display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.imp-page { display: grid; gap: var(--openbelt-space-xl); align-content: start; }
.imp-pane { display: grid; gap: var(--openbelt-space-md); align-content: start; }
.imp-setup { gap: var(--openbelt-space-xs); }
.imp-setup-ico { width: 48px; height: 48px; margin-bottom: var(--openbelt-space-2xs); display: grid; place-items: center; border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.imp-acts, .imp-empty-acts { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; }
.imp-setup .imp-acts { margin-top: var(--openbelt-space-sm); }
.imp-btn-sm { height: 30px; padding: 0 11px; font-size: 13px; }
.imp-banner { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 14px 16px; border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); }
.imp-banner-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
.imp-banner-left b { display: block; font-weight: 550; }
.imp-banner-act { display: flex; align-items: center; gap: 6px; flex: none; }
.imp-mark-stack { display: flex; align-items: center; gap: 5px; flex: none; }
.imp-mark-stack .mark { width: 26px; height: 26px; font-size: 11px; }
.imp-item { display: grid; gap: 10px; }
.imp-row { display: flex; align-items: center; gap: 12px; }
.imp-row .mark { width: 28px; height: 28px; flex: none; }
.imp-txt { flex: 1; min-width: 0; display: grid; gap: 1px; }
.imp-txt b { font-weight: 550; }
.imp-txt small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.imp-act { flex: none; display: flex; align-items: center; gap: 8px; }
.imp-act .btn { height: 30px; padding: 0 12px; font-size: 13px; }
.imp-key { display: flex; gap: 8px; padding-left: 40px; }
.imp-key[hidden] { display: none; }
.imp-key .input { flex: 1; min-width: 0; height: 34px; font-family: var(--openbelt-font-mono); font-size: 13px; }
.imp-key .btn { height: 34px; }
.imp-item > .imp-err { padding-left: 40px; }
.imp-err { color: var(--openbelt-color-error); margin: 0; }
.imp-note { margin: 0; color: var(--openbelt-color-muted); }
.imp-foot { display: flex; justify-content: flex-end; }
@media (max-width: 600px) {
  .imp-banner { flex-direction: column; align-items: stretch; }
  .imp-banner-act { justify-content: flex-end; }
  .imp-key, .imp-item > .imp-err { padding-left: 0; }
  .imp-foot .btn { flex: 1; justify-content: center; }
}
`
