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

  /** @type {Set<string>} */
  const deleting = new Set()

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

      if (!name || deleting.has(name)) return

      const escaped = CSS.escape(name)

      const inSpotlight = Boolean(
        document.getElementById("spotlight")?.querySelector('.app[data-app="' + escaped + '"]'),
      )

      const removed = [...document.querySelectorAll('.app[data-app="' + escaped + '"]')].map(
        (el) => ({ el, parent: el.parentNode, next: el.nextSibling }),
      )

      const restore = () => {
        let reinserted = false

        for (let i = removed.length - 1; i >= 0; i--) {
          const item = removed[i]

          if (item?.parent && item.parent.isConnected) {
            item.parent.insertBefore(
              item.el,
              item.next && item.next.parentNode === item.parent ? item.next : null,
            )
            reinserted = true
          }
        }

        clearCache?.()

        if (!reinserted) {
          if (grid && grid.isConnected) load(0).catch(() => {})
          else if (!grid && document.body.isConnected) location.reload()
        }
      }

      confirmBox.close()

      for (const item of removed) item.el.remove()

      const launcher = document.querySelector("dialog.launcher")

      if (launcher instanceof HTMLDialogElement) {
        delete launcher.dataset.card
        history.back()
      }

      clearCache?.()

      if (window.openbeltDeleteApp) {
        window.openbeltDeleteApp({
          name,
          form: data.form ?? "",
          onUndo: (said) => {
            if (said?.renamed) {
              if (grid && grid.isConnected) {
                clearCache?.()
                load(0).catch(() => {})
              } else {
                location.reload()
              }

              return
            }

            restore()

            if (grid && grid.isConnected) load(0).catch(() => {})
          },
          onCommitted: (deleted) => {
            clearCache?.()

            // On the Starters tab or when a Spotlight app goes, the server redraws the shelves cleanly.
            if (!grid || inSpotlight) {
              if (!grid || document.getElementById("spotlight")) {
                try {
                  sessionStorage.setItem(
                    "openbelt:undo-delete",
                    JSON.stringify({ id: deleted?.id ?? name, name, form: data.form ?? "" }),
                  )
                } catch {}

                location.reload()
              }

              return
            }

            if (grid.isConnected) load(0).catch(() => {})
          },
          onFailed: () => {
            restore()
          },
        })

        return
      }

      deleting.add(name)

      try {
        const response = await fetch("/a/" + encodeURIComponent(name) + "/_delete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ form: data.form }),
        })

        const said = await response.json().catch(() => ({}))

        if (!response.ok || said.ok === false)
          throw new Error(said.error || "Couldn't delete " + name + ". Try again.")

        window.openbeltRefreshSidebar?.().catch(() => {})

        if (!grid || inSpotlight) {
          location.reload()

          return
        }

        load(0).catch(() => {})
      } catch (failed) {
        restore()

        const msg = failed instanceof Error ? failed.message : String(failed)

        ask(name)
        const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

        if (error) {
          error.textContent = msg
          error.hidden = false
        }
      } finally {
        deleting.delete(name)
      }
    }

    run().catch(() => {})
  })
}
