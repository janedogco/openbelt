import baseCss from "../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import accessScriptSource from "@openbelt/client/pages-auth-access.browser.js" with { type: "text" }
import ferroScriptSource from "@openbelt/client/pages-auth-ferro.browser.js" with { type: "text" }
import signInScriptSource from "@openbelt/client/pages-auth-signin.browser.js" with { type: "text" }
import desktopSignInScriptSource from "@openbelt/client/pages-desktop-signin.browser.js" with { type: "text" }
import { AGENT_MARK_CSS } from "../ui/agents.ts"
import { AVATAR_CSS } from "../../lib/colors.ts"
import { DIALS_CSS, DIALS_SCRIPT, dialsHtml } from "../ui/dials.ts"
import { FAVICON_URL } from "../ui/favicon.ts"
import { headingHtml, icon, sub } from "../home/index.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { inboxLink } from "../../auth/inbox.ts"
import { DEVICE_HOST, DEVICE_PATH } from "../../auth/oauth.ts"
import { THEME_SCRIPT } from "../ui/theme.ts"
import {
  checkoutPendingPage,
  claimPage,
  CONSENT,
  createWorkspacePage,
  workspacePickPage,
} from "./auth-workspaces.ts"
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
import type { Consent, DeviceView, SignInExtras, SignInView } from "./types.ts"

export { checkoutPendingPage, claimPage, createWorkspacePage, workspacePickPage }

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

/** System-browser sign-in completion page: verifies OpenBelt Desktop on loopback and hands off a one-time connect ticket. */
export const desktopSignInPage = (o: {
  readonly workspace: string
  readonly device: string
  readonly form: string
  readonly port: number
  readonly next: string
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
        <title>OpenBelt Desktop · ${o.workspace}</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(OUTCOME)}
        </style>
      </head>
      <body>
        <main
          class="alone outcome"
          id="desktop-signin"
          data-device="${o.device}"
          data-form="${o.form}"
          data-port="${String(o.port)}"
          data-next="${o.next}"
        >
          <div class="mark" id="ds-mark">${icon("check", "")}</div>
          ${headingHtml(
            "h1",
            "Finishing sign-in…",
            sub("Handing your session to OpenBelt Desktop."),
            {
              cls: "lead",
            },
          )}
          <div class="actions">
            <button class="btn btn-primary" type="button" id="ds-retry" hidden>Try again</button>
            <a class="btn btn-secondary" href="${o.next}">Continue in browser</a>
          </div>
          ${FOOT_LOGO}
        </main>
        <script>
          ${rawHtml(desktopSignInScriptSource)}
        </script>
      </body>
    </html>`)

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
          ${c.appOpen === true ? html`<p class="small">Includes opening your apps in a browser view.</p>` : ""}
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
.signin-art { display: none; }
.signin-ferro { position: relative; width: min(35vw, 440px); height: min(35vw, 440px); }
.signin-ferro canvas { display: block; width: 100%; height: 100%; cursor: pointer; touch-action: none; }
@media (min-width: 761px) {
  body:has(.signin-split) { background: #000000; }
  .signin-split { display: grid; grid-template-columns: 54% 46%; min-height: 100dvh; width: 100%; background: #000000; }
  .signin-art { display: flex; align-items: center; justify-content: center; padding: clamp(36px, 4.5vw, 56px); }
  .signin-pane { padding: clamp(44px, 5.8vw, 80px) clamp(44px, 5.8vw, 80px) clamp(44px, 5.8vw, 80px) 0; display: flex; }
  .signin-pane > #signin { flex: 1; max-width: none; min-height: 0; margin: 0; padding: 32px 40px; border-radius: 24px; background: var(--openbelt-color-surface); box-shadow: none; --openbelt-color-subtle: color-mix(in srgb, var(--openbelt-color-surface) 86%, #ffffff 14%); --openbelt-color-border: color-mix(in srgb, var(--openbelt-color-surface) 80%, #ffffff 20%); --openbelt-color-border-strong: color-mix(in srgb, var(--openbelt-color-surface) 72%, #ffffff 28%); }
  .signin-pane > #signin > * { width: 100%; max-width: 332px; margin-inline: auto; }
  :root[data-theme="light"] body:has(.signin-split),
  :root[data-theme="light"] .signin-split { background: #e3e6ec; }
  :root[data-theme="light"] .signin-pane > #signin { background: var(--openbelt-color-neutral); box-shadow: none; --openbelt-color-subtle: #f1efe9; --openbelt-color-border: #e4e1d8; --openbelt-color-border-strong: #d1cdc1; }
  :root[data-theme="light"] .signin-ferro { filter: drop-shadow(0 18px 30px rgba(12, 16, 24, 0.16)); }
  @media (prefers-color-scheme: light) {
    :root[data-theme="system"] body:has(.signin-split),
    :root[data-theme="system"] .signin-split { background: #e3e6ec; }
    :root[data-theme="system"] .signin-pane > #signin { background: var(--openbelt-color-neutral); box-shadow: none; --openbelt-color-subtle: #f1efe9; --openbelt-color-border: #e4e1d8; --openbelt-color-border-strong: #d1cdc1; }
    :root[data-theme="system"] .signin-ferro { filter: drop-shadow(0 18px 30px rgba(12, 16, 24, 0.16)); }
  }
}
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
        ${icon("circleX")}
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

  if (v.step === "code") {
    const isFixed = v.fixed === true

    return html`${headingHtml(
        "h1",
        isFixed ? "Enter your sign-in code" : "Check your email",
        sub(
          isFixed
            ? html`Enter the 6-digit code for <strong>${v.email}</strong>.`
            : html`We sent a code to <strong>${v.email}</strong>.`,
        ),
        { cls: "lead" },
      )}${problemOf(v.problem)}${isFixed || v.inbox === null ? "" : openInbox(inboxLink(v.inbox))}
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
        ${
          isFixed
            ? html`<button class="btn btn-primary" type="submit">${SPIN}Sign in</button>`
            : html`<noscript
                ><button class="btn btn-primary" type="submit">Sign in</button></noscript
              >`
        }
      </form>
      <div class="again">
        ${
          isFixed
            ? ""
            : html`<form method="post" action="/signin">
                ${hiddenOf({ email: v.email, next: v.next, attempt: v.attempt, ...allowOf(v) })}<button
                  class="btn btn-ghost"
                  type="submit"
                >
                  Send another code
                </button>
              </form>`
        }
        <a class="btn btn-ghost" href="${anotherEmail(v.next, v.attempt)}">Use another email</a>
      </div>`
  }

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
        <div class="signin-split">
          <aside class="signin-art" aria-hidden="true">
            <div class="signin-ferro"><canvas id="signin-ferro"></canvas></div>
          </aside>
          <div class="signin-pane">
            <main class="alone" id="signin">${headMark}${signInBody(v)}${FOOT_LOGO}</main>
          </div>
        </div>
        <script>
          ${rawHtml(SIGN_IN_SCRIPT)}
        </script>
        <script>
          ${rawHtml(ferroScriptSource)}
        </script>
      </body>
    </html>`)
}
