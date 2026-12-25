{
  const TABS = ["/", "/?mine=1", "/?tab=starters", "/?tab=archived", "/?tab=trash"]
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
   * @param {boolean} [launch]
   */
  const fetchPage = (url, prefetch = false, launch = false) => {
    const was = kept.get(url)

    if (was && Date.now() - was.at < KEEP) return was.page

    /** @type {Record<string, string>} */
    const headers = launch ? { "x-openbelt-launch": "1" } : { "x-openbelt-frame": "1" }

    if (prefetch) headers["x-openbelt-prefetch"] = "1"

    const page = fetch(url, {
      credentials: "same-origin",
      headers,
      ...(launch ? { redirect: "error" } : {}),
    }).then((r) => {
      if (!r.ok || r.redirected || !(r.headers.get("content-type") || "").startsWith("text/html")) {
        throw new Error("not the page")
      }

      const targetCoi = (r.headers.get("cross-origin-embedder-policy") || "").trim() !== ""

      if (targetCoi !== window.crossOriginIsolated) {
        throw new Error("coi boundary")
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

    return {
      hash: parsed.hash,
      pathSearch: parsed.pathname + parsed.search,
      appOrigin: location.protocol + "//" + slug + "--" + location.host,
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

  /** @param {Event} event */
  const linkOf = (event) => {
    const target = event.target

    if (!(target instanceof Element)) return null

    if (target.closest("button, [data-starter], [data-remove]")) return null

    const link = /** @type {HTMLAnchorElement | null} */ (target.closest("a[href]"))

    if (!link || link.target || link.hasAttribute("download")) return null

    return link
  }

  /** @param {string} rawHref */
  const launchTargetOf = (rawHref) => {
    if (!rawHref.includes("?run=1") || !document.querySelector("main.apps #grid")) return null

    let url

    try {
      url = new URL(rawHref, location.href)
    } catch {
      return null
    }

    if (
      url.origin !== location.origin ||
      !HOME_STORE_RE.test(url.pathname) ||
      url.search !== "?run=1"
    )
      return null

    const slug = url.pathname.slice("/_apps/".length)

    const appOrigin =
      location.hostname.includes(".") &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(location.hostname) &&
      !location.hostname.includes(":")
        ? location.protocol + "//" + slug + "--" + location.host
        : null

    return { key: url.pathname + url.search, slug, appOrigin }
  }

  /** @param {Event} event */
  const warm = (event) => {
    const link = linkOf(event)

    if (!link) return

    const href = link.getAttribute("href") ?? ""
    const launch = launchTargetOf(href)

    if (launch && launch.key !== here()) {
      if (launch.appOrigin) preconnect(launch.appOrigin)

      if (!slowNet()) fetchPage(launch.key, true, true).catch(() => {})

      return
    }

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

  /**
   * @param {string} href
   * @param {boolean} push
   * @param {Element | null} [fromEl]
   */
  const launchFromGrid = (href, push, fromEl = null) => {
    const target = launchTargetOf(href)

    if (!target || !window.openbeltLaunch) return false

    const mine = ++navSeq

    if (target.appOrigin) preconnect(target.appOrigin)

    window.openbeltLaunch({
      ...target,
      href,
      push,
      fromEl,
      cached: readyHtml(target.key),
      isCurrent: () => mine === navSeq,
      markShown: () => {
        shown = here()
      },
      dropCache: () => {
        resolved.delete(target.key)
        kept.delete(target.key)
      },
      load: () => fetchPage(target.key, false, true),
    })

    return true
  }

  window.openbeltNav = (href, fromEl = null) => {
    if (window.crossOriginIsolated) return false

    if (launchFromGrid(href, true, fromEl instanceof Element ? fromEl : null)) return true

    const tab = tabTargetOf(href)

    if (tab) {
      const hash = new URL(href, location.href).hash

      if (tab !== here()) showTab(tab, true, false, hash).catch(() => {})

      return true
    }

    const app = appTargetOf(href)

    if (app) {
      if (app.pathSearch + app.hash !== here() + location.hash)
        showTab(app.pathSearch, true, true, app.hash).catch(() => {})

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

    if (href.includes("#") && tabTargetOf(href) === here() && new URL(href, location.href).hash)
      return

    if (window.openbeltNav?.(href, link)) e.preventDefault()
  })
  addEventListener("popstate", (e) => {
    const pop = /** @type {PopStateEvent & { hasUAVisualTransition?: boolean }} */ (e)
    const now = here()

    const dialog = document.querySelector("dialog.launcher[data-from]")

    if (dialog instanceof HTMLDialogElement && dialog.dataset.from === now) {
      ++navSeq
      window.openbeltFrame?.abort()
      shown = now
      document.title = dialog.dataset.title ?? document.title

      const finish = () => {
        if (!dialog.isConnected) return

        dialog.close()
        dialog.remove()

        if (dialog.hasAttribute("data-refresh")) showTab(now, false, true).catch(() => {})
      }

      if (!pop.hasUAVisualTransition && dialog.style.translate) {
        const exit = dialog.animate(
          [{ translate: dialog.style.translate }, { translate: "100%" }],
          {
            duration: 180,
            easing: "ease-out",
            fill: "forwards",
          },
        )

        void exit.finished.then(finish, finish)

        return
      }

      if (!pop.hasUAVisualTransition && dialog.hasAttribute("data-card")) {
        dialog.dispatchEvent(new Event("launch-return"))
        dialog.dataset.returning = ""

        const exit = dialog
          .getAnimations()
          .find((a) => a instanceof CSSAnimation && a.animationName === "app-return")

        if (exit) {
          void exit.finished.then(finish, finish)

          return
        }
      }

      finish()

      return
    }

    if (now === shown) {
      ++navSeq

      return
    }

    if (history.state?.launch && launchFromGrid(now, false)) return

    const tab = tabTargetOf(now)

    if (tab) {
      showTab(tab, false, pop.hasUAVisualTransition ?? false).catch(() => {})

      return
    }

    const app = appTargetOf(now + location.hash)

    if (app) {
      showTab(app.pathSearch, false, true, app.hash).catch(() => {})

      return
    }

    location.reload()
  })
  addEventListener("load", ahead)
}
