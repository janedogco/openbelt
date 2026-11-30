import { renderClient } from "@openbelt/client/inline"
import requestScriptSource from "@openbelt/client/pages-requests.browser.js" with { type: "text" }
import { RANK } from "../../connections/access.ts"
import { connectionLabel, headingHtml, icon, sub, tiles } from "../home/index.ts"
import { html, renderHtml, type SafeHtml } from "../ui/html.ts"
import { actionPath, type Level, type Want } from "@openbelt/model"
import { shell } from "./layout.ts"
import {
  ago,
  avatar,
  day,
  FIND_SCRIPT,
  form,
  groupGlyph,
  groupIcon,
  groupTile,
  iconOfName,
  LEVEL_SAID,
  markHtml,
  noMatch,
  people,
  saidHtml,
} from "./shared.ts"
import type { AsksData, Notice, RequestData, SettingsTop } from "./types.ts"

const requestHref = (connection: string, want: Want) =>
  `/admin/requests/${encodeURIComponent(connection)}/${want}`

const NO_REQUESTS: SafeHtml = html`<section id="requests" class="empty boxed">
  ${tiles(icon("inbox"))}<b>No requests</b>
  <p>When someone asks for a connection they can't use, it shows here.</p>
</section>`

const requestRow = (g: AsksData["groups"][number]): SafeHtml => {
  const label = connectionLabel(g.connection)

  const latest =
    g.asks
      .map((a) => a.asked)
      .toSorted()
      .at(-1) ?? ""

  const [first] = g.asks
  const named = first === undefined ? "" : first.name || first.email

  return html`<a
    class="req req-row"
    href="${requestHref(g.connection, g.want)}"
    data-asks="${g.connection}/${g.want}"
    data-find="${`${label} ${g.connection} ${g.asks.map((a) => `${a.name} ${a.email}`).join(" ")}`.toLowerCase()}"
    ><span class="req-conn"
      >${markHtml({ connection: g.connection }, label, undefined)}<b>${label}</b></span
    ><span class="req-level is-${g.want}">${LEVEL_SAID[g.want]}</span
    ><span class="req-who"
      ><span class="req-faces avatar-stack">${g.asks.slice(0, 3).map((a) => avatar(a, true))}</span
      ><span class="req-name"
        >${named}${g.asks.length > 1 ? ` +${g.asks.length - 1}` : ""}</span
      ></span
    ><time class="req-when" datetime="${latest}">${day(latest)}</time>${icon("chevronRight")}</a
  >`
}

/** Requests: a row per connection and level asked for, with who asked and when; each opens its review. */
export const requestsPage = (
  workspace: string,
  top: SettingsTop,
  data: AsksData,
  notice: Notice | null,
) => {
  const body = html`<div class="top">
      <div class="head"><h1>Requests</h1></div>
      ${saidHtml(notice, "")}
    </div>
    ${
      data.groups.length === 0
        ? NO_REQUESTS
        : html`<section id="requests">
            ${data.groups.length > 12 ? html`<label class="find">${icon("search")}<input class="input" id="find" type="search" placeholder="Search connections and people" autocomplete="off" aria-label="Search connections and people" /></label>` : ""}
            <div class="reqs">
              <div class="req-cols" aria-hidden="true">
                <span>Connection</span><span>Asks for</span><span>People</span><span>Latest</span
                ><span></span>
              </div>
              ${data.groups.map(requestRow)}
            </div>
            ${noMatch("requests")}
          </section>`
    }`

  return shell(workspace, top, "admin", "requests", body, "/admin/requests", FIND_SCRIPT)
}

const ACCESS_TITLE: Readonly<Record<Level, string>> = {
  all: "Read and edit",
  read: "Read only",
  none: "No access",
}

