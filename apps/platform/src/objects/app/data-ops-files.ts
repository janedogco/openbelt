import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { envDataset } from "@openbelt/model"
import { sizeOf } from "../../lib/files.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import { workspaceStub } from "./shared.ts"
import { settingsOf } from "./versions.ts"

type DataFileOpsDeps = {
  readonly access: () => AppDataAccess
  readonly bookSweep: () => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly scheduleSweep: (graceMs: number) => Effect.Effect<void, never, Runtime.HoldingTurn>
}

export const openDataFileOps = (base: AppBase, deps: DataFileOpsDeps) => {
  const { state, sql, workspaceId, workspaceOf, log } = base

  /**
   * Files no document of their app names, OPENBELT_FILES_ORPHAN_HOURS after they were uploaded: a tab closed between
   * files.put and the document's write, or a document deleted without its file. Each environment's documents are read once
   * for the file ids in them (one pass, however many files), and every unnamed file older than the grace period is deleted
   * with its bytes, and its room given back to the workspace. Then it books itself again while the app has files.
   */
  const sweepFiles: () => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fn(
    "AppDO.sweepFiles",
  )(function* () {
    const workspace = workspaceId()

    if (workspace === undefined) return

    const graceMs = Runtime.fileLimits.orphanMs
    const cutoff = new Date(Date.now() - graceMs).toISOString()

    const due = yield* (yield* sql.exec<{
      id: string
      env: string
      size: number
      name: string | null
    }>(
      "SELECT id, env, size, name FROM files WHERE created <= ? ORDER BY created LIMIT 5000",
      cutoff,
    )).toArray()

    const named = new Map<string, Set<string>>()
    const FILE_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

    for (const env of new Set(due.map((file) => file.env))) {
      const table = `docs_${env === "" ? "live" : envDataset(env)}`
      const ids = new Set<string>()

      const [exists] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?",
        table,
      )).toArray()

      if ((exists?.n ?? 0) > 0) {
        // A document names a file in its data (a field holding it, its id or its url) or as its own id (set(file.id, ...)).
        const docs = yield* (yield* sql.exec<{ id: string; data: string }>(
          `SELECT id, data FROM ${table} WHERE gone = 0`,
        )).toArray()

        for (const doc of docs)
          for (const id of [...(doc.id.match(FILE_ID) ?? []), ...(doc.data.match(FILE_ID) ?? [])])
            ids.add(id)
      }

      named.set(env, ids)
    }

    const unnamed = due.filter((file) => !(named.get(file.env)?.has(file.id) ?? false))
    const self = state.id.toString()

    for (const file of unnamed) {
      yield* sql.exec("DELETE FROM files WHERE id = ?", file.id)
      yield* Effect.tryPromise(() =>
        Runtime.fileStore.remove(`${workspace}/${self}/${file.id}`),
      ).pipe(
        Effect.tapError(() => Effect.sync(() => Runtime.recordFileStoreError("remove"))),
        Effect.ignore,
      )
      yield* log(
        "info",
        "-",
        `file deleted as unused: ${file.id}${file.name === null ? "" : ` "${file.name}"`} (${sizeOf(file.size)})${file.env === "" ? "" : ` in ${file.env}`}: no document of this app names it, ${graceMs >= 3_600_000 ? `${Math.round(graceMs / 3_600_000)} h` : `${Math.round(graceMs / 1000)} s`} or more after its upload`,
      )
    }

    if (unnamed.length > 0)
      yield* workspaceStub(workspace).filesRelease(
        self,
        unnamed.reduce((n, file) => n + file.size, 0),
      )

    Runtime.recordFilesSwept(unnamed.length)

    const [left] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM files",
    )).toArray()

    if ((left?.n ?? 0) > 0) yield* deps.scheduleSweep(graceMs)
  })

  const fileMeta = Effect.fn("AppDO.fileMeta")(function* (id: string, env = "") {
    const { workspace } = workspaceOf()

    if (workspace === undefined) return null

    const [foundFile] = yield* (yield* sql.exec<{
      id: string
      name: string | null
      type: string
      size: number
    }>("SELECT id, name, type, size FROM files WHERE id = ? AND env = ?", id, env)).toArray()

    if (foundFile === undefined) return null

    return {
      id: foundFile.id,
      name: foundFile.name,
      type: foundFile.type,
      size: foundFile.size,
      key: `${workspace}/${state.id.toString()}/${foundFile.id}`,
    }
  })

  const fileAdded = Effect.fn("AppDO.fileAdded")(function* (
    added: {
      readonly id: string
      readonly env: string
      readonly name: string | null
      readonly type: string
      readonly size: number
      readonly sha256: string
      readonly author: string
    },
    trace: string,
    took: string,
  ) {
    yield* sql.exec(
      "INSERT INTO files (id, env, name, type, size, sha256, author, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      added.id,
      added.env,
      added.name,
      added.type,
      added.size,
      added.sha256,
      added.author,
      new Date().toISOString(),
    )

    yield* deps.bookSweep()

    yield* log(
      "info",
      trace,
      `file stored: ${added.id}${added.name === null ? "" : ` "${added.name}"`} (${added.type}, ${sizeOf(added.size)}) by ${added.author}${added.env === "" ? "" : ` in ${added.env}`}, ${took}`,
    )
  })

  /** Which environment a stored file belongs to ("" for live), or null when the app has no such file. */
  const fileEnv = Effect.fn("AppDO.fileEnv")(function* (id: string) {
    const [row] = yield* (yield* sql.exec<{ env: string }>(
      "SELECT env FROM files WHERE id = ?",
      id,
    )).toArray()

    return row?.env ?? null
  })

  /** Whether the live openbelt.json lets the public host serve the app's files ("public": { "files": true }). */
  const filesPublic = Effect.fn("AppDO.filesPublic")(function* () {
    const { versions } = deps.access()

    return (
      versions.liveName() !== undefined &&
      settingsOf(yield* versions.config()).public?.files === true
    )
  })

  /**
   * Take one of an upload link's files before its bytes are stored: true while it has stored fewer than its count, counting
   * the uploads under way. Links older than an hour are cleared first: a link works 10 minutes.
   */
  const uploadLinkUse = Effect.fn("AppDO.uploadLinkUse")(function* (id: string, count: number) {
    yield* sql.exec("DELETE FROM upload_links WHERE created < ?", Date.now() - 60 * 60 * 1000)

    const [row] = yield* (yield* sql.exec<{ used: number }>(
      "SELECT used FROM upload_links WHERE id = ?",
      id,
    )).toArray()

    if ((row?.used ?? 0) >= count) return false

    yield* sql.exec(
      "INSERT INTO upload_links (id, used, created) VALUES (?, 1, ?) ON CONFLICT (id) DO UPDATE SET used = used + 1",
      id,
      Date.now(),
    )

    return true
  })

  /** An upload link's file given back when its upload didn't finish, so the link can store another. */
  const uploadLinkGiveBack = Effect.fn("AppDO.uploadLinkGiveBack")(function* (id: string) {
    yield* sql.exec("UPDATE upload_links SET used = used - 1 WHERE id = ? AND used > 0", id)
  })

  /** The file's record gone, and its size (to give back to the workspace), or null if there was none. */
  const fileRemoved = Effect.fn("AppDO.fileRemoved")(function* (
    id: string,
    by: string,
    trace: string,
    env?: string,
  ) {
    const [row] = yield* (
      env === undefined
        ? yield* sql.exec<{
            size: number
            name: string | null
            author: string
          }>("SELECT size, name, author FROM files WHERE id = ?", id)
        : yield* sql.exec<{
            size: number
            name: string | null
            author: string
          }>("SELECT size, name, author FROM files WHERE id = ? AND env = ?", id, env)
    ).toArray()

    if (row === undefined) {
      yield* log(
        "warn",
        trace,
        `file delete by ${by}: there's no file ${id} (deleted before, or never stored)`,
      )

      return { kind: "missing" as const }
    }

    const what = `${id}${row.name === null ? "" : ` "${row.name}"`} (${sizeOf(row.size)})`

    // Only whoever uploaded a file deletes it: a page's delete button for someone else's file is refused, whatever it shows.
    if (row.author !== by) {
      yield* log(
        "warn",
        trace,
        `file delete refused: ${what} was uploaded by ${row.author}, not ${by}`,
      )

      return { kind: "theirs" as const, author: row.author }
    }

    if (env === undefined) yield* sql.exec("DELETE FROM files WHERE id = ?", id)
    else yield* sql.exec("DELETE FROM files WHERE id = ? AND env = ?", id, env)

    yield* log("info", trace, `file deleted: ${what} by ${by}`)

    return { kind: "deleted" as const, size: row.size }
  })

  const filesList = Effect.fn("AppDO.filesList")(function* (env: string | undefined) {
    return yield* (yield* sql.exec<{
      id: string
      env: string
      name: string | null
      type: string
      size: number
      sha256: string
      author: string
      created: string
    }>(
      env === undefined
        ? "SELECT * FROM files ORDER BY created DESC"
        : "SELECT * FROM files WHERE env = ? ORDER BY created DESC",
      ...(env === undefined ? [] : [env]),
    )).toArray()
  })

  return {
    sweepFiles,
    fileMeta,
    fileAdded,
    fileEnv,
    filesPublic,
    uploadLinkUse,
    uploadLinkGiveBack,
    fileRemoved,
    filesList,
  }
}
