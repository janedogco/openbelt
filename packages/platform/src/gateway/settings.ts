import { cappedBody, CUT_OFF } from "../app.ts"
import { appIconSvg } from "../app-icons.ts"
import { EventsQuery } from "../events.ts"
import { connectionLabel } from "../home.ts"
import { crossOrigin, htmlOf, json, sameHost, WORKSPACE_PAGE } from "../http.ts"
import {
  actionPath,
  emailOf,
  isAdminAction,
  SettingsAction,
  ThemeChange,
  type Viewer,
  type Want,
  type Workspace,
} from "../model.ts"
import { clientDocument } from "../oauth-client.ts"
import { AppAnswer, PushSubscription } from "../push.ts"
import {
  agentPage,
  type AgentView,
  agentsPage,
  aiConnectPage as aiConnectHtml,
  billingPage,
  connectionPage,
  connectionsPage,
  type ConnectionsTab,
  deniedPage,
  devicesSettingsPage,
  doneNotice,
  eventsPage,
  groupPage,
  isConnectionsPage,
  MEMBERS_PAGE,
  type Notice,
  pageAfter,
  personPage,
  refusedNotice,
  refusedPage,
  requestPage,
  requestsPage,
  Section,
  settingsHomePage,
  viewAsGroups,
  type WorkspacePage,
  workspacePageAt,
  workspaceSettingsPage,
} from "../settings.ts"
import {
  adminsOnly,
  askOf,
  backTo,
  cardOf,
  CLEARED_VIEW_AS_COOKIE,
  type GatewayContext,
  iconResponse,
  PICK_ALL,
  PLATFORM_CALLBACK,
  safeAiReturn,
  viewAsCookie,
} from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const decodeAction = Schema.decodeUnknownOption(SettingsAction)

const decodeFormText = Schema.decodeUnknownOption(Schema.String)

const multipartFields = (bytes: Uint8Array<ArrayBuffer>, contentType: string) =>
  Effect.promise(async () => {
    const parsed = await new Response(bytes, { headers: { "content-type": contentType } })
      .formData()
      .catch(() => new FormData())

    const fields: Record<string, string> = {}
    let file: File | undefined

    parsed.forEach((value, key) => {
      if (value instanceof File) file = value
      else fields[key] = Option.getOrElse(decodeFormText(value), () => "")
    })

    if (file !== undefined) {
      fields["type"] = file.type
      fields["base64"] = new Uint8Array(await file.arrayBuffer()).toBase64()
    }

    return fields
  })

/** A settings change sent from somewhere other than this workspace's own pages (another origin, or a script without its headers). */
const NOT_FROM_HERE = "This change didn't come from one of this workspace's pages."

const decodeSection = Schema.decodeUnknownOption(Section)

