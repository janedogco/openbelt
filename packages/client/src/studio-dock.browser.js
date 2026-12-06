// In-progress Studio dock (#ob-studio-dock) and archived toast (?archived=<app>).
// Deferred via queueMicrotask so MAIN_SCRIPT (which creates window.openbeltPage) has always run first.
queueMicrotask(() => {
  const life = window.openbeltPage?.signal

  if (life?.aborted) return

  /**
   * @param {EventTarget} target
   * @param {string} type
   * @param {EventListenerOrEventListenerObject} listener
   * @param {AddEventListenerOptions} [options]
   */
  const on = (target, type, listener, options) =>
    target.addEventListener(type, listener, life ? { ...options, signal: life } : options)

  const dockHost = document.getElementById("ob-studio-dock")

  if (dockHost) {
    const COLLAPSED_KEY = "ob:studio-dock:collapsed"
    const dockForm = dockHost.dataset.form || ""

    /**
     * @typedef {{
     *   app: string,
     *   title: string,
     *   color: string,
     *   state: "working" | "draft",
     *   step: string | null,
     *   startedAt: number | null,
     *   stopped?: boolean,
     *   unsaved: boolean,
     *   updatedAt: number,
     *   url: string,
     * }} DockItem
     */

    /** @type {Array<DockItem>} */
    let dockItems = []
    let collapsed = false

    /**
     * @typedef {"archive" | "discard"} RemovalAction
     * @typedef {{ kind: "countdown"; action: RemovalAction; item: DockItem; timer: ReturnType<typeof setTimeout> }
     *   | { kind: "exiting"; action: RemovalAction; item: DockItem; timer: ReturnType<typeof setTimeout> }
     * } PendingRemoval
     */
    /** @type {Map<string, PendingRemoval>} */
    const pendingRemovals = new Map()
    /** @type {Set<string>} */
    const restoredApps = new Set()

    try {
      collapsed = localStorage.getItem(COLLAPSED_KEY) === "1"
    } catch {}

    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let pollTimer
    /** @type {ReturnType<typeof setInterval> | undefined} */
    let tickTimer
    let fetching = false

    /** @type {Record<string, string>} */
    const escMap = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }
    /** @param {string} s */
    const esc = (s) => s.replace(/[&<>"]/g, (c) => escMap[c] ?? c)

    /** @param {number | null} ts */
    const relAge = (ts) => {
      if (ts === null) return ""
      const s = Math.max(0, Math.floor((Date.now() - ts) / 1000))

      if (s < 15) return "just now"

      if (s < 60) return "<1m ago"

      const m = Math.floor(s / 60)

      if (m < 60) return `${m}m ago`

      const h = Math.floor(m / 60)

      if (h < 24) return `${h}h ago`

      return `${Math.floor(h / 24)}d ago`
    }

    const archiveSvg =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>'

    const discardSvg =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>'

    /** @param {boolean} up */
    const chevSvg = (up) =>
      `<svg class="st-dock-chev${up ? " st-dock-chev-up" : ""}" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`

    /** @param {DockItem} it */
    const renderActiveSlotHtml = (it) => {
      const initial = esc((it.title || it.app).slice(0, 1).toUpperCase())
      const color = /^#[0-9a-f]{6}$/i.test(it.color) ? it.color : "#35332e"
      const isBuilding = it.state === "working"
      const age = relAge(isBuilding ? (it.startedAt ?? it.updatedAt) : it.updatedAt)

      let subHtml = ""

      if (isBuilding) {
        const label = it.unsaved ? "Building" : "Updating"

        subHtml = `<div class="st-dock-sub live"><span class="st-dock-spin"></span><span>${label}${age ? ` · ${esc(age)}` : ""}</span></div>`
      } else if (it.stopped && it.unsaved) {
        subHtml = `<div class="st-dock-sub"><span class="st-dock-dot stopped"></span><span>Stopped · ${esc(age)}</span></div>`
      } else {
        subHtml = `<div class="st-dock-sub"><span>${esc(age)}</span></div>`
      }

      const actHtml = it.unsaved
        ? `<button type="button" class="st-dock-arch" data-dock-archive="${esc(it.app)}" aria-label="Archive ${esc(it.app)}" title="Archive ${esc(it.app)}">${archiveSvg}</button>`
        : `<button type="button" class="st-dock-arch" data-dock-discard="${esc(it.app)}" aria-label="Discard ${esc(it.app)} draft" title="Discard ${esc(it.app)} draft">${discardSvg}</button>`

      const restoredCls = restoredApps.has(it.app) ? " restored" : ""

      return `<div class="st-dock-slot" data-dock-slot="${esc(it.app)}"><div class="st-dock-row${restoredCls}"><a class="st-dock-link" href="${esc(it.url)}"><span class="st-dock-tile" style="background:${color}">${initial}</span><div class="st-dock-info"><div class="st-dock-name">${esc(it.app)}</div>${subHtml}</div></a><span class="st-dock-act">${actHtml}</span></div></div>`
    }

    /**
     * @param {string} app
     * @param {RemovalAction} action
     * @param {boolean} exiting
     */
    const renderUndoSlotHtml = (app, action, exiting) => {
      const iconHtml = action === "discard" ? discardSvg : archiveSvg

      const msg =
        action === "discard" ? `<b>${esc(app)}</b> draft discarded` : `<b>${esc(app)}</b> archived`

      return `<div class="st-dock-slot${exiting ? " exiting" : ""}" data-dock-undo-slot="${esc(app)}"><div class="st-dock-undo-row" role="status">${iconHtml}<span class="st-dock-undo-txt">${msg}</span><button type="button" class="st-dock-undo-btn" data-dock-undo="${esc(app)}">Undo</button><span class="st-dock-bar" aria-hidden="true"><span></span></span></div></div>`
    }

    const buildActiveListHtml = () => {
      const active = dockItems.filter((it) => !pendingRemovals.has(it.app))
      const buildingRows = active.filter((it) => it.state === "working")
      const draftRows = active.filter((it) => it.state !== "working")

      let html = buildingRows.map(renderActiveSlotHtml).join("")

      if (draftRows.length > 0) {
        if (buildingRows.length > 0) html += `<div class="st-dock-sep" aria-hidden="true"></div>`
        html += `<div class="st-dock-sec">Drafts</div>${draftRows.map(renderActiveSlotHtml).join("")}`
      }

      return html
    }

    const syncCounts = () => {
      const active = dockItems.filter((it) => !pendingRemovals.has(it.app))
      const cnt = dockHost.querySelector(".st-dock-cnt")

      if (cnt) cnt.textContent = String(active.length)
    }

    const syncActiveListInPlace = () => {
      const listEl = dockHost.querySelector(".st-dock-list")

      if (!listEl) {
        renderDock()

        return false
      }

      listEl.innerHTML = buildActiveListHtml()
      syncCounts()

      return true
    }

    const renderDock = () => {
      if (dockItems.length === 0 && pendingRemovals.size === 0) {
        dockHost.hidden = true
        dockHost.innerHTML = ""

        return
      }

      dockHost.hidden = false

      const active = dockItems.filter((it) => !pendingRemovals.has(it.app))
      const buildingCount = active.filter((it) => it.state === "working").length
      const draftCount = active.length - buildingCount

      if (collapsed) {
        const iconHtml =
          buildingCount > 0
            ? '<span class="st-dock-spin"></span>'
            : '<span class="st-dock-dot"></span>'

        const mainText =
          active.length === 0
            ? "Updating…"
            : buildingCount > 0
              ? `${buildingCount} building`
              : `${draftCount} ${draftCount === 1 ? "draft" : "drafts"}`

        const subText =
          buildingCount > 0 && draftCount > 0
            ? `<span class="st-dock-pill-sub">· ${draftCount} ${draftCount === 1 ? "draft" : "drafts"}</span>`
            : ""

        dockHost.innerHTML = `<button type="button" class="st-dock-pill" id="st-dock-toggle" aria-expanded="false" aria-label="Show in-progress builds">${iconHtml}<span>${mainText}</span>${subText}${chevSvg(true)}</button>`

        return
      }

      const undosHtml = Array.from(pendingRemovals.entries(), ([app, entry]) =>
        renderUndoSlotHtml(app, entry.action, entry.kind === "exiting"),
      ).join("")

      dockHost.innerHTML = `<div class="st-dock" id="st-dock-card" role="region" aria-label="In progress builds"><div class="st-dock-grab" aria-hidden="true"><span></span></div><button type="button" class="st-dock-head" id="st-dock-toggle" aria-expanded="true"><span>In progress</span><span class="st-dock-cnt">${active.length}</span><span class="st-dock-sp"></span>${chevSvg(false)}</button><div class="st-dock-list">${buildActiveListHtml()}</div><div class="st-dock-undos">${undosHtml}</div></div>`
    }

    /**
     * @param {string} app
     * @param {RemovalAction} action
     * @param {boolean} keepalive
     */
    const commitRemoval = async (app, action, keepalive) => {
      try {
        const endpoint = action === "discard" ? "discard" : "archive"

        const res = await fetch(`/_studio/${encodeURIComponent(app)}/${endpoint}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ form: dockForm }),
          keepalive,
        })

        if (!res.ok && !keepalive) {
          void refreshDock()

          return
        }

        const currentPath = `/a/${encodeURIComponent(app)}`

        if (
          !keepalive &&
          (location.pathname === currentPath || location.pathname.startsWith(`${currentPath}/`))
        ) {
          location.href =
            action === "discard"
              ? `${currentPath}?_ob_discarded=${encodeURIComponent(app)}`
              : `/?archived=${encodeURIComponent(app)}`
        }
      } catch {
        if (!keepalive) void refreshDock()
      }
    }

    /**
     * @param {string} app
     * @param {RemovalAction} action
     */
    const startRemoval = (app, action) => {
      const it = dockItems.find((x) => x.app === app)

      if (!it || pendingRemovals.has(app)) return

      if (action === "archive" && !it.unsaved) return

      if (action === "discard" && it.unsaved) return

      const timer = setTimeout(() => {
        const entry = pendingRemovals.get(app)

        if (!entry || entry.kind !== "countdown") return

        const undoEl = dockHost.querySelector(`[data-dock-undo-slot="${CSS.escape(app)}"]`)

        if (undoEl) undoEl.classList.add("exiting")
        void commitRemoval(app, entry.action, false)

        const exitTimer = setTimeout(() => {
          pendingRemovals.delete(app)
          dockItems = dockItems.filter((x) => x.app !== app)
          const el = dockHost.querySelector(`[data-dock-undo-slot="${CSS.escape(app)}"]`)

          if (dockItems.length === 0 && pendingRemovals.size === 0) {
            renderDock()
          } else if (collapsed) {
            renderDock()
          } else {
            el?.remove()
            syncCounts()
          }

          syncTimers()
        }, 230)

        pendingRemovals.set(app, {
          kind: "exiting",
          action: entry.action,
          item: entry.item,
          timer: exitTimer,
        })
      }, 4000)

      pendingRemovals.set(app, { kind: "countdown", action, item: it, timer })
      restoredApps.delete(app)

      if (syncActiveListInPlace()) {
        const undosEl = dockHost.querySelector(".st-dock-undos")

        if (undosEl) undosEl.insertAdjacentHTML("beforeend", renderUndoSlotHtml(app, action, false))
      }
    }

    /** @param {string} app */
    const undoRemoval = (app) => {
      const entry = pendingRemovals.get(app)

      if (!entry || entry.kind !== "countdown") return
      clearTimeout(entry.timer)
      pendingRemovals.delete(app)
      restoredApps.add(app)
      dockHost.querySelector(`[data-dock-undo-slot="${CSS.escape(app)}"]`)?.remove()
      syncActiveListInPlace()
      setTimeout(() => restoredApps.delete(app), 450)
    }

    const flushPendingRemovals = () => {
      for (const [app, entry] of pendingRemovals) {
        if (entry.kind !== "countdown") continue
        clearTimeout(entry.timer)
        pendingRemovals.delete(app)
        void commitRemoval(app, entry.action, true)
      }
    }

    const syncTimers = () => {
      const hasItems = dockItems.length > 0

      const hasBuilding = dockItems.some(
        (it) => it.state === "working" && !pendingRemovals.has(it.app),
      )

      if (hasItems) {
        if (!tickTimer) {
          tickTimer = setInterval(() => {
            if (!collapsed) syncActiveListInPlace()
          }, 15000)
        }
      } else if (tickTimer) {
        clearInterval(tickTimer)
        tickTimer = undefined
      }

      if (hasBuilding) {
        clearTimeout(pollTimer)
        pollTimer = setTimeout(() => void refreshDock(), 2500)
      } else {
        clearTimeout(pollTimer)
        pollTimer = undefined
      }
    }

    const refreshDock = async () => {
      if (fetching || document.hidden || life?.aborted) return
      fetching = true

      try {
        const res = await fetch("/_studio/sessions", { headers: { accept: "application/json" } })

        if (!res.ok) return
        const data = /** @type {{ items?: Array<DockItem> }} */ (await res.json())

        if (!Array.isArray(data.items) || life?.aborted) return

        const fresh = data.items

        for (const [app, entry] of pendingRemovals) {
          if (!fresh.some((x) => x.app === app)) fresh.push(entry.item)
        }

        dockItems = fresh

        if (pendingRemovals.size === 0 || collapsed) renderDock()
        else syncActiveListInPlace()
        syncTimers()
      } catch {
        // ignore transient network error
      } finally {
        fetching = false
      }
    }

    on(dockHost, "click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const arch = target.closest("[data-dock-archive]")

      if (arch) {
        e.preventDefault()
        e.stopPropagation()
        const app = arch.getAttribute("data-dock-archive")

        if (app) startRemoval(app, "archive")

        return
      }

      const disc = target.closest("[data-dock-discard]")

      if (disc) {
        e.preventDefault()
        e.stopPropagation()
        const app = disc.getAttribute("data-dock-discard")

        if (app) startRemoval(app, "discard")

        return
      }

      const undo = target.closest("[data-dock-undo]")

      if (undo) {
        e.preventDefault()
        e.stopPropagation()
        const app = undo.getAttribute("data-dock-undo")

        if (app) undoRemoval(app)

        return
      }

      if (target.closest("#st-dock-toggle")) {
        collapsed = !collapsed

        try {
          localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0")
        } catch {}

        renderDock()
      }
    })

    on(window, "openbelt:studio-started", (ev) => {
      const detail =
        /** @type {CustomEvent<{ items?: Array<{ app?: string, color?: string, url?: string, startedAt?: number }>, app?: string, color?: string, url?: string, startedAt?: number }>} */ (
          ev
        ).detail

      if (!detail) return

      const rawList =
        Array.isArray(detail.items) && detail.items.length > 0 ? detail.items : [detail]

      const added = rawList
        .filter((item) => item && typeof item.app === "string" && item.app !== "")
        .map((item) => {
          const app = /** @type {string} */ (item.app)
          const now = typeof item.startedAt === "number" ? item.startedAt : Date.now()

          pendingRemovals.delete(app)

          return {
            app,
            title: app,
            color: item.color || "#35332e",
            state: /** @type {const} */ ("working"),
            step: null,
            startedAt: now,
            stopped: false,
            unsaved: true,
            updatedAt: now,
            url: item.url || `/d/${encodeURIComponent(app)}`,
          }
        })

      if (added.length === 0) return

      const addedNames = new Set(added.map((x) => x.app))

      dockItems = [...added, ...dockItems.filter((x) => !addedNames.has(x.app))]

      if (collapsed) {
        collapsed = false

        try {
          localStorage.setItem(COLLAPSED_KEY, "0")
        } catch {}
      }

      renderDock()
      syncTimers()
      void refreshDock()
    })

    on(window, "openbelt:studio-refresh", () => void refreshDock())
    on(window, "pagehide", flushPendingRemovals)
    on(document, "visibilitychange", () => {
      if (!document.hidden) void refreshDock()
    })
    on(window, "pageshow", () => void refreshDock())
    life?.addEventListener("abort", () => {
      clearTimeout(pollTimer)
      clearInterval(tickTimer)
      flushPendingRemovals()
    })
    void refreshDock()
  }

  const statusParams = new URLSearchParams(location.search)
  const archivedName = statusParams.get("archived")
  const discardedName = statusParams.get("_ob_discarded")

  if (archivedName || discardedName) {
    statusParams.delete("archived")
    statusParams.delete("_ob_discarded")
    const qs = statusParams.toString()

    history.replaceState(
      history.state,
      "",
      location.pathname + (qs ? `?${qs}` : "") + location.hash,
    )

    const toast = document.createElement("div")

    toast.className = "toast toast-status"
    toast.id = archivedName ? "st-archived-toast" : "st-discarded-toast"
    toast.setAttribute("role", "status")
    toast.innerHTML = archivedName
      ? '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg><p class="toast-title"></p>'
      : '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg><p class="toast-title"></p>'
    const titleEl = toast.querySelector(".toast-title")

    if (titleEl) titleEl.textContent = archivedName ? `${archivedName} archived` : "Draft discarded"
    document.body.appendChild(toast)
    setTimeout(() => toast.remove(), 4000)
  }
})
