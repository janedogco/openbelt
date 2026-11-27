import { renderClient } from "../client/inline.ts"
import homeAvatarSource from "../client/home-avatar.browser.js" with { type: "text" }
import homeMainSource from "../client/home-main.browser.js" with { type: "text" }
import homeTabSwitchSource from "../client/home-tab-switch.browser.js" with { type: "text" }
import homeTopSource from "../client/home-top.browser.js" with { type: "text" }
import { tintStyle } from "../colors.ts"
import { OPT_FRAME_CSS } from "../frame-css.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../html.ts"
import { appTitleOf } from "../model.ts"
import { PALETTE_ICONS, paletteJs, type PaletteApp } from "../palette.ts"
import { headingHtml, icon, sub } from "./icons.ts"
import { initials, initialsOf } from "./labels.ts"
import type { Home, Place, SidebarItem, Top, WorkspaceChoice } from "./types.ts"

const THEMES = [
  ["system", "System", "monitor"],
  ["light", "Light", "sun"],
  ["dark", "Dark", "moon"],
] as const

/** A person's round avatar: their picture when they have one, else `text` (their initials) on their colour. */
export const avatarSpan = (
  p: { readonly email: string; readonly avatar?: string | null | undefined },
  text: string,
  extra = "",
): SafeHtml =>
  html`<span class="avatar${extra}" style="${tintStyle(p.email)}" aria-hidden="true"
    >${
      p.avatar === null || p.avatar === undefined
        ? text
        : html`<img src="${p.avatar}" alt="" decoding="async" />`
    }</span
  >`

/** The viewer's avatar: their picture, else their initials. */
export const viewerAvatar = (person: NonNullable<Home["viewer"]>): SafeHtml =>
  avatarSpan(person, initials(initialsOf(person)))

/**
 * Your avatar, to change: choosing a picture sends it (AVATAR_SCRIPT makes it 256 pixels across first). With a picture, × on hover takes
 * it away; on a phone a tap opens a menu to change or remove it instead. `back` is the page to come back to.
 */
export const avatarEdit = (
  face: SafeHtml,
  hasPicture: boolean,
  formToken: string,
  back: string,
): SafeHtml =>
  html`<span class="avatar-wrap"
    ><form
      class="avatar-form"
      method="post"
      action="/settings/avatar"
      enctype="multipart/form-data"
    >
      <input type="hidden" name="form" value="${formToken}" /><input
        type="hidden"
        name="return"
        value="${back}"
      /><label class="avatar-edit" title="Change picture"
        >${face}<span class="edit">${icon("pencil")}</span
        ><span class="spin" aria-hidden="true"></span
        ><input
          type="file"
          name="avatar"
          accept="image/*"
          aria-label="Change your picture"
          data-avatar
      /></label>
    </form>
    ${
      hasPicture
        ? html`<button
              class="avatar-more"
              type="button"
              aria-haspopup="menu"
              aria-label="Change or remove your picture"
            ></button>
            <form class="avatar-clear" method="post" action="/settings/avatar/clear">
              <input type="hidden" name="form" value="${formToken}" /><input
                type="hidden"
                name="return"
                value="${back}"
              /><button
                class="reset"
                type="submit"
                title="Remove picture"
                aria-label="Remove your picture"
              >
                ${icon("x")}
              </button>
              <div class="menu overlay avatar-menu" role="menu" popover>
                <button class="menu-item" type="button" role="menuitem" data-change>
                  ${icon("pencil")}Change picture</button
                ><button class="menu-item" type="submit" role="menuitem">
                  ${icon("trash")}Remove picture
                </button>
              </div>
            </form>`
        : ""
    }</span
  >`

/** A chosen picture becomes a 256-pixel square JPEG (a phone's photo is megabytes; this is about 10 KB) and is sent at once. */
export const AVATAR_SCRIPT = homeAvatarSource

/** The workspace's icon: the picture an admin chose, else its first letter on its tint (as on Choose workspace). */
export const workspaceMark = (workspace: string, picture: string | null, size = ""): SafeHtml =>
  html`<span
    class="ws-mark${size === "" ? "" : ` ${size}`}"
    style="${tintStyle(workspace)}"
    aria-hidden="true"
    >${
      picture === null
        ? workspace.slice(0, 1).toUpperCase()
        : html`<img src="${picture}" alt="" decoding="async" />`
    }</span
  >`

/**
 * The unified workspace and account menu: who they are, their workspaces (with New workspace when base-host switching is on),
 * Settings, Install and Sign out (for an email sign-in). Signed out, it holds only the theme (since signed-out visitors have no
 * Settings page); as a page (`page = true`), that same signed-out view renders inline on /settings. install.ts and pwa.ts put
 * their items in its last group (data-menu-end).
 */
