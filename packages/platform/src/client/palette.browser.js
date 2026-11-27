/**
 * @typedef {{
 *   readonly name: string
 *   readonly title?: string | null
 *   readonly color: string
 *   readonly icon?: string
 *   readonly description?: string
 *   readonly shot?: string
 *   readonly owner?: string
 *   readonly people?: number
 *   readonly updated?: string
 * }} PaletteAppEntry
 *
 * @typedef {{
 *   readonly q: string
 *   readonly apps: ReadonlyArray<PaletteAppEntry>
 *   readonly used: ReadonlyArray<PaletteAppEntry>
 *   readonly pages: ReadonlyArray<{ readonly name: string; readonly href: string; readonly glyph: string }>
 *   readonly switcher: string
 * }} PaletteSearchResult
 *
 * @typedef {{
 *   readonly color?: string
 *   readonly icon?: string
 *   readonly description?: string
 *   readonly owner: { readonly name?: string; readonly email: string }
 *   readonly live?: { readonly version: string; readonly at: string } | null
 *   readonly details?: {
 *     readonly collections: ReadonlyArray<{ readonly name: string; readonly docs: number }>
 *     readonly versions: ReadonlyArray<{ readonly version: string; readonly deployedAt: string; readonly by: string }>
 *     readonly logs: ReadonlyArray<{ readonly level: string; readonly at: string; readonly message: string }>
 *     readonly usage: {
 *       readonly windows: {
 *         readonly "7": { readonly people: number; readonly opens: number }
 *         readonly "30": { readonly people: number; readonly opens: number; readonly runs: number; readonly failed: number }
 *       }
 *     }
 *   }
 * }} PalettePanelData
 *
 * @typedef {{
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "app"
 *   readonly app: PaletteAppEntry
 *   title: string
 *   readonly href: string
 *   readonly words?: string
 * } | {
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "go"
 *   title: string
 *   readonly href: string
 *   readonly glyph: string
 *   readonly words?: string
 * } | {
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "panel"
 *   readonly id: string
 *   title: string
 *   readonly glyph: string
 *   readonly words?: string
 * } | {
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "theme"
 *   readonly value: string
 *   title: string
 *   readonly glyph: string
 *   readonly words?: string
 * } | {
 *   readonly section: string
 *   readonly tileOf?: string
 *   readonly kind: "full" | "copy"
 *   title: string
 *   readonly glyph: string
 *   readonly words?: string
 * }} PaletteRow
 */

