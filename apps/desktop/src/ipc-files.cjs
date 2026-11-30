const { randomUUID } = require("node:crypto")

const fs = require("node:fs")

const path = require("node:path")

const { pathToFileURL } = require("node:url")

const {
  app,
  clipboard: electronClipboard,
  ClipboardItem: ElectronClipboardItem,
  ipcMain,
  nativeImage,
} = require("electron")

const { defaultTrayIcon } = require("./util.cjs")

const MAX_DESKTOP_FILE_BYTES = 128 * 1024 * 1024

/**
 * @param {unknown} rawFilename
 * @param {unknown} rawData
 * @returns {{ ok: true; filePath: string; filename: string; sizeBytes: number } | { ok: false; error: string }}
 */
function writeTempDesktopFile(rawFilename, rawData) {
  /** @type {Buffer | null} */
  let buf = null

  if (Buffer.isBuffer(rawData)) {
    buf = rawData
  } else if (rawData instanceof Uint8Array) {
    buf = Buffer.from(rawData.buffer, rawData.byteOffset, rawData.byteLength)
  } else if (rawData instanceof ArrayBuffer) {
    buf = Buffer.from(rawData)
  } else if (ArrayBuffer.isView(rawData)) {
    buf = Buffer.from(rawData.buffer, rawData.byteOffset, rawData.byteLength)
  }

  if (!buf || buf.byteLength === 0) return { ok: false, error: "EMPTY_FILE_DATA" }

  if (buf.byteLength > MAX_DESKTOP_FILE_BYTES) return { ok: false, error: "FILE_TOO_LARGE" }

  const rawBase =
    typeof rawFilename === "string" && rawFilename.trim() !== ""
      ? path.basename(rawFilename.trim())
      : "clip.mp4"

  const safeName =
    rawBase
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+/, "")
      .slice(0, 120) || "clip.mp4"

  const dir = path.join(app.getPath("temp"), "openbelt-desktop-files")
  fs.mkdirSync(dir, { recursive: true })

  // Prune stale temp files (> 2 hours old) best-effort
  const cutoff = Date.now() - 2 * 60 * 60 * 1000

  try {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name)
      const st = fs.statSync(full)

      if (st.mtimeMs < cutoff) fs.rmSync(full, { force: true })
    }
  } catch {}

  const filePath = path.join(dir, `${Date.now()}-${randomUUID().slice(0, 8)}-${safeName}`)
  fs.writeFileSync(filePath, buf)

  return { ok: true, filePath, filename: safeName, sizeBytes: buf.byteLength }
}

/**
 * @param {import("./types.d.ts").DesktopState} state
 * @param {{
 *   checkIpcGrant: (
 *     event: import("electron").IpcMainInvokeEvent,
 *     cap: string,
 *     accelerator?: string,
 *   ) => import("./types.d.ts").VerifyGrantResult
 *   checkIpcGrantAny: (
 *     event: import("electron").IpcMainInvokeEvent,
 *     caps: ReadonlyArray<string>,
 *   ) => import("./types.d.ts").VerifyGrantResult
 * }} auth
 */
