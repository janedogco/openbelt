{
  ;((/** @type {"light" | "dark" | "system"} */ chosen) => {
    const device = matchMedia("(prefers-color-scheme: dark)")
    const root = document.documentElement

    /** @returns {"light" | "dark"} */
    const of = () =>
      chosen === "light" || chosen === "dark" ? chosen : device.matches ? "dark" : "light"

    let theme = of()
    /** @type {"light" | "dark" | null} */
    let shown = root.hasAttribute("data-theme") ? null : theme

    if (shown !== null) root.dataset.theme = shown

    window.__openbeltTheme = () => theme

    const sync = () => {
      if (of() === theme) return

      theme = of()

      if (shown !== null && root.dataset.theme === shown) root.dataset.theme = shown = theme

      dispatchEvent(new CustomEvent("openbelt:theme", { detail: theme }))
    }

    window.__openbeltSetTheme = (next) => {
      chosen = next
      sync()
    }

    device.addEventListener("change", sync)
  })(__APP_THEME__)
}
