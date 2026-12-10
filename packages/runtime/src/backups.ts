// OpenBelt's data, the directory every object's SQLite file is in (OPENBELT_DATA; runtime/localdb.ts): `bun run data backup|restore`
// from a checkout, `openbelt-server data backup|restore` from the compiled server (src/binary.ts).
//   backup <dest> [--data <dir>]     a copy of it in <dest>, taken while the platform runs
//   restore <backup> [--data <dir>]  a backup put back as it, the platform stopped (what was there is set aside beside it)
//   restore-backup <url> <dir>       a replicated backup (OPENBELT_BACKUP_URL, runtime/replicate.ts) made into a data directory <dir>
// --data defaults to OPENBELT_DATA, or ~/.openbelt/data (bun run dev's). A standby is a restore into the standby's own directory.
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { Database } from "bun:sqlite"
import { LockHeld, withDataExclusive } from "./data-lock.ts"
import { exitWithParent } from "./lifeline.ts"
import { dataDir } from "./localdb.ts"
import { records, SoonestJob, storeOf, type WakeRow, WakeRows } from "./replicate.ts"
import { copy, copyWakeFiles, holdingObjects } from "./snapshot.ts"
import { markRestoredWorkspaceLayout } from "./workspace-upgrade.ts"

/** What `data backup|restore` won't do, saying what to do instead: the command line prints it as one line, not a stack trace. */
export class DataRefused extends Error {
  override readonly name = "DataRefused"
}

/**
 * Whether `dir` is one namespace's folder (<data>/<namespace>: the platform's lock and the objects' files are in it), not the data
 * directory. A backup of one has no namespace folder, so a restore of it puts the objects' files where no platform reads them.
 */
const isNamespaceFolder = (dir: string) =>
  existsSync(join(dir, ".platform.lock")) ||
  (existsSync(dir) && readdirSync(dir).some((entry) => entry.endsWith(".sqlite")))

const refuseNamespaceFolder = (data: string) => {
  if (isNamespaceFolder(data))
    throw new DataRefused(
      `${data} is one namespace's folder, not the data directory: pass --data ${dirname(data)}`,
    )
}

/** A copy of the data in `dest` (made whole, then moved into place: a backup with a BACKUP.json is complete). */
export const backup = (data: string, dest: string) => {
  if (!existsSync(data))
    throw new DataRefused(`no data at ${data}: pass the data directory with --data <dir>`)

  refuseNamespaceFolder(data)

  if (existsSync(dest))
    throw new DataRefused(`${dest} exists: a backup is not overwritten, so name a new folder`)

  mkdirSync(dirname(dest), { recursive: true })

  const partial = `${dest}.partial-${process.pid}`
  const began = performance.now()

  holdingObjects(data, () => copy(data, partial))
  rmSync(join(partial, ".snapshot.lock"), { force: true })
  copyWakeFiles(data, partial)
  writeFileSync(
    join(partial, "BACKUP.json"),
    JSON.stringify({ from: data, at: new Date().toISOString() }),
  )
  renameSync(partial, dest)

  return Math.round(performance.now() - began)
}

/** A backup put back as the data, the data that was there set aside beside it (never deleted). Refused while a platform runs on it. */
export const restore = (from: string, data: string) => {
  if (!existsSync(join(from, "BACKUP.json")))
    throw new DataRefused(
      `${from} is not a backup (no BACKUP.json): pass the folder \`data backup\` made`,
    )

  refuseNamespaceFolder(data)

  if (isNamespaceFolder(from))
    throw new DataRefused(
      `${from} is a copy of one namespace's folder, not of the data directory: with the platform stopped, copy it to ${join(data, "<namespace>")} (the name of the folder it was taken from)`,
    )

  mkdirSync(resolve(data, ".."), { recursive: true })

  return withDataExclusive(data, "data restore", () => {
    const existing = existsSync(data)
      ? readdirSync(data).filter((entry) => !entry.startsWith("."))
      : []

    const aside = existing.length > 0 ? `${data}.before-restore-${Date.now()}` : undefined

    if (aside !== undefined) {
      mkdirSync(aside, { recursive: true })

      for (const entry of existing) renameSync(join(data, entry), join(aside, entry))
    }

    for (const entry of readdirSync(from)) {
      if (entry === "BACKUP.json" || entry.startsWith(".")) continue

      copy(join(from, entry), join(data, entry))
    }

    return aside
  })
}

/**
 * A batch from the bucket, gunzipped and tried again after a failed GET or truncated/corrupt body (a dropped connection, a timeout,
 * a partial 200): 5 tries over about 15 s. Undefined when it's gone: the platform writing the bucket deleted it after the list,
 * since every file in it has a newer snapshot in a later one.
 */
