import baseCss from "../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import { AGENT_MARK_CSS } from "../ui/agents.ts"
import { AI_CHIP_CSS, aiChipHtml, aiGenericTileHtml } from "../ui/ai-chips.ts"
import {
  aiProviderName,
  aiProviderNeedsBaseUrl,
  aiProviders,
  formatCreditSummary,
} from "../../lib/ai-shared.ts"
import { renderClient } from "@openbelt/client/inline"
import aiConnectScriptSource from "@openbelt/client/pages-ai-connect.browser.js" with { type: "text" }
import devicesScriptSource from "@openbelt/client/pages-devices.browser.js" with { type: "text" }
import { colorOfName } from "../../lib/colors.ts"
import { DESKTOP_DOWNLOAD_ROUTE, downloadsEnabled } from "../../lib/downloads.ts"
import { connectionsEnabled } from "../../lib/features.ts"
import { type Device, type DeviceInstall, DEVICE_ONLINE_MS } from "../../auth/devices.ts"
import { FAVICON_URL } from "../ui/favicon.ts"
import { FONTS_CSS } from "../ui/fonts.ts"
import {
  avatarEdit,
  headingHtml,
  icon,
  personHref,
  personMenu,
  realName,
  sub,
  type Top,
  viewerAvatar,
  type You,
} from "../home/index.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import type { SettingsAction } from "@openbelt/model"
import { PWA_HEAD } from "../ui/pwa.ts"
import { THEME_SCRIPT } from "../ui/theme.ts"
import { frame } from "./layout.ts"
import {
  agentMarkHtml,
  ago,
  FOOT_LOGO,
  form,
  noticeHtml,
  OB_TILE,
  pairHtml,
  saidHtml,
  toastHtml,
} from "./shared.ts"
import { ALONE, CLIENT_HEAD_CSS, OUTCOME } from "./styles.ts"
import type { AiConnectView, AiSummary, DevicesData, Notice, SettingsTop } from "./types.ts"

const YOU_CSS = `
.you-list .setting { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--openbelt-space-md); min-height: 56px; }
.you-list .v { color: var(--openbelt-color-muted); text-align: right; overflow-wrap: anywhere; }
.you-list .avatar-wrap .avatar { --size: 40px; font-size: 14px; }
.you-list .gline { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; }
.you-list { margin-top: 0; }
.you-list:focus { outline: none; }
.you-list .conn > div { display: grid; gap: 2px; }
.you-list .theme-cards-row { display: block; padding-top: 14px; padding-bottom: 16px; }
.theme-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.theme-card { display: grid; gap: 8px; padding: 8px; border: 1.5px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); font-weight: 500; text-align: left; cursor: pointer; transition: border-color var(--openbelt-duration) var(--openbelt-ease), background-color var(--openbelt-duration) var(--openbelt-ease); }
.theme-card:hover { border-color: var(--openbelt-color-muted); }
.theme-card[aria-pressed="true"] { border-color: var(--openbelt-color-action); background: var(--openbelt-color-neutral); }
.theme-card-preview { position: relative; height: 62px; border-radius: 6px; overflow: hidden; border: 1px solid rgb(128 128 128 / 0.22); display: grid; grid-template-columns: 28% 72%; }
.tc-light { background: #f4f2ee; }
.tc-light .tc-sb { padding: 6px 5px; display: grid; gap: 4px; align-content: start; }
.tc-light .tc-cv { margin: 3px 3px 3px 0; border-radius: 4px; background: #fffefb; padding: 6px; display: grid; gap: 4px; align-content: start; }
.tc-light .tc-bar { height: 5px; border-radius: 3px; background: #dedad2; }
.tc-light .tc-bar.acc { width: 55%; background: #e8590c; }
.tc-light .tc-card { height: 22px; border-radius: 4px; background: #f5f3ef; border: 1px solid #e6e2da; }
.tc-dark { background: #171614; }
.tc-dark .tc-sb { padding: 6px 5px; display: grid; gap: 4px; align-content: start; }
.tc-dark .tc-cv { margin: 3px 3px 3px 0; border-radius: 4px; background: #0c0b0a; padding: 6px; display: grid; gap: 4px; align-content: start; }
.tc-dark .tc-bar { height: 5px; border-radius: 3px; background: #302e2a; }
.tc-dark .tc-bar.acc { width: 55%; background: #ff6b2b; }
.tc-dark .tc-card { height: 22px; border-radius: 4px; background: #181715; border: 1px solid #2b2926; }
.tc-sys { grid-template-columns: 50% 50%; }
.tc-sys-half { display: grid; grid-template-columns: 36% 64%; height: 100%; }
.tc-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.tc-foot .tc-dot { width: 14px; height: 14px; border-radius: 50%; corner-shape: round; border: 1.5px solid var(--openbelt-color-border); display: inline-grid; place-items: center; flex: none; }
.theme-card[aria-pressed="true"] .tc-dot { border-color: var(--openbelt-color-action); background: var(--openbelt-color-action); }
.theme-card[aria-pressed="true"] .tc-dot::after { content: ""; width: 5px; height: 5px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-on-action); }
.theme-cards-row [data-theme-status] { display: block; margin-top: 8px; color: var(--openbelt-color-error); }
.theme-cards-row [data-theme-status]:empty { display: none; }
.you-out { margin: var(--openbelt-space-lg) 0 0; }
@media (max-width: 600px) {
  .theme-cards { gap: 8px; }
  .theme-card { padding: 6px; gap: 6px; }
  .theme-card-preview { height: 40px; }
}
`

