import { KEYS_FONT_URL } from "./pwa.ts"
import { typos } from "./words.ts"

/**
 * ⌘K: one box to go anywhere in the workspace, on every page of OpenBelt's own and over every app (the app's page passes the keys up to
 * its frame, reporter.ts). It lists the apps you use most (directory.ts usage), the workspace's pages and the theme; over an app, that app's panel first.
 * Typing searches the workspace's apps (`/?palette=1&q=`, the directory's own search) and filters the rest. On a wide screen the row
 * picked shows a preview beside the list (an app's picture, who made it, who uses it; a panel page's data, logs or versions; else its
 * icon and name). The box keeps one size while you type and move. On a phone it fills the screen, with no preview.
 */
export const PALETTE_CSS = `
@font-face { font-family: "OpenBelt Keys"; font-weight: 100 800; font-display: block; src: url("${KEYS_FONT_URL}") format("woff2"); }
.pal { position: fixed; inset: 12vh auto auto 50%; translate: -50% 0; width: min(640px, calc(100vw - 32px)); max-width: none; max-height: min(560px, 76vh); margin: 0; padding: 0; border: 0; border-radius: 14px; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); box-shadow: 0 0 0 0.5px var(--openbelt-color-border-strong), 0 24px 80px rgb(0 0 0 / 0.28); overflow: hidden; }
.pal[open] { display: flex; flex-direction: column; }
.pal::backdrop { background: rgb(12 11 10 / 0.28); }
:root[data-theme="dark"] .pal::backdrop { background: rgb(0 0 0 / 0.6); }
@media (prefers-color-scheme: dark) { :root[data-theme="system"] .pal::backdrop { background: rgb(0 0 0 / 0.6); } }
.pal .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.pal-in { display: flex; align-items: center; gap: 10px; height: 56px; padding: 0 14px 0 18px; border-bottom: 1px solid var(--openbelt-color-border); flex: none; }
.pal-in > .icon { width: 18px; height: 18px; color: var(--openbelt-color-muted); }
.pal-q { flex: 1; min-width: 0; height: 100%; border: 0; outline: 0; background: none; color: inherit; font: 400 17px/1.2 var(--openbelt-font-body); }
.pal-q::placeholder { color: var(--openbelt-color-muted); }
.pal-q::-webkit-search-cancel-button { display: none; }
.pal-cancel { display: none; height: 40px; padding: 0 4px; border: 0; background: none; color: inherit; font: var(--openbelt-type-label); font-weight: 500; cursor: pointer; }
.pal-body { display: flex; flex: 1; min-height: 0; }
.pal-list { flex: 1; min-width: 0; padding: 6px; overflow: auto; overscroll-behavior: contain; }
.pal-h { display: flex; align-items: center; gap: 6px; padding: 10px 10px 4px; color: var(--openbelt-color-muted); font: 500 12px/1.2 var(--openbelt-font-body); }
.pal-h:first-child { padding-top: 6px; }
.pal-h .app-tile { --size: 14px; border-radius: 4px; font-size: 8px; }
.pal-row { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 40px; padding: 6px 10px; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; text-align: left; text-decoration: none; cursor: pointer; }
.pal-row[aria-selected="true"] { background: var(--openbelt-color-subtle); }
.pal-row:active { background: var(--openbelt-color-border); }
.pal-row > .icon { width: 18px; height: 18px; margin: 0 5px; color: var(--openbelt-color-muted); }
.pal-row .app-tile { --size: 28px; }
.pal-row .t { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 10px; }
.pal-row .t b { font: 500 14px/1.3 var(--openbelt-font-body); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: none; max-width: 100%; }
.pal-row .t span { min-width: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pal-row .t > * { max-width: 100%; }
.pal-row .end { display: flex; align-items: center; gap: 6px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); flex: none; }
.pal-row[aria-selected="false"] .end .enter { visibility: hidden; }
.pal-row .busy { width: 14px; height: 14px; border-radius: 50%; corner-shape: round; border: 2px solid var(--openbelt-color-border-strong); border-top-color: var(--openbelt-color-primary); animation: pal-spin 0.7s linear infinite; }
@keyframes pal-spin { to { rotate: 1turn; } }
.pal-none { padding: 28px 16px; color: var(--openbelt-color-muted); text-align: center; }
.pal-prev { flex: 1; min-width: 0; padding: 16px; display: none; flex-direction: column; gap: 12px; overflow: auto; }
.pal-shot { position: relative; aspect-ratio: 16 / 10; border-radius: 10px; overflow: hidden; flex: none; background: var(--openbelt-color-subtle); box-shadow: 0 0 0 0.5px var(--openbelt-color-border-strong); }
.pal-shot img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: top; }
.pal-shot img.dark, :root[data-theme="light"] .pal-shot img.dark { display: none; }
:root[data-theme="dark"] .pal-shot img.dark { display: block; }
@media (prefers-color-scheme: dark) { :root[data-theme="system"] .pal-shot img.dark { display: block; } }
.pal-shot .wait { position: absolute; inset: 0; display: grid; place-items: center; background: linear-gradient(150deg, color-mix(in oklab, var(--app) 70%, white), var(--app)); color: #fff; font: 650 44px/1 var(--openbelt-font-display); }
.pal-prev h3 { display: flex; align-items: center; gap: 10px; font: var(--openbelt-type-h5); font-weight: 600; letter-spacing: var(--openbelt-tracking-h5); }
.pal-prev h3 .app-tile { --size: 28px; }
.pal-prev h3 > .icon { width: 20px; height: 20px; color: var(--openbelt-color-muted); }
.pal-prev p { margin: 0; color: var(--openbelt-color-muted); }
.pal-meta { display: grid; grid-template-columns: auto 1fr; gap: 6px 16px; margin: 0; font: var(--openbelt-type-body-sm); }
.pal-meta dt { color: var(--openbelt-color-muted); }
.pal-meta dd { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pal-lines { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; font: var(--openbelt-type-body-sm); }
.pal-lines li { display: flex; justify-content: space-between; gap: 12px; padding: 7px 10px; border-radius: 6px; background: var(--openbelt-color-surface); }
.pal-lines li span { color: var(--openbelt-color-muted); white-space: nowrap; }
.pal-lines li b { font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pal-log { margin: 0; padding: 10px; border-radius: 8px; background: var(--openbelt-color-surface); font: var(--openbelt-type-mono-sm); white-space: pre-wrap; word-break: break-word; }
.pal-log .error { color: var(--openbelt-color-error); }
.pal-log .warn { color: var(--openbelt-color-warning); }
.pal-foot { display: flex; align-items: center; gap: 16px; height: 38px; padding: 0 16px; border-top: 1px solid var(--openbelt-color-border); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); flex: none; }
.pal-foot .kbd { margin-right: 4px; }
.pal-blank { flex: 1; display: grid; place-content: center; justify-items: center; gap: 10px; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); font-weight: 500; }
.pal-blank .icon { width: 28px; height: 28px; stroke-width: 1.25; }
/* One size, whatever is picked or typed: the list and a preview beside it on a wide screen, the list alone on a narrow one. */
@media (min-width: 701px) { .pal { height: min(560px, 76vh); } }
@media (min-width: 900px) {
  .pal { width: min(880px, calc(100vw - 32px)); }
  .pal-list { flex: 0 0 400px; border-right: 1px solid var(--openbelt-color-border); }
  .pal-prev { display: flex; }
  .pal-row .t { flex-direction: column; gap: 1px; }
}
.pal-open { display: inline-flex; align-items: center; gap: 8px; width: 260px; height: var(--openbelt-control-height); padding: 0 6px 0 10px; border: 0; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-md); text-decoration: none; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.pal-open:hover { background: var(--openbelt-color-sidebar-selected); }
.pal-open:active { transform: translateY(1px); }
@supports not (corner-shape: squircle) { .pal-open:not(:focus-visible) { border-radius: 0; mask: var(--openbelt-squircle-capsule); } }
.pal-open > span:not(.kbd) { flex: 1; text-align: left; }
.pal-open .kbd { padding: 0 4px; background: none; white-space: nowrap; }
@media (max-width: 820px) {
  .pal-open { width: 40px; height: 40px; justify-content: center; padding: 0; color: var(--openbelt-color-primary); }
  .pal-open > span, .pal-open .kbd { display: none; }
  .pal-open .icon { width: 18px; height: 18px; }
}
@media (max-width: 700px) {
  .pal { inset: 0; translate: none; width: 100%; height: 100dvh; max-height: none; border-radius: 0; box-shadow: none; }
  .pal-in { height: 60px; padding: 0 12px 0 16px; }
  .pal-cancel { display: block; }
  .pal-in .kbd, .pal-foot, .pal-row .end .enter { display: none; }
  .pal-row { min-height: 48px; }
  .pal-row .t { flex-direction: column; gap: 1px; }
}
`

