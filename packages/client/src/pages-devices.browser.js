{
  // The Add app menu opens under its button (or above, near the bottom); typing filters it. The list refreshes while a computer approves.
  for (const pop of document.querySelectorAll(".dv-pop")) {
    if (!(pop instanceof HTMLElement)) continue

    const place = () => {
      const btn = document.querySelector('[popovertarget="' + pop.id + '"]')

      if (!btn) return

      const b = btn.getBoundingClientRect()
      const w = pop.offsetWidth
      const h = pop.offsetHeight

      pop.style.left = Math.max(16, Math.min(b.right - w, innerWidth - w - 16)) + "px"
      pop.style.top =
        (b.bottom + 6 + h < innerHeight ? b.bottom + 6 : Math.max(16, b.top - 6 - h)) + "px"
    }

    on(window, "resize", () => {
      if (pop.matches(":popover-open")) place()
    })
    pop.addEventListener("toggle", (e) => {
      if (e.newState !== "open") return

      place()
      const input = pop.querySelector("input")
      input?.focus()
    })
    pop.querySelector("input")?.addEventListener("input", (e) => {
      const target = e.target

      if (!(target instanceof HTMLInputElement)) return

      const q = target.value.trim().toLowerCase()

      for (const it of pop.querySelectorAll("[data-name]")) {
        if (!(it instanceof HTMLElement)) continue

        const f = it.closest("form")

        if (f) f.hidden = !(it.dataset.name ?? "").includes(q)
      }
    })
  }

  const refreshDevices = async () => {
    if (
      life.aborted ||
      document.hidden ||
      document.querySelector(".dv-pop:popover-open, form[aria-busy]")
    ) {
      return
    }

    const html = await fetch(location.href, { cache: "no-store", signal: life })
      .then((r) => (r.ok ? r.text() : ""))
      .catch(() => "")

    if (life.aborted) return

    const next = new DOMParser().parseFromString(html, "text/html").getElementById("devices")
    const here = document.getElementById("devices")

    if (next && here && next.innerHTML !== here.innerHTML) location.reload()
  }

  const formToken = document.getElementById("devices")?.dataset.form ?? ""

  /**
   * @param {string} deviceId
   * @param {HTMLButtonElement} btn
   * @param {HTMLElement | null} statusEl
   */
  const connectHere = async (deviceId, btn, statusEl) => {
    btn.disabled = true
    btn.textContent = "Connecting\u2026"

    if (statusEl) statusEl.textContent = "Connecting to this workspace\u2026"

    try {
      const cRes = await fetch("/_desktop/connect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form: formToken, device: deviceId }),
      })

      const cBody = await cRes.json().catch(() => null)

      if (!cRes.ok || !cBody || !cBody.ok) {
        throw new Error(cBody?.error || "Couldn't authorize OpenBelt Desktop")
      }

      const dRes = await fetch("http://127.0.0.1:47821/connect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspace: cBody.workspace, ticket: cBody.ticket ?? null }),
      })

      const dBody = await dRes.json().catch(() => null)

      if (!dRes.ok || !dBody || !dBody.ok) {
        throw new Error(dBody?.error || "OpenBelt Desktop didn't finish connecting")
      }

      location.reload()
    } catch (err) {
      btn.disabled = false
      btn.textContent = "Connect this Mac"

      if (statusEl) {
        statusEl.textContent =
          err instanceof Error ? err.message : "Couldn't connect OpenBelt Desktop."
      }
    }
  }

  fetch("http://127.0.0.1:47821/health", { signal: life })
    .then((r) => (r.ok ? r.json() : null))
    .then((h) => {
      if (life.aborted || !h || !h.ok || !h.device) return null

      const devicesEl = document.getElementById("devices")

      if (!devicesEl) return null

      const workspaces = Array.isArray(h.workspaces) ? h.workspaces : []
      const syncedHere = workspaces.includes(location.origin)

      const card = [...devicesEl.querySelectorAll("[data-device]")].find(
        (el) => el instanceof HTMLElement && el.dataset.device === h.device,
      )

      if (!card || (!syncedHere && card.querySelector(".dv-dot.off"))) {
        const name =
          typeof h.deviceName === "string" && h.deviceName !== ""
            ? h.deviceName
            : h.platform === "darwin"
              ? "This Mac"
              : "This computer"

        const ctaLabel = h.platform === "darwin" ? "Connect this Mac" : "Connect this computer"
        const wrap = document.createElement("div")

        wrap.className = "list"
        wrap.dataset.localConnect = h.device

        const row = document.createElement("div")

        row.className = "setting dv-get"

        const ic = document.createElement("span")

        ic.className = "dv-ic"
        ic.innerHTML =
          devicesEl.querySelector(".dv-ic")?.innerHTML ??
          '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z"/><path d="M20.054 15.987H3.946"/></svg>'

        const text = document.createElement("div")

        text.className = "t"

        const bold = document.createElement("b")

        bold.textContent = name

        const subEl = document.createElement("span")

        subEl.className = "small"
        subEl.textContent = card
          ? "OpenBelt Desktop is running here, reconnect to this workspace"
          : "OpenBelt Desktop is running here"
        text.append(bold, subEl)

        const act = document.createElement("span")

        act.className = "dv-act"

        const btn = document.createElement("button")

        btn.type = "button"
        btn.className = "btn btn-primary"
        btn.textContent = card ? "Reconnect" : ctaLabel
        btn.addEventListener("click", () => {
          connectHere(h.device, btn, subEl).catch(() => {})
        })
        act.append(btn)
        row.append(ic, text, act)
        wrap.append(row)

        const emptyCard = devicesEl.querySelector(".dv-get")?.closest(".list")

        if (emptyCard && !card) {
          const dlHref =
            emptyCard.querySelector("a[href]")?.getAttribute("href") ?? "/_desktop/download"

          const foot = document.createElement("div")

          foot.className = "dv-foot"

          const dl = document.createElement("a")

          dl.className = "btn btn-secondary"
          dl.href = dlHref
          dl.textContent = "Download for Mac"
          foot.append(dl)
          emptyCard.replaceWith(wrap, foot)
        } else {
          devicesEl.prepend(wrap)
        }
      }

      if (!card || !card.querySelector("[data-pending]")) return null

      const pendingInstalls = [...card.querySelectorAll('[data-pending-want="1"]')].flatMap((el) =>
        el instanceof HTMLElement && el.dataset.pendingApp ? [el.dataset.pendingApp] : [],
      )

      return fetch("http://127.0.0.1:47821/sync-now", { method: "POST", signal: life }).then((r) =>
        r.ok ? pendingInstalls : null,
      )
    })
    .then((pendingInstalls) => {
      if (life.aborted || !pendingInstalls) return undefined

      refreshDevices().catch(() => {})

      if (pendingInstalls.length === 0) return undefined

      return Promise.all(
        pendingInstalls.map((app) =>
          fetch("http://127.0.0.1:47821/wait-install", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ app }),
            signal: life,
          }).catch(() => null),
        ),
      ).then(() => {
        if (!life.aborted) refreshDevices().catch(() => {})

        return undefined
      })
    })
    .catch(() => {})

  const poll = setInterval(() => {
    refreshDevices().catch(() => {})
  }, 4000)

  life.addEventListener("abort", () => clearInterval(poll), { once: true })
}
