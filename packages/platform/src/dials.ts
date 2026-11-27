import dialsSource from "./client/dials.browser.js" with { type: "text" }
import { html, type SafeHtml } from "./html.ts"
import {
  type AgentApps,
  type AgentLevel,
  AgentLevel as Levels,
  appsName,
  LEVELS,
  onApps,
} from "./model.ts"

/**
 * What a person chooses for an agent, in the consent page's Custom sheet, in Settings' Change sheet and when making a token: what it can do
 * (model.ts AgentLevel) and which apps (AgentApps). Two of the component kit's .seg as radio groups, each with a line under it on
 * what the chosen one means. Some apps opens a picker under it that asks the server (/_agents/apps) a page at a time, so it works
 * however many apps there are. The form gets three fields: level, apps ("every", "yours" or "some") and picked (the names, a line each).
 */

/** How many apps the person can use, and how many of those they own. */
export type AppCounts = { readonly every: number; readonly yours: number }

/** Each level's name on its segment; the line under the control and dialsLine use the full name. */
const SHORT: Readonly<Record<AgentLevel, string>> = {
  look: "Read",
  draft: "Drafts",
  live: "Write",
  all: "Everything",
}

const count = (n: number) => n.toLocaleString("en-US")

/** Whether "Your apps" is offered: the person owns some of the apps they can use, not all. One that already holds it always sees it, and keeps it. */
const yoursDiffers = (counts: AppCounts) => counts.yours > 0 && counts.yours < counts.every

const segment = (
  name: string,
  value: string,
  checked: boolean,
  title: string,
  num: SafeHtml | string = "",
  hidden = false,
): SafeHtml =>
  html`<label${hidden ? html` hidden` : ""}><input type="radio" name="${name}" value="${value}"${checked ? html` checked` : ""}><b>${title}</b>${num}</label>`

const hint = (name: string, value: string, text: string): SafeHtml =>
  html`<p class="hint" data-for="${name}-${value}">${text}</p>`

/** The two controls and the picker, inside a form. `chosen` is what is chosen now. */
export const dialsHtml = (
  chosen: { readonly level: AgentLevel; readonly apps: AgentApps },
  counts: AppCounts,
): SafeHtml => {
  const kind = onApps(chosen.apps, {
    every: () => "every" as const,
    yours: () => "yours" as const,
    some: () => "some" as const,
  })

  const picked = onApps(chosen.apps, {
    every: () => [],
    yours: () => [],
    some: (names) => names,
  })

  return html`<div
    class="dials"
    data-dials
    data-every="${counts.every}"
    data-mine="${counts.yours}"
    data-differs="${yoursDiffers(counts) ? "1" : "0"}"
    data-picked="${JSON.stringify(picked)}"
    data-fresh="${kind === "some" ? "0" : "1"}"
  >
    <div>
      <span class="lbl">What it can do</span>
      <div class="seg" role="radiogroup" aria-label="What it can do">
        ${Levels.literals.map((level) => segment("level", level, level === chosen.level, SHORT[level]))}
      </div>
      ${Levels.literals.map((level) => hint("level", level, `${LEVELS[level].name}. ${LEVELS[level].about}`))}
    </div>
    <div>
      <span class="lbl">Which apps</span>
      <div class="seg" role="radiogroup" aria-label="Which apps">
        ${segment("apps", "every", kind === "every", "Every app", html`<span class="num">${count(counts.every)}</span>`)}${segment("apps", "yours", kind === "yours", "Your apps", html`<span class="num">${count(counts.yours)}</span>`, kind !== "yours" && !yoursDiffers(counts))}${segment("apps", "some", kind === "some", "Some apps", html`<span class="num" data-some-n>${kind === "some" ? count(picked.length) : ""}</span>`)}
      </div>
      ${hint("apps", "every", "And every app made later.")}${hint("apps", "yours", "The apps you own, and each one you make later.")}
      <input type="hidden" name="picked" value="${picked.join("\n")}" />
      <div class="picker" data-picker${kind === "some" ? "" : html` hidden`}>
        <input class="input" type="search" data-q aria-label="Search apps" autocomplete="off" />
        <div class="bar">
          <span data-count></span
          >${yoursDiffers(counts) ? html`<span class="yours">Yours<button type="button" class="switch" role="switch" aria-checked="false" data-yours aria-label="Only your apps"></button></span>` : ""}<button
            type="button"
            class="btn btn-ghost small"
            data-none
          >
            Clear</button
          ><button type="button" class="btn btn-ghost small" data-all>Pick all</button>
        </div>
        <div class="found" role="group" aria-label="Apps"></div>
        <p class="more" aria-live="polite"></p>
      </div>
    </div>
  </div>`
}

