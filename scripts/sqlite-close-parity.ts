// Parity check between real file-backed SQLite (runtime/localdb.ts + localdb-worker.ts) and the simulator's in-memory SQLite
// (scripts/sim/simdb.ts): both share runtime/sqlite-close.ts and must agree when an object closes with an open transaction
// (stuck-object restart or forced sleep): committed rows survive, uncommitted writes and DDL roll back, and immediate reopen +
// write succeeds without leaving an EXCLUSIVE lock behind.
/* oxlint-disable no-await-in-loop -- sequential lifecycle steps */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { RawDb } from "../packages/platform/src/runtime/sql.ts"

const dir = mkdtempSync(join(tmpdir(), "openbelt-sqlite-parity-"))

process.env["OPENBELT_DATA"] = dir

process.env["OPENBELT_LOG_LEVEL"] = "fatal"

const real = await import("../packages/platform/src/runtime/localdb.ts")

const { loop } = await import("./sim/loop.ts")

const sim = await import("./sim/simdb.ts")

type Driver = {
  readonly name: string
  readonly open: (actorId: string) => Promise<RawDb>
  readonly close: (actorId: string) => Promise<void>
}

const exercise = async (driver: Driver) => {
  const actor = `parity-${driver.name}`

  // 1. Committed write + uncommitted INSERT inside BEGIN, closed without COMMIT/ROLLBACK.
  const db1 = await driver.open(actor)

  await db1.execute("CREATE TABLE items (v TEXT)", [])
  await db1.execute("INSERT INTO items (v) VALUES (?)", ["committed-1"])
  await db1.execute("BEGIN", [])
  await db1.execute("INSERT INTO items (v) VALUES (?)", ["uncommitted-1"])
  await driver.close(actor)

  // 2. Immediate reopen must not fail with SQLITE_BUSY / EXCLUSIVE lock, must preserve committed row, and must drop uncommitted row.
  const db2 = await driver.open(actor)

  const rowsAfterClose = await db2.execute("SELECT v FROM items ORDER BY v", [])

  await db2.execute("BEGIN", [])
  await db2.execute("CREATE TABLE temp_ddl (v TEXT)", [])
  await db2.execute("INSERT INTO temp_ddl (v) VALUES (?)", ["uncommitted-ddl"])
  await driver.close(actor)

  // 3. Reopen again: DDL rolled back, and a fresh transaction commits cleanly.
  const db3 = await driver.open(actor)

  const ddlTable = await db3.execute(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='temp_ddl'",
    [],
  )

  await db3.execute("BEGIN", [])
  await db3.execute("INSERT INTO items (v) VALUES (?)", ["committed-2"])
  await db3.execute("COMMIT", [])

  const finalRows = await db3.execute("SELECT v FROM items ORDER BY v", [])

  await driver.close(actor)

  return {
    rowsAfterClose: (rowsAfterClose.rows ?? []).map((r) => r[0]),
    ddlLeaked: (ddlTable.rows ?? []).length,
    finalRows: (finalRows.rows ?? []).map((r) => r[0]),
  }
}

try {
  const realOut = await exercise({
    name: "real",
    open: (id) => real.openLocal("parity", id, { cls: "AppDO", name: id }),
    close: async (id) => {
      await real.closeLocal(id, "AppDO")
    },
  })

  loop.reset(1)

  let simDone = false
  let simOut: Awaited<ReturnType<typeof exercise>> | undefined
  let simErr: Error | undefined

  const runSim = async () => {
    try {
      simOut = await exercise({
        name: "sim",
        open: (id) => sim.openLocal("parity", id, { cls: "AppDO", name: id }),
        close: async (id) => {
          await sim.closeLocal(id, "AppDO")
        },
      })
    } catch (error) {
      simErr = error instanceof Error ? error : new Error(String(error))
    } finally {
      simDone = true
    }
  }

  void runSim()
  await loop.run({ until: 60_000, maxTasks: 1000, done: () => simDone })

  if (simErr !== undefined) throw simErr

  const want = JSON.stringify({
    rowsAfterClose: ["committed-1"],
    ddlLeaked: 0,
    finalRows: ["committed-1", "committed-2"],
  })

  if (JSON.stringify(realOut) !== want || JSON.stringify(simOut) !== want) {
    console.error(
      `sqlite-close-parity: mismatch\n  want: ${want}\n  real: ${JSON.stringify(realOut)}\n  sim:  ${JSON.stringify(simOut)}`,
    )
    process.exit(1)
  }

  console.log(`sqlite-close-parity: real and sim match (${want})`)
} finally {
  sim.wipe()
  rmSync(dir, { recursive: true, force: true })
}

process.exit(0)
