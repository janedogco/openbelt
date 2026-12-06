// Minimal Build page (/build): pre-sign-in draft persistence (15 min TTL)
// and prompt submission to POST /_studio/build (enters Studio by default; Cmd/Ctrl+Enter queues in the In progress dock).
{
  const DRAFT_KEY = "openbelt:build-draft"
  const DRAFT_TTL_MS = 15 * 60 * 1000

  const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("build-prompt"))
  const btn = /** @type {HTMLButtonElement | null} */ (document.getElementById("build-go"))
  const err = document.getElementById("build-error")
  const connectCard = /** @type {HTMLElement | null} */ (document.querySelector(".st-connect-card"))
  const form = btn?.dataset.form || ""

  // If the Connect AI card rendered before Desktop's runner handshake completed, re-check briefly.
  if (connectCard) {
    let attempts = 0

    const checkRunner = () => {
      attempts += 1
      fetch("/_studio/runner", { headers: { accept: "application/json" } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data?.connected === true) {
            connectCard.hidden = true
          } else if (attempts < 6) {
            setTimeout(checkRunner, 600)
          }

          return undefined
        })
        .catch(() => {})
    }

    setTimeout(checkRunner, 400)
  }

  if (input && btn) {
    let busy = false

    const saveDraft = () => {
      try {
        const prompt = input.value

        if (prompt.trim() === "") {
          sessionStorage.removeItem(DRAFT_KEY)

          return
        }

        sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ prompt, savedAt: Date.now() }))
      } catch {
        // ignore storage quota/privacy failures
      }
    }

    const clearDraft = () => {
      try {
        sessionStorage.removeItem(DRAFT_KEY)
      } catch {}
    }

    const restoreDraft = () => {
      try {
        const raw = sessionStorage.getItem(DRAFT_KEY)

        if (!raw) return
        const parsed = JSON.parse(raw)

        if (
          typeof parsed !== "object" ||
          parsed === null ||
          typeof parsed.savedAt !== "number" ||
          Date.now() - parsed.savedAt > DRAFT_TTL_MS
        ) {
          sessionStorage.removeItem(DRAFT_KEY)

          return
        }

        if (typeof parsed.prompt === "string" && input.value === "") input.value = parsed.prompt
      } catch {
        // ignore corrupt draft entry
      }
    }

    const sync = () => {
      btn.disabled = busy || input.value.trim() === ""
    }

    /** @param {boolean} next */
    const setBusy = (next) => {
      busy = next

      if (next) {
        btn.dataset.busy = "1"
        btn.setAttribute("aria-busy", "true")
        btn.setAttribute("aria-label", "Starting build…")
      } else {
        delete btn.dataset.busy
        btn.removeAttribute("aria-busy")
        btn.setAttribute("aria-label", "Build")
      }

      sync()
    }

    /** @param {boolean} background */
    const go = async (background) => {
      const prompt = input.value.trim()

      if (prompt === "" || busy) return
      setBusy(true)

      if (err) {
        err.hidden = true
        err.textContent = ""
      }

      try {
        const res = await fetch("/_studio/build", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt, form }),
        })

        const data = await res.json().catch(() => ({}))

        if (!res.ok || data.ok === false) {
          if (data.code === "needs_token" && data.connectUrl) {
            saveDraft()
            location.href = data.connectUrl

            return
          }

          if (err) {
            err.textContent = data.message || data.error || "Could not start build."
            err.hidden = false
          }

          setBusy(false)

          return
        }

        clearDraft()

        if (!background && typeof data.url === "string" && data.url !== "") {
          location.href = data.url

          return
        }

        input.value = ""
        setBusy(false)

        window.dispatchEvent(
          new CustomEvent("openbelt:studio-started", {
            detail: {
              app: data.app,
              color: data.color,
              url: data.url,
              startedAt: Date.now(),
            },
          }),
        )

        if (!matchMedia("(pointer: coarse)").matches) input.focus()
      } catch {
        if (err) {
          err.textContent = "Network error starting build."
          err.hidden = false
        }

        setBusy(false)
      }
    }

    input.addEventListener("input", () => {
      sync()
      saveDraft()
    })
    input.addEventListener("keydown", (e) => {
      if (e.isComposing) return

      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault()
        void go(e.metaKey || e.ctrlKey)
      }
    })
    btn.addEventListener("click", (e) => {
      void go(e.metaKey || e.ctrlKey)
    })

    restoreDraft()
    sync()

    if (!matchMedia("(pointer: coarse)").matches) input.focus()
  }
}
