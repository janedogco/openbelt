import { cappedBody, CUT_OFF } from "../objects/app/index.ts"
import { htmlOf, json, sameHost, WORKSPACE_PAGE } from "../lib/http.ts"
import {
  actionPath,
  emailOf,
  isAdminAction,
  SettingsAction,
  type Viewer,
  type Workspace,
} from "@openbelt/model"
import { clientDocument } from "../connections/signins/oauth-client.ts"
import {
  type AgentView,
  deniedPage,
  type Notice,
  pageAfter,
  Section,
  settingsHomePage,
  viewAsGroups,
  workspacePageAt,
} from "../web/pages/index.ts"
import {
  backTo,
  CLEARED_VIEW_AS_COOKIE,
  FLASH_COOKIE,
  flashCookie,
  type GatewayContext,
  iconResponse,
  readFlash,
  viewAsCookie,
} from "./context.ts"
import { openGatewaySettingsAccount } from "./settings-account.ts"
import { openGatewaySettingsAi } from "./settings-ai.ts"
import { openGatewaySettingsPush } from "./settings-push.ts"
import { openGatewaySettingsWorkspace } from "./settings-workspace.ts"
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
  const { workspaces, session, names, viewerOf, pageWhoOf, admit, topOf } = ctx

  const { settings, signInReturned, connectNow } = openGatewaySettingsAccount(ctx)
  const { aiConnectPage } = openGatewaySettingsAi(ctx)
  const { themePost, pushAppRoute, pushRoute } = openGatewaySettingsPush(ctx)

  const { settingsAppearance, settingsDevices, workspaceSettings, events } =
    openGatewaySettingsWorkspace(ctx)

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
        headers: done.go.startsWith("/")
          ? { "cache-control": "no-store", "set-cookie": flashCookie(done) }
          : { "cache-control": "no-store" },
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
    notice: Notice | null = null,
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
              personal: aiInfo.personal,
              workspace: aiInfo.workspace,
              apiKeyConfigured: aiInfo.apiKeyConfigured,
            }
          : null,
        notice,
      ),
      { headers: WORKSPACE_PAGE },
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

    const flash = request.method === "GET" ? readFlash(request.cookies) : null

    const withFlash = (response: HttpServerResponse.HttpServerResponse) =>
      flash === null
        ? response
        : HttpServerResponse.setCookieUnsafe(response, FLASH_COOKIE, "", {
            path: "/",
            secure: true,
            httpOnly: true,
            sameSite: "lax",
            maxAge: 0,
          })

    if (path === "/connections" && request.method === "GET")
      return withFlash(
        yield* settings(workspace, workspaceOrigin, url, "connections", flash, {}, trace),
      )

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
      return withFlash(
        yield* settings(
          workspace,
          workspaceOrigin,
          url,
          "connections",
          flash,
          {},
          trace,
          connectionName,
        ),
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

      return withFlash(
        yield* settings(workspace, workspaceOrigin, url, "agents", flash, {}, trace, agentId, view),
      )
    }

    if (path === "/agents" && request.method === "GET")
      return withFlash(yield* settings(workspace, workspaceOrigin, url, "agents", flash, {}, trace))

    if (path === "/_ai/connect" || path.startsWith("/_ai/connect/"))
      return yield* aiConnectPage(workspace, workspaceOrigin, url, trace)

    if ((path === "/settings" || path === "/settings/") && request.method === "GET")
      return withFlash(yield* settingsHome(workspace, url, trace, flash))

    if (path === "/settings/devices" && request.method === "GET")
      return withFlash(yield* settingsDevices(workspace, url, trace, flash))

    if (path === "/settings/appearance" && request.method === "GET")
      return withFlash(yield* settingsAppearance(workspace, url, trace, flash))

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
      return withFlash(yield* workspaceSettings(workspace, url, workspacePage, flash, trace))

    // Agents is anyone's page, at /agents.
    const section = below === undefined || below === "agents" ? Option.none() : decodeSection(below)

    if (Option.isSome(section) && request.method === "GET")
      return withFlash(
        yield* Match.value(section.value).pipe(
          Match.when("events", () => events(workspace, url, trace, flash)),
          Match.when(Match.is("people", "groups", "sync"), (kind) =>
            workspaceSettings(workspace, url, { kind }, flash, trace),
          ),
          Match.orElse((kind) => settings(workspace, workspaceOrigin, url, kind, flash, {}, trace)),
        ),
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
