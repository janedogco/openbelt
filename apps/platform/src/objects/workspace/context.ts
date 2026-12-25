import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { openActivityHours } from "../../activity/hours.ts"
import type { AI_CONFIG } from "../../lib/ai-shared.ts"
import type ApexDO from "../apex/index.ts"
import type AppDO from "../app/index.ts"
import {
  UNLIMITED_WORKSPACE_QUOTA,
  type WorkspaceModulePhase1,
  type WorkspaceModulePhase2,
  type WorkspaceQuota,
  type WorkspaceUsage,
} from "../../plugins/contracts/index.ts"
import { openClaims } from "./claims.ts"
import {
  type CallingApp,
  type Directory,
  openConnections,
  type PageWho,
} from "../../connections/index.ts"
import { type Listed, openDirectory, type Seen } from "./directory.ts"
import { reachedBy, reaches, seenBy, standingOf } from "../../auth/door.ts"
import { openJoinAsks } from "./joins.ts"
import { endSessionsOf, openLogin } from "../../auth/login.ts"
import { openHeadlessTickets } from "../../auth/headless-tickets.ts"
import type { Mailer } from "../../lib/mail.ts"
import {
  type AgentApps,
  type ConnectionView,
  CredentialOwner,
  type Environment,
  type Json,
  type Person,
  type PersonId,
  Refused,
  type StoredView,
  type Viewer,
  WorkspaceName,
} from "@openbelt/model"
import { ACCESS_PREFIX, openOAuth } from "../../auth/oauth.ts"
import { type Admission, openPeople, type TokenCheck } from "../../people/index.ts"
import { openPush } from "./push.ts"
import type { openHosts } from "../../auth/session.ts"
import { openFunctionRuns } from "../../activity/function-runs.ts"
import { keptArgs, openToolCalls } from "../../activity/tool-calls.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { openTrial, shutUntilClaimed } from "./trials.ts"
import { type Reach } from "../../lib/upstream-egress.ts"
import type { WhoHas } from "./view-models.ts"

export type Row = {
  name: string
  id: string
  owner: string
  created: string
  description: string
}

export const EVERYONE = 1000

