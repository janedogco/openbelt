import { AI_CONFIG } from "../ai.ts"
import { BILLING_CONFIG, planSubtitle } from "../billing.ts"
import { colorOfName } from "../colors.ts"
import { appIconSvg } from "../app-icons.ts"
import { appOfHost, inWorkspace, type Place, placeOf } from "../hosts.ts"
import { htmlOf, json, pathOf, sameHost, WORKSPACE_PAGE } from "../http.ts"
import type { Listed } from "../directory.ts"
import { type Card, type SidebarData, type SidebarItem, type WorkspaceChoice } from "../home.ts"
import {
  emailOf,
  isSlug,
  type Viewer,
  type Workspace,
  WorkspaceId,
  WorkspaceName,
} from "../model.ts"
import { challengeHeader } from "../oauth.ts"
import { PROVIDERS, type ProviderSlug } from "../oidc.ts"
import { type Admission, refusalOf } from "../people.ts"
import { PLATFORM_APPS, platformApps } from "../platform-apps.ts"
import { catalogIcon } from "../providers.ts"
import { PUBLIC_HOST } from "../public.ts"
import { logOver, type OverLimit } from "../rate.ts"
import { sessionChecked } from "../runtime/admission.ts"
import * as Runtime from "../runtime/index.ts"
import {
  ADMIN_TOKEN,
  attemptCookie,
  cameThroughFrontDoor,
  COOKIE,
  FRONT_DOOR_SECRET,
  frontDoorViewer,
  SESSION_SECRET,
  sessions,
  SIGNIN,
} from "../session.ts"
import {
  type Ask,
  deniedPage,
  outcomePage,
  refusedPage,
  type SettingsTop,
  viewAsBand,
} from "../settings.ts"
import { type Starter, STARTERS } from "../starters.ts"
import { UPLOADS } from "../files.ts"
import { tellYourHuman } from "../welcome.ts"
import { MISS_FRESH_MS, openWorkspaceNames } from "../workspace-names.ts"
import ApexDO, { APEX } from "../apex.ts"
import AppDO from "../app.ts"
import McpDO from "../mcp.ts"
import WorkspaceDO from "../workspace.ts"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"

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

export const signInFirst = (workspace: WorkspaceName, origin: string, trace: string) =>
  HttpServerResponse.setHeader(
    json(
      {
        error: `${tellYourHuman(origin, `the workspace ${workspace}`)}. A client that can't sign in sends Authorization: Bearer <API token>, made in ${origin}/agents.`,
        code: "unauthorized",
        trace,
      },
      401,
    ),
    "www-authenticate",
    challengeHeader(origin, undefined),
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
  /^\/(mcp(\/directory)?|auth\.md|_ops\/.*|scim\/v2(\/.*)?|_tls\/ask|_health|favicon\.(ico|svg)|\.well-known\/oauth-(protected-resource(\/mcp(\/directory)?)?|authorization-server)|_oauth\/(token|register|revoke|device_authorization|clients\/[^/]+\.json))$/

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

/** How long a process trusts the apps it read a workspace lets frame its others (workspace_embed_set). */
const EMBED_FRESH_MS = 5_000

/**
 * How long a process trusts the app it read a public name is (WorkspaceDO.publicApp): a renamed or deleted app's old name answers for
 * that long at most (a name deleted and made again is a 404 that long), and the app's own object still judges every request (a version
 * that isn't public is a 404 at once).
 */
const PUBLIC_FRESH_MS = 5_000

/** How long it trusts that a public name is no app: a name asked for just before its first deploy answers within this of it. */
const PUBLIC_MISSING_FRESH_MS = 1_000

/** The public names a process remembers at most, found or not: past it all are forgotten, so made-up names can't fill its memory. */
const PUBLIC_NAMES_MOST = 10_000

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
    { status: 302, headers: { "cache-control": "no-store", "set-cookie": attemptCookie(attempt) } },
  )
})

