import { previewPath } from "./env.js"
import { showSheet } from "./sheets.js"

/**
 * @typedef {Error & {
 *   status?: number | null
 *   code?: string | null
 *   trace?: string | null
 *   seq?: number
 *   fix?: string | null
 *   url?: string | null
 *   rule?: unknown
 *   detail?: string
 *   tool?: string
 *   setting?: string | null
 *   result?: unknown
 *   openbeltReported?: boolean
 *   retryable?: boolean
 *   partialText?: string
 *   sources?: Array<{ title: string; url: string }>
 *   messages?: Array<Record<string, unknown>>
 * }} SdkError
 *
 * @typedef {{
 *   method?: string
 *   headers?: Record<string, string>
 *   body?: BodyInit | null
 *   signal?: AbortSignal | undefined
 *   send?: ((url: string, init: RequestInit) => Promise<Response>) | undefined
 * }} SdkRequestInit
 */

/** @param {string | null | undefined} url */
export const withReturn = (url) =>
  url ? url + (url.includes("?") ? "&" : "?") + "return=" + encodeURIComponent(location.href) : null

/**
 * @param {string} base
 * @param {string} path
 * @param {SdkRequestInit} [init]
 */
export const request = async (base, path, init = {}) => {
  const method = init.method || "GET"
  const label = method + " " + (base === previewPath ? "" : base) + path

  /** @param {SdkError} error */
  const fail = (error) => {
    error.openbeltReported = true
    globalThis.__openbelt?.report(label + " failed: " + error.message, error.trace)

    return error
  }

  /** @type {Response} */
  let response

  try {
    // A busy OpenBelt refuses a request before doing any of it (x-openbelt-busy), so any request, a write too, can be sent again: after
    // Retry-After, spread out so the pages it refused don't all come back at once, three times at most.
    for (let attempt = 0; ; attempt++) {
      response = await (init.send || fetch)(base + path, /** @type {RequestInit} */ (init))

      if (response.status !== 503 || !response.headers.get("x-openbelt-busy") || attempt >= 3) break

      const after = Number(response.headers.get("retry-after")) || 1

      await new Promise((resolve) =>
        setTimeout(resolve, after * 1000 * (0.5 + Math.random()) * (attempt + 1)),
      )
    }
  } catch (cause) {
    const errCause = /** @type {{ name?: string; message?: string } | null | undefined} */ (cause)

    if (errCause && errCause.name === "AbortError") {
      /** @type {SdkError} */
      const error = new Error(label + " was cancelled (its signal aborted) (trace none)")

      error.status = 0
      error.code = "aborted"
      error.trace = null
      throw error
    }

    /** @type {SdkError} */
    const error = new Error(
      "couldn't reach OpenBelt: " + (errCause?.message ?? String(cause)) + " (trace none)",
    )

    error.status = 0
    error.code = "unreachable"
    error.trace = null
    throw fail(error)
  }

  const trace = response.headers.get("x-openbelt-trace")
  /** @type {any} */
  let body = null

  try {
    const text = await response.text()

    body = text === "" ? null : JSON.parse(text)
  } catch (cause) {
    if (response.ok) {
      /** @type {SdkError} */
      const error = new Error(
        label +
          " answered " +
          response.status +
          " with a reply the page couldn't read (" +
          (cause instanceof Error ? cause.message : String(cause)) +
          ") (trace " +
          trace +
          ")",
      )

      error.status = response.status
      error.code = "unreadable"
      error.trace = trace
      throw fail(error)
    }
  }

  if (!response.ok) {
    const message = (body && body.error) || response.status + " " + response.statusText
    const rule = response.status === 403 && body && body.rule
    const hint = body && body.hint ? " (" + body.hint + ")" : ""
    const full = message + hint + " (trace " + trace + ")"
    // On the public host a refusal's words are for the visitor; whoever builds the app finds the rule in detail.
    /** @type {SdkError} */
    const error = new Error((body && body.visitor) || full)

    if (body && body.visitor) error.detail = full

    error.status = response.status
    error.code = (body && body.code) || null
    error.trace = trace

    if (body && body.seq !== undefined) error.seq = body.seq

    if (body && body.fix) error.fix = body.fix

    if (body && body.url) error.url = withReturn(body.url)

    if (body && typeof body.tool === "string" && body.tool) error.tool = body.tool

    if (
      (error.code === "needs_token" || error.code === "needs_consent") &&
      error.url &&
      path.startsWith("/_fn/")
    ) {
      /** @type {{ code: string; url: string; message: string; tool?: string }} */
      const sheet = {
        code: error.code,
        url: error.url,
        message: error.message,
      }

      if (error.tool) sheet.tool = error.tool

      showSheet(sheet).catch(() => {})
    }

    if (rule) {
      error.rule = rule
      error.openbeltReported = true
      throw error
    }

    throw fail(error)
  }

  return body
}

/** @param {Record<string, unknown> | undefined} options */
export const queryOf = (options) => {
  const query = new URLSearchParams()

  for (const [key, value] of Object.entries(options ?? {})) {
    if (value === undefined || value === null) continue

    if (key === "where" && typeof value === "object") query.set(key, JSON.stringify(value))
    else if (key === "orderBy" && Array.isArray(value)) query.set(key, value.join(","))
    else query.set(key, String(value))
  }

  return query.size > 0 ? "?" + query : ""
}

/**
 * @param {string} method
 * @param {unknown} data
 * @returns {{ method: string; headers: Record<string, string>; body: string }}
 */
export const json = (method, data) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(data),
})
