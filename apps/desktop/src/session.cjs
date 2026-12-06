const { app, desktopCapturer, session, shell } = require("electron")

const { errorFields } = require("./debug.cjs")

const { startDeviceSync } = require("./devices.cjs")

const { startStudioRunner } = require("./studio-runner.cjs")

const { safeOrigin, workspaceOriginOf } = require("./util.cjs")

const DEFAULT_WORKSPACE_URL = "https://openbelt.com/start"

const PREFETCH_TTL_MS = 15_000

const MAX_PREFETCH_CACHE = 24

/**
 * @param {import("electron").BrowserWindow | import("electron").WebContents} target
 * @param {string} origin
 */
function attachNavigationGuard(target, origin) {
  const wc = "webContents" in target ? target.webContents : target
  const workspaceOrigin = workspaceOriginOf(origin)

  /** @param {string} url */
  const allowNav = (url) => {
    try {
      const parsed = new URL(url)

      if (parsed.origin === origin) return true

      if (parsed.protocol === "data:") return true

      if (
        workspaceOrigin &&
        parsed.origin === workspaceOrigin &&
        (parsed.pathname === "/signin" || parsed.pathname.startsWith("/_signin/"))
      ) {
        return true
      }
    } catch {}

    return false
  }

  /** @param {import("electron").ElectronEvent} event @param {string} url */
  const guard = (event, url) => {
    if (allowNav(url)) return

    event.preventDefault()

    try {
      const parsed = new URL(url)

      if (["http:", "https:", "mailto:"].includes(parsed.protocol)) {
        shell.openExternal(url).catch(() => {})
      }
    } catch {}
  }

  wc.on("will-navigate", guard)
  wc.on("will-redirect", guard)
  wc.on("will-attach-webview", (event) => event.preventDefault())
}

/**
 * @returns {boolean}
 */
function getLoginItemEnabled() {
  if (!app.isPackaged || process.env.OPENBELT_DESKTOP_EPHEMERAL === "1") return false

  try {
    return app.getLoginItemSettings().openAtLogin
  } catch {
    return false
  }
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   refreshHostTrayMenu: () => void
 *   runInstallFlow: (origin: string, options?: import("./types.d.ts").RunInstallOptions) => Promise<import("./types.d.ts").InstallFlowResult>
 *   removeInstalledApp: (origin: string) => void
 *   cancelPermissionSheet: (origin: string) => boolean
 *   openWorkspaceWindow: (url: string, options?: { focusExisting?: boolean }) => Promise<{ ok: boolean; url: string; origin?: string; error?: string }>
 *   studioMgr: () => import("./types.d.ts").StudioAgentManager | null
 * }} deps
 */
