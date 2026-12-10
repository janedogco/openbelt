import { RANK } from "../../connections/access.ts"
import { connectionsEnabled, scimEnabled } from "../../lib/features.ts"
import {
  avatarEdit,
  connectionLabel,
  copyField,
  headingHtml,
  icon,
  personHref,
  sub,
  workspaceMark,
} from "../home/index.ts"
import { html, type SafeHtml } from "../ui/html.ts"
import { dialsLine, type Level } from "@openbelt/model"
import { shell } from "./layout.ts"
import {
  ago,
  avatar,
  confirmed,
  crumbs,
  day,
  DIRECTORIES,
  directoryOf,
  dirLogo,
  FIND_SCRIPT,
  firstName,
  form,
  groupLink,
  LEVEL_WORD,
  levelSelect,
  markHtml,
  moment,
  noMatch,
  OTHER_DIRECTORY,
  peopleTabs,
  saidHtml,
  tokenName,
  sentence,
  since,
  syncState,
  usesHtml,
  whoHtml,
} from "./shared.ts"
import type { Member, Notice, PersonDetail, SettingsTop, WorkspaceData } from "./types.ts"

/** Where a person's level on a connection comes from, without their exception: their groups' lowest, else everyone's. */
const withoutException = (c: WorkspaceData["connections"][number], p: Member): Level => {
  const set = p.groups.flatMap((g) => {
    const level = c.groups[g]

    return level === undefined ? [] : [level]
  })

  return set.length === 0 ? c.everyone : set.reduce((low, l) => (RANK[l] < RANK[low] ? l : low))
}

const exceptionsOf = (p: Member, data: WorkspaceData) =>
  data.connections.filter((c) => c.people[p.id] !== undefined)

const personRow = (p: Member, data: WorkspaceData): SafeHtml => {
  const groups = p.groups.map((name) => {
    const group = data.groups.find((g) => g.name === name)

    return group === undefined ? html`<span class="chip">${name}</span>` : groupLink(group)
  })

  const tag = p.status === "invited" ? html` <span class="role">Invited</span>` : html``
  const own = exceptionsOf(p, data)

  const exceptions =
    own.length === 0 ? "" : `${own.length} ${own.length === 1 ? "exception" : "exceptions"}`

  return html`<div
    class="person"
    data-person="${p.email}"
    data-find="${`${p.name} ${p.email} ${p.groups.join(" ")}`.toLowerCase()}"
  >
    <a class="p-open" href="${personHref(p.email)}"
      >${whoHtml(p, data.me, { face: avatar(p), tag })}</a
    ><span class="p-role${p.role === "admin" ? " is-admin" : ""}"
      >${p.role === "admin" ? "Admin" : "Member"}</span
    ><span class="p-groups"
      >${groups.length === 0 ? html`<span class="p-none">No groups</span>` : groups}</span
    ><span class="p-exc">${exceptions}</span
    ><span class="p-seen"
      >${data.seen[p.email] === undefined ? "–" : ago(data.seen[p.email] ?? "")}</span
    >${icon("chevronRight")}
  </div>`
}

