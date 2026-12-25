import { copyButton, esc, OPS } from "./state.js"

/**
 * @typedef {import("./state.js").PanelContext} PanelContext
 * @typedef {import("./state.js").PanelState} PanelState
 */

/**
 * @param {string} from
 * @param {string | null} to
 */
const confirmOf = (from, to) =>
  to === "public"
    ? "Make public"
    : to === "private"
      ? "Make private"
      : from === "public"
        ? "Turn off public link"
        : "Share with workspace"

const effectOf = () =>
  "Anyone can view this app and remix it: its code and the data visitors can read."

/** @param {any} d */
const exposed = (d) => {
  const block = d.details.public || {}

  const n =
    Object.values(block.collections || {}).reduce(
      (sum, /** @type {any} */ ops) => sum + ops.length,
      0,
    ) + Object.keys(block.functions || {}).length

  return n === 0 ? "Pages only" : n + (n === 1 ? " thing" : " things")
}

/**
 * What visitors may do: the live block, or the one being chosen before Make public.
 * @param {PanelState} S
 */
const blockOf = (S) => (S.pending === "public" && S.offered) || S.data.details.public || {}

/** @param {Array<string>} labels */
const listed = (labels) =>
  labels.length < 2 ? labels.join("") : labels.slice(0, -1).join(", ") + " and " + labels.at(-1)

/**
 * Each collection's Read, Add, Edit and Delete, and each function, as visitors may use them.
 * @param {PanelContext} ctx
 * @param {any} d
 */
const usable = (ctx, d) => {
  const S = ctx.state
  const I = ctx.icons
  const block = blockOf(S)

  const collections = d.details.collections
    .map((/** @type {{ name: string; refusesVisitors?: Array<string> }} */ c) => {
      const has = (block.collections && block.collections[c.name]) || []

      const refused = OPS.filter(
        ([op = ""]) => has.includes(op) && (c.refusesVisitors || []).includes(op),
      ).map(([, label = ""]) => label)

      return (
        '<div class="row visit">' +
        I.data +
        '<span class="l mono">' +
        esc(c.name) +
        '</span><div class="ops">' +
        OPS.map(
          ([op, label]) =>
            '<button class="op' +
            (S.busy === "op:" + c.name + ":" + op ? " busy" : "") +
            '" data-act="op" data-c="' +
            esc(c.name) +
            '" data-op="' +
            op +
            '" aria-pressed="' +
            has.includes(op) +
            '"' +
            (S.saving ? " disabled" : "") +
            ">" +
            label +
            "</button>",
        ).join("") +
        "</div>" +
        (refused.length > 0
          ? '<p class="note warn">This app\'s rules still refuse visitors: ' +
            listed(refused) +
            "</p>"
          : "") +
        "</div>"
      )
    })
    .join("")

  const functions = d.details.functions
    .map((/** @type {string} */ f) => {
      const active = Boolean(block.functions && block.functions[f])

      return (
        '<div class="row">' +
        I.stats +
        '<span class="l mono">' +
        esc(f) +
        '</span><button class="switch' +
        (S.busy === "fn:" + f ? " busy" : "") +
        '" role="switch" data-act="fn" data-f="' +
        esc(f) +
        '" aria-checked="' +
        active +
        '" aria-label="Visitors can run ' +
        esc(f) +
        '"' +
        (S.saving ? " disabled" : "") +
        "></button></div>"
      )
    })
    .join("")

  return collections + functions
}

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
export const visitors = (ctx, d) => {
  const S = ctx.state

  return (
    '<div class="list"><div class="row">' +
    ctx.icons.logs +
    '<span class="l">Pages and files<span class="sub">Always, when public</span></span></div>' +
    usable(ctx, d) +
    "</div>" +
    (S.saveError ? '<p class="note error">' + esc(S.saveError) + "</p>" : "")
  )
}

/**
 * Before Make public: what visitors can use, everything off, so the first one to open it can do what the app is for.
 * @param {PanelContext} ctx
 * @param {any} d
 */
