import type { ConnectionView } from "@openbelt/model"
import { NOTE_MAX } from "../../connections/index.ts"
import { connectionLabel, headingHtml, icon, sub } from "../home/index.ts"
import { html, type SafeHtml } from "../ui/html.ts"
import { aboutOf } from "./connection-about.ts"
import { connectionHref, doing } from "./connections-shared.ts"
import { form, markHtml } from "./shared.ts"
import type { AccountData } from "./types.ts"

export const BROWSE_PAGE = 24

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** Browse: a card for each connection the workspace doesn't give you: its mark, name, what it holds (aboutOf), and Add. */
export const browseGrid = (
  views: ReadonlyArray<ConnectionView>,
  data: AccountData,
  admin: boolean,
  keep: Readonly<Record<string, string>>,
): SafeHtml =>
  html`<div class="cgrid" id="browse">
    ${views.map((v) => {
      const label = connectionLabel(v.connection)
      const about = aboutOf(v)
      const href = connectionHref(v.connection, keep)
      const action = addAction(v, href, admin, "btn-secondary")

      return html`<div
        class="ccard"
        data-connection="${v.connection}"
        data-find="${`${label} ${v.connection} ${about}`.toLowerCase()}"
      >
        <div class="ccard-top">${markHtml(v, label, data.icons[v.connection])}${action}</div>
        <a class="ccard-name" href="${href}">${label}</a
        >${about === "" ? "" : html`<span class="small">${about}</span>`}
      </div>`
    })}
  </div>`

/**
 * Add on a connection you don't have: Requested once you asked. An admin's goes to its page, where they give themselves
 * access; a member's opens the request window (addDialog), or the page without JavaScript.
 */
export const addAction = (
  v: ConnectionView,
  href: string,
  admin: boolean,
  kind: "btn-primary" | "btn-secondary",
): SafeHtml => {
  if (v.asked !== undefined) return html`<span class="requested">Requested</span>`

  const label = connectionLabel(v.connection)
  const reads = v.tools.filter((t) => t.readOnly)
  const changes = v.tools.filter((t) => !t.readOnly)

  const asks = admin
    ? html``
    : html` data-add data-label="${label}" data-about="${aboutOf(v)}"
      data-read="${reads.length === 0 ? "" : upper(doing(reads))}"
      data-change="${changes.length === 0 ? "" : `Also ${doing(changes)}`}"`

  return html`<a class="btn ${kind} add" href="${href}" ${asks}>${icon("plus")}Add</a>`
}

/** What Add opens: how much to ask for, and why. BROWSE_SCRIPT fills it from the card or the page. */
export const addDialog = (formToken: string, back: Readonly<Record<string, string>>): SafeHtml =>
  html`<dialog class="sheet overlay adddlg" id="add" aria-labelledby="add-title">
    ${form(
      "mine/ask",
      formToken,
      { connection: "", ...back },
      html`<div class="add-head">
          <span class="add-mark"></span>
          <div>
            ${headingHtml("h2", "Add", sub(""), { id: "add-title", cls: "small add-about" })}
          </div>
        </div>
        <div class="levels">
          <label class="level"
            ><input type="radio" name="want" value="read" checked /><span
              ><b>Read only</b><span class="small add-read"></span></span></label
          ><label class="level add-all"
            ><input type="radio" name="want" value="all" /><span
              ><b>Read and edit</b><span class="small add-change"></span></span
          ></label>
        </div>
        <textarea
          class="input"
          name="note"
          rows="2"
          maxlength="${NOTE_MAX}"
          placeholder="Why do you need it? (optional)"
          aria-label="Why do you need it? (optional)"
        ></textarea>
        <div class="actions">
          <button type="button" class="btn btn-secondary" data-close>Cancel</button
          ><button type="submit" class="btn btn-primary">Send request</button>
        </div>`,
      "addform",
    )}
  </dialog>`
