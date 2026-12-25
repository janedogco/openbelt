import { cappedBody } from "../../../../objects/app/index.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import { hostProblem, launchUrl } from "@openbelt/model/hosts"
import { crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../../../../lib/http.ts"
import {
  AppName,
  appNameProblem,
  isSlug,
  type Viewer,
  type Workspace,
  WorkspaceName,
} from "@openbelt/model"
import { publicNameOf, publicUrl } from "../../../../lib/public.ts"
import { refusedPage } from "../../../../web/pages/index.ts"
import type { RemixGatewayDeps, RemixGatewayHandle } from "../../../contracts/remix.ts"
import { remixPage } from "./page.ts"
import { remixWorkspaces } from "./workspace-module.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const Ticket = Schema.String.check(Schema.isUUID())

const RemixAsk = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      form: Schema.String,
      from: Schema.String,
      action: Schema.Literals(["prepare", "cancel"]),
      ticket: Ticket,
    }),
    Schema.Struct({
      form: Schema.String,
      from: Schema.String,
      app: AppName,
      ticket: Schema.optional(Ticket),
    }),
  ]),
)

const decodeWorkspaceName = Schema.decodeUnknownOption(WorkspaceName)

export const openRemixGateway = (deps: RemixGatewayDeps): RemixGatewayHandle => {
  const { publicHost, workspaceNamed, viewerOf, admit, formToken } = deps

  /**
   * What `from` names as a remix's source, from workspace `workspace`: one of its own apps ("potluck"), or a public app by its
   * label on the public host ("potluck--acme"). Undefined for anything else.
   */
  const remixSourceOf = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    from: string,
  ) {
    const own = (app: string) => ({
      workspace: workspace.id,
      app,
      url: launchUrl(workspaceOrigin, app),
    })

    const named = publicNameOf(from)

    if (named === undefined) return isSlug(from) ? own(from) : undefined

    const asked = Option.getOrUndefined(decodeWorkspaceName(named.workspace))

    if (asked === undefined || !isSlug(named.app) || publicHost === "") return undefined

    const there = yield* workspaceNamed(asked)

    if (there.id === workspace.id) return own(named.app)

    return {
      workspace: there.id,
      app: named.app,
      url: publicUrl(workspaceOrigin, named.app, there.name, publicHost),
    }
  })

  /** GET /remix?from=<app or app--workspace>: what a remix would copy, and the button that makes it (remixPage). */
  const remixAsked = Effect.fn("gateway.remixAsked")(function* (
    workspace: Workspace,
    url: URL,
    workspaceOrigin: string,
    viewer: Viewer,
    trace: string,
  ) {
    const from = url.searchParams.get("from") ?? ""
    const source = yield* remixSourceOf(workspace, workspaceOrigin, from)

    const none = htmlOf(
      refusedPage(
        "Nothing to remix",
        "There's no app there that you can see. Open the app, then choose Remix from its name.",
        trace,
        { href: "/", text: `Go to ${workspace.name}` },
      ),
      { status: 404, headers: WORKSPACE_PAGE },
    )

    if (source === undefined) return none

    return yield* remixWorkspaces
      .getByName(workspace.id)
      .remixLook(source, viewer.email, workspace.name)
      .pipe(
        Effect.flatMap((look) =>
          Effect.map(formToken(viewer.email, url.host), (form) =>
            htmlOf(
              remixPage({
                app: source.app,
                from,
                back: source.url,
                host: new URL(workspaceOrigin).host,
                form,
                ...look,
              }),
              { headers: WORKSPACE_PAGE },
            ),
          ),
        ),
        // A refusal says why in its own words: one that can't be seen reads as one that isn't there (remixFound), and any other
        // (it has no live version yet) is about an app they can see.
        Effect.catchTags({
          Refused: (e) =>
            Effect.succeed(
              htmlOf(
                refusedPage(
                  `Can't remix ${source.app}`,
                  e.said ?? `${e.message.charAt(0).toUpperCase()}${e.message.slice(1)}.`,
                  trace,
                  { href: "/", text: `Go to ${workspace.name}` },
                ),
                { status: 409, headers: WORKSPACE_PAGE },
              ),
            ),
        }),
      )
  })

  const remixMade = Effect.fn("gateway.remixMade")(function* (
    workspace: Workspace,
    url: URL,
    workspaceOrigin: string,
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        {
          error: `Remix an app from its page on ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, 1024)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(RemixAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json(
        {
          error:
            "Give the remix a name of lowercase letters, digits and dashes, like potluck-remix.",
          code: "invalid",
          trace,
        },
        400,
      )

    if (asked.value.form !== (yield* formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    const workspaces = yield* WorkspaceDO
    const admission = yield* workspaces.getByName(workspace.id).admit(viewer)

    if (admission?.kind !== "member")
      return json(
        {
          error: "Only the workspace's people add apps to it.",
          code: "denied",
          trace,
        },
        403,
      )

    const source = yield* remixSourceOf(workspace, workspaceOrigin, asked.value.from)

    if ("action" in asked.value) {
      if (source === undefined) return json({ prepared: false })

      return yield* remixWorkspaces
        .getByName(workspace.id)
        .prepareRemix(source, viewer.email, asked.value.ticket, asked.value.action === "cancel")
        .pipe(
          Effect.map((prepared) => json({ prepared })),
          Effect.catchTag("Refused", () => Effect.succeed(json({ prepared: false }))),
        )
    }

    const name = asked.value.app
    const problem = appNameProblem(name) ?? hostProblem(name, workspace.name)

    if (problem !== undefined || source === undefined)
      return json(
        {
          error: problem ?? "There's no app there that you can see.",
          code: "invalid",
          trace,
        },
        400,
      )

    return yield* remixWorkspaces
      .getByName(workspace.id)
      .remix(
        source,
        name,
        { email: viewer.email, person: admission.person.id },
        // A person, on the page: they may make live what reaches outside, as on a deploy of their own.
        {
          origin: workspaceOrigin,
          workspaceName: workspace.name,
          reach: true,
          apps: "every",
          ticket: asked.value.ticket,
        },
        trace,
      )
      .pipe(
        Effect.map((made) =>
          json({
            app: name,
            url: `${workspaceOrigin}/d/${name}?_ob_remixed=${encodeURIComponent(made.needs.join(","))}`,
            ...made,
            trace,
          }),
        ),
        Effect.catchTags({
          Refused: (e) =>
            Effect.succeed(json({ error: e.said ?? e.message, code: "denied", trace }, 403)),
        }),
      )
  })

  const routeRemix = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (url.pathname !== "/remix") return undefined

    if (request.method !== "GET" && request.method !== "POST") return undefined

    const posted = url.pathname === "/remix" && request.method === "POST"
    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, posted, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer

    if (posted) return yield* remixMade(workspace, url, workspaceOrigin, viewer, trace)

    if (viewer === null)
      return HttpServerResponse.redirect(
        `/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
        { status: 303 },
      )

    return yield* remixAsked(workspace, url, workspaceOrigin, viewer, trace)
  })

  return { routeRemix }
}