export const personMenu = (
  person: Home["viewer"],
  signOut: boolean,
  here: Place,
  page = false,
  ws?: {
    readonly workspace: string
    readonly icon: string | null
    readonly switcher: string
    readonly workspaces?: ReadonlyArray<WorkspaceChoice> | undefined
  },
): SafeHtml => {
  const face = person === null ? "" : viewerAvatar(person)

  const head =
    person === null
      ? html`<div class="head">
          <span class="guest">${icon("user")}</span>
          <div><b>Not signed in</b><span>Settings need a sign-in</span></div>
        </div>`
      : html`<div class="head">
          ${face}
          <div><b>${initialsOf(person)}</b><span>${person.email}</span></div>
        </div>`

  const settings = here === "you"

  const list =
    ws === undefined
      ? []
      : ws.workspaces !== undefined && ws.workspaces.length > 0
        ? ws.workspaces
        : [{ name: ws.workspace, href: "/", current: true }]

  const wsRows = list.map((item) => {
    const label =
      item.subtitle !== undefined && item.subtitle !== null && item.subtitle !== ""
        ? html`<span class="ws-stack"
            ><span class="ws-name">${item.name}</span
            ><span class="ws-sub">${item.subtitle}</span></span
          >`
        : html`<span class="ws-name">${item.name}</span>`

    const twoLine =
      item.subtitle !== undefined && item.subtitle !== null && item.subtitle !== ""
        ? " two-line"
        : ""

    return item.current
      ? html`<a
          class="menu-item ws-item${twoLine} is-active"
          role="menuitem"
          href="/"
          data-current="true"
          >${workspaceMark(ws?.workspace ?? item.name, ws?.icon ?? null)}${label}${icon("check", "icon ws-check")}</a
        >`
      : html`<a
          class="menu-item ws-item${twoLine}"
          role="menuitem"
          href="${item.href}"
          data-ws-switch
          >${workspaceMark(item.name, null)}${label}</a
        >`
  })

  const newWs =
    ws !== undefined && ws.switcher !== "/"
      ? html`<a
          class="menu-item ws-item ws-new"
          role="menuitem"
          href="${ws.switcher}"
          data-ws-switch
          data-switcher
          >${icon("plus")}<span class="ws-name">New workspace</span></a
        >`
      : ""

  const workspacesGroup =
    person === null || page || ws === undefined
      ? ""
      : html`<div class="menu-sep" role="separator"></div>
          <div class="menu-group ws-group">
            <div class="ws-lbl">Workspaces</div>
            ${wsRows}${newWs}
          </div>
          <div class="menu-sep" role="separator"></div>`

  const pages =
    person === null || page
      ? ""
      : html`<div class="menu-group">
          <a
            class="menu-item"
            role="menuitem"
            href="/settings"
            ${settings ? html` aria-current="page"` : ""}
            >${icon("settings")}<span>Settings</span></a
          >
        </div>`

  const themes = THEMES.map(
    ([value, label, glyph]) =>
      html`<button
        type="button"
        role="menuitemradio"
        aria-checked="false"
        aria-label="${label}"
        title="${label}"
        data-theme-choice="${value}"
      >
        ${icon(glyph)}
      </button>`,
  )

  const themeGroup = html`<div class="menu-group">
    <div class="menu-choice" role="group" aria-labelledby="you-theme">
      <span class="label">${icon("sunMoon")}<span id="you-theme">Theme</span></span
      ><span class="options">${themes}</span>
    </div>
    <span class="label" data-theme-status></span>
  </div>`

  const end = signOut
    ? html`<form method="post" action="/signout">
        <button class="menu-item" role="menuitem" type="submit">${icon("logOut")}Sign out</button>
      </form>`
    : ""

  const inner = html`${head}${workspacesGroup}${pages}${themeGroup}
    <div class="menu-group" data-menu-end>${end}</div>`

  return page
    ? html`<div class="menu you-page" role="menu" aria-label="Settings" tabindex="-1">${inner}</div>
        <span class="visually-hidden" data-theme-status aria-live="polite"></span>`
    : html`<div
          class="menu overlay"
          role="menu"
          id="you-menu"
          aria-labelledby="you-button"
          tabindex="-1"
          hidden
        >
          ${inner}
        </div>
        <span class="visually-hidden" data-theme-status aria-live="polite"></span>`
}

