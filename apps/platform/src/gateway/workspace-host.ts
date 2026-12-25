import { isLoopbackAddress } from "@openbelt/runtime/admission"
import { isAdminBearer } from "../auth/session.ts"
import { bearer } from "../lib/http.ts"
import { matchPluginRoute, platformPlugins } from "../plugins/kernel/index.ts"
import { dispatchPluginRoute } from "./helpers.ts"
import { isSlug, type Workspace } from "@openbelt/model"
import type { openGatewayAppHost } from "./app-host.ts"
import { CLAIM_PATH, type openGatewayAuth } from "./auth.ts"
import {
  catalogIconResponse,
  DRAFTED,
  FRAMED,
  type GatewayContext,
  OLD_ADDRESS,
  signedOut,
  starterPicture,
} from "./context.ts"
import { openGatewayDeployBlobs } from "./deploy-blobs.ts"
import type { openGatewayHome } from "./home.ts"
import { OAUTH_ROUTE, openGatewayOAuth } from "./oauth.ts"
import { OBSERVE_ROUTE, type openGatewayOps } from "./ops.ts"
import { openGatewayPanel } from "./panel.ts"
import type { openGatewaySettings } from "./settings.ts"
import type { OwnerSchedulesGatewayHandle, RemixGatewayHandle } from "../plugins/contracts/index.ts"
import type { StudioGatewayHandle } from "../plugins/contracts/studio.ts"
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
  readonly studioRoutes: StudioGatewayHandle
  readonly ownerScheduleRoutes: OwnerSchedulesGatewayHandle
  readonly remixRoutes: RemixGatewayHandle
}

