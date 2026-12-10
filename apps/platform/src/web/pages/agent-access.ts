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
  type AgentApps,
  type AgentConnections,
  type AgentLevel,
  AgentLevel as Levels,
  type ApiToken,
  type ConnectionView,
  grantFor,
  LEVELS,
  onApps,
} from "@openbelt/model"
import { DEVICE_HOST, type SignedIn } from "../../auth/oauth.ts"
import { connectionsEnabled } from "../../lib/features.ts"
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
  day,
  form,
  isLoopback,
  markHtml,
  navOf,
  saidHtml,
  tokenName,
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

type Agent =
  | { readonly kind: "signin"; readonly signIn: SignedIn }
  | { readonly kind: "token"; readonly token: ApiToken }

const agentId = (a: Agent) => (a.kind === "signin" ? a.signIn.id : a.token.id)

const agentName = (a: Agent) =>
  a.kind === "signin" ? a.signIn.clientName : tokenName(a.token.label)

const agentApps = (a: Agent): AgentApps => (a.kind === "signin" ? a.signIn.apps : a.token.apps)

const agentLevel = (a: Agent): AgentLevel => (a.kind === "signin" ? a.signIn.level : a.token.level)

const agentConnections = (a: Agent): AgentConnections =>
  a.kind === "signin" ? a.signIn.connections : a.token.connections

const agentUsed = (a: Agent): string | null => (a.kind === "signin" ? a.signIn.used : a.token.used)

const agentMark = (a: Agent): SafeHtml =>
  a.kind === "signin"
    ? agentMarkHtml(a.signIn.clientName, icon("bot"))
    : html`<span class="agent-mark key" aria-hidden="true">${icon("key")}</span>`

const base = (a: Agent) => `/agents/${encodeURIComponent(agentId(a))}`

const usedLine = (used: string | null) => (used === null ? "Never used" : `Used ${ago(used)}`)

const usedLower = (used: string | null) => (used === null ? "never used" : `used ${ago(used)}`)

/** Where an agent signed in: on this computer, with a sign-in code in a terminal, or from its own web address. */
const signedInFrom = (g: SignedIn): SafeHtml =>
  isLoopback(g.redirectHost)
    ? html`On this computer`
    : g.redirectHost === DEVICE_HOST
      ? html`With a sign-in code`
      : html`From <code>${g.redirectHost}</code>`

const agentSubtitle = (a: Agent): SafeHtml =>
  a.kind === "signin"
    ? html`${signedInFrom(a.signIn)} · used ${ago(a.signIn.used)}`
    : html`Token · ${a.token.expires === null ? "never expires" : `expires ${day(a.token.expires)}`}
      · ${usedLower(a.token.used)}`

const agentAction = (a: Agent, formToken: string): SafeHtml =>
  a.kind === "signin"
    ? form(
        "signins/revoke",
        formToken,
        { id: a.signIn.id, name: a.signIn.clientName },
        html`<button class="btn btn-secondary" type="submit">${icon("logOut")}Sign out</button>`,
        "",
      )
    : html`<button class="btn btn-secondary" type="button" data-open="revoke">
        ${icon("x")}Revoke
      </button>`

const revokeDialog = (a: Agent, formToken: string): SafeHtml =>
  a.kind === "signin"
    ? html``
    : html`<dialog class="confirm overlay" id="revoke" aria-labelledby="revoke-title">
        ${headingHtml("h2", "Revoke token?", sub("Requests using it stop working right away."), {
          id: "revoke-title",
        })}
        <dl class="facts">
          <dt>Token</dt>
          <dd>${tokenName(a.token.label)}</dd>
        </dl>
        ${form(
          "tokens/revoke",
          formToken,
          { id: a.token.id },
          html`<button type="button" class="btn btn-secondary" data-close>Cancel</button
            ><button type="submit" class="btn btn-delete">
              <span class="spin"></span>${icon("x")}Revoke
            </button>`,
          "btns",
        )}
      </dialog>`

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
const appsOf = (a: Agent, apps: ReadonlyArray<PickedApp>) =>
  onApps(agentApps(a), {
    every: () => apps.map((app) => app.name),
    yours: () => apps.flatMap((app) => (app.mine ? [app.name] : [])),
    some: (names) => [...names],
  })

/** The connections an agent may use (any but Off), in the order the person's Connections lists them. */
const connectionsOn = (a: Agent, views: ReadonlyArray<ConnectionView>) =>
  views.filter((v) => grantFor(agentConnections(a), agentLevel(a), v.connection) !== "off")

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

