// Durable wake-up index (.wakes-<process>.sqlite), wake timers, damage recovery, and rebuild from object files.
import { Database } from "bun:sqlite"
import { lstatSync, readdirSync, renameSync } from "node:fs"
import { join as joinPath } from "node:path"
import { isReplaying, nameOf, SELF } from "./actor-state.ts"
import { logicalNow } from "./clock.ts"
import { objectFileId } from "./object-id.ts"
import { say } from "./observe.ts"

/** Wake-ups booked by objects this process owns (asleep or awake), by key. */
const localTimers = new Map<
  string,
  {
    readonly cls: string
    readonly name: string
    readonly at: number
    readonly onFire: (cls: string, name: string) => Promise<void>
    readonly timer: ReturnType<typeof setTimeout>
  }
>()

let wakeIndex: Database | undefined

const wakeRow = (key: string, cls: string, name: string, at: number | null) => {
  if (wakeIndex === undefined) return

  if (at === null) wakeIndex.query("DELETE FROM wakes WHERE key = ?").run(key)
  else
    wakeIndex
      .query(
        "INSERT INTO wakes (key, cls, name, at) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET at = excluded.at",
      )
      .run(key, cls, name, at)
}

const armLocalTimer = (
  cls: string,
  name: string,
  at: number,
  onFire: (cls: string, name: string) => Promise<void>,
) => {
  const key = nameOf(cls, name)

  clearTimeout(localTimers.get(key)?.timer)

  const wait = Math.max(0, at - logicalNow())

  const timer = setTimeout(
    () => {
      localTimers.delete(key)

      // Woken early (setTimeout holds at most 24.8 days): look again.
      if (logicalNow() < at) return armLocalTimer(cls, name, at, onFire)

      void onFire(cls, name)
    },
    Math.min(wait, 3_600_000),
  )

  localTimers.set(key, { cls, name, at, onFire, timer })
}

/** Earliest booked wake-up timestamp in this process, or null if none. */
export const nextWakeAt = (): number | null => {
  let min: number | null = null

  for (const entry of localTimers.values()) if (min === null || entry.at < min) min = entry.at

  return min
}

/** Fire all due wake-ups immediately after a virtual clock jump and re-arm future ones. */
export const advanceWakes = async (): Promise<number> => {
  const now = logicalNow()
  const snapshot = [...localTimers.entries()]
  const fired: Array<Promise<void>> = []

  for (const [key, entry] of snapshot) {
    if (localTimers.get(key) !== entry) continue

    clearTimeout(entry.timer)
    localTimers.delete(key)

    if (entry.at <= now) fired.push(entry.onFire(entry.cls, entry.name))
    else armLocalTimer(entry.cls, entry.name, entry.at, entry.onFire)
  }

  await Promise.all(fired)

  return fired.length
}

/** Update an object's booked wake-up timer and its row in this process's wake index. */
export const updateWake = (
  key: string,
  cls: string,
  name: string,
  at: number | null,
  onFire: (cls: string, name: string) => Promise<void>,
) => {
  if (isReplaying()) return

  const armed = localTimers.get(key)

  // Unchanged: nothing to write (an every-minute schedule books its next run each minute; most bookings change nothing).
  if (armed?.at === (at ?? undefined)) return

  if (at === null) {
    clearTimeout(armed?.timer)
    localTimers.delete(key)
  } else armLocalTimer(cls, name, at, onFire)

  wakeRow(key, cls, name, at)
}

