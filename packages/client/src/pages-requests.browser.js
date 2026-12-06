{
  const list = document.getElementById("rq")

  if (list) {
    const UNDO_MS = 5000
    const OK = __ICON_OK__
    const MINUS = __ICON_MINUS__
    const TOAST_OK = __ICON_TOAST_OK__
    const TOAST_MINUS = __ICON_TOAST_MINUS__
    const X = __ICON_X__
    const bar = document.getElementById("rv-bar")
    const left = document.getElementById("rv-left")
    const all = /** @type {HTMLInputElement | null} */ (document.getElementById("rv-all"))
    const find = /** @type {HTMLInputElement | null} */ (document.getElementById("rv-find"))
    const none = document.getElementById("rv-none")
    const pick = /** @type {HTMLDetailsElement | null} */ (document.querySelector(".rv-pick"))
    const rows = [...list.querySelectorAll(".rv-row")].filter((el) => el instanceof HTMLElement)

    /** @type {Map<HTMLElement, HTMLElement>} */
    const lines = new Map()

    /**
     * @typedef {{ row: HTMLElement; line: HTMLElement }} RequestItem
     * @typedef {{ how: string; items: Set<RequestItem>; timer: ReturnType<typeof setTimeout>   }} RequestBatch
     */

    /** @type {Set<RequestBatch>} */
    const pending = new Set()

    /** @param {number} n */
    const plural = (n) => n + (n === 1 ? " person" : " people")
    let group = "*"

    /** @type {{ batch: RequestBatch; how: string; text: string } | null} */
    let result = null

    const open = () => rows.filter((r) => r.dataset.done === undefined)
    const shown = () => open().filter((r) => !r.hidden)

    const ticked = () =>
      shown().filter((r) => {
        const ck = r.querySelector(".ck")

        return ck instanceof HTMLInputElement && ck.checked
      })

    /** @param {HTMLElement} r */
    const matches = (r) => {
      const q = (find?.value ?? "").trim().toLowerCase()

      return (
        (group === "*" || (r.dataset.groups ?? "").split(",").includes(group)) &&
        (q === "" || (r.dataset.find ?? "").includes(q))
      )
    }

    const draw = () => {
      if (!bar) return

      const s = ticked().length

      bar.inert = s === 0 && result === null

      if (s > 0) {
        bar.className = "rv-bar on"
        bar.hidden = false
        bar.innerHTML =
          '<button type="button" class="btn btn-ghost btn-square" data-do="clear" aria-label="Clear" title="Clear">' +
          X +
          '</button><button type="button" class="btn btn-ghost" data-do="no">Not now</button><button type="button" class="btn btn-primary" data-do="allow">Allow ' +
          s +
          "</button>"
      } else if (result !== null) {
        bar.className = "toast toast-status" + (result.how === "allow" ? " toast-success" : "")
        bar.hidden = false
        bar.innerHTML =
          (result.how === "allow" ? TOAST_OK : TOAST_MINUS) +
          '<span class="toast-title"></span><div class="toast-actions"><button type="button" class="btn btn-ghost" data-do="undo">Undo</button></div>'

        const title = bar.querySelector(".toast-title")

        if (title) title.textContent = result.text
      } else {
        bar.className = "rv-bar"
        bar.hidden = false
      }
    }

    const sync = () => {
      for (const r of rows) r.hidden = r.dataset.done !== undefined || !matches(r)

      for (const [r, line] of lines) line.hidden = !matches(r)

      const n = open().length
      const v = shown().length
      const s = ticked().length

      if (left)
        left.textContent = n === 0 ? "all decided" : plural(n) + (n < rows.length ? " left" : "")

      if (all) {
        all.checked = v > 0 && s === v
        all.indeterminate = s > 0 && s < v

        const allWrap = /** @type {HTMLElement | null} */ (all.closest(".rv-all"))

        if (allWrap) allWrap.hidden = v === 0
      }

      if (none) none.hidden = v > 0 || n === 0

      for (const r of rows) {
        const ck = /** @type {HTMLInputElement | null} */ (r.querySelector(".ck"))

        r.classList.toggle("sel", Boolean(ck?.checked))
      }

      if (s > 0) result = null

      draw()
    }

    /**
     * @param {RequestBatch} batch
     * @param {string} said
     */
    const failed = (batch, said) => {
      for (const item of batch.items) {
        item.line.classList.add("bad")

        const label = item.line.querySelector(".said")

        if (label) label.textContent = "Not saved: " + (said || "reload the page and try again.")
      }
    }

    /** @param {RequestBatch} batch */
    const send = (batch) => {
      pending.delete(batch)
      clearTimeout(batch.timer)

      if (result !== null && result.batch === batch) result = null

      draw()

      const people = [...batch.items].map((item) => item.row.dataset.email ?? "")

      for (const item of batch.items) item.line.querySelector("[data-undo]")?.remove()

      if (people.length === 0) return Promise.resolve()

      const body = new URLSearchParams({
        form: list.dataset.form ?? "",
        back: "request",
        connection: list.dataset.connection ?? "",
        want: list.dataset.want ?? "",
        people: people.join(","),
      })

      return fetch((batch.how === "allow" ? list.dataset.grant : list.dataset.close) ?? "", {
        method: "POST",
        body,
        keepalive: true,
      })
        .then((r) => r.text())
        .then((html) => {
          const bad = new DOMParser()
            .parseFromString(html, "text/html")
            .querySelector(".notice-error p")

          if (bad !== null) failed(batch, bad.textContent ?? "")

          return undefined
        })
        .catch(() => {
          failed(batch, "")
        })
    }

    /**
     * @param {RequestBatch} batch
     * @param {RequestItem} item
     */
    const undo = (batch, item) => {
      batch.items.delete(item)
      item.line.remove()
      lines.delete(item.row)
      delete item.row.dataset.done

      if (batch.items.size === 0) {
        pending.delete(batch)
        clearTimeout(batch.timer)

        if (result !== null && result.batch === batch) result = null
      }
    }

    /**
     * @param {Array<HTMLElement>} rs
     * @param {string} how
     */
    const decide = (rs, how) => {
      /** @type {RequestBatch} */
      const batch = { how, items: new Set(), timer: 0 }

      for (const r of rs) {
        const line = document.createElement("div")

        line.className = "rv-done"
        line.innerHTML =
          (how === "allow"
            ? OK + '<span class="said"><b></b> allowed</span>'
            : MINUS + '<span class="said"><b></b>: not now</span>') +
          '<button type="button" class="lnk" data-undo>Undo</button>'

        const b = line.querySelector("b")

        if (b) b.textContent = r.dataset.name ?? ""

        const item = { row: r, line }

        line.querySelector("[data-undo]")?.addEventListener("click", () => {
          undo(batch, item)
          sync()
        })
        r.dataset.done = how

        const ck = /** @type {HTMLInputElement | null} */ (r.querySelector(".ck"))

        if (ck) ck.checked = false

        r.after(line)
        lines.set(r, line)
        batch.items.add(item)
      }

      pending.add(batch)
      batch.timer = setTimeout(() => {
        send(batch).catch(() => {})
      }, UNDO_MS)

      return batch
    }

    list.addEventListener("submit", (e) => {
      const target = e.target

      if (!(target instanceof HTMLFormElement)) return

      const r = /** @type {HTMLElement | null} */ (target.closest(".rv-row"))

      if (r === null || r.dataset.done !== undefined) return

      e.preventDefault()
      decide([r], target.action.endsWith("/grant") ? "allow" : "no")
      sync()
    })
    list.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const r = /** @type {HTMLElement | null} */ (target.closest(".rv-row"))

      if (r === null || target.closest("a, button, form")) return

      const c = /** @type {HTMLInputElement | null} */ (r.querySelector(".ck"))

      if (c && target !== c) c.checked = !c.checked

      sync()
    })
    all?.addEventListener("change", () => {
      for (const r of shown()) {
        const ck = /** @type {HTMLInputElement | null} */ (r.querySelector(".ck"))

        if (ck) ck.checked = all.checked
      }

      sync()
    })
    find?.addEventListener("input", sync)
    bar?.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const doEl = target.closest("[data-do]")
      const to = doEl instanceof HTMLElement ? doEl.dataset.do : undefined

      if (to === "clear") {
        for (const r of rows) {
          const ck = /** @type {HTMLInputElement | null} */ (r.querySelector(".ck"))

          if (ck) ck.checked = false
        }
      }

      if (to === "undo" && result !== null) {
        const { batch } = result

        for (const item of Array.from(batch.items)) undo(batch, item)
      }

      if (to === "allow" || to === "no") {
        const rs = ticked()

        if (rs.length > 0) {
          result = {
            batch: decide(rs, to),
            how: to,
            text: (to === "allow" ? "Allowed " : "Not now for ") + plural(rs.length),
          }
        }

        sync()

        return
      }

      sync()
    })
    pick?.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const item = /** @type {HTMLElement | null} */ (target.closest("[data-group]"))

      if (item === null) return

      group = item.dataset.group ?? "*"

      for (const i of pick.querySelectorAll("[data-group]")) {
        i.setAttribute("aria-checked", String(i === item))
      }

      const lbl = pick.querySelector("summary .lbl")
      const nm = item.querySelector(".nm")

      if (lbl && nm) lbl.textContent = nm.textContent

      const gi = item.querySelector(".gi")

      if (gi) pick.querySelector("summary .gi")?.replaceWith(gi.cloneNode(true))

      pick.open = false
      sync()
    })
    on(document, "click", (e) => {
      if (pick !== null && pick.open && e.target instanceof Node && !pick.contains(e.target)) {
        pick.open = false
      }
    })

    for (const more of document.querySelectorAll("[data-more]")) {
      more.addEventListener("click", () => {
        for (const g of more.parentElement?.querySelectorAll(".rv-g[hidden]") ?? []) {
          if (g instanceof HTMLElement) g.hidden = false
        }

        more.remove()
      })
    }

    // Leaving sends what's decided first: a link waits for it, so the next page already shows it.
    on(document, "click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const a = /** @type {HTMLAnchorElement | null} */ (target.closest("a[href]"))

      const m = /** @type {MouseEvent} */ (e)

      if (
        a === null ||
        pending.size === 0 ||
        m.defaultPrevented ||
        m.metaKey ||
        m.ctrlKey ||
        m.shiftKey ||
        m.altKey ||
        a.target !== ""
      ) {
        return
      }

      e.preventDefault()
      Promise.allSettled([...pending].map(send))
        .then(() => {
          location.href = a.href

          return undefined
        })
        .catch(() => {})
    })

    const flush = () => {
      for (const batch of Array.from(pending)) send(batch).catch(() => {})
    }

    on(window, "pagehide", flush)
    on(document, "visibilitychange", () => {
      if (document.visibilityState === "hidden") flush()
    })
    life.addEventListener("abort", flush, { once: true })
    sync()
  }
}
