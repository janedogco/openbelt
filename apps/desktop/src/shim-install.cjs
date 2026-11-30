const { spawn, spawnSync } = require("node:child_process")

const fs = require("node:fs")

const path = require("node:path")

const { app, globalShortcut } = require("electron")

const { errorFields, installTiming, realPath } = require("./debug.cjs")

const { capabilitiesFromDesktop } = require("./grants.cjs")

const { installShim, LSREGISTER, stageMacShim } = require("./shims.cjs")

const { parseClickAt, safeOrigin } = require("./util.cjs")

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   syncForOrigin: (origin: string | null | undefined) => import("./types.d.ts").DeviceSyncHandle | null
 *   fetchWithSession: (url: string, origin: string, extraHeaders?: Record<string, string>) => Promise<Response>
 *   consumePrefetchedMetadata: (origin: string) => Promise<import("./types.d.ts").FetchedDesktopMetadata>
 *   closePendingSheet: (origin: string | null) => void
 *   openPermissionSheet: (options: {
 *     meta: import("./types.d.ts").AppMeta
 *     iconPng: Buffer | null
 *     reason?: string
 *     previousVersion?: string | null
 *     previousGrant?: import("./types.d.ts").GrantRecord | null
 *     center?: import("electron").Point | null
 *     timing?: import("./types.d.ts").InstallTiming | null
 *     onShown?: ((ok: boolean) => void) | null
 *     holdUntilWindow?: boolean
 *   }) => Promise<string>
 *   ensureMenuBarApp: (meta: import("./types.d.ts").AppMeta, iconPng: Buffer | null) => Promise<import("./types.d.ts").PopoverEntry | null>
 *   destroyPopover: (origin: string) => boolean
 *   refreshHostTrayMenu: () => void
 *   launchInstalledApp: (originUrl: string, options?: { path?: string }) => Promise<import("electron").BrowserWindow | null>
 * }} deps
 */