export const openGatewaySettings = (ctx: GatewayContext) => {
  const {
    workspaces,
    apex,
    signingInAt,
    connectApps,
    session,
    baseOf,
    names,
    viewerOf,
    pageWhoOf,
    admit,
    topOf,
  } = ctx

  const viewAsPost = Effect.fn("gateway.viewAsPost")(function* (
    workspace: Workspace,
    url: URL,
    stop: boolean,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const from = request.headers["origin"]

    /** Nothing changed: `why` in full for the log, `said` in a line for the person. */
    const refuse = (why: string, said: string) =>
      Effect.logWarning(`refused View as: ${why}`).pipe(
        Effect.annotateLogs({ trace, workspace: workspace.id }),
        Effect.andThen(topOf(workspace, url, { viewer: null, session: null })),
        Effect.map((top) =>
          htmlOf(deniedPage(workspace.name, top, "Nothing changed", said, trace), {
            status: 403,
            headers: WORKSPACE_PAGE,
          }),
        ),
      )

    if (
      request.headers["sec-fetch-site"] !== "same-origin" ||
      from === undefined ||
      !sameHost(from, url.origin)
    )
      return yield* refuse("it didn't come from a page of this workspace", NOT_FROM_HERE)

    const body = yield* cappedBody(request, 4_000)

    if (body.kind !== "read")
      return yield* refuse(
        "the form is too big or was cut off",
        "That didn't arrive whole. Try again.",
      )

    const fields = new URLSearchParams(new TextDecoder().decode(body.bytes))
    const { viewer } = yield* viewerOf(false, url.host)

    if (viewer === null) return yield* refuse("nobody is signed in", "Sign in to use View as.")

    if (fields.get("form") !== (yield* session.formToken(viewer.email, url.host)))
      return yield* refuse(
        "the form token isn't the one this session gives",
        "This page is out of date. Reload it and try again.",
      )

    const asked = fields.get("return") ?? ""
    const back = asked.startsWith("/") && !asked.startsWith("//") ? asked : "/"

    if (stop)
      return HttpServerResponse.redirect(back, {
        status: 303,
        headers: { "cache-control": "no-store", "set-cookie": CLEARED_VIEW_AS_COOKIE },
      })

    const email = emailOf(fields.get("email") ?? "")

    const as =
      email === undefined
        ? null
        : yield* workspaces.getByName(workspace.id).viewingAs(viewer, email)

    if (as === null)
      return yield* refuse(
        `only an admin can View as, and only someone in ${workspace.name}`,
        `Only an admin can View as, and only someone in ${workspace.name}.`,
      )

    yield* Effect.logInfo(`${viewer.email} views ${workspace.name} as ${as.email}`).pipe(
      Effect.annotateLogs({ trace, workspace: workspace.id }),
    )

    // A member's pages: where they are, if they can open it; else Connections, their first.
    const theirs = /^\/(connections(\/|$)|agents(\/|$)|$|\?)/.test(back) ? back : "/connections"

    return HttpServerResponse.redirect(theirs, {
      status: 303,
      headers: { "cache-control": "no-store", "set-cookie": viewAsCookie(as.email) },
    })
  })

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
        agentView.kind === "activity" ? yield* holder.agentUses(viewer, open) : [],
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
        : asked === "browse" || asked === "needs"
          ? { kind: asked }
          : { kind: "yours" }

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

  const settingsPost = Effect.fn("gateway.settingsPost")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    action: string,
    adminOnly: boolean,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const fetched = request.headers["sec-fetch-site"]
    const from = request.headers["origin"]

    /** Nothing changed: `why` in full for the log (and its trace), `said` in a line for the person. */
    const refuse = (why: string, viewer: Viewer | null, said: string) =>
      Effect.logWarning(`refused POST ${url.pathname}: ${why}`).pipe(
        Effect.annotateLogs({ trace, workspace: workspace.id }),
        Effect.andThen(topOf(workspace, url, { viewer, session: null })),
        Effect.map((top) =>
          htmlOf(deniedPage(workspace.name, top, "Nothing changed", said, trace), {
            status: 403,
            headers: WORKSPACE_PAGE,
          }),
        ),
      )

    if (fetched !== "same-origin")
      return yield* refuse(
        `it came from ${fetched === undefined ? "no page (no Sec-Fetch-Site)" : `a page with Sec-Fetch-Site: ${fetched}`}${from === undefined ? "" : ` (${from})`}`,
        null,
        NOT_FROM_HERE,
      )

    if (from === undefined || !sameHost(from, url.origin))
      return yield* refuse(
        `its Origin is ${from ?? "missing"}, not ${url.origin}`,
        null,
        NOT_FROM_HERE,
      )

    // Viewing as someone exactly when the pages are (pageWhoOf, its band): a cookie that names nobody here, or a member's, does nothing.
    if ((yield* pageWhoOf(workspace, url)).band !== undefined)
      return yield* refuse(
        "the browser is viewing the workspace as someone else (View as)",
        null,
        "You're viewing as someone else. Leave View as to make changes.",
      )

    const asked = decodeAction(action)

    if (Option.isNone(asked))
      return yield* refuse(
        `there's no settings action "${action}"`,
        null,
        "There's no such change.",
      )

    if (isAdminAction(asked.value) !== adminOnly)
      return yield* refuse(
        `"${action}" is posted to ${actionPath(asked.value)}`,
        null,
        "Reload the page and try again.",
      )

    const limit =
      asked.value === "connections/icon" || asked.value === "avatar" || asked.value === "icon"
        ? 1_000_000
        : 20_000

    const form = yield* cappedBody(request, limit)

    if (form.kind === "over")
      return yield* refuse(
        `the form is over ${limit / 1000} KB`,
        null,
        `That's too big: the most is ${limit / 1000} KB.`,
      )

    if (form.kind === "cut")
      return yield* refuse(CUT_OFF, null, "The change didn't arrive whole. Try again.")

    const contentType = request.headers["content-type"] ?? ""

    const fields = contentType.startsWith("multipart/form-data")
      ? yield* multipartFields(form.bytes, contentType)
      : Object.fromEntries(new URLSearchParams(new TextDecoder().decode(form.bytes)))

    const { viewer } = yield* viewerOf(false, url.host)

    if (viewer === null)
      return yield* refuse("nobody is signed in", null, "Sign in to make changes.")

    if (fields["form"] !== (yield* session.formToken(viewer.email, url.host)))
      return yield* refuse(
        "the form token isn't the one this session gives",
        viewer,
        "This page is out of date. Reload it and try again.",
      )

    const { form: _, ...rest } = fields

    const done = yield* workspaces
      .getByName(workspace.id)
      .accountAction(workspace.name, viewer, asked.value, rest, trace, workspaceOrigin)

    // Renamed: this process knows the new name at once (the others within DIRECTORY_FRESH_MS), for the page it goes on to.
    if (asked.value === "rename" && done.ok) yield* names.reread()

    if (!done.ok) {
      yield* Effect.logInfo(`${viewer.email}: settings ${action} refused: ${done.message}`).pipe(
        Effect.annotateLogs({ trace, workspace: workspace.id }),
      )
    }

    const back = backTo(rest["return"], workspaceOrigin)

    if (done.ok && done.go !== undefined)
      return HttpServerResponse.redirect(done.go, {
        status: 303,
        headers: { "cache-control": "no-store" },
      })

    if (asked.value === "allow" && done.ok && back !== null)
      return HttpServerResponse.redirect(back, {
        status: 303,
        headers: { "cache-control": "no-store" },
      })

    const after = pageAfter(asked.value, rest, done.ok)

    // A change made on an agent's page shows that page again; a sign-out goes back to the list.
    const agent = asked.value === "signins/change" ? (rest["id"] ?? null) : null

    if (after === "workspace-connections")
      return yield* settings(
        workspace,
        workspaceOrigin,
        url,
        "connections",
        done,
        { tab: "workspace" },
        trace,
      )

    return after === "connections" || after === "agents"
      ? yield* settings(workspace, workspaceOrigin, url, after, done, rest, trace, agent)
      : yield* workspaceSettings(workspace, url, after, done, trace, rest)
  })

  /** Settings (/settings): who you are, the workspace's pages you may open, the theme, Sign out. */
  const settingsHome = Effect.fn("gateway.settingsHome")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const who = yield* pageWhoOf(workspace, url)
    const refusal = yield* admit(workspace, who, false, trace)

    if (refusal !== undefined) return refusal

    const holder = workspaces.getByName(workspace.id)
    const admission = yield* holder.admit(who.viewer)
    const aiInfo = yield* holder.aiConnectInfo(who.viewer)

    return htmlOf(
      settingsHomePage(
        workspace.name,
        yield* topOf(workspace, url, who),
        admission.kind === "member" && admission.person.role === "admin",
        who.viewer === null || admission.kind !== "member"
          ? null
          : {
              formToken: yield* session.formToken(who.viewer.email, url.host),
              role: admission.person.role,
              groups: admission.person.groups,
            },
        aiInfo.ok
          ? {
              connected: aiInfo.connected,
              chatgptEmail: aiInfo.chatgptEmail,
              apiKeyConfigured: aiInfo.apiKeyConfigured,
            }
          : null,
      ),
      { headers: WORKSPACE_PAGE },
    )
  })

  /** Settings › Devices (/settings/devices): the viewer's computers that run OpenBelt Desktop and their apps. */
  const settingsDevices = Effect.fn("gateway.settingsDevices")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const who = yield* pageWhoOf(workspace, url)
    const refusal = yield* admit(workspace, who, false, trace)

    if (refusal !== undefined) return refusal

    const holder = workspaces.getByName(workspace.id)
    const admission = yield* holder.admit(who.viewer)

    if (who.viewer === null || admission.kind !== "member")
      return HttpServerResponse.redirect("/settings", { status: 302 })

    const got = yield* holder.devicesPage(who.viewer.email)

    return htmlOf(
      devicesSettingsPage(
        workspace.name,
        yield* topOf(workspace, url, who),
        admission.person.role === "admin",
        {
          formToken: yield* session.formToken(who.viewer.email, url.host),
          devices: got.devices,
          apps: got.apps.map((a) => {
            const c = cardOf(a, false)

            return { name: c.name, color: c.color, icon: c.icon }
          }),
        },
      ),
      { headers: { ...WORKSPACE_PAGE, "cache-control": "no-store" } },
    )
  })

  const workspaceSettings = Effect.fn("gateway.workspaceSettings")(function* (
    workspace: Workspace,
    url: URL,
    page: WorkspacePage,
    notice: Notice | null,
    trace: string,
    fields: Readonly<Record<string, string>> = {},
  ) {
    if (page.kind === "events") return yield* events(workspace, url, trace, notice, fields)

    if (page.kind === "requests") return yield* requests(workspace, url, trace, notice)

    if (page.kind === "request")
      return yield* review(workspace, url, page.connection, page.want, trace, notice)

    if (page.kind === "billing") return yield* billingView(workspace, url, trace, notice)

    const who = yield* pageWhoOf(workspace, url)
    const { viewer } = who
    const top = yield* topOf(workspace, url, who)
    const shown = yield* workspaces.getByName(workspace.id).workspacePage(viewer, url.origin)

    if (isConnectionsPage(page) && shown.kind === "refused")
      return HttpServerResponse.redirect("/connections", {
        status: 302,
        headers: { "cache-control": "no-store" },
      })

    if (shown.kind === "refused" || viewer === null)
      return adminsOnly(
        workspace.name,
        top,
        "People and Groups",
        shown.kind === "refused" ? shown.admins : [],
        trace,
      )

    const formToken = yield* session.formToken(viewer.email, url.host)

    if (page.kind === "group") {
      // A group's people come from the group, a page of them at a time, so a group of thousands lists as fast as one of three.
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200)
      const asked = Math.floor(Number(url.searchParams.get("shown")))
      const many = Math.min(Math.max(Number.isFinite(asked) ? asked : 0, MEMBERS_PAGE), 10_000)

      const found = (yield* workspaces
        .getByName(workspace.id)
        .groupMembers(viewer, page.name, q, many)) ?? { people: [], matching: 0 }

      return htmlOf(
        groupPage(workspace.name, top, shown.page, page.name, formToken, notice, { q, ...found }),
        {
          status: shown.page.groups.some((g) => g.name === page.name) ? 200 : 404,
          headers: WORKSPACE_PAGE,
        },
      )
    }

    const made =
      page.kind === "person"
        ? personPage(
            workspace.name,
            top,
            shown.page,
            page.email,
            yield* workspaces.getByName(workspace.id).personDetail(viewer, page.email),
            formToken,
            notice,
          )
        : workspaceSettingsPage(
            workspace.name,
            top,
            url.origin,
            shown.page,
            page,
            formToken,
            notice,
            fields,
          )

    return htmlOf(made.html, { status: made.status, headers: WORKSPACE_PAGE })
  })

  const billingView = Effect.fn("gateway.billing")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
    notice: Notice | null = null,
  ) {
    const who = yield* pageWhoOf(workspace, url)
    const { viewer } = who
    const top = yield* topOf(workspace, url, who)
    const shown = yield* workspaces.getByName(workspace.id).billingPage(viewer)

    if (shown.kind === "refused" || viewer === null)
      return adminsOnly(
        workspace.name,
        top,
        "Billing",
        shown.kind === "refused" ? shown.admins : [],
        trace,
      )

    const formToken = yield* session.formToken(viewer.email, url.host)

    return htmlOf(
      billingPage(
        workspace.name,
        top,
        shown.page,
        formToken,
        notice,
        url.searchParams.get("checkout"),
        url.host,
      ),
      { headers: WORKSPACE_PAGE },
    )
  })

  /** Stripe's billing events, on any host: the workspace is the one the event's metadata names, never the host's. */

  const events = Effect.fn("gateway.events")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
    notice: Notice | null = null,
    fields: Readonly<Record<string, string>> = {},
  ) {
    const who = yield* pageWhoOf(workspace, url)
    const { viewer } = who
    const top = yield* topOf(workspace, url, who)

    const pick = (name: string) => (fields[name] ?? url.searchParams.get(name) ?? "").trim()

    const query = Schema.decodeUnknownOption(EventsQuery)({
      q: pick("q").slice(0, 200),
      person: pick("person").slice(0, 200),
      tool: pick("tool").slice(0, 200),
      app: pick("app").slice(0, 200),
      agent: pick("agent").slice(0, 200),
      source: pick("source") || "all",
      outcome: pick("outcome") || "all",
      page: Number(pick("page")),
      split: pick("split") || "app",
      range: pick("range") || "7d",
    })

    if (Option.isNone(query))
      return htmlOf(
        refusedPage(
          "Invalid event filters",
          "Choose a source, result, chart split (app, person or agent) and range (24h or 7d) from the Activity page, and a page number from 0 to 110.",
          trace,
        ),
        { status: 400 },
      )
    const shown = yield* workspaces.getByName(workspace.id).eventsPage(viewer, query.value)

    if (shown.kind === "refused")
      return adminsOnly(workspace.name, top, "Events", shown.admins, trace)

    return htmlOf(eventsPage(workspace.name, top, shown.page, notice), {
      headers: WORKSPACE_PAGE,
    })
  })

  const requests = Effect.fn("gateway.requests")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
    notice: Notice | null,
  ) {
    const who = yield* pageWhoOf(workspace, url)
    const top = yield* topOf(workspace, url, who)
    const shown = yield* workspaces.getByName(workspace.id).asksPage(who.viewer)

    if (shown.kind === "refused")
      return adminsOnly(workspace.name, top, "Requests", shown.admins, trace)

    return htmlOf(requestsPage(workspace.name, top, shown.page, notice), {
      headers: WORKSPACE_PAGE,
    })
  })

  /** One request's review (/admin/requests/<connection>/<level>); an unknown connection is a 404 on Requests. */
  const review = Effect.fn("gateway.review")(function* (
    workspace: Workspace,
    url: URL,
    connection: string,
    want: Want,
    trace: string,
    notice: Notice | null,
  ) {
    const who = yield* pageWhoOf(workspace, url)
    const { viewer } = who
    const top = yield* topOf(workspace, url, who)

    const shown = yield* workspaces.getByName(workspace.id).requestPage(viewer, connection, want)

    if (shown.kind === "refused" || viewer === null)
      return adminsOnly(
        workspace.name,
        top,
        "Requests",
        shown.kind === "refused" ? shown.admins : [],
        trace,
      )

    if (shown.kind === "missing") {
      const listed = yield* workspaces.getByName(workspace.id).asksPage(viewer)

      return htmlOf(
        requestsPage(
          workspace.name,
          top,
          listed.kind === "page" ? listed.page : { groups: [] },
          refusedNotice(`there's no connection "${connection}" in ${workspace.name}`),
        ),
        { status: 404, headers: WORKSPACE_PAGE },
      )
    }

    const formToken = yield* session.formToken(viewer.email, url.host)

    return htmlOf(requestPage(workspace.name, top, shown.page, formToken, notice), {
      headers: WORKSPACE_PAGE,
    })
  })

  const aiConnectPage = Effect.fn("gateway.aiConnect")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const { viewer } = yield* viewerOf(false, url.host)
    const holder = workspaces.getByName(workspace.id)

    const safeReturn = safeAiReturn(url.searchParams.get("return") ?? "", workspaceOrigin)

    const appParam = url.searchParams.get("app") ?? ""
    const notice = url.searchParams.get("notice") ?? ""
    const errParam = url.searchParams.get("error") ?? ""

    const aiPostRefused = Effect.fnUntraced(function* () {
      if (viewer === null)
        return json({ error: "Sign in to connect ChatGPT.", code: "unauthorized", trace }, 401)

      if (
        crossOrigin(request.headers, url.origin) !== undefined ||
        request.headers["origin"] === undefined
      )
        return json({ error: `Manage ChatGPT from ${url.host}.`, code: "denied", trace }, 403)

      const expected = yield* session.formToken(viewer.email, url.host)

      if (request.headers["x-openbelt-form"] !== expected)
        return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

      return undefined
    })

    if (url.pathname === "/_ai/connect/start" && request.method === "POST") {
      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

      const loopback =
        url.hostname === "localhost" || url.hostname === "127.0.0.1"
          ? `${url.protocol}//127.0.0.1${url.port ? `:${url.port}` : ""}/_ai/connect/callback`
          : "http://127.0.0.1:1455/auth/callback"

      const started = yield* holder.aiSiwcStart(viewer, loopback, safeReturn)

      if (!started.ok) return json({ error: started.error, code: "unauthorized", trace }, 401)

      return HttpServerResponse.jsonUnsafe(
        { authorizeUrl: started.authorizeUrl, loopback },
        { headers: { "cache-control": "no-store" } },
      )
    }

    if (url.pathname === "/_ai/connect/callback" && request.method === "GET") {
      const code = url.searchParams.get("code") ?? ""
      const state = url.searchParams.get("state") ?? ""
      const clientId = url.searchParams.get("client_id")

      if (code === "" || state === "") {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" + encodeURIComponent("Missing code or state"),
          {
            status: 302,
          },
        )
      }

      const finished = yield* holder.aiSiwcFinish(viewer, { code, state, clientId })

      if (!finished.ok) {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" + encodeURIComponent(finished.error),
          {
            status: 302,
          },
        )
      }

      const back = safeAiReturn(finished.returnTo, workspaceOrigin)

      return HttpServerResponse.redirect(
        back === "/_ai/connect"
          ? "/_ai/connect?notice=" + encodeURIComponent("ChatGPT connected")
          : back,
        { status: 302 },
      )
    }

    if (url.pathname === "/_ai/connect/finish" && request.method === "POST") {
      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

      const read = yield* cappedBody(request, 8192)

      if (read.kind !== "read")
        return json({ error: "Invalid callback payload", code: "invalid", trace }, 400)

      const parsed = Schema.decodeUnknownOption(
        Schema.fromJsonString(Schema.Struct({ callbackUrl: Schema.String })),
      )(new TextDecoder().decode(read.bytes))

      if (Option.isNone(parsed) || !URL.canParse(parsed.value.callbackUrl.trim())) {
        return json(
          {
            error: "Paste the full redirect URL from your browser address bar",
            code: "invalid",
            trace,
          },
          400,
        )
      }

      const cb = new URL(parsed.value.callbackUrl.trim())
      const code = cb.searchParams.get("code") ?? ""
      const state = cb.searchParams.get("state") ?? ""
      const clientId = cb.searchParams.get("client_id")

      if (code === "" || state === "") {
        return json({ error: "Callback URL is missing code or state", code: "invalid", trace }, 400)
      }

      const finished = yield* holder.aiSiwcFinish(viewer, { code, state, clientId })

      if (!finished.ok) return json({ error: finished.error, code: "invalid", trace }, 400)

      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          email: finished.email,
          returnTo: safeAiReturn(finished.returnTo, workspaceOrigin),
        },
        { headers: { "cache-control": "no-store" } },
      )
    }

    if (url.pathname === "/_ai/connect/disconnect" && request.method === "POST") {
      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

      yield* holder.aiSiwcDisconnect(viewer)

      return HttpServerResponse.jsonUnsafe(
        { ok: true },
        { headers: { "cache-control": "no-store" } },
      )
    }

    const info = yield* holder.aiConnectInfo(viewer)
    const who = yield* pageWhoOf(workspace, url)
    const admission = yield* holder.admit(who.viewer)
    const formToken = viewer === null ? "" : yield* session.formToken(viewer.email, url.host)

    return htmlOf(
      aiConnectHtml(
        workspace.name,
        yield* topOf(workspace, url, who),
        admission.kind === "member" && admission.person.role === "admin",
        {
          ok: info.ok,
          person: info.ok ? info.person : null,
          connected: info.ok ? info.connected : false,
          chatgptEmail: info.ok ? info.chatgptEmail : null,
          apiKeyConfigured: info.ok ? info.apiKeyConfigured : false,
          manageUrl: info.ok ? info.manageUrl : "https://chatgpt.com/#settings/ConnectedApps",
          app: appParam,
          returnTo: safeReturn,
          formToken,
          notice,
          error: errParam,
        },
      ),
      { status: 200, headers: WORKSPACE_PAGE },
    )
  })

  /**
   * The AppDO of `record`, sent the request with what only the gateway may say about it. A body
   * is read here first, as far as any AppDO route reads one (a /_db write's): sent on as it
   * streams, a body cut off between two chunks reaches the AppDO as one that ended there, and
   * would run as if it were whole. Past that it's sent as none, with x-openbelt-body: over.
   */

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

  const routeSettings = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const sheet = path === "/connections" ? url.searchParams.get("c") : null

    if (sheet !== null && request.method === "GET") {
      const rest = new URLSearchParams(url.search)

      rest.delete("c")

      return HttpServerResponse.redirect(
        `/connections/${encodeURIComponent(sheet)}${rest.size === 0 ? "" : `?${rest.toString()}`}`,
        { status: 301 },
      )
    }

    const documented = /^\/_oauth\/clients\/([a-z0-9][a-z0-9_.-]{0,120})\.json$/.exec(path)?.[1]

    if (documented !== undefined && request.method === "GET")
      return (yield* workspaces
        .getByName(workspace.id)
        .clientDocumented(workspaceOrigin, documented))
        ? HttpServerResponse.jsonUnsafe(clientDocument(workspaceOrigin, documented), {
            headers: { "cache-control": "max-age=300" },
          })
        : json(
            {
              error: `there's no client metadata document ${documented} on ${workspaceOrigin}`,
              code: "missing",
              trace,
            },
            404,
          )

    if (
      /^\/_oauth\/callback(\/[a-z0-9][a-z0-9_.-]{0,120})?$/.test(path) &&
      request.method === "GET"
    )
      return yield* signInReturned(workspace, workspaceOrigin, url, trace)

    if (path === "/connections" && request.method === "GET")
      return yield* settings(workspace, workspaceOrigin, url, "connections", null, {}, trace)

    const connectingTo = /^\/connections\/([a-z][a-z0-9-]{0,29})\/connect$/.exec(path)?.[1]

    if (connectingTo !== undefined && request.method === "GET")
      return yield* connectNow(workspace, workspaceOrigin, url, connectingTo, trace)

    const avatarFor = /^\/_avatars\/(p_[0-9a-f]{1,64})$/.exec(path)?.[1]

    if (avatarFor !== undefined && request.method === "GET") {
      const { viewer } = yield* viewerOf(false, url.host)

      return iconResponse(
        yield* workspaces.getByName(workspace.id).avatarImage(viewer, avatarFor),
        url.searchParams.get("v"),
      )
    }

    if (path === "/_icon" && request.method === "GET") {
      const { viewer } = yield* viewerOf(false, url.host)

      return iconResponse(
        yield* workspaces.getByName(workspace.id).iconImage(viewer),
        url.searchParams.get("v"),
      )
    }

    const iconFor = /^\/connections\/([a-z][a-z0-9-]{0,29})\/icon$/.exec(path)?.[1]

    if (iconFor !== undefined && request.method === "GET") {
      const { viewer } = yield* viewerOf(false, url.host)

      return iconResponse(
        yield* workspaces.getByName(workspace.id).connectionIcon(viewer, iconFor),
        url.searchParams.get("v"),
      )
    }

    const connectionName = /^\/connections\/([a-z][a-z0-9-]{0,29})$/.exec(path)?.[1]

    if (connectionName !== undefined && request.method === "GET")
      return yield* settings(
        workspace,
        workspaceOrigin,
        url,
        "connections",
        null,
        {},
        trace,
        connectionName,
      )

    const agentAt =
      /^\/agents\/(g_[0-9a-f]{1,64})(?:\/(activity|apps|apps\/pick|connections)|\/connections\/([a-z][a-z0-9-]{0,29})(\/tools)?)?$/.exec(
        path,
      )

    if (agentAt !== null && request.method === "GET") {
      const [, agentId = "", under, connection, tools] = agentAt

      const page = Match.value(under).pipe(
        Match.when("activity", (): AgentView => ({ kind: "activity" })),
        Match.when("apps", (): AgentView => ({ kind: "apps" })),
        Match.when("apps/pick", (): AgentView => ({
          kind: "pick",
          q: (url.searchParams.get("q") ?? "").slice(0, 100),
          show: Match.value(url.searchParams.get("show")).pipe(
            Match.when("on", () => "on" as const),
            Match.when("yours", () => "yours" as const),
            Match.orElse(() => "all" as const),
          ),
        })),
        Match.when("connections", (): AgentView => ({ kind: "connections" })),
        Match.orElse((): AgentView => ({ kind: "agent" })),
      )

      const view: AgentView =
        connection === undefined
          ? page
          : tools === undefined
            ? { kind: "connection", name: connection }
            : { kind: "tools", name: connection }

      return yield* settings(
        workspace,
        workspaceOrigin,
        url,
        "agents",
        null,
        {},
        trace,
        agentId,
        view,
      )
    }

    if (path === "/agents" && request.method === "GET")
      return yield* settings(workspace, workspaceOrigin, url, "agents", null, {}, trace)

    if (path === "/_ai/connect" || path.startsWith("/_ai/connect/"))
      return yield* aiConnectPage(workspace, workspaceOrigin, url, trace)

    if ((path === "/settings" || path === "/settings/") && request.method === "GET")
      return yield* settingsHome(workspace, url, trace)

    if (path === "/settings/devices" && request.method === "GET")
      return yield* settingsDevices(workspace, url, trace)

    const mine = /^\/settings\/(.+)$/.exec(path)?.[1]

    if (mine !== undefined && request.method === "POST")
      return yield* settingsPost(workspace, workspaceOrigin, url, mine, false, trace)

    // What only an admin may open or change. Each page and action still checks who is asking.
    if ((path === "/admin" || path === "/admin/") && request.method === "GET")
      return HttpServerResponse.redirect("/settings", { status: 302 })

    const below = /^\/admin\/(.+)$/.exec(path)?.[1]

    if ((below === "view-as" || below === "view-as/stop") && request.method === "POST")
      return yield* viewAsPost(workspace, url, below === "view-as/stop", trace)

    if (below === "view-as/people" && request.method === "GET") {
      const { viewer } = yield* viewerOf(false, url.host)

      const found =
        viewer === null ? null : yield* workspaces.getByName(workspace.id).viewAsPeople(viewer)

      return found === null || viewer === null
        ? json({ error: "View as is for a workspace's admins", code: "not_admin", trace }, 403)
        : HttpServerResponse.jsonUnsafe(
            {
              form: yield* session.formToken(viewer.email, url.host),
              people: found.people,
              ...viewAsGroups(found.groups),
            },
            { headers: { "cache-control": "no-store" } },
          )
    }

    // A group's Add people dialog searches the workspace here, so a page never carries everyone.
    const candidatesOf = /^groups\/([a-z0-9-]{1,40})\/people$/.exec(below ?? "")?.[1]

    if (candidatesOf !== undefined && request.method === "GET") {
      const { viewer } = yield* viewerOf(false, url.host)

      const found =
        viewer === null
          ? null
          : yield* workspaces
              .getByName(workspace.id)
              .groupCandidates(
                viewer,
                candidatesOf,
                (url.searchParams.get("q") ?? "").trim().slice(0, 200),
              )

      return found === null
        ? json(
            {
              error: "Adding people to a group is for a workspace's admins",
              code: "not_admin",
              trace,
            },
            403,
          )
        : HttpServerResponse.jsonUnsafe(found, { headers: { "cache-control": "no-store" } })
    }

    if (below !== undefined && request.method === "POST")
      return yield* settingsPost(workspace, workspaceOrigin, url, below, true, trace)

    const workspacePage = below === undefined ? undefined : workspacePageAt(below)

    if (workspacePage !== undefined && request.method === "GET")
      return yield* workspaceSettings(workspace, url, workspacePage, null, trace)

    // Agents is anyone's page, at /agents.
    const section = below === undefined || below === "agents" ? Option.none() : decodeSection(below)

    if (Option.isSome(section) && request.method === "GET")
      return yield* Match.value(section.value).pipe(
        Match.when("events", () => events(workspace, url, trace)),
        Match.when(Match.is("people", "groups", "sync"), (kind) =>
          workspaceSettings(workspace, url, { kind }, null, trace),
        ),
        Match.orElse((kind) => settings(workspace, workspaceOrigin, url, kind, null, {}, trace)),
      )

    return undefined
  })

  return {
    themePost,
    pushAppRoute,
    pushRoute,
    routeSettings,
  }
}
