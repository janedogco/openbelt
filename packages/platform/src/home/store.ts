import homeStoreCopySource from "../client/home-store-copy.browser.js" with { type: "text" }
import { tintStyle } from "../colors.ts"
import { FAVICON_URL } from "../favicon.ts"
import { html, joinHtml, rawHtml, renderHtml } from "../html.ts"
import { appPath, appTitleOf } from "../model.ts"
import { PWA_HEAD } from "../pwa.ts"
import { THEME_SCRIPT } from "../theme.ts"
import { appTile } from "./cards.ts"
import { STORE_CSS, STYLE } from "./gallery-styles.ts"
import { icon, pictures } from "./icons.ts"
import { connectionLabel, initials } from "./labels.ts"
import { MAIN_CSS } from "./shell-styles.ts"
import {
  MAIN_SCRIPT,
  NAV_PREFETCH,
  switcherPreconnect,
  TAB_SWITCH,
  workspaceShell,
} from "./shell.ts"
import type { Store } from "./types.ts"

/** A schedule in words when it's a plain daily or hourly one ("every day, 8:55"), else its cron. */
const cronSaid = (cron: string) => {
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(cron.trim())

  if (daily !== null) return `every day, ${daily[2]}:${(daily[1] ?? "").padStart(2, "0")}`

  const hourly = /^(\d{1,2}) \* \* \* \*$/.exec(cron.trim())

  return hourly === null ? cron : `every hour, at :${(hourly[1] ?? "").padStart(2, "0")}`
}

const counted = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  })

const short = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

const year = (iso: string) => String(new Date(iso).getUTCFullYear())

const OPEN_TO = {
  private: ["Only owner", "lock"],
  workspace: ["Workspace", "users"],
  public: ["Anyone", "globe"],
} as const

const STORE_PAGE_CSS = `
.crumbs { display: flex; align-items: center; gap: 6px; margin: var(--openbelt-space-lg) 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.crumbs a { color: inherit; text-decoration: none; }
.crumbs a:hover { color: var(--openbelt-color-primary); }
.crumbs .icon { width: 14px; height: 14px; }
.store-head { display: flex; align-items: center; gap: var(--openbelt-space-lg); margin-bottom: var(--openbelt-space-xl); }
.store-head .app-tile { border-radius: 26px; font-size: 48px; }
.store-head .words { flex: 1; min-width: 0; }
.store-head h1 { font: var(--openbelt-type-h1); letter-spacing: var(--openbelt-tracking-h1); overflow-wrap: anywhere; }
.store-head p { margin-top: 4px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-lg); }
.store-head .by { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-sm); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.store-acts { flex: none; display: flex; gap: var(--openbelt-space-xs); }
.store-head .store-acts .btn { height: 44px; padding: 0 var(--openbelt-space-lg); font-size: 15px; }
.store-head .btn-primary { padding: 0 var(--openbelt-space-xl); }
.store-stats { margin-bottom: var(--openbelt-space-xl); }
.store-stats .icon { width: 22px; height: 22px; margin: 2px 0; }
.store-body { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: var(--openbelt-space-xl); align-items: start; }
.store-body.alone { grid-template-columns: minmax(0, 1fr); max-width: 560px; }
.store-shot.picture { aspect-ratio: auto; overflow: visible; margin: 0; padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); background: var(--openbelt-color-surface); box-shadow: none; }
.store-shot.picture img { position: static; left: auto; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; object-position: top; border-radius: var(--openbelt-radius-md); box-shadow: 0 1px 2px rgb(0 0 0 / 0.08), 0 8px 24px rgb(0 0 0 / 0.08); }
.info { padding: var(--openbelt-space-lg); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); }
.info h2 { margin-bottom: var(--openbelt-space-sm); font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.info dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--openbelt-space-sm) var(--openbelt-space-lg); margin: 0; font: var(--openbelt-type-body-md); }
.info dt { color: var(--openbelt-color-muted); }
.info dd { margin: 0; overflow-wrap: anywhere; }
.info dd.uses a { color: inherit; text-underline-offset: 3px; text-decoration-color: var(--openbelt-color-border-strong); }
.info dd.addr { display: flex; align-items: center; gap: var(--openbelt-space-2xs); margin: -6px 0; }
.info dd.addr span { min-width: 0; overflow-wrap: anywhere; }
.info dd.addr .btn { flex: none; }
.info dd.addr .btn[data-done] { color: var(--openbelt-color-success); }
@media (max-width: 820px) {
  .crumbs { margin: var(--openbelt-space-md) 0; }
  .store-head { flex-wrap: wrap; gap: var(--openbelt-space-md); margin-bottom: var(--openbelt-space-lg); }
  .store-head .app-tile { --size: 88px !important; border-radius: 20px; font-size: 36px; }
  .store-head .words { flex: 1 1 calc(100% - 88px - var(--openbelt-space-md)); }
  .store-head h1 { font: var(--openbelt-type-h2); letter-spacing: var(--openbelt-tracking-h2); }
  .store-head p { font: var(--openbelt-type-body-md); }
  .store-acts { flex: 1 1 100%; }
  .store-acts .btn { flex: 1; }
  .store-stats { margin-bottom: var(--openbelt-space-lg); }
  .store-stats > div:nth-child(n + 4) { display: none; }
  .store-body { grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-md); }
  .store-shot { padding: var(--openbelt-space-sm); }
}`

