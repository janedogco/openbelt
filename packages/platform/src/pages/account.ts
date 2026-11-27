import devicesScriptSource from "../client/pages-devices.browser.js" with { type: "text" }
import { colorOfName } from "../colors.ts"
import { DESKTOP_DOWNLOAD_ROUTE } from "../desktop-download.ts"
import { type Device, type DeviceInstall, DEVICE_ONLINE_MS } from "../devices.ts"
import {
  avatarEdit,
  headingHtml,
  icon,
  personHref,
  personMenu,
  realName,
  sub,
  type Top,
  viewerAvatar,
  type You,
} from "../home.ts"
import { html, rawHtml, type SafeHtml } from "../html.ts"
import type { SettingsAction } from "../model.ts"
import { frame } from "./layout.ts"
import { agentMarkHtml, ago, crumbs, form, noticeHtml } from "./shared.ts"
import type { AiConnectView, AiSummary, DevicesData, SettingsTop } from "./types.ts"

const YOU_CSS = `
.you-list .setting { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--openbelt-space-md); min-height: 56px; }
.you-list .v { color: var(--openbelt-color-muted); text-align: right; overflow-wrap: anywhere; }
.you-list .avatar-wrap .avatar { --size: 40px; font-size: 14px; }
.you-list .gline { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; }
.you-list { margin-top: var(--openbelt-space-lg); }
.you-list:focus { outline: none; }
.you-list .conn > div { display: grid; gap: 2px; }
.you-list .theme-cards-row { display: block; padding-top: 14px; padding-bottom: 16px; }
.theme-cards-head { margin-bottom: 12px; }
.theme-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.theme-card { display: grid; gap: 8px; padding: 8px; border: 1.5px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); font-weight: 500; text-align: left; cursor: pointer; transition: border-color var(--openbelt-duration) var(--openbelt-ease), background-color var(--openbelt-duration) var(--openbelt-ease); }
.theme-card:hover { border-color: var(--openbelt-color-muted); }
.theme-card[aria-pressed="true"] { border-color: var(--openbelt-color-action); background: var(--openbelt-color-neutral); }
.theme-card-preview { position: relative; height: 62px; border-radius: 6px; overflow: hidden; border: 1px solid rgb(128 128 128 / 0.22); display: grid; grid-template-columns: 28% 72%; }
.tc-light { background: #f4f2ee; }
.tc-light .tc-sb { padding: 6px 5px; display: grid; gap: 4px; align-content: start; }
.tc-light .tc-cv { margin: 3px 3px 3px 0; border-radius: 4px; background: #fffefb; padding: 6px; display: grid; gap: 4px; align-content: start; }
.tc-light .tc-bar { height: 5px; border-radius: 3px; background: #dedad2; }
.tc-light .tc-bar.acc { width: 55%; background: #e8590c; }
.tc-light .tc-card { height: 22px; border-radius: 4px; background: #f5f3ef; border: 1px solid #e6e2da; }
.tc-dark { background: #171614; }
.tc-dark .tc-sb { padding: 6px 5px; display: grid; gap: 4px; align-content: start; }
.tc-dark .tc-cv { margin: 3px 3px 3px 0; border-radius: 4px; background: #0c0b0a; padding: 6px; display: grid; gap: 4px; align-content: start; }
.tc-dark .tc-bar { height: 5px; border-radius: 3px; background: #302e2a; }
.tc-dark .tc-bar.acc { width: 55%; background: #ff6b2b; }
.tc-dark .tc-card { height: 22px; border-radius: 4px; background: #181715; border: 1px solid #2b2926; }
.tc-sys { grid-template-columns: 50% 50%; }
.tc-sys-half { display: grid; grid-template-columns: 36% 64%; height: 100%; }
.tc-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.tc-foot .tc-dot { width: 14px; height: 14px; border-radius: 50%; corner-shape: round; border: 1.5px solid var(--openbelt-color-border); display: inline-grid; place-items: center; flex: none; }
.theme-card[aria-pressed="true"] .tc-dot { border-color: var(--openbelt-color-action); background: var(--openbelt-color-action); }
.theme-card[aria-pressed="true"] .tc-dot::after { content: ""; width: 5px; height: 5px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-on-action); }
.theme-cards-row [data-theme-status] { display: block; margin-top: 8px; color: var(--openbelt-color-error); }
.theme-cards-row [data-theme-status]:empty { display: none; }
.you-out { margin: var(--openbelt-space-lg) 0 0; }
@media (max-width: 600px) {
  .theme-cards { gap: 8px; }
  .theme-card { padding: 6px; gap: 6px; }
  .theme-card-preview { height: 40px; }
}
`