/** The button that opens ⌘K: the top bar's search box, a round search button on a phone. */
const PALETTE_BUTTON: SafeHtml = html`<button
  type="button"
  class="pal-open"
  data-palette
  aria-label="Search"
  aria-keyshortcuts="Meta+K Control+K"
>
  ${icon("search")}<span>Search</span
  ><span class="kbd" data-palette-key><span class="cmd">⌘</span>K</span>
</button>`

/** ⌘K's script for a page: OpenBelt's own (null) or an app's frame. */
const paletteScript = (app: PaletteApp | null) =>
  paletteJs(app, Object.fromEntries(PALETTE_ICONS.map((name) => [name, renderHtml(icon(name))])))

const sidebarRow = (
  item: SidebarItem,
  pinned: boolean,
  canPin: boolean,
  active = false,
): SafeHtml => {
  const label = appTitleOf(item.name, item.title)

  const tile = html`<span
    class="app-tile"
    style="--tile:${item.color};--size:18px"
    aria-hidden="true"
    >${item.icon === null ? label.charAt(0) : rawHtml(item.icon)}</span
  >`

  const action = canPin
    ? html`<button
        type="button"
        class="sb-row-act"
        data-sb-pin="${pinned ? "0" : "1"}"
        data-app="${item.name}"
        aria-label="${pinned ? `Unpin ${label}` : `Pin ${label}`}"
        title="${pinned ? "Unpin" : "Pin to sidebar"}"
      >
        ${icon(pinned ? "x" : "pin")}
      </button>`
    : ""

  const when =
    !pinned && item.time !== undefined
      ? html`<time class="n" data-sb-ago="${item.time}">${item.time.slice(0, 10)}</time>`
      : ""

  const current = active ? html` aria-current="page"` : ""

  return html`<div class="sb-row" data-sb-app="${item.name}">
    <a class="sb-row-main" href="/a/${encodeURIComponent(item.name)}" title="${label}" ${current}
      >${tile}<span class="t">${label}</span>${when}</a
    >${action}
  </div>`
}

