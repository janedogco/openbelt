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

        // Chrome installs from the top page's manifest, and the app's page is in this frame: its manifest counts for the bar too.
        const theirs = /** @type {HTMLLinkElement | null} */ (
          doc.querySelector('link[rel="manifest"]')
        )

        const ours = /** @type {HTMLLinkElement | null} */ (
          document.querySelector('link[rel="manifest"]')
        )

        if (theirs !== null && theirs.href !== ours?.href) {
          const link = ours ?? document.head.appendChild(document.createElement("link"))

          link.rel = "manifest"
          link.href = theirs.href
        }
      } catch {}
    }

    // Chrome offers the install to the top page: the app's page, where its Install button listens, gets the offer (and hears of the install).
    /** @type {(Event & { prompt?: () => Promise<unknown>; userChoice?: Promise<unknown> }) | null} */
    let offer = null

    const handOffer = () => {
      const inner = /** @type {(Window & typeof globalThis) | null} */ (frame.contentWindow)

      if (offer === null || inner === null) return

      const held = offer

      try {
        inner.dispatchEvent(
          Object.assign(new inner.Event("beforeinstallprompt", { cancelable: true }), {
            prompt: () => held.prompt?.(),
            userChoice: held.userChoice,
          }),
        )
      } catch {}
    }

    addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault()
      offer = event
      handOffer()
    })

    addEventListener("appinstalled", () => {
      offer = null

      try {
        frame.contentWindow?.dispatchEvent(new Event("appinstalled"))
      } catch {}
    })

    frame.addEventListener("load", () => {
      focus()
      follow()
      handOffer()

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
