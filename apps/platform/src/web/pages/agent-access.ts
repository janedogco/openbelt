import scriptSource from "@openbelt/client/pages-agent-access.browser.js" with { type: "text" }
import * as Match from "effect/Match"
import {
  type Choice,
  choiceOf,
  type ToolInfo,
  toolInfoOf,
  toolsOn,
} from "../../objects/workspace/agent-grants.ts"
import type { EventSplit, EventsData } from "../../activity/events.ts"
import { connectionLabel, headingHtml, icon, sub, tiles, toolSaid } from "../home/index.ts"
import { html, rawHtml, type SafeHtml } from "../ui/html.ts"
import {
  type AgentLevel,
  AgentLevel as Levels,
  type ConnectionView,
  grantFor,
  LEVELS,
  onApps,
} from "@openbelt/model"
import { DEVICE_HOST, type SignedIn } from "../../auth/oauth.ts"
import {
  EVENTS_SCRIPT,
  eventsFeed,
  eventsHref,
  type EventFilterField,
  type EventsFeedOptions,
} from "./events.ts"
import { shell } from "./layout.ts"
import {
  agentMarkHtml,
  ago,
  crumbs,
  form,
  isLoopback,
  markHtml,
  navOf,
  saidHtml,
} from "./shared.ts"
import type { AccountData, Notice, SettingsTop } from "./types.ts"

export const AGENT_EVENT_SPLITS: ReadonlyArray<EventSplit> = ["app", "tool", "outcome"]

const AGENT_EVENT_FILTERS: ReadonlyArray<EventFilterField> = ["tool", "app", "outcome"]

/**
 * One agent signed in as you, at /agents/<id> and the pages under it: what it may use (its apps, at a level, and each connection,
 * down to its tools), what it did, and Sign out. Each choice saves as it's made.
 */
export type AgentView =
  | { readonly kind: "agent" }
  | { readonly kind: "activity" }
  | { readonly kind: "apps" }
  | { readonly kind: "pick"; readonly q: string; readonly show: PickShow }
  | { readonly kind: "connections" }
  | { readonly kind: "connection"; readonly name: string }
  | { readonly kind: "tools"; readonly name: string }

/** An app the person could let an agent use, as its pages show it. */
/** Which apps Pick apps lists: all of them, the ones the agent has on, or the person's own. */
export type PickShow = "all" | "on" | "yours"

export type PickedApp = {
  readonly name: string
  readonly color: string
  readonly icon: string | null
  readonly mine: boolean
}

const SHOWN = 3

const svg = (paths: string) =>
  rawHtml(`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`)

const BAN = svg(`<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>`)

const SLIDERS = svg(
  `<path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/>`,
)

const LEVEL_ICONS: Readonly<Record<AgentLevel, SafeHtml>> = {
  look: icon("eye"),
  draft: icon("fileText"),
  live: icon("pencil"),
  all: icon("key"),
}

const LEVEL_LINES: Readonly<Record<AgentLevel, string>> = {
  look: "It sees apps, their code and their data",
  draft: "It edits drafts. People see nothing until you publish",
  live: "It also publishes, and edits records",
  all: "It also sets secrets, and edits people and connections",
}