/** Who can use the connection now, a level at a time: its four biggest groups, then the rest behind a button; everyone else last. */
const accessLevels = (data: RequestData): SafeHtml =>
  html`${(["all", "read", "none"] as const).map((level) => {
    const groups = data.groups
      .filter((g) => g.level === level)
      .toSorted((a, b) => b.members - a.members || a.name.localeCompare(b.name))

    const rest = data.everyone === level && data.ungrouped > 0

    if (groups.length === 0 && !rest) return html``

    return html`<div class="rv-lvl">
      <h4>${ACCESS_TITLE[level]}</h4>
      ${groups.map(
        (g, i) =>
          html`<div class="rv-g" ${i < 4 ? "" : html` hidden`}>
            ${groupTile(groupIcon(g))}<span class="nm"
              ><b>${g.name}</b><i>${people(g.members)}</i></span
            >
          </div>`,
      )}${groups.length > 4 ? html`<button class="morelink" type="button" data-more>${groups.length - 4} more groups</button>` : ""}${
        rest
          ? html`<div class="rv-g">
              <span class="gtile" aria-hidden="true">${icon("users")}</span
              ><span class="nm"
                ><b>${data.groups.length === 0 ? "Everyone" : "Everyone else"}</b
                ><i>${people(data.ungrouped)}</i></span
              >
            </div>`
          : ""
      }
    </div>`
  })}`

/** A group in the review's group menu ("*": all of them, "": people in none), with how many of the askers are in it. */
const groupItem = (group: string, name: string, glyph: SafeHtml, count: number): SafeHtml =>
  html`<button
    class="menu-item"
    type="button"
    role="menuitemradio"
    aria-checked="${group === "*" ? "true" : "false"}"
    data-group="${group}"
  >
    ${glyph}<span class="nm">${name}</span><span class="count">${count}</span>
  </button>`

/**
 * One request's review: everyone who asked for this level on this connection, with their groups and why; Allow or Not now each, or
 * tick some and use the bar at the foot. Beside it (above it on a phone, folded), who can use the connection now.
 */
