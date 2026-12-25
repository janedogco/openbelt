import { accountScript, accountCss } from "../home/ai-accounts.ts"
import * as Match from "effect/Match"
import browseScriptSource from "@openbelt/client/pages-connections-browse.browser.js" with { type: "text" }
import toolsScriptSource from "@openbelt/client/pages-connections-tools.browser.js" with { type: "text" }
import type { ConnectionView } from "@openbelt/model"
import { connectLink } from "../../connections/access.ts"
import { type Provider, providerById } from "../../connections/providers.ts"
import { type Stopped, stoppedOf } from "../../objects/workspace/view-models.ts"
import { connectionLabel, icon, toolSaid } from "../home/index.ts"
import { html, type SafeHtml } from "../ui/html.ts"
import { frame } from "./layout.ts"
import { ago, and, askAdmins, day, FIND_SCRIPT, form, GIVES } from "./shared.ts"
import type { AccountData, Nav, SettingsTop } from "./types.ts"

const TOOLS_SCRIPT = toolsScriptSource

const BROWSE_SCRIPT = browseScriptSource

export const mainShell = (
  title: string,
  workspace: string,
  top: SettingsTop,
  nav: Nav,
  body: SafeHtml,
  path: string,
  action?: SafeHtml,
) =>
  frame({
    title: `${title} · ${workspace} · OpenBelt`,
    css: path.includes("tab=ai") ? accountCss : "",
    top,
    workspace,
    nav,
    here: "connections",
    action,
    body,
    address: `if (location.pathname !== ${JSON.stringify(path.split("?")[0])}) history.replaceState(history.state, "", ${JSON.stringify(path)} + location.hash)`,
    script: `${FIND_SCRIPT}\n${TOOLS_SCRIPT}\n${BROWSE_SCRIPT}\n${path.includes("tab=ai") ? accountScript : ""}`,
  })

type Known = { readonly connection: string; readonly provider?: string }

export const providerOf = (view: Known) =>
  view.provider === undefined ? undefined : providerById(view.provider)

export const makerOf = (view: Known) => {
  const p = providerOf(view)

  return p?.maker ?? p?.name ?? connectionLabel(view.connection)
}

export { stoppedOf } from "../../objects/workspace/view-models.ts"

const stoppedSaid = (stopped: Stopped, label: string) => {
  const when = stopped.at === null ? "" : ` ${ago(stopped.at)}`
  const whose = stopped.whose === "workspace" ? "the workspace's" : "your"

  return Match.value(stopped.kind).pipe(
    Match.when("refused", () => `${label} stopped accepting ${whose} sign-in${when}.`),
    Match.when(
      "forgotten",
      () => `${label} no longer recognizes OpenBelt${when}, so ${whose} sign-in stopped working.`,
    ),
    Match.when("stopped", () =>
      stopped.whose === "workspace"
        ? `The workspace's ${label} sign-in stopped working${when}.`
        : `Your ${label} sign-in stopped working${when}.`,
    ),
    Match.exhaustive,
  )
}

export const needsAppOf = (view: ConnectionView, admin: boolean) => admin && view.needsApp === true

export const scopeWords = (scope: string) =>
  /write|modify|manage|admin|delete|send|compose/i.test(scope)
    ? "edit access"
    : /read/i.test(scope)
      ? "read access"
      : "more access"

export const signInForm = (
  action: "connect" | "disconnect",
  label: string,
  formToken: string,
  hidden: Readonly<Record<string, string>>,
  here: string,
  whose: "me" | "workspace",
  again = false,
  says?: string,
  variant: "primary" | "secondary" | "ghost" = "primary",
): SafeHtml =>
  form(
    action,
    formToken,
    { ...hidden, whose, here },
    action === "connect"
      ? html`<button class="btn btn-${variant}" type="submit" data-connect="${whose}">
          ${icon("plug")}${says ?? (again ? "Connect again" : whose === "workspace" ? `Connect ${label} for the workspace` : `Connect ${label}`)}
        </button>`
      : html`<button class="btn btn-secondary" type="submit" data-disconnect="${whose}">
          ${says ?? (whose === "workspace" ? "Disconnect for the workspace" : "Disconnect")}
        </button>`,
    "actions",
  )

