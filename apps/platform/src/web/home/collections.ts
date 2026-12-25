import source from "@openbelt/client/app-collections.bundle.txt" with { type: "text" }
import { appPath } from "@openbelt/model"
import { GROUP_ICONS, GROUP_ICON_WORDS } from "@openbelt/model/group-icons"
import type { AppCollection, AppCollections } from "../../objects/workspace/app-collections.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { icon, tiles } from "./icons.ts"

const colors = {
  blue: "#4c89de",
  purple: "#a28be0",
  pink: "#d4779a",
  red: "#db7964",
  orange: "#eaa651",
  green: "#56a991",
  teal: "#269cae",
  gray: "#828e9e",
}

const directory = "/?collections=1"

export const collectionScript = (form: string) => {
  const config = {
    form,
    colors,
    icons: GROUP_ICONS,
    words: Object.fromEntries(GROUP_ICON_WORDS),
    marks: Object.fromEntries(
      (["check", "search", "plus", "x", "chevronDown", "trash", "folderPlus"] as const).map(
        (key) => [key, renderHtml(icon(key))],
      ),
    ),
  }

  return html`<script type="application/json" id="collection-data">
      ${rawHtml(JSON.stringify(config).replaceAll("<", "\\u003c"))}
    </script>
    <script>
      ${rawHtml(source)}
    </script>`
}

const folder = (c: AppCollection, preview = true) =>
  html` <span class="folderArt" aria-hidden="true" style="--tint:${colors[c.color]}">
    <span class="folderBack"></span>
    ${preview ? c.shots.map(({ name, version }, i) => html`<span class="print" style="--k:${[-1, 1, 0][i]};--delay:${i * 25}ms"><img alt="" data-shot="${appPath(name)}_shot?v=${encodeURIComponent(version)}" /></span>`) : ""}
    <span class="folderFront"
      ><svg class="icon" viewBox="0 0 24 24">${rawHtml(GROUP_ICONS[c.icon])}</svg></span
    >
    ${preview ? "" : html`<span class="co-badge">${icon("star")}</span>`}
  </span>`

const link = (c: AppCollection, card = false) =>
  html` <a
    href="/?collection=${c.id}${card ? "" : "&collections=1"}"
    class="co-link${card ? " co-card" : ""}"
    data-collection="${c.id}"
  >
    ${folder(c)}
    <span class="co-label"
      ><b>${c.name}</b><small>${c.apps.length} ${c.apps.length === 1 ? "app" : "apps"}</small></span
    >
    ${card ? icon("chevronRight") : ""}
  </a>`

const pin = (c: AppCollection) =>
  html`<button
    type="button"
    class="btn btn-ghost btn-square"
    data-pin-collection="${c.id}"
    data-name="${c.name}"
    aria-pressed="${String(c.pinned)}"
    title="${c.pinned ? "Unstar" : "Star"}"
    aria-label="${c.pinned ? "Unstar" : "Star"} ${c.name}"
  >
    ${icon("star")}
  </button>`

const fold = (label: string) =>
  html`<h2>
    <button id="co-fold" aria-expanded="true" aria-controls="co-pinned">
      ${label}${icon("chevronDown")}
    </button>
  </h2>`

export const collectionShelf = ({ list }: AppCollections) => {
  return list.length
    ? html`<section class="co-shelf">
        <div class="co-sub">
          <h2>Collections</h2>
          <a href="${directory}" class="btn btn-ghost">View all${icon("chevronRight")}</a>
        </div>
        <div id="co-pinned" class="co-cards">${list.map((c) => link(c, true))}</div>
      </section>`
    : html`<a class="btn btn-secondary" href="${directory}">${icon("folder")}Collections</a>`
}

const entry = (c: AppCollection) =>
  html`<div class="co-entry" data-id="${c.id}">${link(c)}${pin(c)}</div>`

const reorder = (count: number) =>
  html`<button id="co-reorder" class="btn btn-secondary" ${count < 2 ? html`hidden` : ""}>
      ${icon("list")}Reorder
    </button>
    <template id="co-order-row">
      <div class="co-order-row" role="listitem">
        <span class="co-grip" aria-hidden="true">
          <svg width="16" height="20" viewBox="0 0 16 20" fill="currentColor">
            ${[4, 10, 16].map((y) => html`<circle cx="5" cy="${y}" r="1.5"></circle><circle cx="11" cy="${y}" r="1.5"></circle>`)}
          </svg>
        </span>
        <b></b>
        <button class="btn btn-ghost btn-square" data-move="-1">${icon("arrowDown")}</button>
        <button class="btn btn-ghost btn-square" data-move="1">${icon("arrowDown")}</button>
      </div>
    </template>`

