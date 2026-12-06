import { RANK } from "../../connections/access.ts"
import { aboutOf } from "./connection-about.ts"
import { NOTE_MAX } from "../../connections/index.ts"
import { connectionLabel, copyField, headingHtml, icon, sub, toolSaid } from "../home/index.ts"
import { html, joinHtml, type SafeHtml } from "../ui/html.ts"
import type { ConnectionView, Level } from "@openbelt/model"
import { callbackOf, registrationOf } from "../../connections/signins/oauth-client.ts"
import type { Provider } from "../../connections/providers.ts"
import { askCard, askFields, PASTE } from "./connection-ask.ts"
import {
  addAction,
  addDialog,
  allowedSaid,
  connectButton,
  connectionHref,
  connectionState,
  doing,
  fromYou,
  mainShell,
  makerOf,
  needsAppOf,
  providerOf,
  scopeWords,
  signInForm,
  stoppedOf,
  toolTitle,
  workspaceTokenReplaceDialog,
  workspaceTokenRow,
} from "./connections.ts"
import {
  ago,
  avatar,
  crumbs,
  day,
  form,
  GIVES,
  groupGlyph,
  groupIcon,
  LEVEL_BUTTON,
  LEVEL_SAID,
  levelSelect,
  markHtml,
  navOf,
  noticeHtml,
  saidHtml,
  sentence,
} from "./shared.ts"
import type { AccountData, Notice, RecentUse, SettingsTop, WhoHas } from "./types.ts"

/** A connection's tools for someone who doesn't have it: what reads and what changes, five of each until Show all. */
const toolsOffHtml = (tools: ConnectionView["tools"]): SafeHtml => {
  const reads = tools.filter((t) => t.readOnly)
  const changes = tools.filter((t) => !t.readOnly)
  const each = reads.length > 0 && changes.length > 0 ? 5 : 10

  const group = (title: string, list: typeof tools): SafeHtml =>
    list.length === 0
      ? html``
      : html`<div class="tgroup">
          <h3>${title} <span class="n">${list.length}</span></h3>
          <ul>
            ${list.map((t, i) => html`<li${i < each ? "" : html` hidden`}>${toolTitle(t)}</li>`)}
          </ul>
        </div>`

  return html`<section id="tools" class="tools-off">
    <header><h2>Tools</h2></header>
    <div class="tgroups">${group("Read", reads)}${group("Edit", changes)}</div>
    ${
      reads.length > each || changes.length > each
        ? html`<button class="btn btn-secondary" type="button" data-showall>
            Show all ${tools.length} tools
          </button>`
        : ""
    }
  </section>`
}

/** One of the Tools filters: All, Reads, Changes, Off, with how many each shows. */
const toolChip = (show: string, label: string, count: number): SafeHtml =>
  html`<button
    type="button"
    data-show="${show}"
    aria-pressed="${show === "all" ? "true" : "false"}"
  >
    ${label}<span class="tn">${count}</span>
  </button>`

/** Past this many tools, a connection's list gets a search and Reads / Changes / Off filters. */
const TOOLS_FILTERED = 8

/**
 * A connection's Tools: for a long list, a search and filters, then a row per tool with its switch (TOOLS_SCRIPT filters
 * them in the page).
 */
const toolsHtml = (
  tools: ReadonlyArray<{ readonly readOnly: boolean }>,
  on: number,
  rows: ReadonlyArray<SafeHtml>,
): SafeHtml => {
  const n = tools.length
  const reads = tools.filter((t) => t.readOnly).length
  const off = n - on

  const bar =
    n <= TOOLS_FILTERED
      ? html``
      : html`<div class="tbar">
          <label class="find"
            >${icon("search")}<input
              class="input"
              id="tool-find"
              type="search"
              placeholder="Find a tool"
              autocomplete="off"
              aria-label="Find a tool"
          /></label>
          <div class="chips" role="group" aria-label="Show">
            ${toolChip("all", "All", n)}${reads === 0 || reads === n ? "" : html`${toolChip("read", "Reads", reads)}${toolChip("change", "Changes", n - reads)}`}${off === 0 ? "" : toolChip("off", "Off", off)}
          </div>
        </div>`

  return html`<section id="tools">
    <header><h2>Tools</h2></header>
    ${bar}
    <div class="list trows">${rows}</div>
    <p class="muted" id="tools-none" hidden>No tool matches.</p>
  </section>`
}

