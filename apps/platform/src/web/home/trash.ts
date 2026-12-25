// Trash tab (/?tab=trash): recently deleted apps kept for 30 days before permanent purge.
import homeTrashSource from "@openbelt/client/home-trash.browser.js" with { type: "text" }
import { appTitleOf } from "@openbelt/model"
import { icon } from "./icons.ts"
import { html, joinHtml, rawHtml, type SafeHtml } from "../ui/html.ts"
import type { TrashedApp } from "./types.ts"

export const TRASH_TAB = "/?tab=trash"

export const TRASH_CSS = `
.trash-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 var(--openbelt-space-2xl); margin-top: var(--openbelt-space-xs); }
.trash-grid[hidden] { display: none; }
.trash-row { display: flex; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 0.5px solid var(--openbelt-color-border); min-width: 0; }
.trash-row[hidden] { display: none; }
.trash-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 13px; color: inherit; }
.trash-main .body { flex: 1; min-width: 0; display: grid; gap: 2px; }
.trash-main .name { font: 600 15px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.trash-main .about { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.trash-acts { flex: none; display: flex; align-items: center; gap: 6px; }
.trash-acts .btn-secondary { height: 32px; padding: 0 13px; }
.trash-del { width: 32px; height: 32px; color: var(--openbelt-color-muted); }
.trash-del:hover, .trash-del:focus-visible { color: var(--openbelt-color-error); background: color-mix(in srgb, var(--openbelt-color-error) 10%, transparent); }
@media (max-width: 780px) {
  .trash-grid { grid-template-columns: 1fr; }
}
`

export const TRASH_SCRIPT = homeTrashSource

const daysLeft = (purgeAt: string): string => {
  const ms = Date.parse(purgeAt) - Date.now()

  if (!Number.isFinite(ms) || ms <= 0) return "Purging soon"

  const days = Math.ceil(ms / 86_400_000)

  return days === 1 ? "1 day left" : `${days} days left`
}

const trashRow = (item: TrashedApp): SafeHtml => {
  const label = appTitleOf(item.name, item.title)

  return html`<div
    class="trash-row"
    data-trash-id="${item.id}"
    data-trash-name="${item.name}"
    data-find="${`${item.name} ${label}`.toLowerCase()}"
  >
    <div class="trash-main">
      <span class="app-tile" style="--tile:${item.color};--size:42px" aria-hidden="true"
        >${item.icon === null ? label.charAt(0).toUpperCase() : rawHtml(item.icon)}</span
      >
      <div class="body">
        <div class="name"><span>${label}</span></div>
        <div class="about">
          <time data-ago="${item.deletedAt}" data-long="Deleted">Deleted</time> ·
          ${daysLeft(item.purgeAt)}
        </div>
      </div>
    </div>
    <div class="trash-acts">
      <button type="button" class="btn btn-secondary" data-restore-app="${item.id}">Restore</button>
      <button
        type="button"
        class="btn btn-ghost btn-square trash-del"
        data-purge-app="${item.id}"
        data-purge-name="${item.name}"
        aria-label="Delete ${label} permanently"
        title="Delete permanently"
      >
        ${icon("trash")}
      </button>
    </div>
  </div>`
}

/** The Trash tab: recently deleted apps kept for 30 days, ready to restore or permanently delete. */
export const trashTab = (items: ReadonlyArray<TrashedApp>): SafeHtml =>
  html`<div class="trash-grid" id="trash-list" ${items.length === 0 ? html` hidden` : ""}>
      ${joinHtml(items.map(trashRow), "\n")}
    </div>
    <p class="starter-error" id="trash-error" role="alert" hidden></p>
    <div class="empty boxed compact none" id="no-trash" ${items.length > 0 ? html` hidden` : ""}>
      <b data-empty-title>Trash is empty</b>
      <p data-empty-sub>Deleted apps stay here for 30 days before permanent removal.</p>
    </div>`
