{
  document.addEventListener("click", (e) => {
    const target = e.target

    if (!(target instanceof Element)) return

    const b = /** @type {HTMLElement | null} */ (target.closest("[data-copy]"))

    if (!b) return

    navigator.clipboard?.writeText(b.dataset.copy ?? "").then(
      () => {
        b.dataset.done = ""
        setTimeout(() => delete b.dataset.done, 1600)

        return undefined
      },
      () => undefined,
    )
  })
}
