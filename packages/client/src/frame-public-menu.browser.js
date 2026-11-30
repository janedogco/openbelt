{
  const init = () => {
    const btn = document.getElementById("name-btn")
    const menu = document.getElementById("name-menu")
    const copy = document.getElementById("name-copy")
    const said = copy?.querySelector("span")

    if (!btn || !menu || !copy || !said) return

    const items = () => [...menu.querySelectorAll(".mi")].filter((el) => el instanceof HTMLElement)

    /**
     * @param {boolean} active
     * @param {boolean} [keys]
     */
    const show = (active, keys) => {
      menu.hidden = !active
      btn.setAttribute("aria-expanded", String(active))

      if (!active) return

      said.textContent = "Copy link"

      if (keys) items()[0]?.focus()
    }

    btn.addEventListener("click", (e) => show(Boolean(menu.hidden), e.detail === 0))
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
    document.addEventListener("pointerdown", (e) => {
      if (!menu.hidden && e.target instanceof Element && !e.target.closest(".namemenu")) show(false)
    })
    addEventListener("blur", () => show(false))
    document.addEventListener("keydown", (e) => {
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
    })
  }

  init()
}