function wireFileIpc(state, { checkIpcGrant, checkIpcGrantAny }) {
  ipcMain.handle(
    "ob:clipboardWriteFile",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ filename?: unknown; data?: unknown } | null | undefined} payload */ async (
      event,
      payload,
    ) => {
      const auth = checkIpcGrant(event, "desktop.clipboard")

      if (!auth.ok) return auth

      if (!payload || typeof payload !== "object") {
        return { ok: false, error: "INVALID_CLIPBOARD_PAYLOAD" }
      }

      try {
        const written = writeTempDesktopFile(payload.filename, payload.data)

        if (!written.ok) return written

        const fileUrl = pathToFileURL(written.filePath).href

        /** @type {Record<string, string | Blob>} */
        const entries =
          process.platform === "darwin"
            ? { "public.file-url": fileUrl }
            : { "text/uri-list": `${fileUrl}\r\n` }

        await electronClipboard.write([new ElectronClipboardItem(entries)])
        state.log("clipboard.write_file", {
          app: auth.origin,
          filename: written.filename,
          sizeBytes: written.sizeBytes,
        })

        return {
          ok: true,
          filename: written.filename,
          sizeBytes: written.sizeBytes,
          filePath: written.filePath,
        }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:startDrag",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ filename?: unknown; data?: unknown; iconDataUrl?: unknown } | null | undefined} payload */ (
      event,
      payload,
    ) => {
      const auth = checkIpcGrantAny(event, ["desktop.clipboard", "desktop.capture"])

      if (!auth.ok) return auth

      if (!payload || typeof payload !== "object") {
        return { ok: false, error: "INVALID_DRAG_PAYLOAD" }
      }

      try {
        const written = writeTempDesktopFile(payload.filename, payload.data)

        if (!written.ok) return written

        let icon = defaultTrayIcon(state.desktopRoot)

        if (
          typeof payload.iconDataUrl === "string" &&
          payload.iconDataUrl.startsWith("data:image/")
        ) {
          const custom = nativeImage.createFromDataURL(payload.iconDataUrl)

          if (!custom.isEmpty()) icon = custom.resize({ width: 64 })
        }

        event.sender.startDrag({ file: written.filePath, icon })

        return { ok: true, filename: written.filename, sizeBytes: written.sizeBytes }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:clipboardRead",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ includeImage?: unknown } | null | undefined} options */ async (
      event,
      options,
    ) => {
      const auth = checkIpcGrant(event, "desktop.clipboard")

      if (!auth.ok) return auth

      try {
        const includeImage = options?.includeImage !== false
        const items = await electronClipboard.read()

        /** @type {Set<string>} */
        const formatSet = new Set()
        let text = ""
        let html = ""

        /** @type {string | null} */
        let imageDataUrl = null

        /** @type {import("electron").Size | null} */
        let imageSize = null

        for (const item of items) {
          for (const mime of item.types) formatSet.add(mime)

          if (!text && item.types.includes("text/plain")) {
            const blob = await item.getType("text/plain")
            text = await blob.text()
          }

          if (!html && item.types.includes("text/html")) {
            const blob = await item.getType("text/html")
            html = await blob.text()
          }

          if (includeImage && !imageDataUrl) {
            const imgMime =
              item.types.find((t) => t === "image/png") ||
              item.types.find((t) => t.startsWith("image/"))

            if (imgMime) {
              const blob = await item.getType(imgMime)
              const buf = Buffer.from(await blob.arrayBuffer())
              const img = nativeImage.createFromBuffer(buf)

              if (!img.isEmpty()) {
                imageSize = img.getSize()
                imageDataUrl = img.toDataURL()
              }
            }
          }
        }

        if (!text) {
          try {
            text = (await electronClipboard.readText()) || ""
          } catch {}
        }

        return { ok: true, formats: [...formatSet], text, html, imageDataUrl, imageSize }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    },
  )

  ipcMain.handle(
    "ob:clipboardWrite",
    /** @param {import("electron").IpcMainInvokeEvent} event @param {{ text?: unknown; html?: unknown; imageDataUrl?: unknown } | null | undefined} payload */ async (
      event,
      payload,
    ) => {
      const auth = checkIpcGrant(event, "desktop.clipboard")

      if (!auth.ok) return auth

      if (!payload || typeof payload !== "object") {
        return { ok: false, error: "INVALID_CLIPBOARD_PAYLOAD" }
      }

      try {
        /** @type {Record<string, string | Blob>} */
        const entries = {}

        if (typeof payload.text === "string") entries["text/plain"] = payload.text

        if (typeof payload.html === "string") entries["text/html"] = payload.html

        if (typeof payload.imageDataUrl === "string" && payload.imageDataUrl.trim() !== "") {
          if (!payload.imageDataUrl.startsWith("data:image/")) {
            return { ok: false, error: "INVALID_IMAGE_DATA_URL" }
          }

          const img = nativeImage.createFromDataURL(payload.imageDataUrl)

          if (img.isEmpty()) return { ok: false, error: "INVALID_IMAGE" }

          const pngBuf = img.toPNG()
          entries["image/png"] = new Blob([new Uint8Array(pngBuf)], { type: "image/png" })
        }

        const types = Object.keys(entries)

        if (types.length === 0) {
          return { ok: false, error: "EMPTY_CLIPBOARD_PAYLOAD" }
        }

        const plain = entries["text/plain"]

        if (types.length === 1 && types[0] === "text/plain" && typeof plain === "string") {
          await electronClipboard.writeText(plain)
        } else {
          await electronClipboard.write([new ElectronClipboardItem(entries)])
        }

        return { ok: true, formats: types }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    },
  )
}

module.exports = { wireFileIpc }
