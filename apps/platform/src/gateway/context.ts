import { AI_CONFIG } from "../lib/ai-shared.ts"
import { type Place, placeOf } from "@openbelt/model/hosts"
import { htmlOf, parseHeadlessOrigins, pathOf } from "../lib/http.ts"
import { type WorkspaceChoice, type WorkspaceNavPage } from "../web/home/index.ts"
import {
  emailOf,
  HOLDS_ALL,
  isSlug,
  operationRequest,
  type OperationName,
  type OperationParams,
  type Plan,
  planSubtitle,
  type Viewer,
  type Workspace,
  WorkspaceId,
  WorkspaceName,
} from "@openbelt/model"
import { platformPlugins } from "../plugins/kernel/index.ts"
import { startCatalogFeed } from "../connections/catalog-feed.ts"
import { PLATFORM_APPS, platformApps } from "../connections/platform-apps.ts"
import { PUBLIC_HOST } from "../lib/public.ts"
import { logOver, type OverLimit } from "../lib/rate.ts"
import { sessionChecked } from "@openbelt/runtime/admission"
import * as Runtime from "@openbelt/runtime"
import {
  ADMIN_TOKEN,
  cameThroughFrontDoor,
  COOKIE,
  FRONT_DOOR_SECRET,
  SESSION_SECRET,
  sessions,
  SIGNIN,
} from "../auth/session.ts"
import { outcomePage, type SettingsTop, viewAsBand } from "../web/pages/index.ts"
import { startersList } from "../objects/workspace/starters.ts"
import { STUDIO_CONFIG } from "../lib/studio.ts"
import { rawHtml } from "../web/ui/html.ts"
import { UPLOADS } from "../lib/files.ts"
import { REACH } from "../lib/upstream-egress.ts"
import { MISS_FRESH_MS, openWorkspaceNames } from "../objects/apex/workspace-names.ts"
import ApexDO, { APEX } from "../objects/apex/index.ts"
import AppDO from "../objects/app/index.ts"
import McpDO from "../objects/mcp/index.ts"
import WorkspaceDO from "../objects/workspace/index.ts"
import {
  decodeWorkspaceName,
  pluginSettingsNavPages,
  refused,
  sidebarDataOf,
  VIEW_AS_COOKIE,
} from "./helpers.ts"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"

export {
  adminsOnly,
  askOf,
  backTo,
  cardOf,
  catalogIconResponse,
  CLEARED_VIEW_AS_COOKIE,
  FLASH_COOKIE,
  flashCookie,
  FRAME_SENT,
  DRAFTED,
  FRAMED,
  HOOK_ROUTE,
  iconResponse,
  isAddress,
  LINK_PREVIEWER,
  movedTo,
  NO_FRONT_DOOR_NEEDED,
  noSuchWorkspace,
  noToken,
  OAUTH_PAGE,
  OLD_ADDRESS,
  OPERATOR_ROUTE,
  outsideFrame,
  PICK_ALL,
  PLATFORM_CALLBACK,
  readFlash,
  refererEnv,
  SDK_ROUTE,
  SHARED_ROUTE,
  sidebarItemOf,
  signedOut,
  signInFirst,
  starterPicture,
  starterPictureVersion,
  TOKEN_ONLY_ROUTE,
  viewAsCookie,
} from "./helpers.ts"

export { decodeWorkspaceName, refused, sidebarDataOf }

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

const decodeFirst = Schema.decodeUnknownSync(
  Schema.Struct({ workspace: WorkspaceId, name: WorkspaceName }),
)

/** A name on this machine: localhost, or one under it (a workspace's, an app's). */
const local = (hostname: string) => hostname === "localhost" || hostname.endsWith(".localhost")

const hasControlChars = (text: string) => {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)

    if (code < 0x20 || code === 0x7f) return true
  }

  return false
}

