{
  const TABS = ["/", "/?tab=apps"]
  const KEEP = 30000
  const OPT_FRAME_CSS = __OPT_FRAME_CSS__

  /** @type {Map<string, { at: number; page: Promise<string> }>} */
  const kept = new Map()

  /** @type {Map<string, { at: number; html: string }>} */
  const resolved = new Map()

  /** @type {Set<string>} */
  const preconnected = new Set()

  const here = () => location.pathname + location.search
  let shown = here()
  let navSeq = 0

  /** @type {AbortController | null} */
  let optCtrl = null

  /** @param {string} origin */
  const preconnect = (origin) => {
    if (preconnected.has(origin)) return

    preconnected.add(origin)

    const link = document.createElement("link")

    link.rel = "preconnect"
    link.href = origin
    document.head?.appendChild(link)
  }

  const abortFrame = () => {
    window.openbeltFrame?.abort()
    delete window.openbeltFrame
  }

  /** @param {string} url */
  const fetchPage = (url) => {
    const was = kept.get(url)

    if (was && Date.now() - was.at < KEEP) return was.page

    const page = fetch(url, {
      credentials: "same-origin",
      headers: { "x-openbelt-frame": "1" },
    }).then((r) => {
      if (!r.ok || r.redirected || !(r.headers.get("content-type") || "").startsWith("text/html")) {
        throw new Error("not the page")
      }

      return r.text().then((html) => {
        resolved.set(url, { at: Date.now(), html })

        return html
      })
    })

    kept.set(url, { at: Date.now(), page })
    page.catch(() => {
      kept.delete(url)
      resolved.delete(url)
    })

    return page
  }

  /** @param {string} url */
  const readyHtml = (url) => {
    const hit = resolved.get(url)

    return hit && Date.now() - hit.at < KEEP ? hit.html : null
  }

  const write = window.fetch

  window.fetch = (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET")

    if (method.toUpperCase() !== "GET") {
      kept.clear()
      resolved.clear()
    }

    return write(input, init)
  }

  const ahead = () => {
    if (navigator.connection?.saveData || document.hidden) return

    if (!TABS.includes(here())) return

    const other = TABS.find((t) => t !== here()) ?? "/?tab=apps"

    setTimeout(() => {
      fetchPage(other).catch(() => {})
    }, 300)
  }

  /** @param {string} rawHref */
  const appTargetOf = (rawHref) => {
    if (
      !location.hostname.includes(".") ||
      /^\d+\.\d+\.\d+\.\d+$/.test(location.hostname) ||
      location.hostname.includes(":")
    ) {
      return null
    }

    let parsed

    try {
      parsed = new URL(rawHref, location.href)
    } catch {
      return null
    }

    if (parsed.origin !== location.origin) return null

    const m = /^\/a\/([^/]+)(\/.*)?$/.exec(parsed.pathname)

    if (!m) return null

    const rawSlug = m[1] ?? ""
    const rest = m[2] ?? "/"

    if (!/^[a-z0-9][a-z0-9-]*$/i.test(rawSlug) || rest.startsWith("/_")) return null

    const slug = decodeURIComponent(rawSlug)

    const keptQuery = parsed.search
      .slice(1)
      .split("&")
      .filter((pair) => pair !== "" && !new URLSearchParams("?" + pair).has("remixed"))
      .join("&")

    const innerSearch = parsed.searchParams.has("remixed")
      ? keptQuery === ""
        ? ""
        : "?" + keptQuery
      : parsed.search

    const appOrigin = location.protocol + "//" + slug + "--" + location.host
    const innerNoHash = appOrigin + rest + innerSearch

    return {
      url: parsed.pathname + parsed.search + parsed.hash,
      pathSearch: parsed.pathname + parsed.search,
      slug,
      appOrigin,
      innerNoHash,
      innerSrc: innerNoHash + parsed.hash,
    }
  }

  /** @param {string} rawHref */
  const tabTargetOf = (rawHref) => {
    let parsed

    try {
      parsed = new URL(rawHref, location.href)
    } catch {
      return null
    }

    if (parsed.origin !== location.origin) return null

    const key = parsed.pathname + parsed.search

    return TABS.includes(key) ? key : null
  }

  /** @param {Document} next */
  const syncHeadStyle = (next) => {
    const nextStyle = next.head.querySelector("style[data-page-style]")
    const curStyle = document.head.querySelector("style[data-page-style]")

    if (nextStyle && curStyle) {
      curStyle.textContent = nextStyle.textContent
    } else if (nextStyle) {
      const s = document.createElement("style")

      s.setAttribute("data-page-style", "")
      s.textContent = nextStyle.textContent
      document.head.appendChild(s)
    }

    document.head.querySelector("style[data-opt-style]")?.remove()
  }

  /** @param {HTMLScriptElement} script */
  const isRunnableScript = (script) => {
    const t = (script.type || "").trim().toLowerCase()

    return t === "" || t === "text/javascript" || t === "application/javascript" || t === "module"
  }

  /**
   * @param {string} html
   * @param {boolean} push
   * @param {boolean} [skipVt]
   */
  const applyFull = (html, push, skipVt = false) => {
    optCtrl?.abort()
    optCtrl = null
    abortFrame()
    delete window.openbeltPanel

    const next = new DOMParser().parseFromString(html, "text/html")
    const sbY = document.getElementById("ob-sb")?.scrollTop ?? 0

    try {
      sessionStorage.setItem("openbelt.sidebar.scroll", String(sbY))
    } catch {}

    const apply = () => {
      syncHeadStyle(next)
      document.title = next.title
      document.body.replaceWith(next.body)

      for (const old of document.body.querySelectorAll("script")) {
        if (!isRunnableScript(old)) continue

        const script = document.createElement("script")

        for (const a of old.attributes) script.setAttribute(a.name, a.value)

        script.textContent = old.textContent
        old.replaceWith(script)
      }

      dispatchEvent(new Event("openbelt:swap"))
      scrollTo(0, push ? 0 : (history.state?.y ?? 0))
    }

    if (
      !skipVt &&
      typeof document.startViewTransition === "function" &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      document.startViewTransition(apply)
    } else {
      apply()
    }

    ahead()
  }

  /**
   * @param {string} url
   * @param {boolean} push
   * @param {boolean} [skipVt]
   */
  const showTab = async (url, push, skipVt = false) => {
    const mine = ++navSeq
    let html = readyHtml(url)

    if (html === null) {
      try {
        html = await fetchPage(url)
      } catch {
        location.assign(url)

        return
      }
    }

    if (mine !== navSeq) return

    if (push) {
      history.replaceState({ ...history.state, y: scrollY }, "")
      history.pushState({ tab: url }, "", url)
    }

    shown = url
    applyFull(html, push, skipVt)
  }

  /**
   * @param {string} slug
   * @param {Element | null | undefined} fromEl
   */
  const findTile = (slug, fromEl) => {
    const found =
      fromEl?.closest("[data-app]")?.querySelector(".app-tile") ??
      fromEl?.querySelector(".app-tile") ??
      document.querySelector('.sb-row[data-sb-app="' + CSS.escape(slug) + '"] .app-tile') ??
      document.querySelector(".store-head .app-tile")

    if (found instanceof HTMLElement) {
      const clone = /** @type {HTMLElement} */ (found.cloneNode(true))

      clone.className = "app-tile"
      clone.style.removeProperty("--size")

      return clone
    }

    const fallback = document.createElement("span")

    fallback.className = "app-tile"
    fallback.setAttribute("aria-hidden", "true")
    fallback.textContent = slug.charAt(0)

    return fallback
  }

  /**
   * @param {NonNullable<ReturnType<typeof appTargetOf>>} target
   * @param {boolean} push
   * @param {Element | null} [fromEl]
   */
  const openApp = async (target, push, fromEl = null) => {
    const mine = ++navSeq

    preconnect(target.appOrigin)

    const shell = document.getElementById("ob-shell")
    const canvasWrap = shell?.querySelector(".ob-canvas-wrap")

    if (push) {
      const grid = document.getElementById("grid")

      history.replaceState(
        {
          ...history.state,
          y: scrollY,
          ...(grid ? { gallery: { y: scrollY, cards: grid.children.length } } : {}),
        },
        "",
      )
      history.pushState({ tab: target.url }, "", target.url)
    }

    shown = target.pathSearch

    const cached = readyHtml(target.pathSearch)

    if (cached !== null) {
      applyFull(cached, push, true)

      return
    }

    if (!shell || !canvasWrap) {
      location.assign(target.url)

      return
    }

    // Immediate optimistic shell + parallel iframe load on the click frame (0ms wait on iOS and desktop).
    optCtrl?.abort()
    optCtrl = new AbortController()

    const optSignal = optCtrl.signal

    abortFrame()
    delete window.openbeltPanel
    document.body.classList.remove("drawer-open")

    const sbEl = document.getElementById("ob-sb")

    if (sbEl && matchMedia("(max-width: 820px)").matches) sbEl.inert = true

    const youMenu = document.getElementById("you-menu")

    if (youMenu) youMenu.hidden = true

    const appMenu = document.getElementById("app-menu")

    if (appMenu) appMenu.hidden = true

    const appScrim = document.getElementById("app-scrim")

    if (appScrim) appScrim.hidden = true

    if (!shell.classList.contains("ob-app-shell")) {
      let optStyle = document.head.querySelector("style[data-opt-style]")

      if (!optStyle) {
        optStyle = document.createElement("style")
        optStyle.setAttribute("data-opt-style", "")
        optStyle.textContent = OPT_FRAME_CSS
        document.head.appendChild(optStyle)
      }

      shell.classList.add("ob-app-shell")
    }

    shell.classList.remove("panel-open")
    shell.querySelector("aside#panel")?.remove()
    shell.dataset.sbActive = target.slug

    const drawerSrc = document.querySelector("[data-open-drawer]")
    const drawerIcon = drawerSrc ? drawerSrc.innerHTML : ""

    shell.querySelector("header.m-bar")?.remove()

    if (sbEl) {
      for (const cur of sbEl.querySelectorAll('[aria-current="page"]')) {
        cur.removeAttribute("aria-current")
      }

      sbEl
        .querySelector('.sb-row[data-sb-app="' + CSS.escape(target.slug) + '"] .sb-row-main')
        ?.setAttribute("aria-current", "page")
    }

    const head = document.createElement("header")

    head.className = "head"

    const mobBtn = document.createElement("button")

    mobBtn.type = "button"
    mobBtn.className = "sb-icbtn app-mob-menu"
    mobBtn.setAttribute("data-open-drawer", "")
    mobBtn.setAttribute("aria-label", "Open sidebar")

    if (drawerIcon) mobBtn.innerHTML = drawerIcon

    const nameMenu = document.createElement("div")

    nameMenu.className = "namemenu"

    const nameBtn = document.createElement("button")

    nameBtn.type = "button"
    nameBtn.className = "namebtn"
    nameBtn.id = "name-btn"
    nameBtn.appendChild(findTile(target.slug, fromEl))

    const nameLabel = document.createElement("span")

    nameLabel.className = "name-label"
    nameLabel.textContent = target.slug
    nameBtn.appendChild(nameLabel)
    nameMenu.appendChild(nameBtn)
    head.appendChild(mobBtn)
    head.appendChild(nameMenu)

    const canvas = document.createElement("div")

    canvas.className = "ob-canvas"

    const stage = document.createElement("main")

    stage.className = "stage"

    const frameBox = document.createElement("div")

    frameBox.className = "frame"

    const liveIframe = document.createElement("iframe")

    liveIframe.title = target.slug
    liveIframe.dataset.src = target.innerNoHash
    liveIframe.setAttribute("allow", "clipboard-write; fullscreen")
    liveIframe.allowFullscreen = true
    liveIframe.src = target.innerSrc

    const revealLive = () => {
      liveIframe.dataset.obLoaded = "1"
      liveIframe.classList.add("ready")
    }

    liveIframe.addEventListener("load", revealLive, { signal: optSignal })
    addEventListener(
      "message",
      (e) => {
        if (
          e.source === liveIframe.contentWindow &&
          e.origin === target.appOrigin &&
          e.data &&
          e.data.openbelt === "page"
        ) {
          revealLive()
        }
      },
      { signal: optSignal },
    )

    const fallback = setTimeout(() => liveIframe.classList.add("ready"), 800)

    optSignal.addEventListener("abort", () => clearTimeout(fallback))

    frameBox.appendChild(liveIframe)
    stage.appendChild(frameBox)
    canvas.appendChild(stage)
    canvasWrap.replaceChildren(head, canvas)
    document.title = target.slug + " · OpenBelt"

    // Hydrate full frame chrome, panel, and scripts in place without detaching liveIframe.
    let html

    try {
      html = await fetchPage(target.pathSearch)
    } catch {
      if (mine !== navSeq) return

      optCtrl?.abort()
      optCtrl = null
      location.assign(target.url)

      return
    }

    if (mine !== navSeq) return

    const next = new DOMParser().parseFromString(html, "text/html")
    const nextIframe = next.body.querySelector("iframe")
    const nextHead = next.body.querySelector("header.head")

    if (
      !nextIframe ||
      !nextHead ||
      !liveIframe.isConnected ||
      nextIframe.dataset.src !== liveIframe.dataset.src
    ) {
      if (!nextIframe) {
        optCtrl?.abort()
        optCtrl = null
        location.assign(target.url)

        return
      }

      applyFull(html, false, true)

      return
    }

    optCtrl?.abort()
    optCtrl = null
    abortFrame()
    window.openbeltPage?.abort()
    delete window.openbeltPanel

    syncHeadStyle(next)
    document.title = next.title

    const nextShell = next.body.querySelector("#ob-shell")

    if (nextShell instanceof HTMLElement) {
      shell.dataset.sbForm = nextShell.dataset.sbForm ?? ""
      shell.dataset.sbPins = nextShell.dataset.sbPins ?? "[]"
      shell.dataset.sbActive = nextShell.dataset.sbActive ?? ""
    }

    const curHead = canvasWrap.querySelector("header.head")

    if (curHead) curHead.replaceWith(nextHead)

    const nextSb = next.body.querySelector("#ob-sb")
    const curSb = document.getElementById("ob-sb")

    if (nextSb && curSb) {
      const sbY = curSb.scrollTop

      try {
        sessionStorage.setItem("openbelt.sidebar.scroll", String(sbY))
      } catch {}

      curSb.replaceWith(nextSb)
      nextSb.scrollTop = sbY
    }

    const nextFbScrim = next.body.querySelector(".fb-scrim")
    const curFbScrim = shell.querySelector(".fb-scrim")

    if (nextFbScrim && curFbScrim) curFbScrim.replaceWith(nextFbScrim)

    const nextFbPop = next.body.querySelector(".fb-pop")
    const curFbPop = shell.querySelector(".fb-pop")

    if (nextFbPop && curFbPop) curFbPop.replaceWith(nextFbPop)

    const nextAside = next.body.querySelector("aside#panel")

    if (nextAside) shell.appendChild(nextAside)

    for (const child of Array.from(document.body.children)) {
      if (child !== shell) child.remove()
    }

    const scriptsToRun = [...next.body.querySelectorAll("script")].filter(isRunnableScript)

    for (const child of Array.from(next.body.children)) {
      if (child.id === "ob-shell") continue

      if (
        child.tagName === "SCRIPT" &&
        isRunnableScript(/** @type {HTMLScriptElement} */ (child))
      ) {
        continue
      }

      document.body.appendChild(child)
    }

    for (const old of scriptsToRun) {
      const script = document.createElement("script")

      for (const a of old.attributes) script.setAttribute(a.name, a.value)

      script.textContent = old.textContent
      document.body.appendChild(script)
    }

    dispatchEvent(new Event("openbelt:swap"))
  }

  /** @param {Event} event */
  const linkOf = (event) => {
    const target = event.target

    if (!(target instanceof Element)) return null

    if (target.closest("button, .card-more, [data-starter], [data-remove]")) return null

    const link = /** @type {HTMLAnchorElement | null} */ (target.closest("a[href]"))

    if (!link || link.target || link.hasAttribute("download")) return null

    return link
  }

  /** @param {Event} event */
  const warm = (event) => {
    const link = linkOf(event)

    if (!link) return

    const href = link.getAttribute("href") ?? ""
    const tab = tabTargetOf(href)

    if (tab && tab !== here()) {
      fetchPage(tab).catch(() => {})

      return
    }

    const app = appTargetOf(href)

    if (app && app.pathSearch !== here()) {
      preconnect(app.appOrigin)
      fetchPage(app.pathSearch).catch(() => {})
    }
  }

  window.openbeltNav = (href, fromEl = null) => {
    const tab = tabTargetOf(href)

    if (tab) {
      if (tab !== here()) showTab(tab, true).catch(() => {})

      return true
    }

    const app = appTargetOf(href)

    if (app) {
      if (app.url !== here() + location.hash)
        openApp(app, true, fromEl instanceof Element ? fromEl : null).catch(() => {})

      return true
    }

    return false
  }

  addEventListener("touchstart", warm, { capture: true, passive: true })
  addEventListener("pointerdown", warm, true)
  addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return
    }

    const link = linkOf(e)

    if (!link) return

    const href = link.getAttribute("href") ?? ""
    const tab = tabTargetOf(href)

    if (tab) {
      e.preventDefault()

      if (tab !== here()) showTab(tab, true).catch(() => {})

      return
    }

    const app = appTargetOf(href)

    if (app) {
      e.preventDefault()

      if (app.url !== here() + location.hash) openApp(app, true, link).catch(() => {})
    }
  })
  addEventListener("popstate", (e) => {
    const pop = /** @type {PopStateEvent & { hasUAVisualTransition?: boolean }} */ (e)
    const now = here()

    if (now === shown) return

    if (TABS.includes(now)) {
      showTab(now, false, pop.hasUAVisualTransition ?? false).catch(() => {})

      return
    }

    const app = appTargetOf(now + location.hash)

    if (app) {
      openApp(app, false, null).catch(() => {})

      return
    }

    location.reload()
  })
  addEventListener("load", ahead)
}
