import { launchPath } from "@openbelt/model/hosts"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import eventsScriptSource from "@openbelt/client/pages-events.browser.js" with { type: "text" }
import { agentOf } from "../ui/agents.ts"
import { tintStyle } from "../../lib/colors.ts"
import type {
  EventSplit,
  EventsChart,
  EventsData,
  EventsQuery,
  WorkspaceEvent,
} from "../../activity/events.ts"
import { headingHtml, icon, LOGO_MARK, sub, tiles } from "../home/index.ts"
import { html, rawHtml, type SafeHtml } from "../ui/html.ts"
import { shell } from "./layout.ts"
import { markHtml, moment, saidHtml, since } from "./shared.ts"
import type { Notice, SettingsTop } from "./types.ts"

export const EVENTS_SCRIPT = eventsScriptSource

export type EventFilterField = "person" | "tool" | "app" | "agent" | "outcome" | "source"

export type EventColumn = "app" | "person" | "client"

export type EventsFeedOptions = {
  readonly basePath: string
  readonly filters: ReadonlyArray<EventFilterField>
  readonly splits: ReadonlyArray<EventSplit>
  readonly columns: ReadonlyArray<EventColumn>
  readonly searchPlaceholder?: string
  /** Show a muted one-line preview of the tool target or error beside the tool name in each row. */
  readonly inlinePreview?: boolean
}

export const ADMIN_EVENT_SPLITS: ReadonlyArray<EventSplit> = ["app", "person", "agent", "outcome"]

const ADMIN_FEED: EventsFeedOptions = {
  basePath: "/admin/events",
  filters: ["person", "tool", "app", "agent", "outcome", "source"],
  splits: ADMIN_EVENT_SPLITS,
  columns: ["app", "person", "client"],
  searchPlaceholder: "Search tools, functions, people, apps…",
}

const SPLIT_LABELS: Readonly<Record<EventSplit, string>> = {
  app: "App",
  person: "Person",
  agent: "Agent",
  tool: "Tool",
  outcome: "Result",
}

const decodeArgsObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

const firstLineOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? ""

/** A concise target or error preview for a tool event row, so repeated connection_call / call_function rows scan without expanding. */
const eventPreview = (
  event: WorkspaceEvent,
): { readonly text: string; readonly warn: boolean } | null => {
  const args = event.args === "" ? undefined : Option.getOrUndefined(decodeArgsObject(event.args))

  const str = (key: string) => {
    const v = args?.[key]

    return Predicate.isString(v) && v.trim() !== "" ? v.trim() : undefined
  }

  if (event.outcome !== "ok" && event.error !== "") {
    const target =
      event.tool === "connection_call" || event.tool === "call" ? str("tool") : undefined

    const reason = firstLineOf(event.error)

    return reason === ""
      ? null
      : { text: target === undefined ? reason : `${target}: ${reason}`, warn: true }
  }

  if (event.source !== "tools" || args === undefined) return null

  if (event.tool === "connection_call" || event.tool === "call") {
    const target = str("tool")

    return target === undefined ? null : { text: target, warn: false }
  }

  if (event.tool === "call_function") {
    const name = str("name") ?? str("function") ?? str("fn")

    return name === undefined ? null : { text: name, warn: false }
  }

  if (event.tool === "deploy_app") {
    const preview = str("preview")
    const files = Array.isArray(args["files"]) ? args["files"].length : undefined

    const parts = [
      ...(preview === undefined ? [] : [`preview ${preview}`]),
      ...(files === undefined ? [] : [`${files} ${files === 1 ? "file" : "files"}`]),
    ]

    return parts.length === 0 ? null : { text: parts.join(" · "), warn: false }
  }

  if (event.tool === "search") {
    const q = str("query")

    return q === undefined ? null : { text: `"${q}"`, warn: false }
  }

  if (event.tool === "execute") {
    const code = str("code")
    const line = code === undefined ? "" : firstLineOf(code)

    return line === "" ? null : { text: line, warn: false }
  }

  if (event.tool.startsWith("collection_")) {
    const col = str("collection")

    return col === undefined ? null : { text: col, warn: false }
  }

  if (event.tool === "docs") {
    const topic = str("topic") ?? str("query")

    return topic === undefined ? null : { text: topic, warn: false }
  }

  return null
}

