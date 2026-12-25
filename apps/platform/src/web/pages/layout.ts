import * as Match from "effect/Match"
import baseCss from "../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import { renderClient } from "@openbelt/client/inline"
import viewAsScriptSource from "@openbelt/client/pages-layout-view-as.browser.js" with { type: "text" }
import { AGENT_MARK_CSS } from "../ui/agents.ts"
import { AVATAR_CSS, TINT_STYLE_JS } from "../../lib/colors.ts"
import { connectionsEnabled } from "../../lib/features.ts"
import {
  AVATAR_SCRIPT,
  headingHtml,
  icon,
  MAIN_CSS,
  MAIN_SCRIPT,
  PERSONAL_PAGES,
  type Place,
  sub,
  switcherPreconnect,
  tabSwitch,
  workspacePages,
  workspaceShell,
} from "../home/index.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { type GroupIcon, newMemberEmail, type ViewingAs } from "@openbelt/model"
import { FAVICON_URL } from "../ui/favicon.ts"
import { FONTS_CSS } from "../ui/fonts.ts"
import { PWA_HEAD } from "../ui/pwa.ts"
import { THEME_SCRIPT } from "../ui/theme.ts"
import { avatar, FOOT_LOGO, groupGlyph, groupIcon, PAGE_SCRIPT, support } from "./shared.ts"
import { AGENTS_CSS, ALONE, STYLE, WSL_CSS } from "./styles.ts"
import type { Nav, NavPage, SettingsTop } from "./types.ts"

/** Where each settings page sits in the top bar's person menu and settings' list (home.ts WORKSPACE_PAGES). */
const PLACE: Record<NavPage, Place> = {
  agents: "agents",
  people: "people",
  groups: "people",
  sync: "people",
  connections: "connections",
  requests: "requests",
  events: "activity",
  workspace: "settings",
}

/**
 * View as… under You in an admin's list, filled when it opens (/admin/view-as/people). Only Everyone to pick (nobody else, no groups):
 * it views as a new member at once. No people: the groups. People: People and Groups as tabs; typing searches both.
 */
const VIEW_AS_BUTTON: SafeHtml = html`<button
  type="button"
  class="wsnav-btn vas-open"
  popovertarget="vas-pick"
>
  ${icon("eye")}<span>View as…</span>
</button>`

const VIEW_AS_MENU_BUTTON: SafeHtml = html`<button
  type="button"
  class="menu-item vas-open"
  role="menuitem"
  popovertarget="vas-pick"
>
  ${icon("eye")}<span>View as…</span>
</button>`

const VIEW_AS_POPOVER: SafeHtml = html`<div class="vas-pick" id="vas-pick" popover>
  <div class="vas-top">
    <label class="vas-find" hidden
      >${icon("search")}<input
        class="input"
        type="search"
        placeholder="Search"
        autocomplete="off"
        aria-label="Search"
    /></label>
    <div class="seg vas-tabs" role="tablist" hidden>
      <button type="button" role="tab" data-tab="people" aria-selected="true">
        People<span class="n"></span></button
      ><button type="button" role="tab" data-tab="groups" aria-selected="false">
        Groups<span class="n"></span>
      </button>
    </div>
  </div>
  <div class="vas-list" role="list"><p class="small vas-note">Loading…</p></div>
</div>`

const VIEW_AS_SCRIPT = renderClient(viewAsScriptSource, {
  __TINT_STYLE_FN__: TINT_STYLE_JS,
})

/** What View as… lists for each group: a new member of it, at their address, with the group's icon (Everyone first). */
export const viewAsGroups = (
  groups: ReadonlyArray<{ readonly name: string; readonly icon?: GroupIcon | null }>,
) => ({
  everyone: { name: "Everyone", email: newMemberEmail(null), glyph: renderHtml(icon("users")) },
  groups: groups.map((g) => ({
    name: g.name,
    email: newMemberEmail(g.name),
    glyph: renderHtml(groupGlyph(groupIcon(g))),
  })),
})

/**
 * The band across every page while an admin views the workspace as someone: Viewing as who, and the ways back to the admin's own
 * view: a person's name opens their person page, × stays on this page. A new member's group is a switch to another group.
 */
