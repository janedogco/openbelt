import * as Match from "effect/Match"
import type { ConnectionView } from "@openbelt/model"
import { aiProviderName, formatCreditSummary } from "../../lib/ai-shared.ts"
import { connectLink, RANK } from "../../connections/access.ts"
import { connectionLabel, icon } from "../home/index.ts"
import { aiChipHtml, aiStackHtml } from "../ui/ai-chips.ts"
import { html, type SafeHtml } from "../ui/html.ts"
import { aboutOf } from "./connection-about.ts"
import {
  allowedSaid,
  connectionHref,
  connectionState,
  needsAppOf,
  stoppedOf,
} from "./connections-shared.ts"
import { and, day, form, LEVEL_BUTTON, markHtml, nameTile } from "./shared.ts"
import type { AccountData, AiSummary, WorkspaceData } from "./types.ts"

const accessNoteOf = (view: ConnectionView) => {
  const chose = view.ownLevel !== "all" && RANK[view.ownLevel] < RANK[view.level]

  const notes = [
    ...(chose ? ["your choice"] : []),
    ...(view.ownOff.length === 0 || view.gets === "none"
      ? []
      : [`${view.ownOff.length} ${view.ownOff.length === 1 ? "tool" : "tools"} off`]),
    ...(view.asked === undefined ? [] : [`asked for ${LEVEL_BUTTON[view.asked].toLowerCase()}`]),
  ]

  if (notes.length > 0) return notes.join(" · ")

  if (view.levelFrom.startsWith("group:")) return `via ${view.levelFrom.slice("group:".length)}`

  return ""
}

const onToolsCount = (view: ConnectionView) => {
  const prefix = `${view.connection}.`

  return view.tools.filter((t) => {
    const name = t.tool.startsWith(prefix) ? t.tool.slice(prefix.length) : t.tool

    return (
      !t.disabled &&
      view.level !== "none" &&
      view.gets !== "none" &&
      !(view.gets === "read" && !t.readOnly) &&
      !view.ownOff.includes(name)
    )
  }).length
}

const connectionCard = (
  view: ConnectionView,
  admins: ReadonlyArray<string>,
  admin: boolean,
  keep: Readonly<Record<string, string>>,
  icons: AccountData["icons"],
): SafeHtml => {
  const label = connectionLabel(view.connection)
  const said = connectionState(view, label, admins, admin)
  const about = aboutOf(view)
  const note = accessNoteOf(view)
  const href = connectionHref(view.connection, keep)
  const stopped = stoppedOf(view)

  const tools = view.tools.length === 0 ? "-" : `${onToolsCount(view)} / ${view.tools.length} on`
  const accessText = `${LEVEL_BUTTON[view.gets]}${note === "" ? "" : ` · ${note}`}`

  const meta = Match.value(view.credential).pipe(
    Match.when("workspace", () => `Workspace account · ${accessText}`),
    Match.when("none", () => `No sign-in · ${accessText}`),
    Match.orElse(() => accessText),
  )

  const footRight =
    stopped !== undefined && stopped.whose === "me"
      ? html`<a
          class="btn btn-secondary c-card-act"
          href="${view.signIn === "oauth" ? connectLink("", view.connection) : href}"
          ${view.signIn === "oauth" ? html` data-connect="me"` : ""}
          >Reconnect</a
        >`
      : view.problem !== undefined
        ? html`<a class="btn btn-secondary c-card-act" href="${href}">Review</a>`
        : needsAppOf(view, admin)
          ? html`<a class="btn btn-secondary c-card-act" href="${href}">Finish setup</a>`
          : view.yourToken === "missing" && view.workspaceToken !== "set"
            ? html`<a
                class="btn btn-secondary c-card-act"
                href="${view.signIn === "oauth" ? connectLink("", view.connection) : href}"
                ${view.signIn === "oauth" ? html` data-connect="me"` : ""}
                >Connect</a
              >`
            : html`<span class="c-card-tools">${tools}</span>`

  return html`<div
    class="c-card"
    data-connection="${view.connection}"
    data-find="${`${label} ${view.connection} ${about}`.toLowerCase()}"
  >
    <div class="c-card-top">
      ${markHtml(view, label, icons[view.connection])}
      <div class="c-card-txt">
        <div class="c-card-head">
          <a class="c-card-link" href="${href}"><b>${label}</b></a>
          <span class="state is-${said.tone}">${said.word}</span>
        </div>
        ${about === "" ? "" : html`<p>${about}</p>`}
      </div>
    </div>
    <div class="c-card-foot">
      <span class="c-card-meta">${meta}</span>
      ${footRight}
    </div>
  </div>`
}