export const personPage = (
  workspace: string,
  top: SettingsTop,
  data: WorkspaceData,
  email: string,
  detail: PersonDetail,
  formToken: string,
  notice: Notice | null,
) => {
  const p = data.people.find((x) => x.email === email)
  const address = personHref(email)

  if (p === undefined)
    return {
      html: shell(
        workspace,
        top,
        "admin",
        "people",
        html`<div class="top">
          ${crumbs([
            ["People", "/admin/people"],
            [email, null],
          ])}
          <div class="head">
            ${headingHtml("h1", `Nobody ${email}`, sub(`They may have been removed from ${workspace}.`))}
          </div>
          ${saidHtml(notice, "")}
        </div>`,
        address,
      ),
      status: 404,
    }

  const mine = p.id === data.me
  const shown = p.name.trim() === "" ? p.email : p.name
  const first = firstName(p)
  const back = { back: "person" }
  const seen = data.seen[p.email]

  const about = [
    ...(shown === p.email ? [] : [p.email]),
    p.status === "invited"
      ? "Invited, not in yet"
      : mine
        ? ""
        : seen === undefined
          ? "Not seen yet"
          : `Last seen ${ago(seen)}`,
  ]
    .filter((part) => part !== "")
    .join(" · ")

  const remove = mine
    ? html``
    : html`<div id="delete">
        ${confirmed(
          "Remove from workspace",
          `Removing ${p.email} revokes their API tokens and connection tokens and closes their open pages, now.`,
          (warning) =>
            form(
              "people/remove",
              formToken,
              { person: p.email },
              html`${warning}<button class="btn btn-secondary btn-danger" type="submit">
                  Remove ${first}
                </button>`,
              "",
            ),
        )}
      </div>`

  const role = mine
    ? html`<span class="lvl">Admin</span>`
    : form(
        "people/role",
        formToken,
        { person: p.email, ...back },
        html`<span class="select"
            ><select class="input" name="role" aria-label="${p.email}'s role" data-save>
              <option value="member" ${p.role === "member" ? html` selected` : ""}>Member</option>
              <option value="admin" ${p.role === "admin" ? html` selected` : ""}>
                Admin
              </option></select
            >${icon("chevronDown")}</span
          ><button class="btn btn-secondary save" type="submit">Save</button>`,
        "",
      )

  const roleSaid = mine
    ? "Another admin can change it"
    : p.role === "admin"
      ? "Manages people, groups and connections"
      : "Uses apps; doesn't manage the workspace"

  const chips = p.groups.map((name) => {
    const group = data.groups.find((g) => g.name === name)
    const synced = group?.source === "scim"

    return html`<span class="gchip" data-group="${name}"
      >${group === undefined ? name : groupLink(group)}${synced ? "" : form("groups/remove", formToken, { group: name, person: p.email, ...back }, html`<button type="submit" aria-label="Take ${p.email} out of ${name}" title="Take out of ${name}">${icon("x")}</button>`, "")}</span
    >`
  })

  const joinable = data.groups.filter((g) => g.source !== "scim" && !p.groups.includes(g.name))

  const join =
    joinable.length === 0
      ? html``
      : form(
          "groups/add",
          formToken,
          { people: p.email, ...back },
          html`<span class="select"
              ><select
                class="input"
                name="group"
                aria-label="Add ${p.email} to a group"
                required
                data-save
              >
                <option value="" selected disabled>Add group</option>
                ${joinable.map((g) => html`<option value="${g.name}">${g.name}</option>`)}</select
              >${icon("chevronDown")}</span
            ><button class="btn btn-secondary save" type="submit">${icon("plus")}Add</button>`,
          "add",
        )

  const groups = html`<div class="gline">
    ${p.groups.length === 0 ? html`<span class="small">No groups: gets what everyone gets</span>` : chips}
  </div>`

  const excepted = exceptionsOf(p, data)

  const levelRow = (c: WorkspaceData["connections"][number]): SafeHtml => {
    const label = connectionLabel(c.connection)
    const result = c.result[p.id]
    const own = c.people[p.id]

    const why =
      result === undefined
        ? ""
        : own === undefined
          ? `${LEVEL_WORD[result.level]}, ${result.from.startsWith("group:") ? `from ${result.from.slice("group:".length)}` : "from everyone"}`
          : `${LEVEL_WORD[own]}, by an exception (${LEVEL_WORD[withoutException(c, p)].toLowerCase()} without it)`

    return html`<div
      class="setting"
      data-connection="${c.connection}"
      data-level="${result?.level ?? own ?? c.everyone}"
    >
      <div class="conn">
        ${markHtml({ connection: c.connection }, label, data.icons[c.connection])}
        <div>
          <b>${label}</b><span class="small${own === undefined ? "" : " exc"}">${why}</span>
        </div>
      </div>
      ${form("access", formToken, { connection: c.connection, who: `person:${p.email}`, ...back }, levelSelect(`${p.email} on ${label}`, own ?? "", "No exception"), "")}
    </div>`
  }

  // Their exceptions first, then what they can use; what they can't is folded under a count.
  const usable = data.connections.filter(
    (c) => c.people[p.id] === undefined && (c.result[p.id]?.level ?? c.everyone) !== "none",
  )

  const off = data.connections.filter(
    (c) => c.people[p.id] === undefined && (c.result[p.id]?.level ?? c.everyone) === "none",
  )

  const levels =
    data.connections.length === 0
      ? html`<div class="empty-row">No connections yet</div>`
      : html`${excepted.length + usable.length === 0 ? "" : html`<div class="list">${[...excepted, ...usable].map(levelRow)}</div>`}${
          off.length === 0
            ? ""
            : html`<details
                class="names others"
                ${excepted.length + usable.length === 0 ? html` open` : ""}
              >
                <summary>
                  <b>${off.length} more ${mine ? "you" : "they"} can't use</b
                  >${icon("chevronRight")}
                </summary>
                <div class="list">${off.map(levelRow)}</div>
              </details>`
        }`

  const tally =
    excepted.length === 0
      ? html``
      : html`<span class="lvl is-all"
          >${excepted.length} ${excepted.length === 1 ? "exception" : "exceptions"}</span
        >`

  const tokens =
    detail.tokens.length === 0
      ? html`<div class="empty-row">
          No API tokens
          yet${mine ? html`<a class="btn btn-secondary" href="/agents">Make one</a>` : ""}
        </div>`
      : html`<div class="list">
          ${detail.tokens.map(
            (t) =>
              html`<div class="row" data-token="${t.id}">
                <div class="about">
                  <b>${tokenName(t.label)}</b
                  ><span class="small"
                    >Made ${day(t.created)} ·
                    ${t.expires === null ? "never expires" : `expires ${day(t.expires)}`} ·
                    ${dialsLine(t.apps, t.level)}</span
                  >
                </div>
                ${form("people/tokens/revoke", formToken, { id: t.id, person: p.email }, html`<button class="btn btn-secondary" type="submit">Revoke</button>`, "")}
              </div>`,
          )}
        </div>`

  const uses = usesHtml(detail.uses)

  const body = html`<div class="top">
      ${crumbs([
        ["People", "/admin/people"],
        [shown, null],
      ])}
      <div class="head head-act">
        <div class="pp-head">
          ${mine ? avatarEdit(avatar(p), p.avatar !== null, formToken, address) : avatar(p)}
          <div>
            ${headingHtml("h1", html`${shown}${mine ? html` <span class="you">(you)</span>` : ""}${p.status === "invited" ? html` <span class="role">Invited</span>` : ""}`, sub(about))}
          </div>
        </div>
        ${remove}
      </div>
      ${saidHtml(notice, "")}
    </div>
    <section id="role" class="pp-levels">
      <header class="sect"><h2>Role and groups</h2></header>
      <div class="list">
        <div class="setting" data-row="role">
          <div class="conn">
            <span class="mark tint" style="--hue:218">${icon("shield")}</span>
            <div><b>Role</b><span class="small">${roleSaid}</span></div>
          </div>
          ${role}
        </div>
        <div class="setting" data-row="groups">
          <div class="conn">
            <span class="mark tint" style="--hue:150">${icon("users")}</span>
            <div><b>Groups</b>${groups}</div>
          </div>
          ${join}
        </div>
      </div>
    </section>
    ${
      connectionsEnabled()
        ? html`<section id="levels" class="pp-levels">
            <header class="sect">
              <h2>What ${mine ? "you" : "they"} can use</h2>
              <span class="lvls">${tally}</span>
            </header>
            ${levels}
          </section>`
        : ""
    }
    <section id="tokens">
      <header class="sect">
        <h2>API tokens <span class="count">${detail.tokens.length}</span></h2>
      </header>
      ${tokens}
    </section>
    <section id="activity">
      <header class="sect">
        <h2>Recent activity</h2>
        <a href="/admin/events?${new URLSearchParams({ person: p.email }).toString()}"
          >All in Activity</a
        >
      </header>
      ${uses}
    </section>`

  return { html: shell(workspace, top, "admin", "people", body, address), status: 200 }
}

