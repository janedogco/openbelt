const life = (() => {
  window.openbeltPage?.abort()
  window.openbeltPage = new AbortController()

  return window.openbeltPage.signal
})()

/**
 * @param {EventTarget} target
 * @param {string} type
 * @param {EventListenerOrEventListenerObject} listener
 * @param {AddEventListenerOptions} [options]
 */
const on = (target, type, listener, options) =>
  target.addEventListener(type, listener, { ...options, signal: life })

{
  const viewingAs = document.querySelector("form.vas")

  if (viewingAs) {
    on(viewingAs, "submit", (event) => {
      ;/** @type {SubmitEvent} */ (event).submitter?.setAttribute("aria-busy", "true")
    })
  }

  for (const switcherLink of document.querySelectorAll("[data-ws-switch]")) {
    if (!(switcherLink instanceof HTMLAnchorElement)) continue

    const switcherLabel = switcherLink.querySelector(".ws-name")

    if (!switcherLabel) continue

    const label = switcherLabel.textContent

    switcherLink.addEventListener("click", (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        switcherLink.target === "_blank"
      ) {
        return
      }

      switcherLabel.textContent = "Opening\u2026"
      switcherLink.setAttribute("aria-busy", "true")
    })
    on(window, "pageshow", () => {
      switcherLabel.textContent = label
      switcherLink.removeAttribute("aria-busy")

      const menu = document.getElementById("you-menu")
      const button = document.getElementById("you-button")

      if (menu) menu.hidden = true

      button?.setAttribute("aria-expanded", "false")
    })
  }

  if (!location.pathname.startsWith("/a/") && new URL(location.href).searchParams.has("open")) {
    const address = new URL(location.href)

    address.searchParams.delete("open")
    history.replaceState(null, "", address.pathname + address.search + address.hash)
  }
}
