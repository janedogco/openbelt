{
  const init = () => {
    const btn = document.getElementById("name-btn")
    const menu = document.getElementById("name-menu")
    const open = /** @type {HTMLAnchorElement | null} */ (document.getElementById("name-open"))
    const copy = document.getElementById("name-copy")
    const pin = document.getElementById("name-pin")
    const share = document.getElementById("name-share")
    const said = copy?.querySelector("span")

    if (!btn || !menu || !open || !copy || !said) return

    const origin = new URL(open.href).origin
    const slug = location.pathname.split("/")[2] || ""
    const app = decodeURIComponent(slug)
    const base = "/a/" + slug

    const items = () => [...menu.querySelectorAll(".mi")].filter((el) => el instanceof HTMLElement)

    const syncPin = () => {
      if (!pin || !window.openbeltPinned) return

      const pinned = window.openbeltPinned().has(app)

      pin.dataset.pinned = pinned ? "1" : "0"

      const span = pin.querySelector("span")

      if (span) span.textContent = pinned ? "Unpin from sidebar" : "Pin to sidebar"
    }

    /**
     * @param {boolean} active
     * @param {boolean} [keys]
     */
    const show = (active, keys) => {
      menu.hidden = !active
      btn.setAttribute("aria-expanded", String(active))

      if (!active) return

      const at = location.pathname.slice(base.length) || "/"

      open.href = origin + "/_open?to=" + encodeURIComponent(at + location.search + location.hash)
      said.textContent = "Copy link"
      syncPin()

      if (keys) items()[0]?.focus()
    }

    btn.addEventListener("click", (e) => show(Boolean(menu.hidden), e.detail === 0))
    open.addEventListener("click", () => show(false))
    share?.addEventListener("click", () => show(false))
    pin?.addEventListener("click", () => {
      if (pin.getAttribute("aria-busy") === "true") return

      const next = pin.dataset.pinned !== "1"

      window
        .openbeltTogglePin?.(app, next, pin)
        .then((ok) => {
          if (!ok) return undefined

          syncPin()
          show(false)

          return undefined
        })
        .catch(() => {})
    })
    const sig = window.openbeltFrame ? { signal: window.openbeltFrame.signal } : undefined

    addEventListener("openbelt:sidebar", syncPin, sig)
    copy.addEventListener("click", () => {
      navigator.clipboard.writeText(location.href).then(
        () => {
          said.textContent = "Copied"
          setTimeout(() => show(false), 700)

          return undefined
        },
        () => {
          said.textContent = "Couldn't copy"

          return undefined
        },
      )
    })
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!menu.hidden && e.target instanceof Element && !e.target.closest(".namemenu"))
          show(false)
      },
      sig,
    )
    addEventListener("blur", () => show(false), sig)
    document.addEventListener(
      "keydown",
      (e) => {
        if (menu.hidden) return

        if (e.key === "Escape") {
          show(false)
          btn.focus()

          return
        }

        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return

        e.preventDefault()

        const list = items()
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
        const i = active ? list.indexOf(active) : -1

        list[(i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus()
      },
      sig,
    )
  }

  init()
}
