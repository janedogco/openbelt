import baseCss from "../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../brand/css/tokens.css" with { type: "text" }
import slotSvg from "../../../../brand/logo/slot.svg" with { type: "text" }
import accessScriptSource from "../client/pages-auth-access.browser.js" with { type: "text" }
import signInScriptSource from "../client/pages-auth-signin.browser.js" with { type: "text" }
import { AGENT_MARK_CSS } from "../agents.ts"
import { AVATAR_CSS, TINT_CSS, tintStyle } from "../colors.ts"
import { DIALS_CSS, DIALS_SCRIPT, dialsHtml } from "../dials.ts"
import { FAVICON_URL } from "../favicon.ts"
import { headingHtml, icon, sub } from "../home.ts"
import { html, joinHtml, rawHtml, renderHtml, type SafeHtml } from "../html.ts"
import { inboxLink } from "../inbox.ts"
import { DEVICE_HOST, DEVICE_PATH } from "../oauth.ts"
import { THEME_SCRIPT } from "../theme.ts"
import { remixSignIn } from "./remix-secret.ts"
import {
  agentMarkHtml,
  clientHead,
  CROSS,
  deviceTile,
  FOOT_LOGO,
  isLoopback,
  nameTile,
  OB_TILE,
  pairHtml,
  support,
} from "./shared.ts"
import { ALONE, CLIENT_HEAD_CSS, OUTCOME } from "./styles.ts"
import type { Consent, DeviceView, SignInExtras, SignInView, WorkspacePick } from "./types.ts"

export const refusedPage = (
  title: string,
  message: string,
  trace: string,
  go?: { readonly href: string; readonly text: string },
  detail = "",
) => {
  const action =
    go === undefined
      ? html``
      : html`<p class="actions"><a class="btn btn-primary" href="${go.href}">${go.text}</a></p>`

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="same-origin" />
        <title>${title} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(OUTCOME)}
        </style>
      </head>
      <body>
        <main class="alone outcome">
          <div class="mark neutral">${CROSS}</div>
          ${headingHtml("h1", title, sub(message), { cls: "lead" })}${action}${support(trace, detail)}${FOOT_LOGO}
        </main>
      </body>
    </html>`)
}

/** Where a flow ends, done or not, and the person goes back to whatever sent them (a terminal, an agent): a mark, one line, nothing to do here. */
export const outcomePage = (o: {
  readonly ok: boolean
  readonly title: string
  readonly message: string
  /** Where to go from here, as a button under the message. */
  readonly action?: { readonly label: string; readonly href: string }
}) =>
  renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="same-origin" />
        <title>${o.title} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(OUTCOME)}
        </style>
      </head>
      <body>
        <main class="alone outcome">
          <div class="mark${o.ok ? "" : " failed"}">${o.ok ? icon("check", "") : CROSS}</div>
          ${headingHtml("h1", o.title, sub(o.message), { cls: "lead" })}${o.action === undefined ? "" : html`<div class="actions"><a class="btn btn-primary" href="${o.action.href}">${o.action.label}</a></div>`}${FOOT_LOGO}
        </main>
      </body>
    </html>`)

