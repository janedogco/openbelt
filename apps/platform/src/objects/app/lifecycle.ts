import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { purgeHost } from "../../lib/cdn.ts"
import { AssetDO } from "../../lib/asset-owners.ts"
import { externalBlobKey } from "../../lib/files.ts"
import { publicLabel } from "../../lib/public.ts"
import type { DirectoryEntry } from "../workspace/directory.ts"
import type { AppBase, AppLive, AppSchedules } from "./context.ts"
import type { AppRealtime } from "./realtime.ts"

export type AppLifecycleDeps = {
  readonly watched: () => AppLive
  readonly realtime: AppRealtime
  readonly schedules: () => AppSchedules
  readonly directoryEntry: () => Effect.Effect<DirectoryEntry, never, Runtime.HoldingTurn>
}

export const openAppLifecycle = (base: AppBase, deps: AppLifecycleDeps) => {
  const { state, sql, kv, name, workspaceId } = base
  const { purger, publicHost } = base.config

  const purgePublicEdge = () => {
    const origin = kv.get<string>("origin") ?? ""

    if (publicHost !== "" && URL.canParse(origin) && kv.get<boolean>("edge-public") === true)
      return purgeHost(
        purger,
        `${publicLabel(name(), new URL(origin).hostname.split(".")[0] ?? "")}.${publicHost}`,
      )

    return Effect.void
  }

  /**
   * Pause an app moved to Trash for 30 days: stop its open streams and sockets, clear its CDN edge copy,
   * and disarm all pending jobs so no cron schedule or screenshot runs while it waits for restore or purge.
   * Data tables, versions, and files stay intact on disk/R2.
   */
  const suspend = Effect.fn("AppDO.suspend")(function* (trace: string) {
    kv.put("suspended", true)
    base.revokeWaiters(() => true)
    const watched = deps.watched()

    yield* purgePublicEdge()

    for (const open of yield* state.getWebSockets()) {
      deps.realtime.detach(open)
      yield* watched.closed(open)
      yield* open.close(4403, "app deleted")
    }

    yield* sql.exec("DELETE FROM __jobs")

    const ws = workspaceId()
    const self = state.id.toString()

    const line = Effect.logInfo(`app suspended (trashed): ${self}`).pipe(
      Effect.annotateLogs({ trace, app: self }),
    )

    yield* ws === undefined ? line : line.pipe(Effect.annotateLogs("workspace", ws))
  })

  /**
   * Resume an app restored from Trash: clear its suspended flag, update its slug if restored under a new name,
   * re-arm its cron schedules from openbelt.json, and return a fresh directory entry for WorkspaceDO.
   */
  const resume = Effect.fn("AppDO.resume")(function* (appName: string, trace: string) {
    kv.delete("suspended")

    if (appName !== "" && name() !== appName) kv.put("name", appName)

    yield* deps.schedules().sync(trace)

    const ws = workspaceId()
    const self = state.id.toString()

    const line = Effect.logInfo(`app resumed (restored as ${name()}): ${self}`).pipe(
      Effect.annotateLogs({ trace, app: self }),
    )

    yield* ws === undefined ? line : line.pipe(Effect.annotateLogs("workspace", ws))

    return yield* deps.directoryEntry()
  })

  /**
   * Delete everything the app holds, for WorkspaceDO.destroyApp: its files' bytes in the file store, its open pages (they reload,
   * to the 404 its deleted record gives), and every table, job and kv key of its own. The workspace then puts it to sleep; were it
   * woken later, it finds no live version, nothing booked and nothing to send. Running it again finds nothing and does nothing.
   */
  const destroy = Effect.fn("AppDO.destroy")(function* (trace: string) {
    base.revokeWaiters(() => true)
    const watched = deps.watched()

    yield* purgePublicEdge()

    const workspace = workspaceId()
    const self = state.id.toString()

    // A second run (a retry, or two deletes at once) finds the tables already gone: nothing to remove.
    const [hasFiles] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'files'",
    )).toArray()

    const stored =
      (hasFiles?.n ?? 0) === 0
        ? []
        : yield* (yield* sql.exec<{ id: string }>("SELECT id FROM files")).toArray()

    const [hasExternal] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'external_blobs'",
    )).toArray()

    const externalBlobs =
      (hasExternal?.n ?? 0) === 0
        ? []
        : yield* (yield* sql.exec<{ hash: string }>("SELECT hash FROM external_blobs")).toArray()

    const shared = Runtime.fileStore.kind === "s3"

    if (workspace !== undefined && shared)
      yield* (yield* AssetDO).getByName(workspace).release(
        self,
        externalBlobs.map((row) => row.hash),
        true,
      )

    const keysToDelete =
      workspace === undefined
        ? []
        : [
            ...stored.map((one) => `${workspace}/${self}/${one.id}`),
            ...(shared
              ? []
              : externalBlobs.map((one) => externalBlobKey(workspace, self, one.hash))),
          ]

    if (keysToDelete.length > 0)
      yield* Runtime.away(
        Effect.forEach(
          keysToDelete,
          (key) =>
            Effect.tryPromise(() => Runtime.fileStore.remove(key)).pipe(
              Effect.tapError(() => Effect.sync(() => Runtime.recordFileStoreError("remove"))),
              Effect.ignore,
            ),
          { concurrency: 8 },
        ),
      )

    for (const open of yield* state.getWebSockets()) {
      deps.realtime.detach(open)
      yield* watched.closed(open)
      yield* open.close(4403, "app deleted")
    }

    const tables = yield* (yield* sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('__kv', '__jobs')",
    )).toArray()

    for (const table of tables)
      yield* sql.exec(`DROP TABLE IF EXISTS "${table.name.replaceAll('"', '""')}"`)

    yield* sql.exec("DELETE FROM __jobs")

    const ws = workspaceId()

    for (const key of Array.from(kv.list(), ([k]) => k)) kv.delete(key)

    const line = Effect.logInfo(
      `app deleted: ${stored.length} files and ${tables.length} tables of ${self}`,
    ).pipe(Effect.annotateLogs({ trace, app: self }))

    yield* ws === undefined ? line : line.pipe(Effect.annotateLogs("workspace", ws))

    return { files: stored.length, tables: tables.length }
  })

  return { suspend, resume, destroy }
}
