/**
 * @typedef {import("./state.js").LocalHost} LocalHost
 * @typedef {import("./state.js").PanelContext} PanelContext
 */

const DESKTOP = "http://127.0.0.1:47821"

/**
 * Center of the viewport in OS screen coordinates, so Desktop centers the permission sheet on this browser window.
 * @param {MouseEvent} ev
 */
const screenCenterFor = (ev) => {
  const hasEvScreen =
    ev.isTrusted &&
    Number.isFinite(ev.screenX) &&
    Number.isFinite(ev.screenY) &&
    (ev.screenX !== 0 || ev.screenY !== 0)

  const originX = hasEvScreen
    ? Math.round(ev.screenX - ev.clientX)
    : Math.round(
        (screenX || 0) + Math.max(0, Math.round(((outerWidth || innerWidth) - innerWidth) / 2)),
      )

  const originY = hasEvScreen
    ? Math.round(ev.screenY - ev.clientY)
    : Math.round((screenY || 0) + Math.max(0, (outerHeight || innerHeight) - innerHeight))

  return { x: Math.round(originX + innerWidth / 2), y: Math.round(originY + innerHeight / 2) }
}

/**
 * OpenBelt Desktop on this computer, asked when Devices shows: its device id, name, platform, and synced workspaces, plus a
 * background prefetch of this app's desktop metadata so clicking Install opens the prewarmed sheet right away.
 * @param {PanelContext} ctx
 */