/** The icons the palette draws (home.ts ICONS): its rows, the workspace's pages, the theme. */
export const PALETTE_ICONS = [
  "search",
  "inbox",
  "grid",
  "settings",
  "users",
  "plug",
  "bot",
  "activity",
  "building",
  "sun",
  "moon",
  "monitor",
  "arrowLeftRight",
  "info",
  "history",
  "database",
  "fileText",
  "lock",
  "maximize",
  "link",
  "arrowRight",
] as const

/** The app a frame shows: its name, whether its panel shows (anyone who can see more than the page) and whether they manage it. */
export type PaletteApp = {
  readonly name: string
  readonly panel: boolean
  readonly manage: boolean
}

/**
 * The palette's script, on any page with `[data-palette]` or a frame: installed once per window (a tab switch runs a page's scripts
 * again), drawn into the page on its first open. `app` is the app a frame shows, or null on OpenBelt's own pages.
 */
export const paletteJs = (app: PaletteApp | null, icons: Readonly<Record<string, string>>) =>
  `(() => {
const APP = ${JSON.stringify(app).replaceAll("<", "\\u003c")}
if (window.openbeltPalette) { window.openbeltPalette.app = APP; return }
const I = ${JSON.stringify(icons).replaceAll("<", "\\u003c")}
// The directory's own typo rule (words.ts), so a page's name forgives what an app's name does.
const typos = ${typos.toString()}
${PALETTE_JS}
})()`

