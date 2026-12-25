import * as Runtime from "@openbelt/runtime"
import { blobLimits } from "@openbelt/runtime/data-limits"
import * as Effect from "effect/Effect"
import { externalBlobKey } from "./files.ts"

// The original app key stays a valid physical location. New writes get unique generations so a
// delayed or retried DELETE can never remove a later upload of the same bytes.
let removePhysical: ((key: string) => Promise<void>) | undefined

export const registerAssetRemoval = (remove: (key: string) => Promise<void>) => {
  removePhysical = remove
}

export class AssetDO extends Runtime.DurableObject(
  "AssetDO",
  Effect.gen(function* () {
    const state = yield* Runtime.DurableObjectState
    const workspace = state.id.toString()
    const { storage } = state
    const { sql } = storage

    return Effect.gen(function* () {
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS asset_owners (
        app TEXT NOT NULL, hash TEXT NOT NULL, path TEXT, PRIMARY KEY(app, hash))`)
      yield* sql.exec("CREATE INDEX IF NOT EXISTS asset_hash ON asset_owners(hash, path)")
      yield* sql.exec("CREATE INDEX IF NOT EXISTS asset_path ON asset_owners(path)")
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS asset_cleanup (
        path TEXT PRIMARY KEY, due INTEGER NOT NULL, pending INTEGER NOT NULL)`)
      yield* sql.exec("CREATE INDEX IF NOT EXISTS asset_due ON asset_cleanup(due)")

      const collect = Effect.fn("AssetDO.collect")(function* () {
        const remove = removePhysical

        if (!remove) throw new Error("asset store unavailable")

        const rows = yield* (yield* sql.exec<{ path: string }>(
          "SELECT path FROM asset_cleanup WHERE due <= ? ORDER BY due LIMIT 128",
          Date.now(),
        )).toArray()

        if (rows.length > 0) {
          const paths = rows.map((row) => row.path)
          const json = JSON.stringify(paths)
          yield* sql.exec(
            "UPDATE asset_cleanup SET pending=0 WHERE path IN (SELECT value FROM json_each(?))",
            json,
          )
          yield* Runtime.away(
            Effect.forEach(paths, (path) => Effect.promise(() => remove(path)), {
              concurrency: 8,
              discard: true,
            }),
          )
          yield* sql.exec(
            "DELETE FROM asset_cleanup WHERE path IN (SELECT value FROM json_each(?))",
            json,
          )
        }

        yield* arm()
      })

      const job: Runtime.Callback<null> = yield* Runtime.makeCallback("collectAssets", collect)

      const arm = Effect.fnUntraced(function* () {
        const [row] = yield* (yield* sql.exec<{ due: number }>(
          "SELECT due FROM asset_cleanup ORDER BY due LIMIT 1",
        )).toArray()

        if (row) yield* job.schedule("next", { at: row.due, payload: null })
      })

      const owner = Effect.fnUntraced(function* (app: string, hash: string) {
        const [row] = yield* (yield* sql.exec<{ path: string | null }>(
          "SELECT path FROM asset_owners WHERE app=? AND hash=?",
          app,
          hash,
        )).toArray()

        return row
      })

      const locate = Effect.fn("AssetDO.locate")(function* (app: string, hash: string) {
        const row = yield* owner(app, hash)

        return row === undefined ? externalBlobKey(workspace, app, hash) : row.path
      })

      // Only an authorized remix can supply a source manifest. Adopt old keys in place and
      // pin the complete set in one transaction before exposing the destination.
      const share = (source: string, target: string, hashes: ReadonlyArray<string>) =>
        storage.transaction(
          Effect.gen(function* () {
            const json = JSON.stringify(hashes)

            const [gone] = yield* (yield* sql.exec<{ n: number }>(
              "SELECT 1 AS n FROM asset_owners WHERE app=? AND path IS NULL AND hash IN (SELECT value FROM json_each(?)) LIMIT 1",
              source,
              json,
            )).toArray()

            if (gone) return false
            yield* sql.exec(
              `INSERT OR IGNORE INTO asset_owners(app,hash,path)
          SELECT ?,value,? || value FROM json_each(?)`,
              source,
              externalBlobKey(workspace, source, ""),
              json,
            )
            yield* sql.exec(
              `INSERT INTO asset_owners(app,hash,path)
          SELECT ?,hash,path FROM asset_owners WHERE app=? AND hash IN (SELECT value FROM json_each(?))`,
              target,
              source,
              json,
            )

            return true
          }),
        )

      const attach = Effect.fnUntraced(function* (app: string, hash: string, path: string) {
        yield* sql.exec(
          `INSERT INTO asset_owners(app,hash,path) VALUES(?,?,?)
          ON CONFLICT(app,hash) DO UPDATE SET path=excluded.path WHERE asset_owners.path IS NULL`,
          app,
          hash,
          path,
        )
      })

      const candidate = Effect.fnUntraced(function* (app: string, hash: string) {
        const own = yield* owner(app, hash)

        if (own?.path) return { path: own.path, legacy: false }

        const [shared] = yield* (yield* sql.exec<{ path: string }>(
          "SELECT path FROM asset_owners WHERE hash=? AND path IS NOT NULL LIMIT 1",
          hash,
        )).toArray()

        return { path: shared?.path ?? null, legacy: own === undefined }
      })

      // Recheck ownership after S3 HEAD. A released generation must never be reattached.
      const reuse = (app: string, hash: string, path: string) =>
        storage.transaction(
          Effect.gen(function* () {
            const current = yield* candidate(app, hash)

            if (
              current.path !== path &&
              !(current.legacy && path === externalBlobKey(workspace, app, hash))
            )
              return false
            yield* attach(app, hash, path)

            return true
          }),
        )

      // Reserve cleanup before writing. A crash or failed PUT leaves only a timed reservation.
      const begin = (hash: string) =>
        storage.transaction(
          Effect.gen(function* () {
            const path = `assets/${workspace}/${crypto.randomUUID()}/${hash}`
            yield* sql.exec("INSERT INTO asset_cleanup VALUES(?,?,1)", path, Date.now() + 3600000)
            yield* arm()

            return path
          }),
        )

      const finish = (app: string, hash: string, path: string, broken: string | null) =>
        storage.transaction(
          Effect.gen(function* () {
            const [reserved] = yield* (yield* sql.exec<{ n: number }>(
              "SELECT 1 AS n FROM asset_cleanup WHERE path=? AND pending=1",
              path,
            )).toArray()

            if (!reserved) return false

            // A repair publishes one verified replacement for every owner of the lost object.
            if (broken) {
              yield* sql.exec(
                "UPDATE asset_owners SET path=? WHERE hash=? AND path=?",
                path,
                hash,
                broken,
              )
              yield* sql.exec(
                "INSERT OR IGNORE INTO asset_cleanup VALUES(?,?,0)",
                broken,
                Date.now() + blobLimits.gcMs,
              )
            }

            const existing = yield* candidate(app, hash)
            yield* attach(app, hash, existing.path ?? path)

            const [used] = yield* (yield* sql.exec<{ n: number }>(
              "SELECT 1 AS n FROM asset_owners WHERE path=? LIMIT 1",
              path,
            )).toArray()

            if (used) yield* sql.exec("DELETE FROM asset_cleanup WHERE path=?", path)
            else
              yield* sql.exec(
                "UPDATE asset_cleanup SET due=?,pending=0 WHERE path=?",
                Date.now(),
                path,
              )
            yield* arm()

            return true
          }),
        )

      const release = (app: string, hashes: ReadonlyArray<string>, destroy: boolean) =>
        storage.transaction(
          Effect.gen(function* () {
            const json = JSON.stringify(hashes)
            yield* sql.exec(
              `INSERT OR IGNORE INTO asset_owners(app,hash,path)
          SELECT ?,value,? || value FROM json_each(?)`,
              app,
              externalBlobKey(workspace, app, ""),
              json,
            )

            const removed = yield* (yield* sql.exec<{ path: string }>(
              `SELECT path FROM asset_owners
          WHERE app=? AND path IS NOT NULL AND (? OR hash IN (SELECT value FROM json_each(?)))`,
              app,
              destroy ? 1 : 0,
              json,
            )).toArray()

            if (!removed.length) return
            yield* sql.exec(
              "UPDATE asset_owners SET path=NULL WHERE app=? AND (? OR hash IN (SELECT value FROM json_each(?)))",
              app,
              destroy ? 1 : 0,
              json,
            )
            yield* sql.exec(
              `INSERT OR IGNORE INTO asset_cleanup(path,due,pending)
          SELECT value,?,0 FROM json_each(?) WHERE NOT EXISTS (SELECT 1 FROM asset_owners WHERE path=value)`,
              Date.now() + blobLimits.gcMs,
              JSON.stringify(removed.map((r) => r.path)),
            )
            yield* arm()
          }),
        )

      return { locate, share, candidate, reuse, begin, finish, release }
    })
  }),
) {}
