{
  const changeSheet = /** @type {HTMLDialogElement | null} */ (document.getElementById("change"))

  if (changeSheet) {
    const f = changeSheet.querySelector("form")
    const save = /** @type {HTMLButtonElement | null} */ (changeSheet.querySelector(".save"))

    if (f && save) {
      document.addEventListener("click", (e) => {
        const target = e.target

        if (!(target instanceof Element)) return

        const b = /** @type {HTMLElement | null} */ (target.closest("[data-change]"))

        if (!b) return

        f.action = "/settings/" + (b.dataset.change ?? "") + "/change"

        const idField = /** @type {HTMLInputElement | null} */ (f.elements.namedItem("id"))

        if (idField) idField.value = b.dataset.id ?? ""

        const heading = changeSheet.querySelector("h2")

        if (heading) heading.textContent = "Access for " + (b.dataset.name ?? "")

        window.dialsSet?.(
          changeSheet.querySelector("[data-dials]"),
          b.dataset.level ?? "",
          JSON.parse(b.dataset.apps ?? "[]"),
        )
        save.disabled = false
        save.textContent = "Save"
        changeSheet.showModal()
      })
      f.addEventListener("submit", () => {
        save.disabled = true
        save.textContent = "Saving"
      })
    }
  }

  for (const f of document.querySelectorAll("form.make")) {
    f.addEventListener("submit", () => {
      const b = /** @type {HTMLButtonElement | null} */ (f.querySelector("button[type=submit]"))

      if (!b) return

      b.disabled = true
      b.setAttribute("aria-busy", "true")
    })
  }
}