/** A link back into an Activity feed, carrying only the query fields that feed exposes. */
export const eventsHref = (
  basePath: string,
  shown: EventsQuery,
  filters: ReadonlyArray<EventFilterField>,
  change: Partial<Record<"q" | EventFilterField | "split" | "range" | "page", string>> = {},
) => {
  const params = new URLSearchParams()

  const keys: ReadonlyArray<"q" | EventFilterField | "split" | "range"> = [
    "q",
    ...filters,
    "split",
    "range",
  ]

  for (const key of keys) params.set(key, change[key] ?? shown[key])

  params.set("page", change.page ?? String(shown.page))

  return `${basePath}?${params.toString()}`
}

const chartTop = (tallest: number) => {
  if (tallest <= 4) return 4

  const step = 10 ** Math.floor(Math.log10(tallest))
  const ratio = tallest / step

  return (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 4 ? 4 : ratio <= 5 ? 5 : 10) * step
}

/**
 * Activity's chart: the matching calls over 24 hours or 7 days, stacked by the top 4 values of the split and the rest. Each
 * bar carries its numbers (data-n) for the tooltip; the page's script writes the times in the viewer's own time zone.
 */
const eventsChart = (
  data: EventsData,
  options: EventsFeedOptions,
  filterHref: (name: EventFilterField, value: string) => string,
): SafeHtml => {
  const { chart, shown } = data

  const chartHref = (change: Partial<Record<"split" | "range", string>>) =>
    eventsHref(options.basePath, shown, options.filters, { ...change, page: "0" })

  const named = (series: EventsChart["series"][number]) =>
    series.other
      ? "Other"
      : series.value !== ""
        ? series.value
        : shown.split === "app"
          ? "No app"
          : shown.split === "person"
            ? "Background"
            : shown.split === "agent"
              ? "Connection calls"
              : shown.split === "tool"
                ? "Unknown tool"
                : "Unknown"

  const canFilterSplit = options.filters.includes(shown.split)

  const legendFilterValue = (value: string) =>
    shown.split !== "outcome"
      ? value
      : value === "Success"
        ? "ok"
        : value === "Refused"
          ? "refused"
          : "errors"

  const legend = chart.series.map((series) => {
    const inner = html`<i class="chart-sw" data-tone="${series.tone}"></i
      ><span class="lg-name">${named(series)}</span
      ><span class="lg-n">${series.calls.toLocaleString("en-US")}</span>`

    const filterValue = legendFilterValue(series.value)

    return !canFilterSplit ||
      series.other ||
      series.value === "" ||
      shown[shown.split] === filterValue
      ? html`<span class="lg-i" data-tone="${series.tone}">${inner}</span>`
      : html`<a
          class="lg-i"
          data-tone="${series.tone}"
          href="${filterHref(shown.split, filterValue)}"
          title="Show only ${series.value}"
          >${inner}</a
        >`
  })

  const top = chartTop(Math.max(0, ...chart.bars.map((bar) => bar.reduce((sum, n) => sum + n, 0))))

  const bars = chart.bars.map((bar) => {
    const calls = bar.reduce((sum, n) => sum + n, 0)

    return html`<div data-n="${bar.join(",")}">
      <div class="chart-stack" style="height:${((calls / top) * 100).toFixed(1)}%">
        ${bar.map((n, i) =>
          n === 0 ? "" : html`<i data-tone="${chart.series[i]?.tone ?? 0}" style="flex:${n}"></i>`,
        )}
      </div>
    </div>`
  })

  const seg = (
    key: "split" | "range",
    label: string,
    choices: ReadonlyArray<readonly [string, string]>,
  ): SafeHtml =>
    html`<nav class="seg" aria-label="${label}">
      ${choices.map(
        ([value, text]) =>
          html`<a
            href="${chartHref({ [key]: value })}"
            ${shown[key] === value ? html` aria-current="true"` : ""}
            >${text}</a
          >`,
      )}
    </nav>`

  const span = shown.range === "24h" ? "24 hours" : "7 days"

  return html`<section
    class="event-chart"
    aria-label="Calls over time"
    data-start="${chart.start}"
    data-hours="${chart.hours}"
    data-split="${shown.split}"
  >
    <div class="chart-head">
      <h2>Calls <small>${chart.calls.toLocaleString("en-US")} in the last ${span}</small></h2>
      ${seg("range", "Time", [
        ["24h", "24 h"],
        ["7d", "7 d"],
      ])}
    </div>
    <div class="chart-sub">
      ${
        options.splits.length > 1
          ? seg(
              "split",
              "Split by",
              options.splits.map((s) => [s, SPLIT_LABELS[s]] as const),
            )
          : ""
      }
      <div class="chart-legend">${legend}</div>
    </div>
    <div class="chart" aria-hidden="true">
      <div class="chart-y">
        <span>${top.toLocaleString("en-US")}</span><span>${(top / 2).toLocaleString("en-US")}</span
        ><span>0</span>
      </div>
      <div class="chart-plot">
        <div class="chart-grid"><i></i><i></i><i></i></div>
        <div class="chart-bars">${bars}</div>
        ${chart.calls === 0 ? html`<p class="chart-none">No matching calls in the last ${span}</p>` : ""}
        <div class="chart-tip" hidden></div>
      </div>
      <div class="chart-x"></div>
    </div>
  </section>`
}

