import { cappedBody } from "../objects/app/index.ts"
import { launchUrl } from "@openbelt/model/hosts"
import { crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../lib/http.ts"
import { NetworkHost, secretNameProblem, type Viewer, type Workspace } from "@openbelt/model"
import { outcomePage, refusedPage, secretPage } from "../web/pages/index.ts"
import { type GatewayContext } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** What the page that sets a secret sends: the value, or null to remove it, and the hosts its link named. */
const SecretAsk = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    value: Schema.NullOr(Schema.String),
    hosts: Schema.optionalKey(Schema.Array(NetworkHost)),
  }),
)

/** The most a secret's form sends: the longest value (4000 characters, each up to 6 bytes as JSON), its hosts and its token. */
const SECRET_BODY = 32_768

const decodeHosts = Schema.decodeUnknownOption(Schema.Array(NetworkHost))

export const openGatewayPanelSecrets = (ctx: GatewayContext) => {
  const { apps, workspaces, session, viewerOf, admit } = ctx

  const secretShown = Effect.fn("gateway.secretShown")(function* (
    workspace: Workspace,
    url: URL,
    workspaceOrigin: string,
    at: { readonly app: string; readonly name: string },
    viewer: Viewer,
    trace: string,
  ) {
    const holder = workspaces.getByName(workspace.id)
    const panel = yield* holder.panelOf(at.app, viewer)

    const refuse = (title: string, message: string, status: number) =>
      htmlOf(
        refusedPage(title, message, trace, {
          href: "/",
          text: `Go to ${workspace.name}`,
        }),
        { status, headers: WORKSPACE_PAGE },
      )

    if (panel === null || panel.access === "none" || secretNameProblem(at.name) !== undefined)
      return refuse("No such secret", "There's no app there that you can see.", 404)

    if (panel.access !== "manage")
      return refuse(
        "Not yours to set",
        `Only the owner of ${at.app} or a workspace admin sets its secrets.`,
        403,
      )

    const named = url.searchParams.get("hosts")

    const asked =
      named === null ? null : Option.getOrNull(decodeHosts(named.split(",").filter(Boolean)))

    const target = apps.getByName(panel.record.id)
    const facts = yield* target.secretFacts(at.name, asked ?? undefined)
    const back = launchUrl(workspaceOrigin, at.app)

    if (url.searchParams.has("saved")) {
      const next = facts.unset[0]

      return htmlOf(
        outcomePage({
          ok: true,
          title: facts.set === null ? "Removed" : "Saved",
          message:
            facts.set === null
              ? `${at.app} no longer has this secret.`
              : "Your agent did not see the key. Tell it you are done.",
          action:
            next === undefined
              ? { label: `Open ${at.app}`, href: back }
              : { label: `Add ${next}`, href: `/secrets/${at.app}/${next}` },
        }),
        { headers: WORKSPACE_PAGE },
      )
    }

    // Not named by the app and with no value: nothing to set yet. One that still has a value gets the page, to remove it.
    if (facts.hosts === null && facts.set === null)
      return refuse(
        "Not ready for this secret",
        `${at.app} doesn't name ${at.name} yet. Ask your agent to list it in openbelt.json "secrets" and deploy, then open this link again.`,
        409,
      )

    const about = yield* holder.panelAbout(panel.record.id, panel.record.owner)

    const setter =
      facts.set === null ? null : yield* holder.panelAbout(panel.record.id, facts.set.by)

    return htmlOf(
      secretPage({
        app: at.app,
        name: at.name,
        by: about.ownerName,
        color: about.color,
        about: facts.about,
        hosts: facts.hosts,
        asked,
        set:
          facts.set === null
            ? null
            : {
                on: new Date(facts.set.at).toLocaleDateString("en", {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                }),
                by: setter?.ownerName ?? facts.set.by,
              },
        form: yield* session.formToken(viewer.email, url.host),
        back,
      }),
      { headers: WORKSPACE_PAGE },
    )
  })

  const secretSaved = Effect.fn("gateway.secretSaved")(function* (
    workspace: Workspace,
    url: URL,
    at: { readonly app: string; readonly name: string },
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        { error: `Set a secret from its page on ${url.host}, signed in.`, code: "denied", trace },
        403,
      )

    const body = yield* cappedBody(request, SECRET_BODY)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(SecretAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked) || secretNameProblem(at.name) !== undefined)
      return json({ error: "Reload the page and try again.", code: "invalid", trace }, 400)

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    const panel = yield* workspaces.getByName(workspace.id).panelOf(at.app, viewer)

    if (panel === null || panel.access !== "manage")
      return json(
        {
          error: `Only the owner of ${at.app} or a workspace admin sets its secrets.`,
          code: "denied",
          trace,
        },
        403,
      )

    return yield* apps
      .getByName(panel.record.id)
      .setSecret(at.name, asked.value.value, viewer.email, trace, asked.value.hosts)
      .pipe(
        // Where it goes, never what it is.
        Effect.map((done) =>
          json({ url: `/secrets/${at.app}/${at.name}?saved=1`, hosts: done.hosts, trace }),
        ),
        Effect.catchTags({
          Refused: (e) => Effect.succeed(json({ error: e.message, code: "invalid", trace }, 400)),
        }),
      )
  })

  const secretRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    at: { readonly app: string; readonly name: string },
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const who = yield* viewerOf(false, url.host)
    const posted = request.method === "POST"
    const refusal = yield* admit(workspace, who, posted, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer

    if (posted) return yield* secretSaved(workspace, url, at, viewer, trace)

    if (viewer === null)
      return HttpServerResponse.redirect(
        `/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
        { status: 303 },
      )

    return yield* secretShown(workspace, url, workspaceOrigin, at, viewer, trace)
  })

  return { secretRoute }
}
