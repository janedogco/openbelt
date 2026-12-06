const { contextBridge, ipcRenderer } = require("electron")

/** @type {Set<(actionId: string) => void>} */
const trayListeners = new Set()

/** @type {Map<string, Set<(accelerator: string) => void>>} */
const shortcutListeners = new Map()

/** @type {Set<(payload: Record<string, unknown>) => void>} */
const notifyListeners = new Set()

/** @type {Set<(payload: Record<string, unknown>) => void>} */
const systemListeners = new Set()

/** @type {Set<(payload: Record<string, unknown>) => void>} */
const recordingFrameListeners = new Set()

ipcRenderer.on(
  "ob:trayAction",
  /** @param {import("electron").ElectronEvent} _event @param {string} actionId */ (
    _event,
    actionId,
  ) => {
    for (const fn of trayListeners) {
      try {
        fn(actionId)
      } catch {}
    }
  },
)

ipcRenderer.on(
  "ob:shortcutFired",
  /** @param {import("electron").ElectronEvent} _event @param {string} accelerator */ (
    _event,
    accelerator,
  ) => {
    const listeners = shortcutListeners.get(accelerator)

    if (!listeners) return

    for (const fn of listeners) {
      try {
        fn(accelerator)
      } catch {}
    }
  },
)

ipcRenderer.on(
  "ob:notifyAction",
  /** @param {import("electron").ElectronEvent} _event @param {Record<string, unknown>} payload */ (
    _event,
    payload,
  ) => {
    for (const fn of notifyListeners) {
      try {
        fn(payload)
      } catch {}
    }
  },
)

ipcRenderer.on(
  "ob:systemEvent",
  /** @param {import("electron").ElectronEvent} _event @param {Record<string, unknown>} payload */ (
    _event,
    payload,
  ) => {
    for (const fn of systemListeners) {
      try {
        fn(payload)
      } catch {}
    }
  },
)

ipcRenderer.on(
  "ob:recordingFrameAction",
  /** @param {import("electron").ElectronEvent} _event @param {Record<string, unknown>} payload */ (
    _event,
    payload,
  ) => {
    for (const fn of recordingFrameListeners) {
      try {
        fn(payload)
      } catch {}
    }
  },
)