/** An app's page in the store (/_apps/<name>): what it is, who made it, how many people use it, its picture, Open. */
export const storePage = ({
  workspace,
  workspaceOrigin,
  top,
  admin,
  app,
  ownerName,
  live,
  view,
  facts,
}: Store) => {
  const label = appTitleOf(app.name, app.title)
  const by = ownerName ?? app.owner.split("@")[0] ?? app.owner
  const [openTo, openGlyph] = OPEN_TO[view]
  const open = `${workspaceOrigin}/a/${app.name}`

  const body = html`<nav class="crumbs" aria-label="Breadcrumb">
      <a href="/?tab=apps">Apps</a>${icon("chevronRight")}<span aria-current="page">${label}</span>
    </nav>
    <header class="store-head">
      ${appTile(app, 112)}
      <div class="words">
        <h1>${label}</h1>
        ${app.description === "" ? "" : html`<p>${app.description}</p>`}
        <div class="by">
          <span class="avatar avatar-sm" style="${tintStyle(app.owner)}" aria-hidden="true"
            >${initials(by)}</span
          ><span title="${app.owner}">By ${by}</span>
        </div>
      </div>
      <div class="store-acts">
        ${app.manage ? html`<a class="btn btn-secondary" href="/?change=${encodeURIComponent(app.name)}">${icon("pencil")}Change</a>` : ""}<a
          class="btn btn-primary"
          href="${open}"
          >Open</a
        >
      </div>
    </header>
    <div class="stats store-stats">
      <div>
        <span class="k">People</span><span class="v">${app.people}</span
        ><span class="d">last 90 days</span>
      </div>
      <div>
        <span class="k">Updated</span><span class="v">${live === null ? "–" : short(live.at)}</span
        ><span class="d">${live === null ? "not live" : year(live.at)}</span>
      </div>
      <div><span class="k">Open to</span>${icon(openGlyph)}<span class="d">${openTo}</span></div>
      <div>
        <span class="k">Made</span><span class="v">${short(app.created)}</span
        ><span class="d">${year(app.created)}</span>
      </div>
    </div>
    <div class="store-body${app.shot === null ? " alone" : ""}">
      ${app.shot === null ? "" : html`<figure class="store-shot picture">${pictures(`${appPath(app.name)}_shot?v=${encodeURIComponent(app.shot)}`)}</figure>`}
      <aside class="info">
        <h2>Information</h2>
        <dl>
          <dt>Owner</dt>
          <dd title="${app.owner}">${by}</dd>
          <dt>Made</dt>
          <dd>${day(app.created)}</dd>
          ${
            live === null
              ? ""
              : html`<dt>Updated</dt>
                  <dd>${day(live.at)}</dd>`
          }
          <dt>Open to</dt>
          <dd>${openTo}</dd>
          ${
            facts.uses.length === 0
              ? ""
              : html`<dt>Uses</dt>
                  <dd class="uses">
                    ${joinHtml(
                      facts.uses.map(
                        (c) =>
                          html`<a href="/connections/${encodeURIComponent(c)}"
                            >${connectionLabel(c)}</a
                          >`,
                      ),
                      ", ",
                    )}
                  </dd>`
          }
          ${
            facts.collections === 0
              ? ""
              : html`<dt>Data</dt>
                  <dd>
                    ${counted(facts.docs, "document")} in
                    ${counted(facts.collections, "collection")}
                  </dd>`
          }
          ${
            facts.runs.length === 0
              ? ""
              : html`<dt>Runs</dt>
                  <dd>
                    ${joinHtml(
                      facts.runs.map((r) => html`${r.fn} · ${cronSaid(r.cron)}`),
                      html`<br />`,
                    )}
                  </dd>`
          }
          <dt>Address</dt>
          <dd class="addr">
            <span>${open.replace(/^https?:\/\//, "")}</span
            ><button
              type="button"
              class="btn btn-ghost btn-square"
              data-copy="${open}"
              aria-label="Copy link"
              title="Copy link"
            >
              ${icon("copy")}
            </button>
          </dd>
        </dl>
      </aside>
    </div>`

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        ${switcherPreconnect(top.switcher)} ${NAV_PREFETCH}
        <script>
          ${rawHtml(TAB_SWITCH)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>${label} · ${workspace} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        ${rawHtml(PWA_HEAD)}
        <style data-page-style>
          ${rawHtml(MAIN_CSS)}${rawHtml(STYLE)}${rawHtml(STORE_CSS)}${rawHtml(STORE_PAGE_CSS)}
        </style>
      </head>
      <body>
        ${workspaceShell({ ...top, workspace, admin, here: "apps" }, html`<main class="page store">${body}</main>`)}
        <script>
          {
            ${rawHtml(MAIN_SCRIPT)}
            ${rawHtml(homeStoreCopySource)}
          }
        </script>
      </body>
    </html>`)
}
