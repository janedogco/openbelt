const fs = require("node:fs")

const os = require("node:os")

const path = require("node:path")

/**
 * @returns {string}
 */
function resolveConfigDir() {
  if (process.env.OPENBELT_DESKTOP_HOME) {
    return path.resolve(process.env.OPENBELT_DESKTOP_HOME)
  }

  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "OpenBelt Desktop")
  }

  return path.join(os.homedir(), ".config", "openbelt-desktop")
}

/**
 * @template T
 * @param {string} filePath
 * @param {T} fallback
 * @returns {T}
 */
function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"))
  } catch {
    return fallback
  }
}

/**
 * @param {string} filePath
 * @param {unknown} value
 */
function writeJsonFile(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8")
  fs.renameSync(tmp, filePath)
}

/**
 * @param {import("./types.d.ts").DesktopBlock | null | undefined} desktop
 * @returns {{ caps: Array<string>; shortcuts: Array<string> }}
 */
function capabilitiesFromDesktop(desktop) {
  /** @type {Array<string>} */
  const caps = []

  /** @type {Array<string>} */
  const shortcuts = []

  if (!desktop || typeof desktop !== "object") {
    return { caps, shortcuts }
  }

  if (desktop.floating === true) caps.push("desktop.floating")

  if (desktop.tray === true) caps.push("desktop.tray")

  if (
    desktop.menuBar &&
    typeof desktop.menuBar === "object" &&
    typeof desktop.menuBar.path === "string"
  ) {
    caps.push("desktop.menubar")
  }

  if (desktop.startAtLogin === true) caps.push("desktop.startAtLogin")

  if (Array.isArray(desktop.shortcuts) && desktop.shortcuts.length > 0) {
    caps.push("desktop.shortcut")

    for (const item of desktop.shortcuts) {
      if (typeof item === "string" && item.trim() !== "") shortcuts.push(item.trim())
    }
  }

  if (desktop.notify === true) caps.push("desktop.notify")

  if (desktop.capture === true) caps.push("desktop.capture")

  if (desktop.clipboard === true) caps.push("desktop.clipboard")

  return { caps, shortcuts }
}

class GrantStore {
  /**
   * @param {string} [configDir]
   */
  constructor(configDir = resolveConfigDir()) {
    this.configDir = configDir
    this.grantsPath = path.join(configDir, "grants.json")
    this.appsPath = path.join(configDir, "apps.json")
    this.windowStatePath = path.join(configDir, "window-state.json")
    this.preferencesPath = path.join(configDir, "preferences.json")
    this.workspacesPath = path.join(configDir, "workspaces.json")
  }

  /**
   * @returns {Array<string>}
   */
  listWorkspaces() {
    const raw = readJsonFile(this.workspacesPath, /** @type {Array<string>} */ ([]))

    return Array.isArray(raw) ? raw.filter((u) => typeof u === "string" && u !== "") : []
  }

  /**
   * @param {string} origin
   * @returns {Array<string>}
   */
  addWorkspace(origin) {
    const list = this.listWorkspaces()

    if (list.includes(origin)) return list

    const next = [...list, origin]
    writeJsonFile(this.workspacesPath, next)

    return next
  }

  /**
   * @returns {import("./types.d.ts").DesktopPreferences}
   */
  loadPreferences() {
    return readJsonFile(this.preferencesPath, {})
  }

  /**
   * @param {import("./types.d.ts").DesktopPreferences} patch
   * @returns {import("./types.d.ts").DesktopPreferences}
   */
  updatePreferences(patch) {
    const next = { ...this.loadPreferences(), ...patch }
    writeJsonFile(this.preferencesPath, next)

    return next
  }

  /**
   * @returns {boolean}
   */
  hasSeenIntro() {
    return this.loadPreferences().introSeen === true
  }

  /**
   * @param {string} [reason]
   * @returns {import("./types.d.ts").DesktopPreferences}
   */
  markIntroSeen(reason = "get-started") {
    return this.updatePreferences({
      introSeen: true,
      introSeenAt: new Date().toISOString(),
      introDismissedBy: reason,
    })
  }

  /**
   * @returns {Record<string, import("./types.d.ts").GrantRecord>}
   */
  loadGrants() {
    return readJsonFile(this.grantsPath, {})
  }

  /**
   * @param {string} origin
   * @returns {import("./types.d.ts").GrantRecord | null}
   */
  getGrant(origin) {
    const all = this.loadGrants()

    return all[origin] ?? null
  }

  /**
   * @param {string} origin
   * @param {{ version: string | null | undefined; caps: Array<string>; shortcuts: Array<string>; mode: string }} opts
   * @returns {import("./types.d.ts").GrantRecord}
   */
  saveGrant(origin, { version, caps, shortcuts, mode }) {
    const all = this.loadGrants()

    /** @type {import("./types.d.ts").GrantRecord} */
    const record = {
      version: version ?? null,
      caps: Array.isArray(caps) ? [...new Set(caps)] : [],
      shortcuts: Array.isArray(shortcuts) ? [...new Set(shortcuts)] : [],
      mode: mode === "sandbox" ? "sandbox" : "granted",
      approvedAt: new Date().toISOString(),
    }

    all[origin] = record
    writeJsonFile(this.grantsPath, all)

    return record
  }