const CONSENT = `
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

/** The consent page's head, its three choices and the sheet Custom opens (dials.ts holds the two lists and the picker). */
const ACCESS_CSS = `${AGENT_MARK_CSS}
.alone .pair > .agent-mark { --size: 48px; border-radius: var(--openbelt-tile-radius); }
.alone .choose.pair { display: grid; margin-bottom: 0; }
#consent { gap: var(--openbelt-space-xs); }
#consent > .pair { margin-bottom: var(--openbelt-space-xl); }
#consent > form { display: grid; gap: var(--openbelt-space-lg); margin-top: var(--openbelt-space-xl); }
#consent > form > .choose.pair { margin-top: var(--openbelt-space-xs); }
#consent > .small { margin-top: var(--openbelt-space-md); }
.alone .seg.access { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: 100%; box-sizing: border-box; }
.alone .seg.access > button { height: 30px; padding: 0 4px; }
.alone .seg.access > button:active { transform: scale(0.97); }
@media (max-width: 820px) { .alone .seg.access > button { height: 44px; } }
.access-sheet { text-align: left; }
.access-sheet h2 { margin: 0 0 var(--openbelt-space-lg); font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); outline: none; }
.access-sheet footer { display: flex; justify-content: flex-end; margin-top: var(--openbelt-space-md); }
.access-sheet footer .btn:active { transform: translateY(1px); }
@media (max-width: 820px) { .access-sheet footer .btn { width: 100%; justify-content: center; height: 40px; } }
`

/**
 * Full access is Everything on every app, Read only is Read only on every app; any other mix is Custom. The pressed choice
 * follows the form's values, also after the sheet closes; Custom opens the sheet on what is chosen now.
 */
const ACCESS_SCRIPT = accessScriptSource

export const consentPage = (c: Consent) => {
  const hidden = Object.entries({ ...c.fields, form: c.formToken }).map(
    ([k, v]) => html`<input type="hidden" name="${k}" value="${v}" />`,
  )

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="same-origin" />
        <title>Sign in an agent · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(CONSENT)}${rawHtml(DIALS_CSS)}${rawHtml(ACCESS_CSS)}
        </style>
      </head>
      <body>
        <main class="alone" id="consent">
          ${pairHtml(agentMarkHtml(c.client.name, icon("bot")), nameTile(c.workspace), "arrowRight")}${headingHtml("h1", `${c.client.name} wants to access ${c.workspace}`, sub(`Signed in as ${c.person.email}`), { cls: "lead" })}
          <form method="post" action="/_oauth/authorize">
            ${hidden}
            <div class="seg access" role="group" aria-label="Access">
              <button type="button" data-preset="full" aria-pressed="false">Full access</button
              ><button type="button" data-preset="read" aria-pressed="false">Read only</button
              ><button type="button" data-preset="custom" aria-pressed="false">Custom</button>
            </div>
            <dialog class="sheet overlay access-sheet" id="access" aria-labelledby="access-title">
              <h2 id="access-title" tabindex="-1" autofocus>Access for ${c.client.name}</h2>
              ${dialsHtml(c.chosen, c.counts)}
              <footer><button class="btn btn-primary" type="button" data-done>Done</button></footer>
            </dialog>
            <div class="choose pair">
              <button class="btn btn-secondary" type="submit" name="decision" value="deny">
                Cancel</button
              ><button
                class="btn btn-primary"
                type="submit"
                name="decision"
                value="allow"
                data-allow
              >
                Allow
              </button>
            </div>
          </form>
          ${c.userCode !== null ? html`<p class="small">Allow it only if your terminal shows <code>${c.userCode}</code></p>` : isLoopback(c.redirectHost) || c.redirectHost === DEVICE_HOST ? "" : html`<p class="small">It returns to <code>${c.redirectHost}</code></p>`}${FOOT_LOGO}
        </main>
        <script>
          ${rawHtml(DIALS_SCRIPT)}
          ${rawHtml(ACCESS_SCRIPT)}
          document.querySelector("#consent form").addEventListener("submit", (e) => {
            const b = e.submitter
            for (const x of e.currentTarget.querySelectorAll(".choose .btn")) x.disabled = true
            const kept = Object.assign(document.createElement("input"), {
              type: "hidden",
              name: "decision",
              value: b.value,
            })
            e.currentTarget.append(kept)
            b.setAttribute("aria-busy", "true")
            b.textContent = b.value === "allow" ? "Allowing" : "Canceling"
          })
        </script>
      </body>
    </html>`)
}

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
          ${icon("alert")}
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
          ${icon("alert")}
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

