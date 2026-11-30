/**
 * @typedef {{
 *   readonly app: string
 *   readonly title?: string | null
 *   readonly access: string
 *   readonly form: string | null
 *   readonly workspace: string
 *   readonly icons: Record<string, string>
 * }} PanelConfig
 *
 * @typedef {{
 *   open: boolean
 *   nav: Array<string>
 *   data: any
 *   error: string | null
 *   saving: boolean
 *   busy: string | null
 *   installingDevice: string | null
 *   failedDevice: string | null
 *   saveError: string | null
 *   copied: string | null
 *   range: string
 *   everyone: boolean
 *   notify: { state: string; on: boolean; blocked: boolean } | null
 *   notifying: boolean
 *   updating: boolean
 *   installing: boolean
 *   installed: boolean
 *   share: boolean
 *   vis: boolean
 *   pending: string | null
 *   secrets: { found: Array<{ kind: string; file: string; line: number; excerpt: string }>; prompt: string } | null
 *   prompted: boolean
 *   fresh: boolean
 *   flash: boolean
 *   seen: string | null
 *   seeing: boolean
 *   making: boolean
 *   made: { label: string; was: string | null } | null
 *   versionError: string | null
 * }} PanelState
 *
 * @typedef {{
 *   readonly device: string
 *   readonly name: string
 *   readonly platform: string
 *   readonly workspaces: Array<string>
 * }} LocalHost
 *
 * @typedef {{
 *   readonly config: PanelConfig
 *   readonly icons: Record<string, string>
 *   readonly state: PanelState
 *   readonly manage: boolean
 *   readonly mobile: boolean
 *   readonly narrow: MediaQueryList
 *   readonly viewMeta: Record<string, { icon: string; title: string; value: string; sub: string }>
 *   readonly titles: Record<string, { id: string; icon: string; title: string }>
 *   readonly chev: string
 *   readonly back: string
 *   readonly close: string
 *   readonly frame: HTMLElement
 *   readonly inner: HTMLIFrameElement
 *   readonly bar: HTMLDivElement
 *   readonly render: () => void
 *   readonly load: () => Promise<void>
 * }} PanelContext
 */

/** @returns {PanelState} */
export const createState = () => ({
  open: false,
  nav: [],
  data: null,
  error: null,
  saving: false,
  busy: null,
  installingDevice: null,
  failedDevice: null,
  saveError: null,
  copied: null,
  range: "30",
  everyone: false,
  notify: null,
  notifying: false,
  updating: false,
  installing: false,
  installed: false,
  share: false,
  vis: false,
  pending: null,
  secrets: null,
  prompted: false,
  fresh: false,
  flash: false,
  seen: null,
  seeing: false,
  making: false,
  made: null,
  versionError: null,
})

export const detectMobile = () => {
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)

  return ios || /Android/.test(navigator.userAgent)
}

/** @param {string} workspace */
export const buildViewMeta = (workspace) => {
  /** @type {Record<string, { icon: string; title: string; value: string; sub: string }>} */
  const view = {
    private: {
      icon: "lock",
      title: "Private",
      value: "Private",
      sub: "Only you and workspace admins",
    },
    workspace: {
      icon: "building",
      title: "Workspace",
      value: "Workspace",
      sub: "Anyone with a link and in the " + workspace + " workspace",
    },
    public: {
      icon: "globe",
      title: "Public",
      value: "Public",
      sub: "Anyone with the link, no sign-in",
    },
  }

  return view
}

/** @param {boolean} manage */
export const buildTitles = (manage) => {
  const pages = [
    { id: "about", icon: "info", title: "About" },
    { id: "stats", icon: "stats", title: "Stats", manage: true },
    { id: "history", icon: "history", title: "History", manage: true },
    { id: "data", icon: "data", title: "Data", manage: true },
    { id: "logs", icon: "logs", title: "Logs", manage: true },
  ].filter((p) => manage || !p.manage)

  /** @type {Record<string, { id: string; icon: string; title: string }>} */
  const titles = {
    visitors: { id: "visitors", icon: "data", title: "What visitors can use" },
    remixes: { id: "remixes", icon: "remix", title: "Remixes" },
    devices: { id: "devices", icon: "laptop", title: "Devices" },
  }

  for (const p of pages) titles[p.id] = p

  return titles
}