const scimPath = (path: string) => {
  const [route = "", query] = path.split("?")

  const plain =
    query === undefined
      ? route
      : `${route}?${[...new URLSearchParams(query)].map(([k, v]) => `${k}=${v}`).join("&")}`

  return plain.length > 90 ? `${plain.slice(0, 90)}...` : plain
}

const scimAsked = (
  r: WorkspaceData["scim"]["recent"][number],
  nameOf: (emailOrId: string) => string,
) => {
  const ok = r.status < 400
  const [route = "", query = ""] = r.path.split("?")
  const filtered = /"([^"]+)"/.exec(new URLSearchParams(query).get("filter") ?? "")?.[1]
  const [, kind, id] = /^\/(Users|Groups)(?:\/([^/]+))?$/.exec(route) ?? []
  const added = ok && r.method === "POST" ? /\S+@\S+/.exec(r.note)?.[0] : undefined
  const key = id ?? filtered ?? added

  const one =
    kind === "Users"
      ? key === undefined
        ? "someone"
        : nameOf(key)
      : key === undefined
        ? "a group"
        : `the group ${key}`

  const [done, tried] =
    kind === undefined
      ? ["Checked the connection", "Couldn't check the connection"]
      : r.method === "GET"
        ? key === undefined
          ? kind === "Users"
            ? ["Listed everyone", "Couldn't list everyone"]
            : ["Listed the groups", "Couldn't list the groups"]
          : [`Looked up ${one}`, `Couldn't look up ${one}`]
        : r.method === "POST"
          ? [`Added ${one}`, `Couldn't add ${one}`]
          : r.method === "DELETE" || r.note.startsWith("deactivated ")
            ? [`Removed ${one}`, `Couldn't remove ${one}`]
            : [`Changed ${one}`, `Couldn't change ${one}`]

  return ok ? done : tried
}

