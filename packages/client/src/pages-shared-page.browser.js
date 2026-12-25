{
  // A form being sent is busy until the next page: its fields and buttons dim and stop taking input, its button says so.
  // After the browser has read the form (a task later), so disabled fields are still sent.
  on(document, "submit", (e) => {
    const form = e.target

    if (e.defaultPrevented || !(form instanceof HTMLFormElement) || form.method === "dialog") return

    setTimeout(() => {
      form.setAttribute("aria-busy", "true")
      ;(
        /** @type {SubmitEvent} */ (e).submitter ??
        form.querySelector("button:not([type=button]), select[data-save]")
      )?.setAttribute("aria-busy", "true")
    })
  })
  on(window, "pageshow", () => {
    for (const b of document.querySelectorAll("form[aria-busy], form [aria-busy]")) {
      b.removeAttribute("aria-busy")
    }
  })

  // A workspace icon: an SVG up to 64 KB goes as it is; any other picture becomes a 256-pixel square PNG (a JPEG when that's over 60 KB).
  for (const f of document.querySelectorAll("input[type=file][data-shrink]")) {
    if (!(f instanceof HTMLInputElement)) continue

    f.addEventListener("change", () => {
      const run = async () => {
        const chosen = f.files?.[0]

        if (chosen === undefined) return

        if (!(chosen.type === "image/svg+xml" && chosen.size <= 64000)) {
          try {
            const bitmap = await createImageBitmap(chosen)
            const side = Math.min(bitmap.width, bitmap.height)
            const canvas = document.createElement("canvas")

            canvas.width = canvas.height = 256
            canvas
              .getContext("2d")
              ?.drawImage(
                bitmap,
                (bitmap.width - side) / 2,
                (bitmap.height - side) / 2,
                side,
                side,
                0,
                0,
                256,
                256,
              )

            /** @param {string} type */
            const blob = (type) =>
              new Promise((done) => {
                canvas.toBlob(done, type, 0.85)
              })

            /** @type {Blob | null} */
            let made = await blob("image/png")

            if (made && made.size > 60000) made = await blob("image/jpeg")

            if (made) {
              const files = new DataTransfer()

              files.items.add(
                new File([made], made.type === "image/png" ? "icon.png" : "icon.jpg", {
                  type: made.type,
                }),
              )
              f.files = files.files
            }
          } catch {}
        }

        f.form?.requestSubmit()
      }

      run().catch(() => {})
    })
  }

  for (const f of document.querySelectorAll("input[type=file][data-save]")) {
    if (!(f instanceof HTMLInputElement)) continue

    f.addEventListener("change", () => {
      if ((f.files?.length ?? 0) > 0) f.form?.requestSubmit()
    })
  }

  for (const s of document.querySelectorAll("select[data-save]")) {
    if (!(s instanceof HTMLSelectElement)) continue

    s.form?.querySelector(".save")?.setAttribute("hidden", "")
    s.addEventListener("change", () => s.form?.requestSubmit())
  }

  const made = /** @type {HTMLDialogElement | null} */ (document.getElementById("made"))

  if (made?.showModal) {
    made.close()
    made.showModal()
    made.addEventListener("cancel", (e) => e.preventDefault())
  }

  for (const toast of document.querySelectorAll("[data-toast]")) {
    if (!(toast instanceof HTMLElement)) continue

    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null

    const dismiss = () => {
      toast.hidden = true
    }

    const start = () => {
      if (timer !== null) clearTimeout(timer)

      timer = setTimeout(dismiss, 4000)
    }

    const pause = () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }

    toast.addEventListener("pointerenter", pause)
    toast.addEventListener("pointerleave", start)
    toast.addEventListener("focusin", pause)
    toast.addEventListener("focusout", start)
    life.addEventListener("abort", pause, { once: true })
    start()
  }

  /** @type {WeakMap<HTMLElement, ReturnType<typeof setTimeout>>} */
  const copyTimers = new WeakMap()

  const wsnavBtn = document.getElementById("wsnav-m-btn")
  const wsnavMenu = document.getElementById("wsnav-m-menu")

  /** @param {boolean} open */
  const setWsnavOpen = (open) => {
    if (!wsnavBtn || !wsnavMenu) return

    wsnavMenu.hidden = !open
    wsnavBtn.setAttribute("aria-expanded", String(open))
  }

  wsnavBtn?.addEventListener("click", (e) => {
    e.stopPropagation()
    setWsnavOpen(Boolean(wsnavMenu?.hidden))
  })

  on(document, "keydown", (e) => {
    if (/** @type {KeyboardEvent} */ (e).key === "Escape" && wsnavMenu && !wsnavMenu.hidden) {
      setWsnavOpen(false)
      wsnavBtn?.focus()
    }
  })

  on(document, "change", (e) => {
    const target = e.target

    if (!(target instanceof HTMLInputElement) || target.name !== "credential") return

    const form = target.closest(".addform")

    if (!form) return

    const isWorkspace = target.value !== "person"

    for (const block of form.querySelectorAll("[data-ws-only]")) {
      if (!(block instanceof HTMLElement)) continue

      block.hidden = !isWorkspace

      for (const input of block.querySelectorAll("input")) input.disabled = !isWorkspace
    }
  })

  on(document, "click", (e) => {
    const target = e.target

    if (!(target instanceof Element)) return

    if (
      wsnavMenu &&
      !wsnavMenu.hidden &&
      !wsnavMenu.contains(target) &&
      !wsnavBtn?.contains(target)
    ) {
      setWsnavOpen(false)
    }

    if (wsnavMenu && !wsnavMenu.hidden && target.closest("[popovertarget]")) {
      setWsnavOpen(false)
    }

    const open = /** @type {HTMLElement | null} */ (target.closest("[data-open]"))

    if (open) {
      const dialog = /** @type {HTMLDialogElement | null} */ (
        document.getElementById(open.dataset.open ?? "")
      )

      dialog?.showModal()
    }

    ;/** @type {HTMLDialogElement | null} */ (
      target.closest("[data-close]")?.closest("dialog")
    )?.close()

    const b = /** @type {HTMLElement | null} */ (target.closest("[data-copy]"))

    if (!b) return

    navigator.clipboard?.writeText(b.dataset.copy ?? "").catch(() => {})
    b.dataset.label ??= b.getAttribute("aria-label") ?? ""
    b.dataset.was ??= b.innerHTML
    b.style.minWidth = b.offsetWidth + "px"
    b.innerHTML = __ICON_CHECK__ + ((b.textContent ?? "").trim() === "" ? "" : "Copied")
    b.setAttribute("aria-label", "Copied")
    clearTimeout(copyTimers.get(b))
    copyTimers.set(
      b,
      setTimeout(() => {
        b.innerHTML = b.dataset.was ?? ""
        b.setAttribute("aria-label", b.dataset.label ?? "")
      }, 1400),
    )
  })
}
