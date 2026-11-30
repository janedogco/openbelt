const fs = require("node:fs")

const path = require("node:path")

/**
 * Convert a Node ReadStream to a Web ReadableStream typed for Fetch Response.
 * @param {fs.ReadStream} nodeStream
 * @returns {ReadableStream<Uint8Array>}
 */
function toWebByteStream(nodeStream) {
  return new ReadableStream({
    start(controller) {
      nodeStream.on("data", (chunk) => {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk
        controller.enqueue(new Uint8Array(bytes))
      })
      nodeStream.on("end", () => controller.close())
      nodeStream.on("error", (err) => controller.error(err))
    },
    cancel() {
      nodeStream.destroy()
    },
  })
}

const { app, BrowserWindow, ipcMain, protocol, screen } = require("electron")

const { errorFields } = require("./debug.cjs")

const { displayOf } = require("./util.cjs")

/** @type {Record<string, string>} */
const INTRO_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 */
function createIntroManager(state) {
  const introRoot = path.join(state.desktopRoot, "intro")

  function registerIntroProtocol() {
    if (state.introProtocolRegistered) return

    state.introProtocolRegistered = true

    protocol.handle("openbelt-intro", (request) => {
      try {
        const parsed = new URL(request.url)
        const rel = decodeURIComponent(parsed.pathname).replace(/^\/+/, "") || "index.html"
        const resolved = path.resolve(introRoot, rel)
        const rootWithSep = introRoot.endsWith(path.sep) ? introRoot : `${introRoot}${path.sep}`

        if (resolved !== introRoot && !resolved.startsWith(rootWithSep)) {
          return new Response("Forbidden", { status: 403 })
        }

        const stat = fs.statSync(resolved, { throwIfNoEntry: false })

        if (!stat || !stat.isFile()) {
          return new Response("Not Found", { status: 404 })
        }

        const ext = path.extname(resolved).toLowerCase()
        const contentType = INTRO_MIME[ext] || "application/octet-stream"
        const rangeHeader = request.headers.get("range")

        if (rangeHeader) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())

          if (match) {
            const start = match[1] ? Number(match[1]) : 0
            const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1

            if (
              Number.isInteger(start) &&
              Number.isInteger(end) &&
              start >= 0 &&
              start <= end &&
              end < stat.size
            ) {
              const nodeStream = fs.createReadStream(resolved, { start, end })

              return new Response(toWebByteStream(nodeStream), {
                status: 206,
                headers: {
                  "content-type": contentType,
                  "accept-ranges": "bytes",
                  "content-range": `bytes ${start}-${end}/${stat.size}`,
                  "content-length": String(end - start + 1),
                },
              })
            }
          }
        }

        const nodeStream = fs.createReadStream(resolved)

        return new Response(toWebByteStream(nodeStream), {
          status: 200,
          headers: {
            "content-type": contentType,
            "accept-ranges": "bytes",
            "content-length": String(stat.size),
          },
        })
      } catch {
        return new Response("Internal Error", { status: 500 })
      }
    })
  }

  function wireIntroIpc() {
    ipcMain.handle(
      "ob:intro:finish",
      /** @param {import("electron").IpcMainInvokeEvent} event @param {unknown} reason */ (
        event,
        reason,
      ) => {
        if (
          !state.introWindow ||
          state.introWindow.isDestroyed() ||
          event.sender.id !== state.introWindow.webContents.id
        ) {
          return { ok: false }
        }

        state.introFinishHandler?.(typeof reason === "string" ? reason : "get-started")

        return { ok: true }
      },
    )
  }

  /**
   * @param {{ replay?: boolean; query?: string }} [options]
   * @returns {Promise<{ reason: string }>}
   */
  function showFirstRunIntro({ replay = false, query = "" } = {}) {
    if (state.introWindow && !state.introWindow.isDestroyed()) {
      app.focus({ steal: true })
      state.introWindow.show()
      state.introWindow.focus()

      return Promise.resolve({ reason: "already-open" })
    }

    registerIntroProtocol()

    return new Promise((resolve) => {
      const primary = screen.getPrimaryDisplay()
      const bounds = primary.bounds
      let settled = false
      let shown = false

      /** @type {ReturnType<typeof setTimeout> | null} */
      let readyTimer = null

      const win = new BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        frame: false,
        transparent: true,
        hasShadow: false,
        roundedCorners: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        enableLargerThanScreen: true,
        autoHideMenuBar: true,
        title: "OpenBelt Desktop Intro",
        show: false,
        backgroundColor: "#00000000",
        webPreferences: {
          preload: path.join(__dirname, "intro-preload.cjs"),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      })

      state.introWindow = win
      win.setAlwaysOnTop(true, "screen-saver")
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      })
      // Re-apply full display bounds so macOS does not push the window below the menu bar.
      win.setBounds(bounds)

      /** @param {string} source */
      const reveal = (source) => {
        if (shown || settled || win.isDestroyed()) return

        shown = true

        if (readyTimer) {
          clearTimeout(readyTimer)
          readyTimer = null
        }

        win.setBounds(bounds)
        app.focus({ steal: true })
        win.show()
        win.focus()
        state.log("intro.shown", {
          replay,
          source,
          bounds: win.getBounds(),
          display: displayOf(win.getBounds()),
        })
      }

      /** @param {import("electron").IpcMainEvent} event */
      const onReady = (event) => {
        if (win.isDestroyed() || event.sender.id !== win.webContents.id) return

        reveal("ready")
      }

      ipcMain.on("ob:intro:ready", onReady)

      /** @param {string} reason */
      const finishIntro = (reason) => {
        if (settled) return

        settled = true
        ipcMain.removeListener("ob:intro:ready", onReady)

        if (readyTimer) {
          clearTimeout(readyTimer)
          readyTimer = null
        }

        if (state.introFinishHandler === finishIntro) state.introFinishHandler = null

        if (state.introWindow === win) state.introWindow = null

        if (!replay) {
          try {
            state.store.markIntroSeen(reason)
          } catch (err) {
            state.log("intro.persist_failed", errorFields(err))
          }
        }

        state.log("intro.done", { replay, reason })

        if (!win.isDestroyed()) {
          win.destroy()
        }

        resolve({ reason })
      }

      state.introFinishHandler = finishIntro
      win.once("closed", () => finishIntro("closed"))
      win.webContents.once("render-process-gone", () => finishIntro("crashed"))
      win.webContents.on("will-navigate", (event) => event.preventDefault())
      win.webContents.on("will-attach-webview", (event) => event.preventDefault())

      const cleanQuery = typeof query === "string" ? query.replace(/^\?/, "") : ""
      const introUrl = `openbelt-intro://app/index.html${cleanQuery ? `?${cleanQuery}` : ""}`

      readyTimer = setTimeout(() => reveal("timeout"), 4000)

      void win.loadURL(introUrl).catch((err) => {
        state.log("intro.load_failed", errorFields(err))
        finishIntro("load-failed")
      })
    })
  }

  return {
    registerIntroProtocol,
    wireIntroIpc,
    showFirstRunIntro,
  }
}

module.exports = { createIntroManager }
