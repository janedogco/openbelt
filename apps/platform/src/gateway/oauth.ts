import { cappedBody } from "../objects/app/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import {
  basicOf,
  decodeAuthorize,
  fieldsOf,
  htmlOf,
  isAllowedHeadlessRedirect,
  sameHost,
  withOAuthCors,
  WORKSPACE_PAGE,
} from "../lib/http.ts"
import { heldFromForm, type Json, type Workspace } from "@openbelt/model"
import {
  APP_OPEN_SCOPE,
  type AuthorizeRequest,
  DEVICE_GRANT,
  hasHeadlessScope,
  metadataOf,
  scopesOf,
} from "../auth/oauth.ts"
import { consentPage, refusedPage } from "../web/pages/index.ts"
import { type GatewayContext } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"

export const OAUTH_ROUTE =
  /^\/(\.well-known\/oauth-protected-resource(\/mcp(\/directory)?)?|\.well-known\/oauth-authorization-server|_oauth\/(authorize|token|register|revoke|device|device_authorization))$/

export const openGatewayOAuth = (ctx: GatewayContext) => {
  const { workspaces, session, hereOf, workspaceAt, viewerOf, headlessOrigins } = ctx

  const ourResource = Effect.fnUntraced(function* (workspace: Workspace, resource: string) {
    if (!URL.canParse(resource)) return false

    const named = new URL(resource)
    const there = hereOf(named.hostname)
    const cleanPath = named.pathname.replace(/\/$/, "")

    return (
      there !== undefined &&
      there.place.kind === "workspace" &&
      (cleanPath === "" || cleanPath === "/mcp" || cleanPath === "/mcp/directory") &&
      (yield* workspaceAt(there)).id === workspace.id
    )
  })

  const oauthRoute = Effect.fn("gateway.oauth")(function* (
    workspace: Workspace,
    url: URL,
    route: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const origin = url.origin
    const mcpPath = route.endsWith("/mcp/directory") ? "/mcp/directory" : "/mcp"

    const metadata = metadataOf(
      origin,
      workspace.name,
      mcpPath,
      platformPlugins.oauthDevices().enabled,
    )

    const cors = withOAuthCors

    const oauthJson = (body: Readonly<Record<string, Json>>, status = 200) =>
      cors(
        HttpServerResponse.jsonUnsafe(body, {
          status,
          headers: { "cache-control": "no-store", pragma: "no-cache" },
        }),
      )

    if (request.method === "OPTIONS") return cors(HttpServerResponse.empty({ status: 204 }))

    if (route.startsWith(".well-known/")) {
      if (request.method !== "GET") return oauthJson({ error: "GET it" }, 405)

      return oauthJson(
        route === ".well-known/oauth-authorization-server" ? metadata.server : metadata.resource,
      )
    }

    if (route === "_oauth/authorize") return yield* authorize(workspace, url, trace)

    if (route === "_oauth/device") {
      const kept = workspaces.getByName(workspace.id)

      const answer = yield* platformPlugins.oauthDevices().routeDevice(url, {
        find: (typed, issuer) => kept.oauthDeviceFind(typed, issuer),
        done: (state, outcome) => kept.oauthDeviceDone(state, outcome),
      })

      return answer ?? HttpServerResponse.text("Not found.\n", { status: 404 })
    }

    if (request.method !== "POST")
      return oauthJson({ error: "invalid_request", error_description: `POST /${route}` }, 405)

    const body = yield* cappedBody(request, 20_000)

    if (body.kind !== "read")
      return oauthJson(
        { error: "invalid_request", error_description: "the body is over 20 KB, or cut off" },
        400,
      )

    const text = new TextDecoder().decode(body.bytes)

    if (route === "_oauth/register") {
      const made = yield* workspaces.getByName(workspace.id).oauthRegister(text)

      yield* Effect.logInfo(
        made.ok
          ? `oauth: a client registered (${made.id}, ${made.name})`
          : `oauth: a registration was refused: ${made.description}`,
      ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

      return made.ok
        ? oauthJson(made.body, 201)
        : oauthJson({ error: made.error, error_description: made.description }, made.status)
    }

    const fields = fieldsOf(text, request.headers["content-type"])
    const basic = basicOf(request.headers["authorization"])

    if (route === "_oauth/revoke") {
      const out = yield* workspaces
        .getByName(workspace.id)
        .oauthRevoke(fields["token"] ?? "", basic?.id ?? fields["client_id"] ?? "")

      if (out)
        yield* Effect.logInfo("oauth: a client signed itself out").pipe(
          Effect.annotateLogs({ trace, workspace: workspace.id }),
        )

      return cors(HttpServerResponse.empty({ status: 200 }))
    }

    if (route === "_oauth/device_authorization") {
      if (!platformPlugins.oauthDevices().enabled)
        return oauthJson(
          {
            error: "unsupported_grant_type",
            error_description: "OAuth device authorization is disabled on this server.",
          },
          404,
        )

      const started = yield* workspaces
        .getByName(workspace.id)
        .oauthDeviceStart(fields, basic, origin)

      yield* Effect.logInfo(
        started.status === 200
          ? `oauth: a device sign-in started (client ${basic?.id ?? fields["client_id"] ?? ""})`
          : `oauth: a device sign-in was refused: ${JSON.stringify(started.body["error_description"])}`,
      ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

      return oauthJson(started.body, started.status)
    }

    const resource = fields["resource"]

    if (resource !== undefined && !(yield* ourResource(workspace, resource)))
      return oauthJson(
        {
          error: "invalid_target",
          error_description: `${resource} isn't this workspace's MCP server: tokens here are for ${origin}/mcp only`,
        },
        400,
      )

    if (fields["grant_type"] === DEVICE_GRANT && !platformPlugins.oauthDevices().enabled)
      return oauthJson(
        {
          error: "unsupported_grant_type",
          error_description: "OAuth device authorization is disabled on this server.",
        },
        400,
      )

    const answer = yield* workspaces.getByName(workspace.id).oauthToken(fields, basic, origin)

    yield* Effect.logInfo(
      answer.status === 200
        ? `oauth: tokens for ${fields["grant_type"] ?? ""} (client ${basic?.id ?? fields["client_id"] ?? ""})`
        : `oauth: token refused: ${JSON.stringify(answer.body["error_description"])}`,
    ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

    return oauthJson(answer.body, answer.status)
  })

  const authorize = Effect.fn("gateway.authorize")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    const page = (title: string, message: string, status: number) =>
      htmlOf(refusedPage(title, message, trace), { status, headers: WORKSPACE_PAGE })

    const { viewer } = yield* viewerOf(false, url.host)

    const answer = (
      next:
        | { readonly kind: "page"; readonly title: string; readonly message: string }
        | { readonly kind: "refused"; readonly message: string }
        | { readonly kind: "redirect"; readonly location: string },
    ) =>
      Match.value(next).pipe(
        Match.when({ kind: "page" }, (p) => page(p.title, p.message, 400)),
        Match.when({ kind: "refused" }, (r) => page("Can't sign in an agent", r.message, 403)),
        Match.when({ kind: "redirect" }, (r) =>
          HttpServerResponse.redirect(r.location, {
            status: request.method === "POST" ? 303 : 302,
            headers: { "cache-control": "no-store" },
          }),
        ),
        Match.exhaustive,
      )

    if (request.method === "POST") {
      const from = request.headers["origin"]

      if (
        request.headers["sec-fetch-site"] !== "same-origin" ||
        from === undefined ||
        !sameHost(from, url.origin)
      )
        return page(
          "Refused",
          "This choice didn't come from OpenBelt's own sign-in page, so nothing was allowed. Start again from your agent.",
          403,
        )

      // Some apps sends the picked apps' names: a few thousand fit.
      const form = yield* cappedBody(request, 400_000)

      if (form.kind !== "read") return page("Refused", "The form is over 400 KB.", 400)

      const fields = Object.fromEntries(new URLSearchParams(new TextDecoder().decode(form.bytes)))

      if (viewer === null || fields["form"] !== (yield* session.formToken(viewer.email, url.host)))
        return page(
          "Refused",
          "This page's form token isn't yours (it was opened by someone else, or before you signed in): start again from your agent.",
          403,
        )

      const allow = fields["decision"] === "allow"

      // What the person chose on the page (dials.ts); a form without the choices changes nothing: the defaults, or what the
      // agent's last sign-in held.
      const chosen =
        allow && (fields["level"] !== undefined || fields["apps"] !== undefined)
          ? yield* heldFromForm({
              level: fields["level"] ?? "",
              apps: fields["apps"] ?? "",
              picked: fields["picked"] ?? "",
            }).pipe(Effect.orElseSucceed(() => null))
          : undefined

      if (chosen === null)
        return page(
          "Can't sign in an agent",
          "Pick what the agent can do and which apps, then allow it again.",
          400,
        )

      return answer(
        yield* workspaces
          .getByName(workspace.id)
          .oauthDecide(
            workspace.name,
            fields["handle"] ?? "",
            url.origin,
            viewer,
            allow ? "allow" : "deny",
            chosen,
          ),
      )
    }

    if (request.method !== "GET")
      return page("Not here", "GET this page, from your agent's sign-in link.", 405)

    const decoded = decodeAuthorize(Object.fromEntries(url.searchParams))

    if (Option.isNone(decoded))
      return page(
        "Can't sign in",
        "This sign-in link is malformed: start again from your agent.",
        400,
      )

    const q = decoded.value

    const asked: AuthorizeRequest = {
      responseType: q.response_type ?? "",
      clientId: q.client_id ?? "",
      redirectUri: q.redirect_uri ?? "",
      state: q.state,
      scope: q.scope,
      challenge: q.code_challenge ?? "",
      challengeMethod: q.code_challenge_method ?? "",
      resource:
        q.resource === undefined
          ? undefined
          : { url: q.resource, ours: yield* ourResource(workspace, q.resource) },
    }

    if (
      hasHeadlessScope(asked.scope) &&
      !isAllowedHeadlessRedirect(asked.redirectUri, headlessOrigins)
    )
      return page(
        "Frontend not allowed",
        "This frontend isn't on this OpenBelt's allowlist for workspace, Studio, or app access.",
        403,
      )

    const dest = request.headers["sec-fetch-dest"]

    const next = yield* workspaces
      .getByName(workspace.id)
      .oauthAuthorize(
        workspace.name,
        asked,
        url.origin,
        viewer,
        dest === undefined || dest === "document",
      )

    if (next.kind !== "consent") return answer(next)

    if (viewer === null) return page("Can't sign in an agent", "Nobody is signed in.", 403)

    return htmlOf(
      consentPage({
        workspace: workspace.name,
        client: { id: next.client.id, name: next.client.name, kind: next.client.kind },
        redirectHost: next.redirectHost,
        userCode: next.userCode,
        person: next.person,
        fields: { handle: next.handle },
        formToken: yield* session.formToken(viewer.email, url.host),
        chosen: next.chosen,
        counts: next.counts,
        appOpen: scopesOf(next.scope).includes(APP_OPEN_SCOPE),
      }),
      { headers: WORKSPACE_PAGE },
    )
  })

  /** A new server's claim link (claims.ts): an email typed here becomes the workspace's admin, signed in on this host. */

  return {
    oauthRoute,
  }
}
