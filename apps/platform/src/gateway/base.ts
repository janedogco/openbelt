// The base host (no workspace in its name) under OPENBELT_SIGNIN=email: where someone without a workspace starts. A person sees the
// marketing pages (www/) and Start building; an agent reads /auth.md and adds one MCP address for every workspace. Either signs in
// here with an email code (the base host's own sessions, apex.ts) and is asked which workspace: one they're in or invited to, or a
// new one they make (its first admin, invite-only). An agent's codes and tokens then carry their workspace (<workspace>~<token>), so this
// host's /mcp and /_oauth/token pass each to that workspace's own (oauth.ts, mcp.ts), which decide as they would on the workspace's host.
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import type { Viewer } from "@openbelt/model"
import { htmlOf, markdown, WORKSPACE_PAGE } from "../lib/http.ts"
import { signInPage } from "../web/pages/index.ts"
import { isRegisteredProviderSlug, loadProviders } from "../auth/oidc.ts"
import { authMd, plainNotFound, startMd } from "../web/public/agent-text.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import { type BaseDeps, openBaseShared } from "./base-shared.ts"
import { ALLOWED_PARAM, authorizeRequestOf, openBaseOAuth } from "./base-oauth.ts"
import { openBaseStart } from "./base-start.ts"
import { dispatchPluginRoute, signInFooterNotes } from "./helpers.ts"

export { ALLOWED_PARAM, authorizeRequestOf }

/** The base host's sign-in pages: email and code, registered OIDC providers, and signing out (no admin links). */
const CORE_SIGN_IN = /^\/(signin(\/code)?|signout)$/

const OIDC_SIGN_IN = /^\/_signin\/([a-z0-9-]+)(?:\/(?:callback|other))?$/

const isSignInPath = (path: string): boolean => {
  if (CORE_SIGN_IN.test(path)) return true

  const slug = OIDC_SIGN_IN.exec(path)?.[1]

  return slug !== undefined && isRegisteredProviderSlug(slug)
}

const OAUTH =
  /^\/(_oauth\/(authorize|token|register|revoke|device|device_authorization)|\.well-known\/oauth-(protected-resource(\/mcp(\/directory)?)?|authorization-server))$/

