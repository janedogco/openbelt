import { escape } from "./home.ts"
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
  num = "",
  hidden = false,
) =>
  `<label${hidden ? " hidden" : ""}><input type="radio" name="${name}" value="${value}"${checked ? " checked" : ""}><b>${escape(title)}</b>${num}</label>`

const hint = (name: string, value: string, text: string) =>
  `<p class="hint" data-for="${name}-${value}">${escape(text)}</p>`

/** The two controls and the picker, inside a form. `chosen` is what is chosen now. */
export const dialsHtml = (
  chosen: { readonly level: AgentLevel; readonly apps: AgentApps },
  counts: AppCounts,
) => {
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

  return `<div class="dials" data-dials data-every="${counts.every}" data-mine="${counts.yours}" data-differs="${yoursDiffers(counts) ? "1" : "0"}" data-picked="${escape(JSON.stringify(picked))}" data-fresh="${kind === "some" ? "0" : "1"}">
<div><span class="lbl">What it can do</span><div class="seg" role="radiogroup" aria-label="What it can do">${Levels.literals.map((level) => segment("level", level, level === chosen.level, SHORT[level])).join("")}</div>${Levels.literals.map((level) => hint("level", level, `${LEVELS[level].name}. ${LEVELS[level].about}`)).join("")}</div>
<div><span class="lbl">Which apps</span><div class="seg" role="radiogroup" aria-label="Which apps">${segment("apps", "every", kind === "every", "Every app", `<span class="num">${count(counts.every)}</span>`)}${segment("apps", "yours", kind === "yours", "Your apps", `<span class="num">${count(counts.yours)}</span>`, kind !== "yours" && !yoursDiffers(counts))}${segment("apps", "some", kind === "some", "Some apps", `<span class="num" data-some-n>${kind === "some" ? count(picked.length) : ""}</span>`)}</div>${hint("apps", "every", "And every app made later.")}${hint("apps", "yours", "The apps you own, and each one you make later.")}
<input type="hidden" name="picked" value="${escape(picked.join("\n"))}">
<div class="picker" data-picker${kind === "some" ? "" : " hidden"}>
<input class="input" type="search" data-q aria-label="Search apps" autocomplete="off">
<div class="bar"><span data-count></span>${yoursDiffers(counts) ? `<span class="yours">Yours<button type="button" class="switch" role="switch" aria-checked="false" data-yours aria-label="Only your apps"></button></span>` : ""}<button type="button" class="btn btn-ghost small" data-none>Clear</button><button type="button" class="btn btn-ghost small" data-all>Pick all</button></div>
<div class="found" role="group" aria-label="Apps"></div>
<p class="more" aria-live="polite"></p>
</div></div>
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
export const DIALS_SCRIPT = `;(() => {
  const PAGE = 40
  const fmt = (n) => n.toLocaleString("en-US")
  const ago = (iso) => {
    const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000)
    return days < 1 ? "today" : days === 1 ? "yesterday" : days < 30 ? days + " days ago" : new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" })
  }
  const ask = (s, extra) => {
    const u = new URLSearchParams({ q: s.q, yours: s.yours ? "1" : "0", ...extra })
    return fetch("/_agents/apps?" + u, { headers: { accept: "application/json" } }).then((r) => r.ok ? r.json() : Promise.reject(new Error(String(r.status))))
  }
  const wire = (root) => {
    const every = Number(root.dataset.every), mine = Number(root.dataset.mine)
    const form = root.closest("form")
    const picker = root.querySelector("[data-picker]")
    const found = root.querySelector(".found")
    const q = root.querySelector("[data-q]")
    const sw = root.querySelector("[data-yours]")
    const s = { picked: new Set(JSON.parse(root.dataset.picked)), fresh: root.dataset.fresh === "1", yours: false, q: "", loaded: 0, total: 0, asked: 0, busy: false, failed: false }
    const some = () => form.elements.apps.value === "some"
    const sync = () => {
      form.elements.picked.value = some() ? [...s.picked].join("\\n") : ""
      root.querySelector("[data-some-n]").textContent = some() ? fmt(s.picked.size) : ""
      root.querySelector("[data-count]").textContent = fmt(s.picked.size) + " of " + fmt(every) + " picked"
      if (sw) sw.setAttribute("aria-checked", String(s.yours))
      q.placeholder = s.yours ? "Search your " + fmt(mine) + " apps" : "Search " + fmt(every) + " apps"
      root.querySelector(".more").textContent = s.failed ? "Couldn't load the apps. Try again." : s.total === 0 ? (s.busy ? "" : "No app matches.") : s.loaded < s.total ? fmt(s.total - s.loaded) + " more" : fmt(s.total) + " shown"
    }
    const line = (a) => {
      const label = document.createElement("label")
      const box = Object.assign(document.createElement("input"), { type: "checkbox", value: a.name, checked: s.picked.has(a.name) })
      const tile = Object.assign(document.createElement("span"), { className: "app-tile", textContent: a.name.slice(0, 1) })
      tile.style.setProperty("--tile", a.color)
      if (a.icon) tile.innerHTML = a.icon
      tile.setAttribute("aria-hidden", "true")
      const t = Object.assign(document.createElement("span"), { className: "t" })
      t.append(Object.assign(document.createElement("b"), { textContent: a.name }), Object.assign(document.createElement("small"), { textContent: (a.mine ? "You" : a.owner) + " · changed " + ago(a.changed) }))
      label.append(box, tile, t)
      return label
    }
    const load = async (fresh) => {
      if (!fresh && (s.busy || s.loaded >= s.total)) return
      const asked = ++s.asked
      s.busy = true
      found.setAttribute("aria-busy", "true")
      try {
        const page = await ask(s, { offset: String(fresh ? 0 : s.loaded), limit: String(PAGE) })
        if (asked !== s.asked) return
        if (fresh) { found.replaceChildren(); found.scrollTop = 0; s.loaded = 0 }
        found.append(...page.apps.map(line))
        s.loaded += page.apps.length
        s.total = page.total
        s.failed = false
      } catch { if (asked === s.asked) { s.failed = true; if (fresh) { found.replaceChildren(); s.loaded = 0; s.total = 0 } } }
      finally { if (asked === s.asked) { s.busy = false; found.removeAttribute("aria-busy"); sync() } }
    }
    const names = () => ask(s, { names: "1" }).then((r) => r.names)
    const open = async () => {
      if (s.fresh && mine > 0) {
        s.fresh = false
        s.yours = sw !== null
        try { for (const n of await ask({ q: "", yours: true }, { names: "1" }).then((r) => r.names)) s.picked.add(n) } catch { s.failed = true }
      }
      s.fresh = false
      load(true)
    }
    const show = () => { picker.hidden = !some(); if (some()) open(); sync() }
    root.addEventListener("change", (e) => {
      const t = e.target
      if (t.name === "apps") show()
      else if (t.type === "checkbox") { t.checked ? s.picked.add(t.value) : s.picked.delete(t.value); sync() }
    })
    let typing
    q.addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(() => { s.q = q.value.trim(); load(true) }, 150) })
    q.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault() })
    found.addEventListener("scroll", () => { if (found.scrollTop + found.clientHeight > found.scrollHeight - 120) load(false) })
    // The word beside the switch toggles it too: one handler on both, so a tap counts once.
    sw?.parentElement.addEventListener("click", () => { s.yours = !s.yours; load(true) })
    const each = async (b, act) => {
      b.setAttribute("aria-busy", "true")
      try { for (const n of await names()) act(n); s.failed = false } catch { s.failed = true } finally { b.removeAttribute("aria-busy") }
      for (const box of found.querySelectorAll("input[type=checkbox]")) box.checked = s.picked.has(box.value)
      sync()
    }
    root.querySelector("[data-all]").addEventListener("click", (e) => each(e.currentTarget, (n) => s.picked.add(n)))
    root.querySelector("[data-none]").addEventListener("click", (e) => {
      if (s.q === "" && !s.yours) { s.picked.clear(); for (const box of found.querySelectorAll("input[type=checkbox]")) box.checked = false; return sync() }
      each(e.currentTarget, (n) => s.picked.delete(n))
    })
    root.dialsSet = (level, apps) => {
      form.elements.level.value = level
      const kind = apps === "every" || apps === "yours" ? apps : "some"
      form.querySelector("input[name=apps][value=yours]").closest("label").hidden = kind !== "yours" && root.dataset.differs !== "1"
      form.elements.apps.value = kind
      s.picked = new Set(Array.isArray(apps) ? apps : [])
      s.fresh = !Array.isArray(apps)
      s.yours = false
      s.q = ""
      q.value = ""
      show()
    }
    show()
  }
  for (const root of document.querySelectorAll("[data-dials]")) wire(root)
  window.dialsSet = (root, level, apps) => root.dialsSet(level, apps)
})()`
