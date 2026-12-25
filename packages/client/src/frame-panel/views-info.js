import { ago, appLabelOf, day, errorsOf, esc, valueOf } from "./state.js"

/**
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

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
const remixRows = (ctx, d) => {
  const I = ctx.icons
  const TITLES = ctx.titles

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

  const remixes = d.remixes && d.remixes.count > 0 && TITLES.remixes ? row(ctx, TITLES.remixes) : ""

  return from + remixes
}

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
export const launchAbout = (ctx, d) =>
  renderAbout(ctx, d) + '<div class="list">' + remixRows(ctx, d) + "</div>"

/**
 * @param {PanelContext} ctx
 */
export const launchSettings = (ctx) => {
  const rows = prefsRows(ctx, {})

  return (
    '<div class="list">' +
    (rows || '<div class="row">Notifications are unavailable in this browser.</div>') +
    "</div>"
  )
}

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
export const launchManage = (ctx, d) => {
  const access =
    '<button class="row" data-act="go" data-page="access">' +
    ctx.icons.users +
    '<span class="l">Access</span><span class="v">' +
    esc(ctx.viewMeta[d.view]?.title) +
    "</span>" +
    ctx.chev +
    "</button>"

  return (
    '<div class="list">' +
    access +
    ["stats", "history", "data", "logs"]
      .map((id) => (ctx.titles[id] ? row(ctx, ctx.titles[id]) : ""))
      .join("") +
    "</div>"
  )
}

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
const renderAbout = (ctx, d) => {
  const live = d.live

  return (
    (d.description
      ? "<p>" + esc(d.description) + "</p>"
      : '<p class="note">No description yet.</p>') +
    '<dl class="kv">' +
    (d.title ? '<dt>Address</dt><dd><span class="mono">' + esc(d.url) + "</span></dd>" : "") +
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