const choosing = (ctx, d) => {
  const rows = d.details ? usable(ctx, d) : ""

  return rows === ""
    ? ""
    : '<div class="glabel">What visitors can use</div><div class="list">' + rows + "</div>"
}

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
const whoChoices = (ctx, d) => {
  const S = ctx.state
  const I = ctx.icons
  const VIEW = ctx.viewMeta
  const chosen = S.pending || d.view
  const views = ["private", "workspace"].concat(d.publicHost ? ["public"] : [])
  const changing = S.pending !== null && S.pending !== d.view

  const opts = views
    .map((k) => {
      const c = VIEW[k]

      if (!c) return ""

      const active = chosen === k
      const nowTag = changing && k === d.view ? '<span class="who-now">Now</span>' : ""

      return (
        '<button class="row" role="radio" data-act="pick" data-value="' +
        k +
        '" aria-checked="' +
        active +
        '"' +
        (S.saving ? " disabled" : "") +
        ">" +
        I[c.icon] +
        '<span class="l"><span class="wtt">' +
        esc(c.title) +
        nowTag +
        '</span><span class="sub">' +
        esc(c.sub) +
        '</span></span><span class="who-dot" aria-hidden="true"></span></button>'
      )
    })
    .join("")

  const note =
    changing && S.pending === "public" && !S.secrets
      ? '<p class="who-note">' + esc(effectOf()) + "</p>" + choosing(ctx, d)
      : ""

  const found =
    changing && S.secrets
      ? '<div class="found"><div class="h">' +
        I.alert +
        "<span>" +
        esc(
          S.secrets.found.length === 1
            ? "This looks like " + S.secrets.found[0]?.kind
            : "These look like keys",
        ) +
        "</span></div><div>" +
        S.secrets.found
          .map(
            (f) =>
              '<div class="codeline"><div class="f"><span>' +
              esc(f.file) +
              "</span><span>line " +
              f.line +
              '</span></div><div class="ln">' +
              esc(f.excerpt) +
              "</div></div>",
          )
          .join("") +
        "</div><p>A remix copies this file. Move the key to a secret first.</p></div>"
      : ""

  const buttons = S.secrets
    ? '<button class="btn btn-secondary' +
      (S.saving ? " busy" : "") +
      '" data-act="anyway"' +
      (S.saving ? " disabled" : "") +
      ">" +
      (S.saving ? "Saving\u2026" : "Make public anyway") +
      '</button><button class="btn btn-primary" data-act="fixprompt">' +
      (S.prompted ? "Copied" : "Copy fix prompt") +
      "</button>"
    : '<button class="btn btn-secondary" data-act="cancel"' +
      (S.saving ? " disabled" : "") +
      ">Cancel</button>" +
      '<button class="btn btn-primary' +
      (S.saving ? " busy" : "") +
      '" data-act="confirm"' +
      (S.saving ? " disabled" : "") +
      ">" +
      (S.saving ? "Saving\u2026" : confirmOf(d.view, S.pending)) +
      "</button>"

  const confirm = changing
    ? note +
      found +
      (S.saveError ? '<p class="note error who-err">' + esc(S.saveError) + "</p>" : "") +
      '<div class="who-confirm">' +
      buttons +
      "</div>"
    : ""

  return (
    '<div class="who-opts" role="radiogroup" aria-label="Who can view it">' +
    opts +
    "</div>" +
    confirm
  )
}

/** @param {PanelContext} ctx */
export const sharePop = (ctx) => {
  const S = ctx.state
  const I = ctx.icons
  const d = S.data

  if (S.vis) {
    return (
      '<div class="sp-h"><button class="iconbtn" data-act="vback" aria-label="Back">' +
      I.left +
      "</button><h3>What visitors can use</h3></div>" +
      (d ? visitors(ctx, d) : "")
    )
  }

  const head = '<div class="sp-h"><h3>Share</h3></div>'

  if (S.error) return head + '<p class="note error">' + esc(S.error) + "</p>"

  if (!d) return head + '<p class="note">Loading</p>'

  const changing = S.pending !== null && S.pending !== d.view

  if (changing) return head + whoChoices(ctx, d)

  const link = d.publicUrl || d.url

  const linkRow =
    '<div class="link"><input readonly value="' +
    esc(link) +
    '" aria-label="Link"' +
    (S.flash ? ' class="flash"' : "") +
    ">" +
    copyButton(ctx, link, "share") +
    "</div>"

  const vis =
    d.view === "public" && d.publicUrl !== null && d.details
      ? '<div class="sp-sep"></div><button class="row" data-act="vis">' +
        I.data +
        '<span class="l">What visitors can use</span><span class="v">' +
        exposed(d) +
        "</span>" +
        ctx.chev +
        "</button>"
      : ""

  return head + whoChoices(ctx, d) + linkRow + vis
}

/** @param {PanelState} S */
export const closeShare = (S) => {
  S.vis = false
  S.pending = null
  S.offered = null
  S.secrets = null
  S.saveError = null
}

/**
 * @param {PanelState} S
 * @param {"op" | "fn"} kind
 * @param {string} name
 * @param {string} [op]
 */
export const toggled = (S, kind, name, op) => {
  const block = JSON.parse(JSON.stringify(blockOf(S)))
  const part = kind === "op" ? "collections" : "functions"
  const all = block[part] || {}

  if (kind === "op") {
    /** @type {Array<string>} */
    const has = all[name] || []

    const next =
      op !== undefined && has.includes(op)
        ? has.filter((x) => x !== op)
        : op !== undefined
          ? has.concat([op])
          : has

    if (next.length > 0) all[name] = next
    else delete all[name]
  } else if (all[name]) {
    delete all[name]
  } else {
    all[name] = { secrets: [], uses: [] }
  }

  if (Object.keys(all).length > 0) block[part] = all
  else delete block[part]

  return block
}
