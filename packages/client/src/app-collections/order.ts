import { change, required, run, sheet } from "./dialogs.ts"

export const reorderPins = (pins: HTMLElement) => {
  const template = required(document.querySelector<HTMLTemplateElement>("#co-order-row"))

  const { dialog, save } = sheet(
    "Reorder starred collections",
    '<div class="co-order-list" role="list" aria-label="Starred collections"></div><span role="status"></span>',
    "Done",
  )

  dialog.classList.add("co-order")
  const list = required(dialog.querySelector<HTMLElement>(".co-order-list"))
  const status = required(dialog.querySelector("[role=status]"))

  const entries = new Map<HTMLElement, HTMLElement>()

  const rows = Array.from(pins.querySelectorAll<HTMLElement>(".co-entry"), (entry) => {
    const row = document.importNode(
      required(template.content.querySelector<HTMLElement>(".co-order-row")),
      true,
    )

    entries.set(row, entry)
    const label = required(row.querySelector("b"))
    label.textContent = required(entry.querySelector("b")).textContent
    const art = document.importNode(required(entry.querySelector(".folderArt")), true)

    for (const shot of art.querySelectorAll(".print")) shot.remove()
    label.before(art)

    for (const button of row.querySelectorAll<HTMLButtonElement>("[data-move]")) {
      const step = Number(button.dataset.move)
      button.setAttribute("aria-label", `Move ${label.textContent} ${step < 0 ? "up" : "down"}`)
      button.addEventListener("click", () => {
        if (list.classList.contains("co-dragging")) return
        move(row, rows.indexOf(row) + step)

        const focus = button.disabled
          ? row.querySelector<HTMLButtonElement>("button:enabled")
          : button

        focus?.focus({ preventScroll: true })
        row.scrollIntoView({ block: "nearest" })
      })
    }

    list.append(row)

    return row
  })

  const boundaries = () => {
    for (const [i, row] of rows.entries()) {
      required(row.querySelector<HTMLButtonElement>('[data-move="-1"]')).disabled = i === 0
      required(row.querySelector<HTMLButtonElement>('[data-move="1"]')).disabled =
        i === rows.length - 1
    }
  }

  const move = (row: HTMLElement, to: number) => {
    const from = rows.indexOf(row)
    const target = rows[to]

    if (!target || from === to) return
    rows.splice(from, 1)
    rows.splice(to, 0, row)

    if (from < to) target.after(row)
    else target.before(row)
    boundaries()
    status.textContent = `${row.querySelector("b")?.textContent}, position ${to + 1} of ${rows.length}`
  }

  boundaries()

  list.addEventListener("pointerdown", (event) => {
    const grip =
      event.target instanceof Element ? event.target.closest<HTMLElement>(".co-grip") : null

    const row = grip?.closest<HTMLElement>(".co-order-row")

    if (!grip || !row || event.button !== 0 || !event.isPrimary || save.disabled) return
    event.preventDefault()
    grip.setPointerCapture(event.pointerId)
    const gesture = new AbortController()
    const options = { signal: gesture.signal }
    const from = rows.indexOf(row)
    const height = row.getBoundingClientRect().height
    const scroll = list.scrollTop
    let y = event.clientY
    let to = from
    let frame = 0
    save.disabled = true
    list.classList.add("co-dragging")
    row.classList.add("co-lift")

    const place = () => {
      const offset = y - event.clientY + list.scrollTop - scroll
      const delta = Math.max(-from * height, Math.min((rows.length - 1 - from) * height, offset))
      row.style.transform = `translateY(${delta}px)`
      const index = from + Math.round(delta / height)

      if (index === to) return
      to = index

      for (const [i, other] of rows.entries()) {
        if (other === row) continue
        const shift = i > from && i <= to ? -height : i < from && i >= to ? height : 0
        other.style.transform = `translateY(${shift}px)`
      }
    }

    const follow = () => {
      if (!dialog.open || !dialog.isConnected) return
      const bounds = list.getBoundingClientRect()

      if (y < bounds.top + 28 && y < event.clientY) list.scrollTop -= 8
      else if (y > bounds.bottom - 28 && y > event.clientY) list.scrollTop += 8
      place()
      frame = requestAnimationFrame(follow)
    }

    const finish = (end: Event) => {
      if (end instanceof PointerEvent && end.pointerId !== event.pointerId) return
      gesture.abort()
      cancelAnimationFrame(frame)

      if (end instanceof PointerEvent && end.type === "pointerup") {
        y = end.clientY
        place()
        move(row, to)
      }

      list.classList.remove("co-dragging")
      row.classList.remove("co-lift")

      for (const item of rows) item.style.removeProperty("transform")
      save.disabled = false
    }

    grip.addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerId === event.pointerId) y = e.clientY
      },
      options,
    )
    grip.addEventListener("pointerup", finish, options)
    grip.addEventListener("pointercancel", finish, options)
    grip.addEventListener("lostpointercapture", finish, options)
    dialog.addEventListener("close", finish, options)
    frame = requestAnimationFrame(follow)
  })

  save.addEventListener(
    "click",
    () =>
      void run(save, async () => {
        const ordered = rows.map((row) => required(entries.get(row)))
        await change({ type: "order", ids: ordered.map((entry) => entry.dataset.id) })
        pins.replaceChildren(...ordered)
        dialog.close()
      }),
  )
}
