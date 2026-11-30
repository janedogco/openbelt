import { APP_CATEGORIES, AUTO_TAGS, categoryLabel, tagLabel } from "@openbelt/model/categories"
import homeStoreCopySource from "@openbelt/client/home-store-copy.browser.js" with { type: "text" }
import { tintStyle } from "../../lib/colors.ts"
import { FAVICON_URL } from "../ui/favicon.ts"
import { html, joinHtml, rawHtml, renderHtml } from "../ui/html.ts"
import { appPath, appTitleOf } from "@openbelt/model"
import { PWA_HEAD } from "../ui/pwa.ts"
import { THEME_SCRIPT } from "../ui/theme.ts"
import { appTile } from "./cards.ts"
import { STORE_CSS, STYLE } from "./gallery-styles.ts"
import { headingHtml, icon, pictures, sub } from "./icons.ts"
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
.info-edit-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.info-select { height: 28px; padding: 0 26px 0 8px; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); font: 500 13px/1 var(--openbelt-font-body); cursor: pointer; }
.auto-hint { display: inline-flex; align-items: center; gap: 4px; color: var(--openbelt-color-muted); font: 400 11.5px/1.3 var(--openbelt-font-body); }
.auto-hint .icon { width: 12px; height: 12px; }
.quiet-tags-wrap { display: flex; flex-direction: column; gap: 6px; }
.quiet-tags { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); line-height: 1.5; }
.quiet-edit-link { align-self: flex-start; border: 0; background: none; padding: 0; color: var(--openbelt-color-muted); font: 500 12px/1 var(--openbelt-font-body); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.quiet-edit-link:hover { color: var(--openbelt-color-primary); }
.tag-editor { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 2px; }
.tag-editor[hidden] { display: none; }
.tag-toggle { display: inline-flex; align-items: center; height: 24px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--openbelt-color-border); background: transparent; color: var(--openbelt-color-muted); font: 500 11.5px/1 var(--openbelt-font-body); cursor: pointer; }
.tag-toggle[aria-pressed="true"] { background: var(--openbelt-color-primary); color: var(--openbelt-color-on-primary); border-color: var(--openbelt-color-primary); }
.tag-toggle:hover { border-color: var(--openbelt-color-border-strong); }
.tag-custom-row { display: flex; gap: 6px; width: 100%; margin-top: 4px; }
.tag-custom-row .input { flex: 1; min-width: 0; height: 28px; font-size: 12px; }
.tag-custom-row .btn { height: 28px; padding: 0 10px; font-size: 12px; }
.info-danger { margin-top: var(--openbelt-space-lg); padding-top: var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); }
.store-delete { margin-left: calc(-1 * var(--openbelt-space-sm)); color: var(--openbelt-color-error); }
.store-delete:hover { background: color-mix(in srgb, var(--openbelt-color-error) 10%, transparent); color: var(--openbelt-color-error); }
.run-failed { color: var(--openbelt-color-error); font-weight: 500; }
.run-error { display: block; color: var(--openbelt-color-error); font: var(--openbelt-type-body-sm); }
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
  form,
  classifierEnabled,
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
  const canEdit = app.manage && form !== null

  const sourceHint = {
    manual: "Pinned",
    config: "openbelt.json",
    auto: "Auto",
  } as const

  const catHint = app.categorySource === null ? "" : sourceHint[app.categorySource]

  const knownTagIds = new Set<string>(AUTO_TAGS.map((t) => t.id))
  const extraTags = app.tags.filter((t) => !knownTagIds.has(t))
  const quietTagsText = app.tags.length > 0 ? app.tags.map(tagLabel).join(", ") : "None"

  const body = html`<nav class="crumbs" aria-label="Breadcrumb">
      <a href="/">Apps</a>${icon("chevronRight")}<span
        id="store-crumb-cat"
        ${app.category === null ? html` hidden` : ""}
        ><a
          href="${app.category === null ? "/" : `/?category=${encodeURIComponent(app.category)}`}"
          id="store-crumb-cat-link"
          >${app.category === null ? "" : categoryLabel(app.category)}</a
        >${icon("chevronRight")}</span
      ><span aria-current="page">${label}</span>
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
          ${
            canEdit
              ? html`<dt>Category</dt>
                  <dd>
                    <div class="info-edit-row">
                      <select
                        class="info-select"
                        id="store-category"
                        aria-label="Category"
                        data-app="${app.name}"
                        data-form="${form}"
                      >
                        <option value="auto" ${app.category === null ? html` selected` : ""}>
                          ${classifierEnabled ? "Auto" : "None"}
                        </option>
                        ${APP_CATEGORIES.map(
                          (c) =>
                            html`<option
                              value="${c.id}"
                              ${app.category === c.id ? html` selected` : ""}
                            >
                              ${c.label}
                            </option>`,
                        )}
                      </select>
                      <span
                        class="auto-hint"
                        id="store-cat-hint"
                        ${catHint === "" ? html` hidden` : ""}
                        >${app.categorySource === "auto" ? icon("sparkles") : ""}<span
                          id="store-cat-hint-text"
                          >${catHint}</span
                        ></span
                      >
                    </div>
                  </dd>
                  <dt>Search tags</dt>
                  <dd>
                    <div
                      class="quiet-tags-wrap"
                      id="store-tags"
                      data-app="${app.name}"
                      data-form="${form}"
                    >
                      <span class="quiet-tags" id="store-tags-text">${quietTagsText}</span>
                      <button type="button" class="quiet-edit-link" id="store-tags-edit">
                        Edit tags
                      </button>
                      <div class="tag-editor" id="store-tags-box" hidden>
                        ${AUTO_TAGS.map(
                          (t) =>
                            html`<button
                              type="button"
                              class="tag-toggle"
                              data-tag-toggle="${t.id}"
                              aria-pressed="${app.tags.includes(t.id) ? "true" : "false"}"
                            >
                              ${t.label}
                            </button>`,
                        )}
                        ${extraTags.map(
                          (t) =>
                            html`<button
                              type="button"
                              class="tag-toggle"
                              data-tag-toggle="${t}"
                              aria-pressed="true"
                            >
                              ${tagLabel(t)}
                            </button>`,
                        )}
                        <div class="tag-custom-row">
                          <input
                            type="text"
                            class="input"
                            id="store-tag-add"
                            placeholder="Add search tag"
                            aria-label="Add search tag"
                          />
                          <button type="button" class="btn btn-secondary" id="store-tag-add-btn">
                            Add
                          </button>
                        </div>
                      </div>
                    </div>
                  </dd>`
              : html`${
                  app.category === null
                    ? ""
                    : html`<dt>Category</dt>
                        <dd class="uses">
                          <a href="/?category=${encodeURIComponent(app.category)}"
                            >${categoryLabel(app.category)}</a
                          >
                        </dd>`
                }${
                  app.tags.length === 0
                    ? ""
                    : html`<dt>Search tags</dt>
                        <dd class="quiet-tags">${quietTagsText}</dd>`
                }`
          }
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
                      facts.runs.map((r) =>
                        r.lastOk === false
                          ? html`${r.fn} · ${cronSaid(r.cron)} ·
                              <span class="run-failed">failed</span>${
                                r.lastError !== null && r.lastError !== ""
                                  ? html`<span class="run-error"
                                      >${r.lastError.slice(0, 140)}</span
                                    >`
                                  : ""
                              }`
                          : html`${r.fn} · ${cronSaid(r.cron)}`,
                      ),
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
        ${
          canEdit
            ? html`<div class="info-danger">
                <button
                  type="button"
                  class="btn btn-ghost store-delete"
                  id="store-delete"
                  data-app="${app.name}"
                  data-form="${form}"
                >
                  ${icon("trash")}Delete app
                </button>
              </div>`
            : ""
        }
      </aside>
    </div>`

  const deleteDialog = canEdit
    ? html`<dialog class="confirm overlay" id="confirm-delete" aria-labelledby="confirm-title">
        ${headingHtml("h2", `Delete ${app.name}?`, sub("Its pages, data and files go for good."), { id: "confirm-title" })}
        <p class="error" role="alert" hidden></p>
        <div class="btns">
          <button type="button" class="btn btn-secondary" data-keep>Cancel</button
          ><button type="button" class="btn btn-delete" data-confirm>
            <span class="spin"></span>${icon("trash")}Delete
          </button>
        </div>
      </dialog>`
    : html``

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
        ${deleteDialog}
        <script>
          {
            ${rawHtml(MAIN_SCRIPT)}
            ${rawHtml(homeStoreCopySource)}
          }
        </script>
      </body>
    </html>`)
}
