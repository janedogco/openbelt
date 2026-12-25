{
  /** @param {Event} event */
  const changeDevice = async (event) => {
    const button =
      event.target instanceof Element ? event.target.closest("button[data-device-target]") : null

    if (!(button instanceof HTMLButtonElement) || button.disabled) return
    const group = button.closest("[data-device-group]")
    const error = group?.querySelector("[role=alert]")

    if (!(error instanceof HTMLElement)) return
    const pinned = button.getAttribute("aria-pressed") !== "true"
    const { app, form, deviceTarget: target } = button.dataset
    button.disabled = true
    error.hidden = true

    try {
      const response = await fetch("/a/" + encodeURIComponent(app ?? "") + "/_pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form, pinned, target }),
      })

      if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
        error.hidden = false

        return
      }

      button.setAttribute("aria-pressed", String(pinned))

      if (button.closest("[data-device-list]")) {
        button.closest(".setting")?.remove()
        const count = group?.querySelector("[data-device-count]")
        const empty = group?.querySelector("[data-empty]")
        const n = group?.querySelectorAll(".setting").length ?? 0

        if (count) count.textContent = String(n)

        if (empty instanceof HTMLElement) empty.hidden = n !== 0
      }
    } catch {
      error.hidden = false
    } finally {
      button.disabled = false
    }
  }

  document.addEventListener(
    "click",
    (event) => {
      void changeDevice(event)
    },
    window.openbeltPage ? { signal: window.openbeltPage.signal } : false,
  )
}
