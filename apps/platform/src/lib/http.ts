// The gateway's small HTTP pieces, shared by the modules that answer its routes (gateway.ts, base.ts): JSON and HTML answers,
// what a form or an OAuth request carries, and whether a request came from a page of the same host.
import type * as Headers from "effect/http/Headers"
import { senderAddress } from "@openbelt/runtime/admission"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ErrorCode, Json } from "@openbelt/model"

export const json = (
  body: Readonly<Record<string, Json>> & { readonly code?: ErrorCode },
  status = 200,
) => HttpServerResponse.jsonUnsafe(body, { status })

/** Whether a request asks for markdown first (an agent fetching a page), not HTML. */
export const wantsMarkdown = (accept: string | undefined) =>
  (accept ?? "").includes("text/markdown")

export const markdown = (text: string, extraHeaders: Readonly<Record<string, string>> = {}) =>
  HttpServerResponse.text(text, {
    contentType: "text/markdown; charset=utf-8",
    headers: { vary: "accept", "cache-control": "no-cache", ...extraHeaders },
  })

export const htmlOf = (
  body: string,
  options: { readonly status?: number; readonly headers?: Readonly<Record<string, string>> } = {},
) => HttpServerResponse.text(body, { ...options, contentType: "text/html; charset=utf-8" })

/**
 * The part of a file a Range header asks for ("bytes=0-99", "bytes=100-", "bytes=-50"), as first and last byte: null
 * when it asks for none (no header, or one this doesn't serve: several ranges, another unit), "unsatisfiable" when it
 * starts past the end. A player seeks through a video this way, and some won't play one from a server that can't.
 */
export const byteRange = (header: string | undefined, size: number) => {
  const asked = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "")

  if (asked === null || (asked[1] === "" && asked[2] === "")) return null

  const first = asked[1] === "" ? Math.max(0, size - Number(asked[2])) : Number(asked[1])
  const last = asked[1] === "" || asked[2] === "" ? size - 1 : Math.min(Number(asked[2]), size - 1)

  return first >= size || first > last ? ("unsatisfiable" as const) : { first, last }
}

/**
 * Who sent a request: the last X-Forwarded-For hop only when the front door proved itself, else the connection's own address
 * (admission.ts senderAddress, the one rule for it).
 */
export const clientAddress = (
  headers: Readonly<Record<string, string | undefined>>,
  remote: string | undefined,
) => senderAddress(remote, headers["x-forwarded-for"], headers["x-openbelt-front-door"])

const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Electron\//, "Electron"],
  [/HeadlessChrome\//, "Headless Chrome"],
  [/Edg\//, "Edge"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
]

const SYSTEMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/iPhone|iPad/, "iOS"],
  [/Android/, "Android"],
  [/Mac OS X/, "macOS"],
  [/Windows/, "Windows"],
  [/Linux/, "Linux"],
]

/** A browser's family and system from its User-Agent ("Safari · macOS"), for logs: never the whole string. */
export const browserOf = (agent: string | undefined) => {
  const named = (list: ReadonlyArray<readonly [RegExp, string]>) =>
    list.find(([test]) => test.test(agent ?? ""))?.[1] ?? "other"

  return `${named(BROWSERS)} · ${named(SYSTEMS)}`
}

export const bearer = (header: string | undefined) => /^Bearer (.+)$/.exec(header ?? "")?.[1]

/** OAuth's endpoints are called from anywhere, browsers included (RFC 8414 and 7591 clients). */
const OAUTH_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
  "access-control-max-age": "86400",
}

const AuthorizeFields = Schema.Struct({
  response_type: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(40))),
  client_id: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  redirect_uri: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  state: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  scope: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  code_challenge: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  code_challenge_method: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(20))),
  resource: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
})

export const decodeAuthorize = Schema.decodeUnknownOption(AuthorizeFields)

const decodeJsonFields = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

export const isString = Schema.is(Schema.String)

export const withOAuthCors = (response: HttpServerResponse.HttpServerResponse) =>
  HttpServerResponse.setHeaders(response, OAUTH_CORS)

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

/** Parse comma/whitespace-separated http(s) origins from OPENBELT_HEADLESS_ORIGINS into normalized origins. */
export const parseHeadlessOrigins = (raw: string): ReadonlySet<string> => {
  const origins = new Set<string>()

  for (const part of raw.split(/[\s,]+/)) {
    const trimmed = part.trim()

    if (trimmed === "" || !URL.canParse(trimmed)) continue

    const parsed = new URL(trimmed)

    if (parsed.protocol === "http:" || parsed.protocol === "https:") origins.add(parsed.origin)
  }

  return origins
}

const isLoopbackOrigin = (origin: string) => {
  if (!URL.canParse(origin)) return false

  const parsed = new URL(origin)

  return (
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    LOOPBACK_HOSTS.has(parsed.hostname)
  )
}