const emailInitials = (who: string) =>
  (who.split("@")[0] ?? "")
    .split(/[. _-]+/)
    .map((part) => part[0] ?? "")
    .slice(0, 2)
    .join("")
    .toUpperCase()

/** Whose token a connection call ran with, or undefined when it was refused before it ran ("-"). */
const runsAsLabel = (runsAs: string) =>
  Match.value(runsAs).pipe(
    Match.when("workspace", () => "Workspace token"),
    Match.when("me", () => "Personal token"),
    Match.when("none", () => "No token"),
    Match.orElse(() => undefined),
  )

/** How an app function was triggered, with its mark and readable label. */
const triggerCaller = (trigger: string): { readonly mark: SafeHtml; readonly name: string } =>
  Match.value(trigger).pipe(
    Match.when("schedule", () => ({ mark: icon("clock"), name: "Schedule" })),
    Match.when("later", () => ({ mark: icon("refreshCw"), name: "Later" })),
    Match.when("page", () => ({ mark: icon("user"), name: "Browser" })),
    Match.when("webhook", () => ({ mark: icon("globe"), name: "Webhook" })),
    Match.when("http", () => ({ mark: icon("globe"), name: "HTTP route" })),
    Match.when("data", () => ({ mark: icon("database"), name: "Data trigger" })),
    Match.when("agent", () => ({ mark: icon("bot"), name: "Agent" })),
    Match.when("app", () => ({ mark: icon("grid"), name: "App" })),
    Match.orElse(() => ({ mark: icon("activity"), name: trigger || "Function" })),
  )

/**
 * Who made an event, with its mark: a person on a page, a named agent or the openbelt CLI, else the API token it came with,
 * else the MCP client's own name; for a connection call, made by an app, whose token it ran with (none when refused before
 * it ran); for an app function run, how it was triggered.
 */
