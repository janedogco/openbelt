import slotSvg from "../../../../../brand/logo/slot.svg" with { type: "text" }
import wordmarkSvg from "../../../../../brand/logo/openbelt.svg" with { type: "text" }
import { renderClient } from "@openbelt/client/inline"
import findScriptSource from "@openbelt/client/pages-shared-find.browser.js" with { type: "text" }
import groupIconScriptSource from "@openbelt/client/pages-shared-group-icon.browser.js" with { type: "text" }
import pageScriptSource from "@openbelt/client/pages-shared-page.browser.js" with { type: "text" }
import { agentMark } from "../ui/agents.ts"
import { colorOfName } from "../../lib/colors.ts"
import { downloadsEnabled } from "../../lib/downloads.ts"
import { scimEnabled } from "../../lib/features.ts"
import { GROUP_ICON_NAMES, GROUP_ICON_WORDS, GROUP_ICONS } from "@openbelt/model/group-icons"
import { avatarSpan, copyField, headingHtml, icon, sub } from "../home/index.ts"
import { html, joinHtml, rawHtml, renderHtml, type HtmlPart, type SafeHtml } from "../ui/html.ts"
import { markOf } from "../ui/marks.ts"
import {
  actionPath,
  type Group,
  type GroupIcon,
  type Level,
  type SettingsAction,
} from "@openbelt/model"
import type { AccountData, AgentUse, Member, Nav, Notice, WorkspaceData } from "./types.ts"

/** How to set up Sync with, for the dialogs' Guide link. */
const SYNC_GUIDE =
  "https://github.com/janedogco/openbelt/blob/main/docs/people.md#sync-with-a-directory-scim"

export type Directory = {
  readonly name: string
  readonly short: string
  readonly logo: SafeHtml | null
  readonly where: SafeHtml
  readonly url: string
  readonly token: string
  readonly also: ReadonlyArray<readonly [string, string]>
}

/**
 * The directories Sync with lists: each one's logo (its own colors, on a white chip) and the words its SCIM settings use,
 * so the made dialog reads like the screen it's pasted into. A SCIM token's label names one; any other label is Other.
 */
export const DIRECTORIES: ReadonlyArray<Directory> = [
  {
    name: "Okta",
    short: "Okta",
    logo: html`<svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#007dc1"
        d="M12 0C5.389 0 0 5.35 0 12s5.35 12 12 12 12-5.35 12-12S18.611 0 12 0zm0 18c-3.325 0-6-2.675-6-6s2.675-6 6-6 6 2.675 6 6-2.675 6-6 6z"
      />
    </svg>`,
    where: html`In Okta, open your app, then <b>Provisioning</b> › <b>Integration</b> ›
      <b>Configure API Integration</b>.`,
    url: "SCIM connector base URL",
    token: "Authorization (Bearer)",
    also: [
      ["Unique identifier field for users", "userName"],
      ["Authentication Mode", "HTTP Header"],
    ],
  },
  {
    name: "Microsoft Entra ID",
    short: "Entra ID",
    logo: html`<svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#f25022" d="M1 1h10.5v10.5H1z" />
      <path fill="#7fba00" d="M12.5 1H23v10.5H12.5z" />
      <path fill="#00a4ef" d="M1 12.5h10.5V23H1z" />
      <path fill="#ffb900" d="M12.5 12.5H23V23H12.5z" />
    </svg>`,
    where: html`In Entra ID, open your enterprise app, then <b>Provisioning</b>, mode
      <b>Automatic</b>, <b>Admin Credentials</b>.`,
    url: "Tenant URL",
    token: "Secret Token",
    also: [],
  },
  {
    name: "authentik",
    short: "authentik",
    logo: html`<svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#fd4b2d"
        d="M13.96 9.01h-.84V7.492h-1.234v3.663H5.722c.34.517.538.982.538 1.152 0 .46-1.445 3.059-3.197 3.059C.8 15.427-.745 12.8.372 10.855a3.062 3.062 0 0 1 2.691-1.606c1.04 0 1.971.915 2.557 1.755V6.577a3.773 3.773 0 0 1 3.77-3.769h10.84C22.31 2.808 24 4.5 24 6.577v10.845a3.773 3.773 0 0 1-3.77 3.769h-1.6V17.5h-7.64v3.692h-1.6a3.773 3.773 0 0 1-3.77-3.769v-3.41h12.114v-6.52h-1.59v.893h-.84v-.893H13.96v1.516Zm-9.956 1.845c-.662-.703-1.578-.544-2.209 0-2.105 2.054 1.338 5.553 3.302 1.447a5.395 5.395 0 0 0-1.093-1.447Z"
      />
    </svg>`,
    where: html`In authentik, open <b>Applications</b> › <b>Providers</b> › <b>Create</b> ›
      <b>SCIM Provider</b>.`,
    url: "URL",
    token: "Token",
    also: [],
  },
]

