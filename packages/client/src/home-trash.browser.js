// Trash tab (/?tab=trash): search filter, restore, and permanent delete via #confirm-delete.
{
  const trashList = document.getElementById("trash-list")

  if (trashList) {
    const life = window.openbeltPage?.signal
    const dataEl = document.getElementById("data")

    const pageData = /** @type {{ form?: string | null }} */ (
      dataEl ? JSON.parse(dataEl.textContent || "{}") : {}
    )

    const formToken = pageData.form ?? ""
    const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById("sq"))
    const trashErr = document.getElementById("trash-error")

    const confirmBox = /** @type {HTMLDialogElement | null} */ (
      document.getElementById("confirm-delete")
    )

    /**
     * @param {EventTarget} target
     * @param {string} type
     * @param {EventListenerOrEventListenerObject} listener
     * @param {AddEventListenerOptions} [options]
     */
    const on = (target, type, listener, options) =>
      target.addEventListener(type, listener, life ? { ...options, signal: life } : options)

    /** @param {string} msg */
    const showTrashErr = (msg) => {
      if (!trashErr) return

      trashErr.textContent = msg
      trashErr.hidden = msg === ""
    }

    const syncTrashState = () => {
      const q = (searchInput?.value.trim() ?? "").toLowerCase()
      const rows = [...trashList.querySelectorAll(".trash-row")]
      let visible = 0

      for (const row of rows) {
        if (!(row instanceof HTMLElement)) continue

        const match = q === "" || (row.dataset.find ?? "").includes(q)

        row.hidden = !match

        if (match) visible++
      }

      trashList.hidden = rows.length === 0

      const none = document.getElementById("no-trash")

      if (none) {
        const title = none.querySelector("[data-empty-title]")
        const sub = /** @type {HTMLElement | null} */ (none.querySelector("[data-empty-sub]"))

        if (title) {
          title.textContent =
            rows.length > 0 && q !== "" ? "No deleted apps match" : "Trash is empty"
        }

        if (sub) sub.hidden = rows.length > 0 && q !== ""

        none.hidden = visible > 0
      }
    }

    if (searchInput) on(searchInput, "input", () => syncTrashState())

    on(trashList, "click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const restoreBtn = /** @type {HTMLButtonElement | null} */ (
        target.closest("[data-restore-app]")
      )

      if (!restoreBtn || restoreBtn.getAttribute("aria-busy") === "true") return

      const id = restoreBtn.dataset.restoreApp ?? ""

      if (!id) return

      showTrashErr("")
      restoreBtn.setAttribute("aria-busy", "true")
      restoreBtn.disabled = true

      fetch("/_trash/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form: formToken, id }),
      })
        .then(async (r) => {
          const said = await r.json().catch(() => ({}))

          if (!r.ok || said.ok === false)
            throw new Error(said.error || "Couldn't restore app. Try again.")

          restoreBtn.closest(".trash-row")?.remove()
          syncTrashState()
          window.openbeltRefreshSidebar?.().catch(() => {})
          window.openbeltToast?.(
            said.renamed && said.restored ? "Restored as " + said.restored : "App restored",
            "success",
          )

          return undefined
        })
        .catch((err) => {
          restoreBtn.removeAttribute("aria-busy")
          restoreBtn.disabled = false
          showTrashErr(err instanceof Error ? err.message : String(err))
        })
    })

    if (confirmBox) {
      const gone = confirmBox.querySelector("h2 + p")

      on(confirmBox, "close", () => {
        delete confirmBox.dataset.purge
      })

      on(
        document,
        "click",
        (e) => {
          const target = e.target

          if (!(target instanceof Element)) return

          const purgeBtn = /** @type {HTMLElement | null} */ (target.closest("[data-purge-app]"))

          if (!purgeBtn) return

          e.preventDefault()
          e.stopPropagation()

          const id = purgeBtn.dataset.purgeApp ?? ""
          const name = purgeBtn.dataset.purgeName ?? ""

          if (!id) return

          confirmBox.dataset.app = name
          confirmBox.dataset.purge = id

          const heading = confirmBox.querySelector("h2")

          if (heading) heading.textContent = "Delete " + (name || "this app") + " permanently?"

          if (gone)
            gone.textContent = "Its versions, data, and files go for good. There is no undo."

          const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

          if (error) {
            error.hidden = true
            error.textContent = ""
          }

          confirmBox.showModal()

          const keepBtn = confirmBox.querySelector("[data-keep]")

          if (keepBtn instanceof HTMLElement) keepBtn.focus()
        },
        { capture: true },
      )

      on(
        confirmBox,
        "click",
        (e) => {
          const id = confirmBox.dataset.purge

          if (!id) return

          e.stopImmediatePropagation()

          const ev = /** @type {MouseEvent} */ (e)
          const box = confirmBox.getBoundingClientRect()

          const outside =
            ev.target === confirmBox &&
            (ev.clientX < box.left ||
              ev.clientX > box.right ||
              ev.clientY < box.top ||
              ev.clientY > box.bottom)

          if (outside || (ev.target instanceof Element && ev.target.closest("[data-keep]"))) {
            confirmBox.close()

            return
          }

          const go = ev.target instanceof Element ? ev.target.closest("[data-confirm]") : null

          if (!go || go.getAttribute("aria-busy") === "true") return

          const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

          go.setAttribute("aria-busy", "true")

          if (error) error.hidden = true

          fetch("/_trash/purge", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ form: formToken, id }),
          })
            .then(async (response) => {
              const said = await response.json().catch(() => ({}))

              if (!response.ok || said.ok === false)
                throw new Error(said.error || "Couldn't delete app permanently. Try again.")

              confirmBox.close()

              for (const el of document.querySelectorAll(
                '.trash-row[data-trash-id="' + CSS.escape(id) + '"]',
              )) {
                el.remove()
              }

              syncTrashState()
              window.openbeltToast?.("Deleted permanently", "trash")

              return undefined
            })
            .catch((failed) => {
              if (error) {
                error.textContent = failed instanceof Error ? failed.message : String(failed)
                error.hidden = false
              }
            })
            .finally(() => {
              go.removeAttribute("aria-busy")
            })
        },
        { capture: true },
      )
    }
  }
}