export const connectButton = (connection: string, words: string): SafeHtml =>
  html`<a class="btn btn-primary" href="${connectLink("", connection)}" data-connect="me"
    >${icon("plug")}${words}</a
  >`

const offFor = (from: string, label: string) =>
  from.startsWith("group:")
    ? `Off for the ${from.slice("group:".length)} group.`
    : from.startsWith("person:")
      ? `An admin turned ${label} off for you.`
      : `Off for everyone not in a group that has it.`

type ConnectionState = {
  readonly word: string
  readonly tone: "muted" | "error" | "warning" | "success"
  readonly about: SafeHtml | null
}

export const connectionState = (
  view: ConnectionView,
  label: string,
  admins: ReadonlyArray<string>,
  admin: boolean,
): ConnectionState => {
  const ask = askAdmins(admins)

  if (view.level === "none")
    return {
      word: "Not given to you",
      tone: "muted",
      about: admin
        ? html`Your level on ${label} is none: see <a href="#who">Who has access</a>.`
        : html`${offFor(view.levelFrom, label)}`,
    }

  if (view.ownLevel === "none")
    return {
      word: "Off (your choice)",
      tone: "muted",
      about: html`You turned it off for yourself: your agents and apps can't use it for you. Your
      workspace gives you ${GIVES[view.level]}; turn it back on below.`,
    }

  if (view.problem !== undefined)
    return {
      word: "Not working",
      tone: "error",
      about: admin
        ? null
        : html`OpenBelt couldn't reach ${label} the last time it
          checked${view.tools.length === 0 ? ", so it has no tools yet" : ", so calls may fail"}.
          Ask ${ask} to look at it.`,
    }

  const stopped = stoppedOf(view)

  if (stopped !== undefined)
    return {
      word: stopped.whose === "me" || admin ? "Needs you" : "Stopped working",
      tone: "error",
      about: html`${stoppedSaid(stopped, label)}
      ${
        stopped.whose === "me"
          ? `Agents and apps can't use ${label} as you until you connect it again.`
          : admin
            ? `Agents and apps can't use the workspace's ${label} until you connect it again.`
            : `Agents and apps can't use the workspace's ${label} until ${ask} connects it again.`
      }`,
    }

  if (needsAppOf(view, admin))
    return {
      word: "Needs setup",
      tone: "warning",
      about: null,
    }

  const set =
    view.credential === "none" || view.yourToken === "set" || view.workspaceToken === "set"

  if (set && view.tools.length > 0 && view.tools.every((t) => !t.usable))
    return {
      word: "No tools for you",
      tone: "muted",
      about:
        view.level === "read"
          ? html`You can use the tools that only read, and none of its ${view.tools.length}
            do.${admin ? "" : ` Ask ${ask} if you need one.`}`
          : html`An admin turned off the tools you could
            use.${admin ? "" : ` Ask ${ask} if you need one.`}`,
    }

  if (view.credential === "none")
    return {
      word: "Ready",
      tone: "success",
      about: html`It takes no sign-in: nothing to set up.`,
    }

  if (view.yourToken === "set")
    return {
      word: "Connected",
      tone: "success",
      about:
        view.signIn === "oauth"
          ? html`Agents and apps use ${label} as you. OpenBelt keeps your sign-in fresh.`
          : html`Agents and apps use ${label} as you, with your own token.`,
    }

  if (view.workspaceToken === "set")
    return {
      word: "Ready",
      tone: "success",
      about:
        view.yourToken === "missing"
          ? html`Calls use the workspace's account. To use ${label} as yourself instead,
            ${view.signIn === "oauth" ? "connect your own" : "paste your own token"}.`
          : html`Calls use the workspace's account. Nothing to set up.`,
    }

  if (view.yourToken === "missing")
    return {
      word: "Not connected",
      tone: "muted",
      about:
        view.signIn === "oauth"
          ? html`Connect to use ${label} as you: you sign in to ${makerOf(view)} and allow OpenBelt.`
          : html`Paste a personal access token to use ${label} as you.`,
    }

  return {
    word: "Not set up",
    tone: "muted",
    about: admin
      ? html`Not connected for the workspace yet.
        ${view.signIn === "oauth" ? "Connect it once, for everyone." : "Add the workspace's token once, for everyone."}`
      : html`Not set up yet. Ask ${ask} to
        ${view.signIn === "oauth" ? "connect it for the workspace" : "add the workspace's token"}.`,
  }
}

