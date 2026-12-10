import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { hourOf } from "../../activity/hours.ts"
import { DEVICE_ID, type DeviceCall } from "../../auth/devices.ts"
import { buildEventsData, type EventsQuery, type WorkspaceEvent } from "../../activity/events.ts"
import { connectionLabel } from "../../connections/labels.ts"
import { providerById } from "../../connections/providers.ts"
import {
  type AdminAction,
  type Held,
  HOLDS_ALL,
  type Json,
  type Person,
  Refused,
  type Viewer,
  type Want,
  type WorkspaceName,
} from "@openbelt/model"
import type { Member } from "../../people/index.ts"
import type { SettingsSlot } from "../../plugins/contracts/index.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { AddedConnection, EVERYONE, refusalSaid, Renamed, type WorkspaceBase } from "./context.ts"
import { openWorkspacePagesAccount } from "./pages-account.ts"
import {
  adminSaid,
  type AsksData,
  doneNotice,
  inlineNotice,
  type NavCounts,
  needsOf,
  type Notice,
  type PersonDetail,
  refusedNotice,
  type RequestData,
  type WorkspaceData,
} from "./view-models.ts"

export type PagesDataDeps = {
  readonly act: (
    workspace: WorkspaceName,
    origin: string,
    who: Member,
    route: string,
    method: string,
    text: string,
    trace: string,
    held: Held,
  ) => Effect.Effect<
    { readonly status: number; readonly body: Readonly<Record<string, Json>> },
    Refused,
    Runtime.HoldingTurn
  >
}

