{
  document.getElementById("made")?.addEventListener("click", (e) => {
    const target = e.target

    if (!(target instanceof Element)) return

    const tab = /** @type {HTMLElement | null} */ (target.closest("[data-made-tab]"))

    if (!tab) return

    for (const t of document.querySelectorAll("[data-made-tab]")) {
      if (!(t instanceof HTMLElement)) continue

      const active = t === tab

      t.setAttribute("aria-selected", String(active))
      t.setAttribute("aria-pressed", String(active))

      const panel = document.getElementById("made-" + (t.dataset.madeTab ?? ""))

      if (panel) panel.hidden = !active
    }
  })

  const connect = /** @type {HTMLDialogElement | null} */ (document.getElementById("connect"))

  if (connect) {
    /** @param {string} name */
    const step = (name) => {
      for (const s of connect.querySelectorAll("[data-step]")) {
        if (s instanceof HTMLElement) s.hidden = s.dataset.step !== name
      }
    }

    connect.addEventListener("close", () => step("pick"))
    on(document, "click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const to = /** @type {HTMLElement | null} */ (target.closest("[data-step-to]"))

      if (!to) return

      step(to.dataset.stepTo ?? "")

      if (!connect.open) connect.showModal()

      const firstInput = connect.querySelector("[data-step]:not([hidden]) input")

      if (firstInput instanceof HTMLElement) firstInput.focus()
    })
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