const APPEARANCE_CARDS: SafeHtml = html`<div class="setting theme-cards-row">
  <div class="theme-cards" role="group" aria-label="Appearance">
    <button type="button" class="theme-card" data-theme-choice="system" aria-pressed="false">
      <span class="theme-card-preview tc-sys" aria-hidden="true"
        ><span class="tc-sys-half tc-light"
          ><span class="tc-sb"><span class="tc-bar acc"></span><span class="tc-bar"></span></span
          ><span class="tc-cv"
            ><span class="tc-bar"></span><span class="tc-card"></span></span></span
        ><span class="tc-sys-half tc-dark"
          ><span class="tc-sb"><span class="tc-bar acc"></span><span class="tc-bar"></span></span
          ><span class="tc-cv"
            ><span class="tc-bar"></span><span class="tc-card"></span></span></span></span
      ><span class="tc-foot"><span>System</span><span class="tc-dot"></span></span></button
    ><button type="button" class="theme-card" data-theme-choice="light" aria-pressed="false">
      <span class="theme-card-preview tc-light" aria-hidden="true"
        ><span class="tc-sb"
          ><span class="tc-bar acc"></span><span class="tc-bar"></span
          ><span class="tc-bar"></span></span
        ><span class="tc-cv"><span class="tc-bar"></span><span class="tc-card"></span></span></span
      ><span class="tc-foot"><span>Light</span><span class="tc-dot"></span></span></button
    ><button type="button" class="theme-card" data-theme-choice="dark" aria-pressed="false">
      <span class="theme-card-preview tc-dark" aria-hidden="true"
        ><span class="tc-sb"
          ><span class="tc-bar acc"></span><span class="tc-bar"></span
          ><span class="tc-bar"></span></span
        ><span class="tc-cv"><span class="tc-bar"></span><span class="tc-card"></span></span></span
      ><span class="tc-foot"><span>Dark</span><span class="tc-dot"></span></span>
    </button>
  </div>
  <span class="small" data-theme-status></span>
</div>`

/** One row of You: a label (and a line under it), and its value on the right. */
const youLine = (label: string, value: SafeHtml, said = ""): SafeHtml =>
  html`<div class="setting">
    <div class="conn">
      <div><b>${label}</b>${said === "" ? "" : html`<span class="small">${said}</span>`}</div>
    </div>
    ${value}
  </div>`

