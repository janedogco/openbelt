import { ago, esc, tile } from "./format.js"

/**
 * @typedef {import("./format.js").PalettePanelData} PalettePanelData
 * @typedef {import("./format.js").PaletteRow} PaletteRow
 * @typedef {import("./format.js").PaletteState} PaletteState
 */

/**
 * @param {PaletteRow} r
 * @param {PalettePanelData | null} panel
 * @param {Record<string, string>} icons
 */
const previewHtml = (r, panel, icons) => {
  if (r.kind === "app") {
    const a = r.app
    const shown = a.title || a.name

    const shot = a.shot
      ? '<img class="light" alt="" src="' +
        esc(a.shot) +
        '"><img class="dark" alt="" src="' +
        esc(a.shot) +
        '&amp;theme=dark">'
      : '<div class="wait">' + esc(shown.charAt(0).toUpperCase()) + "</div>"

    /** @type {Array<readonly [string, string]>} */
    const baseMeta = [["Made by", a.owner ?? ""]]

    const meta = baseMeta.concat(
      typeof a.people === "number"
        ? [["Used by", a.people === 1 ? "1 person in 90 days" : a.people + " people in 90 days"]]
        : [],
      [["Live", a.updated ? ago(a.updated) : "Not live"]],
    )

    return (
      '<div class="pal-shot" style="--app:' +
      esc(a.color) +
      '">' +
      shot +
      "</div><h3>" +
      tile(a) +
      esc(shown) +
      "</h3>" +
      (a.description ? "<p>" + esc(a.description) + "</p>" : "") +
      '<dl class="pal-meta">' +
      meta.map(([k, v]) => "<dt>" + k + "</dt><dd>" + esc(v) + "</dd>").join("") +
      "</dl>"
    )
  }

  const d = panel

  if (r.kind !== "panel" || !d || !d.details) return ""

  const head = "<h3>" + (icons[r.glyph] ?? "") + esc(r.title) + "</h3>"
  /** @param {ReadonlyArray<string>} items */
  const lines = (items) => '<ul class="pal-lines">' + items.join("") + "</ul>"

  if (r.id === "data")
    return d.details.collections.length
      ? head +
          lines(
            d.details.collections
              .slice(0, 8)
              .map(
                (c) =>
                  "<li><b>" +
                  esc(c.name) +
                  "</b><span>" +
                  c.docs +
                  (c.docs === 1 ? " doc" : " docs") +
                  "</span></li>",
              ),
          )
      : ""

  if (r.id === "history") {
    const vs = d.details.versions
      .toSorted((x, y) => y.deployedAt.localeCompare(x.deployedAt))
      .slice(0, 6)

    return vs.length
      ? head +
          lines(
            vs.map(
              (v) =>
                "<li><b>" +
                esc(ago(v.deployedAt)) +
                (d.live && d.live.version === v.version ? " · Live" : "") +
                "</b><span>" +
                esc(v.by) +
                "</span></li>",
            ),
          )
      : ""
  }

  if (r.id === "logs") {
    const ls = d.details.logs.slice(-10)

    /** @param {string} iso */
    const time = (iso) =>
      new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })

    return ls.length
      ? head +
          '<pre class="pal-log">' +
          ls
            .map(
              (l) =>
                '<span class="' +
                esc(l.level) +
                '">' +
                esc(time(l.at)) +
                " " +
                esc(l.message) +
                "</span>",
            )
            .join("\n") +
          "</pre>"
      : ""
  }

  if (r.id === "stats") {
    const w = d.details.usage.windows

    return (
      head +
      '<dl class="pal-meta"><dt>This week</dt><dd>' +
      w["7"].people +
      " people · " +
      w["7"].opens +
      " opens</dd><dt>30 days</dt><dd>" +
      w["30"].people +
      " people · " +
      w["30"].opens +
      " opens</dd><dt>Function runs</dt><dd>" +
      w["30"].runs +
      (w["30"].failed ? " · " + w["30"].failed + " failed" : "") +
      "</dd></dl>"
    )
  }

  if (r.id === "about")
    return (
      head +
      (d.description ? "<p>" + esc(d.description) + "</p>" : "") +
      '<dl class="pal-meta"><dt>Owner</dt><dd>' +
      esc(d.owner.name || d.owner.email) +
      "</dd><dt>Live</dt><dd>" +
      (d.live ? esc(ago(d.live.at)) : "Not live yet") +
      "</dd></dl>"
    )

  return ""
}

/**
 * @param {HTMLDialogElement | null} dialog
 * @param {PaletteState} state
 * @param {MediaQueryList} wide
 * @param {Record<string, string>} icons
 */
export const renderPreview = (dialog, state, wide, icons) => {
  if (!dialog) return

  const r = state.rows[state.at]
  const pane = /** @type {HTMLElement} */ (dialog.querySelector(".pal-prev"))

  if (!wide.matches) {
    pane.innerHTML = ""

    return
  }

  // A row with nothing to preview shows its icon and name, so the pane, and the palette's size, never move.
  pane.innerHTML = !r
    ? ""
    : previewHtml(r, state.panel, icons) ||
      '<div class="pal-blank">' +
        (r.kind === "app" ? tile(r.app) : (icons[r.glyph] ?? "")) +
        esc(r.title) +
        "</div>"
}
