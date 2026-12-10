import { renderClient } from "@openbelt/client/inline"
import addPeopleScriptSource from "@openbelt/client/pages-groups-add.browser.js" with { type: "text" }
import membersScriptSource from "@openbelt/client/pages-groups-members.browser.js" with { type: "text" }
import { TINT_STYLE_JS } from "../../lib/colors.ts"
import { connectionsEnabled } from "../../lib/features.ts"
import { connectionLabel, headingHtml, icon, sub, tiles } from "../home/index.ts"
import { html, joinHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import type { Level } from "@openbelt/model"
import { shell } from "./layout.ts"
import {
  andHtml,
  avatar,
  confirmed,
  crumbs,
  firstName,
  form,
  GETS,
  GROUP_ICON_SCRIPT,
  groupIcon,
  groupIconPicker,
  groupTile,
  groupTileButton,
  LEVEL_WORD,
  levelSelect,
  markHtml,
  newGroupIcon,
  peopleTabs,
  saidHtml,
  whoHtml,
} from "./shared.ts"
import type { Member, MemberList, Notice, Result, SettingsTop, WorkspaceData } from "./types.ts"

/** A group's people: search and Show more fetch the same page with ?q= or ?shown= and take its rows, so rows are drawn one way. */
const MEMBERS_SCRIPT = membersScriptSource

/**
 * A group's Add people dialog: search asks the server for the workspace's people (20 at a time), a tick keeps the person as a chip
 * while you search again, Paste emails takes a list, and Add sends them all as one people field.
 */
const ADD_PEOPLE_SCRIPT = renderClient(addPeopleScriptSource, {
  __TINT_STYLE_FN__: TINT_STYLE_JS,
  __ICON_X__: JSON.stringify(renderHtml(icon("x"))),
})

const differLine = (
  members: ReadonlyArray<Member>,
  results: Readonly<Record<string, Result>>,
  setting: Level,
): SafeHtml => {
  const differ = new Map<string, { level: Level; from: string; people: Array<Member> }>()

  for (const p of members) {
    const r = results[p.id]

    if (r === undefined || r.level === setting) continue

    const key = `${r.level} ${r.from}`
    const same = differ.get(key)

    if (same === undefined) differ.set(key, { level: r.level, from: r.from, people: [p] })
    else same.people.push(p)
  }

  if (differ.size === 0) return html``

  const parts = [...differ.values()].map(({ level, from, people: groupPeople }) => {
    const why = from.startsWith("group:")
      ? `, via ${from.slice("group:".length)}`
      : from.startsWith("person:")
        ? ", by an exception"
        : ", from everyone"

    const names = andHtml(
      groupPeople.map(
        (p) => html`<span data-person="${p.email}" data-level="${level}">${firstName(p)}</span>`,
      ),
    )

    return html`${names} ${GETS[level][groupPeople.length === 1 ? 0 : 1]}${why}`
  })

  return html`<p class="small differ">Effective access: ${joinHtml(parts, "; ")}.</p>`
}

export const groupsPage = (
  workspace: string,
  top: SettingsTop,
  data: WorkspaceData,
  formToken: string,
  notice: Notice | null,
) => {
  const create = html`<button class="btn btn-primary" type="button" data-open="new-group">
    ${icon("plus")}New group
  </button>`

  const rows = data.groups.map((g) => {
    const members = data.people.filter((p) => p.groups.includes(g.name))

    const set = Map.groupBy(
      data.connections.filter((c) => c.groups[g.name] !== undefined),
      (c) => c.groups[g.name] ?? "none",
    )

    const parts = (["all", "read", "none"] as const).flatMap((level) => {
      const n = (set.get(level) ?? []).length

      return n === 0 ? [] : [[LEVEL_WORD[level], n] as const]
    })

    const [only] = parts

    const rules =
      parts.length === 1 && only !== undefined
        ? `${only[0]} for ${only[1]} ${only[1] === 1 ? "connection" : "connections"}`
        : parts.map(([word, n]) => `${word}: ${n}`).join(" · ")

    return html`<a
      class="group"
      href="/admin/groups/${encodeURIComponent(g.name)}"
      data-group="${g.name}"
      data-icon="${groupIcon(g)}"
      >${groupTile(groupIcon(g))}
      <div>
        <b
          >${g.name}${g.source === "scim" ? html`<span class="badge">${icon("lock")}From your directory</span>` : ""}</b
        ><span class="small">${rules === "" ? "Workspace default" : rules}</span>
      </div>
      <span class="stack">${members.slice(0, 5).map((p) => avatar(p, true))}</span
      ><span class="small">${members.length === 1 ? "1 person" : `${members.length} people`}</span
      >${icon("chevronRight")}</a
    >`
  })

  const hasGroups = data.groups.length > 0

  const body = html`<div class="top">
      ${hasGroups ? "" : html`<div class="head"><h1>People</h1></div>`}
      ${peopleTabs("groups", data.scim)}${saidHtml(notice, "")}
    </div>
    ${
      !hasGroups
        ? html`<section id="groups" class="empty boxed">
            ${tiles(icon("users"))}<b>No groups yet</b>
            <p>
              Put people in a group, like eng or contractors, and set what they can use together.
            </p>
            ${create}
          </section>`
        : html`<section id="groups"><div class="list">${rows}</div></section>`
    }
    <dialog class="card made overlay" id="new-group" aria-labelledby="new-group-title">
      <header><h2 id="new-group-title">New group</h2></header>
      ${form(
        "groups/create",
        formToken,
        {},
        html`<div class="name-row">
            ${newGroupIcon("new-group-icons")}<label class="field"
              >Name<input
                class="input"
                name="name"
                required
                maxlength="40"
                pattern="[a-z0-9]([a-z0-9\\-]*[a-z0-9])?"
                title="Lowercase letters, digits and dashes, like design"
                autocomplete="off"
                placeholder="Like design"
            /></label>
          </div>
          <div class="actions">
            <button class="btn btn-ghost" type="button" data-close>Cancel</button
            ><button class="btn btn-primary" type="submit">Make group</button>
          </div>`,
        "make-group",
      )}
    </dialog>`

  return shell(
    workspace,
    top,
    "admin",
    "groups",
    body,
    undefined,
    GROUP_ICON_SCRIPT,
    hasGroups ? create : undefined,
  )
}

/** How many of a group's people its page lists at first, so what it can use stays in sight; Show more adds MEMBERS_MORE. */
export const MEMBERS_PAGE = 10

const MEMBERS_MORE = 50

export const groupPage = (
  workspace: string,
  top: SettingsTop,
  data: WorkspaceData,
  name: string,
  formToken: string,
  notice: Notice | null,
  list: MemberList,
) => {
  const back = crumbs([
    ["Groups", "/admin/groups"],
    [name, null],
  ])

  const group = data.groups.find((g) => g.name === name)

  if (group === undefined)
    return shell(
      workspace,
      top,
      "admin",
      "groups",
      html`<div class="top">
        ${back}
        <div class="head">
          ${headingHtml("h1", `No group ${name}`, sub(`${workspace} has no group of that name: it may have been deleted.`))}
        </div>
        ${saidHtml(notice, "")}
      </div>`,
      `/admin/groups/${name}`,
    )

  const synced = group.source === "scim"
  const address = `/admin/groups/${encodeURIComponent(name)}`
  // Who the effective-access lines name (the people this page loaded); the counts and the list come from the group itself.
  const members = data.people.filter((p) => p.groups.includes(name))
  const count = group.members.length
  const own = data.connections.filter((c) => c.groups[name] !== undefined)

  const levelRow = (c: WorkspaceData["connections"][number]): SafeHtml => {
    const label = connectionLabel(c.connection)
    const set = c.groups[name]
    const setting = set ?? c.everyone

    const why =
      set === undefined
        ? `${LEVEL_WORD[c.everyone]}, from everyone`
        : `${LEVEL_WORD[set]} for this group`

    return html`<div class="setting" data-connection="${c.connection}" data-level="${setting}">
      <div class="conn">
        ${markHtml({ connection: c.connection }, label, data.icons[c.connection])}
        <div>
          <b>${label}</b><span class="small">${why}</span>${differLine(members, c.result, setting)}
        </div>
      </div>
      ${form("access", formToken, { connection: c.connection, who: `group:${name}` }, levelSelect(`${name} on ${label}`, set ?? "", "No exception"), "")}
    </div>`
  }

  const levels =
    data.connections.length === 0
      ? html`<div class="empty-row">No connections yet</div>`
      : html`<div class="list">${data.connections.map(levelRow)}</div>`

  // Thousands of people fit: the page lists the first page of those matching the search, and Show more asks for the next.
  const shown = list.people.length

  const listHref = (more: number) => {
    const params = new URLSearchParams()

    if (list.q !== "") params.set("q", list.q)

    if (more > MEMBERS_PAGE) params.set("shown", String(more))

    return `${address}${params.size === 0 ? "" : `?${params.toString()}`}`
  }

  const memberRow = (p: Member): SafeHtml =>
    html`<div class="member" data-person="${p.email}">
      ${whoHtml(p, data.me, { face: avatar(p) })}${synced ? "" : form("groups/remove", formToken, { group: name, person: p.email }, html`<button class="btn btn-ghost btn-square" type="submit" aria-label="Take ${p.email} out of this group" title="Take out of this group">${icon("x")}</button>`, "")}
    </div>`

  const nobody =
    count === 0
      ? html`<div class="member nobody">
          <span class="who"
            ><span class="mark tint" style="--hue:150">${icon("users")}</span
            ><span
              ><b>Nobody yet</b
              ><small
                >${synced ? "Your directory hasn't put anyone in it" : "People you add get what this group can use"}</small
              ></span
            ></span
          >
        </div>`
      : html``

  const foot =
    count === 0
      ? html`<div id="members-foot" hidden></div>`
      : list.matching === 0
        ? html`<div class="mfoot" id="members-foot">
            <span class="small">Nobody matches.</span>
          </div>`
        : shown < list.matching
          ? html`<div class="mfoot" id="members-foot">
              <span class="small"
                >${shown.toLocaleString("en")} of ${list.matching.toLocaleString("en")}</span
              ><a
                class="btn btn-secondary showmore"
                id="more"
                href="${listHref(shown + MEMBERS_MORE)}"
                >Show more</a
              >
            </div>`
          : html`<div id="members-foot" hidden></div>`

  const find =
    count > 8 || list.q !== ""
      ? html`<form class="mfind" method="get" action="${address}">
          <label class="find"
            >${icon("search")}<input
              class="input"
              id="mfind"
              name="q"
              type="search"
              value="${list.q}"
              placeholder="Search ${count.toLocaleString("en")} people"
              autocomplete="off"
              aria-label="Search this group's people"
          /></label>
        </form>`
      : html``

  const addable = !synced

  const addButton = addable
    ? html`<button class="btn btn-secondary" type="button" data-open="add-people">
        ${icon("plus")}Add people
      </button>`
    : html``

  // Add people: a search of the whole workspace (/admin/groups/<name>/people), the picked kept as chips, and pasted emails;
  // ADD_PEOPLE_SCRIPT sends them all as one people field.
  const addSheet = addable
    ? html`<dialog
        class="card made overlay add-people"
        id="add-people"
        aria-labelledby="add-people-title"
        data-people="${address}/people"
      >
        <header><h2 id="add-people-title">Add people</h2></header>
        ${form(
          "groups/add",
          formToken,
          { group: name, people: "" },
          html`<div class="picked" data-picked hidden></div>
            <label class="find"
              >${icon("search")}<input
                class="input"
                type="search"
                placeholder="Search people"
                autocomplete="off"
                aria-label="Search people"
            /></label>
            <div class="list picks" data-found></div>
            <p class="small" data-note>Loading…</p>
            <textarea
              class="input"
              data-paste
              rows="3"
              placeholder="ana@example.com, ben@example.com"
              aria-label="Emails to add"
              hidden
            ></textarea>
            <div class="add-foot">
              <button class="btn btn-ghost" type="button" data-paste-open>Paste emails</button>
              <div class="actions">
                <button class="btn btn-ghost" type="button" data-close>Cancel</button
                ><button class="btn btn-primary" type="submit" data-add disabled>Add</button>
              </div>
            </div>`,
          "",
        )}
      </dialog>`
    : html``

  const peopleCount = count === 1 ? "1 person" : `${count.toLocaleString("en")} people`

  const remove = synced
    ? html``
    : html`<section id="delete-group">
        <div class="list">
          <div class="setting">
            <div>
              <b>Delete this group</b
              ><span class="small"
                >${count === 0 ? "Nobody is in it yet." : `Takes its ${peopleCount} out of it.`}</span
              >
            </div>
            ${confirmed(
              "Delete",
              `Deleting ${name} takes ${count === 1 ? "its 1 person" : `its ${count} people`} out of it and drops its levels; their access goes back to the rest of their settings.`,
              (warning) =>
                form(
                  "groups/delete",
                  formToken,
                  { name },
                  html`${warning}<button class="btn btn-secondary btn-danger" type="submit">
                      Delete ${name}
                    </button>`,
                  "",
                ),
            )}
          </div>
        </div>
      </section>`

  const current = groupIcon(group)

  const picker = groupIconPicker(
    "group-icons",
    `Icon for ${name}`,
    current,
    (choice) => html`type="submit" name="icon" value="${choice}"`,
    group.icon === undefined
      ? html``
      : html`<div class="gfoot">
          <button class="btn btn-ghost btn-sm" type="submit" name="icon" value="">Reset</button>
        </div>`,
  )

  const iconForm = form("groups/icon", formToken, { name }, picker, "")

  const set =
    own.length === 0
      ? "workspace default everywhere"
      : `${own.length} ${own.length === 1 ? "exception" : "exceptions"}`

  const about = `${peopleCount} · ${set}`

  const body = html`<div class="top">
      ${back}
      <div class="head">
        <div class="pp-head g-head">
          ${groupTileButton(current, "group-icons", `Change ${name}'s icon`, " lg")}
          <div>
            ${headingHtml("h1", html`${name}${synced ? html`<span class="badge">${icon("lock")}From your directory</span>` : ""}`, sub(about))}
          </div>
        </div>
      </div>
      ${saidHtml(notice, "")}
    </div>
    <section id="members">
      <header class="sect">
        <h2>People in this group <span class="count">${count.toLocaleString("en")}</span></h2>
        ${addButton}
      </header>
      ${find}
      <div class="list" id="member-rows">${nobody}${list.people.map(memberRow)}</div>
      ${foot}
    </section>
    ${addSheet}
    ${
      connectionsEnabled()
        ? html`<section id="levels" class="pp-levels">
            <header class="sect"><h2>What this group can use</h2></header>
            ${levels}
          </section>`
        : ""
    }
    ${remove} ${iconForm}`

  return shell(
    workspace,
    top,
    "admin",
    "groups",
    body,
    listHref(shown),
    `${GROUP_ICON_SCRIPT}${MEMBERS_SCRIPT}${addable ? ADD_PEOPLE_SCRIPT : ""}`,
  )
}
