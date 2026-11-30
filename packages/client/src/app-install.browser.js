{
  const init = () => {
    const mode = matchMedia("(display-mode: standalone)")

    if (mode.matches || navigator.standalone === true) {
      location.replace("/_app")

      return
    }

    const cfg = JSON.parse(document.getElementById("install-config")?.textContent ?? "{}")
    const guideEl = /** @type {HTMLElement | null} */ (document.querySelector(".pwa-install-guide"))
    const body = document.querySelector(".install-body")

    const footer = /** @type {HTMLElement | null} */ (
      document.querySelector(".pwa-install-guide > footer")
    )

    const previous = /** @type {HTMLButtonElement | null} */ (
      document.querySelector(".install-previous")
    )

    const next = /** @type {HTMLButtonElement | null} */ (document.querySelector(".install-next"))
    const progress = /** @type {HTMLElement | null} */ (document.querySelector(".install-progress"))
    const closeBtn = document.querySelector(".install-close")

    if (!guideEl || !body || !footer || !previous || !next || !progress || !closeBtn) return

    const ua = navigator.userAgent || ""

    const ios =
      /iPhone|iPad|iPod/.test(ua) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)

    const mobile = ios || /Android/.test(ua)
    const isMac = !ios && /Macintosh/.test(ua)

    const macSafari =
      isMac && /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Brave|Firefox/.test(ua)

    const firefox = /Firefox/.test(ua)
    const paths = __INSTALL_GUIDE_PATHS__

    /** @type {Record<string, string>} */
    const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }

    /** @param {unknown} s */
    const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => entities[c] ?? c)

    /** @param {string} name */
    const icon = (name) =>
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
      (paths[name] ?? "") +
      '"/></svg>'

    const pointer =
      '<svg class="guide-pointer" viewBox="0 0 32 44"><path d="M12 3H20V25H29L16 41L3 25H12Z"/></svg>'

    const checkSvg =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>'

    const downloadSvg =
      '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg>'

    /** @type {Array<[string, string]>} */
    const iosSteps = [
      [
        "Open the Safari menu",
        "Tap \u2022\u2022\u2022 at the bottom right. Share already in your toolbar? Tap it and skip ahead.",
      ],
      ["Tap Share", "Choose Share at the top of the menu."],
      ["Add to Home Screen", "Tap the + action along the bottom of the share sheet."],
      [
        "Tap Add",
        "Leave Open as Web App on, then tap Add. Launch " + cfg.name + " from its new icon.",
      ],
    ]

    const isLocalHost =
      location.hostname === "localhost" || location.hostname.endsWith(".localhost")

    const queryPort = isLocalHost
      ? Number(new URLSearchParams(location.search).get("desktopPort") || 0)
      : 0

    const desktopPort = queryPort >= 1024 && queryPort <= 65535 ? queryPort : 47821
    const desktopBase = "http://127.0.0.1:" + desktopPort
    const desktopState = { connected: false, waiting: false }
    let pickedMode = cfg.desktop ? "desktop" : "pwa"

    /** @type {OpenBeltBeforeInstallPromptEvent | null} */
    let nativePrompt = null
    let installed = false
    let busy = false
    let step = 0

    const leave = () => {
      const dest = installed ? "/_app" : cfg.frameHref

      if (window.opener) {
        window.close()
        setTimeout(() => {
          if (!window.closed) location.href = dest
        }, 150)
      } else {
        location.href = dest
      }
    }

    /** @param {number} value */
    const showStep = (value) => {
      step = value

      const phone = /** @type {HTMLElement | null} */ (body.querySelector(".install-phone"))

      if (phone) phone.dataset.step = String(step)

      const stepInfo = iosSteps[step]
      const strong = body.querySelector(".install-instruction strong")
      const detail = body.querySelector(".install-instruction p")

      if (strong && stepInfo) strong.textContent = stepInfo[0]

      if (detail && stepInfo) detail.textContent = stepInfo[1]

      previous.disabled = step === 0
      next.textContent = step === iosSteps.length - 1 ? "Done" : "Next"
      progress.textContent = step + 1 + " of " + iosSteps.length
      body.querySelectorAll(".install-dots button").forEach((dot, i) => {
        if (dot instanceof HTMLElement) dot.dataset.complete = String(i <= step)

        dot.setAttribute("aria-current", i === step ? "step" : "false")
      })
    }

    const phoneMarkup = () => {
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

      const keys = ["qwertyuiop", "asdfghjkl", "\u21e7zxcvbnm\u232b"]
        .map((k) => "<div>" + Array.from(k, (ch) => "<i>" + ch + "</i>").join("") + "</div>")
        .join("")

      const safeName = esc(cfg.name)
      const safeIcon = esc(cfg.iconSrc)

      return (
        '<div class="install-stage"><div class="install-phone" aria-hidden="true">' +
        '<div class="guide-status"><b>9:41</b><i class="guide-island"></i><span>\u2022\u2022\u2022</span></div>' +
        '<div class="guide-page"><div class="guide-app-preview"><img class="guide-app-icon" src="' +
        safeIcon +
        '" alt=""><strong>' +
        safeName +
        '</strong><div class="guide-bars"><i></i><i></i><i></i></div></div></div>' +
        '<div class="guide-toolbar"><span>\u2039</span><span class="guide-host"></span><span class="guide-menu-button guide-target">\u2022\u2022\u2022' +
        pointer +
        "</span></div>" +
        '<div class="guide-safari-menu">' +
        row("share", "Share", " guide-share guide-target") +
        row("book", "Add to Bookmarks") +
        row("list", "Add Bookmark to\u2026") +
        '<div class="guide-menu-row guide-menu-divider"><span>+</span>New Tab</div>' +
        row("box", "New Private Tab") +
        '<div class="guide-menu-bottom"><span>' +
        icon("book") +
        "<small>Bookmarks</small></span><span>" +
        icon("tabs") +
        "<small>All Tabs</small></span></div></div>" +
        '<div class="guide-sheet"><div class="guide-share-head"><img class="guide-app-icon" src="' +
        safeIcon +
        '" alt=""><div><strong>' +
        safeName +
        '</strong><small class="guide-host"></small><span class="guide-options">Options \u203a</span></div></div>' +
        '<div class="guide-contacts">' +
        "<div><i></i><small>Contact</small></div>".repeat(4) +
        "</div>" +
        '<div class="guide-apps">' +
        [
          ["wifi", "AirDrop"],
          ["note", "Messages"],
          ["mail", "Mail"],
          ["list", "Notes"],
        ]
          .map(
            ([name, label], i) =>
              '<div><i class="guide-app-' +
              i +
              '">' +
              icon(name ?? "") +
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
        '<div class="guide-confirm"><div class="guide-confirm-head"><span class="guide-cancel">\u00d7</span><strong>Add to Home Screen</strong><b class="guide-target">Add' +
        pointer +
        "</b></div>" +
        '<div class="guide-name"><img class="guide-app-icon" src="' +
        safeIcon +
        '" alt=""><div><span class="guide-name-text"><i class="guide-caret"></i></span><small class="guide-url"></small></div></div>' +
        '<div class="guide-webapp"><span>Open as Web App</span><i class="guide-switch"></i></div>' +
        '<p class="guide-confirm-note">An icon will be added to your Home Screen so you can open it quickly.</p>' +
        '<div class="guide-keyboard">' +
        keys +
        '<div><i>123</i><i class="guide-space">space</i><i class="guide-key-done">\u2713</i></div></div></div>' +
        '</div></div><div class="install-instruction" aria-live="polite"><strong></strong><p></p></div><div class="install-dots"></div>'
      )
    }

    /** @param {Array<[string, string, string]>} items */
    const stepList = (items) =>
      '<ol class="install-steps">' +
      items
        .map(
          ([ic, title, detail]) =>
            "<li><span>" +
            icon(ic) +
            "</span><div><strong>" +
            esc(title) +
            "</strong><p>" +
            esc(detail) +
            "</p></div></li>",
        )
        .join("") +
      "</ol>"

    const triggerInstall = async () => {
      if (busy) return

      busy = true
      render()

      try {
        if (nativePrompt) {
          const prompt = nativePrompt

          nativePrompt = null
          await prompt.prompt()

          const choice = await prompt.userChoice

          if (choice && choice.outcome === "accepted") installed = true
        } else if (typeof navigator.install === "function") {
          await navigator.install({
            manifest: location.origin + "/_pwa/manifest.webmanifest",
            manifestId: location.origin + "/",
          })
          installed = true
        }
      } catch {}

      busy = false
      render()
    }

    const pwaFallbackMarkup = () => {
      if (nativePrompt || typeof navigator.install === "function") {
        return (
          '<div class="install-actions">' +
          '<button type="button" class="btn btn-primary" id="install-btn"' +
          (busy ? ' disabled aria-busy="true"' : "") +
          ">" +
          downloadSvg +
          (busy ? "Installing\u2026" : "Install") +
          "</button>" +
          '<a class="btn btn-ghost" href="/_app">Open in browser instead</a>' +
          "</div>"
        )
      }

      if (macSafari) {
        return stepList([
          [
            "share",
            "Choose File \u2192 Add to Dock",
            "Or click the Share button in Safari's toolbar and choose Add to Dock.",
          ],
          [
            "check",
            "Click Add",
            "Then launch " + cfg.name + " from your Dock, Launchpad or Spotlight.",
          ],
        ])
      }

      if (firefox) {
        return (
          stepList([
            [
              "home",
              "Open in Chrome, Edge or Safari",
              "Desktop app installation isn't supported in this browser on this OS.",
            ],
            [
              "check",
              "Or open directly",
              "You can still use " + cfg.name + " full-screen in a browser tab.",
            ],
          ]) +
          '<div class="install-actions"><a class="btn btn-secondary" href="/_app">Open ' +
          esc(cfg.name) +
          "</a></div>"
        )
      }

      return stepList([
        [
          "home",
          "Open your browser menu",
          "Choose Install " + cfg.name + " or Add to Home Screen.",
        ],
        ["check", "Confirm installation", "Then launch " + cfg.name + " from its app icon."],
      ])
    }

    const prefetchDesktop = () => {
      fetch(desktopBase + "/prefetch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: location.origin }),
      }).catch(() => {})
    }

    /** @param {MouseEvent | undefined} ev */
    const screenCenterFor = (ev) => {
      const hasEvScreen =
        Boolean(ev?.isTrusted) &&
        Number.isFinite(ev?.screenX) &&
        Number.isFinite(ev?.screenY) &&
        (ev?.screenX !== 0 || ev?.screenY !== 0)

      const originX =
        hasEvScreen && ev
          ? Math.round(ev.screenX - ev.clientX)
          : Math.round(
              (window.screenX || 0) +
                Math.max(
                  0,
                  Math.round(((window.outerWidth || window.innerWidth) - window.innerWidth) / 2),
                ),
            )

      const originY =
        hasEvScreen && ev
          ? Math.round(ev.screenY - ev.clientY)
          : Math.round(
              (window.screenY || 0) +
                Math.max(0, (window.outerHeight || window.innerHeight) - window.innerHeight),
            )

      return {
        x: Math.round(originX + window.innerWidth / 2),
        y: Math.round(originY + window.innerHeight / 2),
      }
    }

    const probeDesktop = async () => {
      try {
        const res = await fetch(desktopBase + "/health")
        const data = res.ok ? await res.json() : null

        if (!data || !data.ok) return false

        const firstConnect = !desktopState.connected

        desktopState.connected = true

        if (Array.isArray(data.installed) && data.installed.includes(location.origin)) {
          installed = true
        } else if (firstConnect) {
          prefetchDesktop()
        }

        return true
      } catch {
        return false
      }
    }

    const waitForDesktop = () => {
      if (desktopState.waiting) return

      desktopState.waiting = true

      const pollFallback = () => {
        const deadline = Date.now() + 60_000

        const tick = async () => {
          await probeDesktop()

          if (installed || Date.now() >= deadline) {
            desktopState.waiting = false
            render()

            return
          }

          setTimeout(() => {
            tick().catch(() => {})
          }, 1000)
        }

        setTimeout(() => {
          tick().catch(() => {})
        }, 1000)
      }

      fetch(desktopBase + "/wait-install", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: location.origin }),
      })
        .then(async (res) => {
          if (res.status === 404) {
            pollFallback()

            return undefined
          }

          const data = res.ok ? await res.json().catch(() => null) : null

          if (data && data.ok && data.decision === "allow") installed = true
          else await probeDesktop()

          desktopState.waiting = false
          render()

          return undefined
        })
        .catch(() => {
          pollFallback()
        })
    }

    /** @param {MouseEvent} [ev] */
    const triggerDesktopInstall = async (ev) => {
      if (busy) return

      busy = true
      render()

      let opened = false

      if (desktopState.connected) {
        try {
          const res = await fetch(desktopBase + "/open-install", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              origin: location.origin,
              slug: cfg.slug,
              workspace: cfg.workspace,
              clickAt: Date.now(),
              center: screenCenterFor(ev),
            }),
          })

          const payload = await res.json().catch(() => null)

          opened = res.ok && Boolean(payload && payload.ok && payload.shown !== false)
        } catch {}
      }

      if (!opened) {
        location.href =
          "openbelt://install?origin=" +
          encodeURIComponent(location.origin) +
          "&slug=" +
          encodeURIComponent(cfg.slug)
      }

      busy = false
      waitForDesktop()
      render()
    }

    const render = () => {
      guideEl.dataset.desktopConnected = String(desktopState.connected)

      if (installed) {
        guideEl.classList.remove("desktop-5c")
        body.innerHTML =
          '<div class="done" role="status">' +
          checkSvg +
          "<span>" +
          esc(cfg.name) +
          " is installed on this device.</span></div>" +
          '<div class="install-actions"><a class="btn btn-primary" href="/_app">Open ' +
          esc(cfg.name) +
          "</a>" +
          (window.opener
            ? '<button type="button" class="btn btn-ghost" id="close-btn">Close window</button>'
            : "") +
          "</div>"
        body.querySelector("#close-btn")?.addEventListener("click", leave)
        footer.hidden = true

        return
      }

      const showDesktopChoices = !mobile && (Boolean(cfg.desktop) || desktopState.connected)

      if (showDesktopChoices) {
        if (pickedMode === "desktop") {
          guideEl.classList.add("desktop-5c")

          const label = busy
            ? "Opening\u2026"
            : desktopState.waiting
              ? "Continue in OpenBelt Desktop"
              : "Install desktop app"

          body.innerHTML =
            '<div class="desktop-actions">' +
            '<button type="button" class="ob-btn primary full" id="desktop-install-btn"' +
            (busy ? ' disabled aria-busy="true"' : "") +
            ">" +
            downloadSvg +
            label +
            "</button>" +
            '<button type="button" class="quiet-btn" data-pick="pwa">Use browser app instead</button>' +
            "</div>"
        } else {
          guideEl.classList.remove("desktop-5c")
          body.innerHTML =
            pwaFallbackMarkup() +
            '<div class="desktop-actions">' +
            '<button type="button" class="quiet-btn" data-pick="desktop">Use desktop app instead</button>' +
            "</div>"
        }

        body.querySelectorAll("[data-pick]").forEach((btn) =>
          btn.addEventListener("click", () => {
            if (btn instanceof HTMLElement) {
              pickedMode = btn.dataset.pick ?? "pwa"
              render()
            }
          }),
        )
        body.querySelector("#desktop-install-btn")?.addEventListener("click", (ev) => {
          triggerDesktopInstall(/** @type {MouseEvent} */ (ev)).catch(() => {})
        })
        body.querySelector("#install-btn")?.addEventListener("click", () => {
          triggerInstall().catch(() => {})
        })
        footer.hidden = true

        return
      }

      guideEl.classList.remove("desktop-5c")

      if (!ios && (nativePrompt || typeof navigator.install === "function")) {
        body.innerHTML =
          stepList([
            [
              "home",
              "Runs in its own window",
              "Launch " + cfg.name + " from your Dock, taskbar or app launcher.",
            ],
          ]) +
          '<div class="install-actions">' +
          '<button type="button" class="btn btn-primary" id="install-btn"' +
          (busy ? ' disabled aria-busy="true"' : "") +
          ">" +
          downloadSvg +
          (busy ? "Installing\u2026" : "Install") +
          "</button>" +
          '<a class="btn btn-ghost" href="/_app">Open in browser instead</a>' +
          "</div>"
        body.querySelector("#install-btn")?.addEventListener("click", () => {
          triggerInstall().catch(() => {})
        })
        footer.hidden = true

        return
      }

      if (ios) {
        body.innerHTML = phoneMarkup()
        body.querySelectorAll(".guide-host").forEach((node) => {
          node.textContent = location.host
        })
        body.querySelector(".guide-name-text")?.prepend(cfg.name)

        const guideUrl = body.querySelector(".guide-url")

        if (guideUrl) guideUrl.textContent = location.origin

        body.querySelectorAll(".install-phone .guide-target").forEach((target, i) =>
          target.addEventListener("click", () => {
            if (step === i && i < iosSteps.length - 1) showStep(i + 1)
          }),
        )

        const dots = body.querySelector(".install-dots")

        if (dots) {
          iosSteps.forEach(([title], i) => {
            const dot = document.createElement("button")

            dot.type = "button"
            dot.setAttribute("aria-label", "Step " + (i + 1) + ": " + title)
            dot.addEventListener("click", () => showStep(i))
            dots.append(dot)
          })
        }

        footer.hidden = false
        previous.hidden = progress.hidden = false
        showStep(step)

        return
      }

      if (macSafari) {
        body.innerHTML = stepList([
          [
            "share",
            "Choose File \u2192 Add to Dock",
            "Or click the Share button in Safari's toolbar and choose Add to Dock.",
          ],
          [
            "check",
            "Click Add",
            "Then launch " + cfg.name + " from your Dock, Launchpad or Spotlight.",
          ],
        ])
      } else if (firefox) {
        body.innerHTML =
          stepList([
            [
              "home",
              "Open in Chrome, Edge or Safari",
              "Desktop app installation isn't supported in this browser on this OS.",
            ],
            [
              "check",
              "Or open directly",
              "You can still use " + cfg.name + " full-screen in a browser tab.",
            ],
          ]) +
          '<div class="install-actions"><a class="btn btn-secondary" href="/_app">Open ' +
          esc(cfg.name) +
          "</a></div>"
      } else {
        body.innerHTML = stepList([
          [
            "home",
            "Open your browser menu",
            "Choose Install " + cfg.name + " or Add to Home Screen.",
          ],
          ["check", "Confirm installation", "Then launch " + cfg.name + " from its app icon."],
        ])
      }

      footer.hidden = false
      previous.hidden = progress.hidden = true
      next.textContent = "Done"
    }

    previous.addEventListener("click", () => showStep(Math.max(0, step - 1)))
    next.addEventListener("click", () => {
      if (!ios || step === iosSteps.length - 1) leave()
      else showStep(step + 1)
    })
    closeBtn.addEventListener("click", leave)

    addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault()

      if (!ios) {
        nativePrompt = /** @type {OpenBeltBeforeInstallPromptEvent} */ (
          /** @type {unknown} */ (event)
        )
        render()
      }
    })
    addEventListener("appinstalled", () => {
      installed = true
      nativePrompt = null
      render()
    })

    if (!mobile) {
      probeDesktop()
        .then((connected) => {
          if (!connected) return undefined

          pickedMode = "desktop"
          render()

          return undefined
        })
        .catch(() => {})
    }

    render()
  }

  init()
}
