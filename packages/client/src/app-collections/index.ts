import { reorderPins } from "./order.ts"
import { required, assign, change, createCollection, manage, marks, run } from "./dialogs.ts"

const life = window.openbeltPage?.signal

document.addEventListener(
  "click",
  (event) => {
    const button =
      event.target instanceof Element ? event.target.closest("#launch-collections") : null

    if (button instanceof HTMLButtonElement)
      void run(button, () => assign([required(button.dataset.app)], true))
  },
  life ? { signal: life } : {},
)

const search = document.querySelector<HTMLInputElement>("#co-search")

const find = search?.closest(".co-find")

const back = document.querySelector(".co-back")

const bar = document.querySelector(".ob-bar-left")

const heading = back?.nextElementSibling

if (back && bar && heading) {
  const phone = matchMedia("(max-width: 740px)")

  const layout = () => {
    if (phone.matches) {
      bar.append(back)

      if (find) {
        bar.after(find)
        find.classList.add("library-head")
        find.classList.toggle("searching", Boolean(search?.value))
      }
    } else {
      heading.before(back)

      if (find) {
        find.classList.remove("library-head", "searching")
        heading.querySelector("#co-new")?.before(find)
      }
    }
  }

  layout()
  phone.addEventListener("change", layout, life ? { signal: life } : {})
}

const create = document.getElementById("co-new")

if (create) create.addEventListener("click", createCollection)

const current = document.querySelector<HTMLElement>("[data-current-collection]")?.dataset
  .currentCollection

if (current)
  for (const b of document.querySelectorAll<HTMLButtonElement>("#co-edit,[data-add-apps]")) {
    b.addEventListener("click", (event) => {
      if (event.detail === 0 && b.closest("#co-menu"))
        document.getElementById("co-more")?.focus({ preventScroll: true })
      void run(b, () => manage(current, b.hasAttribute("data-add-apps")))
    })
  }

const fold = document.querySelector<HTMLButtonElement>("#co-fold")

const pins = document.getElementById("co-pinned")

const expand = (show: boolean) => {
  if (!fold || !pins) return
  pins.hidden = !show
  fold.setAttribute("aria-expanded", String(show))
}

if (fold && pins) {
  const key = "folded-" + pins.className

  try {
    expand(sessionStorage.getItem(key) !== "yes")
  } catch {}

  fold.addEventListener("click", () => {
    expand(!!pins.hidden)

    try {
      sessionStorage.setItem(key, pins.hidden ? "yes" : "no")
    } catch {}
  })
}

const reorder = document.querySelector<HTMLButtonElement>("#co-reorder")

const rest = document.getElementById("co-rest")

const refreshGroups = () => {
  if (!search || !pins || !rest || !reorder) return
  const q = search.value.trim().toLowerCase()

  if (q) expand(true)

  const filter = (list: HTMLElement) => {
    let visible = 0

    for (const row of list.querySelectorAll<HTMLElement>(".co-entry")) {
      row.hidden = !row.querySelector("b")?.textContent.toLowerCase().includes(q)

      if (!row.hidden) visible++
    }

    required(list.closest<HTMLElement>(".co-group")).hidden = visible === 0

    return visible
  }

  const pinned = filter(pins)
  const others = filter(rest)
  required(document.getElementById("co-count")).textContent = String(others)
  required(document.getElementById("co-rest-title")).textContent = pins.childElementCount
    ? "Other collections"
    : "All collections"
  required(document.getElementById("co-missing")).hidden = pinned + others > 0
  reorder.hidden = !!q || pins.childElementCount < 2
}

if (search && find) {
  const open = required(find.querySelector<HTMLButtonElement>("#library-search"))
  let position = 0
  open.addEventListener("click", () => {
    position = window.scrollY
    find.classList.add("searching")
    search.focus({ preventScroll: true })
  })
  search.addEventListener("input", () => {
    refreshGroups()

    if (find.classList.contains("searching")) window.scrollTo(0, 0)
  })
  find.querySelector("#library-cancel")?.addEventListener("click", () => {
    search.value = ""
    refreshGroups()
    find.classList.remove("searching")
    open.focus({ preventScroll: true })
    window.scrollTo(0, position)
  })
}

if (reorder && pins) reorder.addEventListener("click", () => reorderPins(pins))

const moveCollection = (row: HTMLElement, pinned: boolean) => {
  if (!pins || !rest) return

  if (pinned) {
    pins.append(row)
  } else {
    const key = (entry: Element) =>
      required(entry.querySelector("b")).textContent.normalize().toLowerCase()

    const name = key(row)
    const next = Array.from(rest.children).find((entry) => key(entry) > name)
    rest.insertBefore(row, next ?? null)
  }

  refreshGroups()
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-pin-collection]")) {
  button.addEventListener("click", () => {
    const pinned = button.getAttribute("aria-pressed") !== "true"
    const focused = button.matches(":focus-visible")
    void run(button, async () => {
      await change({ type: "pin", id: button.dataset.pinCollection, pinned })
      button.setAttribute("aria-pressed", String(pinned))
      const label = button.querySelector("span")

      if (label) {
        label.textContent = pinned ? "Unstar collection" : "Star collection"

        return
      }

      button.title = pinned ? "Unstar" : "Star"
      button.setAttribute("aria-label", button.title + " " + button.dataset.name)
      const row = button.closest<HTMLElement>(".co-entry")

      if (row) moveCollection(row, pinned)
    }).finally(() => {
      if (focused && document.activeElement === document.body) button.focus({ preventScroll: true })
    })
  })
}