const callerOf = (
  event: WorkspaceEvent,
): { readonly mark: SafeHtml; readonly name: string } | undefined => {
  if (event.source === "connections") {
    const runsAs = runsAsLabel(event.client)

    return runsAs === undefined ? undefined : { mark: icon("key"), name: runsAs }
  }

  if (event.source === "functions") return triggerCaller(event.client)

  if (event.client === "page") return { mark: icon("user"), name: "Browser" }

  const client = event.client || "Unknown client"
  const agent = agentOf(client)

  if (agent !== undefined)
    return {
      mark: agent.id === "openbelt-cli" ? icon("terminal") : rawHtml(agent.mark),
      name: agent.name,
    }

  if (event.token !== "") return { mark: icon("key"), name: `Token "${event.token}"` }

  if (event.client === "api") return { mark: icon("key"), name: "HTTP API" }

  return { mark: icon("bot"), name: client }
}

/** Reusable Activity controls, stacked calls chart, and expandable events table; pairs with EVENTS_SCRIPT. */
export const eventsFeed = (data: EventsData, options: EventsFeedOptions): SafeHtml => {
  const { shown } = data

  const href = (page: number) =>
    eventsHref(options.basePath, shown, options.filters, { page: String(page) })

  type FilterSpec = {
    readonly name: EventFilterField
    readonly label: string
    readonly glyph: Parameters<typeof icon>[0]
    readonly values: ReadonlyArray<readonly [string, string]>
  }

  const allFields: ReadonlyArray<FilterSpec> = [
    {
      name: "person",
      label: "Person",
      glyph: "users",
      values: data.people.map((value) => [value, value] as const),
    },
    {
      name: "tool",
      label: "Tool",
      glyph: "settings",
      values: data.tools.map((value) => [value, value] as const),
    },
    {
      name: "app",
      label: "App",
      glyph: "grid",
      values: data.apps.map((value) => [value, value] as const),
    },
    {
      name: "agent",
      label: "Agent",
      glyph: "bot",
      values: data.agents.filter((value) => value !== "").map((value) => [value, value] as const),
    },
    {
      name: "outcome",
      label: "Result",
      glyph: "circleCheck",
      values: [
        ["ok", "Success"],
        ["errors", "Errors"],
        ["refused", "Refused"],
      ],
    },
    {
      name: "source",
      label: "Source",
      glyph: "plug",
      values: [
        ["tools", "OpenBelt tools"],
        ["connections", "Connections"],
        ["functions", "App functions"],
      ],
    },
  ]

  const fieldByName = new Map(allFields.map((field) => [field.name, field] as const))

  const fields = options.filters.flatMap((name) => {
    const field = fieldByName.get(name)

    return field === undefined ? [] : [field]
  })

  const filterHref = (name: EventFilterField, value: string) =>
    eventsHref(options.basePath, shown, options.filters, { [name]: value, page: "0" })

  const pickers = fields.map(({ name, label, glyph, values }) => {
    const picked = [
      ...new Map([
        ...values,
        ...(shown[name] === "" || shown[name] === "all"
          ? []
          : [
              [
                shown[name],
                values.find(([value]) => value === shown[name])?.[1] ?? shown[name],
              ] as const,
            ]),
      ]).entries(),
    ]
      .filter(([value]) => value !== "")
      .toSorted((a, b) => a[1].localeCompare(b[1]))

    return html`<details class="event-filter" data-filter="${name}">
      <summary class="input">${icon(glyph)}${label}${icon("chevronDown")}</summary>
      <div class="event-picker">
        <label class="visually-hidden" for="filter-${name}">Search ${label.toLowerCase()}</label
        ><input
          class="input"
          id="filter-${name}"
          type="search"
          placeholder="Search ${label.toLowerCase()}…"
          autocomplete="off"
        />
        <div class="event-values">
          ${picked.map(([value, text]) => html`<a href="${filterHref(name, value)}" ${shown[name] === value ? html` aria-current="true"` : ""}>${text}</a>`)}
        </div>
        <span class="small" data-filter-count></span>
      </div>
    </details>`
  })

  const chips = fields.flatMap(({ name, label, values }) => {
    if (shown[name] === "" || shown[name] === "all") return []

    const selectedLabel = values.find(([value]) => value === shown[name])?.[1] ?? shown[name]

    return [
      html`<a
        class="btn event-chip"
        href="${filterHref(name, name === "source" || name === "outcome" ? "all" : "")}"
        aria-label="Remove ${label} ${selectedLabel}"
        ><span class="muted">${label}</span>${selectedLabel}${icon("x")}</a
      >`,
    ]
  })

  const hasApp = options.columns.includes("app")
  const hasPerson = options.columns.includes("person")
  const hasClient = options.columns.includes("client")
  const showPreview = options.inlinePreview === true

  const feedClass = `event-feed${hasApp && !hasPerson && !hasClient ? " cols-app" : ""}${showPreview ? " with-preview" : ""}`

  const rows = data.events.map((event) => {
    const ok = event.outcome === "ok"
    const refused = event.outcome === "refused"

    const state = ok
      ? "Success"
      : refused
        ? "Refused"
        : event.outcome === "invalid"
          ? "Invalid"
          : event.outcome === "defect"
            ? "Internal error"
            : "Failed"

    const letters = emailInitials(event.person)

    const tool = event.source === "tools"
    const fnRun = event.source === "functions"
    const via = event.client || "Unknown client"
    const caller = callerOf(event)
    const connection = event.tool.split(".")[0] ?? event.tool
    const preview = showPreview ? eventPreview(event) : null
    const runId = event.runId ?? ""
    const env = event.env ?? ""
    const reads = event.reads ?? 0
    const writes = event.writes ?? 0

    const duration =
      event.ms >= 1000
        ? `${(event.ms / 1000).toFixed(1)} s`
        : `${event.ms.toLocaleString("en-US")} ms`

    const subPrimary = hasApp && event.app !== "" ? event.app : preview !== null ? preview.text : ""

    const subClient = hasClient && caller !== undefined ? caller.name : ""

    const traceHref = eventsHref(options.basePath, shown, options.filters, {
      q: event.trace,
      person: "",
      tool: "",
      app: "",
      agent: "",
      outcome: "all",
      source: "all",
      page: "0",
    })

    const canFilterApp = options.filters.includes("app")
    const canFilterPerson = options.filters.includes("person")
    const canFilterAgent = options.filters.includes("agent")

    return html`<li
      class="event"
      data-trace="${event.trace}"
      ${fnRun && runId !== "" ? html`data-run-app="${event.app}" data-run-id="${runId}"` : ""}
    >
      <details>
        <summary>
          <span
            class="event-action"
            title="${tool ? "OpenBelt tool" : fnRun ? "App function" : `${connection} connection`}"
            >${
              tool
                ? LOGO_MARK
                : fnRun
                  ? html`<span class="fn-mark" aria-hidden="true">${icon("activity")}</span>`
                  : markHtml({ connection }, connection, undefined)
            }<code>${event.tool}</code>${
              env === ""
                ? ""
                : html`<span class="event-env" title="Preview environment">${env}</span>`
            }${
              preview === null
                ? ""
                : html`<span class="event-preview${preview.warn ? " is-err" : ""}"
                    >${preview.text}</span
                  >`
            }</span
          >${
            hasApp
              ? html`<span class="event-app"
                  >${event.app === "" ? html`<span class="event-none" aria-label="No app">–</span>` : html`<span class="agent-mark" aria-hidden="true">${icon("grid")}</span><span>${event.app}</span>`}</span
                >`
              : ""
          }${
            hasPerson
              ? html`<span class="event-person"
                  >${
                    event.person === ""
                      ? html`<span class="event-none" aria-label="Background">–</span>`
                      : html`<span
                            class="avatar avatar-sm"
                            style="${tintStyle(event.person)}"
                            aria-hidden="true"
                            >${letters}</span
                          ><span>${event.person}</span>`
                  }</span
                >`
              : ""
          }${
            hasClient
              ? html`<span class="event-client" ${tool ? html` title="${via}"` : ""}
                  >${caller === undefined ? "" : html`<span class="agent-mark" aria-hidden="true">${caller.mark}</span><span>${caller.name}</span>`}</span
                >`
              : ""
          }${
            subPrimary === "" && subClient === ""
              ? ""
              : html`<span class="event-sub"
                  >${subPrimary === "" ? "" : html`<span>${subPrimary}</span>`}${subClient === "" ? "" : html`<span>${subClient}</span>`}</span
                >`
          }<span class="state ${ok ? "is-success" : refused ? "is-warning" : "is-error"}"
            >${state}</span
          ><span class="event-duration num${event.ms >= 1000 ? " is-slow" : ""}">${duration}</span
          ><time class="event-when num" datetime="${event.at}" title="${moment(event.at)}"
            >${since(event.at)}</time
          >${icon("chevronDown")}
        </summary>
        <div class="event-detail">
          <dl>
            ${
              hasPerson
                ? html`<div>
                    <dt>Person</dt>
                    <dd>
                      ${
                        event.person === ""
                          ? html`<span class="muted">Background</span>`
                          : canFilterPerson
                            ? html`<a href="${filterHref("person", event.person)}"
                                >${event.person}</a
                              >`
                            : event.person
                      }
                    </dd>
                  </div>`
                : ""
            }${
              tool
                ? html`<div>
                      <dt>Client</dt>
                      <dd>${via}</dd>
                    </div>
                    ${
                      event.token === ""
                        ? ""
                        : html`<div>
                            <dt>Token</dt>
                            <dd>${event.token}</dd>
                          </div>`
                    }`
                : fnRun && caller !== undefined
                  ? html`<div>
                      <dt>Trigger</dt>
                      <dd>
                        ${
                          canFilterAgent
                            ? html`<a href="${filterHref("agent", caller.name)}">${caller.name}</a>`
                            : caller.name
                        }
                      </dd>
                    </div>`
                  : caller === undefined
                    ? ""
                    : html`<div>
                        <dt>Runs as</dt>
                        <dd>${caller.name}</dd>
                      </div>`
            }${
              event.app === ""
                ? ""
                : html`<div>
                    <dt>App</dt>
                    <dd class="event-app-links">
                      ${
                        canFilterApp
                          ? html`<a href="${filterHref("app", event.app)}">${event.app}</a>`
                          : event.app
                      }
                      <a
                        class="event-open-app"
                        href="${launchPath(event.app)}"
                        title="Open ${event.app}"
                        aria-label="Open ${event.app}"
                        >${icon("externalLink")}</a
                      >
                    </dd>
                  </div>`
            }${
              env === ""
                ? ""
                : html`<div>
                    <dt>Preview environment</dt>
                    <dd><code>${env}</code></dd>
                  </div>`
            }${
              fnRun
                ? html`<div>
                    <dt>Data</dt>
                    <dd>
                      ${reads.toLocaleString("en-US")} ${reads === 1 ? "read" : "reads"} ·
                      ${writes.toLocaleString("en-US")} ${writes === 1 ? "write" : "writes"}
                    </dd>
                  </div>`
                : ""
            }
            <div>
              <dt>When</dt>
              <dd>${moment(event.at)}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd><span>${event.ms.toLocaleString("en-US")} ms</span></dd>
            </div>
            ${
              runId === ""
                ? ""
                : html`<div>
                    <dt>Run</dt>
                    <dd><code>${runId}</code></dd>
                  </div>`
            }
            <div>
              <dt>Trace</dt>
              <dd>
                <a href="${traceHref}" title="Show every event in this trace"
                  ><code>${event.trace}</code></a
                >
              </dd>
            </div>
          </dl>
          ${
            event.error === ""
              ? ""
              : html`<div class="is-error" data-run-error>
                  <h3>${fnRun ? "Error" : "Reason"}</h3>
                  <pre>${event.error}</pre>
                </div>`
          }${
            event.args === ""
              ? ""
              : html`<div>
                  <h3>Arguments</h3>
                  <pre>${event.args}</pre>
                </div>`
          }${
            fnRun && runId !== ""
              ? html`<div class="event-run-more" data-run-more>
                  <p class="small muted">Loading run details…</p>
                </div>`
              : ""
          }
        </div>
      </details>
    </li>`
  })

  const chart = eventsChart(data, options, filterHref)

  return html`<div class="event-controls">
      <div class="event-bar">
        <form class="find event-search" method="get" action="${options.basePath}">
          ${icon("search")}<label class="visually-hidden" for="event-query">Search events</label
          ><input
            class="input"
            id="event-query"
            type="search"
            name="q"
            value="${shown.q}"
            placeholder="${options.searchPlaceholder ?? "Search tools, apps…"}"
            aria-label="Search events"
          />${[...fields.map(({ name }) => [name, shown[name]] as const), ["split", shown.split] as const, ["range", shown.range] as const].map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}" />`)}
        </form>
        <div class="event-shortcuts">${pickers}</div>
        <span class="event-count"
          >${data.total.toLocaleString("en-US")} matching
          ${data.total === 1 ? "event" : "events"}</span
        >
      </div>
      <div class="event-chips">
        ${chips}${chips.length === 0 && shown.q === "" ? "" : html`<a class="btn btn-ghost" href="${options.basePath}">Clear</a>`}
      </div>
    </div>
    ${chart}
    <section class="${feedClass}" aria-label="Events">
      ${
        rows.length === 0
          ? html`<div class="event-empty">
              ${headingHtml("h2", "No matching events", sub("Try another search or clear the filters."))}
            </div>`
          : html`<div class="event-cols" aria-hidden="true">
                <span>Event</span
                >${hasApp ? html`<span>App</span>` : ""}${hasPerson ? html`<span>Person</span>` : ""}${hasClient ? html`<span>Client</span>` : ""}<span
                  >Result</span
                ><span class="num">Duration</span><span class="num">When</span><span></span>
              </div>
              <ol class="event-list">
                ${rows}
              </ol>`
      }
      <div class="event-footer">
        <span class="small"
          >${data.total === 0 ? "0" : `${(shown.page * 50 + 1).toLocaleString("en-US")}–${Math.min((shown.page + 1) * 50, data.total).toLocaleString("en-US")}`}
          of ${data.total.toLocaleString("en-US")}</span
        >
        <div class="actions">
          ${shown.page === 0 ? "" : html`<a class="btn btn-secondary" href="${href(shown.page - 1)}">Previous</a>`}${(shown.page + 1) * 50 >= data.total ? "" : html`<a class="btn btn-secondary" href="${href(shown.page + 1)}">Next</a>`}
        </div>
      </div>
    </section>`
}

export const eventsPage = (
  workspace: string,
  top: SettingsTop,
  data: EventsData,
  notice: Notice | null,
) => {
  const refreshHref = eventsHref(ADMIN_FEED.basePath, data.shown, ADMIN_FEED.filters)

  const body = html`${saidHtml(notice, "")}${eventsFeed(data, ADMIN_FEED)}`

  // Nothing ever happened: no search, filters, count or pages to work, just the page's empty state.
  const none = html`<div class="top">
      <div class="head"><h1>Activity</h1></div>
      ${saidHtml(notice, "")}
    </div>
    <section class="empty boxed">
      ${tiles(icon("activity"))}<b>No events yet</b>
      <p>Every tool call, connection call and app function run shows here.</p>
    </section>`

  return shell(
    workspace,
    top,
    "admin",
    "events",
    data.retained === 0 ? none : body,
    refreshHref,
    EVENTS_SCRIPT,
    data.retained === 0
      ? undefined
      : html`<a class="btn btn-secondary" href="${refreshHref}">Refresh</a>`,
  )
}
