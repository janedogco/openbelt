import { faviconResponse } from "./favicon.ts"
import { drainBody } from "./app.ts"
import { openBase } from "./base.ts"
import { CLI_ROUTE, cliResponse } from "./cli-dist.ts"
import { DESKTOP_DOWNLOAD_ROUTE, openDesktopDownload } from "./desktop-download.ts"
import { DEVICE_ID, DeviceCall } from "./devices.ts"
import { APP_SEPARATOR, appOrigin, appUrl, isPagePath, workspaceOfApp } from "./hosts.ts"
import {
  bearer,
  clientAddress,
  crossOrigin,
  htmlOf,
  json,
  markdown,
  wantsMarkdown,
} from "./http.ts"
import { isSlug, newTrace, OUTSIDE_CHECK_HEADER } from "./model.ts"
import { workspaceOfState } from "./platform-apps.ts"
import { pwaResponse } from "./pwa.ts"
import { isLoopback, overLimit } from "./rate.ts"
import * as Runtime from "./runtime/index.ts"
import { SDK_JS, SDK_VERSION } from "./sdk.ts"
import { COOKIE, sessionCookie } from "./session.ts"
import { THEME_DATA } from "./theme.ts"
import { workspaceAuthMd } from "./welcome.ts"
import { openGatewayAppHost } from "./gateway/app-host.ts"
import { CLAIM_PATH, openGatewayAuth, SIGN_IN_ROUTE } from "./gateway/auth.ts"
import {
  catalogIconResponse,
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
  starterPicture,
  TOKEN_ONLY_ROUTE,
} from "./gateway/context.ts"
import { openGatewayHome } from "./gateway/home.ts"
import { OAUTH_ROUTE, openGatewayOAuth } from "./gateway/oauth.ts"
import { OBSERVE_ROUTE, openGatewayOps } from "./gateway/ops.ts"
import { openGatewayPanel } from "./gateway/panel.ts"
import { openGatewaySettings } from "./gateway/settings.ts"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import * as HttpBody from "effect/http/HttpBody"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

const decodeDeviceCall = Schema.decodeUnknownOption(DeviceCall)

const decodeDesktopConnect = Schema.decodeUnknownOption(
  Schema.Struct({ form: Schema.String, device: Schema.String }),
)

const decodeDesktopRedeem = Schema.decodeUnknownOption(
  Schema.Struct({ ticket: Schema.String, device: Schema.String }),
)

/** Which method carries each call to /_desktop/devices/<id>. */
const DEVICE_CALL_METHOD = { poll: "GET", register: "PUT", report: "POST" } as const

