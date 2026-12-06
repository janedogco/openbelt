{
  for (const form of document.querySelectorAll("#signin form")) {
    if (!(form instanceof HTMLFormElement)) continue

    form.addEventListener("submit", (event) => {
      const field = /** @type {HTMLInputElement | null} */ (document.getElementById("email"))
      const emailInput = /** @type {HTMLInputElement | null} */ (form.elements.namedItem("email"))

      if (form.classList.contains("provider-form") && field && emailInput) {
        emailInput.value = field.value
      }

      const desktopAuth =
        /** @type {{ openbeltDesktop?: { auth?: { signInInBrowser?: (opts: { provider: string; next: string }) => Promise<{ ok?: boolean }> } } }} */ (
          /** @type {unknown} */ (globalThis)
        ).openbeltDesktop?.auth

      if (
        form.classList.contains("provider-form") &&
        typeof desktopAuth?.signInInBrowser === "function"
      ) {
        const action = form.getAttribute("action") ?? ""
        const match = /^\/_signin\/([a-z]+)$/.exec(action)

        if (match && match[1]) {
          event.preventDefault()

          const nextInput = /** @type {HTMLInputElement | null} */ (form.elements.namedItem("next"))
          const nextVal = nextInput?.value ?? "/"
          const button = event.submitter

          if (button instanceof HTMLElement) {
            button.setAttribute("aria-busy", "true")
          }

          let notice = document.getElementById("ob-desktop-browser-signin-note")

          if (!(notice instanceof HTMLElement)) {
            notice = document.createElement("p")
            notice.id = "ob-desktop-browser-signin-note"
            notice.className = "small"
            notice.style.textAlign = "center"
            form.insertAdjacentElement("afterend", notice)
          }

          notice.textContent = "Opening your browser to finish signing in…"

          void desktopAuth
            .signInInBrowser({ provider: match[1], next: nextVal })
            .then((res) => {
              if (res && res.ok === true) {
                notice.textContent =
                  "Finish signing in in your browser. You'll return here automatically."

                if (button instanceof HTMLElement) button.removeAttribute("aria-busy")
              } else {
                notice.textContent = ""
                form.submit()
              }

              return undefined
            })
            .catch(() => {
              notice.textContent = ""
              form.submit()
            })

          return
        }
      }

      const button = event.submitter

      if (button) setTimeout(() => button.setAttribute("aria-busy", "true"))
    })
  }

  /** @type {Array<() => void>} */
  const repaintOtp = []

  for (const root of document.querySelectorAll("[data-otp]")) {
    if (!(root instanceof HTMLElement)) continue

    const input = root.querySelector("input")
    const slots = [...root.querySelectorAll(".otp-slot")].filter((el) => el instanceof HTMLElement)

    if (!(input instanceof HTMLInputElement) || slots.length === 0) continue

    const count = slots.length
    const form = root.closest("form")
    const status = form?.querySelector(".otp-status")
    const autoSubmit = root.hasAttribute("data-auto-submit")
    let submitted = false

    /** @param {boolean} busy */
    const setBusy = (busy) => {
      submitted = busy
      input.readOnly = busy

      if (busy) {
        root.setAttribute("aria-busy", "true")
        form?.setAttribute("aria-busy", "true")
      } else {
        root.removeAttribute("aria-busy")
        form?.removeAttribute("aria-busy")
      }

      if (status instanceof HTMLElement) status.hidden = !busy
    }

    const sanitize = () => {
      const raw = input.value
      const start = input.selectionStart ?? raw.length
      const end = input.selectionEnd ?? start
      const beforeStart = raw.slice(0, start).replace(/\D/g, "").length
      const beforeEnd = raw.slice(0, end).replace(/\D/g, "").length
      const clean = raw.replace(/\D/g, "").slice(0, count)

      if (clean !== raw) {
        input.value = clean
        const nextStart = Math.min(beforeStart, clean.length)
        const nextEnd = Math.min(beforeEnd, clean.length)

        input.setSelectionRange(nextStart, nextEnd)
      }
    }

    const paint = () => {
      const val = input.value
      const focused = document.activeElement === input && !submitted
      const start = input.selectionStart ?? val.length
      const end = input.selectionEnd ?? start
      const multiSelect = focused && end - start > 1

      const active = focused
        ? end - start === 1
          ? Math.min(start, count - 1)
          : Math.min(start, val.length, count - 1)
        : -1

      for (let i = 0; i < count; i++) {
        const slot = slots[i]

        if (!slot) continue

        const char = val[i] ?? ""
        const isSelected = multiSelect && i >= start && i < end
        const isActive = !multiSelect && i === active
        const showCaret = isActive && char === ""

        slot.textContent = char

        if (char !== "") slot.dataset.filled = "true"
        else delete slot.dataset.filled

        if (isSelected) slot.dataset.selected = "true"
        else delete slot.dataset.selected

        if (isActive) slot.dataset.active = "true"
        else delete slot.dataset.active

        if (showCaret) slot.dataset.caret = "true"
        else delete slot.dataset.caret
      }
    }

    const maybeSubmit = () => {
      if (
        !autoSubmit ||
        submitted ||
        !(form instanceof HTMLFormElement) ||
        input.value.length !== count
      ) {
        return
      }

      setBusy(true)
      paint()
      requestAnimationFrame(() => {
        if (submitted) form.submit()
      })
    }

    if (form instanceof HTMLFormElement) {
      form.addEventListener("submit", (event) => {
        if (submitted) {
          event.preventDefault()

          return
        }

        setBusy(true)
      })
    }

    input.addEventListener("input", () => {
      input.removeAttribute("aria-invalid")
      sanitize()
      paint()
      maybeSubmit()
    })

    input.addEventListener("paste", (event) => {
      const text = event.clipboardData?.getData("text") ?? ""
      const digits = text.replace(/\D/g, "")

      event.preventDefault()

      if (digits === "") return

      input.removeAttribute("aria-invalid")

      if (digits.length >= count) {
        input.value = digits.slice(0, count)
        input.setSelectionRange(count, count)
      } else {
        const start = input.selectionStart ?? input.value.length
        const end = input.selectionEnd ?? start
        const next = (input.value.slice(0, start) + digits + input.value.slice(end)).slice(0, count)
        const caret = Math.min(start + digits.length, next.length)

        input.value = next
        input.setSelectionRange(caret, caret)
      }

      paint()
      maybeSubmit()
    })

    input.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.detail > 1) return

      const rect = root.getBoundingClientRect()

      if (rect.width <= 0) return

      const ratio = (event.clientX - rect.left) / rect.width
      const clicked = Math.max(0, Math.min(count - 1, Math.floor(ratio * count)))
      const len = input.value.length

      requestAnimationFrame(() => {
        if (document.activeElement !== input) return

        if ((input.selectionEnd ?? 0) - (input.selectionStart ?? 0) > 1) {
          paint()

          return
        }

        if (clicked < len) input.setSelectionRange(clicked, clicked + 1)
        else input.setSelectionRange(len, len)

        paint()
      })
    })

    input.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        requestAnimationFrame(paint)
      }
    })

    for (const type of ["focus", "blur", "keyup", "select"]) {
      input.addEventListener(type, paint)
    }

    document.addEventListener("selectionchange", () => {
      if (document.activeElement === input) paint()
    })

    repaintOtp.push(() => {
      setBusy(false)
      sanitize()
      paint()
    })
    sanitize()
    paint()
  }

  addEventListener("pageshow", () => {
    for (const b of document.querySelectorAll("#signin [aria-busy]")) {
      b.removeAttribute("aria-busy")
    }

    for (const paint of repaintOtp) paint()
  })
}
