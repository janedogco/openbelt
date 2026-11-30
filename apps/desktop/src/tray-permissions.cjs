const fs = require("node:fs")

const { globalShortcut } = require("electron")

const { capabilitiesFromDesktop } = require("./grants.cjs")

const { CAPABILITY_LABELS } = require("./util.cjs")

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   fetchDesktopMetadata: (origin: string) => Promise<import("./types.d.ts").FetchedDesktopMetadata>
 *   showPermissionSheet: (options: {
 *     meta: import("./types.d.ts").AppMeta
 *     iconPng: Buffer | null
 *     reason?: string
 *     previousVersion?: string | null
 *     previousGrant?: import("./types.d.ts").GrantRecord | null
 *   }) => Promise<string>
 *   destroyPopover: (origin: string) => boolean
 *   ensureMenuBarApp: (meta: import("./types.d.ts").AppMeta, iconPng: Buffer | null) => Promise<import("./types.d.ts").PopoverEntry | null>
 *   refreshHostTrayMenu: () => void
 * }} deps
 */
function createTrayPermissions(state, deps) {
  /**
   * @param {string} origin
   * @param {string} revokedCap
   */
  function applyCapabilityRevocation(origin, revokedCap) {
    const entry = state.appWindows.get(origin)

    if (revokedCap === "desktop.shortcut") {
      for (const [accel, info] of state.registeredShortcuts.entries()) {
        if (info.origin === origin) {
          globalShortcut.unregister(accel)
          state.registeredShortcuts.delete(accel)
        }
      }
    }

    if (revokedCap === "desktop.tray" && entry?.tray && !entry.tray.isDestroyed()) {
      entry.tray.destroy()
      entry.tray = null
    }

    if (revokedCap === "desktop.menubar") {
      deps.destroyPopover(origin)
    }

    if (revokedCap === "desktop.startAtLogin") {
      const rec = state.store.getApp(origin)

      if (rec) state.store.saveApp(origin, { ...rec, startAtLoginEnabled: false })
    }

    if (revokedCap === "desktop.floating" && entry?.win && !entry.win.isDestroyed()) {
      entry.win.setAlwaysOnTop(false)
      entry.win.setIgnoreMouseEvents(false)
    }
  }

  /**
   * @param {string} origin
   * @param {string} cap
   */
  function toggleAppCapability(origin, cap) {
    const rec = state.store.getApp(origin)
    const grant = state.store.getGrant(origin)

    if (!grant) return { ok: false, error: "NO_GRANT" }

    const declared = capabilitiesFromDesktop(rec?.desktop)
    const has = Array.isArray(grant.caps) && grant.caps.includes(cap)
    const nextCaps = has ? grant.caps.filter((c) => c !== cap) : [...grant.caps, cap]
    const nextShortcuts = nextCaps.includes("desktop.shortcut") ? declared.shortcuts : []

    const updated = state.store.updateGrantCaps(origin, {
      caps: nextCaps,
      shortcuts: nextShortcuts,
      mode: nextCaps.length > 0 ? "granted" : "sandbox",
    })

    if (has) {
      applyCapabilityRevocation(origin, cap)
    } else if (cap === "desktop.menubar" && rec?.desktop?.menuBar?.path) {
      /** @type {Buffer | null} */
      let iconPng = null

      if (rec.iconPath && fs.existsSync(rec.iconPath)) {
        try {
          iconPng = fs.readFileSync(rec.iconPath)
        } catch {}
      }

      void deps.ensureMenuBarApp(rec, iconPng).catch(() => {})
    } else if (cap === "desktop.startAtLogin" && rec?.desktop?.startAtLogin) {
      state.store.saveApp(origin, { ...rec, startAtLoginEnabled: true })
    }

    state.log("permissions.toggled", { app: origin, cap, granted: !has, caps: updated?.caps ?? [] })
    deps.refreshHostTrayMenu()

    return { ok: true, granted: !has, grant: updated }
  }

  /**
   * @param {string} origin
   */
  function setAppSandbox(origin) {
    const grant = state.store.getGrant(origin)

    if (!grant) return { ok: false, error: "NO_GRANT" }

    const prevCaps = Array.isArray(grant.caps) ? [...grant.caps] : []

    const updated = state.store.updateGrantCaps(origin, {
      caps: [],
      shortcuts: [],
      mode: "sandbox",
    })

    for (const cap of prevCaps) applyCapabilityRevocation(origin, cap)

    state.log("permissions.sandboxed", { app: origin })
    deps.refreshHostTrayMenu()

    return { ok: true, grant: updated }
  }

  /**
   * @param {string} origin
   * @param {{ reloadOnApprove?: boolean }} [options]
   */
  async function reviewAppPermissions(origin, { reloadOnApprove = false } = {}) {
    const { meta, iconPng } = await deps.fetchDesktopMetadata(origin)
    const existing = state.store.getGrant(origin)

    const versionChanged = Boolean(
      existing?.version && meta.version && existing.version !== meta.version,
    )

    const decision = await deps.showPermissionSheet({
      meta,
      iconPng,
      reason: existing && existing.version !== meta.version ? "version_changed" : "install",
      previousVersion: existing?.version || null,
      previousGrant: existing || null,
    })

    if (decision === "cancel") return { ok: false, error: "CANCELLED" }

    const { caps, shortcuts } =
      decision === "allow" ? capabilitiesFromDesktop(meta.desktop) : { caps: [], shortcuts: [] }

    const grant = state.store.saveGrant(origin, {
      version: meta.version,
      caps,
      shortcuts,
      mode: decision === "allow" ? "granted" : "sandbox",
    })

    const prevRec = state.store.getApp(origin)

    if (prevRec) {
      state.store.saveApp(origin, {
        ...prevRec,
        name: meta.name ?? prevRec.name ?? prevRec.slug,
        version: meta.version ?? prevRec.version ?? null,
        desktop: meta.desktop ?? null,
        description: meta.description ?? prevRec.description ?? null,
        color: meta.color ?? prevRec.color ?? null,
      })
    }

    const winEntry = state.appWindows.get(origin)

    if (winEntry) winEntry.meta = meta

    if (decision === "sandbox") {
      for (const cap of Object.keys(CAPABILITY_LABELS)) applyCapabilityRevocation(origin, cap)
    } else if (meta.desktop?.menuBar?.path) {
      await deps.ensureMenuBarApp(meta, iconPng)
    } else {
      deps.destroyPopover(origin)
    }

    state.log("permissions.updated", {
      app: origin,
      mode: grant.mode,
      version: grant.version,
      caps: grant.caps,
    })
    deps.refreshHostTrayMenu()

    if (reloadOnApprove && versionChanged) {
      if (winEntry && !winEntry.win.isDestroyed() && !winEntry.webContents.isDestroyed()) {
        winEntry.webContents.reload()
      }

      const popEntry = state.appPopovers.get(origin)

      if (popEntry && !popEntry.win.isDestroyed()) {
        popEntry.win.webContents.reload()
      }
    }

    return { ok: true, mode: grant.mode, caps: grant.caps }
  }

  return {
    toggleAppCapability,
    setAppSandbox,
    reviewAppPermissions,
  }
}

module.exports = { createTrayPermissions }
