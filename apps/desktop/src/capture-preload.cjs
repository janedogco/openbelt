const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("openbeltCapture", {
  /** @param {import("electron").Rectangle} rect */
  finish: (rect) => ipcRenderer.invoke("ob:captureOverlay:result", { ok: true, rect }),
  cancel: () => ipcRenderer.invoke("ob:captureOverlay:result", { ok: false }),
  /** @param {string} action */
  recordingFrameAction: (action) => ipcRenderer.invoke("ob:recordingFrame:action", action),
  /** @param {boolean} ignore */
  setRecordingFrameIgnoreMouse: (ignore) =>
    ipcRenderer.invoke("ob:recordingFrame:ignoreMouse", ignore),
  /** @param {(payload: { bounds?: import("electron").Rectangle; elapsedText?: string; paused?: boolean }) => void} handler */
  onRecordingFrameUpdate: (handler) => {
    if (typeof handler !== "function") return () => {}

    /** @param {import("electron").ElectronEvent} _event @param {{ bounds?: import("electron").Rectangle; elapsedText?: string; paused?: boolean }} payload */
    const listener = (_event, payload) => {
      try {
        handler(payload)
      } catch {}
    }

    ipcRenderer.on("ob:recordingFrame:update", listener)

    return () => {
      ipcRenderer.removeListener?.("ob:recordingFrame:update", listener)
    }
  },
})
