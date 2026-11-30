import { ago, errorsOf, esc } from "./state.js"

/**
 * @typedef {import("./state.js").PanelContext} PanelContext
 */

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
export const renderData = (ctx, d) => {
  const cs = d.details.collections

  if (!cs.length) return '<p class="note">No collections yet.</p>'

  return (
    '<div class="list">' +
    cs
      .map(
        (
          /** @type {{ name: string; lastWrite?: string; ruled?: boolean; writable?: boolean; docs: number }} */ c,
        ) =>
          '<div class="row">' +
          ctx.icons.data +
          '<span class="l"><span class="mono">' +
          esc(c.name) +
          '</span><span class="sub">' +
          [
            c.lastWrite ? "Last write " + esc(ago(c.lastWrite)) : "No writes yet",
            c.ruled ? "rules set" : "",
            c.writable ? "other apps can write" : "",
          ]
            .filter((x) => x)
            .join(" \u00b7 ") +
          '</span></span><span class="v">' +
          c.docs +
          (c.docs === 1 ? " doc" : " docs") +
          "</span></div>",
      )
      .join("") +
    "</div>"
  )
}

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
export const renderStats = (ctx, d) => {
  const S = ctx.state
  const I = ctx.icons
  const u = d.details.usage
  const r = S.range
  const w = u.windows[r]
  const was = u.before[r]

  /** @param {number} n */
  const num = (n) => (n || 0).toLocaleString()

  /**
   * @param {number} n
   * @param {string} one
   * @param {string} many
   */
  const plural = (n, one, many) => num(n) + " " + (n === 1 ? one : many)

  /**
   * @param {number} nowVal
   * @param {number} before
   */
  const change = (nowVal, before) => {
    if (!was || !before) return ""

    const p = Math.round(((nowVal - before) / before) * 100)

    return (p >= 0 ? "\u25B2 " : "\u25BC ") + Math.abs(p) + "% on the " + r + " days before"
  }

  /**
   * @param {string} k
   * @param {string} n
   * @param {string} line
   * @param {string} cls
   */
  const kpiTile = (k, n, line, cls) =>
    '<div class="kpi"><div class="k">' +
    k +
    '</div><div class="n">' +
    n +
    "</div>" +
    (line ? '<div class="d' + (cls ? " " + cls : "") + '">' + line + "</div>" : "") +
    "</div>"

  const seg =
    '<div class="seg" role="group" aria-label="Days shown">' +
    ["7", "30", "90"]
      .map(
        (n) =>
          '<button data-act="range" data-value="' +
          n +
          '" aria-pressed="' +
          (r === n) +
          '">' +
          n +
          " days</button>",
      )
      .join("") +
    "</div>"

  const peopleChange = was ? change(w.people, was.people) : ""
  const opensChange = was ? change(w.opens, was.opens) : ""

  const tiles =
    '<div class="kpis">' +
    kpiTile("People", num(w.people), peopleChange, peopleChange.startsWith("\u25B2") ? "up" : "") +
    kpiTile("Opens", num(w.opens), opensChange, opensChange.startsWith("\u25B2") ? "up" : "") +
    kpiTile(
      "Function runs",
      num(w.runs),
      w.failed ? plural(w.failed, "failed", "failed") : "none failed",
      w.failed ? "bad" : "",
    ) +
    kpiTile(
      "Last opened",
      u.lastOpened
        ? esc(
            u.lastOpened.length === 10
              ? new Date(u.lastOpened + "T00:00:00Z").toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                })
              : ago(u.lastOpened),
          )
        : "Never",
      w.visitors ? plural(w.visitors, "public visitor", "public visitors") : "",
      "",
    ) +
    "</div>"

  const count = Number(r)

  /** @type {Map<string, { day: string; people: number; visitors: number; opens: number }>} */
  const byDay = new Map(
    u.days.map(
      (/** @type {{ day: string; people: number; visitors: number; opens: number }} */ x) => [
        x.day,
        x,
      ],
    ),
  )

  const series = []

  for (let i = count - 1; i >= 0; i--) {
    const at = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10)
    const x = byDay.get(at)

    series.push({ at, n: x ? x.people + x.visitors : 0, opens: x ? x.opens : 0 })
  }

  const most = Math.max(1, ...series.map((x) => x.n))
  const W = 300
  const H = 96
  const gap = count > 30 ? 1 : 2
  const bw = (W - gap * (count - 1)) / count

  /** @param {string} at */
  const md = (at) =>
    new Date(at + "T00:00:00Z").toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    })

  const bars = series
    .map((x, i) => {
      const h = x.n ? Math.max(2, (x.n / most) * (H - 4)) : 0

      return (
        '<rect class="bar' +
        (i === count - 1 ? " now" : "") +
        '" x="' +
        (i * (bw + gap)).toFixed(2) +
        '" y="' +
        (H - h).toFixed(2) +
        '" width="' +
        bw.toFixed(2) +
        '" height="' +
        h.toFixed(2) +
        '" rx="1.5"><title>' +
        esc(md(x.at)) +
        ": " +
        plural(x.n, "person", "people") +
        ", " +
        plural(x.opens, "open", "opens") +
        "</title></rect>"
      )
    })
    .join("")

  const chart =
    '<div class="chart"><div class="top"><b>People a day</b><span>Most: ' +
    num(most) +
    '</span></div><svg viewBox="0 0 ' +
    W +
    " " +
    H +
    '" preserveAspectRatio="none" role="img" aria-label="People who opened it each day">' +
    '<line class="grid" x1="0" x2="' +
    W +
    '" y1="' +
    H / 2 +
    '" y2="' +
    H / 2 +
    '"/>' +
    bars +
    '</svg><div class="axis"><span>' +
    esc(md(series[0]?.at ?? "")) +
    "</span><span>Today</span></div></div>"

  const people = u.people.filter(
    (/** @type {{ opens: Record<string, number> }} */ p) => (p.opens[r] ?? 0) > 0,
  )

  const shown = S.everyone ? people : people.slice(0, 5)
  const tint = __TINT_STYLE_FN__

  /** @param {{ name: string; email: string }} p */
  const initials = (p) =>
    esc(
      (p.name || p.email)
        .split(/[\s@.]+/)
        .filter((x) => x)
        .slice(0, 2)
        .map((x) => x[0])
        .join(""),
    )

  const who = people.length
    ? '<div><div class="glabel">Who opens it</div><div class="list">' +
      shown
        .map(
          (
            /** @type {{ email: string; name: string; opens: Record<string, number>; last: string }} */ p,
          ) =>
            '<div class="row"><span class="avatar" style="' +
            tint(p.email) +
            '">' +
            initials(p) +
            '</span><span class="l">' +
            esc(p.name) +
            '<span class="sub">' +
            plural(p.opens[r] ?? 0, "open", "opens") +
            '</span></span><span class="v">' +
            esc(ago(p.last)) +
            "</span></div>",
        )
        .join("") +
      (people.length > 5 && !S.everyone
        ? '<button class="row" data-act="everyone">' +
          I.users +
          '<span class="l">All ' +
          plural(people.length, "person", "people") +
          "</span>" +
          ctx.chev +
          "</button>"
        : "") +
      "</div></div>"
    : ""

  const sources = u.sources.filter(
    (/** @type {{ visitors: Record<string, number> }} */ x) => (x.visitors[r] ?? 0) > 0,
  )

  const linked = sources.reduce(
    (/** @type {number} */ a, /** @type {{ visitors: Record<string, number> }} */ x) =>
      a + (x.visitors[r] ?? 0),
    0,
  )

  /** @param {{ source: string }} x */
  const label = (x) =>
    x.source === "direct" ? "Direct" : x.source === "other" ? "Other links" : esc(x.source)

  const from = sources.length
    ? '<div><div class="glabel">Public link</div><div class="list"><div class="row">' +
      I.globe +
      '<span class="l">Visitors</span><span class="v">' +
      num(w.visitors) +
      "</span></div>" +
      sources
        .map((/** @type {{ source: string; visitors: Record<string, number> }} */ x) => {
          const p = Math.round(((x.visitors[r] ?? 0) / linked) * 100)

          return (
            '<div class="row"><span class="l">' +
            label(x) +
            '<span class="meter"><i style="width:' +
            p +
            '%"></i></span></span><span class="v">' +
            p +
            "%</span></div>"
          )
        })
        .join("") +
      "</div></div>"
    : ""

  const none =
    !w.opens && !w.runs ? '<p class="note">Nobody opened it in the last ' + r + " days.</p>" : ""

  return seg + tiles + chart + none + who + from
}

/**
 * @param {PanelContext} ctx
 * @param {any} d
 */
export const renderLogs = (ctx, d) => {
  const lines = d.details.logs

  if (!lines.length) return '<p class="note">No log lines yet.</p>'

  /** @param {string} iso */
  const time = (iso) =>
    new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })

  const count = errorsOf(ctx.state)

  return (
    "<p>" +
    (count
      ? '<span class="okdot bad"></span>' + count + (count === 1 ? " error" : " errors")
      : '<span class="okdot"></span>No errors') +
    '</p><pre class="log">' +
    lines
      .map(
        (/** @type {{ level: string; at: string; message: string }} */ l) =>
          '<span class="' +
          esc(l.level) +
          '">' +
          esc(time(l.at)) +
          " " +
          esc(l.level.padEnd(5)) +
          " " +
          esc(l.message) +
          "</span>",
      )
      .join("\n") +
    "</pre>"
  )
}