function createSessionManager(state, deps) {
  /**
   * @param {string | null | undefined} origin
   * @returns {import("./types.d.ts").DeviceSyncHandle | null}
   */
  function syncForOrigin(origin) {
    if (!origin) return null

    const direct = state.deviceSyncs.get(origin)

    if (direct) return direct

    for (const sync of state.deviceSyncs.values()) {
      try {
        const canonical = sync.canonical(origin)

        if (sync.ours(canonical)) return sync
      } catch {}
    }

    return null
  }

  /**
   * @param {string} origin
   * @returns {string}
   */
  function canonicalOrigin(origin) {
    if (!origin) return origin

    const sync = syncForOrigin(origin)

    return sync ? sync.canonical(origin) : origin
  }

  /**
   * @param {string} origin
   * @returns {import("electron").Session}
   */
  function getWorkspaceSession(origin) {
    const rawHost = new URL(origin).host
    const sep = rawHost.indexOf("--")
    const workspaceHost = sep === -1 ? rawHost : rawHost.slice(sep + 2)
    const hostKey = workspaceHost.replaceAll(/[^a-z0-9.-]/gi, "_")

    const partition =
      process.env.OPENBELT_DESKTOP_EPHEMERAL === "1"
        ? `openbelt-ephemeral-${hostKey}`
        : `persist:openbelt-${hostKey}`

    const ses = session.fromPartition(partition)

    if (!state.wiredSessions.has(ses)) {
      state.wiredSessions.add(ses)

      ses.webRequest.onBeforeSendHeaders((details, cb) => {
        const headers = { ...details.requestHeaders }
        const reqUrl = details.url

        if (details.resourceType === "mainFrame" || reqUrl.includes("/_pwa/")) {
          headers["x-openbelt-desktop"] = "1"
        }

        if (process.env.OPENBELT_DESKTOP_VIEWER_HEADER) {
          const viewer = process.env.OPENBELT_DESKTOP_VIEWER_HEADER
          headers["tailscale-user-login"] = viewer
          headers["tailscale-user-name"] = viewer.split("@")[0] || viewer
        }

        cb({ requestHeaders: headers })
      })

      ses.webRequest.onHeadersReceived((details, cb) => {
        if (details.resourceType === "mainFrame" && details.webContentsId) {
          const hdr = details.responseHeaders || {}
          const v = hdr["x-openbelt-version"] || hdr["X-OpenBelt-Version"]

          if (v && v[0]) {
            const prev = state.liveVersions.get(details.webContentsId)
            state.liveVersions.set(details.webContentsId, v[0])
            const appOrigin = state.windowOrigins.get(details.webContentsId)

            if (appOrigin && prev && prev !== v[0]) {
              const grant = state.store.getGrant(appOrigin)

              if (grant?.version && grant.version !== v[0]) {
                state.log("app.version_changed", { app: appOrigin, from: grant.version, to: v[0] })
                deps.refreshHostTrayMenu()
              }
            }
          }
        }

        cb({ cancel: false })
      })

      ses.setDisplayMediaRequestHandler((request, callback) => {
        void (async () => {
          try {
            const frame = request.frame
            const frameUrl = frame && frame.url
            const contents = frame && frame.webContents

            if (!frameUrl || !contents) {
              callback({})

              return
            }

            const frameOrigin = safeOrigin(frameUrl)
            const expected = state.windowOrigins.get(contents.id)

            if (!frameOrigin || !expected || expected !== frameOrigin) {
              callback({})

              return
            }

            const liveVersion = state.liveVersions.get(contents.id) || null

            const auth = state.store.verifyGrant({
              origin: frameOrigin,
              cap: "desktop.capture",
              liveVersion,
            })

            if (!auth.ok) {
              callback({})

              return
            }

            const pending = state.pendingCaptureStreams.get(contents.id)
            state.pendingCaptureStreams.delete(contents.id)
            const activePending = pending && pending.expiresAt > Date.now() ? pending : null
            const wantSourceId = activePending?.sourceId || null
            const wantAudio = Boolean(activePending?.audio)

            const sources = await desktopCapturer.getSources({
              types: ["screen", "window"],
              thumbnailSize: { width: 1, height: 1 },
            })

            const chosen =
              (wantSourceId ? sources.find((s) => s.id === wantSourceId) : null) ||
              sources.find((s) => s.id.startsWith("screen:")) ||
              sources[0] ||
              null

            if (!chosen) {
              callback({})

              return
            }

            /** @type {{ video: import("electron").DesktopCapturerSource; audio?: string }} */
            const response = { video: chosen }

            if (wantAudio && process.platform !== "linux") {
              response.audio = "loopback"
            }

            callback(response)
          } catch {
            callback({})
          }
        })()
      })
    }

    return ses
  }

  /**
   * @param {string} url
   * @param {string} origin
   * @param {Record<string, string>} [extraHeaders]
   * @returns {Promise<Response>}
   */
  async function fetchWithSession(url, origin, extraHeaders = {}) {
    const ses = getWorkspaceSession(origin)

    /** @type {Record<string, string>} */
    const headers = { "x-openbelt-desktop": "1", ...extraHeaders }

    if (process.env.OPENBELT_DESKTOP_VIEWER_HEADER) {
      const viewer = process.env.OPENBELT_DESKTOP_VIEWER_HEADER
      headers["tailscale-user-login"] = viewer
      headers["tailscale-user-name"] = viewer.split("@")[0] || viewer
    }

    return ses.fetch(url, { headers, credentials: "include" })
  }

  /**
   * @param {string} origin
   * @returns {Promise<import("./types.d.ts").FetchedDesktopMetadata>}
   */
  async function fetchDesktopMetadata(origin) {
    const normalized = new URL(origin).origin
    let res = await fetchWithSession(`${normalized}/_pwa/desktop.json`, normalized)

    if (res.status === 401) {
      // Private app host hasn't received its host-only cookie yet: trigger the silent workspace -> app handoff once.
      try {
        await fetchWithSession(`${normalized}/`, normalized, { accept: "text/html" })
      } catch {}

      res = await fetchWithSession(`${normalized}/_pwa/desktop.json`, normalized)
    }

    if (!res.ok) {
      throw new Error(`Could not load ${normalized}/_pwa/desktop.json (${res.status})`)
    }

    /** @type {import("./types.d.ts").AppMeta | null} */
    const meta = await res.json()

    if (!meta || typeof meta !== "object") {
      throw new Error(`Invalid metadata from ${normalized}/_pwa/desktop.json`)
    }

    /** @type {Buffer | null} */
    let iconPng = null

    if (meta.iconUrl) {
      try {
        const iconRes = await fetchWithSession(meta.iconUrl, normalized)

        if (iconRes.ok) {
          iconPng = Buffer.from(await iconRes.arrayBuffer())
        }
      } catch {}
    }

    return { meta: { ...meta, origin: normalized }, iconPng }
  }

  /**
   * @param {number} [now]
   */
  function prunePrefetchCache(now = Date.now()) {
    for (const [key, entry] of state.prefetchCache.entries()) {
      if (now - entry.at >= PREFETCH_TTL_MS) state.prefetchCache.delete(key)
    }

    while (state.prefetchCache.size >= MAX_PREFETCH_CACHE) {
      const oldestKey = state.prefetchCache.keys().next().value

      if (oldestKey === undefined) break

      state.prefetchCache.delete(oldestKey)
    }
  }

  /**
   * @param {string} originUrl
   * @returns {Promise<import("./types.d.ts").FetchedDesktopMetadata>}
   */
  function prefetchDesktopMetadata(originUrl) {
    const normalized = new URL(originUrl).origin
    const now = Date.now()
    const existing = state.prefetchCache.get(normalized)

    if (existing && now - existing.at < PREFETCH_TTL_MS) return existing.promise

    prunePrefetchCache(now)

    const promise = fetchDesktopMetadata(normalized).catch((err) => {
      if (state.prefetchCache.get(normalized)?.promise === promise) {
        state.prefetchCache.delete(normalized)
      }

      throw err
    })

    state.prefetchCache.set(normalized, { at: now, promise })

    return promise
  }

  /**
   * @param {string} originUrl
   * @returns {Promise<import("./types.d.ts").FetchedDesktopMetadata>}
   */
  function consumePrefetchedMetadata(originUrl) {
    const normalized = new URL(originUrl).origin
    const cached = state.prefetchCache.get(normalized)
    state.prefetchCache.delete(normalized)

    if (cached && Date.now() - cached.at < PREFETCH_TTL_MS) return cached.promise

    return fetchDesktopMetadata(normalized)
  }

  /**
   * @param {string} workspaceOrigin
   * @returns {import("./types.d.ts").StudioRunnerHandle | null}
   */
  function ensureStudioRunner(workspaceOrigin) {
    const existing = state.studioRunners.get(workspaceOrigin)

    if (existing) {
      existing.wake()

      return existing
    }

    const mgr = deps.studioMgr()

    if (!mgr) return null

    const runner = startStudioRunner({
      workspaceUrl: workspaceOrigin,
      device: state.hostDevice,
      session: getWorkspaceSession(workspaceOrigin),
      studioMgr: mgr,
      log: state.log,
    })

    state.studioRunners.set(workspaceOrigin, runner)

    return runner
  }

  /**
   * @param {string} workspaceUrl
   * @returns {import("./types.d.ts").DeviceSyncHandle}
   */
  function ensureWorkspaceSync(workspaceUrl) {
    const workspaceOrigin = new URL(workspaceUrl).origin
    ensureStudioRunner(workspaceOrigin)

    const existing = state.deviceSyncs.get(workspaceOrigin)

    if (existing) return existing

    const sync = startDeviceSync({
      workspaceUrl: workspaceOrigin,
      configDir: state.configDir,
      store: state.store,
      session: getWorkspaceSession(workspaceOrigin),
      install: (origin) => deps.runInstallFlow(origin, { fromSync: true }),
      remove: deps.removeInstalledApp,
      cancelPrompt: deps.cancelPermissionSheet,
      log: (event, fields) => {
        const entry = state.log(event, fields)

        if (event === "sync.signed_in") {
          state.studioRunners.get(workspaceOrigin)?.wake()
        }

        return entry
      },
    })

    state.deviceSyncs.set(workspaceOrigin, sync)

    // Before one-app-one-install, an app opened at another address of this workspace was installed twice into the same
    // .app: keep the record under the sync's address and forget the other (its files are the same bundle, so none are touched).
    for (const rec of state.store.listApps()) {
      const canonical = sync.canonical(rec.origin)
      const kept = canonical === rec.origin ? null : state.store.getApp(canonical)

      if (kept && kept.shimPath === rec.shimPath) {
        state.store.revokeGrant(rec.origin)
        state.store.removeApp(rec.origin)
        state.log("app.duplicate_forgotten", { app: rec.origin, kept: canonical })
      }
    }

    return sync
  }

  /**
   * @param {boolean} enabled
   * @returns {boolean}
   */
  function setLoginItemEnabled(enabled) {
    if (!app.isPackaged || process.env.OPENBELT_DESKTOP_EPHEMERAL === "1") return false

    try {
      app.setLoginItemSettings({ openAtLogin: enabled })
      state.log("login_item.updated", { openAtLogin: enabled })

      return true
    } catch (err) {
      state.log("login_item.failed", errorFields(err))

      return false
    }
  }

  function ensureFirstRunLoginItem() {
    if (!app.isPackaged || process.env.OPENBELT_DESKTOP_EPHEMERAL === "1" || state.appQuitting) {
      return
    }

    // Never trigger macOS's "Login Item Added" banner while the first-run intro overlay is up.
    if (state.introWindow && !state.introWindow.isDestroyed()) return

    const prefs = state.store.loadPreferences()

    if (prefs.loginItemConfigured) return

    setLoginItemEnabled(true)

    try {
      state.store.updatePreferences({ loginItemConfigured: true })
    } catch {}
  }

  /**
   * @returns {string}
   */
  function resolveWorkspaceUrl() {
    const configured = process.env.OPENBELT_DESKTOP_WORKSPACE

    if (configured) {
      try {
        const parsed = new URL(configured)

        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return parsed.toString()
        }
      } catch {}
    }

    for (const ws of state.store.listWorkspaces()) {
      try {
        const parsed = new URL(ws)

        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return parsed.toString()
        }
      } catch {}
    }

    for (const item of state.store.listApps()) {
      try {
        const parsed = new URL(item.origin)
        const sep = parsed.host.indexOf("--")

        if (sep !== -1) {
          return `${parsed.protocol}//${parsed.host.slice(sep + 2)}`
        }
      } catch {}
    }

    return DEFAULT_WORKSPACE_URL
  }

  /**
   * @param {string} [source]
   * @param {{ focusExisting?: boolean }} [options]
   * @returns {Promise<{ ok: boolean; url: string; skipped?: boolean }>}
   */
  async function openWorkspace(source = "tray", { focusExisting = false } = {}) {
    const url = resolveWorkspaceUrl()

    if (process.env.OPENBELT_DESKTOP_NO_EXTERNAL_OPEN === "1") {
      state.log("workspace.open", { source, url, skipped: true })

      return { ok: true, url, skipped: true }
    }

    state.log("workspace.open", { source, url })

    try {
      const result = await deps.openWorkspaceWindow(url, { focusExisting })

      if (!result.ok) {
        state.log("workspace.open_failed", { source, url, error: result.error })

        return { ok: false, url }
      }

      return { ok: true, url: result.url }
    } catch (err) {
      state.log("workspace.open_failed", { source, url, ...errorFields(err) })

      return { ok: false, url }
    }
  }

  return {
    PREFETCH_TTL_MS,
    syncForOrigin,
    canonicalOrigin,
    getWorkspaceSession,
    fetchWithSession,
    fetchDesktopMetadata,
    prefetchDesktopMetadata,
    consumePrefetchedMetadata,
    ensureWorkspaceSync,
    attachNavigationGuard,
    getLoginItemEnabled,
    setLoginItemEnabled,
    ensureFirstRunLoginItem,
    openWorkspace,
  }
}

module.exports = { createSessionManager, PREFETCH_TTL_MS }
