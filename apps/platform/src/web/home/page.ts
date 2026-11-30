import { AGENT_MARK_CSS, AGENTS } from "../ui/agents.ts"
import { categoryInfo, categoryLabel } from "@openbelt/model/categories"
import { renderClient } from "@openbelt/client/inline"
import homeGallerySource from "@openbelt/client/home-gallery.bundle.txt" with { type: "text" }
import { FAVICON_URL } from "../ui/favicon.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { PWA_HEAD } from "../ui/pwa.ts"
import { THEME_SCRIPT } from "../ui/theme.ts"
import { AGENT_CONNECT_CSS, agentConnectDialog } from "./agent-connect.ts"
import { card, galleryCards } from "./cards.ts"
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
import {
  ARCHIVED_TAB,
  archivedTab,
  STUDIO_ARCHIVED_CSS,
  STUDIO_ARCHIVED_SCRIPT,
} from "../studio/archived.ts"
import { studioDockSlot } from "../studio/dock.ts"
import type { Home, SidebarData } from "./types.ts"

const SCRIPT = [
  "{",
  MAIN_SCRIPT,
  renderClient(homeGallerySource, {
    __SHOT_HTML__: JSON.stringify(renderHtml(pictures("/a/APP/_shot?t=NOW"))),
    __ICON_CHECK__: JSON.stringify(renderHtml(icon("check"))),
  }),
  "}",
].join("\n")

const signedOut = (viewer: Home["viewer"]): SafeHtml =>
  viewer === null ? html`<p class="signed-out">Not signed in. Settings need a sign-in.</p>` : html``

