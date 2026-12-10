// The workspace's calls counted by the hour, for Activity's chart: one row per hour and per source, person, agent, tool, app and
// outcome, kept for KEEP_DAYS. tool_calls and connection_calls keep the newest calls, however long ago; these counts keep the
// last days, however many calls they held, so the chart reads a few thousand rows at most whatever the traffic.
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import { agentOf } from "../lib/agents.ts"
import type { DurableObjectStorage, SqlValue } from "@openbelt/runtime"

/** Days of counts kept: the chart's longest range and a day over. */
const KEEP_DAYS = 8

export type CallSource = "tools" | "connections" | "functions"

/** One hour's calls with the same source, person, agent, credential, tool, app and outcome. */
export type HourCount = {
  readonly hour: string
  readonly source: CallSource
  readonly person: string
  readonly agent: string
  readonly credential: string
  readonly tool: string
  readonly app: string
  readonly outcome: string
  readonly calls: number
}

/** Optional scope when reading hourly counts. */
export type HourScope = {
  readonly source?: CallSource
  readonly person?: string
  readonly credential?: string
}

/** Human label for how an app function was triggered (used in Activity's Client column, chart and filters). */
export const triggerLabel = (trigger: string) =>
  Match.value(trigger).pipe(
    Match.when("schedule", () => "Schedule"),
    Match.when("later", () => "Later"),
    Match.when("page", () => "Browser"),
    Match.when("webhook", () => "Webhook"),
    Match.when("http", () => "HTTP route"),
    Match.when("data", () => "Data trigger"),
    Match.when("agent", () => "Agent"),
    Match.when("app", () => "App"),
    Match.orElse(() => trigger),
  )

/**
 * The agent a client is ("claude-code 2.1.3" is Claude Code), named as Activity's Client column names it ("page" is Browser,
 * "api" is HTTP API), or its name without the version; "" for a connection call; the trigger label for an app function run.
 */
export const agentName = (source: CallSource, client: string) =>
  source === "connections"
    ? ""
    : source === "functions"
      ? triggerLabel(client)
      : client === "page"
        ? "Browser"
        : client === "api"
          ? "HTTP API"
          : (agentOf(client)?.name ?? client.trim().split(/\s+/)[0] ?? "")

/** The hour a time falls in, as its ISO prefix: "2026-11-20T17". */
export const hourOf = (at: string) => at.slice(0, 13)

const cutoff = (now: number) => hourOf(new Date(now - KEEP_DAYS * 86_400_000).toISOString())

type Call = Omit<HourCount, "hour" | "calls"> & { readonly at: string }

