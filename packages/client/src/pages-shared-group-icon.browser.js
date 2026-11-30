{
  const ICON_WORDS = __GROUP_ICON_WORDS__

  /** @param {string} name */
  const iconOfName = (name) => {
    for (const word of name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .toReversed()) {
      const picked =
        ICON_WORDS[word] ?? (word.endsWith("s") ? ICON_WORDS[word.slice(0, -1)] : undefined)

      if (picked !== undefined) return picked
    }

    return __GROUP_ICON_DEFAULT__
  }

  for (const find of document.querySelectorAll("[data-icon-find]")) {
    if (!(find instanceof HTMLInputElement)) continue

    const picker = find.closest("[popover]")

    if (!picker) continue

    find.addEventListener("input", () => {
      const q = find.value.trim().toLowerCase()
      let any = false

      for (const b of picker.querySelectorAll(".gpick")) {
        if (!(b instanceof HTMLElement)) continue

        b.hidden = q !== "" && !(b.dataset.words ?? "").split(" ").some((w) => w.startsWith(q))
        any ||= !b.hidden
      }

      const empty = /** @type {HTMLElement | null} */ (picker.querySelector("[data-icon-none]"))

      if (empty) empty.hidden = any
    })

    // Enter searches, not the form: it would make the group, or pick the first icon.
    find.addEventListener("keydown", (e) => {
      if (e.key === "Enter") e.preventDefault()
    })
    picker.addEventListener("toggle", (e) => {
      if (/** @type {ToggleEvent} */ (e).newState === "open") find.focus()
    })
  }

  for (const picker of document.querySelectorAll("[data-icon-for]")) {
    if (!(picker instanceof HTMLElement)) continue

    const form = picker.closest("form")
    const name = /** @type {HTMLInputElement | null} */ (form?.querySelector("input[name=name]"))
    const field = /** @type {HTMLInputElement | null} */ (form?.querySelector("input[name=icon]"))
    const tile = form?.querySelector(".gtile")

    if (!form || !name || !field || !tile) continue

    /** @param {string} iconName */
    const show = (iconName) => {
      for (const b of picker.querySelectorAll(".gpick")) {
        if (b instanceof HTMLElement)
          b.setAttribute("aria-pressed", String(b.dataset.icon === iconName))
      }

      const chosen = picker.querySelector('[data-icon="' + iconName + '"]')

      if (chosen) tile.innerHTML = chosen.innerHTML
    }

    name.addEventListener("input", () => {
      if (field.value === "") show(iconOfName(name.value))
    })
    picker.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const b = /** @type {HTMLElement | null} */ (target.closest("[data-icon]"))

      if (!b) return

      const iconName = b.dataset.icon ?? ""

      field.value = iconName
      show(iconName)
      picker.hidePopover()
      name.focus()
    })
  }
}
