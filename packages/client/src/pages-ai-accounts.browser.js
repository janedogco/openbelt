{
  const initAccounts = () => {
    const container = document.querySelector(".providers")

    if (!(container instanceof HTMLElement)) return
    const root = container
    const output = root.querySelector("[data-accounts]")
    const template = root.querySelector("template")

    if (!(output instanceof HTMLElement) || !template) return
    const host = output

    /** @typedef {{id:string,name:string,provider:string,primary:boolean,model:string,usage:string|null,scheduled:boolean,reconnect:boolean}} Account */
    /** @typedef {{account:string,model:string}} Pick */
    /** @typedef {Pick & {id:string,name:string,provider:string}} Job */
    /** @typedef {{accounts:Account[],automations:Job[],models:Record<string,{name:string,id:string}[]>}} Data */
    /** @typedef {string|Node} Part */
    /** @param {string} tag @param {string} cls @param {...Part} parts */
    function el(tag, cls, ...parts) {
      const node = document.createElement(tag)
      node.className = cls
      node.append(...parts)

      return node
    }

    /** @param {string} name */
    const icon = (name) =>
      template.content
        .querySelector('[data-symbol="' + CSS.escape(name) + '"]')
        ?.firstElementChild?.cloneNode(true) || ""

    /** @param {string} cls @param {()=>void} act @param {...Part} parts */
    function button(cls, act, ...parts) {
      const b = document.createElement("button")
      b.className = cls
      b.type = "button"
      b.addEventListener("click", act)
      b.append(...parts)

      return b
    }

    /** @param {string} href @param {string} cls @param {...Part} parts */
    function link(href, cls, ...parts) {
      const a = document.createElement("a")
      a.href = href
      a.className = cls
      a.append(...parts)

      return a
    }

    /** @param {string} name @param {string} [sub] */
    const copy = (name, sub) =>
      el("span", "pa-copy", el("b", "", name), sub ? el("small", "", sub) : "")

    /** @param {...Part} parts */
    const list = (...parts) => el("div", "pa-list", ...parts)
    /** @param {...Part} parts */
    const row = (...parts) => el("div", "pa-line", ...parts)
    /** @param {string} title @param {Part} [action] */
    const head = (title, action = "") => el("div", "pa-head", el("h2", "", title), action)
    const base = "/connections?tab=ai"
    const endpoint = "/_ai/connect/accounts"
    const job = root.dataset.job

    if (job === "studio-draft") host.replaceChildren()

    /** @param {Account} [a] */
    const connect = (a) =>
      "/_ai/connect?change=1&return=" +
      encodeURIComponent(base + "&account=" + (a?.id || "new")) +
      (a ? "&provider=" + a.provider : "")

    const add = () => link(connect(), "btn btn-primary", icon("plus"), "Add provider")
    const modal = document.createElement("dialog")
    root.append(modal)
    /** @type {undefined | (()=>void)} */
    let previous
    modal.addEventListener("cancel", (e) => {
      if (previous) {
        e.preventDefault()
        previous()
      }
    })
    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        const r = modal.getBoundingClientRect()

        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          modal.close()
      }
    })
    /** @type {Data} */
    let data
    /** @param {string} id */
    const find = (id) => data.accounts.find((a) => a.id === id)

    /** @param {Pick} p */
    const title = (p) =>
      data.models[find(p.account)?.provider || ""]?.find((m) => m.id === p.model)?.name || p.model

    /** @param {unknown} e */
    function error(e) {
      const node = modal.open ? modal : host
      node.querySelector(".pa-alert")?.remove()
      const alert = el("div", "pa-alert", e instanceof Error ? e.message : "Reload and try again.")
      alert.role = "alert"
      node.prepend(alert)
    }

    let saving = false

    /** @param {object} [change] @param {object} [undo] */
    async function load(change, undo) {
      if (saving) return
      saving = true

      try {
        if (change) {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-openbelt-form": root.dataset.token || "",
            },
            body: JSON.stringify(change),
          })

          if (!response.ok)
            throw new Error((await response.json()).error || "Could not save changes.")
          modal.close()
        }

        const res = await fetch(endpoint, { signal: life })

        if (!res.ok) throw new Error("Could not load providers. Reload and try again.")
        data = await res.json()

        if (life.aborted) return
        draw()
        root.querySelector(".pa-saved")?.remove()

        if (change) {
          const status = el(
            "div",
            "toast toast-status pa-saved",
            el("span", "toast-title", undo ? "Saved" : "Changes saved"),
          )

          status.role = "status"

          if (undo) status.append(button("btn btn-ghost", () => void load(undo), "Undo"))
          root.append(status)
          setTimeout(() => status.remove(), 4500)
        }
      } catch (e) {
        if (!life.aborted) error(e)
      } finally {
        saving = false
      }
    }

    const favorites = new Set(
      (localStorage.getItem("ai-favorites") || "").split("\n").filter(Boolean),
    )

    /** @param {Account[]} accounts @param {Pick|undefined} selected @param {(p:Pick)=>void} choose @param {HTMLElement} [anchor] @param {string} [heading] @param {()=>void} [back] @param {boolean} [providerOnly] */
    function picker(accounts, selected, choose, anchor, heading, back, providerOnly = false) {
      modal.className = "pa-dialog" + (anchor ? " pa-pick" : "")
      modal.setAttribute("aria-label", heading || "Choose model")
      modal.style.cssText = ""
      modal.replaceChildren()

      if (back) modal.append(button("pa-flat pa-label pa-back", back, icon("chevronLeft"), "Back"))

      if (heading) modal.append(el("h2", "", heading))
      const search = document.createElement("input")
      search.type = "search"

      const items = accounts.flatMap((a) =>
        (providerOnly ? [{ id: a.model, name: a.name }] : data.models[a.provider] || []).map(
          (m) => ({
            a,
            id: m.id,
            name: m.name,
            key: a.id + "/" + m.id,
          }),
        ),
      )

      search.placeholder = "Search " + items.length + " models"
      search.setAttribute("aria-label", "Search models")
      const opts = el("div", "pa-options")
      let all = !anchor

      function paint() {
        opts.replaceChildren()
        const q = search.value.trim().toLowerCase()

        const found = items.filter(
          (m) => !q || [m.id, m.name, m.a.name].some((x) => x.toLowerCase().includes(q)),
        )

        const rank = (/** @type {typeof items[number]} */ m) =>
          selected?.account === m.a.id && selected.model === m.id
            ? 0
            : favorites.has(m.key)
              ? 1
              : m.a.model === m.id
                ? 2
                : 3

        found.sort((a, b) => rank(a) - rank(b))

        for (const m of all || q ? found : found.slice(0, 5)) {
          const p = { account: m.a.id, model: m.id }

          const option = button(
            "pa-flat pa-label",
            () => choose(p),
            icon(m.a.provider),
            copy(
              m.name,
              providerOnly
                ? title(p)
                : accounts.length > 1
                  ? m.a.name
                  : m.name === m.id
                    ? ""
                    : m.id,
            ),
            selected?.account === m.a.id && (providerOnly || selected.model === m.id)
              ? icon("check")
              : "",
          )

          const item = el("div", "pa-option", option)

          if (!providerOnly) {
            const star = button(
              "pa-flat pa-star",
              () => {
                if (favorites.has(m.key)) favorites.delete(m.key)
                else favorites.add(m.key)
                localStorage.setItem("ai-favorites", [...favorites].join("\n"))
                paint()
              },
              icon("star"),
            )

            star.setAttribute("aria-pressed", String(favorites.has(m.key)))
            star.setAttribute("aria-label", "Favorite " + m.name)
            item.append(star)
          }

          opts.append(item)
        }

        if (!found.length) opts.append(el("p", "pa-warning", "No matches"))

        if (!all && !q && items.length > 5)
          opts.append(
            button(
              "pa-flat pa-browse",
              () => {
                all = true
                paint()
                search.focus()
              },
              "Browse all " + items.length + " models",
              icon("chevronRight"),
            ),
          )
        opts.scrollTop = 0
      }

      if (!providerOnly) modal.append(el("label", "pa-search", icon("search"), search))
      modal.append(opts)
      search.addEventListener("input", paint)
      paint()
      previous = back

      if (!modal.open) modal.showModal()

      if (anchor && innerWidth > 620) {
        const r = anchor.getBoundingClientRect()
        modal.style.left = Math.max(10, r.right - modal.offsetWidth) + "px"
        modal.style.top =
          Math.max(10, Math.min(r.bottom + 6, innerHeight - modal.offsetHeight - 12)) + "px"
      }

      if (!providerOnly) search.focus()
    }

    /** @param {Account} a */
    function model(a) {
      const pick = { account: a.id, model: a.model }

      const trigger = button(
        "pa-flat pa-drop",
        () =>
          picker(
            [a],
            pick,
            (p) => void load({ action: "model", ...p }, { action: "model", ...pick }),
            trigger,
          ),
        el("span", "", title(pick)),
        icon("chevronDown"),
      )

      trigger.disabled = a.reconnect
      trigger.setAttribute("aria-label", "Default model for " + a.name + ": " + title(pick))

      return trigger
    }

    /** @param {Account} a @param {Job[]} jobs */
    function disconnect(a, jobs) {
      const others = data.accounts.filter((x) => x !== a && !x.reconnect)
      const eligible = others.filter((x) => x.scheduled)
      const needsDefault = a.primary && data.accounts.length > 1
      const blocked = (needsDefault && !others.length) || (jobs.length && !eligible.length)
      /** @type {Pick|undefined} */
      let replacement
      /** @type {Map<string,Pick>} */
      const changes = new Map()

      function render() {
        modal.style.cssText = ""
        modal.className = "pa-dialog"
        previous = undefined
        modal.setAttribute("aria-label", "Disconnect " + a.name)
        modal.replaceChildren(
          el("h2", "", "Disconnect " + a.name + "?"),
          el(
            "p",
            "pa-note",
            blocked
              ? "Connect another provider first."
              : needsDefault || jobs.length
                ? "Choose what takes over before you disconnect."
                : "This removes the connection from your account.",
          ),
        )

        /** @param {string} name @param {Pick|undefined} pick @param {()=>void} open @param {boolean} [provider] */
        const choose = (name, pick, open, provider = false) =>
          button(
            "pa-flat pa-line",
            open,
            name,
            el(
              "span",
              "pa-side",
              pick
                ? provider
                  ? find(pick.account)?.name || ""
                  : copy(title(pick), find(pick.account)?.name)
                : provider
                  ? "Choose provider"
                  : "Choose model",
              icon("chevronDown"),
            ),
          )

        if (!blocked && needsDefault)
          modal.append(
            el("h3", "", icon("bot"), "Default provider"),
            list(
              choose(
                "Studio and apps",
                replacement,
                () =>
                  picker(
                    others,
                    replacement,
                    (p) => {
                      replacement = p
                      render()
                    },
                    undefined,
                    "Default provider",
                    render,
                    true,
                  ),
                true,
              ),
            ),
          )

        if (!blocked && jobs.length)
          modal.append(
            el("h3", "", icon("workflow"), "Automations"),
            list(
              ...jobs.map((j) =>
                choose(j.name, changes.get(j.id), () =>
                  picker(
                    eligible,
                    changes.get(j.id),
                    (p) => {
                      changes.set(j.id, p)
                      render()
                    },
                    undefined,
                    j.name,
                    render,
                  ),
                ),
              ),
            ),
          )

        const confirm = button(
          "btn btn-delete",
          () =>
            void load({
              action: "disconnect",
              account: a.id,
              replacement: replacement?.account,
              changes: [...changes].map(([id, p]) => ({ id, ...p })),
            }),
          "Disconnect",
        )

        confirm.disabled = (needsDefault && !replacement) || changes.size !== jobs.length
        const cancel = button("btn btn-secondary", () => modal.close(), "Cancel")
        modal.append(el("div", "pa-actions", cancel, blocked ? add() : confirm))

        if (!modal.open) modal.showModal()
        cancel.focus()
      }

      render()
    }

    /** @param {Account} a */
    const badge = (a) => (a.primary ? el("em", "", "Default") : "")

    /** @param {Account} a */
    function details(a) {
      const jobs = data.automations.filter((j) => j.account === a.id)
      const menu = el("div", "menu overlay")
      menu.hidden = true

      const more = button(
        "btn btn-secondary",
        () => {
          menu.hidden = !menu.hidden
          more.setAttribute("aria-expanded", String(!menu.hidden))
        },
        icon("moreHorizontal"),
      )

      more.setAttribute("aria-label", "Account actions")

      if (!a.reconnect) {
        const oauth = a.provider === "openrouter" || a.provider === "chatgpt"

        menu.append(
          link(
            connect(a),
            "menu-item",
            icon(oauth ? "refreshCw" : "key"),
            oauth ? "Sign in again" : "Update API key",
          ),
        )
      }

      if (a.usage) {
        const usage = link(a.usage, "menu-item", icon("chartLine"), "View usage")
        usage.target = "_blank"
        usage.rel = "noopener"
        menu.append(usage)
      }

      menu.append(
        button(
          "menu-item",
          () => {
            more.click()
            disconnect(a, jobs)
          },
          icon("trash"),
          "Disconnect…",
        ),
      )
      host.replaceChildren(
        el(
          "nav",
          "pa-crumb",
          link("/connections", "", "Connections"),
          icon("chevronRight"),
          link(base, "", "AI"),
          icon("chevronRight"),
          el("span", "", a.name),
        ),
        el(
          "div",
          "pa-label pa-title",
          icon(a.provider),
          el("h1", "", a.name),
          badge(a),
          el("div", "pa-side", more, menu),
        ),
      )

      if (a.reconnect) host.append(el("p", "pa-warning", "Reconnect to use this account again."))
      host.append(
        head("Account"),
        list(
          row(
            copy("Connection", a.reconnect ? "Access expired" : "Personal"),
            a.reconnect
              ? link(connect(a), "btn btn-primary", "Reconnect")
              : el("span", "state is-success", "Connected"),
          ),
          row(copy("Default model"), model(a)),
          row(
            copy(
              "Studio and apps",
              a.primary
                ? "Default provider"
                : "Uses " + data.accounts.find((x) => x.primary)?.name + " by default",
            ),
            a.primary
              ? icon("check")
              : a.reconnect
                ? ""
                : button(
                    "btn btn-secondary",
                    () =>
                      void load(
                        { action: "default", account: a.id },
                        { action: "default", account: data.accounts.find((x) => x.primary)?.id },
                      ),
                    "Make default",
                  ),
          ),
        ),
        head("Used by"),
        list(
          ...(jobs.length
            ? jobs.map((j) =>
                link(
                  "/settings/automations?id=" + encodeURIComponent(j.id),
                  "pa-line",
                  copy(j.name, title(j)),
                  icon("chevronRight"),
                ),
              )
            : [row("No automations")]),
        ),
      )
    }

    function draw() {
      if (job === "studio-draft") {
        const active = find(root.dataset.account || "") || data.accounts.find((a) => a.primary)
        const available = data.accounts.filter((a) => !a.reconnect)

        if (!active || !available.length)
          return host.replaceChildren(link(base, "pa-label", "AI settings"))
        const pick = { account: active.id, model: root.dataset.model || active.model }

        const trigger = button(
          "pa-flat pa-drop",
          () =>
            picker(
              available,
              pick,
              (p) => {
                root.dataset.account = p.account
                root.dataset.model = p.model
                root.dataset.provider = find(p.account)?.provider || ""
                draw()
                modal.close()
              },
              trigger,
            ),
          icon(active.provider),
          el("span", "", title(pick)),
          icon("chevronDown"),
        )

        host.replaceChildren(trigger)

        return
      }

      if (job) {
        const j = data.automations.find((r) => r.id === job)

        if (!j) return host.replaceChildren()
        const options = data.accounts.filter((a) => a.scheduled && !a.reconnect)
        const a = find(j.account)

        const trigger = button(
          "pa-flat pa-line",
          () =>
            picker(
              options,
              j,
              (p) =>
                void load(
                  { action: "assign", id: j.id, ...p },
                  a && !a.reconnect
                    ? { action: "assign", id: j.id, account: a.id, model: j.model }
                    : undefined,
                ),
              trigger,
            ),
          "Model",
          el(
            "span",
            "pa-label",
            icon(j.provider),
            copy(title(j), a?.name || "Connect provider"),
            icon("chevronDown"),
          ),
        )

        host.replaceChildren(
          list(
            options.length
              ? trigger
              : link(base, "pa-line", "Connect a provider", icon("chevronRight")),
          ),
        )

        return
      }

      const account = new URL(location.href).searchParams.get("account")
      const current = find(account || "")
      root.classList.toggle("is-detail", !!current)

      if (current) return details(current)

      if (account) history.replaceState(history.state, "", base)
      host.replaceChildren(head("Your providers", add()))

      if (!data.accounts.length)
        return host.append(
          el("p", "pa-note", "Connect a personal provider for Studio, apps and automations."),
        )
      host.append(
        el("div", "pa-legend", "Provider", el("span", "", "Default model")),
        list(
          ...data.accounts.map((a) =>
            row(
              link(
                base + "&account=" + a.id,
                "pa-label",
                icon(a.provider),
                el("span", "", a.name, " ", a.reconnect ? el("em", "", "Reconnect") : badge(a)),
              ),
              model(a),
            ),
          ),
        ),
      )
    }

    on(document, "click", (e) => {
      if (e.target instanceof Element && !e.target.closest(".pa-side"))
        host.querySelector("button[aria-expanded=true]")?.dispatchEvent(new MouseEvent("click"))
    })
    on(window, "keydown", (e) => {
      if (e instanceof KeyboardEvent && e.key === "Escape")
        host.querySelector("button[aria-expanded=true]")?.dispatchEvent(new MouseEvent("click"))
    })
    void load()
  }

  initAccounts()
}
