import { type AiRuntimeConfig, studioKeylessFallback } from "../lib/ai-shared.ts"
import { colorOfName } from "../lib/colors.ts"
import { appIconSvg } from "@openbelt/model/app-icons"
import { appOfHost, inWorkspace } from "@openbelt/model/hosts"
import { crossOrigin, htmlOf, json, sameHost, WORKSPACE_PAGE } from "../lib/http.ts"
import type { Listed } from "../objects/workspace/directory.ts"
import {
  type Card,
  sidebarDataOf,
  sidebarItemOf,
  type WorkspaceNavPage,
} from "../web/home/index.ts"
import { isSlug, WorkspaceName } from "@openbelt/model"
import { challengeHeader } from "../auth/oauth.ts"
import { type Admission, refusalOf } from "../people/index.ts"
import { catalogIcon } from "../connections/providers.ts"
import { attemptCookie, inForeignFrame } from "../auth/session.ts"
import { type Ask, deniedPage, refusedPage, type SettingsTop } from "../web/pages/index.ts"
import { type Starter, starterOf } from "../objects/workspace/starters.ts"
import { tellYourHuman } from "../web/public/agent-text.ts"
import {
  matchPluginRoute,
  platformPlugins,
  type PluginRouteResponse,
  type RegisteredSettingsPage,
} from "../plugins/kernel/index.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

const decodeFormText = Schema.decodeUnknownOption(Schema.String)

export const multipartFields = (bytes: Uint8Array<ArrayBuffer>, contentType: string) =>
  Effect.promise(async () => {
    const parsed = await new Response(bytes, { headers: { "content-type": contentType } })
      .formData()
      .catch(() => new FormData())

    const fields: Record<string, string> = {}
    let file: File | undefined

    parsed.forEach((value, key) => {
      if (value instanceof File) file = value
      else fields[key] = Option.getOrElse(decodeFormText(value), () => "")
    })

    if (file !== undefined) {
      fields["type"] = file.type
      fields["base64"] = new Uint8Array(await file.arrayBuffer()).toBase64()
    }

    return fields
  })

/** /_oauth/callback/<family>: where sign-ins with OpenBelt's own app at a provider come back (platform-apps.ts). */
export const PLATFORM_CALLBACK = /^\/_oauth\/callback\/([a-z][a-z0-9-]{0,29})$/

/** An IP address as a URL's hostname (`10.0.0.5`, `[::1]`): what a load balancer's health check sends as the host. */
export const isAddress = (hostname: string) =>
  hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)

/** A refused page's title, where it isn't "Not a member". */
const REFUSED_TITLES: Partial<Record<Admission["kind"], string>> = {
  trial: "This workspace is a trial until someone claims it",
  stray: "Not part of this check",
}

export const refused = (
  workspace: WorkspaceName,
  admission: Admission,
  asJson: boolean,
  trace: string,
) => {
  const message = refusalOf(workspace, admission)

  if (message === undefined) return undefined

  return asJson
    ? json({ error: message, code: "not_member", trace }, 403)
    : htmlOf(
        refusedPage(
          REFUSED_TITLES[admission.kind] ?? `Not a member of ${workspace}`,
          message,
          trace,
        ),
        {
          status: 403,
          headers: { "cache-control": "no-store" },
        },
      )
}

export const noToken = (workspace: WorkspaceName, origin: string, what: string, trace: string) =>
  json(
    {
      error: `${what} needs an API token for the workspace "${workspace}": send Authorization: Bearer <token>. Whoever runs this OpenBelt makes the first (POST ${origin}/_ops/tokens; see docs/mcp.md); with one, make more (bun run workspace tokens create).`,
      code: "unauthorized",
      trace,
    },
    401,
  )