const grid = document.getElementById("grid")

const select = document.querySelector<HTMLButtonElement>("#co-select")

if (select && grid) {
  const chosen = new Set<string>()
  const add = document.createElement("button")
  add.className = "btn btn-primary"
  add.hidden = true

  const status = current ? null : document.createElement("span")

  if (status) {
    status.className = "co-sel-status"
    status.setAttribute("aria-live", "polite")
    status.hidden = true
    add.innerHTML = `${marks.folderPlus}<span>Add to collection</span>`
  }

  const tools = document.getElementById("co-tools")
  const bulk = document.getElementById("co-bulk")

  const cancel = document.getElementById("co-cancel")

  ;(cancel ?? select).before(...(status ? [status, add] : [add]))

  const update = () => {
    if (current) add.textContent = `Remove (${chosen.size})`

    if (status) {
      status.textContent = chosen.size ? `${chosen.size} selected` : "Select apps"
      status.classList.toggle("is-empty", !chosen.size)
    }

    add.disabled = !chosen.size

    for (const card of grid.querySelectorAll<HTMLElement>(".app[data-app]")) {
      const checked = chosen.has(required(card.dataset.app))
      card.classList.toggle("co-chosen", checked)
      const cover = card.querySelector("a.cover")

      if (!add.hidden) {
        cover?.setAttribute("role", "checkbox")
        cover?.setAttribute("aria-checked", String(checked))
        cover?.setAttribute("aria-label", "Select " + card.dataset.title)
      } else {
        cover?.removeAttribute("role")
        cover?.removeAttribute("aria-checked")
        cover?.setAttribute("aria-label", "Open " + card.dataset.title)
      }
    }
  }

  const observer = new MutationObserver(update)
  life?.addEventListener("abort", () => observer.disconnect())

  const toggleSelection = () => {
    add.hidden = !add.hidden

    if (status) status.hidden = add.hidden

    if (tools && bulk && cancel) {
      tools.hidden = !add.hidden
      bulk.hidden = add.hidden
      const focus = add.hidden ? document.getElementById("co-more") : cancel
      focus?.focus({ preventScroll: true })
    } else {
      const label = select.querySelector("span")

      if (label) label.textContent = add.hidden ? "Select" : "Cancel"
      else select.textContent = add.hidden ? "Select" : "Cancel"

      select.classList.toggle("btn-secondary", !add.hidden)
      select.classList.toggle("btn-ghost", add.hidden)
    }

    grid.classList.toggle("co-selecting", !add.hidden)

    if (add.hidden) observer.disconnect()
    else observer.observe(grid, { childList: true })
    chosen.clear()
    update()
  }

  select.addEventListener("click", toggleSelection)
  cancel?.addEventListener("click", toggleSelection)

  grid.addEventListener(
    "click",
    (e) => {
      const app =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>("[data-app]")?.dataset.app
          : undefined

      if (!app || add.hidden) return
      e.preventDefault()
      e.stopPropagation()

      if (chosen.has(app)) chosen.delete(app)
      else chosen.add(app)
      update()
    },
    true,
  )
  grid.addEventListener("keydown", (e) => {
    if (e.key === " " && !add.hidden && e.target instanceof HTMLAnchorElement) {
      e.preventDefault()
      e.target.click()
    }
  })

  add.addEventListener(
    "click",
    () =>
      void run(add, async () => {
        if (!current) return assign([...chosen])
        await change({ type: "assign", apps: [...chosen], add: [], remove: [current] })
        location.reload()
      }),
  )
  let dragged: string | undefined
  grid.addEventListener("dragstart", (e) => {
    dragged =
      e.target instanceof Element
        ? e.target.closest<HTMLElement>("[data-app]")?.dataset.app
        : undefined

    if (dragged && e.dataTransfer) e.dataTransfer.effectAllowed = "copy"
  })

  grid.addEventListener("dragend", () => {
    dragged = undefined
  })

  for (const card of document.querySelectorAll<HTMLElement>(".co-card")) {
    card.addEventListener("dragover", (e) => {
      if (!dragged) return
      e.preventDefault()
      card.classList.add("co-over")
    })

    card.addEventListener("dragleave", () => card.classList.remove("co-over"))
    card.addEventListener("drop", (e) => {
      if (!dragged) return
      e.preventDefault()
      card.classList.remove("co-over")
      const apps = chosen.has(dragged) ? [...chosen] : [dragged]
      void run(select, async () => {
        await change({ type: "assign", apps, add: [card.dataset.collection], remove: [] })
        location.reload()
      })
    })
  }
}

if (matchMedia("(hover:hover) and (pointer:fine)").matches) {
  for (const card of document.querySelectorAll<HTMLElement>(".co-link"))
    card.addEventListener("pointerenter", () => {
      for (const image of card.querySelectorAll<HTMLImageElement>("img[data-shot]")) {
        const dark = getComputedStyle(document.documentElement).colorScheme === "dark"
        image.src = image.dataset.shot + (dark ? "&theme=dark" : "")
        image.addEventListener("error", () => image.parentElement?.remove())
      }
    })
}

if (!document.querySelector(".launcher")) {
  try {
    const version = sessionStorage.getItem("collections-changed")
    window.addEventListener(
      "pageshow",
      (e) => {
        if (e.persisted && version !== sessionStorage.getItem("collections-changed"))
          location.reload()
      },
      life ? { signal: life } : {},
    )
  } catch {}
}
