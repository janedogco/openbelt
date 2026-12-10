import { renderClient } from "@openbelt/client/inline"
import homeAvatarSource from "@openbelt/client/home-avatar.browser.js" with { type: "text" }
import homeMainSource from "@openbelt/client/home-main.browser.js" with { type: "text" }
import homeTabSwitchSource from "@openbelt/client/home-tab-switch.browser.js" with { type: "text" }
import homeTopSource from "@openbelt/client/home-top.browser.js" with { type: "text" }
import { tintStyle } from "../../lib/colors.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { OPT_FRAME_CSS } from "../ui/frame-css.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { PALETTE_ICONS, paletteJs, type PaletteApp } from "../ui/palette.ts"
import { icon, LOGO_WORDMARK } from "./icons.ts"
import { initials, initialsOf, PERSONAL_PAGES, workspacePages } from "./labels.ts"
import type { Home, Place, Top, WorkspaceChoice } from "./types.ts"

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

const WS_VISIBLE_CAP = 3

/** The workspace switcher group inside the account menu: up to 3 workspaces inline (current first) with click-to-expand, plus New workspace. */
const workspaceGroup = (ws: {
  readonly workspace: string
  readonly icon: string | null
  readonly switcher: string
  readonly workspaces?: ReadonlyArray<WorkspaceChoice> | undefined
}): SafeHtml => {
  const raw =
    ws.workspaces !== undefined && ws.workspaces.length > 0
      ? ws.workspaces
      : [{ name: ws.workspace, href: "/", current: true }]

  const list =
    raw.length > WS_VISIBLE_CAP
      ? [...raw.filter((w) => w.current), ...raw.filter((w) => !w.current)]
      : raw

  const wsRows = list.map((item, idx) => {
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

    const extra = idx >= WS_VISIBLE_CAP ? html` data-ws-extra hidden` : ""

    return item.current
      ? html`<a
          class="menu-item ws-item${twoLine} is-active"
          role="menuitem"
          href="/"
          data-current="true"
          ${extra}
          >${workspaceMark(ws.workspace, ws.icon)}${label}${icon("check", "icon ws-check")}</a
        >`
      : html`<a
          class="menu-item ws-item${twoLine}"
          role="menuitem"
          href="${item.href}"
          data-ws-switch
          ${extra}
          >${workspaceMark(item.name, null)}${label}</a
        >`
  })

  const hiddenCount = Math.max(0, list.length - WS_VISIBLE_CAP)

  const moreWs =
    hiddenCount > 0
      ? html`<button
          type="button"
          class="menu-item ws-item ws-more"
          role="menuitem"
          data-ws-toggle
          data-ws-more="Show ${hiddenCount} more"
          aria-expanded="false"
        >
          ${icon("chevronDown")}<span class="ws-name" data-ws-toggle-label
            >Show ${hiddenCount} more</span
          >
        </button>`
      : ""

  const newWs =
    ws.switcher !== "/"
      ? html`<a
          class="menu-item ws-item ws-new"
          role="menuitem"
          href="${ws.switcher}"
          data-ws-switch
          data-switcher
          >${icon("plus")}<span class="ws-name">New workspace</span></a
        >`
      : ""

  return html`<div class="menu-sep" role="separator"></div>
    <div class="menu-group ws-group">
      <div class="ws-lbl">Workspaces</div>
      <div class="ws-list">${wsRows}</div>
      ${moreWs}${newWs}
    </div>`
}

/**
 * The account menu on the right of the top bar: who they are, Workspaces, Settings, Theme, Send feedback,
 * Install / Refresh (injected into data-menu-end by install.ts and pwa.ts), and Sign out. As a page (`page = true`),
 * the signed-out view renders inline on /settings with the Theme switcher.
 */