export const signInFirst = (
  workspace: WorkspaceName,
  origin: string,
  trace: string,
  mcpPath: "/mcp" | "/mcp/directory" = "/mcp",
) =>
  HttpServerResponse.setHeader(
    json(
      {
        error: `${tellYourHuman(origin, `the workspace ${workspace}`, mcpPath, platformPlugins.oauthDevices().enabled)}. A client that can't sign in sends Authorization: Bearer <API token>, made in ${origin}/agents.`,
        code: "unauthorized",
        trace,
      },
      401,
    ),
    "www-authenticate",
    challengeHeader(origin, undefined, undefined, mcpPath),
  )

/**
 * What an old name of a renamed workspace still answers as itself, pages too: OAuth (an agent's, whose issuer it holds; a connection's
 * sign-in coming back to the redirect address its provider has).
 */
export const OAUTH_PAGE = /^\/(_oauth\/|\.well-known\/)/

export const SDK_ROUTE = /^\/(?:_preview\/[^/]+\/)?sdk\.js$/

export const HOOK_ROUTE = /^\/(?:_preview\/[^/]+\/)?_hook\/[^/]+(\/[^/]+)?$/

/** The link previewers of chat apps and social networks, by their user agents (iMessage sends facebookexternalhit's). */
export const LINK_PREVIEWER =
  /Slackbot|Slack-ImgProxy|facebookexternalhit|Facebot|Twitterbot|LinkedInBot|Discordbot|WhatsApp|TelegramBot|SkypeUriPreview|MicrosoftPreview|redditbot|Embedly|Iframely|Mastodon|Bluesky|Pinterestbot|vkShare|Google-PageRenderer/i

/** /_open on an app's own host: a page that replaces itself with ?to (a path on the same host, else /), from the page itself. */
export const outsideFrame = (url: URL) => {
  const asked = url.searchParams.get("to") ?? "/"
  const to = URL.parse(asked, url.origin)

  const at =
    asked.startsWith("/") && to?.origin === url.origin ? to.pathname + to.search + to.hash : "/"

  return `<!doctype html><meta charset="utf-8"><title>Opening</title><script>location.replace(${JSON.stringify(at).replaceAll("<", "\\u003c")})</script>`
}

export const NO_FRONT_DOOR_NEEDED =
  /^\/(mcp(\/directory)?|_api\/v1\/.*|_deploy\/.*|auth\.md|_ops\/.*|scim\/v2(\/.*)?|_tls\/ask|_health|_fonts\/(inter|inter-tight|jetbrains-mono)\.woff2|favicon\.(ico|svg)|apple-touch-icon(-precomposed)?\.png|\.well-known\/oauth-(protected-resource(\/mcp(\/directory)?)?|authorization-server)|_oauth\/(token|register|revoke|device_authorization|clients\/[^/]+\.json))$/

export const OPERATOR_ROUTE = /^\/(_ops\/.*|_health|_tls\/ask)$/

/** A host whose workspace nobody made: a page says where to start, anything else is told so as JSON. */
export const noSuchWorkspace = Effect.fnUntraced(function* (
  workspace: WorkspaceName,
  base: string,
  trace: string,
) {
  const request = yield* HttpServerRequest
  const message = `No workspace called ${workspace}. Start at ${base}`

  if (
    (request.method === "GET" || request.method === "HEAD") &&
    (request.headers["accept"] ?? "").includes("text/html")
  )
    return htmlOf(
      refusedPage(
        `No workspace called "${workspace}"`,
        `Check the address, or make one of your own.`,
        trace,
        {
          href: `${base}/`,
          text: "Go home",
        },
      ),
      { status: 404, headers: { "cache-control": "no-store" } },
    )

  return json({ error: message, code: "missing", trace }, 404)
})

/** The workspace host's routes that take an API token and never a cookie (manage): they check the token themselves. */
export const TOKEN_ONLY_ROUTE = /^\/_(workspace|me)\/.+$/

