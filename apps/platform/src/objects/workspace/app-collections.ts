import { type AgentApps, AppName, GroupIcon, Refused } from "@openbelt/model"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { WorkspaceBase } from "./context.ts"

const Color = Schema.Literals(["blue", "purple", "pink", "red", "orange", "green", "teal", "gray"])

const apps = Schema.Array(AppName)

const ids = Schema.Array(Schema.String)

export const CollectionChange = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("save"),
    id: Schema.NullOr(Schema.String),
    name: Schema.String,
    icon: GroupIcon,
    color: Color,
    add: apps,
    remove: apps,
  }),
  Schema.Struct({ type: Schema.Literal("assign"), apps, add: ids, remove: ids }),
  Schema.Struct({ type: Schema.Literal("pin"), id: Schema.String, pinned: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("order"), ids }),
  Schema.Struct({ type: Schema.Literal("delete"), id: Schema.String }),
])

type Row = {
  id: string
  name: string
  icon: GroupIcon
  color: typeof Color.Type
  position: number | null
}

export type AppCollection = Omit<Row, "position"> & {
  pinned: boolean
  apps: string[]
  shots: { name: string; version: string }[]
}

export type AppCollections = {
  readonly list: readonly AppCollection[]
  readonly total: number
}

const stale = () =>
  new Refused({ message: "Your apps or collections changed. Reload and try again." })

