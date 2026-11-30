import baseCss from "../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../brand/css/tokens.css" with { type: "text" }
import { AVATAR_CSS } from "../../lib/colors.ts"
import { FAVICON_URL } from "../ui/favicon.ts"
import { icon } from "../home/index.ts"
import { html, rawHtml, renderHtml, type HtmlPart, type SafeHtml } from "../ui/html.ts"
import { THEME_SCRIPT } from "../ui/theme.ts"
import { FOOT_LOGO } from "./shared.ts"
import { ALONE } from "./styles.ts"

const REMIX = `
main.remix { gap: var(--openbelt-space-sm); }
main.remix .inside { border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border); text-align: left; overflow: hidden; }
main.remix .of { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: 10px var(--openbelt-space-sm); min-width: 0; }
main.remix .of .l { flex: 1; min-width: 0; }
main.remix .of .t { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main.remix .of .s { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main.remix .of > .icon { flex: none; color: var(--openbelt-color-muted); }
main.remix .r { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-height: 40px; padding: 6px var(--openbelt-space-sm); border-top: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-body-sm); }
main.remix .r .icon { width: 14px; height: 14px; }
main.remix .r .l { flex: 1; min-width: 0; overflow-wrap: anywhere; }
main.remix .r .v { color: var(--openbelt-color-muted); white-space: nowrap; }
main.remix .r.no .l { color: var(--openbelt-color-muted); }
main.remix .mono { font: var(--openbelt-type-mono-sm); }
main.remix form { display: grid; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-sm) 0 0; text-align: left; }
main.remix form > label { font: var(--openbelt-type-label); }
main.remix .input { width: 100%; box-sizing: border-box; height: 40px; }
main.remix .addr { margin-top: -4px; color: var(--openbelt-color-muted); font: var(--openbelt-type-mono-sm); overflow-wrap: anywhere; }
main.remix .problem { margin: 0; color: var(--openbelt-color-error); font: var(--openbelt-type-body-sm); text-align: left; }
main.remix .problem:empty { display: none; }
main.remix .acts { display: flex; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-lg); }
main.remix .acts .btn { flex: 1 1 0; min-width: 0; height: 40px; }
main.remix .acts .btn-primary .icon { width: 18px; height: 18px; flex: none; }
main.remix .btn[aria-busy="true"] { opacity: 0.6; pointer-events: none; }
`

/** One thing a remix gets, or doesn't: its icon, what it is, and how much of it. */
const remixRow = (iconHtml: SafeHtml, label: HtmlPart, value: string, cls = ""): SafeHtml =>
  html`<div class="r${cls === "" ? "" : ` ${cls}`}">
    ${iconHtml}<span class="l">${label}</span><span class="v">${value}</span>
  </div>`

/** The app a remix is made from, as a card: its tile, its name and who made it, with the remix icon at its end. */
const remixCard = (app: string, by: string | null, color: string | null): SafeHtml =>
  html`<div class="of">
    <span
      class="app-tile"
      style="--tile:${color !== null && /^#[0-9a-f]{6}$/.test(color) ? color : "var(--openbelt-color-muted)"}"
      >${app.slice(0, 1)}</span
    ><span class="l"
      ><span class="t">${app}</span>${by === null ? "" : html`<span class="s">${by}</span>`}</span
    >${icon("gitFork")}
  </div>`

/**
 * Before a remix (GET /remix), laid out as the sign-in page is: the app's card with a row for each thing its remix gets, the
 * name the remix takes here, then Cancel and Remix. Its files and the documents its remixer may read come across; a secret
 * never does, so each one its functions name is a row that says so.
 */
