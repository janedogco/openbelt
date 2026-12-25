{
  on(document, "click", (e) => {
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

  const deleteBtn = document.getElementById("store-delete")

  const confirmBox = /** @type {HTMLDialogElement | null} */ (
    document.getElementById("confirm-delete")
  )

  deleteBtn?.addEventListener("click", () => {
    if (!confirmBox) return

    const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

    if (error) {
      error.hidden = true
      error.textContent = ""
    }

    confirmBox.showModal()

    const keepBtn = confirmBox.querySelector("[data-keep]")

    if (keepBtn instanceof HTMLElement) keepBtn.focus()
  })

  confirmBox?.addEventListener("click", (e) => {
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

      if (!go || go.getAttribute("aria-busy") === "true" || !deleteBtn) return

      const name = deleteBtn.dataset.app ?? ""
      const form = deleteBtn.dataset.form ?? ""
      const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

      go.setAttribute("aria-busy", "true")

      if (error) error.hidden = true

      try {
        const response = await fetch("/a/" + encodeURIComponent(name) + "/_delete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ form }),
        })

        const said = await response.json().catch(() => ({}))

        if (!response.ok || said.ok === false)
          throw new Error(said.error || "Couldn't delete " + name + ". Try again.")

        try {
          sessionStorage.setItem(
            "openbelt:undo-delete",
            JSON.stringify({ id: said.id ?? name, name, form }),
          )
        } catch {}

        location.href = "/"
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