/** The agent's or token's page: its apps and its connections (each a row to its page), Activity, and Sign out / Revoke. */
const agentBody = (
  a: Agent,
  data: AccountData,
  apps: ReadonlyArray<PickedApp>,
  formToken: string,
): SafeHtml => {
  const name = agentName(a)
  const byName = new Map(apps.map((app) => [app.name, app]))
  const appsShown = summary(appsOf(a, apps), (appName) => appTile(byName.get(appName), appName))

  const on = connectionsOn(a, data.connections)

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
        [name, null],
      ])}
      <div class="head head-act">
        <div class="pp-head">
          ${agentMark(a)}
          <div>${headingHtml("h1", name, sub(agentSubtitle(a)))}</div>
        </div>
        ${agentAction(a, formToken)}
      </div>
    </div>
    <section id="access">
      <header class="sect"><h2>Access</h2></header>
      <div class="list">
        ${linkRow(`${base(a)}/apps`, "Apps", appsShown.line, appsShown.tiles)}${
          connectionsEnabled()
            ? linkRow(
                `${base(a)}/connections`,
                "Connections",
                connectionsShown.line,
                connectionsShown.tiles,
              )
            : ""
        }
      </div>
    </section>
    <section id="activity">
      <div class="list">${linkRow(`${base(a)}/activity`, "Activity", usedLine(agentUsed(a)))}</div>
    </section>
    ${revokeDialog(a, formToken)}`
}

/** Apps: what it can do, which apps, and under Some apps a row to pick them. */
const appsBody = (a: Agent, apps: ReadonlyArray<PickedApp>, formToken: string): SafeHtml => {
  const kind = onApps(agentApps(a), {
    every: () => "every" as const,
    yours: () => "yours" as const,
    some: () => "some" as const,
  })

  const now = appsOf(a, apps)

  return html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [agentName(a), base(a)],
        ["Apps", null],
      ])}
      <div class="head"><h1>Apps</h1></div>
    </div>
    ${autosave(
      a.kind === "signin" ? "signins/change" : "tokens/change",
      formToken,
      // Its picks when it has some; else picking Some apps starts from the person's own (the server finds them: no list of
      // every app rides in the form).
      {
        id: agentId(a),
        return: `${base(a)}/apps`,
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
                level === agentLevel(a),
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
              `Your ${count(apps.filter((app) => app.mine).length)}, and ones you make later`,
              icon("user"),
            )}${choiceRow("apps", "some", kind === "some", "Some apps", "You pick them", icon("list"))}
          </div>
        </fieldset>
        ${
          kind === "some"
            ? html`<div class="list">
                ${linkRow(`${base(a)}/apps/pick`, "Apps", `${count(now.length)} of ${count(apps.length)} on`)}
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
  a: Agent,
  apps: ReadonlyArray<PickedApp>,
  ask: { readonly q: string; readonly show: PickShow },
  formToken: string,
): SafeHtml => {
  const currentApps = agentApps(a)
  const picked = new Set(appsOf(a, apps))
  const some = Array.isArray(currentApps)
  const q = ask.q.trim().toLowerCase()

  const here = (show: PickShow) => {
    const params = new URLSearchParams({ show })

    if (q !== "") params.set("q", ask.q)

    return `${base(a)}/apps/pick?${params.toString()}`
  }

  const matching = apps
    .filter(
      (app) =>
        (ask.show === "all" || (ask.show === "on" ? picked.has(app.name) : app.mine)) &&
        (q === "" || app.name.includes(q)),
    )
    .toSorted((x, y) => x.name.localeCompare(y.name))

  const shown = matching.slice(0, PICK_ROWS)

  const link = (show: PickShow, label: string, n: number) =>
    html`<a href="${here(show)}" ${show === ask.show ? html` aria-current="true"` : ""}
      >${label}<span class="tn">${count(n)}</span></a
    >`

  return html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [agentName(a), base(a)],
        ["Apps", `${base(a)}/apps`],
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
            It uses ${currentApps === "every" ? "every app" : "your apps"}. Pick Some apps on
            <a href="${base(a)}/apps">Apps</a> to choose them one by one.
          </p>`
    }
    <section id="agent-pick" class="agent-list">
      <div class="tbar">
        <form class="find" method="get" action="${base(a)}/apps/pick" role="search">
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
          ${link("all", "All", apps.length)}${link("on", "On", picked.size)}${link("yours", "Yours", apps.filter((app) => app.mine).length)}
        </nav>
      </div>
      ${
        matching.length === 0
          ? html`<p class="muted">No app matches.</p>`
          : html`<div class="list trows">
              ${shown.map(
                (app) =>
                  html`<div class="trow">
                    ${appTile(app, app.name)}
                    <div class="about"><span class="tname">${app.name}</span></div>
                    ${form(
                      "signins/app",
                      formToken,
                      {
                        id: agentId(a),
                        app: app.name,
                        on: picked.has(app.name) ? "false" : "true",
                        return: here(ask.show),
                      },
                      html`<button
                        class="switch"
                        type="submit"
                        role="switch"
                        aria-checked="${picked.has(app.name) ? "true" : "false"}"
                        aria-label="${app.name}"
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
const connectionsBody = (a: Agent, data: AccountData): SafeHtml =>
  html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [agentName(a), base(a)],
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
                const grant = grantFor(agentConnections(a), agentLevel(a), v.connection)
                const choice = choiceOf(grant)
                const label = connectionLabel(v.connection)

                return html`<a class="crow" href="${base(a)}/connections/${v.connection}"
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
  a: Agent,
  data: AccountData,
  view: ConnectionView,
  formToken: string,
): SafeHtml => {
  const label = connectionLabel(view.connection)
  const tools = toolInfoOf(view)
  const grant = grantFor(agentConnections(a), agentLevel(a), view.connection)
  const choice = choiceOf(grant)
  const n = counts(tools)
  const onNow = toolsOn(grant, tools).size

  return html`<div class="top">
      ${crumbs([
        ["Agents", "/agents"],
        [agentName(a), base(a)],
        ["Connections", `${base(a)}/connections`],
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
        id: agentId(a),
        connection: view.connection,
        return: `${base(a)}/connections/${view.connection}`,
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
                ${linkRow(`${base(a)}/connections/${view.connection}/tools`, "Tools", `${onNow} of ${n.usable} on`)}
              </div>`
        }
      </section>`,
    )}`
}

/** Tools: Read and Edit, A to Z, each with Turn all on (or off) and a switch per tool; an admin's disabled ones locked. */
const toolsBody = (
  a: Agent,
  data: AccountData,
  view: ConnectionView,
  formToken: string,
): SafeHtml => {
  const label = connectionLabel(view.connection)
  const tools = toolInfoOf(view)
  const grant = grantFor(agentConnections(a), agentLevel(a), view.connection)
  const on = toolsOn(grant, tools)
  const n = counts(tools)
  const back = `${base(a)}/connections/${view.connection}/tools`

  const named = view.tools
    .map((t) => ({
      info: {
        name: t.tool.slice(view.connection.length + 1),
        read: t.readOnly,
        disabled: t.disabled,
      } satisfies ToolInfo,
      shown: toolSaid(t.tool, t.description).name,
    }))
    .toSorted((x, y) => x.shown.localeCompare(y.shown))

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
                      id: agentId(a),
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
                    id: agentId(a),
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
        [agentName(a), base(a)],
        ["Connections", `${base(a)}/connections`],
        [label, `${base(a)}/connections/${view.connection}`],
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

const activitySubtitle = (a: Agent): SafeHtml =>
  a.kind === "signin"
    ? html`<b>${a.signIn.clientName}</b> · ${compactOrigin(a.signIn)} · used ${ago(a.signIn.used)}`
    : html`<b>${tokenName(a.token.label)}</b> · Token · ${usedLower(a.token.used)}`

const activityOptions = (a: Agent): EventsFeedOptions => ({
  basePath: `${base(a)}/activity`,
  filters: AGENT_EVENT_FILTERS,
  splits: AGENT_EVENT_SPLITS,
  columns: ["app"],
  searchPlaceholder: "Search tools, apps…",
  inlinePreview: true,
})

const activityBody = (a: Agent, events: EventsData): SafeHtml => {
  const name = agentName(a)
  const options = activityOptions(a)

  const nav = crumbs([
    ["Agents", "/agents"],
    [name, base(a)],
    ["Activity", null],
  ])

  const head = html`<div class="top">
    ${nav}
    <div class="head">
      <div class="act-lockup">
        ${agentMark(a)}
        <div>${headingHtml("h1", "Activity", sub(activitySubtitle(a)))}</div>
      </div>
    </div>
  </div>`

  if (events.retained === 0)
    return html`${head}
      <section class="empty boxed">
        ${tiles(icon("activity"))}<b>No events yet</b>
        <p>Every tool call ${name} makes shows here.</p>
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

const findAgent = (data: AccountData, id: string): Agent | undefined => {
  const signIn = data.signedIn.find((s) => s.id === id)

  if (signIn !== undefined) return { kind: "signin", signIn }

  const token = data.tokens.find((t) => t.id === id)

  return token === undefined ? undefined : { kind: "token", token }
}

/** One of an agent's or token's pages, or 404 when it (or the connection) isn't one of the person's. */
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
  const a = findAgent(data, id)

  if (a === undefined) return notFound(workspace, top, data, "No such agent")

  const connection =
    view.kind === "connection" || view.kind === "tools"
      ? data.connections.find((c) => c.connection === view.name)
      : undefined

  if ((view.kind === "connection" || view.kind === "tools") && connection === undefined)
    return notFound(workspace, top, data, "No such connection")

  const body = Match.value(view).pipe(
    Match.discriminatorsExhaustive("kind")({
      agent: () => agentBody(a, data, apps, formToken),
      activity: () => (events === null ? html`` : activityBody(a, events)),
      apps: () => appsBody(a, apps, formToken),
      pick: (ask) => pickBody(a, apps, ask, formToken),
      connections: () => connectionsBody(a, data),
      connection: () =>
        connection === undefined ? html`` : connectionBody(a, data, connection, formToken),
      tools: () => (connection === undefined ? html`` : toolsBody(a, data, connection, formToken)),
    }),
  )

  const returnTo =
    view.kind === "activity" && events !== null
      ? eventsHref(`${base(a)}/activity`, events.shown, AGENT_EVENT_FILTERS)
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