function createShimInstaller(state, deps) {
  /**
   * @param {string} originUrl
   * @param {{
   *   launchAfter?: boolean
   *   center?: import("electron").Point | null
   *   onShown?: ((ok: boolean) => void) | null
   *   timing?: import("./types.d.ts").InstallTiming | null
   * }} [options]
   * @returns {Promise<import("./types.d.ts").InstallFlowResult>}
   */
  async function installFlow(
    originUrl,
    { launchAfter = true, center = null, onShown = null, timing = null } = {},
  ) {
    // Serialize permission sheets across concurrent install requests so two prompts never stack on top of each other.
    state.queuedInstalls += 1

    /** @type {{ release: (() => void) | null }} */
    const turnHolder = { release: null }

    const turn = state.sheetQueue.then(
      () =>
        new Promise((resolve) => {
          turnHolder.release = () => resolve(undefined)
        }),
    )

    const waitMyTurn = state.sheetQueue
    state.sheetQueue = turn.catch(() => {})

    await waitMyTurn
    timing?.mark("turn")

    /** @type {{ current: ReturnType<typeof stageMacShim> | null }} */
    const stagedRef = { current: null }

    /** @type {ReturnType<typeof setTimeout> | null} */
    let stageTimer = null
    let committed = false

    try {
      const normalizedOrigin = new URL(originUrl).origin
      const existingGrant = state.store.getGrant(normalizedOrigin)

      /** @type {import("./types.d.ts").FetchedDesktopMetadata} */
      let fetched

      try {
        fetched = await deps.consumePrefetchedMetadata(originUrl)
      } catch (err) {
        onShown?.(false)
        throw err
      }

      const { meta, iconPng } = fetched
      timing?.mark("metadata")

      if (state.cancelledPendingInstalls.delete(normalizedOrigin)) {
        onShown?.(false)

        return { ok: false, cancelled: true }
      }

      const needsReapproval = Boolean(existingGrant && existingGrant.version !== meta.version)

      // On macOS, build and ad-hoc sign the .app bundle in a hidden staging dir while the person reads the sheet
      // (30 ms delay so the sheet paints first). Cancelled installs discard the staging dir with zero side effects.
      if (process.platform === "darwin") {
        stageTimer = setTimeout(() => {
          try {
            stagedRef.current = stageMacShim({
              meta,
              iconPng,
              configDir: state.configDir,
              desktopRoot: state.desktopRoot,
              execPath: process.execPath,
              isPackaged: app.isPackaged,
            })
          } catch {}
        }, 30)
      }

      const decision = await deps.openPermissionSheet({
        meta,
        iconPng,
        reason: needsReapproval ? "version_changed" : "install",
        previousVersion: existingGrant?.version || null,
        previousGrant: existingGrant || null,
        center,
        timing,
        onShown,
        holdUntilWindow: launchAfter,
      })

      if (stageTimer) {
        clearTimeout(stageTimer)
        stageTimer = null
      }

      timing?.mark("decision", decision)

      if (decision === "cancel") {
        stagedRef.current?.discard()
        stagedRef.current = null
        deps.closePendingSheet(meta.origin)

        return { ok: false, cancelled: true }
      }

      const { caps, shortcuts } =
        decision === "allow" ? capabilitiesFromDesktop(meta.desktop) : { caps: [], shortcuts: [] }

      const grant = state.store.saveGrant(meta.origin, {
        version: meta.version,
        caps,
        shortcuts,
        mode: decision === "allow" ? "granted" : "sandbox",
      })

      const shim = stagedRef.current
        ? stagedRef.current.commit({
            meta,
            iconPng,
            configDir: state.configDir,
            registerNow: !launchAfter,
          })
        : installShim({
            meta,
            iconPng,
            configDir: state.configDir,
            desktopRoot: state.desktopRoot,
            execPath: process.execPath,
            isPackaged: app.isPackaged,
            registerNow: !launchAfter,
          })

      committed = true
      timing?.mark("shim_built", stagedRef.current ? "prestaged" : "cold")

      const prevRec = state.store.getApp(meta.origin)

      const startAtLoginEnabled =
        decision === "allow" && meta.desktop?.startAtLogin === true
          ? (prevRec?.startAtLoginEnabled ?? true)
          : false

      state.store.saveApp(meta.origin, {
        slug: meta.slug,
        name: meta.name ?? meta.slug,
        workspace: meta.workspace ?? "workspace",
        version: meta.version ?? null,
        desktop: meta.desktop ?? null,
        description: meta.description ?? null,
        color: meta.color ?? null,
        shimPath: shim.shimPath,
        execName: shim.execName ?? null,
        iconPath: shim.iconPath ?? null,
        bundleId: shim.bundleId ?? null,
        serverName: shim.serverName ?? null,
        cdhash: shim.cdhash ?? null,
        uniqueBytes: shim.uniqueBytes,
        hostApp: shim.hostApp ?? null,
        startAtLoginEnabled,
      })
      state.log("install.shim", {
        app: meta.origin,
        shimPath: shim.shimPath,
        signed: shim.signed,
        cdhash: shim.cdhash ?? null,
        uniqueBytes: shim.uniqueBytes,
      })

      if (decision === "allow" && meta.desktop?.menuBar?.path) {
        await deps.ensureMenuBarApp(meta, iconPng)
      }

      deps.refreshHostTrayMenu()

      if (launchAfter) {
        state.justInstalledMeta.set(meta.origin, { at: Date.now(), meta, iconPng })
        await deps.launchInstalledApp(meta.origin)

        // On macOS, warm the app's URL in Electron's session while the AppShimHost connects (~430 ms).
        if (process.platform === "darwin" && state.appShimServerActive) {
          void deps
            .fetchWithSession(`${meta.origin}/`, meta.origin)
            .then((r) => r.arrayBuffer())
            .catch(() => {})
        }

        state.log("install.launched", {
          app: meta.origin,
          mode: state.appShimServerActive ? "appshim" : "single-host",
        })
      }

      return { ok: true, decision, grant, shim, meta }
    } catch (err) {
      deps.closePendingSheet(safeOrigin(originUrl))
      throw err
    } finally {
      if (stageTimer) clearTimeout(stageTimer)

      if (stagedRef.current && !committed) {
        try {
          stagedRef.current.discard()
        } catch {}
      }

      state.queuedInstalls = Math.max(0, state.queuedInstalls - 1)
      turnHolder.release?.()
    }
  }

  /**
   * @param {string} requestedUrl
   * @param {import("./types.d.ts").RunInstallOptions} [options]
   * @returns {Promise<import("./types.d.ts").InstallFlowResult>}
   */
  async function runInstallFlow(requestedUrl, options = {}) {
    // One app, one install: the same app opened at another address of the synced workspace is installed under the
    // address the sync uses, and a click while the sync is already installing it doesn't start a second one.
    const requested = safeOrigin(requestedUrl)
    const sync = deps.syncForOrigin(requested)
    const origin = requested && sync ? sync.canonical(requested) : requested
    const originUrl = origin ?? requestedUrl
    state.log("install.start", {
      app: origin,
      requested: requested === origin ? undefined : requested,
      fromSync: Boolean(options.fromSync),
    })

    if (!options.fromSync && origin && sync?.installing(origin)) {
      state.log("install.cancelled", { app: origin, decision: "already-installing" })

      return { ok: false, decision: "already-installing" }
    }

    const finishClaim = !options.fromSync && origin ? sync?.claimLocalInstall(origin) : null
    const clickAt = parseClickAt(options.clickAt ?? options.fx?.clickAt)
    const timing = installTiming(state.log, origin, clickAt)

    if (origin) state.activeInstallTimings.set(origin, timing)

    /** @type {{ resolve: ((val: { ok: boolean; decision: string }) => void) | null }} */
    const waiter = { resolve: null }

    /** @type {Promise<{ ok: boolean; decision: string }>} */
    const waitPromise = new Promise((resolve) => {
      waiter.resolve = resolve
    })

    if (origin) state.activeInstallPromises.set(origin, waitPromise)

    try {
      /** @type {Parameters<typeof installFlow>[1]} */
      const flowOpts = { timing }

      if (options.launchAfter !== undefined) flowOpts.launchAfter = options.launchAfter

      if (options.center !== undefined) flowOpts.center = options.center

      if (options.onShown !== undefined) flowOpts.onShown = options.onShown

      const result = await installFlow(originUrl, flowOpts)
      timing.mark("finished", result.decision ?? (result.ok ? "allow" : "cancel"))
      timing.report("done")

      if (
        origin &&
        state.activeInstallTimings.get(origin) === timing &&
        (!result.ok || options.launchAfter === false)
      ) {
        state.activeInstallTimings.delete(origin)
      }

      await finishClaim?.(result.ok || Boolean(origin && state.store.getApp(origin)))
      state.log(result.ok ? "install.done" : "install.cancelled", {
        app: origin,
        decision: result.decision ?? "cancel",
      })
      waiter.resolve?.({ ok: result.ok, decision: result.decision ?? "cancel" })

      return result
    } catch (err) {
      if (origin && state.activeInstallTimings.get(origin) === timing) {
        state.activeInstallTimings.delete(origin)
      }

      await finishClaim?.(Boolean(origin && state.store.getApp(origin)))
      state.log("install.failed", { app: origin, ...errorFields(err) })
      waiter.resolve?.({ ok: false, decision: "error" })
      throw err
    } finally {
      if (origin) state.cancelledPendingInstalls.delete(origin)

      if (origin && state.activeInstallPromises.get(origin) === waitPromise) {
        state.activeInstallPromises.delete(origin)
      }
    }
  }

  /**
   * Uninstall: close its window, quit its macOS AppShimHost (if connected), free shortcuts, unregister and delete its shim and grant.
   * @param {string} origin
   */
  function removeInstalledApp(origin) {
    const rec = state.store.getApp(origin)
    const entry = state.appWindows.get(origin)
    const shim = state.connectedShims.get(origin) ?? entry?.appShim ?? null

    const started = Date.now()
    let shimQuitPid = null

    if (entry?.win && !entry.win.isDestroyed()) entry.win.close()

    deps.destroyPopover(origin)

    for (const [accel, info] of state.registeredShortcuts.entries()) {
      if (info.origin === origin) {
        globalShortcut.unregister(accel)
        state.registeredShortcuts.delete(accel)
      }
    }

    if (shim && shim.isConnected()) {
      shimQuitPid = shim.pid
      shim.quit()
    }

    /** @type {string | number | null} */
    let lsregister = null

    if (rec?.shimPath && fs.existsSync(rec.shimPath)) {
      if (process.platform === "darwin") {
        const origPath = realPath(rec.shimPath)
        const trashDir = path.join(state.configDir, ".removing")

        const trashPath = path.join(
          trashDir,
          `${Date.now()}-${Math.random().toString(16).slice(2, 8)}-${path.basename(rec.shimPath)}`,
        )

        try {
          fs.mkdirSync(trashDir, { recursive: true })
          fs.renameSync(rec.shimPath, trashPath)

          const bg = spawn(
            "/bin/sh",
            [
              "-c",
              '"$1" -u "$2" >/dev/null 2>&1; "$1" -u "$3" >/dev/null 2>&1; rm -rf "$3"',
              "_",
              LSREGISTER,
              origPath,
              trashPath,
            ],
            { detached: true, stdio: "ignore" },
          )

          bg.unref()
          lsregister = "async"
        } catch {
          lsregister = spawnSync(LSREGISTER, ["-u", origPath], { timeout: 30_000 }).status
          fs.rmSync(rec.shimPath, { recursive: true, force: true })
        }
      } else {
        fs.rmSync(rec.shimPath, { recursive: true, force: true })
      }
    }

    if (rec?.iconPath) fs.rmSync(rec.iconPath, { force: true })

    state.log("app.remove", {
      app: origin,
      shimQuitPid,
      waitedMs: Date.now() - started,
      lsregister,
    })

    deps.closePendingSheet(origin)
    state.prefetchCache.delete(origin)
    state.justInstalledMeta.delete(origin)
    state.activeInstallTimings.delete(origin)
    state.store.revokeGrant(origin)
    state.store.removeApp(origin)
    state.store.removeWindowBounds(origin)
    deps.refreshHostTrayMenu()
  }

  return {
    runInstallFlow,
    removeInstalledApp,
  }
}

module.exports = { createShimInstaller }
