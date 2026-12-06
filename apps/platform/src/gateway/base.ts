// The base host (no workspace in its name) under OPENBELT_SIGNIN=email: where someone without a workspace starts. A person sees the
// marketing pages (www/) and Start building; an agent reads /auth.md and adds one MCP address for every workspace. Either signs in
// here with an email code (the base host's own sessions, apex.ts) and is asked which workspace: one they're in or invited to, or a
// new one they make (its first admin, invite-only). An agent's codes and tokens then carry their workspace (<workspace>~<token>), so this
// host's /mcp and /_oauth/token pass each to that workspace's own (oauth.ts, mcp.ts), which decide as they would on the workspace's host.
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { byteRange, htmlOf, markdown, WORKSPACE_PAGE, wantsMarkdown } from "../lib/http.ts"
import { signInPage } from "../web/pages/index.ts"
import { PROVIDERS } from "../auth/oidc.ts"
import { TRIALS } from "../billing/trials.ts"
import {
  authMd,
  canonicalPageRedirect,
  homeMd,
  isGoneDocPath,
  llmsTxt,
  robotsTxt,
  sitemapXml,
  startMd,
  wwwDoc,
  wwwDocMarkdown,
  wwwDocSearch,
  wwwFile,
  wwwLlmsFullTxt,
  wwwNotFound,
} from "../web/public/welcome.ts"
import { funnel, keepSource } from "../objects/apex/funnel.ts"
import { type BaseDeps, openBaseShared } from "./base-shared.ts"
import { ALLOWED_PARAM, authorizeRequestOf, openBaseOAuth } from "./base-oauth.ts"
import { openBaseStart } from "./base-start.ts"
import { CLAIM, openBaseTrials } from "./base-trials.ts"

export { ALLOWED_PARAM, authorizeRequestOf }

/** The base host's sign-in pages: email and code, and signing out (no links an admin made: those are a workspace's). */
const SIGN_IN = /^\/(signin(\/code)?|_signin\/(google|sso)(\/callback|\/other)?|signout)$/

const OAUTH =
  /^\/(_oauth\/(authorize|token|register|revoke|device|device_authorization)|\.well-known\/oauth-(protected-resource(\/mcp(\/directory)?)?|authorization-server))$/

/** Plain-text token for OpenAI ChatGPT/Codex plugin domain verification (`/.well-known/openai-apps-challenge`). */
const OPENAI_APPS_CHALLENGE = Config.String("OPENBELT_OPENAI_APPS_CHALLENGE").pipe(
  Config.withDefault(""),
  Config.map((value) => value.trim()),
)

