{
  const init = () => {
    const box = document.getElementById("add-people")
    const f = box?.querySelector("form")
    const found = f?.querySelector("[data-found]")
    const note = /** @type {HTMLElement | null} */ (f?.querySelector("[data-note]"))
    const chips = /** @type {HTMLElement | null} */ (f?.querySelector("[data-picked]"))
    const paste = /** @type {HTMLTextAreaElement | null} */ (f?.querySelector("[data-paste]"))
    const add = /** @type {HTMLButtonElement | null} */ (f?.querySelector("[data-add]"))
    const q = /** @type {HTMLInputElement | null} */ (f?.querySelector("input[type=search]"))

    if (!box || !f || !found || !note || !chips || !paste || !add || !q) return

    /** @type {Map<string, string>} */
    const picked = new Map()

    /** @type {Record<string, string>} */
    const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }

    /** @param {string} s */
    const esc = (s) => s.replace(/[&<>"]/g, (c) => entities[c] ?? c)

    /** @param {{ name: string; email: string }} p */
    const letters = (p) => {
      const w = p.name.trim().split(/\s+/).filter(Boolean)
      const first = w[0] ?? ""
      const last = w.at(-1) ?? ""

      return (
        w.length > 1 ? (first[0] ?? "") + (last[0] ?? "") : (first || p.email).slice(0, 2)
      ).toUpperCase()
    }

    const tint = __TINT_STYLE_FN__
    const X = __ICON_X__

    const pasted = () =>
      paste.value
        .split(/[\s,;]+/)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.includes("@"))

    const everyone = () => [...new Set([...picked.keys(), ...pasted()])]

    const count = () => {
      const n = everyone().length

      add.disabled = n === 0
      add.textContent = n === 0 ? "Add" : n === 1 ? "Add 1 person" : "Add " + n + " people"
    }

    const drawChips = () => {
      chips.hidden = picked.size === 0
      chips.innerHTML = [...picked]
        .map(
          ([email, name]) =>
            '<span class="chip" data-email="' +
            esc(email) +
            '">' +
            esc(name || email) +
            '<button type="button" aria-label="Unpick ' +
            esc(name || email) +
            '">' +
            X +
            "</button></span>",
        )
        .join("")
    }

    let asked = 0

    const search = async () => {
      const mine = ++asked

      const answer = await fetch(
        (box.dataset.people ?? "") + "?q=" + encodeURIComponent(q.value.trim()),
        {
          signal: life,
        },
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)

      if (mine !== asked) return

      if (answer === null) {
        note.hidden = false
        note.textContent = "Couldn't search people. Reload the page."

        return
      }

      /** @type {Array<{ email: string; name: string; in?: boolean }>} */
      const people = answer.people

      found.innerHTML = people
        .map(
          (p) =>
            '<label class="pick' +
            (p.in ? " is-in" : "") +
            '"><span class="who"><span class="avatar" style="' +
            tint(p.email) +
            '" aria-hidden="true">' +
            esc(letters(p)) +
            "</span><span><b>" +
            esc(p.name || p.email) +
            "</b><small>" +
            esc(p.email) +
            "</small></span></span>" +
            (p.in
              ? '<span class="small">In this group</span>'
              : '<input type="checkbox" value="' +
                esc(p.email) +
                '" data-name="' +
                esc(p.name) +
                '"' +
                (picked.has(p.email) ? " checked" : "") +
                ">") +
            "</label>",
        )
        .join("")
      note.hidden = answer.matching !== 0 && answer.matching <= people.length
      note.textContent =
        answer.matching === 0
          ? "Nobody matches."
          : people.length +
            " of " +
            answer.matching.toLocaleString("en") +
            " match. Type more to narrow it."
    }

    document.querySelector('[data-open="add-people"]')?.addEventListener(
      "click",
      () => {
        search().catch(() => {})
        q.focus()
      },
      { signal: life },
    )

    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer

    life.addEventListener("abort", () => clearTimeout(timer), { once: true })

    q.addEventListener("input", () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        search().catch(() => {})
      }, 150)
    })
    q.addEventListener("keydown", (e) => {
      if (e.key === "Enter") e.preventDefault()
    })
    f.addEventListener("change", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const b = /** @type {HTMLInputElement | null} */ (target.closest(".pick input"))

      if (!b) return

      if (b.checked) picked.set(b.value, b.dataset.name ?? "")
      else picked.delete(b.value)

      drawChips()
      count()
    })
    chips.addEventListener("click", (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const chip = /** @type {HTMLElement | null} */ (target.closest("button")?.closest(".chip"))

      if (!chip) return

      picked.delete(chip.dataset.email ?? "")

      for (const b of found.querySelectorAll(".pick input")) {
        if (b instanceof HTMLInputElement && b.value === chip.dataset.email) b.checked = false
      }

      drawChips()
      count()
    })
    f.querySelector("[data-paste-open]")?.addEventListener("click", (e) => {
      paste.hidden = false

      if (e.currentTarget instanceof HTMLElement) e.currentTarget.hidden = true

      paste.focus()
    })
    paste.addEventListener("input", count)
    f.addEventListener("submit", (e) => {
      if (everyone().length === 0) {
        e.preventDefault()

        return
      }

      const peopleField = /** @type {HTMLInputElement | null} */ (f.elements.namedItem("people"))

      if (peopleField) peopleField.value = everyone().join(",")
    })
  }

  init()
}
