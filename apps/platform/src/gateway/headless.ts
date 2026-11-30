import { cappedBody } from "../objects/app/index.ts"
import { APP_OPEN_SCOPE, WORKSPACE_READ_SCOPE } from "../auth/oauth.ts"
import { COOKIE, sessionCookie } from "../auth/session.ts"
import { appOrigin, frameUrl } from "@openbelt/model/hosts"
import { bearer, json, localPath } from "../lib/http.ts"
import { AppName, appPath, type Workspace } from "@openbelt/model"
import { tokenRefusal } from "../people/index.ts"
import { cardOf, FRAME_SENT, type GatewayContext, sidebarItemOf } from "./context.ts"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const AppTicketAsk = Schema.fromJsonString(
  Schema.Struct({
    app: AppName,
    path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
    embed: Schema.optionalKey(Schema.Boolean),
  }),
)

const APP_TICKET_TTL_MS = 60_000

const WORKSPACE_LIST_LIMIT = 100

const WORKSPACE_SHELF = 6

const partitionedSessionCookie = (value: string, until: number) =>
  `${COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=None; Partitioned; Max-Age=${Math.max(0, Math.floor((until - Date.now()) / 1000))}`

const noFrameBounce = (res: HttpServerResponse.HttpServerResponse) =>
  HttpServerResponse.setCookieUnsafe(res, FRAME_SENT, "1", {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    maxAge: Duration.seconds(15),
  })

