import { parseEventsQuery } from "../activity/events.ts"
import { htmlOf, json, WORKSPACE_PAGE } from "../lib/http.ts"
import { type Want, type Workspace } from "@openbelt/model"
import type { SettingsSlot } from "../plugins/contracts/index.ts"
import { rawHtml } from "../web/ui/html.ts"
import {
  ADMIN_EVENT_SPLITS,
  appearanceSettingsPage,
  devicesSettingsPage,
  eventsPage,
  frame,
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

    if (who.viewer === null) return HttpServerResponse.redirect("/settings", { status: 302 })

    const holder = workspaces.getByName(workspace.id)

    const [admission, got, top] = yield* Effect.all(
      [holder.admit(who.viewer), holder.devicesPage(who.viewer.email), topOf(workspace, url, who)],
      { concurrency: 3 },
    )

    if (admission.kind !== "member")
      return HttpServerResponse.redirect("/settings", { status: 302 })

    const formToken = top.sidebar?.form ?? (yield* session.formToken(who.viewer.email, url.host))

    return htmlOf(
      devicesSettingsPage(
        workspace.name,
        top,
        admission.person.role === "admin",
        {
          formToken,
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

    const who = yield* pageWhoOf(workspace, url)
    const { viewer } = who
    const holder = workspaces.getByName(workspace.id)

    const groupQ =
      page.kind === "group" ? (url.searchParams.get("q") ?? "").trim().slice(0, 200) : ""

    const groupAsked = page.kind === "group" ? Math.floor(Number(url.searchParams.get("shown"))) : 0

    const groupMany = Math.min(
      Math.max(Number.isFinite(groupAsked) ? groupAsked : 0, MEMBERS_PAGE),
      10_000,
    )

    const [top, shown, groupFound, personFound] = yield* Effect.all(
      [
        topOf(workspace, url, who),
        holder.workspacePage(viewer, url.origin),
        page.kind === "group" && viewer !== null
          ? holder.groupMembers(viewer, page.name, groupQ, groupMany)
          : Effect.succeed(null),
        page.kind === "person" && viewer !== null
          ? holder.personDetail(viewer, page.email)
          : Effect.succeed(null),
      ],
      { concurrency: 4 },
    )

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

    const formToken = top.sidebar?.form ?? (yield* session.formToken(viewer.email, url.host))

    if (page.kind === "group") {
      // A group's people come from the group, a page of them at a time, so a group of thousands lists as fast as one of three.
      const found = groupFound ?? { people: [], matching: 0 }

      return htmlOf(
        groupPage(workspace.name, top, shown.page, page.name, formToken, notice, {
          q: groupQ,
          ...found,
        }),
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
            personFound ?? (yield* holder.personDetail(viewer, page.email)),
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

  const renderSettingsSlot = Effect.fn("gateway.settingsSlot")(function* (
    slot: SettingsSlot,
    workspace: Workspace,
    url: URL,
    trace: string,
    notice: Notice | null = null,
  ) {
    const who = yield* pageWhoOf(workspace, url)
    const { viewer } = who

    return yield* slot.renderPage({
      workspace,
      url,
      trace,
      viewer,
      notice,
      loadChrome: Effect.fnUntraced(function* () {
        const top = yield* topOf(workspace, url, who)

        return {
          icon: top.icon,
          workspaces: (top.workspaces ?? []).map((item) => ({
            name: item.name,
            current: item.current,
            plan: item.plan,
          })),
          formToken: () =>
            viewer === null
              ? Effect.succeed("")
              : top.sidebar?.form !== null && top.sidebar?.form !== undefined
                ? Effect.succeed(top.sidebar.form)
                : session.formToken(viewer.email, url.host),
          adminsOnly: (title, admins) => adminsOnly(workspace.name, top, title, admins, trace),
          renderFrame: (spec) =>
            htmlOf(
              frame({
                title: spec.title,
                css: spec.css,
                top,
                workspace: workspace.name,
                nav: spec.nav,
                here: spec.here,
                body: rawHtml(spec.bodyHtml),
                address: spec.address,
                script: spec.script,
              }),
              { headers: WORKSPACE_PAGE },
            ),
        }
      }),
    })
  })

  const events = Effect.fn("gateway.events")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
    notice: Notice | null = null,
    fields: Readonly<Record<string, string>> = {},
  ) {
    const pick = (name: string) => (fields[name] ?? url.searchParams.get(name) ?? "").trim()

    const query = parseEventsQuery(pick, ADMIN_EVENT_SPLITS)

    if (Option.isNone(query))
      return htmlOf(
        refusedPage(
          "Invalid event filters",
          "Choose a source, result, chart split (app, person, agent or outcome) and range (24h or 7d) from the Activity page, and a page number from 0 to 110.",
          trace,
        ),
        { status: 400 },
      )

    const who = yield* pageWhoOf(workspace, url)
    const { viewer } = who

    const [top, shown] = yield* Effect.all(
      [
        topOf(workspace, url, who),
        workspaces.getByName(workspace.id).eventsPage(viewer, query.value),
      ],
      { concurrency: 2 },
    )

    if (shown.kind === "refused")
      return adminsOnly(workspace.name, top, "Events", shown.admins, trace)

    return htmlOf(eventsPage(workspace.name, top, shown.page, notice), {
      headers: WORKSPACE_PAGE,
    })
  })

  const eventRunDetail = Effect.fn("gateway.eventRunDetail")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const appName = (url.searchParams.get("app") ?? "").trim().slice(0, 100)
    const runId = (url.searchParams.get("id") ?? "").trim().slice(0, 64)

    if (appName === "" || runId === "")
      return json({ ok: false, error: "Provide app and id query parameters.", trace }, 400)

    const who = yield* pageWhoOf(workspace, url)

    const shown = yield* workspaces
      .getByName(workspace.id)
      .eventRunDetail(who.viewer, appName, runId)

    if (shown.kind === "refused")
      return json({ ok: false, error: "Activity is for a workspace's admins.", trace }, 403)

    if (shown.kind === "missing")
      return json({ ok: false, error: "That run is no longer kept by this app.", trace }, 404)

    return HttpServerResponse.jsonUnsafe(
      { ok: true, ...shown.detail },
      { headers: { "cache-control": "no-store" } },
    )
  })

  const requests = Effect.fn("gateway.requests")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
    notice: Notice | null,
  ) {
    const who = yield* pageWhoOf(workspace, url)

    const [top, shown] = yield* Effect.all(
      [topOf(workspace, url, who), workspaces.getByName(workspace.id).asksPage(who.viewer)],
      { concurrency: 2 },
    )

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

    const [top, shown] = yield* Effect.all(
      [
        topOf(workspace, url, who),
        workspaces.getByName(workspace.id).requestPage(viewer, connection, want),
      ],
      { concurrency: 2 },
    )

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

    const formToken = top.sidebar?.form ?? (yield* session.formToken(viewer.email, url.host))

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

    const [admission, top] = yield* Effect.all(
      [holder.admit(who.viewer), topOf(workspace, url, who)],
      { concurrency: 2 },
    )

    if (who.viewer === null || admission.kind !== "member")
      return HttpServerResponse.redirect("/settings", { status: 302 })

    return htmlOf(
      appearanceSettingsPage(workspace.name, top, admission.person.role === "admin", notice),
      { headers: WORKSPACE_PAGE },
    )
  })

  return {
    settingsAppearance,
    settingsDevices,
    workspaceSettings,
    renderSettingsSlot,
    events,
    eventRunDetail,
  }
}