const AI_CONNECT_CSS = `${AI_CHIP_CSS}
[hidden] { display: none !important; }
.alone.ai-connect { max-width: 26rem; gap: var(--openbelt-space-md); }
.alone.ai-connect.wide { max-width: 34rem; }
.alone.ai-connect .pair { margin-bottom: var(--openbelt-space-xs); }
.alone.ai-connect .pair.pulsing .pair-link .icon { animation: ai-pair-pulse 1.6s ease-in-out infinite; color: var(--openbelt-color-primary); }
@keyframes ai-pair-pulse { 0%, 100% { opacity: 0.45; transform: scale(0.94); } 50% { opacity: 1; transform: scale(1.06); } }
.ai-step { display: grid; gap: var(--openbelt-space-md); min-width: 0; }
.ai-step > * { min-width: 0; }
.ai-head { display: grid; gap: var(--openbelt-space-xs); justify-items: center; }
.ai-step-pill { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); letter-spacing: 0.01em; }
.dir-pick { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--openbelt-space-xs); width: 100%; }
.dir-pick button { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: 12px; min-height: 112px; padding: 14px; border: 0; border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); color: inherit; font: var(--openbelt-type-body-sm); font-weight: 600; text-align: left; cursor: pointer; transition: background var(--openbelt-duration) var(--openbelt-ease), transform 120ms var(--openbelt-ease); }
.dir-pick button:hover { background: var(--openbelt-color-border); }
.dir-pick button:active { transform: scale(0.97); }
.dir-pick button:disabled { opacity: 0.55; cursor: progress; }
.dir-pick button:focus-visible { outline: 2px solid var(--openbelt-color-primary); outline-offset: 2px; }
.dir-pick button > .icon { position: absolute; top: 14px; right: 12px; width: 16px; height: 16px; color: var(--openbelt-color-muted); opacity: 0; transform: translateX(-4px); transition: opacity var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.dir-pick button:hover > .icon, .dir-pick button:focus-visible > .icon { opacity: 1; transform: none; }
.dir-pick-meta { display: grid; gap: 1px; min-width: 0; }
.dir-pick-meta b { font-weight: 600; color: var(--openbelt-color-primary); }
.dir-pick-meta small { font: var(--openbelt-type-body-sm); font-weight: 400; color: var(--openbelt-color-muted); }
@media (max-width: 520px) { .dir-pick { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.ai-back { display: inline-flex; align-items: center; gap: 4px; justify-self: start; padding: 0; border: 0; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); cursor: pointer; }
.ai-back:hover { color: var(--openbelt-color-primary); }
.ai-back .icon { width: 15px; height: 15px; }
.ai-form { display: grid; gap: var(--openbelt-space-sm); text-align: left; }
.ai-form .field { display: grid; gap: 6px; }
.ai-form .field > span { display: flex; align-items: center; justify-content: space-between; gap: 8px; font: var(--openbelt-type-label); color: var(--openbelt-color-primary); }
.ai-form .field > span a { display: inline-flex; align-items: center; gap: 3px; font: var(--openbelt-type-body-sm); font-weight: 400; color: var(--openbelt-color-muted); text-decoration: underline; text-underline-offset: 2px; }
.ai-form .field > span a:hover { color: var(--openbelt-color-primary); }
.ai-form .field > span a .icon { width: 12px; height: 12px; }
.ai-form .input { height: 40px; }
.ai-adv { border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.ai-adv summary { list-style: none; cursor: pointer; padding: 10px 14px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); display: flex; align-items: center; justify-content: space-between; }
.ai-adv summary::-webkit-details-marker { display: none; }
.ai-adv summary .icon { width: 14px; height: 14px; transition: transform 160ms var(--openbelt-ease); }
.ai-adv[open] summary .icon { transform: rotate(180deg); }
.ai-adv-body { padding: 0 14px 14px; display: grid; gap: 10px; border-top: 1px solid var(--openbelt-color-border); padding-top: 12px; }
.ai-guide { min-width: 0; max-width: 100%; border-radius: var(--openbelt-radius-lg); border: 1px solid var(--openbelt-color-border); background: var(--openbelt-color-surface); overflow: hidden; text-align: left; }
.ai-guide-copy { padding: var(--openbelt-space-md) 18px; border-bottom: 1px solid var(--openbelt-color-border); }
.ai-guide-copy p { margin: 0; font: var(--openbelt-type-body-md); color: var(--openbelt-color-primary); line-height: 1.55; text-align: left; text-wrap: pretty; }
.ai-stage { background: var(--openbelt-color-subtle); padding: var(--openbelt-space-md) var(--openbelt-space-md) 14px; display: grid; gap: var(--openbelt-space-sm); }
:root {
  --ai-win-titlebar: #ccc9c0;
  --ai-win-toolbar: #d8d5cd;
  --ai-win-viewport: #e1ded6;
  --ai-win-addr-bg: #ebe9e2;
  --ai-win-border: #bab6ac;
  --ai-win-frame: rgb(255 255 255 / 0.14);
  --ai-win-shadow: 0 8px 24px rgb(0 0 0 / 0.32);
  --ai-win-dots: #9c978b;
  --ai-win-text: #1c1a17;
  --ai-win-muted: #5a564c;
  --ai-win-sel: rgb(37 99 235 / 0.24);
  --ai-win-ring: #3b82f6;
  --ai-win-ring-glow: rgb(59 130 246 / 0.22);
  --ai-win-copied-bg: #1c1a17;
  --ai-win-copied-fg: #f4f2ec;
}
:root[data-theme="light"] {
  --ai-win-titlebar: #161512;
  --ai-win-toolbar: #201f1b;
  --ai-win-viewport: #131210;
  --ai-win-addr-bg: #0e0d0b;
  --ai-win-border: #2f2d28;
  --ai-win-frame: rgb(12 11 10 / 0.22);
  --ai-win-shadow: 0 10px 26px rgb(12 11 10 / 0.18);
  --ai-win-dots: #4b4840;
  --ai-win-text: #f3f1eb;
  --ai-win-muted: #9e998c;
  --ai-win-sel: rgb(59 130 246 / 0.38);
  --ai-win-ring: #60a5fa;
  --ai-win-ring-glow: rgb(96 165 250 / 0.22);
  --ai-win-copied-bg: #f3f1eb;
  --ai-win-copied-fg: #131210;
}
@media (prefers-color-scheme: light) {
  :root[data-theme="system"] {
    --ai-win-titlebar: #161512;
    --ai-win-toolbar: #201f1b;
    --ai-win-viewport: #131210;
    --ai-win-addr-bg: #0e0d0b;
    --ai-win-border: #2f2d28;
    --ai-win-frame: rgb(12 11 10 / 0.22);
    --ai-win-shadow: 0 10px 26px rgb(12 11 10 / 0.18);
    --ai-win-dots: #4b4840;
    --ai-win-text: #f3f1eb;
    --ai-win-muted: #9e998c;
    --ai-win-sel: rgb(59 130 246 / 0.38);
    --ai-win-ring: #60a5fa;
    --ai-win-ring-glow: rgb(96 165 250 / 0.22);
    --ai-win-copied-bg: #f3f1eb;
    --ai-win-copied-fg: #131210;
  }
}
.ai-win { position: relative; min-width: 0; max-width: 100%; border-radius: var(--openbelt-radius-md); border: 1px solid var(--ai-win-frame); background: var(--ai-win-viewport); box-shadow: var(--ai-win-shadow); overflow: hidden; text-align: left; }
.ai-titlebar { display: flex; align-items: flex-end; gap: 10px; padding: 7px 10px 0; background: var(--ai-win-titlebar); border-bottom: 1px solid var(--ai-win-border); }
.ai-lights { display: flex; align-items: center; gap: 5px; padding-bottom: 7px; flex: none; }
.ai-lights i { width: 8px; height: 8px; border-radius: 50%; corner-shape: round; background: var(--ai-win-dots); display: block; flex: none; }
.ai-tab { display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 10px; border-radius: 7px 7px 0 0; background: var(--ai-win-toolbar); border: 1px solid var(--ai-win-border); border-bottom-color: var(--ai-win-toolbar); margin-bottom: -1px; font: 500 11px/1 var(--openbelt-font-body); color: var(--ai-win-muted); max-width: 150px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ai-tab-dot { width: 6px; height: 6px; border-radius: 50%; corner-shape: round; background: var(--ai-win-muted); opacity: 0.65; flex: none; }
.ai-toolbar { display: flex; align-items: center; gap: 7px; padding: 7px 9px; background: var(--ai-win-toolbar); border-bottom: 1px solid var(--ai-win-border); }
.ai-nav { display: flex; align-items: center; gap: 2px; color: var(--ai-win-muted); opacity: 0.65; flex: none; }
.ai-nav .icon { width: 13px; height: 13px; }
.ai-addr { position: relative; flex: 1 1 0; min-width: 0; display: flex; align-items: center; height: 28px; padding: 0 9px; border-radius: var(--openbelt-radius-sm); background: var(--ai-win-addr-bg); border: 1.5px solid var(--ai-win-border); animation: ai-bar-ring 5.6s ease-in-out infinite; }
.ai-url-slot { flex: 1 1 0; min-width: 0; display: flex; align-items: center; }
.ai-url-wrap { position: relative; display: inline-grid; max-width: 100%; min-width: 0; }
.ai-url-str { position: relative; z-index: 1; font: 500 12px/1.45 var(--openbelt-font-mono); color: var(--ai-win-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 0 3px; }
.ai-sel { position: absolute; inset: -2px 0; border-radius: 4px; background: var(--ai-win-sel); transform-origin: left center; transform: scaleX(0); animation: ai-sel-sweep 5.6s cubic-bezier(0.25, 0.1, 0.25, 1) infinite; }
.ai-copied { position: absolute; right: 4px; top: 50%; z-index: 4; padding: 2px 7px; border-radius: var(--openbelt-radius-sm); background: var(--ai-win-copied-bg); color: var(--ai-win-copied-fg); font: 600 10.5px/1.15 var(--openbelt-font-body); box-shadow: 0 2px 6px rgb(0 0 0 / 0.25); opacity: 0; pointer-events: none; animation: ai-copied-pop 5.6s ease-in-out infinite; }
.ai-cursor { position: absolute; z-index: 5; left: 0; top: 0; width: 20px; height: 20px; pointer-events: none; filter: drop-shadow(0 2px 4px rgb(0 0 0 / 0.35)); transform-origin: 3px 2px; animation: ai-mouse 5.6s cubic-bezier(0.32, 0.08, 0.24, 1) infinite; }
.ai-viewport { padding: 22px 16px 24px; display: grid; justify-items: center; gap: 4px; text-align: center; background: var(--ai-win-viewport); }
.ai-viewport-head { display: inline-flex; align-items: center; gap: 7px; color: var(--ai-win-text); opacity: 0.85; font: 500 13px/1.3 var(--openbelt-font-body); }
.ai-viewport-head svg { width: 16px; height: 16px; flex: none; opacity: 0.72; }
.ai-viewport-sub { font: 400 11.5px/1.35 var(--openbelt-font-body); color: var(--ai-win-muted); opacity: 0.85; }
.ai-drop-arrow { justify-self: center; color: var(--openbelt-color-muted); display: grid; place-items: center; height: 14px; animation: ai-arrow-cue 5.6s ease-in-out infinite; }
.ai-drop-arrow .icon { width: 14px; height: 14px; }
@keyframes ai-bar-ring { 0%, 14% { border-color: var(--ai-win-border); box-shadow: none; } 18%, 68% { border-color: var(--ai-win-ring); box-shadow: 0 0 0 2.5px var(--ai-win-ring-glow); } 78%, 100% { border-color: var(--ai-win-border); box-shadow: none; } }
@keyframes ai-sel-sweep { 0%, 20% { transform: scaleX(0); opacity: 1; } 46%, 68% { transform: scaleX(1); opacity: 1; } 78%, 100% { transform: scaleX(1); opacity: 0; } }
@keyframes ai-copied-pop { 0%, 48% { opacity: 0; transform: translateY(-50%) scale(0.92); } 54%, 72% { opacity: 1; transform: translateY(-50%) scale(1); } 82%, 100% { opacity: 0; transform: translateY(-42%) scale(0.95); } }
@keyframes ai-mouse { 0% { left: 68%; top: 56px; opacity: 0; transform: scale(1); } 6% { left: 68%; top: 56px; opacity: 1; transform: scale(1); } 16% { left: 0%; top: 9px; opacity: 1; transform: scale(1); } 20% { left: 0%; top: 9px; opacity: 1; transform: scale(0.88); } 46% { left: 98%; top: 9px; opacity: 1; transform: scale(0.88); } 50% { left: 98%; top: 9px; opacity: 1; transform: scale(1); } 62% { left: 98%; top: 9px; opacity: 1; transform: scale(1); } 78% { left: 48%; top: 90px; opacity: 1; transform: scale(1); } 88% { left: 48%; top: 90px; opacity: 0; transform: scale(0.95); } 100% { left: 68%; top: 56px; opacity: 0; transform: scale(1); } }
@keyframes ai-arrow-cue { 0%, 60% { opacity: 0.25; transform: translateY(-2px); } 72%, 86% { opacity: 1; transform: translateY(3px); color: var(--openbelt-color-primary); } 100% { opacity: 0.25; transform: translateY(-2px); } }
@media (prefers-reduced-motion: reduce) {
  .alone.ai-connect .pair.pulsing .pair-link .icon, .ai-addr, .ai-sel, .ai-copied, .ai-cursor, .ai-drop-arrow { animation: none; }
  .ai-addr { border-color: var(--ai-win-ring); }
  .ai-sel { transform: scaleX(1); opacity: 1; }
  .ai-copied { opacity: 1; transform: translateY(-50%); }
  .ai-cursor { left: 98%; top: 9px; opacity: 1; }
  .ai-drop-arrow { opacity: 0.7; }
}
.ai-paste { display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.ai-paste .input { flex: 1 1 0; min-width: 0; height: 40px; }
.ai-paste .btn { flex: none; height: 40px; padding-inline: var(--openbelt-space-md); }
.ai-reopen { justify-self: center; color: var(--openbelt-color-muted); }
.ai-manage { display: flex; align-items: center; justify-content: center; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-xs); }
.ai-status:empty { display: none; }
@media (max-width: 820px), (pointer: coarse) {
  .ai-paste .input, .ai-paste .btn { height: var(--openbelt-control-height); }
}
@media (max-width: 440px) {
  .ai-guide-copy { padding: 14px var(--openbelt-space-md); }
  .ai-stage { padding: 14px var(--openbelt-space-sm) var(--openbelt-space-sm); gap: 10px; }
  .ai-nav { display: none; }
}
`

