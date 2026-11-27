import type * as Runtime from "../runtime/index.ts"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { agentName, hourOf } from "../activity-hours.ts"
import { asMap, choose, flipGroup, flipTool, toolInfoOf } from "../agent-grants.ts"
import { DEVICE_ID, type DeviceCall } from "../devices.ts"
import { dialsLine } from "../dials.ts"
import {
  chartOf,
  type EventsData,
  type EventsQuery,
  matches,
  type WorkspaceEvent,
} from "../events.ts"
import { connectionLabel } from "../home.ts"
import {
  type AdminAction,
  type Held,
  heldFromForm,
  HOLDS_ALL,
  isAdminAction,
  type Json,
  onApps,
  type Person,
  Refused,
  type SettingsAction,
  type Viewer,
  type Want,
  type WorkspaceName,
} from "../model.ts"
import { bytesUpTo, exchange } from "../outbound.ts"
import { type Member, refusalOf } from "../people.ts"
import {
  type AccountData,
  adminSaid,
  type Ask,
  type Asked,
  type AsksData,
  doneNotice,
  type NavCounts,
  needsOf,
  type Notice,
  type PersonDetail,
  refusedNotice,
  type RequestData,
  type WorkspaceData,
} from "../settings.ts"
import {
  AddedConnection,
  and,
  AVATAR_MOST,
  AVATAR_TYPES,
  backOf,
  EVERYONE,
  refusalSaid,
  Renamed,
  type WorkspaceBase,
} from "./context.ts"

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
    sql,
    appDOs,
    appDirectory,
    app,
    hiddenFrom,
    devices,
    hours,
    toolCalls,
    recordedChange,
    connections,
    oauth,
    people,
    joinAsks,
    seenFor,
    agentAppCounts,
    billingSnapshot,
    callingApp,
    directory,
    pageWho,
    results,
    appNames,
    appAsks,
    whoHas,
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
      )
      .pipe(
        Match.when(Match.is("billing/checkout", "billing/portal"), (a) =>
          a === "billing/checkout" ? { plan: field("plan") } : {},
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

    if (action === "billing/checkout" || action === "billing/portal") {
      const redirected = Schema.decodeUnknownOption(Schema.Struct({ url: Schema.String }))(
        answer.body,
      )

      if (Option.isSome(redirected))
        return {
          ...doneNotice(adminSaid(action, told, answer.body, workspace)),
          go: redirected.value.url,
        }
    }

    // Renamed: the page goes on at the workspace's new host (its old one sends pages there anyway).
    if (Option.isSome(renamed)) {
      const there = new URL(origin)
      const [first, ...rest] = there.hostname.split(".")

      if (first === workspace) there.hostname = [renamed.value.workspace, ...rest].join(".")

      return {
        ...doneNotice(adminSaid(action, told, answer.body, renamed.value.workspace)),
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

    if (
      Option.isSome(added) &&
      added.value.connection.credential !== "person" &&
      added.value.listed.waiting !== undefined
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

    return doneNotice(
      changed.length === 0
        ? said
        : `${said} That changes ${changed.length <= 4 ? changed.join(", ") : `${changed.slice(0, 4).join(", ")} and ${changed.length - 4} more`}.`,
    )
  })

  const account = Effect.fn("WorkspaceDO.account")(function* (
    workspace: WorkspaceName,
    viewer: Viewer | null,
    ask: Ask | null,
    origin: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    if (who.kind === "refused")
      return {
        kind: "refused" as const,
        message: refusalOf(workspace, who.admission) ?? null,
      }

    if (who.kind !== "person") return { kind: "refused" as const, message: null }

    const person = who.person
    const views = yield* connections.view(person, directory, origin, undefined)
    const names = yield* appNames()

    const consents = (yield* connections.consents(person.id)).map((c) => ({
      app: names.get(c.app) ?? "(an app since deleted)",
      connection: c.connection,
      tools: c.tools,
      granted: c.granted,
    }))

    // The connection asked about, and every account the app's openbelt.json binds to "viewer": its review page shows them all.
    const asking: { readonly asked: Asked | null; readonly accounts: ReadonlyArray<Asked> } =
      ask === null
        ? { asked: null, accounts: [] }
        : yield* Effect.gen(function* () {
            const unasked = (problem: string) => ({
              asked: { ...ask, problem, tools: [], consented: false },
              accounts: [],
            })

            if (yield* hiddenFrom(ask.app, person))
              return unasked(`there's no app "${ask.app}" in ${workspace}`)

            const calling = yield* Effect.result(callingApp(ask.app, ask.env))

            if (Result.isFailure(calling)) return unasked(calling.failure.message)

            const bound = calling.success

            if (!views.some((v) => v.connection === ask.connection))
              return unasked(`there's no connection "${ask.connection}" in ${workspace}`)

            if (connections.viewerTools(bound.tools, ask.connection).length === 0)
              return unasked(
                `${ask.app} doesn't ask to use your ${ask.connection}: its openbelt.json binds none of its tools to "viewer"`,
              )

            const accountItem = Effect.fnUntraced(function* (connection: string) {
              const offered = views.find((v) => v.connection === connection)?.tools ?? []
              const tools = connections.viewerTools(bound.tools, connection)
              const granted = yield* connections.consentOf(person.id, bound.id, connection)

              const shown: Asked = {
                ...ask,
                connection,
                problem: null,
                tools: tools.map((t) => ({
                  tool: `${connection}.${t}`,
                  description:
                    offered.find((v) => v.tool === `${connection}.${t}`)?.description ?? "",
                })),
                consented: granted !== undefined && tools.every((t) => granted.includes(t)),
              }

              return shown
            })

            const named = [
              ...new Set(
                Object.entries(bound.tools).flatMap(([qualified, binding]) =>
                  binding === "viewer" ? [qualified.split(".")[0] ?? ""] : [],
                ),
              ),
            ].filter((name) => views.some((v) => v.connection === name))

            const accounts = yield* Effect.forEach(named, accountItem)

            return {
              asked:
                accounts.find((a) => a.connection === ask.connection) ??
                (yield* accountItem(ask.connection)),
              accounts,
            }
          })

    const asks = yield* appAsks(person, views, names)

    const page: AccountData = {
      person: {
        email: person.email,
        name: person.name,
        role: person.role,
        avatar: yield* people.avatarOf(person.email),
      },
      connections: views,
      consents,
      asks,
      tokens: yield* people.tokensOf(person.id),
      signedIn: yield* oauth.signedIn(person.id),
      counts: yield* agentAppCounts(person.id),
      ask: asking.asked,
      accounts: asking.accounts,
      admins: yield* people.admins(),
      icons: yield* connections.icons(),
      added: yield* connections.added(),
      whoHas: person.role === "admin" ? yield* whoHas() : {},
    }

    return { kind: "page" as const, page }
  })

  /** A person's picture, for someone signed in here (/_avatars/<id>). */
  const avatarImage = Effect.fn("WorkspaceDO.avatarImage")(function* (
    viewer: Viewer | null,
    person: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    return who.kind === "person" ? yield* people.avatarImage(person) : undefined
  })

  /** The workspace's icon, for someone signed in here (/_icon). */
  const iconImage = Effect.fn("WorkspaceDO.iconImage")(function* (viewer: Viewer | null) {
    const who = yield* pageWho(viewer, null, null)

    return who.kind === "person" ? yield* people.iconImage() : undefined
  })

  /**
   * Someone signed in with Google arrived (base.ts carry): keep their Google picture as their avatar, unless they uploaded one or
   * it's the one kept already. A picture that can't be fetched leaves things as they were; signing in goes on either way.
   */
  const adoptPicture = Effect.fn("WorkspaceDO.adoptPicture")(function* (
    email: string,
    url: string,
  ) {
    const person = yield* people.find(email).pipe(Effect.orElseSucceed(() => null))

    if (person === null || person.status === "removed") return

    const source = yield* people.avatarSource(email)

    if (source === "upload" || source === url) return

    const got = yield* exchange(
      { kind: "picture", url, timeoutMs: 5_000, headers: { accept: "image/*" } },
      (answer) =>
        Effect.map(bytesUpTo(answer, AVATAR_MOST), (bytes) => ({
          status: answer.status,
          type: (answer.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "",
          bytes,
        })),
    ).pipe(Effect.orElseSucceed(() => null))

    if (
      got === null ||
      got.status !== 200 ||
      got.bytes === undefined ||
      !AVATAR_TYPES.includes(got.type)
    ) {
      yield* Effect.logInfo(
        `${email}: their Google picture wasn't kept (${got === null ? "unreachable" : `${got.status} ${got.type}`})`,
      )

      return
    }

    yield* people.setAvatar(person.id, got.type, new Uint8Array(got.bytes), url)
  })

  const accountAction = Effect.fn("WorkspaceDO.accountAction")(function* (
    workspace: WorkspaceName,
    viewer: Viewer | null,
    action: SettingsAction,
    fields: Readonly<Record<string, string>>,
    trace: string,
    origin: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    if (who.kind !== "person")
      return refusedNotice("nobody signed in here, so there's no account to change")

    const person = who.person

    if (isAdminAction(action))
      return yield* adminAction(workspace, person, action, fields, trace, origin)
    const field = (name: string) => fields[name] ?? ""

    /**
     * What the person chose in the page's two lists (dials.ts, an agent's Apps page); a form without them chooses everything. An
     * Apps page switching an agent from every app or the person's own to Some apps sends no list (it could be thousands of names):
     * the agent starts on the person's own apps.
     */
    const chosenOf = Effect.fnUntraced(function* () {
      if (fields["level"] === undefined && fields["apps"] === undefined) return HOLDS_ALL

      const starting =
        field("apps") === "some" && (field("start") === "every" || field("start") === "yours")

      const own = starting
        ? (yield* appDirectory.picks({
            q: "",
            offset: 0,
            limit: 10_000,
            seen: yield* seenFor(person.email, "yours"),
          })).apps.map((a) => a.name)
        : []

      return yield* heldFromForm({
        level: field("level"),
        apps: field("apps"),
        picked: starting ? own.join("\n") : field("picked"),
      })
    })

    const connection = field("connection")

    const log = (line: string) =>
      Effect.logInfo(`${workspace}: ${person.email} ${line} (settings)`).pipe(
        Effect.annotateLogs({ trace, workspace }),
      )

    const run: Effect.Effect<Notice, Refused, Runtime.HoldingTurn> = Match.value(action)
      .pipe(
        Match.when("token", () =>
          Effect.as(
            connections.setOwnToken(person, connection, field("token"), log, origin),
            doneNotice(`Your ${connectionLabel(connection)} token is set.`),
          ),
        ),
        Match.when("token/clear", () =>
          Effect.as(
            connections.setOwnToken(person, connection, undefined, log, origin),
            doneNotice(`Your ${connectionLabel(connection)} token is removed.`),
          ),
        ),
        Match.when("connect", () =>
          Effect.map(
            connections.startSignIn(
              person,
              connection,
              field("whose") === "workspace" ? "workspace" : "me",
              origin,
              field("here"),
              field("scope")
                .split(/[\s,]+/)
                .filter((s) => s !== ""),
            ),
            (started): Notice => ({ ...doneNotice("Signing in"), go: started.url }),
          ),
        ),
        Match.when("disconnect", () =>
          Effect.as(
            connections.disconnect(
              person,
              connection,
              field("whose") === "workspace" ? "workspace" : "me",
              log,
              origin,
            ),
            doneNotice(
              field("whose") === "workspace"
                ? `${connectionLabel(connection)} is disconnected for the workspace.`
                : `Your ${connectionLabel(connection)} is disconnected.`,
            ),
          ),
        ),
        Match.when("allow", () =>
          Effect.gen(function* () {
            const appName = field("app")

            if (yield* hiddenFrom(appName, person))
              return refusedNotice(`there's no app "${appName}" in ${workspace}`)

            const env = field("env")
            const calling = yield* callingApp(appName, env === "" ? undefined : env)

            // One Allow for every account on the app's review page: "connection" lists them, "tools:<connection>" each one's tools.
            const named = connection.split(",").filter((c) => c !== "")

            if (named.length === 0)
              return refusedNotice("name the connections to allow (connection=github,linear)")

            const allowed = yield* Effect.forEach(named, (name) =>
              Effect.gen(function* () {
                const seen = field(`tools:${name}`)
                  .split(",")
                  .filter((t) => t !== "")

                const granted = yield* connections.grant(person, calling, name, seen)
                const line = `allowed ${calling.name} to use their ${name} token for ${granted.join(", ")}`

                yield* log(line)
                yield* appDOs.getByName(calling.id).note("info", trace, `${person.email} ${line}`)

                return `${connectionLabel(name)} for ${granted.join(", ")}`
              }),
            )

            return doneNotice(
              `${calling.name} may use your ${and(allowed)} when you use it yourself: on its page, or through your agent.`,
            )
          }),
        ),
        Match.when("revoke", () =>
          Effect.gen(function* () {
            const appName = field("app")
            const record = yield* app(appName)

            if (record === null || (yield* hiddenFrom(appName, person)))
              return refusedNotice(`there's no app "${appName}" in ${workspace}`)

            // One app's row on Connections takes back every account it was allowed: "github,linear".
            const named = [...new Set(connection.split(",").filter((n) => n !== ""))]

            const gone = yield* Effect.filter(named, (name) =>
              connections.revokeConsent(person, record.id, name),
            )

            if (gone.length === 0)
              return refusedNotice(
                `${record.name} wasn't allowed your ${and(named.map(connectionLabel))}`,
              )

            yield* Effect.forEach(gone, (name) => {
              const line = `took back ${record.name}'s use of their ${name} token`

              return Effect.andThen(
                log(line),
                appDOs.getByName(record.id).note("info", trace, `${person.email} ${line}`),
              )
            })

            return doneNotice(
              `${record.name} can't use your ${and(gone.map(connectionLabel))} anymore.`,
            )
          }),
        ),
        Match.when("asks/dismiss", () =>
          Effect.gen(function* () {
            const appName = field("app")
            const record = yield* app(appName)

            if (record === null || (yield* hiddenFrom(appName, person)))
              return refusedNotice(`there's no app "${appName}" in ${workspace}`)

            // Not now on an app's card: every account it asked for ("connection" lists them).
            const named = connection.split(",").filter((c) => c !== "")

            yield* Effect.forEach(named, (name) =>
              Effect.andThen(
                connections.dismissAsk(person, record.id, name),
                log(`said not now to ${record.name}'s ask for their ${name}`),
              ),
            )

            return doneNotice(
              `Not now: ${record.name} asks again the next time its page needs your ${named.map((n) => connectionLabel(n)).join(" or ")}.`,
            )
          }),
        ),
        Match.when("mine/level", () =>
          Effect.gen(function* () {
            const level = Schema.decodeUnknownOption(Schema.Literals(["all", "read", "none"]))(
              field("level"),
            )

            if (Option.isNone(level)) return refusedNotice("choose all, read or none for yourself")

            yield* connections.setOwn(person, connection, { level: level.value }, log)

            const label = connectionLabel(connection)

            return doneNotice(
              Match.value(level.value).pipe(
                Match.when("all", () => `${label}: everything your workspace gives you.`),
                Match.when("read", () => `${label}: only the tools that read, for you.`),
                Match.when("none", () => `${label} is off for you. Turn it back on here any time.`),
                Match.exhaustive,
              ),
            )
          }),
        ),
        Match.when("mine/tool", () =>
          Effect.gen(function* () {
            const on = field("on") === "true"

            yield* connections.setOwn(person, connection, { tool: field("tool"), on }, log)

            return doneNotice(`${connection}.${field("tool")} is ${on ? "on" : "off"} for you.`)
          }),
        ),
        Match.when("mine/ask", () =>
          Effect.gen(function* () {
            const want = Schema.decodeUnknownOption(Schema.Literals(["read", "all"]))(field("want"))

            const asked = yield* connections.askMore(
              person,
              connection,
              Option.getOrUndefined(want),
              field("note"),
              directory,
              origin,
              log,
            )

            return doneNotice(`Asked for ${asked.asked} on ${connectionLabel(connection)}.`)
          }),
        ),
        Match.when("mine/unask", () =>
          Effect.gen(function* () {
            yield* connections.unask(person, connection, log)

            return doneNotice(`Took back your ask for more on ${connectionLabel(connection)}.`)
          }),
        ),
        Match.when("tokens/create", () =>
          Effect.gen(function* () {
            const days = field("days") === "" ? undefined : Number(field("days"))
            const label = field("label").slice(0, 60)

            if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 365))
              return yield* new Refused({ message: "a token lasts 1 to 365 days, or never" })

            const held = yield* chosenOf()
            const made = yield* people.makeToken(person, days, label, held.apps, held.level)

            yield* log(`made a token (${made.id})`)

            const notice: Notice = {
              ok: true,
              message: "Your new token. Copy it now: it's shown once.",
              made: { kind: "api", token: made.token, id: made.id, expires: made.expires },
            }

            return notice
          }),
        ),
        Match.when("tokens/revoke", () =>
          Effect.gen(function* () {
            yield* people.revokeToken(person, field("id"))
            yield* log(`revoked their token ${field("id")}`)

            return doneNotice(`Token ${field("id")} is revoked.`)
          }),
        ),
        Match.when("tokens/change", () =>
          Effect.gen(function* () {
            const held = yield* chosenOf()

            yield* people.setTokenApps(person.id, field("id"), held.apps)
            yield* people.setTokenLevel(person.id, field("id"), held.level)
            yield* log(`set token ${field("id")} to ${dialsLine(held.apps, held.level)}`)

            return doneNotice(`Saved: ${dialsLine(held.apps, held.level)}.`)
          }),
        ),
        Match.when("signins/change", () =>
          Effect.gen(function* () {
            const held = yield* chosenOf()

            if ((yield* oauth.setHeld(person.id, field("id"), held)) === 0)
              return yield* new Refused({
                message: `there's no agent "${field("id")}" signed in as you: reload the page to see the ones there are`,
              })

            yield* log(`set sign-in ${field("id")} to ${dialsLine(held.apps, held.level)}`)

            const saved = doneNotice(`Saved: ${dialsLine(held.apps, held.level)}.`)

            // An agent's Apps page sends where to go back to; the Agents page's Change sheet doesn't.
            if (field("return") === "") return saved

            return { ...saved, go: backOf(field("return")) }
          }),
        ),
        Match.when(Match.is("signins/connection", "signins/tool", "signins/tools"), (asked) =>
          Effect.gen(function* () {
            const signIn = (yield* oauth.signedIn(person.id)).find((g) => g.id === field("id"))

            if (signIn === undefined)
              return yield* new Refused({
                message: `there's no agent "${field("id")}" signed in as you: reload the page to see the ones there are`,
              })

            const views = yield* connections.view(person, directory, origin, undefined)
            const view = views.find((v) => v.connection === connection)

            if (view === undefined)
              return yield* new Refused({
                message: `there's no connection "${connection}" you can use: reload the page to see the ones there are`,
              })

            const tools = toolInfoOf(view)

            const map = asMap(
              signIn.connections,
              signIn.level,
              views.map((v) => v.connection),
            )

            const choice = Schema.decodeUnknownOption(
              Schema.Literals(["off", "read", "all", "custom"]),
            )(field("choice"))

            const next = Match.value(asked).pipe(
              Match.when("signins/connection", () =>
                Option.isSome(choice) ? choose(map, connection, choice.value, tools) : undefined,
              ),
              Match.when("signins/tool", () =>
                flipTool(map, connection, field("tool"), field("on") === "true", tools),
              ),
              Match.when("signins/tools", () => {
                const group = field("group")

                return group === "read" || group === "edit"
                  ? flipGroup(map, connection, group, field("on") === "true", tools)
                  : undefined
              }),
              Match.exhaustive,
            )

            if (next === undefined)
              return yield* new Refused({ message: "pick what the agent can do, then save again" })

            yield* oauth.setConnections(person.id, signIn.id, next)
            yield* log(
              `set sign-in ${signIn.id}'s ${connection} to ${JSON.stringify(next[connection] ?? "off")}`,
            )

            return { ...doneNotice("Saved."), go: backOf(field("return")) }
          }),
        ),
        Match.when("signins/app", () =>
          Effect.gen(function* () {
            const signIn = (yield* oauth.signedIn(person.id)).find((g) => g.id === field("id"))

            const picked =
              signIn === undefined
                ? undefined
                : onApps(signIn.apps, {
                    every: () => undefined,
                    yours: () => undefined,
                    some: (names) => names,
                  })

            if (signIn === undefined || picked === undefined)
              return yield* new Refused({
                message: `there's no agent "${field("id")}" on some apps signed in as you: reload the page`,
              })

            const named = field("app")

            const apps =
              field("on") === "true"
                ? [...new Set([...picked, named])].toSorted()
                : picked.filter((name) => name !== named)

            const held = yield* heldFromForm({
              level: signIn.level,
              apps: "some",
              picked: apps.join("\n"),
            })

            yield* oauth.setHeld(person.id, signIn.id, held)
            yield* log(`set sign-in ${signIn.id} to ${dialsLine(held.apps, held.level)}`)

            return { ...doneNotice("Saved."), go: backOf(field("return")) }
          }),
        ),
        Match.when("avatar", () =>
          Effect.gen(function* () {
            const type = field("type")

            const bytes = Uint8Array.fromBase64(field("base64"))

            if (!AVATAR_TYPES.includes(type) || bytes.byteLength === 0)
              return yield* new Refused({
                message: "choose a picture: a JPEG, PNG, WebP or GIF",
              })

            yield* people.setAvatar(person.id, type, bytes, "upload")
            yield* log("changed their picture")

            return { ...doneNotice("Your picture is changed."), go: backOf(field("return")) }
          }),
        ),
        Match.when("avatar/clear", () =>
          Effect.gen(function* () {
            yield* people.clearAvatar(person.id)
            yield* log("removed their picture")

            return { ...doneNotice("Your picture is removed."), go: backOf(field("return")) }
          }),
        ),
        Match.when("signins/revoke", () =>
          Effect.gen(function* () {
            const name = field("name")

            const out = yield* oauth.signOut(
              person.id,
              field("id"),
              `${person.email} signed it out in Settings`,
            )

            if (!out)
              return yield* new Refused({
                message: `there's no agent "${field("id")}" signed in as you: reload the page to see the ones there are`,
              })

            yield* log(`signed out the agent ${field("id")} (${name})`)

            return doneNotice(
              `Signed out ${name === "" ? field("id") : name}: its next request is refused.`,
            )
          }),
        ),
      )
      .pipe(
        Match.when("devices/want", () =>
          Effect.gen(function* () {
            const asked = field("app")
            const want = field("want") === "1"
            const seen = yield* seenFor(person.email)

            const [visible] = yield* (yield* sql.exec<{ n: number }>(
              `SELECT COUNT(*) AS n FROM apps a WHERE a.name = ? AND ${seen.where}`,
              asked,
              ...seen.bindings,
            )).toArray()

            if (want && (visible?.n ?? 0) === 0)
              return yield* new Refused({ message: `there's no app "${asked}"` })

            yield* devices.want(person.email, field("device"), asked, want)
            yield* log(`${want ? "asked for" : "removed"} ${asked} on device ${field("device")}`)

            return {
              ...doneNotice(want ? "Approve it on the computer." : "Removed."),
              go: "/settings/devices",
            }
          }),
        ),
        Match.when("devices/forget", () =>
          Effect.gen(function* () {
            yield* devices.forget(person.email, field("device"))
            yield* log(`forgot device ${field("device")}`)

            return { ...doneNotice("Forgotten."), go: "/settings/devices" }
          }),
        ),
        Match.exhaustive,
      )

    const answered = yield* recordedChange(
      {
        client: "page",
        person: person.email,
        tool: `/settings/${action}`,
        // A picture's bytes aren't kept in the log, only that it changed.
        text: JSON.stringify({ ...fields, base64: undefined }),
        trace,
      },
      run.pipe(
        Effect.map((notice) => ({ status: 200, notice })),
        Effect.catchTag("Refused", (e) =>
          Effect.succeed({ status: 403, notice: refusedNotice(e.said ?? e.message) }),
        ),
      ),
    )

    return answered.notice
  })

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
      scim: yield* people.scimStatus(50),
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

  const billingPage = Effect.fn("WorkspaceDO.billingPage")(function* (viewer: Viewer | null) {
    const who = yield* pageWho(viewer, null, null)
    const admins = yield* people.admins()

    if (who.kind !== "person" || who.person.role !== "admin")
      return { kind: "refused" as const, admins }

    return { kind: "page" as const, page: yield* billingSnapshot() }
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

    const calls = yield* connections.activity(undefined, undefined, undefined, 500)
    const labels = new Map((yield* people.tokenLabels()).map((t) => [t.id, t.label] as const))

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
    ]

    const fits = matches(asked)

    const filtered = all
      .filter((event) =>
        fits({
          ...event,
          agent: agentName(event.source, event.client),
          words: [event.tool, event.person, event.client, event.token, event.app, event.trace],
        }),
      )
      .toSorted((a, b) => b.at.localeCompare(a.at))

    const now = Date.now()

    const counts = yield* hours.since(hourOf(new Date(now - 7 * 86_400_000).toISOString()))

    const page = Math.min(asked.page, Math.max(0, Math.ceil(filtered.length / 50) - 1))

    const data: EventsData = {
      shown: { ...asked, page },
      events: filtered.slice(page * 50, (page + 1) * 50),
      total: filtered.length,
      retained: all.length,
      people: [...new Set(all.map((event) => event.person))],
      tools: [...new Set(all.map((event) => event.tool))],
      apps: [...new Set(all.map((event) => event.app))],
      agents: [...new Set(all.map((event) => agentName(event.source, event.client)))],
      chart: chartOf(counts, asked, now),
    }

    return { kind: "page" as const, page: data }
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

  /** The last few calls one of the viewer's own agents made (its sign-in's or token's id), newest first, for the agent's page. */
  const agentUses = Effect.fn("WorkspaceDO.agentUses")(function* (
    viewer: Viewer | null,
    credential: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    if (who.kind !== "person") return []

    const calls = yield* toolCalls.list({
      person: who.person.email,
      credential,
      app: undefined,
      tool: undefined,
      outcome: undefined,
      limit: 8,
    })

    return calls.map((t) => ({ at: t.at, tool: t.tool, app: t.app, outcome: t.outcome }))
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

    const uses = [
      ...tools.map((t) => ({ at: t.at, tool: t.tool, app: t.app, outcome: t.outcome })),
      ...calls.map((c) => ({
        at: new Date(c.at).toISOString(),
        tool: `${c.connection}.${c.tool}`,
        app: c.app,
        outcome: c.outcome,
      })),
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
      const none: NavCounts = { needs: 0, requests: 0 }

      return none
    }

    const views = yield* connections.view(who.person, directory, origin, undefined)

    const needs = needsOf({
      connections: views,
      asks: yield* appAsks(who.person, views, yield* appNames()),
    })

    const counts: NavCounts = {
      needs: needs.apps.size + needs.stopped.length,
      requests:
        who.person.role === "admin"
          ? yield* connections.askCount(yield* people.active(EVERYONE))
          : 0,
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
    account,
    avatarImage,
    iconImage,
    adoptPicture,
    accountAction,
    workspacePage,
    billingPage,
    eventsPage,
    recentUses,
    agentUses,
    personDetail,
    navCounts,
    requestPage,
    devicesPage,
    desktopDevice,
    asksPage,
  }
}
