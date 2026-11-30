import { previewPath, SDK_VERSION, theme } from "./env.js"

/**
 * @typedef {{
 *   version?: string
 *   from?: string
 *   changed?: string[]
 *   pages?: Record<string, { before: string; after: string }>
 * }} DeployMessage
 */

export const autoUpdateEnabled = () => globalThis.__openbelt?.autoUpdate !== false

/** @type {{ version: string; message: DeployMessage | null } | null} */
let pendingUpdate = null

/** @type {string | null} */
let dismissedUpdate = null

/** @type {{ host: HTMLElement; close: () => void } | null} */
let updateToast = null

const closeUpdateToast = () => {
  if (!updateToast) return

  updateToast.close()
  updateToast = null
}

/**
 * @param {string} version
 * @param {DeployMessage | null} message
 */
export const showUpdateToast = (version, message) => {
  pendingUpdate = { version, message }

  if (dismissedUpdate === version) return

  if (!document.body) {
    addEventListener(
      "DOMContentLoaded",
      () => {
        if (pendingUpdate) showUpdateToast(pendingUpdate.version, pendingUpdate.message)
      },
      { once: true },
    )

    return
  }

  if (updateToast) return

  const host = document.createElement("openbelt-update")
  const root = host.attachShadow({ mode: "open" })

  const syncTheme = () => {
    host.dataset.theme = theme.current
  }

  const style = document.createElement("style")

  style.textContent = __SHEET_CSS__
  const toast = document.createElement("aside")

  toast.className = "toast toast-status"
  toast.setAttribute("role", "status")
  toast.innerHTML = __UPDATE_ICON__
  const title = document.createElement("span")

  title.className = "toast-title"
  title.textContent = "Update available"
  const actions = document.createElement("div")

  actions.className = "toast-actions"
  const later = document.createElement("button")

  later.type = "button"
  later.className = "btn btn-ghost"
  later.textContent = "Later"
  const reload = document.createElement("button")

  reload.type = "button"
  reload.className = "btn btn-primary"
  reload.textContent = "Reload"

  const close = () => {
    removeEventListener("openbelt:theme", syncTheme)
    host.remove()

    if (updateToast && updateToast.host === host) updateToast = null
  }

  later.addEventListener("click", () => {
    dismissedUpdate = pendingUpdate ? pendingUpdate.version : version
    close()
  })
  reload.addEventListener("click", () => {
    reload.disabled = true
    later.disabled = true
    reload.setAttribute("aria-busy", "true")
    location.reload()
  })
  actions.append(reload, later)
  toast.append(title, actions)
  root.append(style, toast)
  syncTheme()
  addEventListener("openbelt:theme", syncTheme)
  document.body.append(host)
  updateToast = { host, close }
}

addEventListener("openbelt:autoUpdate", (event) => {
  const detail = /** @type {CustomEvent<boolean>} */ (event).detail

  if (!detail || pendingUpdate === null) return

  const next = pendingUpdate

  pendingUpdate = null
  dismissedUpdate = null
  closeUpdateToast()

  if (next.message) deployed(next.message)
  else location.reload()
})

export const reloadForNewSdk = async () => {
  const health = await fetch("/_health", { cache: "no-store" }).then(
    (r) => (r.ok ? r.json() : null),
    () => null,
  )

  const served = health?.sdk

  if (served === undefined || served === SDK_VERSION) return

  if (!autoUpdateEnabled()) {
    showUpdateToast("sdk:" + served, null)

    return
  }

  try {
    if (sessionStorage.getItem("openbelt-sdk-reload") === served) return

    sessionStorage.setItem("openbelt-sdk-reload", served)
  } catch {
    return
  }

  location.reload()
}

// A deploy that changed only this page's linked stylesheets, or only the text of elements with an id in its HTML, is applied in
// place, keeping what was typed, the scripts' state and the scroll. Anything else (scripts, structure, other files, a page that
// isn't on the version the deploy replaced) reloads. The deploy's message carries the changed files and the page's text before and after.
/** @param {string} url */
const fileOf = (url) =>
  decodeURIComponent(new URL(url, location.href).pathname.slice(previewPath.length + 1))

const pageFile = () => {
  const file = fileOf(location.href)

  return file === "" || file.endsWith("/") ? file + "index.html" : file
}

