// localdb.ts, simulated: each object's SQLite is an in-memory database in this thread (real SQLite, real SQL), and each statement's
// answer arrives after a seeded latency, in order per object (as its database thread answers). The loader swaps it in for
// runtime/localdb.ts (run.ts registers a Bun plugin before importing the runtime). What it leaves out: files, WAL, fsync, locks
// between processes, backups.
import { Database } from "bun:sqlite"
import { loop } from "./loop.ts"
import { closeSqlite } from "../../packages/platform/src/runtime/sqlite-close.ts"
import type { RawDb, RawResult } from "../../packages/platform/src/runtime/sql.ts"

const dir = process.env["OPENBELT_DATA"] ?? "/tmp/openbelt-sim"

export const dataDir = (): string => dir

/** Each object's database (its "file": kept across a close, as a file is), and which are open now. */
const files = new Map<string, Database>()

const open = new Set<string>()

/** Latency of one statement: most answer at once (a thread with nothing queued), some wait behind an fsync. */
export const dbLatency = { fast: 0.7, slowMs: 4 }

const bindable = (value: unknown) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value)

const exec = (db: Database, query: string, bindings: ReadonlyArray<unknown>): RawResult => {
  const statement = db.query(query)
  const args = bindings.map(bindable) as Array<never>

  if (statement.columnNames.length > 0) {
    return {
      columns: statement.columnNames,
      rows: statement.values(...args),
    }
  }

  const ran = statement.run(...args)

  return { columns: [], rows: [], changes: ran.changes }
}

const answer = <T>(lane: string, f: () => T, label: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    let result: { ok: true; value: T } | { ok: false; error: unknown }

    try {
      result = { ok: true, value: f() }
    } catch (error) {
      result = { ok: false, error }
    }

    const ms = loop.rng.chance(dbLatency.fast) ? 0 : loop.rng.between(0, dbLatency.slowMs)

    loop.inLane(lane, () => (result.ok ? resolve(result.value) : reject(result.error)), ms, label)
  })

export const openLocal = async (
  _namespace: string,
  actorId: string,
  object: { readonly cls: string; readonly name: string },
): Promise<RawDb> => {
  const lane = `db:${actorId}`

  await answer(
    lane,
    () => {
      if (!files.has(actorId)) files.set(actorId, new Database(":memory:"))
      open.add(actorId)
    },
    "db open",
  )

  return {
    cls: object.cls,
    execute: (query, bindings = []) =>
      answer(
        lane,
        () => {
          const db = files.get(actorId)

          if (db === undefined || !open.has(actorId)) throw new Error("Database is closed")

          return exec(db, query, bindings)
        },
        `db ${query.slice(0, 24)}`,
      ),
  }
}

/** The file closes: what wasn't committed is gone (SQLite's close), what was stays for the next open. */
export const closeLocal = (actorId: string, _cls: string) =>
  answer(
    `db:${actorId}`,
    () => {
      const db = files.get(actorId)

      if (db !== undefined) closeSqlite(db, { keepOpen: true })
      open.delete(actorId)
    },
    "db close",
  )

/** A statement on the object's "file" as it stands, outside any instance (the run's end-of-run oracles). */
export const peek = (actorId: string, query: string): ReadonlyArray<Record<string, unknown>> => {
  const db = files.get(actorId)

  return db === undefined ? [] : (db.query(query).all() as Array<Record<string, unknown>>)
}

/** Forget every database (a new run). */
export const wipe = () => {
  for (const db of files.values()) db.close()
  files.clear()
  open.clear()
}