export const yoursCards = (
  given: ReadonlyArray<ConnectionView>,
  admins: ReadonlyArray<string>,
  admin: boolean,
  keep: Readonly<Record<string, string>>,
  icons: AccountData["icons"],
): SafeHtml => html`<div class="c-cards" id="usable">
  ${given.map((v) => connectionCard(v, admins, admin, keep, icons))}
</div>`

/** An app that asked for accounts while you used it: its tile and name, what it wants, then Review and Not now (×). */
export const needRow = (
  app: string,
  asked: ReadonlyArray<AccountData["asks"][number]>,
  formToken: string,
): SafeHtml => {
  const named = asked.map((a) => a.connection)
  const review = `/connections?${new URLSearchParams({ connect: named[0] ?? "", app }).toString()}`

  const notNow = form(
    "asks/dismiss",
    formToken,
    { connection: named.join(","), app, tab: "needs" },
    html`<button
      class="btn btn-ghost btn-square"
      type="submit"
      aria-label="Not now"
      title="Not now"
    >
      ${icon("x")}
    </button>`,
    "",
  )

  return html`<div class="nrow" data-ask="${app}">
    ${nameTile(app)}<span class="t"
      ><b>${app}</b
      ><span>Wants to use your ${and(named.map((n) => connectionLabel(n)))}</span></span
    ><span class="acts"><a class="btn btn-secondary" href="${review}">Review</a>${notNow}</span>
  </div>`
}

const ACCOUNT_SHORT: Readonly<Record<WorkspaceData["connections"][number]["credential"], string>> =
  {
    none: "No sign-in",
    person: "Personal",
    workspace: "Workspace",
    both: "Personal or workspace",
  }

const overridesOf = (c: WorkspaceData["connections"][number]) => {
  const groups = Object.keys(c.groups).toSorted()
  const people = Object.keys(c.people).length

  const parts = [
    ...groups,
    ...(people === 0 ? [] : [`+${people} ${people === 1 ? "person" : "people"}`]),
  ]

  return parts.join(", ")
}

