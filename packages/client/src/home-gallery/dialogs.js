/**
 * @typedef {import("./render.js").HomeGalleryData} HomeGalleryData
 * @typedef {import("./render.js").PageListener} PageListener
 */

/**
 * @param {HomeGalleryData} data
 * @param {PageListener} on
 */
export const bindDialogs = (data, on) => {
  // Capture: Add sits inside a starter's card or row, a link to its page, and adds instead of following it.
  on(
    document,
    "click",
    (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const add = /** @type {HTMLElement | null} */ (target.closest("[data-starter]"))

      if (!add) return

      e.preventDefault()
      e.stopPropagation()

      if (add.getAttribute("aria-busy") === "true") return

      const run = async () => {
        const error = document.getElementById("starter-error")

        add.setAttribute("aria-busy", "true")

        if (error) error.hidden = true

        try {
          const response = await fetch(
            "/_starters/" + encodeURIComponent(add.dataset.starter ?? ""),
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ form: data.form, app: add.dataset.as }),
            },
          )

          const said = await response.json().catch(() => ({}))

          if (!response.ok) throw new Error(said.error || "Couldn't add it. Try again.")

          location.href = said.url
        } catch (failed) {
          if (error) {
            error.textContent = failed instanceof Error ? failed.message : String(failed)
            error.hidden = false
          }

          add.removeAttribute("aria-busy")
        }
      }

      run().catch(() => {})
    },
    { capture: true },
  )

  // New app (when Studio is off): describe what to build, optionally preview, then copy as a prompt for your own agent.
  const newApp = /** @type {HTMLDialogElement | null} */ (document.getElementById("new-app"))

  if (newApp) {
    const what = /** @type {HTMLTextAreaElement | HTMLInputElement | null} */ (
      document.getElementById("new-app-what")
    )

    const copy = /** @type {HTMLButtonElement | null} */ (document.getElementById("new-app-copy"))
    const preview = document.getElementById("new-app-preview")
    const label = copy?.querySelector("span")

    /** @param {string} raw */
    const buildNewPrompt = (raw) => {
      const askedText = raw.trim().replace(/[.\s]+$/, "")

      if (!askedText) return ""

      const startsWithVerb = /^(build|create|make|write|add|turn|design)\b/i.test(askedText)

      const lead = startsWithVerb
        ? askedText
        : "Build " + askedText.charAt(0).toLowerCase() + askedText.slice(1)

      const origin = (data.origin || location.origin).replace(/\/+$/, "")

      return (
        lead +
        " on OpenBelt (" +
        data.mcp +
        "). If you aren't connected yet, read " +
        origin +
        "/auth.md first."
      )
    }

    const syncNewApp = () => {
      const prompt = buildNewPrompt(what?.value ?? "")

      if (copy) copy.disabled = prompt === ""

      if (preview) {
        preview.textContent = prompt || "Describe what you want above to generate your prompt."
      }
    }

    const hasChoosePane = newApp.querySelector('[data-pane="choose"]') !== null

    /** @param {string} name */
    const setNewAppPane = (name) => {
      for (const pane of newApp.querySelectorAll("[data-pane]")) {
        if (pane instanceof HTMLElement) pane.hidden = pane.dataset.pane !== name
      }

      if (name === "agent") {
        syncNewApp()
        what?.focus()
      }
    }

    for (const opener of document.querySelectorAll('[data-open="new-app"]')) {
      opener.addEventListener("click", () => {
        if (hasChoosePane) {
          setNewAppPane("choose")
          newApp.showModal()
        } else {
          syncNewApp()
          newApp.showModal()
          what?.focus()
        }
      })
    }

    if (hasChoosePane) {
      newApp.addEventListener("close", () => setNewAppPane("choose"))
    }

    newApp.addEventListener("click", (e) => {
      const box = newApp.getBoundingClientRect()

      const outside =
        e.target === newApp &&
        (e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom)

      if (outside || (e.target instanceof Element && e.target.closest("[data-close]"))) {
        newApp.close()

        return
      }

      const paneBtn = e.target instanceof Element ? e.target.closest("[data-new-app-pane]") : null

      if (paneBtn instanceof HTMLElement && paneBtn.dataset.newAppPane) {
        setNewAppPane(paneBtn.dataset.newAppPane)
      }
    })

    if (what && copy && label) {
      what.addEventListener("input", syncNewApp)
      copy.addEventListener("click", () => {
        const prompt = buildNewPrompt(what.value)

        if (!prompt) return

        copy.setAttribute("aria-busy", "true")
        Promise.resolve(navigator.clipboard?.writeText(prompt))
          .then(
            () => {
              label.textContent = "Copied. Paste it into your agent"

              return undefined
            },
            () => {
              label.textContent = "Couldn't copy"

              return undefined
            },
          )
          .finally(() => {
            copy.removeAttribute("aria-busy")
            setTimeout(() => {
              label.textContent = "Copy prompt"
            }, 2400)
          })
      })
    }

    syncNewApp()
  }

  // Change: what should change in an app, copied as a prompt for the person's own agent (OpenBelt runs none).
  const changeApp = /** @type {HTMLDialogElement | null} */ (document.getElementById("change-app"))

  if (changeApp) {
    const what = /** @type {HTMLTextAreaElement | HTMLInputElement | null} */ (
      document.getElementById("change-app-what")
    )

    const copy = /** @type {HTMLButtonElement | null} */ (
      document.getElementById("change-app-copy")
    )

    const label = copy?.querySelector("span")

    changeApp.addEventListener("click", (e) => {
      const box = changeApp.getBoundingClientRect()

      const outside =
        e.target === changeApp &&
        (e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom)

      if (outside || (e.target instanceof Element && e.target.closest("[data-close]"))) {
        changeApp.close()
      }
    })

    if (what && copy && label) {
      what.addEventListener("input", () => {
        copy.disabled = what.value.trim() === ""
      })
      copy.addEventListener("click", () => {
        const askedText = what.value.trim().replace(/[.\s]+$/, "")

        if (!askedText) return

        const prompt =
          "Change the app " +
          data.changing +
          " in the " +
          data.workspace +
          " workspace on OpenBelt (" +
          data.mcp +
          "): " +
          askedText +
          ". Deploy it to a preview first and check it; I'll make it live from the app's panel."

        copy.setAttribute("aria-busy", "true")
        Promise.resolve(navigator.clipboard?.writeText(prompt))
          .then(
            () => {
              label.textContent = "Copied. Paste it into your agent"

              return undefined
            },
            () => {
              label.textContent = "Couldn't copy"

              return undefined
            },
          )
          .finally(() => {
            copy.removeAttribute("aria-busy")
            setTimeout(() => {
              label.textContent = "Copy prompt"
            }, 2400)
          })
      })
    }

    history.replaceState(history.state, "", location.pathname)
    changeApp.showModal()
    what?.focus()
  }

  // The Starters tab's search: every item is on the page, so it filters them there.
  const starterSearch = /** @type {HTMLInputElement | null} */ (document.getElementById("sq"))

  starterSearch?.addEventListener("input", () => {
    const q = starterSearch.value.trim().toLowerCase()
    let shown = 0

    for (const card of document.querySelectorAll("main [data-find]")) {
      if (!(card instanceof HTMLElement)) continue

      card.hidden = q !== "" && !(card.dataset.find ?? "").includes(q)

      if (!card.hidden) shown++
    }

    const none = document.getElementById("no-starters")

    if (none) none.hidden = shown > 0
  })

  const dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById("connect"))

  if (dialog) {
    /** @param {string} name */
    const step = (name) => {
      for (const s of dialog.querySelectorAll("[data-step]")) {
        if (s instanceof HTMLElement) s.hidden = s.dataset.step !== name
      }
    }

    dialog.addEventListener("close", () => step("pick"))

    for (const opener of document.querySelectorAll("[data-open=connect]")) {
      opener.addEventListener("click", () => {
        newApp?.close()
        changeApp?.close()
        step("pick")
        dialog.showModal()
      })
    }

    dialog.addEventListener("click", (e) => {
      if (
        e.target === dialog ||
        (e.target instanceof Element && e.target.closest("[data-close]"))
      ) {
        dialog.close()

        return
      }

      if (e.target instanceof Element && e.target.closest("[data-copy]")) {
        document.getElementById("step-connect")?.classList.add("done")
      }

      const to = e.target instanceof Element ? e.target.closest("[data-step-to]") : null

      if (to instanceof HTMLElement) step(to.dataset.stepTo ?? "")
    })
  }
}
