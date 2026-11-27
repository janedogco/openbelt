import { html, joinHtml, rawHtml, type SafeHtml } from "../html.ts"
import { appTitleOf } from "../model.ts"
import type { Inside } from "../starters.ts"
import { when } from "./cards.ts"
import { headingHtml, icon, pictures, sub, tiles } from "./icons.ts"
import { initials } from "./labels.ts"
import type { Card, Home, StarterCard } from "./types.ts"

const STACK = tiles(html`<b></b><u></u><u></u><s><u></u><u></u><u></u></s>`, "app-mock")

/** What step 2 asks the agent to build: shown under "Ask it to build", copied as a prompt with this workspace's host (whose /auth.md says how to connect). */
const IDEA = "a live team poll"

/** Where the Starters tab is: Apps with ?tab=starters. */
export const STARTERS_TAB = "/?tab=starters"

const addButton = (s: StarterCard): SafeHtml =>
  html`<button type="button" class="btn btn-secondary" data-starter="${s.name}">
    <span class="spin"></span>Add
  </button>`

export const STARTER_ERROR: SafeHtml = html`<p
  class="starter-error"
  id="starter-error"
  role="alert"
  hidden
></p>`

/** A starter's page: the Starters tab with ?starter=<name>. */
const starterPage = (name: string) => `${STARTERS_TAB}&starter=${encodeURIComponent(name)}`

/**
 * Added for one in the workspace, else Add (which, inside a link, adds instead of following it); nothing when another app has
 * its name, since its page says so and adds it under a free one.
 */
const addOrAdded = (s: StarterCard): SafeHtml =>
  s.app !== null ? html`<span class="added">Added</span>` : s.taken === null ? addButton(s) : html``

/** A starter as a row (icon, what it is, Add or Added), opening its page: under a starter's page. */
const starterRow = (s: StarterCard): SafeHtml =>
  html`<a
    class="srow"
    href="${starterPage(s.name)}"
    data-find="${`${s.name} ${s.title} ${s.description}`.toLowerCase()}"
    ><span class="mark" aria-hidden="true">${rawHtml(s.icon)}</span
    ><span class="what"><b>${s.title}</b><span>${s.description}</span></span
    >${addOrAdded(s)}${icon("chevronRight")}</a
  >`

/** A starter on Apps' row of them: its icon, name and what it does, Add (or Added); it opens the starter's page. */
export const starterTile = (s: StarterCard): SafeHtml =>
  html`<a class="starter-tile" href="${starterPage(s.name)}" style="--app:${s.color}"
    ><span class="mark" aria-hidden="true">${rawHtml(s.icon)}</span><b>${s.title}</b
    ><span class="about">${s.description}</span><span class="foot">${addOrAdded(s)}</span></a
  >`

/** A starter's picture made ahead, else its icon on its tint. */
const starterPicture = (s: StarterCard): SafeHtml =>
  html`<div class="panel">
    ${
      s.picture === null
        ? html`<div class="picture glyph">${rawHtml(s.icon)}</div>`
        : html`<div class="picture">
            ${pictures(`/_starters/${s.name}/picture?v=${s.picture}`)}
          </div>`
    }
  </div>`

/** A starter on the Starters tab, a row like an app's: its icon, name and what it does, then Add (or Added); it opens its page. */
const starterCard = (s: StarterCard): SafeHtml =>
  html`<a
    class="app starter"
    href="${starterPage(s.name)}"
    style="--app:${s.color}"
    data-find="${`${s.name} ${s.title} ${s.description}`.toLowerCase()}"
  >
    <span class="mark" aria-hidden="true">${rawHtml(s.icon)}</span>
    <div class="body">
      <div class="name"><span>${s.title}</span></div>
      <div class="about">${s.description}</div>
    </div>
    ${addOrAdded(s)}
  </a>`

/** The Starters tab: every starter, found by name or what it does. */
export const startersTab = (starters: Home["starters"]): SafeHtml =>
  html`<div class="starters-grid" id="starters">${joinHtml(starters.map(starterCard), "\n")}</div>
    ${STARTER_ERROR}
    <div class="empty boxed compact none" id="no-starters" hidden>
      <b>No starters match</b>
    </div>`