/** @param {string} html */
const parsed = (html) => new DOMParser().parseFromString(html, "text/html").documentElement

/** @param {Element} element */
const textOnly = (element) =>
  [...element.childNodes].every((node) => node.nodeType === Node.TEXT_NODE)

// Fills patches with the changes from before to after this page can make itself; false when one can't be made in place.
/**
 * @param {Node} before
 * @param {Node} after
 * @param {Array<() => void>} patches
 * @returns {boolean}
 */
const patchable = (before, after, patches) => {
  if (before.nodeType !== after.nodeType) return false

  if (before.nodeType === Node.COMMENT_NODE) return true

  if (before.nodeType === Node.TEXT_NODE)
    return /** @type {Text} */ (before).data === /** @type {Text} */ (after).data

  if (before.nodeType !== Node.ELEMENT_NODE) return true

  const beforeEl = /** @type {Element} */ (before)
  const afterEl = /** @type {Element} */ (after)

  if (
    beforeEl.localName !== afterEl.localName ||
    beforeEl.attributes.length !== afterEl.attributes.length
  )
    return false

  for (const attribute of beforeEl.attributes)
    if (afterEl.getAttribute(attribute.name) !== attribute.value) return false

  if (beforeEl.textContent !== afterEl.textContent && textOnly(beforeEl) && textOnly(afterEl)) {
    if (beforeEl.localName === "script") return false

    const live =
      beforeEl.localName === "style"
        ? [...document.querySelectorAll("style")].find(
            (style) => style.textContent === beforeEl.textContent,
          )
        : beforeEl.localName === "title"
          ? document.querySelector("title")
          : beforeEl.id && document.getElementById(beforeEl.id)

    if (!live || live.textContent !== beforeEl.textContent) return false

    patches.push(() => {
      live.textContent = afterEl.textContent
    })

    return true
  }

  if (beforeEl.childNodes.length !== afterEl.childNodes.length) return false

  return [...beforeEl.childNodes].every((child, i) => {
    const nextChild = afterEl.childNodes[i]

    return nextChild !== undefined && patchable(child, nextChild, patches)
  })
}

/** @param {DeployMessage} message */
const patchedInPlace = async ({ version, from, changed, pages }) => {
  const ownHandle = globalThis.__openbelt

  if (
    ownHandle?.version === undefined ||
    ownHandle.version !== from ||
    !Array.isArray(changed) ||
    version === undefined
  )
    return false

  const page = pageFile()

  const sheets = /** @type {HTMLLinkElement[]} */ ([
    ...document.querySelectorAll('link[rel="stylesheet"]'),
  ]).filter(
    (link) => new URL(link.href).origin === location.origin && changed.includes(fileOf(link.href)),
  )

  if (changed.some((path) => path !== page && !sheets.some((link) => fileOf(link.href) === path)))
    return false

  /** @type {Array<() => void>} */
  const patches = []

  if (changed.includes(page)) {
    const text = pages?.[page]

    if (!text || !patchable(parsed(text.before), parsed(text.after), patches)) return false
  }

  // The new stylesheet loads beside the old one, which goes once it has: no flash of an unstyled page.
  await Promise.all(
    sheets.map(
      (link) =>
        new Promise((resolve, reject) => {
          const fresh = /** @type {HTMLLinkElement} */ (link.cloneNode())
          const url = new URL(link.href)

          url.search = "?v=" + encodeURIComponent(version)
          fresh.href = url.href
          fresh.addEventListener("load", () => {
            link.remove()
            resolve(undefined)
          })
          fresh.addEventListener("error", reject)
          link.after(fresh)
        }),
    ),
  )

  for (const patch of patches) patch()

  ownHandle.version = version

  return true
}

/** @type {Promise<unknown>} */
let deploys = Promise.resolve()

/** @param {DeployMessage} message */
export const deployed = (message) => {
  if (message.version != null && !autoUpdateEnabled()) {
    showUpdateToast(message.version, message)

    return
  }

  deploys = deploys
    .then(() => patchedInPlace(message))
    .then(
      (patched) => {
        if (!patched) location.reload()

        return undefined
      },
      () => location.reload(),
    )
}
