import { ago, appLabelOf, appTileOf, day, errorsOf, esc, valueOf } from "./state.js"

/**
 * @typedef {import("./state.js").LocalHost} LocalHost
 * @typedef {import("./state.js").PanelContext} PanelContext
 */

/**
 * @param {PanelContext} ctx
 * @param {{ id: string; icon: string; title: string }} p
 */
const row = (ctx, p) =>
  '<button class="row" data-act="go" data-page="' +
  p.id +
  '">' +
  ctx.icons[p.icon] +
  '<span class="l">' +
  p.title +
  '</span><span class="v' +
  (p.id === "logs" && errorsOf(ctx.state) ? " warn" : "") +
  '">' +
  valueOf(ctx.state, p.id) +
  "</span>" +
  ctx.chev +
  "</button>"

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
const prefsRows = (ctx, d) => {
  const S = ctx.state
  const I = ctx.icons
  const rows = []
  const n = S.notify

  if (n) {
    const sub = n.blocked ? "Blocked in this browser's settings" : n.on ? "On for this device" : ""

    const label = sub
      ? '<span class="l one"><span class="tt">Notifications</span><span class="sub">' +
        sub +
        "</span></span>"
      : '<span class="l">Notifications</span>'

    rows.push(
      '<div class="row">' +
        I.bell +
        label +
        '<button class="switch' +
        (S.notifying ? " busy" : "") +
        '" role="switch" data-act="notify" aria-checked="' +
        n.on +
        '" aria-label="Notifications from ' +
        esc(appLabelOf(ctx)) +
        '"' +
        (S.notifying || n.blocked ? " disabled" : "") +
        "></button></div>",
    )
  }

  if (typeof d.autoUpdate === "boolean") {
    const active = d.autoUpdate

    rows.push(
      '<div class="row">' +
        I.refresh +
        '<span class="l">Auto-update</span><button class="switch' +
        (S.updating ? " busy" : "") +
        '" role="switch" data-act="auto-update" aria-checked="' +
        active +
        '" aria-label="Auto-update ' +
        esc(appLabelOf(ctx)) +
        '"' +
        (S.updating ? " disabled" : "") +
        "></button></div>",
    )
  }

  return rows.join("")
}

/** @param {PanelContext} ctx */
export const renderRoot = (ctx) => {
  const S = ctx.state
  const I = ctx.icons
  const TITLES = ctx.titles
  const d = S.data

  const status = d
    ? d.live
      ? '<span class="okdot"></span>Live ' + esc(ago(d.live.at))
      : "Not live yet"
    : S.error
      ? ""
      : "Loading"

  const label = appLabelOf(ctx)

  const head =
    '<button class="headcard" data-act="go" data-page="about" aria-label="About ' +
    esc(label) +
    '">' +
    appTileOf(ctx) +
    '<span class="l"><span class="t">' +
    esc(label) +
    '</span><span class="s">' +
    status +
    "</span></span></button>"

  let body = '<p class="note">Loading</p>'

  if (S.error) {
    body = '<p class="note error">' + esc(S.error) + "</p>"
  } else if (d) {
    const from = d.remixedFrom
      ? '<a class="row" href="' +
        esc(d.remixedFrom.url) +
        '">' +
        I.remix +
        '<span class="l">Remixed from</span><span class="v">' +
        esc(d.remixedFrom.app + (d.remixedFrom.by ? " by " + d.remixedFrom.by : "")) +
        "</span>" +
        ctx.chev +
        "</a>"
      : ""

    const remixes =
      d.remixes && d.remixes.count > 0 && TITLES.remixes ? row(ctx, TITLES.remixes) : ""

    const rows =
      (ctx.manage ? ["stats", "logs", "data", "history"] : [])
        .map((id) => (TITLES[id] ? row(ctx, TITLES[id]) : ""))
        .join("") +
      from +
      remixes

    const device =
      '<div class="list">' +
      (TITLES.devices ? row(ctx, TITLES.devices) : "") +
      prefsRows(ctx, d) +
      "</div>"

    body =
      (rows ? '<div class="list">' + rows + "</div>" : "") +
      '<div class="gapped">' +
      device +
      "</div>"
  }

  return (
    '<div class="page"><div class="ph">' +
    head +
    ctx.close +
    '</div><div class="pb">' +
    body +
    "</div></div>"
  )
}

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
export const renderAbout = (ctx, d) => {
  const live = d.live

  return (
    (d.description
      ? "<p>" + esc(d.description) + "</p>"
      : '<p class="note">No description yet.</p>') +
    '<dl class="kv">' +
    (d.title
      ? '<dt>Address</dt><dd><span class="mono">/a/' + esc(ctx.config.app) + "</span></dd>"
      : "") +
    "<dt>Owner</dt><dd>" +
    esc(d.owner.name || d.owner.email) +
    (d.owner.name
      ? '<span class="note" style="display:block;padding:0">' + esc(d.owner.email) + "</span>"
      : "") +
    "</dd>" +
    "<dt>Live version</dt><dd>" +
    (live
      ? '<span class="mono">' + esc(live.version) + '</span> <span class="pill live">Live</span>'
      : "Not live yet") +
    "</dd>" +
    (live ? "<dt>Went live</dt><dd>" + esc(ago(live.at)) + "</dd>" : "") +
    "<dt>Created</dt><dd>" +
    esc(day(d.created)) +
    "</dd></dl>"
  )
}

