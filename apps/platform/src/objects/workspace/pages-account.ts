import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { type SignInGrantChange, updateSignInConnectionGrant } from "./signins-grants.ts"
import { connectionLabel } from "../../connections/labels.ts"
import {
  type AdminAction,
  dialsLine,
  heldFromForm,
  HOLDS_ALL,
  isAdminAction,
  isOwnAction,
  onApps,
  type Person,
  Refused,
  type Viewer,
  type WorkspaceName,
} from "@openbelt/model"
import { bytesUpTo, exchange } from "../../lib/outbound.ts"
import { refusalOf } from "../../people/index.ts"
import type { SettingsSlot } from "../../plugins/contracts/index.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { and, AVATAR_MOST, AVATAR_TYPES, backOf, type WorkspaceBase } from "./context.ts"
import {
  type AccountData,
  type Ask,
  type Asked,
  doneNotice,
  type Notice,
  refusedNotice,
} from "./view-models.ts"

type PagesAccountDeps = {
  readonly adminAction: (
    workspace: WorkspaceName,
    caller: Person,
    action: AdminAction,
    fields: Readonly<Record<string, string>>,
    trace: string,
    origin: string,
  ) => Effect.Effect<Notice, Refused, Runtime.HoldingTurn>
  readonly slotAction: (
    workspace: WorkspaceName,
    caller: Person,
    slot: SettingsSlot,
    action: string,
    fields: Readonly<Record<string, string>>,
    trace: string,
    origin: string,
  ) => Effect.Effect<Notice, Refused, Runtime.HoldingTurn>
}

