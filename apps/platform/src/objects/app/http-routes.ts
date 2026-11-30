// Pure security boundary for custom HTTP endpoints (/_http/<fn>[/*]): filters ingress headers,
// validates allowed methods, blocks active HTML/script Content-Types, enforces sandboxing CSP and
// nosniff, strips cookies/CORS/internal headers, enforces same-origin Location redirects, scrubs
// secret nonces and values, and enforces the 2 MB response body cap.
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { forget, type Nonces, scrub } from "./capabilities.ts"
import {
  HTTP_ROUTE_METHODS,
  type ErrorCode,
  type HttpRouteMethod,
  type HttpRouteSpec,
} from "@openbelt/model"
import type { Audience } from "../../lib/public.ts"
import { redactor } from "../../lib/redaction.ts"

export const HTTP_ROUTE_LIMITS = {
  requestBodyBytes: 256_000,
  responseBodyBytes: 2 * 1024 * 1024,
  maxHeaders: 32,
  maxHeaderValueLen: 4096,
} as const

const HTTP_ROUTE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'"

const BLOCKED_MEDIA_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "text/ecmascript",
  "application/ecmascript",
  "multipart/x-mixed-replace",
  "text/cache-manifest",
  "application/x-shockwave-flash",
  "text/xsl",
  "application/xslt+xml",
])

const SAFE_INLINE_MEDIA_TYPES =
  /^(application\/(json|[a-z0-9.+-]+\+json|rss\+xml|atom\+xml|xml|pdf)|text\/(plain|calendar|csv|markdown|tab-separated-values|vcard|xml)|image\/(png|jpeg|gif|webp|avif|svg\+xml))$/

const HIDDEN_REQ_HEADERS =
  /^(cookie|authorization|proxy-authorization|tailscale-|cf-|x-openbelt-|x-forwarded-|forwarded$|cdn-loop$|x-real-ip$|true-client-ip$)/i

const STRIPPED_RESP_HEADERS = new Set([
  "set-cookie",
  "set-cookie2",
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "x-content-type-options",
  "strict-transport-security",
  "clear-site-data",
  "refresh",
  "service-worker-allowed",
  "access-control-allow-credentials",
  "cross-origin-opener-policy",
  "cross-origin-embedder-policy",
  "cross-origin-resource-policy",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "content-length",
  "host",
])

const NO_BODY_STATUS = new Set([101, 204, 205, 304])

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9a-zA-Z]+$/

const ALLOWED_METHODS_SET: ReadonlySet<string> = new Set(HTTP_ROUTE_METHODS)

export const allowedMethodsOf = (spec: HttpRouteSpec): ReadonlyArray<HttpRouteMethod> => {
  if (spec.methods === undefined) return HTTP_ROUTE_METHODS

  return spec.methods.includes("GET") && !spec.methods.includes("HEAD")
    ? [...spec.methods, "HEAD"]
    : spec.methods
}

export const isAllowedMethod = (spec: HttpRouteSpec, method: string): boolean => {
  const upper = method.toUpperCase()

  if (!ALLOWED_METHODS_SET.has(upper)) return false

  if (spec.methods === undefined) return true

  return spec.methods.some((m) => m === upper) || (upper === "HEAD" && spec.methods.includes("GET"))
}

export const filterRequestHeaders = (
  headers: Readonly<Record<string, string | undefined>>,
): Array<readonly [string, string]> => {
  const out: Array<readonly [string, string]> = []

  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined && !HIDDEN_REQ_HEADERS.test(k)) out.push([k.toLowerCase(), v])
  }

  return out
}

const parseMediaType = (raw: string | null) => {
  const full = (raw ?? "text/plain; charset=utf-8").trim()
  const essence = (full.split(";")[0] ?? "").trim().toLowerCase()

  return { essence, full }
}

const isSafeLocation = (loc: string, origin: string): boolean => {
  if (/[\r\n\0]/.test(loc)) return false

  const trimmed = loc.trim()

  if (trimmed === "") return false

  if (trimmed.startsWith("//") || trimmed.startsWith("/\\") || trimmed.startsWith("\\"))
    return false

  if (!trimmed.startsWith("/")) return false

  const parsed = URL.parse(trimmed, origin)

  return parsed !== null && parsed.origin === origin
}

