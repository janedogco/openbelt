const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("openbeltSheet", {
  getPayload: () => ipcRenderer.invoke("ob:sheet:payload"),
  /** @param {string} decision */
  decide: (decision) => ipcRenderer.invoke("ob:sheet:decide", decision),
  /** @param {number} height */
  resize: (height) => ipcRenderer.invoke("ob:sheet:resize", height),
})
