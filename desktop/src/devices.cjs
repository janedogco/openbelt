// Keeps this computer's installed apps in step with Settings › Devices in the workspace (the platform's devices.ts).
// It registers the computer, polls GET /_desktop/devices/<id> for what it should have, installs what is wanted (the permission
// sheet still asks here), removes what is not, and reports what it did: "prompting", "installed" or "gone".
const crypto = require("node:crypto")

const fs = require("node:fs")

const os = require("node:os")

const path = require("node:path")

const TICK_MS = 3000

const SYNC_NOW_MIN_MS = 250

const BACKOFF_BASE_MS = 5000

const BACKOFF_MAX_MS = 30_000

/**
 * @param {string} configDir
 * @returns {import("./types.d.ts").DeviceIdentity}
 */
function deviceIdentity(configDir) {
  const shortHost = os.hostname().split(".")[0] || "computer"

  if (process.env.OPENBELT_DESKTOP_DEVICE) {
    return { id: process.env.OPENBELT_DESKTOP_DEVICE, name: shortHost }
  }

  const file = path.join(configDir, "device.json")

  try {
    /** @type {{ id?: string; name?: string }} */
    const saved = JSON.parse(fs.readFileSync(file, "utf8"))

    if (saved.id) return { id: saved.id, name: saved.name || shortHost }
  } catch {}

  const identity = { id: crypto.randomUUID().slice(0, 8), name: shortHost }
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify(identity, null, 2))

  return identity
}

/**
 * @param {string} origin
 * @returns {string}
 */
const slugOf = (origin) => new URL(origin).host.split("--")[0] ?? ""

/**
 * @param {{
 *   workspaceUrl: string
 *   configDir: string
 *   store: import("./types.d.ts").GrantStoreLike
 *   session: import("electron").Session
 *   install: (origin: string) => Promise<{ ok: boolean }>
 *   remove: (origin: string) => void | Promise<void>
 *   cancelPrompt?: (origin: string) => boolean
 *   log?: import("./types.d.ts").LogFn
 * }} options
 * @returns {import("./types.d.ts").DeviceSyncHandle}
 */