export const allowedSaid = (
  data: AccountData,
  connection: string,
  tools: ReadonlyArray<string>,
) => {
  const listed = data.connections.find((v) => v.connection === connection)?.tools ?? []

  return tools
    .map((t) =>
      t === "*"
        ? "every tool"
        : toolSaid(
            `${connection}.${t}`,
            listed.find((l) => l.tool === `${connection}.${t}`)?.description ?? "",
          ).name,
    )
    .map((said, i) => (i === 0 ? said : said.charAt(0).toLowerCase() + said.slice(1)))
    .join(", ")
}

export const connectionHref = (connection: string, keep: Readonly<Record<string, string>>) => {
  const query = new URLSearchParams(keep).toString()

  return `/connections/${encodeURIComponent(connection)}${query === "" ? "" : `?${query}`}`
}

export const fromYou = (from: string) =>
  from.startsWith("group:")
    ? `the ${from.slice("group:".length)} group`
    : from.startsWith("person:")
      ? "an exception an admin set for you"
      : "everyone's level"

/** What tools let you do, as one phrase: "see your profile and your pull requests" (a shared verb said once). */
export const doing = (
  tools: ReadonlyArray<{ readonly tool: string; readonly description: string }>,
) => {
  const names = tools.map((t) =>
    toolSaid(t.tool, t.description).name.replace(/^./, (c) => c.toLowerCase()),
  )

  const verb = names[0]?.split(" ")[0] ?? ""
  const shared = names.length > 1 && names.every((n) => n.split(" ")[0] === verb)

  return `${shared ? `${verb} ` : ""}${and(names.map((n) => (shared ? n.slice(verb.length + 1) : n)))}`
}

export const toolTitle = (t: ConnectionView["tools"][number]): SafeHtml =>
  html`<span class="tname" title="${t.tool}">${toolSaid(t.tool, t.description).name}</span>`

export const byTitle = (tools: ConnectionView["tools"]) =>
  tools.toSorted(
    (x, y) =>
      toolSaid(x.tool, x.description).name.localeCompare(toolSaid(y.tool, y.description).name) ||
      x.tool.localeCompare(y.tool),
  )

/** A connection's tools for someone who doesn't have it: what reads and what edits, A to Z, five of each until Show all. */
export const toolsOffHtml = (tools: ConnectionView["tools"]): SafeHtml => {
  const sorted = byTitle(tools)
  const reads = sorted.filter((t) => t.readOnly)
  const edits = sorted.filter((t) => !t.readOnly)
  const each = reads.length > 0 && edits.length > 0 ? 5 : 10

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
    <div class="tgroups">${group("Read", reads)}${group("Edit", edits)}</div>
    ${
      reads.length > each || edits.length > each
        ? html`<button class="btn btn-secondary" type="button" data-showall>
            Show all ${tools.length} tools
          </button>`
        : ""
    }
  </section>`
}

/** Past this many tools, a connection's list gets a search field. */
const TOOLS_FILTERED = 8

const toolGroup = (
  kind: "read" | "edit",
  title: string,
  list: ReadonlyArray<SafeHtml>,
  open: boolean,
  toggle: SafeHtml = html``,
): SafeHtml =>
  list.length === 0
    ? html``
    : html`<div class="tool-group" data-group="${kind}">
        <div class="list trows acc-grp" data-open="${open ? "true" : "false"}">
          <div class="acc-head">
            <button class="acc-trigger" type="button" aria-expanded="${open ? "true" : "false"}">
              ${icon("chevronDown")}<b>${title}</b>
            </button>
            ${toggle}
          </div>
          <div class="acc-body">${list}</div>
        </div>
      </div>`

type ToolSection = {
  readonly rows: ReadonlyArray<SafeHtml>
  readonly open: boolean
  readonly toggle: SafeHtml
}

/**
 * A connection's Tools: for a long list, a search field, then collapsible Read and Edit cards with a master switch
 * and a switch per tool (TOOLS_SCRIPT filters rows, expands matches, and toggles cards in the page).
 */
export const toolsHtml = (read: ToolSection, edit: ToolSection): SafeHtml => {
  const n = read.rows.length + edit.rows.length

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
        </div>`

  return html`<section id="tools">
    <header><h2>Tools</h2></header>
    ${bar}
    ${toolGroup("read", "Read", read.rows, read.open, read.toggle)}${toolGroup("edit", "Edit", edit.rows, edit.open, edit.toggle)}
    <p class="muted" id="tools-none" hidden>No tool matches.</p>
  </section>`
}