export const sidebarItemOf = (app: Listed, time?: string): SidebarItem => {
  const base = {
    name: app.name,
    title: app.title,
    color: app.color ?? colorOfName(app.name),
    icon: appIconSvg(app.icon),
  }

  return time === undefined ? base : { ...base, time }
}

export const sidebarDataOf = (
  got: {
    readonly pinned: ReadonlyArray<Listed>
    readonly recent: ReadonlyArray<{ readonly app: Listed; readonly time: string }>
    readonly counts: { readonly all: number; readonly yours: number }
  },
  starters: number,
  form: string | null,
  needs = 0,
  requests = 0,
): SidebarData => ({
  pinned: got.pinned.map((app) => sidebarItemOf(app)),
  recent: got.recent.map((r) => sidebarItemOf(r.app, r.time)),
  counts: { all: got.counts.all, yours: got.counts.yours, starters },
  needs,
  requests,
  form,
})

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
  // Its own colour when it gave one, else its name's: the card's tint.
  color: app.color !== null && /^#[0-9a-f]{6}$/.test(app.color) ? app.color : colorOfName(app.name),
  icon: appIconSvg(app.icon),
  // A live app with no picture yet: one is booked when it deploys, and the page looks for it a while.
  coming: app.entered && app.updated !== null && app.shot === null,
  entered: app.entered,
  manage,
  people: app.people,
})

/** Whom an admin is viewing the workspace as (View as): an email, honoured only while its browser's viewer is an admin. */
const VIEW_AS_COOKIE = "__Host-openbelt_view_as"

export const viewAsCookie = (email: string) =>
  `${VIEW_AS_COOKIE}=${encodeURIComponent(email)}; Path=/; Secure; HttpOnly; SameSite=Lax`

export const CLEARED_VIEW_AS_COOKIE = `${VIEW_AS_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`

export const backTo = (text: string | null | undefined, workspaceOrigin: string) => {
  if (text === null || text === undefined || !URL.canParse(text)) return null

  const to = new URL(text)

  const workspace = new URL(workspaceOrigin)

  return inWorkspace(to, workspace) && appOfHost(to.host, workspace.host) !== undefined
    ? to.href
    : null
}

export const safeAiReturn = (asked: string, workspaceOrigin: string): string => {
  const trimmed = asked.trim()

  if (trimmed === "") return "/_ai/connect"

  const app = backTo(trimmed, workspaceOrigin)

  if (app !== null) return app

  if (URL.canParse(trimmed, workspaceOrigin)) {
    const to = new URL(trimmed, workspaceOrigin)
    const ws = new URL(workspaceOrigin)

    if ((to.protocol === "http:" || to.protocol === "https:") && to.origin === ws.origin)
      return pathOf(to)
  }

  return "/_ai/connect"
}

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
  const starter = STARTERS.find((s) => s.name === name)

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

const decodeFirst = Schema.decodeUnknownSync(
  Schema.Struct({ workspace: WorkspaceId, name: WorkspaceName }),
)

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

/** An old address's redirect is permanent but never kept: a browser that kept it would be stuck if this ever rolled back. */
export const OLD_ADDRESS = { "cache-control": "no-store" }

/** Set on an app's host when it sends a page load to the frame: back within seconds means the browser bounces between the two. */
export const FRAME_SENT = "openbelt_frame_sent"

export const SHARED_ROUTE = /^(?:_preview\/[^/]+\/)?_(db|ws|fn|files|aggregates)(?:\/|$)/

export const refererEnv = (referer: string | undefined, origin: string) => {
  if (referer === undefined || !sameHost(referer, origin)) return undefined

  return /^\/_preview\/([^/]+)\//.exec(new URL(referer).pathname)?.[1]
}

/** A name on this machine: localhost, or one under it (a workspace's, an app's). */
const local = (hostname: string) => hostname === "localhost" || hostname.endsWith(".localhost")

