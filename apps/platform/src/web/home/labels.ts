import { connectionLabel, toolLabel } from "../../connections/labels.ts"
import { connectionsEnabled } from "../../lib/features.ts"
import type { IconName } from "./icons.ts"
import type { Home, Place } from "./types.ts"

export { CONNECTION_LABELS, connectionLabel } from "../../connections/labels.ts"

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
  ["update", "Edit"],
  ["edit", "Edit"],
  ["modify", "Edit"],
  ["patch", "Edit"],
  ["set", "Edit"],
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

/** Personal pages in Settings' left rail: shown to every signed-in member. */
export const PERSONAL_PAGES: ReadonlyArray<{
  readonly place: Extract<Place, "you" | "connections" | "agents" | "devices" | "appearance">
  readonly name: string
  readonly href: string
  readonly glyph: IconName
}> = [
  { place: "you", name: "Profile", href: "/settings", glyph: "user" },
  { place: "connections", name: "Connections", href: "/connections", glyph: "plug" },
  { place: "agents", name: "Agents", href: "/agents", glyph: "bot" },
  { place: "devices", name: "Devices", href: "/settings/devices", glyph: "laptop" },
  { place: "appearance", name: "Appearance", href: "/settings/appearance", glyph: "sunMoon" },
]

export type WorkspaceNavPage = {
  readonly place: Exclude<Place, "apps" | "build" | "you" | "devices" | "appearance" | null>
  readonly name: string
  readonly href: string
  readonly glyph: IconName
  readonly admin: boolean
}

/** The workspace's pages the person menu lists, and settings' list beside its pages: everyone's first, then the admins'. */
const WORKSPACE_PAGES: ReadonlyArray<WorkspaceNavPage> = [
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
    place: "settings",
    name: "General",
    href: "/admin/workspace",
    glyph: "building",
    admin: true,
  },
]

/** The workspace's pages, with plugin settings pages inserted before General. */
export const workspacePages = (
  extraPages: ReadonlyArray<WorkspaceNavPage> = [],
): ReadonlyArray<WorkspaceNavPage> => {
  const base = connectionsEnabled()
    ? WORKSPACE_PAGES
    : WORKSPACE_PAGES.filter((p) => p.place !== "connections" && p.place !== "requests")

  if (extraPages.length === 0) return base

  const settingsIndex = base.findIndex((p) => p.place === "settings")

  return settingsIndex === -1
    ? [...base, ...extraPages]
    : [...base.slice(0, settingsIndex), ...extraPages, ...base.slice(settingsIndex)]
}