const APPEARANCE_CARDS: SafeHtml = html`<div class="setting theme-cards-row">
  <div class="theme-cards-head"><b>Appearance</b></div>
  <div class="theme-cards" role="group" aria-label="Appearance">
    <button type="button" class="theme-card" data-theme-choice="system" aria-pressed="false">
      <span class="theme-card-preview tc-sys" aria-hidden="true"
        ><span class="tc-sys-half tc-light"
          ><span class="tc-sb"><span class="tc-bar acc"></span><span class="tc-bar"></span></span
          ><span class="tc-cv"
            ><span class="tc-bar"></span><span class="tc-card"></span></span></span
        ><span class="tc-sys-half tc-dark"
          ><span class="tc-sb"><span class="tc-bar acc"></span><span class="tc-bar"></span></span
          ><span class="tc-cv"
            ><span class="tc-bar"></span><span class="tc-card"></span></span></span></span
      ><span class="tc-foot"><span>System</span><span class="tc-dot"></span></span></button
    ><button type="button" class="theme-card" data-theme-choice="light" aria-pressed="false">
      <span class="theme-card-preview tc-light" aria-hidden="true"
        ><span class="tc-sb"
          ><span class="tc-bar acc"></span><span class="tc-bar"></span
          ><span class="tc-bar"></span></span
        ><span class="tc-cv"><span class="tc-bar"></span><span class="tc-card"></span></span></span
      ><span class="tc-foot"><span>Light</span><span class="tc-dot"></span></span></button
    ><button type="button" class="theme-card" data-theme-choice="dark" aria-pressed="false">
      <span class="theme-card-preview tc-dark" aria-hidden="true"
        ><span class="tc-sb"
          ><span class="tc-bar acc"></span><span class="tc-bar"></span
          ><span class="tc-bar"></span></span
        ><span class="tc-cv"><span class="tc-bar"></span><span class="tc-card"></span></span></span
      ><span class="tc-foot"><span>Dark</span><span class="tc-dot"></span></span>
    </button>
  </div>
  <span class="small" data-theme-status></span>
</div>`

/** One row of You: a label (and a line under it), and its value on the right. */
const youLine = (label: string, value: SafeHtml, said = ""): SafeHtml =>
  html`<div class="setting">
    <div class="conn">
      <div><b>${label}</b>${said === "" ? "" : html`<span class="small">${said}</span>`}</div>
    </div>
    ${value}
  </div>`

const AI_CONNECT_CSS = `
#ai-account { gap: var(--openbelt-space-sm); }
#ai-account .row { gap: var(--openbelt-space-sm) var(--openbelt-space-md); }
#ai-account .agent-mark { --size: 36px; }
#ai-account .acts { flex: none; display: flex; align-items: center; gap: var(--openbelt-space-xs); }
#manual .cb { display: flex; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-sm); max-width: 560px; }
#manual .cb .input { flex: 1; min-width: 0; }
@media (max-width: 560px) {
  #ai-account .row { flex-wrap: wrap; }
  #ai-account .row > .about { flex: 1 1 calc(100% - 52px); }
  #ai-account .acts { width: 100%; }
  #ai-account .acts .btn { flex: 1; justify-content: center; }
  #manual .cb { flex-direction: column; }
}
`

/**
 * You: your picture (to change), name, email, role, groups, AI provider and appearance in one list, Sign out under it. An admin's groups
 * change on their page in People.
 */
