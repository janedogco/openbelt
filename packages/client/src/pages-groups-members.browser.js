{
  const rows = document.getElementById("member-rows")
  const section = rows?.closest("section")
  let asked = 0

  /**
   * @param {string} url
   * @param {boolean} append
   */
  const load = async (url, append) => {
    const mine = ++asked
    const html = await (await fetch(url, { headers: { accept: "text/html" }, signal: life })).text()

    if (mine !== asked || life.aborted || !rows) return

    const page = new DOMParser().parseFromString(html, "text/html")
    const got = [...(page.getElementById("member-rows")?.children ?? [])]

    if (append) rows.append(...got.slice(rows.children.length))
    else rows.replaceChildren(...got)

    const nextFoot = page.getElementById("members-foot")

    if (nextFoot) document.getElementById("members-foot")?.replaceWith(nextFoot)

    history.replaceState(history.state, "", url)
  }

  section?.addEventListener(
    "click",
    (e) => {
      const target = e.target

      if (!(target instanceof Element)) return

      const more = /** @type {HTMLAnchorElement | null} */ (target.closest("#more"))

      if (!more) return

      e.preventDefault()
      more.setAttribute("aria-busy", "true")
      load(more.href, true).catch(() => {
        if (!life.aborted) location.href = more.href
      })
    },
    { signal: life },
  )

  const find = /** @type {HTMLInputElement | null} */ (document.getElementById("mfind"))

  if (find && find.form) {
    const findForm = find.form

    const url = () => {
      const u = new URL(findForm.action)

      if (find.value.trim() !== "") u.searchParams.set("q", find.value.trim())

      return u.href
    }

    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer

    life.addEventListener("abort", () => clearTimeout(timer), { once: true })

    find.addEventListener(
      "input",
      () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          load(url(), false).catch(() => {})
        }, 200)
      },
      { signal: life },
    )
    findForm.addEventListener(
      "submit",
      (e) => {
        e.preventDefault()
        clearTimeout(timer)
        load(url(), false).catch(() => {})
      },
      { signal: life },
    )
  }
}
