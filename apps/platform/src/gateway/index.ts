import { faviconResponse } from "../web/ui/favicon.ts"
import { fontsResponse } from "../web/ui/fonts.ts"
import { drainBody } from "../objects/app/index.ts"
import { openBase } from "./base.ts"
import { CLI_ROUTE, DESKTOP_DOWNLOAD_ROUTE, SERVER_INSTALL_ROUTE } from "../lib/downloads.ts"
import { APP_SEPARATOR, appOrigin, isPagePath, workspaceOfApp } from "@openbelt/model/hosts"
import {
  allowedHeadlessOrigin,
  bearer,
  clientAddress,
  htmlOf,
  isBearerCorsPath,
  json,
  markdown,
  wantsMarkdown,
  withBearerCors,
} from "../lib/http.ts"
import { isSlug, newTrace, OUTSIDE_CHECK_HEADER } from "@openbelt/model"
import { workspaceOfState } from "../connections/platform-apps.ts"
import { pwaResponse } from "../web/ui/pwa.ts"
import { isLoopback, overLimit } from "../lib/rate.ts"
import { isLoopbackAddress } from "@openbelt/runtime/admission"
import * as Runtime from "@openbelt/runtime"
import { SDK_JS, SDK_VERSION } from "../web/frame/sdk.ts"
import { COOKIE } from "../auth/session.ts"
import { THEME_DATA } from "../web/ui/theme.ts"
import { workspaceAuthMd } from "../web/public/agent-text.ts"
import { openGatewayAppHost } from "./app-host.ts"
import { CLAIM_PATH, openGatewayAuth, SIGN_IN_ROUTE } from "./auth.ts"
import {
  decodeWorkspaceName,
  FRAME_SENT,
  FRAMED,
  HOOK_ROUTE,
  isAddress,
  LINK_PREVIEWER,
  movedTo,
  NO_FRONT_DOOR_NEEDED,
  noSuchWorkspace,
  OAUTH_PAGE,
  OLD_ADDRESS,
  openGatewayContext,
  OPERATOR_ROUTE,
  outsideFrame,
  PLATFORM_CALLBACK,
  refused,
  SDK_ROUTE,
  signedOut,
  TOKEN_ONLY_ROUTE,
} from "./context.ts"
import { openGatewayHome } from "./home.ts"
import { openGatewayOps } from "./ops.ts"
import { openGatewayPlugins, wirePluginStorageBridge } from "./plugins.ts"
import { openGatewaySettings } from "./settings.ts"
import { openGatewayWorkspaceHost } from "./workspace-host.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import * as HttpBody from "effect/http/HttpBody"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"

const FUSED_APP_ROUTE =
  /^\/(?:_preview\/[^/]+\/)?_(?:db|fn|http|aggregates|changes|files|ws|log)(?:\/|$)/