export const OTHER_DIRECTORY: Directory = {
  name: "Other SCIM app",
  short: "your directory",
  logo: null,
  where: html`Paste both into your directory's SCIM provisioning settings.`,
  url: "Base URL",
  token: "Bearer token",
  also: [],
}

/** The directory a SCIM token's label names: its name or a word of it ("okta", "entra"), else Other. */
export const directoryOf = (label: string): Directory => {
  const said = label.trim().toLowerCase()

  return (
    DIRECTORIES.find(
      (d) =>
        said !== "" &&
        (d.name.toLowerCase() === said || d.name.toLowerCase().split(" ").includes(said)),
    ) ?? { ...OTHER_DIRECTORY, short: label.trim() === "" ? OTHER_DIRECTORY.short : label.trim() }
  )
}

export const dirLogo = (d: Directory, size = ""): SafeHtml =>
  html`<span class="dir-logo${size === "" ? "" : ` ${size}`}${d.logo === null ? " other" : ""}"
    >${d.logo ?? icon("link")}</span
  >`

export const markHtml = (
  view: { readonly connection: string; readonly provider?: string },
  label: string,
  uploaded: string | undefined,
): SafeHtml => rawHtml(markOf(view, label, uploaded))

export const agentMarkHtml = (name: string, fallback: SafeHtml): SafeHtml =>
  rawHtml(agentMark(name, renderHtml(fallback)))

export const PAGE_SCRIPT = renderClient(pageScriptSource, {
  __ICON_CHECK__: JSON.stringify(renderHtml(icon("check"))),
})

/** What a search that matched nothing shows, for FIND_SCRIPT to show and hide: "No people match", and a way back. */
export const noMatch = (what: string): SafeHtml =>
  html`<div class="empty boxed compact" id="none" hidden>
    <b>No ${what} match</b>
    <p>Try another search.</p>
    <button class="btn btn-secondary" type="button" data-clear-find>Clear search</button>
  </div>`

export const FIND_SCRIPT = findScriptSource

export const form = (
  action: SettingsAction,
  formToken: string,
  hidden: Readonly<Record<string, string>>,
  inner: HtmlPart,
  className = "pair",
): SafeHtml =>
  html`<form class="${className}" method="post" action="${actionPath(action)}">
    <input type="hidden" name="form" value="${formToken}" />${Object.entries(hidden).map(
      ([k, v]) => html`<input type="hidden" name="${k}" value="${v}" />`,
    )}${inner}
  </form>`

const DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
})

const MOMENT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
})

export const day = (iso: string) => {
  const at = new Date(iso)

  return Number.isNaN(at.getTime()) ? iso : DAY.format(at)
}

export const moment = (iso: string) => {
  const at = new Date(iso)

  return Number.isNaN(at.getTime()) ? iso : MOMENT.format(at)
}

export const sentence = (text: string) =>
  /^[a-z][a-z']*\s/.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text

const SHORT_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
})

