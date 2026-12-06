{
  /**
   * @typedef {{ id: string; name: string; project?: string }} AgentSource
   * @typedef {{
   *   name: string
   *   transport: "http" | "stdio" | "sse"
   *   url?: string
   *   command?: string
   *   secretsStripped?: string[]
   *   sources?: AgentSource[]
   * }} DiscoveredServer
   * @typedef {{ id: string; name: string; url: string; signIn: "oauth" | "token" | "none"; mark: string }} CatalogEntry
   * @typedef {{ name: string; url: string; provider: string | null }} ExistingConnection
   * @typedef {{ formToken: string; existing: ExistingConnection[]; catalog: CatalogEntry[] }} ImportSeed
   * @typedef {{
   *   slug: string
   *   url: string
   *   sources: AgentSource[]
   *   catalog: CatalogEntry | null
   *   displayName: string
   *   needsKey: boolean
   * }} ReadyServer
   * @typedef {{ displayName: string; reason: "added" | "local" | "sse" }} SkippedServer
   * @typedef {{
   *   ok: boolean
   *   inputName: string
   *   name?: string
   *   signInKind?: "oauth" | "token" | "none"
   *   needsApp?: boolean
   *   connectUrl?: string
   *   detailUrl?: string
   *   error?: string
   * }} ImportResult
   */

  const seedEl = document.getElementById("import-seed")
  const pageHost = document.getElementById("agent-import-page")

  if (seedEl && pageHost) {
    /** @type {ImportSeed | null} */
    const seed = (() => {
      try {
        return JSON.parse(seedEl.textContent || "{}")
      } catch {
        return null
      }
    })()

    if (seed) {
      const HELPER_KEY = "ob:desktop-helper"
      const DONE_HREF = "/connections?tab=workspace"

      /**
       * @param {string} tag
       * @param {string} [cls]
       * @param {string} [text]
       */
      const el = (tag, cls, text) => {
        const node = document.createElement(tag)

        if (cls) node.className = cls

        if (text !== undefined) node.textContent = text

        return node
      }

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

      /** @param {string} raw */
      const slugify = (raw) => {
        const clean = raw
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 30)

        return /^[a-z]/.test(clean) ? clean : "mcp-" + (clean || "server").slice(0, 26)
      }

      const existingNames = new Set((seed.existing || []).map((c) => c.name.toLowerCase()))

      const existingUrls = new Set(
        (seed.existing || []).filter((c) => c.url).map((c) => normUrl(c.url)),
      )

      const existingProviders = new Set(
        (seed.existing || []).filter((c) => c.provider).map((c) => c.provider),
      )

      /** @type {Map<string, CatalogEntry>} */
      const catalogByUrl = new Map()

      for (const p of seed.catalog || []) {
        if (p.url) catalogByUrl.set(normUrl(p.url), p)
      }

      /** @param {string} svg */
      const svgEl = (svg) => {
        const w = el("span")

        w.innerHTML = svg

        return w.firstElementChild ?? w
      }

      /**
       * @param {CatalogEntry | null} catalog
       * @param {string} name
       */
      const makeMark = (catalog, name) => {
        if (catalog && catalog.mark) return svgEl(catalog.mark)

        let hash = 0

        for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % 360

        const initials = name
          .split(/[^a-zA-Z0-9]+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((s) => (s[0] ?? "").toUpperCase())
          .join("")

        const span = el("span", "mark tint", initials || name.slice(0, 2).toUpperCase())

        span.style.setProperty("--hue", String(hash))

        return span
      }

      /** @param {string[]} names */
      const listWords = (names) =>
        names.length <= 1
          ? (names[0] ?? "")
          : names.slice(0, -1).join(", ") + " and " + names[names.length - 1]

      /** @param {SkippedServer[]} skipped */
      const skippedLine = (skipped) => {
        /** @param {"added" | "local" | "sse"} reason */
        const names = (reason) =>
          skipped.filter((s) => s.reason === reason).map((s) => s.displayName)

        const added = names("added")
        const local = names("local")
        const sse = names("sse")
        /** @type {string[]} */
        const parts = []

        if (added.length > 0)
          parts.push(listWords(added) + (added.length === 1 ? " is" : " are") + " already added")

        if (local.length > 0)
          parts.push(
            listWords(local) + (local.length === 1 ? " runs" : " run") + " only on your Mac",
          )

        if (sse.length > 0)
          parts.push(listWords(sse) + (sse.length === 1 ? " uses" : " use") + " an old transport")

        return "Skipped " + skipped.length + ": " + parts.join(", ") + "."
      }

      /**
       * @param {DiscoveredServer[]} rawServers
       * @returns {{ ready: ReadyServer[]; skipped: SkippedServer[] }}
       */
      const classify = (rawServers) => {
        /** @type {ReadyServer[]} */
        const ready = []
        /** @type {SkippedServer[]} */
        const skipped = []
        const takenNames = new Set(existingNames)

        for (const srv of rawServers || []) {
          if (srv.transport !== "http" || !srv.url) {
            skipped.push({
              displayName: srv.name,
              reason: srv.transport === "sse" ? "sse" : "local",
            })

            continue
          }

          const nUrl = normUrl(srv.url)
          const cat = catalogByUrl.get(nUrl) ?? null

          const already =
            existingUrls.has(nUrl) ||
            (cat !== null && existingProviders.has(cat.id)) ||
            existingNames.has(srv.name.toLowerCase())

          if (already) {
            skipped.push({ displayName: cat ? cat.name : srv.name, reason: "added" })

            continue
          }

          let slug = cat ? cat.id : slugify(srv.name)

          if (takenNames.has(slug)) {
            let n = 2

            while (takenNames.has(slug + "-" + n)) n++
            slug = (slug + "-" + n).slice(0, 30)
          }

          takenNames.add(slug)

          const stripped = Array.isArray(srv.secretsStripped) ? srv.secretsStripped : []

          ready.push({
            slug,
            url: srv.url,
            sources: Array.isArray(srv.sources) ? srv.sources : [],
            catalog: cat,
            displayName: cat ? cat.name : srv.name,
            needsKey: cat ? cat.signIn === "token" : stripped.length > 0,
          })
        }

        return { ready, skipped }
      }

      /** @returns {Promise<{ online: boolean; servers: DiscoveredServer[] }>} */
      const fetchDiscovered = async () => {
        try {
          const res = await fetch(helperBase() + "/agent-mcp-servers", {
            cache: "no-store",
            signal: life,
          })

          if (!res.ok) return { online: false, servers: [] }

          const data = await res.json().catch(() => null)

          if (!data || !data.ok || !Array.isArray(data.servers))
            return { online: false, servers: [] }

          return { online: true, servers: data.servers }
        } catch {
          return { online: false, servers: [] }
        }
      }

      /**
       * @param {ReadyServer} item
       * @returns {Promise<ImportResult>}
       */
      const importOne = async (item) => {
        const res = await fetch("/admin/connections/import", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            form: seed.formToken,
            credential: "person",
            everyone: "all",
            servers: [{ name: item.slug, url: item.url }],
          }),
        })

        const data = await res.json().catch(() => null)
        const result = data && Array.isArray(data.results) ? data.results[0] : null

        if (!res.ok || !data || !data.ok || !result)
          throw new Error(data?.error || "Could not add " + item.displayName + ".")

        if (!result.ok) throw new Error(result.error || "Could not add " + item.displayName + ".")

        return result
      }

      const setupPane = pageHost.querySelector("[data-imp-setup]")
      const listPane = pageHost.querySelector("[data-imp-list]")

      /** @type {Map<string, () => void>} name -> mark the row connected */
      const waitingOAuth = new Map()
      /** @type {ReturnType<typeof setInterval> | null} */
      let statusTimer = null

      const checkOAuth = async () => {
        if (life.aborted || waitingOAuth.size === 0) return

        try {
          const res = await fetch(
            "/admin/connections/import/status?names=" +
              encodeURIComponent([...waitingOAuth.keys()].join(",")),
            { cache: "no-store", signal: life },
          )

          const data = res.ok ? await res.json().catch(() => null) : null

          if (life.aborted || !data || !data.ok || !data.connected) return

          for (const [name, done] of waitingOAuth) {
            if (data.connected[name]) {
              waitingOAuth.delete(name)
              done()
            }
          }
        } catch {}

        if (waitingOAuth.size === 0 && statusTimer !== null) {
          clearInterval(statusTimer)
          statusTimer = null
        }
      }

      /**
       * @param {string} name
       * @param {() => void} done
       */
      const watchOAuth = (name, done) => {
        waitingOAuth.set(name, done)

        if (statusTimer === null) {
          statusTimer = setInterval(() => {
            if (!document.hidden) void checkOAuth()
          }, 2500)
        }
      }

      on(window, "focus", () => void checkOAuth())
      life.addEventListener(
        "abort",
        () => {
          if (statusTimer !== null) clearInterval(statusTimer)
          statusTimer = null
        },
        { once: true },
      )

      /** @type {HTMLAnchorElement | null} */
      let doneBtn = null

      const markAnyConnected = () => {
        if (doneBtn) doneBtn.className = "btn btn-primary"
      }

      /** @param {ReadyServer} item */
      const makeRow = (item) => {
        const wrap = el("div", "imp-item")
        const row = el("div", "imp-row")
        const txt = el("span", "imp-txt")
        const agents = [...new Set(item.sources.map((s) => s.name))].join(", ")
        const about = [agents, item.needsKey ? "API key" : ""].filter(Boolean).join(" · ")

        txt.append(el("b", "", item.displayName))

        if (about) txt.append(el("small", "", about))

        const acts = el("span", "imp-act")
        const err = el("p", "small imp-err")

        err.hidden = true

        /** @type {string | null} the connection's name once imported */
        let imported = null

        const connected = () => {
          acts.replaceChildren(el("span", "state is-success", "Connected"))
          keyForm.hidden = true
          err.hidden = true
          markAnyConnected()
        }

        /** @param {unknown} e */
        const fail = (e) => {
          err.textContent = e instanceof Error ? e.message : "Something went wrong."
          err.hidden = false
        }

        const keyForm = /** @type {HTMLFormElement} */ (el("form", "imp-key"))
        const keyInput = /** @type {HTMLInputElement} */ (el("input", "input"))

        keyInput.type = "password"
        keyInput.autocomplete = "off"
        keyInput.placeholder = "API key"
        keyInput.setAttribute("aria-label", item.displayName + " API key")

        const saveBtn = /** @type {HTMLButtonElement} */ (el("button", "btn btn-primary", "Save"))

        saveBtn.type = "submit"
        keyForm.append(keyInput, saveBtn)
        keyForm.hidden = true

        /** @param {string} name */
        const askKey = (name) => {
          imported = name
          acts.replaceChildren()
          keyForm.hidden = false
          keyInput.focus()
        }

        keyForm.addEventListener("submit", (ev) => {
          ev.preventDefault()

          const token = keyInput.value.trim()

          if (!token) {
            keyInput.focus()

            return
          }

          saveBtn.disabled = true
          saveBtn.textContent = "Saving…"
          err.hidden = true

          void (async () => {
            try {
              const name = imported ?? (await importOne(item)).name ?? item.slug

              imported = name

              const res = await fetch("/admin/connections/import/token", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  form: seed.formToken,
                  connection: name,
                  whose: "me",
                  token,
                }),
              })

              const data = await res.json().catch(() => null)

              if (!res.ok || !data || !data.ok)
                throw new Error(data?.error || "Could not save the key.")

              connected()
            } catch (e) {
              saveBtn.disabled = false
              saveBtn.textContent = "Save"
              fail(e)
            }
          })()
        })

        const btn = /** @type {HTMLButtonElement} */ (
          el("button", "btn btn-secondary", item.needsKey ? "Add key" : "Connect")
        )

        btn.type = "button"

        btn.addEventListener("click", () => {
          if (item.needsKey) {
            btn.remove()
            keyForm.hidden = false
            keyInput.focus()

            return
          }

          // Open the sign-in tab inside the click, before any await, so no popup blocker stops it.
          const tab = window.open("about:blank", "_blank")

          btn.disabled = true
          btn.textContent = "Connecting…"
          err.hidden = true

          void (async () => {
            try {
              const result = await importOne(item)
              const name = result.name ?? item.slug

              imported = name

              if (result.signInKind === "none") {
                tab?.close()
                connected()
              } else if (result.signInKind === "token") {
                tab?.close()
                askKey(name)
              } else if (result.needsApp && result.detailUrl) {
                tab?.close()

                const setup = /** @type {HTMLAnchorElement} */ (
                  el("a", "btn btn-secondary", "Finish setup")
                )

                setup.href = result.detailUrl
                acts.replaceChildren(setup)
              } else if (result.connectUrl) {
                if (tab) tab.location.href = result.connectUrl

                const again = /** @type {HTMLAnchorElement} */ (
                  el("a", "btn btn-secondary", "Sign in")
                )

                again.href = result.connectUrl
                again.target = "_blank"
                again.rel = "noopener"
                acts.replaceChildren(again)
                watchOAuth(name, connected)
              } else {
                tab?.close()
                connected()
              }
            } catch (e) {
              tab?.close()
              btn.disabled = false
              btn.textContent = "Connect"
              fail(e)
            }
          })()
        })

        acts.append(btn)
        row.append(makeMark(item.catalog, item.displayName), txt, acts)
        wrap.append(row, keyForm, err)

        return wrap
      }

      /** @param {DiscoveredServer[]} servers */
      const renderList = (servers) => {
        if (!(listPane instanceof HTMLElement)) return

        const { ready, skipped } = classify(servers)

        listPane.replaceChildren()

        if (ready.length === 0) {
          const empty = el("div", "empty boxed")

          const add = /** @type {HTMLAnchorElement} */ (
            el("a", "btn btn-primary", "Add a connection")
          )

          add.href = "/admin/connections/add"
          empty.append(el("b", "", "No new MCP servers found"))

          if (skipped.length > 0) empty.append(el("p", "", skippedLine(skipped)))

          empty.append(add)
          listPane.append(empty)
        } else {
          const list = el("div", "list")

          for (const item of ready) list.append(makeRow(item))

          listPane.append(list)

          if (skipped.length > 0) listPane.append(el("p", "small imp-note", skippedLine(skipped)))

          const foot = el("div", "imp-foot")

          doneBtn = /** @type {HTMLAnchorElement} */ (el("a", "btn btn-secondary", "Done"))
          doneBtn.href = DONE_HREF
          foot.append(doneBtn)
          listPane.append(foot)
        }

        if (setupPane instanceof HTMLElement) setupPane.hidden = true

        listPane.hidden = false
      }

      /** @type {ReturnType<typeof setInterval> | null} */
      let pollTimer = null

      life.addEventListener(
        "abort",
        () => {
          if (pollTimer !== null) clearInterval(pollTimer)
          pollTimer = null
        },
        { once: true },
      )

      const probe = async () => {
        if (life.aborted) return

        const { online, servers } = await fetchDiscovered()

        if (life.aborted) return

        if (online) {
          if (pollTimer !== null) clearInterval(pollTimer)

          pollTimer = null
          renderList(servers)
        } else if (pollTimer === null) {
          pollTimer = setInterval(() => {
            if (!document.hidden) void probe()
          }, 3000)
        }
      }

      void probe()
    }
  }
}
