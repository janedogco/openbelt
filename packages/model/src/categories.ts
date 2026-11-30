import * as Schema from "effect/Schema"

export const APP_CATEGORIES = [
  {
    id: "productivity",
    label: "Productivity",
    icon: "checkSquare",
    criteria:
      "Tasks, to-dos, kanban boards, notes, docs, wikis, calendars, checklists, timers, focus tools, and project trackers.",
  },
  {
    id: "business",
    label: "Business",
    icon: "briefcase",
    criteria:
      "CRM, client portals, inventory, orders, HR, scheduling, approvals, forms, intake workflows, and internal team operations.",
  },
  {
    id: "finance",
    label: "Finance",
    icon: "circleDollar",
    criteria:
      "Budgets, expenses, invoices, billing, bill splitting, subscriptions, pricing calculators, accounting, and investing.",
  },
  {
    id: "communication",
    label: "Communication",
    icon: "messageSquare",
    criteria:
      "Chat, forums, message boards, feedback boards, polls, team rooms, events, RSVP, announcements, and customer support.",
  },
  {
    id: "data",
    label: "Data",
    icon: "chartLine",
    criteria:
      "Dashboards, analytics, metrics, charts, trackers, status monitors, live overviews, scrapers, and research tools.",
  },
  {
    id: "creative",
    label: "Creative",
    icon: "palette",
    criteria:
      "Design tools, photo or video editors, audio or music tools, drawing canvases, 3D viewers/mockups, writing studios, and media creators.",
  },
  {
    id: "websites",
    label: "Websites",
    icon: "globe",
    criteria:
      "Landing pages, portfolios, blogs, directories, waitlists, storefronts, event pages, marketing pages, and documentation.",
  },
  {
    id: "developer",
    label: "Developer",
    icon: "terminal",
    criteria:
      "APIs, webhooks, QA and testing harnesses, dev utilities, logs, internal scripts, sandboxes, and AI agent tools.",
  },
  {
    id: "personal",
    label: "Personal",
    icon: "heart",
    criteria:
      "Health and fitness, workouts, recipes and meals, travel planners, personal journals, habits, learning or flashcards, and home life.",
  },
  {
    id: "games",
    label: "Games",
    icon: "gamepad",
    criteria:
      "Games, quizzes, puzzles, arcade or multiplayer play, virtual pets, and interactive entertainment toys.",
  },
] as const

export type AppCategoryInfo = (typeof APP_CATEGORIES)[number]

export type AppCategory = AppCategoryInfo["id"]

export const APP_CATEGORY_IDS = [
  "productivity",
  "business",
  "finance",
  "communication",
  "data",
  "creative",
  "websites",
  "developer",
  "personal",
  "games",
] as const satisfies ReadonlyArray<AppCategory>

export const AppCategory = Schema.Literals(APP_CATEGORY_IDS)

export const isAppCategory = Schema.is(AppCategory)

const CATEGORY_BY_ID: ReadonlyMap<AppCategory, AppCategoryInfo> = new Map(
  APP_CATEGORIES.map((c) => [c.id, c] as const),
)

export const categoryInfo = (id: AppCategory): AppCategoryInfo =>
  CATEGORY_BY_ID.get(id) ?? APP_CATEGORIES[0]

export const categoryLabel = (id: AppCategory): string => categoryInfo(id).label

const CLASSIFICATION_SOURCES = ["manual", "config", "auto"] as const

export const ClassificationSource = Schema.Literals(CLASSIFICATION_SOURCES)

export type ClassificationSource = typeof ClassificationSource.Type

export const MAX_APP_TAGS = 8

export const MAX_APP_TAG_LENGTH = 32

const TAG_PATTERN = /^[a-z0-9][a-z0-9 -]{0,31}$/

