import { DEVICE_ID, DeviceCall } from "../auth/devices.ts"
import { PROVIDER_SLUGS } from "../auth/oidc.ts"
import { appUrl } from "@openbelt/model/hosts"
import { crossOrigin, htmlOf, json, localPath, WORKSPACE_PAGE } from "../lib/http.ts"
import { type Workspace } from "@openbelt/model"
import { attemptCookie, GATEWAY_HEADERS, sessionCookie } from "../auth/session.ts"
import { desktopSignInPage, outcomePage } from "../web/pages/index.ts"
import { type GatewayContext } from "./context.ts"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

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

const decodeRunnerTicketReq = Schema.decodeUnknownOption(Schema.Struct({ device: Schema.String }))

const RUNNER_INTERNAL_HEADERS = [
  ...GATEWAY_HEADERS,
  "x-openbelt-runner-person",
  "x-openbelt-runner-email",
  "x-openbelt-runner-device",
] as const

/** Which method carries each call to /_desktop/devices/<id>. */
const DEVICE_CALL_METHOD = { poll: "GET", register: "PUT", report: "POST" } as const

export const openGatewayDeviceRoutes = (ctx: GatewayContext) => {
  const { workspaces, signIn, session, viewerOf, baseOf } = ctx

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

      if (PROVIDER_SLUGS.some((p) => p === askedProvider)) {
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

    const form = yield* session.formToken(who.viewer.email, url.host)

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

    if (asked.value.form !== (yield* session.formToken(who.viewer.email, url.host)))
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

  const desktopStudioRunnerTicket = Effect.fn("gateway.desktopStudioRunnerTicket")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (request.headers["x-openbelt-desktop"] !== "1")
      return json({ error: "Only OpenBelt Desktop calls this.", trace }, 403)

    const who = yield* viewerOf(false, url.host)

    if (who.viewer === null)
      return json(
        { error: "Sign in to connect Desktop Studio runner.", code: "signed_out", trace },
        401,
      )

    const holder = workspaces.getByName(workspace.id)
    const admission = yield* holder.admit(who.viewer)

    if (admission.kind !== "member")
      return json({ error: "Only workspace members can connect a Studio runner.", trace }, 403)

    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null))
    const parsed = decodeRunnerTicketReq(body)

    if (Option.isNone(parsed) || !DEVICE_ID.test(parsed.value.device))
      return json({ error: "Send { device }.", trace }, 400)

    const issued = yield* holder.studioRunnerTicketMake(
      admission.person.id,
      admission.person.email,
      parsed.value.device,
    )

    const wsProto = url.protocol === "https:" ? "wss:" : "ws:"

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        ticket: issued.ticket,
        wsUrl: `${wsProto}//${url.host}/_desktop/studio-runner/ws?ticket=${encodeURIComponent(issued.ticket)}`,
        expiresInSeconds: issued.expiresInSeconds,
        personId: admission.person.id,
        email: admission.person.email,
        trace,
      },
      { headers: { "cache-control": "no-store" } },
    )
  })

  const desktopStudioRunnerWs = Effect.fn("gateway.desktopStudioRunnerWs")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if ((request.headers["upgrade"] ?? "").toLowerCase() !== "websocket") {
      return HttpServerResponse.text("Upgrade Required.\n", {
        status: 426,
        headers: { upgrade: "websocket" },
      })
    }

    const ticket = (url.searchParams.get("ticket") ?? "").trim()

    if (ticket === "") return json({ error: "Missing runner ticket.", code: "denied", trace }, 401)

    const holder = workspaces.getByName(workspace.id)
    const redeemed = yield* holder.studioRunnerTicketRedeem(ticket)

    if (redeemed === null)
      return json({ error: "Runner ticket expired or invalid.", code: "denied", trace }, 401)

    const cleanHeaders = Headers.removeMany(request.headers, RUNNER_INTERNAL_HEADERS)

    const forwarded = Headers.merge(
      cleanHeaders,
      Headers.fromInput({
        "x-openbelt-runner-person": redeemed.personId,
        "x-openbelt-runner-email": redeemed.email,
        "x-openbelt-runner-device": redeemed.deviceId,
      }),
    )

    return yield* holder.fetch(request.modify({ headers: forwarded }))
  })

  return {
    desktopSignIn,
    desktopRedeem,
    desktopConnect,
    desktopDevice,
    desktopStudioRunnerTicket,
    desktopStudioRunnerWs,
  }
}
