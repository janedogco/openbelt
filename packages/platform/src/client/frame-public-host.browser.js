{
  const init = () => {
    const frame = document.querySelector("iframe")

    if (!frame) return

    const named = document.title

    // The whole address, never the path alone: a path starting "//" would read as another host. __FRAMED_QUERY__ last in its query asks
    // for the page itself, which a CDN may keep; the page takes it off its address, and so does follow() for a page that didn't.
    const [at = "", ...hash] = location.href.split("#")
    const stripFramed = new RegExp("[?&]" + __FRAMED_QUERY__ + "$")

    frame.src =
      at +
      (at.includes("?") ? "&" : "?") +
      __FRAMED_QUERY__ +
      (hash.length === 0 ? "" : "#" + hash.join("#"))

    const focus = () => {
      if (document.activeElement === document.body || document.activeElement === frame) {
        frame.focus()
        frame.contentWindow?.focus()
      }
    }

    focus()

    const follow = () => {
      try {
        const inner = frame.contentWindow
        const doc = frame.contentDocument

        if (!inner || !doc) return

        const page = inner.location
        const nextAt = page.pathname + page.search.replace(stripFramed, "") + page.hash

        if (
          page.origin === location.origin &&
          nextAt !== location.pathname + location.search + location.hash
        ) {
          history.replaceState(history.state, "", nextAt)
        }

        document.title = doc.title.trim().slice(0, 200) || named
      } catch {}
    }

    frame.addEventListener("load", () => {
      focus()
      follow()

      try {
        const inner = /** @type {(Window & typeof globalThis) | null} */ (frame.contentWindow)
        const doc = frame.contentDocument

        if (!inner || !doc) return

        new inner.MutationObserver(follow).observe(doc.head, {
          subtree: true,
          childList: true,
          characterData: true,
        })

        for (const k of /** @type {const} */ (["pushState", "replaceState"])) {
          const original = inner.history[k]

          inner.history[k] = function (...args) {
            const r = original.apply(this, args)

            follow()

            return r
          }
        }

        inner.addEventListener("popstate", follow)
        inner.addEventListener("hashchange", follow)
      } catch {}
    })
  }

  init()
}