export const openGatewayWorkspaceHost = (ctx: GatewayContext, deps: WorkspaceHostDeps) => {
  const { workspaces, studioEnabled, signIn, throughFrontDoor, viewerOf, admit } = ctx

  const {
    auth,
    ops,
    settingsRoutes,
    homeRoutes,
    appHost,
    studioRoutes,
    ownerScheduleRoutes,
    remixRoutes,
  } = deps

  const oauth = openGatewayOAuth(ctx)
  const panelRoutes = openGatewayPanel(ctx)
  const deployBlobs = openGatewayDeployBlobs(ctx)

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

    if (directory !== null && platformPlugins.scim().enabled)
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

    const billingOps = yield* ctx.billing.workspaceOps(workspace, url, trace, (header) =>
      isAdminBearer(header, ctx.adminToken),
    )

    if (billingOps !== undefined) return billingOps

    if (path === "/_ops/claims" && request.method === "POST")
      return yield* ops.admin(workspace, origin, "claims", trace)

    const claimCode = CLAIM_PATH.exec(path)?.[1]

    if (claimCode !== undefined && signIn === "email")
      return yield* auth.claimRoute(workspace, url, claimCode, trace)

    if (path === "/_ops/inventory") return yield* ops.inventory(workspace, trace)

    if (path === "/_ops/shots/backfill" && request.method === "POST")
      return yield* ops.backfillShots(workspace, origin, url, trace)

    const appLimitsMatch = /^\/_ops\/apps\/([^/]+)\/limits$/.exec(path)

    if (appLimitsMatch !== null && isSlug(appLimitsMatch[1] ?? ""))
      return yield* ops.appLimits(workspace, appLimitsMatch[1] ?? "", trace)

    const feedbackOps = yield* platformPlugins
      .feedback()
      .workspaceOps(path, url, trace, (header) => isAdminBearer(header, ctx.adminToken))

    if (feedbackOps !== undefined) return feedbackOps

    if (OBSERVE_ROUTE.test(path)) return yield* ops.observe(path, url, trace)

    if (managed !== undefined)
      return yield* ops.manage(workspace, origin, managed, trace, url.search)

    if (path.startsWith("/_deploy/")) {
      const deployAnswer = yield* deployBlobs.routeDeployBlobs(workspace, origin, path, trace)

      if (deployAnswer !== undefined) return deployAnswer
    }

    if (path === "/_collections") return yield* homeRoutes.collections(workspace, url, trace)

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

    const ownerScheduleAnswer = yield* ownerScheduleRoutes.route(
      workspace,
      workspaceOrigin,
      url,
      path,
      trace,
    )

    if (ownerScheduleAnswer !== undefined) return ownerScheduleAnswer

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

    if (path === "/remix" && (request.method === "GET" || request.method === "POST")) {
      const remixAnswer = yield* remixRoutes.routeRemix(workspace, workspaceOrigin, url, trace)

      if (remixAnswer !== undefined) return remixAnswer
    }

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

    if (path === "/_feedback" && request.method === "POST" && platformPlugins.feedback().enabled) {
      const who = yield* viewerOf(false, url.host)
      const refusal = yield* admit(workspace, who, true, trace)

      if (refusal !== undefined) return refusal

      const feedbackRes = yield* platformPlugins.feedback().workspacePost(url, trace, {
        workspace,
        viewer: who.checked ? null : who.viewer,
        checkForm: (viewer, form) =>
          Effect.map(
            ctx.session.formToken(viewer.email, url.host),
            (expected) => form === expected,
          ),
      })

      if (feedbackRes !== undefined) return feedbackRes
    }

    if (path === "/_trash/restore" && request.method === "POST")
      return yield* panelRoutes.trashAction(workspace, url, "restore", trace)

    if (path === "/_trash/purge" && request.method === "POST")
      return yield* panelRoutes.trashAction(workspace, url, "purge", trace)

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

      if (panel !== null && !panel.hidden)
        return HttpServerResponse.redirect(`/a/${old[1]}${old[2] ?? ""}${url.search}`, {
          status: 301,
          headers: OLD_ADDRESS,
        })
    }

    const hasWorkspacePluginRoute = platformPlugins
      .routes()
      .some(
        (route) =>
          route.host === "workspace" &&
          matchPluginRoute(route.path, path) !== undefined &&
          (route.method === undefined || route.method === "*" || route.method === request.method),
      )

    if (hasWorkspacePluginRoute) {
      if (
        signIn === "local" &&
        (!isLoopbackAddress(request.remoteAddress.pipe(Option.getOrUndefined)) ||
          request.headers["x-forwarded-for"] !== undefined)
      ) {
        return HttpServerResponse.text(
          `This OpenBelt runs in local mode (OPENBELT_SIGNIN=local) and only accepts direct requests from this machine. Set OPENBELT_SIGNIN=tailscale or OPENBELT_SIGNIN=email to serve through a proxy or over a network (docs/viewers.md).\n`,
          { status: 403 },
        )
      }

      if (signIn === "tailscale" && !(yield* throughFrontDoor())) {
        return HttpServerResponse.text(
          `This OpenBelt says who is viewing at its front door, and this request didn't come through it: open ${origin} through the front door (the address people use), not this machine's port. A proxy elsewhere is the front door when it sends x-openbelt-front-door with OPENBELT_FRONT_DOOR_SECRET (docs/viewers.md).\n`,
          { status: 403 },
        )
      }

      const pluginWho = yield* viewerOf(false, url.host)

      if (pluginWho.viewer === null && !pluginWho.checked) {
        if (signIn === "email") return yield* signedOut(workspaceOrigin, url, undefined, trace)

        return HttpServerResponse.text(
          `This OpenBelt says who is viewing at its front door, and this request didn't come through it: open ${origin} through the front door (the address people use), not this machine's port. A proxy elsewhere is the front door when it sends x-openbelt-front-door with OPENBELT_FRONT_DOOR_SECRET (docs/viewers.md).\n`,
          { status: 403 },
        )
      }

      const wantsHtml =
        (request.method === "GET" || request.method === "HEAD") &&
        (request.headers["accept"] ?? "").includes("text/html")

      const refusal = yield* admit(workspace, pluginWho, !wantsHtml, trace)

      if (refusal !== undefined) return refusal

      const pluginViewer = pluginWho.checked ? null : pluginWho.viewer

      const pluginRouteRes = yield* dispatchPluginRoute(
        "workspace",
        url,
        path,
        trace,
        { id: workspace.id, name: workspace.name },
        pluginViewer === null ? undefined : { email: pluginViewer.email, name: pluginViewer.name },
        pluginWho.session !== null,
      )

      if (pluginRouteRes !== undefined) return pluginRouteRes
    }

    return HttpServerResponse.text("Not found.\n", { status: 404 })
  })

  return { routeWorkspaceHost }
}
