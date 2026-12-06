{
  /**
   * @typedef {{ id: string; name: string }} BannerSource
   * @typedef {{ name: string; transport: string; url?: string; sources?: BannerSource[] }} BannerServer
   * @typedef {{ id: string; name: string; url: string; mark: string }} BannerCatalog
   * @typedef {{ name: string; url: string; provider: string | null }} BannerExisting
   * @typedef {{ existing: BannerExisting[]; catalog: BannerCatalog[] }} BannerSeed
   */

  const seedEl = document.getElementById("import-seed")
  const host = document.getElementById("agent-import-banner")

  if (seedEl && host) {
    /** @type {BannerSeed | null} */
    const seed = (() => {
      try {
        return JSON.parse(seedEl.textContent || "{}")
      } catch {
        return null
      }
    })()

    const DISMISS_KEY = "ob:import-banner:dismissed"
    const HELPER_KEY = "ob:desktop-helper"

    const helperBase = () => {
      const h = location.hostname.toLowerCase()

      if (h === "localhost" || h === "127.0.0.1" || h.endsWith(".localhost")) {
        const qp = new URLSearchParams(location.search).get("desktop_helper")

        if (qp && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(qp)) {
          try {
            sessionStorage.setItem(HELPER_KEY, qp)
          } catch {}

          return qp
        }

        try {
          const saved = sessionStorage.getItem(HELPER_KEY)

          if (saved && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(saved)) return saved
        } catch {}
      }

      return "http://127.0.0.1:47821"
    }

    /** @param {string} raw */
    const normUrl = (raw) => {
      try {
        const u = new URL(raw)

        u.hostname = u.hostname.toLowerCase()

        return u.protocol + "//" + u.host + (u.pathname.replace(/\/+$/, "") || "/") + u.search
      } catch {
        return raw.trim().replace(/\/+$/, "")
      }
    }

    /**
     * @param {BannerCatalog | null} cat
     * @param {string} name
     */
    const markEl = (cat, name) => {
      if (cat && cat.mark) {
        const w = document.createElement("span")

        w.innerHTML = cat.mark

        return w.firstElementChild ?? w
      }

      const span = document.createElement("span")
      let hash = 0

      for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % 360

      span.className = "mark tint"
      span.style.setProperty("--hue", String(hash))
      span.textContent = name.slice(0, 2).toUpperCase()

      return span
    }

    let dismissed = false

    try {
      dismissed = sessionStorage.getItem(DISMISS_KEY) === "1"
    } catch {}

    if (seed && !dismissed) {
      const existingNames = new Set((seed.existing || []).map((c) => c.name.toLowerCase()))

      const existingUrls = new Set(
        (seed.existing || []).filter((c) => c.url).map((c) => normUrl(c.url)),
      )

      const existingProviders = new Set(
        (seed.existing || []).filter((c) => c.provider).map((c) => c.provider),
      )

      /** @type {Map<string, BannerCatalog>} */
      const catalogByUrl = new Map()

      for (const p of seed.catalog || []) {
        if (p.url) catalogByUrl.set(normUrl(p.url), p)
      }

      void (async () => {
        try {
          const res = await fetch(helperBase() + "/agent-mcp-servers", {
            cache: "no-store",
            signal: life,
          })

          if (life.aborted || !res.ok) return

          const data = await res.json().catch(() => null)

          if (life.aborted || !data || !data.ok || !Array.isArray(data.servers)) return

          /** @type {Array<{ displayName: string; catalog: BannerCatalog | null; sources: BannerSource[] }>} */
          const ready = []

          for (const srv of /** @type {BannerServer[]} */ (data.servers)) {
            if (srv.transport !== "http" || !srv.url) continue

            const nUrl = normUrl(srv.url)
            const cat = catalogByUrl.get(nUrl) ?? null

            const taken =
              existingUrls.has(nUrl) ||
              (cat !== null && existingProviders.has(cat.id)) ||
              existingNames.has(srv.name.toLowerCase())

            if (taken) continue

            ready.push({
              displayName: cat ? cat.name : srv.name,
              catalog: cat,
              sources: Array.isArray(srv.sources) ? srv.sources : [],
            })
          }

          if (ready.length === 0) return

          const banner = document.createElement("div")

          banner.className = "imp-banner"
          banner.dataset.testid = "agent-import-banner"

          const left = document.createElement("div")

          left.className = "imp-banner-left"
          const stack = document.createElement("div")

          stack.className = "imp-mark-stack"

          for (const item of ready.slice(0, 3)) stack.append(markEl(item.catalog, item.displayName))

          const copy = document.createElement("div")
          const title = document.createElement("b")

          title.textContent =
            ready.length === 1
              ? "1 MCP server found in your agents"
              : ready.length + " MCP servers found in your agents"

          const sub = document.createElement("span")

          sub.className = "small"
          const names = ready.map((r) => r.displayName)

          const listStr =
            names.length <= 3
              ? names.join(", ")
              : names.slice(0, 3).join(", ") + " and " + (names.length - 3) + " more"

          /** @type {string[]} */
          const agents = []

          for (const r of ready) {
            for (const s of r.sources) {
              if (!agents.includes(s.name)) agents.push(s.name)
            }
          }

          sub.textContent = agents.length > 0 ? listStr + " across " + agents.join(", ") : listStr
          copy.append(title, sub)
          left.append(stack, copy)

          const acts = document.createElement("div")

          acts.className = "imp-banner-act"
          const go = document.createElement("a")

          go.className = "btn btn-primary imp-btn-sm"
          go.href = "/admin/connections/import"
          go.textContent = "Review & import"

          const close = document.createElement("button")

          close.type = "button"
          close.className = "btn btn-ghost btn-square imp-btn-sm"
          close.setAttribute("aria-label", "Dismiss")
          close.innerHTML =
            '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'

          close.addEventListener("click", () => {
            host.hidden = true
            host.innerHTML = ""

            try {
              sessionStorage.setItem(DISMISS_KEY, "1")
            } catch {}
          })

          acts.append(go, close)
          banner.append(left, acts)
          host.innerHTML = ""
          host.append(banner)
          host.hidden = false
        } catch {}
      })()
    }
  }
}
