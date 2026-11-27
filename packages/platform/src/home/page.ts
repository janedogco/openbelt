import { AGENT_MARK_CSS, AGENTS } from "../agents.ts"
import { renderClient } from "../client/inline.ts"
import homeGallerySource from "../client/home-gallery.browser.js" with { type: "text" }
import { FAVICON_URL } from "../favicon.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../html.ts"
import { PWA_HEAD } from "../pwa.ts"
import { THEME_SCRIPT } from "../theme.ts"
import { AGENT_CONNECT_CSS, agentConnectDialog } from "./agent-connect.ts"
import { card, galleryCards, jumpBackIn } from "./cards.ts"
import { STORE_CSS, STYLE } from "./gallery-styles.ts"
import { headingHtml, icon, pictures, sub } from "./icons.ts"
import { MAIN_CSS } from "./shell-styles.ts"
import {
  MAIN_SCRIPT,
  NAV_PREFETCH,
  switcherPreconnect,
  TAB_SWITCH,
  workspaceShell,
} from "./shell.ts"
import {
  start,
  STARTER_ERROR,
  starterDetail,
  STARTERS_TAB,
  startersTab,
  starterTile,
} from "./starters.ts"
import type { Gallery, Home, Place } from "./types.ts"

const SCRIPT = [
  "{",
  MAIN_SCRIPT,
  renderClient(homeGallerySource, {
    __SHOT_HTML__: JSON.stringify(renderHtml(pictures("/a/APP/_shot?t=NOW"))),
    __ICON_CHECK__: JSON.stringify(renderHtml(icon("check"))),
  }),
  "}",
].join("\n")

const SORTS = [
  ["people", "Most used"],
  ["updated", "Updated"],
  ["created", "Newest"],
  ["name", "Name"],
] as const

const signedOut = (viewer: Home["viewer"]): SafeHtml =>
  viewer === null ? html`<p class="signed-out">Not signed in. Settings need a sign-in.</p>` : html``

/** One menu for every app's ⋯, filled and placed by the page script; then the question before a delete. */
const APP_MENU: SafeHtml = html`<div class="menu-scrim" hidden></div>
  <div class="menu overlay app-menu" role="menu" id="app-menu" tabindex="-1" hidden>
    <div class="head"><b></b><span></span></div>
    <button type="button" class="menu-item" role="menuitem" data-act="pin">
      ${icon("pin")}<span>Pin to sidebar</span>
    </button>
    <a class="menu-item" role="menuitem" data-act="about">${icon("info")}About</a>
    <a class="menu-item" role="menuitem" data-act="open" target="_blank" rel="noopener"
      >${icon("externalLink")}Open in new tab</a
    >
    <button type="button" class="menu-item" role="menuitem" data-act="link">
      ${icon("link")}<span>Copy link</span>
    </button>
    <div class="menu-sep" role="separator"></div>
    <button type="button" class="menu-item danger" role="menuitem" data-act="delete">
      ${icon("trash")}Delete
    </button>
  </div>
  <dialog class="confirm overlay" id="confirm-delete" aria-labelledby="confirm-title">
    ${headingHtml("h2", "Delete this app?", sub("Its pages, data and files go for good."), { id: "confirm-title" })}
    <p class="error" role="alert" hidden></p>
    <div class="btns">
      <button type="button" class="btn btn-secondary" data-keep>Cancel</button
      ><button type="button" class="btn btn-delete" data-confirm>
        <span class="spin"></span>${icon("trash")}Delete
      </button>
    </div>
  </dialog>`

const asksNotice = (asks: ReadonlyArray<string>): SafeHtml =>
  asks.length === 0
    ? html``
    : html`<p class="asks">
        ${asks.length === 1 ? `${asks[0] ?? ""} asked to join.` : `${asks.length} people asked to join.`}
        <a href="/admin/people#asks">Invite</a>
      </p>`

