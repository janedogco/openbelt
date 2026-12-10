import { agentName, type HourCount } from "./hours.ts"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const EventSplit = Schema.Literals(["app", "person", "agent", "tool", "outcome"])

export type EventSplit = typeof EventSplit.Type

const EventsQuery = Schema.Struct({
  q: Schema.String,
  person: Schema.String,
  tool: Schema.String,
  app: Schema.String,
  agent: Schema.String,
  source: Schema.Literals(["all", "tools", "connections", "functions"]),
  outcome: Schema.Literals(["all", "ok", "errors", "refused"]),
  page: Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 110 })),
  /** The chart's split: calls by app, person, agent or tool. */
  split: EventSplit,
  /** The chart's time: the last 24 hours (hourly bars) or 7 days (2-hour bars). */
  range: Schema.Literals(["24h", "7d"]),
})

export type EventsQuery = typeof EventsQuery.Type

const decodeEventsQuery = Schema.decodeUnknownOption(EventsQuery)

/** Parse and validate query parameters for an Activity feed, restricting `split` to the ones the view offers. */
export const parseEventsQuery = (
  pick: (name: string) => string,
  splits: ReadonlyArray<EventSplit>,
  defaultSplit: EventSplit = splits[0] ?? "app",
): Option.Option<EventsQuery> =>
  decodeEventsQuery({
    q: pick("q").slice(0, 200),
    person: pick("person").slice(0, 200),
    tool: pick("tool").slice(0, 200),
    app: pick("app").slice(0, 200),
    agent: pick("agent").slice(0, 200),
    source: pick("source") || "all",
    outcome: pick("outcome") || "all",
    page: Number(pick("page")),
    split: pick("split") || defaultSplit,
    range: pick("range") || "7d",
  }).pipe(Option.filter((q) => splits.includes(q.split)))

export type WorkspaceEvent = {
  readonly source: "tools" | "connections" | "functions"
  readonly at: string
  readonly tool: string
  readonly person: string
  readonly client: string
  /** The API token's label when the call came with one, else "". */
  readonly token: string
  readonly app: string
  readonly trace: string
  readonly outcome: string
  readonly ms: number
  readonly args: string
  readonly error: string
  /** AppDO run id when source is "functions", else "". */
  readonly runId?: string
  /** Preview environment name when a function ran in a preview environment, else "". */
  readonly env?: string
  /** Document reads performed by a function run. */
  readonly reads?: number
  /** Document writes performed by a function run. */
  readonly writes?: number
}

/** Activity's chart: the matching calls over the range, top 4 values of the split and the rest, per bar. */
export type EventsChart = {
  /** When the first bar starts (ISO), and each bar's hours. */
  readonly start: string
  readonly hours: number
  /** The top 4 values of the split by calls, then "other" (every other value), only those with calls; most calls first. */
  readonly series: ReadonlyArray<{
    readonly value: string
    readonly other: boolean
    readonly calls: number
    /** Its colour, 1 to 4, by the value's place among the top 4 in name order, so a filter that keeps them keeps their colours. */
    readonly tone: number
  }>
  /** Per bar, its calls in each series, in series order. */
  readonly bars: ReadonlyArray<ReadonlyArray<number>>
  readonly calls: number
}

export type EventsData = {
  readonly shown: EventsQuery
  readonly events: ReadonlyArray<WorkspaceEvent>
  readonly total: number
  readonly people: ReadonlyArray<string>
  readonly tools: ReadonlyArray<string>
  readonly apps: ReadonlyArray<string>
  readonly agents: ReadonlyArray<string>
  readonly retained: number
  readonly chart: EventsChart
}

/** A call as the filters see it: the list's events and the chart's hourly counts both. */
type Matched = {
  readonly source: "tools" | "connections" | "functions"
  readonly person: string
  readonly agent: string
  readonly tool: string
  readonly app: string
  readonly outcome: string
  /** What the search looks in. */
  readonly words: ReadonlyArray<string>
}

/** Whether a call fits the page's search and filters; the list and the chart ask the same question. */
const matches = (asked: EventsQuery) => {
  const q = asked.q.toLowerCase()

  return (call: Matched) =>
    (asked.source === "all" || call.source === asked.source) &&
    (asked.person === "" || call.person === asked.person) &&
    (asked.tool === "" || call.tool === asked.tool) &&
    (asked.app === "" || call.app === asked.app) &&
    (asked.agent === "" || call.agent === asked.agent) &&
    (asked.outcome === "all" ||
      (asked.outcome === "errors"
        ? !["ok", "refused"].includes(call.outcome)
        : call.outcome === asked.outcome)) &&
    call.words.some((value) => value.toLowerCase().includes(q))
}

const HOUR = 3_600_000