/** Open this process's wake file, read all wake rows it owns, arm timers, and rebuild asynchronously if any wake file was damaged. */
export const initWakes = (
  where: string,
  mine: (cls: string, name: string) => boolean,
  onFire: (cls: string, name: string) => Promise<void>,
) => {
  // One file per process (each writes only the objects it owns; several opening one file at start raced, "database is locked").
  const ownWakeFile = `.wakes-${Math.max(0, SELF)}.sqlite`

  const openWake = (file: string) => {
    const db = new Database(joinPath(where, file), { create: true, strict: false })

    try {
      db.exec("PRAGMA busy_timeout = 5000")
      db.exec("PRAGMA journal_mode = WAL")
      // Synced with the WAL's next checkpoint, not on each booking: one write per booking on the main thread, no fsync of its own.
      db.exec("PRAGMA synchronous = NORMAL")

      const check = db.query("PRAGMA quick_check").values()[0]?.[0]

      if (check !== "ok") throw new Error(`quick_check: ${String(check).slice(0, 300)}`)

      db.exec(
        "CREATE TABLE IF NOT EXISTS wakes (key TEXT PRIMARY KEY, cls TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL)",
      )

      const found = db
        .query("SELECT cls, name, at FROM wakes")
        .values()
        .map(([cls, name, at]) => {
          if (typeof cls !== "string" || typeof name !== "string" || typeof at !== "number")
            throw new Error(`wake row of the wrong shape`)

          return { cls, name, at }
        })

      return { db, found }
    } catch (error) {
      db.close()
      throw error
    }
  }

  const setAsideWake = (file: string) => {
    const stamp = Date.now()

    for (const suffix of ["", "-wal", "-shm"]) {
      const from = joinPath(where, `${file}${suffix}`)

      try {
        if (lstatSync(from, { throwIfNoEntry: false }) !== undefined)
          renameSync(from, joinPath(where, `${file}${suffix}.damaged-${stamp}`))
      } catch {
        // Another process moved it aside first.
      }
    }

    return `${file}.damaged-${stamp}`
  }

  let needsRebuild = false
  let ownRows: Array<{ cls: string; name: string; at: number }> = []

  try {
    const opened = openWake(ownWakeFile)

    wakeIndex = opened.db
    ownRows = opened.found
  } catch (error) {
    const aside = setAsideWake(ownWakeFile)

    say(
      "error",
      `runtime: wake file ${ownWakeFile} was damaged (${error instanceof Error ? error.message : String(error)}); moved to ${aside} and rebuilding from object files`,
      { file: ownWakeFile, aside },
    )
    wakeIndex = openWake(ownWakeFile).db
    needsRebuild = true
  }

  // The wake-ups this process owns, booked before it (or the process before it) stopped: in any process's file, since a different
  // number of processes owns differently.
  const rows = [
    ...ownRows,
    ...readdirSync(where)
      .filter(
        (file) => file.startsWith(".wakes-") && file.endsWith(".sqlite") && file !== ownWakeFile,
      )
      .flatMap((file) => {
        try {
          const opened = openWake(file)

          opened.db.close()

          return opened.found
        } catch (error) {
          say(
            "warn",
            `runtime: wake file ${file} could not be read (${error instanceof Error ? error.message : String(error)}); rebuilding owned wake-ups`,
            { file },
          )
          needsRebuild = true

          return []
        }
      }),
  ]

  let armed = 0

  for (const row of rows) {
    if (!mine(row.cls, row.name)) continue

    armLocalTimer(row.cls, row.name, row.at, onFire)
    armed++
  }

  if (needsRebuild) {
    void (async () => {
      let rebuilt = 0
      let read = 0

      for (const file of readdirSync(where)) {
        if (!file.endsWith(".sqlite") || file.startsWith(".")) continue

        const id = file.slice(0, -".sqlite".length)
        const match = /^([A-Za-z]+)-(.*)-[0-9a-f]{8}$/.exec(id)

        if (match === null) continue

        const [, cls = "", name = ""] = match

        if (objectFileId(cls, name) !== id || !mine(cls, name)) continue

        // oxlint-disable-next-line no-await-in-loop -- yield to the event loop between batches
        if (++read % 32 === 0) await Bun.sleep(0)

        try {
          const db = new Database(joinPath(where, file), { readonly: true })

          try {
            db.exec("PRAGMA busy_timeout = 0")

            const hasJobs = db
              .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__jobs'")
              .values()

            if (hasJobs.length > 0) {
              const at = db.query("SELECT MIN(run_at) FROM __jobs").values()[0]?.[0]

              if (typeof at === "number") {
                armLocalTimer(cls, name, at, onFire)
                wakeRow(`${cls}/${name}`, cls, name, at)
                rebuilt++
              }
            }
          } finally {
            db.close()
          }
        } catch {
          // Locked by an awake object (whose wake-ups are already armed) or unreadable.
        }
      }

      say("info", `runtime: rebuilt ${rebuilt} wake-ups from object files`, { rebuilt })
    })()
  }

  say("info", `runtime: local, ${armed} booked wake-ups armed`, { armed })
}