contextBridge.exposeInMainWorld("openbeltDesktop", {
  capabilities: () => ipcRenderer.invoke("ob:capabilities"),
  /** @param {boolean} enabled */
  setClickThrough: (enabled) => ipcRenderer.invoke("ob:clickThrough", enabled),
  /** @param {boolean} enabled */
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke("ob:alwaysOnTop", enabled),
  /** @param {Record<string, number>} bounds */
  setBounds: (bounds) => ipcRenderer.invoke("ob:bounds", bounds),
  /** @param {Record<string, string | number | boolean | object | null>} options */
  setTray: (options) => ipcRenderer.invoke("ob:tray", options),
  /** @param {number | string | null} value */
  setBadge: (value) => ipcRenderer.invoke("ob:setBadge", value),
  popover: {
    show: () => ipcRenderer.invoke("ob:popoverShow"),
    hide: () => ipcRenderer.invoke("ob:popoverHide"),
    /** @param {{ width?: number; height?: number }} size */
    resize: (size) => ipcRenderer.invoke("ob:popoverResize", size),
  },
  /** @param {string} appPath */
  openWindow: (appPath) => ipcRenderer.invoke("ob:openWindow", appPath),
  /** @param {Record<string, unknown>} options */
  notify: (options) => ipcRenderer.invoke("ob:notify", options),
  /** @param {(event: Record<string, unknown>) => void} handler */
  onNotifyAction: (handler) => {
    if (typeof handler !== "function") return () => {}

    notifyListeners.add(handler)

    return () => {
      notifyListeners.delete(handler)
    }
  },
  capture: {
    /** @param {object} [options] */
    sources: (options) => ipcRenderer.invoke("ob:captureSources", options),
    /** @param {object} [options] */
    screen: (options) => ipcRenderer.invoke("ob:captureScreen", options),
    /** @param {object} [options] */
    region: (options) => ipcRenderer.invoke("ob:captureRegion", options),
    /** @param {object} [options] */
    pickRegion: (options) => ipcRenderer.invoke("ob:capturePickRegion", options),
    /** @param {object} [options] */
    showRecordingFrame: (options) => ipcRenderer.invoke("ob:captureShowRecordingFrame", options),
    hideRecordingFrame: () => ipcRenderer.invoke("ob:captureHideRecordingFrame"),
    /** @param {(event: Record<string, unknown>) => void} handler */
    onRecordingFrameAction: (handler) => {
      if (typeof handler !== "function") return () => {}

      recordingFrameListeners.add(handler)

      return () => {
        recordingFrameListeners.delete(handler)
      }
    },
    /** @param {object} [options] */
    prepareStream: (options) => ipcRenderer.invoke("ob:capturePrepareStream", options),
  },
  clipboard: {
    /** @param {object} [options] */
    read: (options) => ipcRenderer.invoke("ob:clipboardRead", options),
    /** @param {object} payload */
    write: (payload) => ipcRenderer.invoke("ob:clipboardWrite", payload),
    /** @param {object} payload */
    writeFile: (payload) => ipcRenderer.invoke("ob:clipboardWriteFile", payload),
  },
  /** @param {object} payload */
  startDrag: (payload) => ipcRenderer.invoke("ob:startDrag", payload),
  getDisplay: () => ipcRenderer.invoke("ob:getDisplay"),
  /** @param {{ focus?: boolean }} [options] */
  show: (options) => ipcRenderer.invoke("ob:show", options),
  /** @param {{ restoreFocus?: boolean }} [options] */
  hide: (options) => ipcRenderer.invoke("ob:hide", options),
  system: {
    /** @param {{ idleThresholdSeconds?: number }} [options] */
    state: (options) => ipcRenderer.invoke("ob:systemState", options),
    /** @param {(event: Record<string, unknown>) => void} handler */
    onEvent: (handler) => {
      if (typeof handler !== "function") return () => {}

      const wasEmpty = systemListeners.size === 0
      systemListeners.add(handler)

      if (wasEmpty) {
        ipcRenderer.invoke("ob:systemSubscribe").catch(() => {})
      }

      return () => {
        systemListeners.delete(handler)

        if (systemListeners.size === 0) {
          ipcRenderer.invoke("ob:systemUnsubscribe").catch(() => {})
        }
      }
    },
  },
  requestPermissions: () => ipcRenderer.invoke("ob:requestPermissions"),
  auth: {
    /** @param {{ provider?: string; next?: string }} options */
    signInInBrowser: (options) => ipcRenderer.invoke("ob:desktopBrowserSignIn", options),
  },
  studio: {
    status: () => ipcRenderer.invoke("ob:studioStatus"),
    /** @param {"claude" | "codex" | "auto"} provider */
    setProvider: (provider) => ipcRenderer.invoke("ob:studioSetProvider", provider),
    probe: () => ipcRenderer.invoke("ob:studioProbe"),
    runs: () => ipcRenderer.invoke("ob:studioRuns"),
  },
  /** @param {(actionId: string) => void} handler */
  onTrayAction: (handler) => {
    if (typeof handler !== "function") return () => {}

    trayListeners.add(handler)

    return () => {
      trayListeners.delete(handler)
    }
  },
  /** @param {string} accelerator @param {(accelerator: string) => void} handler */
  onShortcut: (accelerator, handler) => {
    if (typeof accelerator !== "string" || typeof handler !== "function") return () => {}

    let set = shortcutListeners.get(accelerator)

    if (!set) {
      set = new Set()
      shortcutListeners.set(accelerator, set)
      ipcRenderer.invoke("ob:registerShortcut", accelerator).catch(() => {})
    }

    set.add(handler)

    return () => {
      const current = shortcutListeners.get(accelerator)

      if (!current) return

      current.delete(handler)

      if (current.size === 0) {
        shortcutListeners.delete(accelerator)
        ipcRenderer.invoke("ob:unregisterShortcut", accelerator).catch(() => {})
      }
    }
  },
})

