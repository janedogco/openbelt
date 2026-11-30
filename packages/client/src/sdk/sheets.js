import { previewPath } from "./env.js"

// Connection consent / sign-in sheet shown in a closed shadow root when a tool or AI call needs viewer approval.
const LABELS = __CONNECTION_LABELS__

/** @param {string} name */
const labelOf = (name) => LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1)

/** @type {Set<string>} */
const sheetShown = new Set()

// One sheet per page: it names every account this app still needs the viewer to review (tools.list()), the refused one first.
/** @param {{ tool?: string; code?: string | null; url?: string | null; message?: string }} error */
export const showSheet = async (error) => {
  const connectionName = error.tool ? (error.tool.split(".")[0] ?? "") : ""

  if (!error.url || sheetShown.size > 0 || !document.body) return

  sheetShown.add(connectionName || "__account__")

  let titleText
  let buttonText = "Review"

  if (connectionName === "ai" || connectionName === "chatgpt") {
    titleText = "This app wants to use an AI provider"
    buttonText = "Connect"
  } else {
    let listed = null

    try {
      const res = await fetch(previewPath + "/_tools", { credentials: "same-origin" })

      if (res.ok) listed = await res.json()
    } catch {}

    /** @type {string[]} */
    const waiting = []

    for (const t of (listed && listed.tools) || []) {
      if (t.code === "needs_token" || t.code === "needs_consent") {
        const part = String(t.tool).split(".")[0]

        if (part) waiting.push(part)
      }
    }

    const names = [...new Set([...(connectionName ? [connectionName] : []), ...waiting])]

    if (names.length === 0) {
      titleText = "This app wants to connect an account"
      buttonText = "Connect"
    } else {
      const labels = names.map(labelOf)

      const accounts =
        labels.length === 1
          ? labels[0]
          : labels.slice(0, -1).join(", ") + " and " + labels[labels.length - 1]

      titleText = "This app wants to use your " + accounts
    }
  }

  const host = document.createElement("openbelt-sheet")
  const root = host.attachShadow({ mode: "closed" })

  /**
   * @template {keyof HTMLElementTagNameMap} K
   * @param {K} tag
   * @param {string} className
   * @param {string} [text]
   * @returns {HTMLElementTagNameMap[K]}
   */
  const el = (tag, className, text) => {
    const node = document.createElement(tag)

    if (className) node.className = className

    if (text) node.textContent = text

    return node
  }

  const style = el("style", "", __SHEET_CSS__)
  const sheet = el("div", "toast")
  const brand = el("div", "toast-brand")
  const title = el("h2", "toast-title", titleText)
  const scrim = el("div", "scrim")
  const actions = el("div", "toast-actions")
  const go = el("a", "btn btn-primary", buttonText)
  const later = el("button", "btn btn-ghost", "Not now")

  sheet.setAttribute("role", "dialog")
  sheet.setAttribute("aria-modal", "true")
  sheet.tabIndex = -1
  sheet.setAttribute("aria-label", title.textContent ?? "")
  scrim.setAttribute("aria-hidden", "true")
  brand.innerHTML = __OPENBELT_WORDMARK__
  go.href = error.url
  go.target = "_top"
  go.rel = "noopener"
  later.type = "button"

  const close = () => {
    host.remove()
    removeEventListener("keydown", onKey, true)
  }

  /** @param {KeyboardEvent} e */
  const onKey = (e) => {
    if (e.key === "Escape") close()
  }

  // Following the link leaves the page: the button shows it's on its way.
  go.addEventListener("click", () => go.setAttribute("aria-busy", "true"))
  later.addEventListener("click", close)
  scrim.addEventListener("click", close)
  addEventListener("keydown", onKey, true)
  actions.append(go, later)
  sheet.append(brand, title, actions)
  root.append(style, scrim, sheet)
  document.body.append(host)
  requestAnimationFrame(() => scrim.classList.add("open"))
  sheet.focus({ preventScroll: true })
}