const CHOICE_NAMES: Readonly<Record<Choice, string>> = {
  off: "Off",
  read: "Read only",
  all: "Read and edit",
  custom: "Custom",
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

const count = (n: number) => n.toLocaleString("en-US")

const base = (g: SignedIn) => `/agents/${encodeURIComponent(g.id)}`

/** Where an agent signed in: on this computer, with a sign-in code in a terminal, or from its own web address. */
const signedInFrom = (g: SignedIn): SafeHtml =>
  isLoopback(g.redirectHost)
    ? html`On this computer`
    : g.redirectHost === DEVICE_HOST
      ? html`With a sign-in code`
      : html`From <code>${g.redirectHost}</code>`

/** A row that opens a page: its name, a line under it, what it holds as small tiles, and a chevron. */
const linkRow = (href: string, name: string, line: string, marks: SafeHtml = html``): SafeHtml =>
  html`<a class="crow" href="${href}"
    ><span class="name"><b>${name}</b><small>${line}</small></span
    >${marks}${icon("chevronRight")}</a
  >`

/** The first SHOWN names, then "+N more"; the tiles the same, then a "+N" tile. Screen readers hear every name. */
const summary = (names: ReadonlyArray<string>, tile: (name: string) => SafeHtml) => {
  const rest = names.length - SHOWN

  return {
    line:
      names.length === 0
        ? "None"
        : `${names.slice(0, SHOWN).join(", ")}${rest > 0 ? ` +${count(rest)} more` : ""}`,
    tiles:
      names.length === 0
        ? html``
        : html`<span class="marks" role="img" aria-label="${names.join(", ")}"
            >${names.slice(0, SHOWN).map(tile)}${rest > 0 ? html`<span class="mark more">+${count(rest)}</span>` : ""}</span
          >`,
  }
}

const appTile = (app: PickedApp | undefined, name: string): SafeHtml =>
  html`<span class="app-tile" style="--tile:${app?.color ?? "#71717a"}" aria-hidden="true"
    >${app?.icon === null || app === undefined ? name.charAt(0) : rawHtml(app.icon)}</span
  >`

/** The apps an agent may use, by name: every one the person can use, the ones they own, or the ones picked. */
const appsOf = (g: SignedIn, apps: ReadonlyArray<PickedApp>) =>
  onApps(g.apps, {
    every: () => apps.map((a) => a.name),
    yours: () => apps.flatMap((a) => (a.mine ? [a.name] : [])),
    some: (names) => [...names],
  })

/** The connections an agent may use (any but Off), in the order the person's Connections lists them. */
const connectionsOn = (g: SignedIn, views: ReadonlyArray<ConnectionView>) =>
  views.filter((v) => grantFor(g.connections, g.level, v.connection) !== "off")

/** A form that saves itself when one of its radios changes (client/pages-agent-access.browser.js). */
const autosave = (
  action: Parameters<typeof form>[0],
  formToken: string,
  hidden: Readonly<Record<string, string>>,
  inner: SafeHtml,
) => form(action, formToken, hidden, inner, "autosave")

/** One choice of a few: a radio, an icon on a tile, its name and a line on it (the kit's .choices). */
const choiceRow = (
  name: string,
  value: string,
  checked: boolean,
  title: string,
  line: string,
  glyph: SafeHtml,
): SafeHtml =>
  html`<label
    ><input type="radio" name="${name}" value="${value}" ${checked ? html` checked` : ""} /><span
      class="choice-ic"
      >${glyph}</span
    ><span><b>${title}</b><span>${line}</span></span></label
  >`

const chip = (show: string, label: string, n: number, pressed = false): SafeHtml =>
  html`<button type="button" data-show="${show}" aria-pressed="${pressed ? "true" : "false"}">
    ${label}<span class="tn">${n}</span>
  </button>`

const findBar = (placeholder: string, chips: SafeHtml): SafeHtml =>
  html`<div class="tbar">
    <label class="find"
      >${icon("search")}<input
        class="input"
        type="search"
        data-q
        placeholder="${placeholder}"
        autocomplete="off"
        aria-label="${placeholder}"
    /></label>
    <div class="chips" role="group" aria-label="Show">${chips}</div>
  </div>`

/** The agent's page: its apps and its connections (each a row to its page), Activity, and Sign out. */
const agentBody = (
  g: SignedIn,
  data: AccountData,
  apps: ReadonlyArray<PickedApp>,
  formToken: string,
): SafeHtml => {
  const byName = new Map(apps.map((a) => [a.name, a]))
  const appsShown = summary(appsOf(g, apps), (name) => appTile(byName.get(name), name))

  const on = connectionsOn(g, data.connections)

  const connectionsShown = summary(
    on.map((v) => connectionLabel(v.connection)),
    (label) => {
      const view = on.find((v) => connectionLabel(v.connection) === label)

      return view === undefined ? html`` : markHtml(view, label, data.icons[view.connection])
    },
  )

  return html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [g.clientName, null],
      ])}
      <div class="head head-act">
        <div class="pp-head">
          ${agentMarkHtml(g.clientName, icon("bot"))}
          <div>
            ${headingHtml("h1", g.clientName, sub(html`${signedInFrom(g)} · used ${ago(g.used)}`))}
          </div>
        </div>
        ${form("signins/revoke", formToken, { id: g.id, name: g.clientName }, html`<button class="btn btn-secondary" type="submit">${icon("logOut")}Sign out</button>`, "")}
      </div>
    </div>
    <section id="access">
      <header class="sect"><h2>Access</h2></header>
      <div class="list">
        ${linkRow(`${base(g)}/apps`, "Apps", appsShown.line, appsShown.tiles)}${linkRow(
          `${base(g)}/connections`,
          "Connections",
          connectionsShown.line,
          connectionsShown.tiles,
        )}
      </div>
    </section>
    <section id="activity">
      <div class="list">${linkRow(`${base(g)}/activity`, "Activity", `Used ${ago(g.used)}`)}</div>
    </section>`
}

/** Apps: what it can do, which apps, and under Some apps a row to pick them. */
const appsBody = (g: SignedIn, apps: ReadonlyArray<PickedApp>, formToken: string): SafeHtml => {
  const kind = onApps(g.apps, {
    every: () => "every" as const,
    yours: () => "yours" as const,
    some: () => "some" as const,
  })

  const now = appsOf(g, apps)

  return html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [g.clientName, base(g)],
        ["Apps", null],
      ])}
      <div class="head"><h1>Apps</h1></div>
    </div>
    ${autosave(
      "signins/change",
      formToken,
      // Its picks when it has some; else picking Some apps starts from the person's own (the server finds them: no list of
      // every app rides in the form).
      {
        id: g.id,
        return: `${base(g)}/apps`,
        picked: kind === "some" ? now.join("\n") : "",
        start: kind,
      },
      html`<section class="agent-apps">
        <fieldset class="field">
          <legend>What it can do</legend>
          <div class="choices with-icons">
            ${Levels.literals.map((level) =>
              choiceRow(
                "level",
                level,
                level === g.level,
                level === "draft" ? "Drafts" : LEVELS[level].name,
                LEVEL_LINES[level],
                LEVEL_ICONS[level],
              ),
            )}
          </div>
        </fieldset>
        <fieldset class="field">
          <legend>Which apps</legend>
          <div class="choices with-icons">
            ${choiceRow("apps", "every", kind === "every", "Every app", `All ${count(apps.length)}, and ones made later`, icon("grid"))}${choiceRow(
              "apps",
              "yours",
              kind === "yours",
              "Your apps",
              `Your ${count(apps.filter((a) => a.mine).length)}, and ones you make later`,
              icon("user"),
            )}${choiceRow("apps", "some", kind === "some", "Some apps", "You pick them", icon("list"))}
          </div>
        </fieldset>
        ${
          kind === "some"
            ? html`<div class="list">
                ${linkRow(`${base(g)}/apps/pick`, "Apps", `${count(now.length)} of ${count(apps.length)} on`)}
              </div>`
            : ""
        }
      </section>`,
    )}`
}

