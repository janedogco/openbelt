{
  const button = document.getElementById("you-button")
  const menu = document.getElementById("you-menu")

  const menus = [menu, ...document.querySelectorAll(".you-page")].filter(
    (el) => el instanceof HTMLElement,
  )

  let savingTheme = false
  const darkMq = matchMedia("(prefers-color-scheme: dark)")

  const effectiveTheme = () => {
    const chosen = document.documentElement.dataset.theme

    return chosen === "light" || chosen === "dark" ? chosen : darkMq.matches ? "dark" : "light"
  }

  /** @param {HTMLElement} m */
  const items = (m) =>
    [...m.querySelectorAll('[role^="menuitem"]')].filter((el) => el instanceof HTMLElement)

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
   * @param {boolean} open
   * @param {string} [at]
   */
  const show = (open, at) => {
    if (!menu || !button) return

    menu.hidden = !open
    button.setAttribute("aria-expanded", String(open))

    if (!open) return

    mark()
    ;(at === "menu" ? menu : at === "last" ? items(menu).at(-1) : items(menu)[0])?.focus()
  }

  mark()
  on(window, "openbelt:theme", mark)
  on(darkMq, "change", mark)

  if (button && menu) {
    button.addEventListener("click", (e) =>
      show(Boolean(menu.hidden), e.detail > 0 ? "menu" : "first"),
    )
    button.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        show(true, e.key === "ArrowUp" ? "last" : "first")
      }
    })
  }

  for (const m of menus) {
    const page = m !== menu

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
      } else if (e.key === "Escape" && !page) {
        e.preventDefault()
        e.stopPropagation()
        show(false)
        button?.focus()
      } else if (e.key === "Tab" && !page) {
        show(false)
      }
    })
    m.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const choice = target.closest("[data-theme-choice]")

      if (!choice && target.closest("button.menu-item")) {
        if (!page) show(false)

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
        if (!page) show(false)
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

    if (menu && !menu.hidden && !menu.contains(target) && !button?.contains(target)) show(false)
  })
  on(window, "blur", () => {
    if (menu && !menu.hidden) show(false)
  })
}