const fetchBatch = async (store: ReturnType<typeof storeOf>, name: string) => {
  for (let attempt = 1; ; attempt++) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      const compressed = await store.get(name)

      return Buffer.from(Bun.gunzipSync(new Uint8Array(compressed)))
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : ""

      if (code === "NoSuchKey" || code === "ENOENT") return undefined

      if (attempt === 5) throw error

      // oxlint-disable-next-line no-await-in-loop -- waiting before the next try
      await Bun.sleep(500 * 2 ** attempt)
    }
  }
}

/**
 * The data back from a replicated backup (OPENBELT_BACKUP_URL; runtime/replicate.ts) into `data`, an empty or missing directory: for
 * each file, its newest snapshot with the frames captured after it written over it in order (a frame is a page; a commit frame says
 * how long the file is), then SQLite's integrity check. The wake files are made again from each object's __jobs (actor.ts). Each
 * batch is gunzipped to a file beside `data` as it arrives, and only where each piece is stays in memory, so memory doesn't grow with
 * the bucket; the disk holds the batches unzipped until the files are made.
 */
export const restoreBackup = async (url: string, data: string) => {
  if (existsSync(data) && readdirSync(data).length > 0)
    throw new DataRefused(`${data} is not empty: restore into a new directory`)

  const began = performance.now()
  const store = storeOf(url)
  const names: Array<string> = []
  const spill = `${data}.batches-${process.pid}`

  type Placed = Omit<ReturnType<typeof records>[number], "data"> & {
    readonly batch: number
    readonly offset: number
    readonly length: number
  }

  const files = new Map<string, Array<Placed>>()

  /** A piece's data, read back from its batch on disk. */
  const dataOf = (piece: Placed) => {
    const bytes = Buffer.alloc(piece.length)
    const fd = openSync(join(spill, String(piece.batch)), "r")

    try {
      readSync(fd, bytes, 0, piece.length, piece.offset)
    } finally {
      closeSync(fd)
    }

    return bytes
  }

  rmSync(spill, { recursive: true, force: true })
  mkdirSync(spill, { recursive: true })

  try {
    // A bucket a platform still writes to (a drill, a standby) loses batches while they're read: whatever one held is in a later
    // batch made before it was deleted, so the bucket is listed again for the ones made since, until a pass misses none.
    for (let pass = 1; ; pass++) {
      const seen = new Set(names)
      // oxlint-disable-next-line no-await-in-loop -- one pass after another
      const fresh = (await store.list()).filter((name) => !seen.has(name)).toSorted()
      let next = names.length
      let gone = 0

      names.push(...fresh)

      // oxlint-disable-next-line no-await-in-loop -- one pass after another
      await Promise.all(
        Array.from({ length: 8 }, async () => {
          for (let at = next++; at < names.length; at = next++) {
            // oxlint-disable-next-line no-await-in-loop -- 8 at a time
            const raw = await fetchBatch(store, names[at] ?? "")

            if (raw === undefined) {
              gone++
              continue
            }

            writeFileSync(join(spill, String(at)), raw)

            for (const { data: bytes, ...piece } of records(raw)) {
              const list = files.get(piece.db) ?? []

              list.push({
                ...piece,
                batch: at,
                offset: bytes.byteOffset - raw.byteOffset,
                length: bytes.byteLength,
              })
              files.set(piece.db, list)
            }
          }
        }),
      )

      if (gone === 0) break

      if (pass === 5)
        throw new Error(
          `${gone} batches were deleted while this read them, 5 passes in a row: the platform prunes faster than the restore reads`,
        )
    }

    const fetched = performance.now() - began

    type Wake = WakeRow

    const wakes = new Map<string, Map<string, Wake>>()
    const taken: Array<{ readonly namespace: string; readonly rows: ReadonlyArray<Wake> }> = []
    const bad: Array<string> = []
    const namespaces = new Set<string>()

    for (const [db, list] of files) {
      list.sort((a, b) => a.time - b.time || a.batch - b.batch || a.seq - b.seq)

      const last = list.at(-1)

      if (last?.kind === "wakes") {
        taken.push({ namespace: dirname(db), rows: WakeRows(dataOf(last).toString()) })
        continue
      }

      const base = list.findLastIndex((p) => p.kind === "snapshot")
      const snapshot = list[base]

      if (snapshot === undefined) {
        bad.push(`${db}: no snapshot`)
        continue
      }

      const ns = dirname(db)
      const path = join(data, db)

      namespaces.add(ns)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, dataOf(snapshot))

      const fd = openSync(path, "r+")
      const walWatermarks = new Map<string, number>()

      if (snapshot.walSalt !== undefined && snapshot.walEnd !== undefined)
        walWatermarks.set(snapshot.walSalt, snapshot.walEnd)

      try {
        for (const piece of list.slice(base + 1)) {
          if (piece.kind !== "frames" || piece.pageSize === undefined) continue

          const frame = 24 + piece.pageSize
          let bytes = dataOf(piece)

          if (
            piece.walSalt !== undefined &&
            piece.walOffset !== undefined &&
            piece.walEnd !== undefined
          ) {
            const seen = walWatermarks.get(piece.walSalt) ?? 0

            if (piece.walEnd <= seen) continue

            if (piece.walOffset < seen) {
              const skip = seen - piece.walOffset

              if (skip % frame !== 0 || skip >= bytes.length) continue

              bytes = bytes.subarray(skip)
            }

            walWatermarks.set(piece.walSalt, piece.walEnd)
          }

          for (let at = 0; at + frame <= bytes.length; at += frame) {
            const page = bytes.readUInt32BE(at)
            const size = bytes.readUInt32BE(at + 4)

            writeSync(fd, bytes, at + 24, piece.pageSize, (page - 1) * piece.pageSize)

            if (size !== 0) ftruncateSync(fd, size * piece.pageSize)
          }
        }
      } finally {
        closeSync(fd)
      }

      const sqlite = new Database(path)

      try {
        const ok = sqlite.query("PRAGMA integrity_check").values()[0]?.[0]

        if (ok !== "ok") bad.push(`${db}: ${String(ok)}`)

        const hasJobs = sqlite
          .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__jobs'")
          .values()

        if (hasJobs.length > 0) {
          const at = SoonestJob(sqlite.query("SELECT MIN(run_at) FROM __jobs").values()[0]?.[0])

          // The object it holds: any piece but backUpAll's says.
          const named = list.find((p) => p.cls !== "")

          if (at !== null && named !== undefined) {
            const { cls, name } = named
            const rows = wakes.get(ns) ?? new Map<string, Wake>()

            rows.set(`${cls}/${name}`, { key: `${cls}/${name}`, cls, name, at })
            wakes.set(ns, rows)
          }
        }
      } finally {
        sqlite.close()
      }
    }

    for (const ns of namespaces) markRestoredWorkspaceLayout(join(data, ns))

    // The wake rows taken with every file once, for objects no later piece names (one that did is set from its own jobs above).
    for (const { namespace, rows } of taken) {
      const into = wakes.get(namespace) ?? new Map<string, Wake>()

      for (const row of rows) if (!into.has(row.key)) into.set(row.key, row)

      wakes.set(namespace, into)
    }

    for (const [namespace, rows] of wakes) {
      const index = new Database(join(data, namespace, ".wakes-0.sqlite"))

      index.exec(
        "CREATE TABLE IF NOT EXISTS wakes (key TEXT PRIMARY KEY, cls TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL)",
      )

      const insert = index.query(
        "INSERT OR REPLACE INTO wakes (key, cls, name, at) VALUES (?, ?, ?, ?)",
      )

      index.transaction(() => {
        for (const row of rows.values()) insert.run(row.key, row.cls, row.name, row.at)
      })()
      index.close()
    }

    return {
      batches: names.length,
      files: files.size,
      bad,
      fetchMs: Math.round(fetched),
      ms: Math.round(performance.now() - began),
    }
  } finally {
    rmSync(spill, { recursive: true, force: true })
  }
}

