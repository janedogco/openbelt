const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("openbeltCapture", {
  /** @param {import("electron").Rectangle} rect */
  finish: (rect) => ipcRenderer.invoke("ob:captureOverlay:result", { ok: true, rect }),
  cancel: () => ipcRenderer.invoke("ob:captureOverlay:result", { ok: false }),
})