const sanitizeContentDisposition = (raw: string): string | null => {
  if (/[\r\n\0]/.test(raw)) return null

  const m = /^(attachment|inline)(?:\s*;\s*filename="([^"\\/\r\n]{1,150})")?$/i.exec(raw.trim())

  if (m === null) return null

  const kind = (m[1] ?? "").toLowerCase()
  const name = m[2]

  return name === undefined ? kind : `${kind}; filename="${name}"`
}

const scrubText = (
  text: string,
  nonces: Nonces,
  secretValues: ReadonlyMap<string, string>,
): string => {
  const withoutNonce = forget(text, nonces)

  return secretValues.size === 0 ? withoutNonce : scrub(withoutNonce, secretValues)
}

const scrubBinary = (
  bytes: Uint8Array<ArrayBuffer>,
  nonce: string,
  nonces: Nonces,
  secretValues: ReadonlyMap<string, string>,
): Uint8Array<ArrayBuffer> => {
  let out: Uint8Array<ArrayBuffer> = bytes

  if (nonce !== "" && Buffer.from(out.buffer, out.byteOffset, out.byteLength).includes(nonce)) {
    const cleaned = forget(new TextDecoder().decode(out), nonces)

    out = new Uint8Array(new TextEncoder().encode(cleaned))
  }

  if (secretValues.size > 0) {
    const redacted = redactor(secretValues).bytes(out)

    if (redacted !== out) out = new Uint8Array(redacted)
  }

  return out
}

export type RouteSecurityResult =
  | {
      readonly ok: true
      readonly response: HttpServerResponse.HttpServerResponse
      readonly status: number
      readonly contentType: string
      readonly bytes: number
    }
  | {
      readonly ok: false
      readonly status: number
      readonly code: ErrorCode
      readonly error: string
    }

