import * as Runtime from "@openbelt/runtime"
import { objectFileId } from "@openbelt/runtime/object-id"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { appNameProblem, Refused, type Viewer } from "@openbelt/model"
import { standingOf } from "../../auth/door.ts"
import type { RemixedFrom } from "../app/remix.ts"
import type { DirectoryEntry } from "./directory.ts"
import type { WorkspaceBase } from "./context.ts"

export type AppDestroyPayload = {
  readonly id: string
  readonly name: string
  readonly trace: string
  readonly remixedFromId?: string | undefined
}

export type AppResumePayload = {
  readonly id: string
  readonly name: string
  readonly trace: string
}

export type AppTrashItem = {
  readonly id: string
  readonly name: string
  readonly title: string | null
  readonly color: string | null
  readonly icon: string | null
  readonly owner: string
  readonly deletedAt: string
  readonly purgeAt: string
  readonly deletedBy: string
}

type DeletedRow = {
  id: string
  name: string
  owner: string
  owner_person: string | null
  created: string
  description: string
  reach: string
  view: string
  title: string | null
  color: string | null
  icon: string | null
  deleted_at: number
  deleted_by: string
  purge_at: number
  file_bytes: number
  data_bytes: number
  embed: number
  remixed_from: string | null
  pins: string
  collections: string
  directory_row: string | null
}

type FullAppRow = {
  name: string
  id: string
  owner: string
  owner_person: string | null
  created: string
  description: string
  reach: string
  view: string
}

type DirectoryRowSnapshot = {
  updated: string | null
  shot: string | null
  fields: string
  tools: string
  color: string | null
  icon: string | null
  title: string | null
  category: string | null
  category_source: string | null
  search_tags: string | null
  tags_source: string | null
  classified_key: string | null
}

const PinListSchema = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ person: Schema.String, pinned: Schema.String })),
)

const CollectionListSchema = Schema.fromJsonString(Schema.Array(Schema.String))

const RemixedFromSchema = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    workspace: Schema.String,
    app: Schema.String,
  }),
)

const DirectorySnapshotSchema = Schema.fromJsonString(
  Schema.Struct({
    updated: Schema.NullOr(Schema.String),
    shot: Schema.NullOr(Schema.String),
    fields: Schema.String,
    tools: Schema.String,
    color: Schema.NullOr(Schema.String),
    icon: Schema.NullOr(Schema.String),
    title: Schema.NullOr(Schema.String),
    category: Schema.NullOr(Schema.String),
    category_source: Schema.NullOr(Schema.String),
    search_tags: Schema.NullOr(Schema.String),
    tags_source: Schema.NullOr(Schema.String),
    classified_key: Schema.NullOr(Schema.String),
  }),
)

const decodePins = Schema.decodeUnknownOption(PinListSchema)

const decodeCollections = Schema.decodeUnknownOption(CollectionListSchema)

const decodeRemixedFrom = Schema.decodeUnknownOption(RemixedFromSchema)

const decodeDirectorySnapshot = Schema.decodeUnknownOption(DirectorySnapshotSchema)

const canManageDeleted = (
  person: { readonly id: string; readonly email: string; readonly role: string },
  row: DeletedRow,
) =>
  person.role === "admin" ||
  row.owner === person.email ||
  (row.owner_person !== null && row.owner_person === person.id)