/**
 * Where this app is: this browser (its installer, as before) and each of the viewer's computers that run OpenBelt Desktop, which
 * install or remove it when asked (Settings › Devices, for this one app). The computer approves an install itself.
 * @param {PanelContext} ctx
 * @param {any} d
 * @param {LocalHost | null | false} localHost
 */
export const renderDevices = (ctx, d, localHost) => {
  const S = ctx.state
  const I = ctx.icons
  const mobile = ctx.mobile

  const browser =
    '<div class="row">' +
    I.globe +
    '<span class="l">' +
    (mobile ? "This phone" : "This browser") +
    '</span><button class="btn ' +
    (S.installed ? "btn-secondary" : "btn-primary") +
    " dbtn" +
    (S.installing ? " busy" : "") +
    '" data-act="install"' +
    (S.installing || S.installed ? " disabled" : "") +
    ">" +
    (S.installed ? "Installed" : S.installing ? "Opening\u2026" : mobile ? "Add" : "Install") +
    "</button></div>"

  const computers = d.devices
    .map(
      (
        /** @type {{ id: string; name: string; platform: string; online: boolean; install: { want: boolean; state: string } | null }} */ c,
      ) => {
        const i = c.install
        const busy = S.busy === "device:" + c.id
        const installingHere = S.installingDevice === c.id

        const failedHere = S.failedDevice === c.id && (!i || (i.want && i.state === "waiting"))

        const sub = installingHere
          ? "Installing\u2026"
          : failedHere
            ? "Desktop didn't answer"
            : !i
              ? c.online
                ? "Online"
                : "Offline"
              : !i.want
                ? "Removing\u2026"
                : i.state === "installed"
                  ? "Installed"
                  : "Approve on " + esc(c.name)

        /** @type {[string, boolean, string] | null} */
        const ask = installingHere
          ? [
              '<span class="dspin" aria-hidden="true"></span>Installing',
              true,
              "btn-secondary loading",
            ]
          : failedHere
            ? ["Retry", true, "btn-secondary"]
            : !i
              ? ["Install", true, "btn-secondary"]
              : !i.want
                ? null
                : i.state === "installed"
                  ? ["Remove", false, "btn-secondary"]
                  : ["Cancel", false, "btn-ghost"]

        const label = installingHere && ask ? ask[0] : busy ? "Saving\u2026" : ask ? ask[0] : ""

        const button =
          ask === null
            ? ""
            : '<button class="btn ' +
              ask[2] +
              " dbtn" +
              (busy && !installingHere ? " busy" : "") +
              '" data-act="device" data-id="' +
              esc(c.id) +
              '" data-want="' +
              ask[1] +
              '"' +
              (S.busy || installingHere ? " disabled" : "") +
              ">" +
              label +
              "</button>"

        return (
          '<div class="row">' +
          (c.platform === "darwin" ? I.laptop : I.monitor) +
          '<span class="l one"><span class="tt">' +
          esc(c.name) +
          '</span><span class="sub' +
          (failedHere ? " err" : "") +
          '">' +
          sub +
          "</span></span>" +
          button +
          "</div>"
        )
      },
    )
    .join("")

  const lh = localHost || null

  const localRegistered = Boolean(
    lh && d.devices.some((/** @type {{ id: string }} */ c) => c.id === lh.device),
  )

  const localInstalling = Boolean(lh && S.installingDevice === lh.device)
  const localFailed = Boolean(lh && S.failedDevice === lh.device)

  const localRow =
    lh && !localRegistered && !mobile
      ? '<div class="row" data-local-device="' +
        esc(lh.device) +
        '">' +
        (lh.platform === "darwin" ? I.laptop : I.monitor) +
        '<span class="l one"><span class="tt">' +
        esc(lh.name) +
        '</span><span class="sub' +
        (localFailed ? " err" : "") +
        '">' +
        (localInstalling
          ? "Connecting\u2026"
          : localFailed
            ? "Desktop didn't answer"
            : "This computer") +
        '</span></span><button class="btn ' +
        (localInstalling ? "btn-secondary loading" : "btn-secondary") +
        ' dbtn" data-act="connect-install"' +
        (S.busy || localInstalling ? " disabled" : "") +
        ">" +
        (localInstalling
          ? '<span class="dspin" aria-hidden="true"></span>Installing'
          : localFailed
            ? "Retry"
            : "Install") +
        "</button></div>"
      : ""

  const desktopRow =
    d.devices.length === 0 && !lh && !mobile
      ? '<div class="row">' +
        I.laptop +
        '<span class="l one"><span class="tt">OpenBelt Desktop</span><span class="sub">macOS \u00b7 Apple Silicon</span></span>' +
        '<a class="btn btn-secondary dbtn" href="/_desktop/download">Download</a>' +
        "</div>"
      : ""

  const none =
    d.devices.length === 0 && mobile ? '<p class="note">No computers connected yet.</p>' : ""

  return (
    '<div class="list">' +
    browser +
    computers +
    localRow +
    desktopRow +
    "</div>" +
    none +
    (S.saveError ? '<p class="note error">' + esc(S.saveError) + "</p>" : "") +
    '<a class="textbtn" href="/settings/devices">' +
    I.settings +
    "All devices in Settings</a>"
  )
}

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
export const renderRemixes = (ctx, d) => {
  const hidden = d.remixes.looked - d.remixes.shown.length
  const older = d.remixes.count - d.remixes.looked

  const rows = d.remixes.shown
    .map(
      (/** @type {{ url: string; app: string; by?: string; at: string }} */ r) =>
        '<a class="row" href="' +
        esc(r.url) +
        '"><span class="app-tile" style="--tile:var(--openbelt-color-muted)">' +
        esc(r.app.slice(0, 1)) +
        '</span><span class="l"><span class="t">' +
        esc(r.app) +
        '</span><span class="s">' +
        esc((r.by ? r.by + " \u00b7 " : "") + ago(r.at)) +
        "</span></span>" +
        ctx.chev +
        "</a>",
    )
    .join("")

  const notes = [
    hidden > 0
      ? rows
        ? hidden + " more " + (hidden === 1 ? "is" : "are") + " private."
        : hidden === 1
          ? "1 remix, and it is private."
          : hidden + " remixes, all private."
      : "",
    older > 0 ? older + " older " + (older === 1 ? "one is" : "ones are") + " not listed." : "",
  ]
    .filter(Boolean)
    .join(" ")

  return (
    (rows ? '<div class="rlist">' + rows + "</div>" : "") +
    (notes ? '<p class="note">' + notes + "</p>" : "")
  )
}