const AI_SAD_PAGE: SafeHtml = html`<svg
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.6"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
  <path d="M14 2v6h6" />
  <path d="M9 13h.01M15 13h.01" />
  <path d="M9.5 17.5c1.5-1 3.5-1 5 0" />
</svg>`

const AI_POINTER: SafeHtml = html`<svg viewBox="0 0 24 24" aria-hidden="true">
  <path
    d="M4.5 2.5 19 12.2l-6.4 1.3-3.1 5.9z"
    fill="#111"
    stroke="#fff"
    stroke-width="1.8"
    stroke-linejoin="round"
  />
</svg>`

/**
 * You: your picture (to change), name, email, role, groups, AI provider and appearance in one list, Sign out under it. An admin's groups
 * change on their page in People.
 */
const youList = (
  person: NonNullable<Top["viewer"]>,
  you: You,
  signOut: boolean,
  ai: AiSummary | null,
): SafeHtml => {
  const named = realName(person)

  const groups =
    you.groups.length === 0
      ? html`<span class="v">None</span>`
      : you.groups.map((g) => html`<span class="gchip">${g}</span>`)

  const aiActive = ai?.personal ?? ai?.workspace ?? null

  const aiLabel =
    ai === null
      ? ""
      : ai.personal !== null
        ? `${aiProviderName(ai.personal.provider)}${ai.personal.email !== null ? ` (${ai.personal.email})` : ai.personal.label !== null && ai.personal.label !== "" ? ` (${ai.personal.label})` : ""}`
        : ai.workspace !== null
          ? `Workspace AI (${aiProviderName(ai.workspace.provider)})`
          : ai.apiKeyConfigured
            ? "Server API key"
            : "Not connected"

  const aiRow =
    ai === null
      ? ""
      : youLine(
          "AI",
          html`<span class="gline"
            ><span class="v">${aiLabel}</span
            ><a href="/_ai/connect">${aiActive !== null ? "Manage" : "Connect"}</a></span
          >`,
          "Provider for Studio and AI apps",
        )

  const rows = html`${youLine(
    "Picture",
    avatarEdit(
      viewerAvatar(person),
      person.avatar !== null && person.avatar !== undefined,
      you.formToken,
      "/settings",
    ),
  )}${named === null ? "" : youLine("Name", html`<span class="v">${named}</span>`)}${youLine(
    "Email",
    html`<span class="v">${person.email}</span>`,
  )}${youLine(
    "Role",
    html`<span class="v">${you.role === "admin" ? "Admin" : "Member"}</span>`,
    you.role === "admin" ? "Another admin can change it" : "An admin can change it",
  )}${youLine(
    "Groups",
    html`<span class="gline"
      >${groups}${you.role === "admin" ? html`<a href="${personHref(person.email)}">Change</a>` : ""}</span
    >`,
  )}${aiRow}`

  return html`<section id="you-list" class="you-list" tabindex="-1" aria-label="Profile">
      <div class="list">${rows}</div>
    </section>
    ${
      signOut
        ? html`<form class="you-out" method="post" action="/signout">
            <button class="btn btn-secondary" type="submit">${icon("logOut")}Sign out</button>
          </form>`
        : ""
    }`
}