/** How many apps Pick apps lists at once: a search finds the rest. */
const PICK_ROWS = 200

/** Pick apps: Find an app and All / On / Yours (asked of the server, so it holds however many apps), a switch per app, A to Z. */
const pickBody = (
  g: SignedIn,
  apps: ReadonlyArray<PickedApp>,
  ask: { readonly q: string; readonly show: PickShow },
  formToken: string,
): SafeHtml => {
  const picked = new Set(appsOf(g, apps))
  const some = Array.isArray(g.apps)
  const q = ask.q.trim().toLowerCase()

  const here = (show: PickShow) => {
    const params = new URLSearchParams({ show })

    if (q !== "") params.set("q", ask.q)

    return `${base(g)}/apps/pick?${params.toString()}`
  }

  const matching = apps
    .filter(
      (a) =>
        (ask.show === "all" || (ask.show === "on" ? picked.has(a.name) : a.mine)) &&
        (q === "" || a.name.includes(q)),
    )
    .toSorted((a, b) => a.name.localeCompare(b.name))

  const shown = matching.slice(0, PICK_ROWS)

  const link = (show: PickShow, label: string, n: number) =>
    html`<a href="${here(show)}" ${show === ask.show ? html` aria-current="true"` : ""}
      >${label}<span class="tn">${count(n)}</span></a
    >`

  return html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [g.clientName, base(g)],
        ["Apps", `${base(g)}/apps`],
        ["Pick apps", null],
      ])}
      <div class="head">
        ${headingHtml("h1", "Pick apps", sub(`${count(picked.size)} of ${count(apps.length)} on`))}
      </div>
    </div>
    ${
      some
        ? ""
        : html`<p class="muted">
            It uses ${g.apps === "every" ? "every app" : "your apps"}. Pick Some apps on
            <a href="${base(g)}/apps">Apps</a> to choose them one by one.
          </p>`
    }
    <section id="agent-pick" class="agent-list">
      <div class="tbar">
        <form class="find" method="get" action="${base(g)}/apps/pick" role="search">
          ${icon("search")}<input
            class="input"
            type="search"
            name="q"
            value="${ask.q}"
            placeholder="Find an app"
            autocomplete="off"
            aria-label="Find an app"
          /><input type="hidden" name="show" value="${ask.show}" />
        </form>
        <nav class="chips" aria-label="Show">
          ${link("all", "All", apps.length)}${link("on", "On", picked.size)}${link("yours", "Yours", apps.filter((a) => a.mine).length)}
        </nav>
      </div>
      ${
        matching.length === 0
          ? html`<p class="muted">No app matches.</p>`
          : html`<div class="list trows">
              ${shown.map(
                (a) =>
                  html`<div class="trow">
                    ${appTile(a, a.name)}
                    <div class="about"><span class="tname">${a.name}</span></div>
                    ${form(
                      "signins/app",
                      formToken,
                      {
                        id: g.id,
                        app: a.name,
                        on: picked.has(a.name) ? "false" : "true",
                        return: here(ask.show),
                      },
                      html`<button
                        class="switch"
                        type="submit"
                        role="switch"
                        aria-checked="${picked.has(a.name) ? "true" : "false"}"
                        aria-label="${a.name}"
                        ${some ? "" : html` disabled`}
                      ></button>`,
                      "",
                    )}
                  </div>`,
              )}
            </div>`
      }
      ${
        matching.length > shown.length
          ? html`<p class="muted">
              ${count(shown.length)} of ${count(matching.length)} shown. Search for more.
            </p>`
          : ""
      }
    </section>`
}

/** Connections: each one, with what the agent may do with it. */
const connectionsBody = (g: SignedIn, data: AccountData): SafeHtml =>
  html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [g.clientName, base(g)],
        ["Connections", null],
      ])}
      <div class="head"><h1>Connections</h1></div>
    </div>
    ${
      data.connections.length === 0
        ? html`<p class="muted">There are no connections you can use yet.</p>`
        : html`<section>
            <div class="list">
              ${data.connections.map((v) => {
                const grant = grantFor(g.connections, g.level, v.connection)
                const choice = choiceOf(grant)
                const label = connectionLabel(v.connection)

                return html`<a class="crow" href="${base(g)}/connections/${v.connection}"
                  >${markHtml(v, label, data.icons[v.connection])}<span class="name"
                    ><b>${label}</b
                    ><small
                      >${
                        choice === "custom"
                          ? `Custom · ${plural(toolsOn(grant, toolInfoOf(v)).size, "tool")}`
                          : CHOICE_NAMES[choice]
                      }</small
                    ></span
                  >${icon("chevronRight")}</a
                >`
              })}
            </div>
          </section>`
    }`

