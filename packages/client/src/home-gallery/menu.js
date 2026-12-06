/**
 * @typedef {import("./render.js").HomeGalleryData} HomeGalleryData
 * @typedef {import("./render.js").PageListener} PageListener
 */

/**
 * Confirm before removing an added starter app ([data-remove]).
 * @param {HomeGalleryData} data
 * @param {HTMLElement | null} grid
 * @param {(from: number) => Promise<void>} load
 * @param {PageListener} on
 * @param {() => void} [clearCache]
 */
export const bindAppMenu = (data, grid, load, on, clearCache) => {
  const confirmBox = /** @type {HTMLDialogElement | null} */ (
    document.getElementById("confirm-delete")
  )

  if (!confirmBox) return

  const gone = confirmBox.querySelector("h2 + p") ?? null
  const goes = gone?.textContent ?? ""

  /**
   * @param {string} name
   * @param {string} [stays]
   */
  const ask = (name, stays) => {
    confirmBox.dataset.app = name

    const heading = confirmBox.querySelector("h2")

    if (heading) heading.textContent = "Delete " + name + "?"

    if (gone) gone.textContent = stays ? goes + " " + stays : goes

    const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

    if (error) {
      error.hidden = true
      error.textContent = ""
    }

    confirmBox.showModal()

    const keepBtn = confirmBox.querySelector("[data-keep]")

    if (keepBtn instanceof HTMLElement) keepBtn.focus()
  }

  // Capture, so Remove inside an added starter's link asks instead of opening the app.
  on(
    document,
    "click",
    (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const remove = /** @type {HTMLElement | null} */ (target.closest("[data-remove]"))

      if (!remove) return

      e.preventDefault()
      e.stopPropagation()
      ask(remove.dataset.remove ?? "", remove.dataset.stays)
    },
    { capture: true },
  )
  confirmBox.addEventListener("click", (e) => {
    const run = async () => {
      const box = confirmBox.getBoundingClientRect()

      const outside =
        e.target === confirmBox &&
        (e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom)

      if (outside || (e.target instanceof Element && e.target.closest("[data-keep]"))) {
        confirmBox.close()

        return
      }

      const go = e.target instanceof Element ? e.target.closest("[data-confirm]") : null

      if (!go || go.getAttribute("aria-busy") === "true") return

      const name = confirmBox.dataset.app ?? ""
      const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

      go.setAttribute("aria-busy", "true")

      if (error) error.hidden = true

      try {
        const response = await fetch("/a/" + encodeURIComponent(name) + "/_delete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ form: data.form }),
        })

        const said = await response.json().catch(() => ({}))

        if (!response.ok || said.ok === false)
          throw new Error(said.error || "Couldn't delete " + name + ". Try again.")

        confirmBox.close()

        // On the Starters tab or when a Spotlight app goes, the server redraws the shelves cleanly.
        const inSpotlight = Boolean(
          document
            .getElementById("spotlight")
            ?.querySelector('.app[data-app="' + CSS.escape(name) + '"]'),
        )

        if (!grid || inSpotlight) {
          location.reload()

          return
        }

        for (const el of document.querySelectorAll('.app[data-app="' + CSS.escape(name) + '"]')) {
          el.remove()
        }

        clearCache?.()
        window.openbeltRefreshSidebar?.().catch(() => {})
        load(0).catch(() => {})
      } catch (failed) {
        if (error) {
          error.textContent = failed instanceof Error ? failed.message : String(failed)
          error.hidden = false
        }
      } finally {
        go.removeAttribute("aria-busy")
      }
    }

    run().catch(() => {})
  })
}