/** Connections' Workspace tab: Needs attention pinned above Active, with Account, Access, and Connected adoption bars. */
export const workspaceList = (
  data: WorkspaceData,
  views: ReadonlyArray<ConnectionView>,
): SafeHtml => {
  const peopleCount = data.people.length
  const viewByName = new Map(views.map((v) => [v.connection, v]))

  const stateOf = (c: WorkspaceData["connections"][number]) => {
    const { status } = c

    if (status.problem !== null)
      return { word: "Not working", tone: "error" as const, issue: true, action: "Review" }

    if (c.credential === "none")
      return { word: "Ready", tone: "success" as const, issue: false, action: null }

    if (status.needsApp)
      return { word: "Needs setup", tone: "warning" as const, issue: true, action: "Finish setup" }

    if (status.workspaceSignIn === "stopped")
      return {
        word: "Workspace sign-in stopped",
        tone: "error" as const,
        issue: true,
        action: "Reconnect",
      }

    if (status.workspaceSignIn === "missing" && c.credential === "workspace")
      return { word: "Not connected", tone: "muted" as const, issue: false, action: null }

    if (c.credential === "workspace" || status.workspaceSignIn === "set")
      return { word: "Ready", tone: "success" as const, issue: false, action: null }

    return {
      word: `${status.connected} of ${peopleCount} connected`,
      tone: status.connected === 0 ? ("muted" as const) : ("success" as const),
      issue: false,
      action: null,
      adoption: { connected: status.connected, total: peopleCount },
    }
  }

  const annotated = data.connections.map((c) => {
    const label = connectionLabel(c.connection)
    const view = viewByName.get(c.connection)
    const about = view === undefined ? "" : aboutOf(view)
    const state = stateOf(c)
    const overrides = overridesOf(c)

    return { c, label, about, state, overrides }
  })

  const issues = annotated
    .filter((x) => x.state.issue)
    .toSorted(
      (a, b) =>
        Number(b.state.tone === "error") - Number(a.state.tone === "error") ||
        a.label.localeCompare(b.label),
    )

  const active = annotated
    .filter((x) => !x.state.issue)
    .toSorted((a, b) => a.label.localeCompare(b.label))

  const issueRows = issues.map(({ c, label, about, state }) => {
    const detail = [about, ACCOUNT_SHORT[c.credential], LEVEL_BUTTON[c.everyone]]
      .filter((s) => s !== "")
      .join(" · ")

    return html`<div
      class="crow ct-issue"
      data-connection="${c.connection}"
      data-find="${`${label} ${c.connection} ${about} ${state.word}`.toLowerCase()}"
    >
      ${markHtml(c, label, data.icons[c.connection])}<span class="name"
        ><a href="/connections/${encodeURIComponent(c.connection)}"><b>${label}</b></a
        ><small>${detail}</small></span
      ><span class="ct-cell ct-stat"><span class="state is-${state.tone}">${state.word}</span></span
      ><a class="btn btn-secondary ct-act" href="/connections/${encodeURIComponent(c.connection)}"
        >${state.action ?? "Review"}</a
      >
    </div>`
  })

  const activeRows = active.map(({ c, label, about, state, overrides }) => {
    const href = `/connections/${encodeURIComponent(c.connection)}`
    const adoption = "adoption" in state ? state.adoption : undefined

    const pct =
      adoption !== undefined && adoption.total > 0
        ? Math.min(100, Math.round((adoption.connected / adoption.total) * 100))
        : 0

    const connectedCell =
      adoption !== undefined && adoption.total > 0
        ? html`<span class="ct-adopt" title="${state.word}">
            <span class="ct-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
            <span class="ct-adopt-txt">${adoption.connected} / ${adoption.total}</span>
          </span>`
        : html`<span class="state is-${state.tone}">${state.word}</span>`

    const mobileMeta = html`<span class="ct-ws-mmeta"
      ><span>${ACCOUNT_SHORT[c.credential]}</span><span class="sep">·</span
      ><span>${LEVEL_BUTTON[c.everyone]}${overrides === "" ? "" : ` (${overrides})`}</span>${
        adoption !== undefined && adoption.total > 0
          ? html`<span class="sep">·</span
              ><span class="mbar" aria-hidden="true"><i style="width:${pct}%"></i></span>`
          : ""
      }</span
    >`

    return html`<a
      class="crow ct-row ct-ws"
      href="${href}"
      data-connection="${c.connection}"
      data-find="${`${label} ${c.connection} ${about} ${overrides}`.toLowerCase()}"
      >${markHtml(c, label, data.icons[c.connection])}<span class="name"
        ><b>${label}</b>${about === "" ? "" : html`<small>${about}</small>`}</span
      ><span class="ct-cell ct-acct">${ACCOUNT_SHORT[c.credential]}</span
      ><span class="ct-cell ct-access"
        ><b${c.everyone === "none" ? html` class="is-muted"` : ""}>${LEVEL_BUTTON[c.everyone]}</b
        >${overrides === "" ? "" : html`<small>${overrides}</small>`}</span
      ><span class="ct-cell ct-stat">${connectedCell}</span>${icon("chevronRight")}${mobileMeta}</a
    >`
  })

  const activeTable = html`<div class="list ct-table">
    <div class="ct-head ct-ws" aria-hidden="true">
      <span>Connection</span><span>Account</span><span>Access</span><span>Connected</span
      ><span></span>
    </div>
    ${activeRows}
  </div>`

  if (issues.length === 0) return html`<div class="ct-groups" id="workspace">${activeTable}</div>`

  return html`<div class="ct-groups" id="workspace">
    <div class="ct-group">
      <header class="ct-group-head">
        <h2>Needs attention</h2>
        <span class="n ct-warn-n">${issues.length}</span>
      </header>
      <div class="list ct-issue-list">${issueRows}</div>
    </div>
    ${
      active.length === 0
        ? ""
        : html`<div class="ct-group">
            <header class="ct-group-head">
              <h2>Active</h2>
              <span class="n">${active.length}</span>
            </header>
            ${activeTable}
          </div>`
    }
  </div>`
}

