import { bindDialogs } from "./dialogs.js"
import { bindAppMenu } from "./menu.js"
import { createGallery } from "./render.js"

/**
 * @typedef {import("./render.js").HomeGalleryData} HomeGalleryData
 * @typedef {import("./render.js").HomeGalleryState} HomeGalleryState
 * @typedef {import("./render.js").PageListener} PageListener
 */

const life = window.openbeltPage?.signal

/** @type {PageListener} */
const on = (target, type, listener, options) =>
  target.addEventListener(type, listener, life ? { ...options, signal: life } : options)

/** @type {HomeGalleryData} */
const data = JSON.parse(document.getElementById("data")?.textContent ?? "{}")

/** @type {HomeGalleryState} */
const state = {
  q: data.q ?? "",
  sort: data.sort ?? "people",
  category: data.category ?? null,
  total: data.total ?? 0,
  next: data.next ?? null,
}

const grid = document.getElementById("grid")

const gallery = createGallery(data, state, grid, life)

const scopeBtn = document.getElementById("scope-btn")

const scopeMenu = document.getElementById("scope-menu")

const sortBtn = document.getElementById("sort-btn")

const sortMenu = document.getElementById("sort-menu")

/** @param {boolean} open */
const setScopeOpen = (open) => {
  if (!scopeBtn || !scopeMenu) return

  if (open) setSortOpen(false)

  scopeMenu.hidden = !open
  scopeBtn.setAttribute("aria-expanded", String(open))
}

/** @param {HTMLElement} menu */
const menuItems = (menu) =>
  [...menu.querySelectorAll('[role="menuitemradio"]')].filter(
    /** @returns {el is HTMLElement} */
    (el) => el instanceof HTMLElement && !el.hidden,
  )

/**
 * @param {boolean} open
 * @param {"first" | "last" | "checked"} [focusAt]
 */
const setSortOpen = (open, focusAt) => {
  if (!sortBtn || !sortMenu) return

  if (open && scopeMenu && !scopeMenu.hidden) {
    scopeMenu.hidden = true
    scopeBtn?.setAttribute("aria-expanded", "false")
  }

  sortMenu.hidden = !open
  sortBtn.setAttribute("aria-expanded", String(open))

  if (!open || !focusAt) return

  const items = menuItems(sortMenu)

  const target =
    focusAt === "last"
      ? items.at(-1)
      : focusAt === "checked"
        ? (items.find((el) => el.getAttribute("aria-checked") === "true") ?? items[0])
        : items[0]

  target?.focus()
}

scopeBtn?.addEventListener("click", (e) => {
  e.stopPropagation()
  setScopeOpen(Boolean(scopeMenu?.hidden))
})

sortBtn?.addEventListener("click", (e) => {
  e.stopPropagation()
  setSortOpen(Boolean(sortMenu?.hidden), e.detail === 0 ? "checked" : undefined)
})

sortBtn?.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault()
    setSortOpen(true, e.key === "ArrowUp" ? "last" : "first")
  }
})

sortMenu?.addEventListener("keydown", (e) => {
  const items = menuItems(sortMenu)

  if (items.length === 0) return

  const index = items.indexOf(/** @type {HTMLElement} */ (document.activeElement))

  if (e.key === "ArrowDown") {
    e.preventDefault()
    items[(index + 1) % items.length]?.focus()
  } else if (e.key === "ArrowUp") {
    e.preventDefault()
    items[(index - 1 + items.length) % items.length]?.focus()
  } else if (e.key === "Home") {
    e.preventDefault()
    items[0]?.focus()
  } else if (e.key === "End") {
    e.preventDefault()
    items.at(-1)?.focus()
  }
})

on(document, "click", (e) => {
  const target = e.target

  if (!(target instanceof Element)) return

  if (
    scopeMenu &&
    !scopeMenu.hidden &&
    !scopeMenu.contains(target) &&
    !scopeBtn?.contains(target)
  ) {
    setScopeOpen(false)
  }

  if (sortMenu && !sortMenu.hidden && !sortMenu.contains(target) && !sortBtn?.contains(target)) {
    setSortOpen(false)
  }

  const t = /** @type {HTMLElement | null} */ (
    target.closest("[data-copy], [data-cat-pick], [data-sort-pick], #clear, #clear-none, #more")
  )

  if (!t) return

  if (t.dataset.sortPick !== undefined) {
    setSortOpen(false)

    const nextSort = t.dataset.sortPick

    if (!nextSort || state.sort === nextSort) return

    state.sort = nextSort
    gallery.render()
    gallery.changed()

    return
  }

  if (t.dataset.catPick !== undefined) {
    setScopeOpen(false)

    const nextCat = t.dataset.catPick || null

    if (data.mine) {
      const href = nextCat ? "/?category=" + encodeURIComponent(nextCat) : "/"

      if (!window.openbeltNav?.(href)) location.href = href

      return
    }

    if (state.category === nextCat) return

    state.category = nextCat
    gallery.render()
    gallery.changed()

    return
  }

  if (t.dataset.copy) {
    navigator.clipboard?.writeText(t.dataset.copy).catch(() => {})
    gallery.copied(t)

    return
  }

  if (t.id === "more") {
    if (state.next !== null) gallery.load(state.next).catch(() => {})

    return
  }

  gallery.reset()
  gallery.changed()
})