/** What's inside a starter, as its page lists it: only what it has. */
const insideList = (inside: Inside): SafeHtml => {
  const facts: Array<readonly [string, SafeHtml]> = []

  if (inside.data.length > 0)
    facts.push([
      "Data",
      joinHtml(
        inside.data.map(
          (d) =>
            html`<code>${d.name}</code>${d.fields.length === 0 ? "" : `: ${d.fields.join(", ")}`}`,
        ),
        html`<br />`,
      ),
    ])

  if (inside.agents.length > 0)
    facts.push([
      "For agents",
      joinHtml(
        inside.agents.map((a) => html`<code>${a.name}</code> ${a.about}`),
        html`<br />`,
      ),
    ])

  if (inside.runs.length > 0)
    facts.push([
      "Runs by itself",
      joinHtml(
        inside.runs.map((r) => html`${r.when}: ${r.about}`),
        html`<br />`,
      ),
    ])

  if (inside.prompt !== null)
    facts.push([
      "Built from",
      html`<div class="prompt">
        <p>${inside.prompt}</p>
        <button type="button" class="btn btn-ghost" data-copy="${inside.prompt}">
          ${icon("copy")}Copy
        </button>
      </div>`,
    ])

  return html`<dl class="facts">
    ${facts.map(
      ([term, said]) =>
        html`<div>
          <dt>${term}</dt>
          <dd>${said}</dd>
        </div>`,
    )}
  </dl>`
}

/** The app that already has a starter's name, above its Add: whose it is, when it last went live, and Open. */
const takenRow = (app: Card, origin: string, viewer: string | null): SafeHtml => {
  const label = appTitleOf(app.name, app.title)

  return html`<div class="taken" style="--app:${app.color}">
    <span class="initial" aria-hidden="true">${initials(label)}</span
    ><span class="what"
      ><b>${label}</b
      ><span
        >${app.owner === viewer ? "Yours" : `${app.owner.split("@")[0] ?? app.owner}'s`} ·
        ${when(app, true)}</span
      ></span
    ><a class="btn btn-secondary" href="${`${origin}/a/${app.name}`}">Open</a>
  </div>`
}

/** What Remove's question adds when the starter sits beside an app with its name: that app stays. */
const stays = (app: Card, viewer: string | null) =>
  `${app.owner === viewer ? "Your" : `${app.owner.split("@")[0] ?? app.owner}'s`} ${app.name} stays.`

/**
 * A starter's page: its picture, what it does, Add to the workspace (or, once added, Open and, for whoever may delete it,
 * Remove), what's inside it and the prompt that built it; then the other starters.
 */
export const starterDetail = (
  s: StarterCard,
  starters: Home["starters"],
  workspace: string,
  origin: string,
  viewer: string | null,
): SafeHtml =>
  html`<a class="crumb" href="${STARTERS_TAB}">${icon("chevronLeft")}Starters</a>
    <div class="sp" style="--app:${s.color}">
      <div class="app sp-pic">${starterPicture(s)}</div>
      <div class="sp-info">
        <div class="sp-head">
          <span class="mark" aria-hidden="true">${rawHtml(s.icon)}</span>
          <div>${headingHtml("h2", s.title, sub(s.description))}</div>
        </div>
        ${s.taken === null ? "" : takenRow(s.taken.card, origin, viewer)}
        <div class="sp-acts">
          ${
            s.app !== null
              ? html`<a class="btn btn-primary btn-lg" href="${`${origin}/a/${s.app}`}"
                    >Open ${s.app}</a
                  >${s.manage ? html`<button type="button" class="btn btn-secondary btn-lg remove" data-remove="${s.app}" ${s.taken === null ? "" : html` data-stays="${stays(s.taken.card, viewer)}"`}>Remove</button>` : ""}`
              : s.taken === null
                ? html`<button
                    type="button"
                    class="btn btn-primary btn-lg"
                    data-starter="${s.name}"
                  >
                    <span class="spin"></span>${icon("plus")}Add to ${workspace}
                  </button>`
                : html`<button
                    type="button"
                    class="btn btn-primary btn-lg"
                    data-starter="${s.name}"
                    data-as="${s.taken.free}"
                  >
                    <span class="spin"></span>${icon("plus")}Add as ${s.taken.free}
                  </button>`
          }
        </div>
        ${STARTER_ERROR} ${insideList(s.inside)}
      </div>
    </div>
    <h2 class="all">More starters</h2>
    <div class="frows">${starters.filter((other) => other.name !== s.name).map(starterRow)}</div>`

export const start = (origin: string): SafeHtml =>
  html`<div class="empty boxed start">
    ${STACK}<b>No apps yet</b>
    <ol class="steps">
      <li class="step" id="step-connect">
        <span class="n">1</span
        ><span class="what"
          ><b>Connect an agent</b><span>Claude Code, Codex, pi or opencode</span></span
        ><button type="button" class="btn btn-plain" data-open="connect">Connect</button>
      </li>
      <li class="step">
        <span class="n">2</span
        ><span class="what"
          ><b>Ask it to build</b><span>${IDEA.charAt(0).toUpperCase()}${IDEA.slice(1)}</span></span
        ><button
          type="button"
          class="btn btn-plain"
          data-copy="${`Build me ${IDEA} on OpenBelt (${new URL(origin).host})`}"
        >
          ${icon("copy")}Copy
        </button>
      </li>
    </ol>
    <a class="btn btn-ghost more-starters" href="${STARTERS_TAB}"
      >Or add a starter app${icon("chevronRight")}</a
    >
  </div>`