const youList = (
  person: NonNullable<Top["viewer"]>,
  you: You,
  signOut: boolean,
  ai: AiSummary | null,
): SafeHtml => {
  const named = realName(person)

  const groups =
    you.groups.length === 0
      ? html`<span class="v">None</span>`
      : you.groups.map((g) => html`<span class="gchip">${g}</span>`)

  const aiRow =
    ai === null
      ? ""
      : youLine(
          "AI",
          html`<span class="gline"
            ><span class="v"
              >${
                ai.connected
                  ? `ChatGPT (${ai.chatgptEmail ?? "connected"})`
                  : ai.apiKeyConfigured
                    ? "Server API key"
                    : "Not connected"
              }</span
            ><a href="/_ai/connect">${ai.connected ? "Manage" : "Connect"}</a></span
          >`,
          "Personal ChatGPT account for AI apps",
        )

  const rows = html`${youLine(
    "Picture",
    avatarEdit(
      viewerAvatar(person),
      person.avatar !== null && person.avatar !== undefined,
      you.formToken,
      "/settings",
    ),
  )}${named === null ? "" : youLine("Name", html`<span class="v">${named}</span>`)}${youLine(
    "Email",
    html`<span class="v">${person.email}</span>`,
  )}${youLine(
    "Role",
    html`<span class="v">${you.role === "admin" ? "Admin" : "Member"}</span>`,
    you.role === "admin" ? "Another admin can change it" : "An admin can change it",
  )}${youLine(
    "Groups",
    html`<span class="gline"
      >${groups}${you.role === "admin" ? html`<a href="${personHref(person.email)}">Change</a>` : ""}</span
    >`,
  )}${aiRow}${APPEARANCE_CARDS}`

  return html`<section id="you-list" class="you-list" tabindex="-1" aria-label="You">
      <div class="list">${rows}</div>
    </section>
    ${
      signOut
        ? html`<form class="you-out" method="post" action="/signout">
            <button class="btn btn-secondary" type="submit">${icon("logOut")}Sign out</button>
          </form>`
        : ""
    }`
}

/** Settings' two tabs for a signed-in member: You, and Devices (their computers that run OpenBelt Desktop). */
const settingsTabs = (here: "you" | "devices"): SafeHtml =>
  html`<nav class="tabs st-tabs" aria-label="Settings">
    <a href="/settings" ${here === "you" ? html` aria-current="page"` : ""}>You</a
    ><a href="/settings/devices" ${here === "devices" ? html` aria-current="page"` : ""}>Devices</a>
  </nav>`

const DEVICES_CSS = `
.st-tabs { margin-top: var(--openbelt-space-md); }
.you-list.dv-list { display: grid; gap: var(--openbelt-space-md); margin-top: var(--openbelt-space-md); }
.dv-list .list { margin: 0; }
.dv-list .setting { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: var(--openbelt-space-md); min-height: 56px; }
.dv-list .dv-head { background: var(--openbelt-color-subtle); }
.dv-list .t { display: grid; gap: 2px; min-width: 0; }
.dv-list .t b { font-weight: 550; overflow-wrap: anywhere; }
.dv-list .t .small { color: var(--openbelt-color-muted); display: inline-flex; align-items: center; gap: 6px; }
.dv-ic { display: inline-grid; place-items: center; width: 40px; height: 40px; border-radius: 10px; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
.dv-ic .icon { width: 20px; height: 20px; }
.dv-list .app-tile { --size: 32px; }
.dv-dot { width: 7px; height: 7px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-success); flex: none; }
.dv-dot.off { background: var(--openbelt-color-border-strong); }
.dv-act { display: inline-flex; gap: 8px; align-items: center; justify-content: flex-end; }
.dv-act form { margin: 0; }
.dv-foot { margin: var(--openbelt-space-xs) 0 0; }
.dv-pop { margin: 0; inset: auto; width: 300px; max-width: calc(100vw - 32px); max-height: min(420px, 70vh); overflow: auto; padding: 6px; border: 1px solid var(--openbelt-color-border-strong); border-radius: 12px; background: var(--openbelt-color-surface); color: var(--openbelt-color-primary); box-shadow: 0 12px 32px rgb(0 0 0 / 0.28); }
.dv-pop:popover-open { display: grid; gap: 2px; }
.dv-pop .dv-find { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 10px; margin-bottom: 4px; border-radius: 8px; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); }
.dv-pop .dv-find .icon { width: 15px; height: 15px; flex: none; }
.dv-pop .dv-find input { flex: 1; min-width: 0; border: 0; background: none; color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); outline: none; }
.dv-pop form { margin: 0; }
.dv-pop .it { display: flex; width: 100%; align-items: center; gap: 10px; padding: 7px 8px; border: 0; border-radius: 8px; background: none; color: inherit; font: var(--openbelt-type-label); text-align: left; cursor: pointer; }
.dv-pop .it:hover, .dv-pop .it:focus-visible { background: var(--openbelt-color-subtle); outline: none; }
.dv-pop .it:active { transform: translateY(1px); }
.dv-pop .it[aria-busy="true"] { opacity: 0.6; pointer-events: none; }
.dv-pop .it .app-tile { --size: 22px; border-radius: 6px; }
.dv-pop .it .grow { flex: 1; overflow-wrap: anywhere; }
.dv-pop .it .small { color: var(--openbelt-color-muted); font-weight: 400; }
.dv-pop .it.danger { color: var(--openbelt-color-error); }
.dv-pop hr { margin: 6px 4px; border: 0; border-top: 1px solid var(--openbelt-color-border); }
.dv-pop .dv-empty { padding: 7px 8px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
@media (max-width: 600px) {
  .dv-list .dv-head .dv-ic { display: none; }
  .dv-list .setting.dv-head { grid-template-columns: minmax(0, 1fr) auto; }
  .dv-list .setting.dv-get { grid-template-columns: auto minmax(0, 1fr); align-items: start; }
  .dv-list .setting.dv-get .dv-act { grid-column: 1 / -1; justify-content: flex-start; }
  .dv-list .setting { gap: var(--openbelt-space-sm); }
}
`