const outcomeBucket = (outcome: string) =>
  Match.value(outcome).pipe(
    Match.when("ok", () => "Success" as const),
    Match.when("refused", () => "Refused" as const),
    Match.orElse(() => "Failed" as const),
  )

const OUTCOME_ORDER = ["Success", "Refused", "Failed"] as const

/** The chart from the hourly counts: bars of one hour over 24 hours, or two over 7 days, ending with the current hour. */
const chartOf = (
  counts: ReadonlyArray<HourCount>,
  asked: EventsQuery,
  now: number,
): EventsChart => {
  const hours = asked.range === "24h" ? 1 : 2
  const n = asked.range === "24h" ? 24 : 84
  const last = Math.floor(now / (hours * HOUR)) * hours * HOUR
  const start = last - (n - 1) * hours * HOUR
  const fits = matches(asked)

  const kept = counts.flatMap((count) => {
    const bar = Math.floor((Date.parse(`${count.hour}:00:00Z`) - start) / (hours * HOUR))

    return bar >= 0 &&
      bar < n &&
      fits({ ...count, words: [count.tool, count.person, count.agent, count.app] })
      ? [{ ...count, bar }]
      : []
  })

  if (asked.split === "outcome") {
    const totals = new Map<string, number>()

    for (const count of kept) {
      const bucket = outcomeBucket(count.outcome)

      totals.set(bucket, (totals.get(bucket) ?? 0) + count.calls)
    }

    const series = OUTCOME_ORDER.flatMap((value, index) => {
      const calls = totals.get(value) ?? 0

      return calls === 0 ? [] : [{ value, other: false, calls, tone: index + 1 }]
    })

    const bars = Array.from({ length: n }, () => series.map(() => 0))

    for (const count of kept) {
      const slot = series.findIndex((s) => s.value === outcomeBucket(count.outcome))
      const row = bars[count.bar]

      if (row !== undefined && slot >= 0) row[slot] = (row[slot] ?? 0) + count.calls
    }

    return {
      start: new Date(start).toISOString(),
      hours,
      series,
      bars,
      calls: kept.reduce((sum, count) => sum + count.calls, 0),
    }
  }

  const splitKey = asked.split
  const totals = new Map<string, number>()

  for (const count of kept)
    totals.set(count[splitKey], (totals.get(count[splitKey]) ?? 0) + count.calls)

  const top = [...totals]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([value]) => value)

  const byName = top.toSorted((a, b) => a.localeCompare(b))

  const rest = [...totals].reduce(
    (sum, [value, calls]) => (top.includes(value) ? sum : sum + calls),
    0,
  )

  const series = [
    ...top.map((value) => ({
      value,
      other: false,
      calls: totals.get(value) ?? 0,
      tone: byName.indexOf(value) + 1,
    })),
    ...(rest === 0 ? [] : [{ value: "", other: true, calls: rest, tone: 0 }]),
  ]

  const bars = Array.from({ length: n }, () => series.map(() => 0))

  for (const count of kept) {
    const at = top.indexOf(count[splitKey])
    const row = bars[count.bar]
    const slot = at === -1 ? series.length - 1 : at

    if (row !== undefined) row[slot] = (row[slot] ?? 0) + count.calls
  }

  return {
    start: new Date(start).toISOString(),
    hours,
    series,
    bars,
    calls: kept.reduce((sum, count) => sum + count.calls, 0),
  }
}

/** Build one Activity page's filtered list, distinct filter values, and hourly chart from a scoped set of events and counts. */
export const buildEventsData = (
  all: ReadonlyArray<WorkspaceEvent>,
  counts: ReadonlyArray<HourCount>,
  asked: EventsQuery,
  now: number,
): EventsData => {
  const fits = matches(asked)

  const filtered = all
    .filter((event) =>
      fits({
        ...event,
        agent: agentName(event.source, event.client),
        words: [
          event.tool,
          event.person,
          event.client,
          agentName(event.source, event.client),
          event.token,
          event.app,
          event.trace,
          event.runId ?? "",
          event.env ?? "",
        ],
      }),
    )
    .toSorted((a, b) => b.at.localeCompare(a.at))

  const page = Math.min(asked.page, Math.max(0, Math.ceil(filtered.length / 50) - 1))

  return {
    shown: { ...asked, page },
    events: filtered.slice(page * 50, (page + 1) * 50),
    total: filtered.length,
    retained: all.length + counts.length,
    people: [...new Set(all.map((event) => event.person))],
    tools: [...new Set(all.map((event) => event.tool))],
    apps: [...new Set(all.map((event) => event.app))],
    agents: [...new Set(all.map((event) => agentName(event.source, event.client)))],
    chart: chartOf(counts, asked, now),
  }
}
