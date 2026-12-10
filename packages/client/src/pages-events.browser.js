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

  on(document, "click", (e) => {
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

  /** @param {string} text */
  const formatJson = (text) => {
    try {
      return JSON.stringify(JSON.parse(text), null, 2)
    } catch {
      return text
    }
  }

  /**
   * @param {string} title
   * @param {string} content
   * @param {boolean} [isError]
   */
  const codeBlock = (title, content, isError = false) => {
    const wrap = document.createElement("div")

    if (isError) wrap.className = "is-error"

    const h3 = document.createElement("h3")

    h3.textContent = title

    const pre = document.createElement("pre")

    pre.textContent = content
    wrap.append(h3, pre)

    return wrap
  }

  const runItems = [...document.querySelectorAll(".event[data-run-id]")].filter(
    (el) => el instanceof HTMLElement,
  )

  for (const item of runItems) {
    const details = item.querySelector(":scope > details")
    const slot = item.querySelector("[data-run-more]")

    if (!(details instanceof HTMLDetailsElement) || !(slot instanceof HTMLElement)) continue

    details.addEventListener("toggle", () => {
      if (!details.open || item.dataset.runLoaded === "1") return

      const app = item.dataset.runApp ?? ""
      const id = item.dataset.runId ?? ""

      if (app === "" || id === "") return

      item.dataset.runLoaded = "1"

      const url = `/admin/events/run?app=${encodeURIComponent(app)}&id=${encodeURIComponent(id)}`

      const load = async () => {
        try {
          const res = await fetch(url, { credentials: "same-origin" })
          const data = /** @type {Record<string, unknown>} */ (await res.json().catch(() => ({})))

          if (!res.ok || data.ok !== true) {
            const msg = typeof data.error === "string" ? data.error : "Could not load run details."
            const p = document.createElement("p")

            p.className = "small muted"
            p.textContent = msg
            slot.replaceChildren(p)

            return
          }

          const run = /** @type {Record<string, unknown>} */ (data.run ?? {})
          const appLogs = Array.isArray(data.logs) ? data.logs : []
          const related = Array.isArray(data.related) ? data.related : []

          /** @type {Array<HTMLElement>} */
          const sections = []

          const errorObj =
            run.error && typeof run.error === "object"
              ? /** @type {Record<string, unknown>} */ (run.error)
              : null

          if (errorObj && typeof errorObj.message === "string" && errorObj.message !== "") {
            const existing = item.querySelector("[data-run-error] pre")

            if (existing instanceof HTMLElement) {
              existing.textContent =
                typeof errorObj.kind === "string" && errorObj.kind !== ""
                  ? `${errorObj.kind}: ${errorObj.message}`
                  : errorObj.message
            } else {
              sections.push(codeBlock("Error", errorObj.message, true))
            }
          }

          /** @type {Array<[string, string]>} */
          const metaBits = []

          if (typeof run.version === "string" && run.version !== "")
            metaBits.push(["Version", run.version])

          if (typeof run.attempts === "number" && run.attempts > 1)
            metaBits.push(["Attempts", String(run.attempts)])

          if (typeof run.enqueuedBy === "string" && run.enqueuedBy !== "")
            metaBits.push(["Enqueued by", run.enqueuedBy])

          if (typeof run.key === "string" && run.key !== "") metaBits.push(["Key", run.key])

          if (metaBits.length > 0) {
            const meta = document.createElement("div")

            meta.className = "event-run-meta"

            for (const [k, v] of metaBits) {
              const span = document.createElement("span")
              const code = document.createElement("code")

              code.textContent = v
              span.append(k + " ", code)
              meta.append(span)
            }

            sections.push(meta)
          }

          const inputObj =
            run.input && typeof run.input === "object"
              ? /** @type {Record<string, unknown>} */ (run.input)
              : null

          if (
            inputObj &&
            typeof inputObj.preview === "string" &&
            inputObj.preview !== "" &&
            inputObj.preview !== "null"
          ) {
            const bytes = typeof inputObj.bytes === "number" ? inputObj.bytes : 0
            const title = bytes > 0 ? `Input (${bytes.toLocaleString()} bytes)` : "Input"

            sections.push(codeBlock(title, formatJson(inputObj.preview)))
          }

          if (typeof run.result === "string" && run.result !== "" && run.result !== "null")
            sections.push(codeBlock("Result", formatJson(run.result)))

          const consoleLogs = Array.isArray(run.logs)
            ? run.logs.filter((l) => typeof l === "string")
            : []

          if (consoleLogs.length > 0) sections.push(codeBlock("Console", consoleLogs.join("\n")))

          if (appLogs.length > 0) {
            const wrap = document.createElement("div")
            const h3 = document.createElement("h3")

            h3.textContent = `App logs (${appLogs.length})`

            const list = document.createElement("ul")

            list.className = "event-run-logs"

            for (const entry of appLogs) {
              if (!entry || typeof entry !== "object") continue

              const rec = /** @type {Record<string, unknown>} */ (entry)
              const li = document.createElement("li")
              const at = document.createElement("span")

              at.className = "log-at"

              const rawAt = typeof rec.at === "string" ? rec.at : ""
              const parsedAt = Date.parse(rawAt)

              at.textContent = Number.isNaN(parsedAt)
                ? rawAt
                : new Date(parsedAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })

              const lvl = document.createElement("span")
              const level = typeof rec.level === "string" ? rec.level : "info"

              lvl.className = `log-lvl${level === "warn" ? " is-warn" : level === "error" ? " is-error" : ""}`
              lvl.textContent = level

              const msg = document.createElement("span")

              msg.className = "log-msg"
              msg.textContent = typeof rec.message === "string" ? rec.message : ""
              li.append(at, lvl, msg)
              list.append(li)
            }

            wrap.append(h3, list)
            sections.push(wrap)
          }

          if (related.length > 0) {
            const wrap = document.createElement("div")
            const h3 = document.createElement("h3")

            h3.textContent = `Related runs in this trace (${related.length})`

            const list = document.createElement("ul")

            list.className = "event-run-related"

            for (const entry of related) {
              if (!entry || typeof entry !== "object") continue

              const rec = /** @type {Record<string, unknown>} */ (entry)
              const relId = typeof rec.id === "string" ? rec.id : ""
              const relFn = typeof rec.function === "string" ? rec.function : ""

              const relTrigger =
                typeof rec.triggerLabel === "string" && rec.triggerLabel !== ""
                  ? rec.triggerLabel
                  : typeof rec.trigger === "string"
                    ? rec.trigger
                    : ""

              const relOutcome = typeof rec.outcome === "string" ? rec.outcome : "ok"
              const relMs = typeof rec.ms === "number" ? rec.ms : 0

              const li = document.createElement("li")
              const link = document.createElement("a")

              link.href = `/admin/events?app=${encodeURIComponent(app)}&q=${encodeURIComponent(relId)}`

              const code = document.createElement("code")

              code.textContent = relFn

              const trig = document.createElement("span")

              trig.className = "rel-trigger"
              trig.textContent = relTrigger

              const state = document.createElement("span")

              state.className = `state ${relOutcome === "ok" ? "is-success" : "is-error"}`
              state.textContent = relOutcome === "ok" ? "Success" : "Failed"

              const dur = document.createElement("span")

              dur.className = "rel-ms"
              dur.textContent =
                relMs >= 1000 ? `${(relMs / 1000).toFixed(1)} s` : `${relMs.toLocaleString()} ms`

              link.append(code, trig, state, dur)
              li.append(link)
              list.append(li)
            }

            wrap.append(h3, list)
            sections.push(wrap)
          }

          if (sections.length === 0) {
            const p = document.createElement("p")

            p.className = "small muted"
            p.textContent = "No input, result, or logs recorded for this run."
            sections.push(p)
          }

          slot.replaceChildren(...sections)
        } catch {
          const p = document.createElement("p")

          p.className = "small muted"
          p.textContent = "Could not load run details."
          slot.replaceChildren(p)
        }
      }

      void load()
    })
  }
}