export const openGatewayHeadless = (ctx: GatewayContext) => {
  const { workspaces, signIn, studioEnabled, session, viewerOf, workspacePicker } = ctx

  const routeHeadless = Effect.fn("gateway.headless")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (request.headers["cookie"] !== undefined)
      return json(
        {
          error:
            "/_api/v1/* accepts Authorization: Bearer tokens only, not browser session cookies.",
          code: "unauthorized",
          trace,
        },
        401,
      )

    const tok = bearer(request.headers["authorization"])

    if (tok === undefined)
      return json(
        { error: "Authorization: Bearer <token> is required.", code: "unauthorized", trace },
        401,
      )

    const holder = workspaces.getByName(workspace.id)
    const checked = yield* holder.checkToken(tok)

    if (checked.kind !== "valid")
      return json(
        {
          error: tokenRefusal(workspace.name, checked) ?? "Invalid Bearer token.",
          code: "unauthorized",
          trace,
        },
        401,
      )

    if (path === "/_api/v1/workspace" && request.method === "GET") {
      if (!checked.scopes.includes(WORKSPACE_READ_SCOPE))
        return json(
          {
            error: `Reading workspace metadata requires a token granted the "${WORKSPACE_READ_SCOPE}" scope.`,
            code: "denied",
            trace,
          },
          403,
        )

      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100)

      const shown = yield* holder.gallery(
        { q, sort: "updated", offset: 0, limit: WORKSPACE_LIST_LIMIT },
        WORKSPACE_SHELF,
        checked.person.email,
        checked.apps,
      )

      const sb = shown.sidebar

      const apps = shown.apps.map((a) => {
        const card = cardOf(a, shown.admin || a.owner === checked.person.email)

        return {
          name: card.name,
          title: card.title,
          description: card.description,
          owner: card.owner,
          color: card.color,
          icon: card.icon,
          category: card.category,
          tags: card.tags,
          people: card.people,
          updated: card.updated,
          shot:
            card.shot === null
              ? null
              : `${appPath(card.name)}_shot?v=${encodeURIComponent(card.shot)}`,
          appOrigin: appOrigin(workspaceOrigin, card.name),
          frameUrl: frameUrl(workspaceOrigin, card.name),
        }
      })

      return HttpServerResponse.jsonUnsafe(
        {
          workspace: workspace.name,
          origin: workspaceOrigin,
          switcher: workspacePicker(workspace, url),
          icon: shown.icon,
          admin: shown.admin,
          studioEnabled: studioEnabled(workspace.name),
          person: {
            id: checked.person.id,
            email: checked.person.email,
            name: checked.person.name,
            role: checked.person.role,
          },
          scopes: checked.scopes,
          counts: sb.counts,
          apps,
          pinned: sb.pinned.map((a) => sidebarItemOf(a)),
          newest: sb.newest.map((r) => sidebarItemOf(r.app, r.time)),
          trace,
        },
        { headers: { "cache-control": "no-store" } },
      )
    }

    if (path === "/_api/v1/app-ticket" && request.method === "POST") {
      if (!checked.scopes.includes(APP_OPEN_SCOPE))
        return json(
          {
            error: `Minting an app browser ticket requires an OAuth token granted the "${APP_OPEN_SCOPE}" scope.`,
            code: "denied",
            trace,
          },
          403,
        )

      if (checked.level !== "all" || checked.apps !== "every" || checked.connections !== "level")
        return json(
          {
            error:
              "Minting an app browser ticket requires an OAuth grant with full workspace access (all apps, full access level, and unrestricted connections).",
            code: "denied",
            trace,
          },
          403,
        )

      const body = yield* cappedBody(request, 4096)

      if (body.kind !== "read")
        return json(
          { error: "Request body is too large or incomplete.", code: "invalid", trace },
          400,
        )

      const parsed = Schema.decodeUnknownOption(AppTicketAsk)(new TextDecoder().decode(body.bytes))

      if (Option.isNone(parsed))
        return json(
          {
            error: 'Send JSON like {"app": "<slug>", "path": "/", "embed": false}.',
            code: "invalid",
            trace,
          },
          400,
        )

      const { app: appName, path: askedPath, embed } = parsed.value
      const standing = yield* holder.appStanding(appName, checked.person.id, checked.apps)

      if (standing === null || !standing.reached || standing.standing === "none")
        return json(
          { error: `No access to app "${appName}" in ${workspace.name}.`, code: "denied", trace },
          403,
        )

      const targetOrigin = appOrigin(workspaceOrigin, appName)
      const targetHost = new URL(targetOrigin).host
      const to = localPath(askedPath ?? "/", targetOrigin)

      const made = yield* holder.headlessTicketMake({
        kind: "app_session",
        person: checked.person.id,
        email: checked.person.email,
        app: appName,
        host: targetHost,
        grantId: checked.credential,
        apps: checked.apps,
        embed: embed ?? false,
        ttlMs: APP_TICKET_TTL_MS,
      })

      return HttpServerResponse.jsonUnsafe(
        {
          app: appName,
          appOrigin: targetOrigin,
          url: `${targetOrigin}/_signin/app-ticket?t=${made.ticket}&to=${encodeURIComponent(to)}`,
          expiresInSeconds: Math.floor(APP_TICKET_TTL_MS / 1000),
          trace,
        },
        { headers: { "cache-control": "no-store" } },
      )
    }

    return json(
      { error: `No headless route for ${request.method} ${path}.`, code: "missing", trace },
      404,
    )
  })

  const appTicketRedeem = Effect.fn("gateway.appTicketRedeem")(function* (
    workspace: Workspace,
    own: string,
    url: URL,
    trace: string,
  ) {
    const ticket = url.searchParams.get("t") ?? ""
    const to = localPath(url.searchParams.get("to") ?? "/", url.origin)
    const existing = yield* viewerOf(false, url.host)

    const redeemed = yield* workspaces
      .getByName(workspace.id)
      .headlessTicketRedeemApp(ticket, own, url.host, existing.viewer?.email ?? null)

    if (redeemed.kind === "conflict")
      return json(
        {
          error:
            "This browser is already signed in as another account. Sign out before opening an app ticket for a different account.",
          code: "conflict",
          trace,
        },
        409,
      )

    if (redeemed.kind === "already_signed_in")
      return noFrameBounce(
        HttpServerResponse.redirect(to, {
          status: 303,
          headers: { "cache-control": "no-store" },
        }),
      )

    if (redeemed.kind !== "signed_in")
      return json(
        { error: "App ticket expired, invalid, or already used.", code: "denied", trace },
        401,
      )

    if (signIn !== "email")
      return noFrameBounce(
        HttpServerResponse.redirect(to, {
          status: 303,
          headers: { "cache-control": "no-store" },
        }),
      )

    const sealed = yield* session.seal({
      kind: "person",
      session: redeemed.session,
      host: url.host,
      until: redeemed.until,
    })

    return noFrameBounce(
      HttpServerResponse.redirect(to, {
        status: 303,
        headers: {
          "cache-control": "no-store",
          "set-cookie": redeemed.embed
            ? partitionedSessionCookie(sealed, redeemed.until)
            : sessionCookie(sealed, redeemed.until),
        },
      }),
    )
  })

  return { routeHeadless, appTicketRedeem }
}
