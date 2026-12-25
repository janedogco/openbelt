/**
 * @typedef {{
 *   readonly filter?: string | null
 *   readonly collection?: string | null
 *   readonly viewer?: string | null
 *   readonly form?: string | null
 *   readonly q?: string
 *   readonly sort?: string
 *   readonly category?: string | null
 *   readonly categoryLabels?: Record<string, string>
 *   readonly total?: number
 *   readonly next?: number | null
 *   readonly tab?: string
 *   readonly mine?: boolean
 *   readonly workspace?: string
 *   readonly origin?: string
 *   readonly mcp?: string
 *   readonly changing?: string | null
 * }} HomeGalleryData
 *
 * @typedef {{
 *   q: string
 *   sort: string
 *   category: string | null
 *   total: number
 *   next: number | null
 * }} HomeGalleryState
 *
 * @typedef {(
 *   target: EventTarget,
 *   type: string,
 *   listener: EventListenerOrEventListenerObject,
 *   options?: AddEventListenerOptions,
 * ) => void} PageListener
 */

/** @type {Record<string, string>} */
const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }

/** @param {string} t */
const esc = (t) => t.replace(/[&<>"]/g, (c) => entities[c] ?? c)

/**
 * @param {string} text
 * @param {string} q
 */
const mark = (text, q) => {
  const i = q ? text.toLowerCase().indexOf(q) : -1

  return i < 0
    ? esc(text)
    : esc(text.slice(0, i)) +
        "<mark>" +
        esc(text.slice(i, i + q.length)) +
        "</mark>" +
        esc(text.slice(i + q.length))
}

/**
 * @param {HomeGalleryData} data
 * @param {HomeGalleryState} state
 * @param {HTMLElement | null} grid
 * @param {AbortSignal  } [life]
 */
export const createGallery = (data, state, grid, life) => {
  const now = Date.now()
  /** @type {Record<string, string>} */
  const categoryLabels = data.categoryLabels ?? {}
  const GRID_TTL = 30000

  /**
   * @type {Map<
   *   string,
   *   { at: number; page: Promise<{ html: string; total: number; next: number | null }> }
   * >}
   */
  const gridCache = new Map()

  /** @param {string | undefined} iso */
  const ago = (iso) => {
    if (!iso) return "not live"

    const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000))

    return m < 1
      ? "just now"
      : m < 60
        ? m + "m"
        : m < 1440
          ? Math.round(m / 60) + "h"
          : m < 10080
            ? Math.round(m / 1440) + "d"
            : Math.round(m / 10080) + "w"
  }

  /** @param {ParentNode} root */
  const dated = (root) => {
    for (const el of root.querySelectorAll("[data-ago]")) {
      if (!(el instanceof HTMLElement) || !el.dataset.ago) continue

      const said = ago(el.dataset.ago)
      const verb = el.dataset.long || "updated"

      el.textContent =
        el.dataset.long === undefined
          ? said
          : said === "just now"
            ? verb + " just now"
            : verb + " " + said + " ago"
    }
  }

  /** @param {ParentNode} root */
  const marked = (root) => {
    const q = state.q.trim().toLowerCase()

    for (const el of root.querySelectorAll(".app")) {
      for (const part of el.querySelectorAll(".name > span, .about")) {
        part.innerHTML = mark(part.textContent ?? "", q)
      }
    }
  }

  /** @param {ParentNode} root */
  const waits = (root) => {
    for (const el of root.querySelectorAll(".picture[data-wait]")) {
      if (!(el instanceof HTMLElement)) continue

      const waitApp = el.dataset.wait ?? ""
      let tries = 0
      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null

      const stop = () => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
      }

      life?.addEventListener("abort", stop, { once: true })

      const look = () => {
        timer = null

        if (life?.aborted) return

        fetch("/a/" + waitApp + "/_shot", { cache: "no-store", signal: life ?? null }).then(
          (r) => {
            if (life?.aborted) return undefined

            if (r.ok) {
              const backgrounds = r.headers.get("x-openbelt-backgrounds")

              if (backgrounds) el.closest(".app")?.setAttribute("data-backgrounds", backgrounds)

              el.innerHTML = __SHOT_HTML__
                .replaceAll("APP", waitApp)
                .replaceAll("NOW", String(Date.now()))

              return undefined
            }

            if (++tries < 40) timer = setTimeout(look, 4000)

            return undefined
          },
          () => undefined,
        )
      }

      timer = setTimeout(look, 4000)
    }
  }

  /** Shortest-column masonry sizing for the editorial 4-column library grid. */
  const pack = () => {
    if (!grid || !grid.matches(".library-head + #grid")) return

    const cards = [...grid.querySelectorAll(":scope > .app.pictured")].filter(
      /** @returns {el is HTMLElement} */ (el) => el instanceof HTMLElement,
    )

    if (cards.length === 0) {
      grid.classList.remove("mosaic-packed")

      return
    }

    const gapY = matchMedia("(max-width: 740px)").matches ? 18 : 20
    const unit = 4

    grid.classList.add("mosaic-packed")

    const spans = cards.map((card) => Math.max(1, Math.ceil((card.offsetHeight + gapY) / unit)))

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i]

      if (card) card.style.gridRowEnd = `span ${spans[i] ?? 1}`
    }
  }

  if (grid && typeof ResizeObserver !== "undefined") {
    let lastWidth = grid.clientWidth

    const ro = new ResizeObserver(() => {
      if (!grid) return

      const width = grid.clientWidth

      if (width > 0 && width !== lastWidth) {
        lastWidth = width
        pack()
      }
    })

    ro.observe(grid)
    life?.addEventListener("abort", () => ro.disconnect(), { once: true })
  }

  if (grid && typeof MutationObserver !== "undefined") {
    const mo = new MutationObserver(() => pack())

    mo.observe(grid, { childList: true })
    life?.addEventListener("abort", () => mo.disconnect(), { once: true })
  }

  /**
   * @param {string | null} [category]
   * @param {string} [sort]
   * @param {string} [q]
   */
  const paramsFor = (category = state.category, sort = state.sort, q = state.q) => {
    const p = new URLSearchParams()

    if (data.collection) p.set("collection", data.collection)

    if (data.filter) p.set("filter", data.filter)

    if (data.mine) p.set("mine", "1")

    if (category) p.set("category", category)

    if (q.trim()) p.set("q", q.trim())

    if (sort !== "people") p.set("sort", sort)

    return p
  }

  const asked = () => paramsFor()

  /**
   * @param {URLSearchParams} p
   * @param {boolean} cacheable
   */
  const fetchGrid = (p, cacheable) => {
    const key = p.toString()

    if (cacheable) {
      const hit = gridCache.get(key)

      if (hit && Date.now() - hit.at < GRID_TTL) return hit.page
    }

    const page = fetch("/?" + key, { cache: "no-store", signal: life ?? null }).then((r) => {
      if (!r.ok) throw new Error("grid fetch failed")

      return r.json()
    })

    if (cacheable) {
      gridCache.set(key, { at: Date.now(), page })
      page.catch(() => {
        gridCache.delete(key)
      })
    }

    return page
  }

  /**
   * @param {string | null} category
   * @param {string} sort
   */
  const warm = (category, sort) => {
    if (state.q.trim() !== "") return

    const p = paramsFor(category, sort, "")

    p.set("grid", "1")
    fetchGrid(p, true).catch(() => {})
  }

  const clearCache = () => {
    gridCache.clear()
  }

  // The server finds, sorts and pages (a workspace can have thousands of apps); each change asks it again, and only the newest answer shows.
  let asking = 0

  // The grid says it's busy (aria-busy) from a change until its answer shows: for assistive technology, and for checks to wait on.
  /** @param {boolean} active */
  const busy = (active) => {
    if (!grid) return

    if (active) grid.setAttribute("aria-busy", "true")
    else grid.removeAttribute("aria-busy")
  }

  const render = () => {
    if (!grid) return

    const searched = state.q.trim() !== ""
    const categorized = Boolean(state.category)
    const clearEl = document.getElementById("clear")

    if (clearEl) clearEl.hidden = !searched

    for (const link of document.querySelectorAll("[data-library-filter]")) {
      if (!(link instanceof HTMLAnchorElement)) continue
      const url = new URL(link.href)

      if (searched) url.searchParams.set("q", state.q)
      else url.searchParams.delete("q")
      link.href = url.href
    }

    const sectionHead = document.getElementById("section-head")
    const sectionTitle = document.getElementById("section-title")
    const scopeLabel = document.getElementById("scope-label")
    const catLabel = state.category ? categoryLabels[state.category] : undefined

    if (sectionTitle) {
      sectionTitle.textContent = catLabel ?? (data.mine ? "Your apps" : "All apps")
    }

    if (scopeLabel) {
      scopeLabel.textContent = catLabel ?? (data.mine ? "Yours" : "All apps")
    }

    for (const btn of document.querySelectorAll("[data-cat-pick]")) {
      if (!(btn instanceof HTMLElement)) continue

      const pick = btn.dataset.catPick || null
      const active = !data.mine && pick === state.category

      if (btn.getAttribute("role") === "menuitemradio") {
        btn.setAttribute("aria-checked", active ? "true" : "false")
        btn.classList.toggle("is-active", active)
      } else {
        btn.setAttribute("aria-current", active ? "true" : "false")
      }
    }

    const sortLabel = document.getElementById("sort-label")

    for (const btn of document.querySelectorAll("[data-sort-pick]")) {
      if (!(btn instanceof HTMLElement)) continue

      const active = btn.dataset.sortPick === state.sort

      btn.setAttribute("aria-checked", active ? "true" : "false")
      btn.classList.toggle("is-active", active)

      if (active && sortLabel) {
        const label = btn.querySelector(".sort-lbl")?.textContent

        if (label) sortLabel.textContent = label
      }
    }

    const canSort = state.total > 1
    const sortWrap = document.getElementById("sort-wrap")

    if (sortWrap) sortWrap.hidden = !canSort

    const showSectionTitle = categorized

    if (sectionTitle) sectionTitle.hidden = !showSectionTitle

    if (sectionHead) {
      sectionHead.hidden = !showSectionTitle && !canSort
      sectionHead.classList.toggle("sh-desk", categorized)
    }

    const rail = /** @type {HTMLElement | null} */ (document.querySelector(".starters-rail"))

    if (rail) rail.hidden = searched || categorized

    const none = document.getElementById("none")

    if (none) {
      none.hidden = state.total > 0

      // With nothing searched or filtered, an empty Yours has nothing to clear.
      const noneQ = /** @type {HTMLElement | null} */ (none.querySelector(".none-q"))
      const noneMine = /** @type {HTMLElement | null} */ (none.querySelector(".none-mine"))

      if (noneQ) noneQ.hidden = !searched && !categorized && Boolean(data.mine)

      if (noneMine) noneMine.hidden = searched || categorized || !data.mine
    }

    const countEl = document.getElementById("count")

    if (countEl) countEl.textContent = String(state.total)

    const moreEl = document.getElementById("more")

    if (moreEl) moreEl.hidden = state.next === null
  }

  /** @param {number} from */
  const load = (from) => {
    const mine = ++asking

    busy(true)

    const p = asked()

    p.set("grid", "1")

    if (from) p.set("from", String(from))

    return fetchGrid(p, from === 0 && state.q.trim() === "").then(
      (page) => {
        if (mine !== asking || !grid) return undefined

        // No apps left (the last one deleted) and no filter: the empty boxed (how to start, the starters) is the server's to draw.
        if (
          page.total === 0 &&
          !state.q &&
          !state.category &&
          !data.filter &&
          !data.mine &&
          !data.collection
        ) {
          window.openbeltPersistUndo?.()
          location.reload()

          return undefined
        }

        const got = document.createElement("template")

        got.innerHTML = page.html
        dated(got.content)
        marked(got.content)
        waits(got.content)

        if (from) grid.append(got.content)
        else grid.replaceChildren(got.content)

        pack()

        state.total = page.total
        state.next = page.next

        const shown = asked().toString()

        if (!document.querySelector("dialog.launcher"))
          history.replaceState(history.state, "", shown ? "?" + shown : location.pathname)
        busy(false)
        render()

        return undefined
      },
      () => {
        if (mine === asking) busy(false)

        return undefined
      },
    )
  }

  const changed = () => {
    load(0).catch(() => {})
  }

  /** @type {WeakMap<HTMLElement, ReturnType<typeof setTimeout>>} */
  const copyTimers = new WeakMap()

  /** @param {HTMLElement} button */
  const copied = (button) => {
    button.dataset.was ??= button.innerHTML
    button.innerHTML = __ICON_CHECK__ + ((button.textContent ?? "").trim() === "" ? "" : "Copied")
    clearTimeout(copyTimers.get(button))
    copyTimers.set(
      button,
      setTimeout(() => {
        button.innerHTML = button.dataset.was ?? ""
      }, 1400),
    )
  }

  const reset = () => {
    state.q = ""
    state.category = null

    const q = /** @type {HTMLInputElement | null} */ (document.getElementById("q"))

    if (q) q.value = ""
  }

  return { dated, marked, waits, render, pack, load, changed, copied, reset, warm, clearCache }
}
