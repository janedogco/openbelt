import { appIconSvg } from "@openbelt/model/app-icons"
import { parseEventsQuery } from "../activity/events.ts"
import { connectionLabel } from "../web/home/index.ts"
import { htmlOf, WORKSPACE_PAGE } from "../lib/http.ts"
import { type Workspace } from "@openbelt/model"
import {
  AGENT_EVENT_SPLITS,
  agentPage,
  type AgentView,
  agentsPage,
  connectionPage,
  connectionsPage,
  type ConnectionsTab,
  deniedPage,
  doneNotice,
  type Notice,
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
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"

export const openGatewaySettingsAccount = (ctx: GatewayContext) => {
  const { workspaces, signingInAt, connectApps, session, baseOf, viewerOf, pageWhoOf, topOf } = ctx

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
    const who = yield* pageWhoOf(workspace, url)
    const { viewer } = who
    const top = yield* topOf(workspace, url, who)
    const query = url.searchParams
    const pick = (name: string) => fields[name] ?? query.get(name)

    const ask =
      section === "connections"
        ? askOf(pick("connect"), pick("for") ?? query.get("app"), pick("env"))
        : null

    const back = backTo(pick("return"), workspaceOrigin)

    const shown = yield* workspaces
      .getByName(workspace.id)
      .account(workspace.name, viewer, ask, workspaceOrigin)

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

    const formToken = yield* session.formToken(viewer.email, url.host)

    if (section === "agents" && open !== null) {
      const holder = workspaces.getByName(workspace.id)

      const agentQuery =
        agentView.kind === "activity"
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

      const picks = yield* holder.agentPicks(viewer.email, {
        q: "",
        yours: false,
        offset: 0,
        limit: PICK_ALL,
      })

      const made = agentPage(
        workspace.name,
        top,
        shown.page,
        open,
        agentView,
        picks.apps.map((a) => ({
          name: a.name,
          color: cardOf(a, false).color,
          icon: appIconSvg(a.icon),
          mine: a.owner === viewer.email,
        })),
        agentQuery !== null && Option.isSome(agentQuery)
          ? yield* holder.agentEvents(viewer, open, agentQuery.value)
          : null,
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

    const name = open ?? (fields["c"] === undefined || fields["c"] === "" ? null : fields["c"])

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

    const asked = pick("tab")

    // The Workspace tab is an admin's: the workspace's connections come from its admin page, refused to anyone else.
    const tab: ConnectionsTab =
      asked === "workspace"
        ? yield* Effect.map(
            workspaces.getByName(workspace.id).workspacePage(viewer, url.origin),
            (w): ConnectionsTab =>
              w.kind === "page" ? { kind: "workspace", data: w.page } : { kind: "yours" },
          )
        : asked === "browse" || asked === "apps" || asked === "needs" || asked === "ai"
          ? { kind: asked }
          : { kind: "yours" }

    const aiInfo =
      view === undefined
        ? yield* workspaces.getByName(workspace.id).aiConnectInfo(viewer)
        : { ok: false as const }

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

  return {
    settings,
    signInReturned,
    connectNow,
  }
}
