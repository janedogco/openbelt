import { bearer } from "../lib/http.ts"
import { isSlug, type Workspace } from "@openbelt/model"
import type { openGatewayAppHost } from "./app-host.ts"
import { CLAIM_PATH, type openGatewayAuth } from "./auth.ts"
import {
  catalogIconResponse,
  DRAFTED,
  FRAMED,
  type GatewayContext,
  OLD_ADDRESS,
  starterPicture,
} from "./context.ts"
import type { openGatewayHome } from "./home.ts"
import { OAUTH_ROUTE, openGatewayOAuth } from "./oauth.ts"
import { openGatewayOwnerSchedules } from "./owner-schedules.ts"
import { OBSERVE_ROUTE, type openGatewayOps } from "./ops.ts"
import { openGatewayPanel } from "./panel.ts"
import type { openGatewaySettings } from "./settings.ts"
import { openGatewayStudio } from "./studio.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"

type WorkspaceHostDeps = {
  readonly auth: ReturnType<typeof openGatewayAuth>
  readonly ops: ReturnType<typeof openGatewayOps>
  readonly settingsRoutes: ReturnType<typeof openGatewaySettings>
  readonly homeRoutes: ReturnType<typeof openGatewayHome>
  readonly appHost: ReturnType<typeof openGatewayAppHost>
}

