// The workspace's directory of its apps: what the home page and search show of each, kept in the workspace's own storage (WorkspaceDO, beside
// its `apps` table) so none of them wakes every app. A workspace with 20,000 apps had its home page wake all 20,000 (cards fetched 8 at a
// time: 76 s for 200 apps, cold) and every search do the same. Each app sends its entry when a version goes live, a picture is taken
// or a new collection appears (app.ts `list`); one with no entry yet (deployed before the directory) is asked for it by `fill`.
// The home page's search and the search tool rank from one index of each app's words (`app_words`), reading only the apps that hold
// one; each word searched also finds the indexed words it begins and, when nothing holds it as typed, the ones a typo or two away.
import type { DurableObjectStorage } from "./runtime/index.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { type Needs, queryWords, RARE_IN, typos, wordsIn } from "./words.ts"

/** What an app sends the workspace about itself. */
const DirectoryEntry = Schema.Struct({
  /** When its live version went live; null while it is only in preview environments. */
  updated: Schema.NullOr(Schema.String),
  /** When its picture for the home page was taken; null while it has none. */
  shot: Schema.NullOr(Schema.String),
  /** Its display name (openbelt.json "title"), or null to show its URL slug; absent from an app on a build before it. */
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The colour it gave itself (openbelt.json, its theme-color, its picture's): its gallery card's. Null when only its name gives one;
   * absent from an app on a build before it. */
  color: Schema.optionalKey(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isPattern(/^#[0-9a-f]{6}$/)))),
  ),
  /** The Lucide icon it named (openbelt.json "icon"), or null for its first letter; absent from an app on a build before it. */
  icon: Schema.optionalKey(Schema.NullOr(Schema.String)),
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
    functions: DirectoryEntry.fields.functions,
    collections: DirectoryEntry.fields.collections,
    skills: DirectoryEntry.fields.skills,
  }),
)

const decodeFields = Schema.decodeUnknownSync(Fields)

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
  /** The colour it gave itself, or null for one from its name (colors.ts). */
  readonly color: string | null
  /** The Lucide icon it named, or null for its first letter. */
  readonly icon: string | null
  /** Whether the app has sent its entry: until then, only its record is known. */
  readonly entered: boolean
  /** How many people opened its pages in the last OPENS_KEPT_DAYS (app_opens): what Most used ranks by. */
  readonly people: number
}

type Row = {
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
  fields: string | null
  people: number
}

const LISTED = `SELECT a.name, d.title, a.id, a.owner, a.created, a.description, d.updated, d.shot, d.color, d.icon, d.fields,
  (SELECT COUNT(*) FROM app_opens o WHERE o.app_id = a.id) AS people
  FROM apps a LEFT JOIN directory d ON d.app_id = a.id`

const listedOf = (row: Row): Listed => ({
  name: row.name,
  title: row.title,
  id: row.id,
  owner: row.owner,
  created: row.created,
  description: row.description,
  updated: row.updated,
  shot: row.shot,
  color: row.color,
  icon: row.icon,
  entered: row.fields !== null,
  people: row.people,
})

export type Sort = "updated" | "created" | "name" | "people"

const ORDER: Record<Sort, string> = {
  updated: "d.updated IS NULL, d.updated DESC, a.name",
  created: "a.created DESC, a.name",
  name: "lower(COALESCE(d.title, a.name)), a.name",
  people: "people DESC, d.updated IS NULL, d.updated DESC, a.name",
}

/** A page of the home page's apps: those matching `q` (in a name, description or owner), in `sort` order. */
export type PageAsk = {
  readonly q: string
  readonly sort: Sort
  readonly offset: number
  readonly limit: number
  /** Only the apps this person (their user id) made. */
  readonly owner?: string
  /** Whose list it is: the apps they can see (door.ts seenBy), so a private app isn't named to anyone it's private from. */
  readonly seen: Seen
}

/** Which apps a list may name, as SQL over the `apps` table as `a` (door.ts seenBy). */
export type Seen = { readonly where: string; readonly bindings: ReadonlyArray<string> }

/** How much an app holds a word: in its name, its description, a field's (function, collection, skill) name, or a field's first line or
 * its owner's address. A search ranks a word in a name above the same word in a description. */
const WEIGHT = { name: 4, description: 3, field: 2, line: 1 } as const

/** The words an app is found by, each with how much the app holds it (WEIGHT). Its name's words also count run together ("time-off"
 * holds "timeoff"), and its owner's address counts as a line (a search by who made it). */
