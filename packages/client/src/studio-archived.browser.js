// Archived Studio drafts tab (/?tab=archived): search sync, restore, and permanent delete via #confirm-delete.
{
  const archivedList = document.getElementById("archived-list")

  if (archivedList) {
    const life = window.openbeltPage?.signal
    const dataEl = document.getElementById("data")

    const pageData = /** @type {{ form?: string | null }} */ (
      dataEl ? JSON.parse(dataEl.textContent || "{}") : {}
    )

    const formToken = pageData.form ?? ""
    const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById("sq"))
    const archivedErr = document.getElementById("archived-error")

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
    const showArchivedErr = (msg) => {
      if (!archivedErr) return

      archivedErr.textContent = msg
      archivedErr.hidden = msg === ""
    }

    const syncArchivedState = () => {
      const rows = [...archivedList.querySelectorAll(".archived-row")]
      const visible = rows.filter((r) => !(r instanceof HTMLElement) || !r.hidden).length
      const countEl = document.getElementById("count")

      if (countEl) countEl.textContent = String(rows.length)

      archivedList.hidden = rows.length === 0

      const none = document.getElementById("no-archived")

      if (none) {
        const hasQuery = (searchInput?.value.trim() ?? "") !== ""
        const title = none.querySelector("[data-empty-title]")
        const sub = /** @type {HTMLElement | null} */ (none.querySelector("[data-empty-sub]"))

        if (title) {
          title.textContent =
            rows.length > 0 && hasQuery ? "No archived drafts match" : "No archived drafts"
        }

        if (sub) sub.hidden = rows.length > 0 && hasQuery

        none.hidden = visible > 0
      }
    }

    if (searchInput) {
      on(searchInput, "input", () => syncArchivedState())
    }

    on(archivedList, "click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const restoreBtn = /** @type {HTMLButtonElement | null} */ (
        target.closest("[data-restore-draft]")
      )

      if (!restoreBtn || restoreBtn.getAttribute("aria-busy") === "true") return

      const app = restoreBtn.dataset.restoreDraft ?? ""

      if (!app) return

      showArchivedErr("")
      restoreBtn.setAttribute("aria-busy", "true")
      restoreBtn.disabled = true

      fetch("/_studio/" + encodeURIComponent(app) + "/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form: formToken }),
      })
        .then(async (r) => {
          const said = await r.json().catch(() => ({}))

          if (!r.ok || said.ok === false)
            throw new Error(said.error || "Couldn't restore " + app + ". Try again.")

          restoreBtn.closest(".archived-row")?.remove()
          syncArchivedState()
          window.dispatchEvent(new CustomEvent("openbelt:studio-refresh"))
          window.openbeltRefreshSidebar?.().catch(() => {})

          return undefined
        })
        .catch((err) => {
          restoreBtn.removeAttribute("aria-busy")
          restoreBtn.disabled = false
          showArchivedErr(err instanceof Error ? err.message : String(err))
        })
    })

    if (confirmBox) {
      const gone = confirmBox.querySelector("h2 + p")

      on(confirmBox, "close", () => {
        delete confirmBox.dataset.draft
      })

      on(
        document,
        "click",
        (e) => {
          const target = e.target

          if (!(target instanceof Element)) return

          const delDraft = /** @type {HTMLElement | null} */ (target.closest("[data-delete-draft]"))

          if (!delDraft) return

          e.preventDefault()
          e.stopPropagation()

          const name = delDraft.dataset.deleteDraft ?? ""

          if (!name) return

          confirmBox.dataset.app = name
          confirmBox.dataset.draft = "1"

          const heading = confirmBox.querySelector("h2")

          if (heading) heading.textContent = "Delete " + name + "?"

          if (gone) gone.textContent = "Its draft and chat history go for good."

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
          if (confirmBox.dataset.draft !== "1") return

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

          const name = confirmBox.dataset.app ?? ""
          const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

          go.setAttribute("aria-busy", "true")

          if (error) error.hidden = true

          fetch("/_studio/" + encodeURIComponent(name) + "/delete", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ form: formToken }),
          })
            .then(async (response) => {
              const said = await response.json().catch(() => ({}))

              if (!response.ok || said.ok === false)
                throw new Error(said.error || "Couldn't delete " + name + ". Try again.")

              confirmBox.close()

              for (const el of document.querySelectorAll(
                '.archived-row[data-archived-app="' + CSS.escape(name) + '"]',
              )) {
                el.remove()
              }

              syncArchivedState()
              window.openbeltToast?.("Draft deleted", "trash")
              window.dispatchEvent(new CustomEvent("openbelt:studio-refresh"))
              window.openbeltRefreshSidebar?.().catch(() => {})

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
