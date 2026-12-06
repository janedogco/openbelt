import { kbd } from "./format.js"
import { renderPreview } from "./preview.js"
import { buildListHtml, buildRows } from "./rows.js"

/**
 * @typedef {import("./format.js").PaletteRow} PaletteRow
 * @typedef {import("./format.js").PaletteState} PaletteState
 */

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

  const wide = matchMedia("(min-width: 900px)")

  /** @type {PaletteState} */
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

  const APP_FRAME = () => window.openbeltPalette?.app ?? null

  // Back in a frame, the keys go to the app's page again.
  const refocus = () => {
    const f = /** @type {HTMLIFrameElement | null} */ (document.querySelector(".frame iframe"))

    if (f && (document.activeElement === document.body || document.activeElement === null)) {
      f.focus()
      f.contentWindow?.focus()
    }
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
    renderPreview(dialog, S, wide, I)
  }

  function render() {
    if (!dialog) return

    const app = APP_FRAME()

    S.rows = buildRows(S, app, typos)

    if (S.at >= S.rows.length) S.at = Math.max(0, S.rows.length - 1)

    const list = /** @type {HTMLElement} */ (dialog.querySelector(".pal-list"))

    list.innerHTML = buildListHtml(S, app, I)
    mark()
  }

  // The workspace's apps for what's typed, and with nothing typed the ones you opened last; only the newest answer shows.
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let typing

  const PALETTE_TTL = 15000

  /** @type {Promise<any> | null} */
  let homeReq = null
  let homeAt = 0

  const fetchHomePalette = () => {
    if (homeReq && Date.now() - homeAt < PALETTE_TTL) return homeReq

    const req = fetch("/?palette=1", {
      cache: "no-store",
      headers: { accept: "application/json" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)

    homeReq = req
    homeAt = Date.now()
    void req.then((body) => {
      if (!body && homeReq === req) homeReq = null

      return undefined
    })

    return req
  }

  function ask() {
    clearTimeout(typing)
    const q = S.q.trim()
    const mine = ++S.asked

    typing = setTimeout(
      () => {
        const req = q
          ? fetch("/?palette=1&q=" + encodeURIComponent(q), {
              cache: "no-store",
              headers: { accept: "application/json" },
            }).then((r) => (r.ok ? r.json() : null))
          : fetchHomePalette()

        req.then(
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
      ;(window.openbeltPanelData
        ? window.openbeltPanelData()
        : fetch("/a/" + encodeURIComponent(app.name) + "/_panel", {
            headers: { accept: "application/json" },
          }).then((r) => (r.ok ? r.json() : null))
      ).then(
        (d) => {
          S.panel = d

          if (dialog?.open) render()

          return undefined
        },
        () => {},
      )
    }
  }

  function close() {
    if (dialog && dialog.open) dialog.close()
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
      if (dialog?.open) renderPreview(dialog, S, wide, I)
    })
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

  /** @param {Event} e */
  const warmPalette = (e) => {
    if (e.target instanceof Element && e.target.closest("[data-palette]")) {
      fetchHomePalette().catch(() => {})
    }
  }

  document.addEventListener("mouseover", warmPalette, { passive: true })
  document.addEventListener("focusin", warmPalette)
  document.addEventListener("pointerdown", warmPalette)
  document.addEventListener("click", (e) => {
    const b = e.target instanceof Element && e.target.closest("[data-palette]")

    if (b) {
      e.preventDefault()
      open()
    }
  })
  window.openbeltPalette = { open, close, app: APP }
  label()
  addEventListener("openbelt:swap", () => {
    homeReq = null
    label()
  })
}

init()
