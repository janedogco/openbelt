import script from "@openbelt/client/pages-ai-accounts.browser.js" with { type: "text" }
import { icon } from "./icons.ts"
import { aiChipHtml, AI_CHIP_CSS } from "../ui/ai-chips.ts"
import { html } from "../ui/html.ts"

export const accountScript = script

export const accountSlot = (form: string, job = "") =>
  html`<div class="providers" data-token="${form}" data-job="${job}">
    <template>
      ${(["opencode", "openrouter", "openai", "chatgpt", "gemini", "anthropic", "custom"] as const).map((p) => html`<span data-symbol="${p}">${aiChipHtml(p, "sm")}</span>`)}
      ${(["bot", "workflow", "check", "chevronRight", "chevronLeft", "chevronDown", "moreHorizontal", "chartLine", "key", "refreshCw", "trash", "plus", "star", "x", "search"] as const).map((i) => html`<span data-symbol="${i}">${icon(i)}</span>`)}
    </template>
    <div data-accounts aria-live="polite">Loading providers…</div>
  </div>`

export const accountCss =
  AI_CHIP_CSS +
  `
main:has(.providers[data-job=""]){max-width:820px;min-width:0;width:100%}
main:has(.providers.is-detail) .top,main:has(.providers.is-detail) [data-ai-strip=workspace]{display:none}
.providers{min-width:0;width:100%;font-size:14px;--edge:var(--openbelt-color-border);--dim:var(--openbelt-color-muted);--fill:var(--openbelt-color-subtle)}
.providers [hidden]{display:none!important}
.providers :is(h1,h2,h3,p){margin:0}
.providers h1,.providers h2{font-family:"Inter Tight";letter-spacing:-.03em;line-height:1.15}
.providers h1{font-size:clamp(25px,4vw,36px);overflow-wrap:anywhere}
.providers h2{font-size:21px;font-weight:625}
.providers .pa-head,.pa-line,.pa-label,.pa-drop,.pa-actions,.pa-crumb,.pa-copy,.pa-option,.pa-search,.pa-side{display:flex;align-items:center;gap:12px;min-width:0}
.providers .pa-head,.pa-line,.pa-actions{justify-content:space-between}
.providers .pa-head{margin:30px 0 13px}
.providers[data-job=""]:not(.is-detail) .pa-head{margin:0 0 22px}
.providers .pa-crumb{font-size:14px;gap:7px;color:var(--dim);margin-bottom:22px;flex-wrap:wrap}
.pa-crumb svg{width:14px}
.pa-crumb span{color:var(--openbelt-color-primary)}
.providers a:not(.btn){text-decoration:none;color:inherit}
.providers a:hover:not(.btn,.pa-line){text-decoration:underline}
.pa-side{margin-left:auto;position:relative}
.pa-side>.btn{padding:0;width:38px;height:38px}
.pa-side .menu{position:absolute;inset:calc(100% + 7px) 0 auto auto;z-index:20;width:196px;clip-path:none}
.providers .menu-item{display:flex;align-items:center;gap:10px;font:500 14px Inter;width:100%;padding:11px}
.providers .menu-item:last-child{color:var(--openbelt-color-error)}
.pa-list{border:1px solid var(--edge);border-radius:14px;overflow:hidden}
.pa-line{padding:12px 16px;min-height:72px;width:100%}
.pa-line+.pa-line{border-top:1px solid var(--edge)}
.pa-copy{flex-direction:column;align-items:flex-start;gap:3px;overflow-wrap:anywhere}
.pa-copy b,.pa-label{font:550 15px/1.35 Inter;letter-spacing:-.012em}
.pa-copy small,.pa-note,.pa-legend{font:400 13px/1.4 Inter;color:var(--dim)}
.pa-legend{display:flex;justify-content:space-between;padding:2px 44px 9px 17px}
.pa-label em{font:500 11px Inter;background:var(--fill);border-radius:6px;padding:4px 7px;color:var(--dim)}
.pa-label>span{overflow-wrap:anywhere}
.providers button.pa-flat{cursor:pointer;background:none;border:0;color:inherit;font:500 14px Inter;text-align:left}
.providers .pa-drop{border-radius:9px;padding:10px;max-width:52%;text-align:right;justify-content:flex-end}
.providers .pa-drop span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.providers :is(.pa-line.pa-flat,.pa-drop.pa-flat,.pa-option,a.pa-line,.pa-star):hover,.providers .pa-warning{background:var(--fill)}
.providers .pa-warning{padding:16px;margin:20px 0;border-radius:13px}
.providers .icon{width:17px;height:17px;flex:none}
.providers .pa-title>.ai-chip{width:42px;height:42px}
.providers .pa-title>.ai-chip svg{width:22px;height:22px}
.providers .pa-dialog{inset:0;margin:auto;width:min(524px,calc(100vw - 24px));max-width:none;max-height:92dvh;padding:24px;border:1px solid var(--edge);border-radius:18px;overflow:auto;background:var(--openbelt-color-neutral);color:var(--openbelt-color-primary);box-shadow:0 20px 80px #1712092b}
.pa-dialog::backdrop{background:rgb(18 16 13/.36)}
.pa-dialog h2{font-size:25px}
.pa-dialog h3{font:600 15px Inter;margin:24px 0 10px;display:flex;gap:8px;align-items:center}
.pa-dialog .pa-note{margin-top:8px;font-size:14px}
.pa-dialog .pa-line{min-height:60px;padding:10px 13px}
.pa-dialog .pa-copy{align-items:flex-end;text-align:right}
.pa-dialog .pa-copy b{font-size:14px;font-weight:500}
.pa-actions{justify-content:flex-end;margin:22px -24px -24px;border-top:1px solid var(--edge);padding:16px 24px}
.pa-actions .btn:disabled{opacity:.45;cursor:not-allowed}
.pa-dialog .pa-side{max-width:54%;gap:7px}
.pa-dialog.pa-pick{width:min(380px,calc(100vw - 24px));padding:10px;position:fixed;margin:0;inset:auto;max-height:min(560px,90dvh)}
.pa-pick::backdrop{background:transparent}
.pa-search{padding:4px 8px;border-bottom:1px solid var(--edge);margin-bottom:8px}
.pa-search input{font:400 15px Inter;min-width:0;width:100%;padding:10px 0;background:none;color:inherit;border:0;outline:none}
.pa-options{overflow:auto;max-height:50dvh}
.pa-option{gap:0;border-radius:10px}
.pa-option .pa-label{flex:1;padding:10px;width:100%;text-align:left}
.pa-option .pa-copy{align-items:flex-start;text-align:left;flex:1}
.pa-option .pa-star{padding:10px;color:var(--dim)}
.pa-star[aria-pressed=true] svg{color:#cc9120;fill:currentColor}
.pa-option:not(:hover) .pa-star[aria-pressed=false]:not(:focus-visible){opacity:0}
.pa-browse{width:100%;padding:13px 10px;display:flex;align-items:center;justify-content:space-between}
.pa-browse:hover{text-decoration:underline}
.pa-alert{padding:12px;color:var(--openbelt-color-error)}
.pa-dialog .pa-back{margin-bottom:18px;padding:4px 0}
.pa-dialog h2+.pa-options,.pa-dialog h2+.pa-search{margin-top:15px}
.providers:not([data-job=""]){margin:18px 0}
.providers[data-job=studio-draft]{margin:0;flex:1}
.providers[data-job=studio-draft] .pa-drop{max-width:100%;justify-content:flex-start}
#ai-provider>[data-ai-strip=workspace]>h2{font:625 21px/1.15 "Inter Tight";letter-spacing:-.03em;margin:32px 0 13px}
.providers .pa-search input:focus{outline:none;box-shadow:none}
.providers .pa-search:focus-within{border-color:var(--openbelt-color-primary)}
.providers .pa-saved{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:100;display:flex;align-items:center;gap:16px;width:max-content;padding:10px 16px}
@media(max-width:620px){
.pa-line{padding:10px;gap:6px;min-height:68px}
.pa-label{gap:7px;font-size:14px;flex-wrap:wrap}
.pa-label em{font-size:10px}
.pa-line .pa-label{flex-wrap:nowrap}
.pa-line .pa-label em{display:table;margin-top:4px}
.providers .pa-drop{padding:8px 3px;font-size:13px;gap:4px}
.providers .pa-head .btn,.pa-line .btn{font-size:13px;padding:0 10px}
.providers .pa-dialog{padding:18px 16px}
.pa-dialog h2{font-size:22px}
.pa-dialog .pa-line,.pa-dialog .pa-line .pa-copy b{font-size:13px}
.pa-dialog .pa-line{padding:10px}
.pa-actions{margin:18px -16px -18px;padding:14px 16px}
.providers .pa-dialog.pa-pick{width:100%;inset:auto 0 0;border-radius:18px 18px 0 0;padding-bottom:calc(14px + env(safe-area-inset-bottom))}
.pa-pick::backdrop{background:rgb(18 16 13/.32)}
.providers .pa-option .pa-star[aria-pressed=false]{opacity:1}
.pa-search input{font-size:16px}
.pa-legend{padding-right:34px}
}
`
