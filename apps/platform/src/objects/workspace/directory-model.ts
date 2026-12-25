import type { DeviceTarget } from "../../lib/device-apps.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  AppCategory,
  type ClassificationSource,
  ClassificationSource as ClassificationSourceSchema,
  categoryLabel,
  isAppCategory,
  normalizeTags,
} from "@openbelt/model/categories"
import { wordsIn } from "../../lib/words.ts"

/** What an app sends the workspace about itself. */
const DirectoryEntry = Schema.Struct({
  widgetFile: Schema.optionalKey(Schema.Boolean),
  menuFile: Schema.optionalKey(Schema.Boolean),
  /** When its live version went live; null while it is only in preview environments. */
  updated: Schema.NullOr(Schema.String),
  /** When its picture for the home page was taken; null while it has none. */
  shot: Schema.NullOr(Schema.String),
  backgrounds: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.pipe(Schema.check(Schema.isPattern(/^#[0-9a-f]{6} #[0-9a-f]{6}$/))),
    ),
  ),
  /** Its display name (openbelt.json "title"), or null to show its URL slug; absent from an app on a build before it. */
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The colour it gave itself (openbelt.json, its theme-color, its picture's): its gallery card's. Null when only its name gives one;
   * absent from an app on a build before it. */
  color: Schema.optionalKey(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isPattern(/^#[0-9a-f]{6}$/)))),
  ),
  /** The Lucide icon it named (openbelt.json "icon"), or null for its first letter; absent from an app on a build before it. */
  icon: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The category declared in openbelt.json, or null when omitted. */
  category: Schema.optionalKey(Schema.NullOr(AppCategory)),
  /** Silent search tags declared in openbelt.json, or null when omitted. */
  tags: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  /** Short plain-text excerpt of index.html for the server classifier; absent on older builds. */
  snippet: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The connection tools its live version calls (`connection.tool`, or `connection.*` for one it uses whole). */
  tools: Schema.Array(Schema.String),
  functions: Schema.Array(Schema.Struct({ name: Schema.String, about: Schema.String })),
  collections: Schema.Array(
    Schema.Struct({ name: Schema.String, about: Schema.NullOr(Schema.String) }),
  ),
  /** Its own skills (skills/<name>/SKILL.md): absent from an app on a build before skills. */
  skills: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, about: Schema.String })),
  ),
})

export type DirectoryEntry = typeof DirectoryEntry.Type