const searchField = (input: SafeHtml) => html`<label class="find">${icon("search")}${input}</label>`

export const collectionDirectory = (all: readonly AppCollection[]) => {
  const pins = all.filter((c) => c.pinned)
  const rest = all.filter((c) => !c.pinned)

  return html`<a class="co-back" href="/">${icon("arrowLeft")}Apps</a>
    <div class="library-head co-heading">
      <h1>Collections</h1>
      ${
        all.length
          ? html`<div class="co-find">
              <button
                class="btn btn-ghost btn-square library-mobile"
                id="library-search"
                aria-label="Search collections"
                aria-controls="co-search"
              >
                ${icon("search")}
              </button>
              ${searchField(html`<input type="search" class="input" id="co-search" placeholder="Search collections" aria-label="Search collections" />`)}
              <button class="btn btn-ghost library-mobile" id="library-cancel">Cancel</button>
            </div>`
          : ""
      }
      <button class="btn btn-primary" id="co-new" aria-label="New collection">
        ${icon("plus")}<span>New<span class="co-noun"> collection</span></span>
      </button>
    </div>
    ${
      all.length
        ? html`<section class="co-group" ${pins.length ? "" : html`hidden`}>
              <div class="co-sub">${fold("Starred")} ${reorder(pins.length)}</div>
              <div class="co-list" id="co-pinned">${pins.map(entry)}</div>
            </section>
            <section class="co-group" ${rest.length ? "" : html`hidden`}>
              <div class="co-sub">
                <h2>
                  <span id="co-rest-title"
                    >${pins.length ? "Other collections" : "All collections"}</span
                  ><small id="co-count">${rest.length}</small>
                </h2>
              </div>
              <div class="co-list" id="co-rest">${rest.map(entry)}</div>
            </section>
            <div id="co-missing" class="empty boxed" hidden><b>No matching collections</b></div>`
        : html`<div class="empty boxed co-empty">
            ${tiles(icon("folder"))}<b>No collections yet</b>
            <p>Star collections to show them first on Apps.</p>
          </div>`
    }`
}

export const collectionHeading = (c: AppCollection | undefined, fromDirectory = false) =>
  html` <a class="co-back" href="${fromDirectory ? directory : "/"}"
      >${icon("arrowLeft")}${fromDirectory ? "Collections" : "Apps"}</a
    >
    ${
      !c
        ? html`<div class="empty boxed"><b>Collection unavailable</b></div>`
        : html` <div class="co-detail library-head" data-current-collection="${c.id}">
              <div class="co-title" id="co-tools">
                <h1>
                  <button
                    id="co-more"
                    aria-haspopup="menu"
                    aria-expanded="false"
                    aria-controls="co-menu"
                  >
                    ${folder(c, false)}<span>${c.name}</span>${icon("chevronDown")}
                  </button>
                </h1>
                <div
                  class="menu overlay"
                  id="co-menu"
                  role="menu"
                  aria-labelledby="co-more"
                  tabindex="-1"
                  hidden
                >
                  <button class="menu-item" role="menuitem" data-add-apps>
                    ${icon("plus")}Add apps
                  </button>
                  ${c.apps.length ? html`<button class="menu-item" role="menuitem" id="co-select">${icon("squareCheck")}Select apps</button>` : ""}
                  <button
                    class="menu-item"
                    role="menuitem"
                    data-pin-collection="${c.id}"
                    data-name="${c.name}"
                    aria-pressed="${String(c.pinned)}"
                  >
                    ${icon("star")}<span
                      >${c.pinned ? "Unstar collection" : "Star collection"}</span
                    >
                  </button>
                  <button class="menu-item" role="menuitem" id="co-edit">
                    ${icon("pencil")}Edit collection
                  </button>
                </div>
              </div>
              <div class="co-tools" id="co-bulk" hidden>
                <button class="btn btn-secondary" id="co-cancel">Cancel</button>
              </div>
            </div>
            ${
              c.apps.length
                ? ""
                : html`<div class="empty boxed co-empty">
                    ${tiles(icon("grid"))}<b>No apps yet</b>
                    <p>Keep related apps together.</p>
                    <button class="btn btn-primary" data-add-apps>${icon("plus")}Add apps</button>
                  </div>`
            }`
    }`
