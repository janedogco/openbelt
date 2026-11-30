const { capabilitiesFromDesktop } = require("./grants.cjs")

const LAYERS_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>'

const PANEL_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/></svg>'

const KEYBOARD_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10"/></svg>'

const BELL_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>'

const CAPTURE_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"/><circle cx="12" cy="13" r="3"/></svg>'

const CLIPBOARD_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>'

const POWER_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/></svg>'

/**
 * @param {string | number | null | undefined} value
 * @returns {string}
 */
function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

/**
 * @param {string | null | undefined} slug
 * @returns {string}
 */
function titleCaseSlug(slug) {
  const s = (slug || "").trim()

  if (!s) return ""

  return s
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

/**
 * @param {string | null | undefined} updatedBy
 * @returns {string}
 */
function formatPerson(updatedBy) {
  const raw = (updatedBy || "").trim()

  if (!raw) return ""

  const handle = raw.includes("@") ? (raw.split("@")[0] ?? raw) : raw

  return titleCaseSlug(handle.replaceAll(".", "-"))
}

/**
 * @param {string | null | undefined} accel
 * @param {string} platform
 * @returns {string}
 */
function formatShortcut(accel, platform) {
  const parts = (accel || "").split("+").filter(Boolean)

  if (parts.length === 0) return ""

  if (platform === "darwin") {
    /** @type {Record<string, string>} */
    const map = {
      CommandOrControl: "⌘",
      CmdOrCtrl: "⌘",
      Command: "⌘",
      Cmd: "⌘",
      Super: "⌘",
      Meta: "⌘",
      Alt: "⌥",
      Option: "⌥",
      AltGr: "⌥",
      Shift: "⇧",
      Control: "⌃",
      Ctrl: "⌃",
    }

    return parts.map((p) => map[p] || p.toUpperCase()).join("")
  }

  /** @type {Record<string, string>} */
  const map = {
    CommandOrControl: "Ctrl",
    CmdOrCtrl: "Ctrl",
    Command: "Super",
    Cmd: "Super",
    Option: "Alt",
  }

  return parts.map((p) => map[p] || p).join("+")
}

/**
 * @param {string} x
 * @param {string} y
 * @returns {number}
 */
function compareStrings(x, y) {
  return x.localeCompare(y)
}

/**
 * @param {ReadonlyArray<string> | null | undefined} a
 * @param {ReadonlyArray<string> | null | undefined} b
 * @returns {boolean}
 */
function sameStringSet(a, b) {
  const left = [...new Set(Array.isArray(a) ? a : [])].toSorted(compareStrings)
  const right = [...new Set(Array.isArray(b) ? b : [])].toSorted(compareStrings)

  return left.length === right.length && left.every((val, idx) => val === right[idx])
}

/**
 * @param {import("./types.d.ts").DesktopBlock | null | undefined} desktop
 * @param {import("./types.d.ts").GrantRecord | null | undefined} previousGrant
 * @returns {boolean}
 */
function hasUnchangedPermissions(desktop, previousGrant) {
  if (!previousGrant || previousGrant.mode !== "granted") return false

  const next = capabilitiesFromDesktop(desktop)

  return (
    sameStringSet(next.caps, previousGrant.caps) &&
    sameStringSet(next.shortcuts, previousGrant.shortcuts)
  )
}

/**
 * @param {import("./types.d.ts").DesktopBlock | null | undefined} desktop
 * @param {string} platform
 * @returns {string}
 */
function buildSamePermissionsSummary(desktop, platform) {
  const d = desktop || {}
  const shortcuts = Array.isArray(d.shortcuts) ? d.shortcuts : []
  const parts = []

  if (d.floating) parts.push("Floating window")

  if (d.menuBar && typeof d.menuBar === "object" && typeof d.menuBar.path === "string") {
    parts.push("menu-bar popover")
  } else if (d.tray) {
    parts.push("tray")
  }

  if (d.startAtLogin) parts.push("start at login")

  if (shortcuts.length === 1) {
    parts.push(
      `shortcut (<span class="kbd-chip">${esc(formatShortcut(shortcuts[0], platform))}</span>)`,
    )
  } else if (shortcuts.length > 1) {
    parts.push(`${shortcuts.length} shortcuts`)
  }

  if (d.notify) parts.push("notifications")

  if (d.capture) parts.push("screen capture")

  if (d.clipboard) parts.push("clipboard")

  if (parts.length === 0) return "Standalone window"

  return parts.join(", ")
}

/**
 * @param {import("./types.d.ts").DesktopBlock | null | undefined} desktop
 * @param {string} platform
 * @returns {Array<string>}
 */
function buildPermissionRows(desktop, platform) {
  const d = desktop || {}
  const shortcuts = Array.isArray(d.shortcuts) ? d.shortcuts : []
  const rows = []

  if (d.floating) {
    rows.push(
      `<div class="cap-row">
        <span class="cap-icon">${LAYERS_SVG}</span>
        <div class="text"><strong>Float above windows</strong></div>
      </div>`,
    )
  }

  if (d.menuBar && typeof d.menuBar === "object" && typeof d.menuBar.path === "string") {
    rows.push(
      `<div class="cap-row cap-same">
        <span class="cap-icon">${PANEL_SVG}</span>
        <div class="text">
          <strong>Menu-bar popover</strong>
          <span>Runs in background after window closes</span>
        </div>
      </div>`,
    )
  } else if (d.tray) {
    rows.push(
      `<div class="cap-row">
        <span class="cap-icon">${PANEL_SVG}</span>
        <div class="text"><strong>Tray icon</strong></div>
      </div>`,
    )
  }

  if (d.startAtLogin) {
    rows.push(
      `<div class="cap-row">
        <span class="cap-icon">${POWER_SVG}</span>
        <div class="text"><strong>Start at login</strong></div>
      </div>`,
    )
  }

  if (shortcuts.length === 1) {
    rows.push(
      `<div class="cap-row">
        <span class="cap-icon">${KEYBOARD_SVG}</span>
        <div class="text">
          <strong>Global shortcut</strong>
          <span class="kbd-chip">${esc(formatShortcut(shortcuts[0], platform))}</span>
        </div>
      </div>`,
    )
  } else if (shortcuts.length > 1) {
    const chips = shortcuts
      .map((s) => `<span class="kbd-chip">${esc(formatShortcut(s, platform))}</span>`)
      .join("")

    rows.push(
      `<details class="cap-details" id="shortcuts-details">
        <summary class="cap-row">
          <span class="cap-icon">${KEYBOARD_SVG}</span>
          <div class="text">
            <strong>Global shortcuts</strong>
            <span class="chev">${shortcuts.length} shortcuts <span class="chev-arrow">▾</span></span>
          </div>
        </summary>
        <div class="details-drawer">
          <div class="shortcut-chips">${chips}</div>
        </div>
      </details>`,
    )
  }

  if (d.notify) {
    rows.push(
      `<div class="cap-row">
        <span class="cap-icon">${BELL_SVG}</span>
        <div class="text"><strong>Notifications</strong></div>
      </div>`,
    )
  }

  if (d.capture) {
    rows.push(
      `<div class="cap-row">
        <span class="cap-icon">${CAPTURE_SVG}</span>
        <div class="text"><strong>Capture screen &amp; windows</strong></div>
      </div>`,
    )
  }

  if (d.clipboard) {
    rows.push(
      `<div class="cap-row">
        <span class="cap-icon">${CLIPBOARD_SVG}</span>
        <div class="text"><strong>Read &amp; write clipboard</strong></div>
      </div>`,
    )
  }

  if (Array.isArray(d.extraPermissions)) {
    for (const item of d.extraPermissions) {
      if (typeof item === "string" && item.trim() !== "") {
        rows.push(
          `<div class="cap-row">
            <span class="cap-icon">${PANEL_SVG}</span>
            <div class="text"><strong>${esc(item.trim())}</strong></div>
          </div>`,
        )
      }
    }
  }

  if (rows.length === 0) {
    rows.push(
      `<div class="cap-row">
        <span class="cap-icon">${PANEL_SVG}</span>
        <div class="text"><strong>Standalone window</strong></div>
      </div>`,
    )
  }

  return rows
}

/**
 * @param {import("./types.d.ts").SheetPayload} payload
 */
function buildPermissionSheetCard(payload) {
  const { meta, reason, previousGrant, iconDataUrl, platform } = payload

  const name = meta.name || meta.slug || "OpenBelt App"
  const version = meta.version || "live"
  const workspaceLabel = titleCaseSlug(meta.workspace || "workspace")
  const isUpdate = reason === "version_changed"
  const samePerms = isUpdate && hasUnchangedPermissions(meta.desktop, previousGrant)
  const rows = buildPermissionRows(meta.desktop, platform)
  const manyPermissions = !samePerms && rows.length > 4
  const deviceWord = platform === "darwin" ? "Mac" : "computer"

  const tileClasses = `app-tile${isUpdate ? " update-outline" : ""}`

  const iconEl = iconDataUrl
    ? `<img class="${tileClasses}" id="sheet-icon" src="${esc(iconDataUrl)}" alt="">`
    : `<div class="${tileClasses} fallback" id="sheet-icon" style="background:${esc(meta.color || "#2f6f62")}">${esc(name.charAt(0).toUpperCase())}</div>`

  const author = formatPerson(meta.updatedBy)
  const updateSubtitle = author ? `By ${author} · ${workspaceLabel}` : workspaceLabel
  const installSubtitle = `${name} from ${workspaceLabel} opens as its own app on this ${deviceWord}.`

  const headingHtml = isUpdate
    ? `<div class="head-copy"><h1 id="sheet-title">${esc(name)} updated</h1><p class="center-sub">${esc(updateSubtitle)}</p></div>`
    : `<div class="head-copy"><h1 id="sheet-title">Allow ${esc(name)}?</h1><p class="center-sub">${esc(installSubtitle)}</p></div>`

  const listHtml = samePerms
    ? `<div class="caps">
        <div class="cap-row cap-same">
          <span class="pill ok"><span class="dot"></span>Same</span>
          <div class="text">
            <strong>Same permissions</strong>
            <span>${buildSamePermissionsSummary(meta.desktop, platform)}</span>
          </div>
        </div>
      </div>`
    : `<div class="caps caps-scroll" id="perm-list">${rows.join("")}</div>
       <div class="scroll-hint" id="scroll-hint"${manyPermissions ? "" : " hidden"}>
         <span>${rows.length} permissions</span>
         <span>Scroll to review all</span>
       </div>`

  const allowLabel = manyPermissions ? "Allow all" : "Allow"

  return {
    version,
    reason,
    innerHtml: `
      <div class="center-head">
        ${iconEl}
        ${headingHtml}
      </div>
      ${listHtml}
      <div class="btn-pair">
        <button type="button" class="ob-btn subtle" id="btn-cancel">Not now</button>
        <button type="button" class="ob-btn primary" id="btn-allow">${esc(allowLabel)}</button>
      </div>`,
  }
}

/**
 * @param {import("./types.d.ts").SheetPayload} payload
 * @param {{ title?: string }} [opts]
 */
function buildPermissionSheetHtml(payload, { title = "OpenBelt Desktop" } = {}) {
  const card = buildPermissionSheetCard(payload)

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  :root {
    color-scheme: dark;
    --sheet-bg: rgba(36, 35, 33, 0.96);
    --sheet-border: rgba(255, 255, 255, 0.14);
    --sheet-caps-bg: #2e2c29;
    --sheet-caps-text: #ddd9d0;
    --sheet-caps-icon: #a19c92;
    --sheet-text: #f3f1ec;
    --sheet-muted: #b9b4aa;
    --sheet-btn-bg: #2f2d29;
    --sheet-btn-hover: #3a3833;
    --sheet-btn-active: #45423c;
    --sheet-primary-bg: #f3f1ec;
    --sheet-primary-text: #0c0b0a;
    --sheet-primary-hover: #dedad0;
    --sheet-primary-active: #c9c4b8;
    --sheet-kbd-border: rgba(255, 255, 255, 0.16);
    --sheet-kbd-bg: rgba(255, 255, 255, 0.06);
    --sheet-success: #67d29a;
    --sheet-warning: #f2c14e;
    --sheet-font-body: "Inter", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    --sheet-font-mono: "JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace;
  }
  @media (prefers-color-scheme: light) {
    :root {
      color-scheme: light;
      --sheet-bg: rgba(248, 247, 243, 0.96);
      --sheet-border: rgba(12, 11, 10, 0.16);
      --sheet-caps-bg: #eeebe4;
      --sheet-caps-text: #35332e;
      --sheet-caps-icon: #6b675f;
      --sheet-text: #0c0b0a;
      --sheet-muted: #4d4a44;
      --sheet-btn-bg: #e8e5dc;
      --sheet-btn-hover: #dcd8cd;
      --sheet-btn-active: #d1ccbf;
      --sheet-primary-bg: #0c0b0a;
      --sheet-primary-text: #fffefb;
      --sheet-primary-hover: #2b2925;
      --sheet-primary-active: #403d36;
      --sheet-kbd-border: rgba(12, 11, 10, 0.14);
      --sheet-kbd-bg: rgba(255, 255, 255, 0.65);
      --sheet-success: #2f7a55;
      --sheet-warning: #8a5f00;
    }
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: var(--sheet-text);
    font: 400 13px/1.4 var(--sheet-font-body);
    -webkit-font-smoothing: antialiased;
    user-select: none;
    overflow: hidden;
  }
  .wrap {
    padding: 0;
  }
  .card {
    width: 100%;
    padding: 20px 18px 16px;
    border-radius: 14px;
    background: var(--sheet-bg);
    backdrop-filter: blur(30px);
    -webkit-backdrop-filter: blur(30px);
    border: 1px solid var(--sheet-border);
    display: grid;
    gap: 14px;
    text-align: center;
    -webkit-app-region: drag;
  }
  .center-head {
    display: grid;
    justify-items: center;
    text-align: center;
    gap: 12px;
  }
  .head-copy {
    display: grid;
    gap: 4px;
  }
  .center-head h1 {
    margin: 0;
    font: 700 15px/1.25 var(--sheet-font-body);
    letter-spacing: -0.015em;
  }
  .center-sub {
    margin: 0;
    font: 400 12px/1.4 var(--sheet-font-body);
    color: var(--sheet-muted);
    max-width: 248px;
  }
  .app-tile {
    width: 60px;
    height: 60px;
    border-radius: 22.5%;
    object-fit: cover;
    display: block;
    flex: none;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2), 0 14px 40px rgba(30, 27, 75, 0.35);
  }
  .app-tile.fallback {
    display: grid;
    place-items: center;
    color: #fffefb;
    font: 700 26px/1 var(--sheet-font-body);
    letter-spacing: -0.02em;
  }
  .update-outline {
    outline: 2px solid var(--sheet-warning);
    outline-offset: 2px;
  }
  .caps {
    border-radius: 9px;
    background: var(--sheet-caps-bg);
    padding: 10px 12px;
    text-align: left;
    display: grid;
    gap: 8px;
    color: var(--sheet-caps-text);
    -webkit-app-region: no-drag;
  }
  .caps-scroll {
    max-height: 184px;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--sheet-kbd-border) transparent;
  }
  .cap-row {
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 12.5px;
    line-height: 1.35;
  }
  .cap-same {
    align-items: flex-start;
  }
  .cap-icon {
    width: 15px;
    height: 15px;
    display: grid;
    place-items: center;
    color: var(--sheet-caps-icon);
    flex: none;
  }
  .cap-icon svg {
    width: 15px;
    height: 15px;
    stroke: currentColor;
    fill: none;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .cap-row .text {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .cap-same .text {
    display: block;
  }
  .cap-row .text > strong {
    font-weight: 500;
  }
  .cap-same .text > strong {
    display: block;
    font-weight: 600;
  }
  .cap-same .text > span {
    display: block;
    font-size: 11.5px;
    color: var(--sheet-muted);
    margin-top: 2px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 20px;
    padding: 0 8px;
    border-radius: 9999px;
    font: 600 11px/1 var(--sheet-font-body);
    white-space: nowrap;
    flex: none;
  }
  .pill.ok {
    background: color-mix(in srgb, var(--sheet-success) 16%, transparent);
    color: var(--sheet-success);
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    corner-shape: round;
    background: currentColor;
  }
  .kbd-chip {
    display: inline-block;
    font: 500 11px/1.3 var(--sheet-font-mono);
    padding: 1px 6px;
    border-radius: 5px;
    border: 1px solid var(--sheet-kbd-border);
    background: var(--sheet-kbd-bg);
    color: var(--sheet-text);
    white-space: nowrap;
    flex: none;
  }
  .cap-details > summary {
    list-style: none;
    cursor: pointer;
  }
  .cap-details > summary::-webkit-details-marker {
    display: none;
  }
  .cap-details .chev {
    font-size: 11.5px;
    color: var(--sheet-muted);
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex: none;
  }
  .chev-arrow {
    display: inline-block;
    transition: transform 140ms ease;
  }
  .cap-details[open] .chev-arrow {
    transform: rotate(180deg);
  }
  .details-drawer {
    padding: 6px 0 2px 24px;
  }
  .shortcut-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .scroll-hint {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11.5px;
    color: var(--sheet-muted);
    margin-top: -8px;
    padding: 0 2px;
  }
  .scroll-hint[hidden] {
    display: none;
  }
  .btn-pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    -webkit-app-region: no-drag;
  }
  .ob-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 32px;
    padding: 0 13px;
    border-radius: 8px;
    border: 0;
    background: var(--sheet-btn-bg);
    color: var(--sheet-text);
    font: 600 12.5px/1 var(--sheet-font-body);
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 120ms ease, transform 80ms ease, opacity 120ms ease;
  }
  .ob-btn:disabled {
    cursor: default;
    opacity: 0.72;
  }
  .ob-btn.primary.loading {
    opacity: 0.94;
  }
  .ob-spin {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    corner-shape: round;
    border: 1.7px solid color-mix(in srgb, currentColor 28%, transparent);
    border-top-color: currentColor;
    animation: ob-sheet-spin 0.65s linear infinite;
    flex: 0 0 auto;
  }
  @keyframes ob-sheet-spin {
    to { transform: rotate(360deg); }
  }
  .ob-btn:focus-visible,
  summary:focus-visible {
    outline: 2px solid var(--sheet-primary-bg);
    outline-offset: 2px;
  }
  .ob-btn:active {
    transform: scale(0.97);
  }
  .ob-btn.subtle:hover {
    background: var(--sheet-btn-hover);
  }
  .ob-btn.subtle:active {
    background: var(--sheet-btn-active);
  }
  .ob-btn.primary {
    background: var(--sheet-primary-bg);
    color: var(--sheet-primary-text);
  }
  .ob-btn.primary:hover {
    background: var(--sheet-primary-hover);
  }
  .ob-btn.primary:active {
    background: var(--sheet-primary-active);
  }