/** What a directory's refused request means to the admin who has to fix it there. */
const scimSaid = (note: string) => {
  const got = /userName must be the person's email.*\(got "([^"]*)"\)/.exec(note)?.[1]

  return got === undefined
    ? sentence(note.replace(/^(refused|\d{3}): /, "")).replace(/[^.]$/, "$&.")
    : `Your directory sent "${got}" as the username. Set the app's username to the person's email there.`
}

export const peoplePage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  data: WorkspaceData,
  formToken: string,
  notice: Notice | null,
  part: "people" | "settings",
) => {
  const domain = data.people.find((p) => p.id === data.me)?.email.split("@")[1] ?? "example.com"

  const invite = form(
    "people/invite",
    formToken,
    {},
    html`<label class="field"
        >Email<input
          class="input"
          type="email"
          name="email"
          required
          autocomplete="off"
          placeholder="name@${domain}" /></label
      ><label class="field"
        >Role<span class="select"
          ><select class="input" name="role">
            <option value="member">Member</option>
            <option value="admin">Admin</option></select
          >${icon("chevronDown")}</span
        ></label
      >
      <div class="actions">
        <button class="btn btn-ghost" type="button" data-close>Cancel</button
        ><button class="btn btn-primary" type="submit">Invite</button>
      </div>`,
    "make-group",
  )

  const joining = form(
    "joining",
    formToken,
    {},
    html`<span class="select"
        ><select class="input" name="joining" aria-label="Who can join" data-save>
          <option value="open" ${data.joining === "open" ? html` selected` : ""}>
            Anyone the front door lets in, on their first visit
          </option>
          <option value="invite" ${data.joining === "invite" ? html` selected` : ""}>
            Only people invited here
          </option></select
        >${icon("chevronDown")}</span
      ><button class="btn btn-secondary save" type="submit">Save</button>`,
  )

  const rename = form(
    "rename",
    formToken,
    {},
    html`<label class="field grow"
        >Name<input
          class="input"
          name="name"
          required
          autocomplete="off"
          maxlength="40"
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          value="${workspace}"
          aria-label="Workspace name" /></label
      ><button class="btn btn-secondary" type="submit">Rename</button>`,
    "make",
  )

  // The workspace's icon, beside its name: a tap picks a picture (shrunk in the browser, then sent); with one, × on hover removes it.
  const iconFields = html`<input type="hidden" name="form" value="${formToken}" />`

  const iconEdit = html`<span class="mark-wrap ws-icon-edit"
    ><form class="iconform" method="post" action="/admin/icon" enctype="multipart/form-data">
      ${iconFields}<label class="mark-edit" title="Change icon"
        >${workspaceMark(workspace, top.icon, "lg")}<span class="edit">${icon("pencil")}</span
        ><input
          type="file"
          name="icon"
          accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
          aria-label="Change the workspace's icon"
          data-shrink
      /></label>
    </form>
    ${
      top.icon === null
        ? ""
        : html`<button
              class="reset"
              type="submit"
              form="ws-icon-clear"
              title="Remove icon"
              aria-label="Remove the workspace's icon"
            >
              ${icon("x")}
            </button>
            <form id="ws-icon-clear" method="post" action="/admin/icon/clear" hidden>
              ${iconFields}
            </form>`
    }</span
  >`

  // Until a directory syncs, the People list points at the Sync tab; after, the tab alone says so.
  const strip =
    !scimEnabled() || data.scim.tokens.some((t) => t.revoked === null)
      ? html``
      : html`<a class="sync-strip" href="/admin/sync"
          ><span class="dir-stack">${DIRECTORIES.map((d) => html`<span>${d.logo}</span>`)}</span
          ><b>Sync with Okta, Entra ID and more</b>${icon("chevronRight")}</a
        >`

  const inviteAction = html`<button class="btn btn-primary" type="button" data-open="invite">
    ${icon("plus")}<span class="long">Invite someone</span><span class="short">Invite</span>
  </button>`

  const body = html`<div class="top">
      ${peopleTabs("people", data.scim)}${saidHtml(notice, `${origin}/mcp`)}
    </div>
    ${
      data.asks.length === 0
        ? ""
        : html`<section id="asks">
            <header>${headingHtml("h2", "Asked to join")}</header>
            <div class="list">
              ${data.asks.map(
                (email) =>
                  html`<div class="row">
                    <div class="about"><b>${email}</b></div>
                    ${form("people/invite", formToken, { email, role: "member" }, html`<button class="btn btn-primary" type="submit">Invite</button>`, "")}
                  </div>`,
              )}
            </div>
          </section>`
    }
    <section id="people">
      ${strip}${data.people.length > 8 ? html`<label class="find">${icon("search")}<input class="input" id="find" type="search" placeholder="Search people and groups" autocomplete="off" aria-label="Search people" /></label>` : ""}
      <div class="list ppl">
        <div class="ppl-cols" aria-hidden="true">
          <span>Person</span><span>Role</span><span>Groups</span><span>Exceptions</span
          ><span>Last seen</span><span></span>
        </div>
        ${data.people.map((p) => personRow(p, data))}
      </div>
      ${noMatch("people")}
    </section>
    <dialog class="card made overlay" id="invite" aria-labelledby="invite-title">
      <header>${headingHtml("h2", "Invite someone", null, { id: "invite-title" })}</header>
      ${invite}
    </dialog> `

  if (part === "people")
    return shell(workspace, top, "admin", "people", body, undefined, FIND_SCRIPT, inviteAction)

  const settings = html`<div class="top">
      <div class="head"><h1>General</h1></div>
      ${saidHtml(notice, `${origin}/mcp`)}
    </div>
    <section id="name">
      <header><h2>Workspace</h2></header>
      <div class="ws-named">${iconEdit}${rename}</div>
      <div class="field">Address${copyField(origin, "the workspace's address")}</div>
    </section>
    <section id="joining">
      <header><h2>Who can join</h2></header>
      ${joining}
    </section>`

  return shell(workspace, top, "admin", "workspace", settings)
}