const PLATFORMS = new Map([
  ["darwin", "macOS"],
  ["linux", "Linux"],
  ["win32", "Windows"],
])

const devicesList = (data: DevicesData, now = Date.now()): SafeHtml => {
  const apps = new Map(data.apps.map((a) => [a.name, a]))

  const tile = (name: string): SafeHtml => {
    const a = apps.get(name)

    return html`<span
      class="app-tile"
      style="--tile:${a?.color ?? colorOfName(name)}"
      aria-hidden="true"
      >${a?.icon !== null && a?.icon !== undefined ? rawHtml(a.icon) : name.charAt(0)}</span
    >`
  }

  const post = (
    fields: Readonly<Record<string, string>>,
    action: SettingsAction,
    inner: SafeHtml,
  ) => form(action, data.formToken, fields, inner, "")

  const card = (d: Device): SafeHtml => {
    const online = now - new Date(d.seen).getTime() < DEVICE_ONLINE_MS
    const os = PLATFORMS.get(d.platform) ?? d.platform
    const has = new Set(d.installs.map((i) => i.app))
    const pop = `dv-add-${d.id}`
    const addable = data.apps.filter((a) => !has.has(a.name))

    const items = addable.map((a) =>
      post(
        { device: d.id, app: a.name, want: "1" },
        "devices/want",
        html`<button class="it" type="submit" data-name="${a.name.toLowerCase()}">
          ${tile(a.name)}<span class="grow">${a.name}</span><span class="small">Install</span>
        </button>`,
      ),
    )

    const menu = html`<div class="dv-pop" id="${pop}" popover>
      ${
        addable.length > 6
          ? html`<label class="dv-find"
              >${icon("search")}<input
                type="search"
                placeholder="Find an app"
                autocomplete="off"
                aria-label="Find an app"
            /></label>`
          : ""
      }${items.length === 0 ? html`<p class="dv-empty">Every app is on it.</p>` : items}
      <hr />
      ${post(
        { device: d.id },
        "devices/forget",
        html`<button class="it danger" type="submit">
          <span class="grow">Forget this computer</span>
        </button>`,
      )}
    </div>`

    const row = (i: DeviceInstall): SafeHtml => {
      const installed = i.state === "installed"
      const said = !i.want ? "Removing…" : installed ? "" : `Approve on ${d.name}`

      const right = !i.want
        ? html``
        : post(
            { device: d.id, app: i.app, want: "0" },
            "devices/want",
            html`<button class="btn ${installed ? "btn-secondary" : "btn-ghost"}" type="submit">
              ${installed ? "Remove" : "Cancel"}
            </button>`,
          )

      return html`<div
        class="setting"
        ${
          !i.want || !installed
            ? html` data-pending="1" data-pending-app="${i.app}"
              data-pending-want="${i.want ? "1" : "0"}"`
            : ""
        }
      >
        ${tile(i.app)}
        <div class="t">
          <b>${i.app}</b>${said === "" ? "" : html`<span class="small">${said}</span>`}
        </div>
        <span class="dv-act">${right}</span>
      </div>`
    }

    return html`<div class="list" data-device="${d.id}">
      <div class="setting dv-head">
        <span class="dv-ic">${icon(d.platform === "darwin" ? "laptop" : "monitor")}</span>
        <div class="t">
          <b>${d.name}</b
          ><span class="small"
            ><span class="dv-dot${online ? "" : " off"}"></span>${os} ·
            ${online ? "Online" : `Last seen ${ago(d.seen, now)}`}</span
          >
        </div>
        <span class="dv-act"
          ><button
            class="btn btn-secondary"
            type="button"
            popovertarget="${pop}"
            aria-haspopup="menu"
          >
            ${icon("plus")}Add app</button
          >${menu}</span
        >
      </div>
      ${d.installs.map(row)}
    </div>`
  }

  return html`<section
    id="devices"
    class="dv-list you-list"
    aria-label="Devices"
    data-form="${data.formToken}"
  >
    ${
      data.devices.length === 0
        ? html`<div class="list">
            <div class="setting dv-get">
              <span class="dv-ic">${icon("laptop")}</span>
              <div class="t">
                <b>OpenBelt Desktop</b
                ><span class="small">Install apps on your Mac (Apple Silicon)</span>
              </div>
              <span class="dv-act"
                ><a class="btn btn-primary" href="${DESKTOP_DOWNLOAD_ROUTE}"
                  >${icon("download")}Download for Mac</a
                ></span
              >
            </div>
          </div>`
        : html`${data.devices.map(card)}
            <div class="dv-foot">
              <a class="btn btn-secondary" href="${DESKTOP_DOWNLOAD_ROUTE}"
                >${icon("download")}Download for Mac</a
              >
            </div>`
    }
  </section>`
}