/** Normalized Origin header when allowed for cross-origin Bearer CORS (loopback or OPENBELT_HEADLESS_ORIGINS), else undefined. */
export const allowedHeadlessOrigin = (
  origin: string | undefined,
  extra: ReadonlySet<string>,
): string | undefined => {
  if (origin === undefined || origin === "" || !URL.canParse(origin)) return undefined

  const parsed = new URL(origin)

  if (parsed.origin !== origin || (parsed.protocol !== "http:" && parsed.protocol !== "https:"))
    return undefined

  return isLoopbackOrigin(parsed.origin) || extra.has(parsed.origin) ? parsed.origin : undefined
}

/** Whether an OAuth redirect_uri is allowlisted for headless scopes (loopback, or OPENBELT_HEADLESS_ORIGINS). */
export const isAllowedHeadlessRedirect = (
  redirectUri: string,
  extra: ReadonlySet<string>,
): boolean => {
  if (!URL.canParse(redirectUri)) return false

  const parsed = new URL(redirectUri)

  if (parsed.protocol === "http:" || parsed.protocol === "https:")
    return isLoopbackOrigin(parsed.origin) || extra.has(parsed.origin)

  return false
}

/**
 * Bearer-only CORS for allowlisted headless workspace, Studio, and MCP origins (never paired with
 * Allow-Credentials, never attached when a request carried Cookie, and never wildcard `*`).
 */
const BEARER_CORS_BASE = {
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
  "access-control-max-age": "86400",
}

export const isBearerCorsPath = (path: string) =>
  path.startsWith("/_api/v1/") ||
  path.startsWith("/_studio/") ||
  path.startsWith("/_workspace/") ||
  path.startsWith("/_me/") ||
  path === "/mcp" ||
  path === "/mcp/directory"

export const withBearerCors = (response: HttpServerResponse.HttpServerResponse, origin: string) => {
  const existingVary = response.headers["vary"]

  const vary =
    existingVary === undefined
      ? "origin"
      : existingVary.split(",").some((part) => part.trim().toLowerCase() === "origin")
        ? existingVary
        : `${existingVary}, origin`

  return HttpServerResponse.setHeaders(response, {
    ...BEARER_CORS_BASE,
    "access-control-allow-origin": origin,
    vary,
  })
}

export const fieldsOf = (text: string, contentType: string | undefined): Record<string, string> => {
  if ((contentType ?? "").includes("json")) {
    return Option.match(decodeJsonFields(text), {
      onNone: () => ({}),
      onSome: (o) =>
        Object.fromEntries(Object.entries(o).flatMap(([k, v]) => (isString(v) ? [[k, v]] : []))),
    })
  }

  return Object.fromEntries(new URLSearchParams(text))
}

/** Authorization: Basic's client id and secret (RFC 6749 2.3.1: each form-urlencoded). */
export const basicOf = (header: string | undefined) => {
  const encoded = /^Basic (.+)$/i.exec(header ?? "")?.[1]

  if (encoded === undefined) return undefined

  try {
    const [id = "", ...rest] = atob(encoded).split(":")

    return {
      id: decodeURIComponent(id.replaceAll("+", " ")),
      secret: decodeURIComponent(rest.join(":").replaceAll("+", " ")),
    }
  } catch {
    return undefined
  }
}

export const WORKSPACE_PAGE = {
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
  "referrer-policy": "same-origin",
  "x-robots-tag": "noindex, nofollow",
}

export const COI_HEADERS = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "credentialless",
} as const

/**
 * Why a request to an app's data isn't from a page of `origin` itself, or undefined when it is (or
 * isn't from a browser page at all: curl and scripts send neither header). Browsers set both
 * headers themselves; a page can't change them. The host is what's compared: the scheme is the
 * front door's to say (a proxy that ends HTTPS), and a host is an app.
 */
export const crossOrigin = (headers: Headers.Headers, origin: string) => {
  const fetchedFrom = headers["sec-fetch-site"]
  const from = headers["origin"]

  if (fetchedFrom !== undefined && fetchedFrom !== "same-origin" && fetchedFrom !== "none")
    return `Sec-Fetch-Site: ${fetchedFrom}${from === undefined ? "" : `, Origin: ${from}`}`

  if (from !== undefined && !sameHost(from, origin)) return `Origin: ${from}`

  return undefined
}

export const sameHost = (url: string, origin: string) =>
  URL.canParse(url) && new URL(url).host === new URL(origin).host

/** `asked` as a path on `origin`, or "/" when it would lead anywhere else (`//elsewhere`, `/\telsewhere`, a full URL). */
export const localPath = (asked: string, origin: string) => {
  if (!URL.canParse(asked, origin)) return "/"

  const to = new URL(asked, origin)

  return to.origin === origin ? pathOf(to) : "/"
}

/** A URL's path and query, never starting with `//` (which a browser would read as another host). */
export const pathOf = (to: URL) => `/${to.pathname.replace(/^\/+/, "")}${to.search}`