const DEVICES_CSS = `
.you-list.dv-list { display: grid; gap: var(--openbelt-space-md); margin-top: 0; }
.dv-list .list { margin: 0; }
.dv-list .setting { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: var(--openbelt-space-md); min-height: 56px; }
.dv-list .dv-head { background: var(--openbelt-color-subtle); }
.dv-list .t { display: grid; gap: 2px; min-width: 0; }
.dv-list .t b { font-weight: 550; overflow-wrap: anywhere; }
.dv-list .t .small { color: var(--openbelt-color-muted); display: inline-flex; align-items: center; gap: 6px; }
.dv-ic { display: inline-grid; place-items: center; width: 40px; height: 40px; border-radius: 10px; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
.dv-ic .icon { width: 20px; height: 20px; }
.dv-list .app-tile { --size: 32px; }
.dv-dot { width: 7px; height: 7px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-success); flex: none; }
.dv-dot.off { background: var(--openbelt-color-border-strong); }
.dv-act { display: inline-flex; gap: 8px; align-items: center; justify-content: flex-end; }
.dv-act form { margin: 0; }
.dv-del { color: var(--openbelt-color-muted); }
.dv-del:hover, .dv-del:focus-visible { color: var(--openbelt-color-error); background: color-mix(in srgb, var(--openbelt-color-error) 10%, transparent); }
.dv-foot { margin: var(--openbelt-space-xs) 0 0; }
.dv-pop { margin: 0; inset: auto; width: 300px; max-width: calc(100vw - 32px); max-height: min(420px, 70vh); overflow: auto; padding: 6px; border: 1px solid var(--openbelt-color-border-strong); border-radius: 12px; background: var(--openbelt-color-surface); color: var(--openbelt-color-primary); box-shadow: 0 12px 32px rgb(0 0 0 / 0.28); }
.dv-pop:popover-open { display: grid; gap: 2px; }
.dv-pop .dv-find { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 10px; margin-bottom: 4px; border-radius: 8px; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); }
.dv-pop .dv-find .icon { width: 15px; height: 15px; flex: none; }
.dv-pop .dv-find input { flex: 1; min-width: 0; border: 0; background: none; color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); outline: none; }
.dv-pop form { margin: 0; }
.dv-pop .it { display: flex; width: 100%; align-items: center; gap: 10px; padding: 7px 8px; border: 0; border-radius: 8px; background: none; color: inherit; font: var(--openbelt-type-label); text-align: left; cursor: pointer; }
.dv-pop .it:hover, .dv-pop .it:focus-visible { background: var(--openbelt-color-subtle); outline: none; }
.dv-pop .it:active { transform: translateY(1px); }
.dv-pop .it[aria-busy="true"] { opacity: 0.6; pointer-events: none; }
.dv-pop .it .app-tile { --size: 22px; border-radius: 6px; }
.dv-pop .it .grow { flex: 1; overflow-wrap: anywhere; }
.dv-pop .it .small { color: var(--openbelt-color-muted); font-weight: 400; }
.dv-pop .dv-empty { padding: 7px 8px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
@media (max-width: 600px) {
  .dv-list .setting.dv-head, .dv-list .setting.dv-get { grid-template-columns: auto minmax(0, 1fr); align-items: start; }
  .dv-list .setting.dv-head .dv-act, .dv-list .setting.dv-get .dv-act { grid-column: 1 / -1; justify-content: flex-start; }
  .dv-list .setting.dv-head .dv-act { justify-content: space-between; }
  .dv-list .setting { gap: var(--openbelt-space-sm); }
}
`

const PLATFORMS = new Map([
  ["darwin", "macOS"],
  ["linux", "Linux"],
  ["win32", "Windows"],
])

const macLink = (cls: string) =>
  html`<a class="btn ${cls}" href="${DESKTOP_DOWNLOAD_ROUTE}"
    >${icon("download")}Download for Mac</a
  >`