export const openGatewayContext = Effect.fn("gateway.openContext")(function* () {
  const apps = yield* AppDO
  const workspaces = yield* WorkspaceDO
  const apex = (yield* ApexDO).getByName(APEX)
  const mcps = yield* McpDO
  const host = yield* Config.String("OPENBELT_HOST").pipe(Config.withDefault("localhost"))

  // The base host (the marketing site, sign-in, the one MCP address) on a domain of its own, apart from the workspaces' and their apps'
  // (openbelt.com beside <workspace>.openbelt.app): user-written pages then never share a registrable domain with the sign-in. Default: OPENBELT_HOST.
  const baseHost = yield* Config.String("OPENBELT_BASE_HOST").pipe(
    Config.withDefault(""),
    Config.map((given) => (given === "" ? host : given)),
  )

  // One under the other would read the base host as a workspace's (or a workspace's as a name of the base's), and put the sign-in on the
  // apps' registrable domain again.
  if (baseHost !== host && (baseHost.endsWith(`.${host}`) || host.endsWith(`.${baseHost}`)))
    return yield* Effect.die(
      new Error(
        `OPENBELT_BASE_HOST (${baseHost}) and OPENBELT_HOST (${host}) are one under the other: give the base host a domain of its own (openbelt.com beside openbelt.app), or leave OPENBELT_BASE_HOST unset to serve both on OPENBELT_HOST`,
      ),
    )

  const defaultWorkspace = yield* Config.String("OPENBELT_DEFAULT_WORKSPACE").pipe(
    Config.withDefault("acme"),
  )

  const commit = yield* Config.String("OPENBELT_COMMIT").pipe(Config.withDefault(""))
  const billingConfig = yield* BILLING_CONFIG.pipe(Effect.orDie)
  const aiConfig = yield* AI_CONFIG.pipe(Effect.orDie)

  // Where a browser's page load of an app's own host ends up: frame (the workspace's /<app>/<path>, what people get) or host (it
  // stays, as for the checks that read an app's page itself).
  const appPages = yield* Config.Literals(["frame", "host"], "OPENBELT_APP_PAGES").pipe(
    Config.withDefault("frame"),
  )

  // Where bun run dev serves the workspace host over https on the tailnet (OPENBELT_HOST), beside this
  const httpsPort = yield* Config.String("OPENBELT_HTTPS_PORT").pipe(Config.withDefault(""))

  const secureOrigin = (workspace: Workspace, url: URL) =>
    url.protocol === "https:"
      ? null
      : host === "localhost" || httpsPort === ""
        ? null
        : `https://${workspace.name}.${host}:${httpsPort}`

  /**
   * The MCP address an agent signs in to by itself, for the workspace's pages to show: the workspace's own over https (bun run dev's tailnet
   * one too); on plain http, the base host's under email sign-in when it's localhost, where Claude Code and pi send a token over
   * http (they do to no other name); else the workspace's own.
   */
  const signingInAt = (workspace: Workspace, url: URL, workspaceOrigin: string) => {
    const secure = secureOrigin(workspace, url)
    const base = baseOf(url.hostname)
    const port = url.port === "" ? "" : `:${url.port}`

    if (url.protocol === "http:" && secure !== null) return `${secure}/mcp`

    if (url.protocol === "http:" && signIn === "email" && base === "localhost")
      return `http://localhost${port}/mcp`

    return `${workspaceOrigin}/mcp`
  }

  // OpenBelt's own apps at providers that take no self-registration: their sign-ins come back to the base host (platform-apps.ts).
  const connectApps = platformApps(yield* PLATFORM_APPS.pipe(Effect.orDie))

  const adminToken = yield* ADMIN_TOKEN
  const signIn = yield* SIGNIN

  const secretsKey = Redacted.value(
    yield* Config.Redacted("OPENBELT_SECRETS_KEY").pipe(Effect.orDie),
  )

  // The sign-in providers set up (oidc.ts), as the sign-in page's buttons show them.
  const providerButtons = (yield* PROVIDERS.pipe(Effect.orDie)).map(({ slug, name }) => ({
    slug,
    name,
  }))

  /** A provider's name for the pages and the log. */
  const providerName = (slug: ProviderSlug) =>
    providerButtons.find((p) => p.slug === slug)?.name ?? slug

  // Public apps on a registrable domain of their own (<app>--<workspace>.openbelt.page), never under or over the workspaces' or the
  // base host's: a name there would read as both, and public pages would share cookies and reputation with them again.
  const publicHost = yield* PUBLIC_HOST

  if (publicHost !== "") {
    const beside = (other: string) =>
      publicHost === other || publicHost.endsWith(`.${other}`) || other.endsWith(`.${publicHost}`)

    for (const [setting, other] of [
      ["OPENBELT_HOST", host],
      ["OPENBELT_BASE_HOST", baseHost],
      ["localhost (this machine's names)", "localhost"],
    ] as const)
      if (beside(other))
        return yield* Effect.die(
          new Error(
            `OPENBELT_PUBLIC_HOST (${publicHost}) and ${setting} (${other}) are the same or one under the other: give public apps a registrable domain of their own (openbelt.page beside openbelt.app), or leave OPENBELT_PUBLIC_HOST unset`,
          ),
        )

    if (signIn !== "email")
      return yield* Effect.die(
        new Error(
          `OPENBELT_PUBLIC_HOST (${publicHost}) needs OPENBELT_SIGNIN=email, and this is ${signIn}: with tailscale the front door decides who reaches every name, so nothing would be public, and with off every app already opens for anyone. Set OPENBELT_SIGNIN=email, or leave OPENBELT_PUBLIC_HOST unset`,
        ),
      )
  }

  /** A name under the public host (or the public host itself): answered by publicRoute alone, as nobody. */
  const underPublic = (hostname: string) =>
    publicHost !== "" && (hostname === publicHost || hostname.endsWith(`.${publicHost}`))

  const uploads = (yield* UPLOADS) === "on"
  const frontDoorSecret = yield* FRONT_DOOR_SECRET

  const throughFrontDoor = Effect.fnUntraced(function* () {
    const request = yield* HttpServerRequest

    return cameThroughFrontDoor(
      // With a secret set, only the secret says a request came through the front door: anything on this machine reaches loopback.
      Option.isSome(frontDoorSecret) ? undefined : Option.getOrUndefined(request.remoteAddress),
      request.headers,
      frontDoorSecret,
    )
  })

  const session = sessions(yield* SESSION_SECRET)

  /** The domain a name's workspaces are under: localhost for *.localhost, else OPENBELT_HOST. */
  const domainOf = (hostname: string) => (local(hostname) ? "localhost" : host)

  /** The base host beside a name: localhost for *.localhost, else OPENBELT_BASE_HOST. */
  const baseOf = (hostname: string) => (local(hostname) ? "localhost" : baseHost)

  /**
   * The names OpenBelt answers under tailscale sign-in (bun run dev, bun run tailnet, verify): under
   * localhost or OPENBELT_HOST, this machine's addresses, and tailnet names (the front door serves
   * this Mac's own, so an old link still lands; Tailscale gives them out, so no page's owner can
   * point one here). Any other name on a request is a page whose own name was pointed at this
   * machine (DNS rebinding), same-origin with OpenBelt there, so it could send any
   * Tailscale-User-Login it likes.
   */
  const ownName = (hostname: string) =>
    ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".ts.net") ||
    hostname === baseHost ||
    underPublic(hostname) ||
    (host !== "" && (hostname === host || hostname.endsWith(`.${host}`)))

  const hereOf = (hostname: string) => {
    if (underPublic(hostname)) return undefined

    const domain = domainOf(hostname)
    const onBase = hostname !== baseHost && hostname.endsWith(`.${domain}`)

    const place: Place | undefined = onBase
      ? placeOf(hostname.slice(0, -domain.length - 1))
      : { kind: "workspace", workspace: defaultName }

    if (place === undefined) return undefined

    const name = Option.getOrUndefined(decodeWorkspaceName(place.workspace))

    return name !== undefined && (place.kind === "workspace" || isSlug(place.app))
      ? { place, onBase, name }
      : undefined
  }

  const names = yield* openWorkspaceNames((known) => apex.workspaceDirectory(known))

  /**
   * The apps each workspace lets frame its other apps (workspace_embed_set), as this process last read them: a page's
   * frame-ancestors names them. Kept EMBED_FRESH_MS, so a change reaches every process within that.
   */
  const embedRead = new Map<
    WorkspaceId,
    { readonly at: number; readonly apps: ReadonlyArray<string> }
  >()

  const embeddingOf = Effect.fnUntraced(function* (workspace: WorkspaceId) {
    const known = embedRead.get(workspace)

    if (known !== undefined && Date.now() - known.at < EMBED_FRESH_MS) return known.apps

    const named = yield* workspaces.getByName(workspace).embedding()

    embedRead.set(workspace, { at: Date.now(), apps: named })

    return named
  })

  /**
   * The app each public name is (its id, or null for none), as this process last read it from the workspace. Kept PUBLIC_FRESH_MS
   * (PUBLIC_MISSING_FRESH_MS for none): every request to a public app would otherwise wait its turn at the one WorkspaceDO, which
   * then limits them all.
   */
  const publicRead = new Map<
    string,
    {
      readonly at: number
      readonly app: { readonly id: string; readonly title: string | null } | null
    }
  >()

  const publicAppOf = Effect.fnUntraced(function* (workspace: WorkspaceId, name: string) {
    const key = `${workspace}/${name}`
    const known = publicRead.get(key)

    if (
      known !== undefined &&
      Date.now() - known.at < (known.app === null ? PUBLIC_MISSING_FRESH_MS : PUBLIC_FRESH_MS)
    )
      return known.app

    const record = yield* workspaces.getByName(workspace).publicApp(name)
    const found = record === null ? null : { id: record.id, title: record.title }

    if (publicRead.size >= PUBLIC_NAMES_MOST) publicRead.clear()

    publicRead.set(key, { at: Date.now(), app: found })

    return found
  })

  /** Workspaces this process has seen a file for, or claimed in ApexDO: neither is undone, so each is looked for once. */
  const filed = new Set<WorkspaceId>()

  /**
   * The workspace a request's host names: its id and current name (an old name gives the workspace it was, as it is called now). A name with
   * no workspace yet may be one another process renamed a workspace to a moment ago: checked first (workspace-names.ts `unknown`).
   */
  const workspaceAt = Effect.fnUntraced(function* (here: { readonly name: WorkspaceName }) {
    const workspace = yield* names.named(here.name)

    if (workspace.name !== here.name || filed.has(workspace.id)) return workspace

    if (Runtime.hasFile("WorkspaceDO", workspace.id)) {
      filed.add(workspace.id)

      return workspace
    }

    // Under email sign-in only the operator or the base host makes a workspace; a name with none is a 404 (cheap for strangers).
    if (signIn === "email") return yield* names.unknown(here.name, MISS_FRESH_MS)

    // Elsewhere a first visit makes the workspace: its name is claimed in ApexDO first, so a rename to it can't race the visit.
    const first = decodeFirst(yield* apex.firstUse(here.name))
    const made: Workspace = { id: first.workspace, name: first.name }

    filed.add(made.id)

    return made
  })

  /** The base host itself (no workspace in its name) under email sign-in: where someone without a workspace starts (base.ts). */
  const isApex = (hostname: string) =>
    signIn === "email" && (hostname === "localhost" || hostname === baseHost)

  const defaultName = Schema.decodeUnknownSync(WorkspaceName)(defaultWorkspace)

  /** Workspaces this process has seen in use: one stays in use (nothing deletes a workspace), so it is asked about once. */
  const inUse = new Set<WorkspaceId>()

  /**
   * Whether someone made the workspace (the default one always): a made-up name has no file, and isn't given one just to say so (each
   * object is a file, so a stranger's made-up hosts would otherwise leave one each).
   */
  const workspaceExists = Effect.fnUntraced(function* (workspace: Workspace) {
    if (inUse.has(workspace.id)) return true

    const made =
      (yield* names.named(defaultName)).id === workspace.id ||
      (Runtime.hasFile("WorkspaceDO", workspace.id) &&
        (yield* workspaces.getByName(workspace.id).inUse()))

    if (made) inUse.add(workspace.id)

    return made
  })

  /** Who a sign-in session is (asked of the workspace once per request, however many times a request asks who is viewing). */
  const sessionViewers = new WeakMap<object, Viewer | null>()

  const sessionViewer = Effect.fnUntraced(function* (onHost: string, token: string) {
    const request = yield* HttpServerRequest
    const known = sessionViewers.get(request)

    if (known !== undefined) return known

    const hostname = onHost.replace(/:\d+$/, "")
    const here = hereOf(hostname)

    const viewer = isApex(hostname)
      ? yield* apex.loginViewer(token)
      : here === undefined
        ? null
        : yield* workspaces.getByName((yield* workspaceAt(here)).id).loginViewer(token)

    sessionViewers.set(request, viewer)

    return viewer
  })

  const frontDoor = Effect.fnUntraced(function* () {
    const request = yield* HttpServerRequest
    const agent = request.headers["user-agent"]

    const named = () =>
      frontDoorViewer(
        request.headers["tailscale-user-login"],
        request.headers["tailscale-user-name"],
        agent,
      )

    return signIn !== "off" && (yield* throughFrontDoor()) ? named() : null
  })

  type CheckScope =
    | { readonly kind: "shot"; readonly app: string }
    | { readonly kind: "apps"; readonly apps: ReadonlyArray<string> }

  const viewerOf = Effect.fnUntraced(function* (inPreview: boolean, onHost: string) {
    const request = yield* HttpServerRequest
    const opened = yield* session.open(request.cookies[COOKIE], onHost)

    if (opened !== null && opened.kind === "person") {
      const viewer = signIn === "email" ? yield* sessionViewer(onHost, opened.session) : null

      if (signIn === "email") sessionChecked(opened.session, viewer?.email ?? null, opened.until)

      if (viewer !== null) {
        const env: string | undefined = undefined
        const scope: CheckScope | null = null

        return {
          viewer,
          person: null,
          checked: false,
          checkedBy: null,
          readonly: false,
          env,
          scope,
          session: opened.session,
        }
      }
    } else if (opened !== null) {
      const person = opened.kind === "test" ? opened : null

      const scope: CheckScope =
        opened.kind === "shot"
          ? { kind: "shot", app: opened.app }
          : { kind: "apps", apps: opened.apps }

      return {
        viewer: inPreview && person !== null ? { email: person.email, name: person.name } : null,
        person,
        checked: true,
        checkedBy: opened.kind === "shot" ? "" : (opened.by ?? ""),
        readonly: opened.kind === "shot" || opened.readonly === true,
        env: opened.kind === "shot" ? undefined : opened.env,
        scope,
        session: null,
      }
    }

    const env: string | undefined = undefined
    const scope: CheckScope | null = null

    return {
      viewer: yield* frontDoor(),
      person: null,
      checked: false,
      checkedBy: null,
      readonly: false,
      env,
      scope,
      session: null,
    }
  })

  /**
   * Who a workspace page is for: the viewer, or, while an admin views the workspace as someone (View as, its cookie), that person,
   * read only, with the band that says so.
   */
  const pageWhoOf = Effect.fnUntraced(function* (workspace: Workspace, url: URL) {
    const who = yield* viewerOf(false, url.host)
    const request = yield* HttpServerRequest
    const email = emailOf(request.cookies[VIEW_AS_COOKIE] ?? "")

    if (email === undefined || who.viewer === null) return { ...who, band: undefined }

    const as = yield* workspaces.getByName(workspace.id).viewingAs(who.viewer, email)

    if (as === null) return { ...who, band: undefined }

    return {
      ...who,
      viewer: { email: as.email, name: as.name, viewedBy: who.viewer.email },
      band: viewAsBand(as, yield* session.formToken(who.viewer.email, url.host), pathOf(url)),
    }
  })

  const admit = Effect.fnUntraced(function* (
    workspace: Workspace,
    who: { readonly viewer: Viewer | null; readonly checked: boolean },
    asJson: boolean,
    trace: string,
  ) {
    if (who.checked) return undefined

    const admission = yield* workspaces.getByName(workspace.id).admit(who.viewer)
    const answer = refused(workspace.name, admission, asJson, trace)

    if (answer !== undefined) {
      yield* Effect.logInfo(
        `refused ${who.viewer?.email ?? "a signed-out visitor"}: ${admission.kind}`,
      ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))
    }

    return answer
  })

  /**
   * Where to go after signing in: a path on the workspace host, or a page of one of the workspace's apps (whose host then gets the session
   * through a one-time ticket). Anything else (another workspace, anywhere else) goes home.
   */

  const refusedOverLimit = Effect.fnUntraced(function* (
    address: string,
    over: OverLimit,
    path: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    const message = `more than ${over.limit} ${over.which === "writes" ? "changes" : "requests"} a minute came from ${address === "person" ? "your account in this workspace" : "your address"}, the most this OpenBelt takes (${over.setting}): try again in ${over.retryAfter} s`

    Runtime.recordRefused("rate", over.which)

    if (logOver(address))
      yield* Effect.logWarning(
        `rate limit: ${address} sent more than ${over.limit} ${over.which} a minute (${over.setting}); refused ${request.method} ${path} and the rest of this minute's`,
      ).pipe(Effect.annotateLogs({ trace }))

    const headers = { "retry-after": String(over.retryAfter), "cache-control": "no-store" }

    if (
      (request.method === "GET" || request.method === "HEAD") &&
      (request.headers["accept"] ?? "").includes("text/html")
    )
      return htmlOf(outcomePage({ ok: false, title: "Too many requests", message }), {
        status: 429,
        headers,
      })

    return HttpServerResponse.jsonUnsafe(
      { error: message, code: "rate_limited", retryAfter: over.retryAfter, trace },
      { status: 429, headers },
    )
  })

  /**
   * What the platform is doing, for the operator (Authorization: Bearer OPENBELT_ADMIN_TOKEN): /_ops/logs (recent log lines,
   * filtered), /_ops/trace?id= (one trace: its spans across objects, the sandbox and SQL, and its log lines), /_ops/actors (every
   * object with data, awake or asleep), POST /_ops/actors/sleep?id= (put one to sleep), /_ops/metrics (OpenBelt's metrics, in
   * Prometheus' text format), /_ops/turns (who has each busy object's turn, who waits), /_ops/inflight (every span under way, oldest
   * first: what stuck requests wait in). bun run drive logs|trace|actors|metrics|turns reads them, and drive snapshot all at once.
   */

  const withAvatar = Effect.fnUntraced(function* (workspace: Workspace, viewer: Viewer | null) {
    if (viewer === null || viewer.avatar !== undefined) return viewer

    return { ...viewer, avatar: yield* workspaces.getByName(workspace.id).avatarOf(viewer.email) }
  })

  const workspaceOriginOf = (url: URL, name: string) =>
    `${url.protocol}//${name}.${domainOf(url.hostname)}${url.port === "" ? "" : `:${url.port}`}`

  const workspacesForMenu = Effect.fnUntraced(function* (
    workspace: Workspace,
    url: URL,
    viewer: Viewer | null,
  ) {
    const empty: ReadonlyArray<WorkspaceChoice> = []

    if (viewer === null) return empty

    const canSwitch = url.hostname.endsWith(`.${domainOf(url.hostname)}`)
    const rows = canSwitch ? yield* apex.workspacesOf(viewer.email) : []

    const entries: Array<{
      readonly id: WorkspaceId
      readonly name: string
      readonly href: string
      readonly current: boolean
    }> = []

    const seen = new Set<string>()

    for (const row of rows) {
      if (seen.has(row.name)) continue

      seen.add(row.name)
      const current = row.workspace === workspace.id || row.name === workspace.name
      const id = Schema.decodeUnknownOption(WorkspaceId)(row.workspace)

      if (Option.isNone(id)) continue

      entries.push({
        id: id.value,
        name: row.name,
        href: current
          ? "/"
          : `${workspaceOriginOf(url, row.name)}${signIn === "email" ? "/_signin/carry" : "/"}`,
        current,
      })
    }

    if (!entries.some((w) => w.current))
      entries.unshift({ id: workspace.id, name: workspace.name, href: "/", current: true })

    if (!billingConfig.enabled)
      return entries.map(({ name, href, current }): WorkspaceChoice => ({ name, href, current }))

    return yield* Effect.forEach(
      entries,
      (entry) =>
        Effect.map(
          workspaces.getByName(entry.id).standing(viewer.email),
          (standing): WorkspaceChoice => ({
            name: entry.name,
            href: entry.href,
            current: entry.current,
            plan: standing.plan,
            subtitle: planSubtitle(standing.plan, standing.people),
          }),
        ),
      { concurrency: 8 },
    )
  })

  const topOf = Effect.fnUntraced(function* (
    workspace: Workspace,
    url: URL,
    who: {
      readonly viewer: Viewer | null
      readonly session: unknown
      readonly band?: string | undefined
    },
  ) {
    const [viewer, icon, counts, sb, form, wsList] = yield* Effect.all(
      [
        withAvatar(workspace, who.viewer),
        workspaces.getByName(workspace.id).iconOf(),
        workspaces.getByName(workspace.id).navCounts(who.viewer, url.origin),
        workspaces.getByName(workspace.id).sidebar(who.viewer?.email ?? null),
        who.viewer === null ? Effect.succeed(null) : session.formToken(who.viewer.email, url.host),
        workspacesForMenu(workspace, url, who.viewer),
      ],
      { concurrency: 6 },
    )

    const top: SettingsTop = {
      switcher: workspacePicker(workspace, url),
      workspaces: wsList,
      viewer,
      icon,
      signOut: who.session !== null && who.session !== undefined,
      counts,
      billing: billingConfig.enabled,
      sidebar: sidebarDataOf(
        sb,
        viewer === null ? 0 : STARTERS.length,
        form,
        counts.needs,
        counts.requests,
      ),
    }

    return who.band === undefined ? top : { ...top, band: who.band }
  })

  const workspacePicker = (workspace: Workspace, url: URL) =>
    signIn === "email"
      ? `${url.protocol}//${baseOf(url.hostname)}${url.port === "" ? "" : `:${url.port}`}/start?switch=1&current=${workspace.id}`
      : "/"

  const rememberVisit = Effect.fnUntraced(function* (
    workspace: Workspace,
    sessionId: string | null,
  ) {
    if (signIn !== "email" || sessionId === null) return

    const parent = yield* workspaces.getByName(workspace.id).loginParent(sessionId)

    if (parent !== null) yield* apex.browserVisitParent(parent, workspace.id)
  })

  return {
    apps,
    workspaces,
    apex,
    mcps,
    host,
    baseHost,
    defaultWorkspace,
    commit,
    billingConfig,
    aiConfig,
    appPages,
    signingInAt,
    connectApps,
    adminToken,
    signIn,
    secretsKey,
    providerButtons,
    providerName,
    publicHost,
    underPublic,
    uploads,
    throughFrontDoor,
    session,
    domainOf,
    baseOf,
    ownName,
    hereOf,
    names,
    embeddingOf,
    publicAppOf,
    workspaceAt,
    isApex,
    workspaceExists,
    frontDoor,
    viewerOf,
    pageWhoOf,
    admit,
    refusedOverLimit,
    workspacesForMenu,
    topOf,
    workspacePicker,
    rememberVisit,
  }
})

export type GatewayContext = Effect.Success<ReturnType<typeof openGatewayContext>>
