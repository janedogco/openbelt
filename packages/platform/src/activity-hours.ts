// The workspace's calls counted by the hour, for Activity's chart: one row per hour and per source, person, agent, tool, app and
// outcome, kept for KEEP_DAYS. tool_calls and connection_calls keep the newest calls, however long ago; these counts keep the
// last days, however many calls they held, so the chart reads a few thousand rows at most whatever the traffic.
import * as Effect from "effect/Effect"
import { agentOf } from "./agents.ts"
import type { DurableObjectStorage, SqlValue } from "./runtime/index.ts"

/** Days of counts kept: the chart's longest range and a day over. */
const KEEP_DAYS = 8

export type CallSource = "tools" | "connections"

/** One hour's calls with the same source, person, agent, tool, app and outcome. */
export type HourCount = {
  readonly hour: string
  readonly source: CallSource
  readonly person: string
  readonly agent: string
  readonly tool: string
  readonly app: string
  readonly outcome: string
  readonly calls: number
}

/**
 * The agent a client is ("claude-code 2.1.3" is Claude Code), named as Activity's Client column names it ("page" is Browser,
 * "api" is HTTP API), or its name without the version; "" for a connection call.
 */
export const agentName = (source: CallSource, client: string) =>
  source === "connections"
    ? ""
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

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS activity_hours (
    hour TEXT NOT NULL, source TEXT NOT NULL, person TEXT NOT NULL, agent TEXT NOT NULL, tool TEXT NOT NULL,
    app TEXT NOT NULL, outcome TEXT NOT NULL, calls INTEGER NOT NULL,
    PRIMARY KEY (hour, source, person, agent, tool, app, outcome)) WITHOUT ROWID`)

  const add = (call: Call, calls: number) =>
    sql.exec(
      `INSERT INTO activity_hours (hour, source, person, agent, tool, app, outcome, calls) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (hour, source, person, agent, tool, app, outcome) DO UPDATE SET calls = calls + excluded.calls`,
      hourOf(call.at),
      call.source,
      call.person,
      call.agent,
      call.tool,
      call.app,
      call.outcome,
      calls,
    )

  /**
   * A workspace from before these counts: count the calls it kept, once, so the chart starts with them. Run after tool_calls and
   * connection_calls are open (and connection_calls has its app column).
   */
  const fill = Effect.fnUntraced(function* () {
    if (!fresh) return

    const since = cutoff(Date.now())

    const tools = yield* rows<{
      at: string
      person: string
      client: string
      tool: string
      app: string
      outcome: string
    }>("SELECT at, person, client, tool, app, outcome FROM tool_calls WHERE at >= ?", since)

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
        call.tool,
        call.app,
        call.outcome,
      ])

      grouped.set(key, { call, calls: (grouped.get(key)?.calls ?? 0) + 1 })
    }

    for (const row of tools)
      tally({ ...row, source: "tools", agent: agentName("tools", row.client) })

    for (const row of connections)
      tally({ ...row, source: "connections", agent: "", tool: `${row.connection}.${row.tool}` })

    yield* Effect.forEach(grouped.values(), ({ call, calls }) => add(call, calls), {
      discard: true,
    })
  })

  let trimmed = ""

  /** One call counted; the first call of each hour drops the hours past KEEP_DAYS. */
  const count = Effect.fnUntraced(function* (call: Call) {
    yield* add(call, 1)

    const hour = hourOf(call.at)

    if (hour !== trimmed) {
      trimmed = hour
      yield* sql.exec("DELETE FROM activity_hours WHERE hour < ?", cutoff(Date.parse(call.at)))
    }
  })

  /** Every count since an hour (its ISO prefix), oldest first. */
  const since = (hour: string) =>
    rows<HourCount>(
      "SELECT hour, source, person, agent, tool, app, outcome, calls FROM activity_hours WHERE hour >= ? ORDER BY hour",
      hour,
    )

  return { count, since, fill }
})

export type ActivityHours = Effect.Success<ReturnType<typeof openActivityHours>>