const wordsOf = (
  app: {
    readonly name: string
    readonly title: string | null
    readonly description: string
    readonly owner: string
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
const INDEXED_AS = "words-3"

const indexedText = (app: {
  readonly name: string
  readonly title: string | null
  readonly description: string
  readonly owner: string
}) => `${INDEXED_AS}\n${app.owner}\n${app.name}\n${app.title ?? ""}\n${app.description}`

const INDEXED_SQL = `'${INDEXED_AS}' || char(10) || a.owner || char(10) || a.name || char(10) || COALESCE(d.title, '') || char(10) || a.description`

/** A name or search as letters and digits alone: an app named what was searched comes first. */
const flat = (text: string) => text.toLowerCase().replaceAll(/[^a-z0-9]/g, "")

/**
 * How much a person uses an app: the days they opened it in OPENS_KEPT_DAYS, each counting less the longer ago the last was (half at a
 * week). An app opened on 30 days and last yesterday beats one opened once today; one opened often but not for a month falls behind.
 */
const USAGE_SQL = "o.days * 1.0 / (1 + MAX(0, julianday('now') - julianday(o.last)) / 7)"

/** The usage at which a person's own use doubles an app's place in a search: about a week of days, recent. */
const USAGE_FULL = 5

/** How many apps a search on the home page lists at most, best first. */
const SEARCH_LISTED = 1000

/** How many apps the search tool weighs, best words first, before it boosts yours and the ones many people use. */
const SEARCH_WEIGHED = 500

/** How many indexed words a word searched may begin: the ones most apps hold. */
const BEGUN = 40

/** A search's words: each with the indexed words it may mean and how sure (1 as typed, 0.8 a word it begins, 0.6 or 0.45 one or two typos
 * away, a little less when the typo is its first letter), and how many apps hold it. Two words searched may also mean one indexed word
 * run together ("number blocks": "numberblock"). */
type Meaning = { readonly word: string; readonly sure: number }

/**
 * The words the workspace's apps hold and how many apps hold each, kept in memory beside `app_words` so a search can find the words a
 * word searched begins or is a typo of without reading the index. Built on the first search; each reindex counts its app's words in and out.
 */
const makeVocabulary = (counts: Map<string, number>) => {
  let sorted: Array<string> | undefined
  let byLength: Map<number, Array<string>> | undefined

  const derive = () => {
    sorted = [...counts.keys()].toSorted()
    byLength = new Map()

    for (const word of sorted) {
      // A typo is looked for among words people type, not numbers ("expense-log-722").
      if (/[0-9]/.test(word)) continue

      const same = byLength.get(word.length)

      if (same === undefined) byLength.set(word.length, [word])
      else same.push(word)
    }

    return { sorted, byLength }
  }

  return {
    holding: (word: string) => counts.get(word) ?? 0,

    change: (words: Iterable<string>, by: 1 | -1) => {
      for (const word of words) {
        const n = (counts.get(word) ?? 0) + by

        if (n > 0) counts.set(word, n)
        else counts.delete(word)
      }

      sorted = undefined
      byLength = undefined
    },

    /** What `word` may mean; `last` when it is the last word searched, which may be only its start (a search as someone types). */
    meanings: (word: string, last: boolean): ReadonlyArray<Meaning> => {
      const found = new Map<string, number>()

      if (counts.has(word)) found.set(word, 1)

      const known = sorted !== undefined && byLength !== undefined ? { sorted, byLength } : derive()

      if (last && word.length >= 2) {
        let low = 0
        let high = known.sorted.length

        while (low < high) {
          const middle = (low + high) >> 1

          if ((known.sorted[middle] ?? "") < word) low = middle + 1
          else high = middle
        }

        const begun: Array<string> = []

        for (let i = low; known.sorted[i]?.startsWith(word) === true; i++)
          begun.push(known.sorted[i] ?? "")

        for (const b of begun
          .toSorted((x, y) => (counts.get(y) ?? 0) - (counts.get(x) ?? 0))
          .slice(0, BEGUN))
          if (!found.has(b)) found.set(b, 0.8)
      }

      // Typos only for a word nothing holds or begins: the scan reads every word of about its length.
      if (found.size === 0 && word.length >= 4 && !/[0-9]/.test(word)) {
        const most = word.length >= 8 ? 2 : 1

        for (let length = word.length - most; length <= word.length + most; length++)
          for (const near of known.byLength.get(length) ?? []) {
            const edits = typos(word, near, most)

            if (edits <= most)
              found.set(near, (edits === 1 ? 0.6 : 0.45) - (near[0] === word[0] ? 0 : 0.1))
          }
      }

      return [...found].map(([w, sure]) => ({ word: w, sure }))
    },
  }
}

type Vocabulary = ReturnType<typeof makeVocabulary>

/** How long Jump back in remembers an open: as long as the app's own usage keeps a person's (usage.ts). */
const OPENS_KEPT_DAYS = 90

/** How many people use an app for it to rank as high as popularity takes it. */
const BOOST_PEOPLE = 10

export const openDirectory = Effect.fn("Directory.open")(function* (storage: DurableObjectStorage) {
  const { sql } = storage

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS directory (
    app_id TEXT PRIMARY KEY, updated TEXT, shot TEXT, fields TEXT NOT NULL,
    tools TEXT NOT NULL)`)

  const columns = yield* (yield* sql.exec<{ name: string }>(
    "SELECT name FROM pragma_table_info('directory')",
  )).toArray()

  if (columns.some((column) => column.name === "tags"))
    yield* sql.exec("ALTER TABLE directory DROP COLUMN tags")

  if (!columns.some((column) => column.name === "color"))
    yield* sql.exec("ALTER TABLE directory ADD COLUMN color TEXT")

  if (!columns.some((column) => column.name === "icon"))
    yield* sql.exec("ALTER TABLE directory ADD COLUMN icon TEXT")

  if (!columns.some((column) => column.name === "title"))
    yield* sql.exec("ALTER TABLE directory ADD COLUMN title TEXT")

  yield* sql.exec("CREATE INDEX IF NOT EXISTS directory_updated ON directory (updated)")
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_words (
    word TEXT NOT NULL, app_id TEXT NOT NULL, weight INTEGER NOT NULL, PRIMARY KEY (word, app_id))`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_words_app ON app_words (app_id)")
  // The name and description each app's words were indexed from. A build without this table (a rollback) changes a description
  // without indexing it again, and one before the directory makes apps it never indexes: either way the two differ, and `fill`
  // indexes the app again from the workspace's own table, waking none.
  yield* sql.exec(
    `CREATE TABLE IF NOT EXISTS app_indexed (app_id TEXT PRIMARY KEY, text TEXT NOT NULL)`,
  )
  // Who has run each app's functions from an agent (call_function, execute): search ranks the apps you use, and the ones many
  // people use, above the rest that match as well.
  // Your own apps (skills/list, search's boost) without reading every app.
  yield* sql.exec("CREATE INDEX IF NOT EXISTS apps_owner ON apps (owner)")
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_users (
    app_id TEXT NOT NULL, person TEXT NOT NULL, first TEXT NOT NULL, PRIMARY KEY (app_id, person))`)

  // When each person last opened each app's pages (usage.ts counts them in the app; the app sends the time here): the home page's
  // Jump back in reads a person's newest without waking any app. Kept OPENS_KEPT_DAYS, as the app keeps its own.
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_opens (
    person TEXT NOT NULL, app_id TEXT NOT NULL, last TEXT NOT NULL, PRIMARY KEY (person, app_id)) WITHOUT ROWID`)

  // On how many days each person opened each app since it was first kept (rows from before count as one day): ⌘K ranks by it.
  if (
    !(yield* (yield* sql.exec<{ name: string }>(
      "SELECT name FROM pragma_table_info('app_opens')",
    )).toArray()).some((column) => column.name === "days")
  )
    yield* sql.exec("ALTER TABLE app_opens ADD COLUMN days INTEGER NOT NULL DEFAULT 1")
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_opens_last ON app_opens (person, last)")
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_opens_app ON app_opens (app_id)")
  // Each open drops the opens older than OPENS_KEPT_DAYS: with this, it reads only those; without, all of them (61 ms at 250,000).
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_opens_age ON app_opens (last)")

  // Per-person pinned apps shown at the top of the workspace sidebar, kept in the order pinned.
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_pins (
    person TEXT NOT NULL, app_id TEXT NOT NULL, pinned TEXT NOT NULL, PRIMARY KEY (person, app_id)) WITHOUT ROWID`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_pins_order ON app_pins (person, pinned)")
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_pins_app ON app_pins (app_id)")

  const rows = Effect.fnUntraced(function* (where: string, ...bindings: ReadonlyArray<unknown>) {
    return yield* (yield* sql.exec<Row>(`${LISTED} ${where}`, ...bindings)).toArray()
  })

  /** How much more each of `ids` counts for `who`: twice when theirs, up to twice more when many use it. */
  const boostsOf = Effect.fnUntraced(function* (
    ids: ReadonlyArray<string>,
    who: { readonly owner: string; readonly person: string },
  ) {
    const among = JSON.stringify(ids)

    const used = yield* (yield* sql.exec<{ app_id: string; people: number; mine: number }>(
      `SELECT app_id, COUNT(*) AS people, MAX(person = ?) AS mine FROM app_users
       WHERE app_id IN (SELECT value FROM json_each(?)) GROUP BY app_id`,
      who.person,
      among,
    )).toArray()

    const owned = yield* (yield* sql.exec<{ id: string }>(
      "SELECT id FROM apps WHERE owner = ? AND id IN (SELECT value FROM json_each(?))",
      who.owner,
      among,
    )).toArray()

    const people = new Map(used.map((u) => [u.app_id, u.people] as const))
    const made = new Set(owned.map((o) => o.id))
    const ran = new Set(used.filter((u) => u.mine === 1).map((u) => u.app_id))

    return new Map(
      [...new Set([...people.keys(), ...made])].map((id) => {
        const n = people.get(id) ?? 0
        const others = n - (ran.has(id) ? 1 : 0)

        const uses = [
          made.has(id) ? "you made it" : ran.has(id) ? "you use it" : "",
          others > 0
            ? `${others} ${ran.has(id) ? "other " : ""}${others === 1 ? "person uses" : "people use"} it`
            : "",
        ]
          .filter((u) => u !== "")
          .join("; ")

        return [
          id,
          {
            boost:
              1 +
              (made.has(id) || ran.has(id) ? 1 : 0) +
              Math.min(1, Math.log2(1 + n) / Math.log2(1 + BOOST_PEOPLE)),
            uses,
          },
        ] as const
      }),
    )
  })

  let vocabulary: Vocabulary | undefined

  const vocabularyNow = Effect.fnUntraced(function* () {
    if (vocabulary !== undefined) return vocabulary

    const counted = yield* (yield* sql.exec<{ word: string; n: number }>(
      "SELECT word, COUNT(*) AS n FROM app_words WHERE word != '' GROUP BY word",
    )).toArray()

    vocabulary = makeVocabulary(new Map(counted.map((c) => [c.word, c.n] as const)))

    return vocabulary
  })

  /** Index the app's words again, from its record and its entry: after either changes. */
  const reindex = Effect.fn("Directory.reindex")(function* (appId: string) {
    const [row] = yield* rows("WHERE a.id = ?", appId)

    const before = (yield* (yield* sql.exec<{ word: string }>(
      "SELECT word FROM app_words WHERE app_id = ? AND word != ''",
      appId,
    )).toArray()).map((w) => w.word)

    yield* sql.exec("DELETE FROM app_words WHERE app_id = ?", appId)
    vocabulary?.change(before, -1)

    if (row === undefined) {
      yield* sql.exec("DELETE FROM app_indexed WHERE app_id = ?", appId)
      yield* sql.exec("DELETE FROM app_users WHERE app_id = ?", appId)
      yield* sql.exec("DELETE FROM app_opens WHERE app_id = ?", appId)
      yield* sql.exec("DELETE FROM app_pins WHERE app_id = ?", appId)

      return
    }

    yield* sql.exec(
      `INSERT INTO app_indexed (app_id, text) VALUES (?, ?) ON CONFLICT (app_id) DO UPDATE SET text = excluded.text`,
      appId,
      indexedText(row),
    )

    const found = [...wordsOf(row, row.fields === null ? undefined : decodeFields(row.fields))]

    // An app with no words to find it by still gets a row (the empty word, which no search asks for): builds before app_indexed
    // take an app with no row as never indexed, and would index it again and again.
    const words: ReadonlyArray<readonly [string, number]> = found.length === 0 ? [["", 0]] : found

    yield* sql.exec(
      `INSERT INTO app_words (word, app_id, weight) VALUES ${words.map(() => "(?, ?, ?)").join(", ")}`,
      ...words.flatMap(([word, weight]) => [word, appId, weight]),
    )
    vocabulary?.change(
      found.map(([word]) => word),
      1,
    )
  })

  /**
   * The apps holding the words of `query`, the ones holding the most first, then by score: each word searched counts its best indexed
   * meaning, as much as the app holds it (WEIGHT) × how sure the meaning is × how rare (fewer apps holding it count more). `hit` says
   * the app holds a rare one (in under 1 in RARE_IN apps, in its name, description or a field's name; or in at most 2 apps anywhere), what
   * the search tool needs to list an app. `within` limits it to some apps (SQL over `a`, the apps table); SQLite reads every app holding
   * a word, and only the best `most` reach JavaScript.
   */
  const matched = Effect.fnUntraced(function* (
    query: string,
    most: number,
    within?: { readonly where: string; readonly bindings: ReadonlyArray<unknown> },
  ) {
    const words = queryWords(query)

    if (words.length === 0) return { words, apps: [] }

    const known = yield* vocabularyNow()

    const [counted] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM apps",
    )).toArray()

    const total = counted?.n ?? 0
    const rare = Math.max(2, Math.ceil(total / RARE_IN))

    const meant = words.map((w, i) => ({
      covers: [i],
      means: known.meanings(w, i === words.length - 1),
    }))

    for (let i = 0; i + 1 < words.length; i++) {
      const together = known.meanings(`${words[i]}${words[i + 1]}`, i + 2 === words.length)

      if (together.length > 0) meant.push({ covers: [i, i + 1], means: together })
    }

    // (indexed word, the word searched it stands for, what it counts per weight, the weight that makes it a rare hit, how sure).
    const counts = meant.flatMap(({ covers, means }) => {
      const holding = Math.min(
        total,
        means.reduce((n, m) => n + known.holding(m.word), 0),
      )

      const idf = 1 + Math.log((total + 1) / (holding + 1))
      const need = holding <= 2 ? WEIGHT.line : holding <= rare ? WEIGHT.field : 99
      // A word run together from two searched counts half for each, and a fifth more for being found whole.
      const share = covers.length === 1 ? 1 : 1.2 / covers.length

      return means.flatMap((m) =>
        covers.map((i) => [m.word, i, m.sure * idf * share, need, m.sure] as const),
      )
    })

    if (counts.length === 0) return { words, apps: [] }

    const apps = yield* (yield* sql.exec<{
      id: string
      name: string
      title: string | null
      covered: number
      score: number
      hit: number
    }>(
      `WITH m (word, qi, s, need, sure) AS (VALUES ${counts.map(() => "(?, ?, ?, ?, ?)").join(", ")}),
       per AS (SELECT w.app_id, m.qi, MAX(w.weight * m.s) AS best, MAX(w.weight * m.sure >= m.need) AS hit
         FROM app_words w JOIN m ON m.word = w.word
         ${within === undefined ? "" : `JOIN apps a ON a.id = w.app_id WHERE ${within.where}`}
         GROUP BY w.app_id, m.qi)
       SELECT per.app_id AS id, a.name, d.title, COUNT(*) AS covered, SUM(per.best) AS score, MAX(per.hit) AS hit
       FROM per JOIN apps a ON a.id = per.app_id LEFT JOIN directory d ON d.app_id = a.id
       GROUP BY per.app_id ORDER BY covered DESC, hit DESC, score DESC LIMIT ?`,
      ...counts.flat(),
      ...(within?.bindings ?? []),
      most,
    )).toArray()

    return { words, apps }
  })

  /** How much `person` uses each of `ids` (usage), when they're known: a search ranks their own apps higher. */
  const usageOf = Effect.fnUntraced(function* (person: string | null, ids: ReadonlyArray<string>) {
    if (person === null || ids.length === 0) return new Map<string, number>()

    return new Map(
      (yield* (yield* sql.exec<{ app_id: string; used: number }>(
        `SELECT o.app_id, ${USAGE_SQL} AS used FROM app_opens o WHERE o.person = ? AND o.app_id IN (SELECT value FROM json_each(?))`,
        person,
        JSON.stringify(ids),
      )).toArray()).map((o) => [o.app_id, o.used] as const),
    )
  })

  /**
   * The apps the home page lists for `query`, best first: those holding the most of its words (at least half), each scoring at least a
   * quarter of the best, an app named what was searched first; the ones many people opened rank higher among those that match as well.
   */
  const searched = Effect.fnUntraced(function* (
    query: string,
    within: { readonly where: string; readonly bindings: ReadonlyArray<unknown> },
    person: string | null,
  ) {
    const { words, apps } = yield* matched(query, SEARCH_LISTED, within)
    const most = apps[0]?.covered ?? 0

    if (most === 0 || most * 2 < words.length) return []

    const kept = apps.filter((a) => a.covered === most)

    const opened = new Map(
      (yield* (yield* sql.exec<{ app_id: string; n: number }>(
        `SELECT app_id, COUNT(*) AS n FROM app_opens WHERE app_id IN (SELECT value FROM json_each(?)) GROUP BY app_id`,
        JSON.stringify(kept.map((k) => k.id)),
      )).toArray()).map((o) => [o.app_id, o.n] as const),
    )

    const yours = yield* usageOf(
      person,
      kept.map((k) => k.id),
    )

    const ranked = kept
      .map((k) => ({
        id: k.id,
        name: k.name,
        title: k.title,
        score:
          k.score *
          (1 + Math.min(1, Math.log2(1 + (opened.get(k.id) ?? 0)) / Math.log2(1 + BOOST_PEOPLE))) *
          (1 + Math.min(1, (yours.get(k.id) ?? 0) / USAGE_FULL)),
      }))
      .toSorted((x, y) => y.score - x.score)

    const top = ranked[0]?.score ?? 0
    const best = ranked.filter((r) => r.score * 4 >= top)

    const exact = (r: { readonly name: string; readonly title: string | null }) =>
      flat(r.name) === flat(query) || (r.title !== null && flat(r.title) === flat(query))

    const named = best.filter(exact)

    return [...named, ...best.filter((r) => !exact(r))].map((r) => r.id)
  })

  const put = Effect.fn("Directory.put")(function* (appId: string, entry: DirectoryEntry) {
    yield* sql.exec(
      `INSERT INTO directory (app_id, updated, shot, title, color, icon, fields, tools) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (app_id) DO UPDATE SET updated = excluded.updated, shot = excluded.shot,
         title = excluded.title, color = excluded.color, icon = excluded.icon, fields = excluded.fields, tools = excluded.tools`,
      appId,
      entry.updated,
      entry.shot,
      entry.title ?? null,
      entry.color ?? null,
      entry.icon ?? null,
      JSON.stringify({
        functions: entry.functions,
        collections: entry.collections,
        skills: entry.skills ?? [],
      }),
      JSON.stringify(entry.tools),
    )
    yield* reindex(appId)
  })

  return {
    put,
    reindex,

    /** That `person` ran one of the app's functions: once per app and person is enough. */
    used: Effect.fn("Directory.used")(function* (app: string, person: string) {
      yield* sql.exec(
        `INSERT OR IGNORE INTO app_users (app_id, person, first) SELECT id, ?, ? FROM apps WHERE name = ?`,
        person,
        new Date().toISOString(),
        app,
      )
    }),

    /** That `person` (an email) opened one of the app's pages at `at` (ISO); a later time than the one kept replaces it. */
    opened: Effect.fn("Directory.opened")(function* (appId: string, person: string, at: string) {
      yield* sql.exec(
        `INSERT INTO app_opens (person, app_id, last) SELECT ?, id, ? FROM apps WHERE id = ?
         ON CONFLICT (person, app_id) DO UPDATE SET
           days = days + (substr(excluded.last, 1, 10) > substr(last, 1, 10)), last = MAX(last, excluded.last)`,
        person,
        at,
        appId,
      )
      yield* sql.exec(
        "DELETE FROM app_opens WHERE last < ?",
        new Date(Date.now() - OPENS_KEPT_DAYS * 86_400_000).toISOString(),
      )
    }),

    /** The `limit` apps `person` opened last, newest first, each with when: the home page's Jump back in. */
    openedBy: Effect.fn("Directory.openedBy")(function* (
      person: string,
      limit: number,
      seen: Seen,
    ) {
      const found = yield* (yield* sql.exec<Row & { opened: string }>(
        `SELECT a.name, d.title, a.id, a.owner, a.created, a.description, d.updated, d.shot, d.color, d.icon, d.fields, o.last AS opened
         FROM app_opens o JOIN apps a ON a.id = o.app_id LEFT JOIN directory d ON d.app_id = a.id
         WHERE o.person = ? AND o.last >= ? AND ${seen.where} ORDER BY o.last DESC LIMIT ?`,
        person,
        new Date(Date.now() - OPENS_KEPT_DAYS * 86_400_000).toISOString(),
        ...seen.bindings,
        limit,
      )).toArray()

      return found.map((row) => ({ app: listedOf(row), opened: row.opened }))
    }),

    /** Pin or unpin an app in `person`'s sidebar; pinning again keeps its existing position. */
    pin: Effect.fn("Directory.pin")(function* (
      person: string,
      appId: string,
      pinned: boolean,
      at: string,
    ) {
      if (pinned) {
        yield* sql.exec(
          `INSERT INTO app_pins (person, app_id, pinned) SELECT ?, id, ? FROM apps WHERE id = ?
           ON CONFLICT (person, app_id) DO NOTHING`,
          person,
          at,
          appId,
        )
      } else {
        yield* sql.exec("DELETE FROM app_pins WHERE person = ? AND app_id = ?", person, appId)
      }
    }),

    /** The apps `person` pinned to their sidebar, in the order pinned, limited to those they may see. */
    pinnedBy: Effect.fn("Directory.pinnedBy")(function* (person: string, seen: Seen) {
      const found = yield* (yield* sql.exec<Row>(
        `SELECT a.name, d.title, a.id, a.owner, a.created, a.description, d.updated, d.shot, d.color, d.icon, d.fields,
           (SELECT COUNT(*) FROM app_opens o WHERE o.app_id = a.id) AS people
         FROM app_pins p JOIN apps a ON a.id = p.app_id LEFT JOIN directory d ON d.app_id = a.id
         WHERE p.person = ? AND ${seen.where} ORDER BY p.pinned ASC, a.name ASC`,
        person,
        ...seen.bindings,
      )).toArray()

      return found.map(listedOf)
    }),

    /** Whether `person` has `appId` pinned in their sidebar. */
    isPinned: Effect.fnUntraced(function* (person: string, appId: string) {
      const [row] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT 1 AS n FROM app_pins WHERE person = ? AND app_id = ? LIMIT 1",
        person,
        appId,
      )).toArray()

      return row !== undefined
    }),

    /** Counts for the sidebar's All apps and Yours rows, without fetching rows. */
    countsFor: Effect.fnUntraced(function* (owner: string | null, seen: Seen) {
      const [allRow] = yield* (yield* sql.exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM apps a WHERE ${seen.where}`,
        ...seen.bindings,
      )).toArray()

      const yours =
        owner === null
          ? 0
          : ((yield* (yield* sql.exec<{ n: number }>(
              `SELECT COUNT(*) AS n FROM apps a WHERE a.owner = ? AND ${seen.where}`,
              owner,
              ...seen.bindings,
            )).toArray())[0]?.n ?? 0)

      return { all: allRow?.n ?? 0, yours }
    }),

    /** The `limit` apps `person` uses most (usage), most first: what ⌘K lists before anything is typed. */
    usedBy: Effect.fn("Directory.usedBy")(function* (person: string, limit: number, seen: Seen) {
      // Ranked in SQL from the person's opens alone, four times `limit` kept, and only those checked against what they may see: a
      // person who opened 5,000 apps took 27 ms ranked in JavaScript, 13 ms checked first, 2.6 ms so.
      // An app they opened that's since private to them drops out, so a list can come back short only if most of theirs did.
      const found = yield* (yield* sql.exec<Row>(
        `SELECT a.name, d.title, a.id, a.owner, a.created, a.description, d.updated, d.shot, d.color, d.icon, d.fields
         FROM (SELECT o.app_id, o.last, ${USAGE_SQL} AS used FROM app_opens o
               WHERE o.person = ? AND o.last >= ? ORDER BY used DESC, o.last DESC LIMIT ?) k
         JOIN apps a ON a.id = k.app_id LEFT JOIN directory d ON d.app_id = a.id
         WHERE ${seen.where} ORDER BY k.used DESC, k.last DESC LIMIT ?`,
        person,
        new Date(Date.now() - OPENS_KEPT_DAYS * 86_400_000).toISOString(),
        limit * 4,
        ...seen.bindings,
        limit,
      )).toArray()

      return found.map(listedOf)
    }),

    /** Up to `limit` apps whose words aren't indexed from their name and description as they are now. */
    unindexed: Effect.fnUntraced(function* (limit: number) {
      return (yield* (yield* sql.exec<{ id: string }>(
        `SELECT a.id FROM apps a LEFT JOIN directory d ON d.app_id = a.id LEFT JOIN app_indexed i ON i.app_id = a.id
         WHERE i.text IS NULL OR i.text != ${INDEXED_SQL} LIMIT ?`,
        limit,
      )).toArray()).map((r) => r.id)
    }),

    /** Up to `limit` apps that haven't sent an entry yet. */
    unentered: Effect.fnUntraced(function* (limit: number) {
      return (yield* (yield* sql.exec<{ id: string }>(
        "SELECT a.id FROM apps a LEFT JOIN directory d ON d.app_id = a.id WHERE d.app_id IS NULL LIMIT ?",
        limit,
      )).toArray()).map((r) => r.id)
    }),

    /** A page of the apps `ask` names; a search ranks the ones `person` (an email, when known) uses most higher (usage). */
    page: Effect.fn("Directory.page")(function* (ask: PageAsk, person: string | null) {
      const within = {
        where: `(? = '' OR a.owner = ?) AND ${ask.seen.where}`,
        bindings: [ask.owner ?? "", ask.owner ?? "", ...ask.seen.bindings],
      }

      if (ask.q.trim() === "") {
        const [counted] = yield* (yield* sql.exec<{ n: number }>(
          `SELECT COUNT(*) AS n FROM apps a WHERE ${within.where}`,
          ...within.bindings,
        )).toArray()

        const shown = yield* rows(
          `WHERE ${within.where} ORDER BY ${ORDER[ask.sort]} LIMIT ? OFFSET ?`,
          ...within.bindings,
          ask.limit,
          ask.offset,
        )

        return { apps: shown.map(listedOf), total: counted?.n ?? 0 }
      }

      const found = yield* searched(ask.q, within, person)

      // Most used (the default) lists a search best first, the ones many people opened ranking higher; another sort orders what matched.
      if (ask.sort === "people") {
        const ids = found.slice(ask.offset, ask.offset + ask.limit)

        const listed = new Map(
          (yield* rows("WHERE a.id IN (SELECT value FROM json_each(?))", JSON.stringify(ids))).map(
            (r) => [r.id, listedOf(r)] as const,
          ),
        )

        return {
          apps: ids.flatMap((id) => {
            const app = listed.get(id)

            return app === undefined ? [] : [app]
          }),
          total: found.length,
        }
      }

      const shown = yield* rows(
        `WHERE a.id IN (SELECT value FROM json_each(?)) ORDER BY ${ORDER[ask.sort]} LIMIT ? OFFSET ?`,
        JSON.stringify(found),
        ask.limit,
        ask.offset,
      )

      return { apps: shown.map(listedOf), total: found.length }
    }),

    /**
     * A page of the apps an agent's picker lists (Settings, Agents; the consent page): those `seen` names whose name, description or
     * owner holds `q` as typed, by name, with how many there are. A plain match, not the search's ranking: a person picking types
     * part of a name and expects every app that holds it.
     */
    picks: Effect.fn("Directory.picks")(function* (ask: {
      readonly q: string
      readonly offset: number
      readonly limit: number
      readonly seen: Seen
    }) {
      const typed = ask.q.trim().toLowerCase()
      const like = `%${typed.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

      const where = `${ask.seen.where} AND (? = '' OR lower(a.name) LIKE ? ESCAPE '\\' OR lower(COALESCE(d.title, '')) LIKE ? ESCAPE '\\' OR lower(a.description) LIKE ? ESCAPE '\\' OR lower(a.owner) LIKE ? ESCAPE '\\')`
      const bindings = [...ask.seen.bindings, typed, like, like, like, like]

      const [counted] = yield* (yield* sql.exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM apps a LEFT JOIN directory d ON d.app_id = a.id WHERE ${where}`,
        ...bindings,
      )).toArray()

      const shown = yield* rows(
        `WHERE ${where} ORDER BY lower(COALESCE(d.title, a.name)), a.name LIMIT ? OFFSET ?`,
        ...bindings,
        ask.limit,
        ask.offset,
      )

      return { apps: shown.map(listedOf), total: counted?.n ?? 0 }
    }),

    /** A page of the apps that have skills of their own (skills/<name>/), by name: skills/list wakes only these. */
    skilled: Effect.fn("Directory.skilled")(function* (offset: number, limit: number, seen: Seen) {
      return (yield* rows(
        `WHERE json_array_length(d.fields, '$.skills') > 0 AND ${seen.where} ORDER BY a.name LIMIT ? OFFSET ?`,
        ...seen.bindings,
        limit,
        offset,
      )).map(listedOf)
    }),

    /** Which apps call each connection tool, by name. */
    bindings: Effect.fn("Directory.bindings")(function* () {
      const calls = yield* (yield* sql.exec<{ name: string; tool: string }>(
        `SELECT a.name, t.value AS tool FROM apps a JOIN directory d ON d.app_id = a.id, json_each(d.tools) t
         ORDER BY a.name`,
      )).toArray()

      const bound: Record<string, Array<string>> = {}

      for (const { name, tool } of calls) bound[tool] = [...(bound[tool] ?? []), name]

      return bound
    }),

    /** The `limit` apps updated most recently, since `since` (ISO): the home page's shelf. */
    recent: Effect.fn("Directory.recent")(function* (limit: number, since: string, seen: Seen) {
      return (yield* rows(
        `WHERE d.updated >= ? AND ${seen.where} ORDER BY d.updated DESC LIMIT ?`,
        since,
        ...seen.bindings,
        limit,
      )).map(listedOf)
    }),

    /** One app as the directory lists it, or null when there's no such app. */
    listed: Effect.fn("Directory.listed")(function* (appId: string) {
      const [row] = yield* rows("WHERE a.id = ?", appId)

      return row === undefined ? null : listedOf(row)
    }),

    /** The `limit` newest apps `owner` made. */
    ownedBy: Effect.fn("Directory.ownedBy")(function* (owner: string, limit: number) {
      return (yield* rows("WHERE a.owner = ? ORDER BY a.created DESC LIMIT ?", owner, limit)).map(
        listedOf,
      )
    }),

    /**
     * The few apps best matching `query`, best first: those with a rare word for the search tool, those with
     * any for code mode's workspace.search (a function many apps have, like send, still finds some). Given `who`, an app that is theirs
     * (they made it or use it) scores twice, and one many people use up to twice more (BOOST_PEOPLE or more): in a workspace of 100,000
     * apps, the expenses app everyone uses outranks the dozens of look-alikes that hold the same words.
     */
    find: Effect.fn("Directory.find")(function* (
      query: string,
      limit: number,
      seen: Seen,
      needs: Needs = "rare",
      who?: { readonly owner: string; readonly person: string },
    ) {
      const { words, apps } = yield* matched(query, SEARCH_WEIGHED, seen)

      // Yours count twice, so the ones the best SEARCH_WEIGHED by their words alone left out are weighed too.
      const yours =
        who === undefined
          ? []
          : (yield* matched(query, SEARCH_WEIGHED, {
              where: `(a.owner = ? OR a.id IN (SELECT app_id FROM app_users WHERE person = ?)) AND ${seen.where}`,
              bindings: [who.owner, who.person, ...seen.bindings],
            })).apps

      const weighed = [...new Map([...apps, ...yours].map((a) => [a.id, a] as const)).values()]

      const boosts =
        who === undefined
          ? new Map<string, { readonly boost: number; readonly uses: string }>()
          : yield* boostsOf(
              weighed.map((a) => a.id),
              who,
            )

      // An app is found by a rare word it holds (`hit`), or, when it is yours or many people use it, by holding every word searched.
      const scored = weighed.flatMap((a) => {
        const boost = boosts.get(a.id)?.boost ?? 1
        const found = needs === "any" || a.hit === 1 || (boost > 1 && a.covered === words.length)

        return found && a.score > 0 ? [{ id: a.id, score: a.score * boost }] : []
      })

      const sorted = scored.toSorted((x, y) => y.score - x.score)
      const top = sorted[0]?.score ?? 0

      const best = sorted
        .filter((m) => m.score * 2 >= top)
        .slice(0, limit)
        .map((m) => m.id)

      if (best.length === 0) return []

      const found = new Map(
        (yield* rows(`WHERE a.id IN (${best.map(() => "?").join(", ")})`, ...best)).map((r) => [
          r.id,
          listedOf(r),
        ]),
      )

      return best.flatMap((id) => {
        const app = found.get(id)

        return app === undefined ? [] : [{ ...app, uses: boosts.get(id)?.uses ?? null }]
      })
    }),
  }
})