export const remixPage = (r: {
  readonly app: string
  /** What /remix was asked for: an app here, or <app>--<workspace> on the public host. */
  readonly from: string
  /** The app's page, where Cancel goes. */
  readonly back: string
  /** The workspace's host, shown under the name as the remix's address. */
  readonly host: string
  readonly form: string
  readonly by: string | null
  readonly color: string | null
  /** The first name free here for the remix. */
  readonly free: string
  readonly files: number
  readonly collections: ReadonlyArray<{ readonly name: string; readonly docs: number }>
  readonly functions: ReadonlyArray<string>
  readonly secrets: ReadonlyArray<string>
}) => {
  const gets = [
    remixRow(icon("fileText"), "Pages and files", String(r.files)),
    ...r.collections.map((c) =>
      remixRow(
        icon("database"),
        html`<span class="mono">${c.name}</span>`,
        `${c.docs} ${c.docs === 1 ? "document" : "documents"}`,
      ),
    ),
    ...r.functions.map((f) =>
      remixRow(icon("activity"), html`<span class="mono">${f}</span>`, "Function"),
    ),
    ...r.secrets.map((name) =>
      remixRow(icon("key"), html`<span class="mono">${name}</span>`, "Not copied", "no"),
    ),
  ]

  return renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="same-origin" />
        <title>Remix ${r.app} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(REMIX)}
        </style>
      </head>
      <body>
        <main class="alone remix">
          <h1>Remix</h1>
          <div class="inside">
            ${remixCard(r.app, r.by === null ? null : `By ${r.by}`, r.color)}${gets}
          </div>
          <form id="remix" data-form="${r.form}" data-from="${r.from}" data-host="${r.host}">
            <label for="name">Name</label
            ><input
              class="input"
              id="name"
              name="app"
              value="${r.free}"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              required
              pattern="[a-z0-9][a-z0-9-]*"
              maxlength="40"
            /><span class="addr" id="address">${r.host}/a/${r.free}</span>
          </form>
          <p class="problem" id="problem" role="alert"></p>
          <div class="acts">
            <a class="btn btn-secondary" href="${r.back}">Cancel</a
            ><button class="btn btn-primary" id="go" form="remix" type="submit">
              ${icon("gitFork")}<span>Remix</span>
            </button>
          </div>
          ${FOOT_LOGO}
        </main>
        <script>
          ;(() => {
            const form = document.getElementById("remix")
            const name = document.getElementById("name")
            const go = document.getElementById("go")
            const said = go.querySelector("span")
            const problem = document.getElementById("problem")
            name.addEventListener("input", () => {
              document.getElementById("address").textContent =
                form.dataset.host + "/a/" + name.value
            })
            form.addEventListener("submit", async (event) => {
              event.preventDefault()
              if (go.getAttribute("aria-busy") === "true") return
              go.setAttribute("aria-busy", "true")
              said.textContent = "Remixing…"
              problem.textContent = ""
              try {
                const answer = await fetch("/remix", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    form: form.dataset.form,
                    from: form.dataset.from,
                    app: name.value.trim(),
                  }),
                })
                const body = await answer.json().catch(() => ({}))
                if (answer.ok && body.url) {
                  location.assign(body.url)
                  return
                }
                problem.textContent = body.error || "It wasn't remixed. Try again."
              } catch {
                problem.textContent =
                  "It wasn't remixed: the request didn't get through. Try again."
              }
              go.removeAttribute("aria-busy")
              said.textContent = "Remix"
            })
          })()
        </script>
      </body>
    </html>`)
}

const SECRET = `
main.secret { gap: var(--openbelt-space-sm); }
main.secret .inside { border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border); text-align: left; overflow: hidden; }
main.secret .of { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: 10px var(--openbelt-space-sm); min-width: 0; }
main.secret .of .l { flex: 1; min-width: 0; }
main.secret .of .t { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main.secret .of .s { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main.secret .of > .icon { flex: none; color: var(--openbelt-color-muted); }
main.secret .r { display: flex; align-items: baseline; gap: var(--openbelt-space-sm); min-height: 40px; box-sizing: border-box; padding: 10px var(--openbelt-space-sm); border-top: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-body-sm); }
main.secret .r .l { flex: none; color: var(--openbelt-color-muted); }
main.secret .r .v { flex: 1; min-width: 0; text-align: right; overflow-wrap: anywhere; }
main.secret .r .n { flex: 1; min-width: 0; overflow-wrap: anywhere; }
main.secret .mono { font: var(--openbelt-type-mono-sm); }
main.secret form { display: grid; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-sm) 0 0; text-align: left; }
main.secret form > label { font: var(--openbelt-type-label); }
main.secret .input { width: 100%; box-sizing: border-box; height: 40px; }
/* A key may have lines (a PEM key), which a password field would join: a text area, its text hidden as a password's is. */
main.secret textarea.input { display: block; padding-top: 9px; padding-bottom: 9px; resize: none; overflow: hidden; white-space: pre; font: var(--openbelt-type-mono-md); -webkit-text-security: disc; }
main.secret .safe { display: flex; align-items: flex-start; gap: var(--openbelt-space-xs); margin-top: -4px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
main.secret .safe .icon { width: 14px; height: 14px; margin-top: 1px; flex: none; color: var(--openbelt-color-success); }
main.secret .problem { margin: 0; color: var(--openbelt-color-error); font: var(--openbelt-type-body-sm); text-align: left; overflow-wrap: anywhere; }
main.secret .problem:empty { display: none; }
main.secret .acts { display: flex; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-lg); }
main.secret .acts .btn { flex: 1 1 0; min-width: 0; height: 40px; }
main.secret .btn[aria-busy="true"] { opacity: 0.6; pointer-events: none; }
`

/** One thing the secret page says of a secret: what it is for, where it goes, when it was set. */
const secretFact = (label: string, value: HtmlPart): SafeHtml =>
  html`<div class="r"><span class="l">${label}</span><span class="v">${value}</span></div>`

/**
 * Where a person gives an app a secret (GET /secrets/<app>/<NAME>, the link set_secret hands an agent): the app's card, what
 * the secret is for and the only hosts it goes to, and one field. The value goes from this page to OpenBelt and is sealed;
 * no agent sees it and no page shows it again, so a secret that is set can only be replaced or removed here.
 */
export const secretPage = (p: {
  readonly app: string
  readonly name: string
  readonly by: string | null
  readonly color: string | null
  /** What the app's openbelt.json says it is for. */
  readonly about: string | null
  /**
   * The only hosts a value set now goes to; none means it only signs (secrets.hmac). Null for a secret the app no longer
   * names: it has a value that can't be replaced, only removed.
   */
  readonly hosts: ReadonlyArray<string> | null
  /** The hosts the link named, sent back with the value; null when the app's own config decides. */
  readonly asked: ReadonlyArray<string> | null
  /** When it was set and who set it, or null for one with no value yet. */
  readonly set: { readonly on: string; readonly by: string } | null
  readonly form: string
  /** The app's page, where Cancel goes. */
  readonly back: string
}) => {
  const rows = [
    html`<div class="r"><span class="n mono">${p.name}</span></div>`,
    p.about === null ? "" : secretFact("For", p.about),
    p.hosts === null
      ? secretFact("In use", "No longer named by the app")
      : secretFact(
          "Goes only to",
          p.hosts.length === 0 ? "No host" : html`<span class="mono">${p.hosts.join(", ")}</span>`,
        ),
    p.set === null ? "" : secretFact("Set", `${p.set.on} by ${p.set.by}`),
  ]

  // A secret the app no longer names keeps its value until someone removes it: no field then, only Remove.
  const field =
    p.hosts === null
      ? ""
      : html`<label for="value">${p.set === null ? "Value" : "New value"}</label
          ><textarea
            class="input"
            id="value"
            rows="1"
            placeholder="Paste the key"
            autocomplete="off"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            required
            autofocus
          ></textarea>
          <span class="safe"
            >${icon("lock")}<span>Your agent never sees this. OpenBelt encrypts it.</span></span
          >`

  const buttons =
    p.hosts === null
      ? html`<div class="acts">
          <a class="btn btn-secondary" href="${p.back}">Cancel</a
          ><button class="btn btn-primary" id="remove" type="button">Remove</button>
        </div>`
      : html`<div class="acts">
          ${p.set === null ? html`<a class="btn btn-secondary" href="${p.back}">Cancel</a>` : html`<button class="btn btn-secondary" id="remove" type="button">Remove</button>`}<button
            class="btn btn-primary"
            id="go"
            form="secret"
            type="submit"
          >
            ${p.set === null ? "Save" : "Replace"}
          </button>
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
        <title>${p.set === null ? "Add" : "Replace"} a secret · ${p.app} · OpenBelt</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(SECRET)}
        </style>
      </head>
      <body>
        <main class="alone secret">
          <h1>
            ${p.hosts === null ? "Remove a secret" : p.set === null ? "Add a secret" : "Replace a secret"}
          </h1>
          <div class="inside">
            <div class="of">
              <span
                class="app-tile"
                style="--tile:${p.color !== null && /^#[0-9a-f]{6}$/.test(p.color) ? p.color : "var(--openbelt-color-muted)"}"
                >${p.app.slice(0, 1)}</span
              ><span class="l"
                ><span class="t">${p.app}</span
                >${p.by === null ? "" : html`<span class="s">By ${p.by}</span>`}</span
              >${icon("key")}
            </div>
            ${rows}
          </div>
          <form
            id="secret"
            data-form="${p.form}"
            data-hosts="${p.asked === null ? "" : JSON.stringify(p.asked)}"
            data-set="${p.set === null ? "" : "1"}"
          >
            ${field}
          </form>
          <p class="problem" id="problem" role="alert"></p>
          ${buttons} ${FOOT_LOGO}
        </main>
        <script>
          ;(() => {
            const form = document.getElementById("secret")
            const value = document.getElementById("value")
            const go = document.getElementById("go")
            const remove = document.getElementById("remove")
            const problem = document.getElementById("problem")
            const hosts = form.dataset.hosts ? JSON.parse(form.dataset.hosts) : undefined
            const send = async (button, body, busy) => {
              if (button.getAttribute("aria-busy") === "true") return
              const said = button.textContent
              button.setAttribute("aria-busy", "true")
              button.textContent = busy
              problem.textContent = ""
              try {
                const answer = await fetch(location.pathname, {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(Object.assign({ form: form.dataset.form }, body)),
                })
                const got = await answer.json().catch(() => ({}))
                if (answer.ok && got.url) {
                  location.assign(got.url)
                  return
                }
                problem.textContent = got.error || "It wasn't saved. Try again."
              } catch {
                problem.textContent = "It wasn't saved: the request didn't get through. Try again."
              }
              button.removeAttribute("aria-busy")
              button.textContent = said
            }
            form.addEventListener("submit", (event) => {
              event.preventDefault()
              if (!go || !value) return
              send(
                go,
                hosts === undefined
                  ? { value: value.value.trim() }
                  : { value: value.value.trim(), hosts },
                "Saving…",
              )
            })
            if (remove)
              remove.addEventListener("click", () => send(remove, { value: null }, "Removing…"))
          })()
        </script>
      </body>
    </html>`)
}

/**
 * The app a sign-in is for when it leads to a remix (next is /remix?from=<app> or <app>--<workspace>): its card under "Sign in
 * to remix", with the workspace it is in when that is another one. Null for any other sign-in.
 */
export const remixSignIn = (next: string): SafeHtml | null => {
  if (!next.startsWith("/remix?")) return null

  const from = new URLSearchParams(next.slice("/remix?".length)).get("from") ?? ""
  const split = from.lastIndexOf("--")
  const app = split <= 0 ? from : from.slice(0, split)

  if (!/^[a-z0-9][a-z0-9-]*$/.test(app)) return null

  return html`<div class="inside">
    ${remixCard(app, split <= 0 ? null : `In ${from.slice(split + 2)}`, null)}
  </div>`
}