/** Two-tone workspace shell wrapping any OpenBelt workspace page: collapsible left sidebar + rounded inset canvas. */
export const workspaceShell = (
  top: Top & {
    readonly workspace: string
    readonly admin: boolean
    readonly here: Place
    readonly activeApp?: string | null | undefined
    readonly mobileHeader?: boolean | undefined
    readonly paletteApp?: PaletteApp | null | undefined
    readonly shellClass?: string | undefined
    readonly canvasHeader?: SafeHtml | undefined
    readonly aside?: SafeHtml | undefined
  },
  content: SafeHtml,
): SafeHtml => {
  const at = (place: Place) => (top.here === place ? html` aria-current="page"` : "")
  const activeApp = top.activeApp ?? null

  const sb = top.sidebar ?? {
    pinned: [],
    recent: [],
    counts: { all: 0, yours: 0, starters: 0 },
  }

  const canPin = top.viewer !== null && (sb.form ?? null) !== null
  const pinnedNames = sb.pinned.map((p) => p.name)
  const needs = sb.needs ?? 0
  const requests = top.admin ? (sb.requests ?? 0) : 0

  const adminCurrent =
    top.here === "people" ||
    top.here === "requests" ||
    top.here === "activity" ||
    top.here === "billing" ||
    top.here === "settings"

  const youCurrent = top.here === "you"
  const allCount = sb.counts.all > 0 ? html`<span class="n">${sb.counts.all}</span>` : ""

  const shellCls = top.shellClass ? `ob-shell ${top.shellClass}` : "ob-shell"

  const mBar =
    top.mobileHeader === false
      ? ""
      : html`<header class="m-bar">
          <button type="button" class="sb-icbtn" data-open-drawer aria-label="Open sidebar">
            ${icon("panelLeft")}
          </button>
        </header> `

  const viewerNav =
    top.viewer === null
      ? ""
      : html` <a class="sb-btn" href="/connections" ${at("connections")}
            >${icon("plug")}<span class="t">Connections</span
            >${needs > 0 ? html`<span class="n">${needs}</span>` : ""}</a
          >
          <a class="sb-btn" href="/agents" ${at("agents")}
            >${icon("bot")}<span class="t">Agents</span></a
          >`

  const feedbackBtn =
    top.viewer !== null && (sb.form ?? null) !== null
      ? html`<button
          type="button"
          class="sb-btn"
          id="fb-open"
          data-fb-open
          aria-haspopup="dialog"
          aria-expanded="false"
          aria-controls="fb-pop"
          title="Send feedback"
        >
          ${icon("messageSquare")}<span class="t">Send feedback</span>
        </button>`
      : ""

  const adminBtn =
    top.viewer !== null && top.admin
      ? html`<a
          class="sb-btn"
          href="/admin/people"
          ${adminCurrent ? html` aria-current="page"` : ""}
          >${icon("shield")}<span class="t">Admin</span
          >${requests > 0 ? html`<span class="n-pill">${requests}</span>` : ""}</a
        >`
      : ""

  const foot =
    feedbackBtn !== "" || adminBtn !== ""
      ? html`<div class="sb-foot">
          <div class="sb-div"></div>
          ${feedbackBtn}${adminBtn}
        </div>`
      : ""

  const feedbackPop =
    feedbackBtn === ""
      ? ""
      : html`<div class="fb-scrim" id="fb-scrim" data-fb-close hidden></div>
          <section class="fb-pop" id="fb-pop" role="dialog" aria-labelledby="fb-title" hidden>
            <div class="fb-head">
              <div>
                ${headingHtml("h2", "Send feedback", sub("Goes to the OpenBelt team"), { id: "fb-title", cls: "fb-sub" })}
              </div>
              <button
                type="button"
                class="btn btn-ghost btn-square"
                data-fb-close
                aria-label="Close"
              >
                ${icon("x")}
              </button>
            </div>
            <div class="fb-pills" role="group" aria-label="Category">
              <button type="button" class="fb-pill" data-fb-kind="bug" aria-pressed="false">
                ${icon("bug")}Bug</button
              ><button type="button" class="fb-pill" data-fb-kind="idea" aria-pressed="false">
                ${icon("lightbulb")}Idea</button
              ><button type="button" class="fb-pill" data-fb-kind="confusing" aria-pressed="false">
                ${icon("helpCircle")}Confusing
              </button>
            </div>
            <textarea
              class="input fb-ta"
              id="fb-text"
              rows="4"
              maxlength="4000"
              aria-label="Feedback"
              placeholder="What's broken or missing?"
            ></textarea>
            <div class="fb-img" id="fb-img" hidden>
              <img id="fb-img-thumb" alt="" /><span id="fb-img-name"></span
              ><button type="button" class="fb-img-rm" data-fb-rm-img aria-label="Remove image">
                ${icon("x")}
              </button>
            </div>
            <p class="fb-err" id="fb-err" role="alert" hidden></p>
            <div class="fb-foot">
              <input type="file" accept="image/*" id="fb-file" hidden />
              <button
                type="button"
                class="fb-attach"
                data-fb-add-img
                title="Pick an image or paste with ⌘V"
              >
                ${icon("image")}<span>Add image</span>
              </button>
              <button type="button" class="btn btn-primary fb-send" id="fb-send" disabled>
                <span>Send</span><span class="kbd"><span class="cmd">⌘</span>↵</span>
              </button>
            </div>
          </section>`

  const topMenu = personMenu(top.viewer, top.signOut, top.here, false, {
    workspace: top.workspace,
    icon: top.icon,
    switcher: top.switcher,
    workspaces: top.workspaces,
  })

  // top.band is pre-rendered by viewAsBand (settings.ts)
  const bandHtml = top.band === undefined || top.band === "" ? "" : rawHtml(top.band)

  return html`<div
      class="${shellCls}"
      id="ob-shell"
      data-sb-form="${sb.form ?? ""}"
      data-sb-pins="${JSON.stringify(pinnedNames)}"
      data-sb-active="${activeApp ?? ""}"
    >
      <script>
        try {
          if (
            localStorage.getItem("openbelt.sidebar") === "1" &&
            matchMedia("(min-width:821px)").matches
          )
            document.getElementById("ob-shell").classList.add("collapsed")
        } catch {}
      </script>
      <div class="ob-sb-scrim" data-close-drawer></div>
      ${mBar}
      <aside class="ob-sb" id="ob-sb" aria-label="Workspace">
        <div class="sb-top">
          <button
            type="button"
            class="sb-icbtn sb-collapse-desk"
            data-collapse-sidebar
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
          >
            ${icon("panelLeft")}
          </button>
          <div class="you sb-top-you">
            <button
              type="button"
              class="tb-ws you-button"
              id="you-button"
              aria-haspopup="menu"
              aria-expanded="false"
              aria-controls="you-menu"
              aria-label="${top.workspace} menu"
              ${youCurrent ? html` aria-current="page"` : ""}
            >
              ${workspaceMark(top.workspace, top.icon)}<span id="workspace-name"
                >${top.workspace}</span
              >${icon("chevronsUpDown")}</button
            >${topMenu}
          </div>
          <button
            type="button"
            class="sb-icbtn sb-theme-mob"
            data-theme-toggle
            aria-label="Switch theme"
            title="Switch theme"
          >
            <span class="ic-light" aria-hidden="true">${icon("sun")}</span
            ><span class="ic-dark" aria-hidden="true">${icon("moon")}</span>
          </button>
        </div>
        <nav class="sb-nav" aria-label="OpenBelt">
          ${PALETTE_BUTTON}
          <a class="sb-btn" href="/" ${at("today")}>${icon("inbox")}<span class="t">Today</span></a>
          <a class="sb-btn" href="/?tab=apps" ${at("apps")}
            >${icon("grid")}<span class="t">Apps</span>${allCount}</a
          >${viewerNav}
        </nav>
        <div class="sb-sec" data-sb-pinned-sec${sb.pinned.length === 0 ? html` hidden` : ""}>
          <span>Pinned</span>
        </div>
        <div class="sb-nav sb-apps" data-sb-pinned${sb.pinned.length === 0 ? html` hidden` : ""}>
          ${sb.pinned.map((item) => sidebarRow(item, true, canPin, item.name === activeApp))}
        </div>
        <div
          class="sb-sec sb-collapse-hide"
          data-sb-recent-sec${sb.recent.length === 0 ? html` hidden` : ""}
        >
          <span>Recent</span>
        </div>
        <div
          class="sb-nav sb-apps sb-collapse-hide"
          data-sb-recent${sb.recent.length === 0 ? html` hidden` : ""}
        >
          ${sb.recent.map((item) => sidebarRow(item, false, canPin, item.name === activeApp))}
        </div>
        ${foot}
      </aside>
      ${feedbackPop}
      <script>
        try {
          var y = Number(sessionStorage.getItem("openbelt.sidebar.scroll") || 0)
          if (y > 0) document.getElementById("ob-sb").scrollTop = y
        } catch {}
      </script>
      <div class="ob-canvas-wrap">
        ${top.canvasHeader ?? ""}
        <div class="ob-canvas">${bandHtml}${content}</div>
      </div>
      ${top.aside ?? ""}
    </div>
    <script>
      ${rawHtml(paletteScript(top.paletteApp ?? null))}
    </script>`
}

