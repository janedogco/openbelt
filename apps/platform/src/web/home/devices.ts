import { deviceTargets, type DeviceTarget, type DeviceApp } from "../../lib/device-apps.ts"
import { appTitleOf } from "@openbelt/model"
import { icon } from "./icons.ts"
import { html } from "../ui/html.ts"

export const formats = {
  widget: { title: "iPhone widget", plural: "iPhone widgets", glyph: "smartphone" },
  mac: { title: "Mac app", plural: "Mac apps", glyph: "laptop" },
  menubar: { title: "Menu bar", plural: "Menu bar", glyph: "panelTop" },
} as const

const button = (name: string, target: DeviceTarget, added: boolean, form: string, remove = false) =>
  html`<button
    type="button"
    class="${remove ? "btn btn-secondary" : "row device-choice"}"
    data-device-target="${target}"
    data-app="${name}"
    data-form="${form}"
    aria-pressed="${added ? "true" : "false"}"
    aria-label="${remove ? "Remove " + name : formats[target].title}"
  >
    ${remove ? "Remove" : html`${icon(formats[target].glyph)}<span>${formats[target].title}</span><span class="device-add">${icon("plus")}</span><span class="device-added">${icon("check")}Added</span>`}
  </button>`

const error = html`<p role="alert" hidden>Couldn't save. Refresh and try again.</p>`

export const appDevices = (
  name: string,
  form: string,
  choices: readonly { target: DeviceTarget; added: boolean }[],
) =>
  html`<button type="button" class="btn btn-ghost" data-act="go" data-page="install">
      ${icon("download")}Install${icon("chevronRight")}
    </button>
    <template data-install>
      <div data-device-group>
        ${choices.map(({ target, added }) => button(name, target, added, form))} ${error}
      </div>
    </template>`

export const deviceSettings = (
  apps: readonly DeviceApp[],
  form: string,
  available: readonly DeviceTarget[],
) =>
  html` <section class="you-list" data-device-list>
    <p>Save apps for each device. This list doesn't install apps or change your Home Screen.</p>
    ${deviceTargets
      .filter((t) => available.includes(t))
      .map((target) => {
        const items = apps.filter((app) => app.target === target)

        return html`<section data-device-group>
          <div class="device-heading">
            ${icon(formats[target].glyph)}
            <h2>${formats[target].plural}</h2>
            <span data-device-count>${items.length}</span>
            <a
              class="btn btn-secondary"
              href="/?filter=${target}"
              aria-label="Add to ${formats[target].plural}"
              >${icon("plus")}Add</a
            >
          </div>
          <p data-empty ${items.length ? "hidden" : ""}>No apps added yet.</p>
          <div class="list">
            ${items.map((app) => html`<div class="setting"><a href="/_apps/${app.name}">${appTitleOf(app.name, app.title)}</a>${button(app.name, target, true, form, true)}</div>`)}
          </div>
          ${error}
        </section>`
      })}
    ${available.length ? "" : html`<a class="btn btn-secondary" href="/">Browse apps</a>`}
  </section>`