export const requestPage = (
  workspace: string,
  top: SettingsTop,
  data: RequestData,
  formToken: string,
  notice: Notice | null,
) => {
  const label = connectionLabel(data.connection)
  const n = data.asks.length
  const icons = new Map(data.groups.map((g) => [g.name, groupIcon(g)]))

  const latest = data.asks
    .map((a) => a.asked)
    .toSorted()
    .at(-1)

  const chip = (name: string): SafeHtml =>
    html`<a class="gl" href="/admin/groups/${encodeURIComponent(name)}"
      >${groupGlyph(icons.get(name) ?? iconOfName(name), "icon gi")}${name}</a
    >`

  const hidden = { back: "request", connection: data.connection, want: data.want }

  const row = (a: RequestData["asks"][number]): SafeHtml => {
    const name = a.name || a.email

    return html`<div
      class="rv-row"
      data-email="${a.email}"
      data-name="${name}"
      data-groups="${a.groups.join(",")}"
      data-find="${`${a.name} ${a.email} ${a.groups.join(" ")} ${a.note}`.toLowerCase()}"
    >
      <input class="ck" type="checkbox" aria-label="Select ${name}" />${avatar(a)}<span class="t"
        ><span class="l1"
          ><b>${name}</b
          ><span class="p-groups"
            >${a.groups.length === 0 ? html`<span class="gl none">No group</span>` : a.groups.map(chip)}</span
          ></span
        >${a.note === "" ? html`<span class="why none">No reason given</span>` : html`<span class="why">"${a.note}"</span>`}</span
      ><span class="acts"
        >${form("access/asks/grant", formToken, { ...hidden, person: a.email }, html`<button class="btn btn-secondary" type="submit">Allow</button>`, "")}${form("access/asks/close", formToken, { ...hidden, person: a.email }, html`<button class="btn btn-secondary" type="submit">Not now</button>`, "")}</span
      >
    </div>`
  }

  const asked = [
    ...Map.groupBy(
      data.asks.flatMap((a) => (a.groups.length === 0 ? [""] : a.groups)),
      (g) => g,
    ),
  ]
    .map(([g, all]) => [g, all.length] as const)
    .toSorted(
      (a, b) =>
        Number(a[0] === "") - Number(b[0] === "") || b[1] - a[1] || a[0].localeCompare(b[0]),
    )

  const everyoneGlyph = icon("users", "icon gi")

  const pick = html`<details class="rv-pick">
    <summary class="btn btn-secondary">
      ${everyoneGlyph}<span class="lbl">All groups</span>${icon("chevronDown")}
    </summary>
    <div class="menu" role="menu">
      ${groupItem("*", "All groups", everyoneGlyph, n)}
      <div class="menu-sep" role="separator"></div>
      ${asked.map(([g, count]) =>
        g === ""
          ? groupItem("", "No group", everyoneGlyph, count)
          : groupItem(g, g, groupGlyph(icons.get(g) ?? iconOfName(g), "icon gi"), count),
      )}
    </div>
  </details>`

  const levels = accessLevels(data)
  const before = `Who can use ${label} before these requests`

  const stack = data.groups
    .toSorted((a, b) => RANK[b.level] - RANK[a.level] || b.members - a.members)
    .slice(0, 3)
    .map((g) => groupTile(groupIcon(g)))

  const body = html`<div class="top">
      <a class="back" href="/admin/requests">${icon("chevronLeft")}Requests</a>
      <div class="rv-head">
        ${markHtml({ connection: data.connection }, label, undefined)}
        <div>
          ${headingHtml("h1", label, sub(html`Asks for ${LEVEL_SAID[data.want].toLowerCase()} · <span id="rv-left">${people(n)}</span>${latest === undefined ? "" : ` · latest ${ago(latest)}`}`))}
        </div>
      </div>
      ${saidHtml(notice, "")}
    </div>
    ${
      n === 0
        ? NO_REQUESTS
        : html`<div class="rv">
              <div class="rv-main">
                <details class="rv-access-m">
                  <summary>
                    <span class="tt"><b>Current access</b><span>${before}</span></span
                    ><span class="stack">${stack}</span>${icon("chevronRight")}
                  </summary>
                  <div class="body">${levels}</div>
                </details>
                <div class="rv-tools">
                  <label class="find"
                    >${icon("search")}<input
                      class="input"
                      id="rv-find"
                      type="search"
                      placeholder="Search ${people(n)}"
                      autocomplete="off"
                      aria-label="Search ${people(n)}" /></label
                  >${pick}
                </div>
                <div
                  class="list"
                  id="rq"
                  data-form="${formToken}"
                  data-connection="${data.connection}"
                  data-want="${data.want}"
                  data-grant="${actionPath("access/asks/grant")}"
                  data-close="${actionPath("access/asks/close")}"
                >
                  <label class="rv-all"
                    ><input class="ck" type="checkbox" id="rv-all" />Select all</label
                  >${data.asks.map(row)}
                </div>
                <p class="small" id="rv-none" hidden>No one matches.</p>
              </div>
              <aside class="rv-access">
                ${headingHtml("h3", "Current access", sub(`${before}.`))}${levels}
              </aside>
            </div>
            <div class="rv-bar" id="rv-bar" role="status" inert></div>`
    }`

  return shell(
    workspace,
    top,
    "admin",
    "requests",
    body,
    requestHref(data.connection, data.want),
    REQUEST_SCRIPT,
  )
}

/**
 * The review's decisions. Allow and Not now (a row's, or the bar's for the ticked rows) take effect on the page at once, with Undo, and
 * are sent once Undo has gone: UNDO_MS later, or as the page is left (keepalive), so an undone one never reaches the workspace.
 */
const REQUEST_SCRIPT = renderClient(requestScriptSource, {
  __ICON_OK__: JSON.stringify(renderHtml(icon("check", "icon ok"))),
  __ICON_MINUS__: JSON.stringify(renderHtml(icon("minus"))),
  __ICON_TOAST_OK__: JSON.stringify(renderHtml(icon("circleCheck", "toast-icon"))),
  __ICON_TOAST_MINUS__: JSON.stringify(renderHtml(icon("minus", "toast-icon"))),
  __ICON_X__: JSON.stringify(renderHtml(icon("x"))),
})
