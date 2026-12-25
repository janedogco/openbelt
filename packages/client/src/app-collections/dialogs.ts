type Collection = {
  id: string
  name: string
  pinned: boolean
  icon: string
  color: string
  apps: string[]
}

type Config = {
  form: string
  colors: Record<string, string>
  icons: Record<string, string>
  words: Record<string, string>
  marks: Record<"search" | "plus" | "x" | "trash" | "check" | "chevronDown" | "folderPlus", string>
}

const { form, colors, icons, words, marks }: Config = JSON.parse(
  document.getElementById("collection-data")?.textContent ?? "{}",
)

export { marks }

const signal = window.openbeltPage?.signal ?? null

const endpoint = "/_collections"

export const change = async (update: object) => {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ form, change: update }),
    signal,
  })

  const result: { error?: string; id: string | null } = await response.json()

  if (!response.ok) throw new Error(result.error || "Couldn't save changes. Try again.")

  document.querySelector(".launcher")?.setAttribute("data-refresh", "")

  try {
    sessionStorage.setItem("collections-changed", String(Date.now()))
  } catch {}

  return result.id
}

const collections = async (): Promise<Collection[]> => {
  const response = await fetch(endpoint, { signal })

  if (!response.ok) throw new Error("Couldn't load collections. Try again.")

  return response.json()
}

export const run = async (button: HTMLButtonElement, action: () => Promise<void>) => {
  if (button.disabled) return
  button.disabled = true

  try {
    await action()
  } catch (error) {
    if (signal?.aborted) return
    const message = error instanceof Error ? error.message : "Couldn't save changes. Try again."
    const alert = button.closest("dialog")?.querySelector<HTMLElement>("[role=alert]")

    if (alert) {
      alert.textContent = message
      alert.hidden = false
    } else window.alert(message)
  } finally {
    button.disabled = false
  }
}

const glyph = (key: string) => `<svg class="icon" viewBox="0 0 24 24">${icons[key] ?? ""}</svg>`

const folder = (
  color: string,
  key: string,
) => `<span class="folderArt" style="--tint:${colors[color]}" aria-hidden="true">
  <span class="folderBack"></span><span class="folderFront">${glyph(key)}</span></span>`

const search = (label: string) =>
  `<label class="find">${marks.search}<input class="input" type="search" autocomplete="off" placeholder="${label}" aria-label="${label}"></label>`

export const sheet = (title: string, content: string, saveLabel: string, extra = "") => {
  const dialog = document.createElement("dialog")
  dialog.className = "sheet overlay co-sheet"
  dialog.setAttribute("aria-label", title)
  dialog.innerHTML = `<div class="co-actions"><h2>${title}</h2><button class="btn btn-ghost btn-square" aria-label="Close" data-close>${marks.x}</button></div>
    ${content}<p class="error" role="alert" hidden></p>
    <div class="co-actions">${extra}<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-submit>${saveLabel}</button></div>`

  for (const button of dialog.querySelectorAll<HTMLButtonElement>("[data-close]"))
    button.addEventListener("click", () => dialog.close())
  dialog.addEventListener("close", () => dialog.remove())
  dialog.addEventListener("keydown", (e) => e.stopPropagation())

  if (dialog.querySelector(".co-order-list")) {
    const heading = required(dialog.querySelector("h2"))
    heading.tabIndex = -1
    heading.autofocus = true
  }

  document.body.append(dialog)
  dialog.showModal()

  if (!dialog.querySelector(".co-add-picker") || matchMedia("(pointer:fine)").matches)
    dialog.querySelector("input")?.focus()
  const save = required(dialog.querySelector<HTMLButtonElement>("[data-submit]"))

  return { dialog, save }
}

const option = (label: string, checked: boolean, handle: (on: boolean) => void, art = "") => {
  const row = document.createElement("label")
  row.className = "co-option"
  row.innerHTML = art
  const name = document.createElement("span")
  name.textContent = label
  const check = document.createElement("input")
  check.type = "checkbox"
  check.checked = checked
  check.addEventListener("change", () => handle(check.checked))
  row.append(name, check)

  return row
}

