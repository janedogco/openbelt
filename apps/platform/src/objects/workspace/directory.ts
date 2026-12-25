import { deviceTargets, type DeviceTarget, type DeviceApp } from "../../lib/device-apps.ts"
// The workspace's directory of its apps: what the home page and search show of each, kept in the workspace's own storage (WorkspaceDO, beside
// its `apps` table) so none of them wakes every app. A workspace with 20,000 apps had its home page wake all 20,000 (cards fetched 8 at a
// time: 76 s for 200 apps, cold) and every search do the same. Each app sends its entry when a version goes live, a picture is taken
// or a new collection appears (app.ts `list`); one with no entry yet (deployed before the directory) is asked for it by `fill`.
// The home page's search and the search tool rank from one index of each app's words (`app_words`), reading only the apps that hold
// one; each word searched also finds the indexed words it begins and, when nothing holds it as typed, the ones a typo or two away.
import type { DurableObjectStorage } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  APP_CATEGORY_IDS,
  type AppCategory,
  isAppCategory,
  normalizeTags,
} from "@openbelt/model/categories"
import {
  deviceSql,
  classifyKeyOf,
  classifyKeySql,
  decodeFields,
  decodeStringArray,
  type DirectoryEntry,
  LISTED,
  type Listed,
  listedOf,
  OPENS_KEPT_DAYS,
  type PageAsk,
  type Row,
  type Seen,
  type Sort,
  USAGE_SQL,
} from "./directory-model.ts"
import { openDirectorySearch } from "./directory-search.ts"