/** Change an app: say what should change, then copy it as a prompt for the agent you use (the prompt itself stays out of the way). */
const changeDialog = (app: string): SafeHtml =>
  html`<dialog class="sheet overlay change-app" id="change-app" aria-labelledby="change-app-title">
    <div class="sheet-head">
      <h2 id="change-app-title">Change ${app}</h2>
      <button type="button" class="btn btn-ghost btn-square" data-close aria-label="Close">
        ${icon("x")}
      </button>
    </div>
    <label class="field" for="change-app-what">What should change?</label>
    <textarea
      class="input"
      id="change-app-what"
      rows="4"
      placeholder="Add who's out today, from the team calendar"
    ></textarea>
    <div class="agents-line">
      <span class="marks"
        >${AGENTS.filter((a) => ["claude-code", "codex", "cursor", "opencode"].includes(a.id)).map(
          (a) => html`<span class="agent-mark" title="${a.name}">${rawHtml(a.mark)}</span>`,
        )}</span
      ><span>Copy it, then paste it into Claude Code, Codex, Cursor or another agent.</span>
    </div>
    <div class="sheet-acts">
      <button type="button" class="btn btn-ghost" data-open="connect">Connect an agent</button
      ><button type="button" class="btn btn-primary" id="change-app-copy" disabled>
        ${icon("copy")}<span>Copy prompt</span>
      </button>
    </div>
  </dialog>`

/**
 * Today: Jump back in, then New (the four newest) and Most used. Most used is a mosaic when it has five: the first large, the
 * next four beside it; fewer sit in a row like New's.
 */
const todayView = (gallery: Gallery, origin: string): SafeHtml => {
  const popular = gallery.popular.slice(0, 5)
  const mosaic = popular.length === 5

  return html`<h1>Today</h1>
    ${jumpBackIn(gallery.jump, origin, true)}
    <section class="shelf-new">
      <div class="sh">
        <h2>New</h2>
        <a href="/?tab=apps&amp;sort=created">See all</a>
      </div>
      <div class="cards">
        ${gallery.newest.slice(0, 4).map((app) => card(app, origin, { size: "small" }))}
      </div>
    </section>
    <section class="shelf-used">
      <div class="sh">
        <h2>Most used</h2>
        <a href="/?tab=apps">See all</a>
      </div>
      <div class="${mosaic ? "mosaic" : "cards"}">
        ${popular.map((app, i) =>
          card(app, origin, { rank: i + 1, size: mosaic && i === 0 ? "big" : "small" }),
        )}
      </div>
    </section>`
}

/** Apps' filters: every app, the viewer's, the starters. */
const chips = (
  tab: Home["tab"],
  mine: boolean,
  viewer: Home["viewer"],
  total: number,
  starters: number,
): SafeHtml =>
  html`<nav class="chips" aria-label="Apps">
    <a href="/?tab=apps" ${tab === "apps" && !mine ? html` aria-current="page"` : ""}
      >All${tab === "apps" && !mine ? html`<span class="count" id="count">${total}</span>` : ""}</a
    >${viewer === null ? "" : html`<a href="/?tab=apps&amp;mine=1" ${tab === "apps" && mine ? html` aria-current="page"` : ""}>Yours${tab === "apps" && mine ? html`<span class="count" id="count">${total}</span>` : ""}</a><a href="${STARTERS_TAB}" ${tab === "starters" ? html` aria-current="page"` : ""}>Starters${tab === "starters" ? html`<span class="count">${starters}</span>` : ""}</a>`}
  </nav>`

