{
  const init = () => {
    const form = /** @type {HTMLFormElement | null} */ (document.querySelector("#consent form"))
    const sheet = /** @type {HTMLDialogElement | null} */ (document.getElementById("access"))

    if (!form || !sheet) return

    const dials = sheet.querySelector("[data-dials]")

    const choice = () => {
      const level = /** @type {RadioNodeList | HTMLInputElement | null} */ (
        form.elements.namedItem("level")
      )?.value

      const apps = /** @type {RadioNodeList | HTMLInputElement | null} */ (
        form.elements.namedItem("apps")
      )?.value

      return apps !== "every"
        ? "custom"
        : level === "all"
          ? "full"
          : level === "look"
            ? "read"
            : "custom"
    }

    const paint = () => {
      const active = choice()

      for (const b of form.querySelectorAll("[data-preset]")) {
        if (b instanceof HTMLElement)
          b.setAttribute("aria-pressed", String(b.dataset.preset === active))
      }
    }

    form.querySelector(".seg.access")?.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const b = /** @type {HTMLElement | null} */ (target.closest("[data-preset]"))

      if (!b) return

      if (b.dataset.preset === "custom") {
        sheet.showModal()

        return
      }

      window.dialsSet?.(dials, b.dataset.preset === "full" ? "all" : "look", "every")
      paint()
    })
    sheet.querySelector("[data-done]")?.addEventListener("click", () => sheet.close())
    sheet.addEventListener("close", paint)
    paint()
  }

  init()
}