export const personMenu = (
  person: Home["viewer"],
  signOut: boolean,
  page = false,
  opts?: {
    readonly canFeedback?: boolean
    readonly onSettings?: boolean
    readonly workspaces?:
      | {
          readonly workspace: string
          readonly icon: string | null
          readonly switcher: string
          readonly workspaces?: ReadonlyArray<WorkspaceChoice> | undefined
        }
      | undefined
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

  const settingsItem =
    !page && person !== null
      ? html`<a
          class="menu-item"
          role="menuitem"
          href="/settings"
          ${opts?.onSettings ? html` aria-current="page"` : ""}
          >${icon("settings")}<span>Settings</span></a
        >`
      : ""

  const accountMenuSlots =
    !page && opts?.canFeedback ? platformPlugins.internalUiSlots("account-menu-item") : []

  const feedbackItem =
    accountMenuSlots.length > 0 ? rawHtml(accountMenuSlots.map((slot) => slot.html).join("")) : ""

  const themeGroup = html`<div class="menu-sep" role="separator"></div>
    <div class="menu-group">
      ${settingsItem}
      <div class="menu-choice" role="group" aria-labelledby="you-theme">
        <span class="label">${icon("sunMoon")}<span id="you-theme">Theme</span></span
        ><span class="options">${themes}</span>
      </div>
      ${page ? html`<span class="label" data-theme-status></span>` : ""} ${feedbackItem}
    </div>`

  const end = signOut
    ? html`<form method="post" action="/signout">
        <button class="menu-item danger" role="menuitem" type="submit">
          ${icon("logOut")}Sign out
        </button>
      </form>`
    : ""

  const wsGroup =
    !page && person !== null && opts?.workspaces !== undefined
      ? workspaceGroup(opts.workspaces)
      : ""

  const inner = html`${head}${wsGroup}${themeGroup}
    <div class="menu-sep" role="separator"></div>
    <div class="menu-group" data-menu-end>${end}</div>`

  return page
    ? html`<div class="menu you-page" role="menu" aria-label="Settings" tabindex="-1">${inner}</div>
        <span class="visually-hidden" data-theme-status aria-live="polite"></span>`
    : html`<div
          class="menu overlay align-right"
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

/** The button that opens ⌘K: a compact squircle icon button beside the account avatar. */
const PALETTE_BUTTON: SafeHtml = html`<button
  type="button"
  class="btn btn-ghost btn-square pal-open"
  data-palette
  aria-label="Search"
  title="Search (⌘K)"
  aria-keyshortcuts="Meta+K Control+K"
>
  ${icon("search")}
</button>`

/** ⌘K's script for a page: OpenBelt's own (null) or an app's frame. */
const paletteScript = (app: PaletteApp | null) =>
  paletteJs(app, Object.fromEntries(PALETTE_ICONS.map((name) => [name, renderHtml(icon(name))])))

/** Two-tone workspace shell wrapping any OpenBelt workspace page: tinted top bar + rounded inset canvas. */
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
    readonly studio?: boolean | undefined
  },
  content: SafeHtml,
): SafeHtml => {
  const sb = top.sidebar
  const needs = sb?.needs ?? 0
  const requests = top.admin ? (sb?.requests ?? 0) : 0
  const form = sb?.form ?? null
  const canFeedback = top.viewer !== null && form !== null
  const popoverSlots = canFeedback ? platformPlugins.internalUiSlots("shell-popover") : []
  const isAppFrame = top.shellClass?.includes("ob-app-shell") === true

  const settingsCurrent =
    top.here === "you" ||
    top.here === "connections" ||
    top.here === "agents" ||
    top.here === "devices" ||
    top.here === "appearance" ||
    top.here === "people" ||
    top.here === "requests" ||
    top.here === "activity" ||
    (top.here !== null && top.here.startsWith("slot:")) ||
    top.here === "settings"

  const shellCls = top.shellClass ? `ob-shell ${top.shellClass}` : "ob-shell"

  const settingsButton =
    top.viewer === null
      ? ""
      : html`<a
          href="/settings"
          class="btn btn-ghost btn-square ob-bar-gear${settingsCurrent ? " is-on" : ""}"
          id="settings-button"
          aria-label="Settings"
          title="Settings"
          ${settingsCurrent ? html` aria-current="page"` : ""}
          >${icon("settings")}${requests > 0 || needs > 0 ? html`<span class="gear-badge" aria-hidden="true"></span>` : ""}</a
        >`

  const feedbackPop =
    popoverSlots.length > 0 ? rawHtml(popoverSlots.map((slot) => slot.html).join("")) : ""

  const acctMenu = personMenu(top.viewer, top.signOut, false, {
    canFeedback,
    onSettings: settingsCurrent,
    workspaces:
      top.viewer === null
        ? undefined
        : {
            workspace: top.workspace,
            icon: top.icon,
            switcher: top.switcher,
            workspaces: top.workspaces,
          },
  })

  // top.band is pre-rendered by viewAsBand (settings.ts)
  const bandHtml = top.band === undefined || top.band === "" ? "" : rawHtml(top.band)

  const brandLink = html`<a class="tb-brand" href="/" aria-label="OpenBelt">${LOGO_WORDMARK}</a>`

  const avatarFace =
    top.viewer === null
      ? html`<span class="avatar-guest" aria-hidden="true">${icon("user")}</span>`
      : viewerAvatar(top.viewer)

  const topBar = isAppFrame
    ? ""
    : html`<header class="ob-bar" id="ob-bar">
        <div class="ob-bar-in">
          <div class="ob-bar-left">${brandLink}</div>
          <div class="ob-bar-right">
            ${PALETTE_BUTTON}${settingsButton}
            <div class="you acct-wrap">
              <button
                type="button"
                class="avatar-btn you-button"
                id="you-button"
                aria-haspopup="menu"
                aria-expanded="false"
                aria-controls="you-menu"
                aria-label="Account menu"
              >
                ${avatarFace}</button
              >${acctMenu}
            </div>
          </div>
        </div>
      </header>`

  const studioPane = top.studio
    ? html`<aside class="ob-sb" id="ob-sb" aria-label="Studio">
        <div class="agc" id="studio-root"></div>
      </aside>`
    : ""

  return html`<div class="${shellCls}" id="ob-shell" data-sb-form="${form ?? ""}">
      ${topBar}${studioPane}${feedbackPop}
      <div class="ob-canvas-wrap">
        ${top.canvasHeader ?? ""}
        <div class="ob-canvas">${bandHtml}${content}</div>
      </div>
      ${top.aside ?? ""} ${top.studioDock ?? ""}
    </div>
    <script>
      ${rawHtml(paletteScript(top.paletteApp ?? null))}
    </script>`
}

const TOP_SCRIPT = renderClient(homeTopSource, {
  __ICON_X__: JSON.stringify(renderHtml(icon("x"))),
  __ICON_CIRCLE_CHECK__: JSON.stringify(renderHtml(icon("circleCheck", "toast-icon"))),
  __ICON_ALERT__: JSON.stringify(renderHtml(icon("alert", "toast-icon"))),
})

const SETTINGS_SUB_EXACT = [
  "/admin/groups",
  "/admin/sync",
  "/admin/connections/add",
  "/admin/connections/import",
  "/admin/connections/address",
] as const

const tabSwitchSettings = () => [
  ...new Set([
    ...PERSONAL_PAGES.map((p) => p.href),
    ...workspacePages().map((p) => p.href),
    ...platformPlugins.settingsSlots().map((slot) => slot.nav.href),
    ...platformPlugins
      .settingsPages()
      .map((page) => (page.adminOnly === false ? `/settings/${page.slug}` : `/admin/${page.slug}`)),
    ...SETTINGS_SUB_EXACT,
  ]),
]

let cachedTabSwitch: string | undefined

let cachedTabSwitchRevision = -1

/**
 * Apps tabs, Settings pages, App info, and framed apps (/a/<app>) switch without a full page reload: visible in-page tabs
 * and sidebar links warm in the background and on hover/focus/press, and app cards preconnect on hover and open the optimistic
 * app shell immediately while hydrating full frame chrome in place.
 */
export const tabSwitch = (): string => {
  const rev = platformPlugins.revision()

  if (cachedTabSwitch === undefined || cachedTabSwitchRevision !== rev) {
    cachedTabSwitchRevision = rev
    cachedTabSwitch = renderClient(homeTabSwitchSource, {
      __OPT_FRAME_CSS__: JSON.stringify(OPT_FRAME_CSS),
      __SETTINGS_EXACT__: JSON.stringify(tabSwitchSettings()),
    })
  }

  return cachedTabSwitch
}

let cachedNavPrefetch: SafeHtml | undefined

/** Speculation Rules for pages without tabSwitch() (Studio /build). */
export const navPrefetch = (): SafeHtml => {
  cachedNavPrefetch ??= html`<script type="speculationrules">
    ${rawHtml(
      JSON.stringify({
        prefetch: [
          {
            source: "document",
            where: {
              selector_matches: ["/", "/?mine=1", "/?tab=starters", ...tabSwitchSettings()]
                .map((path) => `a[href="${path}"]`)
                .concat("a[data-app]", "[data-app] > a.cover", "[data-app] a.btn-secondary")
                .join(", "),
            },
            eagerness: "moderate",
          },
        ],
      }),
    )}
  </script>`

  return cachedNavPrefetch
}

export const switcherPreconnect = (switcher: string): SafeHtml =>
  switcher.startsWith("/")
    ? html``
    : html`<link rel="preconnect" href="${new URL(switcher).origin}" />`

/**
 * Every page script's start: the page's life, which a tab switch (TAB_SWITCH) ends before the next tab's scripts run, and \`on\`,
 * which listens on the document or the window for that life only.
 */
export const MAIN_SCRIPT = [homeMainSource, TOP_SCRIPT].join("\n")