const PALETTE_JS = String.raw`
const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
const keyName = mac ? '<span class="cmd">⌘</span>K' : "Ctrl K"
const label = () => { for (const k of document.querySelectorAll("[data-palette-key]")) k.innerHTML = keyName }
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })
const ago = (iso) => {
  if (!iso) return ""
  const s = (new Date(iso).getTime() - Date.now()) / 1000
  for (const [u, n] of [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]]) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u)
  return "just now"
}
const wide = matchMedia("(min-width: 900px)")
const tile = (a) => '<span class="app-tile" style="--tile:' + esc(a.color) + '" aria-hidden="true">' + (a.icon || esc(a.name.charAt(0))) + "</span>"
const kbd = (k) => '<span class="kbd">' + k + "</span>"

const S = { q: "", rows: [], at: 0, asked: 0, found: null, home: null, panel: null, panelAsked: false, busy: null }
let dialog = null

function draw() {
  dialog = document.createElement("dialog")
  dialog.className = "pal"
  dialog.setAttribute("aria-label", "Search")
  dialog.innerHTML = '<div class="pal-in">' + I.search + '<input class="pal-q" type="search" placeholder="Search apps and pages" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list"><span class="kbd">esc</span><button type="button" class="pal-cancel">Cancel</button></div>' +
    '<div class="pal-body"><div class="pal-list" id="pal-list" role="listbox"></div><div class="pal-prev" aria-live="polite"></div></div>' +
    '<div class="pal-foot"><span>' + kbd("↑") + kbd("↓") + "Move</span><span>" + kbd("↵") + "Open</span><span>" + kbd(mac ? '<span class="cmd">⌘</span>↵' : "Ctrl ↵") + "New tab</span></div>"
  document.body.append(dialog)
  const input = dialog.querySelector(".pal-q")
  input.addEventListener("input", () => { S.q = input.value; S.at = 0; ask(); render() })
  input.addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (step && S.rows.length) { e.preventDefault(); S.at = (S.at + step + S.rows.length) % S.rows.length; mark(); return }
    if (e.key === "Enter" && S.rows[S.at]) { e.preventDefault(); run(S.rows[S.at], e.metaKey || e.ctrlKey) }
  })
  dialog.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); close() }
  })
  dialog.querySelector(".pal-cancel").addEventListener("click", close)
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) return close()
    const row = e.target.closest(".pal-row")
    if (!row) return
    e.preventDefault()
    run(S.rows[Number(row.dataset.i)], e.metaKey || e.ctrlKey)
  })
  dialog.addEventListener("mousemove", (e) => {
    const row = e.target.closest(".pal-row")
    if (row && Number(row.dataset.i) !== S.at) { S.at = Number(row.dataset.i); mark(false) }
  })
  dialog.addEventListener("close", () => { S.busy = null; if (APP_FRAME()) refocus() })
  wide.addEventListener("change", () => dialog.open && preview())
}

const APP_FRAME = () => window.openbeltPalette.app
// Back in a frame, the keys go to the app's page again.
const refocus = () => { const f = document.querySelector(".frame iframe"); if (f && (document.activeElement === document.body || document.activeElement === null)) { f.focus(); f.contentWindow.focus() } }

function open() {
  if (!dialog || !dialog.isConnected) draw()
  if (dialog.open) return dialog.querySelector(".pal-q").select()
  S.q = ""
  S.at = 0
  S.found = null
  S.panel = null
  S.panelAsked = false
  const input = dialog.querySelector(".pal-q")
  input.value = ""
  const app = APP_FRAME()
  input.placeholder = app ? "Search " + app.name + ", apps and pages" : "Search apps and pages"
  dialog.showModal()
  input.focus()
  ask()
  render()
}
function close() { if (dialog && dialog.open) dialog.close() }

// The workspace's apps for what's typed, and with nothing typed the ones you opened last; only the newest answer shows.
let typing
function ask() {
  clearTimeout(typing)
  const q = S.q.trim()
  const mine = ++S.asked
  typing = setTimeout(() => {
    fetch("/?palette=1" + (q ? "&q=" + encodeURIComponent(q) : ""), { cache: "no-store", headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (mine !== S.asked || !body) return
        S.found = body
        if (!q) S.home = body
        render()
      }, () => {})
  }, q ? 70 : 0)
  const app = APP_FRAME()
  if (app && app.panel && !S.panelAsked) {
    S.panelAsked = true
    fetch("/a/" + encodeURIComponent(app.name) + "/_panel", { headers: { accept: "application/json" } }).then((r) => (r.ok ? r.json() : null)).then((d) => { S.panel = d; if (dialog.open) { render() } }, () => {})
  }
}

const THEMES = [["light", "Light", "sun"], ["dark", "Dark", "moon"], ["system", "System", "monitor"]]

// Every row that isn't an app: the app's own panel over a frame, the workspace's pages, the theme.
function commands() {
  const app = APP_FRAME()
  const home = S.found || S.home
  const list = []
  if (app) {
    const here = { section: app.name, tileOf: app.name }
    const panel = (id, title, glyph, words) => list.push({ ...here, kind: "panel", id, title, glyph, words })
    if (app.panel) panel("about", "About", "info", "details owner description")
    if (app.panel && app.manage) {
      panel("stats", "Stats", "activity", "usage people opens analytics")
      panel("history", "History", "history", "versions deploys rollback live")
      panel("data", "Data", "database", "collections documents docs")
      panel("logs", "Logs", "fileText", "errors console")
      list.push({ ...here, kind: "panel", id: "who", title: "Who can view it", glyph: "lock", words: "share public private access" })
    }
    list.push({ ...here, kind: "full", title: "Fullscreen", glyph: "maximize", words: "new tab open" })
    list.push({ ...here, kind: "copy", title: "Copy link", glyph: "link", words: "share url address" })
  }
  const go = (title, href, glyph, words) => list.push({ section: "Go to", kind: "go", title, href, glyph, words })
  go("Today", "/", "inbox", "home")
  go("Apps", "/?tab=apps", "grid", "all apps gallery")
  for (const p of home ? home.pages : []) go(p.name, p.href, p.glyph, "settings")
  go("Settings", "/settings", "settings", "preferences you")
  if (home) list.push({ section: "Actions", kind: "go", title: "Switch workspace", href: home.switcher, glyph: "arrowLeftRight", words: "workspace change" })
  for (const [value, name, glyph] of THEMES) list.push({ section: "Actions", kind: "theme", value, title: "Theme: " + name, glyph, words: "appearance mode" })
  return list
}

// How well a row matches what's typed: its title's start, a word's start, anywhere in it, its other words, then a word of its title, then
// another, a typo or two away, as the directory allows (4 letters or more: one typo, 8 or more: two).
function score(row, q) {
  const t = row.title.toLowerCase()
  if (t.startsWith(q)) return 4
  const words = t.split(/[\s:]+/)
  if (words.some((w) => w.startsWith(q))) return 3
  if (t.includes(q)) return 2
  const others = (row.words || "").split(" ")
  if (others.some((w) => w.startsWith(q))) return 1
  if (q.length < 4 || /[0-9\s]/.test(q)) return 0
  const most = q.length >= 8 ? 2 : 1
  const near = (list) => list.some((w) => w.length >= 4 && typos(q, w, most) <= most)
  return near(words) ? 0.6 : near(others) ? 0.3 : 0
}

function rows() {
  const q = S.q.trim().toLowerCase()
  const found = S.found
  const app = APP_FRAME()
  const apps = (list, section) => list.filter((a) => !app || a.name !== app.name).map((a) => ({ section, kind: "app", app: a, title: a.name, href: "/a/" + encodeURIComponent(a.name) }))
  const cmds = commands()
  if (!q) {
    // The apps you use most (days used, the recent ones weighing more), or with none yet the ones most people use.
    // From the last answer to nothing typed: an answer to a search carries no "used" (the server skips it while you type).
    const home = S.home
    const recent = home ? (home.used.length ? apps(home.used, "Recent").slice(0, 5) : apps(home.apps, "Most used").slice(0, 5)) : []
    const own = cmds.filter((c) => app && c.section === app.name)
    const rest = cmds.filter((c) => !(app && c.section === app.name) && !c.title.startsWith("Theme: "))
    const chosen = document.documentElement.dataset.theme
    const theme = chosen === "light" || chosen === "dark" ? chosen : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
    const themeRow = { section: "Actions", kind: "theme", value: theme === "dark" ? "light" : "dark", title: theme === "dark" ? "Switch to light" : "Switch to dark", glyph: theme === "dark" ? "sun" : "moon" }
    return own.concat(recent, rest, [themeRow])
  }
  const hits = cmds.map((c) => [c, score(c, q)]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).map(([c]) => c)
  const own = hits.filter((c) => app && c.section === app.name)
  const rest = hits.filter((c) => !(app && c.section === app.name))
  // The directory's search skips one-letter words: the apps already here whose names start with what's typed fill in.
  const searched = found && found.q === S.q.trim() ? found.apps : (S.rows || []).filter((r) => r.kind === "app").map((r) => r.app)
  const known = S.home ? S.home.used.concat(S.home.apps) : []
  const named = known.filter((a) => a.name.toLowerCase().startsWith(q) && !searched.some((b) => b.name === a.name))
  const matched = apps(searched.concat(named).filter((a, i, all) => all.findIndex((b) => b.name === a.name) === i), "Apps").slice(0, 8)
  // A command whose title starts with what's typed beats the apps; otherwise apps come first. Each section shows once, in that order.
  const strong = rest.filter((c) => score(c, q) >= 4)
  const weak = rest.filter((c) => score(c, q) < 4)
  const ordered = own.concat(strong, matched, weak)
  const sections = [...new Set(ordered.map((r) => r.section))]
  return sections.flatMap((name) => ordered.filter((r) => r.section === name))
}

function rowHtml(r, i) {
  const left = r.kind === "app" ? tile(r.app) : I[r.glyph]
  const sub = r.kind === "app" ? r.app.description : r.kind === "panel" ? panelValue(r.id) : ""
  const end = S.busy === i ? '<span class="busy" aria-label="Opening"></span>' : '<span class="enter">' + (r.kind === "go" || r.kind === "app" ? I.arrowRight : "") + "</span>"
  const tag = r.kind === "app" || r.kind === "go" ? 'a href="' + esc(r.href) + '"' : 'button type="button"'
  return "<" + tag + ' class="pal-row" role="option" id="pal-' + i + '" data-i="' + i + '" aria-selected="' + (i === S.at) + '">' + left + '<span class="t"><b>' + esc(r.title) + "</b>" + (sub ? "<span>" + sub + "</span>" : "") + '</span><span class="end">' + end + "</span></" + tag.split(" ")[0] + ">"
}

function panelValue(id) {
  const d = S.panel
  if (!d || !d.details) return ""
  const n = (x, one, many) => x + " " + (x === 1 ? one : many)
  if (id === "data") return n(d.details.collections.length, "collection", "collections")
  if (id === "history") return n(d.details.versions.length, "version", "versions")
  if (id === "logs") { const e = d.details.logs.filter((l) => l.level === "error").length; return e ? n(e, "error", "errors") : "No errors" }
  if (id === "stats") { const p = d.details.usage.windows["7"].people; return p ? n(p, "person", "people") + " this week" : "No opens this week" }
  if (id === "about") return d.live ? "Live " + esc(ago(d.live.at)) : "Not live yet"
  return ""
}

function render() {
  if (!dialog) return
  S.rows = rows()
  if (S.at >= S.rows.length) S.at = Math.max(0, S.rows.length - 1)
  const list = dialog.querySelector(".pal-list")
  let html = ""
  let section = null
  S.rows.forEach((r, i) => {
    if (r.section !== section) {
      section = r.section
      const head = r.tileOf ? tileOf(r.tileOf) : ""
      html += '<div class="pal-h" role="presentation">' + head + esc(section) + "</div>"
    }
    html += rowHtml(r, i)
  })
  const q = S.q.trim()
  list.innerHTML = html || (q && S.found && S.found.q === q ? '<p class="pal-none">No apps or pages match ' + esc(q) + '.</p>' : "")
  mark()
}

const tileOf = (name) => {
  const d = S.panel
  return d && d.color ? tile({ name, color: d.color, icon: d.icon }) : ""
}

// The row picked: shown, scrolled to, said to assistive technology, and previewed.
function mark(scroll = true) {
  for (const el of dialog.querySelectorAll(".pal-row")) {
    const on = Number(el.dataset.i) === S.at
    el.setAttribute("aria-selected", String(on))
    if (on && scroll) el.scrollIntoView({ block: "nearest" })
  }
  dialog.querySelector(".pal-q").setAttribute("aria-activedescendant", S.rows.length ? "pal-" + S.at : "")
  preview()
}

function preview() {
  const r = S.rows[S.at]
  const pane = dialog.querySelector(".pal-prev")
  if (!wide.matches) { pane.innerHTML = ""; return }
  // A row with nothing to preview shows its icon and name, so the pane, and the palette's size, never move.
  pane.innerHTML = !r ? "" : previewHtml(r) || '<div class="pal-blank">' + (r.kind === "app" ? tile(r.app) : I[r.glyph]) + esc(r.title) + "</div>"
}

function previewHtml(r) {
  if (r.kind === "app") {
    const a = r.app
    const shot = a.shot ? '<img class="light" alt="" src="' + esc(a.shot) + '"><img class="dark" alt="" src="' + esc(a.shot) + '&amp;theme=dark">' : '<div class="wait">' + esc(a.name.charAt(0).toUpperCase()) + "</div>"
    const meta = [["Made by", a.owner]].concat(typeof a.people === "number" ? [["Used by", a.people === 1 ? "1 person in 90 days" : a.people + " people in 90 days"]] : [], [["Live", a.updated ? ago(a.updated) : "Not live"]])
    return '<div class="pal-shot" style="--app:' + esc(a.color) + '">' + shot + "</div><h3>" + tile(a) + esc(a.name) + "</h3>" + (a.description ? "<p>" + esc(a.description) + "</p>" : "") +
      '<dl class="pal-meta">' + meta.map(([k, v]) => "<dt>" + k + "</dt><dd>" + esc(v) + "</dd>").join("") + "</dl>"
  }
  const d = S.panel
  if (r.kind !== "panel" || !d || !d.details) return ""
  const head = "<h3>" + I[r.glyph] + esc(r.title) + "</h3>"
  const lines = (items) => '<ul class="pal-lines">' + items.join("") + "</ul>"
  if (r.id === "data") return d.details.collections.length ? head + lines(d.details.collections.slice(0, 8).map((c) => "<li><b>" + esc(c.name) + "</b><span>" + c.docs + (c.docs === 1 ? " doc" : " docs") + "</span></li>")) : ""
  if (r.id === "history") {
    const vs = d.details.versions.slice().sort((x, y) => y.deployedAt.localeCompare(x.deployedAt)).slice(0, 6)
    return vs.length ? head + lines(vs.map((v) => "<li><b>" + esc(ago(v.deployedAt)) + (d.live && d.live.version === v.version ? " · Live" : "") + "</b><span>" + esc(v.by) + "</span></li>")) : ""
  }
  if (r.id === "logs") {
    const ls = d.details.logs.slice(-10)
    const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    return ls.length ? head + '<pre class="pal-log">' + ls.map((l) => '<span class="' + esc(l.level) + '">' + esc(time(l.at)) + " " + esc(l.message) + "</span>").join("\n") + "</pre>" : ""
  }
  if (r.id === "stats") {
    const w = d.details.usage.windows
    return head + '<dl class="pal-meta"><dt>This week</dt><dd>' + w["7"].people + " people · " + w["7"].opens + " opens</dd><dt>30 days</dt><dd>" + w["30"].people + " people · " + w["30"].opens + " opens</dd><dt>Function runs</dt><dd>" + w["30"].runs + (w["30"].failed ? " · " + w["30"].failed + " failed" : "") + "</dd></dl>"
  }
  if (r.id === "about") return head + (d.description ? "<p>" + esc(d.description) + "</p>" : "") + '<dl class="pal-meta"><dt>Owner</dt><dd>' + esc(d.owner.name || d.owner.email) + "</dd><dt>Live</dt><dd>" + (d.live ? esc(ago(d.live.at)) : "Not live yet") + "</dd></dl>"
  return ""
}

function run(r, newTab) {
  if (!r) return
  if (r.kind === "app" || r.kind === "go") {
    if (newTab) { window.open(r.href, "_blank", "noopener"); return }
    S.busy = S.rows.indexOf(r)
    render()
    location.href = r.href
    return
  }
  if (r.kind === "theme") { close(); if (window.openbeltTheme) window.openbeltTheme(r.value); return }
  if (r.kind === "panel") { close(); window.openbeltPanel && window.openbeltPanel(r.id); return }
  if (r.kind === "full") { close(); document.getElementById("name-open")?.click(); return }
  if (r.kind === "copy") { navigator.clipboard.writeText(location.href).then(() => { r.title = "Copied"; render(); setTimeout(close, 600) }); return }
}

// A page shown again from the back/forward cache keeps the palette as it was left: closed, and no row busy.
addEventListener("pageshow", () => { S.busy = null; close() })
addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); dialog && dialog.open ? close() : open(); return }
  if (e.key === "/" && !APP_FRAME() && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target instanceof Element && e.target.closest("input, select, textarea, [contenteditable]")) && document.querySelector("[data-palette]")) { e.preventDefault(); open() }
})
document.addEventListener("click", (e) => { const b = e.target instanceof Element && e.target.closest("[data-palette]"); if (b) { e.preventDefault(); open() } })
window.openbeltPalette = { open, close, app: APP }
label()
addEventListener("openbelt:swap", label)
`