export default class Gateway extends Runtime.Worker(
  "Gateway",
  Effect.gen(function* () {
    const ctx = yield* openGatewayContext()

    const {
      workspaces,
      apex,
      mcps,
      host,
      baseHost,
      commit,
      billingConfig,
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

    const auth = openGatewayAuth(ctx)
    const oauth = openGatewayOAuth(ctx)
    const ops = openGatewayOps(ctx)
    const settingsRoutes = openGatewaySettings(ctx)
    const homeRoutes = openGatewayHome(ctx)
    const panelRoutes = openGatewayPanel(ctx)
    const appHost = openGatewayAppHost(ctx)
    const desktopDownload = yield* openDesktopDownload()

    const base = yield* openBase({
      session,
      viewerOf,
      signIn: (url, trace) => auth.signInRoute({ kind: "apex" }, url.origin, url, trace),
      mcp: ops.mcp,
      workspaceExists,
      workspaceNamed: names.named,
      workspaceOrigin: (url, workspace) =>
        `${url.protocol}//${workspace.name}.${domainOf(url.hostname)}${url.port === "" ? "" : `:${url.port}`}`,
      billingConfig,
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
          if (signIn !== "off" && !ownName(url.hostname) && url.pathname !== "/_tls/ask")
            return HttpServerResponse.text(
              `${url.hostname} isn't a name for this OpenBelt (those are under ${host === "localhost" ? "localhost" : `localhost or ${host}`}${baseHost === host ? "" : `, and ${baseHost}`}${publicHost === "" ? "" : `, and public apps under ${publicHost}`}), so it doesn't answer it: open http://acme.localhost${url.port === "" ? "" : `:${url.port}`}\n`,
              { status: 421 },
            )

          // Straight to the port, past the front door: nobody is named, and a person's page or data isn't shown to nobody here,
          // whatever the workspace's joining (an "open" workspace shows signed-out visitors through the front door, which decides who those are).
          if (
            signIn === "tailscale" &&
            !NO_FRONT_DOOR_NEEDED.test(url.pathname) &&
            !SDK_ROUTE.test(url.pathname) &&
            !HOOK_ROUTE.test(url.pathname) &&
            !CLI_ROUTE.test(url.pathname) &&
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

          if (
            !OPERATOR_ROUTE.test(url.pathname) &&
            url.pathname !== "/mcp" &&
            url.pathname !== "/mcp/directory"
          ) {
            const write = !["GET", "HEAD", "OPTIONS"].includes(request.method)
            const who = yield* viewerOf(false, url.host)

            const admission =
              who.viewer === null || isApex(url.hostname)
                ? null
                : yield* workspaces.getByName(workspace.id).admit(who.viewer)

            const member = admission?.kind === "member" ? admission.person : undefined

            yield* Runtime.aboutRequest({ person: member?.email })

            const over =
              member === undefined
                ? forwarded || !isLoopback(remote)
                  ? overLimit(clientAddress(trusted ? request.headers : {}, remote), write)
                  : undefined
                : yield* mcps.getByName(`${workspace.id}/${member.id}`).requestLimit(write)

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
            (request.method === "GET" || request.method === "HEAD")
          ) {
            const pwa = pwaResponse(path, url.searchParams.get("v"))

            if (pwa !== null) return pwa
          }

          const favicon = faviconResponse(path, url.searchParams.get("v"))

          if (favicon !== null) return favicon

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

          if (path === "/_billing/webhook" && request.method === "POST")
            return yield* ops.stripeWebhook(trace)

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
            path === DESKTOP_DOWNLOAD_ROUTE &&
            (request.method === "GET" || request.method === "HEAD")
          )
            return yield* desktopDownload()

          if (isApex(url.hostname) && !OPERATOR_ROUTE.test(path) && !CLI_ROUTE.test(path))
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
            return markdown(workspaceAuthMd(workspace.name, workspaceOrigin))

          if (place.kind === "workspace" && CLI_ROUTE.test(path))
            return cliResponse(
              path,
              onBase
                ? { kind: "workspace", origin: workspaceOrigin }
                : { kind: "platform", origin },
            )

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

          if (own !== undefined && path === "/_open" && request.method === "GET")
            return htmlOf(outsideFrame(url), {
              headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
            })

          if (signIn === "email" && own === undefined && path === "/_signin/carry")
            return yield* auth.carryFrom(workspace, url)

          if (signIn === "email" && own === undefined && path === "/_signin/return")
            return yield* auth.carried(workspace, url, trace)

          if (own === undefined && path === "/_desktop/redeem" && request.method === "POST") {
            if (request.headers["x-openbelt-desktop"] !== "1")
              return HttpServerResponse.text("Only OpenBelt Desktop calls this.\n", { status: 403 })

            const body = yield* request.json.pipe(Effect.orElseSucceed(() => null))
            const asked = decodeDesktopRedeem(body)

            if (Option.isNone(asked) || !DEVICE_ID.test(asked.value.device))
              return json({ error: "Send { ticket, device }.", trace }, 400)

            if (signIn !== "email")
              return HttpServerResponse.jsonUnsafe(
                { ok: true },
                { headers: { "cache-control": "no-store" } },
              )

            const redeemed = yield* workspaces
              .getByName(workspace.id)
              .loginRedeemDesktopConnect(asked.value.ticket, url.host, asked.value.device)

            if (redeemed.kind === "gone")
              return json({ error: "Connect ticket expired or already used.", trace }, 401)

            const sealed = yield* session.seal({
              kind: "person",
              session: redeemed.session,
              host: url.host,
              until: redeemed.until,
            })

            return HttpServerResponse.jsonUnsafe(
              { ok: true },
              {
                headers: {
                  "cache-control": "no-store",
                  "set-cookie": sessionCookie(sealed, redeemed.until),
                },
              },
            )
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
            const who = yield* viewerOf(false, url.host)

            if (who.viewer === null) return yield* auth.carryFrom(workspace, url)

            const pickerHost = `${baseOf(url.hostname)}${port}`

            if (opening !== (yield* session.formToken(who.viewer.email, pickerHost)))
              return HttpServerResponse.redirect(`${url.protocol}//${pickerHost}/start?switch=1`, {
                status: 303,
                headers: { "cache-control": "no-store" },
              })

            const refusal = yield* admit(workspace, who, false, trace)

            if (refusal !== undefined) return refusal

            yield* rememberVisit(workspace, who.session)

            return yield* homeRoutes.home(workspace, origin, workspaceOrigin, url, trace)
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
            !(own === undefined && CLAIM_PATH.test(path))
          ) {
            const who = yield* viewerOf(false, url.host)

            if (who.viewer === null && !who.checked)
              return yield* signedOut(workspaceOrigin, url, own, trace)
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

          if (own === undefined && path === "/_desktop/connect" && request.method === "POST") {
            const crossed = crossOrigin(request.headers, url.origin)
            const who = yield* viewerOf(false, url.host)

            if (
              who.viewer === null ||
              crossed !== undefined ||
              request.headers["origin"] === undefined
            )
              return json({ error: "Sign in to connect OpenBelt Desktop.", trace }, 403)

            const holder = workspaces.getByName(workspace.id)
            const admission = yield* holder.admit(who.viewer)

            if (admission.kind !== "member")
              return json({ error: "Only workspace members can connect a device.", trace }, 403)

            const body = yield* request.json.pipe(Effect.orElseSucceed(() => null))
            const asked = decodeDesktopConnect(body)

            if (Option.isNone(asked) || !DEVICE_ID.test(asked.value.device))
              return json({ error: "Send { form, device }.", trace }, 400)

            if (asked.value.form !== (yield* session.formToken(who.viewer.email, url.host)))
              return json({ error: "Reload this page and try again.", trace }, 403)

            const ticket =
              signIn === "email"
                ? yield* holder.loginDesktopConnect(who.viewer.email, url.host, asked.value.device)
                : null

            if (signIn === "email" && ticket === null)
              return json({ error: "Couldn't create a connect ticket.", trace }, 403)

            return HttpServerResponse.jsonUnsafe(
              { ok: true, workspace: workspaceOrigin, ticket },
              { headers: { "cache-control": "no-store" } },
            )
          }

          // OpenBelt Desktop's host (devices.ts): PUT registers this computer, GET polls what it should have, POST reports what it
          // did with an app. Only from the host: it sends x-openbelt-desktop, which a page on another origin can't without a preflight.
          const desktopDevice =
            own === undefined ? /^\/_desktop\/devices\/([^/]+)$/.exec(path)?.[1] : undefined

          if (desktopDevice !== undefined) {
            if (request.headers["x-openbelt-desktop"] !== "1")
              return HttpServerResponse.text("Only OpenBelt Desktop calls this.\n", { status: 403 })

            const who = yield* viewerOf(false, url.host)

            const body =
              request.method === "GET"
                ? null
                : yield* request.json.pipe(Effect.orElseSucceed(() => null))

            const asked: Option.Option<DeviceCall | { readonly kind: "poll" }> =
              request.method === "GET" ? Option.some({ kind: "poll" }) : decodeDeviceCall(body)

            const said = Option.getOrNull(
              Option.filter(asked, (c) => DEVICE_CALL_METHOD[c.kind] === request.method),
            )

            if (said === null)
              return HttpServerResponse.text(
                "PUT { name, platform }, GET, or POST { app, did }.\n",
                {
                  status: 400,
                },
              )

            return yield* workspaces
              .getByName(workspace.id)
              .desktopDevice(who.viewer, decodeURIComponent(desktopDevice), said)
              .pipe(
                Effect.map((installs) =>
                  HttpServerResponse.jsonUnsafe(
                    {
                      installs: installs.map((i) => ({
                        ...i,
                        url: appUrl(workspaceOrigin, i.app),
                      })),
                    },
                    { headers: { "cache-control": "no-store" } },
                  ),
                ),
                Effect.catchTag("Refused", (e) =>
                  Effect.succeed(
                    HttpServerResponse.jsonUnsafe({ error: e.message }, { status: 403 }),
                  ),
                ),
              )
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
            )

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

          if (OAUTH_ROUTE.test(path))
            return yield* oauth.oauthRoute(workspace, url, path.slice(1), trace)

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

          if (managed !== undefined) return yield* ops.manage(workspace, origin, managed, trace)

          if (path === "/")
            return yield* homeRoutes.home(workspace, origin, workspaceOrigin, url, trace)

          const settingsAnswer = yield* settingsRoutes.routeSettings(
            workspace,
            workspaceOrigin,
            url,
            path,
            trace,
          )

          if (settingsAnswer !== undefined) return settingsAnswer

          if (path === "/a" || path === "/a/")
            return HttpServerResponse.redirect("/", { status: 301 })

          const machine = /^\/a\/([^/]+)(\/_(?!panel$|delete$|pin$).*)$/.exec(path)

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

          const framed = FRAMED.exec(path) ?? /^\/a\/([^/]+)(\/_panel|\/_delete|\/_pin)$/.exec(path)

          if (framed !== null && isSlug(framed[1] ?? "")) {
            const framedAnswer = yield* panelRoutes.framedRoute(
              workspace,
              workspaceOrigin,
              domainless,
              url,
              path,
              framed,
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

        if (own === undefined) return traced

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