</style>
</head>
<body>
  <div class="wrap" id="sheet-wrap">
    <main class="card" id="sheet-card" data-version="${esc(card.version)}" data-reason="${esc(card.reason)}">${card.innerHtml}
    </main>
  </div>
<script>
  const wrap = document.getElementById("sheet-wrap");
  const card = document.getElementById("sheet-card");

  function syncLayout() {
    const permList = document.getElementById("perm-list");
    const scrollHint = document.getElementById("scroll-hint");
    if (permList && scrollHint) {
      const overflows = permList.scrollHeight > permList.clientHeight + 2;
      if (overflows) scrollHint.hidden = false;
    }
    const h = Math.ceil(wrap.offsetHeight || wrap.getBoundingClientRect().height);
    if (h > 0 && window.openbeltSheet && typeof window.openbeltSheet.resize === "function") {
      window.openbeltSheet.resize(h);
    }
    return h;
  }

  function wireDetails() {
    card.querySelectorAll("details").forEach((el) => {
      el.addEventListener("toggle", () => requestAnimationFrame(syncLayout));
    });
  }

  let decided = false;

  function choose(decision) {
    if (decided) return;
    decided = true;
    const allowBtn = document.getElementById("btn-allow");
    const cancelBtn = document.getElementById("btn-cancel");
    if (decision === "allow" && allowBtn) {
      allowBtn.classList.add("loading");
      allowBtn.disabled = true;
      allowBtn.innerHTML = '<span class="ob-spin" aria-hidden="true"></span>Opening…';
      if (cancelBtn) cancelBtn.disabled = true;
    }
    window.openbeltSheet.decide(decision);
  }

  card.addEventListener("click", (e) => {
    if (e.target.closest("#btn-cancel")) choose("cancel");
    else if (e.target.closest("#btn-allow")) choose("allow");
  });

  // Used when the host reuses a prewarmed hidden window: updates DOM, decodes the icon, and resizes synchronously without
  // waiting on requestAnimationFrame (which Chromium pauses on hidden windows).
  window.__obUpdateSheet = async ({ title, version, reason, innerHtml }) => {
    decided = false;
    if (title) document.title = title;
    card.setAttribute("data-version", String(version || "live"));
    card.setAttribute("data-reason", String(reason || "install"));
    card.innerHTML = innerHtml;
    wireDetails();
    const img = document.getElementById("sheet-icon");
    if (img && typeof img.decode === "function") await img.decode().catch(() => {});
    syncLayout();
    return true;
  };

  wireDetails();
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => requestAnimationFrame(syncLayout)).observe(wrap);
  }
  addEventListener("load", () => requestAnimationFrame(syncLayout));
  requestAnimationFrame(syncLayout);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") choose("cancel");
  });
</script>
</body>
</html>`
}

module.exports = { buildPermissionSheetCard, buildPermissionSheetHtml }
