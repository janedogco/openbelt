{
  const PAGE = 40

  /** @param {number} n */
  const fmt = (n) => n.toLocaleString("en-US")

  /** @param {string} iso */
  const ago = (iso) => {
    const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000)

    return days < 1
      ? "today"
      : days === 1
        ? "yesterday"
        : days < 30
          ? days + " days ago"
          : new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" })
  }

  /**
   * @param {{ q: string; yours: boolean }} s
   * @param {Record<string, string>} extra
   */
  const ask = (s, extra) => {
    const u = new URLSearchParams({ q: s.q, yours: s.yours ? "1" : "0", ...extra })

    return fetch("/_agents/apps?" + u, { headers: { accept: "application/json" } }).then((r) =>
      r.ok ? r.json() : Promise.reject(new Error(String(r.status))),
    )
  }

  /** @type {WeakMap<object, (level: string, apps: string | ReadonlyArray<string>) => void>} */
  const setters = new WeakMap()

  /** @param {HTMLElement} root */
  const wire = (root) => {
    const every = Number(root.dataset.every)
    const mine = Number(root.dataset.mine)
    const form = root.closest("form")
    const picker = /** @type {HTMLElement | null} */ (root.querySelector("[data-picker]"))
    const found = root.querySelector(".found")
    const q = /** @type {HTMLInputElement | null} */ (root.querySelector("[data-q]"))
    const sw = root.querySelector("[data-yours]")

    if (!form || !picker || !found || !q) return

    const s = {
      picked: new Set(/** @type {Array<string>} */ (JSON.parse(root.dataset.picked ?? "[]"))),
      fresh: root.dataset.fresh === "1",
      yours: false,
      q: "",
      loaded: 0,
      total: 0,
      asked: 0,
      busy: false,
      failed: false,
    }

    const appsField = () =>
      /** @type {RadioNodeList | HTMLInputElement | null} */ (form.elements.namedItem("apps"))

    const levelField = () =>
      /** @type {RadioNodeList | HTMLInputElement | null} */ (form.elements.namedItem("level"))

    const pickedField = () =>
      /** @type {HTMLInputElement | HTMLTextAreaElement | null} */ (
        form.elements.namedItem("picked")
      )

    const some = () => appsField()?.value === "some"

    const sync = () => {
      const pf = pickedField()

      if (pf) pf.value = some() ? [...s.picked].join("\n") : ""

      const someN = root.querySelector("[data-some-n]")

      if (someN) someN.textContent = some() ? fmt(s.picked.size) : ""

      const countEl = root.querySelector("[data-count]")

      if (countEl) countEl.textContent = fmt(s.picked.size) + " of " + fmt(every) + " picked"

      if (sw) sw.setAttribute("aria-checked", String(s.yours))

      q.placeholder = s.yours
        ? "Search your " + fmt(mine) + " apps"
        : "Search " + fmt(every) + " apps"

      const moreEl = root.querySelector(".more")

      if (moreEl) {
        moreEl.textContent = s.failed
          ? "Couldn't load the apps. Try again."
          : s.total === 0
            ? s.busy
              ? ""
              : "No app matches."
            : s.loaded < s.total
              ? fmt(s.total - s.loaded) + " more"
              : fmt(s.total) + " shown"
      }
    }

    /** @param {{ name: string; color: string; icon?: string | null; mine: boolean; owner: string; changed: string }} a */
    const line = (a) => {
      const label = document.createElement("label")

      const box = Object.assign(document.createElement("input"), {
        type: "checkbox",
        value: a.name,
        checked: s.picked.has(a.name),
      })

      const tile = Object.assign(document.createElement("span"), {
        className: "app-tile",
        textContent: a.name.slice(0, 1),
      })

      tile.style.setProperty("--tile", a.color)

      if (a.icon) tile.innerHTML = a.icon

      tile.setAttribute("aria-hidden", "true")

      const t = Object.assign(document.createElement("span"), { className: "t" })

      t.append(
        Object.assign(document.createElement("b"), { textContent: a.name }),
        Object.assign(document.createElement("small"), {
          textContent: (a.mine ? "You" : a.owner) + " \u00b7 changed " + ago(a.changed),
        }),
      )
      label.append(box, tile, t)

      return label
    }

    /** @param {boolean} fresh */
    const load = async (fresh) => {
      if (!fresh && (s.busy || s.loaded >= s.total)) return

      const asked = ++s.asked

      s.busy = true
      found.setAttribute("aria-busy", "true")

      try {
        const page = await ask(s, { offset: String(fresh ? 0 : s.loaded), limit: String(PAGE) })

        if (asked !== s.asked) return

        if (fresh) {
          found.replaceChildren()
          found.scrollTop = 0
          s.loaded = 0
        }

        found.append(...page.apps.map(line))
        s.loaded += page.apps.length
        s.total = page.total
        s.failed = false
      } catch {
        if (asked === s.asked) {
          s.failed = true

          if (fresh) {
            found.replaceChildren()
            s.loaded = 0
            s.total = 0
          }
        }
      } finally {
        if (asked === s.asked) {
          s.busy = false
          found.removeAttribute("aria-busy")
          sync()
        }
      }
    }

    const names = () => ask(s, { names: "1" }).then((r) => r.names)

    const open = async () => {
      if (s.fresh && mine > 0) {
        s.fresh = false
        s.yours = sw !== null

        try {
          for (const n of await ask({ q: "", yours: true }, { names: "1" }).then((r) => r.names)) {
            s.picked.add(n)
          }
        } catch {
          s.failed = true
        }
      }

      s.fresh = false
      load(true).catch(() => {})
    }

    const show = () => {
      picker.hidden = !some()

      if (some()) open().catch(() => {})

      sync()
    }

    root.addEventListener("change", (e) => {
      const t = e.target

      if (!(t instanceof HTMLInputElement)) return

      if (t.name === "apps") {
        show()
      } else if (t.type === "checkbox") {
        if (t.checked) s.picked.add(t.value)
        else s.picked.delete(t.value)

        sync()
      }
    })

    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let typing

    window.openbeltPage?.signal.addEventListener("abort", () => clearTimeout(typing), {
      once: true,
    })

    q.addEventListener("input", () => {
      clearTimeout(typing)
      typing = setTimeout(() => {
        s.q = q.value.trim()
        load(true).catch(() => {})
      }, 150)
    })
    q.addEventListener("keydown", (e) => {
      if (e.key === "Enter") e.preventDefault()
    })
    found.addEventListener("scroll", () => {
      if (found.scrollTop + found.clientHeight > found.scrollHeight - 120)
        load(false).catch(() => {})
    })

    // The word beside the switch toggles it too: one handler on both, so a tap counts once.
    sw?.parentElement?.addEventListener("click", () => {
      s.yours = !s.yours
      load(true).catch(() => {})
    })

    /**
     * @param {Element} b
     * @param {(n: string) => void} act
     */
    const each = async (b, act) => {
      b.setAttribute("aria-busy", "true")

      try {
        for (const n of await names()) act(n)

        s.failed = false
      } catch {
        s.failed = true
      } finally {
        b.removeAttribute("aria-busy")
      }

      for (const box of found.querySelectorAll("input[type=checkbox]")) {
        if (box instanceof HTMLInputElement) box.checked = s.picked.has(box.value)
      }

      sync()
    }

    root.querySelector("[data-all]")?.addEventListener("click", (e) => {
      if (e.currentTarget instanceof Element)
        each(e.currentTarget, (n) => s.picked.add(n)).catch(() => {})
    })
    root.querySelector("[data-none]")?.addEventListener("click", (e) => {
      if (s.q === "" && !s.yours) {
        s.picked.clear()

        for (const box of found.querySelectorAll("input[type=checkbox]")) {
          if (box instanceof HTMLInputElement) box.checked = false
        }

        sync()

        return
      }

      if (e.currentTarget instanceof Element)
        each(e.currentTarget, (n) => s.picked.delete(n)).catch(() => {})
    })
    setters.set(root, (level, apps) => {
      const lf = levelField()

      if (lf) lf.value = level

      const kind = apps === "every" || apps === "yours" ? apps : "some"

      const yoursLabel = /** @type {HTMLElement | null} */ (
        form.querySelector("input[name=apps][value=yours]")?.closest("label") ?? null
      )

      if (yoursLabel) yoursLabel.hidden = kind !== "yours" && root.dataset.differs !== "1"

      const af = appsField()

      if (af) af.value = kind

      s.picked = new Set(Array.isArray(apps) ? apps : [])
      s.fresh = !Array.isArray(apps)
      s.yours = false
      s.q = ""
      q.value = ""
      show()
    })
    show()
  }

  for (const root of document.querySelectorAll("[data-dials]")) {
    if (root instanceof HTMLElement) wire(root)
  }

  window.dialsSet = (root, level, apps) => {
    if (root) setters.get(root)?.(level, apps)
  }
}
