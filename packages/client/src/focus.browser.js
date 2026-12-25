{
  const root = document.documentElement
  /** @param {"pointer" | "keyboard"} mode */
  const set = (mode) => root.setAttribute("data-focus", mode)

  /** @param {EventTarget | null} target */
  const isTextTarget = (target) =>
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement &&
      !/^(button|checkbox|color|file|image|radio|range|reset|submit)$/.test(target.type)) ||
    (target instanceof HTMLElement && target.isContentEditable)

  const NAV_KEYS = new Set([
    "Tab",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
  ])

  set("pointer")
  window.addEventListener("pointerdown", () => set("pointer"), true)
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return

      if (event.key === "Tab" || (NAV_KEYS.has(event.key) && !isTextTarget(event.target)))
        set("keyboard")
    },
    true,
  )
  window.addEventListener(
    "click",
    (event) => {
      if (event.isTrusted && event.detail === 0 && !isTextTarget(document.activeElement))
        set("keyboard")
    },
    true,
  )
}