export const viewAsBand = (as: ViewingAs, formToken: string, back: string): string => {
  const stop = (inner: SafeHtml): SafeHtml =>
    html`<form class="vas" role="status" method="post" action="/admin/view-as/stop">
      <input type="hidden" name="form" value="${formToken}" />${inner}<button
        type="submit"
        class="btn btn-square btn-on-action"
        name="return"
        value="${back}"
        aria-label="Back to admin"
        title="Back to admin"
      >
        ${icon("x")}
      </button>
    </form>`

  if (as.kind === "person") {
    const name = as.name || as.email

    return renderHtml(
      stop(
        html`<span class="vas-label">Viewing as</span
          ><button
            type="submit"
            class="vas-person"
            name="return"
            value="/admin/people/${encodeURIComponent(as.email)}"
            title="Open ${name}'s page"
          >
            ${avatar(as, true)}<b class="vas-name">${name}</b>
          </button>`,
      ),
    )
  }

  if (as.groups.length === 0)
    return renderHtml(
      stop(html`<span class="vas-label">Viewing as</span><b class="vas-name">a new member</b>`),
    )

  const { everyone, groups } = viewAsGroups(as.groups)
  const all = [everyone, ...groups]
  const current = all.find((g) => g.email === as.email) ?? everyone

  const item = (g: (typeof all)[number]): SafeHtml =>
    html`<button
      type="submit"
      form="vas-to"
      name="email"
      value="${g.email}"
      role="menuitemradio"
      aria-checked="${g === current ? "true" : "false"}"
      data-name="${g.name.toLowerCase()}"
    >
      ${rawHtml(g.glyph)}<span>${g.name}</span>${g === current ? icon("check") : ""}
    </button>`

  return renderHtml(
    html`${stop(
        html`<span class="vas-label">Viewing as a new member of</span
          ><button type="button" class="vas-switch" popovertarget="vas-groups" aria-haspopup="menu">
            ${rawHtml(current.glyph)}<b class="vas-name">${current.name}</b>${icon("chevron-down")}
          </button>`,
      )}
      <form id="vas-to" method="post" action="/admin/view-as" hidden>
        <input type="hidden" name="form" value="${formToken}" /><input
          type="hidden"
          name="return"
          value="${back}"
        />
      </form>
      <div class="vas-menu" id="vas-groups" popover role="menu">
        ${all.length > 8 ? html`<label class="vas-find">${icon("search")}<input class="input" type="search" placeholder="Search groups" autocomplete="off" aria-label="Search groups" /></label>` : ""}
        <div class="vas-items">${[current, ...all.filter((g) => g !== current)].map(item)}</div>
      </div>
      <script>
        {
          const menu = document.getElementById("vas-groups")
          const find = menu.querySelector("input")
          find?.addEventListener("input", () => {
            const q = find.value.trim().toLowerCase()
            for (const b of menu.querySelectorAll("[data-name]"))
              b.hidden = q !== "" && !b.dataset.name.includes(q)
          })
          menu.addEventListener("toggle", (event) => {
            if (event.newState === "open") find?.focus()
          })
          menu.addEventListener("click", (event) =>
            event.target.closest("[data-name]")?.setAttribute("aria-busy", "true"),
          )
        }
      </script>`,
  )
}

/**
 * A settings page: the top bar, then the list on the left (above the page on a phone) and the page. The list holds You (and an admin's
 * View as…), then what the viewer may open of the workspace's pages: Connections and Agents, then for admins the admins' pages under
 * Admin. Connections counts what needs the viewer, Requests the open requests; neither shows a 0. Nobody signed in gets no list.
 */
