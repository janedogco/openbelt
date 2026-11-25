import { PWA_HEAD } from "./pwa.ts"
import { THEME_SCRIPT } from "./theme.ts"
import baseCss from "../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../brand/css/components.css" with { type: "text" }
import tokensCss from "../../../brand/css/tokens.css" with { type: "text" }
import logoCss from "../../../brand/css/logo.css" with { type: "text" }
import wordmarkSvg from "../../../brand/logo/openbelt.svg" with { type: "text" }
import { AVATAR_CSS, tintStyle } from "./colors.ts"
import { appPath } from "./model.ts"
import type { Inside } from "./starters.ts"
import type { Sort } from "./directory.ts"
import { AGENT_MARK_CSS, AGENTS, agentMark } from "./agents.ts"
import { CATALOG } from "./providers.ts"
import { PALETTE_CSS, PALETTE_ICONS, paletteJs, type PaletteApp } from "./palette.ts"

export type Card = {
  readonly name: string
  readonly description: string
  readonly owner: string
  readonly created: string
  readonly updated: string | null
  readonly shot: string | null
  /** The tint behind its picture, as CSS: its own colour or its name's (colors.ts). */
  readonly color: string
  /** Its Lucide icon's `<svg>` (app-icons.ts), or null for its first letter. */
  readonly icon: string | null
  readonly coming: boolean
  /** Whether the workspace's directory has the app's entry yet (an app deployed before it is asked for it soon after). */
  readonly entered: boolean
  /** Whether the viewer may delete it: its owner or a workspace admin (the workspace checks again when asked). */
  readonly manage: boolean
  /** How many people opened it in the last 90 days. */
  readonly people: number
}

/** What the home page shows: one page of the apps asked for, out of `total`; `next` is where the next page starts. */
type Gallery = {
  readonly cards: ReadonlyArray<Card>
  readonly total: number
  readonly next: number | null
  /** Where this page starts in the list: only the first page features its newest app. */
  readonly from: number
  readonly recent: ReadonlyArray<Card>
  /** The apps the viewer opened last, newest first, each with when (ISO): Jump back in. */
  readonly jump: ReadonlyArray<{ readonly card: Card; readonly opened: string }>
  readonly q: string
  readonly sort: Sort
  /** Today's Most used: the apps the most people opened. */
  readonly popular: ReadonlyArray<Card>
  /** Today's New: the newest apps made. */
  readonly newest: ReadonlyArray<Card>
}

type Home = {
  /** While an admin views the workspace as someone (View as): the band that says who. */
  readonly band: string
  readonly workspace: string
  readonly workspaceOrigin: string
  readonly switcher: string
  /** Workspaces the signed-in viewer can switch to from the unified top menu. */
  readonly workspaces?: ReadonlyArray<WorkspaceChoice> | undefined
  /** Where the workspace's icon is shown from; null, its first letter stands in. */
  readonly icon: string | null
  /** The MCP address an agent signs in to by itself from here (the Connect dialog's one command). */
  readonly mcp: string
  readonly viewer: {
    readonly email: string
    readonly name: string
    /** Where their picture is shown from (people.ts avatarPath); null or missing, their initials stand in. */
    readonly avatar?: string | null | undefined
  } | null
  /** The viewer's form token for this host, sent with a delete; null signed out. */
  readonly form: string | null
  readonly signOut: boolean
  readonly gallery: Gallery
  /** People who asked to join and aren't invited yet, shown to an admin. */
  readonly asks: ReadonlyArray<string>
  /** Which page: Today, Apps (every app, or only the viewer's with `mine`), or the starter apps anyone can add. */
  readonly tab: "today" | "apps" | "starters"
  readonly mine: boolean
  readonly admin: boolean
  /** Open the Change sheet for this app as the page loads (?change=<app>, from Change on its store page or panel). */
  readonly changing: string | null
  /** On Starters, the starter whose page is open (?starter=), or null for them all. */
  readonly starter: string | null
  /** Every starter app (starters.ts), in order: Yours lists the first few not added beside Just updated, Starters all of them. */
  readonly starters: ReadonlyArray<StarterCard>
  /** Pinned apps, recent apps and nav counts for the workspace sidebar. */
  readonly sidebar: SidebarData
}

/** One app row inside the workspace sidebar (Pinned or Recent). */
export type SidebarItem = {
  readonly name: string
  readonly color: string
  /** Its Lucide icon's `<svg>` (app-icons.ts), or null for its first letter. */
  readonly icon: string | null
  /** ISO timestamp when opened or updated (shown on Recent rows). */
  readonly time?: string
}

/** What the workspace sidebar lists: the viewer's pinned and recent apps, app counts, and the CSRF token for pinning. */
export type SidebarData = {
  readonly pinned: ReadonlyArray<SidebarItem>
  readonly recent: ReadonlyArray<SidebarItem>
  readonly counts: {
    readonly all: number
    readonly yours: number
    readonly starters: number
  }
  readonly needs?: number
  readonly requests?: number
  readonly form?: string | null
}

/** A starter app as Apps shows it. */
type StarterCard = {
  readonly name: string
  readonly description: string
  /** Its icon.svg, from this repo's starters (never what a page sent), put in the page as it is. */
  readonly icon: string
  readonly color: string
  /** Its picture made ahead, by version (GET /_starters/<name>/picture?v=), or null: its icon instead. */
  readonly picture: string | null
  /** The app it was added as in this workspace, or null when it isn't. */
  readonly app: string | null
  /** Whether the viewer may remove that app: its owner or a workspace admin. */
  readonly manage: boolean
  /** What's inside it, for its page. */
  readonly inside: Inside
  /** Another app already named as the starter is, and the free name its page adds it as instead (journal-2); else null. */
  readonly taken: { readonly card: Card; readonly free: string } | null
}

export const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")

const ICONS = {
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  pencil:
    '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  externalLink:
    '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  copy: '<rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  maximize:
    '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  panelLeft: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  panelLeftClose:
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>',
  panelLeftOpen:
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>',
  plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  key: '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>',
  shield:
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  activity:
    '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  circleCheck: '<circle cx="12" cy="12" r="10" /><path d="m16 9-5.5 5.5L8 12" />',
  check: '<path d="M20 6 9 17l-5-5"/>',
  "chevron-down": '<path d="m6 9 6 6 6-6"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/>',
  settings:
    '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>',
  mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  logOut:
    '<path d="m16 17 5-5-5-5"/><path d="M21 12H9"/><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/>',
  chevronsUpDown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  arrowLeftRight:
    '<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  globe:
    '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  users:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  inbox:
    '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  sunMoon:
    '<path d="M12 8a2.83 2.83 0 0 0 4 4 4 4 0 1 1-4-4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4"/>',
  panelRight: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  share:
    '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98"/><path d="m15.41 6.51-6.82 3.98"/>',
  history:
    '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  database:
    '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>',
  fileText:
    '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  gitFork:
    '<circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  moreHorizontal:
    '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  trash:
    '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  building:
    '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/>',
  creditCard:
    '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>',
  refreshCw: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  download:
    '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
} as const

// The one line a heading may carry. Keep it under about eight words (scripts/guard.ts counts them);
// most headings need none: the page explains itself.
export type Sub = { readonly html: string }

export const sub = (html: string): Sub => ({ html })

export const headingHtml = (
  tag: "h1" | "h2" | "h3",
  title: string,
  note: Sub | null = null,
  { id, cls }: { readonly id?: string; readonly cls?: string } = {},
) =>
  `<${tag}${id === undefined ? "" : ` id="${id}"`}>${title}</${tag}>${note === null ? "" : `<p${cls === undefined ? "" : ` class="${cls}"`}>${note.html}</p>`}`

