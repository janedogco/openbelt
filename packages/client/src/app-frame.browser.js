{
  const init = () => {
    if (window.parent === window) return

    const workspace = location.host.replace(/^[^.]*?--/, "")
    let sent = ""

    const page = () => {
      const at = location.pathname + location.search + location.hash
      const title = document.title

      if (at + "\n" + title === sent) return

      sent = at + "\n" + title
      parent.postMessage({ openbelt: "page", at, title }, location.protocol + "//" + workspace)
    }

    for (const k of /** @type {const} */ (["pushState", "replaceState"])) {
      const original = history[k]

      history[k] = function (...args) {
        const r = original.apply(this, args)

        page()

        return r
      }
    }

    addEventListener("popstate", page)
    addEventListener("hashchange", page)
    addEventListener("pageshow", () => {
      sent = ""
      page()
    })
    new MutationObserver(page).observe(document.head || document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
    })
    page()

    addEventListener("keydown", (e) => {
      if (
        e.defaultPrevented ||
        !(e.metaKey || e.ctrlKey) ||
        e.altKey ||
        e.shiftKey ||
        e.key.toLowerCase() !== "k"
      )
        return

      e.preventDefault()
      parent.postMessage({ openbelt: "palette" }, location.protocol + "//" + workspace)
    })

    addEventListener(
      "click",
      (e) => {
        const a = e.target instanceof Element ? e.target.closest("a[href]") : null

        if (!(a instanceof HTMLAnchorElement) || (a.target !== "" && a.target !== "_self")) return

        const to = new URL(a.href, location.href)

        if (
          to.host === workspace ||
          (to.host !== location.host && to.host.endsWith("--" + workspace))
        )
          a.target = "_top"
      },
      true,
    )

    addEventListener("message", (e) => {
      if (e.source !== window.parent || e.origin !== location.protocol + "//" + workspace) return

      if (e.data && e.data.openbelt === "autoUpdate" && typeof e.data.value === "boolean") {
        if (window.__openbelt) window.__openbelt.autoUpdate = e.data.value

        dispatchEvent(new CustomEvent("openbelt:autoUpdate", { detail: e.data.value }))
      }

      if (
        e.data &&
        e.data.openbelt === "theme" &&
        (e.data.value === "light" || e.data.value === "dark" || e.data.value === "system")
      ) {
        if (window.__openbeltSetTheme) window.__openbeltSetTheme(e.data.value)
      }
    })
  }

  init()
}