export const openWorkspacePagesAccount = (base: WorkspaceBase, deps: PagesAccountDeps) => {
  const {
    sql,
    appDOs,
    appDirectory,
    app,
    hiddenFrom,
    devices,
    recordedChange,
    connections,
    oauth,
    people,
    seenFor,
    agentAppCounts,
    callingApp,
    directory,
    pageWho,
    appNames,
    appAsks,
    whoHas,
  } = base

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
    action: string,
    fields: Readonly<Record<string, string>>,
    trace: string,
    origin: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    if (who.kind !== "person")
      return refusedNotice("nobody signed in here, so there's no account to change")

    const person = who.person

    if (isAdminAction(action))
      return yield* deps.adminAction(workspace, person, action, fields, trace, origin)

    if (!isOwnAction(action)) {
      const slot = platformPlugins.settingsSlots().find((s) => s.actions.includes(action))

      if (slot === undefined) return refusedNotice("There's no such change.")

      return yield* deps.slotAction(workspace, person, slot, action, fields, trace, origin)
    }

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
          field("whose") === "workspace"
            ? Effect.as(
                connections.setWorkspaceToken(person, connection, field("token"), log, origin),
                doneNotice(`The workspace's ${connectionLabel(connection)} API key is set.`),
              )
            : Effect.as(
                connections.setOwnToken(person, connection, field("token"), log, origin),
                doneNotice(`Your ${connectionLabel(connection)} token is set.`),
              ),
        ),
        Match.when("token/clear", () =>
          field("whose") === "workspace"
            ? Effect.as(
                connections.setWorkspaceToken(person, connection, undefined, log, origin),
                doneNotice(`The workspace's ${connectionLabel(connection)} API key is removed.`),
              )
            : Effect.as(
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
        Match.when(Match.is("mine/tool", "mine/tools"), (asked) =>
          Effect.gen(function* () {
            const on = field("on") === "true"

            if (asked === "mine/tool") {
              yield* connections.setOwn(person, connection, { tool: field("tool"), on }, log)

              return doneNotice(`${connection}.${field("tool")} is ${on ? "on" : "off"} for you.`)
            }

            const group = field("group")

            if (group !== "read" && group !== "edit")
              return refusedNotice("choose read or edit tools to turn on or off")

            yield* connections.setOwn(person, connection, { group, on }, log)

            return doneNotice(
              `${group === "read" ? "Read" : "Edit"} tools are ${on ? "on" : "off"} for you.`,
            )
          }),
        ),
        Match.when("mine/ask", () =>
          Effect.gen(function* () {
            const want = Schema.decodeUnknownOption(Schema.Literals(["read", "all"]))(field("want"))

            yield* connections.askMore(
              person,
              connection,
              Option.getOrUndefined(want),
              field("note"),
              directory,
              origin,
              log,
            )

            return doneNotice("Request sent")
          }),
        ),
        Match.when("mine/unask", () =>
          Effect.gen(function* () {
            yield* connections.unask(person, connection, log)

            return doneNotice("Request taken back")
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

            return doneNotice("Token revoked")
          }),
        ),
        Match.when("tokens/change", () =>
          Effect.gen(function* () {
            const held = yield* chosenOf()

            yield* people.setTokenApps(person.id, field("id"), held.apps)
            yield* people.setTokenLevel(person.id, field("id"), held.level)
            yield* log(`set token ${field("id")} to ${dialsLine(held.apps, held.level)}`)

            if (field("return") === "")
              return doneNotice(`Saved: ${dialsLine(held.apps, held.level)}.`)

            return { ...doneNotice("Saved"), go: backOf(field("return")) }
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

            // An agent's Apps page sends where to go back to; the Agents page's Change sheet doesn't.
            if (field("return") === "")
              return doneNotice(`Saved: ${dialsLine(held.apps, held.level)}.`)

            return { ...doneNotice("Saved"), go: backOf(field("return")) }
          }),
        ),
        Match.when(Match.is("signins/connection", "signins/tool", "signins/tools"), (asked) =>
          Effect.gen(function* () {
            const change: SignInGrantChange | undefined = Match.value(asked).pipe(
              Match.when("signins/connection", (): SignInGrantChange | undefined => {
                const choice = Schema.decodeUnknownOption(
                  Schema.Literals(["off", "read", "all", "custom"]),
                )(field("choice"))

                return Option.isSome(choice)
                  ? {
                      kind: "connection",
                      id: field("id"),
                      connection,
                      choice: choice.value,
                    }
                  : undefined
              }),
              Match.when("signins/tool", (): SignInGrantChange => ({
                kind: "tool",
                id: field("id"),
                connection,
                tool: field("tool"),
                on: field("on") === "true",
              })),
              Match.when("signins/tools", (): SignInGrantChange | undefined => {
                const group = field("group")

                return group === "read" || group === "edit"
                  ? {
                      kind: "tools",
                      id: field("id"),
                      connection,
                      group,
                      on: field("on") === "true",
                    }
                  : undefined
              }),
              Match.exhaustive,
            )

            if (change === undefined)
              return yield* new Refused({ message: "pick what the agent can do, then save again" })

            const updated = yield* updateSignInConnectionGrant(base, person, origin, change)

            yield* log(
              `set sign-in ${updated.id}'s ${connection} to ${JSON.stringify(updated.grant)}`,
            )

            return { ...doneNotice("Saved"), go: backOf(field("return")) }
          }),
        ),
        Match.when("signins/app", () =>
          Effect.gen(function* () {
            const signIn = (yield* oauth.signedIn(person.id)).find((g) => g.id === field("id"))

            const token =
              signIn === undefined
                ? (yield* people.tokensOf(person.id)).find((t) => t.id === field("id"))
                : undefined

            const target = signIn ?? token

            const picked =
              target === undefined
                ? undefined
                : onApps(target.apps, {
                    every: () => undefined,
                    yours: () => undefined,
                    some: (names) => names,
                  })

            if (target === undefined || picked === undefined)
              return yield* new Refused({
                message: `there's no agent "${field("id")}" on some apps signed in as you: reload the page`,
              })

            const named = field("app")

            const apps =
              field("on") === "true"
                ? [...new Set([...picked, named])].toSorted()
                : picked.filter((name) => name !== named)

            const held = yield* heldFromForm({
              level: target.level,
              apps: "some",
              picked: apps.join("\n"),
            })

            if (signIn !== undefined) {
              yield* oauth.setHeld(person.id, signIn.id, held)
              yield* log(`set sign-in ${signIn.id} to ${dialsLine(held.apps, held.level)}`)
            } else {
              yield* people.setTokenApps(person.id, target.id, held.apps)
              yield* log(`set token ${target.id} to ${dialsLine(held.apps, held.level)}`)
            }

            return { ...doneNotice("Saved"), go: backOf(field("return")) }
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

            return { ...doneNotice("Device removed."), go: "/settings/devices" }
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

  return {
    account,
    avatarImage,
    iconImage,
    adoptPicture,
    accountAction,
  }
}
