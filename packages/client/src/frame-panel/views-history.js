import { ago, esc, versionOf, when } from "./state.js"

/**
 * @typedef {import("./state.js").PanelContext} PanelContext
 * @typedef {import("./state.js").PanelState} PanelState
 */

/**
 * @param {PanelState} state
 * @param {string} cls
 */
const makeButton = (state, cls) =>
  '<button class="' +
  cls +
  (state.making ? " busy" : "") +
  '" data-act="make"' +
  (state.making || state.seeing ? " disabled" : "") +
  ">" +
  (state.making ? "Making live\u2026" : "Make live") +
  "</button>"

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
export const renderHistory = (ctx, d) => {
  const S = ctx.state
  const I = ctx.icons
  const live = d.live ? d.live.version : null

  /** @param {string} by */
  const who = (by) => (by === d.owner.email && d.owner.name ? d.owner.name : by)

  const versions = d.details.versions
    .toSorted((/** @type {{ deployedAt: string }} */ x, /** @type {{ deployedAt: string }} */ y) =>
      y.deployedAt.localeCompare(x.deployedAt),
    )
    .map((/** @type {{ version: string; deployedAt: string; by: string }} */ v) => {
      const active = S.seen === v.version

      const text =
        '<span class="l">' +
        esc(when(v.deployedAt)) +
        '<span class="sub">' +
        esc(who(v.by)) +
        "</span></span>"

      if (v.version === live) {
        return (
          '<div class="vrow">' +
          (S.seen
            ? '<button class="row" data-act="unsee" aria-label="Back to the live version">' +
              text +
              '<span class="pill live">Live</span></button>'
            : '<div class="row">' + text + '<span class="pill live">Live</span></div>') +
          "</div>"
        )
      }

      const right = active
        ? S.seeing
          ? '<span class="spin" aria-label="Opening"></span>'
          : '<span class="pill seen">' + I.eye + "Viewing</span>"
        : ""

      const act = active
        ? '<div class="vact">' +
          (S.versionError ? '<p class="note error">' + esc(S.versionError) + "</p>" : "") +
          makeButton(S, "btn btn-primary") +
          "</div>"
        : ""

      return (
        '<div class="vrow' +
        (active ? " on" : "") +
        '"><button class="row" data-act="see" data-version="' +
        esc(v.version) +
        '"' +
        (S.making ? " disabled" : "") +
        ">" +
        text +
        right +
        "</button>" +
        act +
        "</div>"
      )
    })
    .join("")

  const made = S.made
    ? '<div class="made"><span class="okdot"></span><span class="l">' +
      esc(S.made.label) +
      " is live. Open pages reloaded.</span>" +
      (S.made.was
        ? '<button class="textbtn" data-act="undo"' +
          (S.making ? " disabled" : "") +
          ">" +
          I.undo +
          (S.making ? "Undoing\u2026" : "Undo") +
          "</button>"
        : "") +
      "</div>"
    : ""

  const envs = d.details.environments
    .filter((/** @type {{ env: string }} */ e) => !e.env.startsWith("history-"))
    .map(
      (/** @type {{ env: string; note?: string; lastWrite?: string; by?: string }} */ e) =>
        '<div class="row"><span class="l">' +
        esc(e.env) +
        '<span class="sub">' +
        [esc(e.note), esc(ago(e.lastWrite)), esc(e.by)].filter((x) => x).join(" \u00b7 ") +
        "</span></span></div>",
    )
    .join("")

  return (
    made +
    (S.versionError && !S.seen ? '<p class="note error">' + esc(S.versionError) + "</p>" : "") +
    (versions
      ? '<div class="list">' + versions + "</div>"
      : '<p class="note">No versions yet.</p>') +
    (envs
      ? '<div><div class="glabel">Preview environments</div><div class="list">' +
        envs +
        "</div></div>"
      : "")
  )
}

/** @param {PanelContext} ctx */
export const drawBar = (ctx) => {
  const S = ctx.state
  const bar = ctx.bar
  const frame = ctx.frame

  if (!S.seen) {
    bar.remove()
    frame.classList.remove("previewing")

    return
  }

  const v = versionOf(S, S.seen)

  bar.innerHTML =
    ctx.icons.eye +
    '<span class="l"><b>Viewing</b> \u00b7 ' +
    esc(v ? when(v.deployedAt) : "") +
    ' <span class="s">\u00b7 a copy of the live data</span></span>' +
    (ctx.narrow.matches
      ? '<button class="pvbtn" data-act="versions">Versions</button>' +
        makeButton(S, "pvbtn primary")
      : '<button class="pvbtn" data-act="unsee">Close</button>')

  if (!bar.isConnected) frame.prepend(bar)

  frame.classList.add("previewing")
}

/** @param {PanelContext} ctx */
export const createHistoryActions = (ctx) => {
  const C = ctx.config
  const S = ctx.state
  const frame = ctx.frame
  const inner = ctx.inner

  /** @param {Record<string, unknown>} change */
  const versionPost = async (change) => {
    const answer = await fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(Object.assign({ form: C.form }, change)),
    })

    const body = await answer.json().catch(() => null)

    if (!answer.ok) {
      throw new Error(body && body.error ? body.error : "Couldn't do that. Try again.")
    }

    return body
  }

  // History's POSTs, one at a time: two quick clicks land in the order they were made, so the frame shows the last one clicked.
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve()

  /** @param {Record<string, unknown>} change */
  const queued = (change) => {
    const next = queue.then(() => versionPost(change))

    queue = next.catch(() => {})

    return next
  }

  /** @param {string} version */
  const see = async (version) => {
    S.seen = version
    S.seeing = true
    S.versionError = null
    S.made = null

    if (ctx.narrow.matches) S.open = false

    ctx.render()

    try {
      const body = /** @type {{ previewUrl: string }} */ (await queued({ preview: version }))

      if (S.seen !== version) return

      frame.dataset.previewing = "1"
      inner.addEventListener(
        "load",
        () => {
          if (S.seen === version) {
            S.seeing = false
            ctx.render()
          }
        },
        { once: true },
      )
      inner.src = new URL(inner.dataset.src ?? "", location.href).origin + body.previewUrl
    } catch (e) {
      S.seen = null
      S.seeing = false
      S.versionError = e instanceof Error ? e.message : String(e)
      S.open = true
      ctx.render()
    }
  }

  const unsee = () => {
    S.seen = null
    S.seeing = false
    delete frame.dataset.previewing
    inner.src = inner.dataset.src ?? ""
    ctx.render()
  }

  /**
   * @param {string} version
   * @param {boolean} undo
   */
  const makeLive = async (version, undo) => {
    if (S.making) return

    const v = versionOf(S, version)

    S.making = true
    S.versionError = null
    ctx.render()

    try {
      const body = /** @type {{ previous: string | null }} */ (
        await queued({
          live: version,
          from: S.data && S.data.live ? S.data.live.version : undefined,
        })
      )

      S.making = false
      S.made = undo ? null : { label: v ? when(v.deployedAt) : "It", was: body.previous }
      S.seen = null
      S.seeing = false
      delete frame.dataset.previewing
      inner.src = inner.dataset.src ?? ""
      S.open = true
      S.nav = ["history"]
      await ctx.load()
    } catch (e) {
      S.making = false
      S.versionError = e instanceof Error ? e.message : String(e)
      ctx.render()
    }
  }

  return { see, unsee, makeLive }
}