const pluralAgo = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`

export const ago = (iso: string, now = Date.now()) => {
  const at = new Date(iso).getTime()

  if (Number.isNaN(at)) return ""

  const minutes = Math.round((now - at) / 60_000)

  if (minutes < 1) return "just now"

  if (minutes < 60) return pluralAgo(minutes, "minute")

  const hours = Math.round(minutes / 60)

  if (hours < 24) return pluralAgo(hours, "hour")

  const days = Math.round(hours / 24)

  if (days === 1) return "yesterday"

  return days < 7 ? pluralAgo(days, "day") : `on ${SHORT_DAY.format(at)}`
}

export const since = (iso: string, now = Date.now()) => {
  const at = new Date(iso).getTime()

  if (Number.isNaN(at)) return ""

  const seconds = Math.max(0, Math.round((now - at) / 1000))

  if (seconds < 45) return "now"

  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m ago`

  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`

  return seconds < 7 * 86_400 ? `${Math.round(seconds / 86_400)}d ago` : SHORT_DAY.format(at)
}

const either = (names: ReadonlyArray<string>) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`

export const and = (items: ReadonlyArray<string>) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`

export const andHtml = (items: ReadonlyArray<SafeHtml>): SafeHtml => {
  if (items.length <= 1) return items[0] ?? html``

  return html`${joinHtml(items.slice(0, -1), ", ")} and ${items.at(-1)}`
}

export const askAdmins = (admins: ReadonlyArray<string>) =>
  admins.length === 0 ? "an admin" : either(admins)

const madePanel = (made: NonNullable<Notice["made"]>, mcp: string): SafeHtml => {
  if (made.kind === "scim") {
    const base = mcp.replace(/\/mcp$/, "/scim/v2")
    const d = directoryOf(made.label ?? "")

    return html`<dialog
      class="card made overlay sync-made"
      id="made"
      data-made="${made.id}"
      aria-labelledby="made-title"
      closedby="none"
      open
    >
      <header>
        ${dirLogo(d, "sm")}
        <h2 id="made-title">Sync with ${d.short}</h2>
      </header>
      <p class="small">${d.where}</p>
      <div class="field">${d.url}${copyField(base, d.url, "scim-base")}</div>
      ${d.also.length === 0 ? "" : html`<div class="dir-also">${d.also.map(([k, v]) => html`<div class="field">${k}<span class="val">${v}</span></div>`)}</div>`}
      <div class="field">
        ${d.token}${copyField(made.token, "token", "new-token")}
        <p class="once">${icon("alert")}You see this token once.</p>
      </div>
      <form method="dialog" class="actions">
        <a class="btn btn-ghost" href="${SYNC_GUIDE}" target="_blank" rel="noopener"
          >${icon("externalLink")}Guide</a
        ><button class="btn btn-primary" type="submit" autofocus>Done</button>
      </form>
    </dialog>`
  }

  const install = `curl -fsSL ${mcp.replace(/\/mcp$/, "")}/install | sh -s -- --token "$OPENBELT_TOKEN" -y\nopenbelt app deploy ./my-app`

  const tabs = [
    ...(downloadsEnabled()
      ? [{ id: "cli", name: "CLI", inner: copyField(install, "commands") }]
      : []),
    {
      id: "mcp",
      name: "MCP",
      inner: html`<div class="field">Address${copyField(mcp, "MCP address", "mcp-url")}</div>
        <div class="field">
          Header${copyField(`Authorization: Bearer ${made.token}`, "header")}
        </div>`,
    },
  ]

  return html`<dialog
    class="card made overlay"
    id="made"
    data-made="${made.id}"
    aria-labelledby="made-title"
    closedby="none"
    open
  >
    <header>
      <div><h2 id="made-title">Token created</h2></div>
    </header>
    <div class="field">Token${copyField(made.token, "token", "new-token")}</div>
    <div class="made-tabs">
      <span class="lbl">Use it with</span>
      <div class="seg" role="tablist" aria-label="Use it with">
        ${tabs.map((t, i) => html`<button type="button" role="tab" id="made-tab-${t.id}" aria-controls="made-${t.id}" aria-selected="${i === 0 ? "true" : "false"}" aria-pressed="${i === 0 ? "true" : "false"}" data-made-tab="${t.id}">${t.name}</button>`)}
      </div>
      ${tabs.map((t, i) => html`<div role="tabpanel" class="made-panel" id="made-${t.id}" aria-labelledby="made-tab-${t.id}" ${i === 0 ? "" : html` hidden`}>${t.inner}</div>`)}
    </div>
    <form method="dialog" class="actions">
      <button class="btn btn-primary" type="submit" autofocus>Done</button>
    </form>
  </dialog>`
}

export const noticeHtml = (ok: boolean, inner: SafeHtml, id = ""): SafeHtml =>
  html`<div
    class="notice ${ok ? "notice-success" : "notice-error"}"
    ${id === "" ? "" : html` id="${id}"`}
    role="${ok ? "status" : "alert"}"
  >
    ${icon(ok ? "circleCheck" : "circleX")}
    <div>${inner}</div>
  </div>`

const TOAST_STYLE = {
  success: { glyph: "circleCheck", cls: "toast-success", role: "status" },
  warning: { glyph: "triangleAlert", cls: "toast-warning", role: "status" },
  error: { glyph: "circleX", cls: "toast-error", role: "alert" },
} as const

export const toastHtml = (
  message: string,
  tone: "success" | "warning" | "error" = "success",
): SafeHtml => {
  const style = TOAST_STYLE[tone]

  return html`<aside class="toast toast-status ${style.cls}" role="${style.role}" data-toast>
    ${icon(style.glyph, "toast-icon")}<span class="toast-title">${message}</span>
  </aside>`
}

export const saidHtml = (notice: Notice | null, mcp: string): SafeHtml =>
  notice === null
    ? html``
    : notice.made !== null
      ? madePanel(notice.made, mcp)
      : !notice.ok || notice.inline === true
        ? noticeHtml(
            notice.ok,
            notice.title === undefined
              ? html`<p>${sentence(notice.message)}</p>`
              : html`<b>${notice.title}</b><span>${sentence(notice.message)}</span>`,
          )
        : toastHtml(sentence(notice.message), notice.tone ?? "success")

export const navOf = (data: AccountData): Nav => (data.person.role === "admin" ? "admin" : "member")

export const GIVES: Readonly<Record<Level, string>> = {
  all: "every tool",
  read: "the tools that only read",
  none: "nothing",
}

export const LEVEL_BUTTON: Readonly<Record<Level, string>> = {
  all: "Read and edit",
  read: "Read only",
  none: "Off",
}

export const LEVEL_SAID: Readonly<Record<Level, string>> = {
  all: "Read and edit",
  read: "Read only",
  none: "Off",
}

const initials = (p: Pick<Member, "name" | "email">) => {
  const words = p.name
    .trim()
    .split(/\s+/)
    .filter((w) => w !== "")

  const first = words[0] ?? p.email
  const last = words.length > 1 ? (words.at(-1) ?? "") : ""

  return last === "" ? first.slice(0, 2) : `${first.charAt(0)}${last.charAt(0)}`
}

export const avatar = (
  p: Pick<Member, "name" | "email"> & { readonly avatar?: string | null | undefined },
  small = false,
): SafeHtml => avatarSpan(p, initials(p), small ? " avatar-sm" : "")

export const firstName = (p: Member) =>
  p.name.trim().split(/\s+/)[0] || (p.email.split("@")[0] ?? p.email)

export const whoHtml = (
  p: Member,
  me: string,
  {
    face = html``,
    tag = html``,
    extra = "",
  }: { readonly face?: SafeHtml; readonly tag?: SafeHtml; readonly extra?: string } = {},
): SafeHtml =>
  html`<span class="who"
    >${face}<span
      ><b>${p.name}${p.id === me ? " (you)" : ""}${tag}</b><small>${p.email}${extra}</small></span
    ></span
  >`

const LEVEL_CHOICES: ReadonlyArray<readonly [Level, string]> = [
  ["none", "Off"],
  ["read", "Read only"],
  ["all", "Read and edit"],
]

export const levelSelect = (label: string, chosen: Level | "", unset: string | null): SafeHtml =>
  html`<span class="select"
      ><select class="input" name="level" aria-label="${label}" data-save>
        ${[...(unset === null ? [] : [["", unset] as const]), ...LEVEL_CHOICES].map(([v, t]) => html`<option value="${v}" ${v === chosen ? html` selected` : ""}>${t}</option>`)}</select
      >${icon("chevronDown")}</span
    ><button class="btn btn-secondary save" type="submit">Save</button>`

export const LEVEL_WORD: Readonly<Record<Level, string>> = {
  none: "Off",
  read: "Read only",
  all: "Read and edit",
}

export const GETS: Readonly<Record<Level, readonly [string, string]>> = {
  none: ["can't use it", "can't use it"],
  read: ["gets read tools only", "get read tools only"],
  all: ["gets all tools", "get all tools"],
}

export const groupLink = (group: Group): SafeHtml =>
  html`<a class="gl" href="/admin/groups/${encodeURIComponent(group.name)}"
    >${groupGlyph(groupIcon(group), "icon gi")}${group.name}${group.source === "scim" ? icon("lock") : ""}</a
  >`

export const confirmed = (
  label: string,
  warning: string,
  doIt: (warningEl: SafeHtml) => SafeHtml,
): SafeHtml =>
  html`<details class="danger">
    <summary class="btn btn-secondary btn-danger">
      <span class="closed">${label}</span><span class="opened">Cancel</span>
    </summary>
    ${doIt(html`<p class="small">${warning}</p>`)}
  </details>`

/** A few calls, newest first: the tool, its app, how it went, when. */
export const usesHtml = (uses: ReadonlyArray<AgentUse>): SafeHtml =>
  uses.length === 0
    ? html`<div class="empty-row">No tool calls yet</div>`
    : html`<div class="list">
        ${uses.map(
          (u) =>
            html`<div class="row use">
              <code>${u.tool}</code
              ><span class="small">${u.app}</span
              >${u.outcome === "ok" ? html`<span class="small">Success</span>` : html`<span class="badge badge-error">${u.outcome === "refused" ? "Refused" : "Failed"}</span>`}<span
                class="small"
                >${ago(u.at)}</span
              >
            </div>`,
        )}
      </div>`

/** The words that pick each icon (group-icons.ts), for the picker's search. */
const WORDS_OF = Map.groupBy(GROUP_ICON_WORDS, ([, name]) => name)

/**
 * The icon a group's name picks: the last of its words that picks one (support-eng picks eng's), else the first icon.
 * GROUP_ICON_SCRIPT picks the same way in the browser as a name is typed.
 */
export const iconOfName = (name: string): GroupIcon => {
  for (const word of name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .toReversed()) {
    const picked =
      GROUP_ICON_WORDS.get(word) ??
      (word.endsWith("s") ? GROUP_ICON_WORDS.get(word.slice(0, -1)) : undefined)

    if (picked !== undefined) return picked
  }

  return GROUP_ICON_NAMES[0]
}

/** A group's icon: the one an admin picked, else the one its name picks. */
export const groupIcon = (group: { readonly name: string; readonly icon?: GroupIcon | null }) =>
  group.icon ?? iconOfName(group.name)

export const groupGlyph = (name: GroupIcon, cls = "icon"): SafeHtml =>
  html`<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">
    ${rawHtml(GROUP_ICONS[name])}
  </svg>`

export const groupTile = (name: GroupIcon, size: "" | " lg" = ""): SafeHtml =>
  html`<span class="gtile${size}" aria-hidden="true">${groupGlyph(name)}</span>`

/** The tile that opens a picker (`id`), for a page with one. */
export const groupTileButton = (
  name: GroupIcon,
  id: string,
  label: string,
  size: "" | " lg" = "",
): SafeHtml =>
  html`<button
    type="button"
    class="gtile-btn"
    popovertarget="${id}"
    aria-label="${label}"
    title="Change the icon"
  >
    ${groupTile(name, size)}
  </button>`

/**
 * Every icon to pick from, with a search. `choice` is what each icon's button does: submit it on a group's page, set the
 * New group form's icon field there (GROUP_ICON_SCRIPT).
 */
export const groupIconPicker = (
  id: string,
  label: string,
  current: GroupIcon,
  choice: (name: GroupIcon) => SafeHtml,
  foot: SafeHtml = html``,
  attrs: SafeHtml = html``,
): SafeHtml =>
  html`<div class="gpicker" id="${id}" popover${attrs} aria-label="${label}">
    <label class="find"
      >${icon("search")}<input
        class="input"
        type="search"
        placeholder="Search icons"
        autocomplete="off"
        aria-label="Search icons"
        data-icon-find
    /></label>
    <div class="ggrid">
      ${GROUP_ICON_NAMES.map(
        (name) =>
          html`<button
            class="gpick"
            ${choice(name)}
            aria-label="${name}"
            aria-pressed="${name === current ? "true" : "false"}"
            data-words="${[name, ...(WORDS_OF.get(name) ?? []).map(([w]) => w)].join(" ")}"
          >
            ${groupGlyph(name)}
          </button>`,
      )}
    </div>
    <p class="small" data-icon-none hidden>No icon matches.</p>
    ${foot}
  </div>`

/** The picker's search, and the New group form's icon: picked from the name as it's typed, until someone picks one. */
export const GROUP_ICON_SCRIPT = renderClient(groupIconScriptSource, {
  __GROUP_ICON_WORDS__: JSON.stringify(Object.fromEntries(GROUP_ICON_WORDS)),
  __GROUP_ICON_DEFAULT__: JSON.stringify(GROUP_ICON_NAMES[0]),
})

/** The New group form's tile, its picker and its icon field (empty: the name picks it). */
export const newGroupIcon = (id: string): SafeHtml =>
  html`${groupTileButton(GROUP_ICON_NAMES[0], id, "Change the icon")}<input
      type="hidden"
      name="icon"
      value=""
    />${groupIconPicker(
      id,
      "Icon for the new group",
      GROUP_ICON_NAMES[0],
      (name) => html`type="button" data-icon="${name}"`,
      html``,
      html` data-icon-for`,
    )}`

export const crumbs = (trail: ReadonlyArray<readonly [string, string | null]>): SafeHtml =>
  html`<nav class="crumbs" aria-label="Breadcrumbs">
    ${joinHtml(
      trail.map(([name, href]) =>
        href === null
          ? html`<span aria-current="page">${name}</span>`
          : html`<a href="${href}">${name}</a>`,
      ),
      icon("chevronRight"),
    )}
  </nav>`

export const choices = (
  name: string,
  label: string,
  options: ReadonlyArray<readonly [value: string, title: string, sub?: string]>,
  chosen: string,
): SafeHtml =>
  html`<fieldset class="field">
    <legend>${label}</legend>
    <div class="choices">
      ${options.map(
        ([value, title, line]) =>
          html`<label
            ><input
              type="radio"
              name="${name}"
              value="${value}"
              ${value === chosen ? html` checked` : ""}
            /><span
              ><b>${title}</b>${line === undefined ? "" : html`<span>${line}</span>`}</span
            ></label
          >`,
      )}
    </div>
  </fieldset>`

export const levelChoices = (chosen: string): SafeHtml =>
  choices(
    "everyone",
    "What people can do",
    [
      ["read", "Read only"],
      ["all", "Read and edit"],
    ],
    chosen,
  )

export const support = (trace: string, detail = ""): SafeHtml =>
  html`<details class="trace">
    <summary>Technical details</summary>
    ${detail === "" ? "" : html`<p>${detail}</p>`}
    <p>Trace ${trace}</p>
  </details>`

const DOT_LABEL = {
  ok: html``,
  wait: html` aria-label="Waiting"`,
  bad: html` aria-label="A problem"`,
} as const

/**
 * How each syncing directory goes: a failure since its last success (bad), no request yet (wait), or fine. The tab's dot is the
 * worst of them. A request logged before tokens were recorded counts for each directory whose token is older than it.
 */
export const syncState = (scim: WorkspaceData["scim"]) => {
  const live = scim.tokens.filter((t) => t.revoked === null)

  const failingOf = (id: string) => {
    const made = live.find((t) => t.id === id)?.created ?? ""
    const mine = scim.recent.filter((r) => r.token === id || (r.token === null && r.at >= made))
    const lastOk = mine.findIndex((r) => r.status < 400)

    return mine.slice(0, lastOk === -1 ? mine.length : lastOk).filter((r) => r.status >= 400)
  }

  const stateOf = (t: (typeof live)[number]) =>
    failingOf(t.id).length > 0 ? "bad" : t.lastUsed === null ? "wait" : "ok"

  const traces = new Set(live.flatMap((t) => failingOf(t.id).map((r) => r.trace)))
  const states = live.map(stateOf)

  const worst = states.includes("bad") ? "bad" : states.includes("wait") ? "wait" : "ok"

  return {
    live,
    stateOf,
    failingOf,
    failing: scim.recent.filter((r) => traces.has(r.trace)),
    dot:
      live.length === 0
        ? html``
        : html`<span class="sdot${worst === "ok" ? "" : ` ${worst}`}" ${DOT_LABEL[worst]}></span>`,
  }
}

/** People's tabs: the people, the groups they're in, and Sync, with a dot for how syncing goes. */
export const peopleTabs = (
  on: "people" | "groups" | "sync",
  scim: WorkspaceData["scim"],
): SafeHtml => {
  const tabs: ReadonlyArray<readonly ["people" | "groups" | "sync", string, SafeHtml | string]> = [
    ["people", "/admin/people", "People"],
    ["groups", "/admin/groups", "Groups"],
    ...(scimEnabled()
      ? ([["sync", "/admin/sync", html`Sync${syncState(scim).dot}`]] as const)
      : []),
  ]

  return html`<nav class="tabs" aria-label="People">
    ${tabs.map(
      ([key, href, text]) =>
        html`<a href="${href}" ${key === on ? html` aria-current="page"` : ""}>${text}</a>`,
    )}
  </nav>`
}

export const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`