export const initWorkspaceTrashSchema = Effect.fnUntraced(function* (
  sql: Runtime.DurableObjectStorage["sql"],
) {
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS deleted_apps (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner TEXT NOT NULL,
    owner_person TEXT,
    created TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    reach TEXT NOT NULL DEFAULT '"every"',
    view TEXT NOT NULL DEFAULT 'workspace',
    title TEXT,
    color TEXT,
    icon TEXT,
    deleted_at INTEGER NOT NULL,
    deleted_by TEXT NOT NULL,
    purge_at INTEGER NOT NULL,
    file_bytes INTEGER NOT NULL DEFAULT 0,
    data_bytes INTEGER NOT NULL DEFAULT 0,
    embed INTEGER NOT NULL DEFAULT 0,
    remixed_from TEXT,
    pins TEXT NOT NULL DEFAULT '[]',
    collections TEXT NOT NULL DEFAULT '[]',
    directory_row TEXT
  )`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS deleted_apps_at ON deleted_apps (deleted_at DESC)")
  yield* sql.exec("CREATE INDEX IF NOT EXISTS deleted_apps_name ON deleted_apps (name)")
})

export type WorkspaceTrashDeps = {
  readonly trashMs: number
  readonly scheduleSuspend: (
    payload: AppDestroyPayload,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly cancelSuspend: (id: string) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly scheduleDestroy: (
    payload: AppDestroyPayload,
    at?: number,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly cancelDestroy: (id: string) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly scheduleResume: (
    payload: AppResumePayload,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly list: (
    appId: string,
    entry: DirectoryEntry,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly remixedOf: () => Readonly<Record<string, RemixedFrom>>
  readonly onAppDelete?:
    | ((appName: string, appId: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
}

export const openWorkspaceTrash = (base: WorkspaceBase, deps: WorkspaceTrashDeps) => {
  const { state, sql, kv, appDOs, quota, appDirectory, standable, people } = base

  const findDeleted = Effect.fnUntraced(function* (idOrName: string) {
    const [byId] = yield* (yield* sql.exec<DeletedRow>(
      "SELECT * FROM deleted_apps WHERE id = ?",
      idOrName,
    )).toArray()

    if (byId !== undefined) return byId

    const [byName] = yield* (yield* sql.exec<DeletedRow>(
      "SELECT * FROM deleted_apps WHERE name = ? ORDER BY deleted_at DESC LIMIT 1",
      idOrName,
    )).toArray()

    return byName ?? null
  })

  const pickAvailableName = Effect.fnUntraced(function* (baseName: string) {
    const [exact] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT 1 AS n FROM apps WHERE name = ?",
      baseName,
    )).toArray()

    if (exact === undefined) return baseName

    const stem = baseName.slice(0, 48).replace(/-+$/, "") || "app"

    for (let i = 1; i <= 99; i++) {
      const candidate = i === 1 ? `${stem}-restored` : `${stem}-restored-${i}`

      const [taken] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT 1 AS n FROM apps WHERE name = ?",
        candidate,
      )).toArray()

      if (taken === undefined) return candidate
    }

    return yield* new Refused({
      message: `"${baseName}" is already taken; pass a new name to restore it under`,
    })
  })

  const purgeRow = Effect.fnUntraced(function* (row: DeletedRow, viewer: Viewer, trace: string) {
    yield* state.storage.transaction(
      Effect.gen(function* () {
        yield* sql.exec("DELETE FROM deleted_apps WHERE id = ?", row.id)
        yield* deps.cancelSuspend(row.id)
        yield* deps.scheduleDestroy({ id: row.id, name: row.name, trace })
      }),
    )

    yield* Effect.logInfo(
      `app ${row.name} (${row.id}) permanently deleted from trash by ${viewer.email}`,
    ).pipe(Effect.annotateLogs({ trace }))

    return { id: row.id, name: row.name }
  })

  /**
   * Delete an app, asked by its owner or a workspace admin.
   * By default, moves the app to Trash for 30 days (suspending its AppDO and scheduling permanent purge);
   * with `permanent: true`, schedules immediate AppDO destruction (also works on an already-trashed app).
   */
  const deleteApp = Effect.fn("WorkspaceDO.deleteApp")(function* (
    name: string,
    viewer: Viewer,
    trace: string,
    opts?: { readonly permanent?: boolean },
  ) {
    const permanent = opts?.permanent === true
    const found = yield* standable(name)
    const admitted = yield* people.admit(viewer)
    const person = admitted.kind === "member" ? admitted.person : null

    if (person === null) return yield* new Refused({ message: `there's no app "${name}"` })

    if (found === null) {
      if (permanent) {
        const trashed = yield* findDeleted(name)

        if (trashed !== null) {
          if (!canManageDeleted(person, trashed))
            return yield* new Refused({
              message: `only the owner of "${trashed.name}" (${trashed.owner}) or a workspace admin may delete it`,
            })

          const purged = yield* purgeRow(trashed, viewer, trace)

          return { name: purged.name, id: purged.id, permanent: true, purgeAt: null }
        }
      }

      return yield* new Refused({ message: `there's no app "${name}"` })
    }

    const access = standingOf(person, found.owned)

    if (access !== "manage" && person.role !== "admin") {
      if (access === "none") return yield* new Refused({ message: `there's no app "${name}"` })

      return yield* new Refused({
        message: `only the owner of "${name}" (${found.record.owner}) or a workspace admin may delete it`,
      })
    }

    const id = found.record.id

    const [fullApp] = yield* (yield* sql.exec<FullAppRow>(
      "SELECT name, id, owner, owner_person, created, description, reach, view FROM apps WHERE id = ?",
      id,
    )).toArray()

    if (fullApp === undefined) return yield* new Refused({ message: `there's no app "${name}"` })

    const envs = yield* (yield* sql.exec<{ env: string }>(
      "SELECT env FROM environment_apps WHERE app_id = ?",
      id,
    )).toArray()

    const now = Date.now()
    const purgeAtMs = permanent ? null : now + deps.trashMs

    yield* state.storage.transaction(
      Effect.gen(function* () {
        const { [id]: from, ...stillRemixes } = deps.remixedOf()

        if (from !== undefined) kv.put("remixed", stillRemixes)

        const embed = people.embedding()
        const hadEmbed = embed.includes(name)

        if (!permanent && purgeAtMs !== null) {
          const [dirRow] = yield* (yield* sql.exec<DirectoryRowSnapshot>(
            `SELECT updated, shot, fields, tools, color, icon, title, category, category_source,
                    search_tags, tags_source, classified_key
             FROM directory WHERE app_id = ?`,
            id,
          )).toArray()

          const [fileRow] = yield* (yield* sql.exec<{ bytes: number }>(
            "SELECT bytes FROM file_usage WHERE app_id = ?",
            id,
          )).toArray()

          const [dataRow] = yield* (yield* sql.exec<{ bytes: number }>(
            "SELECT bytes FROM data_usage WHERE app_id = ?",
            id,
          )).toArray()

          const pinRows = yield* (yield* sql.exec<{ person: string; pinned: string }>(
            "SELECT person, pinned FROM app_pins WHERE app_id = ?",
            id,
          )).toArray()

          const collectionRows = yield* (yield* sql.exec<{ collection_id: string }>(
            "SELECT collection_id FROM app_collection_items WHERE app_id = ?",
            id,
          )).toArray()

          yield* sql.exec(
            `INSERT OR REPLACE INTO deleted_apps (
              id, name, owner, owner_person, created, description, reach, view,
              title, color, icon, deleted_at, deleted_by, purge_at,
              file_bytes, data_bytes, embed, remixed_from, pins, collections, directory_row
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            fullApp.id,
            fullApp.name,
            fullApp.owner,
            fullApp.owner_person,
            fullApp.created,
            fullApp.description,
            fullApp.reach,
            fullApp.view,
            dirRow?.title ?? null,
            dirRow?.color ?? null,
            dirRow?.icon ?? null,
            now,
            viewer.email,
            purgeAtMs,
            fileRow?.bytes ?? 0,
            dataRow?.bytes ?? 0,
            hadEmbed ? 1 : 0,
            from === undefined ? null : JSON.stringify(from),
            JSON.stringify(pinRows),
            JSON.stringify(collectionRows.map((c) => c.collection_id)),
            dirRow === undefined ? null : JSON.stringify(dirRow),
          )
        }

        yield* sql.exec("DELETE FROM apps WHERE id = ?", id)
        yield* sql.exec("DELETE FROM file_usage WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM file_holds WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM data_usage WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM environment_apps WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM visits WHERE app = ?", id)
        yield* sql.exec("DELETE FROM app_consents WHERE app = ?", id)
        yield* sql.exec("DELETE FROM owner_schedule_grants WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM app_asks WHERE app = ?", id)
        yield* sql.exec("DELETE FROM app_auto_update WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM app_pins WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM app_collection_items WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM directory WHERE app_id = ?", id)

        if (deps.onAppDelete !== undefined) yield* deps.onAppDelete(name, id)
        state.storage.kv.delete(`email-rate:app:${id}`)
        yield* sql.exec("DELETE FROM mcp_event_subscriptions WHERE app_id = ?", id)

        for (const { env } of envs) {
          const [left] = yield* (yield* sql.exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM environment_apps WHERE env = ?",
            env,
          )).toArray()

          if ((left?.n ?? 0) === 0) {
            yield* sql.exec("DELETE FROM environments WHERE name = ?", env)
            state.storage.kv.delete(`preview-live:${env}`)
          }
        }

        if (hadEmbed) state.storage.kv.put("embed", JSON.stringify(embed.filter((n) => n !== name)))

        const jobPayload: AppDestroyPayload =
          from === undefined ? { id, name, trace } : { id, name, trace, remixedFromId: from.id }

        if (permanent || purgeAtMs === null) {
          yield* deps.cancelSuspend(id)
          yield* deps.scheduleDestroy(jobPayload)
        } else {
          yield* deps.scheduleSuspend(jobPayload)
          yield* deps.scheduleDestroy({ id, name, trace }, purgeAtMs)
        }
      }),
    )

    yield* appDirectory.reindex(id)

    const purgeAt = purgeAtMs === null ? null : new Date(purgeAtMs).toISOString()

    yield* Effect.logInfo(
      permanent
        ? `app ${name} (${id}) permanently deleted by ${viewer.email}`
        : `app ${name} (${id}) moved to trash by ${viewer.email} (purge at ${purgeAt})`,
    ).pipe(Effect.annotateLogs({ trace }))

    return { name, id, permanent, purgeAt }
  })

  /** Restore a soft-deleted app from Trash, cancelling its scheduled 30-day purge. */
  const restoreApp = Effect.fn("WorkspaceDO.restoreApp")(function* (
    idOrName: string,
    viewer: Viewer,
    trace: string,
    asName?: string,
  ) {
    const admitted = yield* people.admit(viewer)
    const person = admitted.kind === "member" ? admitted.person : null

    if (person === null)
      return yield* new Refused({ message: `there's no deleted app "${idOrName}" in Trash` })

    const row = yield* findDeleted(idOrName)

    if (row === null)
      return yield* new Refused({ message: `there's no deleted app "${idOrName}" in Trash` })

    if (!canManageDeleted(person, row))
      return yield* new Refused({
        message: `only the owner of "${row.name}" (${row.owner}) or a workspace admin may restore it`,
      })

    let targetName: string

    if (asName !== undefined) {
      const problem = appNameProblem(asName)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      const [taken] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT 1 AS n FROM apps WHERE name = ?",
        asName,
      )).toArray()

      if (taken !== undefined)
        return yield* new Refused({ message: `an app named "${asName}" already exists` })

      targetName = asName
    } else {
      targetName = yield* pickAvailableName(row.name)
    }

    const [counted] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM apps",
    )).toArray()

    yield* quota.checkAppLimit(counted?.n ?? 0)

    yield* state.storage.transaction(
      Effect.gen(function* () {
        yield* deps.cancelDestroy(row.id)
        yield* deps.cancelSuspend(row.id)

        yield* sql.exec(
          `INSERT INTO apps (name, id, owner, created, description, owner_person, reach, view)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          targetName,
          row.id,
          row.owner,
          row.created,
          row.description,
          row.owner_person,
          row.reach,
          row.view,
        )

        if (row.file_bytes > 0)
          yield* sql.exec(
            "INSERT OR REPLACE INTO file_usage (app_id, bytes) VALUES (?, ?)",
            row.id,
            row.file_bytes,
          )

        if (row.data_bytes > 0)
          yield* sql.exec(
            "INSERT OR REPLACE INTO data_usage (app_id, bytes) VALUES (?, ?)",
            row.id,
            row.data_bytes,
          )

        const dirSnap =
          row.directory_row === null ? Option.none() : decodeDirectorySnapshot(row.directory_row)

        if (Option.isSome(dirSnap)) {
          const d = dirSnap.value

          yield* sql.exec(
            `INSERT OR REPLACE INTO directory (
              app_id, updated, shot, fields, tools, color, icon, title,
              category, category_source, search_tags, tags_source, classified_key
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            row.id,
            d.updated,
            d.shot,
            d.fields,
            d.tools,
            d.color,
            d.icon,
            d.title,
            d.category,
            d.category_source,
            d.search_tags,
            d.tags_source,
            d.classified_key,
          )
        }

        const pins = decodePins(row.pins)

        if (Option.isSome(pins)) {
          for (const pin of pins.value)
            yield* sql.exec(
              "INSERT OR IGNORE INTO app_pins (person, app_id, pinned) VALUES (?, ?, ?)",
              pin.person,
              row.id,
              pin.pinned,
            )
        }

        const collections = decodeCollections(row.collections)

        if (Option.isSome(collections)) {
          for (const collectionId of collections.value) {
            const [exists] = yield* (yield* sql.exec<{ n: number }>(
              "SELECT 1 AS n FROM app_collections WHERE id = ?",
              collectionId,
            )).toArray()

            if (exists !== undefined)
              yield* sql.exec(
                "INSERT OR IGNORE INTO app_collection_items (collection_id, app_id) VALUES (?, ?)",
                collectionId,
                row.id,
              )
          }
        }

        if (row.embed === 1) {
          const embed = people.embedding()

          if (!embed.includes(targetName))
            state.storage.kv.put("embed", JSON.stringify([...embed, targetName]))
        }

        const remixedFrom =
          row.remixed_from === null ? Option.none() : decodeRemixedFrom(row.remixed_from)

        if (Option.isSome(remixedFrom)) {
          kv.put("remixed", { ...deps.remixedOf(), [row.id]: remixedFrom.value })
        }

        yield* sql.exec("DELETE FROM deleted_apps WHERE id = ?", row.id)
        yield* deps.scheduleResume({ id: row.id, name: targetName, trace })
      }),
    )

    yield* appDirectory.reindex(row.id)

    yield* Effect.logInfo(
      `app ${targetName} (${row.id}) restored from trash by ${viewer.email}`,
    ).pipe(Effect.annotateLogs({ trace }))

    return { id: row.id, name: targetName, renamed: targetName !== row.name }
  })

  /** Permanently delete an app currently in Trash right away instead of waiting 30 days. */
  const purgeDeletedApp = Effect.fn("WorkspaceDO.purgeDeletedApp")(function* (
    idOrName: string,
    viewer: Viewer,
    trace: string,
  ) {
    const admitted = yield* people.admit(viewer)
    const person = admitted.kind === "member" ? admitted.person : null

    if (person === null)
      return yield* new Refused({ message: `there's no deleted app "${idOrName}" in Trash` })

    const row = yield* findDeleted(idOrName)

    if (row === null)
      return yield* new Refused({ message: `there's no deleted app "${idOrName}" in Trash` })

    if (!canManageDeleted(person, row))
      return yield* new Refused({
        message: `only the owner of "${row.name}" (${row.owner}) or a workspace admin may permanently delete it`,
      })

    return yield* purgeRow(row, viewer, trace)
  })

  /** Apps in Trash visible to `viewer` (every trashed app for admins, only their own for members). */
  const deletedApps = Effect.fn("WorkspaceDO.deletedApps")(function* (viewer: Viewer | null) {
    const empty: ReadonlyArray<AppTrashItem> = []

    if (viewer === null) return empty

    const admitted = yield* people.admit(viewer)
    const person = admitted.kind === "member" ? admitted.person : null

    if (person === null) return empty

    const rows = yield* (
      person.role === "admin"
        ? yield* sql.exec<DeletedRow>("SELECT * FROM deleted_apps ORDER BY deleted_at DESC")
        : yield* sql.exec<DeletedRow>(
            "SELECT * FROM deleted_apps WHERE owner = ? OR owner_person = ? ORDER BY deleted_at DESC",
            person.email,
            person.id,
          )
    ).toArray()

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      title: row.title,
      color: row.color,
      icon: row.icon,
      owner: row.owner,
      deletedAt: new Date(row.deleted_at).toISOString(),
      purgeAt: new Date(row.purge_at).toISOString(),
      deletedBy: row.deleted_by,
    }))
  })

  /** Pause a soft-deleted app's AppDO and put it to sleep, run asynchronously by `app_suspend`. */
  const suspendApp = Effect.fn("WorkspaceDO.suspendApp")(function* (payload: AppDestroyPayload) {
    const { id, trace, remixedFromId } = payload

    // If the app was already restored (or purged), skip suspending.
    const [trashed] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT 1 AS n FROM deleted_apps WHERE id = ?",
      id,
    )).toArray()

    if (trashed === undefined) return

    if (remixedFromId !== undefined)
      yield* Effect.ignore(appDOs.getByName(remixedFromId).remixesGone([id]))

    yield* appDOs.getByName(id).suspend(trace)
    yield* Runtime.away(Effect.promise(() => Runtime.sleepActor(objectFileId("AppDO", id))))
  })

  /** Wake a restored app's AppDO to re-arm schedules and refresh its directory entry, run by `app_resume`. */
  const resumeApp = Effect.fn("WorkspaceDO.resumeApp")(function* (payload: AppResumePayload) {
    const { id, name, trace } = payload

    const [active] = yield* (yield* sql.exec<{ name: string }>(
      "SELECT name FROM apps WHERE id = ?",
      id,
    )).toArray()

    if (active === undefined) return

    const entry = yield* appDOs.getByName(id).resume(active.name || name, trace)

    yield* deps.list(id, entry)
  })

  /** Permanently tear down an app's AppDO and put it to sleep, run by `app_destroy` (at 30 days or on permanent delete). */
  const destroyApp = Effect.fn("WorkspaceDO.destroyApp")(function* (payload: AppDestroyPayload) {
    const { id, trace, remixedFromId } = payload

    // Guard against stale scheduled purges if the app was restored back to `apps`.
    const [active] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT 1 AS n FROM apps WHERE id = ?",
      id,
    )).toArray()

    if (active !== undefined) return

    yield* sql.exec("DELETE FROM deleted_apps WHERE id = ?", id)

    if (remixedFromId !== undefined)
      yield* Effect.ignore(appDOs.getByName(remixedFromId).remixesGone([id]))

    yield* appDOs.getByName(id).destroy(trace)
    yield* Runtime.away(Effect.promise(() => Runtime.sleepActor(objectFileId("AppDO", id))))
  })

  return {
    deleteApp,
    restoreApp,
    purgeDeletedApp,
    deletedApps,
    suspendApp,
    resumeApp,
    destroyApp,
  }
}