export const createDesktopBridge = (ctx) => {
  const C = ctx.config
  const S = ctx.state
  const inner = ctx.inner

  /** @type {LocalHost | null | false} */
  let localHost = false

  /** @type {string | null | false} */
  let localDevice = false

  /** @type {Promise<void>} */
  let localAsked = Promise.resolve()
  let localAskedAt = 0

  const getLocalHost = () => localHost

  const prefetchLocal = () => {
    const origin = new URL(inner.dataset.src ?? "", location.href).origin

    fetch(DESKTOP + "/prefetch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ origin }),
    }).catch(() => {})
  }

  const askLocal = () => {
    if (Date.now() - localAskedAt < 5000) return

    const prevKey = localHost ? localHost.device + "|" + localHost.workspaces.join(",") : ""

    localAskedAt = Date.now()
    localDevice = null
    localAsked = fetch(DESKTOP + "/health")
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (h) => {
          if (h && h.ok && typeof h.device === "string" && h.device !== "") {
            const platform = typeof h.platform === "string" ? h.platform : "darwin"

            localHost = {
              device: h.device,
              name:
                typeof h.deviceName === "string" && h.deviceName !== ""
                  ? h.deviceName
                  : platform === "darwin"
                    ? "This Mac"
                    : "This computer",
              platform,
              workspaces: Array.isArray(h.workspaces) ? h.workspaces : [],
            }
            localDevice = localHost.device

            if (localHost.workspaces.includes(location.origin)) prefetchLocal()
          } else {
            localHost = false
            localDevice = false
          }

          const nextKey = localHost ? localHost.device + "|" + localHost.workspaces.join(",") : ""

          if (nextKey !== prevKey && S.open && S.nav[S.nav.length - 1] === "devices") ctx.render()

          return undefined
        },
        () => {
          localHost = false
          localDevice = false

          if (prevKey !== "" && S.open && S.nav[S.nav.length - 1] === "devices") ctx.render()

          return undefined
        },
      )
  }

  /** Connect the running local OpenBelt Desktop to this workspace so it registers and gets a session. */
  const connectLocal = async () => {
    if (localDevice === null) await localAsked

    if (!localHost) return null

    const cRes = await fetch("/_desktop/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ form: C.form, device: localHost.device }),
    })

    const cBody = await cRes.json().catch(() => null)

    if (!cRes.ok || !cBody || !cBody.ok) return null

    const dRes = await fetch(DESKTOP + "/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace: cBody.workspace, ticket: cBody.ticket ?? null }),
    })

    const dBody = await dRes.json().catch(() => null)

    if (!dRes.ok || !dBody || !dBody.ok) return null

    if (!localHost.workspaces.includes(location.origin)) {
      localHost = { ...localHost, workspaces: [...localHost.workspaces, location.origin] }
    }

    return localHost.device
  }

  /**
   * Ask Desktop on this computer to open its prewarmed permission sheet for this app right away.
   * @param {string} deviceId
   * @param {MouseEvent} ev
   */
  const openLocal = (deviceId, ev) => {
    const origin = new URL(inner.dataset.src ?? "", location.href).origin

    S.installingDevice = deviceId
    S.failedDevice = null

    /** @param {boolean} ok */
    const finish = (ok) => {
      if (S.installingDevice === deviceId) S.installingDevice = null

      if (!ok) S.failedDevice = deviceId

      ctx.render()
    }

    fetch(DESKTOP + "/open-install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        origin,
        slug: C.app,
        clickAt: Date.now(),
        center: screenCenterFor(ev),
      }),
    })
      .then((r) =>
        r
          .json()
          .then((b) => ({ statusOk: r.ok, b }))
          .catch(() => ({ statusOk: false, b: null })),
      )
      .then(
        ({ statusOk, b }) => {
          const ok = Boolean(statusOk && b && b.ok && b.shown !== false)

          finish(ok)

          if (!ok) {
            // Roll back a server-side "waiting" intent when Desktop failed to show the prompt on this computer.
            const dev = S.data?.devices?.find(
              (/** @type {{ id: string }} */ c) => c.id === deviceId,
            )

            if (dev?.install && dev.install.want && dev.install.state === "waiting") {
              fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ form: C.form, device: { id: deviceId, want: false } }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((body) => {
                  if (body && body.devices && S.data) {
                    S.data.devices = body.devices
                    ctx.render()
                  }

                  return undefined
                })
                .catch(() => {})
            }

            return null
          }

          return fetch(DESKTOP + "/wait-install", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ origin }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then(
              (w) => {
                if (w && w.ok && S.open && S.nav[S.nav.length - 1] === "devices") {
                  ctx.load().catch(() => {})
                }

                return w
              },
              () => null,
            )
        },
        () => {
          finish(false)

          return null
        },
      )
  }

  /**
   * Wake Desktop on this computer right after Remove/Cancel so it acts immediately instead of waiting for its 3 s poll.
   * @param {string} deviceId
   */
  const syncLocal = async (deviceId) => {
    if (localDevice === null) await localAsked

    if (localDevice !== deviceId) return

    const ok = await fetch(DESKTOP + "/sync-now", { method: "POST" }).then(
      (r) => r.ok,
      () => false,
    )

    if (ok && S.open && S.nav[S.nav.length - 1] === "devices") await ctx.load()
  }

  /**
   * While Devices shows a computer still approving or removing this app, it asks again every few seconds.
   * @param {AbortSignal | undefined} signal
   */
  const startPolling = (signal) => {
    const pollDevices = setInterval(() => {
      const waiting =
        S.data &&
        S.data.devices.some(
          (/** @type {{ install?: { want: boolean; state: string } | null }} */ c) =>
            c.install && (!c.install.want || c.install.state !== "installed"),
        )

      if (
        S.open &&
        S.nav[S.nav.length - 1] === "devices" &&
        waiting &&
        !S.busy &&
        !document.hidden
      ) {
        ctx.load().catch(() => {})
      }
    }, 3000)

    signal?.addEventListener("abort", () => clearInterval(pollDevices))
  }

  /** @param {MouseEvent} event */
  const handleConnectInstall = (event) => {
    if (!S.data || S.busy || !localHost) return

    const deviceId = localHost.device

    S.installingDevice = deviceId
    S.failedDevice = null
    S.saveError = null
    ctx.render()
    connectLocal()
      .then((connected) => {
        if (!connected) {
          if (S.installingDevice === deviceId) S.installingDevice = null

          S.failedDevice = deviceId
          ctx.render()

          return null
        }

        openLocal(deviceId, event)

        return fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ form: C.form, device: { id: deviceId, want: true } }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((body) => {
            if (body && body.devices && S.data) {
              S.data.devices = body.devices
              ctx.render()
            }

            return undefined
          })
          .catch(() => {})
      })
      .catch(() => {
        if (S.installingDevice === deviceId) S.installingDevice = null

        S.failedDevice = deviceId
        ctx.render()
      })
  }

  /**
   * @param {HTMLElement} t
   * @param {MouseEvent} event
   */
  const handleDevice = (t, event) => {
    if (!S.data || S.busy) return

    const deviceId = t.dataset.id ?? ""
    const want = t.dataset.want === "true"

    S.failedDevice = null

    const devRecord = S.data.devices.find(
      (/** @type {{ id: string; online?: boolean }} */ c) => c.id === deviceId,
    )

    const triggerLocalInstall = () => {
      if (localDevice !== deviceId) return

      if (localHost && (!localHost.workspaces.includes(location.origin) || !devRecord?.online)) {
        S.installingDevice = deviceId
        ctx.render()
        connectLocal()
          .then((ok) => {
            if (ok) openLocal(deviceId, event)
            else {
              if (S.installingDevice === deviceId) S.installingDevice = null

              S.failedDevice = deviceId
              ctx.render()
            }

            return undefined
          })
          .catch(() => {
            if (S.installingDevice === deviceId) S.installingDevice = null

            S.failedDevice = deviceId
            ctx.render()
          })

        return
      }

      openLocal(deviceId, event)
    }

    // Installing onto this computer: ask Desktop directly so the prewarmed sheet opens immediately.
    if (want && localDevice === deviceId) triggerLocalInstall()
    else if (want && localDevice === null) {
      localAsked
        .then(() => {
          triggerLocalInstall()

          return undefined
        })
        .catch(() => {})
    }

    S.busy = "device:" + deviceId
    S.saveError = null
    ctx.render()
    fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ form: C.form, device: { id: deviceId, want } }),
    })
      .then((r) =>
        r
          .json()
          .then((body) => ({ ok: r.ok, body }))
          .catch(() => ({ ok: false, body: null })),
      )
      .then(
        ({ ok, body }) => {
          if (ok && body && body.devices) {
            S.data.devices = body.devices

            if (!want) syncLocal(deviceId).catch(() => {})
          } else {
            S.saveError = body && body.error ? body.error : "Couldn't do that. Try again."
          }

          return undefined
        },
        () => {
          S.saveError = "Couldn't do that. Try again."

          return undefined
        },
      )
      .finally(() => {
        S.busy = null
        ctx.render()
      })
  }

  const handleInstall = () => {
    if (S.installing) return

    const appOrigin = new URL(inner.dataset.src ?? "", location.href).origin

    const openPopup = () => {
      const targetUrl = appOrigin + "/_install"

      const opened = ctx.mobile
        ? window.open(targetUrl, "_blank")
        : window.open(targetUrl, "openbelt-install-" + C.app, "popup,width=460,height=540")

      if (!opened) location.href = targetUrl
    }

    if (typeof navigator.install === "function") {
      S.installing = true
      ctx.render()
      navigator
        .install({
          manifest: appOrigin + "/_pwa/manifest.webmanifest",
          manifestId: appOrigin + "/",
        })
        .then(
          () => {
            S.installed = true

            return undefined
          },
          (e) => {
            if (!e || e.name !== "AbortError") openPopup()

            return undefined
          },
        )
        .finally(() => {
          S.installing = false
          ctx.render()
        })
    } else {
      openPopup()
    }
  }

  return {
    getLocalHost,
    askLocal,
    startPolling,
    handleConnectInstall,
    handleDevice,
    handleInstall,
  }
}