export const CROSS: SafeHtml = html`<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M18 6 6 18M6 6l12 12" />
</svg>`

export const FOOT_LOGO: SafeHtml = rawHtml(
  `<footer class="alone-foot">${wordmarkSvg.trim().replace("<svg ", '<svg class="brand-logo foot" ')}</footer>`,
)

/** An app's or agent's tile: its first letter on the colour its name gives it (colors.ts), as in the gallery. */
export const nameTile = (name: string): SafeHtml =>
  html`<span class="ntile" style="background:${colorOfName(name)};color:#fff" aria-hidden="true"
    >${(/[a-z0-9]/i.exec(name)?.[0] ?? "?").toUpperCase()}</span
  >`

export const OB_TILE: SafeHtml = html`<span class="agent-mark ob-mark" aria-hidden="true"
  >${rawHtml(slotSvg.trim().replace("<svg ", '<svg aria-hidden="true" '))}</span
>`

export const deviceTile = (client: string): SafeHtml =>
  client.toLowerCase() === "openbelt cli" || client.toLowerCase() === "openbelt-cli"
    ? html`<span class="agent-mark" aria-hidden="true">${icon("terminal")}</span>`
    : agentMarkHtml(client, icon("terminal"))

export const clientHead = (
  action: string,
  client: string,
  extra?: SafeHtml | string | null,
): SafeHtml =>
  html`<div class="head-block">
    ${headingHtml("h1", action, sub(client), { cls: "client-sub" })}${extra === undefined || extra === null ? "" : html`<p class="lead">${extra}</p>`}
  </div>`

/** What asks and what it gets, side by side: the head of a consent page. An agent's link points one way, at the workspace. */
export const pairHtml = (
  asks: SafeHtml,
  gets: SafeHtml,
  link: "arrowLeftRight" | "arrowRight" = "arrowLeftRight",
): SafeHtml =>
  html`<div class="pair">
    ${asks}<span class="pair-link" aria-hidden="true">${icon(link)}</span>${gets}
  </div>`

export const isLoopback = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host)

/** A token as its row and pages name it: its label, capitalized. */
export const tokenName = (label: string) =>
  label === "" ? "No label" : label.charAt(0).toUpperCase() + label.slice(1)
