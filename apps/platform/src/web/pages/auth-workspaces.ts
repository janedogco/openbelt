import baseCss from "../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import slotSvg from "../../../../../brand/logo/slot.svg" with { type: "text" }
import { AVATAR_CSS, TINT_CSS, tintStyle } from "../../lib/colors.ts"
import { FAVICON_URL } from "../ui/favicon.ts"
import { headingHtml, icon, sub } from "../home/index.ts"
import { html, joinHtml, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { DEVICE_HOST } from "../../auth/oauth.ts"
import { THEME_SCRIPT } from "../ui/theme.ts"
import { agentMarkHtml, clientHead, FOOT_LOGO, isLoopback, OB_TILE, pairHtml } from "./shared.ts"
import { ALONE, CLIENT_HEAD_CSS } from "./styles.ts"
import type { WorkspacePick } from "./types.ts"

export const CONSENT = `
.alone dl { display: grid; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-sm) 0; padding: var(--openbelt-space-md); border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.alone dl div { display: grid; gap: var(--openbelt-space-2xs); }
.alone dt { font: var(--openbelt-type-label); color: var(--openbelt-color-muted); }
.alone dl { text-align: left; }
.alone dd { margin: 0; overflow-wrap: anywhere; }
.alone dd .small { margin-left: var(--openbelt-space-2xs); }
.alone ul.can { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.alone ul.grants { margin: var(--openbelt-space-sm) 0 0; padding: var(--openbelt-space-sm) var(--openbelt-space-md); gap: var(--openbelt-space-xs); text-align: left; border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.alone .choose.pair { grid-template-columns: 1fr 1fr; gap: var(--openbelt-space-sm); }
.alone ul.grants li { display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.alone ul.grants .icon { flex: none; width: 15px; height: 15px; color: var(--openbelt-color-success); }
.alone dd .small { margin-left: 0; }
`

const WORKSPACE_PICK = `
.alone .workspaces { display: grid; gap: var(--openbelt-space-xs); margin: var(--openbelt-space-sm) 0; text-align: left; }
.alone .workspaces .label { margin: var(--openbelt-space-xs) var(--openbelt-space-2xs) 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.alone .workspaces .group { border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); overflow: hidden; }
.alone .workspaces .pick { position: relative; display: flex; flex-wrap: wrap; gap: var(--openbelt-space-sm); align-items: center; width: 100%; padding: var(--openbelt-space-sm) var(--openbelt-space-md); border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; list-style: none; }
.alone .workspaces .pick + .pick { border-top: 0.5px solid var(--openbelt-color-border); }
.alone .workspaces .pick:hover { background: var(--openbelt-color-subtle); }
.alone .workspaces .pick:focus-visible { outline-offset: -2px; }
.alone .workspaces .pick::-webkit-details-marker { display: none; }
.alone .workspaces .mono { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: var(--openbelt-radius-sm); ${TINT_CSS} font-weight: 600; text-transform: uppercase; }
.alone .workspaces .mono.new { border: 0.5px dashed var(--openbelt-color-border-strong); background: none; color: inherit; }
.alone .workspaces .mono .icon { width: 16px; height: 16px; }
.alone .workspaces .what { display: grid; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.alone .workspaces .what .small { margin-top: 0; font: var(--openbelt-type-body-sm); }
.alone .workspaces .pick > .icon { flex: none; width: 18px; height: 18px; }
.alone .workspaces .tag { flex: none; padding: var(--openbelt-space-2xs) var(--openbelt-space-xs); border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); line-height: 1; }
.alone .workspaces .tag.strong { border-color: var(--openbelt-color-primary); background: var(--openbelt-color-primary); color: var(--openbelt-color-on-primary); }
.alone .workspaces label.pick input[type="radio"] { position: absolute; opacity: 0; pointer-events: none; }
.alone .workspaces label.pick:has(input:focus-visible) { outline: 2px solid var(--openbelt-color-primary); outline-offset: -2px; }
.alone .workspaces label.pick:not(:has(input:checked)) > .icon, .alone .workspaces label.pick:not(:has(input:checked)) .input { display: none; }
.alone .workspaces label.pick .input { flex-basis: 100%; }
.alone .workspaces .input, .alone .name-workspace .input { width: 100%; height: 44px; }
.alone .workspaces details .row { display: flex; gap: var(--openbelt-space-xs); padding: 0 var(--openbelt-space-md) var(--openbelt-space-sm); }
.alone .workspaces details .input { flex: 1; min-width: 0; }
.alone .workspaces details .btn { flex: none; height: 44px; }
.alone .workspaces details[open] .pick:hover { background: none; }
.alone .workspaces .create-link-wrap { display: flex; justify-content: flex-start; padding: 2px var(--openbelt-space-2xs) 0; }
.alone .workspaces .create-link-wrap:has(input:checked) { display: block; padding: 0; border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); overflow: hidden; }
.alone .workspaces label.create-link { position: relative; display: inline-flex; align-items: center; gap: 6px; padding: 4px 2px; border: 0; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); cursor: pointer; transition: color 120ms ease; }
.alone .workspaces label.create-link:hover { color: var(--openbelt-color-primary); }
.alone .workspaces label.create-link input[type="radio"] { position: absolute; opacity: 0; pointer-events: none; }
.alone .workspaces label.create-link:has(input:focus-visible) { outline: 2px solid var(--openbelt-color-primary); outline-offset: 2px; border-radius: var(--openbelt-radius-sm); }
.alone .workspaces label.create-link > .plus-ic { display: inline-flex; width: 14px; height: 14px; flex: none; }
.alone .workspaces label.create-link > .plus-ic .icon { width: 14px; height: 14px; }
.alone .workspaces label.create-link > .check-ic, .alone .workspaces label.create-link > .input { display: none; }
.alone .workspaces label.create-link:has(input:checked) { display: flex; flex-wrap: wrap; width: 100%; padding: var(--openbelt-space-sm) var(--openbelt-space-md); gap: var(--openbelt-space-sm); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-md); }
.alone .workspaces label.create-link:has(input:checked) > .plus-ic { display: none; }
.alone .workspaces label.create-link:has(input:checked) > .link-text { flex: 1; font-weight: 600; }
.alone .workspaces label.create-link:has(input:checked) > .check-ic { display: inline-flex; width: 18px; height: 18px; flex: none; }
.alone .workspaces label.create-link:has(input:checked) > .check-ic .icon { width: 18px; height: 18px; }
.alone .workspaces label.create-link:has(input:checked) > .input { display: block; flex-basis: 100%; }
.alone .name-workspace { display: grid; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-sm); }
.alone .name-workspace .btn { justify-content: center; height: 44px; }
.alone .workspaces .limit-note { margin: var(--openbelt-space-xs) 0 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.alone .workspaces .limit-note a { color: var(--openbelt-color-primary); text-decoration: underline; text-underline-offset: 2px; }
.alone .workspaces a.pick { text-decoration: none; }
`

const CREATE_WORKSPACE_CSS = `
.ws-create-form { display: grid; gap: var(--openbelt-space-md); margin-top: var(--openbelt-space-lg); text-align: left; }
.ws-slug-wrap { display: grid; gap: 6px; }
.ws-slug-label { font: var(--openbelt-type-label); color: var(--openbelt-color-primary); }
.ws-slug-wrap .input { width: 100%; height: 44px; }
.plan-pick { display: grid; gap: var(--openbelt-space-2xs); padding: var(--openbelt-space-sm) var(--openbelt-space-md); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-surface); }
.plan-pick-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-xs); }
.plan-pick-head b { font-weight: 550; }
.plan-pick-price { font-weight: 550; font-variant-numeric: tabular-nums; }
.plan-pick-desc { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.plan-pick-desc a { color: var(--openbelt-color-primary); text-underline-offset: 2px; }
.ws-create-form .btn { width: 100%; height: 44px; justify-content: center; }
.ws-create-form .btn-ghost { margin-top: calc(-1 * var(--openbelt-space-xs)); color: var(--openbelt-color-muted); }
`

// A row marks only what changes a tap: an invite (Join) or a colleague's workspace (Ask). Being an admin doesn't.
const pickRow = (
  value: string,
  name: string,
  about: string | null,
  tag: string | null,
  origin: string | null,
) => ({
  value,
  origin,
  body: html`<span class="mono" style="${tintStyle(name)}" aria-hidden="true"
      >${name.slice(0, 1)}</span
    ><span class="what"
      ><strong>${name}</strong
      >${about === null ? "" : html`<span class="small">${about}</span>`}</span
    >${tag === null ? "" : html`<span class="tag${tag === "Join" ? " strong" : ""}">${tag}</span>`}`,
})

export const workspacePickPage = (c: WorkspacePick) => {
  const action =
    c.asking.kind === "agent"
      ? "/_oauth/authorize"
      : `/start?${new URLSearchParams({ switch: "1", current: c.asking.current ?? "" }).toString()}`

  const carried: Array<[string, string]> = [["form", c.formToken]]

  if (c.asking.kind === "agent") carried.push(["handle", c.asking.handle])

  const hidden = carried.map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}" />`)

  const problem =
    c.problem === null
      ? html``
      : html`<div class="notice notice-error" role="alert">
          ${icon("circleX")}
          <div><p>${c.problem}</p></div>
        </div>`

  const nameInput = (id: string): SafeHtml =>
    html`<input
      class="input"
      id="${id}"
      name="name"
      value="${c.name.value}"
      aria-label="Workspace name"
      pattern="[a-z0-9][a-z0-9\\-]{0,39}"
      autocomplete="off"
      required
    />`

  const wrap = (inner: SafeHtml): string =>
    renderHtml(html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <script>
            ${rawHtml(THEME_SCRIPT)}
          </script>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <meta name="referrer" content="same-origin" />
          <title>
            ${c.asking.kind === "agent" ? "Connect an agent" : "Your workspace"} · OpenBelt
          </title>
          <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
          <style>
            ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(CONSENT)}${rawHtml(CLIENT_HEAD_CSS)}${rawHtml(WORKSPACE_PICK)}
          </style>
        </head>
        <body>
          <main class="alone" id="consent">
            ${c.asking.kind === "agent" ? pairHtml(agentMarkHtml(c.asking.client.name, icon("bot")), OB_TILE, "arrowLeftRight") : ""}${inner}${FOOT_LOGO}
          </main>
          ${
            c.asking.kind === "browser"
              ? html`<div
                    class="workspace-opening"
                    hidden
                    role="status"
                    aria-label="Opening workspace"
                  >
                    <div class="workspace-opening-mark">${rawHtml(slotSvg)}</div>
                    <div
                      class="workspace-opening-progress"
                      role="progressbar"
                      aria-label="Opening workspace"
                    ></div>
                  </div>
                  <script>
                    const opening = document.querySelector(".workspace-opening")
                    const forms = document.querySelectorAll("main form")
                    for (const pick of forms)
                      pick.addEventListener("submit", (event) => {
                        event.preventDefault()
                        if (!opening.hidden) return
                        const row = event.submitter
                        const origin = row?.dataset.workspaceOrigin
                        opening.hidden = false
                        for (const form of forms) form.inert = true
                        requestAnimationFrame(() =>
                          requestAnimationFrame(() => {
                            if (origin) {
                              location.assign(
                                origin + "/?open=" + encodeURIComponent(pick.elements.form.value),
                              )
                              return
                            }
                            if (row?.name === "choice") {
                              const chosen =
                                pick.querySelector("input[data-chosen]") ??
                                pick.appendChild(
                                  Object.assign(document.createElement("input"), {
                                    type: "hidden",
                                    name: "choice",
                                  }),
                                )
                              chosen.dataset.chosen = ""
                              chosen.value = row.value
                            }
                            pick.submit()
                          }),
                        )
                      })
                    addEventListener("pageshow", () => {
                      opening.hidden = true
                      for (const form of forms) form.inert = false
                    })
                    document
                      .querySelector("details.create-workspace")
                      ?.addEventListener("toggle", (event) => {
                        if (event.target.open) document.getElementById("workspace-name").focus()
                      })
                  </script>`
              : html`<script>
                  document
                    .querySelector("input[name=choice][value=create]")
                    ?.addEventListener("change", () =>
                      document.getElementById("workspace-name")?.focus(),
                    )
                </script>`
          }
        </body>
      </html>`)

  // Nothing to pick from, in the browser: only the new workspace's name.
  if (c.asking.kind === "browser" && c.workspaces.length === 0 && c.colleagues.length === 0)
    return wrap(html`${headingHtml("h1", "Name your workspace", null)} ${problem}
      <form method="post" action="${action}" class="name-workspace">
        ${hidden}<input type="hidden" name="choice" value="create" /><label
          class="visually-hidden"
          for="workspace-name"
          >Workspace name</label
        >${nameInput("workspace-name")}<button class="btn btn-primary" type="submit">
          Continue
        </button>
      </form> `)

  const currentId = c.asking.kind === "browser" ? c.asking.current : null
  const current = c.workspaces.find((o) => o.workspace.id === currentId)
  const first = c.workspaces[0]
  const colleague = c.colleagues[0]

  const selected =
    c.name.kind === "retry"
      ? "create"
      : current !== undefined
        ? `workspace:${current.workspace.id}`
        : first !== undefined
          ? `workspace:${first.workspace.id}`
          : colleague !== undefined
            ? `ask:${colleague.workspace.id}`
            : "create"

  const mine = c.workspaces
    .filter((o) => o.membership.kind === "in")
    .map((o) =>
      pickRow(`workspace:${o.workspace.id}`, o.workspace.name, o.subtitle ?? null, null, o.origin),
    )

  const others = [
    ...c.workspaces.flatMap((o) =>
      o.membership.kind === "invited"
        ? [
            pickRow(
              `workspace:${o.workspace.id}`,
              o.workspace.name,
              o.membership.by === null ? "Invited" : `Invited by ${o.membership.by}`,
              "Join",
              o.origin,
            ),
          ]
        : [],
    ),
    ...c.colleagues.map((o) =>
      pickRow(`ask:${o.workspace.id}`, o.workspace.name, `Made by ${o.creator}`, "Ask", null),
    ),
  ]

  // Labels only when there are two lists to tell apart.
  const lists = (render: (r: ReturnType<typeof pickRow>) => SafeHtml): SafeHtml =>
    html`${
      mine.length === 0
        ? ""
        : html`${others.length === 0 ? "" : html`<p class="label">Your workspaces</p>`}
            <div class="group">${mine.map(render)}</div>`
    }${
      others.length === 0
        ? ""
        : html`${mine.length === 0 ? "" : html`<p class="label">Other workspaces</p>`}
            <div class="group">${others.map(render)}</div>`
    }`

  const createTitle =
    c.workspaces.length + c.colleagues.length === 0 ? "Create your workspace" : "Create a workspace"

  const createMark = html`<span class="mono new" aria-hidden="true">${icon("plus")}</span>`

  const blocked = c.createBlocked ?? null

  const limitNote =
    blocked === null
      ? html``
      : html`<p class="limit-note">
          Personal plan includes 1 free workspace.
          <a href="${blocked.billingUrl}">Upgrade ${blocked.workspace} to Pro</a> to create another.
        </p>`

  // In the browser a row is the choice: one tap opens it. Create has a name to type, so it's a form of its own.
  if (c.asking.kind === "browser") {
    const button = (r: ReturnType<typeof pickRow>): SafeHtml => {
      const here = r.value === `workspace:${currentId}`

      return html`<button
        class="pick"
        type="submit"
        name="choice"
        value="${r.value}"
        ${r.origin === null ? "" : html` data-workspace-origin="${r.origin}"`}${here ? html` aria-current="true"` : ""}
      >
        ${r.body}${here ? icon("check") : ""}
      </button>`
    }

    const createBlock =
      blocked !== null
        ? blocked.createProUrl !== undefined && blocked.createProUrl !== null
          ? html`<div class="workspaces">
              <div class="group">
                <a class="pick" href="${blocked.createProUrl}">
                  ${createMark}<span class="what"
                    ><strong>${createTitle}</strong
                    ><span class="small">Pro · $29/mo · ${blocked.workspace} stays free</span></span
                  >
                </a>
              </div>
            </div>`
          : html`<div class="workspaces">${limitNote}</div>`
        : html`<div class="workspaces">
            <details class="group create-workspace" ${c.name.kind === "retry" ? html` open` : ""}>
              <summary class="pick">
                ${createMark}<span class="what"><strong>${createTitle}</strong></span>
              </summary>
              <form method="post" action="${action}">
                ${hidden}<input type="hidden" name="choice" value="create" />
                <div class="row">
                  ${nameInput("workspace-name")}<button class="btn btn-primary" type="submit">
                    Create
                  </button>
                </div>
              </form>
            </details>
          </div>`

    return wrap(html`${headingHtml("h1", "Choose workspace", null, { cls: "lead" })} ${problem}
      <form method="post" action="${action}">
        ${hidden}
        <div class="workspaces">${lists(button)}</div>
      </form>
      ${createBlock} `)
  }

  // An agent's consent: a row only selects (a check shows which); Continue grants it.
  const option = (r: ReturnType<typeof pickRow>): SafeHtml =>
    html`<label class="pick"
      ><input
        type="radio"
        name="choice"
        value="${r.value}"
        ${r.value === selected ? html` checked` : ""}
      />${r.body}${icon("check")}</label
    >`

  const agentCreateTitle =
    c.workspaces.length + c.colleagues.length === 0 ? "Create your workspace" : "New workspace"

  const create =
    blocked !== null
      ? limitNote
      : html`<div class="create-link-wrap">
          <label class="create-link"
            ><input
              type="radio"
              name="choice"
              value="create"
              ${selected === "create" ? html` checked` : ""}
            /><span class="plus-ic" aria-hidden="true">${icon("plus")}</span
            ><span class="link-text">${agentCreateTitle}</span
            ><span class="check-ic" aria-hidden="true">${icon("check")}</span
            >${nameInput("workspace-name")}</label
          >
        </div>`

  const options = html`${lists(option)}${c.asking.named === null ? create : ""}`

  const { client, redirectHost, userCode } = c.asking

  // The agent's name is its own claim; where it sends you back is what proves who it is, so that shows when it runs elsewhere
  // (an agent on this computer has nothing to show: a loopback address says nothing to a person).
  const where: Array<SafeHtml> = []

  if (client.kind === "document") where.push(html`Described at <code>${client.id}</code>`)

  if (userCode !== null)
    where.push(html`Continue only if your terminal shows <code>${userCode}</code>`)
  else if (!isLoopback(redirectHost) && redirectHost !== DEVICE_HOST)
    where.push(html`Sends you back to <code>${redirectHost}</code>`)

  return wrap(html`${clientHead("Connect", client.name, where.length === 0 ? null : joinHtml(where, ". "))}
    ${problem}
    <form method="post" action="${action}">
      ${hidden}
      <div class="workspaces">${options}</div>
      <div class="choose quiet">
        <button class="btn btn-primary" type="submit" name="decision" value="allow">Continue</button
        ><button class="btn btn-ghost" type="submit" name="decision" value="deny" formnovalidate>
          Cancel
        </button>
      </div>
    </form> `)
}

/** Create a workspace page (/start/new): picks Pro ($29/mo) when the person already holds their free Personal workspace. */
export const createWorkspacePage = (c: {
  readonly formToken: string
  readonly name: string
  readonly backHref: string
  readonly problem: string | null
  readonly freeWorkspace: { readonly name: string; readonly origin: string } | null
}) => {
  const paid = c.freeWorkspace !== null

  const problem =
    c.problem === null
      ? html``
      : html`<div class="notice notice-error" role="alert">
          ${icon("circleX")}
          <div><p>${c.problem}</p></div>
        </div>`

  const freeNote =
    c.freeWorkspace === null
      ? html``
      : html`<a href="${c.freeWorkspace.origin}">${c.freeWorkspace.name}</a> stays free.`

  // The free one is used: the new workspace is Pro, one line under the name, and the free one stays as it is.
  const plan =
    c.freeWorkspace === null
      ? html``
      : html`<div class="plan-pick">
          <div class="plan-pick-head"><b>Pro</b><span class="plan-pick-price">$29 / mo</span></div>
          <p class="plan-pick-desc">Up to 25 people, unlimited apps and 10 GB.<br />${freeNote}</p>
        </div>`

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="same-origin" />
        <title>Create a workspace · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(WORKSPACE_PICK)}${rawHtml(CREATE_WORKSPACE_CSS)}
        </style>
      </head>
      <body>
        <main class="alone" id="create">
          ${headingHtml("h1", "Create a workspace", null)}${problem}
          <form method="post" action="/start/new" class="ws-create-form">
            <input type="hidden" name="form" value="${c.formToken}" />
            <label class="ws-slug-wrap"
              ><span class="ws-slug-label">Name</span
              ><input
                class="input"
                id="workspace-name"
                name="name"
                value="${c.name}"
                placeholder="my-team"
                pattern="[a-z0-9][a-z0-9\\-]{0,39}"
                autocomplete="off"
                required
                autofocus
            /></label>
            ${plan}
            <button class="btn btn-primary" type="submit">
              ${paid ? "Continue to Checkout · $29/mo" : "Create workspace"}
            </button>
            <a class="btn btn-ghost" href="${c.backHref}">Back</a>
          </form>
          ${FOOT_LOGO}
        </main>
      </body>
    </html>`)
}