export const openAppCollections = Effect.fnUntraced(function* ({
  state,
  sql,
  seenFor,
}: WorkspaceBase) {
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_collections (
    id TEXT PRIMARY KEY, person TEXT NOT NULL, name TEXT NOT NULL, folded TEXT NOT NULL,
    icon TEXT NOT NULL, color TEXT NOT NULL, position INTEGER, UNIQUE(person, folded))`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_collection_items (
    collection_id TEXT NOT NULL, app_id TEXT NOT NULL, PRIMARY KEY(collection_id, app_id))`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS collection_app ON app_collection_items(app_id)")

  const owned = Effect.fnUntraced(function* (person: string) {
    return yield* (yield* sql.exec<Row>(
      "SELECT id, name, icon, color, position FROM app_collections WHERE person = ? ORDER BY position NULLS LAST, folded",
      person,
    )).toArray()
  })

  const appCollections = Effect.fn("WorkspaceDO.appCollections")(function* (
    person: string,
    scope: "all" | { shelf: number } | { id: string } = "all",
    allowed: AgentApps = "every",
  ) {
    const rows = yield* owned(person)
    const counts = { total: rows.length }

    const shown =
      scope === "all"
        ? rows
        : "shelf" in scope
          ? rows.slice(0, scope.shelf)
          : rows.filter((row) => row.id === scope.id)

    const collections = new Map<string, AppCollection>()

    for (const { position, ...row } of shown) {
      collections.set(row.id, { ...row, pinned: position !== null, apps: [], shots: [] })
    }

    if (collections.size === 0) return { ...counts, list: [] }
    const seen = yield* seenFor(person, allowed)

    const items = yield* (yield* sql.exec<{
      collection_id: string
      name: string
      shot: string | null
    }>(
      `SELECT i.collection_id, a.name, d.shot FROM app_collection_items i JOIN apps a ON a.id=i.app_id
       LEFT JOIN directory d ON d.app_id=a.id WHERE i.collection_id IN (SELECT value FROM json_each(?)) AND ${seen.where} ORDER BY a.name`,
      JSON.stringify([...collections.keys()]),
      ...seen.bindings,
    )).toArray()

    for (const item of items) {
      const collection = collections.get(item.collection_id)

      if (!collection) continue
      collection.apps.push(item.name)

      if (item.shot && collection.shots.length < 3)
        collection.shots.push({ name: item.name, version: item.shot })
    }

    return { ...counts, list: [...collections.values()] }
  })

  const changeCollection = Effect.fn("WorkspaceDO.changeCollection")(function* (
    person: string,
    change: typeof CollectionChange.Type,
    allowed: AgentApps = "every",
    expectedAppId?: string,
  ) {
    const seen = yield* seenFor(person, allowed)

    return yield* state.storage.transaction(
      Effect.gen(function* () {
        const rows = yield* owned(person)
        const mine = new Set(rows.map((row) => row.id))

        if (change.type === "order") {
          const pins = rows.filter((row) => row.position !== null)
          const wanted = new Set(change.ids)

          if (
            wanted.size !== change.ids.length ||
            pins.length !== wanted.size ||
            pins.some((row) => !wanted.has(row.id))
          )
            return yield* stale()
          yield* sql.exec(
            `UPDATE app_collections SET position = (SELECT key FROM json_each(?) WHERE value = app_collections.id)
          WHERE person = ? AND position IS NOT NULL`,
            JSON.stringify(change.ids),
            person,
          )

          return null
        }

        if (change.type !== "assign" && change.id !== null && !mine.has(change.id))
          return yield* stale()

        if (change.type === "delete") {
          yield* sql.exec("DELETE FROM app_collection_items WHERE collection_id = ?", change.id)
          yield* sql.exec("DELETE FROM app_collections WHERE id = ?", change.id)

          return null
        }

        if (change.type === "pin") {
          yield* sql.exec(
            `UPDATE app_collections SET position = CASE WHEN ? THEN
          COALESCE(position,(SELECT COALESCE(MAX(position),-1)+1 FROM app_collections WHERE person=?)) END WHERE id=?`,
            Number(change.pinned),
            person,
            change.id,
          )

          return change.id
        }

        const names = new Set(
          change.type === "assign" ? change.apps : [...change.add, ...change.remove],
        )

        const visible = yield* (yield* sql.exec<{ name: string; id: string }>(
          `SELECT a.name, a.id FROM apps a WHERE a.name IN (SELECT value FROM json_each(?)) AND ${seen.where}`,
          JSON.stringify([...names]),
          ...seen.bindings,
        )).toArray()

        if (
          visible.length !== names.size ||
          (expectedAppId !== undefined &&
            (visible.length !== 1 || visible[0]?.id !== expectedAppId))
        )
          return yield* stale()
        const byName = new Map(visible.map((row) => [row.name, row.id]))

        const update = Effect.fnUntraced(function* (
          targets: readonly string[],
          members: readonly string[],
          add: boolean,
        ) {
          if (!targets.length || !members.length) return
          yield* sql.exec(
            add
              ? `INSERT OR IGNORE INTO app_collection_items(collection_id,app_id)
           SELECT c.value, a.value FROM json_each(?) c CROSS JOIN json_each(?) a`
              : `DELETE FROM app_collection_items WHERE collection_id IN (SELECT value FROM json_each(?))
             AND app_id IN (SELECT value FROM json_each(?))`,
            JSON.stringify([...new Set(targets)]),
            JSON.stringify([...new Set(members)].map((name) => byName.get(name))),
          )
        })

        if (change.type === "assign") {
          if ([...change.add, ...change.remove].some((id) => !mine.has(id))) return yield* stale()
          yield* update(change.add, change.apps, true)
          yield* update(change.remove, change.apps, false)

          return null
        }

        const name = change.name.trim()

        if (!name || name.length > 80)
          return yield* new Refused({
            message: "Use a collection name between 1 and 80 characters.",
          })
        const folded = name.normalize().toLowerCase()

        if (
          rows.some((row) => row.id !== change.id && row.name.normalize().toLowerCase() === folded)
        )
          return yield* new Refused({ message: "You already have a collection with this name." })
        const id = change.id ?? crypto.randomUUID()
        yield* sql.exec(
          `INSERT INTO app_collections(id,person,name,folded,icon,color) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, folded=excluded.folded, icon=excluded.icon, color=excluded.color`,
          id,
          person,
          name,
          folded,
          change.icon,
          change.color,
        )
        yield* update([id], change.add, true)
        yield* update([id], change.remove, false)

        return id
      }),
    )
  })

  /** The id of a person's collection by name (any case), or null when they have none called that. */
  const collectionNamed = Effect.fnUntraced(function* (person: string, name: string) {
    const folded = name.trim().normalize().toLowerCase()

    return (
      (yield* owned(person)).find((row) => row.name.normalize().toLowerCase() === folded)?.id ??
      null
    )
  })

  /** The id of a person's collection by name, made with `add` in it if they have none called that. */
  const ensureCollection = Effect.fnUntraced(function* (
    person: string,
    name: string,
    add: ReadonlyArray<typeof AppName.Type> = [],
  ) {
    const existing = yield* collectionNamed(person, name)

    if (existing !== null) return existing

    const id = yield* changeCollection(person, {
      type: "save",
      id: null,
      name,
      icon: "bot",
      color: "blue",
      add,
      remove: [],
    })

    if (!id) return yield* new Refused({ message: "Choose a collection." })

    return id
  })

  return { appCollections, changeCollection, collectionNamed, ensureCollection }
})

export type WorkspaceCollections = Effect.Success<ReturnType<typeof openAppCollections>>
