{
  const box = /** @type {HTMLDialogElement | null} */ (document.getElementById("add"))

  if (box) {
    const form = box.querySelector("form")

    /**
     * @param {string} sel
     * @param {string} text
     */
    const set = (sel, text) => {
      const el = /** @type {HTMLElement | null} */ (box.querySelector(sel))

      if (!el) return

      el.textContent = text
      el.hidden = text === ""
    }

    if (form) {
      document.addEventListener("click", (e) => {
        const target = e.target

        if (!(target instanceof Element)) return

        const add = /** @type {HTMLElement | null} */ (target.closest("[data-add]"))

        if (!add) return

        e.preventDefault()

        const card = /** @type {HTMLElement | null} */ (add.closest("[data-connection]"))

        if (!card) return

        const connField = /** @type {HTMLInputElement | null} */ (
          form.elements.namedItem("connection")
        )

        const wantField = /** @type {RadioNodeList | HTMLInputElement | null} */ (
          form.elements.namedItem("want")
        )

        const noteField = /** @type {HTMLInputElement | HTMLTextAreaElement | null} */ (
          form.elements.namedItem("note")
        )

        if (connField) connField.value = card.dataset.connection ?? ""

        const title = box.querySelector("#add-title")

        if (title) title.textContent = "Add " + (add.dataset.label ?? "")

        set(".add-about", add.dataset.about ?? "")
        set(".add-read", add.dataset.read ?? "")
        set(".add-change", add.dataset.change ?? "")

        const addAll = /** @type {HTMLElement | null} */ (box.querySelector(".add-all"))

        if (addAll) addAll.hidden = (add.dataset.change ?? "") === ""

        if (wantField) wantField.value = "read"

        if (noteField) noteField.value = ""

        const mark = card.querySelector(".mark")

        if (mark) box.querySelector(".add-mark")?.replaceChildren(mark.cloneNode(true))

        box.showModal()
      })
    }

    box.querySelector("[data-close]")?.addEventListener("click", () => box.close())
    box.addEventListener("click", (e) => {
      if (e.target === box) box.close()
    })
  }

  const grid = document.getElementById("browse")

  if (grid) {
    // Show more and search fetch the same page with ?shown= or ?q= and take its cards: no second way to draw them.
    let asked = 0

    /**
     * @param {string} url
     * @param {boolean} append
     */
    const load = async (url, append) => {
      const mine = ++asked
      const html = await (await fetch(url, { headers: { accept: "text/html" } })).text()

      if (mine !== asked) return

      const page = new DOMParser().parseFromString(html, "text/html")
      const cards = [...(page.getElementById("browse")?.children ?? [])]

      if (append) grid.append(...cards.slice(grid.children.length))
      else grid.replaceChildren(...cards)

      const nextFoot = page.getElementById("browse-foot")

      if (nextFoot) document.getElementById("browse-foot")?.replaceWith(nextFoot)

      history.replaceState(null, "", url)
    }

    document.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const more = /** @type {HTMLAnchorElement | null} */ (target.closest("#more"))

      if (!more) return

      e.preventDefault()
      more.setAttribute("aria-busy", "true")
      load(more.href, true).catch(() => {
        location.href = more.href
      })
    })

    const find = /** @type {HTMLInputElement | null} */ (document.getElementById("bfind"))

    if (find && find.form) {
      const findForm = find.form

      const url = () => {
        const u = new URL(findForm.action)

        for (const [k, v] of new FormData(findForm)) {
          if (typeof v === "string" && v !== "") u.searchParams.set(k, v)
        }

        return u.href
      }

      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer

      find.addEventListener("input", () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          load(url(), false).catch(() => {})
        }, 200)
      })
      findForm.addEventListener("submit", (e) => {
        e.preventDefault()
        clearTimeout(timer)
        load(url(), false).catch(() => {})
      })
      addEventListener("keydown", (e) => {
        if (
          e.key !== "/" ||
          (e.target instanceof Element && e.target.closest("input, textarea, select"))
        ) {
          return
        }

        e.preventDefault()
        find.focus()
      })
    }
  }

  for (const all of document.querySelectorAll("[data-showall]")) {
    all.addEventListener("click", () => {
      const section = all.closest("section")

      if (section) {
        for (const li of section.querySelectorAll("li[hidden]")) {
          if (li instanceof HTMLElement) li.hidden = false
        }
      }

      all.remove()
    })
  }

  const sent = /** @type {HTMLElement | null} */ (document.querySelector("[data-sent]"))

  if (sent) {
    setTimeout(() => {
      sent.hidden = true
    }, 4000)
  }
}