export const openWorkspacePagesData = (base: WorkspaceBase, deps: PagesDataDeps) => {
  const {
    appDirectory,
    app,
    appDOs,
    devices,
    hours,
    toolCalls,
    functionRuns,
    recordedChange,
    connections,
    oauth,
    people,
    joinAsks,
    seenFor,
    directory,
    pageWho,
    results,
    appNames,
    appAsks,
  } = base

  const adminAction = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    caller: Person,
    action: AdminAction,
    fields: Readonly<Record<string, string>>,
    trace: string,
    origin: string,
  ) {
    const field = (name: string) => fields[name] ?? ""

    const route = Match.value(action).pipe(
      Match.when("connections/client", () => `workspace/connections/${field("connection")}/client`),
      Match.when("connections/icon", () => `workspace/connections/${field("connection")}/icon`),
      Match.when("people/tokens/revoke", () => "workspace/tokens/revoke"),
      Match.when(
        "connections/icon/clear",
        () => `workspace/connections/${field("connection")}/icon/clear`,
      ),
      Match.orElse(() => `workspace/${action}`),
    )

    const body = Match.value(action)
      .pipe(
        Match.when("people/invite", () => ({
          email: field("email"),
          role: field("role") || "member",
        })),
        Match.when(Match.is("people/remove"), () => ({ person: field("person") })),
        Match.when("people/role", () => ({ person: field("person"), role: field("role") })),
        Match.when("joining", () => ({ joining: field("joining") })),
        Match.when("rename", () => ({ to: field("name") })),
        Match.when("scim/token", () => ({ label: field("label") })),
        Match.when(Match.is("scim/revoke", "people/tokens/revoke"), () => ({
          id: field("id"),
        })),
        Match.when("groups/create", () =>
          field("icon") === ""
            ? { name: field("name") }
            : { name: field("name"), icon: field("icon") },
        ),
        Match.when("groups/delete", () => ({ name: field("name") })),
        Match.when("groups/icon", () => ({ name: field("name"), icon: field("icon") })),
        Match.when("groups/add", () =>
          field("people") === ""
            ? { group: field("group"), person: field("person") }
            : { group: field("group"), people: field("people").split(",") },
        ),
        Match.when("groups/remove", () => ({ group: field("group"), person: field("person") })),
      )
      .pipe(
        Match.when("access", () => ({
          connection: field("connection"),
          who: field("who"),
          level: field("level") || "unset",
        })),
        Match.when("access/tool", () => ({
          connection: field("connection"),
          tool: field("tool"),
          change: field("change") || "enable",
        })),
        Match.when(Match.is("access/asks/grant", "access/asks/close"), () =>
          field("person") === ""
            ? {
                connection: field("connection"),
                want: field("want"),
                people: field("people"),
              }
            : { connection: field("connection"), want: field("want"), person: field("person") },
        ),
        Match.when("connections/client", () =>
          field("secret") === ""
            ? { clientId: field("clientId") }
            : { clientId: field("clientId"), secret: field("secret") },
        ),
        // The workspace's icon takes the same fields as a connection's, without naming one.
        Match.when(Match.is("connections/icon", "icon"), (a) => {
          const image = { type: field("type"), base64: field("base64") }

          return a === "icon" ? image : { connection: field("connection"), ...image }
        }),
        Match.when("connections/remove", () => ({ name: field("connection") })),
        Match.when(Match.is("connections/icon/clear", "icon/clear"), (a) =>
          a === "icon/clear" ? {} : { connection: field("connection") },
        ),
        Match.when("connections/add", () =>
          Object.fromEntries(
            ["provider", "name", "url", "credential", "everyone"].flatMap((key) =>
              field(key) === "" ? [] : [[key, field(key)]],
            ),
          ),
        ),
        Match.exhaustive,
      )

    const before = yield* results()
    const text = JSON.stringify(body)

    // What the notice reads: the body's fields as text, a list of people joined by commas as the form sent it.
    const told = Object.fromEntries(
      Object.entries(body).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v]),
    )

    const answer = yield* recordedChange(
      { client: "page", person: caller.email, tool: `/_${route}`, text, trace },
      deps.act(workspace, origin, caller, route, "POST", text, trace, HOLDS_ALL),
    )

    if (answer.status !== 200) return refusedNotice(refusalSaid(answer.body))

    const renamed = action === "rename" ? Renamed(answer.body) : Option.none()

    // Renamed: the page goes on at the workspace's new host (its old one sends pages there anyway).
    if (Option.isSome(renamed)) {
      const there = new URL(origin)
      const [first, ...rest] = there.hostname.split(".")

      if (first === workspace) there.hostname = [renamed.value.workspace, ...rest].join(".")

      return {
        ...inlineNotice(
          `Renamed to ${renamed.value.workspace}`,
          "Old links still redirect here. Signed in with email? Sign in again on this address.",
        ),
        go: `${there.origin}/admin/workspace`,
      }
    }

    const added = action === "connections/add" ? AddedConnection(answer.body) : Option.none()

    if (Option.isSome(added) && field("clientId") !== "") {
      const named = added.value.connection.name

      const saved = yield* connections
        .act(
          workspace,
          origin,
          caller,
          `workspace/connections/${named}/client`,
          "POST",
          JSON.stringify(
            field("secret") === ""
              ? { clientId: field("clientId") }
              : { clientId: field("clientId"), secret: field("secret") },
          ),
          trace,
          directory,
        )
        .pipe(Effect.annotateLogs({ trace }))

      if (saved.status !== 200)
        return refusedNotice(
          `${connectionLabel(named)} is added, but its app wasn't saved: ${refusalSaid(saved.body)}. Set it again on its page.`,
        )
    }

    const pastedToken = field("token").trim()

    if (
      Option.isSome(added) &&
      pastedToken !== "" &&
      added.value.connection.credential !== "person" &&
      added.value.connection.credential !== "none"
    ) {
      const named = added.value.connection.name

      const saved = yield* connections
        .act(
          workspace,
          origin,
          caller,
          `workspace/connections/${named}/token`,
          "POST",
          pastedToken,
          trace,
          directory,
        )
        .pipe(Effect.annotateLogs({ trace }))

      if (saved.status !== 200)
        return refusedNotice(
          `${connectionLabel(named)} is added, but its workspace API key wasn't saved: ${refusalSaid(saved.body)}. Add it on its page.`,
        )

      return {
        ...doneNotice(`Added ${connectionLabel(named)} and saved the workspace API key.`),
        go: `/connections/${named}`,
      }
    }

    if (
      Option.isSome(added) &&
      added.value.connection.credential !== "person" &&
      added.value.connection.credential !== "none" &&
      (added.value.listed.waiting !== undefined ||
        field("signIn") === "token" ||
        providerById(field("provider"))?.signIn === "token")
    )
      return {
        ...doneNotice(adminSaid(action, told, answer.body, workspace)),
        go: `/connections/${added.value.connection.name}`,
      }

    const after = yield* results()
    const name = (id: string) => after.everyone.find((p) => p.id === id)?.email ?? id

    const changed = [...after.flat].flatMap(([key, level]) => {
      const was = before.flat.get(key)

      if (was === undefined || was === level) return []

      const [id = "", connection = ""] = key.split(" ")

      return [`${name(id)} on ${connectionLabel(connection)} ${was} → ${level}`]
    })

    const said = adminSaid(action, told, answer.body, workspace)

    if (action === "scim/token") {
      const token = Schema.decodeUnknownOption(
        Schema.Struct({ token: Schema.String, id: Schema.String }),
      )(answer.body)

      if (Option.isSome(token))
        return {
          ok: true,
          message: said,
          made: { kind: "scim" as const, ...token.value, expires: null, label: field("label") },
        } satisfies Notice
    }

    if (action === "scim/revoke")
      return inlineNotice(
        "Stopped syncing",
        "The directory's SCIM token is revoked, and it can't change people here any more.",
      )

    return doneNotice(
      changed.length === 0
        ? said
        : `${said} That changes ${changed.length <= 4 ? changed.join(", ") : `${changed.slice(0, 4).join(", ")} and ${changed.length - 4} more`}.`,
    )
  })

  const slotAction = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    caller: Person,
    slot: SettingsSlot,
    action: string,
    fields: Readonly<Record<string, string>>,
    trace: string,
    origin: string,
  ) {
    const decoded = slot.decodeAction(action, fields)

    if (decoded === undefined) return refusedNotice("There's no such change.")

    const text = JSON.stringify(decoded.body)

    const answer = yield* recordedChange(
      { client: "page", person: caller.email, tool: `/_${decoded.route}`, text, trace },
      deps.act(workspace, origin, caller, decoded.route, "POST", text, trace, HOLDS_ALL),
    )

    if (answer.status !== 200) return refusedNotice(refusalSaid(answer.body))

    return slot.noticeFor(action, fields, answer.body, workspace)
  })

  const pagesAccount = openWorkspacePagesAccount(base, { adminAction, slotAction })

  const workspacePage = Effect.fn("WorkspaceDO.workspacePage")(function* (
    viewer: Viewer | null,
    origin: string,
  ) {
    const who = yield* pageWho(viewer, null, null)
    const admins = yield* people.admins()

    if (who.kind !== "person" || who.person.role !== "admin")
      return { kind: "refused" as const, admins }

    const { everyone, levels } = yield* results()
    const statuses = yield* connections.statuses(origin)

    const page: WorkspaceData = {
      me: who.person.id,
      joining: people.joining(),
      asks: yield* joinAsks.pending(),
      scim: yield* platformPlugins.scim().scimStatus(base.state.storage, 50),
      seen: yield* people.seenAll(),
      people: yield* Effect.map(people.avatarsAll(), (avatars) =>
        everyone.map((p) => ({ ...p, avatar: avatars[p.id] ?? null })),
      ),
      groups: yield* people.groups(),
      connections: yield* Effect.forEach(levels, (l) =>
        Effect.map(Effect.orDie(Effect.fromNullishOr(statuses.get(l.connection))), (status) => ({
          ...l,
          status,
        })),
      ),
      registered: yield* connections.appsAt(),
      platform: connections.platformAt,
      icons: yield* connections.icons(),
    }

    return { kind: "page" as const, page }
  })

  const eventsPage = Effect.fn("WorkspaceDO.eventsPage")(function* (
    viewer: Viewer | null,
    asked: EventsQuery,
  ) {
    const who = yield* pageWho(viewer, null, null)

    if (who.kind !== "person" || who.person.role !== "admin")
      return { kind: "refused" as const, admins: yield* people.admins() }

    const tools = yield* toolCalls.list({
      person: undefined,
      credential: undefined,
      app: undefined,
      tool: undefined,
      outcome: undefined,
      limit: 5000,
    })

    const wantFunctions = asked.source === "all" || asked.source === "functions"
    const calls = yield* connections.activity(undefined, undefined, undefined, 500)

    const storedRuns = wantFunctions
      ? yield* functionRuns.list({ app: undefined, person: undefined, limit: 2000 })
      : []

    const labels = new Map((yield* people.tokenLabels()).map((t) => [t.id, t.label] as const))
    const now = Date.now()
    const counts = yield* hours.since(hourOf(new Date(now - 7 * 86_400_000).toISOString()))

    const targetApp = wantFunctions && asked.app !== "" ? yield* app(asked.app) : null

    const liveRuns =
      targetApp === null
        ? []
        : yield* appDOs
            .getByName(targetApp.id)
            .runs({ fn: undefined, limit: 1000, failed: false, trace: undefined })
            .pipe(Effect.orElseSucceed(() => []))

    const seenRunIds = new Set<string>()
    const functionEvents: Array<WorkspaceEvent> = []

    if (targetApp !== null) {
      for (const run of liveRuns) {
        seenRunIds.add(run.id)
        functionEvents.push({
          source: "functions" as const,
          at: run.started,
          tool: run.function,
          person: run.caller ?? "",
          client: run.trigger,
          token: "",
          app: asked.app,
          trace: run.trace,
          outcome: run.outcome,
          ms: run.ms,
          args: "",
          error: run.error?.message ?? "",
          runId: run.id,
          env: run.env ?? "",
          reads: run.reads,
          writes: run.writes,
        })
      }
    }

    for (const run of storedRuns) {
      if (seenRunIds.has(run.id)) continue

      functionEvents.push({
        source: "functions" as const,
        at: run.at,
        tool: run.fn,
        person: run.person,
        client: run.trigger,
        token: "",
        app: run.app,
        trace: run.trace,
        outcome: run.outcome,
        ms: run.ms,
        args: "",
        error: run.error,
        runId: run.id,
        env: run.env,
        reads: run.reads,
        writes: run.writes,
      })
    }

    const all: ReadonlyArray<WorkspaceEvent> = [
      ...tools.map((call) => ({
        ...call,
        source: "tools" as const,
        token: labels.get(call.credential) ?? "",
      })),
      ...calls.map((call) => ({
        source: "connections" as const,
        at: new Date(call.at).toISOString(),
        tool: `${call.connection}.${call.tool}`,
        person: call.person,
        client: call.runs_as,
        token: "",
        app: call.app,
        trace: call.trace,
        outcome: call.outcome,
        ms: call.ms,
        args: "",
        error: call.why,
      })),
      ...functionEvents,
    ]

    return { kind: "page" as const, page: buildEventsData(all, counts, asked, now) }
  })

  const eventRunDetail = Effect.fn("WorkspaceDO.eventRunDetail")(function* (
    viewer: Viewer | null,
    appName: string,
    runId: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    if (who.kind !== "person" || who.person.role !== "admin") return { kind: "refused" as const }

    const target = yield* app(appName)

    if (target === null) return { kind: "missing" as const }

    const detail = yield* appDOs
      .getByName(target.id)
      .runDetail(runId)
      .pipe(Effect.orElseSucceed(() => null))

    return detail === null ? { kind: "missing" as const } : { kind: "ok" as const, detail }
  })

  /** A connection's last few uses, newest first, for its page: admins only, as Activity is. */
  const recentUses = Effect.fn("WorkspaceDO.recentUses")(function* (
    viewer: Viewer | null,
    connection: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    if (who.kind !== "person" || who.person.role !== "admin") return []

    const calls = yield* connections.activity(connection, undefined, undefined, 5)

    return calls.map((call) => ({
      at: new Date(call.at).toISOString(),
      person: call.person,
      tool: call.tool,
      app: call.app,
      outcome: call.outcome,
    }))
  })

  /** The calls one of the viewer's own agents made (its sign-in's id), with hourly chart counts, for /agents/<id>/activity. */
  const agentEvents = Effect.fn("WorkspaceDO.agentEvents")(function* (
    viewer: Viewer | null,
    credential: string,
    asked: EventsQuery,
  ) {
    const now = Date.now()
    const scoped: EventsQuery = { ...asked, person: "", agent: "", source: "tools" }
    const who = yield* pageWho(viewer, null, null)

    if (who.kind !== "person") return buildEventsData([], [], scoped, now)

    const tools = yield* toolCalls.list({
      person: who.person.email,
      credential,
      app: undefined,
      tool: undefined,
      outcome: undefined,
      limit: 5000,
    })

    const all: ReadonlyArray<WorkspaceEvent> = tools.map((call) => ({
      ...call,
      source: "tools" as const,
      token: "",
    }))

    const counts = yield* hours.since(hourOf(new Date(now - 7 * 86_400_000).toISOString()), {
      source: "tools",
      person: who.person.email,
      credential,
    })

    return buildEventsData(all, counts, scoped, now)
  })

  /** One person's API tokens and last few uses, for their page: admins only, as Activity is. */
  const personDetail = Effect.fn("WorkspaceDO.personDetail")(function* (
    viewer: Viewer | null,
    email: string,
  ) {
    const who = yield* pageWho(viewer, null, null)
    const none: PersonDetail = { tokens: [], uses: [] }

    if (who.kind !== "person" || who.person.role !== "admin") return none

    const person = yield* people.find(email).pipe(Effect.orElseSucceed(() => null))

    if (person === null) return none

    const tools = yield* toolCalls.list({
      person: person.email,
      credential: undefined,
      app: undefined,
      tool: undefined,
      outcome: undefined,
      limit: 5,
    })

    const calls = yield* connections.activity(undefined, person.email, undefined, 5)
    const runs = yield* functionRuns.list({ app: undefined, person: person.email, limit: 5 })

    const uses = [
      ...tools.map((t) => ({ at: t.at, tool: t.tool, app: t.app, outcome: t.outcome })),
      ...calls.map((c) => ({
        at: new Date(c.at).toISOString(),
        tool: `${c.connection}.${c.tool}`,
        app: c.app,
        outcome: c.outcome,
      })),
      ...runs.map((r) => ({ at: r.at, tool: r.fn, app: r.app, outcome: r.outcome })),
    ]
      .toSorted((a, b) => b.at.localeCompare(a.at))
      .slice(0, 5)

    const detail: PersonDetail = { tokens: yield* people.tokensOf(person.id), uses }

    return detail
  })

  /** The numbers beside Settings' list: what needs the viewer on Connections, and the open requests for an admin. */
  const navCounts = Effect.fn("WorkspaceDO.navCounts")(function* (
    viewer: Viewer | null,
    origin: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    if (who.kind !== "person") {
      const none: NavCounts = { needs: 0, requests: 0, agents: 0, devices: 0 }

      return none
    }

    const views = yield* connections.view(who.person, directory, origin, undefined)

    const needs = needsOf({
      connections: views,
      asks: yield* appAsks(who.person, views, yield* appNames()),
    })

    const [signedIn, tokens, myDevices] = yield* Effect.all([
      oauth.signedIn(who.person.id),
      people.tokensOf(who.person.id),
      devices.of(who.person.email),
    ])

    const counts: NavCounts = {
      needs: needs.apps.size + needs.stopped.length,
      requests:
        who.person.role === "admin"
          ? yield* connections.askCount(yield* people.active(EVERYONE))
          : 0,
      agents: signedIn.length + tokens.length,
      devices: myDevices.length,
    }

    return counts
  })

  /** One request's review (a connection and the level asked for): who asked, why, and who can use it now. */
  const requestPage = Effect.fn("WorkspaceDO.requestPage")(function* (
    viewer: Viewer | null,
    connection: string,
    want: Want,
  ) {
    const who = yield* pageWho(viewer, null, null)
    const admins = yield* people.admins()

    if (who.kind !== "person" || who.person.role !== "admin")
      return { kind: "refused" as const, admins }

    const everyone = yield* people.active(EVERYONE)

    const level = (yield* connections.levels(everyone)).find((l) => l.connection === connection)

    if (level === undefined) return { kind: "missing" as const }

    const asked = (yield* connections.askGroups(everyone)).find(
      (g) => g.connection === connection && g.want === want,
    )

    const avatars = yield* people.avatarsAll()
    const ids = new Map(everyone.map((p) => [p.email, p.id]))

    const page: RequestData = {
      connection,
      want,
      asks: (asked?.asks ?? []).map((a) => ({
        email: a.email,
        name: a.name,
        avatar: avatars[ids.get(a.email) ?? ""] ?? null,
        groups: a.groups,
        note: a.note,
        asked: a.asked,
      })),
      everyone: level.everyone,
      groups: (yield* people.groups()).map((g) => ({
        name: g.name,
        icon: g.icon ?? null,
        members: g.members.length,
        level: level.groups[g.name] ?? level.everyone,
      })),
      ungrouped: everyone.filter((p) => p.groups.length === 0).length,
    }

    return { kind: "page" as const, page }
  })

  /** Settings › Devices: `email`'s computers and their installs, and the apps they can see (to add). */
  const devicesPage = Effect.fn("WorkspaceDO.devicesPage")(function* (email: string) {
    const seen = yield* seenFor(email)

    const page = yield* appDirectory.page(
      { q: "", sort: "name", offset: 0, limit: 500, seen },
      email,
    )

    return { devices: yield* devices.of(email), apps: page.apps }
  })

  /** A desktop host (signed in as `viewer`) says it is device `id`, then polls what it should have and reports what it did. */
  const desktopDevice = Effect.fn("WorkspaceDO.desktopDevice")(function* (
    viewer: Viewer | null,
    id: string,
    said: DeviceCall | { readonly kind: "poll" },
  ) {
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member" || viewer === null)
      return yield* new Refused({ message: "sign in to this workspace first" })

    if (!DEVICE_ID.test(id)) return yield* new Refused({ message: "that isn't a device id" })

    if (said.kind === "register")
      yield* devices.register(viewer.email, id, said.name, said.platform)

    if (said.kind === "report") yield* devices.report(viewer.email, id, said.app, said.did)

    return yield* devices.poll(viewer.email, id)
  })

  const asksPage = Effect.fn("WorkspaceDO.asksPage")(function* (viewer: Viewer | null) {
    const who = yield* pageWho(viewer, null, null)
    const admins = yield* people.admins()

    if (who.kind !== "person" || who.person.role !== "admin")
      return { kind: "refused" as const, admins }

    const page: AsksData = {
      groups: yield* connections.askGroups(yield* people.active(EVERYONE)),
    }

    return { kind: "page" as const, page }
  })

  return {
    ...pagesAccount,
    workspacePage,
    eventsPage,
    eventRunDetail,
    recentUses,
    agentEvents,
    personDetail,
    navCounts,
    requestPage,
    devicesPage,
    desktopDevice,
    asksPage,
  }
}
