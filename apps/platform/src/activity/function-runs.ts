// App function run summaries kept in WorkspaceDO beside tool_calls and connection_calls, so Workspace Activity shows schedules,
// later jobs, webhooks, page calls and data triggers without letting high-frequency crons evict other apps or MCP tool calls.
// Full run inputs, results, console logs and trace logs stay in each AppDO's own runs/logs tables and are fetched on demand.
import * as Effect from "effect/Effect"
import { agentName, type ActivityHours } from "./hours.ts"
import type { DurableObjectStorage, SqlValue } from "@openbelt/runtime"

export type FunctionRunSummary = {
  readonly id: string
  readonly at: string
  readonly trace: string
  readonly app: string
  readonly fn: string
  readonly trigger: string
  readonly person: string
  readonly env: string
  readonly outcome: "ok" | "error"
  readonly ms: number
  readonly reads: number
  readonly writes: number
  readonly error: string
}

export type FunctionRunHourDelta = {
  readonly hour: string
  readonly app: string
  readonly fn: string
  readonly trigger: string
  readonly person: string
  readonly outcome: "ok" | "error"
  readonly calls: number
}

/** Newest runs kept per app in WorkspaceDO, so a 30-second cron app never evicts quieter apps. */
const KEEP_RUNS_PER_APP = 100

/** Total cap across all apps in WorkspaceDO. */
const KEEP_FUNCTION_RUNS = 2000

type Row = {
  id: string
  at: string
  trace: string
  app: string
  fn: string
  trigger: string
  person: string
  env: string
  outcome: string
  ms: number
  reads: number
  writes: number
  error: string
}

type Filter = {
  readonly app: string | undefined
  readonly person: string | undefined
  readonly limit: number
}

export const openFunctionRuns = Effect.fn("FunctionRuns.open")(function* (
  storage: DurableObjectStorage,
  hours: ActivityHours,
) {
  const { sql } = storage

  const rows = <T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS function_runs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    at TEXT NOT NULL,
    trace TEXT NOT NULL,
    app TEXT NOT NULL,
    fn TEXT NOT NULL,
    trigger TEXT NOT NULL,
    person TEXT NOT NULL,
    env TEXT NOT NULL,
    outcome TEXT NOT NULL,
    ms INTEGER NOT NULL,
    reads INTEGER NOT NULL,
    writes INTEGER NOT NULL,
    error TEXT NOT NULL)`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS function_runs_app ON function_runs (app, seq DESC)")

  const recordBatch = Effect.fn("FunctionRuns.recordBatch")(function* (
    runs: ReadonlyArray<FunctionRunSummary>,
    deltas: ReadonlyArray<FunctionRunHourDelta>,
  ) {
    if (runs.length === 0 && deltas.length === 0) return

    yield* storage.transaction(
      Effect.gen(function* () {
        const touchedApps = new Set<string>()

        for (const run of runs) {
          touchedApps.add(run.app)
          yield* sql.exec(
            `INSERT OR IGNORE INTO function_runs
               (id, at, trace, app, fn, trigger, person, env, outcome, ms, reads, writes, error)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            run.id.slice(0, 64),
            run.at,
            run.trace.slice(0, 100),
            run.app.slice(0, 100),
            run.fn.slice(0, 100),
            run.trigger.slice(0, 40),
            run.person.slice(0, 200),
            run.env.slice(0, 100),
            run.outcome,
            Math.round(run.ms),
            Math.max(0, Math.round(run.reads)),
            Math.max(0, Math.round(run.writes)),
            run.error.slice(0, 300),
          )
        }

        for (const app of touchedApps) {
          yield* sql.exec(
            `DELETE FROM function_runs
             WHERE app = ?
               AND seq NOT IN (
                 SELECT seq FROM function_runs WHERE app = ? ORDER BY seq DESC LIMIT ?
               )`,
            app,
            app,
            KEEP_RUNS_PER_APP,
          )
        }

        if (touchedApps.size > 0) {
          yield* sql.exec(
            `DELETE FROM function_runs
             WHERE seq NOT IN (
               SELECT seq FROM function_runs ORDER BY seq DESC LIMIT ?
             )`,
            KEEP_FUNCTION_RUNS,
          )
        }

        if (deltas.length > 0) {
          yield* hours.countBatch(
            deltas.map((d) => ({
              call: {
                at: `${d.hour}:00:00.000Z`,
                source: "functions" as const,
                person: d.person.slice(0, 200),
                agent: agentName("functions", d.trigger),
                credential: "",
                tool: d.fn.slice(0, 100),
                app: d.app.slice(0, 100),
                outcome: d.outcome,
              },
              calls: d.calls,
            })),
          )
        }
      }),
    )
  })

  const list = (filter: Filter) =>
    rows<Row>(
      `SELECT id, at, trace, app, fn, trigger, person, env, outcome, ms, reads, writes, error
       FROM function_runs
       WHERE (? IS NULL OR app = ?) AND (? IS NULL OR person = ?)
       ORDER BY seq DESC LIMIT ?`,
      filter.app ?? null,
      filter.app ?? null,
      filter.person ?? null,
      filter.person ?? null,
      filter.limit,
    )

  return { recordBatch, list }
})
