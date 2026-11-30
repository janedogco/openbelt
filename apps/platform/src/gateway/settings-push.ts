import { cappedBody } from "../objects/app/index.ts"
import { crossOrigin, json, sameHost } from "../lib/http.ts"
import { ThemeChange, type Workspace } from "@openbelt/model"
import { AppAnswer, PushSubscription } from "../objects/workspace/push.ts"
import { type GatewayContext } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const openGatewaySettingsPush = (ctx: GatewayContext) => {
  const { workspaces, apex, session, viewerOf, admit } = ctx

  const themePost = Effect.fn("gateway.themePost")(function* (url: URL) {
    const request = yield* HttpServerRequest
    const { viewer } = yield* viewerOf(false, url.host)
    const from = request.headers["origin"]

    if (
      viewer === null ||
      from === undefined ||
      !sameHost(from, url.origin) ||
      request.headers["sec-fetch-site"] !== "same-origin"
    )
      return json({ error: "Open your OpenBelt page and sign in before changing its theme." }, 403)

    const body = yield* cappedBody(request, 2048)

    if (body.kind !== "read") return json({ error: "The theme choice is too large." }, 400)

    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(ThemeChange))(
      new TextDecoder().decode(body.bytes),
    )

    if (Option.isNone(decoded))
      return json({ error: "Choose System, Light or Dark from your person menu." }, 400)

    if (decoded.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload your OpenBelt page and choose the theme again." }, 403)

    return HttpServerResponse.setHeader(
      json({ theme: yield* apex.themeSet(viewer.email, decoded.value) }),
      "cache-control",
      "no-store",
    )
  })

  const pushAppRoute = Effect.fn("gateway.pushApp")(function* (
    workspace: Workspace,
    url: URL,
    pushApp: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, true, trace)

    if (refusal !== undefined) return refusal

    if (who.viewer === null) return json({ error: "Sign in to choose notifications.", trace }, 401)

    const posted = request.method === "POST"

    if (
      posted &&
      (crossOrigin(request.headers, url.origin) !== undefined ||
        request.headers["sec-fetch-site"] !== "same-origin")
    )
      return json({ error: "Choose notifications from the app's page.", trace }, 403)

    const body = posted ? yield* cappedBody(request, 256) : null

    const answer =
      body === null
        ? Option.some({ on: null })
        : body.kind === "read"
          ? Schema.decodeUnknownOption(Schema.fromJsonString(AppAnswer))(
              new TextDecoder().decode(body.bytes),
            )
          : Option.none()

    if (Option.isNone(answer))
      return json({ error: 'Send { "on": true } or { "on": false }.', trace }, 400)

    return yield* workspaces
      .getByName(workspace.id)
      .pushApp(who.viewer, decodeURIComponent(pushApp), answer.value.on)
      .pipe(
        Effect.map((state) =>
          HttpServerResponse.setHeader(json(state), "cache-control", "no-store"),
        ),
        Effect.catchTag("Refused", (e) => Effect.succeed(json({ error: e.message, trace }, 404))),
      )
  })

  const pushRoute = Effect.fn("gateway.push")(function* (
    workspace: Workspace,
    url: URL,
    path: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, true, trace)

    if (refusal !== undefined) return refusal

    if (who.viewer === null) return json({ error: "Sign in to turn notifications on.", trace }, 401)

    if (request.method === "GET")
      return HttpServerResponse.jsonUnsafe(
        { key: yield* workspaces.getByName(workspace.id).pushKey() },
        { headers: { "cache-control": "no-store" } },
      )

    if (
      (request.method !== "POST" && request.method !== "DELETE") ||
      crossOrigin(request.headers, url.origin) !== undefined ||
      request.headers["sec-fetch-site"] !== "same-origin"
    )
      return json({ error: "Turn notifications on from your OpenBelt page.", trace }, 403)

    const body = yield* cappedBody(request, 4096)

    const device =
      body.kind === "read"
        ? Schema.decodeUnknownOption(Schema.fromJsonString(PushSubscription))(
            new TextDecoder().decode(body.bytes),
          )
        : Option.none()

    if (Option.isNone(device))
      return json({ error: "Send the browser's push subscription.", trace }, 400)

    return yield* workspaces
      .getByName(workspace.id)
      .pushDevice(
        who.viewer,
        path === "/_push/status"
          ? "status"
          : request.method === "POST"
            ? "subscribe"
            : "unsubscribe",
        device.value,
      )
      .pipe(
        Effect.map((answer) =>
          HttpServerResponse.setHeader(json(answer), "cache-control", "no-store"),
        ),
        Effect.catchTag("Refused", (e) => Effect.succeed(json({ error: e.message, trace }, 400))),
      )
  })

  return {
    themePost,
    pushAppRoute,
    pushRoute,
  }
}
