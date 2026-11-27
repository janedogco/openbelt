import { html, joinHtml, rawHtml, renderHtml, type SafeHtml } from "../html.ts"
import { appPath, appTitleOf } from "../model.ts"
import { icon, pictures } from "./icons.ts"
import type { Card, Gallery } from "./types.ts"

/** The card's top: the app's colour, its icon (or first letter) and a ripple, with its picture as a window peeking in. */
const panel = (app: Card, over: SafeHtml | string = ""): SafeHtml => {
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
    <i class="ripbox"></i
    ><span class="app-tile glyph" style="--tile:${app.color}" aria-hidden="true"
      >${app.icon === null ? label.charAt(0) : rawHtml(app.icon)}</span
    >${picture}${over}
  </div>`
}

const opens = (app: Card, origin: string): SafeHtml =>
  html`href="${`${origin}/a/${app.name}`}" data-app="${app.name}" style="--app:${app.color}"`

/** When it went live (the page's script says how long ago), or why it isn't. */
export const when = (app: Card, long = false): SafeHtml =>
  app.updated === null
    ? html`<span class="status">${app.entered ? "Not live" : "Not published"}</span>`
    : html`<time datetime="${app.updated}" data-ago="${app.updated}" ${long ? html` data-long` : ""}
        >${app.updated.slice(0, 10)}</time
      >`

/** The ⋯ that opens the app's menu (one menu for the page, moved to it by the page script): About, Open in new tab, Copy link, Delete. */
const more = (app: Card): SafeHtml =>
  html`<button
    type="button"
    class="card-more"
    aria-label="More for ${appTitleOf(app.name, app.title)}"
    aria-haspopup="menu"
    aria-expanded="false"
    aria-controls="app-menu"
    data-more="${app.name}"
    ${app.manage ? html` data-manage` : ""}
  >
    ${icon("moreHorizontal")}
  </button>`

/** An app's tile: its icon (or first letter) on its colour. */
export const appTile = (app: Card, size: number): SafeHtml =>
  html`<span class="app-tile" style="--tile:${app.color};--size:${size}px" aria-hidden="true"
    >${app.icon === null ? appTitleOf(app.name, app.title).charAt(0) : rawHtml(app.icon)}</span
  >`

/**
 * An app as a card: its picture on its colour, then its name and how long ago it went live on one line. The card opens the app;
 * on Apps its ⋯ (About, Open in new tab, Copy link, Delete) ends the line. A rank puts its number on the picture; big is Most
 * used's first, small the rest of Today. What it does is its data-about, for the menu's sheet on a phone.
 */
export const card = (
  app: Card,
  origin: string,
  { rank, size, menu }: { rank?: number; size?: "big" | "small"; menu?: boolean } = {},
): SafeHtml => {
  const label = appTitleOf(app.name, app.title)

  return html`<div
    class="app pictured${size === undefined ? "" : ` ${size}`}"
    data-app="${app.name}"
    data-title="${label}"
    data-about="${app.description}"
    style="--app:${app.color}"
  >
    <a class="cover" href="${`${origin}/a/${app.name}`}" aria-label="Open ${label}"></a
    >${panel(app, rank === undefined ? "" : html`<span class="rank-n">${rank}</span>`)}
    <div class="line">
      <div class="name"><span>${label}</span></div>
      ${when(app)}${menu === true ? more(app) : ""}
    </div>
  </div>`
}

/** The apps the viewer opened last, small, in a row that scrolls sideways: back to what they were using in one tap. */
export const jumpBackIn = (jump: Gallery["jump"], origin: string, shown: boolean): SafeHtml =>
  jump.length === 0
    ? html``
    : html`<section class="jump" id="jump" ${shown ? "" : html` hidden`}>
        <h2 class="all">
          <button type="button" class="row-more" data-jumps aria-label="Jump back in: show more">
            Jump back in${icon("chevronRight")}
          </button>
        </h2>
        <div class="jumps">
          ${jump.map(
            ({ card: app, opened }) =>
              html`<a class="app mini" ${opens(app, origin)}
                >${panel(app)}
                <div class="line">
                  <div class="body">
                    <div class="name"><span>${appTitleOf(app.name, app.title)}</span></div>
                    <time datetime="${opened}" data-ago="${opened}" data-long="opened"
                      >${opened.slice(0, 10)}</time
                    >
                  </div>
                </div></a
              >`,
          )}
        </div>
      </section>`

/** Cards in a row: the grid's, and the shelf's. */
export const galleryCards = (cards: ReadonlyArray<Card>, origin: string): SafeHtml =>
  joinHtml(
    cards.map((app) => card(app, origin, { menu: true })),
    "\n",
  )

/** A page of Apps' list: the page and its script (`/?grid=1`) both take it from here. */
export const galleryParts = (cards: ReadonlyArray<Card>, origin: string) => ({
  grid: renderHtml(galleryCards(cards, origin)),
})
