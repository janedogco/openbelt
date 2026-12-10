{
  const init = () => {
    const tools = document.getElementById("tools")

    const rows = tools
      ? [...tools.querySelectorAll("[data-kind]")].filter((el) => el instanceof HTMLElement)
      : []

    if (rows.length === 0 || !tools) return

    const find = /** @type {HTMLInputElement | null} */ (document.getElementById("tool-find"))
    const none = document.getElementById("tools-none")
    const key = "tools:" + location.pathname

    const accs = [...tools.querySelectorAll(".acc-grp")].filter((el) => el instanceof HTMLElement)

    /** @type {Map<HTMLElement, boolean>} */
    const remembered = new Map(accs.map((acc) => [acc, acc.dataset.open !== "false"]))

    /** @param {HTMLElement} acc @param {boolean} open */
    const setOpen = (acc, open) => {
      acc.dataset.open = String(open)
      acc.querySelector(".acc-trigger")?.setAttribute("aria-expanded", String(open))
    }

    for (const acc of accs) {
      acc.querySelector(".acc-trigger")?.addEventListener("click", () => {
        const next = acc.dataset.open !== "true"

        remembered.set(acc, next)
        setOpen(acc, next)
      })
    }

    const apply = () => {
      const q = (find?.value ?? "").trim().toLowerCase()
      let shown = 0

      for (const r of rows) {
        r.hidden = q !== "" && !(r.dataset.find ?? "").includes(q)

        if (!r.hidden) shown++
      }

      for (const g of tools.querySelectorAll("[data-group]")) {
        if (!(g instanceof HTMLElement)) continue

        const empty = [...g.querySelectorAll("[data-kind]")].every(
          (r) => r instanceof HTMLElement && r.hidden,
        )

        g.hidden = empty

        const acc = g.querySelector(".acc-grp")

        if (acc instanceof HTMLElement) {
          setOpen(acc, q !== "" ? !empty : (remembered.get(acc) ?? true))
        }
      }

      if (none) none.hidden = shown > 0

      if (find) sessionStorage.setItem(key, JSON.stringify({ q: find.value }))
    }

    try {
      const kept = JSON.parse(sessionStorage.getItem(key) ?? "null")

      if (kept && find && typeof kept.q === "string") find.value = kept.q
    } catch {}

    find?.addEventListener("input", apply)
    find?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") e.preventDefault()
    })
    apply()
  }

  init()
}
