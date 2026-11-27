{
  const data = JSON.parse(document.getElementById("data")?.textContent ?? "{}")
  const now = Date.now()

  const state = {
    q: String(data.q ?? ""),
    sort: String(data.sort ?? "people"),
    total: Number(data.total ?? 0),
    next: /** @type {number | null} */ (data.next ?? null),
  }

  const grid = document.getElementById("grid")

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

      const look = () => {
        fetch("/a/" + waitApp + "/_shot", { cache: "no-store" }).then(
          (r) => {
            if (r.ok) {
              el.innerHTML = __SHOT_HTML__
                .replaceAll("APP", waitApp)
                .replaceAll("NOW", String(Date.now()))

              return undefined
            }

            if (++tries < 40) setTimeout(look, 4000)

            return undefined
          },
          () => undefined,
        )
      }

      setTimeout(look, 4000)
    }
  }

  const asked = () => {
    const p = new URLSearchParams()

    if (data.tab === "apps") p.set("tab", "apps")

    if (data.mine) p.set("mine", "1")

    if (state.q.trim()) p.set("q", state.q.trim())

    if (state.sort !== "people") p.set("sort", state.sort)

    return p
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

    const clearEl = document.getElementById("clear")

    if (clearEl) clearEl.hidden = state.q.trim() === ""

    const none = document.getElementById("none")

    if (none) {
      none.hidden = state.total > 0

      // With nothing searched, an empty Yours has nothing to clear.
      const searched = state.q.trim() !== ""
      const noneQ = /** @type {HTMLElement | null} */ (none.querySelector(".none-q"))
      const noneMine = /** @type {HTMLElement | null} */ (none.querySelector(".none-mine"))

      if (noneQ) noneQ.hidden = !searched && Boolean(data.mine)

      if (noneMine) noneMine.hidden = searched || !data.mine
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

    return fetch("/?" + p, { cache: "no-store" })
      .then((r) => r.json())
      .then(
        (page) => {
          if (mine !== asking || !grid) return undefined

          // No apps left (the last one deleted) and no search: the empty boxed (how to start, the starters) is the server's to draw.
          if (page.total === 0 && !state.q) {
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

          state.total = page.total
          state.next = page.next

          const shown = asked().toString()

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

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let typing

  const changed = () => {
    clearTimeout(typing)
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

    const q = /** @type {HTMLInputElement | null} */ (document.getElementById("q"))

    if (q) q.value = ""
  }

  on(document, "click", (e) => {
    const target = e.target

    if (!(target instanceof Element)) return

    const t = /** @type {HTMLElement | null} */ (
      target.closest("[data-copy], [data-jumps], #clear, #clear-none, #more")
    )

    if (!t) return

    if (t.dataset.jumps !== undefined) {
      const row = document.querySelector(".jumps")

      if (!row) return

      const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 4

      row.scrollTo({ left: end ? 0 : row.scrollLeft + row.clientWidth * 0.8, behavior: "smooth" })

      return
    }

    if (t.dataset.copy) {
      navigator.clipboard?.writeText(t.dataset.copy).catch(() => {})
      copied(t)

      return
    }

    if (t.id === "more") {
      if (state.next !== null) load(state.next).catch(() => {})

      return
    }

    reset()
    changed()
  })

  // iOS shows :active only on a page that listens for touches.
  on(document, "touchstart", () => {}, { passive: true })

  const qInput = /** @type {HTMLInputElement | null} */ (document.getElementById("q"))

  qInput?.addEventListener("input", () => {
    state.q = qInput.value
    clearTimeout(typing)
    busy(true)
    typing = setTimeout(() => load(0), 150)
  })

  const sortSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById("sort"))

  sortSelect?.addEventListener("change", () => {
    state.sort = sortSelect.value
    changed()
  })
  on(window, "resize", () => render())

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

    if (kept && (arrived === "back_forward" || arrived === "reload")) {
      /** @returns {Promise<void>} */
      const more = () => {
        const had = grid?.children.length ?? 0

        return had < kept.cards && state.next !== null
          ? load(state.next).then(() => (grid && grid.children.length > had ? more() : undefined))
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
      if (typed) target?.blur()

      if (state.q) {
        reset()
        changed()
      }
    }
  })
  dated(document)
  marked(document)
  waits(document)

  // Capture: Add sits inside a starter's card or row, a link to its page, and adds instead of following it.
  on(
    document,
    "click",
    (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const add = /** @type {HTMLElement | null} */ (target.closest("[data-starter]"))

      if (!add) return

      e.preventDefault()
      e.stopPropagation()

      if (add.getAttribute("aria-busy") === "true") return

      const run = async () => {
        const error = document.getElementById("starter-error")

        add.setAttribute("aria-busy", "true")

        if (error) error.hidden = true

        try {
          const response = await fetch(
            "/_starters/" + encodeURIComponent(add.dataset.starter ?? ""),
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ form: data.form, app: add.dataset.as }),
            },
          )

          const said = await response.json().catch(() => ({}))

          if (!response.ok) throw new Error(said.error || "Couldn't add it. Try again.")

          location.href = said.url
        } catch (failed) {
          if (error) {
            error.textContent = failed instanceof Error ? failed.message : String(failed)
            error.hidden = false
          }

          add.removeAttribute("aria-busy")
        }
      }

      run().catch(() => {})
    },
    { capture: true },
  )

  // Change: what should change in an app, copied as a prompt for the person's own agent (OpenBelt runs none).
  const changeApp = /** @type {HTMLDialogElement | null} */ (document.getElementById("change-app"))

  if (changeApp) {
    const what = /** @type {HTMLTextAreaElement | HTMLInputElement | null} */ (
      document.getElementById("change-app-what")
    )

    const copy = /** @type {HTMLButtonElement | null} */ (
      document.getElementById("change-app-copy")
    )

    const label = copy?.querySelector("span")

    changeApp.addEventListener("click", (e) => {
      if (
        e.target === changeApp ||
        (e.target instanceof Element && e.target.closest("[data-close]"))
      ) {
        changeApp.close()
      }
    })

    if (what && copy && label) {
      what.addEventListener("input", () => {
        copy.disabled = what.value.trim() === ""
      })
      copy.addEventListener("click", () => {
        const askedText = what.value.trim().replace(/[.\s]+$/, "")

        if (!askedText) return

        const prompt =
          "Change the app " +
          data.changing +
          " in the " +
          data.workspace +
          " workspace on OpenBelt (" +
          data.mcp +
          "): " +
          askedText +
          ". Deploy it to a preview first and check it; I'll make it live from the app's panel."

        copy.setAttribute("aria-busy", "true")
        Promise.resolve(navigator.clipboard?.writeText(prompt))
          .then(
            () => {
              label.textContent = "Copied. Paste it into your agent"

              return undefined
            },
            () => {
              label.textContent = "Couldn't copy"

              return undefined
            },
          )
          .finally(() => {
            copy.removeAttribute("aria-busy")
            setTimeout(() => {
              label.textContent = "Copy prompt"
            }, 2400)
          })
      })
    }

    history.replaceState(history.state, "", location.pathname)
    changeApp.showModal()
    what?.focus()
  }

  // The Starters tab's search: every starter is on the page, so it filters them there (on a starter's page, the others).
  const starterSearch = /** @type {HTMLInputElement | null} */ (document.getElementById("sq"))

  starterSearch?.addEventListener("input", () => {
    const q = starterSearch.value.trim().toLowerCase()
    let shown = 0

    for (const card of document.querySelectorAll("main [data-find]")) {
      if (!(card instanceof HTMLElement)) continue

      card.hidden = q !== "" && !(card.dataset.find ?? "").includes(q)

      if (!card.hidden) shown++
    }

    const none = document.getElementById("no-starters")

    if (none) none.hidden = shown > 0
  })

  const dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById("connect"))

  if (dialog) {
    /** @param {string} name */
    const step = (name) => {
      for (const s of dialog.querySelectorAll("[data-step]")) {
        if (s instanceof HTMLElement) s.hidden = s.dataset.step !== name
      }
    }

    dialog.addEventListener("close", () => step("pick"))

    for (const opener of document.querySelectorAll("[data-open=connect]")) {
      opener.addEventListener("click", () => {
        changeApp?.close()
        step("pick")
        dialog.showModal()
      })
    }

    dialog.addEventListener("click", (e) => {
      if (
        e.target === dialog ||
        (e.target instanceof Element && e.target.closest("[data-close]"))
      ) {
        dialog.close()

        return
      }

      if (e.target instanceof Element && e.target.closest("[data-copy]")) {
        document.getElementById("step-connect")?.classList.add("done")
      }

      const to = e.target instanceof Element ? e.target.closest("[data-step-to]") : null

      if (to instanceof HTMLElement) step(to.dataset.stepTo ?? "")
    })
  }

  // The empty boxed (no apps yet) shows the first one an agent makes: it asks until there is one. Not the Starters tab, which has no grid either.
  if (document.querySelector(".start")) {
    const poll = () => {
      if (life.aborted) return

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

  // Each app's ⋯ opens the one menu, below the ⋯ (above it near the bottom), or as a sheet on a phone. Delete asks first.
  const menu = document.getElementById("app-menu")

  if (menu) {
    const scrim = /** @type {HTMLElement | null} */ (document.querySelector(".menu-scrim"))

    const confirmBox = /** @type {HTMLDialogElement | null} */ (
      document.getElementById("confirm-delete")
    )

    const sheet = () => matchMedia("(max-width: 560px)").matches

    const items = () =>
      [...menu.querySelectorAll('[role="menuitem"]')].flatMap((el) =>
        el instanceof HTMLElement && !el.hidden ? [el] : [],
      )

    /** @type {HTMLElement | null} */
    let opener = null

    /** @param {boolean} focus */
    const close = (focus) => {
      if (menu.hidden) return

      menu.hidden = true

      if (scrim) scrim.hidden = true

      opener?.setAttribute("aria-expanded", "false")

      if (focus) opener?.focus()
    }

    /**
     * @param {HTMLElement} button
     * @param {boolean} pointer
     */
    const open = (button, pointer) => {
      opener = button

      const name = button.dataset.more ?? ""
      const may = button.dataset.manage !== undefined

      menu.dataset.app = name

      const holder = /** @type {HTMLElement | null} */ (button.closest(".app, .copy"))
      const title = holder?.dataset.title || name
      const headB = menu.querySelector(".head b")

      if (headB) headB.textContent = title

      const headSpan = menu.querySelector(".head span")

      if (headSpan) {
        headSpan.textContent =
          holder?.dataset.about ?? holder?.querySelector(".about")?.textContent ?? ""
      }

      const aboutLink = /** @type {HTMLAnchorElement | null} */ (
        menu.querySelector('[data-act="about"]')
      )

      const openLink = /** @type {HTMLAnchorElement | null} */ (
        menu.querySelector('[data-act="open"]')
      )

      if (aboutLink) aboutLink.href = "/_apps/" + encodeURIComponent(name)

      if (openLink) openLink.href = location.origin + "/a/" + encodeURIComponent(name)

      const pinBtn = /** @type {HTMLElement | null} */ (menu.querySelector('[data-act="pin"]'))

      if (pinBtn) {
        const canPin = Boolean(data.form)
        const isPinned = window.openbeltPinned ? window.openbeltPinned().has(name) : false

        pinBtn.hidden = !canPin
        pinBtn.dataset.pinned = isPinned ? "1" : "0"

        const pinLabel = pinBtn.querySelector("span")

        if (pinLabel) pinLabel.textContent = isPinned ? "Unpin from sidebar" : "Pin to sidebar"
      }

      const deleteBtn = /** @type {HTMLElement | null} */ (
        menu.querySelector('[data-act="delete"]')
      )

      const sep = /** @type {HTMLElement | null} */ (menu.querySelector(".menu-sep"))

      if (deleteBtn) deleteBtn.hidden = !may

      if (sep) sep.hidden = !may

      menu.hidden = false

      if (scrim) scrim.hidden = false

      button.setAttribute("aria-expanded", "true")

      if (!sheet()) {
        const at = button.getBoundingClientRect()
        const size = menu.getBoundingClientRect()
        const below = at.bottom + 4 + size.height <= innerHeight - 8

        menu.style.top = (below ? at.bottom + 4 : Math.max(8, at.top - 4 - size.height)) + "px"
        menu.style.left =
          Math.max(8, Math.min(at.right - size.width, innerWidth - size.width - 8)) + "px"
      }

      ;(pointer ? menu : items()[0])?.focus({ preventScroll: true })
    }

    // Capture, so a ⋯ inside a card's link opens the menu instead of the app.
    on(
      document,
      "click",
      (e) => {
        const target = e.target

        if (!(target instanceof Element)) return

        const button = /** @type {HTMLElement | null} */ (target.closest(".card-more"))

        if (button) {
          e.preventDefault()
          e.stopPropagation()

          const again = button === opener && !menu.hidden

          close(false)

          if (!again) open(button, /** @type {MouseEvent} */ (e).detail > 0)

          return
        }

        if (!menu.hidden && !menu.contains(target)) close(false)
      },
      { capture: true },
    )
    menu.addEventListener("keydown", (e) => {
      const all = items()
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const i = active ? all.indexOf(active) : -1

      /** @type {Record<string, number>} */
      const steps = { ArrowDown: 1, ArrowUp: -1 }
      const step = steps[e.key]

      if (step) {
        e.preventDefault()
        all[
          i === -1 ? (step > 0 ? 0 : all.length - 1) : (i + step + all.length) % all.length
        ]?.focus()
      } else if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        close(true)
      } else if (e.key === "Tab") {
        close(false)
      }
    })
    on(
      window,
      "scroll",
      () => {
        if (!sheet()) close(false)
      },
      { passive: true },
    )
    on(window, "resize", () => close(false))

    const gone = confirmBox?.querySelector("h2 + p") ?? null
    const goes = gone?.textContent ?? ""

    /**
     * @param {string} name
     * @param {string} [stays]
     */
    const ask = (name, stays) => {
      if (!confirmBox) return

      confirmBox.dataset.app = name

      const heading = confirmBox.querySelector("h2")

      if (heading) heading.textContent = "Delete " + name + "?"

      if (gone) gone.textContent = stays ? goes + " " + stays : goes

      const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

      if (error) {
        error.hidden = true
        error.textContent = ""
      }

      confirmBox.showModal()

      const keepBtn = confirmBox.querySelector("[data-keep]")

      if (keepBtn instanceof HTMLElement) keepBtn.focus()
    }

    menu.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const t = /** @type {HTMLElement | null} */ (target.closest("[data-act]"))

      if (!t) return

      const name = menu.dataset.app ?? ""

      if (t.dataset.act === "open" || t.dataset.act === "about") {
        close(false)

        return
      }

      if (t.dataset.act === "pin") {
        if (t.getAttribute("aria-busy") === "true") return

        const next = t.dataset.pinned !== "1"

        window
          .openbeltTogglePin?.(name, next, t)
          .then((ok) => {
            if (ok) close(false)

            return undefined
          })
          .catch(() => {})

        return
      }

      if (t.dataset.act === "link") {
        navigator.clipboard
          ?.writeText(location.origin + "/a/" + encodeURIComponent(name))
          .catch(() => {})

        const label = t.querySelector("span")

        if (label) label.textContent = "Copied"

        setTimeout(() => {
          if (label) label.textContent = "Copy link"

          close(false)
        }, 700)

        return
      }

      if (t.dataset.act === "delete") {
        close(false)
        ask(name)
      }
    })

    // Capture, so Remove inside an added starter's link asks instead of opening the app.
    on(
      document,
      "click",
      (e) => {
        const target = e.target

        if (!(target instanceof Element)) return

        const remove = /** @type {HTMLElement | null} */ (target.closest("[data-remove]"))

        if (!remove) return

        e.preventDefault()
        e.stopPropagation()
        ask(remove.dataset.remove ?? "", remove.dataset.stays)
      },
      { capture: true },
    )
    confirmBox?.addEventListener("click", (e) => {
      const run = async () => {
        const box = confirmBox.getBoundingClientRect()

        const outside =
          e.target === confirmBox &&
          (e.clientX < box.left ||
            e.clientX > box.right ||
            e.clientY < box.top ||
            e.clientY > box.bottom)

        if (outside || (e.target instanceof Element && e.target.closest("[data-keep]"))) {
          confirmBox.close()

          return
        }

        const go = e.target instanceof Element ? e.target.closest("[data-confirm]") : null

        if (!go || go.getAttribute("aria-busy") === "true") return

        const name = confirmBox.dataset.app ?? ""
        const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

        go.setAttribute("aria-busy", "true")

        if (error) error.hidden = true

        try {
          const response = await fetch("/a/" + encodeURIComponent(name) + "/_delete", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ form: data.form }),
          })

          const said = await response.json().catch(() => ({}))

          if (!response.ok)
            throw new Error(said.error || "Couldn't delete " + name + ". Try again.")

          confirmBox.close()

          // On the Starters tab, the starter's card goes back to Add: the server's to draw.
          if (!grid) {
            location.reload()

            return
          }

          for (const el of document.querySelectorAll('.app[data-app="' + CSS.escape(name) + '"]')) {
            el.remove()
          }

          window.openbeltRefreshSidebar?.().catch(() => {})
          load(0).catch(() => {})
        } catch (failed) {
          if (error) {
            error.textContent = failed instanceof Error ? failed.message : String(failed)
            error.hidden = false
          }
        } finally {
          go.removeAttribute("aria-busy")
        }
      }

      run().catch(() => {})
    })
  }

  render()
}