const USAGE = `Usage: openbelt-server data <command>   (from a checkout: bun run data <command>)
  backup <dest> [--data <dir>]       Copy the data directory to <dest>, while the server runs
  restore <backup> [--data <dir>]    Put a backup back as the data directory (stop the server first)
  restore-backup <url> <dir>         Make a data directory <dir> from a replicated backup (OPENBELT_BACKUP_URL)

--data is the data directory, the folder the namespace folders are in: OPENBELT_DATA, or ~/.openbelt/data.`

/** The command line: `bun run data <args>` from a checkout, `openbelt-server data <args>` from the compiled server. */
export const dataCommand = async (args: ReadonlyArray<string>) => {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE)

    return
  }

  exitWithParent()

  const [command = "", target = "", ...rest] = args
  const at = rest.indexOf("--data")
  const data = resolve(at === -1 ? dataDir() : (rest[at + 1] ?? ""))

  try {
    if (command === "backup" && target !== "") {
      const ms = backup(data, resolve(target))

      console.log(`backed up ${data} to ${resolve(target)} in ${ms} ms`)
    } else if (command === "restore" && target !== "") {
      const aside = restore(resolve(target), data)

      console.log(
        `restored ${resolve(target)} as ${data}${aside === undefined ? "" : `; what was there is in ${aside}`}`,
      )
    } else if (command === "restore-backup" && target !== "" && rest[0] !== undefined) {
      const done = await restoreBackup(target, resolve(rest[0]))

      console.log(JSON.stringify(done))

      if (done.bad.length > 0) process.exit(1)
    } else {
      console.error(USAGE)
      process.exit(2)
    }
  } catch (error) {
    if (error instanceof LockHeld) console.error(error.message)
    else if (error instanceof DataRefused) console.error(`data ${command}: ${error.message}`)
    else throw error

    process.exit(1)
  }
}

if (import.meta.main) await dataCommand(process.argv.slice(2))