const counts = (tools: ReadonlyArray<ToolInfo>) => {
  const usable = tools.filter((t) => !t.disabled)

  return { usable: usable.length, reads: usable.filter((t) => t.read).length }
}

/** One connection: Off, Read only, Read and edit or Custom, and a row to its tools (but when it's off). */
const connectionBody = (
  g: SignedIn,
  data: AccountData,
  view: ConnectionView,
  formToken: string,
): SafeHtml => {
  const label = connectionLabel(view.connection)
  const tools = toolInfoOf(view)
  const grant = grantFor(g.connections, g.level, view.connection)
  const choice = choiceOf(grant)
  const n = counts(tools)
  const onNow = toolsOn(grant, tools).size

  return html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [g.clientName, base(g)],
        ["Connections", `${base(g)}/connections`],
        [label, null],
      ])}
      <div class="head connection-head">
        ${markHtml(view, label, data.icons[view.connection])}
        <h1>${label}</h1>
      </div>
    </div>
    ${autosave(
      "signins/connection",
      formToken,
      {
        id: g.id,
        connection: view.connection,
        return: `${base(g)}/connections/${view.connection}`,
      },
      html`<section class="agent-level">
        <fieldset class="field">
          <legend class="visually-hidden">What it can do</legend>
          <div class="choices with-icons">
            ${choiceRow("choice", "off", choice === "off", "Off", "No tools", BAN)}${choiceRow(
              "choice",
              "read",
              choice === "read",
              "Read only",
              plural(n.reads, "tool"),
              icon("eye"),
            )}${choiceRow("choice", "all", choice === "all", "Read and edit", plural(n.usable, "tool"), icon("pencil"))}${choiceRow(
              "choice",
              "custom",
              choice === "custom",
              "Custom",
              "Pick tools",
              SLIDERS,
            )}
          </div>
        </fieldset>
        ${
          choice === "off"
            ? ""
            : html`<div class="list">
                ${linkRow(`${base(g)}/connections/${view.connection}/tools`, "Tools", `${onNow} of ${n.usable} on`)}
              </div>`
        }
      </section>`,
    )}`
}

/** Tools: Read and Edit, A to Z, each with Turn all on (or off) and a switch per tool; an admin's disabled ones locked. */
const toolsBody = (
  g: SignedIn,
  data: AccountData,
  view: ConnectionView,
  formToken: string,
): SafeHtml => {
  const label = connectionLabel(view.connection)
  const tools = toolInfoOf(view)
  const grant = grantFor(g.connections, g.level, view.connection)
  const on = toolsOn(grant, tools)
  const n = counts(tools)
  const back = `${base(g)}/connections/${view.connection}/tools`

  const named = view.tools
    .map((t) => ({
      info: {
        name: t.tool.slice(view.connection.length + 1),
        read: t.readOnly,
        disabled: t.disabled,
      } satisfies ToolInfo,
      shown: toolSaid(t.tool, t.description).name,
    }))
    .toSorted((a, b) => a.shown.localeCompare(b.shown))

  const group = (kind: "read" | "edit", title: string) => {
    const its = named.filter((t) => t.info.read === (kind === "read"))
    const live = its.filter((t) => !t.info.disabled)
    const allOn = live.length > 0 && live.every((t) => on.has(t.info.name))

    return its.length === 0
      ? html``
      : html`<div class="tool-group" data-group="${kind}">
          <div class="tool-group-head">
            <h3>${title}</h3>
            ${
              live.length === 0
                ? ""
                : form(
                    "signins/tools",
                    formToken,
                    {
                      id: g.id,
                      connection: view.connection,
                      group: kind,
                      on: allOn ? "false" : "true",
                      return: back,
                    },
                    html`<button class="btn btn-ghost small" type="submit">
                      ${allOn ? "Turn all off" : "Turn all on"}
                    </button>`,
                    "",
                  )
            }
          </div>
          <div class="list trows">
            ${its.map(({ info, shown }) => {
              const isOn = !info.disabled && on.has(info.name)

              return html`<div
                class="trow${info.disabled ? " locked" : ""}"
                data-find="${`${info.name} ${shown}`.toLowerCase()}"
                data-off="${isOn ? "false" : "true"}"
              >
                <div class="about">
                  <span class="tname" title="${view.connection}.${info.name}">${shown}</span>${
                    info.disabled
                      ? html`<span class="small">${icon("lock")}Disabled by admin</span>`
                      : ""
                  }
                </div>
                ${form(
                  "signins/tool",
                  formToken,
                  {
                    id: g.id,
                    connection: view.connection,
                    tool: info.name,
                    on: isOn ? "false" : "true",
                    return: back,
                  },
                  html`<button
                    class="switch"
                    type="submit"
                    role="switch"
                    aria-checked="${isOn ? "true" : "false"}"
                    aria-label="${shown}"
                    ${info.disabled ? html` disabled` : ""}
                  ></button>`,
                  "",
                )}
              </div>`
            })}
          </div>
        </div>`
  }

  return html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [g.clientName, base(g)],
        ["Connections", `${base(g)}/connections`],
        [label, `${base(g)}/connections/${view.connection}`],
        ["Tools", null],
      ])}
      <div class="head tools-head">
        ${headingHtml(
          "h1",
          html`${markHtml(view, label, data.icons[view.connection])}${label}`,
          sub(html`<b>Tools</b> · ${CHOICE_NAMES[choiceOf(grant)]} · ${on.size} of ${n.usable} on`),
        )}
      </div>
    </div>
    <section id="agent-tools" class="agent-list" data-filter>
      ${findBar("Find a tool", html`${chip("all", "All", tools.length, true)}${chip("off", "Off", tools.length - on.size)}`)}
      ${group("read", "Read")}${group("edit", "Edit")}
      <p class="muted" data-none hidden>No tool matches.</p>
    </section>`
}