export const openBase = Effect.fn("Base.open")(function* (deps: BaseDeps) {
  const shared = yield* openBaseShared(deps)
  const { oauth, mcp } = openBaseOAuth(shared)
  const { start, startNew, startCheckout, remix, carry } = openBaseStart(shared)
  const { startTrial, claim, marketingEvent } = openBaseTrials(shared)
  const trials = (yield* TRIALS) === "on"
  const openaiAppsChallenge = yield* OPENAI_APPS_CHALLENGE.pipe(Effect.orDie)
  const providerNames = (yield* PROVIDERS.pipe(Effect.orDie)).map((p) => p.name)

  /** Everything the base host answers (the gateway sends the operator's routes, the CLI and the SDK elsewhere). */
  const route = Effect.fn("base.route")(function* (url: URL, trace: string) {
    const request = yield* HttpServerRequest
    const path = url.pathname
    const origin = url.origin
    const reading = request.method === "GET" || request.method === "HEAD"

    if (path === "/_event" && request.method === "POST") return yield* marketingEvent(url, trace)

    if (path === "/mcp" || path === "/mcp/directory") return yield* mcp(url, trace)

    if (path === "/.well-known/openai-apps-challenge" && reading)
      return openaiAppsChallenge === ""
        ? HttpServerResponse.text("Not found.\n", { status: 404 })
        : HttpServerResponse.text(openaiAppsChallenge, {
            contentType: "text/plain; charset=utf-8",
            headers: { "cache-control": "no-store" },
          })

    if (OAUTH.test(path)) return yield* oauth(url, path, trace)

    if (SIGN_IN.test(path)) return yield* deps.signIn(url, trace)

    if (path === "/signedout" && reading)
      return htmlOf(signInPage({ step: "signed_out", workspace: "OpenBelt", door: null }), {
        headers: WORKSPACE_PAGE,
      })

    if (path === "/start") return yield* start(url, trace)

    if (path === "/start/new") return yield* startNew(url, trace)

    if (path === "/start/checkout" && reading) return yield* startCheckout(url, trace)

    if (path === "/remix" && request.method === "GET") return yield* remix(url)

    if (path === "/start/carry" && request.method === "GET") return yield* carry(url, trace)

    if (trials && path === "/trial" && request.method === "POST")
      return yield* startTrial(url, trace)

    const claiming = trials ? CLAIM.exec(path) : null

    if (claiming !== null) return yield* claim(url, claiming[1] ?? "", claiming[2] ?? "", trace)

    if (!reading) return HttpServerResponse.text("Not found.\n", { status: 404 })

    if (path === "/auth.md") return markdown(authMd(origin, trials), { "x-robots-tag": "noindex" })

    if (path === "/start.md")
      return markdown(startMd(origin, providerNames), { "x-robots-tag": "noindex" })

    if (path === "/llms.txt")
      return HttpServerResponse.text(llmsTxt(origin, trials), {
        contentType: "text/plain; charset=utf-8",
        headers: { "cache-control": "no-cache", "x-robots-tag": "noindex" },
      })

    if (path === "/llms-full.txt") {
      const full = wwwLlmsFullTxt(origin)
      const etag = `"${full.hash}"`

      const headers = {
        "cache-control": "public, max-age=300, stale-while-revalidate=3600",
        etag,
        "x-robots-tag": "noindex",
      }

      if (request.headers["if-none-match"] === etag)
        return HttpServerResponse.empty({ status: 304, headers })

      return HttpServerResponse.uint8Array(full.bytes, {
        contentType: "text/plain; charset=utf-8",
        headers,
      })
    }

    if (path === "/robots.txt")
      return HttpServerResponse.text(robotsTxt(origin), {
        contentType: "text/plain; charset=utf-8",
        headers: { "cache-control": "no-cache" },
      })

    if (path === "/sitemap.xml")
      return HttpServerResponse.text(sitemapXml(origin), {
        contentType: "application/xml; charset=utf-8",
        headers: { "cache-control": "no-cache" },
      })

    const canonical = canonicalPageRedirect(path)

    if (canonical !== null) {
      const [where, section] = canonical.split("#")

      return HttpServerResponse.redirect(
        `${where}${url.search}${section === undefined ? "" : `#${section}`}`,
        { status: 308 },
      )
    }

    if (isGoneDocPath(path))
      return (request.headers["accept"] ?? "").includes("text/html")
        ? htmlOf(wwwNotFound(path, 410), { status: 410, headers: WORKSPACE_PAGE })
        : HttpServerResponse.text("Gone.\n", {
            status: 410,
            headers: { "x-robots-tag": "noindex, nofollow" },
          })

    if (path === "/" && wantsMarkdown(request.headers["accept"]))
      return markdown(homeMd(origin, trials))

    if (path === "/docs/search.json") {
      const index = wwwDocSearch()
      const etag = `"${index.hash}"`
      const headers = { "cache-control": "public, max-age=300, stale-while-revalidate=3600", etag }

      if (request.headers["if-none-match"] === etag)
        return HttpServerResponse.empty({ status: 304, headers })

      return HttpServerResponse.uint8Array(index.bytes, {
        contentType: "application/json; charset=utf-8",
        headers,
      })
    }

    if (path === "/docs" || path.startsWith("/docs/")) {
      if (wantsMarkdown(request.headers["accept"])) {
        const md = wwwDocMarkdown(path)

        if (md !== null) return markdown(md)
      }

      const doc = wwwDoc(path, origin)

      if (doc !== null) {
        const etag = `"${doc.hash}"`

        const headers = {
          "cache-control": "public, max-age=300, stale-while-revalidate=3600",
          etag,
          vary: "accept",
          link: '</auth.md>; rel="alternate"; type="text/markdown"',
        }

        if (request.headers["if-none-match"] === etag)
          return HttpServerResponse.empty({ status: 304, headers })

        return HttpServerResponse.uint8Array(doc.bytes, {
          contentType: "text/html; charset=utf-8",
          headers,
        })
      }
    }

    const { viewer, session } =
      path === "/" ? yield* deps.viewerOf(false, url.host) : { viewer: null, session: null }

    const direct =
      path === "/" && viewer !== null
        ? yield* shared.preferredWorkspace(viewer, session, request.cookies)
        : undefined

    const directStart =
      direct !== undefined && viewer !== null
        ? {
            origin: deps.workspaceOrigin(url, direct),
            href: `${deps.workspaceOrigin(url, direct)}/?open=${encodeURIComponent(yield* deps.session.formToken(viewer.email, url.host))}`,
          }
        : undefined

    const file = wwwFile(path, origin, viewer !== null, directStart)

    if (file === null) {
      if (path === "/")
        return HttpServerResponse.redirect(directStart?.href ?? "/start", { status: 303 })

      return (request.headers["accept"] ?? "").includes("text/html")
        ? htmlOf(wwwNotFound(path, 404), { status: 404, headers: WORKSPACE_PAGE })
        : HttpServerResponse.text("Not found.\n", {
            status: 404,
            headers: { "x-robots-tag": "noindex, nofollow" },
          })
    }

    if (path === "/") {
      const visit = yield* funnel("landing", url, trace, { viewer: viewer?.email })
      const etag = `"${file.hash}"`
      const cacheable = viewer === null && visit.found === undefined

      const headers = cacheable
        ? {
            "cache-control": "public, max-age=60, stale-while-revalidate=300",
            etag,
            vary: "accept, cookie",
            link: '</auth.md>; rel="alternate"; type="text/markdown"',
          }
        : {
            "cache-control": "private, no-cache",
            vary: "accept, cookie",
            link: '</auth.md>; rel="alternate"; type="text/markdown"',
          }

      if (cacheable && request.headers["if-none-match"] === etag)
        return HttpServerResponse.empty({ status: 304, headers })

      return keepSource(
        HttpServerResponse.uint8Array(file.bytes, {
          contentType: file.type,
          headers,
        }),
        visit,
      )
    }

    // A file can be asked for in part: a video player (and a link preview playing og.mp4) reads it by ranges.
    const range = byteRange(request.headers["range"], file.bytes.length)
    const versioned = url.searchParams.get("v") === file.version

    const cacheControl = file.type.startsWith("text/html")
      ? "no-cache"
      : versioned
        ? "public, max-age=31536000, immutable"
        : file.type.startsWith("text/css") || file.type.startsWith("text/javascript")
          ? "public, max-age=300"
          : "public, max-age=3600, stale-while-revalidate=86400"

    const headers = {
      "cache-control": cacheControl,
      "accept-ranges": "bytes",
      etag: `"${file.hash}"`,
    }

    if (range === "unsatisfiable")
      return HttpServerResponse.empty({
        status: 416,
        headers: { ...headers, "content-range": `bytes */${file.bytes.length}` },
      })

    if (range !== null)
      return HttpServerResponse.uint8Array(file.bytes.subarray(range.first, range.last + 1), {
        status: 206,
        contentType: file.type,
        headers: {
          ...headers,
          "content-range": `bytes ${range.first}-${range.last}/${file.bytes.length}`,
        },
      })

    return HttpServerResponse.uint8Array(file.bytes, { contentType: file.type, headers })
  })

  return { route }
})
