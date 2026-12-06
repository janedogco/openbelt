import pickScriptSource from "@openbelt/client/pages-agents-pick.browser.js" with { type: "text" }
import { DIALS_SCRIPT, dialsHtml } from "../ui/dials.ts"
import { agentConnectDialog, icon, tiles } from "../home/index.ts"
import { html, type SafeHtml } from "../ui/html.ts"
import { type AgentApps, type AgentLevel, DEFAULT_LEVEL, dialsLine } from "@openbelt/model"
import { shell } from "./layout.ts"
import { agentMarkHtml, ago, day, form, navOf, saidHtml, tokenName } from "./shared.ts"
import type { AccountData, Notice, SettingsTop } from "./types.ts"

/**
 * The Agents page: the token panel's tabs and the Connect sheet's steps (a tile opens one, Back and Cancel go to the first,
 * closing starts over).
 */
const PICK_SCRIPT = pickScriptSource

export const agentsPage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  address: string,
  data: AccountData,
  formToken: string,
  notice: Notice | null,
) => {
  const mcp = `${origin}/mcp`

  const rows = [
    ...data.signedIn.map(
      (g) =>
        html`<a class="crow" href="${agentHref(g.id)}" data-signin="${g.id}"
          >${agentMarkHtml(g.clientName, icon("bot"))}<span class="name"
            ><b>${g.clientName}</b
            ><small>Used ${ago(g.used)}</small
            >${limited(g) ? html`<small class="line">${dialsLine(g.apps, g.level)}</small>` : ""}</span
          >${icon("chevronRight")}</a
        >`,
    ),
    ...data.tokens.map(
      (t) =>
        html`<a class="crow" href="${agentHref(t.id)}" data-token="${t.id}"
          ><span class="agent-mark key" aria-hidden="true">${icon("key")}</span
          ><span class="name"
            ><b>${tokenName(t.label)}</b
            ><small title="Made ${day(t.created)}"
              >${t.used === null ? "Never used" : `Used ${ago(t.used)}`} ·
              ${t.expires === null ? "never expires" : `expires ${day(t.expires)}`}</small
            >${limited(t) ? html`<small class="line">${dialsLine(t.apps, t.level)}</small>` : ""}</span
          >${icon("chevronRight")}</a
        >`,
    ),
  ]

  const make = form(
    "tokens/create",
    formToken,
    {},
    html`<div class="two">
        <label class="field"
          >Label<input
            class="input"
            name="label"
            maxlength="60"
            placeholder="CI"
            aria-label="Label" /></label
        ><label class="field"
          >Expires<span class="select"
            ><select class="input" name="days" aria-label="Expires">
              <option value="30">In 30 days</option>
              <option value="90">In 90 days</option>
              <option value="365">In a year</option>
              <option value="">Never</option></select
            >${icon("chevronDown")}</span
          ></label
        >
      </div>
      ${dialsHtml({ level: DEFAULT_LEVEL, apps: "every" }, data.counts)}
      <div class="end">
        <button class="btn btn-ghost" type="button" data-step-to="pick">Cancel</button
        ><button class="btn btn-primary" type="submit">Create token</button>
      </div>`,
    "make",
  )

  const empty = rows.length === 0

  const action: SafeHtml | undefined = empty
    ? undefined
    : html`<button type="button" class="btn btn-primary" data-open="connect">
        ${icon("plus")}<span class="long">Connect an agent</span><span class="short">Connect</span>
      </button>`

  const body = html`${
    empty
      ? html`<div class="top">
          <div class="head"><h1>Agents</h1></div>
          ${saidHtml(notice, mcp)}
        </div>`
      : saidHtml(notice, mcp)
  }
  ${
    empty
      ? html`<section id="agents" class="empty boxed">
          ${tiles(icon("bot"))}<b>No agents yet</b>
          <p>Connect Claude Code, Codex, pi or opencode, and it can build and use your apps.</p>
          <button type="button" class="btn btn-primary" data-open="connect">
            ${icon("plus")}Connect an agent
          </button>
        </section>`
      : html`<section id="agents"><div class="list">${rows}</div></section>`
  }
  ${agentConnectDialog(origin, address, make)}`

  return shell(
    workspace,
    top,
    navOf(data),
    "agents",
    body,
    undefined,
    `${DIALS_SCRIPT}
${PICK_SCRIPT}`,
    action,
  )
}

/** One of your agents' or tokens' page: at /agents/<id>. */
const agentHref = (id: string) => `/agents/${encodeURIComponent(id)}`

/** Access other than what a new agent or token gets (every app, everything), which the list shows. */
const limited = (a: { readonly apps: AgentApps; readonly level: AgentLevel }) =>
  a.apps !== "every" || a.level !== DEFAULT_LEVEL
