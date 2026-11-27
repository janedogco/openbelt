const { contextBridge, ipcRenderer } = require("electron")

/** @type {Set<(actionId: string) => void>} */
const trayListeners = new Set()

/** @type {Map<string, Set<(accelerator: string) => void>>} */
const shortcutListeners = new Map()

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

contextBridge.exposeInMainWorld("openbeltDesktop", {
  capabilities: () => ipcRenderer.invoke("ob:capabilities"),
  /** @param {boolean} enabled */
  setClickThrough: (enabled) => ipcRenderer.invoke("ob:clickThrough", enabled),
  /** @param {boolean} enabled */
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke("ob:alwaysOnTop", enabled),
  /** @param {Record<string, number>} bounds */
  setBounds: (bounds) => ipcRenderer.invoke("ob:bounds", bounds),
  /** @param {Record<string, string | number | boolean | object>} options */
  setTray: (options) => ipcRenderer.invoke("ob:tray", options),
  popover: {
    show: () => ipcRenderer.invoke("ob:popoverShow"),
    hide: () => ipcRenderer.invoke("ob:popoverHide"),
    /** @param {{ width?: number; height?: number }} size */
    resize: (size) => ipcRenderer.invoke("ob:popoverResize", size),
  },
  /** @param {string} appPath */
  openWindow: (appPath) => ipcRenderer.invoke("ob:openWindow", appPath),
  /** @param {{ title?: string; body?: string }} options */
  notify: (options) => ipcRenderer.invoke("ob:notify", options),
  capture: {
    /** @param {object} [options] */
    sources: (options) => ipcRenderer.invoke("ob:captureSources", options),
    /** @param {object} [options] */
    screen: (options) => ipcRenderer.invoke("ob:captureScreen", options),
    /** @param {object} [options] */
    region: (options) => ipcRenderer.invoke("ob:captureRegion", options),
    /** @param {object} [options] */
    prepareStream: (options) => ipcRenderer.invoke("ob:capturePrepareStream", options),
  },
  clipboard: {
    /** @param {object} [options] */
    read: (options) => ipcRenderer.invoke("ob:clipboardRead", options),
    /** @param {object} payload */
    write: (payload) => ipcRenderer.invoke("ob:clipboardWrite", payload),
  },
  getDisplay: () => ipcRenderer.invoke("ob:getDisplay"),
  show: () => ipcRenderer.invoke("ob:show"),
  hide: () => ipcRenderer.invoke("ob:hide"),
  requestPermissions: () => ipcRenderer.invoke("ob:requestPermissions"),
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
