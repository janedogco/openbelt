{
  const filters = [...document.querySelectorAll(".event-filter")].filter(
    (el) => el instanceof HTMLDetailsElement,
  )

  for (const filter of filters) {
    const input = filter.querySelector("input")

    const values = [...filter.querySelectorAll(".event-values a")].filter(
      (el) => el instanceof HTMLElement,
    )

    const count = filter.querySelector("[data-filter-count]")

    if (!input || !count) continue

    const narrow = () => {
      const q = input.value.trim().toLowerCase()
      let matches = 0

      for (const value of values) {
        const match = (value.textContent ?? "").toLowerCase().includes(q)

        value.hidden = !match || matches >= 40

        if (match) matches++
      }

      count.textContent =
        matches === 0
          ? "No matching values"
          : matches > 40
            ? "Showing 40 of " + matches + ". Type to narrow the list."
            : matches + (matches === 1 ? " value" : " values")
    }

    input.addEventListener("input", narrow)
    filter.addEventListener("toggle", () => {
      if (!filter.open) return

      for (const other of filters) {
        if (other !== filter) other.open = false
      }

      const picker = filter.querySelector(".event-picker")

      if (picker) {
        picker.classList.remove("is-end")

        if (picker.getBoundingClientRect().right > document.documentElement.clientWidth - 16) {
          picker.classList.add("is-end")
        }
      }

      input.value = ""
      narrow()
      input.focus()
    })
    narrow()
  }

  document.addEventListener("click", (e) => {
    const target = e.target

    if (!(target instanceof Node)) return

    for (const filter of filters) {
      if (!filter.contains(target)) filter.open = false
    }
  })

  const chart = /** @type {HTMLElement | null} */ (document.querySelector(".event-chart"))

  if (chart) {
    const start = Date.parse(chart.dataset.start ?? "")
    const step = Number(chart.dataset.hours) * 3600000
    const plot = chart.querySelector(".chart-plot")
    const tip = /** @type {HTMLElement | null} */ (chart.querySelector(".chart-tip"))

    const bars = [...chart.querySelectorAll(".chart-bars > div")].filter(
      (el) => el instanceof HTMLElement,
    )

    const series = [...chart.querySelectorAll(".chart-legend .lg-i")].flatMap((el) =>
      el instanceof HTMLElement
        ? [
            {
              name: el.querySelector(".lg-name")?.textContent ?? "",
              tone: el.dataset.tone ?? null,
            },
          ]
        : [],
    )

    const ticks = chart.querySelector(".chart-x")

    /** @type {Intl.DateTimeFormatOptions} */
    const day = { weekday: "short", day: "numeric" }

    /** @type {Intl.DateTimeFormatOptions} */
    const clock = { hour: "numeric", minute: "2-digit" }

    if (plot && tip && ticks) {
      /** @type {Array<HTMLSpanElement>} */
      const labels = []

      bars.forEach((bar, i) => {
        const at = new Date(start + i * step)
        const hour = at.getHours()
        const mark = step > 3600000 ? hour < step / 3600000 : hour % 6 === 0

        if (!mark) return

        const label = document.createElement("span")

        label.style.left = (i / bars.length) * 100 + "%"
        label.textContent =
          step > 3600000 ? at.toLocaleDateString([], day) : at.toLocaleTimeString([], clock)
        ticks.append(label)
        labels.push(label)
      })

      const fit = () => {
        const box = ticks.getBoundingClientRect()

        if (box.width <= 0) return

        let end = -Infinity

        for (const label of labels) {
          label.hidden = false

          const rect = label.getBoundingClientRect()

          if (rect.width === 0) continue

          const left = rect.left - box.left

          if (left < end + 8 || left + rect.width > box.width) {
            label.hidden = true
          } else {
            end = left + rect.width
          }
        }
      }

      fit()
      new ResizeObserver(fit).observe(ticks)
      void document.fonts?.ready.then(fit)

      /**
       * @param {string | null} tone
       * @param {string} name
       * @param {number} n
       */
      const row = (tone, name, n) => {
        const line = document.createElement("span")
        const sw = document.createElement("i")

        sw.className = "chart-sw"

        if (tone !== null) sw.dataset.tone = tone

        const em = document.createElement("em")

        em.textContent = name

        const strong = document.createElement("strong")

        strong.textContent = n.toLocaleString()
        line.append(sw, em, strong)

        return line
      }

      let active = -1

      const hide = () => {
        if (active >= 0) bars[active]?.classList.remove("is-on")

        active = -1
        plot.classList.remove("is-on")
        tip.hidden = true
      }

      /** @param {number} i */
      const show = (i) => {
        if (i < 0 || i >= bars.length) {
          hide()

          return
        }

        if (i === active) return

        if (active >= 0) bars[active]?.classList.remove("is-on")

        active = i
        bars[i]?.classList.add("is-on")
        plot.classList.add("is-on")

        const from = new Date(start + i * step)
        const to = new Date(start + (i + 1) * step)
        const title = document.createElement("b")

        title.textContent =
          from.toLocaleDateString([], day) +
          ", " +
          from.toLocaleTimeString([], clock) +
          " \u2013 " +
          to.toLocaleTimeString([], clock)

        const counts = (bars[i]?.dataset.n ?? "").split(",").map(Number)
        const total = counts.reduce((a, b) => a + b, 0)

        /** @type {Array<HTMLElement>} */
        const lines = [title]
        let shown = 0

        counts.forEach((n, j) => {
          if (n === 0) return

          shown++

          const item = series[j]

          if (item) lines.push(row(item.tone, item.name, n))
        })

        if (shown === 0) lines.push(row(null, "No calls", 0))
        else lines.splice(1, 0, row(null, "Calls", total))

        tip.replaceChildren(...lines)
        tip.hidden = false

        const rect = plot.getBoundingClientRect()
        const x = ((i + 0.5) / bars.length) * rect.width
        const w = tip.offsetWidth

        tip.style.left =
          Math.max(0, Math.min(rect.width - w, x + 12 + w > rect.width ? x - w - 12 : x + 12)) +
          "px"
      }

      /** @param {number} x */
      const at = (x) => {
        const rect = plot.getBoundingClientRect()

        return Math.max(
          0,
          Math.min(bars.length - 1, Math.floor(((x - rect.left) / rect.width) * bars.length)),
        )
      }

      plot.addEventListener("pointermove", (e) => show(at(/** @type {PointerEvent} */ (e).clientX)))
      plot.addEventListener("pointerdown", (e) => show(at(/** @type {PointerEvent} */ (e).clientX)))
      plot.addEventListener("pointerleave", hide)
    }
  }
}