export const workspaceTokenRow = (
  view: ConnectionView,
  label: string,
  formToken: string,
  hidden: Readonly<Record<string, string>>,
  added: { readonly by: string; readonly at: string } | undefined,
  stopped: Stopped | undefined,
  p: Provider | undefined,
): SafeHtml => {
  const getKey =
    p?.signIn === "token"
      ? html` <a class="inline-link" href="${p.tokenAt}" target="_blank" rel="noopener noreferrer"
          >Get a key${icon("externalLink")}</a
        >`
      : html``

  if (view.workspaceToken === "set" && stopped?.whose !== "workspace")
    return html`<div class="row">
      <span class="state is-success" aria-hidden="true"></span>
      <div class="about">
        <b>Connected for the workspace</b
        ><span class="small"
          >${
            view.credential === "both"
              ? "Used while you have none"
              : added === undefined
                ? "API key set"
                : `API key set · Added by ${added.by} · ${day(added.at)}`
          }</span
        >
      </div>
      <div class="row-acts">
        <button class="btn btn-secondary" type="button" data-open="ws-token-replace">Replace</button
        >${form(
          "token/clear",
          formToken,
          { ...hidden, whose: "workspace" },
          html`<button class="btn btn-ghost" type="submit">Remove</button>`,
          "",
        )}
      </div>
    </div>`

  return html`<div class="row token-card-row">
    <span
      class="state is-${stopped?.whose === "workspace" ? "error" : "muted"}"
      aria-hidden="true"
    ></span>
    <div class="about">
      <b>Workspace API key not set</b
      ><span class="small"
        >${
          view.credential === "both"
            ? "Used while someone has none."
            : "Add once, for everyone in the workspace."
        }${getKey}</span
      >
    </div>
    ${form(
      "token",
      formToken,
      { ...hidden, whose: "workspace" },
      html`<input
          class="input"
          type="password"
          name="token"
          autocomplete="off"
          placeholder="Paste API key"
          aria-label="Workspace ${label} API key"
          required
        /><button class="btn btn-primary" type="submit">Save</button>`,
      "token-inline-form",
    )}
  </div>`
}

export const workspaceTokenReplaceDialog = (
  label: string,
  maker: string,
  formToken: string,
  hidden: Readonly<Record<string, string>>,
  p: Provider | undefined,
): SafeHtml =>
  html`<dialog
    class="card made overlay"
    id="ws-token-replace"
    aria-labelledby="ws-token-replace-title"
  >
    <header><h2 id="ws-token-replace-title">Replace ${label} API key</h2></header>
    ${form(
      "token",
      formToken,
      { ...hidden, whose: "workspace" },
      html`<div class="field">
          <div class="key-label-row">
            <label for="ws-replace-key">Workspace API key</label>
            ${
              p?.signIn === "token"
                ? html`<a
                    class="key-help"
                    href="${p.tokenAt}"
                    target="_blank"
                    rel="noopener noreferrer"
                    >Open ${maker} keys${icon("externalLink")}</a
                  >`
                : ""
            }
          </div>
          <input
            class="input"
            id="ws-replace-key"
            name="token"
            type="password"
            autocomplete="off"
            placeholder="Paste new API key"
            required
            autofocus
          />
          <span class="small">Replaces the current key for everyone right away.</span>
        </div>
        <div class="actions">
          <button class="btn btn-ghost" type="button" data-close>Cancel</button
          ><button class="btn btn-primary" type="submit">Save key</button>
        </div>`,
      "clientform",
    )}
  </dialog>`