/** Who or what a Remove line means, by name, for its dialog: the first three, then how many more. */
const named = (list: ReadonlyArray<string>): SafeHtml =>
  list.length === 0
    ? html``
    : html`<small
        >${list.slice(0, 3).join(", ")}${list.length > 3 ? ` +${list.length - 3} more` : ""}</small
      >`

/** A row to give a group or a person a level of their own on a connection. */
const addWhoRow = (
  who: WhoHas,
  keep: Readonly<Record<string, string>>,
  formToken: string,
): SafeHtml =>
  who.unset.groups.length === 0 && who.unset.people.length === 0
    ? html``
    : html`<tr class="add">
        <td colspan="2">
          ${form(
            "access",
            formToken,
            keep,
            html`<input type="hidden" name="level" value="read" /><span class="select"
                ><select
                  class="input"
                  name="who"
                  aria-label="Add a group or person"
                  required
                  data-save
                >
                  <option value="">Add a group or person</option>
                  ${
                    who.unset.groups.length === 0
                      ? ""
                      : html`<optgroup label="Groups">
                          ${who.unset.groups.map((g) => html`<option value="group:${g}">${g}</option>`)}
                        </optgroup>`
                  }
                  <optgroup label="People">
                    ${who.unset.people.map((p) => html`<option value="person:${p.email}">${p.name.trim() === "" ? p.email : p.name}</option>`)}
                  </optgroup></select
                >${icon("chevronDown")}</span
              ><button class="btn btn-secondary save" type="submit">Add</button>`,
            "add-who",
          )}
        </td>
      </tr>`

const whoGlyph = (key: string) => (key === "everyone" ? icon("building") : icon("user"))

/** Who has access, for admins on a connection's page: each row's level changes right there. */
const whoHasHtml = (
  who: WhoHas | undefined,
  connection: string,
  formToken: string,
  you: SafeHtml,
): SafeHtml => {
  if (who === undefined) return html``

  const label = connectionLabel(connection)
  const keep = { back: "connection", c: connection, connection }

  // A person shows their tinted initials, as on People; everyone and a group, their icon.
  const row = (
    key: string,
    name: string | SafeHtml,
    through: string,
    select: SafeHtml,
    mark: SafeHtml = html`<span class="subj-icon" aria-hidden="true">${whoGlyph(key)}</span>`,
  ): SafeHtml =>
    html`<tr data-who="${key}">
      <td>
        <span class="subj"
          >${mark}<span><b>${name}</b><span class="small">${through}</span></span></span
        >
      </td>
      <td>${form("access", formToken, { ...keep, who: key }, select, "")}</td>
    </tr>`

  return html`<section id="who">
    <header><h2>Who has access</h2></header>
    <div class="scroll">
      <table>
        <tbody>
          ${row("everyone", "Everyone", "workspace default", levelSelect(`Everyone on ${label}`, who.everyone, null))}${you}${who.groups.map(
            (g) =>
              row(
                `group:${g.name}`,
                html`<a href="/admin/groups/${g.name}">${g.name}</a>`,
                `group of ${g.members}`,
                levelSelect(`${g.name} on ${label}`, g.level, "Workspace default"),
                html`<span class="subj-icon" aria-hidden="true">${groupGlyph(groupIcon(g))}</span>`,
              ),
          )}${who.people.map((p) =>
            row(
              `person:${p.email}`,
              p.name.trim() === "" ? p.email : p.name,
              "exception",
              levelSelect(`${p.email} on ${label}`, p.level, "No exception"),
              avatar(p),
            ),
          )}${addWhoRow(who, keep, formToken)}
        </tbody>
      </table>
    </div>
  </section>`
}