export const frame = (page: {
  readonly title: string
  readonly css: string
  readonly top: SettingsTop
  readonly workspace: string
  readonly nav: Nav
  readonly here: Place
  readonly aside?: SafeHtml | undefined
  readonly action?: SafeHtml | undefined
  readonly body: SafeHtml
  readonly address: string
  readonly script: string
}): string => {
  const { counts } = page.top

  const personalPages = PERSONAL_PAGES.filter(
    (p) => p.place !== "connections" || connectionsEnabled(),
  )

  const pages = workspacePages(page.top.extraPages)

  const adminPages = pages.filter((p) => p.admin)

  const personalExtraPages = page.top.extraPages.filter((p) => !p.admin)

  const link = (p: (typeof pages)[number]): SafeHtml => {
    const n = Match.value(p.place).pipe(
      Match.when("connections", () => counts.needs),
      Match.when("requests", () => counts.requests),
      Match.orElse(() => 0),
    )

    return html`<a href="${p.href}" ${p.place === page.here ? html` aria-current="page"` : ""}
      >${icon(p.glyph)}<span>${p.name}</span>${n === 0 ? "" : html`<span class="count">${n}</span>`}</a
    >`
  }

  const personalLink = (p: (typeof PERSONAL_PAGES)[number]): SafeHtml => {
    const trailing =
      p.place === "connections"
        ? counts.needs === 0
          ? html``
          : html`<span class="wsnav-dot-warn" aria-hidden="true"></span>`
        : Match.value(p.place).pipe(
            Match.when("agents", () =>
              counts.agents === 0 ? html`` : html`<span class="count">${counts.agents}</span>`,
            ),
            Match.orElse(() => html``),
          )

    return html`<a href="${p.href}" ${p.place === page.here ? html` aria-current="page"` : ""}
      >${icon(p.glyph)}<span>${p.name}</span>${trailing}</a
    >`
  }

  const mobileLink = (
    p: {
      readonly place: Place
      readonly name: string
      readonly href: string
      readonly glyph: Parameters<typeof icon>[0]
    },
    trailing: SafeHtml,
  ): SafeHtml =>
    html`<a
      class="menu-item${p.place === page.here ? " is-active" : ""}"
      role="menuitem"
      href="${p.href}"
      ${p.place === page.here ? html` aria-current="page"` : ""}
      >${icon(p.glyph)}<span class="sp">${p.name}</span>${trailing}</a
    >`

  const showSettingsNav = page.aside === undefined && page.nav !== "none"

  const workspaceSection =
    page.nav === "admin"
      ? html`<span class="wsnav-group-gap" aria-hidden="true"></span>
          <span class="wsnav-label">Workspace</span>${adminPages.map(link)}<span
            class="wsnav-sep"
            aria-hidden="true"
          ></span
          >${VIEW_AS_BUTTON}`
      : html``

  const currentPage =
    personalPages.find((p) => p.place === page.here) ??
    personalExtraPages.find((p) => p.place === page.here) ??
    adminPages.find((p) => p.place === page.here)

  const currentLabel = currentPage?.name ?? "Settings"
  const currentGlyph = currentPage?.glyph ?? "settings"

  const mobilePersonalLinks = [
    ...personalPages.map((p) => {
      const trailing =
        p.place === "connections"
          ? counts.needs === 0
            ? html``
            : html`<span class="wsnav-dot-warn" aria-hidden="true"></span>`
          : Match.value(p.place).pipe(
              Match.when("agents", () =>
                counts.agents === 0 ? html`` : html`<span class="count">${counts.agents}</span>`,
              ),
              Match.orElse(() => html``),
            )

      return mobileLink(p, trailing)
    }),
    ...personalExtraPages.map((p) => mobileLink(p, html``)),
  ]

  const mobileWorkspaceSection =
    page.nav === "admin"
      ? html`<div class="menu-sep" role="separator"></div>
          <div class="wsnav-m-lbl">Workspace</div>
          ${adminPages.map((p) =>
            mobileLink(
              p,
              p.place === "requests" && counts.requests > 0
                ? html`<span class="count">${counts.requests}</span>`
                : html``,
            ),
          )}
          <div class="menu-sep" role="separator"></div>
          ${VIEW_AS_MENU_BUTTON}`
      : html``

  const mobileNav = showSettingsNav
    ? html`<div class="wsnav-m${page.action === undefined ? "" : " has-head"}" id="wsnav-m">
        <div class="wsnav-m-row">
          ${page.action === undefined ? "" : html`<h1>${currentLabel}</h1>`}
          <button
            type="button"
            class="wsnav-m-btn"
            id="wsnav-m-btn"
            aria-haspopup="menu"
            aria-expanded="false"
            aria-controls="wsnav-m-menu"
          >
            ${icon(currentGlyph, "icon sec-ic")}<span>${currentLabel}</span>${icon("chevronsUpDown", "icon chev")}
          </button>
          ${page.action === undefined ? "" : html`<div class="wsnav-m-act">${page.action}</div>`}
        </div>
        <div
          class="menu overlay wsnav-m-menu"
          id="wsnav-m-menu"
          role="menu"
          aria-labelledby="wsnav-m-btn"
          tabindex="-1"
          hidden
        >
          <div class="wsnav-m-lbl">Personal</div>
          ${mobilePersonalLinks}${mobileWorkspaceSection}
        </div>
      </div>`
    : html``

  const rail =
    page.aside !== undefined
      ? page.aside
      : !showSettingsNav
        ? null
        : html`<nav class="wsnav" aria-label="Settings">
              <span class="wsnav-label">Personal</span
              >${personalPages.map(personalLink)}${personalExtraPages.map(link)}${workspaceSection}
            </nav>
            ${page.nav === "admin" ? VIEW_AS_POPOVER : ""}`

  const sidebar =
    page.top.sidebar === undefined
      ? undefined
      : {
          ...page.top.sidebar,
          needs: page.top.counts.needs,
          requests: page.top.counts.requests,
        }

  const content = workspaceShell(
    {
      ...page.top,
      workspace: page.workspace,
      admin: page.nav === "admin",
      here: page.here,
      sidebar,
    },
    rail !== null
      ? html`<div class="wsl adm-wsl page-split">
          ${rail}
          <main>${mobileNav}${page.body}</main>
        </div>`
      : html`<div class="wsl alone"><main>${page.body}</main></div>`,
  )

  return renderHtml(
    html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <script>
            ${rawHtml(THEME_SCRIPT)}
          </script>
          ${switcherPreconnect(page.top.switcher)}
          <script>
            ${rawHtml(tabSwitch())}
          </script>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <meta name="referrer" content="same-origin" />
          <title>${page.title}</title>
          <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
          ${rawHtml(PWA_HEAD)}
          <style data-page-style>
            ${rawHtml(MAIN_CSS)}${rawHtml(AGENT_MARK_CSS)}${rawHtml(STYLE)}${rawHtml(WSL_CSS)}${rawHtml(AGENTS_CSS)}${rawHtml(page.css)}
          </style>
        </head>
        <body>
          ${content}
          <script>
            {
              ${rawHtml(page.address)}
              ${rawHtml(MAIN_SCRIPT)}
              ${rawHtml(PAGE_SCRIPT)}
              ${rawHtml(AVATAR_SCRIPT)}
              ${rawHtml(page.script)}
              ${page.nav === "admin" ? rawHtml(VIEW_AS_SCRIPT) : ""}
            }
          </script>
        </body>
      </html>`,
  )
}

/** A settings page's address: Agents is anyone's, the rest are under /admin. */
const pagePath = (here: NavPage) => (here === "agents" ? "/agents" : `/admin/${here}`)

export const shell = (
  workspace: string,
  top: SettingsTop,
  nav: Nav,
  here: NavPage | "",
  body: SafeHtml,
  path = here === "" ? null : pagePath(here),
  script = "",
  action?: SafeHtml,
): string =>
  frame({
    title: `Settings · ${workspace} · OpenBelt`,
    css: "",
    top,
    workspace,
    nav,
    here: here === "" ? null : PLACE[here],
    action,
    body,
    address:
      path === null
        ? ""
        : `if (${path.includes("?") ? "location.pathname + location.search" : "location.pathname"} !== ${JSON.stringify(path)}) history.replaceState(history.state, "", ${JSON.stringify(path)} + location.hash)`,
    script,
  })

/** One decision on a page of its own (an app asking for a connection): no sidebar, the question and its buttons. */
export const decisionPage = (title: string, body: SafeHtml, path: string, lead: SafeHtml): string =>
  renderHtml(
    html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <script>
            ${rawHtml(THEME_SCRIPT)}
          </script>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <meta name="referrer" content="same-origin" />
          <title>${title} · OpenBelt</title>
          <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
          <style>
            ${rawHtml(FONTS_CSS)}${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(STYLE)}${rawHtml(ALONE)}
              main.decide {
              max-width: 26rem;
            }
            main.decide .ask {
              text-align: center;
              gap: var(--openbelt-space-sm);
            }
            main.decide .appname {
              white-space: normal;
              overflow-wrap: anywhere;
            }
            main.decide p.for {
              margin: var(--openbelt-space-2xs) 0 0;
              color: var(--openbelt-color-muted);
              overflow-wrap: anywhere;
              text-align: center;
            }
            main.decide .pair .stack {
              display: flex;
              align-items: center;
              gap: var(--openbelt-space-xs);
            }
            main.decide .pair .stack > .mark {
              width: 48px;
              height: 48px;
              border-radius: var(--openbelt-tile-radius);
            }
            main.decide .pair .stack .more {
              font: var(--openbelt-type-label);
              color: var(--openbelt-color-muted);
            }
            main.decide .accounts {
              margin-top: var(--openbelt-space-xs);
              text-align: left;
              border: 1px solid var(--openbelt-color-border);
              border-radius: var(--openbelt-radius-md);
              background: var(--openbelt-color-surface);
            }
            main.decide .acct {
              display: flex;
              align-items: flex-start;
              gap: var(--openbelt-space-sm);
              padding: var(--openbelt-space-sm) var(--openbelt-space-md);
            }
            main.decide .acct + .acct {
              border-top: 1px solid var(--openbelt-color-border);
            }
            main.decide .acct > .mark {
              flex: none;
            }
            main.decide .acct .who {
              flex: 1;
              min-width: 0;
              display: grid;
              gap: 2px;
            }
            main.decide .acct .who b {
              font-weight: 600;
            }
            main.decide .acct summary {
              list-style: none;
              display: inline-flex;
              align-items: center;
              gap: 2px;
              width: fit-content;
              cursor: pointer;
              color: var(--openbelt-color-muted);
              font: var(--openbelt-type-body-sm);
            }
            main.decide .acct summary::-webkit-details-marker {
              display: none;
            }
            main.decide .acct summary:hover {
              color: var(--openbelt-color-primary);
            }
            main.decide .acct summary .icon {
              width: 14px;
              height: 14px;
              transition: transform var(--openbelt-duration) var(--openbelt-ease);
            }
            main.decide .acct details[open] summary .icon {
              transform: rotate(180deg);
            }
            main.decide .asked-tools {
              margin: var(--openbelt-space-2xs) 0 0;
              padding: 0;
              list-style: none;
              display: grid;
              gap: 2px;
              color: var(--openbelt-color-muted);
              font: var(--openbelt-type-body-sm);
              overflow-wrap: anywhere;
            }
            main.decide .acct .state {
              flex: none;
              align-self: center;
              display: inline-flex;
              align-items: center;
              gap: 4px;
              color: var(--openbelt-color-muted);
              font: var(--openbelt-type-label);
            }
            main.decide .acct .state .icon {
              width: 14px;
              height: 14px;
            }
            main.decide .acct > form,
            main.decide .acct > .btn {
              flex: none;
              align-self: center;
            }
            main.decide .ask .when {
              font: var(--openbelt-type-body-sm);
              color: var(--openbelt-color-muted);
            }
            main.decide .ask .actions {
              display: grid;
              grid-template-columns: 1fr 1fr;
              gap: var(--openbelt-space-sm);
              margin-top: var(--openbelt-space-xs);
            }
            main.decide .ask .actions .btn {
              width: 100%;
              justify-content: center;
              height: 40px;
            }
            main.decide h1 {
              font: var(--openbelt-type-h4);
              letter-spacing: var(--openbelt-tracking-h4);
              justify-content: center;
              text-align: center;
              text-wrap: balance;
            }
          </style>
        </head>
        <body>
          <main class="alone decide">${lead}${body}${FOOT_LOGO}</main>
          <script>
            if (location.pathname + location.search !== ${rawHtml(JSON.stringify(path))})
              history.replaceState(null, "", ${rawHtml(JSON.stringify(path))})
          </script>
        </body>
      </html>`,
  )

export const deniedPage = (
  workspace: string,
  top: SettingsTop,
  title: string,
  message: string,
  trace: string,
) => {
  const stale = title === "Nothing changed"

  return shell(
    workspace,
    top,
    top.viewer === null ? "none" : "member",
    "",
    html`<div class="denied">
      <span class="denied-icon">${icon(stale ? "refreshCw" : "lock")}</span>
      ${headingHtml("h1", title, sub(message), { cls: "lead" })}
      <a class="btn btn-primary" href="/" data-back ${stale ? html`data-reload` : ""}
        >${icon(stale ? "refreshCw" : "arrowLeft")}${stale ? "Reload" : "Go back"}</a
      >
      ${support(trace)}
    </div>`,
    null,
    // Stale form: reload the page afresh (a new GET gets a new form token). Denied: go back to the prior same-origin page, else home.
    `{ const back = document.querySelector("[data-back]"); const reload = back?.hasAttribute("data-reload"); try { const from = new URL(document.referrer); if (from.origin === location.origin && (reload || from.pathname !== location.pathname)) back.href = from.pathname + from.search; else if (reload) back.href = location.pathname + location.search } catch { if (reload && back) back.href = location.pathname + location.search } }`,
  )
}
