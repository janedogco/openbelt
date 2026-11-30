const TITLEBAR_HEIGHT = 34

const TRAFFIC_LIGHT_POSITION = { x: 14, y: 11 }

const HIDDEN_TRAFFIC_LIGHT_POSITION = { x: 14, y: 15 }

const DEFAULT_TITLEBAR_BG = "#111110"

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
function normalizeHexColor(raw) {
  if (typeof raw !== "string") return null

  const trimmed = raw.trim()

  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : null
}

/**
 * @param {string} hex
 * @returns {string}
 */
function titleColorForBg(hex) {
  const normalized = normalizeHexColor(hex) || DEFAULT_TITLEBAR_BG
  const r = Number.parseInt(normalized.slice(1, 3), 16)
  const g = Number.parseInt(normalized.slice(3, 5), 16)
  const b = Number.parseInt(normalized.slice(5, 7), 16)
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255

  return lum >= 0.58 ? "rgba(29, 27, 24, 0.48)" : "rgba(236, 238, 241, 0.48)"
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

/**
 * @param {string} title
 * @param {string} bg
 * @returns {string}
 */
function buildTitlebarUrl(title, bg = DEFAULT_TITLEBAR_BG) {
  const safeBg = normalizeHexColor(bg) || DEFAULT_TITLEBAR_BG
  const fg = titleColorForBg(safeBg)

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: ${safeBg};
    user-select: none;
    -webkit-user-select: none;
  }
  #tb {
    width: 100%;
    height: ${TITLEBAR_HEIGHT}px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 92px;
    -webkit-app-region: drag;
  }
  #t {
    font: 500 12px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
    letter-spacing: -0.01em;
    color: ${fg};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    pointer-events: none;
    transition: opacity 120ms ease;
  }
  body.blurred #t { opacity: 0.52; }
</style>
</head>
<body>
<div id="tb"><span id="t">${escapeHtml(title)}</span></div>
<script>
  window.__obSetTitlebar = (next) => {
    if (!next || typeof next !== "object") return;
    if (typeof next.bg === "string") {
      document.documentElement.style.background = next.bg;
      document.body.style.background = next.bg;
    }
    const label = document.getElementById("t");
    if (label && typeof next.fg === "string") label.style.color = next.fg;
    if (label && typeof next.title === "string") label.textContent = next.title;
    if (typeof next.focused === "boolean") document.body.classList.toggle("blurred", !next.focused);
  };
</script>
</body>
</html>`

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/**
 * @param {import("./types.d.ts").AppWindowEntry} entry
 * @param {{ bg?: string; title?: string; focused?: boolean }} patch
 */
function updateTitlebar(entry, patch) {
  if (entry.titlebarMode !== "matched" || entry.win.isDestroyed()) return

  /** @type {{ bg?: string; fg?: string; title?: string; focused?: boolean }} */
  const payload = {}

  if (patch.bg !== undefined) {
    const normalized = normalizeHexColor(patch.bg)

    if (normalized && normalized !== entry.titlebarColor) {
      entry.titlebarColor = normalized
      payload.bg = normalized
      payload.fg = titleColorForBg(normalized)

      try {
        entry.win.setBackgroundColor(normalized)
      } catch {}
    }
  }

  if (typeof patch.title === "string" && patch.title !== entry.titlebarTitle) {
    entry.titlebarTitle = patch.title
    payload.title = patch.title
  }

  if (typeof patch.focused === "boolean" && patch.focused !== entry.titlebarFocused) {
    entry.titlebarFocused = patch.focused
    payload.focused = patch.focused
  }

  if (Object.keys(payload).length === 0) return

  if (!entry.titlebarReady) return

  const arg = JSON.stringify(payload)

  void entry.win.webContents
    .executeJavaScript(`window.__obSetTitlebar && window.__obSetTitlebar(${arg})`)
    .catch(() => {})
}

/**
 * @param {import("./types.d.ts").AppWindowEntry} entry
 */
function syncTitlebarNow(entry) {
  if (entry.titlebarMode !== "matched" || entry.win.isDestroyed()) return

  const bg = entry.titlebarColor || DEFAULT_TITLEBAR_BG

  const payload = {
    bg,
    fg: titleColorForBg(bg),
    title: entry.titlebarTitle ?? entry.win.getTitle(),
    focused: entry.titlebarFocused ?? entry.win.isFocused(),
  }

  const arg = JSON.stringify(payload)

  void entry.win.webContents
    .executeJavaScript(`window.__obSetTitlebar && window.__obSetTitlebar(${arg})`)
    .catch(() => {})
}

module.exports = {
  DEFAULT_TITLEBAR_BG,
  HIDDEN_TRAFFIC_LIGHT_POSITION,
  TITLEBAR_HEIGHT,
  TRAFFIC_LIGHT_POSITION,
  buildTitlebarUrl,
  normalizeHexColor,
  syncTitlebarNow,
  updateTitlebar,
}
