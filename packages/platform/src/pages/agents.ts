import changeScriptSource from "../client/pages-agents-change.browser.js" with { type: "text" }
import pickScriptSource from "../client/pages-agents-pick.browser.js" with { type: "text" }
import { type AppCounts, DIALS_SCRIPT, dialsHtml, dialsLine } from "../dials.ts"
import { agentConnectDialog, icon, tiles } from "../home.ts"
import { html, type SafeHtml } from "../html.ts"
import { type AgentApps, type AgentLevel, DEFAULT_LEVEL } from "../model.ts"
import type { SignedIn } from "../oauth.ts"
import { shell } from "./layout.ts"
import { agentMarkHtml, ago, day, form, navOf, saidHtml } from "./shared.ts"
import type { AccountData, Notice, SettingsTop } from "./types.ts"

/** One agent's Change button: opens the sheet with its two choices (dials.ts). */
const changeButton = (
  kind: "signins" | "tokens",
  id: string,
  name: string,
  apps: AgentApps,
  level: AgentLevel,
): SafeHtml =>
  html`<button
    class="btn btn-secondary"
    type="button"
    data-change="${kind}"
    data-id="${id}"
    data-name="${name}"
    data-level="${level}"
    data-apps="${JSON.stringify(apps)}"
  >
    Change
  </button>`

/** The sheet Change opens, one for every agent on the page: the same two lists and picker as the consent page's Custom sheet. */
const changeSheet = (counts: AppCounts, formToken: string): SafeHtml =>
  html`<dialog class="sheet overlay change" id="change" aria-labelledby="change-title">
    ${form(
      "signins/change",
      formToken,
      { id: "" },
      html`<h2 id="change-title" tabindex="-1"></h2>
        ${dialsHtml({ level: DEFAULT_LEVEL, apps: "every" }, counts)}
        <footer>
          <button class="btn btn-ghost" type="button" data-close>Cancel</button
          ><button class="btn btn-primary save" type="submit">Save</button>
        </footer>`,
      "",
    )}
  </dialog>`

const CHANGE_SCRIPT = changeScriptSource

/**
 * The Agents page: the token panel's tabs and the Connect sheet's steps (a tile opens one, Back and Cancel go to the first,
 * closing starts over).
 */
const PICK_SCRIPT = pickScriptSource

/** A token as its row and sheets name it: its label, capitalized. */
const tokenName = (label: string) =>
  label === "" ? "No label" : label.charAt(0).toUpperCase() + label.slice(1)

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
        html`<div class="crow" data-token="${t.id}">
          <span class="agent-mark key" aria-hidden="true">${icon("key")}</span
          ><span class="name"
            ><b>${tokenName(t.label)}</b
            ><small class="small line">${dialsLine(t.apps, t.level)}</small
            ><small title="Made ${day(t.created)}"
              >${t.expires === null ? "Never expires" : `Expires ${day(t.expires)}`}</small
            ></span
          ><span class="acts"
            >${changeButton("tokens", t.id, tokenName(t.label), t.apps, t.level)}${form("tokens/revoke", formToken, { id: t.id }, html`<button class="btn btn-ghost btn-square" type="submit" aria-label="Revoke ${t.label === "" ? "this token" : t.label}" title="Revoke">${icon("x")}</button>`, "")}</span
          >
        </div>`,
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

  const body = html`<div class="top">
      <div class="head head-act">
        <div><h1>Agents</h1></div>
        ${
          empty
            ? ""
            : html`<div class="actions">
                <button type="button" class="btn btn-primary" data-open="connect">
                  ${icon("plus")}<span class="long">Connect an agent</span
                  ><span class="short">Connect</span>
                </button>
              </div>`
        }
      </div>
      ${saidHtml(notice, mcp)}
    </div>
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
    ${agentConnectDialog(origin, address, make)} ${changeSheet(data.counts, formToken)}`

  return shell(
    workspace,
    top,
    navOf(data),
    "agents",
    body,
    undefined,
    `${DIALS_SCRIPT}
${CHANGE_SCRIPT}
${PICK_SCRIPT}`,
  )
}

/** One of your agents' page: its sign-in at /agents/<id>. */
const agentHref = (id: string) => `/agents/${encodeURIComponent(id)}`

/** Access other than what a new sign-in gets (every app, everything), which the list shows. */
const limited = (g: SignedIn) => g.apps !== "every" || g.level !== DEFAULT_LEVEL