/** The line an agent's row in Settings reads as: "2 apps · Write (drafts only)". */
export const dialsLine = (apps: AgentApps, level: AgentLevel) =>
  `${appsName(apps)} · ${LEVELS[level].name}`

export const DIALS_CSS = `.dials { display: grid; gap: var(--openbelt-space-lg); text-align: left; }
.dials .lbl { display: block; margin-bottom: var(--openbelt-space-xs); color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
.dials .seg { display: flex; width: 100%; box-sizing: border-box; }
.dials .seg > label[hidden] { display: none; }
.dials .seg > label { flex: 1 1 auto; min-width: 0; padding: 0 var(--openbelt-space-xs); }
.dials .seg > label:active { transform: scale(0.97); }
.dials .seg b { font-weight: inherit; overflow: hidden; text-overflow: ellipsis; }
.dials .seg .num { margin-left: 6px; color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.dials .seg .num:empty { display: none; }
.dials .hint { display: none; margin: var(--openbelt-space-xs) 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
${[...Levels.literals.map((v) => `level-${v}`), "apps-every", "apps-yours"].map((f) => `.dials:has(input[name=${f.split("-")[0]}][value=${f.split("-")[1]}]:checked) .hint[data-for=${f}]`).join(",\n")} { display: block; }
.dials .picker { display: grid; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-sm); }
.dials .picker[hidden] { display: none; }
.dials .picker .bar { display: flex; align-items: center; gap: 2px; min-height: 28px; }
.dials .picker [data-count] { flex: 1; min-width: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; }
.dials .picker .yours { display: flex; align-items: center; gap: var(--openbelt-space-xs); margin-right: var(--openbelt-space-xs); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); cursor: pointer; }
.dials .picker .switch:active { transform: scale(0.95); }
.dials .picker .input { width: 100%; }
.dials .picker .found { display: grid; gap: 1px; align-content: start; height: 248px; margin: 0 calc(-1 * var(--openbelt-space-xs)); overflow: auto; overscroll-behavior: contain; }
.dials .picker .found[aria-busy="true"] { opacity: 0.6; }
.dials .picker .found label { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-height: 40px; padding: 0 var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.dials .picker .found label:hover { background: var(--openbelt-color-subtle); }
.dials .picker .found input { accent-color: var(--openbelt-color-primary); width: 16px; height: 16px; flex: none; margin: 0; }
.dials .picker .app-tile { --size: 24px; font-size: 12px; }
.dials .picker .t { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: var(--openbelt-space-sm); }
.dials .picker .t b { flex: 1; min-width: 0; font: var(--openbelt-type-body-md); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dials .picker .t small, .dials .picker .more { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); white-space: nowrap; }
.dials .picker .more { margin: 0; }
.dials .btn.small { height: 28px; padding: 0 10px; font: var(--openbelt-type-body-sm); font-weight: 550; }
@media (max-width: 820px) {
  .dials .seg > label { height: 40px; }
  .dials .btn.small { height: 44px; padding: 0 14px; }
  .dials .picker .found label { min-height: 44px; }
  .dials .picker .t small { display: none; }
}
.dials .btn[aria-busy="true"] { opacity: 0.6; pointer-events: none; }`

/**
 * Wires every [data-dials] in the page; window.dialsSet(root, level, apps) sets one again (the Change sheet, for each agent). The
 * picked names stay picked across searches and the Yours switch; Clear and Pick all act on what the search and the switch show.
 */
export const DIALS_SCRIPT = dialsSource
