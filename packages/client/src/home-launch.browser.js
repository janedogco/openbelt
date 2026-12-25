{
  /**
   * @param {HTMLElement} frame
   * @param {Element} card
   */
  const matchPreview = (frame, card) => {
    const theme = document.documentElement.dataset.theme

    const dark =
      theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme:dark)").matches)

    const background = card.closest(".app")?.getAttribute("data-backgrounds")?.split(" ")[
      dark ? 1 : 0
    ]

    if (!background) {
      frame.style.backgroundColor = getComputedStyle(card).getPropertyValue(
        "--openbelt-color-surface",
      )
      frame.style.color = getComputedStyle(card).getPropertyValue("--openbelt-color-primary")

      return
    }

    const rgb = Number.parseInt(background.slice(1), 16)
    const brightness = (rgb >> 16) * 299 + ((rgb >> 8) & 255) * 587 + (rgb & 255) * 114
    frame.style.backgroundColor = background
    frame.style.color = brightness > 150000 ? "#191817" : "white"
  }

  /** @param {HTMLDialogElement} launcher */
  const bindAside = (launcher) => {
    const remove = launcher.querySelector("#store-delete")

    if (remove instanceof HTMLButtonElement) {
      if (launcher.dataset.from !== undefined) remove.dataset.remove = remove.dataset.app
      launcher.querySelector("[data-delete-app]")?.addEventListener("click", () => remove.click())
    }

    const actions = launcher.querySelector("#launch-actions")

    if (!actions) return

    const copy = launcher.querySelector("[data-copy]")
    const full = launcher.querySelector(".standalone")

    if (copy instanceof HTMLElement && full instanceof HTMLAnchorElement) {
      const root = copy.dataset.copy ?? ""
      const base = "/a/" + new URL(root).pathname.split("/")[2]

      const updateLinks = () => {
        const deep = location.pathname === base || location.pathname.startsWith(base + "/")

        const at = deep
          ? (location.pathname.slice(base.length) || "/") + location.search + location.hash
          : "/"

        copy.dataset.copy = at === "/" ? root : location.href
        full.href = new URL(full.href).origin + "/_open?to=" + encodeURIComponent(at)
      }

      updateLinks()
      copy.addEventListener("click", updateLinks)
      full.addEventListener("click", updateLinks)
    }

    /* @panel */
    /**
     * @param {string} app
     * @param {string} form
     * @param {Record<string, unknown>} payload
     */
    const postClassify = (app, form, payload) =>
      fetch("/a/" + encodeURIComponent(app) + "/_classify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form, ...payload }),
      }).then((r) => (r.ok ? r.json() : null))

    const catSelect = /** @type {HTMLSelectElement | null} */ (
      document.getElementById("store-category")
    )

    const catHint = document.getElementById("store-cat-hint")
    const catHintText = document.getElementById("store-cat-hint-text")
    catSelect?.addEventListener("change", () => {
      const app = catSelect.dataset.app ?? ""
      const form = catSelect.dataset.form ?? ""

      if (!app || !form) return

      const picked = catSelect.value

      catSelect.disabled = true
      void postClassify(app, form, { category: picked })
        .then((res) => {
          if (!res) return undefined

          if (catHint && catHintText) {
            const text =
              res.categorySource === "manual"
                ? "Pinned"
                : res.categorySource === "config"
                  ? "openbelt.json"
                  : res.categorySource === "auto"
                    ? "Auto"
                    : ""

            catHint.hidden = text === ""
            catHintText.textContent = text
          }

          return undefined
        })
        .catch(() => undefined)
        .finally(() => {
          catSelect.disabled = false
        })
    })

    const tagsWrap = document.getElementById("store-tags")
    const tagsText = document.getElementById("store-tags-text")
    const tagsEdit = document.getElementById("store-tags-edit")
    const tagsBox = document.getElementById("store-tags-box")

    const tagAddInput = /** @type {HTMLInputElement | null} */ (
      document.getElementById("store-tag-add")
    )

    const tagAddBtn = document.getElementById("store-tag-add-btn")

    const syncTags = () => {
      if (!tagsWrap || !tagsBox) return

      const app = tagsWrap.dataset.app ?? ""
      const form = tagsWrap.dataset.form ?? ""

      if (!app || !form) return

      const activeButtons = [...tagsBox.querySelectorAll('[data-tag-toggle][aria-pressed="true"]')]

      const tags = activeButtons.flatMap((el) => {
        const id = el instanceof HTMLElement ? (el.dataset.tagToggle ?? "") : ""

        return id ? [id] : []
      })

      const labels = activeButtons.flatMap((el) => {
        const text = el.textContent?.trim() ?? ""

        return text ? [text] : []
      })

      if (tagsText) tagsText.textContent = labels.length > 0 ? labels.join(", ") : "None"

      void postClassify(app, form, { tags }).catch(() => undefined)
    }

    tagsEdit?.addEventListener("click", () => {
      if (!tagsBox) return

      tagsBox.hidden = !tagsBox.hidden
      tagsEdit.textContent = tagsBox.hidden ? "Edit tags" : "Done"
    })

    tagsBox?.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const toggle = /** @type {HTMLElement | null} */ (target.closest("[data-tag-toggle]"))

      if (!toggle) return

      const pressed = toggle.getAttribute("aria-pressed") === "true"

      toggle.setAttribute("aria-pressed", pressed ? "false" : "true")
      syncTags()
    })

    const addCustomTag = () => {
      if (!tagAddInput || !tagsBox) return

      const clean = tagAddInput.value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 -]+/g, "")
        .replace(/\s+/g, " ")
        .slice(0, 32)
        .trim()

      if (!clean) return

      const existing = tagsBox.querySelector('[data-tag-toggle="' + clean + '"]')

      if (existing instanceof HTMLElement) {
        existing.setAttribute("aria-pressed", "true")
      } else {
        const btn = document.createElement("button")

        btn.type = "button"
        btn.className = "tag-toggle"
        btn.dataset.tagToggle = clean
        btn.setAttribute("aria-pressed", "true")
        btn.textContent = clean.replace(/(^|[\s-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase())
        const customRow = tagsBox.querySelector(".tag-custom-row")

        if (customRow) tagsBox.insertBefore(btn, customRow)
        else tagsBox.append(btn)
      }

      tagAddInput.value = ""
      syncTags()
    }

    tagAddBtn?.addEventListener("click", addCustomTag)
    tagAddInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === ",") {
        e.preventDefault()
        addCustomTag()
      }
    })

    if (actions instanceof HTMLButtonElement) {
      launcher.querySelector("nav")?.append(actions)

      actions.addEventListener("click", (event) => {
        const open = actions.getAttribute("aria-expanded") !== "true"
        actions.setAttribute("aria-expanded", String(open))

        if (open) {
          const first =
            launcher.querySelector("#panel.open [data-act=back]") ??
            launcher.querySelector(".launch-overview .btn")

          if (event instanceof MouseEvent && event.detail === 0 && first instanceof HTMLElement)
            first.focus({ preventScroll: true })
          launcher.querySelector("aside")?.scrollTo(0, 0)
        }
      })
      launcher.addEventListener("click", (event) => {
        if (event.target instanceof Element && !event.target.closest("aside, #launch-actions"))
          actions.setAttribute("aria-expanded", "false")
      })
    }

    const pin = launcher.querySelector("#launch-pin")
    const error = launcher.querySelector("#pin-error")

    if (pin instanceof HTMLButtonElement && error instanceof HTMLElement) {
      pin.addEventListener("click", () => {
        const pinned = pin.getAttribute("aria-pressed") !== "true"
        pin.disabled = true
        error.hidden = true
        void fetch("/a/" + encodeURIComponent(pin.dataset.app ?? "") + "/_pin", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ form: pin.dataset.form, pinned }),
        })
          .then((response) => {
            if (!response.ok) throw new Error()

            if (
              new URL(launcher.dataset.from ?? "/", location.origin).searchParams.get("filter") ===
              "pinned"
            )
              launcher.dataset.refresh = ""
            pin.setAttribute("aria-pressed", String(pinned))
            pin.title = pinned ? "Unstar" : "Star"
            pin.setAttribute("aria-label", pin.title + " app")

            return undefined
          })
          .catch(() => {
            error.hidden = false
          })
          .finally(() => {
            pin.disabled = false
          })
      })
    }
  }

  /**
   * @param {HTMLDialogElement} launcher
   * @param {() => void} dismiss
   */
  const bindEdgeBack = (launcher, dismiss) => {
    const frame = launcher.querySelector(".launch-frame")

    if (!(frame instanceof HTMLElement)) return

    const reduced = matchMedia("(prefers-reduced-motion:reduce)")
    let offset = 0
    let started = 0
    /** @type {Touch | undefined} */
    let start

    const cancel = () => {
      start = undefined
      offset = 0

      if (!launcher.style.translate) return

      const from = launcher.style.translate
      launcher.style.translate = ""

      if (!reduced.matches) {
        launcher.animate([{ translate: from }, { translate: "0px" }], {
          duration: 180,
          easing: "ease-out",
        })
      }
    }

    frame.addEventListener(
      "touchstart",
      (event) => {
        if (event.touches.length !== 1) return cancel()

        if (event.target !== frame || !event.cancelable || launcher.hasAttribute("data-returning"))
          return

        // Safari decides whether to take the edge gesture at touchstart.
        event.preventDefault()
        start = event.touches[0]
        started = event.timeStamp
        offset = 0
      },
      { passive: false },
    )
    frame.addEventListener("touchmove", (event) => {
      const touch = event.touches[0]

      if (!start || !touch) return

      const dx = touch.clientX - start.clientX
      const dy = Math.abs(touch.clientY - start.clientY)

      if (!offset && Math.abs(dx) < 6 && dy < 6) return

      if (!offset && dx <= dy) return cancel()

      offset = Math.max(0, dx)

      if (!reduced.matches) launcher.style.translate = offset + "px"
    })
    frame.addEventListener("touchcancel", cancel)
    frame.addEventListener("touchend", (event) => {
      if (!start) return

      if (offset < innerWidth * 0.32 && !(offset > 45 && event.timeStamp - started < 240))
        return cancel()

      start = undefined
      dismiss()
    })
  }

  /** @param {HTMLDialogElement} launcher */
  const showLauncher = (launcher) => {
    const back = launcher.querySelector("nav a")
    const expand = launcher.querySelector("#launch-expand")

    if (!(back instanceof HTMLAnchorElement && expand instanceof HTMLButtonElement)) return

    const toggleSize = () => {
      const expanded = launcher.classList.toggle("is-expanded")
      expand.title = expanded ? "Show app info" : "Expand app"
      expand.setAttribute("aria-label", expand.title)
    }

    expand.addEventListener("click", toggleSize)

    const dismiss = () => {
      if (launcher.dataset.from !== undefined) history.back()
      else location.assign(back.href)
    }

    const onEscape = () => {
      const backPage = launcher.querySelector('#panel.open [data-act="back"]')

      if (backPage instanceof HTMLElement && backPage.offsetWidth) {
        backPage.click()

        return
      }

      const actions = launcher.querySelector('#launch-actions[aria-expanded="true"]')

      if (actions instanceof HTMLButtonElement && actions.offsetWidth) {
        actions.setAttribute("aria-expanded", "false")
        actions.focus()
      } else if (expand.offsetWidth && launcher.classList.contains("is-expanded")) toggleSize()
      else dismiss()
    }

    if (launcher.dataset.from !== undefined) {
      bindEdgeBack(launcher, dismiss)
      back.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        dismiss()
      })
    }

    launcher.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || !(event instanceof KeyboardEvent) || event.key !== "Escape")
        return
      event.preventDefault()
      onEscape()
    })
    launcher.addEventListener("cancel", (event) => {
      event.preventDefault()
      onEscape()
    })
    launcher.addEventListener("close", () => {
      if (launcher.dataset.from === undefined) location.assign(back.href)
    })
    launcher.addEventListener("click", (event) => {
      if (event.target !== launcher) return
      const box = launcher.getBoundingClientRect()

      if (
        event.clientX < box.left ||
        event.clientX >= box.right ||
        event.clientY < box.top ||
        event.clientY >= box.bottom
      )
        dismiss()
    })

    const inner = launcher.querySelector("iframe")

    if (inner) {
      inner.dataset.src ??= inner.src

      if (launcher.dataset.from !== undefined && matchMedia("(max-width:740px)").matches) {
        const splash = document.createElement("div")
        splash.className = "launch-splash"
        splash.setAttribute("role", "status")
        splash.setAttribute("aria-label", "Loading " + inner.title)
        const tile = launcher.querySelector("aside header .app-tile")

        if (tile) splash.append(tile.cloneNode(true))
        inner.after(splash)
      }
      /* @host */
    }

    bindAside(launcher)

    const root = document.documentElement
    root.style.setProperty("--launch-scrollbar", innerWidth - root.clientWidth + "px")
    launcher.showModal()
    dispatchEvent(new Event("openbelt:launch"))

    const tint = document.createElement("meta")
    tint.name = "theme-color"
    tint.media = "(max-width: 740px)"
    tint.content = "#0c0b0a"
    document.head.append(tint)
    launcher.addEventListener("close", () => tint.remove(), { once: true })

    if (launcher.dataset.from === undefined || root.dataset.focus === "pointer")
      launcher.focus({ preventScroll: true })
  }

  /**
   * @param {string} slug
   * @param {Element | null} fromEl
   * @param {string | null} appOrigin
   */
  const buildShell = (slug, fromEl, appOrigin) => {
    const card =
      fromEl?.closest(".app[data-app]") ??
      document.querySelector('#grid .app[data-app="' + CSS.escape(slug) + '"]')

    const label = (card instanceof HTMLElement && card.dataset.title) || decodeURIComponent(slug)

    const about = card instanceof HTMLElement ? (card.dataset.about ?? "") : ""
    const dialog = document.createElement("dialog")

    dialog.className = "launcher overlay"
    dialog.setAttribute("aria-label", label)
    dialog.innerHTML =
      '<nav><a class="btn btn-ghost" href="/"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg> Apps</a>' +
      '<button type="button" class="btn btn-ghost btn-square" id="launch-expand" aria-label="Expand app" title="Expand app">' +
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6M21 3l-7 7M9 21H3v-6M3 21l7-7"/></svg>' +
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3l-7 7m0-6v6h6M3 21l7-7m-6 0h6v6"/></svg></button></nav>' +
      '<div class="launch-body"></div>'

    const body = dialog.querySelector(".launch-body")

    if (body) {
      if (appOrigin) {
        const wrap = document.createElement("div")
        const frame = document.createElement("iframe")

        wrap.className = "launch-frame frame"
        frame.title = label
        frame.src = appOrigin + "/"
        frame.setAttribute("allow", "clipboard-write; fullscreen")
        wrap.append(frame)
        body.append(wrap)
      }

      const aside = document.createElement("aside")
      const header = document.createElement("header")
      const foundTile = card?.querySelector(".app-tile")

      if (foundTile instanceof HTMLElement) {
        const tile = /** @type {HTMLElement} */ (foundTile.cloneNode(true))

        tile.className = "app-tile"
        tile.style.setProperty("--size", "46px")
        header.append(tile)
      } else if (card && matchMedia("(max-width:740px)").matches) {
        const mark = document.createElement("span")
        mark.className = "app-tile"
        mark.textContent = label.charAt(0).toUpperCase()
        mark.style.setProperty("--tile", getComputedStyle(card).getPropertyValue("--app"))
        header.append(mark)
      }

      const words = document.createElement("div")
      const h1 = document.createElement("h1")

      h1.textContent = label
      words.append(h1)
      header.append(words)
      aside.append(header)

      if (about) {
        const p = document.createElement("p")

        p.textContent = about
        aside.append(p)
      }

      body.append(aside)
    }

    return dialog
  }

  /** @param {string} html */
  const parseDialog = (html) => {
    const template = document.createElement("template")

    template.innerHTML = html

    const dialog = template.content.querySelector("dialog.launcher")

    if (!(dialog instanceof HTMLDialogElement)) throw new Error("Expected a launcher")

    return dialog
  }

  window.openbeltLaunch = ({
    key,
    slug,
    appOrigin,
    href,
    push,
    fromEl,
    cached,
    isCurrent,
    markShown,
    dropCache,
    load,
  }) => {
    const previous = /** @type {HTMLDialogElement | null} */ (
      document.querySelector("dialog.launcher")
    )

    const here = location.pathname + location.search
    const from = previous?.dataset.from ?? (push ? here : history.state.launch)
    const title = previous?.dataset.title ?? document.title
    const card = fromEl?.closest(".app[data-app]")?.querySelector(".cover")

    /** @param {HTMLDialogElement} dialog */
    const mount = (dialog) => {
      if (push && !previous) {
        history.replaceState({ ...history.state, y: scrollY }, "")
        history.pushState({ launch: from }, "", key)
      } else if (push) history.replaceState({ launch: from }, "", key)

      if (previous) {
        if (previous.hasAttribute("data-refresh")) dialog.dataset.refresh = ""
        previous.close()
        previous.remove()
      }

      markShown()
      dialog.dataset.from = from
      dialog.dataset.title = title
      document.title = dialog.dataset.pageTitle ?? title

      document.body.append(dialog)
      showLauncher(dialog)

      if (!previous && card) {
        const setOrigin = () => {
          const mobile = matchMedia("(max-width:740px)").matches
          const frame = mobile ? dialog.querySelector(".launch-frame") : null

          const picture =
            frame &&
            Array.from(card.querySelectorAll(".picture:not(.wash) img")).find(
              (img) => img instanceof HTMLImageElement && img.getClientRects().length,
            )

          const origin = (picture ?? card).getBoundingClientRect()

          if (!origin.width || origin.bottom <= 0 || origin.top >= innerHeight) {
            delete dialog.dataset.card

            return
          }

          const target = (frame?.parentElement ?? dialog).getBoundingClientRect()
          const { width, height } = target
          const scale = Math.max(origin.width / width, origin.height / height)

          dialog.style.setProperty(
            "--app-x",
            origin.x + origin.width / 2 - target.x - width / 2 + "px",
          )
          dialog.style.setProperty(
            "--app-y",
            (mobile
              ? origin.y - target.y - (height * (1 - scale)) / 2
              : origin.y + origin.height / 2 - target.y - height / 2) + "px",
          )
          dialog.style.setProperty("--app-scale", String(scale))
          dialog.style.setProperty(
            "--app-crop",
            mobile
              ? "0px 0px " + Math.max(0, height - origin.height / scale) + "px 0px"
              : Math.max(0, (height - origin.height / scale) / 2) +
                  "px " +
                  Math.max(0, (width - origin.width / scale) / 2) +
                  "px",
          )

          if (frame instanceof HTMLElement && !dialog.hasAttribute("data-card"))
            matchPreview(frame, card)

          dialog.dataset.card = ""
        }

        setOrigin()
        dialog.addEventListener("launch-return", setOrigin)
      }
    }

    const markOpened = () =>
      document.querySelector('#grid [data-app="' + CSS.escape(slug) + '"] .unopened')?.remove()

    if (cached !== null) {
      try {
        mount(parseDialog(cached))
        markOpened()

        return
      } catch {
        dropCache()
      }
    }

    const opt = buildShell(slug, fromEl, appOrigin)

    mount(opt)

    load()
      .then((html) => {
        if (!isCurrent()) return undefined

        const real = parseDialog(html)

        if (!opt.isConnected) return undefined

        const optFrame = opt.querySelector("iframe")
        const realFrame = real.querySelector("iframe")
        const optAside = opt.querySelector("aside")
        const realAside = real.querySelector("aside")

        if (
          optFrame &&
          realFrame &&
          optAside &&
          realAside &&
          optFrame.getAttribute("src") === realFrame.getAttribute("src")
        ) {
          optAside.replaceWith(realAside)
          const tile = realAside.querySelector("header .app-tile")

          if (tile) opt.querySelector(".launch-splash")?.replaceChildren(tile.cloneNode(true))
          opt.dataset.pageTitle = real.dataset.pageTitle ?? ""
          document.title = real.dataset.pageTitle ?? title
          bindAside(opt)
          markOpened()

          return undefined
        }

        if (opt.hasAttribute("data-refresh")) real.dataset.refresh = ""
        opt.close()
        opt.remove()
        markShown()
        real.dataset.from = from
        real.dataset.title = title
        document.title = real.dataset.pageTitle ?? title
        document.body.append(real)
        showLauncher(real)
        markOpened()

        return undefined
      })
      .catch(() => {
        if (!isCurrent()) return

        if (opt.isConnected) {
          opt.close()
          opt.remove()
        }

        if (push) location.replace(href)
        else location.assign(href)
      })
  }

  const direct = document.querySelector("dialog.launcher")

  if (direct instanceof HTMLDialogElement) showLauncher(direct)
}