/** Compact origin for the Activity subtitle: drops "From" on web hosts so it stays on one line on phones. */
const compactOrigin = (g: SignedIn): SafeHtml =>
  isLoopback(g.redirectHost)
    ? html`On this computer`
    : g.redirectHost === DEVICE_HOST
      ? html`With a sign-in code`
      : html`<code>${g.redirectHost}</code>`

const activityOptions = (g: SignedIn): EventsFeedOptions => ({
  basePath: `${base(g)}/activity`,
  filters: AGENT_EVENT_FILTERS,
  splits: AGENT_EVENT_SPLITS,
  columns: ["app"],
  searchPlaceholder: "Search tools, apps…",
  inlinePreview: true,
})

const activityBody = (g: SignedIn, events: EventsData): SafeHtml => {
  const options = activityOptions(g)

  const nav = crumbs([
    ["Agents", "/agents"],
    [g.clientName, base(g)],
    ["Activity", null],
  ])

  const head = html`<div class="top">
    ${nav}
    <div class="head">
      <div class="act-lockup">
        ${agentMarkHtml(g.clientName, icon("bot"))}
        <div>
          ${headingHtml(
            "h1",
            "Activity",
            sub(html`<b>${g.clientName}</b> · ${compactOrigin(g)} · used ${ago(g.used)}`),
          )}
        </div>
      </div>
    </div>
  </div>`

  if (events.retained === 0)
    return html`${head}
      <section class="empty boxed">
        ${tiles(icon("activity"))}<b>No events yet</b>
        <p>Every tool call ${g.clientName} makes shows here.</p>
      </section>`

  return html`${head}${eventsFeed(events, options)}`
}

