// Archived Studio drafts tab (/?tab=archived): markup, styles, and client script.
// Emitted into the Apps page only when OPENBELT_STUDIO is enabled for the workspace.
import studioArchivedSource from "@openbelt/client/studio-archived.browser.js" with { type: "text" }
import { icon } from "../home/icons.ts"
import { html, joinHtml, type SafeHtml } from "../ui/html.ts"
import { appTitleOf } from "@openbelt/model"

/** Where the Archived tab is: Apps with ?tab=archived. */
export const ARCHIVED_TAB = "/?tab=archived"

/** An archived unsaved Studio draft shown on Apps → Archived. */
export type ArchivedDraft = {
  readonly app: string
  readonly title: string | null
  readonly color: string
  readonly archivedAt: string
}

export const STUDIO_ARCHIVED_CSS = `
.archived-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 var(--openbelt-space-2xl); margin-top: var(--openbelt-space-xs); }
.archived-grid[hidden] { display: none; }
.archived-row { display: flex; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 0.5px solid var(--openbelt-color-border); min-width: 0; }
.archived-row[hidden] { display: none; }
.archived-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 13px; color: inherit; text-decoration: none; }
.archived-main:hover .name { text-decoration: underline; text-underline-offset: 3px; }
.archived-main .body { flex: 1; min-width: 0; display: grid; gap: 2px; }
.archived-main .name { font: 600 15px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.archived-main .about { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.archived-acts { flex: none; display: flex; align-items: center; gap: 6px; }
.archived-acts .btn-secondary { height: 32px; padding: 0 13px; }
.archived-del { width: 32px; height: 32px; color: var(--openbelt-color-muted); }
.archived-del:hover, .archived-del:focus-visible { color: var(--openbelt-color-error); background: color-mix(in srgb, var(--openbelt-color-error) 10%, transparent); }
@media (max-width: 780px) {
  .archived-grid { grid-template-columns: 1fr; }
}
`

export const STUDIO_ARCHIVED_SCRIPT = studioArchivedSource

const archivedRow = (item: ArchivedDraft): SafeHtml => {
  const label = appTitleOf(item.app, item.title)

  return html`<div
    class="archived-row"
    data-archived-app="${item.app}"
    data-find="${`${item.app} ${label}`.toLowerCase()}"
  >
    <a class="archived-main" href="${`/a/${encodeURIComponent(item.app)}?edit=1`}">
      <span class="app-tile" style="--tile:${item.color};--size:42px" aria-hidden="true"
        >${label.charAt(0).toUpperCase()}</span
      >
      <div class="body">
        <div class="name"><span>${label}</span></div>
        <div class="about">
          <time data-ago="${item.archivedAt}" data-long="Archived">Archived</time>
        </div>
      </div>
    </a>
    <div class="archived-acts">
      <button type="button" class="btn btn-secondary" data-restore-draft="${item.app}">
        Restore
      </button>
      <button
        type="button"
        class="btn btn-ghost btn-square archived-del"
        data-delete-draft="${item.app}"
        aria-label="Delete ${label}"
        title="Delete permanently"
      >
        ${icon("trash")}
      </button>
    </div>
  </div>`
}

/** The Archived tab: unsaved Studio drafts the viewer archived, ready to open, restore, or delete permanently. */
export const archivedTab = (items: ReadonlyArray<ArchivedDraft>): SafeHtml =>
  html`<div class="archived-grid" id="archived-list" ${items.length === 0 ? html` hidden` : ""}>
      ${joinHtml(items.map(archivedRow), "\n")}
    </div>
    <p class="starter-error" id="archived-error" role="alert" hidden></p>
    <div class="empty boxed compact none" id="no-archived" ${items.length > 0 ? html` hidden` : ""}>
      <b data-empty-title>No archived drafts</b>
      <p data-empty-sub>Drafts you archive from Studio or In progress show up here.</p>
    </div>`