/** Nobody signed in, under email sign-in: a page goes to sign in and comes back; anything else is told where to. */
export const signedOut = Effect.fnUntraced(function* (
  workspaceOrigin: string,
  url: URL,
  own: string | undefined,
  trace: string,
) {
  const request = yield* HttpServerRequest
  const accept = request.headers["accept"] ?? ""

  const page =
    (request.method === "GET" || request.method === "HEAD") &&
    accept.includes("text/html") &&
    request.headers["upgrade"] === undefined

  if (!page)
    return json(
      {
        error:
          own === undefined
            ? `nobody is signed in: sign in at ${workspaceOrigin}/signin, or send an API token (Authorization: Bearer <token>). An AI agent reads ${workspaceOrigin}/auth.md (it adds ${workspaceOrigin}/mcp, and its human signs in); to see an app's pages as a person does, it uses the check_app tool.`
            : `nobody is signed in: an app's pages and data are for people signed in to ${workspaceOrigin}. A person opens the app in their browser and signs in; an agent tries it with the check_app tool.`,
        code: "unauthorized",
        trace,
      },
      401,
    )

  const here = `${url.pathname}${url.search}`

  if (own === undefined)
    return HttpServerResponse.redirect(
      `${workspaceOrigin}/signin${here === "/" ? "" : `?next=${encodeURIComponent(here)}`}`,
      { status: 302, headers: { "cache-control": "no-store" } },
    )

  // An app's host: this browser gets a nonce, and the session comes back only in a ticket made for it (login.ts handoff).
  // A standalone app reloading after its session expired keeps its own window by returning through /_app.
  const attempt = crypto
    .getRandomValues(new Uint8Array(32))
    .toBase64({ alphabet: "base64url", omitPadding: true })

  const returnTo =
    request.headers["sec-fetch-site"] === "same-origin" && !url.pathname.startsWith("/_")
      ? `${url.origin}/_app?to=${encodeURIComponent(here)}`
      : url.href

  return HttpServerResponse.redirect(
    `${workspaceOrigin}/signin?next=${encodeURIComponent(returnTo)}&attempt=${attempt}`,
    {
      status: 302,
      headers: {
        "cache-control": "no-store",
        "set-cookie": attemptCookie(attempt, inForeignFrame(request.headers)),
      },
    },
  )
})

export { sidebarDataOf, sidebarItemOf }

export const adminsOnly = (
  workspace: WorkspaceName,
  top: SettingsTop,
  what: string,
  admins: ReadonlyArray<string>,
  trace: string,
) =>
  htmlOf(
    deniedPage(
      workspace,
      top,
      "For the workspace's admins",
      `${what} is for ${workspace}'s admins${admins.length > 0 ? ` (${admins.join(", ")})` : ""}. Your own connections and agents are in Settings.`,
      trace,
    ),
    { status: 403, headers: WORKSPACE_PAGE },
  )

/** An app as the home page shows it, from the workspace's directory; `manage` when the viewer may delete it. */
/** The most apps an agent's picker takes in one go (dials.ts Pick all, an agent's Pick apps page). */
export const PICK_ALL = 10_000

export const cardOf = (app: Listed, manage: boolean): Card => ({
  name: app.name,
  title: app.title,
  description: app.description,
  owner: app.owner,
  created: app.created,
  updated: app.updated,
  shot: app.shot,
  backgrounds: app.backgrounds ?? null,
  // Its own colour when it gave one, else its name's: the card's tint.
  color: app.color !== null && /^#[0-9a-f]{6}$/.test(app.color) ? app.color : colorOfName(app.name),
  icon: appIconSvg(app.icon),
  category: app.category,
  categorySource: app.categorySource,
  tags: app.tags,
  tagsSource: app.tagsSource,
  // A live app with no picture yet: one is booked when it deploys, and the page looks for it a while.
  coming: app.entered && app.updated !== null && app.shot === null,
  entered: app.entered,
  manage,
  people: app.people,
})

/** Whom an admin is viewing the workspace as (View as): an email, honoured only while its browser's viewer is an admin. */
export const VIEW_AS_COOKIE = "__Host-openbelt_view_as"

