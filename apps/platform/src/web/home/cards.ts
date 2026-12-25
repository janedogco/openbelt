import { launchPath, launchUrl } from "@openbelt/model/hosts"
import { html, joinHtml, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { appPath, appTitleOf } from "@openbelt/model"
import { appIconSvg } from "@openbelt/model/app-icons"
import { GALLERY_SHOT_FORMAT, galleryTileOf } from "../../lib/app-cards.ts"
import { colorOfName, hueOf } from "../../lib/colors.ts"
import type { Listed } from "../../objects/workspace/directory.ts"
import { pictures } from "./icons.ts"
import type { Card, SidebarData, SidebarItem } from "./types.ts"

const panel = (app: Card): SafeHtml => {
  if (app.shot !== null) {
    // Older thumbnails have immutable URLs. Including the shot format busts pre-mosaic caches once and triggers re-capture.
    const query = app.backgrounds ? "v=" : "beforeBackgrounds="

    const shot = pictures(
      `${appPath(app.name)}_shot?${query}${encodeURIComponent(app.shot)}&f=${GALLERY_SHOT_FORMAT}`,
    )

    return html`<div class="panel">
      <div class="picture">${shot}</div>
    </div>`
  }

  const orientation = Math.floor(hueOf(app.name) / 30)
  const mark = app.icon === null ? appTitleOf(app.name, app.title).charAt(0) : rawHtml(app.icon)

  return html`<div class="panel">
    <div class="picture" ${app.coming ? html` data-wait="${app.name}"` : ""}>
      <div class="wait" style="--flip:${orientation % 2 ? -1 : 1} ${orientation % 4 < 2 ? 1 : -1}">
        <span aria-hidden="true">${mark}</span>
        ${app.entered && app.updated === null ? html`<small>Only in preview environments</small>` : ""}
      </div>
    </div>
  </div>`
}

/** When it went live (the page's script says how long ago), or why it isn't. */
export const when = (app: Card, long = false): SafeHtml =>
  app.updated === null
    ? html`<span class="status">${app.entered ? "Not live" : "Not published"}</span>`
    : html`<time datetime="${app.updated}" data-ago="${app.updated}" ${long ? html` data-long` : ""}
        >${app.updated.slice(0, 10)}</time
      >`

/** An app's tile: its icon (or first letter) on its colour. */
export const appTile = (app: Card, size: number): SafeHtml =>
  html`<span class="app-tile" style="--tile:${app.color};--size:${size}px" aria-hidden="true"
    >${app.icon === null ? appTitleOf(app.name, app.title).charAt(0) : rawHtml(app.icon)}</span
  >`

/**
 * An app as a card: clicking either its preview or title opens
 * the live app with its details.
 */
const card = (app: Card, origin: string): SafeHtml => {
  const label = appTitleOf(app.name, app.title)
  const tile = galleryTileOf(app.name)

  return html`<div
    class="app pictured"
    data-app="${app.name}"
    data-title="${label}"
    data-tile="${tile.kind}"
    data-backgrounds="${app.backgrounds ?? ""}"
    data-about="${app.description}"
    style="--app:${app.color};--tile-ar:${tile.aspectRatio}"
  >
    <a class="cover" href="${launchUrl(origin, app.name)}" aria-label="Open ${label}"
      >${panel(app)}</a
    >
    <a class="line" href="${launchPath(app.name)}">
      <span class="name"
        ><span>${label}</span
        >${app.unopened ? html`<i class="unopened" aria-label="New" title="New"></i>` : ""}</span
      >
    </a>
  </div>`
}

/** Cards in a row: the grid's, and the shelf's. */
export const galleryCards = (cards: ReadonlyArray<Card>, origin: string): SafeHtml =>
  joinHtml(
    cards.map((app) => card(app, origin)),
    "\n",
  )

/** A page of Apps' list: the page and its script (`/?grid=1`) both take it from here. */
export const galleryParts = (cards: ReadonlyArray<Card>, origin: string) => ({
  grid: renderHtml(galleryCards(cards, origin)),
})

export const sidebarItemOf = (app: Listed, time?: string): SidebarItem => {
  const base = {
    name: app.name,
    title: app.title,
    color: app.color ?? colorOfName(app.name),
    icon: appIconSvg(app.icon),
  }

  return time === undefined ? base : { ...base, time }
}

export const sidebarDataOf = (
  got: {
    readonly pinned: ReadonlyArray<Listed>
    readonly newest: ReadonlyArray<{ readonly app: Listed; readonly time: string }>
    readonly counts: { readonly all: number; readonly yours: number }
  },
  starters: number,
  form: string | null,
  needs = 0,
  requests = 0,
): SidebarData => ({
  pinned: got.pinned.map((app) => sidebarItemOf(app)),
  newest: got.newest.map((r) => sidebarItemOf(r.app, r.time)),
  counts: { all: got.counts.all, yours: got.counts.yours, starters },
  needs,
  requests,
  form,
})