const SIGN_IN = `
#signin { gap: var(--openbelt-space-sm); }
#signin .inside { border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border); text-align: left; overflow: hidden; }
#signin .of { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: 10px var(--openbelt-space-sm); min-width: 0; }
#signin .of .l { flex: 1; min-width: 0; }
#signin .of .t { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#signin .of .s { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#signin .of > .icon { flex: none; color: var(--openbelt-color-muted); }
#signin .lead strong { color: var(--openbelt-color-primary); font-weight: 600; }
#signin form { display: grid; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-sm) 0 0; text-align: left; }
#signin form > label:not(.visually-hidden) { font: var(--openbelt-type-label); }
#signin .again form { margin: 0; }
#signin .input { width: 100%; height: 40px; }
#signin .code-input { font: var(--openbelt-type-mono-md); font-size: 24px; letter-spacing: 0.4em; height: 56px; padding-left: 0.4em; text-align: center; }
#signin .btn { justify-content: center; }
#signin .btn-primary, #signin .open-inbox { width: 100%; height: 40px; }
#signin .notice p { overflow-wrap: anywhere; }
#signin .again { display: flex; justify-content: center; flex-wrap: wrap; gap: var(--openbelt-space-2xs); }
#signin .again .btn { color: var(--openbelt-color-muted); }
#signin .btn-secondary { width: 100%; height: 40px; }
#signin .provider svg, #signin .mail .icon { width: 18px; height: 18px; flex: none; }
#signin .spin { display: none; width: 14px; height: 14px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; corner-shape: round; animation: spin 0.7s linear infinite; }
#signin .btn[aria-busy="true"] { opacity: 0.8; pointer-events: none; }
#signin .btn[aria-busy="true"] .spin { display: inline-block; }
#signin .btn[aria-busy="true"] > svg { display: none; }
#signin .otp-status { display: flex; align-items: center; justify-content: center; gap: var(--openbelt-space-xs); margin: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
#signin .otp-status[hidden] { display: none; }
#signin .otp-status .spin { display: inline-block; }
@keyframes spin { to { transform: rotate(360deg); } }
/* On a phone the keyboard takes the bottom half: the form sits in the upper third, so its button stays in view. */
@media (max-width: 600px) { #signin { padding-top: calc(env(safe-area-inset-top) + clamp(56px, 15dvh, 112px)); } #signin::before { display: none; } }
#signin .or { display: flex; align-items: center; gap: var(--openbelt-space-xs); margin: var(--openbelt-space-2xs) 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
#signin .or::before, #signin .or::after { content: ""; flex: 1; border-top: 0.5px solid var(--openbelt-color-border-strong); }
`

/** Google's "G", as its sign-in buttons show it. */
const GOOGLE_G: SafeHtml = html`<svg viewBox="0 0 48 48" aria-hidden="true">
  <path
    fill="#EA4335"
    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
  />
  <path
    fill="#4285F4"
    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
  />
  <path
    fill="#FBBC05"
    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
  />
  <path
    fill="#34A853"
    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
  />
</svg>`

/** The page's heading: the agent being connected (the consent page's words), else what the page would say. */
const signInHeading = (v: SignInExtras, otherwise: string): SafeHtml =>
  v.agent === undefined || v.agent === null
    ? headingHtml("h1", otherwise, null, { cls: "lead" })
    : clientHead(
        "Connect",
        v.agent.name,
        isLoopback(v.agent.redirectHost)
          ? null
          : html`Sends you back to <code>${v.agent.redirectHost}</code>`,
      )

/** What every form on an agent's sign-in page carries: Continue is Allow. */
const allowOf = (v: SignInExtras): Record<string, string> =>
  v.agent === undefined || v.agent === null ? {} : { allow: "1" }

const SPIN: SafeHtml = html`<span class="spin" aria-hidden="true"></span>`

const hiddenOf = (fields: Readonly<Record<string, string>>): SafeHtml =>
  html`${Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}" />`)}`

/** A Continue with <provider> button per provider set up: the first one filled, the rest secondary. */
const providerForms = (
  v: SignInExtras & { readonly next: string; readonly attempt: string },
  email: string,
): SafeHtml =>
  html`${(v.providers ?? []).map(
    (p, at) =>
      html`<form method="post" action="/_signin/${p.slug}" class="provider-form">
        ${hiddenOf({ next: v.next, attempt: v.attempt, email, ...allowOf(v) })}<button
          class="btn ${at === 0 ? "btn-primary" : "btn-secondary"} provider"
          type="submit"
        >
          ${p.slug === "google" ? GOOGLE_G : icon("building")}${SPIN}Continue with ${p.name}
        </button>
      </form>`,
  )}`

/** A button says it's working once its form is sent; Continue with a provider takes the email typed so far. */
const SIGN_IN_SCRIPT = signInScriptSource

/** The sign-in page's address with the empty email form, even in a browser that remembers one. */
const anotherEmail = (next: string, attempt: string) =>
  `/signin?${new URLSearchParams({ next, attempt, another: "1" }).toString()}`

const claimHeading = (next: string, workspace: string) =>
  next.startsWith("/claim/")
    ? `Claim ${/^\/claim\/([a-z0-9-]+)~/.exec(next)?.[1] ?? workspace}: sign in and it's yours`
    : null