export const viewAsCookie = (email: string) =>
  `${VIEW_AS_COOKIE}=${encodeURIComponent(email)}; Path=/; Secure; HttpOnly; SameSite=Lax`

export const CLEARED_VIEW_AS_COOKIE = `${VIEW_AS_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`

/** One-shot notice carried across a settings 303 redirect (agent access, avatar, devices) and cleared on the next GET. */
export const FLASH_COOKIE = "__Host-openbelt_flash"

const FlashPayload = Schema.fromJsonString(
  Schema.Struct({
    ok: Schema.Boolean,
    message: Schema.String,
    inline: Schema.optional(Schema.Literal(true)),
    title: Schema.optional(Schema.String),
    tone: Schema.optional(Schema.Literals(["success", "warning", "error"])),
  }),
)

type FlashRecord = {
  ok: boolean
  message: string
  inline?: true
  title?: string
  tone?: "success" | "warning" | "error"
}

type FlashNotice = FlashRecord & { readonly made: null }

const decodeFlash = Schema.decodeUnknownOption(FlashPayload)

export const flashCookie = (notice: Readonly<FlashRecord>) => {
  const payload: FlashRecord = { ok: notice.ok, message: notice.message }

  if (notice.inline) payload.inline = true

  if (notice.title !== undefined) payload.title = notice.title

  if (notice.tone !== undefined) payload.tone = notice.tone

  return `${FLASH_COOKIE}=${encodeURIComponent(JSON.stringify(payload))}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=60`
}

export const readFlash = (
  cookies: Readonly<Record<string, string>>,
): Readonly<FlashNotice> | null => {
  const raw = cookies[FLASH_COOKIE]

  if (raw === undefined || raw === "") return null

  const decoded = Option.liftThrowable(decodeURIComponent)(raw)

  if (Option.isNone(decoded)) return null

  const parsed = decodeFlash(decoded.value)

  if (Option.isNone(parsed)) return null

  const { ok, message, inline, title, tone } = parsed.value

  const notice: FlashNotice = { ok, message, made: null }

  if (inline) notice.inline = true

  if (title !== undefined) notice.title = title

  if (tone !== undefined) notice.tone = tone

  return notice
}

export const backTo = (text: string | null | undefined, workspaceOrigin: string) => {
  if (text === null || text === undefined || !URL.canParse(text)) return null

  const to = new URL(text)

  const workspace = new URL(workspaceOrigin)

  return inWorkspace(to, workspace) && appOfHost(to.host, workspace.host) !== undefined
    ? to.href
    : null
}

export const hasStudioAi = (
  aiInfo:
    | { readonly ok: false }
    | {
        readonly ok: true
        readonly connected: boolean
        readonly apiKeyConfigured: boolean
        readonly stub: boolean
      },
  aiConfig: AiRuntimeConfig,
): boolean =>
  aiInfo.ok &&
  (aiInfo.connected || aiInfo.apiKeyConfigured || aiInfo.stub || studioKeylessFallback(aiConfig))

export const askOf = (
  connection: string | null,
  app: string | null,
  env: string | null,
): Ask | null =>
  connection !== null && isSlug(connection) && app !== null && isSlug(app)
    ? { connection, app, env: env === null || env === "" ? undefined : env }
    : null

export const iconResponse = (
  icon: { readonly type: string; readonly body: Uint8Array; readonly hash: string } | undefined,
  version: string | null,
) =>
  icon === undefined
    ? HttpServerResponse.text("No icon.\n", { status: 404 })
    : HttpServerResponse.uint8Array(icon.body, {
        contentType: icon.type,
        headers: {
          "cache-control":
            version === icon.hash ? "private, max-age=31536000, immutable" : "private, no-cache",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        },
      })

/** A starter's picture made ahead changes only with its files and data, so its hash versions it. */
export const starterPictureVersion = (starter: Starter) => starter.hash.slice(0, 12)

