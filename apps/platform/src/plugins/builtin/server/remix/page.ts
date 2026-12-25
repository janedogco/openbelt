import baseCss from "../../../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../../../brand/css/tokens.css" with { type: "text" }
import { AVATAR_CSS } from "../../../../lib/colors.ts"
import { icon } from "../../../../web/home/index.ts"
import { FOOT_LOGO } from "../../../../web/pages/shared.ts"
import { ALONE } from "../../../../web/pages/styles.ts"
import { FAVICON_URL } from "../../../../web/ui/favicon.ts"
import { FONTS_CSS } from "../../../../web/ui/fonts.ts"
import { html, rawHtml, renderHtml, type HtmlPart, type SafeHtml } from "../../../../web/ui/html.ts"
import { THEME_SCRIPT } from "../../../../web/ui/theme.ts"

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

/** App name menu entry for remixing the current app, rendered via the `app-panel-section` internal UI slot. */
export const remixMenuItem = (appName: string): SafeHtml =>
  html`<a
    class="menu-item mi"
    role="menuitem"
    href="${`/remix?from=${encodeURIComponent(appName)}`}"
    >${icon("gitFork")}<span>Remix</span></a
  >`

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

  return renderHtml(
    html`<!doctype html>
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
            ${rawHtml(FONTS_CSS)}${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(REMIX)}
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
              const ticket = crypto.randomUUID?.()
              const prepare = (action) =>
                fetch("/remix", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  keepalive: action === "cancel",
                  body: JSON.stringify({
                    action,
                    ticket,
                    form: form.dataset.form,
                    from: form.dataset.from,
                  }),
                }).catch(() => {})
              if (ticket) {
                void prepare("prepare")
                addEventListener(
                  "pagehide",
                  () => {
                    if (go.getAttribute("aria-busy") !== "true") void prepare("cancel")
                  },
                  { once: true },
                )
              }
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
                      ticket,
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
      </html>`,
  )
}
