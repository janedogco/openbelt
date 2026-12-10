import { connectLink } from "../../connections/access.ts"
import { needsOf } from "../../objects/workspace/view-models.ts"
import { connectionLabel, headingHtml, icon, sub, tiles } from "../home/index.ts"
import { html, type SafeHtml } from "../ui/html.ts"
import { aboutOf } from "./connection-about.ts"
import {
  askCard,
  askFields,
  askNeedsToken,
  askQuery,
  reviewBody,
  tokenStep,
} from "./connection-ask.ts"
import { addAction, addDialog, BROWSE_PAGE, browseGrid } from "./connections-browse.ts"
import { importSeedHtml } from "./connections-import.ts"
import {
  aiProviderView,
  consentsList,
  needRow,
  workspaceList,
  yoursCards,
} from "./connections-list.ts"
import { mainShell } from "./connections-shared.ts"
import { decisionPage } from "./layout.ts"
import { askAdmins, markHtml, nameTile, navOf, noMatch, pairHtml, saidHtml } from "./shared.ts"
import type { AccountData, AiSummary, Asked, ConnectionsTab, Notice, SettingsTop } from "./types.ts"

export { addAction, addDialog }

export {
  allowedSaid,
  byTitle,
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
  toolsHtml,
  toolsOffHtml,
  toolTitle,
  workspaceTokenReplaceDialog,
  workspaceTokenRow,
} from "./connections-shared.ts"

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
  ai: AiSummary | null = null,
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
  const consentedAppsCount = Map.groupBy(data.consents, (c) => c.app).size

  // Yours: what the workspace gives you. Workspace (admins): every connection the workspace has. Browse (members): the rest,
  // as cards to add (ask for). Allowed apps: apps you consented to. Needs you: what waits on you. AI provider: personal & workspace AI.
  const shown: ConnectionsTab["kind"] =
    (tab.kind === "browse" && (admin || withheld.length === 0)) ||
    (tab.kind === "apps" && consentedAppsCount === 0) ||
    (tab.kind === "needs" && needRows.length === 0) ||
    (tab.kind === "ai" && ai === null)
      ? "yours"
      : tab.kind

  const browsing = shown === "browse"

  const tabHref = (to: ConnectionsTab["kind"]) => {
    const params = new URLSearchParams(asking)

    if (to !== "yours") params.set("tab", to)

    const query = params.toString()

    return `/connections${query === "" ? "" : `?${query}`}`
  }

  const tabLink = (
    to: ConnectionsTab["kind"],
    text: string,
    trailing: SafeHtml = html``,
    label?: string,
  ): SafeHtml =>
    html`<a
      href="${tabHref(to)}"
      ${to === shown ? html` aria-current="page"` : ""}
      ${label === undefined ? "" : html` aria-label="${label}"`}
      >${text}${trailing}</a
    >`

  const primaryTabs: ReadonlyArray<SafeHtml> = [
    tabLink("yours", "Yours"),
    ...(admin
      ? [tabLink("workspace", "Workspace")]
      : withheld.length === 0
        ? []
        : [tabLink("browse", "Browse")]),
    ...(consentedAppsCount === 0 ? [] : [tabLink("apps", "Allowed apps")]),
    ...(needRows.length === 0
      ? []
      : [
          tabLink(
            "needs",
            "Needs you",
            html`<span class="tab-dot" aria-hidden="true"></span>`,
            `Needs you, ${needRows.length} waiting`,
          ),
        ]),
    ...(ai === null
      ? []
      : [
          tabLink(
            "ai",
            "AI",
            ai.personal !== null || ai.workspace !== null || ai.apiKeyConfigured
              ? html`<span class="tab-dot is-ok" aria-hidden="true"></span>`
              : html``,
          ),
        ]),
  ]

  const tabsBar: SafeHtml =
    ask !== null || primaryTabs.length <= 1
      ? html``
      : html`<nav class="tabs ob-tabs-scroll" aria-label="Connections">${primaryTabs}</nav>`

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

  const hasFind =
    (browsing && (withheld.length > 8 || q !== "")) ||
    (shown === "yours" && given.length > 8) ||
    (tab.kind === "workspace" && tab.data.connections.length > 8)

  const find = !hasFind
    ? html``
    : browsing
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
      : html`<label class="find"
          >${icon("search")}<input
            class="input"
            id="find"
            type="search"
            placeholder="${tab.kind === "workspace" ? `Search ${tab.data.connections.length} connections` : `Search your ${given.length} connections`}"
            autocomplete="off"
            aria-label="Search connections"
        /></label>`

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

  const emptyConnections = html`<section id="connections" class="empty boxed">
    ${tiles(icon("plug"))}<b>No connections yet</b>
    <p>
      ${admin ? "Add GitHub, Linear or another tool, and your apps and agents can use it." : `Ask ${askAdmins(data.admins)} to add one, like GitHub or Linear.`}
    </p>
    ${
      admin
        ? html`<div class="imp-empty-acts">
            <a class="btn btn-primary" href="/admin/connections/add"
              >${icon("plus")}Add a connection</a
            ><a class="btn btn-secondary" href="/admin/connections/import"
              >${icon("download")}Import from agents</a
            >
          </div>`
        : ""
    }
  </section>`

  const lists =
    shown === "ai" && ai !== null
      ? html`<section id="connections">${aiProviderView(workspace, admin, ai)}</section>`
      : shown === "apps"
        ? html`<section id="consents">
            ${consentsList(data, formToken, { ...asking, tab: "apps" })}
          </section>`
        : shown === "needs"
          ? html`<section id="connections"><div class="list" id="needs">${needRows}</div></section>`
          : data.connections.length === 0
            ? emptyConnections
            : tab.kind === "workspace"
              ? html`<div id="agent-import-banner" hidden></div>
                  <section id="connections">
                    ${find}${workspaceList(tab.data, data.connections)}${noMatch("connections")}
                  </section>
                  ${importSeedHtml(tab.data, formToken)}`
              : browsing
                ? html`<section id="connections">
                      ${find}${browseGrid(matching.slice(0, many), data, admin, asking)}${browseFoot}
                    </section>
                    ${addDialog(formToken, { tab: "browse" })}`
                : given.length === 0
                  ? html`<section id="connections" class="empty boxed">
                      ${tiles(icon("plug"))}<b>No connections yet</b>
                      <p>
                        ${
                          admin
                            ? "Workspace connections are off for you."
                            : withheld.length > 0
                              ? "Browse workspace connections to request access."
                              : `Ask ${askAdmins(data.admins)} for access.`
                        }
                      </p>
                      ${
                        !admin && withheld.length > 0
                          ? html`<a class="btn btn-secondary" href="${tabHref("browse")}"
                              >Browse connections</a
                            >`
                          : admin
                            ? html`<a class="btn btn-secondary" href="${tabHref("workspace")}"
                                >Open Workspace</a
                              >`
                            : ""
                      }
                    </section>`
                  : html`<section id="connections">
                      ${find}${yoursCards(given, data.admins, admin, asking, data.icons)}${noMatch("connections")}
                    </section>`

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

  const showAddAction =
    admin &&
    ask === null &&
    data.connections.length > 0 &&
    (shown === "yours" || shown === "workspace")

  const action: SafeHtml | undefined = showAddAction
    ? shown === "workspace"
      ? html`<div class="actions">
          <a class="btn btn-secondary" href="/admin/connections/import"
            >${icon("download")}<span class="long">Import from agents</span
            ><span class="short">Import</span></a
          ><a class="btn btn-primary" href="/admin/connections/add"
            >${icon("plus")}<span class="long">Add a connection</span
            ><span class="short">Add</span></a
          >
        </div>`
      : html`<a class="btn btn-primary" href="/admin/connections/add"
          >${icon("plus")}<span class="long">Add a connection</span
          ><span class="short">Add</span></a
        >`
    : undefined

  const body =
    ask !== null && (tokening || deciding)
      ? html`<div class="top">
          <div class="head">${head}</div>
          ${said}
          ${tokening ? tokenStep(ask, formToken, back) : reviewBody(data, ask, accounts, formToken, back)}
        </div>`
      : html`<div class="top">
            ${showAddAction ? "" : html`<div class="head">${head}</div>`}${tabsBar}${said}
            ${ask === null ? "" : askCard(data, ask, back)}
          </div>
          ${lists}`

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
    : mainShell("Connections", workspace, top, navOf(data), body, address, action)
}