/**
 * @param {string} raw
 * @returns {[number, number, number, number] | null}
 */
function parseRgba(raw) {
  if (!raw || raw === "transparent") return null

  const m = /^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)(?:[\s,/]+([0-9.]+%?))?\s*\)$/i.exec(
    raw.trim(),
  )

  if (!m) return null

  const r = Number(m[1])
  const g = Number(m[2])
  const b = Number(m[3])

  let a = 1

  if (m[4] !== undefined) {
    a = m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4])
  }

  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
    return null
  }

  return [r, g, b, Math.max(0, Math.min(1, a))]
}

/**
 * @param {number} n
 * @returns {string}
 */
function toHexByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0")
}

if (typeof window !== "undefined" && window === window.top) {
  /**
   * @returns {string | null}
   */
  const sampleSurfaceHex = () => {
    try {
      const root = document.documentElement
      const body = document.body

      if (!root) return null

      const vw = Math.max(1, window.innerWidth)

      /** @type {Array<[number, number, number, number]>} */
      const layers = []

      /** @type {Set<Element>} */
      const seen = new Set()

      /** @param {Element | null} el @param {boolean} requireWide */
      const pushEl = (el, requireWide) => {
        if (!el || seen.has(el)) return

        seen.add(el)

        if (requireWide && el !== body && el !== root) {
          const rect = el.getBoundingClientRect()

          if (rect.width < vw * 0.85 || rect.height < 16) return
        }

        const bg = parseRgba(window.getComputedStyle(el).backgroundColor)

        if (bg && bg[3] > 0.01) layers.push(bg)
      }

      if (typeof document.elementsFromPoint === "function") {
        const probeX = Math.floor(vw / 2)

        for (const el of document.elementsFromPoint(probeX, 2)) {
          pushEl(el, true)
        }
      }

      pushEl(body, false)
      pushEl(root, false)

      const scheme = window.getComputedStyle(root).colorScheme || ""

      const prefersDark =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches

      const darkCanvas =
        scheme === "dark" || (scheme.includes("dark") && prefersDark && !scheme.startsWith("light"))

      /** @type {[number, number, number]} */
      let out = darkCanvas ? [17, 17, 16] : [255, 255, 255]

      for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i]

        if (!layer) continue

        const [r, g, b, a] = layer
        out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a)]
      }

      return `#${toHexByte(out[0])}${toHexByte(out[1])}${toHexByte(out[2])}`
    } catch {
      return null
    }
  }

  let lastSurface = ""
  let sampleQueued = false

  const emitSurface = () => {
    sampleQueued = false
    const hex = sampleSurfaceHex()

    if (hex && hex !== lastSurface) {
      lastSurface = hex
      ipcRenderer.send("ob:surfaceColor", hex)
    }
  }

  const scheduleSample = () => {
    if (sampleQueued) return

    sampleQueued = true
    window.requestAnimationFrame(emitSurface)
  }

  const startSurfaceWatch = () => {
    emitSurface()

    const observer = new MutationObserver(scheduleSample)

    if (document.documentElement) {
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style", "data-theme"],
      })
    }

    if (document.body) {
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ["class", "style", "data-theme"],
      })
    }

    if (typeof window.matchMedia === "function") {
      try {
        window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", scheduleSample)
      } catch {}
    }

    window.setTimeout(emitSurface, 120)
  }

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", startSurfaceWatch, { once: true })
  } else {
    startSurfaceWatch()
  }

  window.addEventListener("load", scheduleSample, { once: true })
}
