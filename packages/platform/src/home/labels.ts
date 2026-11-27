import { CATALOG } from "../providers.ts"
import type { IconName } from "./icons.ts"
import type { Home, Place } from "./types.ts"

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

export const initials = (text: string) =>
  text
    .split(/[\s-]+/)
    .map((word) => word.charAt(0))
    .join("")
    .slice(0, 2)
    .toUpperCase()

export const initialsOf = (person: NonNullable<Home["viewer"]>) => {
  const given = person.name.trim()
  const local = person.email.split("@")[0] ?? ""

  return given === "" || given.toLowerCase() === local.toLowerCase()
    ? personName(person.email)
    : given
}

/** A name worth showing beside the email: not empty, and not just the email's first part. */
export const realName = (person: NonNullable<Home["viewer"]>) => {
  const given = person.name.trim()

  return given !== "" && given.toLowerCase() !== (person.email.split("@")[0] ?? "").toLowerCase()
    ? given
    : null
}

/** A person's page in People (admins only). */
export const personHref = (email: string) => `/admin/people/${encodeURIComponent(email)}`

/** The workspace's pages the person menu lists, and settings' list beside its pages: everyone's first, then the admins'. */
const WORKSPACE_PAGES: ReadonlyArray<{
  readonly place: Exclude<Place, "today" | "apps" | "you" | null>
  readonly name: string
  readonly href: string
  readonly glyph: IconName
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