/** Settings › Devices (/settings/devices): a card per computer, with its apps (Remove, or waiting for approval there) and Add app. */
export const devicesSettingsPage = (
  workspace: string,
  top: SettingsTop,
  admin: boolean,
  data: DevicesData,
) =>
  frame({
    title: `Devices · ${workspace} · OpenBelt`,
    css: `${YOU_CSS}${DEVICES_CSS}`,
    top,
    workspace,
    nav: admin ? "admin" : "member",
    here: "you",
    body: html`<div class="top"><div class="head">${headingHtml("h1", "Settings")}</div></div>
      ${settingsTabs("devices")}${devicesList(data)}`,
    address: "",
    script: devicesScriptSource,
  })

/**
 * Settings (/settings), which Settings in the person menu opens. Signed in, it is You (with visual Appearance cards);
 * signed out, it shows the guest menu card.
 */
export const settingsHomePage = (
  workspace: string,
  top: SettingsTop,
  admin: boolean,
  you: You | null,
  ai: AiSummary | null = null,
) =>
  frame({
    title: `Settings · ${workspace} · OpenBelt`,
    css: `${YOU_CSS}.st-tabs { margin-top: var(--openbelt-space-md); }`,
    top,
    workspace,
    nav: top.viewer === null || you === null ? "none" : admin ? "admin" : "member",
    here: "you",
    body:
      top.viewer === null || you === null
        ? html`<div class="top"><div class="head">${headingHtml("h1", "Settings")}</div></div>
            ${personMenu(null, top.signOut, "you", true)}`
        : html`<div class="top"><div class="head">${headingHtml("h1", "Settings")}</div></div>
            ${settingsTabs("you")}${youList(top.viewer, you, top.signOut, ai)}`,
    address: "",
    script: "",
  })

