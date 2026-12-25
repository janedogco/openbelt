import { collectionScript } from "./collections.ts"
import { COLLECTION_CSS } from "./collection-styles.ts"
import { LAUNCH_SCRIPT, LAUNCH_CSS, launchView } from "./launch.ts"
import { APP_CATEGORIES, AUTO_TAGS, categoryLabel, tagLabel } from "@openbelt/model/categories"
import homeStoreCopySource from "@openbelt/client/home-store-copy.browser.js" with { type: "text" }
import { FAVICON_URL } from "../ui/favicon.ts"
import { html, joinHtml, rawHtml, renderHtml } from "../ui/html.ts"
import { appTitleOf } from "@openbelt/model"
import { PWA_HEAD } from "../ui/pwa.ts"
import { THEME_SCRIPT } from "../ui/theme.ts"
import { STORE_CSS, STYLE } from "./gallery-styles.ts"
import { headingHtml, icon, sub } from "./icons.ts"
import { connectionLabel } from "./labels.ts"
import { MAIN_CSS } from "./shell-styles.ts"
import { MAIN_SCRIPT, switcherPreconnect, tabSwitch, workspaceShell } from "./shell.ts"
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

const OPEN_TO = {
  private: "Only owner",
  workspace: "Workspace",
  public: "Anyone",
} as const

type Launch = Omit<Store, "top" | "admin"> & { readonly band?: string | undefined }

const information = ({ app, form, classifierEnabled, facts }: Launch) => {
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

  return html`<dl class="app-facts">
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
                      html`<option value="${c.id}" ${app.category === c.id ? html` selected` : ""}>
                        ${c.label}
                      </option>`,
                  )}
                </select>
                <span class="auto-hint" id="store-cat-hint" ${catHint === "" ? html` hidden` : ""}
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
    <dt>People in 90 days</dt>
    <dd>${app.people}</dd>
    ${
      facts.uses.length === 0
        ? ""
        : html`<dt>Uses</dt>
            <dd class="uses">
              ${joinHtml(
                facts.uses.map(
                  (c) =>
                    html`<a href="/connections/${encodeURIComponent(c)}">${connectionLabel(c)}</a>`,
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
              ${counted(facts.docs, "document")} in ${counted(facts.collections, "collection")}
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
                    ? html`${r.fn} · ${cronSaid(r.cron)} · <span class="run-failed">failed</span>${
                          r.lastError !== null && r.lastError !== ""
                            ? html`<span class="run-error">${r.lastError.slice(0, 140)}</span>`
                            : ""
                        }`
                    : html`${r.fn} · ${cronSaid(r.cron)}`,
                ),
                html`<br />`,
              )}
            </dd>`
    }
  </dl>`
}

const viewOf = (store: Launch) =>
  launchView(
    { ...store, top: store.band === undefined ? {} : { band: store.band } },
    store.launch,
    store.ownerName ?? store.app.owner.split("@")[0] ?? store.app.owner,
    OPEN_TO[store.view],
    day,
    information(store),
  )

export const launchDialog = (store: Launch) => renderHtml(viewOf(store))

export const storePage = (store: Store) => {
  const { app, form, top, workspace, admin } = store
  const label = appTitleOf(app.name, app.title)
  const canEdit = app.manage && form !== null

  const deleteDialog = canEdit
    ? html`<dialog class="confirm overlay" id="confirm-delete" aria-labelledby="confirm-title">
        ${headingHtml("h2", `Delete ${app.name}?`, sub("Moved to Trash for 30 days."), { id: "confirm-title" })}
        <p class="error" role="alert" hidden></p>
        <div class="btns">
          <button type="button" class="btn btn-secondary" data-keep>Cancel</button
          ><button type="button" class="btn btn-delete" data-confirm>
            <span class="spin"></span>${icon("trash")}Delete
          </button>
        </div>
      </dialog>`
    : html``

  return renderHtml(
    html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <script>
            ${rawHtml(THEME_SCRIPT)}
          </script>
          ${switcherPreconnect(top.switcher)}
          <script>
            ${rawHtml(tabSwitch())}
          </script>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <title>${label} · ${workspace} · OpenBelt</title>
          <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
          ${rawHtml(PWA_HEAD)}
          <style data-page-style>
            ${rawHtml(MAIN_CSS)}${rawHtml(STYLE)}${rawHtml(STORE_CSS)}${rawHtml(LAUNCH_CSS)}${form && !top.band ? rawHtml(COLLECTION_CSS) : ""}
          </style>
        </head>
        <body>
          ${workspaceShell({ ...top, workspace, admin, here: "apps" }, viewOf({ ...store, band: top.band }))}
          ${deleteDialog}
          <script>
            {
              ${rawHtml(MAIN_SCRIPT)}
              ${rawHtml(homeStoreCopySource)}
              ${rawHtml(LAUNCH_SCRIPT)}
            }
          </script>
          ${form && !top.band ? collectionScript(form) : ""}
        </body>
      </html>`,
  )
}