export const openGatewayWorkspaceHost = (ctx: GatewayContext, deps: WorkspaceHostDeps) => {
  const { workspaces, studioEnabled, signIn, viewerOf } = ctx
  const { auth, ops, settingsRoutes, homeRoutes, appHost } = deps
  const oauth = openGatewayOAuth(ctx)
  const ownerScheduleRoutes = openGatewayOwnerSchedules(ctx)
  const panelRoutes = openGatewayPanel(ctx)
  const studioRoutes = openGatewayStudio(ctx)

  const routeWorkspaceHost = Effect.fnUntraced(function* (
    workspace: Workspace,
    origin: string,
    workspaceOrigin: string,
    domainless: boolean,
    url: URL,
    path: string,
    managed: string | undefined,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (path === "/mcp" || path === "/mcp/directory")
      return yield* ops.mcp(
        workspace,
        workspaceOrigin,
        url,
        trace,
        bearer(request.headers["authorization"]),
      )

    const directory = /^\/scim\/v2(\/.*)?$/.exec(path)

    if (directory !== null)
      return yield* ops.scimRoute(
        workspace,
        origin,
        (directory[1] ?? "").replace(/\/$/, ""),
        url.search,
        trace,
      )

    if (OAUTH_ROUTE.test(path)) return yield* oauth.oauthRoute(workspace, url, path.slice(1), trace)

    if (path === "/_ops/tokens" && request.method === "POST")
      return yield* ops.admin(workspace, origin, "tokens", trace)

    if (path === "/_ops/workspace-admins" && request.method === "POST")
      return yield* ops.admin(workspace, origin, "workspace-admins", trace)

    if (path === "/_ops/signin-links" && request.method === "POST")
      return yield* ops.admin(workspace, origin, "signin-links", trace)

    if (path === "/_ops/billing-plan" && request.method === "POST")
      return yield* ops.admin(workspace, origin, "billing-plan", trace)

    if (path === "/_ops/claims" && request.method === "POST")
      return yield* ops.admin(workspace, origin, "claims", trace)

    const claimCode = CLAIM_PATH.exec(path)?.[1]

    if (claimCode !== undefined && signIn === "email")
      return yield* auth.claimRoute(workspace, url, claimCode, trace)

    if (path === "/_ops/inventory") return yield* ops.inventory(workspace, trace)

    if (path === "/_ops/feedback" && request.method === "GET")
      return yield* ops.feedback(url, trace)

    const feedbackImg = /^\/_ops\/feedback\/(\d+)\/image$/.exec(path)

    if (feedbackImg !== null && request.method === "GET")
      return yield* ops.feedbackImage(Number(feedbackImg[1]), trace)

    if (OBSERVE_ROUTE.test(path)) return yield* ops.observe(path, url, trace)

    if (managed !== undefined)
      return yield* ops.manage(workspace, origin, managed, trace, url.search)

    if (path === "/") return yield* homeRoutes.home(workspace, origin, workspaceOrigin, url, trace)

    if (studioEnabled(workspace.name)) {
      const studioAnswer = yield* studioRoutes.routeStudio(
        workspace,
        workspaceOrigin,
        url,
        path,
        trace,
      )

      if (studioAnswer !== undefined) return studioAnswer
    }

    const settingsAnswer = yield* settingsRoutes.routeSettings(
      workspace,
      workspaceOrigin,
      url,
      path,
      trace,
    )

    if (settingsAnswer !== undefined) return settingsAnswer

    if (path === "/a" || path === "/a/") return HttpServerResponse.redirect("/", { status: 301 })

    const machine = /^\/a\/([^/]+)(\/_(?!panel$|delete$|pin$|classify$).*)$/.exec(path)

    if (machine !== null)
      return yield* appHost.appMachinePath(
        workspace,
        workspaceOrigin,
        domainless,
        machine[1] ?? "",
        machine[2] ?? "",
        url.search,
        trace,
      )

    const starterPictured = /^\/_starters\/([a-z0-9-]+)\/picture$/.exec(path)

    if (starterPictured !== null) return starterPicture(starterPictured[1] ?? "", url)

    const catalogIconAsked = /^\/_catalog\/([a-z][a-z0-9-]{0,29})\/icon$/.exec(path)

    if (catalogIconAsked !== null && request.method === "GET")
      return catalogIconResponse(catalogIconAsked[1] ?? "", url)

    const starterAsked = /^\/_starters\/([a-z0-9-]+)$/.exec(path)

    if (starterAsked !== null)
      return yield* homeRoutes.starterPost(
        workspace,
        workspaceOrigin,
        url,
        path,
        starterAsked[1] ?? "",
        trace,
      )

    const ownerSchedAt = /^\/owner-schedules\/([^/]+)\/([^/]+)$/.exec(path)

    if (
      ownerSchedAt !== null &&
      isSlug(ownerSchedAt[1] ?? "") &&
      (request.method === "GET" || request.method === "POST")
    ) {
      const fn = Option.liftThrowable(decodeURIComponent)(ownerSchedAt[2] ?? "")

      if (Option.isNone(fn)) return HttpServerResponse.text("Bad request.\n", { status: 400 })

      return yield* ownerScheduleRoutes.route(
        workspace,
        workspaceOrigin,
        url,
        {
          app: ownerSchedAt[1] ?? "",
          fn: fn.value,
        },
        trace,
      )
    }

    const secretAt = /^\/secrets\/([^/]+)\/([^/]+)$/.exec(path)

    if (
      secretAt !== null &&
      isSlug(secretAt[1] ?? "") &&
      (request.method === "GET" || request.method === "POST")
    )
      return yield* panelRoutes.secretRoute(
        workspace,
        workspaceOrigin,
        url,
        { app: secretAt[1] ?? "", name: secretAt[2] ?? "" },
        trace,
      )

    if (path === "/remix" && (request.method === "GET" || request.method === "POST"))
      return yield* homeRoutes.remixRoute(workspace, workspaceOrigin, url, trace)

    const stored = /^\/_apps\/([^/]+)$/.exec(path)

    if (stored !== null && request.method === "GET")
      return yield* panelRoutes.storeShown(
        workspace,
        workspaceOrigin,
        url,
        decodeURIComponent(stored[1] ?? ""),
        trace,
      )

    if (path === "/_sidebar" && request.method === "GET")
      return yield* homeRoutes.sidebarJson(workspace, url, trace)

    if (path === "/_feedback" && request.method === "POST")
      return yield* homeRoutes.feedbackPost(workspace, url, trace)

    const drafted = DRAFTED.exec(path)

    const framed =
      drafted ??
      FRAMED.exec(path) ??
      /^\/a\/([^/]+)(\/_panel|\/_delete|\/_pin|\/_classify)$/.exec(path)

    if (framed !== null && isSlug(framed[1] ?? "")) {
      const framedAnswer = yield* panelRoutes.framedRoute(
        workspace,
        workspaceOrigin,
        domainless,
        url,
        path,
        framed,
        drafted !== null,
        trace,
      )

      if (framedAnswer !== undefined) return framedAnswer
    }

    const old = /^\/([a-z0-9][a-z0-9-]*)(\/(?!_).*)?$/.exec(path)

    if (
      old !== null &&
      (request.method === "GET" || request.method === "HEAD") &&
      isSlug(old[1] ?? "")
    ) {
      const who = yield* viewerOf(false, url.host)

      const panel = yield* workspaces
        .getByName(workspace.id)
        .panelOf(old[1] ?? "", who.checked ? null : who.viewer)

      if (panel !== null && panel.access !== "none")
        return HttpServerResponse.redirect(`/a/${old[1]}${old[2] ?? ""}${url.search}`, {
          status: 301,
          headers: OLD_ADDRESS,
        })
    }

    return HttpServerResponse.text("Not found.\n", { status: 404 })
  })

  return { routeWorkspaceHost }
}
