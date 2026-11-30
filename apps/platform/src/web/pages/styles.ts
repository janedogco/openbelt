import { AGENT_MARK_CSS } from "../ui/agents.ts"
import { DIALS_CSS } from "../ui/dials.ts"
import { AGENT_CONNECT_CSS } from "../home/index.ts"
import { CONNECTIONS_CSS } from "./connections-styles.ts"
import { PAGES_CSS } from "./pages-styles.ts"
import { SYNC_CSS } from "./sync-styles.ts"

export const STYLE = `${SYNC_CSS}
${CONNECTIONS_CSS}
${PAGES_CSS}`

export const WSL_CSS = `
.wsl.alone { width: 100%; max-width: 944px; margin: 0 auto; padding: 28px 32px 64px; display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
.wsl.alone > main { width: 100%; max-width: 880px; margin: 0 auto; padding-left: 0; padding-right: 0; }
.wsl.alone:has(> main > #connections) { max-width: 944px; }
.wsl.alone:has(> main > #connections) > main { max-width: 880px; }
.wsl.adm-wsl { width: 100%; max-width: 1280px; margin: 0 auto; padding: var(--openbelt-space-xl) var(--openbelt-space-xl) var(--openbelt-space-3xl); }
.wsl.adm-wsl > main { max-width: 900px; padding: 0; }
.wsnav { position: sticky; top: 72px; align-self: start; display: grid; gap: 2px; }
.wsnav-label { padding: 2px var(--openbelt-space-xs) var(--openbelt-space-xs); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-weight: 550; }
.wsnav a { display: flex; align-items: center; gap: var(--openbelt-space-xs); height: var(--openbelt-control-height); padding: 0 var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); color: var(--openbelt-color-muted); font: var(--openbelt-type-label); font-weight: 500; text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.wsnav a:hover { background: var(--openbelt-color-surface); color: var(--openbelt-color-primary); }
.wsnav a:active { transform: translateY(1px); }
.wsnav a[aria-current] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font-weight: 550; }
.wsnav .icon { width: 15px; height: 15px; flex: none; opacity: 0.78; }
.wsnav a[aria-current] .icon { opacity: 1; }
.wsnav .avatar { --size: 20px; flex: none; font-size: 9px; }
.wsnav .count { margin-left: auto; display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: color-mix(in srgb, var(--openbelt-color-primary) 9%, transparent); color: var(--openbelt-color-primary); font: 560 11px/1 var(--openbelt-font-body); font-variant-numeric: tabular-nums; }
.wsnav-dot { margin-left: auto; width: 6px; height: 6px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-muted); opacity: 0.55; flex: none; }
.wsnav-dot-warn { margin-left: auto; width: 7px; height: 7px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-warning); flex: none; }
.wsnav-ai-dot { margin-left: auto; width: 7px; height: 7px; }
.wsnav-sep { height: 1px; margin: var(--openbelt-space-xs) var(--openbelt-space-xs); background: var(--openbelt-color-border); }
.wsnav-group-gap { height: var(--openbelt-space-sm); }
.wsnav-btn { display: flex; align-items: center; gap: var(--openbelt-space-xs); height: var(--openbelt-control-height); padding: 0 var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); font-weight: 500; text-align: left; cursor: pointer; white-space: nowrap; anchor-name: --vas; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.wsnav-btn:hover, .wsnav-btn:has(+ :popover-open) { background: var(--openbelt-color-surface); color: var(--openbelt-color-primary); }
.wsnav-btn:active { transform: translateY(1px); }
.wsnav-m { display: none; }
.wsnav-m.has-head { display: block; }
.wsnav-m.has-head .wsnav-m-row { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--openbelt-space-md); }
.wsnav-m.has-head .wsnav-m-row > h1 { font: var(--openbelt-type-h2); letter-spacing: var(--openbelt-tracking-h2); }
.wsnav-m.has-head .wsnav-m-btn { display: none; }
.wsnav-m.has-head .wsnav-m-act { flex: none; display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.wsnav-m.has-head .wsnav-m-act .short { display: none; }
.wsnav-m.has-head + .top { margin-top: calc(var(--openbelt-space-lg) - var(--openbelt-space-xl)); }
@media (max-width: 820px) {
  .wsl.alone { gap: var(--openbelt-space-md); padding: 14px 16px 48px; }
  .wsl.adm-wsl { gap: var(--openbelt-space-sm); padding: 14px 16px 48px; }
  .wsl.adm-wsl > main { padding: 0; gap: var(--openbelt-space-lg); }
  .wsl.adm-wsl:has(.wsnav-m) > .wsnav { display: none; }
  .wsnav-m { display: block; position: relative; margin-bottom: calc(var(--openbelt-space-sm) - var(--openbelt-space-lg)); }
  .wsnav-m.has-head + .top { margin-top: 0; }
  .wsnav-m-row, .wsnav-m.has-head .wsnav-m-row { display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: var(--openbelt-space-xs); min-height: 36px; }
  .wsnav-m.has-head .wsnav-m-row > h1 { display: none; }
  .wsnav-m-btn, .wsnav-m.has-head .wsnav-m-btn { display: inline-flex; align-items: center; gap: 7px; height: 36px; padding: 0 10px 0 11px; border: 0; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font: 600 15px/1 var(--openbelt-font-body); letter-spacing: -0.01em; cursor: pointer; white-space: nowrap; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
  .wsnav-m-btn:hover, .wsnav-m-btn[aria-expanded="true"] { background: var(--openbelt-color-border); }
  .wsnav-m-btn .sec-ic { width: 16px; height: 16px; color: var(--openbelt-color-muted); flex: none; }
  .wsnav-m-btn .chev { width: 14px; height: 14px; color: var(--openbelt-color-muted); margin-left: 1px; flex: none; }
  .wsnav-m-act { flex: none; display: inline-flex; align-items: center; gap: 6px; }
  .wsnav-m-act .btn { height: 36px; padding: 0 12px; font-size: 13px; white-space: nowrap; }
  .wsnav-m.has-head .wsnav-m-act .long { display: none; }
  .wsnav-m.has-head .wsnav-m-act .short { display: inline; }
  .wsnav-m-menu { position: absolute; top: calc(100% + 6px); left: 0; z-index: 60; width: min(260px, calc(100vw - 32px)); max-height: min(460px, 72dvh); overflow: auto; }
  .wsnav-m-menu .sp { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .wsnav-m-menu .is-active { background: var(--openbelt-color-subtle); font-weight: 560; }
  .wsnav-m-menu .count { margin-left: auto; display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: color-mix(in srgb, var(--openbelt-color-primary) 9%, transparent); color: var(--openbelt-color-primary); font: 560 11px/1 var(--openbelt-font-body); font-variant-numeric: tabular-nums; }
  .wsnav-m-menu .wsnav-dot-warn { margin-left: auto; }
  .wsnav-m-lbl { padding: 6px 8px 3px; font: 550 11px/1.2 var(--openbelt-font-body); color: var(--openbelt-color-muted); }
  .wsl.adm-wsl:has(.wsnav-m):not(:has(.crumbs, .back, .crumb, .done, .ask)) > main > .top > .head:not(.head-act):not(:has(p, .actions, .btn)) { display: none; }
  .wsl.adm-wsl:has(.wsnav-m):not(:has(.crumbs, .back, .crumb, .done, .ask)) > main > .top > .head:has(p):not(.head-act) > h1 { display: none; }
  .wsl.adm-wsl:has(.wsnav-m):not(:has(.crumbs, .back, .crumb, .done, .ask)) > main > .top:not(:has(> :not(.head))):not(:has(> .head:has(p))) { display: none; }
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
.vas-tabs { display: flex; margin-bottom: var(--openbelt-space-xs); }
.vas-tabs[hidden] { display: none; }
.vas-tabs .n { margin-left: 6px; color: var(--openbelt-color-muted); font: var(--openbelt-type-mono-sm); }
.vas-sec { margin: 0; padding: var(--openbelt-space-xs) var(--openbelt-space-xs) 2px; color: var(--openbelt-color-muted); font: var(--openbelt-type-small); }
.vas-row:not(:has(small)) { height: 44px; }
.vas-who > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--openbelt-type-body-md); }
.vas-tile { display: inline-grid; flex: none; place-items: center; width: 28px; height: 28px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.vas-tile .icon { width: 15px; height: 15px; }
@media (max-width: 820px) {
  .vas-pick { inset: 112px 12px auto 12px; width: auto; margin: 0; }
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
}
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