{
  const shell = document.getElementById("ob-shell")
  const sbNow = Date.now()

  /** @param {string | undefined} iso */
  const sbAgo = (iso) => {
    if (!iso) return ""

    const m = Math.max(0, Math.round((sbNow - Date.parse(iso)) / 60000))

    return m < 1
      ? "now"
      : m < 60
        ? m + "m"
        : m < 1440
          ? Math.round(m / 60) + "h"
          : m < 10080
            ? Math.round(m / 1440) + "d"
            : Math.round(m / 10080) + "w"
  }

  /** @type {Record<string, string>} */
  const sbEntities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }

  /** @param {string} t */
  const sbEsc = (t) => t.replace(/[&<>"]/g, (c) => sbEntities[c] ?? c)

  /** @param {Element} root */
  const sbFormatDates = (root) => {
    for (const el of root.querySelectorAll("[data-sb-ago]")) {
      if (el instanceof HTMLElement) el.textContent = sbAgo(el.dataset.sbAgo)
    }
  }

  if (shell) sbFormatDates(shell)

  const sbEl = document.getElementById("ob-sb")

  const collapseBtn = /** @type {HTMLElement | null | undefined} */ (
    shell?.querySelector("[data-collapse-sidebar]")
  )

  const mobMq = matchMedia("(max-width: 820px)")

  const syncCollapseLabel = () => {
    if (!collapseBtn || !shell) return

    const label = shell.classList.contains("collapsed") ? "Expand sidebar" : "Collapse sidebar"

    collapseBtn.setAttribute("aria-label", label)
    collapseBtn.title = label
  }

  const syncCollapse = () => {
    if (!shell) return

    try {
      shell.classList.toggle(
        "collapsed",
        localStorage.getItem("openbelt.sidebar") === "1" && !mobMq.matches,
      )
    } catch {}

    syncCollapseLabel()
  }

  const syncDrawerInert = () => {
    if (sbEl) sbEl.inert = mobMq.matches && !document.body.classList.contains("drawer-open")
  }

  syncCollapseLabel()
  syncDrawerInert()
  on(mobMq, "change", () => {
    syncDrawerInert()
    syncCollapse()
  })
  on(window, "pageshow", syncCollapse)
  on(window, "storage", (e) => {
    if (/** @type {StorageEvent} */ (e).key === "openbelt.sidebar") syncCollapse()
  })
  on(window, "pagehide", () => {
    if (sbEl) {
      try {
        sessionStorage.setItem("openbelt.sidebar.scroll", String(sbEl.scrollTop))
      } catch {}
    }
  })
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

  const openDrawer = () => {
    document.body.classList.add("drawer-open")
    syncDrawerInert()
  }

  const closeDrawer = () => {
    document.body.classList.remove("drawer-open")
    syncDrawerInert()
  }

  const toggleSidebar = () => {
    if (!shell) return

    if (mobMq.matches) {
      if (document.body.classList.contains("drawer-open")) closeDrawer()
      else openDrawer()

      return
    }

    const collapsed = shell.classList.toggle("collapsed")

    try {
      localStorage.setItem("openbelt.sidebar", collapsed ? "1" : "0")
    } catch {}

    syncCollapseLabel()
  }

  on(document, "click", (e) => {
    const target = e.target

    if (!(target instanceof Element)) return

    if (target.closest("[data-collapse-sidebar]") && shell) {
      toggleSidebar()

      return
    }

    if (target.closest("[data-open-drawer]")) {
      openDrawer()

      return
    }

    if (target.closest("[data-close-drawer]")) {
      closeDrawer()

      return
    }

    const pinBtn = /** @type {HTMLElement | null} */ (target.closest("[data-sb-pin]"))

    if (pinBtn) {
      e.preventDefault()
      e.stopPropagation()
      window
        .openbeltTogglePin?.(pinBtn.dataset.app ?? "", pinBtn.dataset.sbPin === "1", pinBtn)
        .catch(() => {})
    }
  })
  on(document, "keydown", (e) => {
    const event = /** @type {KeyboardEvent} */ (e)

    if (event.key === "Escape" && document.body.classList.contains("drawer-open")) {
      closeDrawer()

      return
    }

    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "b" &&
      !event.defaultPrevented &&
      !(
        event.target instanceof Element &&
        event.target.closest("input, select, textarea, [contenteditable]")
      )
    ) {
      event.preventDefault()
      toggleSidebar()
    }
  })

  const sbPinIcon = __ICON_PIN__
  const sbXIcon = __ICON_X__

  /**
   * @param {{ name: string; title?: string | null; color: string; icon?: string | null; time?: string | null }} item
   * @param {boolean} pinned
   * @param {boolean} canPin
   * @param {string} activeApp
   */
  const drawSidebarRow = (item, pinned, canPin, activeApp) => {
    const label = item.title || item.name

    const tile =
      '<span class="app-tile" style="--tile:' +
      sbEsc(item.color) +
      ';--size:18px" aria-hidden="true">' +
      (item.icon || sbEsc(label.charAt(0))) +
      "</span>"

    const when =
      !pinned && item.time
        ? '<time class="n" data-sb-ago="' +
          sbEsc(item.time) +
          '">' +
          sbEsc(sbAgo(item.time)) +
          "</time>"
        : ""

    const act = canPin
      ? '<button type="button" class="sb-row-act" data-sb-pin="' +
        (pinned ? "0" : "1") +
        '" data-app="' +
        sbEsc(item.name) +
        '" aria-label="' +
        (pinned ? "Unpin " : "Pin ") +
        sbEsc(label) +
        '" title="' +
        (pinned ? "Unpin" : "Pin to sidebar") +
        '">' +
        (pinned ? sbXIcon : sbPinIcon) +
        "</button>"
      : ""

    const cur = activeApp && item.name === activeApp ? ' aria-current="page"' : ""

    return (
      '<div class="sb-row" data-sb-app="' +
      sbEsc(item.name) +
      '"><a class="sb-row-main" href="/a/' +
      encodeURIComponent(item.name) +
      '" title="' +
      sbEsc(label) +
      '"' +
      cur +
      ">" +
      tile +
      '<span class="t">' +
      sbEsc(label) +
      "</span>" +
      when +
      "</a>" +
      act +
      "</div>"
    )
  }

  window.openbeltPinned = () => {
    try {
      return new Set(JSON.parse(shell?.dataset.sbPins || "[]"))
    } catch {
      return new Set()
    }
  }

  window.openbeltRefreshSidebar = async () => {
    if (!shell) return

    const r = await fetch("/_sidebar", { cache: "no-store" })

    if (!r.ok) return

    const s = await r.json()
    const canPin = Boolean(shell.dataset.sbForm)
    const activeApp = shell.dataset.sbActive || ""

    /** @type {Array<{ name: string; color: string; icon?: string | null; time?: string | null }>} */
    const pinnedList = s.pinned || []

    /** @type {Array<{ name: string; color: string; icon?: string | null; time?: string | null }>} */
    const recentList = s.recent || []

    shell.dataset.sbPins = JSON.stringify(pinnedList.map((a) => a.name))

    const pSec = /** @type {HTMLElement | null} */ (shell.querySelector("[data-sb-pinned-sec]"))
    const pList = /** @type {HTMLElement | null} */ (shell.querySelector("[data-sb-pinned]"))
    const rSec = /** @type {HTMLElement | null} */ (shell.querySelector("[data-sb-recent-sec]"))
    const rList = /** @type {HTMLElement | null} */ (shell.querySelector("[data-sb-recent]"))

    if (pList && pSec) {
      pList.innerHTML = pinnedList.map((a) => drawSidebarRow(a, true, canPin, activeApp)).join("")
      pSec.hidden = pList.hidden = pinnedList.length === 0
    }

    if (rList && rSec) {
      rList.innerHTML = recentList.map((a) => drawSidebarRow(a, false, canPin, activeApp)).join("")
      rSec.hidden = rList.hidden = recentList.length === 0
    }

    dispatchEvent(new CustomEvent("openbelt:sidebar", { detail: s }))
  }

  /** @type {Set<string>} */
  const pinning = new Set()

  /**
   * @param {string} text
   * @param {"success" | "error"} [tone]
   */
  const pinToast = (text, tone = "success") => {
    const t = document.createElement("aside")
    const isErr = tone === "error"

    t.className = "toast toast-status " + (isErr ? "toast-error" : "toast-success")
    t.setAttribute("role", isErr ? "alert" : "status")
    t.innerHTML =
      (isErr ? __ICON_ALERT__ : __ICON_CIRCLE_CHECK__) + '<span class="toast-title"></span>'

    const label = t.querySelector(".toast-title")

    if (label) label.textContent = text

    if (isErr) {
      const closeBtn = document.createElement("button")

      closeBtn.type = "button"
      closeBtn.className = "toast-close"
      closeBtn.setAttribute("aria-label", "Dismiss")
      closeBtn.innerHTML = __ICON_X__
      closeBtn.addEventListener("click", () => t.remove())
      t.append(closeBtn)
    }

    document.body.append(t)
    setTimeout(() => t.remove(), isErr ? 5000 : 3500)
  }

  window.openbeltTogglePin = async (name, pinned, trigger) => {
    const form = shell?.dataset.sbForm

    if (!form || !shell || pinning.has(name)) return false

    pinning.add(name)

    const triggerEl = trigger instanceof HTMLElement ? trigger : null

    const btns = [
      triggerEl,
      ...[...shell.querySelectorAll("[data-sb-pin][data-app]")].filter(
        (el) => el instanceof HTMLElement,
      ),
    ].filter(
      /** @returns {b is HTMLElement} */
      (b, i, a) => Boolean(b) && (b === triggerEl || b?.dataset.app === name) && a.indexOf(b) === i,
    )

    for (const b of btns) {
      b.setAttribute("aria-busy", "true")

      if (b instanceof HTMLButtonElement) b.disabled = true
    }

    try {
      const r = await fetch("/a/" + encodeURIComponent(name) + "/_pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form, pinned }),
      })

      if (!r.ok) throw new Error(String(r.status))

      await window.openbeltRefreshSidebar?.()

      return true
    } catch {
      pinToast("Couldn't update pin. Try again.", "error")

      return false
    } finally {
      pinning.delete(name)

      for (const b of btns) {
        b.removeAttribute("aria-busy")

        if (b instanceof HTMLButtonElement) b.disabled = false
      }
    }
  }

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
      if (open && mobMq.matches) closeDrawer()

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
        pinToast("Sent to OpenBelt")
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
        fbBtn.focus()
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
        fbBtn.focus()
      }
    })
  }
}