export const openActivityHours = Effect.fn("ActivityHours.open")(function* (
  storage: DurableObjectStorage,
) {
  const { sql } = storage

  const rows = <T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  const [made] = yield* rows<{ n: number }>(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'activity_hours'",
  )

  const fresh = made?.n === 0

  const [credCol] = fresh
    ? [{ n: 1 }]
    : yield* rows<{ n: number }>(
        "SELECT COUNT(*) AS n FROM pragma_table_info('activity_hours') WHERE name = 'credential'",
      )

  const upgraded = !fresh && credCol?.n === 0

  if (upgraded) {
    yield* storage.transaction(
      Effect.gen(function* () {
        yield* sql.exec(`CREATE TABLE activity_hours_next (
          hour TEXT NOT NULL, source TEXT NOT NULL, person TEXT NOT NULL, agent TEXT NOT NULL,
          credential TEXT NOT NULL, tool TEXT NOT NULL, app TEXT NOT NULL, outcome TEXT NOT NULL,
          calls INTEGER NOT NULL,
          PRIMARY KEY (hour, source, person, agent, credential, tool, app, outcome)) WITHOUT ROWID`)
        yield* sql.exec(
          `INSERT INTO activity_hours_next (hour, source, person, agent, credential, tool, app, outcome, calls)
           SELECT hour, source, person, agent, '', tool, app, outcome, calls FROM activity_hours`,
        )
        yield* sql.exec("DROP TABLE activity_hours")
        yield* sql.exec("ALTER TABLE activity_hours_next RENAME TO activity_hours")
      }),
    )
  } else {
    yield* sql.exec(`CREATE TABLE IF NOT EXISTS activity_hours (
      hour TEXT NOT NULL, source TEXT NOT NULL, person TEXT NOT NULL, agent TEXT NOT NULL,
      credential TEXT NOT NULL, tool TEXT NOT NULL, app TEXT NOT NULL, outcome TEXT NOT NULL,
      calls INTEGER NOT NULL,
      PRIMARY KEY (hour, source, person, agent, credential, tool, app, outcome)) WITHOUT ROWID`)
  }

  const add = (call: Call, calls: number) =>
    sql.exec(
      `INSERT INTO activity_hours (hour, source, person, agent, credential, tool, app, outcome, calls) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (hour, source, person, agent, credential, tool, app, outcome) DO UPDATE SET calls = calls + excluded.calls`,
      hourOf(call.at),
      call.source,
      call.person,
      call.agent,
      call.credential,
      call.tool,
      call.app,
      call.outcome,
      calls,
    )

  /**
   * A workspace from before these counts (or before credential was counted): count the calls it kept, once, so the chart starts
   * with them. Run after tool_calls and connection_calls are open (and connection_calls has its app column).
   */
  const fill = Effect.fnUntraced(function* () {
    if (!fresh && !upgraded) return

    const since = cutoff(Date.now())

    if (upgraded) {
      const tools = yield* rows<{
        at: string
        person: string
        client: string
        credential: string
        tool: string
        app: string
        outcome: string
      }>(
        "SELECT at, person, client, credential, tool, app, outcome FROM tool_calls WHERE at >= ? AND credential != ''",
        since,
      )

      if (tools.length === 0) return

      const byCred = new Map<string, { call: Call; calls: number }>()
      const byBucket = new Map<string, { call: Call; calls: number }>()

      for (const row of tools) {
        const agent = agentName("tools", row.client)
        const base: Call = { ...row, source: "tools", agent, credential: "" }
        const cred: Call = { ...base, credential: row.credential }

        const credKey = JSON.stringify([
          hourOf(cred.at),
          cred.person,
          cred.agent,
          cred.credential,
          cred.tool,
          cred.app,
          cred.outcome,
        ])

        const bucketKey = JSON.stringify([
          hourOf(base.at),
          base.person,
          base.agent,
          base.tool,
          base.app,
          base.outcome,
        ])

        byCred.set(credKey, { call: cred, calls: (byCred.get(credKey)?.calls ?? 0) + 1 })
        byBucket.set(bucketKey, { call: base, calls: (byBucket.get(bucketKey)?.calls ?? 0) + 1 })
      }

      yield* storage.transaction(
        Effect.gen(function* () {
          yield* Effect.forEach(
            byBucket.values(),
            ({ call, calls }) =>
              sql.exec(
                `UPDATE activity_hours SET calls = MAX(0, calls - ?)
                 WHERE hour = ? AND source = 'tools' AND person = ? AND agent = ? AND credential = ''
                   AND tool = ? AND app = ? AND outcome = ?`,
                calls,
                hourOf(call.at),
                call.person,
                call.agent,
                call.tool,
                call.app,
                call.outcome,
              ),
            { discard: true },
          )
          yield* sql.exec("DELETE FROM activity_hours WHERE calls <= 0")
          yield* Effect.forEach(byCred.values(), ({ call, calls }) => add(call, calls), {
            discard: true,
          })
        }),
      )

      return
    }

    const tools = yield* rows<{
      at: string
      person: string
      client: string
      credential: string
      tool: string
      app: string
      outcome: string
    }>(
      "SELECT at, person, client, credential, tool, app, outcome FROM tool_calls WHERE at >= ?",
      since,
    )

    const connections = yield* rows<{
      at: string
      person: string
      connection: string
      tool: string
      app: string
      outcome: string
    }>(
      "SELECT at, person, connection, tool, app, outcome FROM connection_calls WHERE at >= ?",
      since,
    )

    const grouped = new Map<string, { call: Call; calls: number }>()

    const tally = (call: Call) => {
      const key = JSON.stringify([
        hourOf(call.at),
        call.source,
        call.person,
        call.agent,
        call.credential,
        call.tool,
        call.app,
        call.outcome,
      ])

      grouped.set(key, { call, calls: (grouped.get(key)?.calls ?? 0) + 1 })
    }

    for (const row of tools)
      tally({ ...row, source: "tools", agent: agentName("tools", row.client) })

    for (const row of connections)
      tally({
        ...row,
        source: "connections",
        agent: "",
        credential: "",
        tool: `${row.connection}.${row.tool}`,
      })

    yield* Effect.forEach(grouped.values(), ({ call, calls }) => add(call, calls), {
      discard: true,
    })
  })

  let trimmed = ""

  /** A batch of pre-aggregated hourly counts (e.g. flushed from an AppDO), pruning old hours once. */
  const countBatch = Effect.fnUntraced(function* (
    entries: ReadonlyArray<{ readonly call: Call; readonly calls: number }>,
  ) {
    if (entries.length === 0) return

    let newest = ""

    for (const entry of entries) {
      if (entry.calls <= 0) continue

      yield* add(entry.call, entry.calls)

      const hour = hourOf(entry.call.at)

      if (hour > newest) newest = hour
    }

    if (newest !== "" && newest !== trimmed) {
      trimmed = newest
      yield* sql.exec(
        "DELETE FROM activity_hours WHERE hour < ?",
        cutoff(Date.parse(`${newest}:00:00Z`)),
      )
    }
  })

  /** One call counted; the first call of each hour drops the hours past KEEP_DAYS. */
  const count = (call: Call) => countBatch([{ call, calls: 1 }])

  /** Every count since an hour (its ISO prefix), oldest first, optionally narrowed to one source, person or credential. */
  const since = (hour: string, scope?: HourScope) =>
    rows<HourCount>(
      `SELECT hour, source, person, agent, credential, tool, app, outcome, calls FROM activity_hours
       WHERE hour >= ? AND (? IS NULL OR source = ?) AND (? IS NULL OR person = ?) AND (? IS NULL OR credential = ?)
       ORDER BY hour`,
      hour,
      scope?.source ?? null,
      scope?.source ?? null,
      scope?.person ?? null,
      scope?.person ?? null,
      scope?.credential ?? null,
      scope?.credential ?? null,
    )

  return { count, countBatch, since, fill }
})

export type ActivityHours = Effect.Success<ReturnType<typeof openActivityHours>>
