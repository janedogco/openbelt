import * as Match from "effect/Match"
import eventsScriptSource from "../client/pages-events.browser.js" with { type: "text" }
import { agentOf } from "../agents.ts"
import { tintStyle } from "../colors.ts"
import type { EventsChart, EventsData, WorkspaceEvent } from "../events.ts"
import { headingHtml, icon, LOGO_MARK, sub, tiles } from "../home.ts"
import { html, rawHtml, type SafeHtml } from "../html.ts"
import { shell } from "./layout.ts"
import { markHtml, moment, saidHtml, since } from "./shared.ts"
import type { Notice, SettingsTop } from "./types.ts"

const EVENTS_SCRIPT = eventsScriptSource

const chartTop = (tallest: number) => {
  if (tallest <= 4) return 4

  const step = 10 ** Math.floor(Math.log10(tallest))
  const ratio = tallest / step

  return (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 4 ? 4 : ratio <= 5 ? 5 : 10) * step
}

/**
 * Activity's chart: the matching calls over 24 hours or 7 days, stacked by the top 4 apps, people or agents and the rest. Each
 * bar carries its numbers (data-n) for the tooltip; the page's script writes the times in the viewer's own time zone.
 */
const eventsChart = (
  data: EventsData,
  filterHref: (name: "app" | "person" | "agent", value: string) => string,
): SafeHtml => {
  const { chart, shown } = data

  const chartHref = (change: Partial<Record<"split" | "range", string>>) =>
    `/admin/events?${new URLSearchParams({ ...shown, ...change, page: "0" }).toString()}`

  const named = (series: EventsChart["series"][number]) =>
    series.other
      ? "Other"
      : series.value !== ""
        ? series.value
        : shown.split === "app"
          ? "No app"
          : shown.split === "agent"
            ? "Connection calls"
            : "Unknown"

  const legend = chart.series.map((series) => {
    const inner = html`<i class="chart-sw" data-tone="${series.tone}"></i
      ><span class="lg-name">${named(series)}</span
      ><span class="lg-n">${series.calls.toLocaleString("en-US")}</span>`

    return series.other || series.value === "" || shown[shown.split] === series.value
      ? html`<span class="lg-i" data-tone="${series.tone}">${inner}</span>`
      : html`<a
          class="lg-i"
          data-tone="${series.tone}"
          href="${filterHref(shown.split, series.value)}"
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
    options: ReadonlyArray<readonly [string, string]>,
  ): SafeHtml =>
    html`<nav class="seg" aria-label="${label}">
      ${options.map(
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
  >
    <div class="chart-head">
      <h2>Calls <small>${chart.calls.toLocaleString("en-US")} in the last ${span}</small></h2>
      ${seg("range", "Time", [
        ["24h", "24 h"],
        ["7d", "7 d"],
      ])}
    </div>
    <div class="chart-sub">
      ${seg("split", "Split by", [
        ["app", "App"],
        ["person", "Person"],
        ["agent", "Agent"],
      ])}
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

/**
 * Who made an event, with its mark: a person on a page, a named agent or the openbelt CLI, else the API token it came with,
 * else the MCP client's own name; for a connection call, made by an app, whose token it ran with (none when refused before
 * it ran).
 */
const callerOf = (
  event: WorkspaceEvent,
): { readonly mark: SafeHtml; readonly name: string } | undefined => {
  if (event.source === "connections") {
    const runsAs = runsAsLabel(event.client)

    return runsAs === undefined ? undefined : { mark: icon("key"), name: runsAs }
  }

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

export const eventsPage = (
  workspace: string,
  top: SettingsTop,
  data: EventsData,
  notice: Notice | null,
) => {
  const { shown } = data

  const href = (page: number) =>
    `/admin/events?${new URLSearchParams({ ...shown, page: String(page) }).toString()}`

  const fields = [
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
      ],
    },
  ] as const

  const filterHref = (name: (typeof fields)[number]["name"], value: string) =>
    `/admin/events?${new URLSearchParams({ ...shown, [name]: value, page: "0" }).toString()}`

  const pickers = fields.map(({ name, label, glyph, values }) => {
    const options = [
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
      <summary class="btn btn-secondary">${icon(glyph)}${label}</summary>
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
          ${options.map(([value, text]) => html`<a href="${filterHref(name, value)}" ${shown[name] === value ? html` aria-current="true"` : ""}>${text}</a>`)}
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
        class="btn btn-secondary event-chip"
        href="${filterHref(name, name === "source" || name === "outcome" ? "all" : "")}"
        aria-label="Remove ${label} ${selectedLabel}"
        ><span class="muted">${label}</span>${selectedLabel}${icon("x")}</a
      >`,
    ]
  })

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
    const via = event.client || "Unknown client"
    const caller = callerOf(event)
    const connection = event.tool.split(".")[0] ?? event.tool

    const duration =
      event.ms >= 1000
        ? `${(event.ms / 1000).toFixed(1)} s`
        : `${event.ms.toLocaleString("en-US")} ms`

    return html`<li class="event" data-trace="${event.trace}">
      <details>
        <summary>
          <span class="event-action" title="${tool ? "OpenBelt tool" : `${connection} connection`}"
            >${tool ? LOGO_MARK : markHtml({ connection }, connection, undefined)}<code
              >${event.tool}</code
            ></span
          ><span class="event-app"
            >${event.app === "" ? html`<span class="event-none" aria-label="No app">–</span>` : html`<span class="agent-mark" aria-hidden="true">${icon("grid")}</span><span>${event.app}</span>`}</span
          ><span class="event-person"
            ><span class="avatar avatar-sm" style="${tintStyle(event.person)}" aria-hidden="true"
              >${letters}</span
            ><span>${event.person}</span></span
          ><span class="event-client" ${tool ? html` title="${via}"` : ""}
            >${caller === undefined ? "" : html`<span class="agent-mark" aria-hidden="true">${caller.mark}</span><span>${caller.name}</span>`}</span
          >${event.app === "" && caller === undefined ? "" : html`<span class="event-sub">${event.app === "" ? "" : html`<span>${event.app}</span>`}${caller === undefined ? "" : html`<span>${caller.name}</span>`}</span>`}<span
            class="state ${ok ? "is-success" : refused ? "is-warning" : "is-error"}"
            >${state}</span
          ><span class="event-duration num${event.ms >= 1000 ? " is-slow" : ""}">${duration}</span
          ><time class="event-when num" datetime="${event.at}" title="${moment(event.at)}"
            >${since(event.at)}</time
          >${icon("chevronDown")}
        </summary>
        <div class="event-detail">
          <dl>
            <div>
              <dt>Person</dt>
              <dd>${event.person}</dd>
            </div>
            ${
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
                    <dd>${event.app}</dd>
                  </div>`
            }
            <div>
              <dt>When</dt>
              <dd>${moment(event.at)}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd><span>${event.ms.toLocaleString("en-US")} ms</span></dd>
            </div>
            <div>
              <dt>Trace</dt>
              <dd><code>${event.trace}</code></dd>
            </div>
          </dl>
          ${
            event.error === ""
              ? ""
              : html`<div class="is-error">
                  <h3>Reason</h3>
                  <pre>${event.error}</pre>
                </div>`
          }${
            event.args === ""
              ? ""
              : html`<div>
                  <h3>Arguments</h3>
                  <pre>${event.args}</pre>
                </div>`
          }
        </div>
      </details>
    </li>`
  })

  const chart = eventsChart(data, filterHref)

  const body = html`<div class="top">
      <div class="head head-act">
        <h1>Activity</h1>
        <div class="actions">
          <a class="btn btn-secondary" href="${href(shown.page)}">Refresh</a>
        </div>
      </div>
      ${saidHtml(notice, "")}
    </div>
    <div class="event-controls">
      <div class="event-bar">
        <form class="find event-search" method="get" action="/admin/events">
          ${icon("search")}<label class="visually-hidden" for="event-query">Search events</label
          ><input
            class="input"
            id="event-query"
            type="search"
            name="q"
            value="${shown.q}"
            placeholder="Search tools, people, apps…"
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
        ${chips}${chips.length === 0 && shown.q === "" ? "" : html`<a class="btn btn-ghost" href="/_settings/events">Clear</a>`}
      </div>
    </div>
    ${chart}
    <section class="event-feed" aria-label="Events">
      ${
        rows.length === 0
          ? html`<div class="event-empty">
              ${headingHtml("h2", "No matching events", sub("Try another search or clear the filters."))}
            </div>`
          : html`<div class="event-cols" aria-hidden="true">
                <span>Event</span><span>App</span><span>Person</span><span>Client</span
                ><span>Result</span><span class="num">Duration</span><span class="num">When</span
                ><span></span>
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
    </section> `

  // Nothing ever happened: no search, filters, count or pages to work, just the page's empty state.
  const none = html`<div class="top">
      <div class="head"><h1>Activity</h1></div>
      ${saidHtml(notice, "")}
    </div>
    <section class="empty boxed">
      ${tiles(icon("activity"))}<b>No events yet</b>
      <p>Every tool call your agents make shows here.</p>
    </section>`

  return shell(
    workspace,
    top,
    "admin",
    "events",
    data.retained === 0 ? none : body,
    href(shown.page),
    EVENTS_SCRIPT,
  )
}
