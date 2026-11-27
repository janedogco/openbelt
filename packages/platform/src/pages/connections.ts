import * as Match from "effect/Match"
import browseScriptSource from "../client/pages-connections-browse.browser.js" with { type: "text" }
import toolsScriptSource from "../client/pages-connections-tools.browser.js" with { type: "text" }
import { connectLink, RANK } from "../access.ts"
import { aboutOf } from "../connection-about.ts"
import { NOTE_MAX } from "../connections.ts"
import { connectionLabel, headingHtml, icon, sub, tiles, toolSaid } from "../home.ts"
import { html, type SafeHtml } from "../html.ts"
import type { ConnectionView } from "../model.ts"
import { providerById } from "../providers.ts"
import {
  askCard,
  askFields,
  askNeedsToken,
  askQuery,
  reviewBody,
  tokenStep,
} from "./connection-ask.ts"
import { decisionPage, frame } from "./layout.ts"
import {
  ago,
  and,
  andHtml,
  askAdmins,
  CAN,
  day,
  FIND_SCRIPT,
  form,
  GIVES,
  LEVEL_BUTTON,
  LEVEL_SAID,
  markHtml,
  nameTile,
  navOf,
  noMatch,
  noticeHtml,
  pairHtml,
  saidHtml,
  WHOSE,
} from "./shared.ts"
import type {
  AccountData,
  Asked,
  ConnectionsTab,
  Nav,
  Notice,
  SettingsTop,
  WorkspaceData,
} from "./types.ts"

const TOOLS_SCRIPT = toolsScriptSource

const BROWSE_SCRIPT = browseScriptSource

export const mainShell = (
  title: string,
  workspace: string,
  top: SettingsTop,
  nav: Nav,
  body: SafeHtml,
  path: string,
) =>
  frame({
    title: `${title} · ${workspace} · OpenBelt`,
    css: "",
    top,
    workspace,
    nav,
    here: "connections",
    body,
    address: `if (location.pathname !== ${JSON.stringify(path.split("?")[0])}) history.replaceState(null, "", ${JSON.stringify(path)} + location.hash)`,
    script: `${FIND_SCRIPT}\n${TOOLS_SCRIPT}\n${BROWSE_SCRIPT}`,
  })

type Known = { readonly connection: string; readonly provider?: string }

export const providerOf = (view: Known) =>
  view.provider === undefined ? undefined : providerById(view.provider)

export const makerOf = (view: Known) => {
  const p = providerOf(view)

  return p?.maker ?? p?.name ?? connectionLabel(view.connection)
}

type Stopped = {
  readonly kind: "refused" | "forgotten" | "stopped"
  readonly at: string | null
  readonly whose: "me" | "workspace"
}

export const stoppedOf = (view: ConnectionView): Stopped | undefined => {
  const reason = view.reconnectReason

  if (reason === undefined) return undefined

  const kind = Match.value(reason.kind).pipe(
    Match.whenOr("revoked", "expired", "rejected_after_refresh", () => "refused" as const),
    Match.when("registration", () => "forgotten" as const),
    Match.whenOr("cut_short", "rapt", "unsaved", () => "stopped" as const),
    Match.exhaustive,
  )

  return { kind, at: reason.at, whose: reason.whose === "yours" ? "me" : "workspace" }
}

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
    ? "write access"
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

const rowLine = (view: ConnectionView) => {
  const chose = view.ownLevel !== "all" && RANK[view.ownLevel] < RANK[view.level]

  return [
    ...(chose ? [`${LEVEL_SAID[view.gets]}, your choice`] : []),
    ...(view.ownOff.length === 0 || view.gets === "none"
      ? []
      : [`${view.ownOff.length} ${view.ownOff.length === 1 ? "tool" : "tools"} off by you`]),
    ...(view.asked === undefined
      ? []
      : [`you asked for ${LEVEL_BUTTON[view.asked].toLowerCase()}`]),
  ].join(" · ")
}

const connectionLink = (
  view: ConnectionView,
  admins: ReadonlyArray<string>,
  admin: boolean,
  keep: Readonly<Record<string, string>>,
  icons: AccountData["icons"],
): SafeHtml => {
  const label = connectionLabel(view.connection)
  const said = connectionState(view, label, admins, admin)
  const { tone } = said
  const word = said.word === "Connected" ? "Ready" : said.word
  const line = rowLine(view)

  return html`<a
    class="crow"
    href="${connectionHref(view.connection, keep)}"
    data-connection="${view.connection}"
    data-find="${`${label} ${view.connection}`.toLowerCase()}"
    >${markHtml(view, label, icons[view.connection])}<span class="name"
      ><b>${label}</b>${line === "" ? "" : html`<small>${line}</small>`}</span
    >${tone === "success" || word === "Not connected" ? "" : html`<span class="state is-${tone}">${word}</span>`}${icon("chevronRight")}</a
  >`
}