{
  const init = () => {
    const APP = __PALETTE_APP__

    if (window.openbeltPalette) {
      window.openbeltPalette.app = APP

      return
    }

    const I = __PALETTE_ICONS__
    // The directory's own typo rule (words.ts), so a page's name forgives what an app's name does.
    const typos = __PALETTE_TYPOS__

    const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
    const keyName = mac ? '<span class="cmd">⌘</span>K' : "Ctrl K"

    const label = () => {
      for (const k of document.querySelectorAll("[data-palette-key]")) k.innerHTML = keyName
    }

    /** @type {Record<string, string>} */
    const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }

    /** @param {unknown} s */
    const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ESC_MAP[c] ?? c)

    const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })

    /** @type {ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]>} */
    const UNITS = [
      ["year", 31536000],
      ["month", 2592000],
      ["week", 604800],
      ["day", 86400],
      ["hour", 3600],
      ["minute", 60],
    ]

    /** @param {string | undefined} iso */
    const ago = (iso) => {
      if (!iso) return ""

      const s = (new Date(iso).getTime() - Date.now()) / 1000

      for (const [u, n] of UNITS) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u)

      return "just now"
    }

    const wide = matchMedia("(min-width: 900px)")

    /** @param {{ readonly name: string; readonly title?: string | null | undefined; readonly color: string; readonly icon?: string | undefined }} a */
    const tile = (a) =>
      '<span class="app-tile" style="--tile:' +
      esc(a.color) +
      '" aria-hidden="true">' +
      (a.icon || esc((a.title || a.name).charAt(0))) +
      "</span>"

    /** @param {string} k */
    const kbd = (k) => '<span class="kbd">' + k + "</span>"

    /**
     * @type {{
     *   q: string
     *   rows: PaletteRow[]
     *   at: number
     *   asked: number
     *   found: PaletteSearchResult | null
     *   home: PaletteSearchResult | null
     *   panel: PalettePanelData | null
     *   panelAsked: boolean
     *   busy: number | null
     * }}
     */
    const S = {
      q: "",
      rows: [],
      at: 0,
      asked: 0,
      found: null,
      home: null,
      panel: null,
      panelAsked: false,
      busy: null,
    }

    /** @type {HTMLDialogElement | null} */
    let dialog = null

    function draw() {
      dialog = document.createElement("dialog")
      dialog.className = "pal"
      dialog.setAttribute("aria-label", "Search")
      dialog.innerHTML =
        '<div class="pal-in">' +
        (I.search ?? "") +
        '<input class="pal-q" type="search" placeholder="Search apps and pages" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list"><span class="kbd">esc</span><button type="button" class="pal-cancel">Cancel</button></div>' +
        '<div class="pal-body"><div class="pal-list" id="pal-list" role="listbox"></div><div class="pal-prev" aria-live="polite"></div></div>' +
        '<div class="pal-foot"><span>' +
        kbd("↑") +
        kbd("↓") +
        "Move</span><span>" +
        kbd("↵") +
        "Open</span><span>" +
        kbd(mac ? '<span class="cmd">⌘</span>↵' : "Ctrl ↵") +
        "New tab</span></div>"
      document.body.append(dialog)
      const input = /** @type {HTMLInputElement} */ (dialog.querySelector(".pal-q"))

      input.addEventListener("input", () => {
        S.q = input.value
        S.at = 0
        ask()
        render()
      })
      input.addEventListener("keydown", (e) => {
        const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0

        if (step && S.rows.length) {
          e.preventDefault()
          S.at = (S.at + step + S.rows.length) % S.rows.length
          mark()

          return
        }

        const active = S.rows[S.at]

        if (e.key === "Enter" && active) {
          e.preventDefault()
          run(active, e.metaKey || e.ctrlKey)
        }
      })
      dialog.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !e.isComposing) {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      })
      dialog.querySelector(".pal-cancel")?.addEventListener("click", close)
      dialog.addEventListener("click", (e) => {
        if (e.target === dialog) {
          close()

          return
        }

        const row = e.target instanceof Element ? e.target.closest(".pal-row") : null

        if (!(row instanceof HTMLElement)) return

        e.preventDefault()
        const picked = S.rows[Number(row.dataset.i)]

        if (picked) run(picked, e.metaKey || e.ctrlKey)
      })
      dialog.addEventListener("mousemove", (e) => {
        const row = e.target instanceof Element ? e.target.closest(".pal-row") : null

        if (row instanceof HTMLElement && Number(row.dataset.i) !== S.at) {
          S.at = Number(row.dataset.i)
          mark(false)
        }
      })
      dialog.addEventListener("close", () => {
        S.busy = null

        if (APP_FRAME()) refocus()
      })
      wide.addEventListener("change", () => {
        if (dialog?.open) preview()
      })
    }

    const APP_FRAME = () => window.openbeltPalette?.app ?? null

    // Back in a frame, the keys go to the app's page again.
    const refocus = () => {
      const f = /** @type {HTMLIFrameElement | null} */ (document.querySelector(".frame iframe"))

      if (f && (document.activeElement === document.body || document.activeElement === null)) {
        f.focus()
        f.contentWindow?.focus()
      }
    }

    function open() {
      if (!dialog || !dialog.isConnected) draw()

      if (!dialog) return

      const input = /** @type {HTMLInputElement} */ (dialog.querySelector(".pal-q"))

      if (dialog.open) {
        input.select()

        return
      }

      S.q = ""
      S.at = 0
      S.found = null
      S.panel = null
      S.panelAsked = false
      input.value = ""
      const app = APP_FRAME()

      input.placeholder = app ? "Search " + app.name + ", apps and pages" : "Search apps and pages"
      dialog.showModal()
      input.focus()
      ask()
      render()
    }

    function close() {
      if (dialog && dialog.open) dialog.close()
    }

    // The workspace's apps for what's typed, and with nothing typed the ones you opened last; only the newest answer shows.
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let typing

    function ask() {
      clearTimeout(typing)
      const q = S.q.trim()
      const mine = ++S.asked

      typing = setTimeout(
        () => {
          fetch("/?palette=1" + (q ? "&q=" + encodeURIComponent(q) : ""), {
            cache: "no-store",
            headers: { accept: "application/json" },
          })
            .then((r) => (r.ok ? r.json() : null))
            .then(
              (body) => {
                if (mine !== S.asked || !body) return undefined

                S.found = body

                if (!q) S.home = body

                render()

                return undefined
              },
              () => {},
            )
        },
        q ? 70 : 0,
      )
      const app = APP_FRAME()

      if (app && app.panel && !S.panelAsked) {
        S.panelAsked = true
        fetch("/a/" + encodeURIComponent(app.name) + "/_panel", {
          headers: { accept: "application/json" },
        })
          .then((r) => (r.ok ? r.json() : null))
          .then(
            (d) => {
              S.panel = d

              if (dialog?.open) render()

              return undefined
            },
            () => {},
          )
      }
    }

    /** @type {ReadonlyArray<readonly [string, string, string]>} */
    const THEMES = [
      ["light", "Light", "sun"],
      ["dark", "Dark", "moon"],
      ["system", "System", "monitor"],
    ]

    // Every row that isn't an app: the app's own panel over a frame, the workspace's pages, the theme.
    function commands() {
      const app = APP_FRAME()
      const home = S.found || S.home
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

      go("Today", "/", "inbox", "home")
      go("Apps", "/?tab=apps", "grid", "all apps gallery")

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

    // How well a row matches what's typed: its title's start, a word's start, anywhere in it, its other words, then a word of its title, then
    // another, a typo or two away, as the directory allows (4 letters or more: one typo, 8 or more: two).
    /**
     * @param {PaletteRow} row
     * @param {string} q
     */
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
      /** @param {ReadonlyArray<string>} list */
      const near = (list) => list.some((w) => w.length >= 4 && typos(q, w, most) <= most)

      return near(words) ? 0.6 : near(others) ? 0.3 : 0
    }

    function rows() {
      const q = S.q.trim().toLowerCase()
      const found = S.found
      const app = APP_FRAME()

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

      const cmds = commands()
      const appSection = app ? app.title || app.name : null

      if (!q) {
        // The apps you use most (days used, the recent ones weighing more), or with none yet the ones most people use.
        // From the last answer to nothing typed: an answer to a search carries no "used" (the server skips it while you type).
        const home = S.home

        const recent = home
          ? home.used.length
            ? apps(home.used, "Recent").slice(0, 5)
            : apps(home.apps, "Most used").slice(0, 5)
          : []

        const own = cmds.filter((c) => appSection !== null && c.section === appSection)

        const rest = cmds.filter(
          (c) =>
            !(appSection !== null && c.section === appSection) && !c.title.startsWith("Theme: "),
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
        const s = score(c, q)

        if (s > 0) scored.push([c, s])
      }

      scored.sort((a, b) => b[1] - a[1])
      const hits = scored.map(([c]) => c)
      const own = hits.filter((c) => app && c.section === app.name)
      const rest = hits.filter((c) => !(app && c.section === app.name))

      // The directory's search skips one-letter words: the apps already here whose names start with what's typed fill in.
      /** @type {ReadonlyArray<PaletteAppEntry>} */
      const searched =
        found && found.q === S.q.trim()
          ? found.apps
          : S.rows.flatMap((r) => (r.kind === "app" ? [r.app] : []))

      const known = S.home ? S.home.used.concat(S.home.apps) : []

      const named = known.filter(
        (a) => a.name.toLowerCase().startsWith(q) && !searched.some((b) => b.name === a.name),
      )

      const matched = apps(
        searched.concat(named).filter((a, i, all) => all.findIndex((b) => b.name === a.name) === i),
        "Apps",
      ).slice(0, 8)

      // A command whose title starts with what's typed beats the apps; otherwise apps come first. Each section shows once, in that order.
      const strong = rest.filter((c) => score(c, q) >= 4)
      const weak = rest.filter((c) => score(c, q) < 4)
      const ordered = own.concat(strong, matched, weak)
      const sections = [...new Set(ordered.map((r) => r.section))]

      return sections.flatMap((name) => ordered.filter((r) => r.section === name))
    }

    /**
     * @param {PaletteRow} r
     * @param {number} i
     */
    function rowHtml(r, i) {
      const left = r.kind === "app" ? tile(r.app) : (I[r.glyph] ?? "")

      const sub =
        r.kind === "app" ? r.app.description || "" : r.kind === "panel" ? panelValue(r.id) : ""

      const end =
        S.busy === i
          ? '<span class="busy" aria-label="Opening"></span>'
          : '<span class="enter">' +
            (r.kind === "go" || r.kind === "app" ? (I.arrowRight ?? "") : "") +
            "</span>"

      const tag =
        r.kind === "app" || r.kind === "go"
          ? 'a href="' + esc(r.href) + '"'
          : 'button type="button"'

      return (
        "<" +
        tag +
        ' class="pal-row" role="option" id="pal-' +
        i +
        '" data-i="' +
        i +
        '" aria-selected="' +
        (i === S.at) +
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

    /** @param {string} id */
    function panelValue(id) {
      const d = S.panel

      if (!d || !d.details) return ""

      /**
       * @param {number} x
       * @param {string} one
       * @param {string} many
       */
      const n = (x, one, many) => x + " " + (x === 1 ? one : many)

      if (id === "data") return n(d.details.collections.length, "collection", "collections")

      if (id === "history") return n(d.details.versions.length, "version", "versions")

      if (id === "logs") {
        const e = d.details.logs.filter((l) => l.level === "error").length

        return e ? n(e, "error", "errors") : "No errors"
      }

      if (id === "stats") {
        const p = d.details.usage.windows["7"].people

        return p ? n(p, "person", "people") + " this week" : "No opens this week"
      }

      if (id === "about") return d.live ? "Live " + esc(ago(d.live.at)) : "Not live yet"

      return ""
    }

    function render() {
      if (!dialog) return

      S.rows = rows()

      if (S.at >= S.rows.length) S.at = Math.max(0, S.rows.length - 1)

      const list = /** @type {HTMLElement} */ (dialog.querySelector(".pal-list"))
      let html = ""
      /** @type {string | null} */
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

      list.innerHTML =
        html ||
        (q && S.found && S.found.q === q
          ? '<p class="pal-none">No apps or pages match ' + esc(q) + ".</p>"
          : "")
      mark()
    }

    /** @param {string} name */
    const tileOf = (name) => {
      const d = S.panel
      const app = APP_FRAME()

      return d && d.color ? tile({ name, title: app?.title, color: d.color, icon: d.icon }) : ""
    }

    // The row picked: shown, scrolled to, said to assistive technology, and previewed.
    function mark(scroll = true) {
      if (!dialog) return

      for (const el of dialog.querySelectorAll(".pal-row")) {
        if (!(el instanceof HTMLElement)) continue

        const on = Number(el.dataset.i) === S.at

        el.setAttribute("aria-selected", String(on))

        if (on && scroll) el.scrollIntoView({ block: "nearest" })
      }

      dialog
        .querySelector(".pal-q")
        ?.setAttribute("aria-activedescendant", S.rows.length ? "pal-" + S.at : "")
      preview()
    }

    function preview() {
      if (!dialog) return

      const r = S.rows[S.at]
      const pane = /** @type {HTMLElement} */ (dialog.querySelector(".pal-prev"))

      if (!wide.matches) {
        pane.innerHTML = ""

        return
      }

      // A row with nothing to preview shows its icon and name, so the pane, and the palette's size, never move.
      pane.innerHTML = !r
        ? ""
        : previewHtml(r) ||
          '<div class="pal-blank">' +
            (r.kind === "app" ? tile(r.app) : (I[r.glyph] ?? "")) +
            esc(r.title) +
            "</div>"
    }

    /** @param {PaletteRow} r */
    function previewHtml(r) {
      if (r.kind === "app") {
        const a = r.app
        const shown = a.title || a.name

        const shot = a.shot
          ? '<img class="light" alt="" src="' +
            esc(a.shot) +
            '"><img class="dark" alt="" src="' +
            esc(a.shot) +
            '&amp;theme=dark">'
          : '<div class="wait">' + esc(shown.charAt(0).toUpperCase()) + "</div>"

        /** @type {Array<readonly [string, string]>} */
        const baseMeta = [["Made by", a.owner ?? ""]]

        const meta = baseMeta.concat(
          typeof a.people === "number"
            ? [
                [
                  "Used by",
                  a.people === 1 ? "1 person in 90 days" : a.people + " people in 90 days",
                ],
              ]
            : [],
          [["Live", a.updated ? ago(a.updated) : "Not live"]],
        )

        return (
          '<div class="pal-shot" style="--app:' +
          esc(a.color) +
          '">' +
          shot +
          "</div><h3>" +
          tile(a) +
          esc(shown) +
          "</h3>" +
          (a.description ? "<p>" + esc(a.description) + "</p>" : "") +
          '<dl class="pal-meta">' +
          meta.map(([k, v]) => "<dt>" + k + "</dt><dd>" + esc(v) + "</dd>").join("") +
          "</dl>"
        )
      }

      const d = S.panel

      if (r.kind !== "panel" || !d || !d.details) return ""

      const head = "<h3>" + (I[r.glyph] ?? "") + esc(r.title) + "</h3>"
      /** @param {ReadonlyArray<string>} items */
      const lines = (items) => '<ul class="pal-lines">' + items.join("") + "</ul>"

      if (r.id === "data")
        return d.details.collections.length
          ? head +
              lines(
                d.details.collections
                  .slice(0, 8)
                  .map(
                    (c) =>
                      "<li><b>" +
                      esc(c.name) +
                      "</b><span>" +
                      c.docs +
                      (c.docs === 1 ? " doc" : " docs") +
                      "</span></li>",
                  ),
              )
          : ""

      if (r.id === "history") {
        const vs = d.details.versions
          .toSorted((x, y) => y.deployedAt.localeCompare(x.deployedAt))
          .slice(0, 6)

        return vs.length
          ? head +
              lines(
                vs.map(
                  (v) =>
                    "<li><b>" +
                    esc(ago(v.deployedAt)) +
                    (d.live && d.live.version === v.version ? " · Live" : "") +
                    "</b><span>" +
                    esc(v.by) +
                    "</span></li>",
                ),
              )
          : ""
      }

      if (r.id === "logs") {
        const ls = d.details.logs.slice(-10)

        /** @param {string} iso */
        const time = (iso) =>
          new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })

        return ls.length
          ? head +
              '<pre class="pal-log">' +
              ls
                .map(
                  (l) =>
                    '<span class="' +
                    esc(l.level) +
                    '">' +
                    esc(time(l.at)) +
                    " " +
                    esc(l.message) +
                    "</span>",
                )
                .join("\n") +
              "</pre>"
          : ""
      }

      if (r.id === "stats") {
        const w = d.details.usage.windows

        return (
          head +
          '<dl class="pal-meta"><dt>This week</dt><dd>' +
          w["7"].people +
          " people · " +
          w["7"].opens +
          " opens</dd><dt>30 days</dt><dd>" +
          w["30"].people +
          " people · " +
          w["30"].opens +
          " opens</dd><dt>Function runs</dt><dd>" +
          w["30"].runs +
          (w["30"].failed ? " · " + w["30"].failed + " failed" : "") +
          "</dd></dl>"
        )
      }

      if (r.id === "about")
        return (
          head +
          (d.description ? "<p>" + esc(d.description) + "</p>" : "") +
          '<dl class="pal-meta"><dt>Owner</dt><dd>' +
          esc(d.owner.name || d.owner.email) +
          "</dd><dt>Live</dt><dd>" +
          (d.live ? esc(ago(d.live.at)) : "Not live yet") +
          "</dd></dl>"
        )

      return ""
    }

    /**
     * @param {PaletteRow} r
     * @param {boolean} newTab
     */
    function run(r, newTab) {
      if (!r) return

      if (r.kind === "app" || r.kind === "go") {
        if (newTab) {
          window.open(r.href, "_blank", "noopener")

          return
        }

        if (window.openbeltNav?.(r.href)) {
          close()

          return
        }

        S.busy = S.rows.indexOf(r)
        render()
        location.href = r.href

        return
      }

      if (r.kind === "theme") {
        close()

        if (window.openbeltTheme) window.openbeltTheme(r.value).catch(() => {})

        return
      }

      if (r.kind === "panel") {
        close()

        if (window.openbeltPanel) window.openbeltPanel(r.id)

        return
      }

      if (r.kind === "full") {
        close()
        document.getElementById("name-open")?.click()

        return
      }

      if (r.kind === "copy") {
        navigator.clipboard
          .writeText(location.href)
          .then(() => {
            r.title = "Copied"
            render()
            setTimeout(close, 600)

            return undefined
          })
          .catch(() => {})
      }
    }

    // A page shown again from the back/forward cache keeps the palette as it was left: closed, and no row busy.
    addEventListener("pageshow", () => {
      S.busy = null
      close()
    })
    addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault()

        if (dialog && dialog.open) close()
        else open()

        return
      }

      if (
        e.key === "/" &&
        !APP_FRAME() &&
        !e.defaultPrevented &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !(
          e.target instanceof Element &&
          e.target.closest("input, select, textarea, [contenteditable]")
        ) &&
        document.querySelector("[data-palette]")
      ) {
        e.preventDefault()
        open()
      }
    })
    document.addEventListener("click", (e) => {
      const b = e.target instanceof Element && e.target.closest("[data-palette]")

      if (b) {
        e.preventDefault()
        open()
      }
    })
    window.openbeltPalette = { open, close, app: APP }
    label()
    addEventListener("openbelt:swap", label)
  }

  init()
}