export const icon = (name: keyof typeof ICONS) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`

export const CONNECTION_LABELS = new Map([
  ...CATALOG.map((p) => [p.id, p.name] as const),
  ["gitlab", "GitLab"],
  ["pagerduty", "PagerDuty"],
  ["hubspot", "HubSpot"],
  ["quickbooks", "QuickBooks"],
  ["gdrive", "Google Drive"],
  ["gcal", "Google Calendar"],
])

export const connectionLabel = (name: string) => {
  const known = CONNECTION_LABELS.get(name)

  if (known !== undefined) return known

  const parts = name.split("-")

  for (let size = parts.length - 1; size >= 1; size--) {
    for (let at = 0; at + size <= parts.length; at++) {
      const label = CONNECTION_LABELS.get(parts.slice(at, at + size).join("-"))

      if (label !== undefined) {
        const words = [...parts.slice(0, at), label, ...parts.slice(at + size)].join(" ")

        return words.charAt(0).toUpperCase() + words.slice(1)
      }
    }
  }

  return name.charAt(0).toUpperCase() + name.slice(1)
}

export const toolLabel = (tool: string) => {
  const words = (tool.split(".").at(-1) ?? tool)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter((w) => w !== "")
    .join(" ")
    .toLowerCase()

  return words.charAt(0).toUpperCase() + words.slice(1)
}

const toolAbout = (description: string) =>
  (description.split(/(?<=\.)\s+|\s+(?=Returns\b)|:\s/)[0] ?? "").trim()

export const DOES = new Map([
  ["get", "See"],
  ["list", "See"],
  ["read", "See"],
  ["fetch", "See"],
  ["view", "See"],
  ["retrieve", "See"],
  ["show", "See"],
  ["describe", "See"],
  ["search", "Search"],
  ["find", "Search"],
  ["query", "Search"],
  ["create", "Create"],
  ["add", "Add"],
  ["update", "Change"],
  ["edit", "Change"],
  ["modify", "Change"],
  ["patch", "Change"],
  ["set", "Change"],
  ["delete", "Delete"],
  ["remove", "Delete"],
  ["merge", "Merge"],
  ["close", "Close"],
  ["send", "Send"],
  ["post", "Post"],
  ["comment", "Comment on"],
])

const SELF =
  /^(me|self|viewer|profile|whoami|my profile|current user|authenticated user|user profile)$/

const MASS = new Set([
  "data",
  "info",
  "information",
  "metadata",
  "me",
  "content",
  "code",
  "history",
  "documentation",
  "media",
])

const QUIET = new Set(["a", "an", "the", "your", "of", "s", "and", "or"])

export const plural = (words: string) => {
  const last = words.split(" ").at(-1) ?? ""

  if (last.endsWith("s") || MASS.has(last)) return words

  const head = words.slice(0, words.length - last.length)

  return /[^aeiou]y$/.test(last)
    ? `${head}${last.slice(0, -1)}ies`
    : /(ch|sh|x|z)$/.test(last)
      ? `${head}${last}es`
      : `${head}${last}s`
}

export const toolSaid = (tool: string, description: string) => {
  const dot = tool.indexOf(".")
  const service = dot === -1 ? "" : `${connectionLabel(tool.slice(0, dot))} `

  const words = tool
    .slice(dot + 1)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter((w) => w !== "")
    .map((w) => w.toLowerCase())

  const verb = DOES.get(words[0] ?? "")
  const object = words.slice(1).join(" ")
  const yours = /\b(authenticated|current) user\b|\byour\b|\bme\b/i.test(description)

  const said =
    verb === undefined || object === ""
      ? toolLabel(tool)
      : verb === "See" && SELF.test(object)
        ? `See your ${service}profile`
        : `${verb} ${verb === "See" && yours ? "your " : ""}${plural(object)}`

  const about = toolAbout(description)
    .replace(/\bthe (authenticated|current) user's\b/gi, "your")
    .replace(/\bthe (authenticated|current) user\b/gi, "your account")
    .replace(/^(gets?|lists?|fetch(es)?|reads?|retrieves?|returns?|shows?)\s+/i, "")

  // A line that only names what the title already does says nothing: "See file contents" over "A file's contents".
  const told = new Set(said.toLowerCase().match(/[a-z]+/g) ?? [])

  const repeats = (about.toLowerCase().match(/[a-z]+/g) ?? [])
    .filter((w) => !QUIET.has(w))
    .every((w) => told.has(w) || told.has(`${w}s`) || told.has(w.replace(/s$/, "")))

  return {
    name: said,
    about: repeats ? "" : about.charAt(0).toUpperCase() + about.slice(1),
  }
}

const personName = (email: string) =>
  (email.split("@")[0] ?? email)
    .split(/[._-]+/)
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")

const initials = (text: string) =>
  text
    .split(/[\s-]+/)
    .map((word) => word.charAt(0))
    .join("")
    .slice(0, 2)
    .toUpperCase()

/**
 * Where a page of OpenBelt's own is: Today and Apps sit in the top bar, the rest in the person menu and settings' list; "you"
 * is Settings (/settings), the person menu as a page, which a phone's Settings tab opens.
 */
export type Place =
  | "today"
  | "apps"
  | "you"
  | "people"
  | "connections"
  | "agents"
  | "requests"
  | "activity"
  | "billing"
  | "settings"
  | null

/** The workspace's pages the person menu lists, and settings' list beside its pages: everyone's first, then the admins'. */
const WORKSPACE_PAGES: ReadonlyArray<{
  readonly place: Exclude<Place, "today" | "apps" | "you" | null>
  readonly name: string
  readonly href: string
  readonly glyph: keyof typeof ICONS
  readonly admin: boolean
}> = [
  { place: "connections", name: "Connections", href: "/connections", glyph: "plug", admin: false },
  { place: "agents", name: "Agents", href: "/agents", glyph: "bot", admin: false },
  { place: "people", name: "People", href: "/admin/people", glyph: "users", admin: true },
  { place: "requests", name: "Requests", href: "/admin/requests", glyph: "inbox", admin: true },
  {
    place: "activity",
    name: "Activity",
    href: "/admin/events",
    glyph: "activity",
    admin: true,
  },
  {
    place: "billing",
    name: "Billing",
    href: "/admin/billing",
    glyph: "creditCard",
    admin: true,
  },
  {
    place: "settings",
    name: "General",
    href: "/admin/workspace",
    glyph: "building",
    admin: true,
  },
]

/** The workspace's pages; Billing only on a server that bills (OPENBELT_STRIPE_SECRET_KEY set), not a self-hosted one. */
export const workspacePages = (billing: boolean) =>
  billing ? WORKSPACE_PAGES : WORKSPACE_PAGES.filter((p) => p.place !== "billing")

const TOP_CSS = `
[hidden] { display: none !important; }
[id] { scroll-margin-top: 80px; }
.vas { position: sticky; top: 0; z-index: 9; display: flex; align-items: center; justify-content: center; gap: var(--openbelt-space-sm); min-height: 44px; padding: 6px var(--openbelt-space-md); background: var(--openbelt-color-action); color: var(--openbelt-color-on-action); font: var(--openbelt-type-label); }
.vas .avatar { --size: 22px; font-size: 10px; }
.vas-label { font-weight: 400; white-space: nowrap; }
.vas-person { display: inline-flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; height: var(--openbelt-control-height); padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.vas-person:hover .vas-name, .vas-person:focus-visible .vas-name { text-decoration: underline; text-underline-offset: 3px; }
.vas-person:active { transform: translateY(1px); }
.vas-person[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.vas .btn[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.vas-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vas-switch { display: inline-flex; align-items: center; gap: 6px; min-width: 0; height: 32px; padding: 0 8px 0 10px; border: 0; border-radius: var(--openbelt-radius-sm); background: rgb(255 255 255 / 0.14); color: inherit; font: inherit; cursor: pointer; anchor-name: --vas-switch; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.vas-switch:hover, .vas-switch:has(+ :popover-open), .vas:has(+ form + :popover-open) .vas-switch { background: rgb(255 255 255 / 0.24); }
.vas-switch:active { transform: translateY(1px); }
.vas-switch .icon { flex: none; width: 15px; height: 15px; }
.vas-menu { position: fixed; position-anchor: --vas-switch; top: anchor(bottom); left: anchor(center); translate: -50% 0; width: 240px; max-height: min(380px, 60vh); margin: 8px 0 0; padding: var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); box-shadow: 0 12px 32px rgb(0 0 0 / 0.16), 0 0 0 1px var(--openbelt-color-border); overflow: auto; }
.vas-menu .vas-find { position: sticky; top: calc(-1 * var(--openbelt-space-xs)); z-index: 1; display: block; margin: calc(-1 * var(--openbelt-space-xs)) calc(-1 * var(--openbelt-space-xs)) var(--openbelt-space-xs); padding: var(--openbelt-space-xs) var(--openbelt-space-xs) 0; background: var(--openbelt-color-neutral); }
.vas-menu .vas-find .icon { position: absolute; left: 18px; top: calc(50% + 4px); transform: translateY(-50%); width: 16px; height: 16px; color: var(--openbelt-color-muted); }
.vas-menu .vas-find .input { width: 100%; padding-left: 32px; }
.vas-items { display: grid; gap: 2px; }
.vas-items button { display: flex; align-items: center; gap: 10px; height: 38px; padding: 0 var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: inherit; font: var(--openbelt-type-body-md); text-align: left; cursor: pointer; }
.vas-items button[hidden] { display: none; }
.vas-items button:hover, .vas-items button:focus-visible { background: var(--openbelt-color-subtle); }
.vas-items button:active { transform: translateY(1px); }
.vas-items button[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.vas-items button .icon { flex: none; width: 16px; height: 16px; color: var(--openbelt-color-muted); }
.vas-items button span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vas-items button[aria-checked="true"] .icon:last-child { color: var(--openbelt-color-primary); }
/* Two-tone workspace shell: sidebar on --openbelt-color-sidebar, inset canvas on --openbelt-color-neutral. */
.ob-shell { min-height: 100dvh; background: var(--openbelt-color-sidebar); display: grid; grid-template-columns: var(--sb-w, 240px) minmax(0, 1fr); transition: grid-template-columns var(--openbelt-duration) var(--openbelt-ease); }
.ob-shell.collapsed { --sb-w: 62px; }
.ob-sb-scrim { display: none; position: fixed; inset: 0; z-index: 45; background: rgb(0 0 0 / 0.44); backdrop-filter: blur(2px); }
body.drawer-open .ob-sb-scrim { display: block; }
.m-bar { display: none; position: sticky; top: 0; z-index: 20; align-items: center; gap: 4px; min-height: calc(52px + env(safe-area-inset-top)); padding: env(safe-area-inset-top) var(--openbelt-space-md) 0; background: var(--openbelt-color-neutral); }
.m-bar [data-open-drawer] { width: 44px; height: 44px; margin-left: -10px; }
.ob-sb { position: sticky; top: 0; z-index: 15; height: 100dvh; display: flex; flex-direction: column; padding: 12px 10px; gap: 2px; overflow-y: auto; overflow-x: hidden; scrollbar-width: none; background: var(--openbelt-color-sidebar); }
.ob-sb:has(#you-menu:not([hidden])) { z-index: 30; }
.sb-top { display: flex; align-items: center; gap: 4px; margin-bottom: 8px; }
.sb-top-you { position: relative; flex: 1; min-width: 0; display: flex; }
.tb-ws { display: inline-flex; align-items: center; gap: 6px; flex: 1; min-width: 0; width: 100%; height: 34px; padding: 0 8px 0 6px; border: 0; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: none; color: var(--openbelt-color-primary); font: var(--openbelt-type-label); text-align: left; text-decoration: none; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.tb-ws:hover, .tb-ws[aria-expanded="true"] { background: var(--openbelt-color-subtle); }
.tb-ws[aria-current="page"] { background: var(--openbelt-color-sidebar-selected); }
.tb-ws:active { transform: translateY(1px); }
.tb-ws #workspace-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.tb-ws .icon { width: 14px; height: 14px; color: var(--openbelt-color-muted); flex: none; }
.ws-mark { --size: 22px; width: var(--size); height: var(--size); flex: none; display: inline-grid; place-items: center; overflow: hidden; border-radius: var(--openbelt-tile-radius); font: 600 calc(var(--size) * 0.5)/1 var(--openbelt-font-display); background: light-dark(oklch(0.93 0.05 var(--hue)), oklch(0.32 0.07 var(--hue))); color: light-dark(oklch(0.45 0.15 var(--hue)), oklch(0.86 0.1 var(--hue))); }
.ws-mark:has(img) { background: var(--openbelt-color-neutral); }
.ws-mark img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ws-mark.lg { --size: 44px; margin: 0; }
.sb-icbtn { display: inline-grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); cursor: pointer; flex: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.sb-icbtn:hover, .sb-icbtn:focus-visible { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.sb-icbtn:active { transform: translateY(1px); }
.sb-icbtn[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.sb-icbtn .icon { width: 16px; height: 16px; }
.sb-theme-mob { display: none; }
.sb-theme-mob .ic-light { display: none; }
.sb-theme-mob .ic-dark { display: inline-flex; }
:root[data-theme="dark"] .sb-theme-mob .ic-light { display: inline-flex; }
:root[data-theme="dark"] .sb-theme-mob .ic-dark { display: none; }
@media (prefers-color-scheme: dark) {
  :root[data-theme="system"] .sb-theme-mob .ic-light { display: inline-flex; }
  :root[data-theme="system"] .sb-theme-mob .ic-dark { display: none; }
}
.ob-sb .pal-open { display: flex; align-items: center; gap: 9px; width: 100%; height: 32px; padding: 0 8px 0 9px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); mask: none; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.ob-sb .pal-open:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.ob-sb .pal-open .icon { width: 16px; height: 16px; }
.ob-sb .pal-open .kbd { padding: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.sb-nav { display: flex; flex-direction: column; gap: 2px; }
.sb-btn { display: flex; align-items: center; gap: 9px; width: 100%; height: 32px; padding: 0 8px 0 9px; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-decoration: none; text-align: left; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.sb-btn:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.sb-btn:active { transform: translateY(1px); }
.sb-btn[aria-current="page"] { background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-primary); }
.sb-btn > .icon { width: 16px; height: 16px; flex: none; }
.sb-btn .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sb-btn .n { flex: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; }
.sb-btn[aria-current="page"] .n { color: var(--openbelt-color-primary); }
.sb-btn .n-pill { margin-left: auto; padding: 1px 6px; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; line-height: 1.4; flex: none; }
.sb-sec { display: flex; align-items: center; padding: 14px 9px 5px; color: var(--openbelt-color-muted); font: 550 11.5px/1.2 var(--openbelt-font-body); }
.sb-row { position: relative; display: flex; align-items: center; border-radius: var(--openbelt-radius-sm); transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.sb-row:hover { background: var(--openbelt-color-subtle); }
.sb-row:has(.sb-row-main[aria-current="page"]) { background: var(--openbelt-color-sidebar-selected); }
.sb-row-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 9px; height: 32px; padding: 0 8px 0 18px; border: 0; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-decoration: none; text-align: left; cursor: pointer; }
.sb-row:hover .sb-row-main, .sb-row-main[aria-current="page"] { color: var(--openbelt-color-primary); }
.sb-row:hover .sb-row-main { padding-right: 30px; }
.sb-row-main .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sb-row-main .n { flex: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; }
.sb-row-main[aria-current="page"] .n { color: var(--openbelt-color-primary); }
.sb-row:hover .sb-row-main .n { display: none; }
.sb-row-act { position: absolute; right: 4px; display: inline-grid; place-items: center; width: 24px; height: 24px; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); opacity: 0; cursor: pointer; transition: opacity var(--openbelt-duration) var(--openbelt-ease), background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.sb-row:hover .sb-row-act, .sb-row:focus-within .sb-row-act { opacity: 1; }
.sb-row-act:hover { background: var(--openbelt-color-border); color: var(--openbelt-color-primary); }
.sb-row-act[aria-busy="true"] { opacity: 0.45; cursor: progress; pointer-events: none; }
.sb-row-act .icon { width: 13px; height: 13px; }
@media (pointer: coarse) { .sb-row-main { padding-right: 40px; } .sb-row-act { width: 36px; height: 36px; opacity: 0.72; } .sb-row-main .n { display: none; } }
.sb-foot { margin-top: auto; padding-top: 10px; display: flex; flex-direction: column; gap: 2px; }
.sb-div { height: 1px; margin: 6px 6px; background: var(--openbelt-color-border); }
.ob-shell.collapsed .tb-ws #workspace-name,
.ob-shell.collapsed .tb-ws > .icon,
.ob-shell.collapsed .ob-sb .pal-open > span,
.ob-shell.collapsed .ob-sb .pal-open .kbd,
.ob-shell.collapsed .sb-btn .t,
.ob-shell.collapsed .sb-btn .n,
.ob-shell.collapsed .sb-btn .n-pill,
.ob-shell.collapsed .sb-row-main .t,
.ob-shell.collapsed .sb-row-main .n,
.ob-shell.collapsed .sb-row-act,
.ob-shell.collapsed .sb-sec,
.ob-shell.collapsed .sb-collapse-hide { display: none !important; }
.ob-shell.collapsed .sb-top { flex-direction: column; gap: 6px; }
.ob-shell.collapsed .sb-top-you { flex: none; width: 100%; justify-content: center; }
.ob-shell.collapsed .sb-collapse-desk,
.ob-shell.collapsed .tb-ws,
.ob-shell.collapsed .ob-sb .pal-open,
.ob-shell.collapsed .sb-btn,
.ob-shell.collapsed .sb-row { justify-content: center; padding: 0; width: 40px; height: 36px; margin: 0 auto; }
.ob-shell.collapsed .sb-row-main { justify-content: center; padding: 0; gap: 0; }
.ob-shell.collapsed .you .menu { top: 50px; left: 66px; }
.ob-canvas-wrap { padding: 8px 8px 8px 0; min-width: 0; display: flex; }
.ob-canvas { flex: 1; min-width: 0; background: var(--openbelt-color-neutral); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); min-height: calc(100dvh - 16px); display: flex; flex-direction: column; }
.you .menu { position: fixed; z-index: 60; top: 52px; bottom: auto; left: 10px; right: auto; width: 260px; }
.you .menu:focus { outline: none; }
.you .menu form { margin: 0; }
.you button.menu-item { font: inherit; }
.you .head { display: flex; align-items: center; gap: 10px; padding: var(--openbelt-space-xs) var(--openbelt-space-xs) var(--openbelt-space-sm); }
.you .head .avatar { --size: 32px; flex: none; }
.you .head .guest { display: grid; place-items: center; width: 32px; height: 32px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); flex: none; }
.you .head b { display: block; font: var(--openbelt-type-label); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you .head > div span { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you .head > div { min-width: 0; flex: 1; }
.you .ws-lbl { padding: 6px 10px 3px; color: var(--openbelt-color-muted); font: 550 11px/1.2 var(--openbelt-font-body); }
.you .ws-item .ws-mark { --size: 20px; }
.you .ws-item .ws-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you .ws-item .ws-check { width: 15px; height: 15px; color: var(--openbelt-color-primary); margin-left: auto; flex: none; }
.you .ws-item.is-active { background: var(--openbelt-color-subtle); font-weight: 550; }
.you .ws-item[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.you .ws-new { color: var(--openbelt-color-muted); }
.you .ws-new:hover { color: var(--openbelt-color-primary); }
.you [data-theme-status]:empty { display: none; }
.you a.head, .you-page a.head { color: var(--openbelt-color-primary); text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.you a.head { border-radius: var(--openbelt-radius-sm); }
.you a.head:hover, .you a.head:focus, .you-page a.head:hover { background: var(--openbelt-color-subtle); }
.you a.head:active, .you-page a.head:active { background: var(--openbelt-color-border); }
.you-page a.head > div { flex: 1; }
.avatar-wrap { position: relative; display: inline-grid; flex: none; }
.avatar-form { margin: 0; }
.avatar-edit { position: relative; display: inline-grid; border-radius: var(--openbelt-radius-full); cursor: pointer; transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.avatar-edit:active { transform: scale(0.96); }
.avatar-edit input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font-size: 0; }
.avatar-edit .edit, .avatar-edit .spin { position: absolute; inset: 0; display: grid; place-items: center; border-radius: inherit; background: rgb(0 0 0 / 0.5); color: var(--openbelt-color-on-action); opacity: 0; pointer-events: none; transition: opacity var(--openbelt-duration) var(--openbelt-ease); }
.avatar-edit .edit .icon { width: 16px; height: 16px; }
.avatar-edit:hover .edit, .avatar-edit:focus-within .edit { opacity: 1; }
.avatar-edit:focus-within { outline: 2px solid var(--openbelt-color-primary); outline-offset: 2px; }
@media (max-width: 820px), (pointer: coarse) {
  .avatar-edit .edit { inset: auto -3px -3px auto; width: 22px; height: 22px; opacity: 1; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); box-shadow: 0 0 0 2px var(--openbelt-color-surface); }
  .avatar-edit .edit .icon { width: 12px; height: 12px; }
}
.avatar-edit .edit, .avatar-edit .spin, .avatar-clear .reset { corner-shape: round; }
.avatar-edit .spin::after { content: ""; width: 18px; height: 18px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: spin 0.7s linear infinite; }
.avatar-form[aria-busy] .avatar-edit { pointer-events: none; }
.avatar-form[aria-busy] .edit { opacity: 0; }
.avatar-form[aria-busy] .spin { opacity: 1; }
.avatar-clear { position: absolute; top: -4px; right: -4px; margin: 0; }
.avatar-clear .reset { display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-primary); color: var(--openbelt-color-neutral); cursor: pointer; transition: transform var(--openbelt-duration) var(--openbelt-ease), opacity var(--openbelt-duration) var(--openbelt-ease); }
.avatar-clear .reset:hover { opacity: 0.85; }
.avatar-clear .reset:active { transform: scale(0.92); }
.avatar-clear[aria-busy] .reset { opacity: 0.5; cursor: progress; }
.avatar-clear .reset .icon { width: 12px; height: 12px; }
.avatar-more { display: none; }
.avatar-menu:not(:popover-open) { display: none; }
.avatar-menu { position: fixed; inset: auto; width: 220px; margin: 0; border: 0; box-shadow: 0 12px 32px rgb(0 0 0 / 0.16), 0 0 0 1px var(--openbelt-color-border); }
.avatar-wrap .avatar-menu .menu-item { height: 44px; padding: 0 var(--openbelt-space-xs); border-radius: calc(var(--openbelt-radius-sm) - var(--openbelt-space-2xs)); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-md); }
.avatar-wrap .avatar-menu .menu-item > .icon { color: var(--openbelt-color-muted); }
.avatar-wrap .avatar-menu .menu-item[type="submit"], .avatar-wrap .avatar-menu .menu-item[type="submit"] > .icon { color: var(--openbelt-color-error); }
@media (min-width: 821px) and (pointer: fine) {
  .avatar-clear { opacity: 0; transition: opacity var(--openbelt-duration) var(--openbelt-ease); }
  .avatar-wrap:hover .avatar-clear, .avatar-clear:focus-within { opacity: 1; }
}
@media (max-width: 820px), (pointer: coarse) {
  .avatar-clear .reset { display: none; }
  .avatar-more { display: block; position: absolute; inset: 0; padding: 0; border: 0; border-radius: var(--openbelt-radius-full); background: none; cursor: pointer; }
  .avatar-wrap:has(.avatar-more:active) .avatar-edit { transform: scale(0.96); }
}
@keyframes spin { to { transform: rotate(360deg); } }
.you .menu-item[aria-current] { background: var(--openbelt-color-subtle); }
.menu-group { display: contents; }
.you-page { display: grid; gap: var(--openbelt-space-md); max-width: 560px; min-width: 0; padding: 0; background: none; border-radius: 0; }
.you-page:focus { outline: none; }
.you-page form { margin: 0; }
.you-page button.menu-item { font: inherit; }
.you-page .head { display: flex; align-items: center; gap: 14px; min-width: 0; padding: var(--openbelt-space-md); background: var(--openbelt-color-surface); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); }
.you-page .head .avatar, .you-page .head .guest { --size: 52px; width: 52px; height: 52px; font-size: 20px; }
.you-page .head .guest { display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); }
.you-page .head > div { display: grid; gap: 2px; min-width: 0; }
.you-page .head b { font: var(--openbelt-type-label); font-size: 17px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you-page .head > div > span { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you-page .menu-group { display: grid; background: var(--openbelt-color-surface); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); overflow: hidden; }
.you-page .menu-group:empty { display: none; }
.you-page .menu-item, .you-page .menu-choice { gap: 12px; height: 52px; padding: 0 var(--openbelt-space-md); border-radius: 0; }
.you-page .menu-choice { padding-right: var(--openbelt-space-xs); }
.you-page .menu-group > * + *, .you-page .menu-group > form + *, .you-page .menu-group > * + form { box-shadow: inset 0 1px 0 var(--openbelt-color-subtle); }
.you-page .menu-item .go, .you-page .head .go { margin-left: auto; color: var(--openbelt-color-muted); }
.you-page .menu-choice .options { padding: 3px; background: var(--openbelt-color-subtle); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); }
.you-page .menu-choice [role="menuitemradio"] { width: 44px; }
.you-page .menu-choice [role="menuitemradio"][aria-checked="true"] { background: var(--openbelt-color-neutral); }
.you-page [data-theme-status]:empty { display: none; }
.you-page form .menu-item, .you-page form .menu-item > .icon { color: var(--openbelt-color-error); }
.page { width: 100%; max-width: 1200px; margin: 0 auto; padding: var(--openbelt-space-xl) var(--openbelt-space-xl) var(--openbelt-space-3xl); }
@media (max-width: 820px) {
  .ob-shell { display: block; background: var(--openbelt-color-neutral); }
  .m-bar { display: flex; }
  .vas { top: calc(52px + env(safe-area-inset-top)); }
  .sb-collapse-desk { display: none !important; }
  .sb-theme-mob { display: inline-grid !important; width: 44px; height: 44px; }
  .ob-sb { position: fixed; inset: 0 auto 0 0; z-index: 50; width: 278px; padding-top: max(12px, env(safe-area-inset-top)); padding-bottom: max(12px, env(safe-area-inset-bottom)); border-radius: 0 var(--openbelt-radius-lg) var(--openbelt-radius-lg) 0; transform: translateX(-104%); visibility: hidden; box-shadow: none; transition: transform var(--openbelt-duration) var(--openbelt-ease), visibility 0s linear var(--openbelt-duration); }
  body.drawer-open .ob-sb { transform: translateX(0); visibility: visible; box-shadow: 0 0 48px rgb(0 0 0 / 0.45); transition: transform var(--openbelt-duration) var(--openbelt-ease), visibility 0s; }
  .ob-sb:has(#you-menu:not([hidden])) { z-index: 50; }
  .ob-shell.collapsed .tb-ws #workspace-name,
  .ob-shell.collapsed .tb-ws > .icon,
  .ob-shell.collapsed .ob-sb .pal-open > span:not(.kbd),
  .ob-shell.collapsed .sb-btn .t,
  .ob-shell.collapsed .sb-btn .n,
  .ob-shell.collapsed .sb-btn .n-pill,
  .ob-shell.collapsed .sb-row-main .t,
  .ob-shell.collapsed .sb-sec,
  .ob-shell.collapsed .sb-collapse-hide { display: revert !important; }
  .ob-shell.collapsed .sb-top { flex-direction: row; gap: 4px; }
  .ob-shell.collapsed .sb-top-you { flex: 1; width: auto; justify-content: flex-start; }
  .ob-shell.collapsed .tb-ws,
  .ob-shell.collapsed .ob-sb .pal-open,
  .ob-shell.collapsed .sb-btn,
  .ob-shell.collapsed .sb-row { justify-content: flex-start; width: auto; height: auto; margin: 0; }
  .ob-shell.collapsed .tb-ws { width: 100%; padding: 0 8px 0 6px; height: 40px; }
  .ob-shell.collapsed .ob-sb .pal-open { width: 100%; height: 40px; padding: 0 8px 0 9px; }
  .ob-shell.collapsed .sb-btn { width: 100%; height: 40px; padding: 0 8px 0 9px; }
  .ob-shell.collapsed .sb-row-main { justify-content: flex-start; padding: 0 6px 0 18px; gap: 9px; height: 40px; }
  .tb-ws { height: 40px; }
  .ob-sb .pal-open { width: 100%; height: 40px; justify-content: flex-start; padding: 0 8px 0 9px; background: none; color: var(--openbelt-color-muted); }
  .ob-sb .pal-open .icon { width: 16px; height: 16px; }
  .ob-sb .pal-open > span:not(.kbd) { display: inline; }
  .ob-sb .pal-open .kbd { display: none !important; }
  .sb-btn, .sb-row-main { height: 40px; }
  .sb-sec { font-size: 12px; }
  .you .menu, .ob-shell.collapsed .you .menu { top: max(60px, calc(env(safe-area-inset-top) + 52px)); left: 10px; right: 10px; width: auto; }
  .ob-canvas-wrap { padding: 0; }
  .ob-canvas { border-radius: 0; clip-path: none; min-height: calc(100dvh - 52px - env(safe-area-inset-top)); }
  .page { padding: var(--openbelt-space-lg) var(--openbelt-space-md) var(--openbelt-space-2xl); }
}
@media (pointer: coarse) { .ob-sb .pal-open .kbd { display: none !important; } }
@view-transition { navigation: auto; }
@keyframes ob-vt-in { from { opacity: 0; } to { opacity: 1; } }
::view-transition { background: var(--openbelt-color-sidebar); pointer-events: none; }
::view-transition-group(*), ::view-transition-image-pair(*), ::view-transition-old(*), ::view-transition-new(*) { pointer-events: none; }
::view-transition-old(root) { animation: none; mix-blend-mode: normal; }
::view-transition-new(root) { animation: 220ms cubic-bezier(0.4, 0, 0.2, 1) both ob-vt-in; mix-blend-mode: normal; }
@media (min-width: 821px) {
  .ob-sb { view-transition-name: ob-sb; }
  ::view-transition-group(ob-sb) { animation-duration: 160ms; animation-timing-function: cubic-bezier(0.4, 0, 0.2, 1); }
  ::view-transition-old(ob-sb) { animation: none; mix-blend-mode: normal; }
  ::view-transition-new(ob-sb) { animation: 160ms cubic-bezier(0.4, 0, 0.2, 1) both ob-vt-in; mix-blend-mode: normal; }
}
@media (prefers-reduced-motion: reduce) {
  @view-transition { navigation: none; }
  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 0ms !important; }
}
`

const initialsOf = (person: NonNullable<Home["viewer"]>) => {
  const given = person.name.trim()
  const local = person.email.split("@")[0] ?? ""

  return given === "" || given.toLowerCase() === local.toLowerCase()
    ? personName(person.email)
    : given
}

const THEMES = [
  ["system", "System", "monitor"],
  ["light", "Light", "sun"],
  ["dark", "Dark", "moon"],
] as const

/** A person's page in People (admins only). */
export const personHref = (email: string) => `/admin/people/${encodeURIComponent(email)}`

/** A person's round avatar: their picture when they have one, else `text` (their initials) on their colour. */
export const avatarSpan = (
  p: { readonly email: string; readonly avatar?: string | null | undefined },
  text: string,
  extra = "",
) =>
  `<span class="avatar${extra}" style="${tintStyle(p.email)}" aria-hidden="true">${
    p.avatar === null || p.avatar === undefined
      ? escape(text)
      : `<img src="${escape(p.avatar)}" alt="" decoding="async">`
  }</span>`

/** The viewer's avatar: their picture, else their initials. */
export const viewerAvatar = (person: NonNullable<Home["viewer"]>) =>
  avatarSpan(person, initials(initialsOf(person)))

/**
 * Your avatar, to change: choosing a picture sends it (AVATAR_SCRIPT makes it 256 pixels across first). With a picture, × on hover takes
 * it away; on a phone a tap opens a menu to change or remove it instead. `back` is the page to come back to.
 */
export const avatarEdit = (face: string, hasPicture: boolean, formToken: string, back: string) =>
  `<span class="avatar-wrap"><form class="avatar-form" method="post" action="/settings/avatar" enctype="multipart/form-data"><input type="hidden" name="form" value="${escape(formToken)}"><input type="hidden" name="return" value="${escape(back)}"><label class="avatar-edit" title="Change picture">${face}<span class="edit">${icon("pencil")}</span><span class="spin" aria-hidden="true"></span><input type="file" name="avatar" accept="image/*" aria-label="Change your picture" data-avatar></label></form>${
    hasPicture
      ? `<button class="avatar-more" type="button" aria-haspopup="menu" aria-label="Change or remove your picture"></button><form class="avatar-clear" method="post" action="/settings/avatar/clear"><input type="hidden" name="form" value="${escape(formToken)}"><input type="hidden" name="return" value="${escape(back)}"><button class="reset" type="submit" title="Remove picture" aria-label="Remove your picture">${icon("x")}</button><div class="menu overlay avatar-menu" role="menu" popover><button class="menu-item" type="button" role="menuitem" data-change>${icon("pencil")}Change picture</button><button class="menu-item" type="submit" role="menuitem">${icon("trash")}Remove picture</button></div></form>`
      : ""
  }</span>`

/** A chosen picture becomes a 256-pixel square JPEG (a phone's photo is megabytes; this is about 10 KB) and is sent at once. */
export const AVATAR_SCRIPT = `
for (const input of document.querySelectorAll("input[type=file][data-avatar]")) {
  input.addEventListener("change", async () => {
    const chosen = input.files[0]
    if (chosen === undefined) return
    input.form.setAttribute("aria-busy", "true")
    try {
      const bitmap = await createImageBitmap(chosen)
      const side = Math.min(bitmap.width, bitmap.height)
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = 256
      canvas.getContext("2d").drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256)
      const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.85))
      const files = new DataTransfer()
      files.items.add(new File([blob], "avatar.jpg", { type: "image/jpeg" }))
      input.files = files.files
    } catch {}
    input.form.submit()
  })
}
for (const more of document.querySelectorAll(".avatar-more")) {
  const wrap = more.parentElement
  const menu = wrap.querySelector(".avatar-menu")
  more.popoverTargetElement = menu
  menu.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open") return
    const at = wrap.getBoundingClientRect()
    menu.style.top = at.bottom + 6 + "px"
    menu.style.left = Math.min(at.left, innerWidth - 232) + "px"
  })
  menu.querySelector("[data-change]").addEventListener("click", () => {
    menu.hidePopover()
    wrap.querySelector("input[data-avatar]").click()
  })
}
addEventListener("pageshow", () => { for (const f of document.querySelectorAll(".avatar-form[aria-busy]")) f.removeAttribute("aria-busy") })
`

/** What You shows about the viewer beyond their name: their role and groups here, and the token their picture's forms send. */
export type You = {
  readonly formToken: string
  readonly role: "admin" | "member"
  readonly groups: ReadonlyArray<string>
}

/** A name worth showing beside the email: not empty, and not just the email's first part. */
export const realName = (person: NonNullable<Home["viewer"]>) => {
  const given = person.name.trim()

  return given !== "" && given.toLowerCase() !== (person.email.split("@")[0] ?? "").toLowerCase()
    ? given
    : null
}

/** One workspace entry shown inside the unified top workspace/account menu. */
export type WorkspaceChoice = {
  readonly name: string
  readonly href: string
  readonly current: boolean
}

/**
 * The unified workspace and account menu: who they are, their workspaces (with New workspace when base-host switching is on),
 * Settings, Install and Sign out (for an email sign-in). Signed out, it holds only the theme (since signed-out visitors have no
 * Settings page); as a page (`page = true`), that same signed-out view renders inline on /settings. install.ts and pwa.ts put
 * their items in its last group (data-menu-end).
 */
export const personMenu = (
  person: Home["viewer"],
  signOut: boolean,
  here: Place,
  page = false,
  ws?: {
    readonly workspace: string
    readonly icon: string | null
    readonly switcher: string
    readonly workspaces?: ReadonlyArray<WorkspaceChoice> | undefined
  },
) => {
  const face = person === null ? "" : viewerAvatar(person)

  const head =
    person === null
      ? `<div class="head"><span class="guest">${icon("user")}</span><div><b>Not signed in</b><span>Settings need a sign-in</span></div></div>`
      : `<div class="head">${face}<div><b>${escape(initialsOf(person))}</b><span>${escape(person.email)}</span></div></div>`

  const settings = here === "you"

  const list =
    ws === undefined
      ? []
      : ws.workspaces !== undefined && ws.workspaces.length > 0
        ? ws.workspaces
        : [{ name: ws.workspace, href: "/", current: true }]

  const wsRows = list
    .map((item) =>
      item.current
        ? `<a class="menu-item ws-item is-active" role="menuitem" href="/" data-current="true">${workspaceMark(ws?.workspace ?? item.name, ws?.icon ?? null)}<span class="ws-name">${escape(item.name)}</span>${icon("check").replace('class="icon"', 'class="icon ws-check"')}</a>`
        : `<a class="menu-item ws-item" role="menuitem" href="${escape(item.href)}" data-ws-switch>${workspaceMark(item.name, null)}<span class="ws-name">${escape(item.name)}</span></a>`,
    )
    .join("")

  const newWs =
    ws !== undefined && ws.switcher !== "/"
      ? `<a class="menu-item ws-item ws-new" role="menuitem" href="${escape(ws.switcher)}" data-ws-switch data-switcher>${icon("plus")}<span class="ws-name">New workspace</span></a>`
      : ""

  const workspacesGroup =
    person === null || page || ws === undefined
      ? ""
      : `<div class="menu-sep" role="separator"></div><div class="menu-group ws-group"><div class="ws-lbl">Workspaces</div>${wsRows}${newWs}</div><div class="menu-sep" role="separator"></div>`

  const pages =
    person === null || page
      ? ""
      : `<div class="menu-group"><a class="menu-item" role="menuitem" href="/settings"${settings ? ' aria-current="page"' : ""}>${icon("settings")}<span>Settings</span></a></div>`

  const themes = THEMES.map(
    ([value, label, glyph]) =>
      `<button type="button" role="menuitemradio" aria-checked="false" aria-label="${label}" title="${label}" data-theme-choice="${value}">${icon(glyph)}</button>`,
  ).join("")

  const themeGroup = `<div class="menu-group"><div class="menu-choice" role="group" aria-labelledby="you-theme"><span class="label">${icon("sunMoon")}<span id="you-theme">Theme</span></span><span class="options">${themes}</span></div><span class="label" data-theme-status></span></div>`

  const end = signOut
    ? `<form method="post" action="/signout"><button class="menu-item" role="menuitem" type="submit">${icon("logOut")}Sign out</button></form>`
    : ""

  const open = page
    ? `<div class="menu you-page" role="menu" aria-label="Settings" tabindex="-1">`
    : `<div class="menu overlay" role="menu" id="you-menu" aria-labelledby="you-button" tabindex="-1" hidden>`

  return `${open}${head}${workspacesGroup}${pages}${themeGroup}<div class="menu-group" data-menu-end>${end}</div></div><span class="visually-hidden" data-theme-status aria-live="polite"></span>`
}

/** The wordmark's mark alone (its first path), for OpenBelt tool rows in Activity. */
export const LOGO_MARK = `<svg class="brand-mark" viewBox="0 -1000 1000 1000" aria-hidden="true">${/<path[^>]*>/.exec(wordmarkSvg)?.[0] ?? ""}</svg>`

/** What the workspace sidebar shell needs about who is looking, from the gateway. */
export type Top = {
  readonly switcher: string
  /** Workspaces the signed-in viewer can switch to from the unified top menu. */
  readonly workspaces?: ReadonlyArray<WorkspaceChoice> | undefined
  /** Where the workspace's icon is shown from (people.ts workspaceIconPath); null, its first letter stands in. */
  readonly icon: string | null
  readonly viewer: Home["viewer"]
  readonly signOut: boolean
  /** While an admin views the workspace as someone (View as): the band that says who. */
  readonly band?: string
  /** Pinned apps, recent apps, nav counts, and CSRF form token for live pinning. */
  readonly sidebar?: SidebarData | undefined
}

/** The workspace's icon: the picture an admin chose, else its first letter on its tint (as on Choose workspace). */
export const workspaceMark = (workspace: string, picture: string | null, size = "") =>
  `<span class="ws-mark${size === "" ? "" : ` ${size}`}" style="${tintStyle(workspace)}" aria-hidden="true">${
    picture === null
      ? escape(workspace.slice(0, 1).toUpperCase())
      : `<img src="${escape(picture)}" alt="" decoding="async">`
  }</span>`

const sidebarRow = (item: SidebarItem, pinned: boolean, canPin: boolean, active = false) => {
  const tile = `<span class="app-tile" style="--tile:${escape(item.color)};--size:18px" aria-hidden="true">${item.icon ?? escape(item.name.charAt(0))}</span>`

  const action = canPin
    ? `<button type="button" class="sb-row-act" data-sb-pin="${pinned ? "0" : "1"}" data-app="${escape(item.name)}" aria-label="${pinned ? `Unpin ${escape(item.name)}` : `Pin ${escape(item.name)}`}" title="${pinned ? "Unpin" : "Pin to sidebar"}">${icon(pinned ? "x" : "pin")}</button>`
    : ""

  const when =
    !pinned && item.time !== undefined
      ? `<time class="n" data-sb-ago="${escape(item.time)}">${escape(item.time.slice(0, 10))}</time>`
      : ""

  const current = active ? ' aria-current="page"' : ""

  return `<div class="sb-row" data-sb-app="${escape(item.name)}"><a class="sb-row-main" href="/a/${encodeURIComponent(item.name)}" title="${escape(item.name)}"${current}>${tile}<span class="t">${escape(item.name)}</span>${when}</a>${action}</div>`
}

/** Two-tone workspace shell wrapping any OpenBelt workspace page: collapsible left sidebar + rounded inset canvas. */
export const workspaceShell = (
  top: Top & {
    readonly workspace: string
    readonly admin: boolean
    readonly here: Place
    readonly activeApp?: string | null | undefined
    readonly mobileHeader?: boolean | undefined
    readonly paletteApp?: PaletteApp | null | undefined
    readonly shellClass?: string | undefined
    readonly canvasHeader?: string | undefined
    readonly aside?: string | undefined
  },
  content: string,
) => {
  const at = (place: Place) => (top.here === place ? ' aria-current="page"' : "")
  const activeApp = top.activeApp ?? null

  const sb = top.sidebar ?? {
    pinned: [],
    recent: [],
    counts: { all: 0, yours: 0, starters: 0 },
  }

  const canPin = top.viewer !== null && (sb.form ?? null) !== null
  const pinnedNames = sb.pinned.map((p) => p.name)
  const needs = sb.needs ?? 0
  const requests = top.admin ? (sb.requests ?? 0) : 0

  const adminCurrent =
    top.here === "people" ||
    top.here === "requests" ||
    top.here === "activity" ||
    top.here === "billing" ||
    top.here === "settings"

  const youCurrent = top.here === "you"
  const allCount = sb.counts.all > 0 ? `<span class="n">${sb.counts.all}</span>` : ""

  const shellCls = top.shellClass ? `ob-shell ${top.shellClass}` : "ob-shell"

  const mBar =
    top.mobileHeader === false
      ? ""
      : `<header class="m-bar">
<button type="button" class="sb-icbtn" data-open-drawer aria-label="Open sidebar">${icon("panelLeft")}</button>
</header>
`

  const viewerNav =
    top.viewer === null
      ? ""
      : `\n<a class="sb-btn" href="/connections"${at("connections")}>${icon("plug")}<span class="t">Connections</span>${needs > 0 ? `<span class="n">${needs}</span>` : ""}</a>
<a class="sb-btn" href="/agents"${at("agents")}>${icon("bot")}<span class="t">Agents</span></a>`

  const foot =
    top.viewer !== null && top.admin
      ? `<div class="sb-foot">
<div class="sb-div"></div>
<a class="sb-btn" href="/admin/people"${adminCurrent ? ' aria-current="page"' : ""}>${icon("shield")}<span class="t">Admin</span>${requests > 0 ? `<span class="n-pill">${requests}</span>` : ""}</a>
</div>`
      : ""

  const topMenu = personMenu(top.viewer, top.signOut, top.here, false, {
    workspace: top.workspace,
    icon: top.icon,
    switcher: top.switcher,
    workspaces: top.workspaces,
  })

  return `<div class="${shellCls}" id="ob-shell" data-sb-form="${escape(sb.form ?? "")}" data-sb-pins="${escape(JSON.stringify(pinnedNames))}" data-sb-active="${escape(activeApp ?? "")}">
<script>try{if(localStorage.getItem("openbelt.sidebar")==="1"&&matchMedia("(min-width:821px)").matches)document.getElementById("ob-shell").classList.add("collapsed")}catch{}</script>
<div class="ob-sb-scrim" data-close-drawer></div>
${mBar}<aside class="ob-sb" id="ob-sb" aria-label="Workspace">
<div class="sb-top">
<button type="button" class="sb-icbtn sb-collapse-desk" data-collapse-sidebar aria-label="Collapse sidebar" title="Collapse sidebar">${icon("panelLeft")}</button>
<div class="you sb-top-you"><button type="button" class="tb-ws you-button" id="you-button" aria-haspopup="menu" aria-expanded="false" aria-controls="you-menu" aria-label="${escape(top.workspace)} menu"${youCurrent ? ' aria-current="page"' : ""}>${workspaceMark(top.workspace, top.icon)}<span id="workspace-name">${escape(top.workspace)}</span>${icon("chevronsUpDown")}</button>${topMenu}</div>
<button type="button" class="sb-icbtn sb-theme-mob" data-theme-toggle aria-label="Switch theme" title="Switch theme"><span class="ic-light" aria-hidden="true">${icon("sun")}</span><span class="ic-dark" aria-hidden="true">${icon("moon")}</span></button>
</div>
<nav class="sb-nav" aria-label="OpenBelt">
${PALETTE_BUTTON}
<a class="sb-btn" href="/"${at("today")}>${icon("inbox")}<span class="t">Today</span></a>
<a class="sb-btn" href="/?tab=apps"${at("apps")}>${icon("grid")}<span class="t">Apps</span>${allCount}</a>${viewerNav}
</nav>
<div class="sb-sec" data-sb-pinned-sec${sb.pinned.length === 0 ? " hidden" : ""}><span>Pinned</span></div>
<div class="sb-nav sb-apps" data-sb-pinned${sb.pinned.length === 0 ? " hidden" : ""}>${sb.pinned.map((item) => sidebarRow(item, true, canPin, item.name === activeApp)).join("")}</div>
<div class="sb-sec sb-collapse-hide" data-sb-recent-sec${sb.recent.length === 0 ? " hidden" : ""}><span>Recent</span></div>
<div class="sb-nav sb-apps sb-collapse-hide" data-sb-recent${sb.recent.length === 0 ? " hidden" : ""}>${sb.recent.map((item) => sidebarRow(item, false, canPin, item.name === activeApp)).join("")}</div>
${foot}
</aside>
<script>try{var y=Number(sessionStorage.getItem("openbelt.sidebar.scroll")||0);if(y>0)document.getElementById("ob-sb").scrollTop=y}catch{}</script>
<div class="ob-canvas-wrap">${top.canvasHeader ?? ""}<div class="ob-canvas">${top.band ?? ""}${content}</div></div>${top.aside ?? ""}
</div><script>${paletteScript(top.paletteApp ?? null)}</script>`
}

const TOP_SCRIPT = `{
  const button = document.getElementById("you-button")
  const menu = document.getElementById("you-menu")
  const menus = [menu, ...document.querySelectorAll(".you-page")].filter(Boolean)
  let savingTheme = false
  const darkMq = matchMedia("(prefers-color-scheme: dark)")
  const effectiveTheme = () => {
    const chosen = document.documentElement.dataset.theme
    return chosen === "light" || chosen === "dark" ? chosen : darkMq.matches ? "dark" : "light"
  }
  const items = (m) => [...m.querySelectorAll('[role^="menuitem"]')]
  const mark = () => {
    const active = document.documentElement.dataset.theme
    for (const r of document.querySelectorAll("[data-theme-choice]")) {
      const on = String(r.dataset.themeChoice === active)
      if (r.getAttribute("role") === "menuitemradio") r.setAttribute("aria-checked", on)
      else r.setAttribute("aria-pressed", on)
    }
    const toggleLabel = effectiveTheme() === "dark" ? "Switch to light" : "Switch to dark"
    for (const t of document.querySelectorAll("[data-theme-toggle]")) {
      t.setAttribute("aria-label", toggleLabel)
      t.title = toggleLabel
    }
  }
  const show = (open, at) => {
    if (!menu || !button) return
    menu.hidden = !open
    button.setAttribute("aria-expanded", String(open))
    if (!open) return
    mark()
    ;(at === "menu" ? menu : at === "last" ? items(menu).at(-1) : items(menu)[0])?.focus()
  }
  mark()
  on(window, "openbelt:theme", mark)
  on(darkMq, "change", mark)
  if (button && menu) {
    button.addEventListener("click", (e) => show(menu.hidden, e.detail > 0 ? "menu" : "first"))
    button.addEventListener("keydown", (e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); show(true, e.key === "ArrowUp" ? "last" : "first", button) } })
  }
  for (const m of menus) {
    const page = m !== menu
    m.addEventListener("keydown", (e) => {
      const all = items(m)
      const i = all.indexOf(document.activeElement)
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
      if (step) { e.preventDefault(); all[i === -1 ? (step > 0 ? 0 : all.length - 1) : (i + step + all.length) % all.length].focus() }
      else if (e.key === "Home" || e.key === "End") { e.preventDefault(); (e.key === "Home" ? all[0] : all.at(-1)).focus() }
      else if (e.key === "Escape" && !page) { e.preventDefault(); e.stopPropagation(); show(false); button?.focus() }
      else if (e.key === "Tab" && !page) show(false)
    })
    m.addEventListener("click", (e) => {
      const choice = e.target.closest("[data-theme-choice]")
      if (!choice && e.target.closest("button.menu-item")) { if (!page) show(false); return }
      if (!choice && e.target.closest("a.menu-item:not([data-ws-switch]), a.head") && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { if (!page) show(false); return }
    })
  }
  on(document, "click", (e) => {
    const choice = e.target.closest("[data-theme-choice]")
    if (choice) {
      if (savingTheme) return
      const host = choice.closest('[role="menu"], [role="group"]') ?? choice
      const status = document.querySelectorAll("[data-theme-status]")
      for (const s of status) s.textContent = ""
      savingTheme = true
      host.setAttribute("aria-busy", "true")
      window.openbeltTheme(choice.dataset.themeChoice).then(mark, (error) => { for (const s of status) s.textContent = error.message }).finally(() => { savingTheme = false; host.removeAttribute("aria-busy") })
      return
    }
    const toggle = e.target.closest("[data-theme-toggle]")
    if (toggle) {
      if (savingTheme) return
      const next = effectiveTheme() === "dark" ? "light" : "dark"
      const status = document.querySelectorAll("[data-theme-status]")
      for (const s of status) s.textContent = ""
      savingTheme = true
      toggle.setAttribute("aria-busy", "true")
      window.openbeltTheme(next).then(mark, (error) => { for (const s of status) s.textContent = error.message }).finally(() => { savingTheme = false; toggle.removeAttribute("aria-busy") })
      return
    }
    if (menu && !menu.hidden && !menu.contains(e.target) && !button?.contains(e.target)) show(false)
  })
  on(window, "blur", () => { if (menu && !menu.hidden) show(false) })
}
{
  const shell = document.getElementById("ob-shell")
  const sbNow = Date.now()
  const sbAgo = (iso) => { if (!iso) return ""; const m = Math.max(0, Math.round((sbNow - Date.parse(iso)) / 60000)); return m < 1 ? "now" : m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : m < 10080 ? Math.round(m / 1440) + "d" : Math.round(m / 10080) + "w" }
  const sbEsc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
  const sbFormatDates = (root) => { for (const el of root.querySelectorAll("[data-sb-ago]")) el.textContent = sbAgo(el.dataset.sbAgo) }
  if (shell) sbFormatDates(shell)
  const sbEl = document.getElementById("ob-sb")
  const collapseBtn = shell?.querySelector("[data-collapse-sidebar]")
  const mobMq = matchMedia("(max-width: 820px)")
  const syncCollapseLabel = () => {
    if (!collapseBtn || !shell) return
    const label = shell.classList.contains("collapsed") ? "Expand sidebar" : "Collapse sidebar"
    collapseBtn.setAttribute("aria-label", label)
    collapseBtn.title = label
  }
  const syncCollapse = () => {
    if (!shell) return
    try { shell.classList.toggle("collapsed", localStorage.getItem("openbelt.sidebar") === "1" && !mobMq.matches) } catch {}
    syncCollapseLabel()
  }
  const syncDrawerInert = () => { if (sbEl) sbEl.inert = mobMq.matches && !document.body.classList.contains("drawer-open") }
  syncCollapseLabel()
  syncDrawerInert()
  on(mobMq, "change", () => { syncDrawerInert(); syncCollapse() })
  on(window, "pageshow", syncCollapse)
  on(window, "storage", (e) => { if (e.key === "openbelt.sidebar") syncCollapse() })
  on(window, "pagehide", () => { if (sbEl) try { sessionStorage.setItem("openbelt.sidebar.scroll", String(sbEl.scrollTop)) } catch {} })
  on(window, "pagereveal", (e) => {
    if (!e.viewTransition) return
    const from = window.navigation?.activation?.from?.url
    if (!from) return
    const prev = new URL(from)
    if (prev.pathname === location.pathname && (prev.search === location.search || (prev.pathname !== "/" && !prev.pathname.startsWith("/a/")))) {
      e.viewTransition.ready.catch(() => {})
      e.viewTransition.finished.catch(() => {})
      e.viewTransition.skipTransition()
    }
  })
  const openDrawer = () => { document.body.classList.add("drawer-open"); syncDrawerInert() }
  const closeDrawer = () => { document.body.classList.remove("drawer-open"); syncDrawerInert() }
  const toggleSidebar = () => {
    if (!shell) return
    if (mobMq.matches) { document.body.classList.contains("drawer-open") ? closeDrawer() : openDrawer(); return }
    const collapsed = shell.classList.toggle("collapsed")
    try { localStorage.setItem("openbelt.sidebar", collapsed ? "1" : "0") } catch {}
    syncCollapseLabel()
  }
  on(document, "click", (e) => {
    if (e.target.closest("[data-collapse-sidebar]") && shell) { toggleSidebar(); return }
    if (e.target.closest("[data-open-drawer]")) { openDrawer(); return }
    if (e.target.closest("[data-close-drawer]")) { closeDrawer(); return }
    const pinBtn = e.target.closest("[data-sb-pin]")
    if (pinBtn) { e.preventDefault(); e.stopPropagation(); window.openbeltTogglePin?.(pinBtn.dataset.app, pinBtn.dataset.sbPin === "1", pinBtn); return }
  })
  on(document, "keydown", (e) => {
    if (e.key === "Escape" && document.body.classList.contains("drawer-open")) { closeDrawer(); return }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b" && !e.defaultPrevented && !(e.target instanceof Element && e.target.closest("input, select, textarea, [contenteditable]"))) { e.preventDefault(); toggleSidebar() }
  })
  const sbPinIcon = ${JSON.stringify(icon("pin"))}
  const sbXIcon = ${JSON.stringify(icon("x"))}
  const drawSidebarRow = (item, pinned, canPin, activeApp) => {
    const tile = '<span class="app-tile" style="--tile:' + sbEsc(item.color) + ';--size:18px" aria-hidden="true">' + (item.icon || sbEsc(item.name.charAt(0))) + "</span>"
    const when = !pinned && item.time ? '<time class="n" data-sb-ago="' + sbEsc(item.time) + '">' + sbEsc(sbAgo(item.time)) + "</time>" : ""
    const act = canPin ? '<button type="button" class="sb-row-act" data-sb-pin="' + (pinned ? "0" : "1") + '" data-app="' + sbEsc(item.name) + '" aria-label="' + (pinned ? "Unpin " : "Pin ") + sbEsc(item.name) + '" title="' + (pinned ? "Unpin" : "Pin to sidebar") + '">' + (pinned ? sbXIcon : sbPinIcon) + "</button>" : ""
    const cur = activeApp && item.name === activeApp ? ' aria-current="page"' : ""
    return '<div class="sb-row" data-sb-app="' + sbEsc(item.name) + '"><a class="sb-row-main" href="/a/' + encodeURIComponent(item.name) + '" title="' + sbEsc(item.name) + '"' + cur + ">" + tile + '<span class="t">' + sbEsc(item.name) + "</span>" + when + "</a>" + act + "</div>"
  }
  window.openbeltPinned = () => {
    try { return new Set(JSON.parse(shell?.dataset.sbPins || "[]")) } catch { return new Set() }
  }
  window.openbeltRefreshSidebar = async () => {
    if (!shell) return
    const r = await fetch("/_sidebar", { cache: "no-store" })
    if (!r.ok) return
    const s = await r.json()
    const canPin = Boolean(shell.dataset.sbForm)
    const activeApp = shell.dataset.sbActive || ""
    shell.dataset.sbPins = JSON.stringify((s.pinned || []).map((a) => a.name))
    const pSec = shell.querySelector("[data-sb-pinned-sec]")
    const pList = shell.querySelector("[data-sb-pinned]")
    const rSec = shell.querySelector("[data-sb-recent-sec]")
    const rList = shell.querySelector("[data-sb-recent]")
    if (pList && pSec) { pList.innerHTML = (s.pinned || []).map((a) => drawSidebarRow(a, true, canPin, activeApp)).join(""); pSec.hidden = pList.hidden = (s.pinned || []).length === 0 }
    if (rList && rSec) { rList.innerHTML = (s.recent || []).map((a) => drawSidebarRow(a, false, canPin, activeApp)).join(""); rSec.hidden = rList.hidden = (s.recent || []).length === 0 }
    dispatchEvent(new CustomEvent("openbelt:sidebar", { detail: s }))
  }
  const pinning = new Set()
  const pinToast = (text) => {
    const t = document.createElement("div")
    t.className = "toast"
    t.setAttribute("role", "status")
    t.textContent = text
    document.body.append(t)
    setTimeout(() => t.remove(), 3000)
  }
  window.openbeltTogglePin = async (name, pinned, trigger) => {
    const form = shell?.dataset.sbForm
    if (!form || pinning.has(name)) return false
    pinning.add(name)
    const btns = [trigger, ...shell.querySelectorAll("[data-sb-pin][data-app]")].filter((b, i, a) => b && (b === trigger || b.dataset.app === name) && a.indexOf(b) === i)
    for (const b of btns) { b.setAttribute("aria-busy", "true"); if ("disabled" in b) b.disabled = true }
    try {
      const r = await fetch("/a/" + encodeURIComponent(name) + "/_pin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ form, pinned }) })
      if (!r.ok) throw new Error(String(r.status))
      await window.openbeltRefreshSidebar()
      return true
    } catch {
      pinToast("Couldn't update pin. Try again.")
      return false
    } finally {
      pinning.delete(name)
      for (const b of btns) { b.removeAttribute("aria-busy"); if ("disabled" in b) b.disabled = false }
    }
  }
}`

/**
 * Today and Apps switch without loading a page: each tab fetches the other once it has loaded, so a tap shows it at once
 * (a phone took 108 ms to load the tab and 27 ms to switch to it this way, PR "Today and Apps switch at once"). A tap swaps
 * the body, runs its scripts again (MAIN_SCRIPT's life ends the last tab's listeners first) and tells the head's scripts
 * (install.ts, pwa.ts) to put their menu items back: \`openbelt:swap\`. A fetched tab is kept 30 s, and any write
 * (a fetch that isn't a GET) drops it; one that fails or ends elsewhere (signed out) loads the page instead.
 */
const TAB_SWITCH = `(() => {
  const TABS = ["/", "/?tab=apps"]
  const KEEP = 30000
  const kept = new Map()
  const here = () => location.pathname + location.search
  let shown = here()
  const fetchTab = (url) => {
    const was = kept.get(url)
    if (was && Date.now() - was.at < KEEP) return was.page
    const page = fetch(url, { credentials: "same-origin" }).then((r) => {
      if (!r.ok || r.redirected || !(r.headers.get("content-type") || "").startsWith("text/html")) throw Error("not the tab")
      return r.text()
    })
    kept.set(url, { at: Date.now(), page })
    page.catch(() => kept.delete(url))
    return page
  }
  const write = window.fetch
  window.fetch = (input, init) => { if ((init?.method || input?.method || "GET").toUpperCase() !== "GET") kept.clear(); return write(input, init) }
  const ahead = () => {
    if (navigator.connection?.saveData || document.hidden) return
    const other = TABS.find((t) => t !== here()) ?? "/?tab=apps"
    setTimeout(() => fetchTab(other).catch(() => {}), 300)
  }
  const show = async (url, push, skipVt = false) => {
    let html
    try { html = await fetchTab(url) } catch { location.assign(url); return }
    const next = new DOMParser().parseFromString(html, "text/html")
    if (push) { history.replaceState({ ...history.state, y: scrollY }, ""); history.pushState({ tab: url }, "", url) }
    shown = url
    const sbY = document.getElementById("ob-sb")?.scrollTop ?? 0
    try { sessionStorage.setItem("openbelt.sidebar.scroll", String(sbY)) } catch {}
    const apply = () => {
      document.title = next.title
      document.body.replaceWith(next.body)
      for (const old of document.body.querySelectorAll("script")) {
        const script = document.createElement("script")
        for (const a of old.attributes) script.setAttribute(a.name, a.value)
        script.textContent = old.textContent
        old.replaceWith(script)
      }
      dispatchEvent(new Event("openbelt:swap"))
      scrollTo(0, push ? 0 : (history.state?.y ?? 0))
    }
    if (!skipVt && document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(apply)
    else apply()
    ahead()
  }
  const tabOf = (event) => {
    const link = event.target.closest?.("a[href]")
    const url = link?.getAttribute("href")
    return link && TABS.includes(url) && !link.target && !link.hasAttribute("download") ? url : null
  }
  addEventListener("pointerdown", (e) => { const url = tabOf(e); if (url && url !== here()) fetchTab(url).catch(() => {}) }, true)
  addEventListener("click", (e) => {
    const url = tabOf(e)
    if (!url || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    if (url !== here()) show(url, true)
  })
  addEventListener("popstate", (e) => { if (location.pathname === "/" && here() !== shown) show(here(), false, Boolean(e.hasUAVisualTransition)) })
  addEventListener("load", ahead)
})()`

const THEMED_PICTURES = `.picture img.light { display: none; }
:root[data-theme="light"] .picture img.light { display: block; }
:root[data-theme="light"] .picture img.dark { display: none; }
@media (prefers-color-scheme: light) {
  :root[data-theme="system"] .picture img.light { display: block; }
  :root[data-theme="system"] .picture img.dark { display: none; }
}`

const pictures = (src: string) =>
  `<img class="light" alt="" loading="lazy" src="${src}"><img class="dark" alt="" loading="lazy" src="${src}&amp;theme=dark">`

export const MAIN_CSS = `${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${TOP_CSS}${PALETTE_CSS}`

/** The button that opens ⌘K: the top bar's search box, a round search button on a phone. */
const PALETTE_BUTTON = `<button type="button" class="pal-open" data-palette aria-label="Search" aria-keyshortcuts="Meta+K Control+K">${icon("search")}<span>Search</span><span class="kbd" data-palette-key><span class="cmd">⌘</span>K</span></button>`

/** ⌘K's script for a page: OpenBelt's own (null) or an app's frame. */
const paletteScript = (app: PaletteApp | null) =>
  paletteJs(app, Object.fromEntries(PALETTE_ICONS.map((name) => [name, icon(name)])))

export const NAV_PREFETCH = `<script type="speculationrules">${JSON.stringify({
  prefetch: [
    {
      source: "document",
      where: {
        selector_matches: [
          "/",
          "/?tab=apps",
          "/?tab=apps&mine=1",
          "/?tab=starters",
          "/connections",
          "/settings",
          "/agents",
          "/admin/people",
          "/admin/groups",
          "/admin/requests",
          "/admin/events",
          "/admin/billing",
          "/admin/connections/add",
          "/admin/workspace",
        ]
          .map((path) => `a[href="${path}"]`)
          .concat(
            "a[data-app]",
            "[data-app] > a.cover",
            "[data-app] a.btn-secondary",
            "a.sb-row-main",
          )
          .join(", "),
      },
      eagerness: "moderate",
    },
  ],
})}</script>`

export const switcherPreconnect = (switcher: string) =>
  switcher.startsWith("/")
    ? ""
    : `<link rel="preconnect" href="${escape(new URL(switcher).origin)}">`

/**
 * Every page script's start: the page's life, which a tab switch (TAB_SWITCH) ends before the next tab's scripts run, and \`on\`,
 * which listens on the document or the window for that life only.
 */
export const MAIN_SCRIPT = `const life = (() => { window.openbeltPage?.abort(); window.openbeltPage = new AbortController(); return window.openbeltPage.signal })()
const on = (target, type, listener, options) => target.addEventListener(type, listener, { ...options, signal: life })
const viewingAs = document.querySelector("form.vas")
if (viewingAs) on(viewingAs, "submit", (event) => event.submitter?.setAttribute("aria-busy", "true"))
for (const switcherLink of document.querySelectorAll("[data-ws-switch]")) {
  const switcherLabel = switcherLink.querySelector(".ws-name")
  if (!switcherLabel) continue
  const label = switcherLabel.textContent
  switcherLink.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || switcherLink.target === "_blank") return
    switcherLabel.textContent = "Opening…"
    switcherLink.setAttribute("aria-busy", "true")
  })
  on(window, "pageshow", () => {
    switcherLabel.textContent = label
    switcherLink.removeAttribute("aria-busy")
    const menu = document.getElementById("you-menu")
    const button = document.getElementById("you-button")
    if (menu) menu.hidden = true
    button?.setAttribute("aria-expanded", "false")
  })
}
if (!location.pathname.startsWith("/a/") && new URL(location.href).searchParams.has("open")) {
  const address = new URL(location.href)
  address.searchParams.delete("open")
  history.replaceState(null, "", address.pathname + address.search + address.hash)
}
${TOP_SCRIPT}`

const STYLE = `
.address { display: flex; align-items: center; gap: var(--openbelt-space-xs); height: 32px; padding: 0 2px 0 var(--openbelt-space-xs); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-surface); font: var(--openbelt-type-mono-sm); }
.address span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.address .btn { height: 26px; width: 26px; }
main { --card-min: 280px; --card-gap: var(--openbelt-space-lg); min-width: 0; padding: 0 var(--openbelt-space-xl) var(--openbelt-space-3xl); }
.toolbar { position: sticky; top: 0; z-index: 2; display: flex; gap: var(--openbelt-space-xs); align-items: center; margin: 0 calc(-1 * var(--openbelt-space-xl)); padding: var(--openbelt-space-lg) var(--openbelt-space-xl) var(--openbelt-space-md); border-bottom: 1px solid transparent; background: var(--openbelt-color-neutral); transition: border-color var(--openbelt-duration) var(--openbelt-ease); }
.toolbar.stuck { border-bottom-color: var(--openbelt-color-border); }
#all[hidden] + .grid { margin-top: var(--openbelt-space-xs); }
.search { flex: 0 1 440px; }
.search #clear { position: absolute; right: 3px; top: 3px; height: 26px; gap: 6px; padding: 0 6px; font: var(--openbelt-type-body-sm); }
.search #clear .kbd { position: static; }
.search:has(#clear:not([hidden])) > .kbd { display: none; }
.search:has(#clear:not([hidden])) .input { padding-right: 76px; }
.toolbar .grow { flex: 1; }
.tools { display: contents; }
.select .shown { display: none; }
.toolbar > .select { flex: none; }
.shelf { margin: var(--openbelt-space-sm) 0 var(--openbelt-space-xl); }
.shelf header { display: flex; align-items: center; gap: var(--openbelt-space-xs); margin-bottom: var(--openbelt-space-sm); }
/* Section titles are headings (Jump back in, Just updated, All apps): the page's order is heading, then pictures. */
.shelf h2 { margin-right: auto; font: 650 20px/1.2 var(--openbelt-font-display); letter-spacing: var(--openbelt-tracking-h5); color: var(--openbelt-color-primary); }
.shelf header .btn { height: 26px; width: 26px; }
.track { display: grid; grid-auto-flow: column; grid-auto-columns: calc((100% - (var(--cols, 3) - 1) * var(--card-gap)) / var(--cols, 3)); gap: var(--card-gap); overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding-inline: 4px; padding: 4px 4px var(--openbelt-space-xs); margin: -4px -4px 0; scrollbar-width: none; }
.track::-webkit-scrollbar { display: none; }
.track > .app { scroll-snap-align: start; }
.heading { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; }
.heading h1 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.count { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; }
.seg .btn[aria-pressed="true"] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.seg .btn[aria-pressed="false"] { color: var(--openbelt-color-muted); }
/* About three times more room above a heading than under it, so each heading reads as part of what follows. */
.all { margin: 40px 0 var(--openbelt-space-xs); font: 650 20px/1.2 var(--openbelt-font-display); letter-spacing: var(--openbelt-tracking-h5); color: var(--openbelt-color-primary); }
.toolbar + .jump .all { margin-top: var(--openbelt-space-xs); }
.heading .signed-out { display: none; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--card-min), 1fr)); gap: var(--openbelt-space-xl) var(--card-gap); }
.app { position: relative; container-type: inline-size; display: flex; flex-direction: column; min-width: 0; color: var(--openbelt-color-primary); text-decoration: none; }
.panel { --pad: var(--openbelt-space-sm); --corner: max(var(--openbelt-radius-lg), 10cqi); position: relative; aspect-ratio: 16 / 11; overflow: hidden; padding: var(--pad) var(--pad) 0; border-radius: var(--corner); background: light-dark(color-mix(in oklab, var(--app) 14%, var(--openbelt-color-surface)), color-mix(in oklab, var(--app) 28%, var(--openbelt-color-surface))); transition: transform var(--openbelt-duration) var(--openbelt-ease), background-color var(--openbelt-duration) var(--openbelt-ease); }
.app:hover .panel { transform: translateY(-2px); }
/* Pressed, a card's tint deepens and it gives slightly. */
.app { -webkit-tap-highlight-color: transparent; }
.app:active .panel { transform: scale(0.985); background: light-dark(color-mix(in oklab, var(--app) 30%, var(--openbelt-color-surface)), color-mix(in oklab, var(--app) 46%, var(--openbelt-color-surface))); transition-duration: 60ms; }
@media (prefers-reduced-motion: reduce) { .app:active .panel { transform: none; } }
.picture { --inner: max(var(--openbelt-radius-sm), calc(var(--corner) - var(--pad))); position: relative; aspect-ratio: 4 / 3; overflow: hidden; border-radius: var(--inner) var(--inner) 0 0; background: var(--openbelt-color-surface); box-shadow: 0 2px 10px rgb(0 0 0 / 0.12), 0 0 0 0.5px rgb(0 0 0 / 0.06); }
.picture img { display: block; position: absolute; top: 0; left: -32.5%; width: 165%; max-width: none; height: auto; }
${THEMED_PICTURES}
.picture .wait { position: absolute; inset: 0; display: grid; place-items: center; align-content: center; gap: var(--openbelt-space-xs); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.picture .wait b { font: var(--openbelt-type-h3); letter-spacing: var(--openbelt-tracking-h3); color: var(--openbelt-color-border-strong); }
.app .body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; padding: var(--openbelt-space-xs) 2px 0; }
.app .name { font: var(--openbelt-type-body-md); font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The name line holds the app's ⋯ at its end: shown on hover (always on a touch screen), centred on the name, adding no height. */
.app .name:has(.card-more) { display: flex; align-items: center; gap: 4px; overflow: visible; }
.app .name > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.card-more { display: inline-grid; place-items: center; flex: none; width: 28px; height: 28px; margin: -6px -4px -6px 0; padding: 0; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); cursor: pointer; opacity: 0;
  transition: opacity var(--openbelt-duration) var(--openbelt-ease), background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.app:hover .card-more, .card-more:focus-visible, .card-more[aria-expanded="true"] { opacity: 1; }
.card-more:hover, .card-more[aria-expanded="true"] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.card-more:active { transform: scale(0.92); }
@media (hover: none) { .card-more { opacity: 1; } }
.app-menu { position: fixed; z-index: 20; min-width: 200px; }
.app-menu .menu-item[aria-busy="true"] { opacity: 0.55; cursor: progress; pointer-events: none; }
.app-menu .danger, .app-menu .danger > .icon { color: var(--openbelt-color-error); }
.app-menu .danger:hover, .app-menu .danger:focus { background: color-mix(in srgb, var(--openbelt-color-error) 10%, transparent); }
.app-menu .head { display: none; }
.menu-scrim { position: fixed; inset: 0; z-index: 19; }
.menu-scrim[hidden] { display: none; }
@keyframes spin { to { transform: rotate(360deg); } }
.about { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.about:empty { display: none; }
.app .foot { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-xs); min-width: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.author { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app .foot time, .app .status { flex-shrink: 0; white-space: nowrap; }
.jump { margin-bottom: 0; }
/* The heading's chevron moves the row along (and back to the start at its end), as a store's section heading does. */
.row-more { display: inline-flex; align-items: center; gap: 2px; padding: 0; border: 0; background: none; color: inherit; font: inherit; letter-spacing: inherit; cursor: pointer; }
.row-more .icon { width: 20px; height: 20px; color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.row-more:hover, .row-more:focus-visible { color: var(--openbelt-color-primary); }
.row-more:hover .icon, .row-more:focus-visible .icon { color: var(--openbelt-color-primary); transform: translateX(2px); }
.row-more:active .icon { transform: translateX(4px); }
@media (max-width: 820px), (pointer: coarse) { .row-more { min-height: 44px; margin: -10px 0; } }
.jumps { display: grid; grid-auto-flow: column; grid-auto-columns: 168px; gap: var(--openbelt-space-sm); overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding-inline: 4px; padding: 4px; margin: -4px; scrollbar-width: none; }
.jumps::-webkit-scrollbar { display: none; }
.jumps > .app { scroll-snap-align: start; }
.app.mini .name { font: 600 14px/1.3 var(--openbelt-font-body); }
.app.mini time { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
/* The frame of Today's and Apps' cards: 6 px of colour and a 9 px corner, not the growing ones of the old grid. */
.app.mini .panel { --pad: 6px; border-radius: 9px; corner-shape: round; }
.app.mini .picture { border-radius: 4px 4px 0 0; corner-shape: round; }
/* Under a clean picture, the app's name and when it was opened. */
.app.mini .line { display: flex; align-items: center; gap: 10px; padding-top: var(--openbelt-space-xs); }
/* Each picture (Jump back in's and the cards') sits on its app's colour, a step darker in dark mode so the row doesn't glow.
   Hovered, the full colour; pressed, the picture drops a pixel and spreads its shadow, as if pushed onto the colour. */
@property --l { syntax: "<number>"; inherits: true; initial-value: 0.82; }
.app:is(.mini, .pictured) { --rest: 0.82; --lit: 1; --lift: 0 6px 18px rgb(0 0 0 / 0.35); --sunk: 0 0 14px 2px rgb(0 0 0 / 0.45); }
:root[data-theme="light"] .app:is(.mini, .pictured) { --rest: 0.92; --lit: 1.02; --lift: 0 3px 10px rgb(0 0 0 / 0.16), 0 0 0 0.5px rgb(0 0 0 / 0.08); --sunk: 0 0 12px 1px rgb(0 0 0 / 0.22); }
@media (prefers-color-scheme: light) { :root[data-theme="system"] .app:is(.mini, .pictured) { --rest: 0.92; --lit: 1.02; --lift: 0 3px 10px rgb(0 0 0 / 0.16), 0 0 0 0.5px rgb(0 0 0 / 0.08); --sunk: 0 0 12px 1px rgb(0 0 0 / 0.22); } }
.app:is(.mini, .pictured) .panel { --l: var(--rest); background: linear-gradient(150deg, oklch(from color-mix(in oklab, var(--app) 80%, white) calc(l * var(--l)) c h), oklch(from var(--app) calc(l * var(--l)) c h) 72%); transition: --l var(--openbelt-duration) var(--openbelt-ease); }
.app:is(.mini, .pictured):hover .panel, .app:is(.mini, .pictured):active .panel { --l: var(--lit); transform: none; }
.app:is(.mini, .pictured) .picture { box-shadow: var(--lift); transition: transform 70ms var(--openbelt-ease), box-shadow 70ms var(--openbelt-ease); }
.app:is(.mini, .pictured):active .picture { transform: translateY(1px); box-shadow: var(--sunk); }
/* The corner grows with the card (as an app icon's does), so a phone's narrow card and the wide hero read as one shape; the
   picture's corner is the panel's less its padding. Where the browser draws corner-shape, it's iOS's continuous corner
   (superellipse(1.3), 13% of the width, measured off an iOS 26 alert); elsewhere a round one a little smaller. */
@supports (corner-shape: superellipse(1.3)) {
  .panel { --corner: max(var(--openbelt-radius-lg), 13cqi); corner-shape: superellipse(1.3); }
  .picture { corner-shape: superellipse(1.3); }
}
.more { display: flex; margin: var(--openbelt-space-lg) auto 0; }
.more[hidden] { display: none; }
mark { background: var(--openbelt-color-subtle); color: inherit; border-radius: 2px; }
.tiles.app-mock > i:nth-child(3) { display: grid; grid-template-rows: auto auto auto 1fr; place-items: stretch; gap: 5px; padding: 12px; }
.tiles.app-mock b { justify-self: start; }
.tiles b { width: 46%; height: 6px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-border-strong); }
.tiles u { display: block; height: 4px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-border); }
.tiles > i > u:nth-of-type(2) { width: 70%; }
.tiles s { display: flex; align-items: end; gap: 4px; min-height: 0; }
.tiles s u { flex: 1; height: 55%; border-radius: 2px; background: var(--openbelt-color-border); }
.tiles s u:nth-child(2) { height: 100%; background: var(--openbelt-color-border-strong); }
.tiles s u:nth-child(3) { height: 35%; }
/* No apps yet: two steps in order, each a solid row with its one action. Connect turns step 1 done. */
.start .steps { display: grid; gap: var(--openbelt-space-xs); width: min(480px, 100%); margin: var(--openbelt-space-sm) 0 0; padding: 0; list-style: none; text-align: left; }
.start .step { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-subtle); }
.start .step .n { display: grid; place-items: center; flex: none; width: 26px; height: 26px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); font-weight: 600; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.start .step.done .n { background: var(--openbelt-color-success); color: var(--openbelt-color-on-primary); }
.start .step .what { flex: 1; min-width: 0; }
.start .step .what b { display: block; color: var(--openbelt-color-primary); font-weight: 550; }
.start .step .what span { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow-wrap: anywhere; }
.start .step .btn { flex: none; }
.start .step .btn-plain { background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
.start .more-starters { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
/* Apps' two tabs, under the bar on every visit: the workspace's apps, and the starters anyone in it can add. */
.tabs { margin: 0 0 var(--openbelt-space-sm); }
.tabs + .jump .all, .tabs + .shelf, .tabs + #all { margin-top: var(--openbelt-space-xl); }
.add { position: relative; flex: none; }
.mark svg { display: block; width: 100%; height: 100%; }
.what { flex: 1; min-width: 0; }
.what b { display: block; font-weight: 550; color: var(--openbelt-color-primary); }
.what span { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.srow { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-xs) 6px; border-radius: var(--openbelt-radius-md); color: var(--openbelt-color-primary); text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.srow:hover { background: var(--openbelt-color-subtle); }
.srow > .icon { flex: none; color: var(--openbelt-color-muted); }
.srow .added { padding: 0 var(--openbelt-space-sm); color: var(--openbelt-color-muted); font-weight: 550; }
.srow .mark { flex: none; width: 36px; height: 36px; }
.srow .what span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.srow .btn, .starter > .btn { flex: none; }
[data-starter] .spin { display: none; width: 12px; height: 12px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; corner-shape: round; animation: spin 0.7s linear infinite; }
[data-starter][aria-busy="true"] { pointer-events: none; opacity: 0.8; }
[data-starter][aria-busy="true"] .spin { display: inline-block; }
.starter-error { margin: var(--openbelt-space-xs) 0 0; color: var(--openbelt-color-error); font: var(--openbelt-type-body-sm); }
/* A starter's page: its picture beside what it is, Add (or Open and Remove), and what's inside; one column on a phone. */
.crumb { display: inline-flex; align-items: center; gap: 2px; margin: var(--openbelt-space-md) 0; color: var(--openbelt-color-muted); font-weight: 550; text-decoration: none; }
.crumb:hover { color: var(--openbelt-color-primary); }
.sp { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: var(--openbelt-space-2xl); align-items: start; }
.sp-pic .panel { --pad: var(--openbelt-space-lg); --corner: 28px; aspect-ratio: 16 / 11; padding: var(--pad) 10% 0; }
.app.sp-pic:hover .panel { transform: none; }
.sp-pic .picture.glyph { display: grid; place-items: center; background: color-mix(in oklab, var(--app) 8%, var(--openbelt-color-surface)); }
.sp-pic .picture.glyph svg { width: 22cqi; height: 22cqi; }
.sp-head { display: flex; gap: var(--openbelt-space-sm); align-items: center; }
.sp-head .mark { flex: none; width: 56px; height: 56px; }
.sp-head h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.sp-head p { margin: 2px 0 0; color: var(--openbelt-color-muted); }
.sp-acts { display: flex; gap: var(--openbelt-space-xs); margin: var(--openbelt-space-lg) 0 0; }
.sp-acts .btn { flex: 1; justify-content: center; }
.sp-acts .remove { flex: none; color: var(--openbelt-color-error); }
/* The app that already has the starter's name, above Add as journal-2 (or Open and Remove, once added). */
.taken { display: flex; align-items: center; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-lg) 0 0; padding: var(--openbelt-space-sm); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); }
.taken + .sp-acts { margin-top: var(--openbelt-space-xs); }
.taken .initial { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: light-dark(color-mix(in oklab, var(--app) 22%, var(--openbelt-color-surface)), color-mix(in oklab, var(--app) 40%, var(--openbelt-color-surface))); color: var(--openbelt-color-primary); font-weight: 650; }
.taken .what span { display: block; }
.facts { display: grid; gap: var(--openbelt-space-md); margin: var(--openbelt-space-xl) 0 0; }
.facts dt { margin-bottom: 4px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-weight: 550; }
.facts dd { margin: 0; line-height: 1.6; }
.facts code { padding: 1px 6px; border-radius: 6px; background: var(--openbelt-color-subtle); font: var(--openbelt-type-mono-sm); }
.prompt { display: flex; gap: var(--openbelt-space-sm); align-items: flex-start; padding: var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-sm) var(--openbelt-space-md); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); }
.prompt p { flex: 1; margin: 0; font: var(--openbelt-type-body-sm); }
.prompt .btn { flex: none; }
.frows { display: grid; gap: 2px; }
.frows > .srow { min-width: 0; }
.srow .what { flex: 1; min-width: 0; }
.srow:active { background: var(--openbelt-color-border); }
.start .step .btn-plain:hover { background: color-mix(in srgb, var(--openbelt-color-neutral) 70%, var(--openbelt-color-border)); }
.asks { margin: var(--openbelt-space-md) 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.asks a { color: var(--openbelt-color-primary); }
@media (max-width: 820px) {
  main { padding: 0 var(--openbelt-space-md) var(--openbelt-space-3xl); }
  main { --card-min: 200px; --card-gap: var(--openbelt-space-sm); }
  /* One bar on a phone, as the app frame's panel has: menu, Apps and the count, sticky, over a hairline; search and sort share the row under it. */
  .toolbar { display: contents; }
  .heading { position: sticky; top: 0; z-index: 3; min-height: 52px; margin: 0 calc(-1 * var(--openbelt-space-md)); padding: 0 var(--openbelt-space-md) 0 var(--openbelt-space-2xs); gap: var(--openbelt-space-2xs); border-bottom: 1px solid var(--openbelt-color-border); background: var(--openbelt-color-neutral); }
  .heading h1 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); margin-left: 2px; }
  .tools { display: flex; gap: var(--openbelt-space-xs); padding: var(--openbelt-space-sm) 0 var(--openbelt-space-2xs); }
  .tools .input { height: 36px; }
  /* The sort shows its choice at 13 px over a see-through 16 px select: under 16 px, iOS Safari zooms into a field it opens. */
  .tools .select { flex: none; }
  .tools .select .shown { display: flex; align-items: center; height: 36px; padding: 0 32px 0 12px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); font: var(--openbelt-type-label); font-weight: 400; }
  .tools .select select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; }
  .tools .select:has(select:focus-visible) .shown { box-shadow: 0 0 0 3px color-mix(in srgb, var(--openbelt-color-primary) 14%, transparent); }
  .search #clear { top: 0; height: var(--openbelt-control-height); }
  .toolbar + .jump .all { margin-top: var(--openbelt-space-md); }
  .jump { margin: 0 calc(-1 * var(--openbelt-space-md)); }
  .jump .all { margin-left: var(--openbelt-space-md); margin-right: var(--openbelt-space-md); }
  .jumps { grid-auto-columns: 148px; padding: 4px var(--openbelt-space-md); margin: -4px 0; scroll-padding-inline: var(--openbelt-space-md); }
  .app .name { font: 600 14px/1.3 var(--openbelt-font-body); }
  .toolbar .grow { display: none; }
  .search { flex: 1 1 auto; }
  .search .kbd, .heading .kbd { display: none; }
  .heading { flex-wrap: wrap; row-gap: var(--openbelt-space-2xs); }
  .heading #clear { margin-left: auto; }
  .heading .signed-out { display: block; flex-basis: 100%; padding: 0 0 var(--openbelt-space-xs) 6px; color: var(--openbelt-color-muted); }
  .search .input { padding-right: 10px; }
  .grid { row-gap: var(--openbelt-space-lg); }
  .shelf header .btn { display: none; }
  /* The featured app's name, description and owner beside a small Open, not stacked over a full-width button. */
  .sp { grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
  .sp-pic .panel { --pad: var(--openbelt-space-sm); --corner: 20px; }
  .add .label { display: none; }
  .add > .btn { width: 36px; height: 36px; padding: 0; }
}
@media (max-width: 820px) {
  .card-more { opacity: 1; }
}
/* On a phone the menu is a sheet from the bottom, under the app's name, and the question to delete is one too. */
@media (max-width: 560px) {
  .app-menu { left: 0 !important; right: 0; top: auto !important; bottom: 0; min-width: 0; padding: var(--openbelt-space-xs) var(--openbelt-space-xs) calc(var(--openbelt-space-sm) + env(safe-area-inset-bottom)); border-radius: var(--openbelt-radius-lg) var(--openbelt-radius-lg) 0 0; }
  .app-menu .head { display: grid; gap: 2px; padding: var(--openbelt-space-xs) var(--openbelt-space-sm) var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-2xs); border-bottom: 1px solid var(--openbelt-color-border); }
  .app-menu .head b { font: 600 15px/1.3 var(--openbelt-font-body); overflow-wrap: anywhere; }
  .app-menu .head span { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
  .app-menu .menu-item { height: 48px; padding: 0 var(--openbelt-space-sm); font-size: 16px; }
  .app-menu .menu-sep { display: none; }
  .menu-scrim { background: rgb(12 11 10 / 0.32); }
  .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .panel { --pad: var(--openbelt-space-xs); }
  .track { grid-auto-columns: 46%; }
}
`

const SCRIPT = `{
${MAIN_SCRIPT}
const data = JSON.parse(document.getElementById("data").textContent)
const now = Date.now()
const state = { q: data.q, sort: data.sort, total: data.total, next: data.next }
const grid = document.getElementById("grid")
const ago = (iso) => { if (!iso) return "not live"; const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000)); return m < 1 ? "just now" : m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : m < 10080 ? Math.round(m / 1440) + "d" : Math.round(m / 10080) + "w" }
const dated = (root) => { for (const el of root.querySelectorAll("[data-ago]")) { if (!el.dataset.ago) continue; const said = ago(el.dataset.ago); const verb = el.dataset.long || "updated"; el.textContent = el.dataset.long === undefined ? said : said === "just now" ? verb + " just now" : verb + " " + said + " ago" } }
const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
const mark = (text, q) => { const i = q ? text.toLowerCase().indexOf(q) : -1; return i < 0 ? esc(text) : esc(text.slice(0, i)) + "<mark>" + esc(text.slice(i, i + q.length)) + "</mark>" + esc(text.slice(i + q.length)) }
const marked = (root) => {
  const q = state.q.trim().toLowerCase()
  for (const el of root.querySelectorAll(".app")) for (const part of el.querySelectorAll(".name > span, .about")) part.innerHTML = mark(part.textContent, q)
}
const waits = (root) => {
  for (const el of root.querySelectorAll(".picture[data-wait]")) {
    let tries = 0
    const look = () => fetch("/a/" + el.dataset.wait + "/_shot", { cache: "no-store" }).then((r) => {
      if (r.ok) { el.innerHTML = ${JSON.stringify(pictures("/a/APP/_shot?t=NOW"))}.replaceAll("APP", el.dataset.wait).replaceAll("NOW", Date.now()); return }
      if (++tries < 40) setTimeout(look, 4000)
    }, () => {})
    setTimeout(look, 4000)
  }
}
const asked = () => {
  const p = new URLSearchParams()
  if (data.tab === "apps") p.set("tab", "apps")
  if (data.mine) p.set("mine", "1")
  if (state.q.trim()) p.set("q", state.q.trim())
  if (state.sort !== "people") p.set("sort", state.sort)
  return p
}
// The server finds, sorts and pages (a workspace can have thousands of apps); each change asks it again, and only the newest answer shows.
let asking = 0
// The grid says it's busy (aria-busy) from a change until its answer shows: for assistive technology, and for checks to wait on.
const busy = (on) => { if (!grid) return; if (on) grid.setAttribute("aria-busy", "true"); else grid.removeAttribute("aria-busy") }
const load = (from) => {
  const mine = ++asking
  busy(true)
  const p = asked()
  p.set("grid", "1")
  if (from) p.set("from", String(from))
  return fetch("/?" + p, { cache: "no-store" }).then((r) => r.json()).then((page) => {
    if (mine !== asking || !grid) return
    // No apps left (the last one deleted) and no search: the empty boxed (how to start, the starters) is the server's to draw.
    if (page.total === 0 && !state.q) return location.reload()
    const got = document.createElement("template")
    got.innerHTML = page.html
    dated(got.content)
    marked(got.content)
    waits(got.content)
    if (from) grid.append(got.content)
    else grid.replaceChildren(got.content)
    state.total = page.total
    state.next = page.next
    const shown = asked().toString()
    history.replaceState(history.state, "", shown ? "?" + shown : location.pathname)
    busy(false)
    render()
  }, () => { if (mine === asking) busy(false) })
}
let typing
const changed = () => { clearTimeout(typing); load(0) }
function render() {
  if (!grid) return
  document.getElementById("clear").hidden = state.q.trim() === ""
  const none = document.getElementById("none")
  none.hidden = state.total > 0
  // With nothing searched, an empty Yours has nothing to clear.
  const searched = state.q.trim() !== ""
  none.querySelector(".none-q").hidden = !searched && data.mine
  none.querySelector(".none-mine").hidden = searched || !data.mine
  document.getElementById("count").textContent = String(state.total)
  document.getElementById("more").hidden = state.next === null
}
const copied = (button) => {
  button.dataset.was ??= button.innerHTML
  button.innerHTML = ${JSON.stringify(icon("check"))} + (button.textContent.trim() === "" ? "" : "Copied")
  clearTimeout(button.t)
  button.t = setTimeout(() => { button.innerHTML = button.dataset.was }, 1400)
}
const reset = () => { state.q = ""; const q = document.getElementById("q"); if (q) q.value = "" }
on(document, "click", (e) => {
  const t = e.target.closest("[data-copy], [data-jumps], #clear, #clear-none, #more")
  if (!t) return
  if (t.dataset.jumps !== undefined) { const row = document.querySelector(".jumps"); const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 4; row.scrollTo({ left: end ? 0 : row.scrollLeft + row.clientWidth * 0.8, behavior: "smooth" }); return }
  if (t.dataset.copy) { navigator.clipboard?.writeText(t.dataset.copy).catch(() => {}); copied(t); return }
  if (t.id === "more") { if (state.next !== null) load(state.next); return }
  reset()
  changed()
})
// iOS shows :active only on a page that listens for touches.
on(document, "touchstart", () => {}, { passive: true })
document.getElementById("q")?.addEventListener("input", (e) => { state.q = e.target.value; clearTimeout(typing); busy(true); typing = setTimeout(() => load(0), 150) })
document.getElementById("sort")?.addEventListener("change", (e) => { state.sort = e.target.value; changed() })
on(window, "resize", () => render())
{
  // Back from an app: the back/forward cache restores the page as it was; when the browser loads it again instead (or on
  // a reload), the place kept here (where the page was scrolled, how many cards Show more had loaded) is put back.
  history.scrollRestoration = "manual"
  on(window, "pagehide", () => history.replaceState({ ...history.state, gallery: { y: scrollY, cards: grid?.children.length ?? 0 } }, ""))
  const arrived = performance.getEntriesByType("navigation")[0]?.type
  const kept = history.state?.gallery
  if (kept && (arrived === "back_forward" || arrived === "reload")) {
    const more = () => {
      const had = grid?.children.length ?? 0
      return had < kept.cards && state.next !== null ? load(state.next).then(() => (grid.children.length > had ? more() : undefined)) : Promise.resolve()
    }
    more().then(() => scrollTo(0, kept.y))
  }
  // A page shown again from a cache may be for someone who has since signed out or in: it loads again if so.
  const recheck = () => fetch("/_me", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((who) => { if ((who?.email ?? null) !== data.viewer) location.reload() }, () => {})
  on(window, "pageshow", (e) => { if (e.persisted) recheck() })
  if (arrived === "back_forward") recheck()
}
on(document, "keydown", (e) => {
  const typed = e.target.matches("input, select, textarea")
  // Apps and the starters search their own box; elsewhere / opens ⌘K (palette.ts).
  const box = document.querySelector("#q, #sq")
  if (e.key === "/" && !typed && box) { e.preventDefault(); box.focus() }
  if (e.key === "Escape") { if (typed) e.target.blur(); if (state.q) { reset(); changed() } }
})
dated(document)
marked(document)
waits(document)
// Capture: Add sits inside a starter's card or row, a link to its page, and adds instead of following it.
on(document, "click", async (e) => {
  const add = e.target.closest("[data-starter]")
  if (!add) return
  e.preventDefault()
  e.stopPropagation()
  if (add.getAttribute("aria-busy") === "true") return
  const error = document.getElementById("starter-error")
  add.setAttribute("aria-busy", "true")
  error.hidden = true
  try {
    const response = await fetch("/_starters/" + encodeURIComponent(add.dataset.starter), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ form: data.form, app: add.dataset.as }) })
    const said = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(said.error || "Couldn't add it. Try again.")
    location.href = said.url
  } catch (failed) {
    error.textContent = failed.message
    error.hidden = false
    add.removeAttribute("aria-busy")
  }
}, true)
// Change: what should change in an app, copied as a prompt for the person's own agent (OpenBelt runs none).
const changeApp = document.getElementById("change-app")
if (changeApp) {
  const what = document.getElementById("change-app-what")
  const copy = document.getElementById("change-app-copy")
  const label = copy.querySelector("span")
  changeApp.addEventListener("click", (e) => { if (e.target === changeApp || e.target.closest("[data-close]")) changeApp.close() })
  what.addEventListener("input", () => { copy.disabled = what.value.trim() === "" })
  copy.addEventListener("click", () => {
    const asked = what.value.trim().replace(/[.\\s]+$/, "")
    if (!asked) return
    const prompt = "Change the app " + data.changing + " in the " + data.workspace + " workspace on OpenBelt (" + data.mcp + "): " + asked + ". Deploy it to a preview first and check it; I'll make it live from the app's panel."
    copy.setAttribute("aria-busy", "true")
    Promise.resolve(navigator.clipboard?.writeText(prompt)).then(() => { label.textContent = "Copied. Paste it into your agent" }, () => { label.textContent = "Couldn't copy" }).finally(() => {
      copy.removeAttribute("aria-busy")
      setTimeout(() => { label.textContent = "Copy prompt" }, 2400)
    })
  })
  history.replaceState(history.state, "", location.pathname)
  changeApp.showModal()
  what.focus()
}
// The Starters tab's search: every starter is on the page, so it filters them there (on a starter's page, the others).
const starterSearch = document.getElementById("sq")
starterSearch?.addEventListener("input", () => {
  const q = starterSearch.value.trim().toLowerCase()
  let shown = 0
  for (const card of document.querySelectorAll("main [data-find]")) { card.hidden = q !== "" && !card.dataset.find.includes(q); if (!card.hidden) shown++ }
  const none = document.getElementById("no-starters")
  if (none) none.hidden = shown > 0
})
const dialog = document.getElementById("connect")
if (dialog) {
  const step = (name) => { for (const s of dialog.querySelectorAll("[data-step]")) s.hidden = s.dataset.step !== name }
  dialog.addEventListener("close", () => step("pick"))
  for (const opener of document.querySelectorAll("[data-open=connect]")) opener.addEventListener("click", () => { changeApp?.close(); step("pick"); dialog.showModal() })
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog || e.target.closest("[data-close]")) { dialog.close(); return }
    if (e.target.closest("[data-copy]")) document.getElementById("step-connect")?.classList.add("done")
    const to = e.target.closest("[data-step-to]")
    if (to) step(to.dataset.stepTo)
  })
}
// The empty boxed (no apps yet) shows the first one an agent makes: it asks until there is one. Not the Starters tab, which has no grid either.
if (document.querySelector(".start")) {
  const poll = () => life.aborted || fetch("/?grid=1", { cache: "no-store" }).then((r) => r.json()).then((s) => { if (s.total > 0) location.reload(); else setTimeout(poll, 3000) }, () => setTimeout(poll, 3000))
  setTimeout(poll, 3000)
}
// Each app's ⋯ opens the one menu, below the ⋯ (above it near the bottom), or as a sheet on a phone. Delete asks first.
const menu = document.getElementById("app-menu")
if (menu) {
  const scrim = document.querySelector(".menu-scrim")
  const confirmBox = document.getElementById("confirm-delete")
  const sheet = () => matchMedia("(max-width: 560px)").matches
  const items = () => [...menu.querySelectorAll('[role="menuitem"]')].filter((el) => !el.hidden)
  let opener = null
  const close = (focus) => {
    if (menu.hidden) return
    menu.hidden = true
    scrim.hidden = true
    opener?.setAttribute("aria-expanded", "false")
    if (focus) opener?.focus()
  }
  const open = (button, pointer) => {
    opener = button
    const name = button.dataset.more
    const may = button.dataset.manage !== undefined
    menu.dataset.app = name
    menu.querySelector(".head b").textContent = name
    const holder = button.closest(".app, .copy")
    menu.querySelector(".head span").textContent = holder?.dataset.about ?? holder?.querySelector(".about")?.textContent ?? ""
    menu.querySelector('[data-act="about"]').href = "/_apps/" + encodeURIComponent(name)
    menu.querySelector('[data-act="open"]').href = location.origin + "/a/" + encodeURIComponent(name)
    const pinBtn = menu.querySelector('[data-act="pin"]')
    if (pinBtn) {
      const canPin = Boolean(data.form)
      const isPinned = window.openbeltPinned ? window.openbeltPinned().has(name) : false
      pinBtn.hidden = !canPin
      pinBtn.dataset.pinned = isPinned ? "1" : "0"
      pinBtn.querySelector("span").textContent = isPinned ? "Unpin from sidebar" : "Pin to sidebar"
    }
    menu.querySelector('[data-act="delete"]').hidden = !may
    menu.querySelector(".menu-sep").hidden = !may
    menu.hidden = false
    scrim.hidden = false
    button.setAttribute("aria-expanded", "true")
    if (!sheet()) {
      const at = button.getBoundingClientRect()
      const size = menu.getBoundingClientRect()
      const below = at.bottom + 4 + size.height <= innerHeight - 8
      menu.style.top = (below ? at.bottom + 4 : Math.max(8, at.top - 4 - size.height)) + "px"
      menu.style.left = Math.max(8, Math.min(at.right - size.width, innerWidth - size.width - 8)) + "px"
    }
    ;(pointer ? menu : items()[0])?.focus({ preventScroll: true })
  }
  // Capture, so a ⋯ inside a card's link opens the menu instead of the app.
  on(document, "click", (e) => {
    const button = e.target.closest(".card-more")
    if (button) {
      e.preventDefault()
      e.stopPropagation()
      const again = button === opener && !menu.hidden
      close(false)
      if (!again) open(button, e.detail > 0)
      return
    }
    if (!menu.hidden && !menu.contains(e.target)) close(false)
  }, true)
  menu.addEventListener("keydown", (e) => {
    const all = items()
    const i = all.indexOf(document.activeElement)
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (step) { e.preventDefault(); all[i === -1 ? (step > 0 ? 0 : all.length - 1) : (i + step + all.length) % all.length]?.focus() }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true) }
    else if (e.key === "Tab") close(false)
  })
  on(window, "scroll", () => { if (!sheet()) close(false) }, { passive: true })
  on(window, "resize", () => close(false))
  const gone = confirmBox.querySelector("h2 + p")
  const goes = gone.textContent
  const ask = (name, stays) => {
    confirmBox.dataset.app = name
    confirmBox.querySelector("h2").textContent = "Delete " + name + "?"
    gone.textContent = stays ? goes + " " + stays : goes
    const error = confirmBox.querySelector(".error")
    error.hidden = true
    error.textContent = ""
    confirmBox.showModal()
    confirmBox.querySelector("[data-keep]").focus()
  }
  menu.addEventListener("click", (e) => {
    const t = e.target.closest("[data-act]")
    if (!t) return
    const name = menu.dataset.app
    if (t.dataset.act === "open" || t.dataset.act === "about") return close(false)
    if (t.dataset.act === "pin") {
      if (t.getAttribute("aria-busy") === "true") return
      const next = t.dataset.pinned !== "1"
      window.openbeltTogglePin?.(name, next, t).then((ok) => { if (ok) close(false) })
      return
    }
    if (t.dataset.act === "link") {
      navigator.clipboard?.writeText(location.origin + "/a/" + encodeURIComponent(name)).catch(() => {})
      const label = t.querySelector("span")
      label.textContent = "Copied"
      setTimeout(() => { label.textContent = "Copy link"; close(false) }, 700)
      return
    }
    if (t.dataset.act === "delete") { close(false); ask(name) }
  })
  // Capture, so Remove inside an added starter's link asks instead of opening the app.
  on(document, "click", (e) => { const remove = e.target.closest("[data-remove]"); if (!remove) return; e.preventDefault(); e.stopPropagation(); ask(remove.dataset.remove, remove.dataset.stays) }, true)
  confirmBox.addEventListener("click", async (e) => {
    const box = confirmBox.getBoundingClientRect()
    const outside = e.target === confirmBox && (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
    if (outside || e.target.closest("[data-keep]")) return confirmBox.close()
    const go = e.target.closest("[data-confirm]")
    if (!go || go.getAttribute("aria-busy") === "true") return
    const name = confirmBox.dataset.app
    const error = confirmBox.querySelector(".error")
    go.setAttribute("aria-busy", "true")
    error.hidden = true
    try {
      const response = await fetch("/a/" + encodeURIComponent(name) + "/_delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ form: data.form }) })
      const said = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(said.error || "Couldn't delete " + name + ". Try again.")
      confirmBox.close()
      // On the Starters tab, the starter's card goes back to Add: the server's to draw.
      if (!grid) return location.reload()
      if (!grid) return location.reload()
      for (const el of document.querySelectorAll('.app[data-app="' + CSS.escape(name) + '"]')) el.remove()
      window.openbeltRefreshSidebar?.()
      load(0)
    } catch (failed) {
      error.textContent = failed.message
      error.hidden = false
    } finally {
      go.removeAttribute("aria-busy")
    }
  })
}
render()
}`

const SORTS = [
  ["people", "Most used"],
  ["updated", "Updated"],
  ["created", "Newest"],
  ["name", "Name"],
] as const

/** The app's tinted panel with its picture: the card's top, and the hero's. */
const panel = (app: Card, over = "") => {
  const caption = !app.entered
    ? ""
    : app.updated === null
      ? "Only in preview environments"
      : app.coming
        ? "Taking a picture"
        : ""

  const picture =
    app.shot === null
      ? `<div class="picture" ${app.coming ? `data-wait="${escape(app.name)}"` : ""}><div class="wait"><b>${escape(initials(app.name))}</b>${caption && `<span>${caption}</span>`}</div></div>`
      : `<div class="picture">${pictures(`${escape(appPath(app.name))}_shot?v=${encodeURIComponent(app.shot)}`)}</div>`

  return `<div class="panel">${picture}${over}</div>`
}

const opens = (app: Card, origin: string) =>
  `href="${escape(`${origin}/a/${app.name}`)}" data-app="${escape(app.name)}" style="--app:${escape(app.color)}"`

/** When it went live (the page's script says how long ago), or why it isn't. */
const when = (app: Card, long = false) =>
  app.updated === null
    ? `<span class="status">${app.entered ? "Not live" : "Not published"}</span>`
    : `<time datetime="${escape(app.updated)}" data-ago="${escape(app.updated)}"${long ? " data-long" : ""}>${escape(app.updated.slice(0, 10))}</time>`

/** The ⋯ that opens the app's menu (one menu for the page, moved to it by the page script): About, Open in new tab, Copy link, Delete. */
const more = (app: Card) =>
  `<button type="button" class="card-more" aria-label="More for ${escape(app.name)}" aria-haspopup="menu" aria-expanded="false" aria-controls="app-menu" data-more="${escape(app.name)}"${app.manage ? " data-manage" : ""}>${icon("moreHorizontal")}</button>`

/** An app's tile: its icon (or first letter) on its colour. */
const appTile = (app: Card, size: number) =>
  `<span class="app-tile" style="--tile:${escape(app.color)};--size:${size}px" aria-hidden="true">${app.icon ?? escape(app.name.charAt(0))}</span>`

/**
 * An app as a card: its picture on its colour, then its name and how long ago it went live on one line. The card opens the app;
 * on Apps its ⋯ (About, Open in new tab, Copy link, Delete) ends the line. A rank puts its number on the picture; big is Most
 * used's first, small the rest of Today. What it does is its data-about, for the menu's sheet on a phone.
 */
const card = (
  app: Card,
  origin: string,
  { rank, size, menu }: { rank?: number; size?: "big" | "small"; menu?: boolean } = {},
) =>
  `<div class="app pictured${size === undefined ? "" : ` ${size}`}" data-app="${escape(app.name)}" data-about="${escape(app.description)}" style="--app:${escape(app.color)}"><a class="cover" href="${escape(`${origin}/a/${app.name}`)}" aria-label="Open ${escape(app.name)}"></a>${panel(app, rank === undefined ? "" : `<span class="rank-n">${rank}</span>`)}<div class="line"><div class="name"><span>${escape(app.name)}</span></div>${when(app)}${menu === true ? more(app) : ""}</div></div>`

/** The apps the viewer opened last, small, in a row that scrolls sideways: back to what they were using in one tap. */
const jumpBackIn = (jump: Gallery["jump"], origin: string, shown: boolean) =>
  jump.length === 0
    ? ""
    : `<section class="jump" id="jump"${shown ? "" : " hidden"}><h2 class="all"><button type="button" class="row-more" data-jumps aria-label="Jump back in: show more">Jump back in${icon("chevronRight")}</button></h2><div class="jumps">${jump
        .map(
          ({ card: app, opened }) =>
            `<a class="app mini" ${opens(app, origin)}>${panel(app)}<div class="line"><div class="body"><div class="name"><span>${escape(app.name)}</span></div><time datetime="${escape(opened)}" data-ago="${escape(opened)}" data-long="opened">${escape(opened.slice(0, 10))}</time></div></div></a>`,
        )
        .join("")}</div></section>`

/** A page of Apps' list: the page and its script (`/?grid=1`) both take it from here. */
export const galleryParts = (cards: ReadonlyArray<Card>, origin: string) => ({
  grid: galleryCards(cards, origin),
})

const signedOut = (viewer: Home["viewer"]) =>
  viewer === null ? `<p class="signed-out">Not signed in. Settings need a sign-in.</p>` : ""

export const tiles = (front: string, kind = "") =>
  `<div class="art tiles${kind === "" ? "" : ` ${kind}`}" aria-hidden="true"><i></i><i></i><i>${front}</i></div>`

const STACK = tiles("<b></b><u></u><u></u><s><u></u><u></u><u></u></s>", "app-mock")

/** Each agent's commands to add OpenBelt for every folder and sign in (OAuth): no token to paste. Codex signs in as it adds. */
const AGENT_COMMANDS = (address: string) =>
  [
    [
      "claude",
      "Claude Code",
      `claude mcp add --scope user --transport http openbelt ${address}\nclaude mcp login openbelt`,
    ],
    ["codex", "Codex", `codex mcp add openbelt --url ${address}`],
    ["pi", "Pi", `pi mcp add openbelt --url ${address}\npi mcp login openbelt`],
    [
      "opencode",
      "OpenCode",
      `opencode mcp add openbelt --url ${address} --global\nopencode mcp auth openbelt`,
    ],
  ] as const

/** A copyable command or value box with a one-click copy button (shared by Connect an agent and Settings). */
export const copyField = (text: string, what: string, id = "") =>
  `<div class="copy-field"><code${id === "" ? "" : ` id="${id}"`}>${escape(text)}</code><button class="btn btn-ghost btn-square" type="button" data-copy="${escape(text)}" aria-label="Copy ${what}" title="Copy ${what}">${icon("copy")}</button></div>`

/** What Copy prompt copies: any agent reads the workspace's /auth.md and connects itself. */
const connectPrompt = (origin: string) => `Read ${origin}/auth.md, then connect to my OpenBelt`

/** Styles for the shared Connect an agent sheet and empty-state picker (Home and Settings -> Agents). */
export const AGENT_CONNECT_CSS = `dialog.agent-connect [data-step]:not([hidden]) { display: grid; gap: var(--openbelt-space-md); }
.agent-connect .line { display: flex; align-items: center; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md) var(--openbelt-space-md) var(--openbelt-space-md) var(--openbelt-space-lg); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); }
.mark-stack { display: inline-flex; margin-right: auto; gap: var(--openbelt-space-2xs); }
.mark-stack .agent-mark { --size: 28px; background: none; }
.agent-connect .way { display: grid; gap: var(--openbelt-space-sm); }
.agent-connect .way > h3, .agent-connect .lbl, .made-tabs .lbl { margin: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
.agent-tiles { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: var(--openbelt-space-xs); }
.agent-tiles :is(button, a) { display: grid; justify-items: center; align-content: start; gap: 6px; padding: var(--openbelt-space-sm) 4px; border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); text-decoration: none; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.agent-tiles :is(button, a):hover { background: var(--openbelt-color-subtle); }
.agent-tiles :is(button, a):active { transform: scale(0.97); }
.agent-tiles .agent-mark { --size: 32px; background: none; }
.agent-connect .copy-field code, .made-panel .copy-field code { white-space: pre-wrap; }
.agent-connect .why { margin: calc(-1 * var(--openbelt-space-xs)) 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.agent-mark.key .icon { width: 50%; height: 50%; }
.agent-connect [data-step] > header { display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.agent-connect [data-step] > header h2 { flex: 1; }
.agent-connect .end { display: flex; justify-content: flex-end; gap: var(--openbelt-space-xs); }
.agent-connect h2 { margin: 0; font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
dialog.agent-connect .line { background: var(--openbelt-color-surface); }
@media (max-width: 560px) {
  .agent-connect .line { flex-wrap: wrap; padding: var(--openbelt-space-md); }
  .agent-connect .line .btn { width: 100%; }
  .mark-stack .agent-mark { --size: 36px; }
  .agent-tiles { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .agent-connect .end .btn { flex: 1; }
}`

/** The first step of Connect an agent: agent icons + Copy prompt bar, then a tile per agent and one for API tokens. */
const agentConnectPick = (origin: string, address: string, tokenInline: boolean) => {
  const commands = AGENT_COMMANDS(address)

  const tokenTile = tokenInline
    ? `<button type="button" data-step-to="script"><span class="agent-mark key" aria-hidden="true">${icon("key")}</span><span>Token</span></button>`
    : `<a href="/agents"><span class="agent-mark key" aria-hidden="true">${icon("key")}</span><span>Token</span></a>`

  return `<div class="line"><span class="mark-stack" aria-hidden="true">${commands.map(([, name]) => agentMark(name, icon("bot"))).join("")}</span><button type="button" class="btn btn-primary btn-lg" data-copy="${escape(connectPrompt(origin))}" aria-label="Copy prompt">${icon("copy")}Copy prompt</button></div>
<div class="way"><h3>Or run a command</h3><div class="agent-tiles">${commands.map(([id, name]) => `<button type="button" data-step-to="${id}">${agentMark(name, icon("bot"))}<span>${escape(name)}</span></button>`).join("")}${tokenTile}</div></div>`
}

/** The shared Connect an agent sheet (Home and Settings -> Agents): prompt + agent tiles, stepping into each agent's command. */
export const agentConnectDialog = (origin: string, address: string, tokenStep?: string) => {
  const commands = AGENT_COMMANDS(address)
  // Claude Code and pi send a token over plain http only to the host localhost.
  const needsToken = address.startsWith("http://") && new URL(address).hostname !== "localhost"

  const viaHttp = (id: string) =>
    needsToken && (id === "claude" || id === "pi")
      ? `<span class="small muted">${id === "claude" ? "Claude Code" : "Pi"} signs in only over https or to localhost: here use a token.</span>`
      : ""

  const close = `<button class="btn btn-ghost btn-square" type="button" data-close aria-label="Close">${icon("x")}</button>`
  const back = `<button class="btn btn-ghost btn-square" type="button" data-step-to="pick" aria-label="Back">${icon("chevronLeft")}</button>`
  const pick = agentConnectPick(origin, address, tokenStep !== undefined)

  return `<dialog class="sheet overlay agent-connect" id="connect" aria-labelledby="connect-title">
<div data-step="pick"><header><h2 id="connect-title">Connect an agent</h2>${close}</header>${pick}</div>
${commands.map(([id, name, command]) => `<div data-step="${id}" hidden><header>${back}<h2>${escape(name)}</h2>${close}</header><span class="lbl">Run this, then sign in</span>${copyField(command, "command")}${viaHttp(id)}<div class="end"><button class="btn btn-primary" type="button" data-close>Done</button></div></div>`).join("")}${
    tokenStep === undefined
      ? ""
      : `\n<div data-step="script" class="newtoken-form" hidden><header>${back}<h2>New token</h2>${close}</header><p class="why">For code that calls OpenBelt with no one there to sign in, like a CI job or a server.</p>${tokenStep}</div>`
  }
</dialog>`
}

/** What step 2 asks the agent to build: shown under "Ask it to build", copied as a prompt with this workspace's host (whose /auth.md says how to connect). */
const IDEA = "a live team poll"

/** Where the Starters tab is: Apps with ?tab=starters. */
const STARTERS_TAB = "/?tab=starters"

const titled = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

const addButton = (s: StarterCard) =>
  `<button type="button" class="btn btn-secondary" data-starter="${escape(s.name)}"><span class="spin"></span>Add</button>`

const STARTER_ERROR = `<p class="starter-error" id="starter-error" role="alert" hidden></p>`

/** A starter's page: the Starters tab with ?starter=<name>. */
const starterPage = (name: string) => `${STARTERS_TAB}&amp;starter=${encodeURIComponent(name)}`

/**
 * Added for one in the workspace, else Add (which, inside a link, adds instead of following it); nothing when another app has
 * its name, since its page says so and adds it under a free one.
 */
const addOrAdded = (s: StarterCard) =>
  s.app !== null ? `<span class="added">Added</span>` : s.taken === null ? addButton(s) : ""

/** A starter as a row (icon, what it is, Add or Added), opening its page: under a starter's page. */
const starterRow = (s: StarterCard) =>
  `<a class="srow" href="${starterPage(s.name)}" data-find="${escape(`${s.name} ${s.description}`.toLowerCase())}"><span class="mark" aria-hidden="true">${s.icon}</span><span class="what"><b>${escape(titled(s.name))}</b><span>${escape(s.description)}</span></span>${addOrAdded(s)}${icon("chevronRight")}</a>`

/** A starter on Apps' row of them: its icon, name and what it does, Add (or Added); it opens the starter's page. */
const starterTile = (s: StarterCard) =>
  `<a class="starter-tile" href="${starterPage(s.name)}" style="--app:${escape(s.color)}"><span class="mark" aria-hidden="true">${s.icon}</span><b>${escape(titled(s.name))}</b><span class="about">${escape(s.description)}</span><span class="foot">${addOrAdded(s)}</span></a>`

/** A starter's picture made ahead, else its icon on its tint. */
const starterPicture = (s: StarterCard) =>
  `<div class="panel">${
    s.picture === null
      ? `<div class="picture glyph">${s.icon}</div>`
      : `<div class="picture">${pictures(`/_starters/${escape(s.name)}/picture?v=${escape(s.picture)}`)}</div>`
  }</div>`

/** A starter on the Starters tab, a row like an app's: its icon, name and what it does, then Add (or Added); it opens its page. */
const starterCard = (s: StarterCard) =>
  `<a class="app starter" href="${starterPage(s.name)}" style="--app:${escape(s.color)}" data-find="${escape(`${s.name} ${s.description}`.toLowerCase())}">
<span class="mark" aria-hidden="true">${s.icon}</span>
<div class="body">
<div class="name"><span>${escape(titled(s.name))}</span></div>
<div class="about">${escape(s.description)}</div>
</div>
${addOrAdded(s)}
</a>`

/** The Starters tab: every starter, found by name or what it does. */
const startersTab = (starters: Home["starters"]) =>
  `<div class="starters-grid" id="starters">${starters.map(starterCard).join("\n")}</div>
${STARTER_ERROR}
<div class="empty boxed compact none" id="no-starters" hidden><b>No starters match</b><p>Try another search, or ask an agent to build it.</p></div>`

/** What's inside a starter, as its page lists it: only what it has. */
const insideList = (inside: Inside) => {
  const facts = [
    inside.data.length === 0
      ? null
      : [
          "Data",
          inside.data
            .map(
              (d) =>
                `<code>${escape(d.name)}</code>${d.fields.length === 0 ? "" : `: ${escape(d.fields.join(", "))}`}`,
            )
            .join("<br>"),
        ],
    inside.agents.length === 0
      ? null
      : [
          "For agents",
          inside.agents
            .map((a) => `<code>${escape(a.name)}</code> ${escape(a.about)}`)
            .join("<br>"),
        ],
    inside.runs.length === 0
      ? null
      : [
          "Runs by itself",
          inside.runs.map((r) => `${escape(r.when)}: ${escape(r.about)}`).join("<br>"),
        ],
    inside.prompt === null
      ? null
      : [
          "Built from",
          `<div class="prompt"><p>${escape(inside.prompt)}</p><button type="button" class="btn btn-ghost" data-copy="${escape(inside.prompt)}">${icon("copy")}Copy</button></div>`,
        ],
  ].filter((f): f is [string, string] => f !== null)

  return `<dl class="facts">${facts.map(([term, said]) => `<div><dt>${term}</dt><dd>${said}</dd></div>`).join("")}</dl>`
}

/** The app that already has a starter's name, above its Add: whose it is, when it last went live, and Open. */
const takenRow = (app: Card, origin: string, viewer: string | null) =>
  `<div class="taken" style="--app:${escape(app.color)}"><span class="initial" aria-hidden="true">${escape(initials(app.name))}</span><span class="what"><b>${escape(app.name)}</b><span>${app.owner === viewer ? "Yours" : `${escape(app.owner.split("@")[0] ?? app.owner)}'s`} · ${when(app, true)}</span></span><a class="btn btn-secondary" href="${escape(`${origin}/a/${app.name}`)}">Open</a></div>`

/** What Remove's question adds when the starter sits beside an app with its name: that app stays. */
const stays = (app: Card, viewer: string | null) =>
  `${app.owner === viewer ? "Your" : `${app.owner.split("@")[0] ?? app.owner}'s`} ${app.name} stays.`

/**
 * A starter's page: its picture, what it does, Add to the workspace (or, once added, Open and, for whoever may delete it,
 * Remove), what's inside it and the prompt that built it; then the other starters.
 */
const starterDetail = (
  s: StarterCard,
  starters: Home["starters"],
  workspace: string,
  origin: string,
  viewer: string | null,
) =>
  `<a class="crumb" href="${STARTERS_TAB}">${icon("chevronLeft")}Starters</a>
<div class="sp" style="--app:${escape(s.color)}">
<div class="app sp-pic">${starterPicture(s)}</div>
<div class="sp-info">
<div class="sp-head"><span class="mark" aria-hidden="true">${s.icon}</span><div>${headingHtml("h2", escape(titled(s.name)), sub(escape(s.description)))}</div></div>
${s.taken === null ? "" : takenRow(s.taken.card, origin, viewer)}
<div class="sp-acts">${
    s.app !== null
      ? `<a class="btn btn-primary btn-lg" href="${escape(`${origin}/a/${s.app}`)}">Open ${escape(s.app)}</a>${s.manage ? `<button type="button" class="btn btn-secondary btn-lg remove" data-remove="${escape(s.app)}"${s.taken === null ? "" : ` data-stays="${escape(stays(s.taken.card, viewer))}"`}>Remove</button>` : ""}`
      : s.taken === null
        ? `<button type="button" class="btn btn-primary btn-lg" data-starter="${escape(s.name)}"><span class="spin"></span>${icon("plus")}Add to ${escape(workspace)}</button>`
        : `<button type="button" class="btn btn-primary btn-lg" data-starter="${escape(s.name)}" data-as="${escape(s.taken.free)}"><span class="spin"></span>${icon("plus")}Add as ${escape(s.taken.free)}</button>`
  }</div>
${STARTER_ERROR}
${insideList(s.inside)}
</div>
</div>
<h2 class="all">More starters</h2>
<div class="frows">${starters
    .filter((other) => other.name !== s.name)
    .map(starterRow)
    .join("")}</div>`

const start = (origin: string) =>
  `<div class="empty boxed start">${STACK}<b>No apps yet</b>
<ol class="steps">
<li class="step" id="step-connect"><span class="n">1</span><span class="what"><b>Connect an agent</b><span>Claude Code, Codex, pi or opencode</span></span><button type="button" class="btn btn-plain" data-open="connect">Connect</button></li>
<li class="step"><span class="n">2</span><span class="what"><b>Ask it to build</b><span>${IDEA.charAt(0).toUpperCase()}${IDEA.slice(1)}</span></span><button type="button" class="btn btn-plain" data-copy="${escape(`Build me ${IDEA} on OpenBelt (${new URL(origin).host})`)}">${icon("copy")}Copy</button></li>
</ol>
<a class="btn btn-ghost more-starters" href="${STARTERS_TAB}">Or add a starter app${icon("chevronRight")}</a></div>`

/** Cards in a row: the grid's, and the shelf's. */
const galleryCards = (cards: ReadonlyArray<Card>, origin: string) =>
  cards.map((app) => card(app, origin, { menu: true })).join("\n")

/** One menu for every app's ⋯, filled and placed by the page script; then the question before a delete. */
const APP_MENU = `<div class="menu-scrim" hidden></div>
<div class="menu overlay app-menu" role="menu" id="app-menu" tabindex="-1" hidden>
<div class="head"><b></b><span></span></div>
<button type="button" class="menu-item" role="menuitem" data-act="pin">${icon("pin")}<span>Pin to sidebar</span></button>
<a class="menu-item" role="menuitem" data-act="about">${icon("info")}About</a>
<a class="menu-item" role="menuitem" data-act="open" target="_blank" rel="noopener">${icon("externalLink")}Open in new tab</a>
<button type="button" class="menu-item" role="menuitem" data-act="link">${icon("link")}<span>Copy link</span></button>
<div class="menu-sep" role="separator"></div>
<button type="button" class="menu-item danger" role="menuitem" data-act="delete">${icon("trash")}Delete</button>
</div>
<dialog class="confirm overlay" id="confirm-delete" aria-labelledby="confirm-title">
${headingHtml("h2", "Delete this app?", sub("Its pages, data and files go for good."), { id: "confirm-title" })}
<p class="error" role="alert" hidden></p>
<div class="btns"><button type="button" class="btn btn-secondary" data-keep>Cancel</button><button type="button" class="btn btn-delete" data-confirm><span class="spin"></span>${icon("trash")}Delete</button></div>
</dialog>`

const asksNotice = (asks: ReadonlyArray<string>) =>
  asks.length === 0
    ? ""
    : `<p class="asks">${escape(asks.length === 1 ? `${asks[0] ?? ""} asked to join.` : `${asks.length} people asked to join.`)} <a href="/admin/people#asks">Invite</a></p>`

/** Today, Apps and New app, over the gallery's older rules (STYLE). */
const STORE_CSS = `
main.page { padding-top: var(--openbelt-space-xl); }
.page h1 { font: var(--openbelt-type-h2); letter-spacing: var(--openbelt-tracking-h2); }
.page > .head { display: flex; align-items: center; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-md); }
.page > .head .grow { flex: 1; }
.page > .head .search { flex: 0 1 320px; }
.page > .head .sort { flex: none; }
.page .chips { margin-bottom: var(--openbelt-space-lg); }
.chips .count { margin-left: 6px; color: inherit; opacity: 0.7; font: inherit; }
.sh { display: flex; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-xs); }
.sh h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.sh a { color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-decoration: none; }
.sh a:hover { color: var(--openbelt-color-primary); }
.sh a:active { opacity: 0.6; }
@media (max-width: 820px), (pointer: coarse) { .sh a { display: inline-flex; align-items: center; min-height: var(--openbelt-control-height); margin: calc((var(--openbelt-control-height) - 1.4em) / -2) 0; padding: 0 2px; } }
.cover { position: absolute; inset: 0; z-index: 0; border-radius: inherit; }
.cover:focus-visible { outline-offset: -2px; }
.app { position: relative; }
.app > :not(.cover) { position: relative; z-index: 1; pointer-events: none; }
.app .btn, .app .card-more { pointer-events: auto; }
.app .body { flex: 1; min-width: 0; display: grid; gap: 1px; padding: 0; }
.app .name { display: block; font: var(--openbelt-type-label); font-size: 14px; color: var(--openbelt-color-primary); }
.app .name > span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app .about { overflow: hidden; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-overflow: ellipsis; white-space: nowrap; -webkit-line-clamp: unset; display: block; min-height: 0; }
/* An app as a card (Today and Apps): its picture on its colour, then its name and how long ago, and on Apps its ⋯, on one line. */
.cards, .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--openbelt-space-xl) var(--openbelt-space-lg); }
.app.pictured { display: flex; flex-direction: column; gap: 10px; min-width: 0; -webkit-tap-highlight-color: transparent; }
.app.pictured .panel { aspect-ratio: auto; padding: 6px 6px 0; border-radius: 9px; corner-shape: round; }
.app.pictured .picture { aspect-ratio: 16 / 9.4; border-radius: 4px 4px 0 0; corner-shape: round; }
.app.pictured .picture img { left: 0; width: 100%; }
.app.pictured .line { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
.app.pictured .name { flex: 1; min-width: 0; font: 600 15px/1.3 var(--openbelt-font-body); }
.app.pictured.small .name { font-size: 14px; }
.app.pictured.big .name { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
.app.pictured .line time, .app.pictured .line .status { flex: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); white-space: nowrap; }
.rank-n { position: absolute; z-index: 2; top: 8px; left: 8px; display: grid; place-items: center; min-width: 26px; height: 26px; padding: 0 7px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: rgb(12 11 10 / 0.72); color: #fff; font: 650 13px/1 var(--openbelt-font-display); font-variant-numeric: tabular-nums; }
.app.pictured.big .rank-n { top: 14px; left: 14px; min-width: 32px; height: 32px; font-size: 15px; }
/* Most used's mosaic: the first spans two rows of the others, its picture filling the height. */
.mosaic { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: var(--openbelt-space-lg); }
.mosaic > .big { grid-row: span 2; }
.mosaic > .big .panel { flex: 1; display: flex; flex-direction: column; }
.mosaic > .big .picture { flex: 1; aspect-ratio: auto; min-height: 0; }
.shelf-new + .shelf-used { margin-top: var(--openbelt-space-2xl); }
.app .card-more { position: relative; flex: none; width: 32px; height: 32px; margin: 0; }
.app .card-more:active { background: var(--openbelt-color-border); }
@media (max-width: 820px), (pointer: coarse) { .app .card-more { width: var(--openbelt-control-height); height: var(--openbelt-control-height); } }
@media (hover: hover) { .app .card-more { opacity: 0; } .app:hover .card-more, .app .card-more:focus-visible, .app .card-more[aria-expanded="true"] { opacity: 1; } }
.btn[aria-busy="true"] { opacity: 0.7; pointer-events: none; }
.btn[disabled] { opacity: 0.5; cursor: default; }
/* New and Most used sit under Jump back in with a heading's room above them (.all's 40 px), or under the title without it. */
.jump + .shelf-new { margin-top: 40px; }
h1 + .jump .all { margin-top: var(--openbelt-space-lg); }
h1 + .shelf-new { margin-top: var(--openbelt-space-lg); }
.starters-rail { margin-top: var(--openbelt-space-2xl); }
/* The Starters tab: scannable icon-row list (two columns on desktop, one on a phone), with readable descriptions and compact Add buttons. */
.starters-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 var(--openbelt-space-2xl); margin-top: var(--openbelt-space-xs); }
.app.starter { display: flex; flex-direction: row; align-items: center; gap: 14px; padding: 14px 0; border-bottom: 0.5px solid var(--openbelt-color-border); min-width: 0; color: inherit; text-decoration: none; }
.app.starter[hidden] { display: none; }
.app.starter:hover .name { text-decoration: underline; text-underline-offset: 3px; }
.app.starter > .mark { flex: none; width: 52px; height: 52px; }
.app.starter > .mark svg { display: block; width: 100%; height: 100%; }
.app.starter .body { flex: 1; min-width: 0; display: grid; gap: 3px; }
.app.starter .name { font: 600 15px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-primary); }
.app.starter .about { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.app.starter > .btn { flex: none; padding: 0 16px; }
.app.starter > .added { flex: none; display: inline-flex; align-items: center; height: 32px; padding: 0 8px; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
@media (max-width: 780px) {
  .starters-grid { grid-template-columns: 1fr; }
  .app.starter { padding: 13px 0; gap: 12px; }
  .app.starter > .mark { width: 48px; height: 48px; }
}
.starter-tile { display: grid; align-content: start; gap: var(--openbelt-space-2xs); padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); color: inherit; text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.starter-tile:hover { background: var(--openbelt-color-subtle); }
.starter-tile .mark svg { width: 48px; height: 48px; margin-bottom: var(--openbelt-space-xs); }
.starter-tile b { font: var(--openbelt-type-label); font-size: 14px; }
.starter-tile .about { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.9em; }
.starter-tile .foot { margin-top: var(--openbelt-space-xs); }
.starter-tile .foot .added { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.sheet-head { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-md); }
.change-app h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.change-app .field { margin-bottom: 6px; }
.change-app textarea.input { width: 100%; height: auto; min-height: 112px; padding: 10px 12px; resize: vertical; line-height: 1.5; }
.agents-line { display: flex; align-items: center; gap: var(--openbelt-space-sm); margin-top: var(--openbelt-space-md); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.agents-line .marks { display: flex; gap: 4px; flex: none; }
.sheet-acts { display: flex; justify-content: flex-end; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-lg); }
.signed-out { margin-bottom: var(--openbelt-space-md); color: var(--openbelt-color-muted); }
@media (max-width: 1080px) { .grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 820px) {
  main.page { padding-top: var(--openbelt-space-lg); }
  .page h1 { font: var(--openbelt-type-h3); letter-spacing: var(--openbelt-tracking-h3); }
  .page > .head { flex-wrap: wrap; }
  .page > .head .search { flex: 1 1 100%; order: 3; }
  .cards, .grid, .mosaic { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--openbelt-space-lg) var(--openbelt-space-sm); }
  .mosaic > .big { grid-column: span 2; grid-row: auto; }
  .mosaic > .big .picture { aspect-ratio: 16 / 9.4; }
  /* A phone's cards are small, so their frame is 3 px, not 6. */
  .app:is(.mini, .pictured) .panel { --pad: 3px; padding: 3px 3px 0; border-radius: 8px; }
  .app:is(.mini, .pictured) .picture { border-radius: 5px 5px 0 0; }
  .app.pictured .name { font-size: 14px; }
  .app.pictured.big .name { font: 600 17px/1.3 var(--openbelt-font-body); }
  .agents-line { align-items: flex-start; flex-direction: column; }
  .sheet-acts { flex-direction: column-reverse; }
  .sheet-acts .btn { width: 100%; }
}
`

/** Change an app: say what should change, then copy it as a prompt for the agent you use (the prompt itself stays out of the way). */
const changeDialog = (app: string) =>
  `<dialog class="sheet overlay change-app" id="change-app" aria-labelledby="change-app-title">
<div class="sheet-head"><h2 id="change-app-title">Change ${escape(app)}</h2><button type="button" class="btn btn-ghost btn-square" data-close aria-label="Close">${icon("x")}</button></div>
<label class="field" for="change-app-what">What should change?</label>
<textarea class="input" id="change-app-what" rows="4" placeholder="Add who's out today, from the team calendar"></textarea>
<div class="agents-line"><span class="marks">${AGENTS.filter((a) =>
    ["claude-code", "codex", "cursor", "opencode"].includes(a.id),
  )
    .map((a) => `<span class="agent-mark" title="${escape(a.name)}">${a.mark}</span>`)
    .join(
      "",
    )}</span><span>Copy it, then paste it into Claude Code, Codex, Cursor or another agent.</span></div>
<div class="sheet-acts"><button type="button" class="btn btn-ghost" data-open="connect">Connect an agent</button><button type="button" class="btn btn-primary" id="change-app-copy" disabled>${icon("copy")}<span>Copy prompt</span></button></div>
</dialog>`

/**
 * Today: Jump back in, then New (the four newest) and Most used. Most used is a mosaic when it has five: the first large, the
 * next four beside it; fewer sit in a row like New's.
 */
const todayView = (gallery: Gallery, origin: string) => {
  const popular = gallery.popular.slice(0, 5)
  const mosaic = popular.length === 5

  return `<h1>Today</h1>
${jumpBackIn(gallery.jump, origin, true)}
<section class="shelf-new"><div class="sh"><h2>New</h2><a href="/?tab=apps&amp;sort=created">See all</a></div><div class="cards">${gallery.newest
    .slice(0, 4)
    .map((app) => card(app, origin, { size: "small" }))
    .join("")}</div></section>
<section class="shelf-used"><div class="sh"><h2>Most used</h2><a href="/?tab=apps">See all</a></div><div class="${mosaic ? "mosaic" : "cards"}">${popular
    .map((app, i) => card(app, origin, { rank: i + 1, size: mosaic && i === 0 ? "big" : "small" }))
    .join("")}</div></section>`
}

/** Apps' filters: every app, the viewer's, the starters. */
const chips = (
  tab: Home["tab"],
  mine: boolean,
  viewer: Home["viewer"],
  total: number,
  starters: number,
) =>
  `<nav class="chips" aria-label="Apps"><a href="/?tab=apps"${tab === "apps" && !mine ? ' aria-current="page"' : ""}>All${tab === "apps" && !mine ? `<span class="count" id="count">${total}</span>` : ""}</a>${viewer === null ? "" : `<a href="/?tab=apps&amp;mine=1"${tab === "apps" && mine ? ' aria-current="page"' : ""}>Yours${tab === "apps" && mine ? `<span class="count" id="count">${total}</span>` : ""}</a><a href="${STARTERS_TAB}"${tab === "starters" ? ' aria-current="page"' : ""}>Starters${tab === "starters" ? `<span class="count">${starters}</span>` : ""}</a>`}</nav>`

export const homePage = ({
  workspace,
  workspaceOrigin,
  switcher,
  workspaces,
  icon: wsIcon,
  mcp,
  viewer,
  form,
  signOut,
  gallery,
  asks,
  tab,
  mine,
  admin,
  changing,
  starter,
  starters,
  band,
  sidebar,
}: Home) => {
  const { cards, total, q, sort } = gallery
  const email = viewer?.email ?? null

  const data = {
    viewer: email,
    form,
    q,
    sort,
    total,
    next: gallery.next,
    tab,
    mine,
    workspace,
    mcp,
    changing,
  }

  const search = `<label class="find search">${icon("search")}<input class="input" id="q" placeholder="Filter this list" autocomplete="off" aria-label="Search apps" value="${escape(q)}"><span class="kbd">/</span><button type="button" class="btn btn-ghost" id="clear" hidden>Clear <span class="kbd">esc</span></button></label>`

  const sorter = `<span class="select sort"><select class="input" id="sort" aria-label="Sort">${SORTS.map(([value, label]) => `<option value="${value}"${value === sort ? " selected" : ""}>${label}</option>`).join("")}</select>${icon("chevronDown")}</span>`

  const empty = tab !== "starters" && total === 0 && q === "" && !mine

  const body =
    tab === "starters"
      ? `${asksNotice(asks)}<div class="head"><h1>Apps</h1><span class="grow"></span><label class="find search">${icon("search")}<input class="input" id="sq" placeholder="Search starters" autocomplete="off" aria-label="Search starters"></label></div>
${chips(tab, mine, viewer, total, starters.length)}
${(() => {
  const open = starters.find((s) => s.name === starter)

  return open === undefined
    ? startersTab(starters)
    : starterDetail(open, starters, workspace, workspaceOrigin, email)
})()}`
      : empty
        ? `${asksNotice(asks)}${signedOut(viewer)}<div class="head"><h1>Apps</h1></div>${start(workspaceOrigin)}`
        : tab === "today"
          ? `${asksNotice(asks)}${signedOut(viewer)}${todayView(gallery, workspaceOrigin)}`
          : `${asksNotice(asks)}<div class="head"><h1>Apps</h1><span class="grow"></span>${search}${sorter}</div>
${chips(tab, mine, viewer, total, starters.length)}
<div class="grid" id="grid">${galleryCards(cards, workspaceOrigin)}</div>
<button type="button" class="btn btn-secondary more" id="more"${gallery.next === null ? " hidden" : ""}>Show more</button>
<div class="empty boxed compact none" id="none" hidden><div class="none-q"><b>No apps match</b><p>Try another search, or ask an agent to build it.</p><button class="btn btn-secondary" id="clear-none">Clear search</button></div><div class="none-mine"><b>No apps of yours yet</b><p>Ask an agent to build one.</p>${viewer === null ? "" : `<button type="button" class="btn btn-primary" data-open="connect">Connect an agent</button>`}</div></div>
${mine || starters.length === 0 ? "" : `<section class="starters-rail"><div class="sh"><h2>Starter apps</h2><a href="${STARTERS_TAB}">See all ${starters.length}</a></div><div class="rail">${starters.map(starterTile).join("")}</div>${STARTER_ERROR}</section>`}`

  const dialogs = `${APP_MENU}${changing === null ? "" : changeDialog(changing)}${viewer === null && !empty ? "" : agentConnectDialog(workspaceOrigin, mcp)}`

  const here: Place = tab === "today" ? "today" : "apps"

  return `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
${switcherPreconnect(switcher)}
${NAV_PREFETCH}
<script>${TAB_SWITCH}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${tab === "today" ? "Today" : "Apps"} · ${escape(workspace)} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">${PWA_HEAD}
<style>${MAIN_CSS}${AGENT_MARK_CSS}${AGENT_CONNECT_CSS}${STYLE}${STORE_CSS}</style>
</head>
<body>
${workspaceShell(
  {
    workspace,
    switcher,
    workspaces,
    icon: wsIcon,
    viewer,
    signOut,
    band,
    admin,
    here,
    sidebar: {
      ...sidebar,
      form,
      counts: {
        all: tab === "apps" && !mine ? total : sidebar.counts.all,
        yours: tab === "apps" && mine ? total : sidebar.counts.yours,
        starters: starters.length,
      },
    },
  },
  `<main class="page ${tab}">${body}</main>`,
)}
${dialogs}
<script type="application/json" id="data">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>
<script>${SCRIPT}</script>
</body>
</html>`
}

/** What an app's store page shows: the app, who made it, its live version and who can open it. */
export type Store = {
  readonly workspace: string
  readonly workspaceOrigin: string
  readonly top: Top
  readonly admin: boolean
  readonly app: Card
  readonly ownerName: string | null
  readonly live: { readonly version: string; readonly at: string; readonly by: string } | null
  readonly view: "private" | "workspace" | "public"
  /** What it uses and keeps (AppDO.storeFacts). */
  readonly facts: {
    readonly uses: ReadonlyArray<string>
    readonly runs: ReadonlyArray<{ readonly fn: string; readonly cron: string }>
    readonly collections: number
    readonly docs: number
  }
}

/** A schedule in words when it's a plain daily or hourly one ("every day, 8:55"), else its cron. */
const cronSaid = (cron: string) => {
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(cron.trim())

  if (daily !== null) return `every day, ${daily[2]}:${(daily[1] ?? "").padStart(2, "0")}`

  const hourly = /^(\d{1,2}) \* \* \* \*$/.exec(cron.trim())

  return hourly === null ? cron : `every hour, at :${(hourly[1] ?? "").padStart(2, "0")}`
}

const counted = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  })

const short = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

const year = (iso: string) => String(new Date(iso).getUTCFullYear())

const OPEN_TO = {
  private: ["Only owner", "lock"],
  workspace: ["Workspace", "users"],
  public: ["Anyone", "globe"],
} as const

const STORE_PAGE_CSS = `
.crumbs { display: flex; align-items: center; gap: 6px; margin: var(--openbelt-space-lg) 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.crumbs a { color: inherit; text-decoration: none; }
.crumbs a:hover { color: var(--openbelt-color-primary); }
.crumbs .icon { width: 14px; height: 14px; }
.store-head { display: flex; align-items: center; gap: var(--openbelt-space-lg); margin-bottom: var(--openbelt-space-xl); }
.store-head .app-tile { border-radius: 26px; font-size: 48px; }
.store-head .words { flex: 1; min-width: 0; }
.store-head h1 { font: var(--openbelt-type-h1); letter-spacing: var(--openbelt-tracking-h1); overflow-wrap: anywhere; }
.store-head p { margin-top: 4px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-lg); }
.store-head .by { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-sm); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.store-acts { flex: none; display: flex; gap: var(--openbelt-space-xs); }
.store-head .store-acts .btn { height: 44px; padding: 0 var(--openbelt-space-lg); font-size: 15px; }
.store-head .btn-primary { padding: 0 var(--openbelt-space-xl); }
.store-stats { margin-bottom: var(--openbelt-space-xl); }
.store-stats .icon { width: 22px; height: 22px; margin: 2px 0; }
.store-body { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: var(--openbelt-space-xl); align-items: start; }
.store-body.alone { grid-template-columns: minmax(0, 1fr); max-width: 560px; }
.store-shot.picture { aspect-ratio: auto; overflow: visible; margin: 0; padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); background: var(--openbelt-color-surface); box-shadow: none; }
.store-shot.picture img { position: static; left: auto; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; object-position: top; border-radius: var(--openbelt-radius-md); box-shadow: 0 1px 2px rgb(0 0 0 / 0.08), 0 8px 24px rgb(0 0 0 / 0.08); }
.info { padding: var(--openbelt-space-lg); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); }
.info h2 { margin-bottom: var(--openbelt-space-sm); font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.info dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--openbelt-space-sm) var(--openbelt-space-lg); margin: 0; font: var(--openbelt-type-body-md); }
.info dt { color: var(--openbelt-color-muted); }
.info dd { margin: 0; overflow-wrap: anywhere; }
.info dd.uses a { color: inherit; text-underline-offset: 3px; text-decoration-color: var(--openbelt-color-border-strong); }
.info dd.addr { display: flex; align-items: center; gap: var(--openbelt-space-2xs); margin: -6px 0; }
.info dd.addr span { min-width: 0; overflow-wrap: anywhere; }
.info dd.addr .btn { flex: none; }
.info dd.addr .btn[data-done] { color: var(--openbelt-color-success); }
@media (max-width: 820px) {
  .crumbs { margin: var(--openbelt-space-md) 0; }
  .store-head { flex-wrap: wrap; gap: var(--openbelt-space-md); margin-bottom: var(--openbelt-space-lg); }
  .store-head .app-tile { --size: 88px !important; border-radius: 20px; font-size: 36px; }
  .store-head .words { flex: 1 1 calc(100% - 88px - var(--openbelt-space-md)); }
  .store-head h1 { font: var(--openbelt-type-h2); letter-spacing: var(--openbelt-tracking-h2); }
  .store-head p { font: var(--openbelt-type-body-md); }
  .store-acts { flex: 1 1 100%; }
  .store-acts .btn { flex: 1; }
  .store-stats { margin-bottom: var(--openbelt-space-lg); }
  .store-stats > div:nth-child(n + 4) { display: none; }
  .store-body { grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-md); }
  .store-shot { padding: var(--openbelt-space-sm); }
}`

/** An app's page in the store (/_apps/<name>): what it is, who made it, how many people use it, its picture, Open. */
export const storePage = ({
  workspace,
  workspaceOrigin,
  top,
  admin,
  app,
  ownerName,
  live,
  view,
  facts,
}: Store) => {
  const by = ownerName ?? app.owner.split("@")[0] ?? app.owner
  const [openTo, openGlyph] = OPEN_TO[view]
  const open = `${workspaceOrigin}/a/${app.name}`

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><a href="/?tab=apps">Apps</a>${icon("chevronRight")}<span aria-current="page">${escape(app.name)}</span></nav>
<header class="store-head">${appTile(app, 112)}
<div class="words"><h1>${escape(app.name)}</h1>${app.description === "" ? "" : `<p>${escape(app.description)}</p>`}
<div class="by"><span class="avatar avatar-sm" style="${tintStyle(app.owner)}" aria-hidden="true">${escape(initials(by))}</span><span title="${escape(app.owner)}">By ${escape(by)}</span></div></div>
<div class="store-acts">${app.manage ? `<a class="btn btn-secondary" href="/?change=${encodeURIComponent(app.name)}">${icon("pencil")}Change</a>` : ""}<a class="btn btn-primary" href="${escape(open)}">Open</a></div></header>
<div class="stats store-stats">
<div><span class="k">People</span><span class="v">${app.people}</span><span class="d">last 90 days</span></div>
<div><span class="k">Updated</span><span class="v">${live === null ? "–" : escape(short(live.at))}</span><span class="d">${live === null ? "not live" : escape(year(live.at))}</span></div>
<div><span class="k">Open to</span>${icon(openGlyph)}<span class="d">${openTo}</span></div>
<div><span class="k">Made</span><span class="v">${escape(short(app.created))}</span><span class="d">${escape(year(app.created))}</span></div>
</div>
<div class="store-body${app.shot === null ? " alone" : ""}">
${app.shot === null ? "" : `<figure class="store-shot picture">${pictures(`${escape(appPath(app.name))}_shot?v=${encodeURIComponent(app.shot)}`)}</figure>`}
<aside class="info"><h2>Information</h2><dl>
<dt>Owner</dt><dd title="${escape(app.owner)}">${escape(by)}</dd>
<dt>Made</dt><dd>${escape(day(app.created))}</dd>
${live === null ? "" : `<dt>Updated</dt><dd>${escape(day(live.at))}</dd>`}
<dt>Open to</dt><dd>${openTo}</dd>
${facts.uses.length === 0 ? "" : `<dt>Uses</dt><dd class="uses">${facts.uses.map((c) => `<a href="/connections/${encodeURIComponent(c)}">${escape(connectionLabel(c))}</a>`).join(", ")}</dd>`}
${facts.collections === 0 ? "" : `<dt>Data</dt><dd>${escape(counted(facts.docs, "document"))} in ${escape(counted(facts.collections, "collection"))}</dd>`}
${facts.runs.length === 0 ? "" : `<dt>Runs</dt><dd>${facts.runs.map((r) => `${escape(r.fn)} · ${escape(cronSaid(r.cron))}`).join("<br>")}</dd>`}
<dt>Address</dt><dd class="addr"><span>${escape(open.replace(/^https?:\/\//, ""))}</span><button type="button" class="btn btn-ghost btn-square" data-copy="${escape(open)}" aria-label="Copy link" title="Copy link">${icon("copy")}</button></dd>
</dl></aside>
</div>`

  return `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
${switcherPreconnect(top.switcher)}
${NAV_PREFETCH}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escape(app.name)} · ${escape(workspace)} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">${PWA_HEAD}
<style>${MAIN_CSS}${STYLE}${STORE_CSS}${STORE_PAGE_CSS}</style>
</head>
<body>
${workspaceShell({ ...top, workspace, admin, here: "apps" }, `<main class="page store">${body}</main>`)}
<script>${MAIN_SCRIPT}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-copy]")
  if (!b) return
  navigator.clipboard?.writeText(b.dataset.copy).then(() => { b.dataset.done = ""; setTimeout(() => delete b.dataset.done, 1600) }, () => {})
})</script>
</body>
</html>`
}