/** A connection's last few uses (admins see them, as on Activity), and the way to all of them there. */
const recentHtml = (view: ConnectionView, recent: ReadonlyArray<RecentUse>): SafeHtml =>
  recent.length === 0
    ? html``
    : html`<section id="recent">
        <header class="sect">
          <h2>Recent uses</h2>
          <a
            href="/admin/events?${new URLSearchParams({ source: "connections", q: `${view.connection}.` }).toString()}"
            >All in Activity</a
          >
        </header>
        <div class="list">
          ${recent.map(
            (u) =>
              html`<div class="row">
                ${avatar({ name: "", email: u.person }, true)}
                <div class="about">
                  <b>${u.person}</b
                  ><span class="small"
                    >${toolSaid(`${view.connection}.${u.tool}`, view.tools.find((t) => t.tool === `${view.connection}.${u.tool}`)?.description ?? "").name}${u.app === "" ? "" : ` · ${u.app}`}
                    · ${ago(u.at)}</span
                  >
                </div>
                ${u.outcome === "ok" ? "" : html`<span class="badge badge-error">${u.outcome === "refused" ? "Refused" : "Failed"}</span>`}
              </div>`,
          )}
        </div>
      </section>`

const AGENT_CLIENT_DOCS = new Map([
  [
    "https://accounts.google.com",
    "https://developers.google.com/workspace/guides/configure-mcp-servers",
  ],
])

export const appSteps = (
  origin: string,
  p: Extract<Provider, { readonly signIn: "oauth" }>,
  fields: SafeHtml,
): SafeHtml => {
  const maker = p.maker ?? p.name
  const agentDocs = p.api === undefined ? AGENT_CLIENT_DOCS.get(p.issuer) : undefined

  return html`<ol class="steps">
      <li>
        <span>Make an OAuth app at ${maker}.</span
        ><a
          class="btn btn-secondary"
          href="${p.registration.kind === "admin" ? p.registration.registerAt : p.docs}"
          target="_blank"
          rel="noopener noreferrer"
          >Open ${maker}'s app settings${icon("externalLink")}</a
        >
      </li>
      <li>
        <div class="field">
          Callback URL${copyField(callbackOf(origin, registrationOf(p.issuer)), "the callback URL")}
        </div>
      </li>
      <li>
        <span>Paste its client ID and secret.</span>
        <div class="keys">${fields}</div>
      </li>
    </ol>
    ${
      agentDocs === undefined
        ? ""
        : html`<p class="small">
            Personal Mode for one account;
            <a href="${agentDocs}" target="_blank" rel="noopener noreferrer">team setup</a>.
          </p>`
    }`
}

export const clientFields = (clientId: string, autofocus = false): SafeHtml =>
  html`<label class="field"
      >Client ID<input
        class="input"
        name="clientId"
        ${autofocus ? html` autofocus` : ""}
        autocomplete="off"
        spellcheck="false"
        value="${clientId}"
    /></label>
    <label class="field"
      >Client secret<input class="input" name="secret" type="password" autocomplete="off"
    /></label>`

const clientForm = (
  formToken: string,
  connection: string,
  steps: SafeHtml,
  className: string,
): SafeHtml =>
  form(
    "connections/client",
    formToken,
    { connection, c: connection },
    html`${steps}
      <div class="actions"><button class="btn btn-primary" type="submit">Save</button></div>`,
    className,
  )

