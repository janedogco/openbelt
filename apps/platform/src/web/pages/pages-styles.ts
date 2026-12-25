export const PAGES_CSS = `.event-controls { display: grid; gap: var(--openbelt-space-sm); }
.event-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs); }
.find.event-search { flex: 1 1 190px; max-width: 420px; }
.event-count { margin-left: auto; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.event-shortcuts, .event-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
/* A picker sets a value from a list, so it is a field (the kit's .input: its fill and corner) with a chevron, not a button. */
.event-filter > summary { display: inline-flex; align-items: center; gap: 6px; padding: 0 8px 0 10px; font: var(--openbelt-type-label); font-weight: 500; color: var(--openbelt-color-muted); white-space: nowrap; cursor: pointer; list-style: none; }
.event-filter > summary:hover, .event-filter[open] > summary { color: var(--openbelt-color-primary); background: color-mix(in srgb, var(--openbelt-color-primary) 12%, transparent); }
.event-shortcuts .icon { width: 14px; height: 14px; flex: 0 0 14px; }
.event-filter > summary > .icon:last-child { width: 12px; height: 12px; flex-basis: 12px; margin-left: -2px; }
.event-filter { position: relative; }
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
.event-chip { height: 28px; padding: 0 6px 0 10px; gap: 6px; font: var(--openbelt-type-body-sm); max-width: 100%; overflow-wrap: anywhere; background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-primary); }
.event-chip:hover { background: color-mix(in srgb, var(--openbelt-color-primary) 14%, transparent); }
.event-chip .muted { color: var(--openbelt-color-muted); }
.event-chip .icon { width: 12px; height: 12px; color: var(--openbelt-color-muted); }
.event-chips .btn-ghost { height: 28px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.event-values [hidden], .event-chips:empty { display: none; }
.event-feed { --event-cols: minmax(0, 1.3fr) minmax(0, .9fr) minmax(0, .9fr) minmax(0, 1fr) 84px 64px 72px 16px; display: grid; gap: 0; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); overflow: hidden; background: var(--openbelt-color-neutral); }
.event-feed.cols-app { --event-cols: minmax(0, 1.5fr) minmax(0, 1fr) 84px 64px 72px 16px; }
.event-feed.cols-app.with-preview { --event-cols: minmax(0, 2.2fr) minmax(0, .75fr) 84px 64px 72px 16px; }
.event-feed.with-preview .event-action { gap: 8px; }
.event-feed.with-preview .event-action code { flex: none; }
.event-preview { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.event-preview.is-err { color: var(--openbelt-color-warning); }
.event-cols, .event summary { display: grid; grid-template-columns: var(--event-cols); align-items: center; gap: var(--openbelt-space-md); padding: 0 var(--openbelt-space-md); }
.event-cols { height: 36px; background: var(--openbelt-color-surface); border-bottom: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-body-sm); font-weight: 500; color: var(--openbelt-color-muted); }
.event-cols .num, .event .num { text-align: right; justify-self: end; }
.event-list { list-style: none; padding: 0; margin: 0; }
.event + .event { border-top: 1px solid var(--openbelt-color-border); }
.event summary { min-height: 44px; padding-top: 6px; padding-bottom: 6px; cursor: pointer; list-style: none; font: var(--openbelt-type-body-md); }
.event summary::-webkit-details-marker { display: none; }
.event summary:active { background: var(--openbelt-color-subtle); }
.event summary:hover, .event details[open] > summary { background: var(--openbelt-color-surface); }
.event summary:focus-visible { outline: var(--openbelt-focus-ring); outline-offset: -2px; }
.event-action, .event-person, .event-client { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; }
.event-action > .brand-mark { width: 14px; height: 14px; flex: 0 0 15px; color: var(--openbelt-color-muted); }
.event-action > .fn-mark { width: 15px; height: 15px; flex: 0 0 15px; display: inline-grid; place-items: center; color: var(--openbelt-color-muted); }
.event-action > .fn-mark .icon { width: 14px; height: 14px; }
.event-action > .mark { width: 18px; height: 18px; flex: 0 0 18px; margin: 0 -1.5px; display: inline-grid; place-items: center; border-radius: 5px; font-size: 10px; font-weight: 600; }
.event-action code { font: var(--openbelt-type-mono-sm); font-weight: 500; color: var(--openbelt-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.event-env { flex: none; font: var(--openbelt-type-mono-sm); font-size: 11px; line-height: 16px; padding: 0 5px; border-radius: 4px; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); }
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
.event-detail dd a { color: inherit; text-decoration: none; }
.event-detail dd a:hover { text-decoration: underline; }
.event-detail .event-app-links { display: inline-flex; align-items: center; gap: 6px; }
.event-detail .event-open-app { display: inline-flex; align-items: center; color: var(--openbelt-color-muted); }
.event-detail .event-open-app:hover { color: var(--openbelt-color-primary); }
.event-detail .event-open-app .icon { width: 12px; height: 12px; }
.event-detail dd code { font: var(--openbelt-type-mono-sm); }
.event-detail pre { margin: 0; max-height: 320px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: var(--openbelt-type-mono-sm); padding: var(--openbelt-space-sm); background: var(--openbelt-color-neutral); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-sm); }
.event-detail .is-error pre { color: var(--openbelt-color-error); }
.event-run-more { display: grid; gap: var(--openbelt-space-md); }
.event-run-more > p { margin: 0; }
.event-run-meta { display: flex; flex-wrap: wrap; gap: 6px var(--openbelt-space-md); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.event-run-meta code { font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-primary); }
.event-run-logs, .event-run-related { list-style: none; margin: 0; padding: 0; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-neutral); overflow: hidden; }
.event-run-logs li { display: grid; grid-template-columns: auto auto minmax(0, 1fr); gap: var(--openbelt-space-xs); align-items: baseline; padding: 6px var(--openbelt-space-sm); font: var(--openbelt-type-mono-sm); }
.event-run-logs li + li, .event-run-related li + li { border-top: 1px solid var(--openbelt-color-border); }
.event-run-logs .log-at { color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.event-run-logs .log-lvl { text-transform: uppercase; font-size: 10px; font-weight: 600; color: var(--openbelt-color-muted); }
.event-run-logs .log-lvl.is-warn { color: var(--openbelt-color-warning); }
.event-run-logs .log-lvl.is-error { color: var(--openbelt-color-error); }
.event-run-logs .log-msg { overflow-wrap: anywhere; color: var(--openbelt-color-primary); }
.event-run-related a { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; gap: var(--openbelt-space-sm); align-items: center; padding: 7px var(--openbelt-space-sm); text-decoration: none; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-primary); }
.event-run-related a:hover { background: var(--openbelt-color-subtle); }
.event-run-related code { font: var(--openbelt-type-mono-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.event-run-related .rel-trigger, .event-run-related .rel-ms { color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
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
.event-chart[data-split="outcome"] [data-tone="1"] { --tone-c: var(--openbelt-color-success); }
.event-chart[data-split="outcome"] [data-tone="2"] { --tone-c: var(--openbelt-color-warning); }
.event-chart[data-split="outcome"] [data-tone="3"] { --tone-c: var(--openbelt-color-error); }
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
  .event-feed:has(.event-client) { --event-cols: minmax(0, 1.4fr) minmax(0, .9fr) minmax(0, 1.1fr) 88px 60px 64px 16px; }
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
  .event-app, .event-person, .event-duration, .event-preview { display: none; }
  .event-sub { display: flex; grid-column: 1 / -1; grid-row: 2; padding-left: 23px; min-width: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
  .event-sub span { flex: none; max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .event-sub span + span::before { content: "\\00a0·\\00a0"; }
  .event-detail { padding-left: var(--openbelt-space-md); }
  .event-detail dl { grid-template-columns: 1fr 1fr; }
  .event .state.is-success { font-size: 0; gap: 0; }
  .event-shortcuts { gap: 4px; }
  .event-filter > summary { padding: 0 8px; gap: 4px; }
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
.ppl > .person:has(a.p-open:focus-visible) { outline: var(--openbelt-focus-ring); outline-offset: -2px; }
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
/* align-content: start, because iPhone Safari (26.6) makes a grid dialog as tall as its max-height and stretches its rows to fill it. */
.made[open] { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: var(--openbelt-space-md); }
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
:where(:root:not([data-focus="pointer"])) .gtile-btn:focus-visible, body:has(.gpicker:popover-open) .gtile-btn { box-shadow: 0 0 0 2px var(--openbelt-color-backdrop), 0 0 0 4px var(--openbelt-color-primary); outline: none; }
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
  .cbar { border-bottom: 0; gap: var(--openbelt-space-sm); }
  .cbar > .tabs { width: 100%; box-shadow: inset 0 -1px 0 var(--openbelt-color-border); }
  .cbar > .find { width: 100%; max-width: none; margin-bottom: 0; }
  .ct-head { display: none; }
  .crow.ct-row.ct-ws { grid-template-columns: 28px minmax(0, 1fr) auto 16px; column-gap: var(--openbelt-space-sm); padding: 10px var(--openbelt-space-md); }
  .crow.ct-row .name small { white-space: nowrap; }
  .ct-acct, .ct-tools, .ct-access { display: none; }
  .crow.ct-issue { grid-template-columns: 28px minmax(0, 1fr) auto; column-gap: var(--openbelt-space-sm); row-gap: 6px; padding: 12px var(--openbelt-space-md); }
  .crow.ct-issue > .mark { grid-row: 1 / span 2; align-self: start; margin-top: 2px; }
  .crow.ct-issue > .ct-stat { grid-column: 2 / -1; grid-row: 2; }
  .crow.ct-issue > .ct-act { grid-column: 3; grid-row: 1; }
}
`
