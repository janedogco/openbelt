{
  const init = () => {
    const mode = matchMedia("(display-mode: standalone)")

    if (!mode.matches && navigator.standalone !== true) return

    const versionMeta = /** @type {HTMLMetaElement | null} */ (
      document.querySelector('meta[name="openbelt-version"]')
    )

    const current = versionMeta?.content ?? ""
    const menu = document.querySelector(".you-page") ?? document.getElementById("you-menu")
    const side = document.querySelector("#side")

    if ((!menu && !side) || document.querySelector("main.stage > .frame")) return

    const style = document.createElement("style")

    style.textContent = `
    .pwa-refresh { font: inherit; cursor: pointer; }
    .side > .pwa-refresh { display: flex; align-items: center; gap: 8px; margin: auto 8px 16px; padding: 10px; border: 0; border-radius: var(--openbelt-radius-sm); background: transparent; color: var(--openbelt-color-muted); font-size: 13px; }
    .side > .pwa-refresh:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
    .pwa-refresh svg { width: 16px; height: 16px; flex: none; }
    .pwa-refresh:focus-visible { outline: var(--openbelt-focus-ring, 2px solid var(--openbelt-color-primary)); outline-offset: 3px; }
  `
    document.head.append(style)
    const refresh = document.createElement("button")

    refresh.type = "button"
    refresh.className = menu ? "menu-item pwa-refresh" : "pwa-refresh"
    refresh.innerHTML =
      '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5"/></svg><span>Refresh app</span>'

    if (menu) {
      refresh.setAttribute("role", "menuitem")
      ;(menu.querySelector("[data-menu-end]") ?? menu).prepend(refresh)
    } else {
      side?.append(refresh)
    }

    // Today and Apps switch by swapping the body (home.ts, TAB_SWITCH): Refresh and its notice go into the new one.
    addEventListener("openbelt:swap", () => {
      const nextMenu = document.querySelector(".you-page") ?? document.getElementById("you-menu")

      ;(nextMenu?.querySelector("[data-menu-end]") ?? nextMenu)?.prepend(refresh)
      document.body.append(notice)
    })

    const notice = document.createElement("aside")

    notice.className = "toast toast-status pwa-notice"
    notice.hidden = true
    notice.setAttribute("role", "status")
    const icons = __PWA_NOTICE_ICONS__
    const label = document.createElement("span")

    label.className = "toast-title"
    const actions = document.createElement("div")

    actions.className = "toast-actions"
    const action = document.createElement("button")

    action.type = "button"
    action.className = "btn btn-primary"
    action.textContent = "Refresh"
    const dismiss = document.createElement("button")

    dismiss.type = "button"
    dismiss.className = "toast-close"
    dismiss.setAttribute("aria-label", "Dismiss")
    dismiss.innerHTML = __PWA_CLOSE__
    dismiss.addEventListener("click", () => {
      notice.hidden = true
    })
    actions.append(action, dismiss)
    notice.append(label, actions)
    document.body.append(notice)

    /** @type {Promise<string> | null} */
    let checking = null
    let lastCheck = 0
    let refreshing = false
    let changed = false

    /**
     * @param {keyof typeof icons} icon
     * @param {string} text
     * @param {boolean} [retry]
     */
    const show = (icon, text, retry = true) => {
      const tone =
        icon === "done"
          ? " toast-success"
          : icon === "failed"
            ? " toast-error"
            : icon === "offline"
              ? " toast-warning"
              : ""

      notice.className = "toast toast-status pwa-notice" + tone
      notice.setAttribute("role", icon === "failed" || icon === "offline" ? "alert" : "status")
      notice.querySelector(".toast-icon")?.remove()
      notice.insertAdjacentHTML("afterbegin", icons[icon])
      label.textContent = text
      action.hidden = !retry
      dismiss.hidden = icon === "done"
      actions.hidden = action.hidden && dismiss.hidden
      notice.hidden = false
    }

    /** @type {Set<Element>} */
    const dirty = new Set()
    const inset = document.querySelector(".inset")

    document.addEventListener("input", (event) => {
      if (
        event.target instanceof Element &&
        event.target.matches(
          'input:not([type="search"]), textarea, select, [contenteditable="true"]',
        )
      )
        dirty.add(event.target)
    })

    const busy = () =>
      [...dirty].some((element) => element.isConnected) || document.querySelector("dialog[open]")

    async function check(force = false) {
      if (checking) return checking

      if (!force && Date.now() - lastCheck < 30000) return null

      lastCheck = Date.now()
      checking = (async () => {
        if (!navigator.onLine) throw Error("offline")

        const response = await fetch("/_pwa/version", {
          cache: "no-store",
          credentials: "same-origin",
          signal: AbortSignal.timeout(10000),
        })

        const version = await response.text()

        if (
          !response.ok ||
          !response.headers.get("content-type")?.startsWith("text/plain") ||
          !/^[a-f0-9]{20}$/.test(version)
        )
          throw Error("version unavailable")

        changed = version !== current

        if (changed) show("update", "Update available")

        return version
      })()

      try {
        return await checking
      } finally {
        checking = null
      }
    }

    async function reload() {
      if (refreshing) return

      if (busy()) {
        show("editing", "Save your work, then reopen this page to refresh.", false)

        return
      }

      refreshing = true
      refresh.disabled = action.disabled = true
      action.setAttribute("aria-busy", "true")

      try {
        const version = await check(true)

        if (busy()) {
          show("editing", "Finish editing before refreshing.", false)

          return
        }

        try {
          sessionStorage.setItem(
            "openbelt-pwa-refresh",
            JSON.stringify({
              path: location.pathname + location.search + location.hash,
              scroll: scrollY,
              insetScroll: inset?.scrollTop ?? 0,
              version,
            }),
          )
        } catch {}

        location.reload()
      } catch {
        if (navigator.onLine) show("failed", "Could not refresh. Try again.")
        else show("offline", "You are offline. Reconnect to refresh.")
      } finally {
        refreshing = false
        refresh.disabled = action.disabled = false
        action.removeAttribute("aria-busy")
      }
    }

    refresh.addEventListener("click", () => {
      reload().catch(() => {})
    })
    action.addEventListener("click", () => {
      reload().catch(() => {})
    })

    try {
      const raw = sessionStorage.getItem("openbelt-pwa-refresh")
      const saved = raw ? JSON.parse(raw) : null

      sessionStorage.removeItem("openbelt-pwa-refresh")

      if (
        saved &&
        saved.path === location.pathname + location.search + location.hash &&
        typeof saved.scroll === "number" &&
        saved.version === current
      ) {
        requestAnimationFrame(() => {
          scrollTo(0, saved.scroll)

          if (inset && Number.isFinite(saved.insetScroll)) inset.scrollTop = saved.insetScroll
        })
        show("done", "Up to date", false)
        setTimeout(() => {
          if (!changed) notice.hidden = true
        }, 4000)
      }
    } catch {}

    const quiet = () => {
      if (!document.hidden) check().catch(() => {})
    }

    document.addEventListener("visibilitychange", quiet)
    addEventListener("pageshow", quiet)
    addEventListener("online", quiet)
    setInterval(quiet, 300000)
    quiet()
  }

  init()
}
