{
  const TABS = ["/", "/?mine=1", "/?tab=starters", "/?tab=archived"]
  const HOME_STORE_RE = /^\/_apps\/[a-z0-9][a-z0-9-]*$/i
  const SLUG_PARAM_RE = /^[a-z0-9-]+$/

  const SETTINGS_EXACT = new Set(__SETTINGS_EXACT__)

  const SETTINGS_SUB = [
    /^\/connections\/[a-z][a-z0-9-]{0,29}$/,
    /^\/agents\/[gt]_[0-9a-f]{1,64}(?:\/(?:activity|apps|apps\/pick|connections)|\/connections\/[a-z][a-z0-9-]{0,29}(?:\/tools)?)?$/,
    /^\/admin\/people\/[^/]+$/,
    /^\/admin\/groups\/[^/]+$/,
    /^\/admin\/requests\/[^/]+\/[^/]+$/,
    /^\/admin\/connections\/add\/[^/]+$/,
  ]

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
  let aheadSeq = 0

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
    window.openbeltStudio?.destroy()
    delete window.openbeltStudio
    window.openbeltFrame?.abort()
    delete window.openbeltFrame
    delete window.openbeltPanelData
  }

  /**
   * @param {string} url
   * @param {boolean} [prefetch]
   */
  const fetchPage = (url, prefetch = false) => {
    const was = kept.get(url)

    if (was && Date.now() - was.at < KEEP) return was.page

    /** @type {Record<string, string>} */
    const headers = { "x-openbelt-frame": "1" }

    if (prefetch) headers["x-openbelt-prefetch"] = "1"

    const page = fetch(url, {
      credentials: "same-origin",
      headers,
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

  const slowNet = () => {
    const conn = navigator.connection

    return (
      conn?.saveData === true || conn?.effectiveType === "slow-2g" || conn?.effectiveType === "2g"
    )
  }

  const ahead = () => {
    const mine = ++aheadSeq

    if (slowNet() || document.hidden) return

    const at = here()

    /** @type {Array<string>} */
    const queue = []

    /** @param {string | null} target */
    const enqueue = (target) => {
      if (target && target !== at && !queue.includes(target)) queue.push(target)
    }

    for (const a of document.querySelectorAll(
      "nav.tabs a[href], nav.seg a[href], nav.chips a[href], .page-rail a[href]",
    )) {
      enqueue(tabTargetOf(a.getAttribute("href") ?? ""))
    }

    if (/^\/agents\/[gt]_[0-9a-f]{1,64}$/.test(location.pathname)) {
      for (const a of document.querySelectorAll("main a.crow[href]")) {
        const target = tabTargetOf(a.getAttribute("href") ?? "")

        if (
          target &&
          /^\/agents\/[gt]_[0-9a-f]{1,64}\/(?:apps|connections|activity)$/.test(target)
        ) {
          enqueue(target)
        }
      }
    }

    const rail = document.querySelector("nav.wsnav")

    if (rail) {
      for (const a of rail.querySelectorAll("a[href]")) {
        enqueue(tabTargetOf(a.getAttribute("href") ?? ""))
      }

      if (at !== "/") enqueue("/")
    } else if (location.pathname === "/" || HOME_STORE_RE.test(location.pathname)) {
      if (at !== "/") enqueue("/")

      const settingsBtn = document.getElementById("settings-button")

      if (settingsBtn instanceof HTMLAnchorElement) {
        enqueue(tabTargetOf(settingsBtn.getAttribute("href") ?? ""))
      }
    }

    if (queue.length === 0) return

    setTimeout(
      () => {
        if (mine !== aheadSeq || document.hidden || slowNet()) return

        let idx = 0

        const next = () => {
          if (mine !== aheadSeq || document.hidden || slowNet() || idx >= queue.length) return

          const url = queue[idx++]

          if (!url) return

          fetchPage(url, true)
            .catch(() => {})
            .finally(() => {
              if (mine === aheadSeq && !document.hidden) next()
            })
        }

        next()
        next()
      },
      rail ? 80 : 160,
    )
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

    // Same as the server's frame: `_ob_*` pairs are the frame's own, every other pair reaches the app as it came.
    const keptQuery = parsed.search
      .slice(1)
      .split("&")
      .filter((pair) => !pair.startsWith("_ob_"))
      .join("&")

    const innerSearch = keptQuery === "" ? "" : "?" + keptQuery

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

    if (TABS.includes(key)) return key

    const path = parsed.pathname

    if (path === "/") {
      const params = parsed.searchParams

      if (
        params.get("tab") === "starters" &&
        SLUG_PARAM_RE.test(params.get("starter") ?? "") &&
        params.size === 2
      ) {
        return key
      }

      if (
        SLUG_PARAM_RE.test(params.get("category") ?? "") &&
        !params.has("grid") &&
        !params.has("palette") &&
        !params.has("change") &&
        !params.has("from")
      ) {
        return key
      }

      return null
    }

    if (HOME_STORE_RE.test(path)) return parsed.search === "" ? key : null

    if (
      path === "/connections" &&
      (parsed.searchParams.has("connect") ||
        parsed.searchParams.has("signed_in") ||
        parsed.searchParams.has("c"))
    ) {
      return null
    }

    if (path === "/admin/billing" && parsed.searchParams.has("checkout")) return null

    return SETTINGS_EXACT.has(path) || SETTINGS_SUB.some((re) => re.test(path)) ? key : null
  }

  /** @param {Document} next */
  const syncHeadStyle = (next) => {
    const nextStyle = next.head.querySelector("style[data-page-style]")
    const curStyle = document.head.querySelector("style[data-page-style]")

    if (nextStyle && curStyle) {
      if (curStyle.textContent !== nextStyle.textContent) {
        curStyle.textContent = nextStyle.textContent
      }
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
    const next = new DOMParser().parseFromString(html, "text/html")

    if (!next.head.querySelector("style[data-page-style]")) return false

    const sameShell =
      (document.querySelector("nav.wsnav") !== null &&
        next.body.querySelector("nav.wsnav") !== null) ||
      (document.querySelector("main.page") !== null &&
        next.body.querySelector("main.page") !== null)

    optCtrl?.abort()
    optCtrl = null
    abortFrame()
    window.openbeltPage?.abort()
    delete window.openbeltPanel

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
      shown = here()

      const hash = location.hash

      if (push && hash.length > 1) {
        const anchor = document.getElementById(hash.slice(1))

        if (anchor) anchor.scrollIntoView()
        else scrollTo(0, 0)
      } else {
        scrollTo(0, push ? 0 : (history.state?.y ?? 0))
      }
    }

    if (
      !skipVt &&
      !sameShell &&
      typeof document.startViewTransition === "function" &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      document.startViewTransition(apply)
    } else {
      apply()
    }

    ahead()

    return true
  }

  /**
   * @param {string} url
   * @param {boolean} push
   * @param {boolean} [skipVt]
   * @param {string} [hash]
   */
  const showTab = async (url, push, skipVt = false, hash = "") => {
    const mine = ++navSeq

    ++aheadSeq

    let html = readyHtml(url)

    if (html === null) {
      try {
        html = await fetchPage(url)
      } catch {
        location.assign(url + hash)

        return
      }
    }

    if (mine !== navSeq) return

    if (push) {
      history.replaceState({ ...history.state, y: scrollY }, "")
      history.pushState({ tab: url }, "", url + hash)
    }

    shown = url
    window.openbeltPop = !push

    if (!applyFull(html, push, skipVt)) location.assign(url + hash)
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
      if (!applyFull(cached, push, true)) location.assign(target.url)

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

    const youMenu = document.getElementById("you-menu")

    if (youMenu) youMenu.hidden = true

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

    shell.classList.remove("panel-open", "ag-mode")
    shell.querySelector("aside#panel")?.remove()
    shell.querySelector("#ob-bar")?.remove()

    const head = document.createElement("header")

    head.className = "head"

    const backLink = document.createElement("a")

    backLink.className = "btn btn-ghost btn-square app-back"
    backLink.id = "app-back"
    backLink.href = "/"
    backLink.setAttribute("aria-label", "Back to Apps")
    backLink.title = "Back to Apps"
    backLink.innerHTML =
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>'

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
    head.appendChild(backLink)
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

      if (!applyFull(html, false, true)) location.assign(target.url)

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
    }

    const curHead = canvasWrap.querySelector("header.head")

    if (curHead) curHead.replaceWith(nextHead)

    // Studio's draft banner portals into this slot, which sits before the stage the optimistic shell already built.
    const nextBanner = next.body.querySelector("#studio-banner")

    if (nextBanner) stage.before(nextBanner)

    const nextSb = next.body.querySelector("#ob-sb")
    const curSb = document.getElementById("ob-sb")

    if (nextSb && curSb) curSb.replaceWith(nextSb)
    else if (nextSb) shell.insertBefore(nextSb, canvasWrap)
    else if (curSb) curSb.remove()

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

    if (target.closest("button, [data-starter], [data-remove]")) return null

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
      fetchPage(tab, true).catch(() => {})

      return
    }

    const app = appTargetOf(href)

    if (app && app.pathSearch !== here()) {
      preconnect(app.appOrigin)

      if (event.type !== "mouseover" && event.type !== "focusin") {
        fetchPage(app.pathSearch, true).catch(() => {})
      }
    }
  }

  window.openbeltNav = (href, fromEl = null) => {
    const tab = tabTargetOf(href)

    if (tab) {
      const hash = new URL(href, location.href).hash

      if (tab !== here()) showTab(tab, true, false, hash).catch(() => {})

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

  addEventListener(
    "submit",
    (e) => {
      if (
        !e.defaultPrevented &&
        e.target instanceof HTMLFormElement &&
        e.target.method.toLowerCase() !== "get"
      ) {
        kept.clear()
        resolved.clear()
      }
    },
    true,
  )
  addEventListener("mouseover", warm, { capture: true, passive: true })
  addEventListener("focusin", warm, true)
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
      const hash = new URL(href, location.href).hash

      if (tab === here()) {
        if (hash === "") e.preventDefault()

        return
      }

      e.preventDefault()
      showTab(tab, true, false, hash).catch(() => {})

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

    const tab = tabTargetOf(now)

    if (tab) {
      showTab(tab, false, pop.hasUAVisualTransition ?? false).catch(() => {})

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