/** Waiting page after returning from Stripe Checkout while the webhook finishes provisioning the new workspace. */
export const checkoutPendingPage = (workspace: string) =>
  renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta http-equiv="refresh" content="2" />
        <title>Setting up ${workspace} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(logoCss)}${rawHtml(ALONE)}
        </style>
      </head>
      <body>
        <main class="alone">
          ${headingHtml("h1", `Setting up ${workspace}…`, null)}
          <p class="lead">
            Waiting for Stripe to confirm your Pro subscription. This page refreshes automatically.
          </p>
          <p class="small"><a href="/start?switch=1">Back to workspaces</a></p>
          ${FOOT_LOGO}
        </main>
      </body>
    </html>`)

/** A trial workspace's claim link, opened signed in on the base host (trials.ts): one button makes it theirs. */
export const claimPage = (c: {
  readonly workspace: string
  readonly email: string
  readonly formToken: string
}) =>
  renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>Claim ${c.workspace} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(CONSENT)}
        </style>
      </head>
      <body>
        <main class="alone" id="consent">
          ${headingHtml("h1", `Claim ${c.workspace}`, sub(`Signed in as ${c.email}. You'll be its admin.`), { cls: "lead" })}
          <form method="post" class="choose">
            <input type="hidden" name="form" value="${c.formToken}" /><button
              class="btn btn-primary"
              type="submit"
            >
              Claim it
            </button>
          </form>
          ${FOOT_LOGO}
        </main>
      </body>
    </html>`)
