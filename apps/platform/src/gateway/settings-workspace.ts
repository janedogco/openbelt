import { parseEventsQuery } from "../activity/events.ts"
import { htmlOf, WORKSPACE_PAGE } from "../lib/http.ts"
import { type Want, type Workspace } from "@openbelt/model"
import {
  ADMIN_EVENT_SPLITS,
  appearanceSettingsPage,
  billingPage,
  devicesSettingsPage,
  eventsPage,
  groupPage,
  isConnectionsPage,
  MEMBERS_PAGE,
  type Notice,
  personPage,
  refusedNotice,
  refusedPage,
  requestPage,
  requestsPage,
  type WorkspacePage,
  workspaceSettingsPage,
} from "../web/pages/index.ts"
import { adminsOnly, cardOf, type GatewayContext } from "./context.ts"
import * as Effect from "effect/Effect"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"

export const openGatewaySettingsWorkspace = (ctx: GatewayContext) => {
  const { workspaces, session, pageWhoOf, admit, topOf } = ctx

  /** Settings › Devices (/settings/devices): the viewer's computers that run OpenBelt Desktop and their apps. */
  const settingsDevices = Effect.fn("gateway.settingsDevices")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
    notice: Notice | null = null,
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
        notice,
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

    const query = parseEventsQuery(pick, ADMIN_EVENT_SPLITS)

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

  /** Settings › Appearance (/settings/appearance): theme cards on this device. */
  const settingsAppearance = Effect.fn("gateway.settingsAppearance")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
    notice: Notice | null = null,
  ) {
    const who = yield* pageWhoOf(workspace, url)
    const refusal = yield* admit(workspace, who, false, trace)

    if (refusal !== undefined) return refusal

    const holder = workspaces.getByName(workspace.id)
    const admission = yield* holder.admit(who.viewer)

    if (who.viewer === null || admission.kind !== "member")
      return HttpServerResponse.redirect("/settings", { status: 302 })

    return htmlOf(
      appearanceSettingsPage(
        workspace.name,
        yield* topOf(workspace, url, who),
        admission.person.role === "admin",
        notice,
      ),
      { headers: WORKSPACE_PAGE },
    )
  })

  return {
    settingsAppearance,
    settingsDevices,
    workspaceSettings,
    events,
  }
}