/** Dedicated dual-scope AI provider page (?tab=ai): Your AI (personal override) and Workspace AI (shared default). */
export const aiProviderView = (workspace: string, admin: boolean, ai: AiSummary): SafeHtml => {
  const back = encodeURIComponent("/connections?tab=ai")
  const personalHref = `/_ai/connect?return=${back}`
  const workspaceHref = `/_ai/connect?scope=workspace&return=${back}`

  const personalCredit =
    ai.personal === null
      ? null
      : formatCreditSummary({
          limit: ai.personal.creditLimit,
          limitRemaining: ai.personal.creditRemaining,
        })

  const workspaceCredit =
    ai.workspace === null
      ? null
      : formatCreditSummary({
          limit: ai.workspace.creditLimit,
          limitRemaining: ai.workspace.creditRemaining,
        })

  const personalCard =
    ai.personal !== null
      ? html`<div class="ai-scope-card" data-ai-strip="personal">
          <div class="ai-scope-head">
            <div class="ai-scope-left">
              ${aiChipHtml(ai.personal.provider, "sm")}
              <div>
                <b>Your AI · ${aiProviderName(ai.personal.provider)}</b>
                <small
                  >${
                    personalCredit ??
                    ai.personal.email ??
                    ai.personal.label ??
                    `Personal AI in ${workspace}`
                  }</small
                >
              </div>
            </div>
            <div class="ai-scope-acts">
              <span class="state is-success">Ready</span>
              <a class="btn btn-secondary ai-scope-btn" href="${personalHref}">Change</a>
            </div>
          </div>
        </div>`
      : ai.workspace !== null
        ? html`<div class="ai-scope-card" data-ai-strip="personal">
            <div class="ai-scope-head">
              <div class="ai-scope-left">
                <span class="ai-chip sm ai-chip-neutral">${icon("sparkles")}</span>
                <div>
                  <b>Your AI</b>
                  <small>Inheriting Workspace AI (${aiProviderName(ai.workspace.provider)})</small>
                </div>
              </div>
              <a class="btn btn-primary ai-scope-btn" href="${personalHref}">Connect your own</a>
            </div>
            <div class="ai-scope-foot">Optional: use your own provider and billing.</div>
          </div>`
        : html`<div class="ai-scope-card" data-ai-strip="personal">
            <div class="ai-scope-head">
              <div class="ai-scope-left">
                ${aiStackHtml()}
                <div>
                  <b>Your AI</b>
                  <small
                    >${
                      ai.apiKeyConfigured
                        ? "Server API key active"
                        : `For Studio and AI apps in ${workspace}`
                    }</small
                  >
                </div>
              </div>
              <div class="ai-scope-acts">
                ${ai.apiKeyConfigured ? html`<span class="state is-success">Ready</span>` : ""}
                <a class="btn btn-primary ai-scope-btn" href="${personalHref}"
                  >${ai.apiKeyConfigured ? "Connect your own" : "Connect"}</a
                >
              </div>
            </div>
            <div class="ai-scope-foot">Connect OpenRouter, OpenCode Go, Anthropic, or OpenAI.</div>
          </div>`

  const workspaceDetail =
    ai.workspace === null
      ? `Shared default for everyone in ${workspace}`
      : workspaceCredit !== null
        ? `Shared default for ${workspace} · ${workspaceCredit}`
        : ai.workspace.label !== null && ai.workspace.label !== ""
          ? `Shared default for ${workspace} · ${ai.workspace.label}`
          : `Shared default for everyone in ${workspace}`

  const workspaceCard =
    !admin && ai.workspace === null
      ? html``
      : ai.workspace !== null
        ? html`<div class="ai-scope-card is-muted" data-ai-strip="workspace">
            <div class="ai-scope-head">
              <div class="ai-scope-left">
                ${aiChipHtml(ai.workspace.provider, "sm")}
                <div>
                  <b>Workspace AI · ${aiProviderName(ai.workspace.provider)}</b>
                  <small>${workspaceDetail}</small>
                </div>
              </div>
              <div class="ai-scope-acts">
                <span class="state is-success">Ready</span>
                ${admin ? html`<a class="btn btn-secondary ai-scope-btn" href="${workspaceHref}">Change</a>` : ""}
              </div>
            </div>
          </div>`
        : html`<div class="ai-scope-card is-muted" data-ai-strip="workspace">
            <div class="ai-scope-head">
              <div class="ai-scope-left">
                ${aiStackHtml()}
                <div>
                  <b>Workspace AI</b>
                  <small>${workspaceDetail}</small>
                </div>
              </div>
              <div class="ai-scope-acts">
                <span class="state is-muted">Not set</span>
                <a class="btn btn-secondary ai-scope-btn" href="${workspaceHref}">Connect</a>
              </div>
            </div>
          </div>`

  return html`<div class="ai-inherit" id="ai-provider">${personalCard}${workspaceCard}</div>`
}

/** One row per app: the accounts it may use, since the first was allowed; Revoke takes back all of them. */
export const consentsList = (
  data: AccountData,
  formToken: string,
  asking: Readonly<Record<string, string>>,
): SafeHtml => {
  const viewOf = (name: string) => data.connections.find((v) => v.connection === name)

  return html`<div class="list">
    ${[...Map.groupBy(data.consents, (c) => c.app)].map(([app, its]) => {
      const named = its.map((c) => c.connection)
      const first = its.map((c) => c.granted).toSorted()[0] ?? ""

      const what = its
        .map((c) => `${connectionLabel(c.connection)}: ${allowedSaid(data, c.connection, c.tools)}`)
        .join("\n")

      return html`<div class="row" data-consent="${app}/${named.join(",")}">
        ${nameTile(app)}
        <div class="about">
          <b>${app}</b
          ><span class="small" title="${what}"
            >${and(named.map(connectionLabel))} · since ${day(first)}</span
          >
        </div>
        <span class="marks"
          >${named.map((n) => markHtml(viewOf(n) ?? { connection: n }, connectionLabel(n), data.icons[n]))}</span
        >${form("revoke", formToken, { ...asking, app, connection: named.join(",") }, html`<button class="btn btn-secondary" type="submit">Revoke</button>`, "")}
      </div>`
    })}
  </div>`
}