/**
 * The Sync tab: before a directory syncs, the directories to pick from; after, each one's state (what needs a fix, what it
 * sent, where it connects) and Stop syncing. Picking one makes its SCIM token, shown once in that directory's words.
 */
export const syncPage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  data: WorkspaceData,
  formToken: string,
  notice: Notice | null,
) => {
  const nameOf = (key: string) => {
    const p = data.people.find((x) => x.email === key || x.id === key)

    return p === undefined || p.name.trim() === "" ? key : p.name
  }

  const { live, failing, stateOf, failingOf } = syncState(data.scim)

  const row = (r: WorkspaceData["scim"]["recent"][number]): SafeHtml => {
    const ok = r.status < 400

    return html`<div class="row" data-scim-request="${r.trace}">
      <span class="${ok ? "yes" : "nope"}">${icon(ok ? "check" : "alert")}</span>
      <div class="about">
        <b>${scimAsked(r, nameOf)}</b>${ok ? "" : html`<span>${scimSaid(r.note)}</span>`}<span
          class="small"
          >${ago(r.at)}</span
        >
      </div>
    </div>`
  }

  const directoryOfToken = (id: string | null) => {
    const t = id === null ? undefined : data.scim.tokens.find((x) => x.id === id)

    return t === undefined ? null : directoryOf(t.label)
  }

  // One request a row, like Activity: what it did, which directory, how it went, when; it opens to the request and its trace.
  // Which directory sent a request matters only when more than one syncs.
  const several = live.length > 1

  const historyRow = (r: WorkspaceData["scim"]["recent"][number]): SafeHtml => {
    const ok = r.status < 400
    const d = directoryOfToken(r.token)

    return html`<li class="event" data-scim-request="${r.trace}">
      <details>
        <summary>
          <span class="event-action"
            >${icon(ok ? "check" : "alert")}<span class="event-what"
              >${scimAsked(r, nameOf)}</span
            ></span
          >${several ? html`<span class="event-dir">${d === null ? "" : html`${dirLogo(d, "xs")}<span>${d.short}</span>`}</span>` : ""}<span
            class="state ${ok ? "is-success" : "is-error"}"
            >${ok ? "Success" : "Failed"}</span
          ><time class="event-when num" datetime="${r.at}" title="${moment(r.at)}"
            >${since(r.at)}</time
          >${icon("chevronDown")}
        </summary>
        <div class="event-detail">
          <dl>
            <div>
              <dt>Request</dt>
              <dd><code>${r.method} ${scimPath(r.path)}</code></dd>
            </div>
            <div>
              <dt>Answered</dt>
              <dd>${r.status}</dd>
            </div>
            <div>
              <dt>When</dt>
              <dd>${moment(r.at)} UTC</dd>
            </div>
            <div>
              <dt>Trace</dt>
              <dd><code>${r.trace}</code></dd>
            </div>
          </dl>
          ${
            ok
              ? ""
              : html`<div class="is-error">
                  <h3>What to do</h3>
                  <pre>${scimSaid(r.note)}</pre>
                </div>`
          }
        </div>
      </details>
    </li>`
  }

  const picks = html`<div class="dir-pick">
    ${[...DIRECTORIES, OTHER_DIRECTORY].map(
      (d) =>
        html`<button type="submit" name="label" value="${d.logo === null ? "" : d.name}">
          ${dirLogo(d)}${d.name}${icon("arrowRight")}
        </button>`,
    )}
  </div>`

  const pick = form("scim/token", formToken, {}, picks, "")
  const groups = data.groups.filter((g) => g.source === "scim").length

  // Each directory is one row, like a connection's; it opens to its token and Stop syncing.
  const directories = live.map((t) => {
    const d = directoryOf(t.label)
    const problems = failingOf(t.id).length
    const name = d.logo === null ? (t.label.trim() === "" ? "Your directory" : t.label) : d.name

    const [tone, word] =
      t.lastUsed === null
        ? ["warning", "Waiting"]
        : stateOf(t) === "bad"
          ? ["error", `${problems} ${problems === 1 ? "problem" : "problems"}`]
          : ["success", `Synced ${ago(t.lastUsed)}`]

    const stop = confirmed(
      "Stop syncing",
      `${d.short} stops adding and removing people here. The people and groups it added stay.`,
      (warning) =>
        form(
          "scim/revoke",
          formToken,
          { id: t.id },
          html`${warning}<button class="btn btn-secondary btn-danger" type="submit">
              Stop syncing ${d.short}
            </button>`,
          "",
        ),
    )

    return html`<details class="dir-row" data-scim-token="${t.id}">
      <summary>
        ${dirLogo(d, "row")}<span class="name"
          ><b>${name}</b
          >${groups === 0 ? "" : html`<small>${groups} ${groups === 1 ? "group" : "groups"}</small>`}</span
        ><span class="state is-${tone}">${word}</span>${icon("chevronDown")}
      </summary>
      <div class="dir-more">
        <dl>
          <div>
            <dt>Token made</dt>
            <dd>${day(t.created)} by ${nameOf(t.madeBy)}</dd>
          </div>
          <div>
            <dt>Last used</dt>
            <dd>${t.lastUsed === null ? "Never" : ago(t.lastUsed)}</dd>
          </div>
        </dl>
        ${stop}
      </div>
    </details>`
  })

  const synced =
    live.length === 0
      ? html`<section id="sync" class="dir-start">
          <header class="sect"><h2>Pick your directory</h2></header>
          ${pick}
        </section>`
      : html`<section id="directories"><div class="list">${directories}</div></section>
          ${
            failing.length === 0
              ? ""
              : html`<section id="problems">
                  <header class="sect"><h2>Needs a fix</h2></header>
                  <div class="list kept">${failing.map(row)}</div>
                </section>`
          }
          ${
            data.scim.recent.length === 0
              ? ""
              : html`<section id="history">
                  <header class="sect"><h2>History</h2></header>
                  <div class="event-feed sync-history${several ? " several" : ""}">
                    <div class="event-cols" aria-hidden="true">
                      <span>Event</span>${several ? html`<span>Directory</span>` : ""}<span
                        >Result</span
                      ><span class="num">When</span><span></span>
                    </div>
                    <ol class="event-list">
                      ${data.scim.recent.map(historyRow)}
                    </ol>
                  </div>
                </section>`
          }
          <section id="connection">
            <header class="sect"><h2>Connection</h2></header>
            <div class="field">Base URL${copyField(`${origin}/scim/v2`, "base URL")}</div>
          </section>
          <dialog
            class="card made overlay sync-pick"
            id="sync-pick"
            aria-labelledby="sync-pick-title"
          >
            <header>
              <h2 id="sync-pick-title" tabindex="-1" autofocus>Pick your directory</h2>
            </header>
            ${pick}
            <form method="dialog" class="actions">
              <button class="btn btn-ghost" type="submit">Cancel</button>
            </form>
          </dialog>`

  const syncAction =
    live.length === 0
      ? undefined
      : html`<button class="btn btn-secondary" type="button" data-open="sync-pick">
          ${icon("plus")}<span class="long">Sync with another</span><span class="short">Add</span>
        </button>`

  const body = html`<div class="top">
      ${live.length === 0 ? html`<div class="head"><h1>People</h1></div>` : ""}
      ${peopleTabs("sync", data.scim)}${saidHtml(notice, `${origin}/mcp`)}
    </div>
    ${synced}`

  return shell(workspace, top, "admin", "people", body, "/admin/sync", "", syncAction)
}
