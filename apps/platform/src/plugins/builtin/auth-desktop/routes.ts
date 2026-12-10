import { type Workspace } from "@openbelt/model"
import { appUrl } from "@openbelt/model/hosts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { DEVICE_ID, DeviceCall } from "../../../auth/devices.ts"
import { isRegisteredProviderSlug } from "../../../auth/oidc.ts"
import { attemptCookie, sessionCookie } from "../../../auth/session.ts"
import { crossOrigin, htmlOf, json, localPath, WORKSPACE_PAGE } from "../../../lib/http.ts"
import WorkspaceDO from "../../../objects/workspace/index.ts"
import { outcomePage } from "../../../web/pages/index.ts"
import type {
  DesktopAuthGatewayDeps,
  DesktopAuthGatewayHandle,
} from "../../contracts/auth-extras.ts"
import { desktopSignInPage } from "./page.ts"

const DEFAULT_DESKTOP_PORT = 47821

const isLocalHost = (hostname: string) =>
  hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".localhost")

const desktopPortOf = (url: URL) => {
  if (!isLocalHost(url.hostname)) return DEFAULT_DESKTOP_PORT

  const raw = Number(url.searchParams.get("port") ?? "")

  return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : DEFAULT_DESKTOP_PORT
}

const decodeDeviceCall = Schema.decodeUnknownOption(DeviceCall)

const decodeDesktopConnect = Schema.decodeUnknownOption(
  Schema.Struct({ form: Schema.String, device: Schema.String }),
)

const decodeDesktopRedeem = Schema.decodeUnknownOption(
  Schema.Struct({ ticket: Schema.String, device: Schema.String }),
)

/** Which method carries each call to /_desktop/devices/<id>. */
const DEVICE_CALL_METHOD = { poll: "GET", register: "PUT", report: "POST" } as const