const devicesList = (data: DevicesData, now = Date.now()): SafeHtml => {
  const apps = new Map(data.apps.map((a) => [a.name, a]))

  const tile = (name: string): SafeHtml => {
    const a = apps.get(name)

    return html`<span
      class="app-tile"
      style="--tile:${a?.color ?? colorOfName(name)}"
      aria-hidden="true"
      >${a?.icon !== null && a?.icon !== undefined ? rawHtml(a.icon) : name.charAt(0)}</span
    >`
  }

  const post = (
    fields: Readonly<Record<string, string>>,
    action: SettingsAction,
    inner: SafeHtml,
  ) => form(action, data.formToken, fields, inner, "")

  const card = (d: Device): SafeHtml => {
    const online = now - new Date(d.seen).getTime() < DEVICE_ONLINE_MS
    const os = PLATFORMS.get(d.platform) ?? d.platform
    const has = new Set(d.installs.map((i) => i.app))
    const pop = `dv-add-${d.id}`
    const addable = data.apps.filter((a) => !has.has(a.name))

    const items = addable.map((a) =>
      post(
        { device: d.id, app: a.name, want: "1" },
        "devices/want",
        html`<button class="it" type="submit" data-name="${a.name.toLowerCase()}">
          ${tile(a.name)}<span class="grow">${a.name}</span><span class="small">Install</span>
        </button>`,
      ),
    )

    const menu = html`<div class="dv-pop" id="${pop}" popover>
      ${
        addable.length > 6
          ? html`<label class="dv-find"
              >${icon("search")}<input
                type="search"
                placeholder="Find an app"
                autocomplete="off"
                aria-label="Find an app"
            /></label>`
          : ""
      }${items.length === 0 ? html`<p class="dv-empty">Every app is on it.</p>` : items}
    </div>`

    const row = (i: DeviceInstall): SafeHtml => {
      const installed = i.state === "installed"
      const said = !i.want ? "Removing…" : installed ? "" : `Approve on ${d.name}`

      const right = !i.want
        ? html``
        : post(
            { device: d.id, app: i.app, want: "0" },
            "devices/want",
            html`<button class="btn ${installed ? "btn-secondary" : "btn-ghost"}" type="submit">
              ${installed ? "Remove" : "Cancel"}
            </button>`,
          )

      return html`<div
        class="setting"
        ${
          !i.want || !installed
            ? html` data-pending="1" data-pending-app="${i.app}"
              data-pending-want="${i.want ? "1" : "0"}"`
            : ""
        }
      >
        ${tile(i.app)}
        <div class="t">
          <b>${i.app}</b>${said === "" ? "" : html`<span class="small">${said}</span>`}
        </div>
        <span class="dv-act">${right}</span>
      </div>`
    }

    return html`<div class="list" data-device="${d.id}">
      <div class="setting dv-head">
        <span class="dv-ic">${icon(d.platform === "darwin" ? "laptop" : "monitor")}</span>
        <div class="t">
          <b>${d.name}</b
          ><span class="small"
            ><span class="dv-dot${online ? "" : " off"}"></span>${os} ·
            ${online ? "Online" : `Last seen ${ago(d.seen, now)}`}</span
          >
        </div>
        <span class="dv-act"
          ><button
            class="btn btn-secondary"
            type="button"
            popovertarget="${pop}"
            aria-haspopup="menu"
          >
            ${icon("plus")}Add app</button
          >${menu}${post(
            { device: d.id },
            "devices/forget",
            html`<button
              class="btn btn-ghost btn-square dv-del"
              type="submit"
              aria-label="Remove ${d.name}"
              title="Remove device"
            >
              ${icon("trash")}
            </button>`,
          )}</span
        >
      </div>
      ${d.installs.map(row)}
    </div>`
  }

  const emptyAction = downloadsEnabled()
    ? html`<span class="dv-act">${macLink("btn-primary")}</span>`
    : ""

  const footAction = downloadsEnabled()
    ? html`<div class="dv-foot">${macLink("btn-secondary")}</div>`
    : ""

  return html`<section
    id="devices"
    class="dv-list you-list"
    aria-label="Devices"
    data-form="${data.formToken}"
  >
    ${
      data.devices.length === 0
        ? html`<div class="list">
            <div class="setting dv-get">
              <span class="dv-ic">${icon("laptop")}</span>
              <div class="t">
                <b>OpenBelt Desktop</b
                ><span class="small">Install apps on your Mac (Apple Silicon)</span>
              </div>
              ${emptyAction}
            </div>
          </div>`
        : html`${data.devices.map(card)}${footAction}`
    }
  </section>`
}

/** Settings › Devices (/settings/devices): a card per computer, with its apps (Remove, or waiting for approval there) and Add app. */
export const devicesSettingsPage = (
  workspace: string,
  top: SettingsTop,
  admin: boolean,
  data: DevicesData,
  notice: Notice | null = null,
) =>
  frame({
    title: `Devices · ${workspace} · OpenBelt`,
    css: `${YOU_CSS}${DEVICES_CSS}`,
    top,
    workspace,
    nav: admin ? "admin" : "member",
    here: "devices",
    body: html`<div class="top">
        <div class="head">${headingHtml("h1", "Devices")}</div>
        ${saidHtml(notice, "")}
      </div>
      ${devicesList(data)}`,
    address: "",
    script: devicesScriptSource,
  })

/** Settings › Appearance (/settings/appearance): System, Light and Dark theme cards. */
export const appearanceSettingsPage = (
  workspace: string,
  top: SettingsTop,
  admin: boolean,
  notice: Notice | null = null,
) =>
  frame({
    title: `Appearance · ${workspace} · OpenBelt`,
    css: YOU_CSS,
    top,
    workspace,
    nav: admin ? "admin" : "member",
    here: "appearance",
    body: html`<div class="top">
        <div class="head">${headingHtml("h1", "Appearance")}</div>
        ${saidHtml(notice, "")}
      </div>
      <section class="you-list" aria-label="Appearance">
        <div class="list">${APPEARANCE_CARDS}</div>
      </section>`,
    address: "",
    script: "",
  })

/**
 * Settings (/settings): Profile in the two-section settings rail when signed in; guest menu card when signed out.
 */
export const settingsHomePage = (
  workspace: string,
  top: SettingsTop,
  admin: boolean,
  you: You | null,
  ai: AiSummary | null = null,
  notice: Notice | null = null,
) =>
  frame({
    title: `${top.viewer === null || you === null ? "Settings" : "Profile"} · ${workspace} · OpenBelt`,
    css: YOU_CSS,
    top,
    workspace,
    nav: top.viewer === null || you === null ? "none" : admin ? "admin" : "member",
    here: "you",
    body:
      top.viewer === null || you === null
        ? html`<div class="top"><div class="head">${headingHtml("h1", "Settings")}</div></div>
            ${personMenu(null, top.signOut, true)}`
        : html`<div class="top">
              <div class="head">${headingHtml("h1", "Profile")}</div>
              ${saidHtml(notice, "")}
            </div>
            ${youList(top.viewer, you, top.signOut, ai)}`,
    address: "",
    script: "",
  })