export const connectionPage = (
  workspace: string,
  origin: string,
  top: SettingsTop,
  data: AccountData,
  view: ConnectionView,
  formToken: string,
  back: string | null,
  notice: Notice | null,
  scope: string | null = null,
  recent: ReadonlyArray<RecentUse> = [],
) => {
  const ask = data.ask
  const keep: Readonly<Record<string, string>> = ask === null ? {} : askFields(ask, back)
  const label = connectionLabel(view.connection)
  const admin = data.person.role === "admin"
  const state = connectionState(view, label, data.admins, admin)
  const { word, tone } = state

  // Beside a healthy status: who added the connection and when (a sign-in says whose account); otherwise what to do about
  // it.
  const added = data.added[view.connection]
  const addedSaid = added === undefined ? null : html`Added by ${added.by} · ${day(added.at)}`

  const about: SafeHtml | null =
    word === "Connected" && view.signIn === "oauth"
      ? html`as ${data.person.email}`
      : word === "Connected" || (word === "Ready" && view.credential === "none")
        ? addedSaid
        : state.about

  const hidden = { ...keep, c: view.connection, connection: view.connection }

  const picked: Level =
    view.ownLevel === "all"
      ? view.level
      : RANK[view.ownLevel] < RANK[view.level]
        ? view.ownLevel
        : view.level

  const option = (level: Level): SafeHtml => {
    const above = RANK[level] > RANK[view.level]

    return html`<button
      class="btn btn-ghost"
      type="submit"
      name="level"
      value="${level}"
      aria-pressed="${picked === level ? "true" : "false"}"
      ${above ? html` disabled title="Above your workspace's limit, which its admins set"` : ""}
    >
      ${above ? icon("lock") : ""}${LEVEL_BUTTON[level]}
    </button>`
  }

  const from = fromYou(view.levelFrom)
  const chose = view.ownLevel !== "all" && RANK[view.ownLevel] < RANK[view.level]

  const sayLevel =
    view.level === "none"
      ? `Your workspace gives you nothing on ${label}, from ${from}.${view.ownLevel === "all" ? "" : ` Your own choice (${LEVEL_BUTTON[view.ownLevel].toLowerCase()}) is kept for when it does.`}`
      : chose
        ? `You chose ${LEVEL_BUTTON[view.ownLevel].toLowerCase()}. Your workspace gives you ${GIVES[view.level]}, from ${from}.`
        : view.levelFrom.startsWith("group:")
          ? `The ${view.levelFrom.slice("group:".length)} group gives you ${LEVEL_SAID[view.level].toLowerCase()}.`
          : view.levelFrom.startsWith("person:")
            ? `An exception gives you ${LEVEL_SAID[view.level].toLowerCase()}.`
            : ""

  const more: Level = view.level === "none" ? "read" : "all"

  const asking =
    view.level === "all"
      ? html``
      : admin
        ? html``
        : view.asked !== undefined
          ? html`<div class="asked">
              ${noticeHtml(true, html`<p>You asked for ${LEVEL_BUTTON[view.asked].toLowerCase()}.</p>`)}${form("mine/unask", formToken, hidden, html`<button class="btn btn-ghost" type="submit">Take back the ask</button>`, "")}
            </div>`
          : form(
              "mine/ask",
              formToken,
              { ...hidden, want: more },
              html`<input
                  class="input"
                  name="note"
                  maxlength="${NOTE_MAX}"
                  autocomplete="off"
                  placeholder="Reason (optional)"
                  aria-label="Reason (optional)"
                />
                <div class="actions">
                  <button
                    class="btn ${view.level === "none" ? "btn-primary" : "btn-secondary"}"
                    type="submit"
                  >
                    Ask for ${LEVEL_BUTTON[more].toLowerCase()}
                  </button>
                </div>`,
              "askform",
            )

  const use = html`<section id="use">
    <header>${headingHtml("h2", "Your access")}</header>
    ${form("mine/level", formToken, hidden, html`${option("all")}${option("read")}${option("none")}`, "lvpick")}
    <p class="small" id="level-said" ${sayLevel === "" ? html` hidden` : ""}>${sayLevel}</p>
    ${asking}
  </section>`

  const toolName = (t: ConnectionView["tools"][number]) => t.tool.slice(view.connection.length + 1)

  const toolRow = (t: ConnectionView["tools"][number]): SafeHtml => {
    const name = toolName(t)
    const mine = view.ownOff.includes(name)
    const gets = view.gets

    const locked = t.disabled
      ? "Disabled by admin"
      : view.level === "none"
        ? "No workspace access"
        : gets === "none"
          ? "You turned this off"
          : gets === "read" && !t.readOnly
            ? view.level === "read"
              ? "Needs Read and edit"
              : "You chose Read only"
            : undefined

    const on = locked === undefined && !mine

    // Reading is the norm: a row says Changes, and why it's locked or off, and nothing for a tool that only reads.
    const what = locked ?? (mine ? "You turned it off" : t.readOnly ? "" : "Changes")

    const toggle = form(
      "mine/tool",
      formToken,
      { ...hidden, tool: name, on: on ? "false" : "true" },
      html`<button
        class="switch"
        type="submit"
        role="switch"
        aria-checked="${on ? "true" : "false"}"
        aria-label="${toolSaid(t.tool, t.description).name} for you"
        ${locked === undefined ? "" : html` disabled`}
      ></button>`,
      "",
    )

    const find = `${name} ${toolSaid(t.tool, t.description).name}`.toLowerCase()

    return html`<div
      class="trow${locked === undefined ? "" : " locked"}"
      data-tool="${name}"
      data-kind="${t.readOnly ? "read" : "change"}"
      data-on="${on ? "true" : "false"}"
      data-find="${find}"
    >
      <div class="about">
        ${toolTitle(t)}${what === "" ? "" : html`<span class="small">${locked === undefined ? "" : icon("lock")}${what}</span>`}
      </div>
      ${toggle}
    </div>`
  }

  const onFor = (t: ConnectionView["tools"][number]) =>
    !t.disabled &&
    view.level !== "none" &&
    view.gets !== "none" &&
    !(view.gets === "read" && !t.readOnly) &&
    !view.ownOff.includes(toolName(t))

  const reads = view.tools.filter((t) => t.readOnly && !t.disabled)

  const gives =
    reads.length === 0
      ? html`<p class="muted">None of its tools only read yet.</p>`
      : html`<p>Read only lets you ${doing(reads)}.</p>`

  const tools =
    view.tools.length === 0 || view.level === "none"
      ? html``
      : toolsHtml(view.tools, view.tools.filter(onFor).length, view.tools.map(toolRow))

  const here = connectionHref(view.connection, keep)

  // A member looking at a connection they don't have: what it does, its tools, and Add, as on Browse.
  const browsing = view.level === "none" && !admin && view.tools.length > 0
  const p = providerOf(view)
  const maker = makerOf(view)
  const stopped = stoppedOf(view)
  const asked = ask !== null && ask.connection === view.connection

  const lacking = scope ?? (view.scopes?.missing.length ? view.scopes.missing.join(" ") : null)

  const lackingCard =
    lacking === null || view.signIn !== "oauth" || view.yourToken !== "set"
      ? html``
      : html`<div class="card lack" data-lacking="${lacking}">
          ${icon("alert")}
          <div>
            <p>
              <b
                >${
                  scope === null
                    ? maker === label
                      ? `${maker} didn't grant everything OpenBelt asked for.`
                      : `You didn't allow ${label} on ${maker}'s screen.`
                    : `${maker} didn't grant ${scopeWords(scope)}, which a tool needs.`
                }</b
              >
              Tools that need it are refused until you connect again and allow it.
            </p>
            ${signInForm(
              "connect",
              label,
              formToken,
              { ...hidden, scope: lacking },
              here,
              "me",
              true,
              `Connect again and allow ${scope === null && maker !== label ? label : "it"}`,
            )}${
              admin
                ? html`<details class="names">
                    <summary>Details for admins</summary>
                    <p class="small">
                      Missing:
                      ${joinHtml(
                        lacking.split(" ").map((x) => html`<code>${x}</code>`),
                        ", ",
                      )}${
                        view.scopes?.granted === undefined
                          ? ""
                          : html`. Granted:
                            ${joinHtml(
                              view.scopes.granted.map((x) => html`<code>${x}</code>`),
                              ", ",
                            )}`
                      }
                    </p>
                  </details>`
                : ""
            }
          </div>
        </div>`

  const refusedSignIn = view.problem !== undefined && /HTTP 40[13]/.test(view.problem)

  const problemCard =
    view.problem === undefined || !admin
      ? html``
      : html`<div class="card lack" id="problem">
          ${icon("alert")}
          <div>
            <p>
              <b
                >${refusedSignIn ? (view.signIn === "oauth" ? `Reconnect ${label}` : `${label} needs a new token`) : `${label} isn't answering`}</b
              >
            </p>
            <p>
              ${
                refusedSignIn
                  ? view.signIn === "oauth"
                    ? html`Its sign-in expired or was revoked. Disconnect it above and connect it
                      again.`
                    : view.workspaceToken !== "not used"
                      ? html`${label} refused the workspace API key OpenBelt has. Replace it above.`
                      : html`${label} refused the token OpenBelt has. Ask your agent to update the ${label} connection with a new one.</p><p><button class="btn btn-secondary" type="button" data-copy="Update the ${label} connection in OpenBelt with a new token: ${label} refuses the one it has.">${icon("copy")}Copy request for your agent</button>`
                  : html`Check that the server is up and its address is right, or ask whoever runs
                    it.`
              }
            </p>
            <details class="names">
              <summary>Technical details</summary>
              <p class="small">
                ${sentence(view.problem.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z?:\s*/, ""))}
              </p>
            </details>
          </div>
        </div>`

  const needsApp = needsAppOf(view, admin)

  const action = browsing
    ? view.asked === undefined
      ? addAction(view, here, false, "btn-primary")
      : html`<div class="asked-act">
          <span class="requested">Requested</span
          >${form("mine/unask", formToken, hidden, html`<button class="btn btn-ghost" type="submit">Take back</button>`, "")}
        </div>`
    : view.level === "none" || asked || lacking !== null || needsApp
      ? html``
      : view.signIn !== "oauth" && view.yourToken === "missing"
        ? html`<a class="btn btn-primary" href="#token">Paste your token</a>`
        : html``

  const token =
    view.yourToken === "not used" || view.level === "none" || view.signIn === "oauth"
      ? null
      : view.yourToken === "set"
        ? html`<div class="row">
            <div class="about"><b>Your token</b></div>
            ${form(
              "token/clear",
              formToken,
              hidden,
              html`<button class="btn btn-secondary" type="submit">Remove your token</button>`,
              "actions",
            )}
          </div>`
        : html`<div class="field">
            Your token${form("token", formToken, hidden, PASTE(label))}<span class="small"
              >Paste it here, never into a chat with an agent.</span
            >
          </div>`

  const account =
    token === null
      ? html``
      : html`<section id="token">
          <header>
            ${headingHtml("h2", "Runs with", view.credential === "both" ? sub("Your own account, or the workspace's while you have none.") : null)}
          </header>
          ${token}
        </section>`

  // A sign-in's accounts, under the name: status and Connect/Disconnect live in one card.
  const yourSignIn =
    view.signIn !== "oauth" || view.yourToken === "not used" || view.level === "none" || needsApp
      ? null
      : view.yourToken === "set" && stopped?.whose !== "me"
        ? html`<div class="row">
            <span class="state is-success" aria-hidden="true"></span>
            <div class="about"><b>Connected as ${data.person.email}</b></div>
            ${signInForm("disconnect", label, formToken, hidden, here, "me")}
          </div>`
        : asked || lacking !== null
          ? null
          : html`<div class="row">
              <span
                class="state is-${stopped?.whose === "me" ? "error" : "muted"}"
                aria-hidden="true"
              ></span>
              <div class="about">
                <b>Not connected as you</b
                ><span class="small"
                  >${view.workspaceToken === "set" ? "Using the workspace's account until you connect yours" : `Use your own ${label} account`}</span
                >
              </div>
              ${connectButton(view.connection, stopped?.whose === "me" ? "Connect again" : "Connect")}
            </div>`

  const workspaceSignIn =
    view.signIn !== "oauth" || view.workspaceToken === "not used" || !admin || needsApp
      ? null
      : view.workspaceToken === "set" && stopped?.whose !== "workspace"
        ? html`<div class="row">
            <span class="state is-success" aria-hidden="true"></span>
            <div class="about">
              <b>Connected for the workspace</b
              >${view.credential === "both" ? html`<span class="small">Used while you have none</span>` : ""}
            </div>
            ${signInForm("disconnect", label, formToken, hidden, here, "workspace", false, "Disconnect")}
          </div>`
        : html`<div class="row">
            <span
              class="state is-${stopped?.whose === "workspace" ? "error" : "muted"}"
              aria-hidden="true"
            ></span>
            <div class="about">
              <b
                >${view.credential === "both" ? "Not connected for the workspace" : "Not connected"}</b
              ><span class="small"
                >${view.credential === "both" ? "Used while someone has none" : "Connect once, for everyone in the workspace"}</span
              >
            </div>
            ${signInForm("connect", label, formToken, hidden, here, "workspace", stopped?.whose === "workspace", view.credential === "both" ? "Connect for the workspace" : "Connect", view.credential === "both" ? "secondary" : "primary")}
          </div>`

  // Nobody connected yet on a connection that takes either account: one row, connect yours, or the workspace's for everyone.
  const neither =
    view.credential === "both" &&
    yourSignIn !== null &&
    workspaceSignIn !== null &&
    view.yourToken === "missing" &&
    view.workspaceToken === "missing" &&
    stopped?.whose === undefined

  const neitherSignIn = html`<div class="row">
    <span class="state is-muted" aria-hidden="true"></span>
    <div class="about">
      <b>Not connected</b><span class="small">Use your own account, or the workspace's</span>
    </div>
    ${signInForm("connect", label, formToken, hidden, here, "workspace", false, "Connect for the workspace", "ghost")}${connectButton(view.connection, "Connect")}
  </div>`

  const workspaceTokenCard =
    view.signIn === "oauth" || view.workspaceToken === "not used" || !admin
      ? null
      : workspaceTokenRow(view, label, formToken, hidden, added, stopped, p)

  const workspaceTokenDialog =
    workspaceTokenCard !== null && view.workspaceToken === "set" && stopped?.whose !== "workspace"
      ? workspaceTokenReplaceDialog(label, maker, formToken, hidden, p)
      : html``

  const hasSignIns = yourSignIn !== null || workspaceSignIn !== null || workspaceTokenCard !== null

  const signIns = hasSignIns
    ? html`<div class="list" id="signins">
        ${neither ? neitherSignIn : html`${yourSignIn}${workspaceSignIn}${workspaceTokenCard}`}
      </div>`
    : html``

  const app =
    !admin || p?.signIn !== "oauth" || p.registration.kind !== "admin"
      ? html``
      : needsApp
        ? html`<div id="setup">
            ${clientForm(formToken, view.connection, appSteps(origin, p, clientFields("")), "setup")}
          </div>`
        : html`<section id="setup">
              <button class="app-row" type="button" data-open="app-keys">
                ${icon("key")}<b>${maker} OAuth app</b
                ><span class="small">Replace keys</span>${icon("chevronRight")}
              </button>
            </section>
            <dialog class="card made overlay" id="app-keys" aria-labelledby="app-keys-title">
              <header><h2 id="app-keys-title">Replace ${maker}'s keys</h2></header>
              ${form(
                "connections/client",
                formToken,
                { connection: view.connection, c: view.connection },
                html`<div class="field">
                    Callback
                    URL${copyField(callbackOf(origin, registrationOf(p.issuer)), "the callback URL")}
                  </div>
                  <div class="keys">${clientFields("", true)}</div>
                  <div class="actions">
                    <button class="btn btn-ghost" type="button" data-close>Cancel</button
                    ><button class="btn btn-primary" type="submit">Save</button>
                  </div>`,
                "clientform",
              )}
            </dialog>`

  const uploaded = data.icons[view.connection]
  const tile = markHtml(view, label, uploaded)

  const iconFields = html`<input type="hidden" name="form" value="${formToken}" /><input
      type="hidden"
      name="connection"
      value="${view.connection}"
    /><input type="hidden" name="c" value="${view.connection}" />`

  const reset =
    uploaded === undefined
      ? html``
      : html`<button
            class="reset"
            type="submit"
            form="icon-reset"
            title="Reset icon"
            aria-label="Reset ${label}'s icon"
          >
            ${icon("x")}
          </button>
          <form id="icon-reset" method="post" action="/admin/connections/icon/clear" hidden>
            ${iconFields}
          </form>`

  const heading = !admin
    ? tile
    : html`<span class="mark-wrap"
        ><form
          class="iconform"
          method="post"
          action="/admin/connections/icon"
          enctype="multipart/form-data"
        >
          ${iconFields}<label class="mark-edit" title="Change icon"
            >${tile}<span class="edit">${icon("pencil")}</span
            ><input
              type="file"
              name="icon"
              accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/x-icon,.ico"
              aria-label="Change ${label}'s icon"
              data-save
          /></label>
        </form>
        ${reset}</span
      >`

  const allowed = data.consents.filter((c) => c.connection === view.connection)

  const apps =
    allowed.length === 0 || view.level === "none"
      ? html``
      : html`<section id="allowed">
          <header><h2>Allowed apps</h2></header>
          <div class="list">
            ${allowed.map(
              (c) =>
                html`<div class="row">
                  <div class="about">
                    <b title="${allowedSaid(data, c.connection, c.tools)}, since ${day(c.granted)}"
                      >${c.app}</b
                    >
                  </div>
                  ${form("revoke", formToken, { ...hidden, app: c.app }, html`<button class="btn btn-secondary" type="submit">Revoke</button>`, "")}
                </div>`,
            )}
          </div>
        </section>`

  // An admin's page leads with Who has access, and their own level is its You row.
  const folded = data.whoHas[view.connection] !== undefined && view.level !== "none"

  const youOptions = (["none", "read", "all"] as const).flatMap((l) =>
    RANK[l] <= RANK[view.level]
      ? [
          html`<option value="${l}" ${picked === l ? html` selected` : ""}>
            ${LEVEL_SAID[l]}
          </option>`,
        ]
      : [],
  )

  const youRow = html`<tr data-who="you">
    <td>
      <span class="subj"
        >${avatar(data.person)}<span><b>You</b></span></span
      >
    </td>
    <td>
      ${form(
        "mine/level",
        formToken,
        hidden,
        html`<span class="select"
            ><select class="input" name="level" aria-label="Your access to ${label}" data-save>
              ${youOptions}</select
            >${icon("chevronDown")}</span
          ><button class="btn btn-secondary save" type="submit">Save</button>`,
        "",
      )}
    </td>
  </tr>`

  // Sign-ins listed under the name already show connected/not-connected status; keep the header quiet unless there's an access limit or error.
  const quiet =
    hasSignIns &&
    (word === "Connected" || word === "Ready" || word === "Not connected" || word === "Not set up")

  // An admin removes the connection from its header; the dialog says what goes with it.
  const removable = admin && !browsing
  const uses = data.whoHas[view.connection]?.uses

  const removeButton = removable
    ? html`<button class="btn btn-secondary btn-danger" type="button" data-open="remove">
        ${icon("trash")}Remove
      </button>`
    : html``

  const hasActs = action.value !== "" || removable

  const losses: ReadonlyArray<SafeHtml> = [
    ...(uses === undefined
      ? []
      : [
          uses.people.length === 0
            ? html`Nobody is signed in`
            : html`${uses.people.length} ${uses.people.length === 1 ? "person is" : "people are"}
              signed in${named(uses.people)}`,
          ...(uses.workspace ? [html`The workspace's account is signed in`] : []),
          uses.apps.length === 0
            ? html`No apps use it`
            : html`${uses.apps.length} ${uses.apps.length === 1 ? "app uses" : "apps use"}
              it${named(uses.apps)}`,
        ]),
    html`Agents lose its tools right away`,
  ]

  const removeDialog = removable
    ? html`<dialog class="confirm overlay" id="remove" aria-labelledby="remove-title">
        <h2 id="remove-title">Remove ${label}?</h2>
        <ul>
          ${losses.map((l) => html`<li>${l}</li>`)}
        </ul>
        ${form(
          "connections/remove",
          formToken,
          { connection: view.connection },
          html`<button type="button" class="btn btn-secondary" data-close>Cancel</button
            ><button type="submit" class="btn btn-delete">
              <span class="spin"></span>${icon("trash")}Remove
            </button>`,
          "btns",
        )}
      </dialog>`
    : html``

  const offPanel = html`<section id="use" class="offpanel">
    <header><h2>${icon("lock")}Get access</h2></header>
    ${gives}${asking}
  </section>`

  const body = html`<div class="top">
      ${crumbs([
        ["Connections", "/connections"],
        [label, null],
      ])}
      <div class="head head-act" id="detail" data-connection="${view.connection}">
        <div>
          ${headingHtml("h1", html`${heading}${label}${quiet || view.level === "none" ? "" : html`<span class="state is-${tone}">${word}</span>`}`, quiet ? null : browsing && aboutOf(view) !== "" ? sub(aboutOf(view)) : about === null ? null : sub(about), { cls: "said" })}
        </div>
        ${hasActs ? html`<div class="act">${action}${removeButton}</div>` : ""}
      </div>
      ${signIns}${saidHtml(notice, `${origin}/mcp`)} ${problemCard}${lackingCard}
      ${asked ? askCard(data, ask, back) : ""}
    </div>
    ${
      needsApp
        ? app
        : html`${whoHasHtml(data.whoHas[view.connection], view.connection, formToken, folded ? youRow : html``)}
          ${
            browsing
              ? html`${toolsOffHtml(view.tools)}${addDialog(formToken, { c: view.connection })}`
              : view.level === "none"
                ? offPanel
                : folded
                  ? tools
                  : html`${use} ${tools}`
          }
          ${recentHtml(view, recent)} ${account} ${apps} ${app}`
    }${workspaceTokenDialog}${removeDialog}`

  return mainShell(label, workspace, top, navOf(data), body, connectionHref(view.connection, keep))
}
