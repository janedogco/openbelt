import { appIconSvg } from "@openbelt/model/app-icons"
import { parseEventsQuery } from "../activity/events.ts"
import { providerById } from "../connections/providers.ts"
import { cappedBody } from "../objects/app/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import { connectionLabel } from "../web/home/index.ts"
import { crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../lib/http.ts"
import { type Workspace } from "@openbelt/model"
import {
  AGENT_EVENT_SPLITS,
  agentPage,
  type AgentView,
  agentsPage,
  connectionPage,
  connectionsPage,
  type ConnectionsTab,
  connectionTokenPage,
  deniedPage,
  doneNotice,
  type Notice,
  outcomePage,
  refusedNotice,
  refusedPage,
} from "../web/pages/index.ts"
import {
  askOf,
  backTo,
  cardOf,
  type GatewayContext,
  PICK_ALL,
  PLATFORM_CALLBACK,
} from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const TokenAsk = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    whose: Schema.optionalKey(Schema.Literals(["me", "workspace"])),
    token: Schema.NullOr(Schema.String),
  }),
)

const TOKEN_BODY = 16_384

export const openGatewaySettingsAccount = (ctx: GatewayContext) => {
  const {
    workspaces,
    signingInAt,
    connectApps,
    session,
    baseOf,
    viewerOf,
    pageWhoOf,
    admit,
    topOf,
  } = ctx

  const settings = Effect.fn("gateway.settings")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    section: "connections" | "agents",
    notice: Notice | null,
    fields: Readonly<Record<string, string>>,
    trace: string,
    open: string | null = null,
    agentView: AgentView = { kind: "agent" },
  ) {
    const query = url.searchParams
    const pick = (name: string) => fields[name] ?? query.get(name)

    const agentQuery =
      section === "agents" && open !== null && agentView.kind === "activity"
        ? parseEventsQuery(
            (name) => (fields[name] ?? query.get(name) ?? "").trim(),
            AGENT_EVENT_SPLITS,
          )
        : null

    if (agentQuery !== null && Option.isNone(agentQuery))
      return htmlOf(
        refusedPage(
          "Invalid event filters",
          "Choose a result, chart split (app, tool or outcome) and range (24h or 7d) from the Activity page, and a page number from 0 to 110.",
          trace,
        ),
        { status: 400 },
      )

    const who = yield* pageWhoOf(workspace, url)
    const { viewer } = who
    const holder = workspaces.getByName(workspace.id)

    const ask =
      section === "connections"
        ? askOf(pick("connect"), pick("for") ?? query.get("app"), pick("env"))
        : null

    const back = backTo(pick("return"), workspaceOrigin)

    const name =
      section === "connections"
        ? (open ?? (fields["c"] === undefined || fields["c"] === "" ? null : fields["c"]))
        : null

    const asked = section === "connections" ? pick("tab") : null

    const [top, shown, workspaceTab, aiInfo, picks, agentEvts] = yield* Effect.all(
      [
        topOf(workspace, url, who),
        holder.account(workspace.name, viewer, ask, workspaceOrigin),
        section === "connections" && name === null && asked === "workspace" && viewer !== null
          ? holder.workspacePage(viewer, url.origin)
          : Effect.succeed(null),
        section === "connections" && name === null && viewer !== null
          ? platformPlugins.ai().connectInfo(workspace.id, viewer)
          : Effect.succeed({ ok: false as const }),
        section === "agents" && open !== null && viewer !== null
          ? holder.agentPicks(viewer.email, {
              q: "",
              yours: false,
              offset: 0,
              limit: PICK_ALL,
            })
          : Effect.succeed(null),
        section === "agents" &&
        open !== null &&
        viewer !== null &&
        agentQuery !== null &&
        Option.isSome(agentQuery)
          ? holder.agentEvents(viewer, open, agentQuery.value)
          : Effect.succeed(null),
      ],
      { concurrency: 6 },
    )

    const signedIn = query.get("signed_in")

    const said =
      notice ??
      (signedIn === null || !/^[a-z][a-z0-9-]{0,29}$/.test(signedIn)
        ? null
        : doneNotice(
            `${connectionLabel(signedIn)} is connected. Go back to your agent; you can close this tab.`,
          ))

    if (shown.kind === "refused" || viewer === null) {
      return htmlOf(
        deniedPage(
          workspace.name,
          top,
          viewer === null ? "Nobody is signed in" : `Not a member of ${workspace.name}`,
          (shown.kind === "refused" ? shown.message : null) ??
            `Settings are for whoever the workspace's front door (Tailscale) says you are, and it says nobody. Open ${workspaceOrigin}/settings from a device signed in to the workspace.`,
          trace,
        ),
        { status: 403, headers: WORKSPACE_PAGE },
      )
    }

    const formToken = top.sidebar?.form ?? (yield* session.formToken(viewer.email, url.host))

    if (section === "agents" && open !== null) {
      const made = agentPage(
        workspace.name,
        top,
        shown.page,
        open,
        agentView,
        (picks?.apps ?? []).map((a) => ({
          name: a.name,
          color: cardOf(a, false).color,
          icon: appIconSvg(a.icon),
          mine: a.owner === viewer.email,
        })),
        agentEvts,
        formToken,
        notice,
      )

      return htmlOf(made.html, { status: made.status, headers: WORKSPACE_PAGE })
    }

    if (section === "agents")
      return htmlOf(
        agentsPage(
          workspace.name,
          top,
          workspaceOrigin,
          signingInAt(workspace, url, workspaceOrigin),
          shown.page,
          formToken,
          notice,
        ),
        {
          headers: WORKSPACE_PAGE,
        },
      )

    const view =
      name === null ? undefined : shown.page.connections.find((v) => v.connection === name)

    if (name !== null && view === undefined)
      return htmlOf(
        connectionsPage(
          workspace.name,
          workspaceOrigin,
          top,
          shown.page,
          formToken,
          back,
          refusedNotice(`there's no connection "${name}" in ${workspace.name}`),
        ),
        { status: 404, headers: WORKSPACE_PAGE },
      )

    // The Workspace tab is an admin's: the workspace's connections come from its admin page, refused to anyone else.
    const tab: ConnectionsTab =
      asked === "workspace"
        ? workspaceTab !== null && workspaceTab.kind === "page"
          ? { kind: "workspace", data: workspaceTab.page }
          : { kind: "yours" }
        : asked === "browse" || asked === "apps" || asked === "needs" || asked === "ai"
          ? { kind: asked }
          : { kind: "yours" }

    const aiSummary = aiInfo.ok
      ? {
          personal: aiInfo.personal,
          workspace: aiInfo.workspace,
          apiKeyConfigured: aiInfo.apiKeyConfigured,
        }
      : null

    return htmlOf(
      view === undefined
        ? connectionsPage(
            workspace.name,
            workspaceOrigin,
            top,
            shown.page,
            formToken,
            back,
            said,
            notice === null && signedIn !== null && /^[a-z][a-z0-9-]{0,29}$/.test(signedIn)
              ? signedIn
              : null,
            pick("step") === "token" ? "token" : null,
            tab,
            { q: pick("q") ?? "", shown: Number(pick("shown") ?? "") || 0 },
            aiSummary,
          )
        : connectionPage(
            workspace.name,
            workspaceOrigin,
            top,
            shown.page,
            view,
            formToken,
            back,
            said,
            url.searchParams.get("scope"),
            yield* workspaces.getByName(workspace.id).recentUses(who.viewer, view.connection),
          ),
      { headers: WORKSPACE_PAGE },
    )
  })

  const signInReturned = Effect.fn("gateway.signInReturned")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) {
    const { viewer } = yield* viewerOf(false, url.host)

    const done = yield* workspaces.getByName(workspace.id).signInReturned(
      workspace.name,
      viewer,
      Object.fromEntries(url.searchParams),
      trace,
      workspaceOrigin,
      // Where it came back to, as the provider was told: an old name's host after a rename; the base host's callback for a
      // sign-in with OpenBelt's own app, which the base host sent on here.
      connectApps.family(PLATFORM_CALLBACK.exec(url.pathname)?.[1] ?? "") === undefined
        ? `${url.origin}${url.pathname}`
        : `${url.protocol}//${baseOf(url.hostname)}${url.port === "" ? "" : `:${url.port}`}${url.pathname}`,
    )

    if (done.ok) {
      const back =
        /^\/connections(\/[a-z0-9-]+)?(\?|$)/.test(done.back) && !done.back.includes("//")
          ? done.back
          : `/connections/${done.connection}`

      const there = new URL(back, workspaceOrigin)

      const app = done.allowed ? backTo(there.searchParams.get("return"), workspaceOrigin) : null

      if (app !== null)
        return HttpServerResponse.redirect(app, {
          status: 303,
          headers: { "cache-control": "no-store" },
        })

      there.searchParams.set("signed_in", done.connection)

      return HttpServerResponse.redirect(`${there.pathname}${there.search}`, {
        status: 303,
        headers: { "cache-control": "no-store" },
      })
    }

    const failed = yield* settings(
      workspace,
      workspaceOrigin,
      new URL("/connections", workspaceOrigin),
      "connections",
      refusedNotice(done.message),
      {},
      trace,
    )

    return HttpServerResponse.setStatus(failed, 400)
  })

  const connectNow = Effect.fn("gateway.connectNow")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    connection: string,
    trace: string,
  ) {
    const { viewer } = yield* viewerOf(false, url.host)

    const done = yield* workspaces.getByName(workspace.id).accountAction(
      workspace.name,
      viewer,
      "connect",
      {
        connection,
        whose: url.searchParams.get("for") === "workspace" ? "workspace" : "me",
        here: "",
        scope: url.searchParams.get("scope") ?? "",
      },
      trace,
      workspaceOrigin,
    )

    if (done.ok && done.go !== undefined)
      return HttpServerResponse.redirect(done.go, {
        status: 302,
        headers: { "cache-control": "no-store" },
      })

    const page = yield* settings(
      workspace,
      workspaceOrigin,
      new URL(`/connections/${connection}`, workspaceOrigin),
      "connections",
      done,
      {},
      trace,
      connection,
    )

    return HttpServerResponse.setStatus(page, 400)
  })

  const connectionTokenRoute = Effect.fn("gateway.connectionToken")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    connection: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const who = yield* viewerOf(false, url.host)
    const posted = request.method === "POST"
    const refusal = yield* admit(workspace, who, posted, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer

    const whose: "me" | "workspace" =
      url.searchParams.get("for") === "workspace" ? "workspace" : "me"

    if (posted) {
      const crossed = crossOrigin(request.headers, url.origin)

      if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
        return json(
          {
            error: `Set a connection token from its page on ${url.host}, signed in.`,
            code: "denied",
            trace,
          },
          403,
        )

      const body = yield* cappedBody(request, TOKEN_BODY)

      if (body.kind !== "read")
        return json({ error: "The request is too large.", code: "invalid", trace }, 400)

      const asked = Schema.decodeUnknownOption(TokenAsk)(new TextDecoder().decode(body.bytes))

      if (Option.isNone(asked))
        return json({ error: "Reload the page and try again.", code: "invalid", trace }, 400)

      if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
        return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

      const targetWhose = asked.value.whose ?? whose
      const action = asked.value.token === null ? "token/clear" : "token"

      const done = yield* workspaces.getByName(workspace.id).accountAction(
        workspace.name,
        viewer,
        action,
        {
          connection,
          whose: targetWhose,
          token: asked.value.token ?? "",
        },
        trace,
        workspaceOrigin,
      )

      if (!done.ok) return json({ error: done.message, code: "invalid", trace }, 400)

      const savedQuery = new URLSearchParams()

      if (targetWhose === "workspace") savedQuery.set("for", "workspace")

      savedQuery.set("saved", asked.value.token === null ? "removed" : "1")

      return json({
        url: `/connections/${connection}/token?${savedQuery.toString()}`,
        trace,
      })
    }

    if (viewer === null)
      return HttpServerResponse.redirect(
        `/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
        { status: 303 },
      )

    const refuse = (title: string, message: string, status: number) =>
      htmlOf(
        refusedPage(title, message, trace, {
          href: "/connections",
          text: "Go to Connections",
        }),
        { status, headers: WORKSPACE_PAGE },
      )

    const shown = yield* workspaces
      .getByName(workspace.id)
      .account(workspace.name, viewer, null, workspaceOrigin)

    if (shown.kind === "refused") return refuse("Not allowed", shown.message ?? "Not allowed.", 403)

    const view = shown.page.connections.find((v) => v.connection === connection)

    if (view === undefined)
      return refuse(
        "No such connection",
        `There's no connection "${connection}" in ${workspace.name}.`,
        404,
      )

    if (view.signIn === "oauth")
      return HttpServerResponse.redirect(
        `/connections/${connection}/connect${whose === "workspace" ? "?for=workspace" : ""}`,
        { status: 302, headers: { "cache-control": "no-store" } },
      )

    if (whose === "workspace" && shown.page.person.role !== "admin")
      return refuse(
        "Admin only",
        `Only a workspace admin can set the shared workspace API key for ${connectionLabel(connection)}.`,
        403,
      )

    if (whose === "workspace" && view.workspaceToken === "not used")
      return refuse(
        "Personal token only",
        `${connectionLabel(connection)} uses each person's own token rather than a shared workspace key.`,
        400,
      )

    if (whose === "me" && view.yourToken === "not used")
      return refuse(
        "Workspace token only",
        `${connectionLabel(connection)} uses the workspace's shared token rather than a personal token.`,
        400,
      )

    const label = connectionLabel(connection)
    const back = `/connections/${connection}`
    const saved = url.searchParams.get("saved")

    if (saved !== null) {
      const removed = saved === "removed"

      return htmlOf(
        outcomePage({
          ok: true,
          title: removed ? "Removed" : "Saved",
          message: removed
            ? `${label} no longer has this token.`
            : "Your agent did not see the token. Return to your agent and continue.",
          action: { label: `Open ${label}`, href: back },
        }),
        { headers: WORKSPACE_PAGE },
      )
    }

    const isSet = whose === "workspace" ? view.workspaceToken === "set" : view.yourToken === "set"
    const provider = view.provider === undefined ? undefined : providerById(view.provider)

    return htmlOf(
      connectionTokenPage({
        connection,
        label,
        workspaceName: workspace.name,
        whose,
        set: isSet,
        provider: view.provider,
        icon: shown.page.icons[connection],
        tokenAt: provider?.signIn === "token" ? provider.tokenAt : undefined,
        docs: provider?.docs,
        form: yield* session.formToken(viewer.email, url.host),
      }),
      { headers: WORKSPACE_PAGE },
    )
  })

  return {
    settings,
    signInReturned,
    connectNow,
    connectionTokenRoute,
  }
}