/** GET /_starters/<name>/picture[?theme=dark]: a starter's picture made ahead, the same for every workspace (the Starters tab's cards). */
export const starterPicture = (name: string, url: URL) => {
  const starter = starterOf(name)

  if (starter === undefined || starter.picture.kind !== "current")
    return HttpServerResponse.text("No picture.\n", { status: 404 })

  return HttpServerResponse.uint8Array(
    url.searchParams.get("theme") === "dark" ? starter.picture.dark : starter.picture.light,
    {
      contentType: "image/webp",
      headers: {
        "cache-control":
          url.searchParams.get("v") === starterPictureVersion(starter)
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        "x-content-type-options": "nosniff",
      },
    },
  )
}

/** GET /_catalog/<id>/icon: a catalog provider's bundled icon, the same for every workspace. */
export const catalogIconResponse = (id: string, url: URL) => {
  const icon = catalogIcon(id)

  if (icon === undefined) return HttpServerResponse.text("No icon.\n", { status: 404 })

  return HttpServerResponse.uint8Array(icon.body, {
    contentType: icon.type,
    headers: {
      "cache-control":
        url.searchParams.get("v") === icon.hash
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  })
}

export const decodeWorkspaceName = Schema.decodeUnknownOption(WorkspaceName)

/**
 * Old addresses of OpenBelt's pages on the workspace and base hosts, so links, bookmarks and sign-in emails still land: each
 * old path and everything under it, the first that fits. /_signin's provider steps, /_signin/carry and /return keep theirs.
 */
const MOVED: ReadonlyArray<readonly [old: string, to: string]> = [
  ["/_settings/activity", "/admin/events"],
  ["/_settings/access/asks", "/admin/requests"],
  ["/_settings/access", "/admin/events"],
  ["/_settings/agents", "/agents"],
  ["/_settings", "/admin"],
  ["/_connections", "/connections"],
  ["/_account", "/connections"],
  ["/_access", "/admin/events"],
  ["/_signin/code", "/signin/code"],
  ["/_signin/link", "/signin/link"],
  ["/_signout", "/signout"],
  ["/_signedout", "/signedout"],
  ["/_start", "/start"],
  ["/_switch", "/switch"],
  ["/_trial", "/trial"],
]

export const movedTo = (path: string) => {
  if (path === "/_signin") return "/signin"

  if (path === "/_settings") return "/settings"

  const found = MOVED.find(([old]) => path === old || path.startsWith(`${old}/`))

  return found === undefined ? undefined : `${found[1]}${path.slice(found[0].length)}`
}

/** An app's address on the workspace host, /a/<app> or /a/<app>/<path>: never /a/<app>/_..., which is OpenBelt's (the panel's). */
export const FRAMED = /^\/a\/([^/]+)(\/(?!_).*)?$/

/** A viewer's draft of an app in Studio, /d/<app> or /d/<app>/<path> (never /d/<app>/_...). */
export const DRAFTED = /^\/d\/([^/]+)(\/(?!_).*)?$/

/** An old address's redirect is permanent but never kept: a browser that kept it would be stuck if this ever rolled back. */
export const OLD_ADDRESS = { "cache-control": "no-store" }

/** Set on an app's host when it sends a page load to the frame: back within seconds means the browser bounces between the two. */
export const FRAME_SENT = "openbelt_frame_sent"

export const SHARED_ROUTE = /^(?:_preview\/[^/]+\/)?_(db|ws|fn|files|aggregates)(?:\/|$)/

export const refererEnv = (referer: string | undefined, origin: string) => {
  if (referer === undefined || !sameHost(referer, origin)) return undefined

  return /^\/_preview\/([^/]+)\//.exec(new URL(referer).pathname)?.[1]
}

export const signInFooterNotes = (workspace: string) => {
  const notes: Array<{
    readonly text: string
    readonly href?: string | undefined
    readonly linkLabel?: string | undefined
  }> = []

  for (const slot of platformPlugins.uiSlots("signin-footer")) {
    try {
      const rendered = slot.render({ workspace })

      if (rendered !== null && rendered.text.trim().length > 0) notes.push(rendered)
    } catch {
      // Isolate throwing plugin UI slots so sign-in pages never break.
    }
  }

  return notes
}

export const dispatchPluginRoute = Effect.fnUntraced(function* (
  host: "base" | "workspace",
  url: URL,
  path: string,
  trace: string,
  workspace?: { readonly id: string; readonly name: string },
  viewer?: { readonly email: string; readonly name: string },
  cookieViewer = false,
  tier?: "profile" | "local",
) {
  const request = yield* HttpServerRequest

  const matched = platformPlugins
    .routes(tier)
    .flatMap((route, index) => {
      if (
        route.host !== host ||
        (route.method !== undefined && route.method !== "*" && route.method !== request.method)
      ) {
        return []
      }

      const hit = matchPluginRoute(route.path, path)

      return hit === undefined ? [] : [{ route, hit, index }]
    })
    .toSorted((a, b) => b.hit.specificity - a.hit.specificity || a.index - b.index)

  if (matched.length === 0) return undefined

  if (
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    request.method !== "OPTIONS" &&
    (host === "workspace" || viewer !== undefined)
  ) {
    const crossed = crossOrigin(request.headers, url.origin)

    if (
      crossed !== undefined ||
      (cookieViewer && request.headers["sec-fetch-site"] !== "same-origin")
    ) {
      return json(
        {
          error: `Cross-site ${request.method} requests to plugin routes are refused.`,
          code: "denied",
          trace,
        },
        403,
      )
    }
  }

  for (const { route, hit } of matched) {
    const headersObj: Record<string, string | undefined> = {}

    for (const [k, v] of Object.entries(request.headers)) headersObj[k] = v

    const fallback: PluginRouteResponse = {
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: `plugin route ${route.pluginId} failed`, trace }),
    }

    const pluginRes = yield* route
      .handle({
        method: request.method,
        path,
        params: hit.params,
        url,
        headers: headersObj,
        bodyText: () => request.text.pipe(Effect.orElseSucceed(() => "")),
        workspace,
        viewer,
        trace,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`plugin route ${route.pluginId} ${path} failed`, cause).pipe(
            Effect.as(fallback),
          ),
        ),
      )

    if (pluginRes !== undefined) {
      const status = pluginRes.status ?? 200
      const isText = Predicate.isString(pluginRes.body)

      const defaultContentType = isText ? "text/plain; charset=utf-8" : "application/octet-stream"

      const baseHeaders = {
        "content-type": pluginRes.contentType ?? defaultContentType,
      }

      const outHeaders =
        pluginRes.headers === undefined ? baseHeaders : { ...baseHeaders, ...pluginRes.headers }

      if (Predicate.isString(pluginRes.body)) {
        return HttpServerResponse.text(pluginRes.body, {
          status,
          headers: outHeaders,
        })
      }

      if (pluginRes.body instanceof Uint8Array) {
        return HttpServerResponse.uint8Array(pluginRes.body, {
          status,
          headers: outHeaders,
        })
      }

      return HttpServerResponse.fromWeb(
        new Response(pluginRes.body, {
          status,
          headers: outHeaders,
        }),
      )
    }
  }

  return undefined
})

export const pluginSettingsHref = (page: RegisteredSettingsPage): string =>
  page.adminOnly === false ? `/settings/${page.slug}` : `/admin/${page.slug}`

export const pluginSettingsNavPages = (): ReadonlyArray<WorkspaceNavPage> =>
  platformPlugins.settingsPages().map((page) => ({
    place: `slot:${page.slug}` as const,
    name: page.name,
    href: pluginSettingsHref(page),
    glyph: page.glyph ?? "settings",
    admin: page.adminOnly !== false,
  }))
