const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("openbeltIntro", {
  ready: () => ipcRenderer.send("ob:intro:ready"),
  /** @param {string} reason */
  finish: (reason) => ipcRenderer.invoke("ob:intro:finish", reason),
})
