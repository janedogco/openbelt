{
  const init = () => {
    const tools = document.getElementById("tools")

    const rows = tools
      ? [...tools.querySelectorAll("[data-kind]")].filter((el) => el instanceof HTMLElement)
      : []

    if (rows.length === 0 || !tools) return

    const find = /** @type {HTMLInputElement | null} */ (document.getElementById("tool-find"))

    const chips = [...tools.querySelectorAll("[data-show]")].filter(
      (el) => el instanceof HTMLElement,
    )

    const none = document.getElementById("tools-none")
    const key = "tools:" + location.pathname
    let show = "all"

    const apply = () => {
      const q = (find?.value ?? "").trim().toLowerCase()
      let shown = 0

      for (const r of rows) {
        const fits =
          show === "all" || (show === "off" ? r.dataset.on === "false" : r.dataset.kind === show)

        r.hidden = !(fits && (q === "" || (r.dataset.find ?? "").includes(q)))

        if (!r.hidden) shown++
      }

      for (const c of chips) c.setAttribute("aria-pressed", String(c.dataset.show === show))

      if (none) none.hidden = shown > 0

      sessionStorage.setItem(key, JSON.stringify({ show, q: find?.value ?? "" }))
    }

    try {
      const kept = JSON.parse(sessionStorage.getItem(key) ?? "null")

      if (kept && chips.some((c) => c.dataset.show === kept.show)) show = kept.show

      if (kept && find) find.value = kept.q
    } catch {}

    for (const c of chips) {
      c.addEventListener("click", () => {
        show = c.dataset.show ?? "all"
        apply()
      })
    }

    find?.addEventListener("input", apply)
    find?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") e.preventDefault()
    })
    apply()
  }

  init()
}
