{
  const dropdowns = [
    { button: document.getElementById("you-button"), menu: document.getElementById("you-menu") },
    { button: document.getElementById("co-more"), menu: document.getElementById("co-menu") },
  ].filter(
    /** @returns {d is { button: HTMLElement; menu: HTMLElement }} */
    (d) => d.button instanceof HTMLElement && d.menu instanceof HTMLElement,
  )

  const menus = [...dropdowns.map((d) => d.menu), ...document.querySelectorAll(".you-page")].filter(
    (el) => el instanceof HTMLElement,
  )

  let savingTheme = false
  const darkMq = matchMedia("(prefers-color-scheme: dark)")

  /** @type {Set<string>} */
  const preconnectedWs = new Set()

  /** @param {string} rawHref */
  const preconnectWs = (rawHref) => {
    let parsed

    try {
      parsed = new URL(rawHref, location.href)
    } catch {
      return
    }

    if (parsed.origin === location.origin || preconnectedWs.has(parsed.origin)) return

    preconnectedWs.add(parsed.origin)

    const link = document.createElement("link")

    link.rel = "preconnect"
    link.href = parsed.origin
    document.head?.appendChild(link)
  }

  /** @param {ParentNode} root */
  const preconnectSwitchers = (root) => {
    for (const a of root.querySelectorAll("a[data-ws-switch]:not([hidden])")) {
      if (a instanceof HTMLAnchorElement) preconnectWs(a.href)
    }
  }

  const effectiveTheme = () => {
    const chosen = document.documentElement.dataset.theme

    return chosen === "light" || chosen === "dark" ? chosen : darkMq.matches ? "dark" : "light"
  }

  /** @param {HTMLElement} m */
  const items = (m) =>
    [...m.querySelectorAll('[role^="menuitem"]')].filter(
      /** @returns {el is HTMLElement} */
      (el) => el instanceof HTMLElement && !el.hidden,
    )

  /**
   * @param {HTMLElement} m
   * @param {boolean} expanded
   */
  const setWsExpanded = (m, expanded) => {
    const toggle = m.querySelector("[data-ws-toggle]")

    if (!(toggle instanceof HTMLElement)) return

    toggle.setAttribute("aria-expanded", String(expanded))

    for (const row of m.querySelectorAll("[data-ws-extra]")) {
      if (row instanceof HTMLElement) row.hidden = !expanded
    }

    const label = toggle.querySelector("[data-ws-toggle-label]")

    if (label) label.textContent = expanded ? "Show less" : (toggle.dataset.wsMore ?? "Show more")
  }

  const mark = () => {
    const active = document.documentElement.dataset.theme

    for (const r of document.querySelectorAll("[data-theme-choice]")) {
      if (!(r instanceof HTMLElement)) continue

      const checked = String(r.dataset.themeChoice === active)

      if (r.getAttribute("role") === "menuitemradio") r.setAttribute("aria-checked", checked)
      else r.setAttribute("aria-pressed", checked)
    }

    const toggleLabel = effectiveTheme() === "dark" ? "Switch to light" : "Switch to dark"

    for (const t of document.querySelectorAll("[data-theme-toggle]")) {
      if (!(t instanceof HTMLElement)) continue

      t.setAttribute("aria-label", toggleLabel)
      t.title = toggleLabel
    }
  }

  /**
   * @param {{ button: HTMLElement; menu: HTMLElement }} pair
   * @param {boolean} open
   * @param {string} [at]
   */
  const show = (pair, open, at) => {
    if (open) {
      for (const other of dropdowns) {
        if (other !== pair && !other.menu.hidden) {
          other.menu.hidden = true
          other.button.setAttribute("aria-expanded", "false")
        }
      }
    }

    pair.menu.hidden = !open
    pair.button.setAttribute("aria-expanded", String(open))

    if (!open) {
      setWsExpanded(pair.menu, false)

      return
    }

    mark()
    preconnectSwitchers(pair.menu)
    ;(at === "menu"
      ? pair.menu
      : at === "last"
        ? items(pair.menu).at(-1)
        : items(pair.menu)[0]
    )?.focus()
  }

  mark()
  on(window, "openbelt:theme", mark)
  on(darkMq, "change", mark)

  for (const pair of dropdowns) {
    pair.button.addEventListener("click", (e) =>
      show(pair, Boolean(pair.menu.hidden), e.detail > 0 ? "menu" : "first"),
    )
    pair.button.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        show(pair, true, e.key === "ArrowUp" ? "last" : "first")
      }
    })
  }

  for (const m of menus) {
    const pair = dropdowns.find((d) => d.menu === m) ?? null

    m.addEventListener("mouseover", (e) => {
      const link = e.target instanceof Element ? e.target.closest("a[data-ws-switch]") : null

      if (link instanceof HTMLAnchorElement) preconnectWs(link.href)
    })
    m.addEventListener("focusin", (e) => {
      const link = e.target instanceof Element ? e.target.closest("a[data-ws-switch]") : null

      if (link instanceof HTMLAnchorElement) preconnectWs(link.href)
    })
    m.addEventListener("keydown", (e) => {
      const all = items(m)
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const i = active ? all.indexOf(active) : -1

      /** @type {Record<string, number>} */
      const steps = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }
      const step = steps[e.key]

      if (step) {
        e.preventDefault()
        all[
          i === -1 ? (step > 0 ? 0 : all.length - 1) : (i + step + all.length) % all.length
        ]?.focus()
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault()
        ;(e.key === "Home" ? all[0] : all.at(-1))?.focus()
      } else if (e.key === "Escape" && pair) {
        e.preventDefault()
        e.stopPropagation()
        show(pair, false)
        pair.button.focus()
      } else if (e.key === "Tab" && pair) {
        show(pair, false)
      }
    })
    m.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const wsToggle = target.closest("[data-ws-toggle]")

      if (wsToggle instanceof HTMLElement) {
        setWsExpanded(m, wsToggle.getAttribute("aria-expanded") !== "true")

        return
      }

      const choice = target.closest("[data-theme-choice]")

      if (!choice && target.closest("button.menu-item")) {
        if (pair) show(pair, false)

        return
      }

      if (
        !choice &&
        target.closest("a.menu-item:not([data-ws-switch]), a.head") &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !e.altKey
      ) {
        if (pair) show(pair, false)
      }
    })
  }

  on(document, "click", (e) => {
    const target = e.target

    if (!(target instanceof Element)) return

    const choice = /** @type {HTMLElement | null} */ (target.closest("[data-theme-choice]"))

    if (choice) {
      if (savingTheme) return

      const host = choice.closest('[role="menu"], [role="group"]') ?? choice
      const status = document.querySelectorAll("[data-theme-status]")

      for (const s of status) s.textContent = ""

      savingTheme = true
      host.setAttribute("aria-busy", "true")
      window
        .openbeltTheme?.(choice.dataset.themeChoice ?? "system")
        .then(
          () => {
            mark()

            return undefined
          },
          (error) => {
            for (const s of status) {
              s.textContent = error instanceof Error ? error.message : String(error)
            }

            return undefined
          },
        )
        .finally(() => {
          savingTheme = false
          host.removeAttribute("aria-busy")
        })

      return
    }

    const toggle = /** @type {HTMLElement | null} */ (target.closest("[data-theme-toggle]"))

    if (toggle) {
      if (savingTheme) return

      const next = effectiveTheme() === "dark" ? "light" : "dark"
      const status = document.querySelectorAll("[data-theme-status]")

      for (const s of status) s.textContent = ""

      savingTheme = true
      toggle.setAttribute("aria-busy", "true")
      window
        .openbeltTheme?.(next)
        .then(
          () => {
            mark()

            return undefined
          },
          (error) => {
            for (const s of status) {
              s.textContent = error instanceof Error ? error.message : String(error)
            }

            return undefined
          },
        )
        .finally(() => {
          savingTheme = false
          toggle.removeAttribute("aria-busy")
        })

      return
    }

    for (const pair of dropdowns) {
      if (!pair.menu.hidden && !pair.menu.contains(target) && !pair.button.contains(target)) {
        show(pair, false)
      }
    }
  })
  on(window, "blur", () => {
    for (const pair of dropdowns) {
      if (!pair.menu.hidden) show(pair, false)
    }
  })
}

