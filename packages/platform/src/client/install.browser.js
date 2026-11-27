{
  const init = () => {
    const mode = matchMedia("(display-mode: standalone)")
    const installed = () => mode.matches || navigator.standalone === true

    if (installed()) return

    const wordmark = __OPENBELT_WORDMARK__
    const tile = __OPENBELT_TILE__
    const menu = document.querySelector("#you-menu")
    const side = document.querySelector("#side")

    const ios =
      /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)

    const mobile = ios || /Android/.test(navigator.userAgent)

    /** @param {string} key */
    const read = (key) => {
      try {
        return localStorage.getItem(key) === "1"
      } catch {
        return false
      }
    }

    /** @param {string} key */
    const remember = (key) => {
      try {
        localStorage.setItem(key, "1")
      } catch {}
    }

    if (/^[/][a-z0-9]/.test(location.pathname)) remember("openbelt-install-used")

    if ((!menu && !side) || document.querySelector("main.stage > .frame")) return

    /** @type {OpenBeltBeforeInstallPromptEvent | null} */
    let nativePrompt = null
    /** @type {Element | null} */
    let lastFocus = null
    let offered = false
    let step = 0
    const css = document.createElement("style")

    css.dataset.pwaInstall = ""
    css.textContent =
      `
    .pwa-install-trigger { display: flex; align-items: center; cursor: pointer; font: inherit; }
    .pwa-install-trigger[hidden] { display: none; }
    .pwa-install-trigger svg { width: 16px; height: 16px; flex: none; }
    .side > .pwa-install-trigger { gap: 8px; margin: auto 8px 16px; padding: 10px; border: 0; border-radius: var(--openbelt-radius-sm); background: transparent; color: var(--openbelt-color-muted); font-size: 13px; }
    .pwa-install-trigger:hover { background: var(--openbelt-color-subtle); }
    .pwa-install-guide { background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-lg); font: var(--openbelt-type-body-md); }
    .pwa-install-guide { width: min(400px, calc(100% - 32px)); max-height: calc(100dvh - 32px); padding: 24px; overflow: auto; }
    .pwa-install-guide::backdrop { background: color-mix(in srgb, var(--openbelt-color-primary) 35%, transparent); }
    .pwa-install-guide header { display: flex; align-items: flex-start; gap: 12px; margin-bottom: 20px; }
    .pwa-install-guide h2 { margin: 0; flex: 1; font: var(--openbelt-type-h5); overflow-wrap: anywhere; }
    .pwa-install-guide button { cursor: pointer; font: var(--openbelt-type-label); padding: 10px 12px; border-radius: var(--openbelt-radius-sm); border: 1px solid var(--openbelt-color-border); background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
    .pwa-install-guide button:focus-visible, .pwa-install-trigger:focus-visible { outline: 2px solid var(--openbelt-color-primary); outline-offset: 3px; }
    .pwa-install-guide button:disabled { opacity: .4; cursor: default; }
    .pwa-install-guide .install-close { min-width: 44px; min-height: 44px; padding: 0 4px; border: 0; background: transparent; color: var(--openbelt-color-muted); font-size: 24px; line-height: 24px; }
    .pwa-install-guide footer { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-top: 24px; }
    .pwa-install-guide .install-next { background: var(--openbelt-color-action); color: var(--openbelt-color-on-action); border-color: var(--openbelt-color-action); }
` + __INSTALL_GUIDE_CSS__
    document.head.append(css)
    const paths = __INSTALL_GUIDE_PATHS__

    /** @param {string} name */
    const icon = (name) =>
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
      (paths[name] ?? "") +
      '"/></svg>'

    const pointer =
      '<svg class="guide-pointer" viewBox="0 0 32 44"><path d="M12 3H20V25H29L16 41L3 25H12Z"/></svg>'

    const trigger = document.createElement("button")

    trigger.type = "button"
    trigger.dataset.pwaInstall = ""
    trigger.className = menu ? "menu-item pwa-install-trigger" : "pwa-install-trigger"
    trigger.innerHTML =
      '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg><span></span>'
    const triggerLabel = trigger.querySelector("span")

    if (triggerLabel) triggerLabel.textContent = mobile ? "Add to Home Screen" : "Install OpenBelt"

    // At the menu's foot, under Theme (its last group, data-menu-end): set up once, so not the first thing in it. On Settings,
    // in the menu shown as the page (.you-page), where a phone sees it.
    const place = () => {
      const nextMenu = document.querySelector(".you-page") ?? document.querySelector("#you-menu")

      if (nextMenu) {
        trigger.setAttribute("role", "menuitem")
        ;(nextMenu.querySelector("[data-menu-end]") ?? nextMenu).prepend(trigger)
      } else {
        document.querySelector("#side")?.append(trigger)
      }
    }

    place()
    const dialog = document.createElement("dialog")

    dialog.dataset.pwaInstall = ""
    dialog.className = "pwa-install-guide"
    dialog.setAttribute("aria-labelledby", "pwa-install-title")
    dialog.innerHTML =
      '<header><h2 id="pwa-install-title"></h2><button type="button" class="install-close" aria-label="Close install guide">×</button></header><div class="install-body"></div><footer><button type="button" class="install-previous">Back</button><span class="install-progress"></span><button type="button" class="install-next">Next</button></footer>'
    const dialogTitle = dialog.querySelector("h2")

    if (dialogTitle)
      dialogTitle.textContent = mobile ? "Add OpenBelt to your Home Screen" : "Install OpenBelt"

    document.body.append(dialog)
    const body = /** @type {HTMLElement} */ (dialog.querySelector(".install-body"))
    const previous = /** @type {HTMLButtonElement} */ (dialog.querySelector(".install-previous"))
    const next = /** @type {HTMLButtonElement} */ (dialog.querySelector(".install-next"))
    const progress = /** @type {HTMLElement} */ (dialog.querySelector(".install-progress"))

    /** @type {ReadonlyArray<readonly [string, string]>} */
    const steps = [
      [
        "Open the Safari menu",
        "Tap ••• at the bottom right. Share already in your toolbar? Tap it and skip ahead.",
      ],
      ["Tap Share", "Choose Share at the top of the menu."],
      ["Add to Home Screen", "Tap the + action along the bottom of the share sheet."],
      ["Tap Add", "Leave Open as Web App on, then tap Add. Launch OpenBelt from its new icon."],
    ]

    /** @param {number} value */
    function showStep(value) {
      step = value
      const currentStep = steps[step]

      if (!currentStep) return

      const phoneEl = /** @type {HTMLElement | null} */ (body.querySelector(".install-phone"))

      if (phoneEl) phoneEl.dataset.step = String(step)

      const heading = body.querySelector(".install-instruction strong")
      const copy = body.querySelector(".install-instruction p")

      if (heading) heading.textContent = currentStep[0]

      if (copy) copy.textContent = currentStep[1]

      previous.disabled = step === 0
      next.textContent = step === steps.length - 1 ? "Done" : "Next"
      progress.textContent = step + 1 + " of " + steps.length
      body.querySelectorAll(".install-dots button").forEach((dot, i) => {
        if (dot instanceof HTMLElement) dot.dataset.complete = String(i <= step)

        dot.setAttribute("aria-current", i === step ? "step" : "false")
      })
    }

    function phone() {
      /**
       * @param {string} name
       * @param {string} label
       * @param {string} [extra]
       */
      const row = (name, label, extra) =>
        '<div class="guide-menu-row' +
        (extra || "") +
        '">' +
        icon(name) +
        label +
        (extra ? pointer : "") +
        "</div>"

      /**
       * @param {string} name
       * @param {string} label
       * @param {boolean} [target]
       */
      const action = (name, label, target) =>
        '<div class="guide-action' +
        (target ? " guide-target" : "") +
        '"><span class="guide-action-circle">' +
        icon(name) +
        "</span>" +
        label +
        (target ? pointer : "") +
        "</div>"

      const keys = ["qwertyuiop", "asdfghjkl", "⇧zxcvbnm⌫"]
        .map(
          (keyRow) =>
            "<div>" +
            Array.from(keyRow)
              .map((key) => "<i>" + key + "</i>")
              .join("") +
            "</div>",
        )
        .join("")

      return (
        '<div class="install-stage"><div class="install-phone" aria-hidden="true">' +
        '<div class="guide-status"><b>9:41</b><i class="guide-island"></i><span>•••</span></div>' +
        '<div class="guide-page"><div class="guide-brand">' +
        wordmark +
        '</div><div class="guide-tiles">' +
        ["Team notes", "Time off", "Expenses", "Standup", "Hiring", "Roadmap"]
          .map((name) => "<div><i></i>" + name + "</div>")
          .join("") +
        "</div></div>" +
        '<div class="guide-toolbar"><span>‹</span><span class="guide-host"></span><span class="guide-menu-button guide-target">•••' +
        pointer +
        "</span></div>" +
        '<div class="guide-safari-menu">' +
        row("share", "Share", " guide-share guide-target") +
        row("book", "Add to Bookmarks") +
        row("list", "Add Bookmark to…") +
        '<div class="guide-menu-row guide-menu-divider"><span>+</span>New Tab</div>' +
        row("box", "New Private Tab") +
        '<div class="guide-menu-bottom"><span>' +
        icon("book") +
        "<small>Bookmarks</small></span><span>" +
        icon("tabs") +
        "<small>All Tabs</small></span></div></div>" +
        '<div class="guide-sheet"><div class="guide-share-head"><img class="guide-app-icon" src="/_pwa/icon-192.png" alt=""><div><strong>OpenBelt</strong><small class="guide-host"></small><span class="guide-options">Options ›</span></div></div>' +
        '<div class="guide-contacts">' +
        "<div><i></i><small>Contact</small></div>".repeat(4) +
        "</div>" +
        '<div class="guide-apps">' +
        /** @type {ReadonlyArray<readonly [string, string]>} */ ([
          ["wifi", "AirDrop"],
          ["note", "Messages"],
          ["mail", "Mail"],
          ["list", "Notes"],
        ])
          .map(
            ([name, label], i) =>
              '<div><i class="guide-app-' +
              i +
              '">' +
              icon(name) +
              "</i><small>" +
              label +
              "</small></div>",
          )
          .join("") +
        "</div>" +
        '<div class="guide-actions">' +
        action("note", "Copy") +
        action("book", "Add Bookmark") +
        action("home", "Add to Home Screen", true) +
        action("list", "Edit Actions") +
        "</div></div>" +
        '<div class="guide-confirm"><div class="guide-confirm-head"><span class="guide-cancel">×</span><strong>Add to Home Screen</strong><b class="guide-target">Add' +
        pointer +
        "</b></div>" +
        '<div class="guide-name"><img class="guide-app-icon" src="/_pwa/icon-192.png" alt=""><div><span class="guide-name-text"><i class="guide-caret"></i></span><small class="guide-url"></small></div></div>' +
        '<div class="guide-webapp"><span>Open as Web App</span><i class="guide-switch"></i></div>' +
        '<p class="guide-confirm-note">An icon will be added to your Home Screen so you can open it quickly.</p>' +
        '<div class="guide-keyboard">' +
        keys +
        '<div><i>123</i><i class="guide-space">space</i><i class="guide-key-done">✓</i></div></div></div>' +
        '</div></div><div class="install-instruction" aria-live="polite"><strong></strong><p></p></div><div class="install-dots"></div>'
      )
    }

    function instructions() {
      lastFocus = document.activeElement
      document.querySelector("#you-button")?.setAttribute("aria-expanded", "false")
      const openMenu = /** @type {HTMLElement | null} */ (document.querySelector("#you-menu"))

      if (openMenu) openMenu.hidden = true

      if (document.body.classList.contains("drawer-open")) {
        const closeDrawer = /** @type {HTMLElement | null} */ (
          document.querySelector("[data-close-drawer]")
        )

        closeDrawer?.click()
      }

      if (ios) {
        body.innerHTML = phone()
        body.querySelectorAll(".guide-host").forEach((node) => {
          node.textContent = location.host
        })
        body.querySelector(".guide-name-text")?.prepend("OpenBelt")
        const guideUrl = body.querySelector(".guide-url")

        if (guideUrl) guideUrl.textContent = location.origin

        body.querySelectorAll(".install-phone .guide-target").forEach((target, i) =>
          target.addEventListener("click", () => {
            if (step === i && i < steps.length - 1) showStep(i + 1)
          }),
        )
        const dots = body.querySelector(".install-dots")

        steps.forEach(([title], i) => {
          const dot = document.createElement("button")

          dot.type = "button"
          dot.setAttribute("aria-label", "Step " + (i + 1) + ": " + title)
          dot.addEventListener("click", () => showStep(i))
          dots?.append(dot)
        })
        previous.hidden = progress.hidden = false
        showStep(0)
      } else {
        body.innerHTML =
          '<ol class="install-steps"><li><span>' +
          icon("home") +
          "</span><div><strong>Open your browser menu</strong><p>Choose Install app or Add to Home Screen.</p></div></li><li><span>" +
          icon("check") +
          "</span><div><strong>Confirm installation</strong><p>Then launch OpenBelt from its app icon.</p></div></li></ol>"
        previous.hidden = progress.hidden = true
        next.textContent = "Done"
      }

      if (!dialog.open) dialog.showModal()

      const closeBtn = /** @type {HTMLElement | null} */ (dialog.querySelector(".install-close"))

      closeBtn?.focus()
    }

    previous.addEventListener("click", () => showStep(Math.max(0, step - 1)))
    next.addEventListener("click", () => {
      if (!ios || step === steps.length - 1) dialog.close()
      else showStep(step + 1)
    })
    dialog.querySelector(".install-close")?.addEventListener("click", () => dialog.close())
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return

      const rect = dialog.getBoundingClientRect()

      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        dialog.close()
    })
    dialog.addEventListener("close", () => {
      /** @param {Element | null} el */
      const live = (el) =>
        el instanceof HTMLElement &&
        el.isConnected &&
        !el.closest("[inert]") &&
        el.getClientRects().length > 0

      const target = live(lastFocus)
        ? lastFocus
        : [
            document.querySelector("#you-button"),
            document.querySelector(".m-bar [data-open-drawer]"),
          ].find(live)

      if (target instanceof HTMLElement) target.focus()
    })

    const invite = document.createElement("aside")

    invite.dataset.pwaInstall = ""
    invite.className = "toast pwa-install-invite"
    invite.hidden = true
    invite.setAttribute("role", "dialog")
    invite.setAttribute("aria-labelledby", "pwa-install-invite-title")
    invite.innerHTML =
      '<span class="toast-logo" aria-hidden="true">' +
      tile +
      '</span><h2 class="toast-title" id="pwa-install-invite-title"></h2><div class="toast-actions"><button type="button" class="btn btn-primary install-now"></button><button type="button" class="btn btn-ghost install-later">Not now</button></div>'
    const inviteTitle = invite.querySelector(".toast-title")
    const inviteNow = invite.querySelector(".install-now")

    if (inviteTitle) inviteTitle.textContent = mobile ? "Add to Home Screen" : "Install OpenBelt"

    if (inviteNow) inviteNow.textContent = mobile ? "Add" : "Install app"

    document.body.append(invite)
    // Today and Apps switch by swapping the body (home.ts, TAB_SWITCH): the item, the guide and the invite go into the new one.
    addEventListener("openbelt:swap", () => {
      place()
      document.body.append(dialog, invite)
    })

    function dismiss() {
      invite.hidden = true
      remember("openbelt-install-dismissed")
    }

    function hide() {
      invite.hidden = trigger.hidden = true

      if (dialog.open) dialog.close()
    }

    async function install() {
      if (!nativePrompt) {
        invite.hidden = true
        instructions()

        return
      }

      const pending = nativePrompt

      nativePrompt = null
      invite.hidden = true

      try {
        await pending.prompt()
        const choice = await pending.userChoice

        if (choice.outcome === "accepted") {
          dismiss()
          hide()
        }
      } catch {
        instructions()
      }
    }

    trigger.addEventListener("click", () => {
      install().catch(() => {})
    })
    inviteNow?.addEventListener("click", () => {
      install().catch(() => {})
    })
    invite.querySelector(".install-later")?.addEventListener("click", dismiss)
    addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault()

      if (!ios) {
        nativePrompt = /** @type {OpenBeltBeforeInstallPromptEvent} */ (
          /** @type {unknown} */ (event)
        )
        setTimeout(offer, 1200)
      }
    })
    addEventListener("appinstalled", () => {
      dismiss()
      hide()
    })
    mode.addEventListener("change", () => {
      if (installed()) hide()
    })
    document.querySelector("#grid")?.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("a[data-app]"))
        remember("openbelt-install-used")
    })

    function offer() {
      if (
        offered ||
        installed() ||
        location.pathname !== "/" ||
        !read("openbelt-install-used") ||
        read("openbelt-install-dismissed")
      )
        return

      if (!ios && !nativePrompt) return

      if (
        document.hidden ||
        document.querySelector("dialog[open]") ||
        document.body.classList.contains("drawer-open")
      )
        return

      try {
        if (sessionStorage.getItem("openbelt-install-offered") === "1") return

        sessionStorage.setItem("openbelt-install-offered", "1")
      } catch {}

      offered = true
      invite.hidden = false
    }

    addEventListener("pageshow", () => setTimeout(offer, 1200))
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) setTimeout(offer, 1200)
    })
    setTimeout(offer, 1200)
  }

  init()
}
