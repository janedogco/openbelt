import { connectionLabel, headingHtml, icon, sub, toolSaid } from "../home/index.ts"
import { html, type SafeHtml } from "../ui/html.ts"
import { askAdmins, form, markHtml, sentence } from "./shared.ts"
import type { AccountData, Ask, Asked } from "./types.ts"

export const PASTE = (label: string): SafeHtml =>
  html`<input
      class="input"
      type="password"
      name="token"
      autocomplete="off"
      placeholder="Personal access token"
      aria-label="Your ${label} token"
      required
    /><button class="btn btn-primary" type="submit">Save</button>`

export const askFields = (ask: Ask, back: string | null) => {
  const fields = new Map([
    ["connect", ask.connection],
    ["for", ask.app],
  ])

  if (ask.env !== undefined) fields.set("env", ask.env)

  if (back !== null) fields.set("return", back)

  return Object.fromEntries(fields)
}

export const askQuery = (ask: Ask, back: string | null) => {
  const query = new URLSearchParams({ connect: ask.connection, app: ask.app })

  if (ask.env !== undefined) query.set("env", ask.env)

  if (back !== null) query.set("return", back)

  return query.toString()
}

export const askNeedsToken = (data: AccountData, ask: Asked) => {
  const view = data.connections.find((c) => c.connection === ask.connection)

  return (
    ask.problem === null &&
    !ask.consented &&
    view !== undefined &&
    view.yourToken === "missing" &&
    view.level !== "none"
  )
}

const askedTools = (ask: Asked) =>
  ask.tools.map((t) => t.tool.slice(ask.connection.length + 1)).join(",")

/** One Allow for every account on an app's review page that's connected and not yet allowed: "tools:<connection>" each. */
const allowForm = (
  ask: Asked,
  open: ReadonlyArray<Asked>,
  formToken: string,
  back: string | null,
  cancel: SafeHtml,
  ready: boolean,
): SafeHtml =>
  form(
    "allow",
    formToken,
    {
      ...askFields(ask, back),
      app: ask.app,
      connection: open.map((a) => a.connection).join(","),
      ...Object.fromEntries(open.map((a) => [`tools:${a.connection}`, askedTools(a)])),
    },
    html`${cancel}<button class="btn btn-primary" type="submit" ${ready ? "" : html` disabled`}>
        Allow
      </button>`,
    "actions",
  )

const appName = (app: string): SafeHtml => html`<span class="appname">${app}</span>`

/** What an app asks to do with one account, a line each. */
const toolLines = (ask: Asked): SafeHtml =>
  html`<ul class="asked-tools">
    ${ask.tools.map(
      (t) =>
        html`<li data-tool="${t.tool}">
          ${
            t.tool === `${ask.connection}.*`
              ? `Every ${connectionLabel(ask.connection)} tool, including ones added later`
              : toolSaid(t.tool, t.description).name
          }
        </li>`,
    )}
  </ul>`

/** An app's ask outside its review page: why it can't be asked, that it's allowed, or a link to review it. */
export const askCard = (data: AccountData, ask: Asked, back: string | null): SafeHtml => {
  const label = connectionLabel(ask.connection)
  const view = data.connections.find((c) => c.connection === ask.connection)
  const app = appName(ask.app)

  if (ask.problem !== null) {
    return html`<section class="card ask" id="ask">
      <header>
        ${headingHtml("h2", html`${app} asked for your ${label}`, sub(sentence(ask.problem)))}
      </header>
      ${back === null ? "" : html`<div class="actions"><a class="btn btn-secondary" href="${back}">${icon("arrowLeft")}Back to ${app}</a></div>`}
    </section>`
  }

  // Once allowed there's nothing to decide: Apps you allowed lists it. Only a way back to the app keeps the card.
  if (ask.consented && back === null && (view === undefined || view.level !== "none")) return html``

  const action =
    view !== undefined && view.level === "none"
      ? html`<p class="muted">
          Your access to ${label} is off, so ${app} can't use it for you. Ask
          ${askAdmins(data.admins)} to turn it on.
        </p>`
      : ask.consented
        ? html`<div class="actions">
            <span class="badge badge-success">${icon("check")}Allowed</span
            >${back === null ? "" : html`<a class="btn btn-primary" href="${back}">Back to ${app}</a>`}
          </div>`
        : html`<div class="actions">
            <a class="btn btn-primary" href="${`/connections?${askQuery(ask, back)}`}">Review</a>
          </div>`

  return html`<section class="card ask" id="ask">
    <header><h2>${app} wants to use your ${label}</h2></header>
    ${toolLines(ask)} ${action}
  </section>`
}

/**
 * An app's review page: a row for each account it uses (Connect, Connected, Allowed, or off for you; its tools under it), then one
 * Allow for every connected one. Allow waits until each account it needs is connected. Connect signs in, or opens the token step.
 */
export const reviewBody = (
  data: AccountData,
  ask: Asked,
  accounts: ReadonlyArray<Asked>,
  formToken: string,
  back: string | null,
): SafeHtml => {
  const here = `/connections?${askQuery(ask, back)}`
  const viewOf = (name: string) => data.connections.find((v) => v.connection === name)
  const usable = (a: Asked) => (viewOf(a.connection)?.level ?? "none") !== "none"

  const row = (a: Asked): SafeHtml => {
    const view = viewOf(a.connection)
    const label = connectionLabel(a.connection)
    const count = a.tools.length === 1 ? "1 tool" : `${a.tools.length} tools`

    const state =
      view === undefined || view.level === "none"
        ? html`<span class="state">Off for you</span>`
        : a.consented
          ? html`<span class="state">${icon("check")}Allowed</span>`
          : !askNeedsToken(data, a)
            ? html`<span class="state">${icon("check")}Connected</span>`
            : view.signIn === "oauth"
              ? form(
                  "connect",
                  formToken,
                  { ...askFields(a, back), connection: a.connection, whose: "me", here },
                  html`<button class="btn btn-secondary" type="submit" data-connect="me">
                    Connect
                  </button>`,
                  "",
                )
              : html`<a
                  class="btn btn-secondary"
                  href="${`/connections?${askQuery(a, back)}&step=token`}"
                  data-connect="token"
                  >Connect</a
                >`

    return html`<div class="acct" data-account="${a.connection}">
      ${markHtml(view ?? { connection: a.connection }, label, data.icons[a.connection])}
      <div class="who">
        <b>${label}</b>
        <details>
          <summary>${count}${icon("chevronDown")}</summary>
          ${toolLines(a)}
        </details>
      </div>
      ${state}
    </div>`
  }

  const open = accounts.filter((a) => usable(a) && !a.consented)
  const cancel = html`<a class="btn btn-secondary" href="${back ?? "/connections"}">Cancel</a>`

  return html`<section class="ask bare" id="ask">
    <div class="accounts">${accounts.map(row)}</div>
    ${allowForm(
      ask,
      open,
      formToken,
      back,
      cancel,
      open.every((a) => !askNeedsToken(data, a)),
    )}
  </section>`
}

/** Connect's token step for an account that takes only a token: the field alone, then back to the review page. */
export const tokenStep = (ask: Asked, formToken: string, back: string | null): SafeHtml =>
  html`<section class="ask bare" id="ask">
    ${form(
      "token",
      formToken,
      { ...askFields(ask, back), connection: ask.connection },
      html`${PASTE(connectionLabel(ask.connection))}<a
          class="btn btn-secondary"
          href="${`/connections?${askQuery(ask, back)}`}"
          >Cancel</a
        >`,
    )}
  </section>`