  /**
   * @param {string} origin
   * @param {{ caps?: Array<string>; shortcuts?: Array<string>; mode?: string }} opts
   * @returns {import("./types.d.ts").GrantRecord | null}
   */
  updateGrantCaps(origin, { caps, shortcuts, mode }) {
    const all = this.loadGrants()
    const prev = all[origin]

    if (!prev) return null

    const nextCaps = Array.isArray(caps) ? [...new Set(caps)] : prev.caps
    const nextShortcuts = Array.isArray(shortcuts) ? [...new Set(shortcuts)] : prev.shortcuts

    /** @type {"granted" | "sandbox"} */
    const nextMode = mode === "sandbox" || nextCaps.length === 0 ? "sandbox" : "granted"

    /** @type {import("./types.d.ts").GrantRecord} */
    const updated = {
      ...prev,
      caps: nextCaps,
      shortcuts: nextCaps.includes("desktop.shortcut") ? nextShortcuts : [],
      mode: nextMode,
      updatedAt: new Date().toISOString(),
    }

    all[origin] = updated
    writeJsonFile(this.grantsPath, all)

    return updated
  }

  /**
   * @param {string} origin
   */
  revokeGrant(origin) {
    const all = this.loadGrants()
    delete all[origin]
    writeJsonFile(this.grantsPath, all)
  }

  /**
   * @returns {Record<string, import("electron").Rectangle & { updatedAt?: string }>}
   */
  loadWindowStates() {
    return readJsonFile(this.windowStatePath, {})
  }

  /**
   * @param {string} origin
   * @returns {import("electron").Rectangle | null}
   */
  getWindowBounds(origin) {
    const all = this.loadWindowStates()
    const b = all[origin]

    if (
      !b ||
      !Number.isFinite(b.x) ||
      !Number.isFinite(b.y) ||
      !Number.isFinite(b.width) ||
      !Number.isFinite(b.height) ||
      b.width < 120 ||
      b.height < 120
    ) {
      return null
    }

    return {
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.round(b.width),
      height: Math.round(b.height),
    }
  }

  /**
   * @param {string} origin
   * @param {import("electron").Rectangle} bounds
   */
  saveWindowBounds(origin, bounds) {
    if (
      !bounds ||
      !Number.isFinite(bounds.x) ||
      !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height) ||
      bounds.width < 120 ||
      bounds.height < 120
    ) {
      return
    }

    const all = this.loadWindowStates()
    all[origin] = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
      updatedAt: new Date().toISOString(),
    }
    writeJsonFile(this.windowStatePath, all)
  }

  /**
   * @param {string} origin
   */
  removeWindowBounds(origin) {
    const all = this.loadWindowStates()

    if (!(origin in all)) return

    delete all[origin]
    writeJsonFile(this.windowStatePath, all)
  }

  /**
   * @param {{ origin: string; cap: string; liveVersion: string | null; accelerator?: string }} opts
   * @returns {import("./types.d.ts").VerifyGrantResult}
   */
  verifyGrant({ origin, cap, liveVersion, accelerator }) {
    const grant = this.getGrant(origin)

    if (!grant) {
      return { ok: false, error: "PERMISSION_DENIED", origin, cap }
    }

    if (liveVersion && grant.version && liveVersion !== grant.version) {
      return {
        ok: false,
        error: "VERSION_CHANGED_REPROMPT_REQUIRED",
        origin,
        cap,
        grantedVersion: grant.version,
        liveVersion,
      }
    }

    if (!Array.isArray(grant.caps) || !grant.caps.includes(cap)) {
      return { ok: false, error: "CAPABILITY_NOT_GRANTED", origin, cap }
    }

    if (cap === "desktop.shortcut" && accelerator) {
      const allowed = Array.isArray(grant.shortcuts) ? grant.shortcuts : []

      if (!allowed.includes(accelerator)) {
        return { ok: false, error: "SHORTCUT_NOT_DECLARED", origin, accelerator }
      }
    }

    return { ok: true, origin, grant }
  }

  /**
   * @returns {Record<string, import("./types.d.ts").AppRecord>}
   */
  loadApps() {
    return readJsonFile(this.appsPath, {})
  }

  /**
   * @param {string} origin
   * @returns {import("./types.d.ts").AppRecord | null}
   */
  getApp(origin) {
    const all = this.loadApps()

    return all[origin] ?? null
  }

  /**
   * @param {string} origin
   * @param {Omit<import("./types.d.ts").AppRecord, "origin" | "updatedAt">} record
   * @returns {import("./types.d.ts").AppRecord}
   */
  saveApp(origin, record) {
    const all = this.loadApps()

    /** @type {import("./types.d.ts").AppRecord} */
    const next = {
      ...record,
      origin,
      updatedAt: new Date().toISOString(),
    }

    all[origin] = next
    writeJsonFile(this.appsPath, all)

    return next
  }

  /**
   * @param {string} origin
   */
  removeApp(origin) {
    const all = this.loadApps()
    delete all[origin]
    writeJsonFile(this.appsPath, all)
  }

  /**
   * @returns {Array<import("./types.d.ts").AppRecord>}
   */
  listApps() {
    return Object.values(this.loadApps())
  }
}

module.exports = {
  GrantStore,
  capabilitiesFromDesktop,
  resolveConfigDir,
}