export const homePage = ({
  workspace,
  workspaceOrigin,
  switcher,
  workspaces,
  icon: wsIcon,
  mcp,
  viewer,
  form,
  signOut,
  gallery,
  asks,
  tab,
  mine,
  admin,
  changing,
  starter,
  starters,
  band,
  sidebar,
}: Home) => {
  const { cards, total, q, sort } = gallery
  const email = viewer?.email ?? null

  const data = {
    viewer: email,
    form,
    q,
    sort,
    total,
    next: gallery.next,
    tab,
    mine,
    workspace,
    mcp,
    changing,
  }

  const search = html`<label class="find search"
    >${icon("search")}<input
      class="input"
      id="q"
      placeholder="Filter this list"
      autocomplete="off"
      aria-label="Search apps"
      value="${q}"
    /><span class="kbd">/</span
    ><button type="button" class="btn btn-ghost" id="clear" hidden>
      Clear <span class="kbd">esc</span>
    </button></label
  >`

  const sorter = html`<span class="select sort"
    ><select class="input" id="sort" aria-label="Sort">
      ${SORTS.map(([value, label]) => html`<option value="${value}" ${value === sort ? html` selected` : ""}>${label}</option>`)}</select
    >${icon("chevronDown")}</span
  >`

  const empty = tab !== "starters" && total === 0 && q === "" && !mine

  const openStarter = tab === "starters" ? starters.find((s) => s.name === starter) : undefined

  const body =
    tab === "starters"
      ? html`${asksNotice(asks)}
          <div class="head">
            <h1>Apps</h1>
            <span class="grow"></span
            ><label class="find search"
              >${icon("search")}<input
                class="input"
                id="sq"
                placeholder="Search starters"
                autocomplete="off"
                aria-label="Search starters"
            /></label>
          </div>
          ${chips(tab, mine, viewer, total, starters.length)}
          ${
            openStarter === undefined
              ? startersTab(starters)
              : starterDetail(openStarter, starters, workspace, workspaceOrigin, email)
          }`
      : empty
        ? html`${asksNotice(asks)}${signedOut(viewer)}
            <div class="head"><h1>Apps</h1></div>
            ${start(workspaceOrigin)}`
        : tab === "today"
          ? html`${asksNotice(asks)}${signedOut(viewer)}${todayView(gallery, workspaceOrigin)}`
          : html`${asksNotice(asks)}
              <div class="head">
                <h1>Apps</h1>
                <span class="grow"></span>${search}${sorter}
              </div>
              ${chips(tab, mine, viewer, total, starters.length)}
              <div class="grid" id="grid">${galleryCards(cards, workspaceOrigin)}</div>
              <button
                type="button"
                class="btn btn-secondary more"
                id="more"
                ${gallery.next === null ? html` hidden` : ""}
              >
                Show more
              </button>
              <div class="empty boxed compact none" id="none" hidden>
                <div class="none-q">
                  <b>No apps match</b>
                  <button class="btn btn-secondary" id="clear-none">Clear search</button>
                </div>
                <div class="none-mine">
                  <b>No apps of yours yet</b>
                  <p>Ask an agent to build one.</p>
                  ${viewer === null ? "" : html`<button type="button" class="btn btn-primary" data-open="connect">Connect an agent</button>`}
                </div>
              </div>
              ${
                mine || starters.length === 0
                  ? ""
                  : html`<section class="starters-rail">
                      <div class="sh">
                        <h2>Starter apps</h2>
                        <a href="${STARTERS_TAB}">See all ${starters.length}</a>
                      </div>
                      <div class="rail">${starters.map(starterTile)}</div>
                      ${STARTER_ERROR}
                    </section>`
              }`

  const dialogs = html`${APP_MENU}${changing === null ? "" : changeDialog(changing)}${viewer === null && !empty ? "" : agentConnectDialog(workspaceOrigin, mcp)}`

  const here: Place = tab === "today" ? "today" : "apps"

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        ${switcherPreconnect(switcher)} ${NAV_PREFETCH}
        <script>
          ${rawHtml(TAB_SWITCH)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>${tab === "today" ? "Today" : "Apps"} · ${workspace} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        ${rawHtml(PWA_HEAD)}
        <style data-page-style>
          ${rawHtml(MAIN_CSS)}${rawHtml(AGENT_MARK_CSS)}${rawHtml(AGENT_CONNECT_CSS)}${rawHtml(STYLE)}${rawHtml(STORE_CSS)}
        </style>
      </head>
      <body>
        ${workspaceShell(
          {
            workspace,
            switcher,
            workspaces,
            icon: wsIcon,
            viewer,
            signOut,
            band,
            admin,
            here,
            sidebar: {
              ...sidebar,
              form,
              counts: {
                all: tab === "apps" && !mine ? total : sidebar.counts.all,
                yours: tab === "apps" && mine ? total : sidebar.counts.yours,
                starters: starters.length,
              },
            },
          },
          html`<main class="page ${tab}">${body}</main>`,
        )}
        ${dialogs}
        <script type="application/json" id="data">
          ${rawHtml(JSON.stringify(data).replaceAll("<", "\\u003c"))}
        </script>
        <script>
          ${rawHtml(SCRIPT)}
        </script>
      </body>
    </html>`)
}