export const openBase = Effect.fn("Base.open")(function* (deps: BaseDeps) {
  const shared = yield* openBaseShared(deps)
  const { oauth, mcp } = openBaseOAuth(shared)
  const { start, startNew, remix, carry } = openBaseStart(shared)
  const trials = yield* platformPlugins.trials().open()
  const www = yield* platformPlugins.www().open()

  /** Everything the base host answers (the gateway sends the operator's routes, the CLI and the SDK elsewhere). */
  const route = Effect.fn("base.route")(function* (url: URL, trace: string) {
    const request = yield* HttpServerRequest
    const path = url.pathname
    const origin = url.origin
    const reading = request.method === "GET" || request.method === "HEAD"

    if (path === "/_event" && request.method === "POST") {
      const marketingEvent = platformPlugins.funnel().marketingEventRoute

      if (marketingEvent !== undefined)
        return yield* marketingEvent(url, trace, () =>
          deps.viewerOf(false, url.host).pipe(Effect.map((who) => who.viewer?.email)),
        )
    }

    if (path === "/mcp" || path === "/mcp/directory") return yield* mcp(url, trace)

    const profileRouteRes = yield* dispatchPluginRoute(
      "base",
      url,
      path,
      trace,
      undefined,
      undefined,
      false,
      "profile",
    )

    if (profileRouteRes !== undefined) return profileRouteRes

    if (OAUTH.test(path)) return yield* oauth(url, path, trace)

    if (isSignInPath(path)) return yield* deps.signIn(url, trace)

    if (path === "/signedout" && reading)
      return htmlOf(
        signInPage(
          { step: "signed_out", workspace: "OpenBelt", door: null },
          signInFooterNotes("OpenBelt"),
        ),
        {
          headers: WORKSPACE_PAGE,
        },
      )

    if (path === "/start") return yield* start(url, trace)

    if (path === "/start/new") return yield* startNew(url, trace)

    if (reading) {
      const checkout = yield* deps.billing.baseStartCheckout(url, trace, {
        viewerOf: () => deps.viewerOf(false, url.host),
        workspaceNamed: deps.workspaceNamed,
        workspaceExists: deps.workspaceExists,
        standing: (id, email) => shared.workspaces.getByName(id).standing(email),
        browserVisit: (session, workspaceId) => shared.apex.browserVisit(session, workspaceId),
        workspaceOrigin: deps.workspaceOrigin,
      })

      if (checkout !== undefined) return checkout
    }

    if (path === "/remix" && request.method === "GET") return yield* remix(url)

    if (path === "/start/carry" && request.method === "GET") return yield* carry(url, trace)

    const trialRes = yield* trials.route(url, path, trace, {
      viewerOf: () => deps.viewerOf(false, url.host),
      workspaceNamed: deps.workspaceNamed,
      workspaceExists: deps.workspaceExists,
      workspaceOrigin: deps.workspaceOrigin,
      billingEnabled: deps.billing.enabled,
      formToken: deps.session.formToken,
      verifyForm: (u, viewer) => shared.formOf(u, viewer),
      freeWorkspaceOf: (email, exclude) => shared.apex.freeWorkspaceOf(email, exclude),
      claimTrial: (workspaceId, viewer) => shared.apex.claimTrial(workspaceId, viewer),
      listed: (workspaceId, emails) => shared.apex.listed(workspaceId, emails),
      trialStart: (workspaceId, workspaceName) =>
        shared.workspaces.getByName(workspaceId).trialStart(workspaceName),
      trialClaim: (workspaceId, code, viewer) =>
        shared.workspaces.getByName(workspaceId).trialClaim(code, viewer),
    })

    if (trialRes !== undefined) return trialRes

    if (!reading) {
      const baseWho = yield* deps.viewerOf(false, url.host)
      const baseViewer = baseWho.viewer

      const pluginRouteRes = yield* dispatchPluginRoute(
        "base",
        url,
        path,
        trace,
        undefined,
        baseViewer === null ? undefined : { email: baseViewer.email, name: baseViewer.name },
        baseWho.session !== null,
        "local",
      )

      if (pluginRouteRes !== undefined) return pluginRouteRes

      return HttpServerResponse.text("Not found.\n", { status: 404 })
    }

    if (path === "/auth.md")
      return markdown(
        authMd(
          origin,
          trials.enabled,
          platformPlugins.oauthDevices().enabled,
          platformPlugins.downloads().enabled,
        ),
        {
          "x-robots-tag": "noindex",
        },
      )

    if (path === "/start.md") {
      const providerNames = (yield* loadProviders()).map((p) => p.name)

      return markdown(startMd(origin, providerNames, platformPlugins.downloads().enabled), {
        "x-robots-tag": "noindex",
      })
    }

    let cachedWho: { readonly viewer: Viewer | null; readonly session: string | null } | undefined

    const baseWho = Effect.fnUntraced(function* () {
      cachedWho ??= yield* deps.viewerOf(false, url.host)

      return cachedWho
    })

    const directStart = Effect.fnUntraced(function* () {
      const { viewer, session } = yield* baseWho()

      if (viewer === null) return undefined

      const direct = yield* shared.preferredWorkspace(viewer, session, request.cookies)

      if (direct === undefined) return undefined

      return {
        origin: deps.workspaceOrigin(url, direct),
        href: `${deps.workspaceOrigin(url, direct)}/?open=${encodeURIComponent(yield* deps.session.formToken(viewer.email, url.host))}`,
      }
    })

    const wwwRes = yield* www.baseFallback(
      url,
      path,
      origin,
      trials.enabled,
      trace,
      () => baseWho().pipe(Effect.map((who) => who.viewer?.email)),
      directStart,
    )

    if (wwwRes !== undefined) return wwwRes

    if (path === "/") {
      const resolved = yield* directStart()

      return HttpServerResponse.redirect(resolved?.href ?? "/start", { status: 302 })
    }

    const pluginRouteRes = yield* dispatchPluginRoute(
      "base",
      url,
      path,
      trace,
      undefined,
      undefined,
      false,
      "local",
    )

    if (pluginRouteRes !== undefined) return pluginRouteRes

    const wwwNotFoundRes = yield* www.baseNotFound(path)

    if (wwwNotFoundRes !== undefined) return wwwNotFoundRes

    return (request.headers["accept"] ?? "").includes("text/html")
      ? htmlOf(plainNotFound(path, 404), { status: 404, headers: WORKSPACE_PAGE })
      : HttpServerResponse.text("Not found.\n", {
          status: 404,
          headers: { "x-robots-tag": "noindex, nofollow" },
        })
  })

  return { route }
})