function startDeviceSync({
  workspaceUrl,
  configDir,
  store,
  session,
  install,
  remove,
  cancelPrompt = () => false,
  log = () => ({ t: "", event: "" }),
}) {
  const device = deviceIdentity(configDir)
  const workspaceHost = new URL(workspaceUrl).host
  const endpoint = `${new URL(workspaceUrl).origin}/_desktop/devices/${encodeURIComponent(device.id)}`

  /** @type {import("./types.d.ts").DeviceSyncState} */
  const state = {
    workspace: new URL(workspaceUrl).origin,
    deviceId: device.id,
    signedIn: null,
    lastPollAt: null,
    lastStatus: null,
    lastError: null,
    consecutiveErrors: 0,
    backoffMs: 0,
  }

  // Logs only changes (signed in or out, a new status or error), not every poll.
  /**
   * @param {number | null} status
   * @param {string | null} error
   */
  const note = (status, error) => {
    const signedIn =
      status === 401 || status === 403
        ? false
        : status !== null && status >= 200 && status < 300
          ? true
          : state.signedIn

    if (signedIn !== state.signedIn)
      log(signedIn ? "sync.signed_in" : "sync.signed_out", { workspace: state.workspace, status })

    if (status !== state.lastStatus || error !== state.lastError)
      log("sync.status", { workspace: state.workspace, status, error })
    Object.assign(state, {
      signedIn,
      lastStatus: status,
      lastError: error,
      lastPollAt: new Date().toISOString(),
    })
  }

  /**
   * @typedef {{ url: string; want: boolean; state: string; app?: string }} RemoteInstall
   */

  /**
   * @param {string} method
   * @param {Record<string, unknown>} [body]
   * @returns {Promise<Array<RemoteInstall>>}
   */
  const call = async (method, body) => {
    /** @type {Response} */
    let res

    try {
      /** @type {{ method: string; credentials: string; headers: Record<string, string>; body?: string }} */
      const init = {
        method,
        credentials: "include",
        headers: { "x-openbelt-desktop": "1", "content-type": "application/json" },
      }

      if (body !== undefined) init.body = JSON.stringify(body)

      res = await session.fetch(endpoint, init)
    } catch (err) {
      note(null, err instanceof Error ? err.message : String(err))
      throw err
    }

    /** @type {{ error?: string; installs?: Array<RemoteInstall> }} */
    const got = await res.json().catch(() => ({}))

    note(res.status, res.ok ? null : got.error || `HTTP ${res.status}`)

    if (!res.ok) throw new Error(got.error || `HTTP ${res.status}`)

    return Array.isArray(got.installs) ? got.installs : []
  }

  /**
   * @param {string} origin
   * @param {string} did
   */
  const report = (origin, did) => call("POST", { kind: "report", app: slugOf(origin), did })

  /**
   * @param {string} origin
   */
  const ours = (origin) => new URL(origin).host.endsWith(`--${workspaceHost}`)

  // The same workspace can be reached at more than one address (localhost, the tailnet name): an app of this workspace
  // opened at another one is still this app, under the address this sync installs it at. Otherwise a click from one address
  // and this sync's install from the other became two installs of one app, with two permission sheets.
  const workspaceName = workspaceHost.split(".")[0]

  /**
   * @param {string} origin
   * @returns {string}
   */
  const canonical = (origin) => {
    const url = new URL(origin)
    const sep = url.host.indexOf("--")

    if (ours(origin) || sep === -1 || url.host.slice(sep + 2).split(".")[0] !== workspaceName)
      return url.origin

    return `${new URL(workspaceUrl).protocol}//${url.host.slice(0, sep)}--${workspaceHost}`
  }

  /** @type {Set<string>} */
  const pending = new Set()

  // Incremented whenever a local install finishes or an app is removed so an in-flight GET poll can't replay stale wants.
  let gen = 0

  /**
   * @param {Array<RemoteInstall>} installs
   * @param {number} [expectedGen]
   */
  const tick = async (installs, expectedGen = gen) => {
    for (const a of store.listApps()) {
      if (ours(a.origin) && a.shimPath && !fs.existsSync(a.shimPath)) {
        await remove(a.origin)
        installs = await report(a.origin, "gone")
      }
    }

    if (gen !== expectedGen) return

    const wanted = new Map(installs.map((i) => [new URL(i.url).origin, i]))

    const installed = new Set(
      store
        .listApps()
        .map((a) => a.origin)
        .filter(ours),
    )

    for (const origin of installed) {
      const i = wanted.get(origin)

      if (!pending.has(origin) && (i === undefined || (i.want && i.state !== "installed")))
        await report(origin, "installed")
    }

    if (gen !== expectedGen) return

    for (const [origin, i] of wanted) {
      if (gen !== expectedGen) return

      if (i.want && !installed.has(origin) && !pending.has(origin)) {
        pending.add(origin)
        await report(origin, "prompting")
        install(origin)
          .then((r) => report(origin, r.ok ? "installed" : "gone"))
          .catch(() => report(origin, "gone"))
          .catch(() => {})
          .finally(() => pending.delete(origin))
      } else if (!i.want && installed.has(origin)) {
        await remove(origin)
        await report(origin, "gone")
      } else if (!i.want && !installed.has(origin) && pending.has(origin)) {
        if (cancelPrompt(origin)) await report(origin, "gone")
      } else if (!i.want && !installed.has(origin) && !pending.has(origin)) {
        await report(origin, "gone")
      }
    }
  }

  const lifecycle = { stopped: false }

  /** @type {(() => void) | null} */
  let wakeSleep = null

  /** @type {Array<(ok: boolean) => void>} */
  let syncWaiters = []
  let pollInFlight = false
  let syncAgain = false
  let lastPollFinishedAt = 0

  /** @type {ReturnType<typeof setTimeout> | null} */
  let syncSpacingTimer = null

  /**
   * @param {number} ms
   * @returns {Promise<void>}
   */
  const sleepOrWake = (ms) =>
    new Promise((resolve) => {
      if (lifecycle.stopped) {
        resolve()

        return
      }

      const timer = setTimeout(() => {
        wakeSleep = null
        resolve()
      }, ms)

      wakeSleep = () => {
        clearTimeout(timer)
        wakeSleep = null
        resolve()
      }
    })

  const pollOnce = async () => {
    pollInFlight = true

    try {
      const before = gen
      const list = await call("GET")

      if (!lifecycle.stopped && gen === before) await tick(list, before)
    } finally {
      lastPollFinishedAt = Date.now()
      pollInFlight = false
    }
  }

  const run = async () => {
    for (;;) {
      if (lifecycle.stopped) return

      try {
        await tick(
          await call("PUT", { kind: "register", name: device.name, platform: process.platform }),
        )
        state.consecutiveErrors = 0
        state.backoffMs = 0
        lastPollFinishedAt = Date.now()

        for (;;) {
          if (lifecycle.stopped) return

          if (!syncAgain) await sleepOrWake(TICK_MS)

          if (lifecycle.stopped) return
          syncAgain = false
          const waiters = syncWaiters
          syncWaiters = []

          try {
            await pollOnce()
            state.consecutiveErrors = 0
            state.backoffMs = 0

            for (const w of waiters) w(true)
          } catch (err) {
            for (const w of waiters) w(false)
            throw err
          }
        }
      } catch {
        // Signed out, offline or the workspace restarted: back off exponentially, woken immediately on resume or /sync-now.
        const waiters = syncWaiters
        syncWaiters = []

        for (const w of waiters) w(false)

        if (lifecycle.stopped) return

        const waitMs = Math.min(
          BACKOFF_MAX_MS,
          BACKOFF_BASE_MS * 2 ** Math.min(state.consecutiveErrors, 3),
        )

        state.consecutiveErrors += 1
        state.backoffMs = waitMs
        await sleepOrWake(waitMs)
      }
    }
  }

  const stop = () => {
    lifecycle.stopped = true

    if (syncSpacingTimer) {
      clearTimeout(syncSpacingTimer)
      syncSpacingTimer = null
    }

    if (wakeSleep) wakeSleep()

    const waiters = syncWaiters
    syncWaiters = []

    for (const w of waiters) w(false)
  }

  const triggerWake = () => {
    if (pollInFlight) {
      syncAgain = true
    } else if (wakeSleep) {
      wakeSleep()
    } else {
      syncAgain = true
    }
  }

  /**
   * @returns {Promise<boolean>}
   */
  const syncNow = () =>
    new Promise((resolve) => {
      syncWaiters.push(resolve)

      const waitMs = Math.max(0, SYNC_NOW_MIN_MS - (Date.now() - lastPollFinishedAt))

      if (waitMs === 0 || pollInFlight) {
        triggerWake()
      } else if (!syncSpacingTimer) {
        syncSpacingTimer = setTimeout(() => {
          syncSpacingTimer = null
          triggerWake()
        }, waitMs)
      }
    })

  const wakeAfterResume = () => {
    state.consecutiveErrors = 0
    state.backoffMs = 0
    triggerWake()
  }

  /**
   * @returns {Promise<boolean>}
   */
  const registerNow = async () => {
    try {
      const list = await call("PUT", {
        kind: "register",
        name: device.name,
        platform: process.platform,
      })

      state.consecutiveErrors = 0
      state.backoffMs = 0
      lastPollFinishedAt = Date.now()
      await tick(list)
      triggerWake()

      return true
    } catch {
      return false
    }
  }

  void run()

  return {
    device,
    state,
    workspaceHost,
    ours,
    canonical,
    /** Register immediately (used right after browser-initiated /connect so the device shows up without waiting for backoff). */
    registerNow,
    /** Whether this sync is already installing `origin` (so a second install of it must not start). */
    installing: (origin) => pending.has(origin),
    /** Wake the poll loop immediately (coalesced with min spacing) and resolve once a fresh poll + tick completes. */
    syncNow,
    /** Reset backoff and poll immediately after OS sleep/wake. */
    wakeAfterResume,
    /** Claim an interactive local install so the poll loop never double-prompts for it. */
    claimLocalInstall: (origin) => {
      if (!ours(origin) || pending.has(origin)) return null

      pending.add(origin)
      const started = report(origin, "prompting").catch(() => {})

      return (ok) => {
        gen += 1

        return started
          .then(() => report(origin, ok ? "installed" : "gone"))
          .then(() => undefined)
          .catch(() => undefined)
          .finally(() => {
            gen += 1
            pending.delete(origin)
          })
      }
    },
    /** The person removed an app on this computer (tray): Settings stops listing it. */
    removedHere: (origin) => {
      gen += 1

      return ours(origin) ? report(origin, "gone").then(() => undefined) : Promise.resolve()
    },
    /** Stop polling and cancel any pending timers/waiters. */
    stop,
  }
}

module.exports = { deviceIdentity, startDeviceSync }