const Fields = Schema.fromJsonString(
  Schema.Struct({
    backgrounds: DirectoryEntry.fields.backgrounds,
    functions: DirectoryEntry.fields.functions,
    collections: DirectoryEntry.fields.collections,
    skills: DirectoryEntry.fields.skills,
    snippet: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
)

export const decodeFields = Schema.decodeUnknownSync(Fields)

export const decodeStringArray = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)

const isClassificationSource = Schema.is(ClassificationSourceSchema)

const parseStoredTags = (raw: string | null): ReadonlyArray<string> => {
  if (raw === null || raw === "") return []

  const decoded = decodeStringArray(raw)

  return Option.isSome(decoded) ? normalizeTags(decoded.value) : []
}

/** An app as the directory lists it: its record (the `apps` table) and its entry, when it has sent one. */
export type Listed = {
  readonly name: string
  /** Its display name (openbelt.json "title"), or null when unset. */
  readonly title: string | null
  readonly id: string
  readonly owner: string
  readonly created: string
  readonly description: string
  readonly updated: string | null
  readonly shot: string | null
  readonly backgrounds?: string | null
  /** The colour it gave itself, or null for one from its name (colors.ts). */
  readonly color: string | null
  /** The Lucide icon it named, or null for its first letter. */
  readonly icon: string | null
  /** Effective category on the Apps page, or null while uncategorized. */
  readonly category: AppCategory | null
  readonly categorySource: ClassificationSource | null
  /** Silent search tags indexed into app_words and shown quietly in Information. */
  readonly tags: ReadonlyArray<string>
  readonly tagsSource: ClassificationSource | null
  /** Whether the app has sent its entry: until then, only its record is known. */
  readonly entered: boolean
  /** How many people opened its pages in the last OPENS_KEPT_DAYS (app_opens): what Most used ranks by. */
  readonly people: number
}

export type Row = {
  name: string
  title: string | null
  id: string
  owner: string
  created: string
  description: string
  updated: string | null
  shot: string | null
  color: string | null
  icon: string | null
  category: string | null
  category_source: string | null
  search_tags: string | null
  tags_source: string | null
  fields: string | null
  people: number
}

export const LISTED = `SELECT a.name, d.title, a.id, a.owner, a.created, a.description, d.updated, d.shot, d.color, d.icon,
  d.category, d.category_source, d.search_tags, d.tags_source, d.fields,
  (SELECT COUNT(*) FROM app_opens o WHERE o.app_id = a.id) AS people
  FROM apps a LEFT JOIN directory d ON d.app_id = a.id`

export const listedOf = (row: Row): Listed => ({
  name: row.name,
  title: row.title,
  id: row.id,
  owner: row.owner,
  created: row.created,
  description: row.description,
  updated: row.updated,
  shot: row.shot,
  backgrounds: row.fields === null ? null : (decodeFields(row.fields).backgrounds ?? null),
  color: row.color,
  icon: row.icon,
  category: row.category !== null && isAppCategory(row.category) ? row.category : null,
  categorySource:
    row.category_source !== null && isClassificationSource(row.category_source)
      ? row.category_source
      : null,
  tags: parseStoredTags(row.search_tags),
  tagsSource:
    row.tags_source !== null && isClassificationSource(row.tags_source) ? row.tags_source : null,
  entered: row.fields !== null,
  people: row.people,
})

export type Sort = "updated" | "created" | "name" | "people"

export const ORDER: Record<Sort, string> = {
  updated: "d.updated IS NULL, d.updated DESC, a.name",
  created: "a.created DESC, a.name",
  name: "lower(COALESCE(d.title, a.name)), a.name",
  people: "people DESC, d.updated IS NULL, d.updated DESC, a.name",
}

export const deviceSql = {
  mac: "d.updated IS NOT NULL",
  widget: "d.updated IS NOT NULL AND d.has_widget = 1",
  menubar: "d.updated IS NOT NULL AND d.has_menubar = 1",
} satisfies Record<DeviceTarget, string>

/** A page of the home page's apps: those matching `q` (in a name, description or owner), in `sort` order. */
export type PageAsk = {
  readonly collection?: string
  readonly outsideCollection?: string
  readonly filter?: "new" | "recent" | "pinned" | DeviceTarget
  readonly q: string
  readonly sort: Sort
  readonly offset: number
  readonly limit: number
  /** Only the apps this person (their user id) made. */
  readonly owner?: string
  /** Only the apps in this category. */
  readonly category?: AppCategory
  /** Whose list it is: the apps they can see (door.ts seenBy), so a private app isn't named to anyone it's private from. */
  readonly seen: Seen
}

/** Which apps a list may name, as SQL over the `apps` table as `a` (door.ts seenBy). */
export type Seen = { readonly where: string; readonly bindings: ReadonlyArray<string> }

/** How much an app holds a word: in its name, its description, a field's (function, collection, skill) name, or a field's first line or
 * its owner's address. A search ranks a word in a name above the same word in a description. */
export const WEIGHT = { name: 4, description: 3, field: 2, line: 1 } as const

/** The words an app is found by, each with how much the app holds it (WEIGHT). Its name's words also count run together ("time-off"
 * holds "timeoff"), and its owner's address counts as a line (a search by who made it). */
export const wordsOf = (
  app: {
    readonly name: string
    readonly title: string | null
    readonly description: string
    readonly owner: string
    readonly category: string | null
    readonly search_tags: string | null
  },
  fields: typeof Fields.Type | undefined,
) => {
  const words = new Map<string, number>()

  const hold = (found: ReadonlyArray<string>, weight: number) => {
    for (const w of found) if ((words.get(w) ?? 0) < weight) words.set(w, weight)
  }

  const holdName = (text: string) => {
    const parts = text.split(/[^a-z0-9]+/i).filter((p) => p !== "")

    hold(wordsIn(text), WEIGHT.name)

    for (let from = 0; from < parts.length; from++)
      for (let to = from + 2; to <= parts.length; to++)
        hold(wordsIn(parts.slice(from, to).join("")), WEIGHT.name)
  }

  holdName(app.name)

  if (app.title !== null && app.title !== "") holdName(app.title)

  hold(wordsIn(app.description), WEIGHT.description)
  hold(wordsIn(app.owner), WEIGHT.line)

  if (app.category !== null && isAppCategory(app.category))
    hold(wordsIn(categoryLabel(app.category)), WEIGHT.field)

  for (const tag of parseStoredTags(app.search_tags)) hold(wordsIn(tag), WEIGHT.field)

  for (const field of [
    ...(fields?.functions ?? []),
    ...(fields?.collections ?? []),
    ...(fields?.skills ?? []),
  ]) {
    hold(wordsIn(field.name), WEIGHT.field)
    hold(wordsIn((field.about ?? "").split("\n")[0] ?? ""), WEIGHT.line)
  }

  return words
}

/** What an app's words were indexed from, in TypeScript and in SQL (`unindexed` compares the two). Its first line names how they are
 * indexed: a new one (wordsOf changed) indexes every app again, from the workspace's own table, waking none. */
const INDEXED_AS = "words-4"

export const indexedText = (app: {
  readonly name: string
  readonly title: string | null
  readonly description: string
  readonly owner: string
  readonly category: string | null
  readonly search_tags: string | null
}) =>
  `${INDEXED_AS}\n${app.owner}\n${app.name}\n${app.title ?? ""}\n${app.description}\n${app.category ?? ""}\n${app.search_tags ?? ""}`

export const INDEXED_SQL = `'${INDEXED_AS}' || char(10) || a.owner || char(10) || a.name || char(10) || COALESCE(d.title, '') || char(10) || a.description || char(10) || COALESCE(d.category, '') || char(10) || COALESCE(d.search_tags, '')`

/** What the server classifier saw for an app: changes when its live version, title, or description changes. */
const CLASSIFY_VERSION = "clf-1"

export const classifyKeySql = `'${CLASSIFY_VERSION}' || char(10) || COALESCE(d.updated, '') || char(10) || COALESCE(d.title, '') || char(10) || a.description`

export const classifyKeyOf = (row: {
  readonly updated: string | null
  readonly title: string | null
  readonly description: string
}) => `${CLASSIFY_VERSION}\n${row.updated ?? ""}\n${row.title ?? ""}\n${row.description}`

/** A name or search as letters and digits alone: an app named what was searched comes first. */
export const flat = (text: string) => text.toLowerCase().replaceAll(/[^a-z0-9]/g, "")

/**
 * How much a person uses an app: the days they opened it in OPENS_KEPT_DAYS, each counting less the longer ago the last was (half at a
 * week). An app opened on 30 days and last yesterday beats one opened once today; one opened often but not for a month falls behind.
 */
export const USAGE_SQL = "o.days * 1.0 / (1 + MAX(0, julianday('now') - julianday(o.last)) / 7)"

/** The usage at which a person's own use doubles an app's place in a search: about a week of days, recent. */
export const USAGE_FULL = 5

/** How long Jump back in remembers an open: as long as the app's own usage keeps a person's (usage.ts). */
export const OPENS_KEPT_DAYS = 90

/** How many people use an app for it to rank as high as popularity takes it. */
export const BOOST_PEOPLE = 10