export default class Gateway extends Runtime.Worker(
  "Gateway",
  Effect.gen(function* () {
    const ctx = yield* openGatewayContext()

    wirePluginStorageBridge(ctx)

    const {
      workspaces,
      apex,
      host,
      baseHost,
      commit,
      billing,
      studioAny,
      studioEnabled,
      headlessOrigins,
      appPages,
      connectApps,
      signIn,
      publicHost,
      underPublic,
      throughFrontDoor,
      session,
      domainOf,
      baseOf,
      ownName,
      hereOf,
      names,
      embeddingOf,
      workspaceAt,
      isApex,
      workspaceExists,
      viewerOf,
      admit,
      refusedOverLimit,
      workspacePicker,
      rememberVisit,
    } = ctx

    const {
      aiGateway,
      connectionsRoutes,
      desktopRoutes,
      headlessRoutes,
      ownerScheduleRoutes,
      remixRoutes,
      studioRoutes,
    } = yield* openGatewayPlugins(ctx)

    const auth = openGatewayAuth(ctx)
    const ops = openGatewayOps(ctx)
    const settingsRoutes = openGatewaySettings(ctx, aiGateway)
    const homeRoutes = openGatewayHome(ctx)
    const appHost = openGatewayAppHost(ctx, { aiGateway, connectionsRoutes })

    const workspaceRoutes = openGatewayWorkspaceHost(ctx, {
      auth,
      ops,
      settingsRoutes,
      homeRoutes,
      appHost,
      studioRoutes,
      ownerScheduleRoutes,
      remixRoutes,
    })

    const base = yield* openBase({
      session,
      viewerOf,
      signIn: (url, trace) => auth.signInRoute({ kind: "apex" }, url.origin, url, trace),
      mcp: ops.mcp,
      workspaceExists,
      workspaceNamed: names.named,
      workspaceOrigin: (url, workspace) =>
        `${url.protocol}//${workspace.name}.${domainOf(url.hostname)}${url.port === "" ? "" : `:${url.port}`}`,
      billing,
      headlessOrigins,
    })

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest
        const trace = newTrace()
        // originalUrl keeps the scheme (https when deployed); request.url is only the path.
        const url = new URL(request.originalUrl, `http://${request.headers["host"] ?? host}`)

        // A front door that ends HTTPS (tailscale serve, bun run dev's, compose's caddy) forwards plain HTTP and says so in this
        // header, which it sets itself. Behind caddy every link OpenBelt gave out was http:// until this was read whatever the
        // sign-in (a VPS trial). Anyone reaching the port directly could set it too, but it only changes the links they're given.
        if (request.headers["x-forwarded-proto"] === "https") url.protocol = "https:"
        const origin = url.origin
        const here = hereOf(url.hostname)
        const own = here?.place.kind === "app" ? here.place.app : undefined

        const response = yield* Effect.gen(function* () {
          // A load balancer checks each process by its address (Caddy's health checks send the upstream's address as the host),
          // so an address is answered before names are judged. A process that is stopping says so first, while it still serves,
          // so the proxy sends to the next one.
          if (url.pathname === "/_health" && Runtime.stopping())
            return json({ ok: false, stopping: true, commit }, 503)

          if (url.pathname === "/_health" && isAddress(url.hostname))
            return json({ ok: true, commit })

          const remote = Option.getOrUndefined(request.remoteAddress)
          const trusted = yield* throughFrontDoor()
          const forwarded = trusted && request.headers["x-forwarded-for"] !== undefined

          if (!OPERATOR_ROUTE.test(url.pathname) && (forwarded || !isLoopback(remote))) {
            const address = clientAddress(trusted ? request.headers : {}, remote)
            const write = !["GET", "HEAD", "OPTIONS"].includes(request.method)
            const over = overLimit(address, write, true)

            if (over !== undefined)
              return yield* refusedOverLimit(address, over, url.pathname, trace)
          }

          // A TLS proxy asking about a name (/_tls/ask) asks by OpenBelt's address (compose's caddy: openbelt:1337), and is told
          // nothing about anyone.
          if (!ownName(url.hostname) && url.pathname !== "/_tls/ask")
            return HttpServerResponse.text(
              `${url.hostname} isn't a name for this OpenBelt (those are under ${host === "localhost" ? "localhost" : `localhost or ${host}`}${baseHost === host ? "" : `, and ${baseHost}`}${publicHost === "" ? "" : `, and public apps under ${publicHost}`}), so it doesn't answer it: open http://acme.localhost${url.port === "" ? "" : `:${url.port}`}\n`,
              { status: 421 },
            )

          if (
            signIn === "local" &&
            !NO_FRONT_DOOR_NEEDED.test(url.pathname) &&
            !SDK_ROUTE.test(url.pathname) &&
            !HOOK_ROUTE.test(url.pathname) &&
            !CLI_ROUTE.test(url.pathname) &&
            url.pathname !== SERVER_INSTALL_ROUTE &&
            url.pathname !== DESKTOP_DOWNLOAD_ROUTE &&
            (!isLoopbackAddress(request.remoteAddress.pipe(Option.getOrUndefined)) ||
              request.headers["x-forwarded-for"] !== undefined)
          ) {
            yield* Effect.logInfo(
              `refused ${request.method} ${url.host}${url.pathname}: OPENBELT_SIGNIN=local only accepts direct loopback requests`,
            ).pipe(Effect.annotateLogs({ trace }))

            return HttpServerResponse.text(
              `This OpenBelt runs in local mode (OPENBELT_SIGNIN=local) and only accepts direct requests from this machine. Set OPENBELT_SIGNIN=tailscale or OPENBELT_SIGNIN=email to serve through a proxy or over a network (docs/viewers.md).\n`,
              { status: 403 },
            )
          }

          // Straight to the port, past the front door: nobody is named, and a person's page or data isn't shown to nobody here,
          // whatever the workspace's joining (an "open" workspace shows signed-out visitors through the front door, which decides who those are).
          if (
            signIn === "tailscale" &&
            !NO_FRONT_DOOR_NEEDED.test(url.pathname) &&
            !SDK_ROUTE.test(url.pathname) &&
            !HOOK_ROUTE.test(url.pathname) &&
            !CLI_ROUTE.test(url.pathname) &&
            url.pathname !== SERVER_INSTALL_ROUTE &&
            url.pathname !== DESKTOP_DOWNLOAD_ROUTE &&
            !(yield* throughFrontDoor())
          ) {
            yield* Effect.logInfo(
              `refused ${request.method} ${url.host}${url.pathname}: it didn't come through the front door`,
            ).pipe(Effect.annotateLogs({ trace }))

            return HttpServerResponse.text(
              `This OpenBelt says who is viewing at its front door, and this request didn't come through it: open ${origin} through the front door (the address people use), not this machine's port. A proxy elsewhere is the front door when it sends x-openbelt-front-door with OPENBELT_FRONT_DOOR_SECRET (docs/viewers.md).\n`,
              { status: 403 },
            )
          }

          const pageMoved = own === undefined ? movedTo(url.pathname) : undefined

          if (pageMoved !== undefined)
            return HttpServerResponse.redirect(`${pageMoved}${url.search}`, {
              status: 308,
              headers: OLD_ADDRESS,
            })

          if (underPublic(url.hostname)) {
            const address = clientAddress(trusted ? request.headers : {}, remote)
            const counted = forwarded || !isLoopback(remote)

            const over = counted
              ? overLimit(address, !["GET", "HEAD", "OPTIONS"].includes(request.method))
              : undefined

            if (over !== undefined)
              return yield* refusedOverLimit(address, over, url.pathname, trace)

            return yield* appHost.publicRoute(url, trace, counted ? address : undefined)
          }

          if (here === undefined)
            return HttpServerResponse.text(`No workspace at ${url.hostname}.\n`, { status: 404 })

          const { place, onBase } = here
          // Objects are keyed by the workspace's id; its addresses say its current name.
          const workspace = yield* workspaceAt(here)
          const port = url.port === "" ? "" : `:${url.port}`

          yield* Runtime.aboutRequest({
            workspace: workspace.id,
            "workspace.name": workspace.name,
            app: own,
          })

          let cachedWho: Effect.Success<ReturnType<typeof viewerOf>> | undefined
          let cachedAdmitted = false

          const fusedAppRoute =
            own !== undefined &&
            !isApex(url.hostname) &&
            FUSED_APP_ROUTE.test(url.pathname) &&
            !url.searchParams.has("sig")

          const requestWrite = !["GET", "HEAD", "OPTIONS"].includes(request.method)

          if (
            !fusedAppRoute &&
            !OPERATOR_ROUTE.test(url.pathname) &&
            url.pathname !== "/mcp" &&
            url.pathname !== "/mcp/directory"
          ) {
            const write = requestWrite
            const who = yield* viewerOf(false, url.host)
            cachedWho = who

            const checked =
              who.viewer === null || isApex(url.hostname)
                ? null
                : yield* workspaces.getByName(workspace.id).admitWithLimit(who.viewer, write)

            const member =
              checked?.admission.kind === "member" ? checked.admission.person : undefined

            if (member !== undefined) cachedAdmitted = true

            yield* Runtime.aboutRequest({ person: member?.email })

            const over =
              member === undefined
                ? forwarded || !isLoopback(remote)
                  ? overLimit(clientAddress(trusted ? request.headers : {}, remote), write)
                  : undefined
                : (checked?.over ?? undefined)

            if (over !== undefined && over !== null)
              return yield* refusedOverLimit(
                member === undefined
                  ? clientAddress(trusted ? request.headers : {}, remote)
                  : "person",
                over,
                url.pathname,
                trace,
              )
          }

          const domainless = !onBase && host === "localhost" && url.protocol === "https:"

          const workspaceOrigin = domainless
            ? origin
            : `${url.protocol}//${workspace.name}.${domainOf(url.hostname)}${port}`

          const path = url.pathname

          if (
            onBase &&
            workspace.name !== here.name &&
            (request.method === "GET" || request.method === "HEAD") &&
            (request.headers["accept"] ?? "").includes("text/html") &&
            !OAUTH_PAGE.test(path) &&
            !HOOK_ROUTE.test(path) &&
            path !== "/_signin/return"
          ) {
            const moved = new URL(url)

            moved.hostname = `${place.kind === "app" ? `${place.app}${APP_SEPARATOR}` : ""}${workspace.name}.${domainOf(url.hostname)}`

            return HttpServerResponse.redirect(moved.href, {
              status: 308,
              headers: { "cache-control": "no-store" },
            })
          }

          if (SDK_ROUTE.test(path)) {
            const workspaceHost =
              place.kind === "app"
                ? url.host.slice(place.app.length + APP_SEPARATOR.length)
                : url.host

            return HttpServerResponse.text(
              SDK_JS.replace("__WORKSPACE_HOST__", () => JSON.stringify(workspaceHost)),
              {
                contentType: "text/javascript; charset=utf-8",
                headers: { "cache-control": "no-cache", etag: `"${SDK_VERSION}"` },
              },
            )
          }

          if (
            place.kind === "workspace" &&
            (request.method === "GET" || request.method === "HEAD") &&
            (path !== "/_pwa/studio.js" || studioEnabled(workspace.name))
          ) {
            const pwa = pwaResponse(path, url.searchParams.get("v"))

            if (pwa !== null) return pwa
          }

          const favicon = faviconResponse(path, url.searchParams.get("v"))

          if (favicon !== null) return favicon

          if (request.method === "GET" || request.method === "HEAD") {
            const font = fontsResponse(path, url.searchParams.get("v"))

            if (font !== null) return font
          }

          if (
            (request.headers["user-agent"] ?? "").includes("OpenBeltCheck/") &&
            !["check", "test", "shot"].includes(
              (yield* session.open(request.cookies[COOKIE], url.host))?.kind ?? "",
            )
          )
            return HttpServerResponse.setHeader(
              refused(
                workspace.name,
                { kind: "stray", host: url.host },
                !["document", "iframe"].includes(request.headers["sec-fetch-dest"] ?? ""),
                trace,
              ) ?? HttpServerResponse.empty({ status: 403 }),
              OUTSIDE_CHECK_HEADER,
              place.kind === "app" ? place.app : url.host,
            )

          if (path === "/_health")
            return json({
              ok: true,
              workspace: workspace.name,
              app: own ?? "",
              commit,
              sdk: SDK_VERSION,
            })

          if (own === undefined && path === "/_theme" && request.method === "POST")
            return yield* settingsRoutes.themePost(url)

          const preBase = yield* billing.preBaseHost(url, trace, {
            claimPaid: (workspaceName, founder) => apex.claimPaid(workspaceName, founder),
            foundWorkspace: (id, founder) => workspaces.getByName(id).found(founder),
            listed: (id, emails) => apex.listed(id, emails),
          })

          if (preBase !== undefined) return preBase

          const platformFamily = PLATFORM_CALLBACK.exec(path)?.[1]

          if (
            !onBase &&
            platformFamily !== undefined &&
            connectApps.family(platformFamily) !== undefined &&
            request.method === "GET"
          ) {
            const named = Option.getOrUndefined(
              decodeWorkspaceName(workspaceOfState(url.searchParams.get("state") ?? "") ?? ""),
            )

            if (named === undefined)
              return HttpServerResponse.text(
                "This isn't a sign-in OpenBelt started (its state names no workspace): start again with Connect on your workspace's Connections page.\n",
                { status: 400 },
              )

            return HttpServerResponse.redirect(
              `${url.protocol}//${named}.${domainOf(url.hostname)}${port}${path}${url.search}`,
              { status: 303, headers: { "cache-control": "no-store" } },
            )
          }

          if (
            own === undefined &&
            (path === SERVER_INSTALL_ROUTE || path === DESKTOP_DOWNLOAD_ROUTE) &&
            (request.method === "GET" || request.method === "HEAD")
          ) {
            const downloaded = yield* platformPlugins
              .downloads()
              .handleBaseOrWorkspace(path, origin)

            if (downloaded !== undefined) return downloaded
          }

          if (
            isApex(url.hostname) &&
            !OPERATOR_ROUTE.test(path) &&
            !(
              platformPlugins.downloads().enabled &&
              (CLI_ROUTE.test(path) || path === SERVER_INSTALL_ROUTE)
            )
          )
            return yield* base.route(url, trace)

          if (
            signIn === "email" &&
            !OPERATOR_ROUTE.test(path) &&
            !(yield* workspaceExists(workspace))
          )
            return yield* noSuchWorkspace(
              workspace.name,
              `${url.protocol}//${baseOf(url.hostname)}${port}`,
              trace,
            )

          if (path === "/_timing" && request.method === "POST")
            return yield* ops.recordTiming(workspace, url, trace)

          if (
            own === undefined &&
            (request.method === "GET" || request.method === "HEAD") &&
            (path === "/auth.md" || (path === "/" && wantsMarkdown(request.headers["accept"])))
          )
            return markdown(
              workspaceAuthMd(
                workspace.name,
                workspaceOrigin,
                platformPlugins.oauthDevices().enabled,
                platformPlugins.downloads().enabled,
              ),
            )

          if (place.kind === "workspace" && CLI_ROUTE.test(path)) {
            const cli = platformPlugins
              .downloads()
              .handleCli(
                path,
                onBase
                  ? { kind: "workspace", origin: workspaceOrigin }
                  : { kind: "platform", origin },
              )

            if (cli !== undefined) return cli
          }

          if (own === undefined && path === "/_tls/ask") return yield* ops.tlsAsk(url)

          if (own === undefined && path === "/switch")
            return HttpServerResponse.redirect(workspacePicker(workspace, url), { status: 303 })

          if (signIn === "email" && own === undefined && SIGN_IN_ROUTE.test(path))
            return yield* auth.signInRoute(
              { kind: "workspace", workspace },
              workspaceOrigin,
              url,
              trace,
            )

          if (signIn === "email" && own !== undefined && path === "/_signin/return")
            return yield* auth.signInReturn(workspace, workspaceOrigin, url)

          if (own !== undefined && path === "/_signin/app-ticket" && request.method === "GET") {
            const ticketAnswer = yield* headlessRoutes.appTicketRedeem(workspace, own, url, trace)

            return ticketAnswer ?? HttpServerResponse.text("Not found.\n", { status: 404 })
          }

          if (own === undefined && request.method === "OPTIONS" && isBearerCorsPath(path)) {
            const allowedOrigin = allowedHeadlessOrigin(request.headers["origin"], headlessOrigins)
            const empty = HttpServerResponse.empty({ status: 204 })

            return allowedOrigin === undefined ? empty : withBearerCors(empty, allowedOrigin)
          }

          if (own !== undefined && path === "/_open" && request.method === "GET")
            return htmlOf(outsideFrame(url), {
              headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
            })

          if (signIn === "email" && own === undefined && path === "/_signin/carry")
            return yield* auth.carryFrom(workspace, url)

          if (signIn === "email" && own === undefined && path === "/_signin/return")
            return yield* auth.carried(workspace, url, trace)

          if (own === undefined) {
            const desktopPreAuth = yield* desktopRoutes.routePreAuth(
              workspace,
              workspaceOrigin,
              url,
              path,
              trace,
            )

            if (desktopPreAuth !== undefined) return desktopPreAuth
          }

          const signedFile =
            own !== undefined &&
            (request.method === "GET" || request.method === "HEAD") &&
            url.searchParams.has("sig")
              ? /^\/_files\/([A-Za-z0-9-]+)$/.exec(path)
              : null

          if (own !== undefined && signedFile !== null)
            return yield* appHost.signedFileRoute(workspace, own, signedFile[1] ?? "", url, trace)

          if (
            own !== undefined &&
            request.method === "POST" &&
            path === "/_files" &&
            url.searchParams.has("sig")
          )
            return yield* appHost.signedUploadRoute(workspace, own, url, trace)

          if (
            own !== undefined &&
            (request.method === "GET" || request.method === "HEAD") &&
            (path === "/_og.png" ||
              (!path.startsWith("/_") && LINK_PREVIEWER.test(request.headers["user-agent"] ?? "")))
          ) {
            const panel = yield* workspaces.getByName(workspace.id).panelOf(own, null)

            if (panel !== null && panel.view !== "private")
              return yield* appHost.forward(
                panel.record.id,
                path === "/_og.png" ? "_og.png" : "_og",
                Headers.fromInput({ "x-openbelt-trace": trace }),
                "workspace",
              )
          }

          const opening = url.searchParams.get("open")

          if (
            signIn === "email" &&
            own === undefined &&
            path === "/" &&
            request.method === "GET" &&
            opening !== null
          ) {
            const who = cachedWho ?? (yield* viewerOf(false, url.host))

            if (who.viewer === null) return yield* auth.carryFrom(workspace, url)

            const pickerHost = `${baseOf(url.hostname)}${port}`

            if (opening !== (yield* session.formToken(who.viewer.email, pickerHost)))
              return HttpServerResponse.redirect(`${url.protocol}//${pickerHost}/start?switch=1`, {
                status: 303,
                headers: { "cache-control": "no-store" },
              })

            if (!cachedAdmitted) {
              const refusal = yield* admit(workspace, who, false, trace)

              if (refusal !== undefined) return refusal
            }

            const [, page] = yield* Effect.all(
              [
                rememberVisit(workspace, who.session),
                homeRoutes.home(workspace, origin, workspaceOrigin, url, trace, cachedAdmitted),
              ],
              { concurrency: 2 },
            )

            return page
          }

          if (request.method === "GET" || request.method === "HEAD") {
            const dest = request.headers["sec-fetch-dest"]

            if (own === undefined) {
              const framed = FRAMED.exec(path)
              const name = framed?.[1] ?? ""

              const frameAsked =
                request.headers["x-openbelt-frame"] === "1" &&
                request.headers["sec-fetch-site"] === "same-origin"

              if (
                framed !== null &&
                ((dest !== "document" && !frameAsked) ||
                  LINK_PREVIEWER.test(request.headers["user-agent"] ?? "")) &&
                isSlug(name)
              )
                return HttpServerResponse.redirect(
                  `${appOrigin(workspaceOrigin, name)}${framed[2] ?? "/"}${url.search}`,
                  { status: 302 },
                )
            } else if (
              appPages === "frame" &&
              dest === "document" &&
              request.headers["sec-fetch-site"] !== "same-origin" &&
              request.headers["x-openbelt-desktop"] !== "1" &&
              !path.startsWith("/_") &&
              !path.startsWith("/a/") &&
              isPagePath(path) &&
              request.cookies[FRAME_SENT] === undefined &&
              !(yield* viewerOf(false, url.host)).checked
            )
              return HttpServerResponse.redirect(
                `${workspaceOrigin}/a/${own}${path === "/" ? "" : path}${url.search}`,
                {
                  status: 302,
                  headers: {
                    "set-cookie": `${FRAME_SENT}=1; Max-Age=5; Path=/; HttpOnly; SameSite=Lax`,
                  },
                },
              )
          }

          const appIconMatch =
            own !== undefined && (request.method === "GET" || request.method === "HEAD")
              ? /^\/_pwa\/icon-(180|192|512)\.png$/.exec(path)
              : null

          if (own !== undefined && appIconMatch !== null && url.searchParams.has("t")) {
            const icon = yield* appHost.appSignedIconRoute(
              workspace,
              own,
              appIconMatch[1] ?? "512",
              url,
            )

            if (icon !== undefined) return icon
          }

          if (
            signIn === "email" &&
            !NO_FRONT_DOOR_NEEDED.test(path) &&
            !HOOK_ROUTE.test(path) &&
            !(own === undefined && TOKEN_ONLY_ROUTE.test(path)) &&
            !(own === undefined && CLAIM_PATH.test(path)) &&
            !(
              studioAny &&
              own === undefined &&
              path.startsWith("/_studio/") &&
              (bearer(request.headers["authorization"]) !== undefined ||
                (path.endsWith("/ws") && url.searchParams.has("ticket")))
            )
          ) {
            const who = yield* viewerOf(false, url.host)

            if (who.viewer === null && !who.checked)
              return yield* signedOut(workspaceOrigin, url, own, trace)
          }

          if (own === undefined && path.startsWith("/_api/v1/")) {
            const headlessAnswer = yield* headlessRoutes.routeHeadless(
              workspace,
              workspaceOrigin,
              url,
              path,
              trace,
            )

            return headlessAnswer ?? HttpServerResponse.text("Not found.\n", { status: 404 })
          }

          if (own !== undefined && (request.method === "GET" || request.method === "HEAD")) {
            const pwa = yield* appHost.appPwaRoute(
              workspace,
              workspaceOrigin,
              own,
              url,
              path,
              appIconMatch,
              trace,
            )

            if (pwa !== undefined) return pwa
          }

          if (own === undefined && path === "/_agents/apps")
            return yield* ops.agentApps(workspace, url, trace)

          if (path === "/_apps")
            return yield* ops.appsJson(workspace, workspaceOrigin, url, trace, own)

          if (own === undefined && path.startsWith("/_desktop/studio-runner/")) {
            const runnerAnswer = yield* studioRoutes.routeDesktopRunner(workspace, url, path, trace)

            if (runnerAnswer !== undefined) return runnerAnswer
          }

          if (own === undefined) {
            const desktopPostAuth = yield* desktopRoutes.routePostAuth(
              workspace,
              workspaceOrigin,
              url,
              path,
              trace,
            )

            if (desktopPostAuth !== undefined) return desktopPostAuth
          }

          if (path === "/_me") return yield* ops.meJson(workspace, url, trace)

          const pushApp = /^\/_push\/apps\/([^/]+)$/.exec(path)?.[1]

          if (own === undefined && pushApp !== undefined)
            return yield* settingsRoutes.pushAppRoute(workspace, url, pushApp, trace)

          if (own === undefined && (path === "/_push" || path === "/_push/status"))
            return yield* settingsRoutes.pushRoute(workspace, url, path, trace)

          const managed = /^\/_(workspace\/.+|me\/.+)$/.exec(path)?.[1]

          if (
            own !== undefined &&
            (path === "/mcp" ||
              path === "/mcp/directory" ||
              path.startsWith("/_api/v1/") ||
              path.startsWith("/_ops/") ||
              managed !== undefined ||
              /^\/_oauth(\/|$)/.test(path))
          ) {
            return json(
              {
                error: `${path} is on the workspace host, not an app's: ${workspaceOrigin}${path}`,
                code: "missing",
                trace,
              },
              404,
            )
          }

          if (own !== undefined)
            return yield* appHost.onAppHost(
              workspace,
              own,
              workspaceOrigin,
              origin,
              path,
              url.search,
              trace,
              fusedAppRoute ? { write: requestWrite, forwarded, trusted, remote } : undefined,
            )

          return yield* workspaceRoutes.routeWorkspaceHost(
            workspace,
            origin,
            workspaceOrigin,
            domainless,
            url,
            path,
            managed,
            trace,
          )
        }).pipe(
          Effect.catchCause((cause) => {
            const damaged = Runtime.damagedIn(Cause.squash(cause))

            if (damaged !== undefined)
              return Effect.logError("damaged data file", cause).pipe(
                Effect.annotateLogs({ trace }),
                Effect.as(
                  json(
                    {
                      error: `this data file is damaged and cannot be served; restore from backup (trace ${trace})`,
                      code: "unavailable",
                      trace,
                    },
                    503,
                  ),
                ),
              )

            return Effect.logError("unhandled", cause).pipe(
              Effect.annotateLogs({ trace }),
              Effect.as(
                json(
                  {
                    error: `internal error; see the platform log for trace ${trace}`,
                    code: "internal",
                    trace,
                  },
                  500,
                ),
              ),
            )
          }),
        )

        // A refusal sent while the client is still uploading resets the connection it reuses for
        if (response.status >= 400 && request.method !== "GET" && request.method !== "HEAD") {
          yield* drainBody(request)
        }

        if (underPublic(url.hostname))
          return HttpServerResponse.removeHeader(
            HttpServerResponse.setHeader(response, "x-openbelt-trace", trace),
            "set-cookie",
          )

        let themed = response

        if (
          own === undefined &&
          Predicate.isTagged(response.body, "Uint8Array") &&
          response.body.contentType.startsWith("text/html")
        ) {
          const html = response.body.text ?? new TextDecoder().decode(response.body.body)

          if (html.includes(THEME_DATA)) {
            const { viewer } = yield* viewerOf(false, url.host)

            const preference =
              viewer === null
                ? null
                : {
                    theme: yield* apex.theme(viewer.email),
                    form: yield* session.formToken(viewer.email, url.host),
                  }

            themed = HttpServerResponse.setBody(
              response,
              HttpBody.text(
                html.replace(THEME_DATA, JSON.stringify(preference)),
                "text/html; charset=utf-8",
              ),
            )

            // A page that already says it's private (the gallery) chose how the browser keeps it.
            if (!(response.headers["cache-control"] ?? "").startsWith("private"))
              themed = HttpServerResponse.setHeader(themed, "cache-control", "private, no-store")
          }
        }

        const traced = HttpServerResponse.setHeader(themed, "x-openbelt-trace", trace)

        if (own === undefined) {
          const allowedOrigin = allowedHeadlessOrigin(request.headers["origin"], headlessOrigins)

          return allowedOrigin !== undefined &&
            isBearerCorsPath(url.pathname) &&
            request.headers["cookie"] === undefined &&
            bearer(request.headers["authorization"]) !== undefined
            ? withBearerCors(traced, allowedOrigin)
            : traced
        }

        const named = HttpServerResponse.setHeader(traced, "x-openbelt-app", own)

        // A file keeps its own (stricter) policy; a page gets the app's: its own pages, the workspace's (/<app>), and the
        // apps the workspace lets frame the others (a builder showing what it builds), never any other app or web page.
        if (named.headers["content-security-policy"] !== undefined) return named

        const workspaceHost = workspaceOfApp(url)

        // A name nobody made embeds nothing, and isn't given a file to say so (workspaceExists).
        const embedding =
          here === undefined
            ? []
            : yield* Effect.gen(function* () {
                const workspace = yield* names.named(here.name)

                return (yield* workspaceExists(workspace)) ? yield* embeddingOf(workspace.id) : []
              }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

        return HttpServerResponse.setHeader(
          named,
          "content-security-policy",
          `frame-ancestors ${[
            "'self'",
            workspaceHost.origin,
            ...embedding
              .filter((app) => app !== own)
              .map((app) => appOrigin(workspaceHost.origin, app)),
          ].join(" ")}`,
        )
      }),
    }
  }),
) {}