const picker = `<div class="co-picker">${search("Search apps")}<div class="co-options"></div></div>`

const pickApps = (
  dialog: HTMLDialogElement,
  selected: Set<string>,
  refresh: () => void,
  outsideCollection?: string,
) => {
  const input = required(dialog.querySelector<HTMLInputElement>(".co-picker input"))
  const list = required(dialog.querySelector<HTMLElement>(".co-options"))
  const review = dialog.querySelector<HTMLButtonElement>("[data-review]")
  const summary = dialog.querySelector<HTMLElement>("[data-summary]")
  const choices = new Map<string, HTMLLabelElement>()
  let reviewing = false
  let request = 0

  const sync = () => {
    if (review) {
      review.hidden = !selected.size
      review.textContent = reviewing ? "Back to results" : selected.size + " selected"
    }

    refresh()
  }

  const load = async (from = 0) => {
    const current = ++request

    if (!from) {
      list.scrollTop = 0
      list.textContent = "Loading…"

      if (summary) summary.textContent = ""
    }

    if (reviewing) {
      if (summary) summary.textContent = "Selected apps"
      list.replaceChildren(...choices.values())

      return
    }

    try {
      const params = new URLSearchParams({ grid: "1", q: input.value, from: String(from) })

      if (outsideCollection) params.set("outsideCollection", outsideCollection)
      const response = await fetch("/?" + params, { signal })

      if (!response.ok) throw new Error()
      const page: { html: string; next: number | null; total: number } = await response.json()

      if (current !== request || !dialog.open) return
      const template = document.createElement("template")
      template.innerHTML = page.html

      if (summary)
        summary.textContent = input.value.trim()
          ? page.total.toLocaleString() + (page.total === 1 ? " result" : " results")
          : page.total.toLocaleString() + (page.total === 1 ? " app" : " apps") + " · Recent first"

      if (!from)
        list.textContent = page.total
          ? ""
          : outsideCollection && !input.value.trim()
            ? "All apps added"
            : "No matching apps"
      list.querySelector("button")?.remove()

      for (const card of template.content.querySelectorAll<HTMLElement>(".app[data-app]")) {
        const app = card.dataset.app

        if (!app) continue

        const row = option(card.dataset.title || app, selected.has(app), (on) => {
          if (on) {
            selected.add(app)

            if (review) choices.set(app, row)
          } else {
            selected.delete(app)
            choices.delete(app)

            if (reviewing) {
              reviewing = !!selected.size
              void load()
            }
          }

          sync()
        })

        if (outsideCollection) {
          const art =
            card.querySelector(".picture:not(.wash) img") ?? card.querySelector(".app-tile")

          if (art) row.prepend(art)
        }

        list.append(row)
      }

      const next = page.next

      if (next !== null) {
        const more = document.createElement("button")
        more.className = "btn btn-secondary"
        more.textContent = "Show more"
        more.addEventListener("click", () => {
          more.disabled = true
          void load(next)
        })

        list.append(more)
      }
    } catch {
      if (current === request) list.textContent = "Couldn't load apps. Search again."
    }
  }

  review?.addEventListener("click", () => {
    reviewing = !reviewing
    sync()
    void load()
  })
  input.addEventListener("input", () => {
    reviewing = false
    sync()
    void load()
  })
  void load()
}

const diff = (a: Set<string>, b: Set<string>) => [...a].filter((item) => !b.has(item))