const problemOf = (problem: string | null): SafeHtml =>
  problem === null
    ? html``
    : html`<div class="notice notice-error" role="alert">
        ${icon("alert")}
        <div><p>${problem}</p></div>
      </div>`

const openInbox = (link: { readonly name: string; readonly href: string }): SafeHtml =>
  html`<a
    class="btn btn-secondary open-inbox"
    href="${link.href}"
    target="_blank"
    rel="noopener noreferrer"
    >Open ${link.name}${icon("externalLink")}</a
  >`

const signInBody = (v: SignInView): SafeHtml => {
  if (v.step === "email") {
    const anyProvider = (v.providers ?? []).length > 0
    const remix = remixSignIn(v.next)

    return html`${signInHeading(v, remix === null ? (claimHeading(v.next, v.workspace) ?? (v.welcome === true ? "Welcome back" : "Sign in")) : "Sign in to remix")}${remix ?? ""}${problemOf(v.problem)}${
        anyProvider
          ? html`${providerForms(v, v.email)}
              <p class="or">or</p>`
          : ""
      }
      <form method="post" action="/signin">
        ${hiddenOf({ next: v.next, attempt: v.attempt, ...allowOf(v) })}<label
          class="visually-hidden"
          for="email"
          >Email</label
        ><input
          class="input"
          id="email"
          name="email"
          type="email"
          autocomplete="email"
          enterkeyhint="send"
          placeholder="you@example.com"
          required${anyProvider || v.email !== "" ? "" : html` autofocus`}
          value="${v.email}"
        /><button class="btn ${anyProvider ? "btn-secondary" : "btn-primary"} mail" type="submit">
          ${icon("mail")}${SPIN}Email me a code
        </button>
      </form>`
  }

  if (v.step === "provider_other")
    return html`${headingHtml("h1", `Different ${v.provider.name} account`, sub(html`${v.provider.name} signed you in as <strong>${v.email}</strong>, not <strong>${v.asked}</strong>.`), { cls: "lead" })}
      <form method="post" action="/_signin/${v.provider.slug}/other">
        ${hiddenOf({ t: v.ticket, next: v.next, attempt: v.attempt })}<button
          class="btn btn-primary"
          type="submit"
        >
          ${SPIN}Continue as ${v.email}
        </button>
      </form>
      <form method="post" action="/signin">
        ${hiddenOf({ email: v.asked, next: v.next, attempt: v.attempt, ...allowOf(v) })}<button
          class="btn btn-secondary mail"
          type="submit"
        >
          ${icon("mail")}${SPIN}Email a code to ${v.asked}
        </button>
      </form>`

  if (v.step === "code")
    return html`${headingHtml("h1", "Check your email", sub(html`We sent a code to <strong>${v.email}</strong>.`), { cls: "lead" })}${problemOf(v.problem)}${v.inbox === null ? "" : openInbox(inboxLink(v.inbox))}
      <form method="post" action="/signin/code">
        ${hiddenOf({ email: v.email, next: v.next, attempt: v.attempt, ...allowOf(v) })}<label
          class="visually-hidden"
          for="code"
          >Code</label
        >
        <div class="otp" data-otp="6" data-auto-submit>
          <input
            class="otp-input"
            id="code"
            name="code"
            type="text"
            inputmode="numeric"
            autocomplete="one-time-code"
            enterkeyhint="done"
            pattern="[0-9 ]{6,7}"
            required
            autofocus${v.problem === null ? "" : html` aria-invalid="true"`}
          />
          <div class="otp-slots" aria-hidden="true">
            <span class="otp-slot"></span><span class="otp-slot"></span
            ><span class="otp-slot"></span><span class="otp-slot"></span
            ><span class="otp-slot"></span><span class="otp-slot"></span>
          </div>
        </div>
        <p class="otp-status" role="status" aria-live="polite" hidden>${SPIN}Signing in…</p>
        <noscript><button class="btn btn-primary" type="submit">Sign in</button></noscript>
      </form>
      <div class="again">
        <form method="post" action="/signin">
          ${hiddenOf({ email: v.email, next: v.next, attempt: v.attempt, ...allowOf(v) })}<button
            class="btn btn-ghost"
            type="submit"
          >
            Send another code
          </button>
        </form>
        <a class="btn btn-ghost" href="${anotherEmail(v.next, v.attempt)}">Use another email</a>
      </div>`

  if (v.step === "link")
    return html`${headingHtml("h1", "Sign in", sub(`Continue as ${v.email}.`), { cls: "lead" })}
      <form method="post" action="/signin/link">
        ${hiddenOf({ t: v.ticket })}<button class="btn btn-primary" type="submit">Sign in</button>
      </form>`

  if (v.step === "claim")
    return html`${headingHtml("h1", `Claim ${v.workspace}`, sub("You'll be its admin."), { cls: "lead" })}${problemOf(v.problem)}
      <form method="post">
        <label for="email">Email</label
        ><input
          class="input"
          id="email"
          name="email"
          type="email"
          autocomplete="email"
          enterkeyhint="go"
          placeholder="you@example.com"
          required
          autofocus
        /><button class="btn btn-primary" type="submit">${SPIN}Claim it</button>
      </form>`

  if (v.step === "gone")
    return html`${headingHtml("h1", "This link doesn't work", sub(v.message), { cls: "lead" })}<a
        class="btn btn-primary"
        href="/signin"
        >Sign in with your email</a
      >`

  return html`${headingHtml("h1", "You're signed out", v.door === null ? null : sub(`${v.workspace} still opens as ${v.door} on this computer.`), { cls: "lead" })}<a
      class="btn btn-primary"
      href="/signin"
      >Sign in</a
    >`
}

