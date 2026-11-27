// An agent's pages (pages/agent-access.ts): a form.autosave saves when one of its radios changes; a [data-filter] box's Find
// field and chips (data-show: all, on, off, yours) show the rows (data-find, and data-on / data-off / data-yours) that match,
// hiding a group ([data-group]) left with none and showing [data-none] when nothing matches.
{
  for (const form of document.querySelectorAll("form.autosave")) {
    if (!(form instanceof HTMLFormElement)) continue

    form.addEventListener("change", (e) => {
      if (!(e.target instanceof HTMLInputElement) || e.target.type !== "radio") return

      form.setAttribute("aria-busy", "true")
      form.requestSubmit()
    })
  }

  for (const box of document.querySelectorAll("[data-filter]")) {
    const rows = [...box.querySelectorAll("[data-find]")].filter((el) => el instanceof HTMLElement)
    const find = box.querySelector("[data-q]")
    const none = box.querySelector("[data-none]")
    let show = "all"

    const apply = () => {
      const q = find instanceof HTMLInputElement ? find.value.trim().toLowerCase() : ""
      let seen = 0

      for (const row of rows) {
        const ok =
          (show === "all" || row.dataset[show] === "true") &&
          (q === "" || (row.dataset["find"] ?? "").includes(q))

        row.hidden = !ok

        if (ok) seen++
      }

      for (const group of box.querySelectorAll("[data-group]")) {
        if (!(group instanceof HTMLElement)) continue

        group.hidden = [...group.querySelectorAll("[data-find]")].every(
          (row) => row instanceof HTMLElement && row.hidden,
        )
      }

      if (none instanceof HTMLElement) none.hidden = seen > 0
    }

    for (const chip of box.querySelectorAll("[data-show]")) {
      if (!(chip instanceof HTMLElement)) continue

      chip.addEventListener("click", () => {
        show = chip.dataset["show"] ?? "all"

        for (const other of box.querySelectorAll("[data-show]"))
          other.setAttribute("aria-pressed", String(other === chip))

        apply()
      })
    }

    find?.addEventListener("input", apply)
  }
}