const stripControlChars = (text: string) => {
  let out = ""

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)

    if (code >= 0x20 && code !== 0x7f) out += text[i]
  }

  return out
}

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
  const billing = yield* platformPlugins.billing().open()

  const bootExtraPages: ReadonlyArray<WorkspaceNavPage> = (yield* Effect.forEach(
    platformPlugins.settingsSlots(),
    (slot) => Effect.map(slot.navVisible(), (visible) => (visible ? slot.nav : null)),
  )).filter((page): page is NonNullable<typeof page> => page !== null)

  const extraPages = (): ReadonlyArray<WorkspaceNavPage> => [
    ...bootExtraPages,
    ...pluginSettingsNavPages(),
  ]

  const aiConfig = yield* AI_CONFIG.pipe(Effect.orDie)
  const reach = yield* REACH.pipe(Effect.orDie)
  const studioConfig = yield* STUDIO_CONFIG.pipe(Effect.orDie)
  const studioAny = platformPlugins.studio().anyEnabled(studioConfig)

  const studioEnabled = (workspaceName: string) =>
    platformPlugins.studio().enabledFor(studioConfig, workspaceName)

  const headlessOrigins = yield* Config.String("OPENBELT_HEADLESS_ORIGINS").pipe(
    Config.withDefault(""),
    Config.map(parseHeadlessOrigins),
  )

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

  const feed = yield* startCatalogFeed()

  if (feed.configured) {
    yield* feed.status === "failed"
      ? Effect.logWarning(
          `catalog feed failed at startup (${feed.error ?? "unknown"}); serving ${feed.providers} providers (${feed.overlay} cached)`,
        )
      : Effect.logInfo(
          `catalog feed ${feed.status}: ${feed.providers} providers (${feed.overlay} from feed)`,
        )
  }

  // OpenBelt's own apps at providers that take no self-registration: their sign-ins come back to the base host (platform-apps.ts).
  const connectApps = platformApps(yield* PLATFORM_APPS.pipe(Effect.orDie))

  const adminToken = yield* ADMIN_TOKEN
  const signIn = yield* SIGNIN

  const secretsKey = Redacted.value(
    yield* Config.Redacted("OPENBELT_SECRETS_KEY").pipe(Effect.orDie),
  )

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
          `OPENBELT_PUBLIC_HOST (${publicHost}) needs OPENBELT_SIGNIN=email, and this is ${signIn}: with tailscale the front door decides who reaches every name, so nothing would be public, and with local it only serves this machine. Set OPENBELT_SIGNIN=email, or leave OPENBELT_PUBLIC_HOST unset`,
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

  const FRONT_DOOR_TIMEOUT = "5 seconds"

  const frontDoorViewers = new WeakMap<object, Viewer | null>()

  const frontDoor = Effect.fnUntraced(function* () {
    const request = yield* HttpServerRequest
    const cached = frontDoorViewers.get(request)

    if (cached !== undefined) return cached

    // Check browsers carry their own signed check/test/shot cookies and never inherit front-door identity.
    if ((request.headers["user-agent"] ?? "").includes("OpenBeltCheck/")) {
      frontDoorViewers.set(request, null)

      return null
    }

    const plugins = platformPlugins.frontDoors()

    if (plugins.length === 0) {
      frontDoorViewers.set(request, null)

      return null
    }

    const proved = yield* throughFrontDoor()
    const remote = request.remoteAddress.pipe(Option.getOrUndefined)
    const safeHeaders = Headers.remove(request.headers, "x-openbelt-front-door")
    const hostHeader = request.headers["host"] ?? ""

    const pathname = URL.canParse(request.url, "http://openbelt.internal")
      ? new URL(request.url, "http://openbelt.internal").pathname
      : request.url

    const req = {
      signIn,
      headers: safeHeaders,
      remoteAddress: remote,
      frontDoorProved: proved,
      host: hostHeader,
      path: pathname,
    } as const

    let resolved: Viewer | null = null

    for (const plugin of plugins) {
      const outcome = yield* Effect.suspend(() => plugin.authenticate(req)).pipe(
        Runtime.holdingTimeout(FRONT_DOOR_TIMEOUT),
        Effect.map((opt) =>
          Option.isSome(opt)
            ? { kind: "ok" as const, value: opt.value }
            : { kind: "timeout" as const },
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning(`front-door plugin ${plugin.id} failed: ${Cause.pretty(cause)}`).pipe(
            Effect.as({ kind: "error" as const }),
          ),
        ),
      )

      if (outcome.kind === "timeout") {
        yield* Effect.logWarning(
          `front-door plugin ${plugin.id} timed out after ${FRONT_DOOR_TIMEOUT}`,
        )
        resolved = null
        break
      }

      if (outcome.kind === "error") {
        resolved = null
        break
      }

      if (outcome.value === undefined) continue

      if (outcome.value === null) {
        resolved = null
        break
      }

      const raw = outcome.value

      if (!Predicate.isObject(raw) || !Predicate.isString(raw.email)) {
        yield* Effect.logWarning(`front-door plugin ${plugin.id} returned invalid identity`)
        resolved = null
        break
      }

      const email = emailOf(raw.email)

      if (email === undefined || hasControlChars(email)) {
        yield* Effect.logWarning(`front-door plugin ${plugin.id} returned invalid email`)
        resolved = null
        break
      }

      const cleanName = Predicate.isString(raw.name)
        ? stripControlChars(raw.name).trim().slice(0, 100)
        : ""

      resolved = { email, name: cleanName === "" ? (email.split("@")[0] ?? email) : cleanName }
      break
    }

    frontDoorViewers.set(request, resolved)

    return resolved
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
        env: opened.env,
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
      readonly plan: Plan | null
      readonly people: number | null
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
        plan: row.plan,
        people: row.people,
      })
    }

    if (!entries.some((w) => w.current))
      entries.unshift({
        id: workspace.id,
        name: workspace.name,
        href: "/",
        current: true,
        plan: null,
        people: null,
      })

    if (!billing.enabled)
      return entries.map(({ name, href, current }): WorkspaceChoice => ({ name, href, current }))

    return yield* Effect.forEach(
      entries,
      (entry) =>
        entry.plan !== null && entry.people !== null
          ? Effect.succeed<WorkspaceChoice>({
              name: entry.name,
              href: entry.href,
              current: entry.current,
              plan: entry.plan,
              subtitle: planSubtitle(entry.plan, entry.people),
            })
          : Effect.gen(function* () {
              const standing = yield* workspaces.getByName(entry.id).standing(viewer.email)

              yield* apex.setWorkspaceSummary(entry.id, standing.plan, standing.people)

              return {
                name: entry.name,
                href: entry.href,
                current: entry.current,
                plan: standing.plan,
                subtitle: planSubtitle(standing.plan, standing.people),
              } satisfies WorkspaceChoice
            }),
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

    const studioDockParts =
      studioEnabled(workspace.name) && viewer !== null
        ? platformPlugins
            .internalUiSlots("shell-dock")
            .map((slot) => slot.render(form))
            .filter((part): part is string => part !== undefined)
        : []

    const studioDockHtml = studioDockParts.length === 0 ? undefined : studioDockParts.join("")

    const top: SettingsTop = {
      switcher: workspacePicker(workspace, url),
      workspaces: wsList,
      viewer,
      icon,
      signOut: who.session !== null && who.session !== undefined,
      counts,
      extraPages: extraPages(),
      sidebar: sidebarDataOf(
        sb,
        viewer === null ? 0 : startersList().length,
        form,
        counts.needs,
        counts.requests,
      ),
      studioDock: studioDockHtml === undefined ? undefined : rawHtml(studioDockHtml),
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

  const runOperation = <K extends OperationName>(
    workspace: Workspace,
    viewer: Viewer,
    name: K,
    params: OperationParams<K>,
    trace: string,
    origin: string,
  ) =>
    operationRequest(name, params).pipe(
      Effect.flatMap((req) =>
        workspaces
          .getByName(workspace.id)
          .management(
            workspace.name,
            viewer.email,
            req.route,
            req.method,
            req.text,
            trace,
            origin,
            HOLDS_ALL,
          ),
      ),
    )

  return {
    apps,
    workspaces,
    apex,
    mcps,
    runOperation,
    host,
    baseHost,
    defaultWorkspace,
    commit,
    billing,
    extraPages,
    aiConfig,
    reach,
    studioAny,
    studioEnabled,
    headlessOrigins,
    appPages,
    signingInAt,
    connectApps,
    adminToken,
    signIn,
    secretsKey,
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
