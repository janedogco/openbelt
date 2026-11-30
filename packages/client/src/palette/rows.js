import { esc, panelValue, tile } from "./format.js"

/**
 * @typedef {import("./format.js").PaletteAppEntry} PaletteAppEntry
 * @typedef {import("./format.js").PaletteRow} PaletteRow
 * @typedef {import("./format.js").PaletteState} PaletteState
 */

/** @type {ReadonlyArray<readonly [string, string, string]>} */
const THEMES = [
  ["light", "Light", "sun"],
  ["dark", "Dark", "moon"],
  ["system", "System", "monitor"],
]

/**
 * Every row that isn't an app: the app's own panel over a frame, the workspace's pages, the theme.
 * @param {PaletteState} state
 * @param {OpenBeltPaletteApp | null} app
 */
const commands = (state, app) => {
  const home = state.found || state.home
  /** @type {PaletteRow[]} */
  const list = []

  if (app) {
    const here = { section: app.title || app.name, tileOf: app.name }

    /**
     * @param {string} id
     * @param {string} title
     * @param {string} glyph
     * @param {string} words
     */
    const panel = (id, title, glyph, words) =>
      list.push({ ...here, kind: "panel", id, title, glyph, words })

    if (app.panel) panel("about", "About", "info", "details owner description")

    if (app.panel && app.manage) {
      panel("stats", "Stats", "activity", "usage people opens analytics")
      panel("history", "History", "history", "versions deploys rollback live")
      panel("data", "Data", "database", "collections documents docs")
      panel("logs", "Logs", "fileText", "errors console")
      list.push({
        ...here,
        kind: "panel",
        id: "who",
        title: "Who can view it",
        glyph: "lock",
        words: "share public private access",
      })
    }

    list.push({
      ...here,
      kind: "full",
      title: "Fullscreen",
      glyph: "maximize",
      words: "new tab open",
    })
    list.push({
      ...here,
      kind: "copy",
      title: "Copy link",
      glyph: "link",
      words: "share url address",
    })
  }

  /**
   * @param {string} title
   * @param {string} href
   * @param {string} glyph
   * @param {string} words
   */
  const go = (title, href, glyph, words) =>
    list.push({ section: "Go to", kind: "go", title, href, glyph, words })

  go("Apps", "/", "grid", "home all apps gallery")

  for (const p of home ? home.pages : []) go(p.name, p.href, p.glyph, "settings")

  go("Settings", "/settings", "settings", "preferences you")

  if (home)
    list.push({
      section: "Actions",
      kind: "go",
      title: "Switch workspace",
      href: home.switcher,
      glyph: "arrowLeftRight",
      words: "workspace change",
    })

  for (const [value, name, glyph] of THEMES)
    list.push({
      section: "Actions",
      kind: "theme",
      value,
      title: "Theme: " + name,
      glyph,
      words: "appearance mode",
    })

  return list
}

/**
 * How well a row matches what's typed: its title's start, a word's start, anywhere in it, its other words, then a word of its title, then
 * another, a typo or two away, as the directory allows (4 letters or more: one typo, 8 or more: two).
 * @param {PaletteRow} row
 * @param {string} q
 * @param {(a: string, b: string, max: number) => number} typos
 */
const score = (row, q, typos) => {
  const t = row.title.toLowerCase()

  if (t.startsWith(q)) return 4

  const words = t.split(/[\s:]+/)

  if (words.some((w) => w.startsWith(q))) return 3

  if (t.includes(q)) return 2

  const others = (row.words || "").split(" ")

  if (others.some((w) => w.startsWith(q))) return 1

  if (q.length < 4 || /[0-9\s]/.test(q)) return 0

  const most = q.length >= 8 ? 2 : 1
  /** @param {ReadonlyArray<string>} list */
  const near = (list) => list.some((w) => w.length >= 4 && typos(q, w, most) <= most)

  return near(words) ? 0.6 : near(others) ? 0.3 : 0
}

/**
 * @param {PaletteState} state
 * @param {OpenBeltPaletteApp | null} app
 * @param {(a: string, b: string, max: number) => number} typos
 * @returns {PaletteRow[]}
 */