{
  const shell = document.getElementById("ob-shell")

  on(window, "pagereveal", (e) => {
    const vt =
      /** @type {Event & { viewTransition?: { ready: Promise<void>; finished: Promise<void>; skipTransition: () => void } }} */ (
        e
      ).viewTransition

    if (!vt) return

    const from = window.navigation?.activation?.from?.url

    if (!from) return

    const prev = new URL(from)

    if (
      prev.pathname === location.pathname &&
      (prev.search === location.search ||
        (prev.pathname !== "/" && !prev.pathname.startsWith("/a/")))
    ) {
      vt.ready.catch(() => {})
      vt.finished.catch(() => {})
      vt.skipTransition()
    }
  })

  /** @type {{ finish: () => void } | null} */
  let activeToast = null

  /**
   * @param {string} text
   * @param {"success" | "error" | "trash"} [tone]
   * @param {{
   *   readonly action?: { readonly label: string; readonly onClick: () => void }
   *   readonly durationMs?: number
   *   readonly onExpire?: () => void
   * }} [options]
   */
  const statusToast = (text, tone = "success", options) => {
    if (activeToast) {
      const prev = activeToast

      activeToast = null
      prev.finish()
    }

    for (const prev of document.querySelectorAll(".toast.toast-status:not(.pwa-notice)")) {
      prev.remove()
    }

    const t = document.createElement("aside")
    const isErr = tone === "error"
    const isTrash = tone === "trash"

    t.className = "toast toast-status" + (isErr ? " toast-error" : isTrash ? "" : " toast-success")
    t.setAttribute("role", isErr ? "alert" : "status")
    t.innerHTML =
      (isErr ? __ICON_ALERT__ : isTrash ? __ICON_TRASH__ : __ICON_CIRCLE_CHECK__) +
      '<span class="toast-title"></span>'

    const label = t.querySelector(".toast-title")

    if (label) label.textContent = text

    const duration = options?.durationMs ?? (isErr ? 5000 : options?.action ? 6000 : 3500)
    let remaining = duration
    let startedAt = Date.now()
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null
    let settled = false

    const finish = () => {
      if (settled) return

      settled = true

      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }

      if (activeToast?.finish === finish) activeToast = null

      t.remove()
      options?.onExpire?.()
    }

    const startTimer = () => {
      if (settled || timer !== null) return

      startedAt = Date.now()
      timer = setTimeout(finish, Math.max(0, remaining))
    }

    const pauseTimer = () => {
      if (settled || timer === null) return

      clearTimeout(timer)
      timer = null
      remaining = Math.max(0, remaining - (Date.now() - startedAt))
    }

    if (options?.action) {
      const action = options.action
      const actions = document.createElement("div")

      actions.className = "toast-actions"

      const btn = document.createElement("button")

      btn.type = "button"
      btn.className = "btn btn-ghost"
      btn.textContent = action.label
      btn.addEventListener("click", () => {
        if (settled) return

        settled = true

        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }

        if (activeToast?.finish === finish) activeToast = null

        t.remove()
        action.onClick()
      })
      actions.append(btn)
      t.append(actions)
      t.addEventListener("pointerenter", pauseTimer)
      t.addEventListener("pointerleave", startTimer)
      t.addEventListener("focusin", pauseTimer)
      t.addEventListener("focusout", startTimer)
    }

    if (isErr) {
      const closeBtn = document.createElement("button")

      closeBtn.type = "button"
      closeBtn.className = "toast-close"
      closeBtn.setAttribute("aria-label", "Dismiss")
      closeBtn.innerHTML = __ICON_X__
      closeBtn.addEventListener("click", finish)
      t.append(closeBtn)
    }

    activeToast = { finish }
    document.body.append(t)
    startTimer()
  }

  window.openbeltToast = statusToast

  window.openbeltFlashToast = (text, tone = "success") => {
    try {
      sessionStorage.setItem("openbelt:toast", JSON.stringify({ text, tone }))
    } catch {}
  }

  /** @type {{ id: string; name: string; form: string } | null} */
  let activeUndo = null

  window.openbeltPersistUndo = () => {
    if (!activeUndo) return

    try {
      sessionStorage.setItem("openbelt:undo-delete", JSON.stringify(activeUndo))
    } catch {}
  }

  /**
   * Soft-delete an app on the server right away (kept in Trash for 30 days) and show an Undo toast
   * backed by POST /_trash/restore.
   * @param {{
   *   readonly name: string
   *   readonly form: string
   *   readonly onUndo?: (result?: { readonly restored?: string; readonly renamed?: boolean }) => void
   *   readonly onCommitted?: (result?: { readonly id?: string; readonly deleted?: string }) => void
   *   readonly onFailed?: (message: string) => void
   * }} options
   */
  const deleteAppWithUndo = (options) => {
    const { name, form } = options
    const escaped = CSS.escape(name)

    /** @type {Array<{ el: HTMLElement; wasHidden: boolean }>} */
    const sidebarLinks = []

    for (const el of document.querySelectorAll('a[data-app="' + escaped + '"]')) {
      if (el instanceof HTMLElement && !el.closest("#grid, #spotlight")) {
        sidebarLinks.push({ el, wasHidden: Boolean(el.hidden) })
        el.hidden = true
      }
    }

    const restoreSidebar = () => {
      for (const item of sidebarLinks) item.el.hidden = item.wasHidden
    }

    let failed = false
    let undone = false

    const deleting = fetch("/a/" + encodeURIComponent(name) + "/_delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ form }),
    }).then(async (response) => {
      const said = await response.json().catch(() => ({}))

      if (!response.ok || said.ok === false)
        throw new Error(said.error || "Couldn't delete " + name + ". Try again.")

      return /** @type {{ id?: string; deleted?: string }} */ (said)
    })

    const undo = () => {
      if (undone || failed) return

      undone = true
      activeUndo = null

      deleting
        .then(async (deleted) => {
          const response = await fetch("/_trash/restore", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ form, id: deleted.id ?? name }),
          })

          const said = await response.json().catch(() => ({}))

          if (!response.ok || said.ok === false)
            throw new Error(said.error || "Couldn't restore " + name + ". Try again.")

          restoreSidebar()
          window.openbeltRefreshSidebar?.().catch(() => {})
          options.onUndo?.(said)

          if (said.renamed && said.restored) statusToast("Restored as " + said.restored, "success")

          return undefined
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)

          statusToast(msg, "error")
        })
    }

    activeUndo = { id: name, name, form }
    statusToast("App deleted", "trash", {
      durationMs: 6000,
      action: { label: "Undo", onClick: undo },
      onExpire: () => {
        if (activeUndo?.name === name) activeUndo = null
      },
    })

    deleting.then(
      (deleted) => {
        if (undone) return undefined

        if (activeUndo?.name === name) activeUndo = { id: deleted.id ?? name, name, form }

        window.openbeltRefreshSidebar?.().catch(() => {})
        options.onCommitted?.(deleted)

        return undefined
      },
      (err) => {
        failed = true

        if (activeUndo?.name === name) activeUndo = null

        restoreSidebar()

        const msg = err instanceof Error ? err.message : String(err)

        options.onFailed?.(msg)
        statusToast(msg, "error")
      },
    )
  }

  window.openbeltDeleteApp = deleteAppWithUndo

  try {
    const undoSaved = sessionStorage.getItem("openbelt:undo-delete")

    if (undoSaved) {
      sessionStorage.removeItem("openbelt:undo-delete")

      const item = JSON.parse(undoSaved)

      if (item && typeof item.id === "string" && typeof item.form === "string") {
        statusToast("App deleted", "trash", {
          durationMs: 6000,
          action: {
            label: "Undo",
            onClick: () => {
              fetch("/_trash/restore", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ form: item.form, id: item.id }),
              })
                .then(async (response) => {
                  const said = await response.json().catch(() => ({}))

                  if (!response.ok || said.ok === false)
                    throw new Error(said.error || "Couldn't restore app. Try again.")

                  location.reload()

                  return undefined
                })
                .catch((err) => {
                  statusToast(err instanceof Error ? err.message : String(err), "error")
                })
            },
          },
        })
      }
    }
  } catch {}

  try {
    const flash = sessionStorage.getItem("openbelt:toast")

    if (flash) {
      sessionStorage.removeItem("openbelt:toast")

      const saved = JSON.parse(flash)

      if (saved && typeof saved.text === "string") {
        statusToast(
          saved.text,
          saved.tone === "error" || saved.tone === "trash" ? saved.tone : "success",
        )
      }
    }
  } catch {}

  const fbBtn = document.getElementById("fb-open")
  const fbPop = document.getElementById("fb-pop")
  const fbScrim = document.getElementById("fb-scrim")
  const fbText = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("fb-text"))
  const fbSend = /** @type {HTMLButtonElement | null} */ (document.getElementById("fb-send"))
  const fbErr = document.getElementById("fb-err")
  const fbFile = /** @type {HTMLInputElement | null} */ (document.getElementById("fb-file"))
  const fbImg = document.getElementById("fb-img")
  const fbThumb = /** @type {HTMLImageElement | null} */ (document.getElementById("fb-img-thumb"))
  const fbImgName = document.getElementById("fb-img-name")
  const youBtn = document.getElementById("you-button")

  if (fbBtn && fbPop && fbText && fbSend) {
    /** @type {{ type: "image/webp" | "image/jpeg" | "image/png"; base64: string; url: string } | null} */
    let fbAttached = null
    let fbSending = false

    const syncFbSend = () => {
      fbSend.disabled = fbSending || fbText.value.trim() === ""
    }

    /** @param {string} msg */
    const showFbError = (msg) => {
      if (!fbErr) return

      fbErr.textContent = msg
      fbErr.hidden = msg === ""
    }

    const clearFbImage = () => {
      if (fbAttached) {
        URL.revokeObjectURL(fbAttached.url)
        fbAttached = null
      }

      if (fbImg) fbImg.hidden = true

      if (fbThumb) fbThumb.removeAttribute("src")

      if (fbImgName) fbImgName.textContent = ""

      if (fbFile) fbFile.value = ""
    }

    /** @param {boolean} open */
    const setFbOpen = (open) => {
      fbPop.hidden = !open

      if (fbScrim) fbScrim.hidden = !open

      fbBtn.setAttribute("aria-expanded", String(open))
      showFbError("")

      if (open) {
        syncFbSend()
        fbText.focus()
      }
    }

    /** @param {Blob} blob */
    const blobToBase64 = (blob) =>
      new Promise((resolve, reject) => {
        const reader = new FileReader()

        reader.addEventListener("load", () => {
          const out = typeof reader.result === "string" ? reader.result : ""
          const comma = out.indexOf(",")

          resolve(comma === -1 ? "" : out.slice(comma + 1))
        })

        reader.addEventListener("error", () => reject(new Error("Could not read image.")))
        reader.readAsDataURL(blob)
      })

    /** @param {File} file */
    const attachFbImage = async (file) => {
      showFbError("")

      try {
        /** @type {Blob} */
        let out = file

        /** @type {"image/webp" | "image/jpeg" | "image/png"} */
        let mime =
          file.type === "image/png" || file.type === "image/webp" || file.type === "image/jpeg"
            ? file.type
            : "image/jpeg"

        try {
          const bitmap = await createImageBitmap(file)
          const maxSide = 1600
          const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
          const w = Math.max(1, Math.round(bitmap.width * scale))
          const h = Math.max(1, Math.round(bitmap.height * scale))
          const canvas = document.createElement("canvas")

          canvas.width = w
          canvas.height = h
          canvas.getContext("2d")?.drawImage(bitmap, 0, 0, w, h)
          bitmap.close?.()

          /** @type {Blob | null} */
          let encoded = await new Promise((done) => canvas.toBlob(done, "image/webp", 0.85))

          if (!encoded || encoded.type !== "image/webp") {
            encoded = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.85))
          }

          if (encoded && encoded.size > 500 * 1024) {
            encoded = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.65))
          }

          if (encoded) {
            out = encoded
            mime = encoded.type === "image/webp" ? "image/webp" : "image/jpeg"
          }
        } catch {}

        if (out.size > 512 * 1024) {
          showFbError("Image is too large (max 512 KB).")

          return
        }

        const base64 = String(await blobToBase64(out))

        if (!base64) {
          showFbError("Couldn't read that image.")

          return
        }

        clearFbImage()

        const url = URL.createObjectURL(out)

        fbAttached = { type: mime, base64, url }

        if (fbThumb) fbThumb.src = url

        if (fbImgName) fbImgName.textContent = file.name || "screenshot.png"

        if (fbImg) fbImg.hidden = false
      } catch {
        showFbError("Couldn't attach that image.")
      }
    }

    const submitFb = async () => {
      const form = shell?.dataset.sbForm
      const details = fbText.value.trim()

      if (!form || !details || fbSending) return

      const picked = /** @type {HTMLElement | null} */ (
        fbPop.querySelector('[data-fb-kind][aria-pressed="true"]')
      )

      const category = picked?.dataset.fbKind ?? "other"

      fbSending = true
      fbSend.setAttribute("aria-busy", "true")
      syncFbSend()
      showFbError("")

      try {
        const payload = {
          form,
          category,
          details,
          page: location.pathname + location.search,
          ...(fbAttached ? { image: { type: fbAttached.type, base64: fbAttached.base64 } } : {}),
        }

        const res = await fetch("/_feedback", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        })

        if (!res.ok) {
          let message = "Couldn't send feedback. Try again."

          try {
            const err = await res.json()

            if (typeof err?.error === "string" && err.error) message = err.error
          } catch {}

          showFbError(message)

          return
        }

        fbText.value = ""

        for (const p of fbPop.querySelectorAll("[data-fb-kind]")) {
          p.setAttribute("aria-pressed", "false")
        }

        clearFbImage()
        setFbOpen(false)
        statusToast("Sent to OpenBelt")
      } catch {
        showFbError("Couldn't send feedback. Try again.")
      } finally {
        fbSending = false
        fbSend.removeAttribute("aria-busy")
        syncFbSend()
      }
    }

    fbBtn.addEventListener("click", () => setFbOpen(Boolean(fbPop.hidden)))
    fbText.addEventListener("input", syncFbSend)
    fbText.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault()
        submitFb().catch(() => {})
      }
    })
    fbSend.addEventListener("click", () => {
      submitFb().catch(() => {})
    })
    fbPop.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items

      if (!items) return

      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile()

          if (file) {
            e.preventDefault()
            attachFbImage(file).catch(() => {})

            return
          }
        }
      }
    })
    fbPop.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const kind = target.closest("[data-fb-kind]")

      if (kind) {
        const was = kind.getAttribute("aria-pressed") === "true"

        for (const p of fbPop.querySelectorAll("[data-fb-kind]")) {
          p.setAttribute("aria-pressed", "false")
        }

        if (!was) kind.setAttribute("aria-pressed", "true")

        return
      }

      if (target.closest("[data-fb-add-img]")) {
        fbFile?.click()

        return
      }

      if (target.closest("[data-fb-rm-img]")) {
        clearFbImage()

        return
      }

      if (target.closest("[data-fb-close]")) {
        setFbOpen(false)
        youBtn?.focus()
      }
    })
    fbScrim?.addEventListener("click", () => setFbOpen(false))
    fbFile?.addEventListener("change", () => {
      const chosen = fbFile.files?.[0]

      if (chosen) attachFbImage(chosen).catch(() => {})
    })
    on(document, "click", (e) => {
      const target = e.target

      if (
        !fbPop.hidden &&
        target instanceof Element &&
        !fbPop.contains(target) &&
        !fbBtn.contains(target) &&
        !fbScrim?.contains(target)
      ) {
        setFbOpen(false)
      }
    })
    on(document, "keydown", (e) => {
      if (/** @type {KeyboardEvent} */ (e).key === "Escape" && !fbPop.hidden) {
        e.preventDefault()
        setFbOpen(false)
        youBtn?.focus()
      }
    })
  }
}