/** AI provider settings (/_ai/connect): 6A unified provider grid (OpenRouter OAuth + BYOK API keys) + optional ChatGPT SIWC when enabled. */
export const aiConnectPage = (workspace: string, view: AiConnectView) => {
  const isWorkspace = view.scope === "workspace"
  const where = isWorkspace ? workspace : view.app !== "" ? view.app : workspace
  const defaultBack = connectionsEnabled() ? "/connections?tab=ai" : "/settings"
  const backHref = view.returnTo !== "/_ai/connect" ? view.returnTo : defaultBack
  const dismissHref = view.returnTo === "/build" ? "/" : backHref

  let doneLabel = "Done"

  if (view.returnTo === "/build") {
    doneLabel = "Start building"
  } else if (view.returnTo !== "/_ai/connect") {
    doneLabel = "Return to app"
  }

  const active = isWorkspace ? view.workspace : view.personal

  const toast =
    view.notice !== "" && !view.notice.endsWith("connected")
      ? toastHtml(view.notice, "success")
      : html``

  const errorBanner = view.error === "" ? html`` : noticeHtml(false, html`<p>${view.error}</p>`)

  const browserGuide = html`<div class="ai-guide">
    <div class="ai-guide-copy">
      <p>After approving, you will see the page below. Copy and paste its address.</p>
    </div>
    <div class="ai-stage">
      <div class="ai-win" aria-hidden="true">
        <div class="ai-titlebar">
          <span class="ai-lights"><i></i><i></i><i></i></span
          ><span class="ai-tab"><span class="ai-tab-dot"></span><span>localhost</span></span>
        </div>
        <div class="ai-toolbar">
          <span class="ai-nav">${icon("chevronLeft")}${icon("chevronRight")}</span>
          <div class="ai-addr">
            <span class="ai-url-slot"
              ><span class="ai-url-wrap"
                ><span class="ai-sel"></span
                ><span class="ai-url-str">http://localhost:1455/auth/callback?…</span
                ><span class="ai-cursor">${AI_POINTER}</span></span
              ></span
            ><span class="ai-copied">Copied</span>
          </div>
        </div>
        <div class="ai-viewport">
          <div class="ai-viewport-head">${AI_SAD_PAGE}<span>Can't reach this page</span></div>
          <div class="ai-viewport-sub">localhost refused to connect.</div>
        </div>
      </div>
      <div class="ai-drop-arrow" aria-hidden="true">${icon("arrowDown")}</div>
    </div>
  </div>`

  const providers = aiProviders()

  const providerGrid = html`<div class="dir-pick" id="ai-grid">
    ${providers.map(
      (p) =>
        html`<button type="button" data-provider="${p.id}" data-auth="${p.authKind}">
          ${aiChipHtml(p.id)}
          <span class="dir-pick-meta"><b>${p.name}</b><small>${p.tag}</small></span>
          ${icon("arrowRight")}
        </button>`,
    )}
  </div>`

  const changeParams = new URLSearchParams({ change: "1" })

  if (isWorkspace) changeParams.set("scope", "workspace")

  if (view.app !== "") changeParams.set("app", view.app)

  if (view.returnTo !== "/_ai/connect") changeParams.set("return", view.returnTo)
  const changeHref = `/_ai/connect?${changeParams.toString()}`

  const connectedDetail = (s: NonNullable<typeof active>) => {
    const credit = formatCreditSummary({
      limit: s.creditLimit,
      limitRemaining: s.creditRemaining,
    })

    if (s.provider === "chatgpt") {
      return sub(`Signed in as ${s.email ?? "a ChatGPT user"}.`)
    }

    const parts = [
      ...(s.label !== null && s.label !== ""
        ? [html`<code style="white-space:nowrap">${s.label}</code>`]
        : []),
      ...(credit !== null ? [html`${credit}`] : []),
      ...(s.model !== null && s.model !== "" ? [html`${s.model}`] : []),
    ]

    if (parts.length === 0) {
      return sub(isWorkspace ? `Shared for everyone in ${workspace}.` : `Ready in ${where}.`)
    }

    return sub(
      html`${parts.map((part, idx) => (idx === 0 ? part : html` · ${part}`))} ·
      ${isWorkspace ? `shared for everyone in ${workspace}.` : `sealed for your account.`}`,
    )
  }

  const showConnected =
    view.ok && active !== null && !view.changing && view.initialProvider === null

  const body = !view.ok
    ? html`<main class="alone ai-connect">
        ${pairHtml(aiGenericTileHtml(), OB_TILE)}
        <div class="ai-head">
          ${headingHtml("h1", "Connect AI", sub(`Sign in to ${workspace} to connect AI`), { cls: "lead" })}
        </div>
        <div class="choose quiet">
          <a class="btn btn-secondary" href="/">Back to ${workspace}</a>
        </div>
        ${FOOT_LOGO}
      </main>`
    : showConnected
      ? html`<main class="alone outcome ai-connect">
          <div class="mark">${icon("check", "")}</div>
          ${headingHtml(
            "h1",
            isWorkspace
              ? `Workspace AI · ${aiProviderName(active.provider)}`
              : `${aiProviderName(active.provider)} connected`,
            connectedDetail(active),
            { cls: "lead" },
          )}
          ${toast}${errorBanner}
          <div class="actions">
            <a class="btn btn-primary" href="${backHref}">${doneLabel}</a>
          </div>
          <div class="ai-manage">
            ${
              active.manageUrl !== null
                ? html`<a
                    class="btn btn-ghost"
                    href="${active.manageUrl}"
                    target="_blank"
                    rel="noopener"
                    >Usage${icon("externalLink")}</a
                  >`
                : ""
            }<a class="btn btn-ghost" href="${changeHref}">Change</a
            ><button class="btn btn-ghost" type="button" id="disconnect">Disconnect</button>
          </div>
          ${FOOT_LOGO}
        </main>`
      : html`<main class="alone wide ai-connect" id="ai-main">
          <div class="ai-step" id="step-pick">
            ${pairHtml(aiGenericTileHtml(), OB_TILE)}
            <div class="ai-head">
              ${headingHtml(
                "h1",
                isWorkspace ? "Workspace AI" : "Connect AI",
                sub(
                  isWorkspace
                    ? `Choose a provider shared for everyone in ${workspace}.`
                    : `Choose a provider for Studio and AI apps in ${where}.`,
                ),
                { cls: "lead" },
              )}
              ${view.apiKeyConfigured ? html`<span class="badge">Server API key active</span>` : ""}
            </div>
            ${errorBanner} ${providerGrid}
            <div class="ai-manage" style="margin-top:0">
              ${
                view.chatgptEnabled && !isWorkspace
                  ? html`<button class="btn btn-ghost" type="button" id="start">
                      Sign in with ChatGPT
                    </button>`
                  : ""
              }<a class="btn btn-ghost" href="${dismissHref}">Not now</a>
            </div>
          </div>

          <div class="ai-step" id="step-key" hidden>
            <button class="ai-back" type="button" id="key-back">
              ${icon("chevronLeft")}All providers
            </button>
            <div class="pair" id="key-pair">
              <span id="key-chip">${aiChipHtml("opencode", "lg")}</span>
              <span class="pair-link" aria-hidden="true">${icon("arrowLeftRight")}</span>
              ${OB_TILE}
            </div>
            <div class="ai-head">
              ${headingHtml(
                "h1",
                "Connect provider",
                sub(
                  isWorkspace
                    ? `Sealed for everyone in ${workspace}.`
                    : "Sealed for your account only.",
                ),
                { id: "key-title", cls: "lead" },
              )}
            </div>
            <form class="ai-form" id="key-form" novalidate>
              <label class="field" id="base-url-field" hidden>
                <span>Base URL</span>
                <input
                  class="input"
                  id="key-base-url"
                  type="url"
                  placeholder="https://api.example.com/v1"
                  autocomplete="off"
                />
              </label>
              <label class="field">
                <span
                  ><span id="key-label">API key</span
                  ><a id="key-help" href="#" target="_blank" rel="noopener" hidden
                    ><span id="key-help-text"></span>${icon("externalLink")}</a
                  ></span
                >
                <input
                  class="input"
                  id="key-secret"
                  type="password"
                  placeholder="sk-…"
                  autocomplete="off"
                />
              </label>
              <label class="field" id="custom-model-field" hidden>
                <span>Model</span>
                <input
                  class="input"
                  id="key-custom-model"
                  type="text"
                  placeholder="llama3.3"
                  autocomplete="off"
                />
              </label>
              <details class="ai-adv" id="model-adv">
                <summary>Model defaults ${icon("chevronDown")}</summary>
                <div class="ai-adv-body">
                  <label class="field">
                    <span>Default model (optional)</span>
                    <input
                      class="input"
                      id="key-model"
                      type="text"
                      placeholder=""
                      autocomplete="off"
                    />
                  </label>
                </div>
              </details>
              <button class="btn btn-primary" style="height:40px" type="submit" id="key-submit">
                Connect
              </button>
            </form>
          </div>

          ${
            view.chatgptEnabled && !isWorkspace
              ? html`<div class="ai-step" id="step-paste" hidden>
                  <button class="ai-back" type="button" id="paste-back">
                    ${icon("chevronLeft")}All providers
                  </button>
                  ${pairHtml(agentMarkHtml("chatgpt", icon("bot")), OB_TILE)}
                  <div class="ai-head">
                    <span class="ai-step-pill">Step 2 of 2</span>
                    ${headingHtml("h1", "Paste the link here")}
                  </div>
                  ${browserGuide}
                  <form class="ai-paste" id="paste-form" novalidate>
                    <input
                      class="input"
                      id="cbUrl"
                      type="url"
                      aria-label="Paste callback URL"
                      placeholder="http://localhost:1455/auth/callback?…"
                      autocomplete="off"
                    /><button class="btn btn-primary" type="submit" id="finish">Connect</button>
                  </form>
                  <button class="btn btn-ghost ai-reopen" type="button" id="reopen">
                    Reopen ChatGPT
                  </button>
                </div>`
              : ""
          }
          <div class="ai-status" id="ai-status" aria-live="polite"></div>
          ${FOOT_LOGO}
        </main>`

  const providersPayload = providers.map((p) => ({
    id: p.id,
    name: p.name,
    authKind: p.authKind,
    keyUrl: p.keyUrl,
    keyUrlLabel: p.keyUrlLabel,
    keyPlaceholder: p.keyPlaceholder,
    defaultModel: p.defaultModels.balanced,
    needsBaseUrl: aiProviderNeedsBaseUrl(p),
    chipHtml: renderHtml(aiChipHtml(p.id, "lg")),
  }))

  const script = renderClient(aiConnectScriptSource, {
    __AI_FORM_TOKEN__: JSON.stringify(view.formToken),
    __AI_RETURN_TO__: JSON.stringify(view.returnTo),
    __AI_SCOPE__: JSON.stringify(view.scope),
    __AI_PROVIDERS__: JSON.stringify(providersPayload),
    __AI_INITIAL_PROVIDER__: JSON.stringify(view.initialProvider),
    __AI_WORKSPACE__: JSON.stringify(workspace),
    __AI_OK_ICON__: JSON.stringify(renderHtml(icon("circleCheck"))),
    __AI_ERR_ICON__: JSON.stringify(renderHtml(icon("circleX"))),
  })

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="same-origin" />
        <title>${isWorkspace ? "Workspace AI" : "Connect AI"} · ${workspace} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        ${rawHtml(PWA_HEAD)}
        <style>
          ${rawHtml(FONTS_CSS)}${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(logoCss)}${rawHtml(AGENT_MARK_CSS)}${rawHtml(ALONE)}${rawHtml(OUTCOME)}${rawHtml(CLIENT_HEAD_CSS)}${rawHtml(AI_CONNECT_CSS)}
        </style>
      </head>
      <body>
        ${body}
        <script>
          ${rawHtml(script)}
        </script>
      </body>
    </html>`)
}