/**
 * What Connections' Needs you lists for its viewer: each sign-in of theirs that stopped, on a connection they can use, and each app
 * waiting for their accounts. The Connections count beside Settings' list is how many.
 */
export const needsOf = (data: Pick<AccountData, "connections" | "asks">) => ({
  stopped: data.connections.filter((v) => v.level !== "none" && stoppedOf(v)?.whose === "me"),
  apps: Map.groupBy(data.asks, (a) => a.app),
})

/** An app that asked for accounts while you used it: its tile and name, what it wants, then Review and Not now (×). */
const needRow = (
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

const BROWSE_PAGE = 24

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** Browse: a card for each connection the workspace doesn't give you: its mark, name, what it holds (aboutOf), and Add. */
const browseGrid = (
  views: ReadonlyArray<ConnectionView>,
  data: AccountData,
  admin: boolean,
  keep: Readonly<Record<string, string>>,
): SafeHtml =>
  html`<div class="cgrid" id="browse">
    ${views.map((v) => {
      const label = connectionLabel(v.connection)
      const about = aboutOf(v)
      const href = connectionHref(v.connection, keep)
      const action = addAction(v, href, admin, "btn-secondary")

      return html`<div
        class="ccard"
        data-connection="${v.connection}"
        data-find="${`${label} ${v.connection} ${about}`.toLowerCase()}"
      >
        <div class="ccard-top">${markHtml(v, label, data.icons[v.connection])}${action}</div>
        <a class="ccard-name" href="${href}">${label}</a
        >${about === "" ? "" : html`<span class="small">${about}</span>`}
      </div>`
    })}
  </div>`

/**
 * Add on a connection you don't have: Requested once you asked. An admin's goes to its page, where they give themselves
 * access; a member's opens the request window (addDialog), or the page without JavaScript.
 */
export const addAction = (
  v: ConnectionView,
  href: string,
  admin: boolean,
  kind: "btn-primary" | "btn-secondary",
): SafeHtml => {
  if (v.asked !== undefined) return html`<span class="requested">Requested</span>`

  const label = connectionLabel(v.connection)
  const reads = v.tools.filter((t) => t.readOnly)
  const changes = v.tools.filter((t) => !t.readOnly)

  const asks = admin
    ? html``
    : html` data-add data-label="${label}" data-about="${aboutOf(v)}"
      data-read="${reads.length === 0 ? "" : upper(doing(reads))}"
      data-change="${changes.length === 0 ? "" : `Also ${doing(changes)}`}"`

  return html`<a class="btn ${kind} add" href="${href}" ${asks}>${icon("plus")}Add</a>`
}

/** What Add opens: how much to ask for, and why. BROWSE_SCRIPT fills it from the card or the page. */
export const addDialog = (formToken: string, back: Readonly<Record<string, string>>): SafeHtml =>
  html`<dialog class="sheet overlay adddlg" id="add" aria-labelledby="add-title">
    ${form(
      "mine/ask",
      formToken,
      { connection: "", ...back },
      html`<div class="add-head">
          <span class="add-mark"></span>
          <div>
            ${headingHtml("h2", "Add", sub(""), { id: "add-title", cls: "small add-about" })}
          </div>
        </div>
        <div class="levels">
          <label class="level"
            ><input type="radio" name="want" value="read" checked /><span
              ><b>Read only</b><span class="small add-read"></span></span></label
          ><label class="level add-all"
            ><input type="radio" name="want" value="all" /><span
              ><b>Read and edit</b><span class="small add-change"></span></span
          ></label>
        </div>
        <textarea
          class="input"
          name="note"
          rows="2"
          maxlength="${NOTE_MAX}"
          placeholder="Why do you need it? (optional)"
          aria-label="Why do you need it? (optional)"
        ></textarea>
        <div class="actions">
          <button type="button" class="btn btn-secondary" data-close>Cancel</button
          ><button type="submit" class="btn btn-primary">Send request</button>
        </div>`,
      "addform",
    )}
  </dialog>`

/** Connections' Workspace tab: every connection the workspace has, whose account and what people can do, its state, and which fail. */
const workspaceList = (data: WorkspaceData): SafeHtml => {
  const peopleCount = data.people.length

  const stateOf = (c: WorkspaceData["connections"][number]) => {
    const { status } = c

    if (status.problem !== null) return { word: "Not working", tone: "error" }

    if (c.credential === "none") return { word: "Ready", tone: "success" }

    if (status.needsApp) return { word: "Needs setup", tone: "warning" }

    if (status.workspaceSignIn === "stopped")
      return { word: "Workspace sign-in stopped", tone: "error" }

    if (status.workspaceSignIn === "missing" && c.credential === "workspace")
      return { word: "Not connected", tone: "muted" }

    if (c.credential === "workspace" || status.workspaceSignIn === "set")
      return { word: "Ready", tone: "success" }

    return {
      word: `${status.connected} of ${peopleCount} connected`,
      tone: status.connected === 0 ? "muted" : "success",
    }
  }

  const rows = data.connections
    .toSorted(
      (a, b) =>
        Number(b.status.problem !== null) - Number(a.status.problem !== null) ||
        connectionLabel(a.connection).localeCompare(connectionLabel(b.connection)),
    )
    .map((c) => {
      const label = connectionLabel(c.connection)
      const state = stateOf(c)

      return html`<a
        class="crow"
        href="/connections/${encodeURIComponent(c.connection)}"
        data-connection="${c.connection}"
        >${markHtml(c, label, data.icons[c.connection])}<span class="name"
          ><b>${label}</b><small>${`${WHOSE[c.credential]} · ${CAN[c.everyone]}`}</small></span
        ><span class="state is-${state.tone}">${state.word}</span>${icon("chevronRight")}</a
      >`
    })

  const failing = data.connections.filter((c) => c.status.problem !== null)

  return html`${
      failing.length === 0
        ? ""
        : noticeHtml(
            false,
            html`<p>
              ${andHtml(failing.map((c) => html`<a href="/connections/${encodeURIComponent(c.connection)}">${connectionLabel(c.connection)}</a>`))}
              ${failing.length === 1 ? "isn't" : "aren't"} working.
            </p>`,
            "broken",
          )
    }
    <div class="list" id="workspace">${rows}</div>`
}

export const connectionsPage = (
  workspace: string,
  origin: string,
  top: SettingsTop,
  data: AccountData,
  formToken: string,
  back: string | null,
  notice: Notice | null,
  connected: string | null = null,
  step: "token" | null = null,
  tab: ConnectionsTab = { kind: "yours" },
  browse: { readonly q: string; readonly shown: number } = { q: "", shown: BROWSE_PAGE },
) => {
  if (connected !== null && data.ask === null)
    return mainShell(
      "Connections",
      workspace,
      top,
      navOf(data),
      html`<div class="done">
        <span class="ok">${icon("check")}</span
        >${headingHtml("h1", `${connectionLabel(connected)} is connected`, sub("Go back to your agent; you can close this tab."))}<a
          href="/connections/${encodeURIComponent(connected)}"
          >See its tools</a
        >
      </div>`,
      "/connections",
    )

  const ask = data.ask
  const asking: Readonly<Record<string, string>> = ask === null ? {} : askFields(ask, back)
  const said = saidHtml(notice, `${origin}/mcp`)
  const viewOf = (name: string) => data.connections.find((v) => v.connection === name)

  const admin = data.person.role === "admin"

  // Your own sign-ins that stopped, then each app waiting for your accounts, unless its review page is the one open.
  const needs = needsOf({
    connections: data.connections,
    asks: data.asks.filter((a) => a.app !== ask?.app),
  })

  const needRows = [
    ...needs.stopped.map((v) => {
      const label = connectionLabel(v.connection)

      return html`<div class="nrow" data-reconnect="${v.connection}">
        ${markHtml(v, label, data.icons[v.connection])}<span class="t"
          ><b>${label}</b><span class="warn">Your sign-in stopped</span></span
        ><span class="acts"
          ><a class="btn btn-secondary" href="${connectLink("", v.connection)}" data-connect="me"
            >Connect again</a
          ></span
        >
      </div>`
    }),
    ...[...needs.apps].map(([app, its]) => needRow(app, its, formToken)),
  ]

  const sorted = data.connections.toSorted(
    (a, b) =>
      Number(b.problem !== undefined) - Number(a.problem !== undefined) ||
      connectionLabel(a.connection).localeCompare(connectionLabel(b.connection)),
  )

  const given = sorted.filter((v) => v.level !== "none")
  const withheld = sorted.filter((v) => v.level === "none")

  const rows = (views: ReadonlyArray<ConnectionView>) =>
    views.map((v) => connectionLink(v, data.admins, admin, asking, data.icons))

  // Yours: what the workspace gives you. Workspace (admins): every connection the workspace has. Browse (members): the rest,
  // as cards to add (ask for). Needs you: what waits on you. A tab shows only once it has something.
  const shown: ConnectionsTab["kind"] =
    (tab.kind === "browse" && (admin || withheld.length === 0)) ||
    (tab.kind === "needs" && needRows.length === 0)
      ? "yours"
      : tab.kind

  const browsing = shown === "browse"

  const tabHref = (to: ConnectionsTab["kind"]) => {
    const params = new URLSearchParams(asking)

    if (to !== "yours") params.set("tab", to)

    const query = params.toString()

    return `/connections${query === "" ? "" : `?${query}`}`
  }

  const tabList: ReadonlyArray<readonly [ConnectionsTab["kind"], string, number]> = [
    ["yours", "Yours", given.length],
    ...(admin
      ? [["workspace", "Workspace", data.connections.length] as const]
      : withheld.length === 0
        ? []
        : [["browse", "Browse", withheld.length] as const]),
    ...(needRows.length === 0 ? [] : [["needs", "Needs you", needRows.length] as const]),
  ]

  const tabs =
    tabList.length === 1
      ? html``
      : html`<nav class="tabs" aria-label="Connections">
          ${tabList.map(
            ([to, text, n]) =>
              html`<a href="${tabHref(to)}" ${to === shown ? html` aria-current="page"` : ""}
                >${text} <span class="count">${n}</span></a
              >`,
          )}
        </nav>`

  // Browse shows a page at a time; its search runs on the server, so it finds what isn't shown yet.
  const q = browse.q.trim().toLowerCase()

  const matching =
    q === ""
      ? withheld
      : withheld.filter((v) =>
          `${connectionLabel(v.connection)} ${v.connection} ${aboutOf(v)}`
            .toLowerCase()
            .includes(q),
        )

  const many = Math.min(Math.max(browse.shown, BROWSE_PAGE), matching.length)

  const browseHref = (more: number) => {
    const params = new URLSearchParams(asking)

    params.set("tab", "browse")

    if (q !== "") params.set("q", browse.q.trim())

    if (more > BROWSE_PAGE) params.set("shown", String(more))

    return `/connections?${params.toString()}`
  }

  const find = browsing
    ? withheld.length > 8 || q !== ""
      ? html`<form class="find" method="get" action="/connections" role="search">
          ${Object.entries(asking).map(
            ([k, v]) => html`<input type="hidden" name="${k}" value="${v}" />`,
          )}<input type="hidden" name="tab" value="browse" />${icon("search")}<input
            class="input"
            id="bfind"
            name="q"
            type="search"
            value="${browse.q}"
            placeholder="Search ${withheld.length} connections"
            autocomplete="off"
            aria-label="Search connections"
          />
        </form>`
      : html``
    : shown === "yours" && given.length > 8
      ? html`<label class="find"
          >${icon("search")}<input
            class="input"
            id="find"
            type="search"
            placeholder="Search your ${given.length} connections"
            autocomplete="off"
            aria-label="Search connections"
        /></label>`
      : html``

  const browseFoot = html`<div id="browse-foot">
    ${
      matching.length === 0
        ? html`<div class="empty boxed compact">
            <b>No connections match</b>
            <p>Try another search.</p>
            <a
              class="btn btn-secondary"
              href="${`/connections?${new URLSearchParams({ ...asking, tab: "browse" }).toString()}`}"
              >Clear search</a
            >
          </div>`
        : many < matching.length
          ? html`<a
              class="btn btn-secondary showmore"
              id="more"
              href="${browseHref(many + BROWSE_PAGE)}"
              >Show more</a
            >`
          : ""
    }
  </div>`

  const lists =
    data.connections.length === 0
      ? html`<section id="connections" class="empty boxed">
          ${tiles(icon("plug"))}<b>No connections yet</b>
          <p>
            ${admin ? "Add GitHub, Linear or another tool, and your apps and agents can use it." : `Ask ${askAdmins(data.admins)} to add one, like GitHub or Linear.`}
          </p>
          ${admin ? html`<a class="btn btn-primary" href="/admin/connections/add">${icon("plus")}Add a connection</a>` : ""}
        </section>`
      : html`<section id="connections">
            ${tabs}${find}
            ${
              tab.kind === "workspace"
                ? workspaceList(tab.data)
                : shown === "needs"
                  ? html`<div class="list" id="needs">${needRows}</div>`
                  : browsing
                    ? html`${browseGrid(matching.slice(0, many), data, admin, asking)}${browseFoot}`
                    : given.length === 0
                      ? ""
                      : html`<div class="list-of" id="usable">
                          <div class="list">${rows(given)}</div>
                        </div>`
            }
            ${noMatch("connections")}
          </section>
          ${browsing ? addDialog(formToken, { tab: "browse" }) : ""}`

  // A request sent from Browse says so in a toast, not a notice at the top.
  const sent = browsing && notice !== null && notice.ok && notice.made === null

  // One row per app: the accounts it may use, since the first was allowed; Revoke takes back all of them.
  const consents = html`<div class="list">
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

  const accounts = data.accounts
  const usable = (a: Asked) => (viewOf(a.connection)?.level ?? "none") !== "none"

  const deciding =
    ask !== null && ask.problem === null && accounts.some((a) => usable(a) && !a.consented)

  const tokening =
    step === "token" && ask !== null && ask.problem === null && askNeedsToken(data, ask)

  const markFor = (name: string) =>
    markHtml(viewOf(name) ?? { connection: name }, connectionLabel(name), data.icons[name])

  const head =
    ask !== null && tokening
      ? headingHtml("h1", `Connect your ${connectionLabel(ask.connection)}`, sub(ask.app), {
          cls: "for",
        })
      : ask !== null && deciding
        ? headingHtml(
            "h1",
            `Allow this app to use your ${accounts.length === 1 ? connectionLabel(accounts[0]?.connection ?? "") : "accounts"}`,
            sub(ask.env === undefined ? ask.app : `${ask.app}, live and every preview`),
            { cls: "for" },
          )
        : html`<h1>Connections</h1>`

  const body =
    ask !== null && (tokening || deciding)
      ? html`<div class="top">
          <div class="head">${head}</div>
          ${said}
          ${tokening ? tokenStep(ask, formToken, back) : reviewBody(data, ask, accounts, formToken, back)}
        </div>`
      : html`<div class="top">
            ${
              admin && ask === null && data.connections.length > 0
                ? html`<div class="head head-act">
                    <div>${head}</div>
                    <div class="actions">
                      <a class="btn btn-primary" href="/admin/connections/add"
                        >${icon("plus")}Add a connection</a
                      >
                    </div>
                  </div>`
                : html`<div class="head">${head}</div>`
            }${sent ? "" : said}
            ${ask === null ? "" : askCard(data, ask, back)}
          </div>
          ${lists}
          ${
            shown !== "yours" || data.consents.length === 0
              ? ""
              : html`<section id="consents">
                  <header><h2>Allowed apps</h2></header>
                  ${consents}
                </section>`
          }${sent ? html`<aside class="toast toast-status toast-success" role="status" data-sent>${icon("circleCheck", "toast-icon")}<span class="toast-title">Request sent</span></aside>` : ""}`

  const address =
    ask === null
      ? shown === "yours"
        ? "/connections"
        : `/connections?tab=${shown}`
      : `/connections?${askQuery(ask, back)}${tokening ? "&step=token" : ""}`

  // Up to three accounts' marks by the app's tile, then how many more.
  const marks = (named: ReadonlyArray<string>): SafeHtml =>
    named.length === 1
      ? markFor(named[0] ?? "")
      : html`<span class="stack"
          >${named.slice(0, 3).map(markFor)}${named.length > 3 ? html`<span class="more">+${named.length - 3}</span>` : ""}</span
        >`

  return ask !== null && (tokening || deciding)
    ? decisionPage(
        tokening ? `Connect ${connectionLabel(ask.connection)}` : `Allow ${ask.app}`,
        body,
        address,
        pairHtml(
          nameTile(ask.app),
          marks(tokening ? [ask.connection] : accounts.map((a) => a.connection)),
        ),
      )
    : mainShell("Connections", workspace, top, navOf(data), body, address)
}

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