export const OPS = [
  ["read", "Read"],
  ["create", "Add"],
  ["update", "Edit"],
  ["delete", "Delete"],
]

/** @type {Record<string, string>} */
const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }

/** @param {unknown} s */
export const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => entities[c] ?? c)

/** @type {Array<[Intl.RelativeTimeFormatUnit, number]>} */
const units = [
  ["year", 31536000],
  ["month", 2592000],
  ["week", 604800],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
]

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })

/** @param {string | undefined | null} iso */
export const ago = (iso) => {
  if (!iso) return ""

  const s = (new Date(iso).getTime() - Date.now()) / 1000

  for (const [u, n] of units) {
    if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u)
  }

  return "just now"
}

/** @param {string | undefined | null} iso */
export const day = (iso) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : ""

/** @param {string} iso */
export const when = (iso) => {
  const at = new Date(iso)
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

  const days = Math.round(
    (new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5,
  )

  if (days === 0) return "Today, " + time

  if (days === 1) return "Yesterday, " + time

  return (
    at.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: at.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    }) +
    ", " +
    time
  )
}

/** @param {PanelState} state */
export const errorsOf = (state) =>
  state.data && state.data.details
    ? state.data.details.logs.filter((/** @type {{ level: string }} */ l) => l.level === "error")
        .length
    : 0

/**
 * @param {PanelState} state
 * @param {string} id
 */
export const valueOf = (state, id) => {
  const d = state.data

  if (!d) return ""

  if (id === "about") return d.live ? "Live " + esc(ago(d.live.at)) : "Not live yet"

  if (id === "remixes") return String(d.remixes.count)

  if (id === "devices") {
    const on = d.devices.filter(
      (/** @type {{ install?: { want: boolean; state: string } | null }} */ c) =>
        c.install && c.install.want && c.install.state === "installed",
    )

    return on.length === 0
      ? ""
      : on.length === 1
        ? "On " + esc(on[0].name)
        : "On " + on.length + " computers"
  }

  if (id === "history") {
    return d.details.versions.length + (d.details.versions.length === 1 ? " version" : " versions")
  }

  if (id === "data") {
    return (
      d.details.collections.length +
      (d.details.collections.length === 1 ? " collection" : " collections")
    )
  }

  if (id === "stats") {
    const p = d.details.usage.windows["7"].people

    return p ? p + (p === 1 ? " person" : " people") + " this week" : "No opens this week"
  }

  if (id === "logs") {
    const count = errorsOf(state)

    return count
      ? count + (count === 1 ? " error" : " errors")
      : '<span class="okdot"></span>No errors'
  }

  return ""
}

/** @param {PanelContext} ctx */
export const appLabelOf = (ctx) =>
  (ctx.state.data && ctx.state.data.title) || ctx.config.title || ctx.config.app

/** @param {PanelContext} ctx */
export const appTileOf = (ctx) => {
  const d = ctx.state.data

  return (
    '<div class="app-tile" style="--tile:' +
    esc(d ? d.color : "var(--openbelt-color-muted)") +
    '">' +
    (d && d.icon ? d.icon : esc(appLabelOf(ctx).slice(0, 1))) +
    "</div>"
  )
}

/**
 * @param {PanelContext} ctx
 * @param {string} url
 * @param {string} key
 */
export const copyButton = (ctx, url, key) =>
  '<button class="btn btn-secondary" data-act="copy" data-url="' +
  esc(url) +
  '" data-key="' +
  key +
  '">' +
  ctx.icons.copy +
  (ctx.state.copied === key ? "Copied" : ctx.state.fresh ? "Copy new link" : "Copy") +
  "</button>"

/**
 * @param {PanelState} state
 * @param {string} v
 */
export const versionOf = (state, v) =>
  state.data && state.data.details
    ? state.data.details.versions.find((/** @type {{ version: string }} */ x) => x.version === v)
    : undefined
