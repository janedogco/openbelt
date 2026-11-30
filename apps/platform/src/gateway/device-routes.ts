import { DEVICE_ID, DeviceCall } from "../auth/devices.ts"
import { appUrl } from "@openbelt/model/hosts"
import { crossOrigin, json } from "../lib/http.ts"
import { type Workspace } from "@openbelt/model"
import { sessionCookie } from "../auth/session.ts"
import { type GatewayContext } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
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

export const openGatewayDeviceRoutes = (ctx: GatewayContext) => {
  const { workspaces, signIn, session, viewerOf } = ctx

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

  return { desktopRedeem, desktopConnect, desktopDevice }
}