const AppTag = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((raw: string) => {
      const trimmed = raw.trim().toLowerCase()

      if (trimmed === "")
        return 'tags cannot contain empty values (use short terms like "3d" or "dashboard")'

      if (trimmed !== raw)
        return `tag "${raw}" must be lowercase with no leading or trailing whitespace (use "${trimmed}")`

      if (raw.length > MAX_APP_TAG_LENGTH)
        return `tag "${raw}" is over ${MAX_APP_TAG_LENGTH} characters`

      return (
        TAG_PATTERN.test(raw) ||
        `tag "${raw}" may use only lowercase letters, digits, spaces and "-" (e.g. "3d", "video", "kanban")`
      )
    }),
  ),
)

export const AppTags = Schema.Array(AppTag).check(
  Schema.makeFilter((tags: ReadonlyArray<string>) => {
    if (tags.length > MAX_APP_TAGS)
      return `tags lists ${tags.length}; an app has at most ${MAX_APP_TAGS}`

    return new Set(tags).size === tags.length || "tags cannot repeat the same tag"
  }),
)

/** Normalize free-form tags (from UI edit or classifier output): lowercase, trimmed, valid, deduplicated, capped. */
export const normalizeTags = (raw: ReadonlyArray<string>): ReadonlyArray<string> => {
  const out: Array<string> = []
  const seen = new Set<string>()

  for (const item of raw) {
    const clean = item
      .trim()
      .toLowerCase()
      .replaceAll(/\s+/g, " ")
      .slice(0, MAX_APP_TAG_LENGTH)
      .trim()

    if (clean === "" || !TAG_PATTERN.test(clean) || seen.has(clean)) continue

    seen.add(clean)
    out.push(clean)

    if (out.length >= MAX_APP_TAGS) break
  }

  return out
}

/** Silent search tags evaluated by the classifier (invisible in browse UI; indexed into search and shown quietly in Information). */
export const AUTO_TAGS = [
  { id: "3d", label: "3D", criteria: "Renders or manipulates 3D models, WebGL, or 3D scenes." },
  {
    id: "ai",
    label: "AI",
    criteria: "Uses AI/LLMs, image generation, transcription, or agent workflows.",
  },
  {
    id: "audio",
    label: "Audio",
    criteria: "Audio, music, sound effects, speech, or voice playback/editing.",
  },
  { id: "calendar", label: "Calendar", criteria: "Dates, schedules, bookings, or calendar views." },
  { id: "chart", label: "Charts", criteria: "Charts, graphs, maps, or data visualizations." },
  { id: "crm", label: "CRM", criteria: "Contacts, leads, deals, accounts, or customer pipelines." },
  {
    id: "dashboard",
    label: "Dashboard",
    criteria: "KPI panels, live status overviews, metrics, or monitoring.",
  },
  {
    id: "design",
    label: "Design",
    criteria: "UI mockups, drawing, illustration, colors, icons, or visual design.",
  },
  {
    id: "forms",
    label: "Forms",
    criteria: "Surveys, intake forms, polls, or structured submissions.",
  },
  {
    id: "kanban",
    label: "Kanban",
    criteria: "Task boards, columns, sprints, or status workflows.",
  },
  {
    id: "multiplayer",
    label: "Multiplayer",
    criteria: "Real-time shared collaboration, live rooms, or multiplayer play.",
  },
  { id: "notes", label: "Notes", criteria: "Notes, journals, docs, wikis, or knowledge bases." },
  {
    id: "video",
    label: "Video",
    criteria: "Video playback, editing, animation, recording, or export.",
  },
  {
    id: "writing",
    label: "Writing",
    criteria: "Long-form writing, copywriting, blog posts, or publishing.",
  },
] as const

const AUTO_TAG_LABEL: Readonly<Record<string, string>> = Object.fromEntries(
  AUTO_TAGS.map((t) => [t.id, t.label]),
)

export const tagLabel = (tag: string): string =>
  AUTO_TAG_LABEL[tag] ??
  tag
    .split(/[\s-]+/)
    .filter((p) => p !== "")
    .map((p) => `${p.charAt(0).toUpperCase()}${p.slice(1)}`)
    .join(" ")
