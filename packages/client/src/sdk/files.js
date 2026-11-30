import { previewPath } from "./env.js"
import { request } from "./transport.js"

// fetch can't tell how much of a body has gone out, so an upload whose page wants to know goes by XMLHttpRequest, answering as
// fetch would (a Response, or a rejection: TypeError when nothing answered, AbortError when its signal aborted).
/**
 * @param {(progress: { loaded: number; total: number }) => void} onProgress
 * @returns {(url: string, init: RequestInit) => Promise<Response>}
 */
const sendWithProgress = (onProgress) => (url, init) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const body = /** @type {Blob} */ (init.body)

    xhr.open(init.method ?? "POST", url)

    for (const [key, value] of Object.entries(init.headers || {}))
      xhr.setRequestHeader(key, String(value))

    xhr.upload.addEventListener("progress", (event) =>
      onProgress({
        loaded: event.loaded,
        total: event.lengthComputable ? event.total : body.size,
      }),
    )
    xhr.addEventListener("load", () => {
      const headers = new Headers()

      for (const line of xhr.getAllResponseHeaders().trim().split("\n")) {
        const at = line.indexOf(":")

        if (at > 0) headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim())
      }

      resolve(
        new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status, headers }),
      )
    })
    xhr.addEventListener("error", () => reject(new TypeError("the connection failed")))
    xhr.addEventListener("abort", () =>
      reject(new DOMException("the upload was cancelled", "AbortError")),
    )

    if (init.signal) {
      if (init.signal.aborted) {
        reject(new DOMException("the upload was cancelled", "AbortError"))

        return
      }

      init.signal.addEventListener("abort", () => xhr.abort(), { once: true })
    }

    xhr.send(body)
  })

export const files = {
  /**
   * @param {Blob & { name?: string }} blob
   * @param {{ name?: string; onProgress?: (progress: { loaded: number; total: number }) => void; signal?: AbortSignal }} [options]
   */
  async put(blob, { name, onProgress, signal } = {}) {
    const fileName = name ?? blob.name
    /** @type {Record<string, string>} */
    const headers = { "content-type": blob.type || "application/octet-stream" }

    if (fileName) headers["x-openbelt-file-name"] = encodeURIComponent(fileName)

    return await request(previewPath, "/_files", {
      method: "POST",
      body: blob,
      headers,
      signal,
      send: onProgress ? sendWithProgress(onProgress) : undefined,
    })
  },
  /** @param {string} id */
  async delete(id) {
    await request(previewPath, "/_files/" + encodeURIComponent(id), { method: "DELETE" })
  },
}