export type { DirectoryEntry, Listed, PageAsk, Seen, Sort }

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

  if (!columns.some((column) => column.name === "category"))
    yield* sql.exec("ALTER TABLE directory ADD COLUMN category TEXT")

  if (!columns.some((column) => column.name === "category_source"))
    yield* sql.exec("ALTER TABLE directory ADD COLUMN category_source TEXT")

  if (!columns.some((column) => column.name === "search_tags"))
    yield* sql.exec("ALTER TABLE directory ADD COLUMN search_tags TEXT")

  if (!columns.some((column) => column.name === "tags_source"))
    yield* sql.exec("ALTER TABLE directory ADD COLUMN tags_source TEXT")

  if (!columns.some((column) => column.name === "classified_key"))
    yield* sql.exec("ALTER TABLE directory ADD COLUMN classified_key TEXT")

  for (const target of ["widget", "menubar"] as const) {
    if (!columns.some((column) => column.name === "has_" + target)) {
      yield* sql.exec(`ALTER TABLE directory ADD COLUMN has_${target} INTEGER NOT NULL DEFAULT 0`)

      yield* sql.exec(
        `UPDATE directory SET has_${target}=1 WHERE EXISTS (
        SELECT 1 FROM json_each(fields, '$.functions') f WHERE json_extract(f.value, '$.name')=?
      )`,
        target,
      )
    }

    yield* sql.exec(
      `CREATE INDEX IF NOT EXISTS directory_${target} ON directory(app_id) WHERE has_${target}=1 AND updated IS NOT NULL`,
    )
  }

  yield* sql.exec("CREATE INDEX IF NOT EXISTS directory_updated ON directory (updated)")
  yield* sql.exec("CREATE INDEX IF NOT EXISTS directory_category ON directory (category)")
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

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS device_apps (
  person TEXT NOT NULL, app_id TEXT NOT NULL, target TEXT NOT NULL,
  PRIMARY KEY(person,app_id,target)) WITHOUT ROWID`)

  // Per-person pinned apps shown at the top of the workspace sidebar, kept in the order pinned.
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_pins (
    person TEXT NOT NULL, app_id TEXT NOT NULL, pinned TEXT NOT NULL, PRIMARY KEY (person, app_id)) WITHOUT ROWID`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_pins_order ON app_pins (person, pinned)")
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_pins_app ON app_pins (app_id)")

  const rows = Effect.fnUntraced(function* (where: string, ...bindings: ReadonlyArray<unknown>) {
    return yield* (yield* sql.exec<Row>(`${LISTED} ${where}`, ...bindings)).toArray()
  })

  const { reindex, unindexed, unentered, page, picks, find } = openDirectorySearch(sql, rows)

  const put = Effect.fn("Directory.put")(function* (appId: string, entry: DirectoryEntry) {
    const [existing] = yield* (yield* sql.exec<{
      category: string | null
      category_source: string | null
      search_tags: string | null
      tags_source: string | null
      classified_key: string | null
    }>(
      "SELECT category, category_source, search_tags, tags_source, classified_key FROM directory WHERE app_id = ?",
      appId,
    )).toArray()

    const configCategory =
      entry.category !== undefined && entry.category !== null ? entry.category : null

    const configTags =
      entry.tags !== undefined && entry.tags !== null ? normalizeTags(entry.tags) : null

    // Precedence: manual UI pin > openbelt.json > server auto-classifier.
    let nextCategory = existing?.category ?? null
    let nextCategorySource = existing?.category_source ?? null
    let nextClassifiedKey = existing?.classified_key ?? null

    if (existing?.category_source !== "manual") {
      if (configCategory !== null) {
        nextCategory = configCategory
        nextCategorySource = "config"
      } else if (existing?.category_source === "config") {
        nextCategory = null
        nextCategorySource = null
        nextClassifiedKey = null
      }
    }

    let nextTags = existing?.search_tags ?? null
    let nextTagsSource = existing?.tags_source ?? null

    if (existing?.tags_source !== "manual") {
      if (configTags !== null) {
        nextTags = JSON.stringify(configTags)
        nextTagsSource = "config"
      } else if (existing?.tags_source === "config") {
        nextTags = null
        nextTagsSource = null
        nextClassifiedKey = null
      }
    }

    type StoredFields = {
      backgrounds?: string
      functions: DirectoryEntry["functions"]
      collections: DirectoryEntry["collections"]
      skills: NonNullable<DirectoryEntry["skills"]>
      snippet?: string
    }

    const storedFields: StoredFields = {
      functions: entry.functions,
      collections: entry.collections,
      skills: entry.skills ?? [],
    }

    if (entry.backgrounds) storedFields.backgrounds = entry.backgrounds

    if (entry.snippet !== undefined && entry.snippet !== null) storedFields.snippet = entry.snippet

    yield* sql.exec(
      `INSERT INTO directory (app_id, updated, shot, title, color, icon, category, category_source, search_tags, tags_source, classified_key, fields, tools, has_widget, has_menubar)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (app_id) DO UPDATE SET updated = excluded.updated, shot = excluded.shot,
         title = excluded.title, color = excluded.color, icon = excluded.icon,
         category = excluded.category, category_source = excluded.category_source,
         search_tags = excluded.search_tags, tags_source = excluded.tags_source,
         classified_key = excluded.classified_key,
         has_widget=excluded.has_widget, has_menubar=excluded.has_menubar,
         fields = excluded.fields, tools = excluded.tools`,
      appId,
      entry.updated,
      entry.shot,
      entry.title ?? null,
      entry.color ?? null,
      entry.icon ?? null,
      nextCategory,
      nextCategorySource,
      nextTags,
      nextTagsSource,
      nextClassifiedKey,
      JSON.stringify(storedFields),
      JSON.stringify(entry.tools),
      entry.widgetFile || entry.functions.some((f) => f.name === "widget") ? 1 : 0,
      entry.menuFile || entry.functions.some((f) => f.name === "menubar") ? 1 : 0,
    )
    yield* reindex(appId)
  })

  const setClassification = Effect.fn("Directory.setClassification")(function* (
    appId: string,
    update: {
      readonly category?: AppCategory | "auto" | null | undefined
      readonly tags?: ReadonlyArray<string> | "auto" | null | undefined
      readonly source: "manual" | "auto"
      readonly classifiedKey?: string | null | undefined
    },
  ) {
    const [existing] = yield* (yield* sql.exec<{
      category: string | null
      category_source: string | null
      search_tags: string | null
      tags_source: string | null
      classified_key: string | null
    }>(
      "SELECT category, category_source, search_tags, tags_source, classified_key FROM directory WHERE app_id = ?",
      appId,
    )).toArray()

    if (existing === undefined) return false

    let nextCategory = existing.category
    let nextCategorySource = existing.category_source
    let nextTags = existing.search_tags
    let nextTagsSource = existing.tags_source
    let nextClassifiedKey = existing.classified_key

    if (update.source === "manual") {
      if (update.category === "auto" || update.category === null) {
        if (existing.category_source === "manual") {
          nextCategory = null
          nextCategorySource = null
          nextClassifiedKey = null
        }
      } else if (update.category !== undefined) {
        nextCategory = update.category
        nextCategorySource = "manual"
      }

      if (update.tags === "auto" || update.tags === null) {
        if (existing.tags_source === "manual") {
          nextTags = null
          nextTagsSource = null
          nextClassifiedKey = null
        }
      } else if (update.tags !== undefined) {
        nextTags = JSON.stringify(normalizeTags(update.tags))
        nextTagsSource = "manual"
      }
    } else {
      if (
        existing.category_source !== "manual" &&
        existing.category_source !== "config" &&
        update.category !== undefined &&
        update.category !== "auto"
      ) {
        nextCategory = update.category
        nextCategorySource = update.category === null ? null : "auto"
      }

      if (
        existing.tags_source !== "manual" &&
        existing.tags_source !== "config" &&
        update.tags !== undefined &&
        update.tags !== "auto"
      ) {
        nextTags = update.tags === null ? null : JSON.stringify(normalizeTags(update.tags))
        nextTagsSource = update.tags === null ? null : "auto"
      }

      if (update.classifiedKey !== undefined) nextClassifiedKey = update.classifiedKey
    }

    yield* sql.exec(
      `UPDATE directory SET category = ?, category_source = ?, search_tags = ?, tags_source = ?, classified_key = ? WHERE app_id = ?`,
      nextCategory,
      nextCategorySource,
      nextTags,
      nextTagsSource,
      nextClassifiedKey,
      appId,
    )
    yield* reindex(appId)

    return true
  })

  return {
    put,
    setClassification,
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

    unopened: Effect.fn("Directory.unopened")(function* (
      person: string,
      ids: ReadonlyArray<string>,
    ) {
      const found = yield* (yield* sql.exec<{ id: string }>(
        `SELECT value AS id FROM json_each(?) WHERE NOT EXISTS
          (SELECT 1 FROM app_opens o WHERE o.person = ? AND o.app_id = value)`,
        JSON.stringify(ids),
        person,
      )).toArray()

      return found.map((row) => row.id)
    }),

    related: Effect.fn("Directory.related")(function* (app: Listed, seen: Seen) {
      const found = yield* (yield* sql.exec<Row>(
        `${LISTED} WHERE ${seen.where} AND a.id <> ? AND d.updated IS NOT NULL
          ORDER BY COALESCE(d.category = ?, 0) DESC,
            (SELECT COUNT(*) FROM json_each(d.search_tags) WHERE value IN (SELECT value FROM json_each(?))) DESC,
            d.shot IS NOT NULL DESC, d.updated DESC, a.name LIMIT 4`,
        ...seen.bindings,
        app.id,
        app.category,
        JSON.stringify(app.tags),
      )).toArray()

      return found.map(listedOf)
    }),

    availableDevices: Effect.fnUntraced(function* (seen: Seen) {
      const found: DeviceTarget[] = []

      for (const t of deviceTargets) {
        const [hit] = yield* (yield* sql.exec<{ ok: number }>(
          `SELECT 1 AS ok FROM apps a JOIN directory d ON a.id=d.app_id WHERE ${seen.where} AND (${deviceSql[t]}) LIMIT 1`,
          ...seen.bindings,
        )).toArray()

        if (hit) found.push(t)
      }

      return found
    }),
    deviceChoices: Effect.fnUntraced(function* (person: string, appId: string) {
      const [row] = yield* (yield* sql.exec<{ widget: number; mac: number; menubar: number }>(
        `SELECT (${deviceSql.widget}) widget, (${deviceSql.mac}) mac, (${deviceSql.menubar}) menubar FROM directory d WHERE d.app_id=?`,
        appId,
      )).toArray()

      if (!row) return []

      const saved = yield* (yield* sql.exec<{ target: string }>(
        "SELECT target FROM device_apps WHERE person=? AND app_id=?",
        person,
        appId,
      )).toArray()

      return deviceTargets
        .filter((t) => row[t])
        .map((target) => ({ target, added: saved.some((s) => s.target === target) }))
    }),
    deviceList: Effect.fnUntraced(function* (person: string, seen: Seen) {
      return yield* (yield* sql.exec<DeviceApp>(
        `SELECT a.name,d.title,p.target FROM device_apps p JOIN apps a ON a.id=p.app_id JOIN directory d ON d.app_id=a.id WHERE p.person=? AND ${seen.where} AND (${deviceTargets.map((t) => `(p.target='${t}' AND (${deviceSql[t]}))`).join(" OR ")}) ORDER BY lower(coalesce(d.title,a.name))`,
        person,
        ...seen.bindings,
      )).toArray()
    }),
    setDevice: Effect.fnUntraced(function* (
      person: string,
      appId: string,
      target: DeviceTarget,
      added: boolean,
    ) {
      yield* sql.exec(
        added
          ? "INSERT OR IGNORE INTO device_apps(person,app_id,target) VALUES(?,?,?)"
          : "DELETE FROM device_apps WHERE person=? AND app_id=? AND target=?",
        person,
        appId,
        target,
      )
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
        `SELECT a.name, d.title, a.id, a.owner, a.created, a.description, d.updated, d.shot, d.color, d.icon,
           d.category, d.category_source, d.search_tags, d.tags_source, d.fields,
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

    /** Non-empty category counts for apps `seen` may view, in canonical category order. */
    categoryCounts: Effect.fnUntraced(function* (seen: Seen, owner?: string) {
      const found = yield* (yield* sql.exec<{ category: string; n: number }>(
        `SELECT d.category, COUNT(*) AS n
         FROM apps a JOIN directory d ON d.app_id = a.id
         WHERE d.category IS NOT NULL AND (? = '' OR a.owner = ?) AND ${seen.where}
         GROUP BY d.category`,
        owner ?? "",
        owner ?? "",
        ...seen.bindings,
      )).toArray()

      const byId = new Map<AppCategory, number>()

      for (const row of found) {
        if (isAppCategory(row.category) && row.n > 0) byId.set(row.category, row.n)
      }

      return APP_CATEGORY_IDS.flatMap((id) => {
        const count = byId.get(id)

        return count === undefined ? [] : [{ id, count }]
      })
    }),

    /** Up to `limit` entered apps that need server-side classification (either category or silent search tags missing/stale). */
    unclassified: Effect.fnUntraced(function* (limit: number) {
      const found = yield* (yield* sql.exec<{
        id: string
        name: string
        title: string | null
        description: string
        updated: string | null
        fields: string
        tools: string
      }>(
        `SELECT a.id, a.name, d.title, a.description, d.updated, d.fields, d.tools
         FROM apps a JOIN directory d ON d.app_id = a.id
         WHERE (
           d.category_source IS NULL OR d.category_source = 'auto'
           OR d.tags_source IS NULL OR d.tags_source = 'auto'
         )
         AND (d.classified_key IS NULL OR d.classified_key != ${classifyKeySql})
         ORDER BY d.updated IS NULL, d.updated DESC, a.created DESC
         LIMIT ?`,
        limit,
      )).toArray()

      return found.map((row) => {
        const decoded = decodeFields(row.fields)
        const tools = Option.getOrElse(decodeStringArray(row.tools), () => [])

        return {
          id: row.id,
          name: row.name,
          title: row.title,
          description: row.description,
          updated: row.updated,
          collections: decoded.collections,
          functions: decoded.functions,
          skills: decoded.skills ?? [],
          tools,
          snippet: decoded.snippet ?? null,
          key: classifyKeyOf(row),
        }
      })
    }),

    /** The `limit` apps `person` uses most (usage), most first: what ⌘K lists before anything is typed. */
    usedBy: Effect.fn("Directory.usedBy")(function* (person: string, limit: number, seen: Seen) {
      // Ranked in SQL from the person's opens alone, four times `limit` kept, and only those checked against what they may see: a
      // person who opened 5,000 apps took 27 ms ranked in JavaScript, 13 ms checked first, 2.6 ms so.
      // An app they opened that's since private to them drops out, so a list can come back short only if most of theirs did.
      const found = yield* (yield* sql.exec<Row>(
        `SELECT a.name, d.title, a.id, a.owner, a.created, a.description, d.updated, d.shot, d.color, d.icon,
           d.category, d.category_source, d.search_tags, d.tags_source, d.fields,
           (SELECT COUNT(*) FROM app_opens o2 WHERE o2.app_id = a.id) AS people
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

    unindexed,
    unentered,
    page,
    picks,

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

    find,
  }
})
