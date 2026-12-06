const { app, autoUpdater } = require("electron")

const DOWNLOAD_BASE = (
  process.env.OPENBELT_DESKTOP_DOWNLOAD_BASE || "https://downloads.openbelt.com"
).replace(/\/+$/, "")

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000

// Squirrel.Mac reads the static feed release.ts publishes (serverType "json"), downloads the zip in the background,
// checks its code signature against this app's, and swaps the bundle on the next quit or on installUpdate().
/**
 * @param {{ log: import("./types.d.ts").LogFn, onReady: (version: string) => void }} opts
 */
function startUpdater({ log, onReady }) {
  if (process.platform !== "darwin" || !app.isPackaged) return

  const url = `${DOWNLOAD_BASE}/desktop/releases-mac-${process.arch}.json`

  autoUpdater.on("checking-for-update", () => log("update.checking", { url }))
  autoUpdater.on("update-available", () => log("update.available"))
  autoUpdater.on("update-not-available", () => log("update.none"))
  autoUpdater.on("error", (err) => log("update.error", { message: err.message }))
  autoUpdater.on("update-downloaded", (_e, _notes, name, _date, updateURL) => {
    log("update.downloaded", { version: name, updateURL })
    onReady(name)
  })
  autoUpdater.setFeedURL({ url, serverType: "json" })

  const check = () => {
    try {
      autoUpdater.checkForUpdates()
    } catch (err) {
      log("update.error", { message: err instanceof Error ? err.message : String(err) })
    }
  }

  check()
  setInterval(check, CHECK_EVERY_MS).unref?.()
}

/** @param {import("./types.d.ts").LogFn} log */
function installUpdate(log) {
  log("update.install")
  autoUpdater.quitAndInstall()
}

module.exports = { installUpdate, startUpdater }