const edit = (item?: Collection, initial: string[] = [], created?: (id: string) => void) => {
  let color = item?.color ?? "blue"
  let key = item?.icon ?? "rocket"
  let automatic = !item
  const original = new Set(item?.apps)
  const selected = new Set(item?.apps ?? initial)

  const { dialog, save } = sheet(
    item ? "Edit collection" : "New collection",
    `
    <div class="co-identity"><span id="co-preview"></span><label>Name<input class="input" placeholder="Collection name" maxlength="80" required></label></div>
    <fieldset><legend>Color</legend><div class="co-swatches">
      ${Object.entries(colors)
        .map(
          ([name, value]) =>
            `<button aria-label="${name}" title="${name}" data-color="${name}" style="--paint:${value}">${marks.check}</button>`,
        )
        .join("")}
    </div></fieldset>
    <fieldset><legend>Icon</legend>${search("Search icons")}<div class="co-icons">
      ${[key, ...Object.keys(icons).filter((name) => name !== key)]
        .map(
          (name) =>
            `<button aria-label="${name}" title="${name}" data-icon="${name}">${glyph(name)}</button>`,
        )
        .join("")}
    </div><p hidden>No matching icons</p></fieldset>
    <details><summary><span></span>${marks.chevronDown}</summary>${picker}</details>`,
    item ? "Save" : "Create",
    item
      ? `<button class="btn btn-ghost btn-square" aria-label="Delete collection" title="Delete collection" data-delete-collection>${marks.trash}</button>`
      : "",
  )

  const name = required(dialog.querySelector<HTMLInputElement>(".co-identity input"))
  name.value = item?.name ?? ""
  const choices = dialog.querySelectorAll<HTMLButtonElement>("[data-color],[data-icon]")

  const preview = () => {
    required(dialog.querySelector<HTMLElement>("#co-preview")).innerHTML = folder(color, key)

    for (const b of choices)
      b.setAttribute("aria-pressed", String(b.dataset.color === color || b.dataset.icon === key))
  }

  for (const b of choices)
    b.addEventListener("click", () => {
      if (b.dataset.icon) {
        key = b.dataset.icon
        automatic = false
      }

      if (b.dataset.color) color = b.dataset.color
      preview()
    })

  name.addEventListener("input", () => {
    name.setCustomValidity("")

    if (!automatic) return
    key =
      name.value
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .map((w) => (Object.hasOwn(words, w) ? words[w] : undefined))
        .find(Boolean) ?? "rocket"
    preview()
  })

  name.addEventListener("keydown", (e) => {
    if (e.key === "Enter") save.click()
  })

  const filter = required(dialog.querySelector<HTMLInputElement>("fieldset input"))
  const grid = required(dialog.querySelector<HTMLElement>(".co-icons"))
  filter.addEventListener("input", () => {
    const q = filter.value.trim().toLowerCase()

    const matches = new Set(
      Object.entries(words)
        .filter(([word]) => word.includes(q))
        .map(([, icon]) => icon),
    )

    for (const button of grid.querySelectorAll<HTMLButtonElement>("button")) {
      const icon = button.dataset.icon ?? ""
      button.hidden = !icon.includes(q) && !matches.has(icon)
    }

    grid.scrollTop = 0
    required(dialog.querySelector<HTMLElement>("fieldset p")).hidden =
      !!grid.querySelector("button:not([hidden])")
  })

  const details = required(dialog.querySelector("details"))

  const refresh = () => {
    required(details.querySelector("span")).textContent = selected.size
      ? `Choose apps (${selected.size})`
      : "Choose apps"
  }

  details.addEventListener(
    "toggle",
    () => {
      if (!details.open) return

      pickApps(dialog, selected, refresh)
      details.scrollIntoView({ block: "nearest" })
    },
    { once: true },
  )

  preview()
  refresh()

  if (item)
    required(dialog.querySelector<HTMLButtonElement>("[data-delete-collection]")).addEventListener(
      "click",
      () => {
        const confirm = sheet(
          "Delete collection?",
          "<p>Your apps will stay in the workspace.</p>",
          "Delete",
        )

        confirm.save.className = "btn btn-delete"
        confirm.save.addEventListener(
          "click",
          () =>
            void run(confirm.save, async () => {
              await change({ type: "delete", id: item.id })
              location.replace("/?collections=1")
            }),
        )
      },
    )

  save.addEventListener(
    "click",
    () =>
      void run(save, async () => {
        if (!name.value.trim()) name.setCustomValidity("Enter a collection name.")

        if (!name.reportValidity()) return

        const id = await change({
          type: "save",
          id: item?.id ?? null,
          name: name.value,
          icon: key,
          color,
          add: diff(selected, original),
          remove: diff(original, selected),
        })

        if (created && id) {
          dialog.close()
          created(id)
        } else location.assign("/?collection=" + id)
      }),
  )
}

