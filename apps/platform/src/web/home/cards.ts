import { html, joinHtml, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { appPath, appTitleOf } from "@openbelt/model"
import { appIconSvg } from "@openbelt/model/app-icons"
import { colorOfName } from "../../lib/colors.ts"
import type { Listed } from "../../objects/workspace/directory.ts"
import { pictures } from "./icons.ts"
import type { Card, SidebarData, SidebarItem } from "./types.ts"

/** The card's top: a soft sheen of the app's colour, its icon (or first letter), and its picture peeking in. */
const panel = (app: Card): SafeHtml => {
  const caption = !app.entered
    ? ""
    : app.updated === null
      ? "Only in preview environments"
      : app.coming
        ? "Taking a picture"
        : ""

  const picture =
    app.shot === null
      ? html`<div class="picture" ${app.coming ? html` data-wait="${app.name}"` : ""}>
          <div class="wait">${caption === "" ? "" : html`<span>${caption}</span>`}</div>
        </div>`
      : html`<div class="picture">
          ${pictures(`${appPath(app.name)}_shot?v=${encodeURIComponent(app.shot)}`)}
        </div>`

  const label = appTitleOf(app.name, app.title)

  return html`<div class="panel">
    <span class="app-tile glyph" style="--tile:${app.color}" aria-hidden="true"
      >${app.icon === null ? label.charAt(0) : rawHtml(app.icon)}</span
    >${picture}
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
 * An app as a card: clicking its preview opens the app directly; clicking the title row underneath opens
 * the app's info page (/_apps/<name>).
 */
export const card = (
  app: Card,
  origin: string,
  { hidden }: { hidden?: boolean } = {},
): SafeHtml => {
  const label = appTitleOf(app.name, app.title)

  return html`<div
    class="app pictured"
    data-app="${app.name}"
    data-title="${label}"
    data-about="${app.description}"
    style="--app:${app.color}"
    ${hidden === true ? html` hidden` : ""}
  >
    <a class="cover" href="${`${origin}/a/${app.name}`}" aria-label="Open ${label}"
      >${panel(app)}</a
    >
    <a class="line" href="/_apps/${encodeURIComponent(app.name)}">
      <span class="name"><span>${label}</span></span>
    </a>
  </div>`
}

/** Cards in a row: the grid's, and the shelf's. */
export const galleryCards = (
  cards: ReadonlyArray<Card>,
  origin: string,
  hidden?: ReadonlySet<string>,
): SafeHtml =>
  joinHtml(
    cards.map((app) => card(app, origin, { hidden: hidden?.has(app.name) === true })),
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