const DEVICE = `
#signin .code-shown { margin: 0; padding: var(--openbelt-space-sm); border-radius: var(--openbelt-radius-md); border: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-mono-md); font-size: 28px; letter-spacing: 0.15em; text-align: center; }
#signin .code-input { letter-spacing: 0.15em; text-transform: uppercase; }
`

export const devicePage = (v: DeviceView) =>
  renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="same-origin" />
        <title>Sign in · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(CLIENT_HEAD_CSS)}${rawHtml(SIGN_IN)}${rawHtml(DEVICE)}
        </style>
      </head>
      <body>
        <main class="alone" id="signin">
          ${
            v.kind === "confirm"
              ? html`${pairHtml(deviceTile(v.client), OB_TILE, "arrowLeftRight")}${clientHead("Confirm code", v.client)}
                  <p class="code-shown">${v.userCode}</p>
                  <a class="btn btn-primary" href="${v.authorize}">Continue</a>`
              : html`${headingHtml("h1", "Enter the code from your terminal", null, { cls: "lead" })}${problemOf(v.problem)}
                  <form method="get" action="${DEVICE_PATH}">
                    <label class="visually-hidden" for="code">Code</label
                    ><input
                      class="input code-input"
                      id="code"
                      name="user_code"
                      autocomplete="one-time-code"
                      autocapitalize="characters"
                      spellcheck="false"
                      placeholder="BCDF-GHJK"
                      maxlength="9"
                      required
                      autofocus
                    /><button class="btn btn-primary" type="submit">Continue</button>
                  </form>`
          }${FOOT_LOGO}
        </main>
      </body>
    </html>`)

export const signInPage = (v: SignInView) => {
  const headMark =
    v.step === "email" && v.agent !== undefined && v.agent !== null
      ? pairHtml(agentMarkHtml(v.agent.name, icon("bot")), OB_TILE, "arrowLeftRight")
      : ""

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="same-origin" />
        <meta name="robots" content="noindex, nofollow" />
        <title>
          ${v.workspace === "OpenBelt" ? "Sign in · OpenBelt" : `Sign in · ${v.workspace} · OpenBelt`}
        </title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <link rel="alternate" type="text/markdown" href="/auth.md" title="For AI agents" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(CLIENT_HEAD_CSS)}${rawHtml(SIGN_IN)}
        </style>
      </head>
      <body>
        <main class="alone" id="signin">${headMark}${signInBody(v)}${FOOT_LOGO}</main>
        <script>
          ${rawHtml(SIGN_IN_SCRIPT)}
        </script>
      </body>
    </html>`)
}
