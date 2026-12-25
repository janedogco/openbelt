import type { WorkspacePeoplePort } from "../../../contracts/quota.ts"
import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"

export const initWorkspaceStudioSchema = Effect.fn("WorkspaceDO.initStudioSchema")(function* (
  sql: Runtime.DurableObjectStorage["sql"],
) {
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS studio_sessions (
    person_id TEXT NOT NULL, app TEXT NOT NULL, preview TEXT NOT NULL, updated_at INTEGER NOT NULL,
    archived_at INTEGER,
    PRIMARY KEY (person_id, app))`)

  const [studioArchivedCol] = yield* (yield* sql.exec<{ n: number }>(
    "SELECT COUNT(*) AS n FROM pragma_table_info('studio_sessions') WHERE name = 'archived_at'",
  )).toArray()

  if (studioArchivedCol?.n === 0)
    yield* sql.exec("ALTER TABLE studio_sessions ADD COLUMN archived_at INTEGER")
})

export const openWorkspaceStudio = (
  sql: Runtime.DurableObjectStorage["sql"],
  people: WorkspacePeoplePort,
) => {
  const studioTouch = Effect.fn("WorkspaceDO.studioTouch")(function* (
    personId: string,
    appName: string,
    preview: string,
  ) {
    yield* sql.exec(
      `INSERT INTO studio_sessions (person_id, app, preview, updated_at, archived_at) VALUES (?, ?, ?, ?, NULL)
       ON CONFLICT (person_id, app) DO UPDATE SET preview = excluded.preview, updated_at = excluded.updated_at, archived_at = NULL`,
      personId,
      appName,
      preview,
      Date.now(),
    )
  })

  /** Atomically pick the first unused slug from `candidates` (checking both apps and studio_sessions) and reserve it. */
  const studioClaimSlug = Effect.fn("WorkspaceDO.studioClaimSlug")(function* (
    personId: string,
    candidates: ReadonlyArray<{ readonly app: string; readonly preview: string }>,
  ) {
    for (const candidate of candidates) {
      const [takenApp] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT 1 AS n FROM apps WHERE name = ? LIMIT 1",
        candidate.app,
      )).toArray()

      if (takenApp !== undefined) continue

      const [takenSession] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT 1 AS n FROM studio_sessions WHERE app = ? LIMIT 1",
        candidate.app,
      )).toArray()

      if (takenSession !== undefined) continue

      yield* sql.exec(
        "INSERT INTO studio_sessions (person_id, app, preview, updated_at, archived_at) VALUES (?, ?, ?, ?, NULL)",
        personId,
        candidate.app,
        candidate.preview,
        Date.now(),
      )

      return candidate
    }

    return null
  })

  const studioHasSession = Effect.fn("WorkspaceDO.studioHasSession")(function* (
    personId: string,
    appName: string,
  ) {
    const [row] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT 1 AS n FROM studio_sessions WHERE person_id = ? AND app = ? LIMIT 1",
      personId,
      appName,
    )).toArray()

    return row !== undefined
  })

  const studioClearArchived = Effect.fn("WorkspaceDO.studioClearArchived")(function* (
    appName: string,
  ) {
    yield* sql.exec(
      "DELETE FROM studio_sessions WHERE app = ? AND archived_at IS NOT NULL",
      appName,
    )
  })

  const studioArchive = Effect.fn("WorkspaceDO.studioArchive")(function* (
    personId: string,
    appName: string,
    preview: string,
  ) {
    const now = Date.now()

    yield* sql.exec(
      `INSERT INTO studio_sessions (person_id, app, preview, updated_at, archived_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (person_id, app) DO UPDATE SET preview = excluded.preview, updated_at = excluded.updated_at, archived_at = excluded.archived_at`,
      personId,
      appName,
      preview,
      now,
      now,
    )
  })

  const studioRestore = Effect.fn("WorkspaceDO.studioRestore")(function* (
    personId: string,
    appName: string,
  ) {
    yield* sql.exec(
      "UPDATE studio_sessions SET archived_at = NULL, updated_at = ? WHERE person_id = ? AND app = ?",
      Date.now(),
      personId,
      appName,
    )
  })

  const studioClear = Effect.fn("WorkspaceDO.studioClear")(function* (
    personId: string,
    appName: string,
  ) {
    yield* sql.exec(
      "DELETE FROM studio_sessions WHERE person_id = ? AND app = ?",
      personId,
      appName,
    )
  })

  const studioIsArchived = Effect.fn("WorkspaceDO.studioIsArchived")(function* (
    personId: string,
    appName: string,
  ) {
    const [row] = yield* (yield* sql.exec<{ archived_at: number | null }>(
      "SELECT archived_at FROM studio_sessions WHERE person_id = ? AND app = ? LIMIT 1",
      personId,
      appName,
    )).toArray()

    return row !== undefined && row.archived_at !== null
  })

  const studioSessions = Effect.fn("WorkspaceDO.studioSessions")(function* (personId: string) {
    const rows = yield* (yield* sql.exec<{
      app: string
      preview: string
      updated_at: number
    }>(
      "SELECT app, preview, updated_at FROM studio_sessions WHERE person_id = ? AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 12",
      personId,
    )).toArray()

    return rows.map((r) => ({
      app: r.app,
      preview: r.preview,
      updatedAt: r.updated_at,
    }))
  })

  const studioArchivedFor = Effect.fn("WorkspaceDO.studioArchivedFor")(function* (
    viewerEmail: string,
  ) {
    const person = yield* people.find(viewerEmail).pipe(Effect.orElseSucceed(() => null))

    if (person === null || person.status === "removed") return []

    const rows = yield* (yield* sql.exec<{
      app: string
      preview: string
      updated_at: number
      archived_at: number
      title: string | null
      color: string | null
    }>(
      `SELECT s.app, s.preview, s.updated_at, s.archived_at, d.title, d.color
       FROM studio_sessions s
       LEFT JOIN apps a ON a.name = s.app
       LEFT JOIN directory d ON d.app_id = a.id
       WHERE s.person_id = ? AND s.archived_at IS NOT NULL
       ORDER BY s.archived_at DESC LIMIT 100`,
      person.id,
    )).toArray()

    return rows.map((r) => ({
      app: r.app,
      title: r.title,
      color: r.color,
      preview: r.preview,
      updatedAt: r.updated_at,
      archivedAt: r.archived_at,
    }))
  })

  const onAppDelete = Effect.fnUntraced(function* (appName: string) {
    yield* sql.exec("DELETE FROM studio_sessions WHERE app = ?", appName)
  })

  const onAppUpdated = Effect.fnUntraced(function* (appName: string) {
    yield* sql.exec(
      "DELETE FROM studio_sessions WHERE app = ? AND archived_at IS NOT NULL",
      appName,
    )
  })

  const pinnedEnvironments = Effect.fnUntraced(function* () {
    const rows = yield* (yield* sql.exec<{ preview: string }>(
      "SELECT DISTINCT preview FROM studio_sessions",
    )).toArray()

    return rows.map((r) => r.preview)
  })

  const hiddenAppNames = Effect.fnUntraced(function* () {
    const rows = yield* (yield* sql.exec<{ app: string }>(
      `SELECT DISTINCT s.app FROM studio_sessions s
       JOIN apps a ON a.name = s.app
       WHERE s.archived_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM directory d2 WHERE d2.app_id = a.id AND d2.updated IS NOT NULL)`,
    )).toArray()

    return rows.map((r) => r.app)
  })

  return {
    studioTouch,
    studioClaimSlug,
    studioHasSession,
    studioClearArchived,
    studioArchive,
    studioRestore,
    studioClear,
    studioIsArchived,
    studioSessions,
    studioArchivedFor,
    onAppDelete,
    onAppUpdated,
    pinnedEnvironments,
    hiddenAppNames,
  }
}
