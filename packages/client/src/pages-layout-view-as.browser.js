{
  const pick = document.getElementById("vas-pick")
  const list = pick?.querySelector(".vas-list")
  const finder = /** @type {HTMLElement | null | undefined} */ (pick?.querySelector(".vas-find"))
  const find = finder?.querySelector("input")
  const tabs = /** @type {HTMLElement | null | undefined} */ (pick?.querySelector(".vas-tabs"))

  /**
   * @type {{
   *   form: string
   *   people: Array<{ email: string; name: string; groups: Array<string> }>
   *   groups: Array<{ email: string; name: string; glyph: string }>
   * } | null}
   */
  let got = null
  let tab = "people"

  /**
   * @type {Promise<{
   *   form: string
   *   people: Array<{ email: string; name: string; groups: Array<string> }>
   *   everyone: { email: string; name: string; glyph: string }
   *   groups: Array<{ email: string; name: string; glyph: string }>
   * } | null> | null}
   */
  let pending = null

  const warmPeople = () => {
    if (pending === null) {
      pending = fetch("/admin/view-as/people", { signal: life })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
        .then((answer) => {
          if (answer === null) pending = null

          return answer
        })
    }

    return pending
  }

  /** @param {Event} event */
  const onWarm = (event) => {
    if (got !== null || pending !== null) return

    if (event.target instanceof Element && event.target.closest(".vas-open")) {
      warmPeople().catch(() => {})
    }
  }

  on(document, "mouseover", onWarm, { passive: true })
  on(document, "focusin", onWarm)
  on(document, "pointerdown", onWarm)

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

  /**
   * @param {string} email
   * @param {string} lead
   * @param {string} title
   * @param {string} [sub]
   */
  const row = (email, lead, title, sub) =>
    '<form method="post" action="/admin/view-as" role="listitem"><input type="hidden" name="form" value="' +
    esc(got?.form ?? "") +
    '"><input type="hidden" name="email" value="' +
    esc(email) +
    '"><input type="hidden" name="return" value="' +
    esc(location.pathname) +
    '"><button type="submit" class="vas-row">' +
    lead +
    '<span class="vas-who"><span>' +
    esc(title) +
    "</span>" +
    (sub ? "<small>" + esc(sub) + "</small>" : "") +
    "</span></button></form>"

  /** @param {{ email: string; name: string }} p */
  const person = (p) =>
    row(
      p.email,
      '<span class="avatar avatar-sm" style="' +
        tint(p.email) +
        '" aria-hidden="true">' +
        esc(letters(p)) +
        "</span>",
      p.name || p.email,
      p.email,
    )

  /** @param {{ email: string; name: string; glyph: string }} g */
  const group = (g) =>
    row(g.email, '<span class="vas-tile" aria-hidden="true">' + g.glyph + "</span>", g.name)

  /** @param {string} title */
  const sec = (title) => '<p class="vas-sec">' + title + "</p>"

  /** @param {string} text */
  const note = (text) => '<p class="small vas-note">' + text + "</p>"

  const show = () => {
    if (!got || !find || !tabs || !list) return

    const q = find.value.trim().toLowerCase()
    const groups = got.groups.filter((g) => q === "" || g.name.toLowerCase().includes(q))

    const people = got.people
      .filter(
        (p) =>
          q === "" || (p.name + " " + p.email + " " + p.groups.join(" ")).toLowerCase().includes(q),
      )
      .slice(0, 50)

    tabs.hidden = got.people.length === 0 || q !== ""
    list.innerHTML =
      got.people.length === 0
        ? groups.length === 0
          ? note("No group matches.")
          : sec("A new member of") + groups.map(group).join("")
        : q !== ""
          ? (groups.length === 0 ? "" : sec("Groups") + groups.map(group).join("")) +
              (people.length === 0 ? "" : sec("People") + people.map(person).join("")) ||
            note("Nothing matches.")
          : tab === "groups"
            ? sec("A new member of") + groups.map(group).join("")
            : people.map(person).join("")
  }

  pick?.addEventListener(
    "toggle",
    (event) => {
      if (event.newState !== "open" || got !== null || !list || !finder || !tabs || !find) {
        return
      }

      const run = async () => {
        const answer = await warmPeople()

        if (answer === null) {
          list.innerHTML = note("Couldn't load people. Reload the page.")

          return
        }

        got = {
          form: answer.form,
          people: answer.people,
          groups: [answer.everyone, ...answer.groups],
        }

        if (got.groups.length === 1 && got.people.length === 0) {
          list.innerHTML = group(answer.everyone)
          list.querySelector("button")?.setAttribute("aria-busy", "true")
          list.querySelector("form")?.requestSubmit()

          return
        }

        finder.hidden = got.people.length === 0 && got.groups.length <= 8

        const peopleCount = tabs.querySelector('[data-tab="people"] .n')
        const groupsCount = tabs.querySelector('[data-tab="groups"] .n')

        if (peopleCount) peopleCount.textContent = String(got.people.length)

        if (groupsCount) groupsCount.textContent = String(got.groups.length)

        show()

        if (!finder.hidden) find.focus()
      }

      run().catch(() => {})
    },
    { signal: life },
  )
  find?.addEventListener(
    "input",
    () => {
      if (got !== null) show()
    },
    { signal: life },
  )
  tabs?.addEventListener(
    "click",
    (event) => {
      const target = event.target

      if (!(target instanceof Element)) return

      const to = /** @type {HTMLElement | null} */ (target.closest("[data-tab]"))

      if (to === null || got === null) return

      tab = to.dataset.tab ?? "people"

      for (const b of tabs.querySelectorAll("[data-tab]")) {
        b.setAttribute("aria-selected", String(b === to))
      }

      show()
    },
    { signal: life },
  )
  list?.addEventListener(
    "submit",
    (event) => {
      if (event.target instanceof Element) {
        event.target.querySelector("button")?.setAttribute("aria-busy", "true")
      }
    },
    { signal: life },
  )
}