export const buildRows = (state, app, typos) => {
  const q = state.q.trim().toLowerCase()
  const found = state.found

  /**
   * @param {ReadonlyArray<PaletteAppEntry>} list
   * @param {string} section
   * @returns {PaletteRow[]}
   */
  const apps = (list, section) => {
    /** @type {PaletteRow[]} */
    const out = []

    for (const a of list) {
      if (!app || a.name !== app.name)
        out.push({
          section,
          kind: "app",
          app: a,
          title: a.title || a.name,
          href: "/a/" + encodeURIComponent(a.name),
          ...(a.title ? { words: a.name } : {}),
        })
    }

    return out
  }

  const cmds = commands(state, app)
  const appSection = app ? app.title || app.name : null

  if (!q) {
    // The apps you use most (days used, the recent ones weighing more), or with none yet the ones most people use.
    // From the last answer to nothing typed: an answer to a search carries no "used" (the server skips it while you type).
    const home = state.home

    const recent = home
      ? home.used.length
        ? apps(home.used, "Recent").slice(0, 5)
        : apps(home.apps, "Most used").slice(0, 5)
      : []

    const own = cmds.filter((c) => appSection !== null && c.section === appSection)

    const rest = cmds.filter(
      (c) => !(appSection !== null && c.section === appSection) && !c.title.startsWith("Theme: "),
    )

    const chosen = document.documentElement.dataset.theme

    const theme =
      chosen === "light" || chosen === "dark"
        ? chosen
        : matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light"

    /** @type {PaletteRow} */
    const themeRow = {
      section: "Actions",
      kind: "theme",
      value: theme === "dark" ? "light" : "dark",
      title: theme === "dark" ? "Switch to light" : "Switch to dark",
      glyph: theme === "dark" ? "sun" : "moon",
    }

    return own.concat(recent, rest, [themeRow])
  }

  /** @type {Array<readonly [PaletteRow, number]>} */
  const scored = []

  for (const c of cmds) {
    const s = score(c, q, typos)

    if (s > 0) scored.push([c, s])
  }

  scored.sort((a, b) => b[1] - a[1])
  const hits = scored.map(([c]) => c)
  const own = hits.filter((c) => app && c.section === app.name)
  const rest = hits.filter((c) => !(app && c.section === app.name))

  // The directory's search skips one-letter words: the apps already here whose names start with what's typed fill in.
  /** @type {ReadonlyArray<PaletteAppEntry>} */
  const searched =
    found && found.q === state.q.trim()
      ? found.apps
      : state.rows.flatMap((r) => (r.kind === "app" ? [r.app] : []))

  const known = state.home ? state.home.used.concat(state.home.apps) : []

  const named = known.filter(
    (a) => a.name.toLowerCase().startsWith(q) && !searched.some((b) => b.name === a.name),
  )

  const matched = apps(
    searched.concat(named).filter((a, i, all) => all.findIndex((b) => b.name === a.name) === i),
    "Apps",
  ).slice(0, 8)

  // A command whose title starts with what's typed beats the apps; otherwise apps come first. Each section shows once, in that order.
  const strong = rest.filter((c) => score(c, q, typos) >= 4)
  const weak = rest.filter((c) => score(c, q, typos) < 4)
  const ordered = own.concat(strong, matched, weak)
  const sections = [...new Set(ordered.map((r) => r.section))]

  return sections.flatMap((name) => ordered.filter((r) => r.section === name))
}

/**
 * @param {PaletteState} state
 * @param {OpenBeltPaletteApp | null} app
 * @param {Record<string, string>} icons
 */
export const buildListHtml = (state, app, icons) => {
  /** @param {string} name */
  const tileOf = (name) => {
    const d = state.panel

    return d && d.color ? tile({ name, title: app?.title, color: d.color, icon: d.icon }) : ""
  }

  /**
   * @param {PaletteRow} r
   * @param {number} i
   */
  const rowHtml = (r, i) => {
    const left = r.kind === "app" ? tile(r.app) : (icons[r.glyph] ?? "")

    const sub =
      r.kind === "app"
        ? r.app.description || ""
        : r.kind === "panel"
          ? panelValue(state.panel, r.id)
          : ""

    const end =
      state.busy === i
        ? '<span class="busy" aria-label="Opening"></span>'
        : '<span class="enter">' +
          (r.kind === "go" || r.kind === "app" ? (icons.arrowRight ?? "") : "") +
          "</span>"

    const tag =
      r.kind === "app" || r.kind === "go" ? 'a href="' + esc(r.href) + '"' : 'button type="button"'

    return (
      "<" +
      tag +
      ' class="pal-row" role="option" id="pal-' +
      i +
      '" data-i="' +
      i +
      '" aria-selected="' +
      (i === state.at) +
      '">' +
      left +
      '<span class="t"><b>' +
      esc(r.title) +
      "</b>" +
      (sub ? "<span>" + sub + "</span>" : "") +
      '</span><span class="end">' +
      end +
      "</span></" +
      (tag.split(" ")[0] ?? "button") +
      ">"
    )
  }

  let html = ""
  /** @type {string | null} */
  let section = null

  state.rows.forEach((r, i) => {
    if (r.section !== section) {
      section = r.section
      const head = r.tileOf ? tileOf(r.tileOf) : ""

      html += '<div class="pal-h" role="presentation">' + head + esc(section) + "</div>"
    }

    html += rowHtml(r, i)
  })

  const q = state.q.trim()

  return (
    html ||
    (q && state.found && state.found.q === q
      ? '<p class="pal-none">No apps or pages match ' + esc(q) + ".</p>"
      : "")
  )
}