const notFound = (workspace: string, top: SettingsTop, data: AccountData, what: string) => ({
  html: shell(
    workspace,
    top,
    navOf(data),
    "agents",
    html`<div class="top">
        ${crumbs([
          ["Agents", "/agents"],
          ["Not found", null],
        ])}
        <div class="head"><h1>${what}</h1></div>
      </div>
      <p class="muted">It isn't here. <a href="/agents">All agents</a></p>`,
  ),
  status: 404,
})

/** One of an agent's pages, or 404 when the agent (or the connection) isn't one of the person's. */
export const agentPage = (
  workspace: string,
  top: SettingsTop,
  data: AccountData,
  id: string,
  view: AgentView,
  apps: ReadonlyArray<PickedApp>,
  events: EventsData | null,
  formToken: string,
  notice: Notice | null,
) => {
  const g = data.signedIn.find((s) => s.id === id)

  if (g === undefined) return notFound(workspace, top, data, "No such agent")

  const connection =
    view.kind === "connection" || view.kind === "tools"
      ? data.connections.find((c) => c.connection === view.name)
      : undefined

  if ((view.kind === "connection" || view.kind === "tools") && connection === undefined)
    return notFound(workspace, top, data, "No such connection")

  const body = Match.value(view).pipe(
    Match.discriminatorsExhaustive("kind")({
      agent: () => agentBody(g, data, apps, formToken),
      activity: () => (events === null ? html`` : activityBody(g, events)),
      apps: () => appsBody(g, apps, formToken),
      pick: (ask) => pickBody(g, apps, ask, formToken),
      connections: () => connectionsBody(g, data),
      connection: () =>
        connection === undefined ? html`` : connectionBody(g, data, connection, formToken),
      tools: () => (connection === undefined ? html`` : toolsBody(g, data, connection, formToken)),
    }),
  )

  const returnTo =
    view.kind === "activity" && events !== null
      ? eventsHref(`${base(g)}/activity`, events.shown, AGENT_EVENT_FILTERS)
      : undefined

  return {
    html: shell(
      workspace,
      top,
      navOf(data),
      "agents",
      html`${saidHtml(notice, "")}${body}`,
      returnTo,
      view.kind === "activity" ? EVENTS_SCRIPT : scriptSource,
    ),
    status: 200,
  }
}