/** @param {Event} e */
const warmFilter = (e) => {
  if (data.mine || !grid) return

  const target = e.target

  if (!(target instanceof Element)) return

  const btn = /** @type {HTMLElement | null} */ (
    target.closest("[data-cat-pick], [data-sort-pick]")
  )

  if (!btn) return

  if (btn.dataset.catPick !== undefined) {
    const nextCat = btn.dataset.catPick || null

    if (nextCat !== state.category) gallery.warm(nextCat, state.sort)
  } else if (btn.dataset.sortPick) {
    const nextSort = btn.dataset.sortPick

    if (nextSort !== state.sort) gallery.warm(state.category, nextSort)
  }
}

on(document, "mouseover", warmFilter, { passive: true })

on(document, "focusin", warmFilter)

// iOS shows :active only on a page that listens for touches.
on(document, "touchstart", () => {}, { passive: true })

on(window, "resize", () => gallery.render())

{
  // Back from an app: the back/forward cache restores the page as it was; when the browser loads it again instead (or on
  // a reload), the place kept here (where the page was scrolled, how many cards Show more had loaded) is put back.
  history.scrollRestoration = "manual"
  on(window, "pagehide", () => {
    history.replaceState(
      { ...history.state, gallery: { y: scrollY, cards: grid?.children.length ?? 0 } },
      "",
    )
  })

  const navEntry = /** @type {PerformanceNavigationTiming | undefined} */ (
    performance.getEntriesByType("navigation")[0]
  )

  const arrived = navEntry?.type
  const kept = history.state?.gallery
  const popped = window.openbeltPop === true

  window.openbeltPop = false

  if (kept && (arrived === "back_forward" || arrived === "reload" || popped)) {
    /** @returns {Promise<void>} */
    const more = () => {
      const had = grid?.children.length ?? 0

      return had < kept.cards && state.next !== null
        ? gallery
            .load(state.next)
            .then(() => (grid && grid.children.length > had ? more() : undefined))
        : Promise.resolve()
    }

    more()
      .then(() => {
        scrollTo(0, kept.y)

        return undefined
      })
      .catch(() => {})
  }

  // A page shown again from a cache may be for someone who has since signed out or in: it loads again if so.
  const recheck = () =>
    fetch("/_me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (who) => {
          if ((who?.email ?? null) !== data.viewer) location.reload()

          return undefined
        },
        () => undefined,
      )

  on(window, "pageshow", (e) => {
    if (/** @type {PageTransitionEvent} */ (e).persisted) recheck().catch(() => {})
  })

  if (arrived === "back_forward") recheck().catch(() => {})
}

on(document, "keydown", (e) => {
  const event = /** @type {KeyboardEvent} */ (e)
  const target = event.target instanceof HTMLElement ? event.target : null
  const typed = Boolean(target?.matches("input, select, textarea"))

  // Apps and the starters search their own box; elsewhere / opens ⌘K (palette.ts).
  const box = /** @type {HTMLElement | null} */ (document.querySelector("#q, #sq"))

  if (event.key === "/" && !typed && box) {
    event.preventDefault()
    box.focus()
  }

  if (event.key === "Escape") {
    if (sortMenu && !sortMenu.hidden) {
      setSortOpen(false)
      sortBtn?.focus()

      return
    }

    if (scopeMenu && !scopeMenu.hidden) {
      setScopeOpen(false)
      scopeBtn?.focus()

      return
    }

    if (typed) target?.blur()

    if (state.q) {
      gallery.reset()
      gallery.changed()
    }
  }
})

gallery.dated(document)

gallery.marked(document)

gallery.waits(document)

bindDialogs(data, on)

// The empty boxed (no apps yet) shows the first one an agent makes: it asks until there is one. Not the Starters tab, which has no grid either.
if (document.querySelector(".start")) {
  const poll = () => {
    if (life?.aborted) return

    fetch("/?grid=1", { cache: "no-store" })
      .then((r) => r.json())
      .then(
        (s) => {
          if (s.total > 0) location.reload()
          else setTimeout(poll, 3000)

          return undefined
        },
        () => {
          setTimeout(poll, 3000)

          return undefined
        },
      )
  }

  setTimeout(poll, 3000)
}

bindAppMenu(data, grid, gallery.load, on, gallery.clearCache)

gallery.render()