export const applySecurityBoundary = (opts: {
  readonly audience: Audience
  readonly origin: string
  readonly method: string
  readonly trace: string
  readonly runId: string
  readonly nonce: string
  readonly nonces: Nonces
  readonly secretValues: ReadonlyMap<string, string>
  readonly rawStatus: number
  readonly rawHeaders: ReadonlyArray<readonly [string, string]>
  readonly rawEncoding: "utf8" | "base64" | "empty" | "too_large"
  readonly rawBody: string
}): RouteSecurityResult => {
  const status =
    Number.isInteger(opts.rawStatus) && opts.rawStatus >= 200 && opts.rawStatus <= 599
      ? opts.rawStatus
      : 500

  let bodyBytes: Uint8Array<ArrayBuffer>

  if (NO_BODY_STATUS.has(status) || opts.rawEncoding === "empty") {
    bodyBytes = new Uint8Array(0)
  } else if (opts.rawEncoding === "too_large") {
    return {
      ok: false,
      status: 502,
      code: "response_too_large",
      error: `route response is ${opts.rawBody} bytes, over the ${HTTP_ROUTE_LIMITS.responseBodyBytes} byte limit`,
    }
  } else if (opts.rawEncoding === "base64") {
    const maxBase64 = Math.ceil(HTTP_ROUTE_LIMITS.responseBodyBytes / 3) * 4 + 4

    if (opts.rawBody.length > maxBase64) {
      return {
        ok: false,
        status: 502,
        code: "response_too_large",
        error: `route response is over the ${HTTP_ROUTE_LIMITS.responseBodyBytes} byte limit`,
      }
    }

    let decoded: Uint8Array<ArrayBuffer>

    try {
      decoded = new Uint8Array(Uint8Array.fromBase64(opts.rawBody))
    } catch {
      return {
        ok: false,
        status: 502,
        code: "invalid",
        error: "route returned invalid binary body encoding",
      }
    }

    if (decoded.byteLength > HTTP_ROUTE_LIMITS.responseBodyBytes) {
      return {
        ok: false,
        status: 502,
        code: "response_too_large",
        error: `route response is ${decoded.byteLength} bytes, over the ${HTTP_ROUTE_LIMITS.responseBodyBytes} byte limit`,
      }
    }

    bodyBytes = scrubBinary(decoded, opts.nonce, opts.nonces, opts.secretValues)
  } else {
    const scrubbed = scrubText(opts.rawBody, opts.nonces, opts.secretValues)
    const encoded = new Uint8Array(new TextEncoder().encode(scrubbed))

    if (encoded.byteLength > HTTP_ROUTE_LIMITS.responseBodyBytes) {
      return {
        ok: false,
        status: 502,
        code: "response_too_large",
        error: `route response is ${encoded.byteLength} bytes, over the ${HTTP_ROUTE_LIMITS.responseBodyBytes} byte limit`,
      }
    }

    bodyBytes = encoded
  }

  if (opts.rawHeaders.length > HTTP_ROUTE_LIMITS.maxHeaders) {
    return {
      ok: false,
      status: 502,
      code: "too_many_headers",
      error: `route set ${opts.rawHeaders.length} headers, over the limit of ${HTTP_ROUTE_LIMITS.maxHeaders}`,
    }
  }

  const outHeaders: Record<string, string> = {}
  let rawContentType: string | null = null
  let rawDisposition: string | null = null

  for (const [k, v] of opts.rawHeaders) {
    const name = k.trim().toLowerCase()

    if (!HEADER_NAME_RE.test(name) || /[\r\n\0]/.test(k) || /[\r\n\0]/.test(v)) continue

    if (v.length > HTTP_ROUTE_LIMITS.maxHeaderValueLen) continue

    if (STRIPPED_RESP_HEADERS.has(name) || name.startsWith("x-openbelt-")) continue

    if (name.startsWith("access-control-")) {
      if (
        opts.audience === "public" &&
        name === "access-control-allow-origin" &&
        v.trim() === "*"
      ) {
        outHeaders[name] = "*"
      }

      continue
    }

    if (name === "content-type") {
      rawContentType = v
      continue
    }

    if (name === "content-disposition") {
      rawDisposition = v
      continue
    }

    if (name === "location") {
      if (!isSafeLocation(v, opts.origin)) {
        return {
          ok: false,
          status: 502,
          code: "unsafe_redirect",
          error: `route tried to redirect to "${v.slice(0, 80)}": Location must be a same-origin path starting with "/" (never "//", "javascript:", or an external host)`,
        }
      }

      outHeaders["location"] = scrubText(v.trim(), opts.nonces, opts.secretValues)
      continue
    }

    outHeaders[name] = scrubText(v, opts.nonces, opts.secretValues)
  }

  let finalContentType = ""

  if (!NO_BODY_STATUS.has(status)) {
    const { essence, full } = parseMediaType(rawContentType)

    if (BLOCKED_MEDIA_TYPES.has(essence)) {
      return {
        ok: false,
        status: 502,
        code: "blocked_content_type",
        error: `route returned Content-Type "${essence}", which is blocked on /_http/* to prevent same-origin XSS: serve HTML/JS as static app files, and return data (JSON, CSV, XML, iCal, SVG, plain text) from /_http/*`,
      }
    }

    finalContentType = scrubText(full, opts.nonces, opts.secretValues)

    if (SAFE_INLINE_MEDIA_TYPES.test(essence)) {
      if (rawDisposition !== null) {
        const clean = sanitizeContentDisposition(rawDisposition)

        if (clean !== null) outHeaders["content-disposition"] = clean
      }
    } else {
      const clean = rawDisposition === null ? null : sanitizeContentDisposition(rawDisposition)

      outHeaders["content-disposition"] =
        clean !== null && clean.startsWith("attachment") ? clean : "attachment"
    }
  }

  outHeaders["x-content-type-options"] = "nosniff"
  outHeaders["content-security-policy"] = HTTP_ROUTE_CSP
  outHeaders["referrer-policy"] = "no-referrer"
  outHeaders["x-openbelt-trace"] = opts.trace
  outHeaders["x-openbelt-run"] = opts.runId

  if (opts.audience === "workspace" && outHeaders["cache-control"] === undefined) {
    outHeaders["cache-control"] = "private, no-store"
  }

  const headOrEmpty = NO_BODY_STATUS.has(status) || opts.method.toUpperCase() === "HEAD"

  if (headOrEmpty) {
    if (finalContentType !== "") outHeaders["content-type"] = finalContentType

    if (opts.method.toUpperCase() === "HEAD" && !NO_BODY_STATUS.has(status))
      outHeaders["content-length"] = String(bodyBytes.byteLength)

    return {
      ok: true,
      response: HttpServerResponse.empty({ status, headers: outHeaders }),
      status,
      contentType: finalContentType,
      bytes: bodyBytes.byteLength,
    }
  }

  return {
    ok: true,
    response: HttpServerResponse.uint8Array(bodyBytes, {
      status,
      contentType: finalContentType,
      headers: outHeaders,
    }),
    status,
    contentType: finalContentType,
    bytes: bodyBytes.byteLength,
  }
}
