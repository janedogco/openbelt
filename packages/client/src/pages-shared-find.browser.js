{
  const find = /** @type {HTMLInputElement | null} */ (document.getElementById("find"))

  if (find) {
    const items = [...document.querySelectorAll("main [data-find]")].filter(
      (el) => el instanceof HTMLElement,
    )

    const none = document.getElementById("none")

    const folded = [...document.querySelectorAll("main details.list-of")].filter(
      (el) => el instanceof HTMLDetailsElement,
    )

    const groups = [...document.querySelectorAll("main .ct-group")].filter(
      (el) => el instanceof HTMLElement,
    )

    const apply = () => {
      const q = find.value.trim().toLowerCase()
      let matched = 0

      for (const r of items) {
        const hit = q === "" || (r.dataset.find ?? "").includes(q)

        if (hit) matched++

        r.hidden = !hit
      }

      for (const d of folded) {
        const any = [...d.querySelectorAll("[data-find]")].some(
          (r) => r instanceof HTMLElement && !r.hidden,
        )

        d.hidden = q !== "" && !any

        if (q !== "" && any) d.open = true
      }

      for (const g of groups) {
        const any = [...g.querySelectorAll("[data-find]")].some(
          (r) => r instanceof HTMLElement && !r.hidden,
        )

        g.hidden = !any
      }

      if (none) none.hidden = matched > 0
    }

    find.addEventListener("input", apply)
    none?.querySelector("[data-clear-find]")?.addEventListener("click", () => {
      find.value = ""
      apply()
      find.focus()
    })
    on(window, "keydown", (e) => {
      if (
        /** @type {KeyboardEvent} */ (e).key !== "/" ||
        (e.target instanceof Element && e.target.closest("input, textarea, select"))
      ) {
        return
      }

      e.preventDefault()
      find.focus()
    })
  }
}