const TOP_SCRIPT = renderClient(homeTopSource, {
  __ICON_PIN__: JSON.stringify(renderHtml(icon("pin"))),
  __ICON_X__: JSON.stringify(renderHtml(icon("x"))),
  __ICON_CIRCLE_CHECK__: JSON.stringify(renderHtml(icon("circleCheck", "toast-icon"))),
  __ICON_ALERT__: JSON.stringify(renderHtml(icon("alert", "toast-icon"))),
})

/**
 * Today, Apps and framed apps (/a/<app>) switch without a full page reload: tabs prefetch each other after load, app cards
 * preconnect to the app's host and prefetch /a/<app> on touchstart/pointerdown, and a tap opens the app shell and starts
 * loading the app iframe immediately in parallel while hydrating the full frame chrome in place.
 */
export const TAB_SWITCH = renderClient(homeTabSwitchSource, {
  __OPT_FRAME_CSS__: JSON.stringify(OPT_FRAME_CSS),
})

export const NAV_PREFETCH: SafeHtml = html`<script type="speculationrules">
  ${rawHtml(
    JSON.stringify({
      prefetch: [
        {
          source: "document",
          where: {
            selector_matches: [
              "/",
              "/?tab=apps",
              "/?tab=apps&mine=1",
              "/?tab=starters",
              "/connections",
              "/settings",
              "/agents",
              "/admin/people",
              "/admin/groups",
              "/admin/requests",
              "/admin/events",
              "/admin/billing",
              "/admin/connections/add",
              "/admin/workspace",
            ]
              .map((path) => `a[href="${path}"]`)
              .concat(
                "a[data-app]",
                "[data-app] > a.cover",
                "[data-app] a.btn-secondary",
                "a.sb-row-main",
              )
              .join(", "),
          },
          eagerness: "moderate",
        },
      ],
    }),
  )}
</script>`

export const switcherPreconnect = (switcher: string): SafeHtml =>
  switcher.startsWith("/")
    ? html``
    : html`<link rel="preconnect" href="${new URL(switcher).origin}" />`

/**
 * Every page script's start: the page's life, which a tab switch (TAB_SWITCH) ends before the next tab's scripts run, and \`on\`,
 * which listens on the document or the window for that life only.
 */
export const MAIN_SCRIPT = [homeMainSource, TOP_SCRIPT].join("\n")