/** The question before removing an added starter app. */
const CONFIRM_DELETE: SafeHtml = html`<dialog
  class="confirm overlay"
  id="confirm-delete"
  aria-labelledby="confirm-title"
>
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

/** New app without Studio: describe what you want, preview if desired, then copy as a prompt for your own agent. */
const newAppDialog = (): SafeHtml =>
  html`<dialog class="sheet overlay change-app" id="new-app" aria-labelledby="new-app-title">
    <div class="sheet-head">
      <h2 id="new-app-title">New app</h2>
      <button type="button" class="btn btn-ghost btn-square" data-close aria-label="Close">
        ${icon("x")}
      </button>
    </div>
    <label class="field" for="new-app-what">What should your agent build?</label>
    <textarea
      class="input"
      id="new-app-what"
      rows="4"
      placeholder="A team standup board with daily check-ins"
    ></textarea>
    <details class="prompt-disclosure" id="new-app-disclosure">
      <summary>${icon("chevronRight")}Preview prompt</summary>
      <div class="prompt-preview-box" id="new-app-preview"></div>
    </details>
    <div class="agents-line">
      <span class="marks"
        >${AGENTS.filter((a) =>
          ["claude-code", "codex", "cursor", "opencode", "pi"].includes(a.id),
        ).map(
          (a) => html`<span class="agent-mark" title="${a.name}">${rawHtml(a.mark)}</span>`,
        )}</span
      ><span>Copy it, then paste it into Claude Code, Codex, Cursor or another agent.</span>
    </div>
    <div class="sheet-acts">
      <button type="button" class="btn btn-ghost" data-open="connect">Connect an agent</button
      ><button type="button" class="btn btn-primary" id="new-app-copy" disabled>
        ${icon("copy")}<span>Copy prompt</span>
      </button>
    </div>
  </dialog>`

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

/** Whether Yours differs from All: the viewer owns some of the apps they can see, not all. */
const yoursDiffers = (counts: SidebarData["counts"]) =>
  counts.yours > 0 && counts.yours < counts.all

/** Apps' filters: every app, the viewer's (when it differs from All), the starters, and (when Studio is enabled) archived drafts. */
const chips = (
  tab: Home["tab"],
  mine: boolean,
  viewer: Home["viewer"],
  counts: SidebarData["counts"],
  studioEnabled: boolean,
): SafeHtml => {
  const showYours = viewer !== null && (mine || yoursDiffers(counts))

  return html`<nav class="tabs" aria-label="Apps">
    <a href="/" ${tab === "apps" && !mine ? html` aria-current="page"` : ""}>All</a
    >${showYours ? html`<a href="/?mine=1" ${tab === "apps" && mine ? html` aria-current="page"` : ""}>Yours</a>` : ""}${viewer === null ? "" : html`<a href="${STARTERS_TAB}" ${tab === "starters" ? html` aria-current="page"` : ""}>Starters</a>`}${studioEnabled && viewer !== null ? html`<a href="${ARCHIVED_TAB}" ${tab === "archived" ? html` aria-current="page"` : ""}>Archived</a>` : ""}
  </nav>`
}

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
  studioEnabled = false,
  archived = [],
  band,
  sidebar,
}: Home) => {
  const { cards, total, q, sort, category, categories } = gallery
  const email = viewer?.email ?? null
  const hasCategories = categories.length > 0

  const data = {
    viewer: email,
    form,
    q,
    sort,
    category,
    categoryLabels: Object.fromEntries(categories.map((c) => [c.id, categoryLabel(c.id)])),
    total,
    next: gallery.next,
    tab,
    mine,
    workspace,
    origin: workspaceOrigin,
    mcp,
    changing,
  }

  const showYoursRail = viewer !== null && (mine || yoursDiffers(sidebar.counts))

  const categoryRail = !hasCategories
    ? ""
    : html`<aside class="page-rail borderless" aria-label="Browse apps">
        <div class="rail-sec">
          <button
            type="button"
            class="rail-btn"
            data-cat-pick=""
            aria-current="${!mine && category === null ? "true" : "false"}"
          >
            ${icon("grid")}<span class="t">All apps</span
            ><span class="n">${sidebar.counts.all}</span>
          </button>
          ${
            showYoursRail
              ? html`<a
                  class="rail-btn"
                  href="/?mine=1"
                  aria-current="${mine && category === null ? "page" : "false"}"
                  >${icon("user")}<span class="t">Yours</span
                  ><span class="n">${sidebar.counts.yours}</span></a
                >`
              : ""
          }
          ${
            viewer === null
              ? ""
              : html`<a class="rail-btn" href="${STARTERS_TAB}"
                  >${icon("sparkles")}<span class="t">Starters</span
                  ><span class="n">${starters.length}</span></a
                >`
          }
          ${
            studioEnabled && viewer !== null
              ? html`<a class="rail-btn" href="${ARCHIVED_TAB}"
                  >${icon("inbox")}<span class="t">Archived</span
                  ><span class="n">${archived.length}</span></a
                >`
              : ""
          }
        </div>
        <div class="rail-sec">
          <div class="rail-head"><span>Categories</span></div>
          ${categories.map((c) => {
            const info = categoryInfo(c.id)

            return html`<button
              type="button"
              class="rail-btn"
              data-cat-pick="${c.id}"
              aria-current="${category === c.id ? "true" : "false"}"
            >
              ${icon(info.icon)}<span class="t">${info.label}</span
              ><span class="n">${c.count}</span>
            </button>`
          })}
        </div>
      </aside>`

  const showArchivedTab = studioEnabled && tab === "archived"
  const empty = tab === "apps" && total === 0 && q === "" && !mine && category === null

  const connectAgentBtn =
    viewer === null
      ? ""
      : html`<button type="button" class="btn btn-secondary btn-connect" data-open="connect">
          ${icon("bot")}<span class="long">Connect agent</span><span class="short">Connect</span>
        </button>`

  const connectAgentCompactBtn =
    viewer === null
      ? ""
      : html`<button
          type="button"
          class="btn btn-secondary btn-connect btn-connect-compact"
          data-open="connect"
        >
          ${icon("bot")}Connect
        </button>`

  const newAppBtn =
    viewer === null
      ? ""
      : studioEnabled
        ? html`<a class="btn btn-primary btn-new" href="/build">${icon("plus")}New app</a>`
        : html`<button type="button" class="btn btn-primary btn-new" data-open="new-app">
            ${icon("plus")}New app
          </button>`

  const newAppCompactBtn =
    viewer === null
      ? ""
      : studioEnabled
        ? html`<a class="btn btn-primary btn-new btn-new-compact" href="/build"
            >${icon("plus")}New</a
          >`
        : html`<button
            type="button"
            class="btn btn-primary btn-new btn-new-compact"
            data-open="new-app"
          >
            ${icon("plus")}New
          </button>`

  const headActions =
    viewer === null ? "" : html`<div class="head-acts">${connectAgentBtn}${newAppBtn}</div>`

  const mobileScopeActions =
    viewer === null
      ? ""
      : html`<div class="m-scope-acts">${connectAgentCompactBtn}${newAppCompactBtn}</div>`

  const scopeLabel = category !== null ? categoryLabel(category) : mine ? "Yours" : "All apps"

  const mobileScopeBar = !hasCategories
    ? ""
    : html`<div class="m-scope-bar">
        <div class="scope-wrap">
          <button
            type="button"
            class="m-scope-btn"
            id="scope-btn"
            aria-haspopup="menu"
            aria-expanded="false"
            aria-controls="scope-menu"
          >
            <span id="scope-label">${scopeLabel}</span>${icon("chevronDown")}
          </button>
          <div
            class="menu overlay scope-menu"
            role="menu"
            id="scope-menu"
            aria-labelledby="scope-btn"
            tabindex="-1"
            hidden
          >
            <button
              type="button"
              class="menu-item${!mine && category === null ? " is-active" : ""}"
              role="menuitemradio"
              aria-checked="${!mine && category === null ? "true" : "false"}"
              data-cat-pick=""
            >
              ${icon("grid")}<span class="sp">All apps</span
              ><span class="ct">${sidebar.counts.all}</span>
            </button>
            ${
              showYoursRail
                ? html`<a
                    class="menu-item${mine && category === null ? " is-active" : ""}"
                    role="menuitem"
                    href="/?mine=1"
                    >${icon("user")}<span class="sp">Yours</span
                    ><span class="ct">${sidebar.counts.yours}</span></a
                  >`
                : ""
            }
            ${
              viewer === null
                ? ""
                : html`<a class="menu-item" role="menuitem" href="${STARTERS_TAB}"
                    >${icon("sparkles")}<span class="sp">Starters</span
                    ><span class="ct">${starters.length}</span></a
                  >`
            }
            ${
              studioEnabled && viewer !== null
                ? html`<a class="menu-item" role="menuitem" href="${ARCHIVED_TAB}"
                    >${icon("inbox")}<span class="sp">Archived</span
                    ><span class="ct">${archived.length}</span></a
                  >`
                : ""
            }
            <div class="menu-sep" role="separator"></div>
            <div class="scope-lbl">Categories</div>
            ${categories.map((c) => {
              const info = categoryInfo(c.id)

              return html`<button
                type="button"
                class="menu-item${category === c.id ? " is-active" : ""}"
                role="menuitemradio"
                aria-checked="${category === c.id ? "true" : "false"}"
                data-cat-pick="${c.id}"
              >
                ${icon(info.icon)}<span class="sp">${info.label}</span
                ><span class="ct">${c.count}</span>
              </button>`
            })}
          </div>
        </div>
        ${mobileScopeActions}
      </div>`

  const openStarter = tab === "starters" ? starters.find((s) => s.name === starter) : undefined

  const newestCards = !mine && sidebar.counts.all > 5 ? gallery.newest.slice(0, 3) : []
  const newestNames = new Set(newestCards.map((a) => a.name))
  const recentCandidates = mine ? [] : gallery.jump.filter((j) => !newestNames.has(j.card.name))
  const recentItems = recentCandidates.length >= 4 ? recentCandidates : []
  const hasSpotlight = !mine && (newestCards.length > 0 || recentItems.length > 0)
  const showSpotlight = hasSpotlight && q === "" && category === null

  const spotlightNames = new Set([...newestNames, ...recentItems.map((j) => j.card.name)])

  const hiddenSpotlight =
    showSpotlight && spotlightNames.size > 0 && sidebar.counts.all > spotlightNames.size
      ? spotlightNames
      : undefined

  const allShownInSpotlight =
    showSpotlight &&
    spotlightNames.size > 0 &&
    cards.every((app) => spotlightNames.has(app.name)) &&
    gallery.next === null

  const sectionHeading =
    category !== null ? categoryLabel(category) : mine ? "Your apps" : "All apps"

  const spotlight = !hasSpotlight
    ? ""
    : html`<div id="spotlight" ${showSpotlight ? "" : html` hidden`}>
        ${
          newestCards.length > 0
            ? html`<section class="r12-group" id="newest" ${showSpotlight ? "" : html` hidden`}>
                <div class="sh r12-always"><h2>New</h2></div>
                <div class="grid">${newestCards.map((app) => card(app, workspaceOrigin))}</div>
              </section>`
            : ""
        }
        ${
          recentItems.length > 0
            ? html`<section class="r12-group" id="jump" ${showSpotlight ? "" : html` hidden`}>
                <div class="sh r12-always"><h2>Recently visited</h2></div>
                <div class="grid">
                  ${recentItems.map(({ card: app }) => card(app, workspaceOrigin))}
                </div>
              </section>`
            : ""
        }
      </div>`

  const body =
    tab === "starters"
      ? html`${asksNotice(asks)}
          <div class="head">
            <h1>Apps</h1>
            <span class="grow"></span>
            ${headActions}
          </div>
          <div class="apps-bar">
            ${chips(tab, mine, viewer, sidebar.counts, studioEnabled)}
            <div class="apps-tools">
              <label class="find search"
                >${icon("search")}<input
                  class="input"
                  id="sq"
                  placeholder="Search starters"
                  autocomplete="off"
                  aria-label="Search starters"
              /></label>
            </div>
          </div>
          ${
            openStarter === undefined
              ? startersTab(starters)
              : starterDetail(openStarter, starters, workspace, workspaceOrigin, email)
          }`
      : showArchivedTab
        ? html`${asksNotice(asks)}
            <div class="head">
              <h1>Apps</h1>
              <span class="grow"></span>
              ${headActions}
            </div>
            <div class="apps-bar">
              ${chips(tab, mine, viewer, sidebar.counts, studioEnabled)}
              <div class="apps-tools">
                <label class="find search"
                  >${icon("search")}<input
                    class="input"
                    id="sq"
                    placeholder="Search archived"
                    autocomplete="off"
                    aria-label="Search archived drafts"
                /></label>
              </div>
            </div>
            ${archivedTab(archived)}`
        : empty
          ? html`${asksNotice(asks)}${signedOut(viewer)}
              <div class="head">
                <h1>Apps</h1>
                ${studioEnabled ? html`<span class="grow"></span>${newAppBtn}` : ""}
              </div>
              ${
                studioEnabled && viewer !== null
                  ? html`<div class="apps-bar">
                      ${chips(tab, mine, viewer, sidebar.counts, studioEnabled)}
                    </div>`
                  : ""
              }
              ${start(workspaceOrigin)}`
          : html`${asksNotice(asks)}${signedOut(viewer)}
              <div class="head${hasCategories ? " apps-head" : ""}">
                <h1>Apps</h1>
                <span class="grow"></span>
                ${headActions}
              </div>
              ${
                hasCategories
                  ? html`${mobileScopeBar}
                      <div class="page-split apps-split full-index">
                        ${categoryRail}
                        <div class="apps-main">
                          ${spotlight}
                          <div
                            class="sh all-head${category !== null ? " sh-desk" : ""}"
                            id="section-head"
                            ${(!showSpotlight && category === null) || allShownInSpotlight ? html` hidden` : ""}
                          >
                            <h2 id="section-title">${sectionHeading}</h2>
                          </div>
                          <div class="grid" id="grid" ${allShownInSpotlight ? html` hidden` : ""}>
                            ${galleryCards(cards, workspaceOrigin, hiddenSpotlight)}
                          </div>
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
                              <button class="btn btn-secondary" id="clear-none">
                                Clear filter
                              </button>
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
                              : html`<section
                                  class="starters-rail"
                                  ${q !== "" || category !== null ? html` hidden` : ""}
                                >
                                  <div class="sh">
                                    <h2>Starter apps</h2>
                                    <a href="${STARTERS_TAB}">See all ${starters.length}</a>
                                  </div>
                                  <div class="rail">${starters.map(starterTile)}</div>
                                  ${STARTER_ERROR}
                                </section>`
                          }
                        </div>
                      </div>`
                  : html`<div class="apps-bar">
                        ${chips(tab, mine, viewer, sidebar.counts, studioEnabled)}
                      </div>
                      ${spotlight}
                      ${hasSpotlight ? html`<div class="sh all-head" id="section-head" ${!showSpotlight || allShownInSpotlight ? html` hidden` : ""}><h2 id="section-title">All apps</h2></div>` : ""}
                      <div class="grid" id="grid" ${allShownInSpotlight ? html` hidden` : ""}>
                        ${galleryCards(cards, workspaceOrigin, hiddenSpotlight)}
                      </div>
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
                          : html`<section class="starters-rail" ${q !== "" ? html` hidden` : ""}>
                              <div class="sh">
                                <h2>Starter apps</h2>
                                <a href="${STARTERS_TAB}">See all ${starters.length}</a>
                              </div>
                              <div class="rail">${starters.map(starterTile)}</div>
                              ${STARTER_ERROR}
                            </section>`
                      }`
              }`

  const dialogs = html`${CONFIRM_DELETE}${!studioEnabled && viewer !== null && !empty ? newAppDialog() : ""}${changing === null ? "" : changeDialog(changing)}${viewer === null && !empty ? "" : agentConnectDialog(workspaceOrigin, mcp)}`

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
        <title>Apps · ${workspace} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        ${rawHtml(PWA_HEAD)}
        <style data-page-style>
          ${rawHtml(MAIN_CSS)}${rawHtml(AGENT_MARK_CSS)}${rawHtml(AGENT_CONNECT_CSS)}${rawHtml(STYLE)}${rawHtml(STORE_CSS)}${showArchivedTab ? rawHtml(STUDIO_ARCHIVED_CSS) : ""}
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
            here: "apps",
            studioDock: studioEnabled && viewer !== null ? studioDockSlot(form) : undefined,
            sidebar: {
              ...sidebar,
              form,
              counts: {
                all:
                  tab === "apps" && !mine && q === "" && category === null
                    ? total
                    : sidebar.counts.all,
                yours:
                  tab === "apps" && mine && q === "" && category === null
                    ? total
                    : sidebar.counts.yours,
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
        ${
          showArchivedTab
            ? html`<script>
                ${rawHtml(STUDIO_ARCHIVED_SCRIPT)}
              </script>`
            : ""
        }
      </body>
    </html>`)
}