/** A list as one phrase: "GitHub, Linear and Slack". */
export const and = (items: ReadonlyArray<string>) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`

/** How often the directory asks an app made before it for its entry (WorkspaceDO.fill). */
export const FILL_EVERY_MS = 2000

export const APPS = "SELECT name, id, owner, created, description FROM apps"

export const RUNS_AS = {
  me: "their own token",
  workspace: "the workspace's token",
  none: "no token",
} as const

export type EnvRow = {
  name: string
  note: string
  touched: number
  touched_by: string
  apps: string
}

export const ENVIRONMENTS = `SELECT e.name, e.note, e.touched, e.touched_by,
  COALESCE((SELECT json_group_array(name) FROM (SELECT a.name FROM environment_apps m
    JOIN apps a ON a.id = m.app_id WHERE m.env = e.name ORDER BY a.name)), '[]') AS apps
  FROM environments e`

const decodeNames = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)))

export const failed = (message: string) => ({
  ok: false as const,
  connection: null,
  back: "",
  allowed: false,
  message,
})

export const allowAfterSignIn = (back: string, connection: string) => {
  if (!back.startsWith("/connections?")) return undefined

  const query = new URLSearchParams(back.slice("/connections?".length))
  const app = query.get("app")
  const tools = query.get("tools")
  const env = query.get("env")

  if (query.get("next") !== "allow" || query.get("connect") !== connection) return undefined

  if (app === null || app === "" || tools === null) return undefined

  return {
    app,
    env: env === null || env === "" ? undefined : env,
    tools: tools.split(",").filter((t) => t !== ""),
  }
}

export const decodeRename = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ to: Schema.String })),
)

export const decodeWorkspaceName = Schema.decodeUnknownOption(WorkspaceName)

export const toEnvironment = (row: EnvRow): Environment => ({
  env: row.name,
  note: row.note,
  apps: decodeNames(row.apps),
  lastWrite: new Date(row.touched).toISOString(),
  by: row.touched_by,
})

export const CONNECTION_ROUTES =
  /^(?:workspace\/(?:connections|access|explain|activity)|me\/connections)(?:\/|$)/

const refusalOfAnswer = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.String, said: Schema.optionalKey(Schema.String) }),
)

/** What a settings page says of a refused answer: its line for people, else its error. */
export const refusalSaid = (body: Readonly<Record<string, Json>>) =>
  Option.match(refusalOfAnswer(body), {
    onNone: () => "it was refused",
    onSome: (r) => r.said ?? r.error,
  })

export const Renamed = Schema.decodeUnknownOption(
  Schema.Struct({ workspace: Schema.String, from: Schema.String }),
)

export const AddedConnection = Schema.decodeUnknownOption(
  Schema.Struct({
    connection: Schema.Struct({ name: Schema.String, credential: CredentialOwner }),
    listed: Schema.Struct({ waiting: Schema.optional(Schema.String) }),
  }),
)

/** The POSTs that change nothing (their questions are too long for a URL): not kept as changes. */
export const READ_ONLY_POSTS: ReadonlySet<string> = new Set([
  "workspace/explain",
  "workspace/activity",
])

const SIDEBAR_NEW = 3

/** The pictures a person may have, and the most one may be (a page makes an upload 256 pixels across first). */
export const AVATAR_TYPES: ReadonlyArray<string> = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]

export const AVATAR_MOST = 1_000_000

/** Back to the page a form named (a path here), else Settings. */
export const backOf = (path: string) => (/^\/(?!\/)[^\s]*$/.test(path) ? path : "/settings")

type WorkspaceState = Effect.Success<typeof Runtime.DurableObjectState>

type AppNamespace = Effect.Success<typeof AppDO>

type ApexNamespace = Effect.Success<typeof ApexDO>

type ApexStub = ReturnType<ApexNamespace["getByName"]>

type OpenedWorkspaceModule = {
  readonly id: string
  readonly memberNames: ReadonlyArray<string>
  readonly initQuota: WorkspaceModulePhase1
}

type AiConfig = Effect.Success<typeof AI_CONFIG>

export type WorkspaceConfig = {
  readonly idleMs: number
  readonly secretsKey: Redacted.Redacted
  readonly reach: Reach
  readonly accessMs: number
  readonly outside: ReturnType<typeof openHosts>
  readonly localAdmin: string | null
  readonly openedModules: ReadonlyArray<OpenedWorkspaceModule>
  readonly aiConfig: AiConfig
  readonly appMailer: Mailer
}

export const createWorkspaceBase = Effect.fnUntraced(function* (
  state: WorkspaceState,
  appDOs: AppNamespace,
  apex: ApexStub,
  config: WorkspaceConfig,
  listed: (email: string) => Effect.Effect<void, never, Runtime.HoldingTurn>,
  onPersonRemoved: (person: PersonId) => Effect.Effect<void, never, Runtime.HoldingTurn>,
  onRegrouped: (email: string) => Effect.Effect<void, never, Runtime.HoldingTurn>,
  peopleEpoch?: () => number,
) {
  const { sql, kv } = state.storage

  const filesUsed = Effect.fnUntraced(function* () {
    // Stored files and the holds of uploads under way; a lapsed hold (its process died mid-upload) counts for nothing.
    const [row] = yield* (yield* sql.exec<{ n: number | null }>(
      "SELECT (SELECT COALESCE(SUM(bytes), 0) FROM file_usage) + (SELECT COALESCE(SUM(bytes), 0) FROM file_holds WHERE until > ?) AS n",
      Date.now(),
    )).toArray()

    return row?.n ?? 0
  })

  const dataUsed = Effect.fnUntraced(function* () {
    const [row] = yield* (yield* sql.exec<{ n: number | null }>(
      "SELECT SUM(bytes) AS n FROM data_usage",
    )).toArray()

    return row?.n ?? 0
  })

  let quota: WorkspaceQuota = UNLIMITED_WORKSPACE_QUOTA

  const modulePhase2s: Array<{
    readonly id: string
    readonly memberNames: ReadonlyArray<string>
    readonly initMembers: WorkspaceModulePhase2
  }> = []

  for (const mod of config.openedModules) {
    const p1 = yield* mod.initQuota(state.storage)

    if (p1.quota !== undefined) quota = p1.quota

    modulePhase2s.push({
      id: mod.id,
      memberNames: mod.memberNames,
      initMembers: p1.initMembers,
    })
  }

  const appDirectory = yield* openDirectory(state.storage)

  const app = Effect.fn("WorkspaceDO.app")(function* (name: string) {
    const [row] = yield* (yield* sql.exec<Row>(`${APPS} WHERE name = ?`, name)).toArray()

    return row ?? null
  })

  /** App `name` with who owns it, who can view it, and whether it is sealed by an active owner-schedule grant. */
  const standable = Effect.fnUntraced(function* (name: string) {
    const [row] = yield* (yield* sql.exec<Row & { owner_person: string | null; view: string }>(
      "SELECT name, id, owner, created, description, owner_person, view FROM apps WHERE name = ?",
      name,
    )).toArray()

    if (row === undefined) return null

    const [sealedRow] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT EXISTS (SELECT 1 FROM owner_schedule_grants WHERE app_id = ?) AS n",
      row.id,
    )).toArray()

    const { owner_person: ownedBy, view: kept, ...record } = row
    const view: StoredView = kept === "private" ? "private" : "workspace"
    const sealed = (sealedRow?.n ?? 0) === 1

    return { record, view, sealed, owned: { owner: record.owner, ownedBy, view, sealed } }
  })

  /** Whether app `name` is private from `person`: they may not open it, and no list names it to them. */
  const hiddenFrom = Effect.fn("WorkspaceDO.hiddenFrom")(function* (
    name: string,
    person: { readonly id: string; readonly email: string; readonly role: string },
  ) {
    const found = yield* standable(name)

    return found !== null && standingOf(person, found.owned) === "none"
  })

  const describe = Effect.fn("WorkspaceDO.describe")(function* (name: string, description: string) {
    yield* sql.exec("UPDATE apps SET description = ? WHERE name = ?", description, name)

    const row = yield* app(name)

    if (row !== null) yield* appDirectory.reindex(row.id)
  })

  const previewLive = (env: string) =>
    kv.get<{ readonly by: string; readonly at: string }>(`preview-live:${env}`) ?? null

  const aiSealer = yield* Runtime.sealing(Redacted.value(config.secretsKey))
  const push = yield* openPush(state.storage, aiSealer)
  yield* sql.exec("DROP TABLE IF EXISTS device_installs")
  yield* sql.exec("DROP TABLE IF EXISTS devices")
  yield* sql.exec("DROP TABLE IF EXISTS studio_mcp_leases")

  const disconnect = Effect.fnUntraced(function* (
    email: string,
    ids: ReadonlyArray<string>,
    why: string,
    kind: "removed" | "regrouped" | "signed_out",
  ) {
    if (kind === "removed") {
      yield* push.forget(email)
      yield* sql.exec("DELETE FROM app_auto_update WHERE email = ?", email)
      yield* sql.exec("DELETE FROM device_apps WHERE person = ?", email)
      yield* sql.exec("DELETE FROM app_pins WHERE person = ?", email)
      yield* sql.exec(
        "DELETE FROM app_collection_items WHERE collection_id IN (SELECT id FROM app_collections WHERE person = ?)",
        email,
      )
      yield* sql.exec("DELETE FROM app_collections WHERE person = ?", email)
    }

    const closed = yield* Runtime.away(
      Effect.forEach(ids, (id) => appDOs.getByName(id).disconnect(email, why, kind), {
        concurrency: 8,
      }),
    )

    if (kind === "regrouped") yield* onRegrouped(email)

    return closed.reduce((sum, n) => sum + n, 0)
  })

  const hours = yield* openActivityHours(state.storage)

  const toolCalls = yield* openToolCalls(state.storage, hours, (entry) => {
    platformPlugins.audit.emit({
      ...entry,
      workspaceId: state.id.toString(),
    })
  })

  const functionRuns = yield* openFunctionRuns(state.storage, hours)

  /**
   * A change made over HTTP, a token's POST to /_workspace/... or /_me/... (client "api") or a settings page's form (client
   * "page", an admin's as the route it takes, a person's own as /settings/<action>): a tool_calls row like an agent's tool call, so activity lists who changed what, how, and what became of it. An
   * agent's tool calls (McpDO) keep their own rows, so management's calls aren't kept here again.
   */
  const recordedChange = Effect.fnUntraced(function* <A extends { readonly status: number }, E, R>(
    change: (
      | { readonly client: "api"; readonly credential: string }
      | { readonly client: "page" }
    ) & {
      readonly person: string
      readonly tool: string
      readonly text: string
      readonly trace: string
    },
    run: Effect.Effect<A, E, R>,
  ) {
    const started = Date.now()
    const exit = yield* Effect.exit(run)
    const status = Exit.isSuccess(exit) ? exit.value.status : 500

    const args = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
      change.text,
    ).pipe(Effect.orElseSucceed((): Json => (change.text === "" ? null : "[not kept]")))

    yield* toolCalls.record({
      at: new Date(started).toISOString(),
      trace: change.trace,
      person: change.person,
      client: change.client,
      session: "",
      credential: change.client === "api" ? change.credential : "",
      tool: change.tool,
      app: "",
      args: keptArgs(change.tool, args),
      outcome:
        status < 300 ? "ok" : status === 400 ? "invalid" : status >= 500 ? "defect" : "refused",
      ms: Date.now() - started,
      error: Exit.isSuccess(exit) ? "" : "OpenBelt failed inside",
    })

    return yield* exit
  })

  const connections = yield* openConnections(
    state.id.toString(),
    state.storage,
    Redacted.value(config.secretsKey),
    config.reach,
    config.outside,
    toolCalls,
    hours,
    quota.checkConnectionAccessControls,
  )

  yield* hours.fill()

  let onGrantRevoked:
    | ((grant: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined

  let onTokenRevoked:
    | ((tokenId: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined

  let revokePersonStudioWs:
    | ((person: PersonId, by: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined

  const oauth = yield* openOAuth(
    state.storage,
    config.reach,
    config.accessMs,
    Redacted.value(config.secretsKey),
    (grant) => (onGrantRevoked === undefined ? Effect.void : onGrantRevoked(grant)),
  )

  let extraHiddenAppNames:
    | (() => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>)
    | undefined

  let extraOnPersonRemoved:
    | ((person: PersonId, by: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined

  let extraOnGrantRevoked:
    | ((grant: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined

  const setModuleHooks = (hooks: {
    readonly hiddenAppNames?:
      | (() => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>)
      | undefined
    readonly onPersonRemoved?:
      | ((person: PersonId, by: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
      | undefined
    readonly onGrantRevoked?:
      | ((grant: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
      | undefined
  }) => {
    extraHiddenAppNames = hooks.hiddenAppNames
    extraOnPersonRemoved = hooks.onPersonRemoved
    extraOnGrantRevoked = hooks.onGrantRevoked
  }

  const forget = Effect.fnUntraced(function* (person: PersonId, by: string) {
    yield* oauth.signOutPerson(person, `the person was removed from the workspace by ${by}`)
    yield* endSessionsOf(state.storage, person)
    yield* onPersonRemoved(person)

    if (extraOnPersonRemoved !== undefined) yield* extraOnPersonRemoved(person, by)

    if (revokePersonStudioWs !== undefined) yield* revokePersonStudioWs(person, by)

    return yield* connections.forgetPerson(person)
  })

  const people = yield* openPeople(
    state.storage,
    disconnect,
    forget,
    connections.forgetGroup,
    listed,
    () => shutUntilClaimed(state.storage),
    {
      checkAddPerson: quota.checkPeopleLimit,
      checkScim: quota.checkScim,
    },
    (tokenId) => (onTokenRevoked === undefined ? Effect.void : onTokenRevoked(tokenId)),
    config.localAdmin,
    state.id.toString(),
    peopleEpoch,
  )

  const login = yield* openLogin(state.storage, people)

  const headlessTickets = yield* openHeadlessTickets(state.storage)

  const agentDOs = Runtime.namespaceOf<{
    readonly disconnectGrant: (grant: string, why: string) => Effect.Effect<number>
  }>("AgentDO")

  const disconnectStudioActors = Effect.fnUntraced(function* (
    actors: ReadonlyArray<string>,
    grant: string,
    why: string,
  ) {
    if (actors.length === 0) return

    yield* Runtime.tell(
      Effect.forEach(
        actors,
        (actorId) => agentDOs.getByName(actorId).disconnectGrant(grant, why).pipe(Effect.ignore),
        { concurrency: 8 },
      ),
    )
  })

  revokePersonStudioWs = Effect.fnUntraced(function* (person: PersonId, by: string) {
    const actors = yield* headlessTickets.revokePersonStudioWs(state.id.toString(), person)

    yield* disconnectStudioActors(actors, "*", `the person was removed by ${by}`)
  })

  onTokenRevoked = Effect.fnUntraced(function* (tokenId: string) {
    const actors = yield* headlessTickets.revokeGrant(tokenId)

    yield* disconnectStudioActors(actors, tokenId, "its API token was revoked")
  })

  onGrantRevoked = Effect.fnUntraced(function* (grant: string) {
    const actors = yield* headlessTickets.revokeGrant(grant)

    yield* disconnectStudioActors(actors, grant, "its OAuth sign-in was revoked")

    if (extraOnGrantRevoked !== undefined) yield* extraOnGrantRevoked(grant)

    for (const email of yield* login.endParent(`grant:${grant}`)) {
      const ids = (yield* (yield* sql.exec<{ app: string }>(
        "SELECT v.app FROM visits v JOIN people p ON p.id = v.person WHERE p.email = ?",
        email,
      )).toArray()).map((v) => v.app)

      if (ids.length === 0) continue

      yield* Runtime.tell(
        Effect.forEach(
          ids,
          (id) =>
            appDOs
              .getByName(id)
              .disconnect(email, "its OAuth sign-in was revoked", "signed_out")
              .pipe(Effect.ignore),
          { concurrency: 8 },
        ),
      )
    }
  })

  const trial = openTrial(state.storage, people)

  const ownerClaim = yield* openClaims(state.storage, people, login)

  const joinAsks = yield* openJoinAsks(state.storage, {
    known: (email) => Effect.map(people.standing(email), (s) => s.status !== "none"),
  })

  /**
   * Which apps the lists name to `who` (a person's id or email; null for nobody signed in), or to their agent holding `apps`:
   * door.ts seenBy and reachedBy.
   */
  const seenFor = Effect.fnUntraced(function* (who: string | null, apps: AgentApps = "every") {
    const found =
      who === null ? null : yield* people.find(who).pipe(Effect.orElseSucceed(() => null))

    const person = found === null || found.status === "removed" ? null : found
    const seen = seenBy(person)

    const hiddenNames =
      extraHiddenAppNames === undefined ? [] : [...new Set(yield* extraHiddenAppNames())]

    const hiddenClause =
      hiddenNames.length === 0
        ? ""
        : ` AND a.name NOT IN (${hiddenNames.map(() => "?").join(", ")})`

    const visible = {
      where: `(${seen.where})${hiddenClause}`,
      bindings: [...seen.bindings, ...hiddenNames],
    }

    if (apps === "every") return visible

    const reached = reachedBy(apps, person ?? { id: "", email: "" })

    return {
      where: `(${visible.where}) AND (${reached.where})`,
      bindings: [...visible.bindings, ...reached.bindings],
    }
  })

  /** How many apps person `viewer` (an id) can use, and how many of those they own: what the agent choices count. */
  const agentAppCounts = Effect.fnUntraced(function* (viewer: string) {
    const count = Effect.fnUntraced(function* (apps: AgentApps) {
      const seen = yield* seenFor(viewer, apps)

      const [row] = yield* (yield* sql.exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM apps a WHERE ${seen.where}`,
        ...seen.bindings,
      )).toArray()

      return row?.n ?? 0
    })

    return { every: yield* count("every"), yours: yield* count("yours") }
  })

  /** The first of `names` an agent holding `apps` for `person` may not use, if any (door.ts reaches). */
  const outsideOf = Effect.fnUntraced(function* (
    apps: AgentApps,
    person: { readonly id: string; readonly email: string },
    names: ReadonlyArray<string>,
  ) {
    if (apps === "every") return undefined

    for (const name of names) {
      const found = yield* standable(name)

      if (!reaches(apps, person, name, found?.owned ?? null)) return name
    }

    return undefined
  })

  const sidebarOf = Effect.fnUntraced(function* (
    viewer: string | null,
    seen: Seen,
    pre?: {
      readonly newest?: ReadonlyArray<Listed>
      readonly allApps?: ReadonlyArray<Listed> | undefined
    },
  ) {
    const pinned = viewer === null ? [] : yield* appDirectory.pinnedBy(viewer, seen)
    const pinnedIds = new Set(pinned.map((a) => a.id))
    const need = SIDEBAR_NEW + pinnedIds.size

    const candidates =
      pre?.newest !== undefined && (pre.newest.length >= need || pre.allApps !== undefined)
        ? pre.newest
        : pre?.allApps !== undefined
          ? [...pre.allApps].toSorted((a, b) => b.created.localeCompare(a.created))
          : (yield* appDirectory.page(
              {
                q: "",
                sort: "created",
                offset: 0,
                limit: need,
                seen,
              },
              null,
            )).apps

    const newest: Array<{ readonly app: Listed; readonly time: string }> = []
    const seenIds = new Set<string>()

    for (const item of candidates) {
      if (pinnedIds.has(item.id) || seenIds.has(item.id)) continue
      newest.push({ app: item, time: item.created })
      seenIds.add(item.id)

      if (newest.length >= SIDEBAR_NEW) break
    }

    const counts = yield* appDirectory.countsFor(viewer, seen)

    return { pinned, newest, counts }
  })

  /**
   * The app `name`, who can view it (as the workspace keeps it) and what `viewer` may do with its panel in the frame: manage it
   * (its owner, a workspace admin), see its link and who can view it (a member who may open it), or nothing. Null when there's
   * no such app.
   */
  const panelOf = Effect.fn("WorkspaceDO.panelOf")(function* (name: string, viewer: Viewer | null) {
    const found = yield* standable(name)

    if (found === null) return null

    const admission = viewer === null ? null : yield* people.admit(viewer)
    const person = admission?.kind === "member" ? admission.person : null

    const pinned = person !== null && (yield* appDirectory.isPinned(person.email, found.record.id))

    const [look] = yield* (yield* sql.exec<{
      title: string | null
      color: string | null
      icon: string | null
    }>(
      "SELECT title, color, icon FROM directory WHERE app_id = ? LIMIT 1",
      found.record.id,
    )).toArray()

    const access = standingOf(person, found.owned)

    return {
      record: found.record,
      view: found.view,
      access,
      hidden: access === "none" && (viewer !== null || found.view === "private"),
      devices:
        person && access !== "none"
          ? yield* appDirectory.deviceChoices(person.email, found.record.id)
          : [],
      pinned,
      title: look?.title ?? null,
      color: look?.color ?? null,
      icon: look?.icon ?? null,
    }
  })

  const workspaceUsage = Effect.fnUntraced(function* () {
    const [peopleRow] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM people WHERE removed IS NULL",
    )).toArray()

    const [appsRow] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM apps",
    )).toArray()

    const fileBytes = yield* filesUsed()
    const dataBytes = yield* dataUsed()

    return {
      people: peopleRow?.n ?? 0,
      apps: appsRow?.n ?? 0,
      dataBytes,
      fileBytes,
      storageBytes: dataBytes + fileBytes,
    } satisfies WorkspaceUsage
  })

  const checkToken = Effect.fnUntraced(function* (token: string) {
    if (!token.startsWith(ACCESS_PREFIX)) return yield* people.checkToken(token)

    const access = yield* oauth.check(token)

    if (access.kind === "valid")
      return yield* people.signedIn(
        access.person,
        access.client,
        access.grant,
        access.apps,
        access.level,
        access.connections,
        access.scopes,
      )

    if (access.kind === "expired")
      return { kind: "access_expired", expired: access.expired } satisfies TokenCheck

    return access
  })

  const callingApp = Effect.fnUntraced(function* (name: string, env: string | undefined) {
    const record = yield* app(name)

    if (record === null) {
      return yield* new Refused({
        message: `there's no app "${name}" in this workspace: search({ query }) finds the ones that exist`,
      })
    }

    const tools = yield* appDOs.getByName(record.id).tools(env)

    if (tools === null) {
      return yield* new Refused({
        message:
          env === undefined
            ? `"${name}" has no live version yet`
            : `"${name}" isn't deployed into preview environment "${env}"`,
      })
    }

    const calling: CallingApp = { id: record.id, name, tools, env }

    return calling
  })

  const directory: Directory = {
    find: people.find,
    group: people.group,
    admins: people.admins,
    app: callingApp,
    everyone: () => people.active(EVERYONE),
  }

  const pageWho = Effect.fnUntraced(function* (
    viewer: Viewer | null,
    test: string | null,
    checkedBy: string | null,
  ) {
    const seen: PageWho | { readonly kind: "refused"; readonly admission: Admission } =
      yield* Effect.gen(function* () {
        if (checkedBy !== null) {
          const by = yield* people.find(checkedBy).pipe(Effect.orElseSucceed(() => null))

          if (by === null || by.status === "removed")
            return {
              kind: "refused" as const,
              admission: { kind: "signed_out" as const },
            }

          return test === null
            ? { kind: "signed_out" as const, by }
            : { kind: "test_person" as const, email: test, by }
        }

        const admission = yield* people.admit(viewer)

        if (admission.kind === "member")
          return { kind: "person" as const, person: yield* people.find(admission.person.id) }

        if (admission.kind === "anonymous") return { kind: "signed_out" as const }

        return { kind: "refused" as const, admission }
      })

    return seen
  })

  const results = Effect.fnUntraced(function* () {
    const everyone = yield* people.active(EVERYONE)
    const levels = yield* connections.levels(everyone)

    return {
      everyone,
      levels,
      flat: new Map(
        levels.flatMap((c) =>
          Object.entries(c.result).map(([id, r]) => [`${id} ${c.connection}`, r.level] as const),
        ),
      ),
    }
  })

  const appNames = Effect.fnUntraced(function* () {
    return new Map((yield* (yield* sql.exec<Row>(APPS)).toArray()).map((r) => [r.id, r.name]))
  })

  /** The apps waiting for `person` to allow their accounts, on connections they can use (Connections' Needs you). */
  const appAsks = Effect.fnUntraced(function* (
    person: Person,
    views: ReadonlyArray<ConnectionView>,
    names: ReadonlyMap<string, string>,
  ) {
    return (yield* connections.asks(person.id)).flatMap((a) => {
      const name = names.get(a.app)
      const view = views.find((v) => v.connection === a.connection)

      return name === undefined || view === undefined || view.level === "none"
        ? []
        : [{ app: name, connection: a.connection, asked: a.asked }]
    })
  })

  /** Who gets each connection, for its page: everyone's level, then each group and exception that sets one. */
  const whoHas = Effect.fnUntraced(function* () {
    const { everyone, levels } = yield* results()
    const groups = yield* people.groups()
    const byName = new Map(groups.map((g) => [g.name, g]))

    const uses = yield* Effect.forEach(levels, (l) => connections.uses(l.connection))
    const apps = yield* appNames()
    const byId = new Map<string, (typeof everyone)[number]>(everyone.map((p) => [p.id, p]))

    return Object.fromEntries(
      levels.map((l, i) => {
        const use = uses[i]

        const who: WhoHas = {
          uses: {
            people: (use?.people ?? []).map((id) => {
              const p = byId.get(id)

              return p === undefined ? "Someone who left" : p.name.trim() === "" ? p.email : p.name
            }),
            workspace: use?.workspace ?? false,
            apps: (use?.apps ?? []).map((id) => apps.get(id) ?? id),
          },
          everyone: l.everyone,
          groups: Object.entries(l.groups).map(([name, level]) => {
            const group = byName.get(name)

            return {
              name,
              icon: group?.icon ?? null,
              members: group?.members.length ?? 0,
              level,
            }
          }),
          people: Object.entries(l.people).flatMap(([id, level]) => {
            const p = everyone.find((e) => e.id === id)

            return p === undefined ? [] : [{ email: p.email, name: p.name, level }]
          }),
          unset: {
            groups: groups.flatMap((g) => (g.name in l.groups ? [] : [g.name])),
            people: everyone.flatMap((p) =>
              p.id in l.people ? [] : [{ email: p.email, name: p.name }],
            ),
          },
        }

        return [l.connection, who] as const
      }),
    )
  })

  return {
    state,
    sql,
    kv,
    appDOs,
    apex,
    config,
    filesUsed,
    dataUsed,
    quota,
    modulePhase2s,
    setModuleHooks,
    appDirectory,
    app,
    standable,
    hiddenFrom,
    describe,
    previewLive,
    aiSealer,
    push,
    hours,
    toolCalls,
    functionRuns,
    recordedChange,
    connections,
    oauth,
    people,
    login,
    headlessTickets,
    trial,
    ownerClaim,
    joinAsks,
    seenFor,
    agentAppCounts,
    outsideOf,
    sidebarOf,
    panelOf,
    workspaceUsage,
    checkToken,
    callingApp,
    directory,
    pageWho,
    results,
    appNames,
    appAsks,
    whoHas,
  }
})

export type WorkspaceBase = Effect.Success<ReturnType<typeof createWorkspaceBase>>
