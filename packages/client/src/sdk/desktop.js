const desktopBridge = () =>
  /** @type {Record<string, any> | null} */ (
    /** @type {any} */ (globalThis).openbeltDesktop ?? null
  )

const browserUnavailable = () => Promise.resolve({ ok: false, error: "BROWSER_MODE" })

/**
 * Progressive OpenBelt Desktop host API. Works inside an installed OpenBelt Desktop app window
 * after the viewer approves the app's version-pinned desktop permissions; safely reports
 * unavailable / no-ops in regular browsers.
 */
export const desktop = {
  get available() {
    return desktopBridge() !== null
  },
  async capabilities() {
    const bridge = desktopBridge()

    return bridge ? await bridge.capabilities() : []
  },
  /** @param {boolean} enabled */
  setClickThrough(enabled) {
    const bridge = desktopBridge()

    return bridge ? bridge.setClickThrough(enabled) : browserUnavailable()
  },
  /** @param {boolean} enabled */
  setAlwaysOnTop(enabled) {
    const bridge = desktopBridge()

    return bridge ? bridge.setAlwaysOnTop(enabled) : browserUnavailable()
  },
  /** @param {Record<string, unknown>} bounds */
  setBounds(bounds) {
    const bridge = desktopBridge()

    return bridge ? bridge.setBounds(bounds) : browserUnavailable()
  },
  /** @param {Record<string, unknown>} options */
  setTray(options) {
    const bridge = desktopBridge()

    return bridge ? bridge.setTray(options) : browserUnavailable()
  },
  /** @param {number | string | null} value */
  setBadge(value) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.setBadge === "function"
      ? bridge.setBadge(value)
      : browserUnavailable()
  },
  popover: {
    show() {
      const bridge = desktopBridge()

      return bridge && bridge.popover && typeof bridge.popover.show === "function"
        ? bridge.popover.show()
        : browserUnavailable()
    },
    hide() {
      const bridge = desktopBridge()

      return bridge && bridge.popover && typeof bridge.popover.hide === "function"
        ? bridge.popover.hide()
        : browserUnavailable()
    },
    /** @param {{ width?: number; height?: number }} size */
    resize(size) {
      const bridge = desktopBridge()

      return bridge && bridge.popover && typeof bridge.popover.resize === "function"
        ? bridge.popover.resize(size)
        : browserUnavailable()
    },
  },
  /** @param {string} [path] */
  openWindow(path) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.openWindow === "function"
      ? bridge.openWindow(path)
      : browserUnavailable()
  },
  /** @param {(action: unknown) => void} handler */
  onTrayAction(handler) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.onTrayAction === "function"
      ? bridge.onTrayAction(handler)
      : () => {}
  },
  /**
   * @param {string} accelerator
   * @param {() => void} handler
   */
  onShortcut(accelerator, handler) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.onShortcut === "function"
      ? bridge.onShortcut(accelerator, handler)
      : () => {}
  },
  /** @param {Record<string, unknown>} options */
  notify(options) {
    const bridge = desktopBridge()

    return bridge ? bridge.notify(options) : browserUnavailable()
  },
  /** @param {(event: Record<string, unknown>) => void} handler */
  onNotifyAction(handler) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.onNotifyAction === "function"
      ? bridge.onNotifyAction(handler)
      : () => {}
  },
  capture: {
    /** @param {Record<string, unknown>} [options] */
    sources(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.sources === "function"
        ? bridge.capture.sources(options)
        : browserUnavailable()
    },
    /** @param {Record<string, unknown>} [options] */
    screen(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.screen === "function"
        ? bridge.capture.screen(options)
        : browserUnavailable()
    },
    /** @param {Record<string, unknown>} [options] */
    region(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.region === "function"
        ? bridge.capture.region(options)
        : browserUnavailable()
    },
    /** @param {Record<string, unknown>} [options] */
    pickRegion(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.pickRegion === "function"
        ? bridge.capture.pickRegion(options)
        : browserUnavailable()
    },
    /** @param {Record<string, unknown>} [options] */
    showRecordingFrame(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.showRecordingFrame === "function"
        ? bridge.capture.showRecordingFrame(options)
        : browserUnavailable()
    },
    hideRecordingFrame() {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.hideRecordingFrame === "function"
        ? bridge.capture.hideRecordingFrame()
        : browserUnavailable()
    },
    /** @param {(event: Record<string, unknown>) => void} handler */
    onRecordingFrameAction(handler) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.onRecordingFrameAction === "function"
        ? bridge.capture.onRecordingFrameAction(handler)
        : () => {}
    },
    /** @param {Record<string, unknown>} [options] */
    prepareStream(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.prepareStream === "function"
        ? bridge.capture.prepareStream(options)
        : browserUnavailable()
    },
  },
  clipboard: {
    /** @param {Record<string, unknown>} [options] */
    read(options) {
      const bridge = desktopBridge()

      return bridge && bridge.clipboard && typeof bridge.clipboard.read === "function"
        ? bridge.clipboard.read(options)
        : browserUnavailable()
    },
    /** @param {Record<string, unknown>} payload */
    write(payload) {
      const bridge = desktopBridge()

      return bridge && bridge.clipboard && typeof bridge.clipboard.write === "function"
        ? bridge.clipboard.write(payload)
        : browserUnavailable()
    },
    /** @param {{ filename: string; data: Uint8Array | ArrayBuffer; mimeType?: string }} payload */
    writeFile(payload) {
      const bridge = desktopBridge()

      return bridge && bridge.clipboard && typeof bridge.clipboard.writeFile === "function"
        ? bridge.clipboard.writeFile(payload)
        : browserUnavailable()
    },
  },
  /** @param {{ filename: string; data: Uint8Array | ArrayBuffer; iconDataUrl?: string }} payload */
  startDrag(payload) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.startDrag === "function"
      ? bridge.startDrag(payload)
      : browserUnavailable()
  },
  getDisplay() {
    const bridge = desktopBridge()

    return bridge && typeof bridge.getDisplay === "function"
      ? bridge.getDisplay()
      : browserUnavailable()
  },
  /** @param {{ focus?: boolean }} [options] */
  show(options) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.show === "function" ? bridge.show(options) : browserUnavailable()
  },
  /** @param {{ restoreFocus?: boolean }} [options] */
  hide(options) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.hide === "function" ? bridge.hide(options) : browserUnavailable()
  },
  system: {
    /** @param {{ idleThresholdSeconds?: number }} [options] */
    state(options) {
      const bridge = desktopBridge()

      return bridge && bridge.system && typeof bridge.system.state === "function"
        ? bridge.system.state(options)
        : browserUnavailable()
    },
    /** @param {(event: Record<string, unknown>) => void} handler */
    onEvent(handler) {
      const bridge = desktopBridge()

      return bridge && bridge.system && typeof bridge.system.onEvent === "function"
        ? bridge.system.onEvent(handler)
        : () => {}
    },
  },
  requestPermissions() {
    const bridge = desktopBridge()

    return bridge ? bridge.requestPermissions() : browserUnavailable()
  },
}