export const openDesktopAuthGateway = Effect.fn("auth-desktop.openGateway")(function* (
  deps: DesktopAuthGatewayDeps,
): Effect.fn.Return<DesktopAuthGatewayHandle> {
  const workspaces = yield* WorkspaceDO
  const { signIn, formToken, sealPersonSession, viewerOf, baseOf } = deps

  const desktopSignIn = Effect.fn("gateway.desktopSignIn")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    _trace: string,
  ) {
    const device = (url.searchParams.get("device") ?? "").trim()

    if (!DEVICE_ID.test(device))
      return htmlOf(
        outcomePage({
          ok: false,
          title: "Invalid desktop sign-in link",
          message: "Re-open OpenBelt Desktop and try signing in again.",
        }),
        { status: 400, headers: WORKSPACE_PAGE },
      )

    const next = localPath(url.searchParams.get("next") ?? "/", workspaceOrigin)
    const desktopPort = desktopPortOf(url)
    const who = yield* viewerOf(false, url.host)

    if (who.viewer === null) {
      const returnParams = new URLSearchParams({ device, next })

      if (desktopPort !== DEFAULT_DESKTOP_PORT) returnParams.set("port", String(desktopPort))

      const returnPath = `/_desktop/signin?${returnParams.toString()}`

      if (signIn !== "email")
        return HttpServerResponse.redirect(returnPath, {
          status: 303,
          headers: { "cache-control": "no-store" },
        })

      const attempt = crypto
        .getRandomValues(new Uint8Array(32))
        .toBase64({ alphabet: "base64url", omitPadding: true })

      const urlPort = url.port === "" ? "" : `:${url.port}`

      const asks = new URLSearchParams({
        workspace: workspace.name,
        attempt,
        next: returnPath,
        appAttempt: "",
      })

      const askedProvider = url.searchParams.get("provider") ?? ""

      if (isRegisteredProviderSlug(askedProvider)) {
        asks.set("provider", askedProvider)
      }

      return HttpServerResponse.redirect(
        `${url.protocol}//${baseOf(url.hostname)}${urlPort}/start/carry?${asks.toString()}`,
        {
          status: 303,
          headers: { "cache-control": "no-store", "set-cookie": attemptCookie(attempt) },
        },
      )
    }

    const admission = yield* workspaces.getByName(workspace.id).admit(who.viewer)

    if (admission.kind !== "member")
      return htmlOf(
        outcomePage({
          ok: false,
          title: "You don't have access",
          message: `You're signed in as ${who.viewer.email}, but you're not in ${workspace.name}.`,
        }),
        { status: 403, headers: WORKSPACE_PAGE },
      )

    const form = yield* formToken(who.viewer.email, url.host)

    return htmlOf(
      desktopSignInPage({
        workspace: workspace.name,
        device,
        form,
        port: desktopPort,
        next,
      }),
      { headers: WORKSPACE_PAGE },
    )
  })

  const desktopRedeem = Effect.fnUntraced(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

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

    const sealed = yield* sealPersonSession({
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
  })

  const desktopConnect = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)
    const who = yield* viewerOf(false, url.host)

    if (who.viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json({ error: "Sign in to connect OpenBelt Desktop.", trace }, 403)

    const holder = workspaces.getByName(workspace.id)
    const admission = yield* holder.admit(who.viewer)

    if (admission.kind !== "member")
      return json({ error: "Only workspace members can connect a device.", trace }, 403)

    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null))
    const asked = decodeDesktopConnect(body)

    if (Option.isNone(asked) || !DEVICE_ID.test(asked.value.device))
      return json({ error: "Send { form, device }.", trace }, 400)

    if (asked.value.form !== (yield* formToken(who.viewer.email, url.host)))
      return json({ error: "Reload this page and try again.", trace }, 403)

    const sessionCreated =
      who.session === null ? 0 : ((yield* holder.loginSessionInfo(who.session))?.created ?? 0)

    const ticket =
      signIn === "email"
        ? yield* holder.loginDesktopConnect(
            who.viewer.email,
            url.host,
            asked.value.device,
            sessionCreated,
          )
        : null

    if (signIn === "email" && ticket === null)
      return json({ error: "Couldn't create a connect ticket.", trace }, 403)

    return HttpServerResponse.jsonUnsafe(
      { ok: true, workspace: workspaceOrigin, ticket },
      { headers: { "cache-control": "no-store" } },
    )
  })

  // OpenBelt Desktop's host (devices.ts): PUT registers this computer, GET polls what it should have, POST reports what it
  // did with an app. Only from the host: it sends x-openbelt-desktop, which a page on another origin can't without a preflight.
  const desktopDevice = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    deviceId: string,
  ) {
    const request = yield* HttpServerRequest

    if (request.headers["x-openbelt-desktop"] !== "1")
      return HttpServerResponse.text("Only OpenBelt Desktop calls this.\n", { status: 403 })

    const who = yield* viewerOf(false, url.host)

    const body =
      request.method === "GET" ? null : yield* request.json.pipe(Effect.orElseSucceed(() => null))

    const asked: Option.Option<DeviceCall | { readonly kind: "poll" }> =
      request.method === "GET" ? Option.some({ kind: "poll" }) : decodeDeviceCall(body)

    const said = Option.getOrNull(
      Option.filter(asked, (c) => DEVICE_CALL_METHOD[c.kind] === request.method),
    )

    if (said === null)
      return HttpServerResponse.text("PUT { name, platform }, GET, or POST { app, did }.\n", {
        status: 400,
      })

    return yield* workspaces
      .getByName(workspace.id)
      .desktopDevice(who.viewer, decodeURIComponent(deviceId), said)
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
          Effect.succeed(HttpServerResponse.jsonUnsafe({ error: e.message }, { status: 403 })),
        ),
      )
  })

  const routePreAuth = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (path === "/_desktop/redeem" && request.method === "POST")
      return yield* desktopRedeem(workspace, url, trace)

    if (path === "/_desktop/signin" && (request.method === "GET" || request.method === "HEAD"))
      return yield* desktopSignIn(workspace, workspaceOrigin, url, trace)

    return undefined
  })

  const routePostAuth = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (path === "/_desktop/connect" && request.method === "POST")
      return yield* desktopConnect(workspace, workspaceOrigin, url, trace)

    const deviceId = /^\/_desktop\/devices\/([^/]+)$/.exec(path)?.[1]

    if (deviceId !== undefined)
      return yield* desktopDevice(workspace, workspaceOrigin, url, deviceId)

    return undefined
  })

  return {
    routePreAuth,
    routePostAuth,
  }
})
