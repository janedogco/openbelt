const { BrowserWindow, globalShortcut, ipcMain, Notification, powerMonitor } = require("electron")

const {
  captureRegion,
  captureScreen,
  getCaptureSources,
  hideRecordingFrame,
  pickRegion,
  showRecordingFrame,
} = require("./capture.cjs")

const { errorFields } = require("./debug.cjs")

const { wireFileIpc } = require("./ipc-files.cjs")

const { wireTrayIpc } = require("./ipc-tray.cjs")

const { normalizeAppPath } = require("./util.cjs")

const ANY_DESKTOP_CAPS = [
  "desktop.floating",
  "desktop.shortcut",
  "desktop.tray",
  "desktop.menubar",
  "desktop.capture",
  "desktop.clipboard",
  "desktop.notify",
  "desktop.startAtLogin",
]

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   refreshAppTrayMenu: (origin: string) => void
 *   reviewAppPermissions: (origin: string) => Promise<unknown>
 *   togglePopover: (origin: string, forceShow?: boolean | null) => boolean
 *   placePopover: (entry: import("./types.d.ts").PopoverEntry) => void
 *   launchInstalledApp: (origin: string, opts?: { path?: string }) => Promise<BrowserWindow | null>
 * }} deps
 */
function wireDesktopIpc(state, deps) {
  /**
   * @param {import("electron").IpcMainInvokeEvent} event
   * @param {string} cap
   * @param {string} [accelerator]
   * @returns {import("./types.d.ts").VerifyGrantResult}
   */
  function checkIpcGrant(event, cap, accelerator) {
    const frameUrl = event.senderFrame && event.senderFrame.url

    if (!frameUrl) return { ok: false, error: "NO_FRAME_URL" }

    /** @type {string} */
    let origin

    try {
      origin = new URL(frameUrl).origin
    } catch {
      return { ok: false, error: "INVALID_ORIGIN" }
    }

    const expectedOrigin = state.windowOrigins.get(event.sender.id)

    if (!expectedOrigin || expectedOrigin !== origin) {
      return { ok: false, error: "PERMISSION_DENIED", origin, cap }
    }

    const liveVersion = state.liveVersions.get(event.sender.id) || null

    /** @type {Parameters<import("./types.d.ts").GrantStoreLike["verifyGrant"]>[0]} */
    const check = { origin, cap, liveVersion }

    if (accelerator !== undefined) check.accelerator = accelerator

    return state.store.verifyGrant(check)
  }

  /**
   * @param {import("electron").IpcMainInvokeEvent} event
   * @param {ReadonlyArray<string>} caps
   * @returns {import("./types.d.ts").VerifyGrantResult}
   */
  function checkIpcGrantAny(event, caps) {
    /** @type {import("./types.d.ts").VerifyGrantResult} */
    let lastResult = { ok: false, error: "CAPABILITY_NOT_GRANTED" }

    for (const cap of caps) {
      const res = checkIpcGrant(event, cap)

      if (res.ok) return res

      lastResult = res

      if (res.error !== "CAPABILITY_NOT_GRANTED") return res
    }

    return lastResult
  }

  wireTrayIpc(state, deps, {
    checkIpcGrant,
    checkIpcGrantAny,
    anyDesktopCaps: ANY_DESKTOP_CAPS,
  })
  wireFileIpc(state, { checkIpcGrant, checkIpcGrantAny })

  ipcMain.handle("ob:capabilities", (event) => {
    const frameUrl = event.senderFrame && event.senderFrame.url

    if (!frameUrl) return []

    /** @type {string} */
    let origin

    try {
      origin = new URL(frameUrl).origin
    } catch {
      return []
    }

    if (state.windowOrigins.get(event.sender.id) !== origin) return []

    const grant = state.store.getGrant(origin)
    const liveVersion = state.liveVersions.get(event.sender.id) || null

    if (!grant) return []

    if (liveVersion && grant.version && liveVersion !== grant.version) return []

    return grant.caps || []
  })

  ipcMain.handle(
    "ob:registerShortcut",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {string} accelerator */ (
      event,
      accelerator,
    ) => {
      const auth = checkIpcGrant(event, "desktop.shortcut", accelerator)

      if (!auth.ok) return auth

      try {
        const existing = state.registeredShortcuts.get(accelerator)

        if (existing && existing.origin !== auth.origin) {
          return { ok: false, error: "SHORTCUT_IN_USE", accelerator }
        }

        if (!existing) {
          const ok = globalShortcut.register(accelerator, () => {
            if (event.sender.isDestroyed()) return

            const liveVersion = state.liveVersions.get(event.sender.id) || null

            const check = state.store.verifyGrant({
              origin: auth.origin,
              cap: "desktop.shortcut",
              liveVersion,
              accelerator,
            })

            if (!check.ok) return

            event.sender.send("ob:shortcutFired", accelerator)
          })

          state.log(ok ? "shortcut.registered" : "shortcut.failed", {
            app: auth.origin,
            accelerator,
          })

          if (!ok) return { ok: false, error: "SHORTCUT_REGISTER_FAILED", accelerator }

          state.registeredShortcuts.set(accelerator, {
            origin: auth.origin,
            webContents: event.sender,
          })
        }

        return { ok: true, accelerator, isRegistered: globalShortcut.isRegistered(accelerator) }
      } catch (err) {
        state.log("shortcut.failed", { app: auth.origin, accelerator, ...errorFields(err) })

        return { ok: false, error: String(err), accelerator }
      }
    },
  )

  ipcMain.handle(
    "ob:unregisterShortcut",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {string} accelerator */ (
      event,
      accelerator,
    ) => {
      const existing = state.registeredShortcuts.get(accelerator)

      if (existing && existing.webContents === event.sender) {
        globalShortcut.unregister(accelerator)
        state.registeredShortcuts.delete(accelerator)
      }

      return { ok: true }
    },
  )

  let notifySeq = 0

  ipcMain.handle(
    "ob:notify",
    /**
     * @param {import("electron").IpcMainInvokeEvent} event
     * @param {{
     *   id?: unknown
     *   title?: unknown
     *   body?: unknown
     *   silent?: unknown
     *   urgency?: unknown
     *   path?: unknown
     *   actions?: unknown
     *   replyPlaceholder?: unknown
     * } | null | undefined} opts
     */ (event, opts) => {
      const auth = checkIpcGrant(event, "desktop.notify")

      if (!auth.ok) return auth

      if (!Notification.isSupported()) {
        return { ok: false, error: "NOTIFICATIONS_UNSUPPORTED" }
      }

      const id =
        typeof opts?.id === "string" && opts.id.trim() !== ""
          ? opts.id.trim().slice(0, 64)
          : `n_${Date.now().toString(36)}_${(++notifySeq).toString(36)}`

      const title = (
        typeof opts?.title === "string" && opts.title !== "" ? opts.title : "OpenBelt"
      ).slice(0, 120)

      const body = (typeof opts?.body === "string" ? opts.body : "").slice(0, 300)
      const silent = Boolean(opts?.silent)

      /** @type {"low" | "normal" | "critical" | undefined} */
      const urgency =
        opts?.urgency === "low" || opts?.urgency === "normal" || opts?.urgency === "critical"
          ? opts.urgency
          : undefined

      const targetPath =
        typeof opts?.path === "string" && opts.path !== "" ? normalizeAppPath(opts.path) : null

      const parsedActions = Array.isArray(opts?.actions)
        ? opts.actions
            .slice(0, 4)
            .map((/** @type {{ id?: unknown; label?: unknown } | string} */ item, idx) => {
              if (typeof item === "string") {
                const label = item.trim().slice(0, 40)

                return label ? { id: label, label } : null
              }

              const label =
                typeof item?.label === "string" && item.label.trim() !== ""
                  ? item.label.trim().slice(0, 40)
                  : typeof item?.id === "string" && item.id.trim() !== ""
                    ? item.id.trim().slice(0, 40)
                    : ""

              const actionId =
                typeof item?.id === "string" && item.id.trim() !== ""
                  ? item.id.trim().slice(0, 60)
                  : label || String(idx)

              return label ? { id: actionId, label } : null
            })
            .filter(/** @returns {x is { id: string; label: string }} */ (x) => x !== null)
        : []

      const replyPlaceholder =
        typeof opts?.replyPlaceholder === "string" && opts.replyPlaceholder.trim() !== ""
          ? opts.replyPlaceholder.trim().slice(0, 80)
          : ""

      const isMac = process.platform === "darwin"

      /** @type {ConstructorParameters<typeof Notification>[0]} */
      const notifOpts = { title, body, silent }

      if (urgency && process.platform === "linux") notifOpts.urgency = urgency

      if (isMac && parsedActions.length > 0) {
        notifOpts.actions = parsedActions.map((a) => ({ type: "button", text: a.label }))
      }

      if (isMac && replyPlaceholder) {
        notifOpts.hasReply = true
        notifOpts.replyPlaceholder = replyPlaceholder
      }

      const existing = state.activeNotifications.get(id)

      if (existing) {
        try {
          existing.notification.close()
        } catch {}

        state.activeNotifications.delete(id)
      }

      while (state.activeNotifications.size >= 32) {
        const oldestKey = state.activeNotifications.keys().next().value

        if (oldestKey === undefined) break

        state.activeNotifications.delete(oldestKey)
      }

      const sender = event.sender
      const senderId = sender.id
      const notification = new Notification(notifOpts)

      const deliverAction = (/** @type {Record<string, unknown>} */ payload) => {
        if (!sender.isDestroyed()) {
          sender.send("ob:notifyAction", payload)
        }
      }

      notification.on("click", () => {
        state.log("notify.action", { app: auth.origin, id, type: "click" })

        if (targetPath) {
          void deps.launchInstalledApp(auth.origin, { path: targetPath }).catch(() => {})
        } else if (state.popoverWebContents.has(senderId)) {
          deps.togglePopover(auth.origin, true)
        } else {
          const entry = state.appWindows.get(auth.origin)

          if (entry && !entry.win.isDestroyed()) {
            entry.win.show()
            entry.win.focus()

            if (!entry.webContents.isDestroyed()) entry.webContents.focus()
          }
        }

        deliverAction({ id, type: "click" })
      })

      notification.on("action", (_ev, index) => {
        const actionId = parsedActions[index]?.id ?? String(index)
        state.log("notify.action", { app: auth.origin, id, type: "action", actionId })
        deliverAction({ id, type: "action", index, actionId })
      })

      notification.on("reply", (_ev, reply) => {
        const text = (reply ?? "").slice(0, 500)
        state.log("notify.action", { app: auth.origin, id, type: "reply" })
        deliverAction({ id, type: "reply", reply: text })
      })

      notification.on("close", () => {
        if (state.activeNotifications.get(id)?.notification === notification) {
          state.activeNotifications.delete(id)
        }

        deliverAction({ id, type: "close" })
      })

      state.activeNotifications.set(id, {
        origin: auth.origin,
        webContentsId: senderId,
        notification,
      })
      notification.show()
      state.log("notify.shown", { app: auth.origin, id, silent })

      return {
        ok: true,
        id,
        supported: true,
        capabilities: { actions: isMac, reply: isMac },
      }
    },
  )

  ipcMain.handle(
    "ob:captureSources",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {Record<string, unknown> | undefined} options */ async (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      try {
        return await getCaptureSources(options)
      } catch (err) {
        state.log("capture.sources_failed", { app: auth.origin, ...errorFields(err) })

        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:captureScreen",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {Record<string, unknown> | undefined} options */ async (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      const win = BrowserWindow.fromWebContents(event.sender)

      try {
        const result = await captureScreen(win, options)
        state.log("capture.screen", { app: auth.origin, ok: result.ok })

        return result
      } catch (err) {
        state.log("capture.screen_failed", { app: auth.origin, ...errorFields(err) })

        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:captureRegion",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {Record<string, unknown> | undefined} options */ async (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      const win = BrowserWindow.fromWebContents(event.sender)

      try {
        const result = await captureRegion(win, options)
        state.log("capture.region", {
          app: auth.origin,
          ok: result.ok,
          error: "error" in result ? (result.error ?? null) : null,
        })

        return result
      } catch (err) {
        state.log("capture.region_failed", { app: auth.origin, ...errorFields(err) })

        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:capturePrepareStream",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ sourceId?: unknown; audio?: unknown } | null | undefined} options */ (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      const sourceId =
        typeof options?.sourceId === "string" && options.sourceId.trim() !== ""
          ? options.sourceId.trim()
          : null

      const audio = Boolean(options?.audio)

      state.pendingCaptureStreams.set(event.sender.id, {
        sourceId,
        audio,
        expiresAt: Date.now() + 15_000,
      })

      return { ok: true, sourceId, audio }
    },
  )

  ipcMain.handle(
    "ob:capturePickRegion",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {Record<string, unknown> | undefined} options */ async (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      const win = BrowserWindow.fromWebContents(event.sender)

      try {
        const result = await pickRegion(win, options)
        state.log("capture.pick_region", {
          app: auth.origin,
          ok: result.ok,
          error: "error" in result ? (result.error ?? null) : null,
        })

        return result
      } catch (err) {
        state.log("capture.pick_region_failed", { app: auth.origin, ...errorFields(err) })

        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:captureShowRecordingFrame",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {Record<string, unknown> | undefined} options */ (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.capture")

      if (!auth.ok) return auth

      try {
        return showRecordingFrame(event.sender, options)
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle("ob:captureHideRecordingFrame", (event) => {
    const auth = checkIpcGrant(event, "desktop.capture")

    if (!auth.ok) return auth

    return hideRecordingFrame(event.sender.id)
  })

  ipcMain.handle(
    "ob:systemState",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ idleThresholdSeconds?: unknown } | null | undefined} opts */ (
      event,
      opts,
    ) => {
      const auth = checkIpcGrantAny(event, ANY_DESKTOP_CAPS)

      if (!auth.ok) return auth

      const rawThreshold = Number(opts?.idleThresholdSeconds)

      const threshold =
        Number.isFinite(rawThreshold) && rawThreshold >= 1
          ? Math.min(86_400, Math.round(rawThreshold))
          : 60

      let idleSeconds = 0

      /** @type {"active" | "idle" | "locked" | "unknown"} */
      let idleState = "unknown"
      let onBattery = false

      try {
        idleSeconds = Math.max(0, Math.round(powerMonitor.getSystemIdleTime()))
      } catch {}

      try {
        idleState = powerMonitor.getSystemIdleState(threshold)
      } catch {}

      try {
        onBattery = powerMonitor.isOnBatteryPower()
      } catch {}

      const locked = state.systemLocked || idleState === "locked"

      return {
        ok: true,
        idleSeconds,
        idleState: locked ? "locked" : idleState,
        onBattery,
        locked,
        platform: process.platform,
      }
    },
  )

  ipcMain.handle("ob:systemSubscribe", (event) => {
    const auth = checkIpcGrantAny(event, ANY_DESKTOP_CAPS)

    if (!auth.ok) return auth

    const wc = event.sender

    if (!state.systemSubscribers.has(wc.id)) {
      state.systemSubscribers.set(wc.id, wc)
      wc.on("destroyed", () => {
        state.systemSubscribers.delete(wc.id)
      })
    }

    return { ok: true, subscribed: true }
  })

  ipcMain.handle("ob:systemUnsubscribe", (event) => {
    state.systemSubscribers.delete(event.sender.id)

    return { ok: true, subscribed: false }
  })

  ipcMain.handle("ob:requestPermissions", async (event) => {
    const expectedOrigin = state.windowOrigins.get(event.sender.id)

    if (!expectedOrigin) return { ok: false, error: "PERMISSION_DENIED" }

    try {
      return await deps.reviewAppPermissions(expectedOrigin)
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })
}

module.exports = { wireDesktopIpc }