export const createCollection = () => edit()

export const manage = async (id: string, appsOnly: boolean) => {
  if (!appsOnly) {
    const item = (await collections()).find((c) => c.id === id)

    if (!item) throw new Error("Collection unavailable. Reload and try again.")

    return edit(item)
  }

  const { dialog, save } = sheet(
    "Add apps",
    `
    <div class="co-picker co-add-picker">
      ${search("Search all apps")}
      <div class="co-actions"><span data-summary aria-live="polite"></span><button class="btn btn-ghost" data-review hidden></button></div>
      <div class="co-options"></div>
    </div>`,
    "Add apps",
  )

  const selected = new Set<string>()
  save.disabled = true
  pickApps(
    dialog,
    selected,
    () => {
      save.disabled = !selected.size
      save.textContent = selected.size
        ? "Add " + selected.size + (selected.size === 1 ? " app" : " apps")
        : "Add apps"
    },
    id,
  )
  save.addEventListener(
    "click",
    () =>
      void run(save, async () => {
        await change({ type: "assign", apps: [...selected], add: [id], remove: [] })
        location.reload()
      }),
  )
}

export const assign = async (apps: string[], stay = false) => {
  const items = await collections()

  const { dialog, save } = sheet(
    stay ? "Add to collection" : "Add to collections",
    `${search("Search")}<div class="co-options"></div><p hidden></p>`,
    "Save",
    `<button class="btn btn-secondary" data-create>${marks.plus}New</button>`,
  )

  const add = new Set<string>()
  const remove = new Set<string>()
  const list = required(dialog.querySelector<HTMLElement>(".co-options"))
  const filter = required(dialog.querySelector<HTMLInputElement>("input"))
  const empty = required(dialog.querySelector("p"))

  const show = () => {
    for (const row of list.querySelectorAll("label"))
      row.hidden = !row.textContent.toLowerCase().includes(filter.value.trim().toLowerCase())
    empty.hidden = !!list.querySelector("label:not([hidden])")
    empty.textContent = list.childElementCount
      ? "No matching collections"
      : "No collections yet. Choose New to create one."
  }

  const append = (c: Collection) => {
    const members = new Set(c.apps)
    const included = apps.filter((app) => members.has(app)).length

    const row = option(
      c.name,
      included === apps.length,
      (on) => {
        add.delete(c.id)
        remove.delete(c.id)

        if (on && included !== apps.length) add.add(c.id)

        if (!on && included) remove.add(c.id)
      },
      folder(c.color, c.icon),
    )

    required(row.querySelector("input")).indeterminate = included > 0 && included < apps.length
    list.append(row)
  }

  for (const c of items) append(c)
  show()
  filter.addEventListener("input", show)
  required(dialog.querySelector<HTMLButtonElement>("[data-create]")).addEventListener("click", () =>
    edit(undefined, apps, () => {
      if (add.size === 0 && remove.size === 0) {
        dialog.close()

        if (!stay) location.reload()
      } else
        void run(save, async () => {
          const fresh = await collections()

          for (const item of fresh)
            if (!items.some((c) => c.id === item.id)) {
              append(item)
              items.push(item)
            }

          filter.value = ""
          show()
        })
    }),
  )
  save.addEventListener(
    "click",
    () =>
      void run(save, async () => {
        await change({ type: "assign", apps, add: [...add], remove: [...remove] })
        dialog.close()

        if (!stay) location.reload()
      }),
  )
}

export function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing collection control")

  return value
}