/** Personal AI provider settings (/_ai/connect): Sign in with ChatGPT, callback paste fallback, and disconnect. */
export const aiConnectPage = (
  workspace: string,
  top: SettingsTop,
  admin: boolean,
  view: AiConnectView,
) => {
  const banners = html`${view.notice === "" ? "" : noticeHtml(true, html`<p>${view.notice}</p>`)}${view.error === "" ? "" : noticeHtml(false, html`<p>${view.error}</p>`)}`

  const where = view.app !== "" ? view.app : workspace

  // One account row, as a connection's sign-in: the mark, who it is (or isn't), and its action at the end.
  const said = !view.ok
    ? `Sign in to ${workspace} to connect your account`
    : view.connected
      ? `Signed in as ${view.chatgptEmail ?? "a ChatGPT user"}`
      : view.apiKeyConfigured
        ? `Not connected. ${where} uses the server's API key until you do.`
        : `Not connected. Use your own subscription in ${where}.`

  const acts = !view.ok
    ? html``
    : view.connected
      ? html`<div class="acts">
          <a class="btn btn-ghost" href="${view.manageUrl}" target="_blank" rel="noopener"
            >Usage${icon("externalLink")}</a
          ><button class="btn btn-secondary" type="button" id="disconnect">Disconnect</button>
        </div>`
      : html`<div class="acts">
          <button class="btn btn-primary" type="button" id="start">Sign in with ChatGPT</button>
        </div>`

  const manual =
    !view.ok || view.connected
      ? html``
      : html`<details class="names" id="manual">
          <summary>Paste callback URL</summary>
          <div class="cb">
            <input
              class="input"
              id="cbUrl"
              type="url"
              aria-label="Callback URL"
              placeholder="http://127.0.0.1:…/auth/callback?code=…"
            /><button class="btn btn-secondary" type="button" id="finish">Complete sign-in</button>
          </div>
        </details>`

  const cardBody = html`<div class="list">
      <div class="row">
        ${agentMarkHtml("chatgpt", icon("bot"))}
        <div class="about"><b>ChatGPT</b><span class="small">${said}</span></div>
        ${acts}
      </div>
    </div>
    ${manual}`

  const script = `
{
  const host = document.getElementById("ai-status")
  const formToken = ${JSON.stringify(view.formToken)}
  const show = (text, err) => {
    if (!host) return
    const box = document.createElement("div")
    box.className = "notice " + (err ? "notice-error" : "notice-success")
    box.setAttribute("role", "status")
    const wrap = document.createElement("div")
    const p = document.createElement("p")
    p.textContent = text
    wrap.appendChild(p)
    box.appendChild(wrap)
    host.replaceChildren(box)
  }
  document.getElementById("start")?.addEventListener("click", async () => {
    const res = await fetch("/_ai/connect/start?return=" + encodeURIComponent(${JSON.stringify(view.returnTo)}), { method: "POST", headers: { "x-openbelt-form": formToken } })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return show(data.error || "Could not start sign-in", true)
    if (data.loopback && data.loopback.startsWith(location.origin)) {
      location.href = data.authorizeUrl
    } else {
      window.open(data.authorizeUrl, "_blank", "noopener")
      const det = document.getElementById("manual")
      if (det) det.open = true
      show("Opened ChatGPT sign-in in a new tab. After approving, paste the callback URL below.", false)
    }
  })
  document.getElementById("finish")?.addEventListener("click", async () => {
    const input = document.getElementById("cbUrl")
    const val = input && "value" in input ? String(input.value) : ""
    const res = await fetch("/_ai/connect/finish", { method: "POST", headers: { "content-type": "application/json", "x-openbelt-form": formToken }, body: JSON.stringify({ callbackUrl: val }) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return show(data.error || "Sign-in failed", true)
    location.href = data.returnTo || "/_ai/connect?notice=ChatGPT+connected"
  })
  document.getElementById("disconnect")?.addEventListener("click", async () => {
    await fetch("/_ai/connect/disconnect", { method: "POST", headers: { "x-openbelt-form": formToken } })
    location.reload()
  })
}`

  return frame({
    title: `AI · ${workspace} · OpenBelt`,
    css: AI_CONNECT_CSS,
    top,
    workspace,
    nav: top.viewer === null || !view.ok ? "none" : admin ? "admin" : "member",
    here: "you",
    body: html`<div class="top">
        ${crumbs([
          ["Settings", "/settings"],
          ["AI", null],
        ])}
        <div class="head head-act">
          <div>${headingHtml("h1", "AI", sub("Your own ChatGPT account, private to you."))}</div>
          ${view.connected && view.returnTo !== "/_ai/connect" ? html`<a class="btn btn-primary" href="${view.returnTo}">Return to app</a>` : ""}
        </div>
        ${banners}
        <div id="ai-status" aria-live="polite"></div>
      </div>
      <section id="ai-account">${cardBody}</section>`,
    address: "",
    script,
  })
}
