import {
  chartOf,
  matches,
  type EventsQuery,
  type EventsData,
  type WorkspaceEvent,
} from "./events.ts"
import * as Runtime from "./runtime/index.ts"
import { objectFileId } from "./runtime/object-id.ts"
import * as Config from "effect/Config"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Match from "effect/Match"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import {
  type WhoHas,
  type AccountData,
  adminSaid,
  type Ask,
  type Asked,
  doneNotice,
  type AsksData,
  type NavCounts,
  needsOf,
  type Notice,
  type PersonDetail,
  type RequestData,
  type WorkspaceData,
  refusedNotice,
} from "./settings.ts"
import {
  type CallingApp,
  type Directory,
  type FunctionRunner,
  type Listing,
  openConnections,
  type PageWho,
} from "./connections.ts"
import { SignInReturn } from "./signins/index.ts"
import { keptArgs, openToolCalls } from "./tool-calls.ts"
import { agentName, hourOf, openActivityHours } from "./activity-hours.ts"
import { secretValueProblem } from "./capabilities.ts"
import { connectionLabel } from "./home.ts"
import { bytesUpTo, exchange } from "./outbound.ts"
import {
  AgentApps,
  AgentLevel,
  DEFAULT_LEVEL,
  type Held,
  heldFromForm,
  HOLDS_ALL,
  levelRefusal,
  storedApps,
  type AppTools,
  type ConnectionView,
  CredentialOwner,
  type Environment,
  type ErrorCode,
  type Json,
  WorkspaceId,
  WorkspaceName,
  type Person,
  type PersonId,
  type RunAuthority,
  Refused,
  secretNameProblem,
  decodeAgentApps,
  LIMITED_CANT_MANAGE,
  notInApps,
  type AppRecord,
  privateApp,
  type StoredView,
  type Viewer,
  type ViewingAs,
  newMemberOf,
  type AdminAction,
  isAdminAction,
  type SettingsAction,
  type Want,
} from "./model.ts"
import { reachedBy, reaches, seenBy, standingOf } from "./door.ts"
import { dialsLine } from "./dials.ts"
import type { Needs } from "./words.ts"
import { ACCESS_PREFIX, type AuthorizeRequest, type ClientRow, openOAuth } from "./oauth.ts"
import ApexDO, { APEX, MAX_WORKSPACE_NAMES } from "./apex.ts"
import { type Admission, type Member, openPeople, refusalOf, type TokenCheck } from "./people.ts"
import { endSessionsOf, openLogin } from "./login.ts"
import { openJoinAsks } from "./joins.ts"
import { APP_SEPARATOR, appNameRoom, appUrl, hostProblem, MAX_LABEL } from "./hosts.ts"
import { STARTER_WRITER, STARTERS } from "./starters.ts"
import { fitted, REMIX_CALLS, REMIX_CHUNK, type RemixedFrom, remixNameOf } from "./remix.ts"
import { openClaims } from "./claims.ts"
import { openTrial, shutUntilClaimed } from "./trials.ts"
import {
  BILLING_CONFIG,
  type BillingSnapshot,
  openBilling,
  PaidPlan,
  type Plan,
  type StripeEventPayload,
} from "./billing.ts"
import {
  AI_CONFIG,
  SIWC_MANAGE_URL,
  type ResolvedAiAuth,
  aiStatusOf,
  apiKeyFromConfig,
  siwcAuthorizeUrl,
  siwcExchangeCode,
  siwcPkce,
  siwcRefreshToken,
  siwcRevokeToken,
} from "./ai.ts"
import { keepFields } from "./answers.ts"
import { REACH, sealing, textOf } from "./upstream.ts"
import { openPush, type PushMessage, type PushSubscription } from "./push.ts"
import { openHosts, SIGNIN } from "./session.ts"
import AppDO from "./app.ts"
import {
  type DirectoryEntry,
  type Listed,
  openDirectory,
  type PageAsk,
  type Seen,
} from "./directory.ts"

type Row = { name: string; id: string; owner: string; created: string; description: string }

const EVERYONE = 1000

/** A list as one phrase: "GitHub, Linear and Slack". */
const and = (items: ReadonlyArray<string>) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`

/** How often the directory asks an app made before it for its entry (WorkspaceDO.fill). */
const FILL_EVERY_MS = 2000

const APPS = "SELECT name, id, owner, created, description FROM apps"

const RUNS_AS = {
  me: "their own token",
  workspace: "the workspace's token",
  none: "no token",
} as const

type EnvRow = { name: string; note: string; touched: number; touched_by: string; apps: string }

const ENVIRONMENTS = `SELECT e.name, e.note, e.touched, e.touched_by,
  COALESCE((SELECT json_group_array(name) FROM (SELECT a.name FROM environment_apps m
    JOIN apps a ON a.id = m.app_id WHERE m.env = e.name ORDER BY a.name)), '[]') AS apps
  FROM environments e`

const decodeNames = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)))

const failed = (message: string) => ({
  ok: false as const,
  connection: null,
  back: "",
  allowed: false,
  message,
})

const allowAfterSignIn = (back: string, connection: string) => {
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

const decodeRename = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ to: Schema.String })),
)

const decodeWorkspaceName = Schema.decodeUnknownOption(WorkspaceName)

const toEnvironment = (row: EnvRow): Environment => ({
  env: row.name,
  note: row.note,
  apps: decodeNames(row.apps),
  lastWrite: new Date(row.touched).toISOString(),
  by: row.touched_by,
})

class WorkspaceObject extends Runtime.DurableObject(
  "WorkspaceDO",
  Effect.gen(function* () {
    const state = yield* Runtime.DurableObjectState
    const appDOs = yield* AppDO
    const apex = (yield* ApexDO).getByName(APEX)

    const idleMs =
      (yield* Config.Number("OPENBELT_PREVIEW_TTL_SECONDS").pipe(
        Config.withDefault(7 * 86_400),
        Effect.orDie,
      )) * 1000

    const secretsKey = yield* Config.Redacted("OPENBELT_SECRETS_KEY").pipe(Effect.orDie)

    const reach = yield* REACH.pipe(Effect.orDie)

    const accessMs =
      (yield* Config.Number("OPENBELT_OAUTH_ACCESS_TTL_SECONDS").pipe(
        Config.withDefault(30 * 86_400),
        Effect.orDie,
      )) * 1000

    const outside = openHosts(yield* SIGNIN.pipe(Effect.orDie))

    const billingConfig = yield* BILLING_CONFIG.pipe(Effect.orDie)

    const aiConfig = yield* AI_CONFIG.pipe(Effect.orDie)

    return Effect.gen(function* () {
      const { sql } = state.storage

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS apps (
        name TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, created TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '')`)

      const [ownerPerson] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM pragma_table_info('apps') WHERE name = 'owner_person'",
      )).toArray()

      if (ownerPerson?.n === 0) yield* sql.exec("ALTER TABLE apps ADD COLUMN owner_person TEXT")

      // The apps an app's pages may read across (/a/<app>/): those of the agent limited to some apps that deployed it last; null
      // (every app) when its last deploy came from an agent with every app.
      const [reachColumn] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM pragma_table_info('apps') WHERE name = 'reach'",
      )).toArray()

      if (reachColumn?.n === 0) yield* sql.exec("ALTER TABLE apps ADD COLUMN reach TEXT")

      // As model.ts AgentApps keeps it: "every" was once no value at all.
      yield* sql.exec(`UPDATE apps SET reach = '"every"' WHERE reach IS NULL`)

      // Who can view each app (StoredView): every member until its owner makes it private. It replaced "panel", which said only
      // who saw the app's panel while every member opened the app itself.
      const columns = new Set(
        (yield* (yield* sql.exec<{ name: string }>(
          "SELECT name FROM pragma_table_info('apps')",
        )).toArray()).map((c) => c.name),
      )

      if (!columns.has("view"))
        yield* sql.exec("ALTER TABLE apps ADD COLUMN view TEXT NOT NULL DEFAULT 'workspace'")

      if (columns.has("panel")) yield* sql.exec("ALTER TABLE apps DROP COLUMN panel")

      // Each app's files' bytes (stored and being uploaded), so an upload checks the workspace's total in one turn of this object.
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS file_usage (
        app_id TEXT PRIMARY KEY, bytes INTEGER NOT NULL)`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS data_usage (
        app_id TEXT PRIMARY KEY, bytes INTEGER NOT NULL)`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_auto_update (
        email TEXT NOT NULL, app_id TEXT NOT NULL, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        changed TEXT NOT NULL, PRIMARY KEY (email, app_id))`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS ai_credentials (
        person TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        client_id TEXT NOT NULL,
        host_id TEXT NOT NULL,
        email TEXT,
        scopes TEXT NOT NULL,
        access_token TEXT NOT NULL,
        refresh_token TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        updated TEXT NOT NULL)`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS ai_pending (
        state TEXT PRIMARY KEY,
        person TEXT NOT NULL,
        verifier TEXT NOT NULL,
        nonce TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        client_id TEXT,
        host_id TEXT NOT NULL,
        return_to TEXT NOT NULL,
        created INTEGER NOT NULL)`)

      const filesUsed = Effect.fnUntraced(function* () {
        const [row] = yield* (yield* sql.exec<{ n: number | null }>(
          "SELECT SUM(bytes) AS n FROM file_usage",
        )).toArray()

        return row?.n ?? 0
      })

      const dataUsed = Effect.fnUntraced(function* () {
        const [row] = yield* (yield* sql.exec<{ n: number | null }>(
          "SELECT SUM(bytes) AS n FROM data_usage",
        )).toArray()

        return row?.n ?? 0
      })

      const billing = yield* openBilling(state.storage, billingConfig)

      const appDirectory = yield* openDirectory(state.storage)

      /**
       * Fill the directory in for apps made before it, without waking them all: first index every app's name and description from
       * the workspace's own table (no app woken), then ask one app at a time for its entry, slowly. Each app asked stays awake for its idle
       * time (10 minutes), so one every 2 seconds keeps at most about 300 awake for it; an app that wakes for anything else sends
       * its entry at once (app.ts), so the ones in use are filled in first.
       */
      const fill: () => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fn(
        "WorkspaceDO.fill",
      )(function* () {
        const unindexed = yield* appDirectory.unindexed(500)

        yield* Effect.forEach(unindexed, (id) => appDirectory.reindex(id), { discard: true })

        const [id] = yield* appDirectory.unentered(1)

        const sent =
          id === undefined
            ? false
            : yield* appDOs
                .getByName(id)
                .entry()
                .pipe(
                  Effect.flatMap((entry) => appDirectory.put(id, entry)),
                  Effect.as(true),
                  Effect.catchCause((cause) =>
                    Effect.logWarning(
                      `directory: app ${id} didn't send its entry; asked again later`,
                      cause,
                    ).pipe(Effect.as(false)),
                  ),
                )

        if (id === undefined && unindexed.length === 0) return

        // More names to index: soon. An app asked: the next in 2 seconds. One that refused: a minute.
        const wait = unindexed.length > 0 ? 100 : sent ? FILL_EVERY_MS : 60_000

        yield* fillJob.schedule("next", { at: Date.now() + wait, payload: {} }).pipe(Effect.orDie)
      })

      const fillNow = (): Effect.Effect<void, never, Runtime.HoldingTurn> => fill()
      const fillJob = yield* Runtime.makeCallback("directory_fill", fillNow)

      if (
        (yield* appDirectory.unentered(1)).length > 0 ||
        (yield* appDirectory.unindexed(1)).length > 0
      )
        yield* fillJob.schedule("next", { at: Date.now() + 1000, payload: {} }).pipe(Effect.orDie)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS environments (
        name TEXT PRIMARY KEY, note TEXT NOT NULL, touched INTEGER NOT NULL, touched_by TEXT NOT NULL)`)
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS environment_apps (
        env TEXT NOT NULL, app_id TEXT NOT NULL, PRIMARY KEY (env, app_id))`)

      const environment = Effect.fn("WorkspaceDO.environment")(function* (env: string) {
        const [row] = yield* (yield* sql.exec<EnvRow>(
          `${ENVIRONMENTS} WHERE e.name = ?`,
          env,
        )).toArray()

        return row === undefined ? null : toEnvironment(row)
      })

      const touch = Effect.fnUntraced(function* (env: string, by: string) {
        yield* sql.exec(
          "UPDATE environments SET touched = ?, touched_by = ? WHERE name = ?",
          Date.now(),
          by,
          env,
        )
      })

      /**
       * Book the expiry job for when the environment used longest ago would expire. A durable
       * callback, not the alarm itself: once an object registers callbacks, its one alarm is
       * the jobs', which moves or deletes one set by hand.
       */
      const schedule = Effect.fnUntraced(function* () {
        const [row] = yield* (yield* sql.exec<{ oldest: number | null }>(
          "SELECT MIN(touched) AS oldest FROM environments",
        )).toArray()

        if (row?.oldest !== null && row?.oldest !== undefined) {
          yield* expiryJob
            .schedule("previews", { at: Math.max(Date.now(), row.oldest + idleMs), payload: {} })
            .pipe(Effect.orDie)
        }
      })

      const expire: () => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fn(
        "WorkspaceDO.expire",
      )(function* () {
        const idle = yield* (yield* sql.exec<{ name: string }>(
          "SELECT name FROM environments WHERE touched <= ?",
          Date.now() - idleMs,
        )).toArray()

        for (const { name } of idle) {
          const members = yield* (yield* sql.exec<{ app_id: string }>(
            "SELECT app_id FROM environment_apps WHERE env = ?",
            name,
          )).toArray()

          const why = `expired: no deploys or writes in preview ${name} for ${Math.round(idleMs / 1000)} seconds`

          yield* Effect.forEach(members, (m) => appDOs.getByName(m.app_id).dropEnv(name, why, "-"))
          yield* sql.exec("DELETE FROM environment_apps WHERE env = ?", name)
          yield* sql.exec("DELETE FROM environments WHERE name = ?", name)
          state.storage.kv.delete(`preview-live:${name}`)
          yield* Effect.logInfo(`preview environment ${name} ${why}`)
        }

        yield* schedule()
      })

      const expireNow = (): Effect.Effect<void, never, Runtime.HoldingTurn> => expire()
      const expiryJob = yield* Runtime.makeCallback("preview_expiry", expireNow)

      yield* schedule()

      const app = Effect.fn("WorkspaceDO.app")(function* (name: string) {
        const [row] = yield* (yield* sql.exec<Row>(`${APPS} WHERE name = ?`, name)).toArray()

        return row ?? null
      })

      /**
       * Names claimed for a first deploy that hasn't landed: how many deploy_app calls are on it, and whether one landed. When the
       * last of them settles and none landed (each was refused), the name is given back, so a refused first deploy leaves no app.
       * Held in memory: after a restart in between, the name stays claimed, as every claim did before.
       */
      const firsts = new Map<string, { id: string; deploying: number; landed: boolean }>()

      /** App `name` with who owns it and who can view it: what the door (door.ts standingOf) reads. Null when there's no such app. */
      const standable = Effect.fnUntraced(function* (name: string) {
        const [row] = yield* (yield* sql.exec<Row & { owner_person: string | null; view: string }>(
          "SELECT name, id, owner, created, description, owner_person, view FROM apps WHERE name = ?",
          name,
        )).toArray()

        if (row === undefined) return null

        const { owner_person: ownedBy, view: kept, ...record } = row
        const view: StoredView = kept === "private" ? "private" : "workspace"

        return { record, view, owned: { owner: record.owner, ownedBy, view } }
      })

      /** Whether app `name` is private from `person`: they may not open it, and no list names it to them. */
      const hiddenFrom = Effect.fn("WorkspaceDO.hiddenFrom")(function* (
        name: string,
        person: { readonly id: string; readonly email: string; readonly role: string },
      ) {
        const found = yield* standable(name)

        return found !== null && standingOf(person, found.owned) === "none"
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

        if (apps === "every") return seen

        const reached = reachedBy(apps, person ?? { id: "", email: "" })

        return {
          where: `(${seen.where}) AND (${reached.where})`,
          bindings: [...seen.bindings, ...reached.bindings],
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
          readonly opened?: ReadonlyArray<{ readonly app: Listed; readonly opened: string }>
          readonly allApps?: ReadonlyArray<Listed> | undefined
        },
      ) {
        const pinned = viewer === null ? [] : yield* appDirectory.pinnedBy(viewer, seen)
        const pinnedIds = new Set(pinned.map((a) => a.id))
        const need = SIDEBAR_RECENT + pinned.length

        const opened =
          viewer === null
            ? []
            : pre?.opened !== undefined &&
                (need <= JUMP_BACK_IN || pre.opened.length < JUMP_BACK_IN)
              ? pre.opened
              : yield* appDirectory.openedBy(viewer, need, seen)

        const recent: Array<{ readonly app: Listed; readonly time: string }> = []
        const recentIds = new Set<string>()

        for (const item of opened) {
          if (pinnedIds.has(item.app.id) || recentIds.has(item.app.id)) continue
          recent.push({ app: item.app, time: item.opened })
          recentIds.add(item.app.id)

          if (recent.length >= SIDEBAR_RECENT) break
        }

        if (recent.length < SIDEBAR_RECENT) {
          const fallback =
            pre?.allApps !== undefined
              ? [...pre.allApps].toSorted((a, b) =>
                  (b.updated ?? b.created).localeCompare(a.updated ?? a.created),
                )
              : (yield* appDirectory.page(
                  {
                    q: "",
                    sort: "updated",
                    offset: 0,
                    limit: SIDEBAR_RECENT + pinnedIds.size + 6,
                    seen,
                  },
                  null,
                )).apps

          for (const item of fallback) {
            if (pinnedIds.has(item.id) || recentIds.has(item.id)) continue
            recent.push({ app: item, time: item.updated ?? item.created })
            recentIds.add(item.id)

            if (recent.length >= SIDEBAR_RECENT) break
          }
        }

        const counts = yield* appDirectory.countsFor(viewer, seen)

        return { pinned, recent, counts }
      })

      /**
       * The app `name`, who can view it (as the workspace keeps it) and what `viewer` may do with its panel in the frame: manage it
       * (its owner, a workspace admin), see its link and who can view it (a member who may open it), or nothing. Null when there's
       * no such app.
       */
      const panelOf = Effect.fn("WorkspaceDO.panelOf")(function* (
        name: string,
        viewer: Viewer | null,
      ) {
        const found = yield* standable(name)

        if (found === null) return null

        const admission = viewer === null ? null : yield* people.admit(viewer)
        const person = admission?.kind === "member" ? admission.person : null

        const pinned =
          person !== null && (yield* appDirectory.isPinned(person.email, found.record.id))

        const [look] = yield* (yield* sql.exec<{ color: string | null; icon: string | null }>(
          "SELECT color, icon FROM directory WHERE app_id = ? LIMIT 1",
          found.record.id,
        )).toArray()

        return {
          record: found.record,
          view: found.view,
          access: standingOf(person, found.owned),
          pinned,
          color: look?.color ?? null,
          icon: look?.icon ?? null,
        }
      })

      const describe = Effect.fn("WorkspaceDO.describe")(function* (
        name: string,
        description: string,
      ) {
        yield* sql.exec("UPDATE apps SET description = ? WHERE name = ?", description, name)

        const row = yield* app(name)

        if (row !== null) yield* appDirectory.reindex(row.id)
      })

      const { kv } = state.storage

      const previewLive = (env: string) =>
        kv.get<{ readonly by: string; readonly at: string }>(`preview-live:${env}`) ?? null

      const aiSealer = yield* sealing(Redacted.value(secretsKey))
      const push = yield* openPush(state.storage, aiSealer)

      const aiAuthForPerson = Effect.fnUntraced(function* (personEmail: string | null) {
        if (aiConfig.stub === "on") return { kind: "stub" as const } satisfies ResolvedAiAuth

        if (personEmail !== null) {
          const [row] = yield* (yield* sql.exec<{
            client_id: string
            email: string | null
            scopes: string
            access_token: string
            refresh_token: string
            expires_at: number
          }>(
            "SELECT client_id, email, scopes, access_token, refresh_token, expires_at FROM ai_credentials WHERE person = ?",
            personEmail,
          )).toArray()

          if (row !== undefined) {
            const access = yield* aiSealer.open(row.access_token, personEmail)
            const refresh = yield* aiSealer.open(row.refresh_token, personEmail)

            if (access !== undefined && row.expires_at > Date.now() + 60_000) {
              return {
                kind: "siwc" as const,
                accessToken: access,
                baseUrl: aiConfig.baseUrl,
                email: row.email,
              }
            }

            if (refresh !== undefined) {
              const refreshed = yield* Runtime.away(
                Effect.promise(() =>
                  siwcRefreshToken({
                    clientId: row.client_id,
                    refreshToken: refresh,
                    previousScopes: row.scopes.split(/\s+/).filter(Boolean),
                    previousEmail: row.email,
                  }),
                ),
              )

              if (refreshed.ok) {
                const sealedAccess = yield* aiSealer.seal(refreshed.accessToken, personEmail)
                const sealedRefresh = yield* aiSealer.seal(refreshed.refreshToken, personEmail)
                yield* sql.exec(
                  `UPDATE ai_credentials
                   SET email = ?, scopes = ?, access_token = ?, refresh_token = ?, expires_at = ?, updated = ?
                   WHERE person = ?`,
                  refreshed.email,
                  refreshed.scopes.join(" "),
                  sealedAccess,
                  sealedRefresh,
                  refreshed.expiresAt,
                  new Date().toISOString(),
                  personEmail,
                )

                return {
                  kind: "siwc" as const,
                  accessToken: refreshed.accessToken,
                  baseUrl: aiConfig.baseUrl,
                  email: refreshed.email,
                }
              }
            }
          }
        }

        const apiKey = apiKeyFromConfig(aiConfig)

        if (apiKey !== null) {
          return {
            kind: "api_key" as const,
            apiKey,
            baseUrl: aiConfig.baseUrl,
          }
        }

        return null
      })

      const disconnect = Effect.fnUntraced(function* (
        email: string,
        ids: ReadonlyArray<string>,
        why: string,
        kind: "removed" | "regrouped" | "signed_out",
      ) {
        if (kind === "removed") {
          yield* push.forget(email)
          yield* sql.exec("DELETE FROM app_auto_update WHERE email = ?", email)
          yield* sql.exec("DELETE FROM app_pins WHERE person = ?", email)
          yield* sql.exec("DELETE FROM ai_credentials WHERE person = ?", email)
          yield* sql.exec("DELETE FROM ai_pending WHERE person = ?", email)
        }

        const closed = yield* Runtime.away(
          Effect.forEach(ids, (id) => appDOs.getByName(id).disconnect(email, why, kind), {
            concurrency: 8,
          }),
        )

        return closed.reduce((sum, n) => sum + n, 0)
      })

      const hours = yield* openActivityHours(state.storage)

      const toolCalls = yield* openToolCalls(state.storage, hours)

      /** The POSTs that change nothing (their questions are too long for a URL): not kept as changes. */
      const READ_ONLY_POSTS: ReadonlySet<string> = new Set([
        "workspace/explain",
        "workspace/activity",
      ])

      /**
       * A change made over HTTP, a token's POST to /_workspace/... or /_me/... (client "api") or a settings page's form (client
       * "page", an admin's as the route it takes, a person's own as /settings/<action>): a tool_calls row like an agent's tool call, so activity lists who changed what, how, and what became of it. An
       * agent's tool calls (McpDO) keep their own rows, so management's calls aren't kept here again.
       */
      const recordedChange = Effect.fnUntraced(function* <
        A extends { readonly status: number },
        E,
        R,
      >(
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
        state.storage,
        Redacted.value(secretsKey),
        reach,
        outside,
        toolCalls,
        hours,
        billing.checkConnectionAccessControls,
      )

      yield* hours.fill()

      const oauth = yield* openOAuth(state.storage, reach, accessMs, Redacted.value(secretsKey))

      const forget = Effect.fnUntraced(function* (person: PersonId, by: string) {
        yield* oauth.signOutPerson(person, `the person was removed from the workspace by ${by}`)
        yield* endSessionsOf(state.storage, person)

        return yield* connections.forgetPerson(person)
      })

      /**
       * The base host's index of who is in which workspace (apex.ts) hears of each person added here, as a job (at least once, booked in
       * the transaction that adds them); "*" sends everyone, once, for a workspace that had people before the index did.
       */
      const sendListed = Effect.fn("WorkspaceDO.sendListed")(function* (payload: string) {
        const workspace = state.id.toString()

        if (payload !== "*") {
          yield* apex.listed(workspace, [payload])

          return
        }

        const everyone = yield* (yield* sql.exec<{ email: string }>(
          "SELECT email FROM people ORDER BY email",
        )).toArray()

        for (let at = 0; at < everyone.length; at += 500)
          yield* apex.listed(
            workspace,
            everyone.slice(at, at + 500).map((p) => p.email),
          )

        state.storage.kv.put("apex_listed", true)
      })

      const listJob = yield* Runtime.makeCallback("apex_listed", sendListed)

      const listed = (email: string) =>
        listJob.schedule(`email:${email}`, { after: 0, payload: email }).pipe(Effect.orDie)

      const people = yield* openPeople(
        state.storage,
        disconnect,
        forget,
        connections.forgetGroup,
        listed,
        () => shutUntilClaimed(state.storage),
        {
          checkAddPerson: billing.checkPeopleLimit,
          checkScim: billing.checkScim,
        },
      )

      const billingSnapshot = Effect.fnUntraced(function* () {
        const [peopleRow] = yield* (yield* sql.exec<{ n: number }>(
          "SELECT COUNT(*) AS n FROM people WHERE removed IS NULL",
        )).toArray()

        const [appsRow] = yield* (yield* sql.exec<{ n: number }>(
          "SELECT COUNT(*) AS n FROM apps",
        )).toArray()

        const fileBytes = yield* filesUsed()
        const dataBytes = yield* dataUsed()

        return {
          workspaceId: Schema.decodeUnknownSync(WorkspaceId)(state.id.toString()),
          enabled: billing.enabled,
          record: yield* billing.record(),
          limits: yield* billing.limits(),
          usage: {
            people: peopleRow?.n ?? 0,
            apps: appsRow?.n ?? 0,
            dataBytes,
            fileBytes,
            storageBytes: dataBytes + fileBytes,
          },
          priceConfigured: billing.priceConfigured,
        } satisfies BillingSnapshot
      })

      if (state.storage.kv.get("apex_listed") !== true)
        yield* listJob.schedule("all", { after: "1 second", payload: "*" }).pipe(Effect.orDie)

      const login = yield* openLogin(state.storage, people)

      const trial = openTrial(state.storage, people)

      const ownerClaim = yield* openClaims(state.storage, people, login)

      const joinAsks = yield* openJoinAsks(state.storage, {
        known: (email) => Effect.map(people.standing(email), (s) => s.status !== "none"),
      })

      const oauthPerson = Effect.fnUntraced(function* (
        workspace: WorkspaceName,
        viewer: Viewer | null,
        client: string,
      ) {
        const admission = yield* people.admit(viewer)

        if (admission.kind !== "member")
          return {
            kind: "refused" as const,
            message:
              refusalOf(workspace, admission) ??
              `nobody is signed in here (the front door, Tailscale, didn't say who you are), so there's nobody for ${client} to act as. Open this link from a device signed in to ${workspace}.`,
          }

        return { kind: "person" as const, person: admission.person }
      })

      /** Who signs the agent in; a refusal of a device sign-in also ends it, so the terminal waiting on it says why. */
      const agentPerson = (
        workspace: WorkspaceName,
        viewer: Viewer | null,
        asked: AuthorizeRequest,
        checked: { readonly client: { readonly name: string }; readonly userCode: string | null },
      ) =>
        oauthPerson(workspace, viewer, checked.client.name).pipe(
          Effect.tap((who) =>
            who.kind === "refused" && checked.userCode !== null
              ? oauth.deviceDone(asked.state ?? "", { refused: who.message })
              : Effect.void,
          ),
        )

      const allowAgent = Effect.fnUntraced(function* (
        asked: AuthorizeRequest,
        issuer: string,
        person: { readonly id: PersonId; readonly email: string },
        checked: {
          readonly client: { readonly id: string; readonly name: string }
          readonly userCode: string | null
        },
        how: string,
        deviceElsewhere?: string,
        chosen?: Held,
      ) {
        const done = yield* oauth.authorize(asked, issuer, person.id, deviceElsewhere, chosen)

        if (done.kind === "consent") return yield* Effect.die("oauth: allowed, but no code made")

        yield* Effect.logInfo(
          `oauth: ${person.email} ${how}: ${checked.client.name} (${checked.client.id}) back to ${asked.redirectUri}`,
        )

        return done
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
                  admission: { kind: "signed_out" as const, admins: yield* people.admins() },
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

      const CONNECTION_ROUTES =
        /^(?:workspace\/(?:connections|access|explain|activity)|me\/connections)(?:\/|$)/

      const refusalOfAnswer = Schema.decodeUnknownOption(
        Schema.Struct({ error: Schema.String, said: Schema.optionalKey(Schema.String) }),
      )

      /** What a settings page says of a refused answer: its line for people, else its error. */
      const refusalSaid = (body: Readonly<Record<string, Json>>) =>
        Option.match(refusalOfAnswer(body), {
          onNone: () => "it was refused",
          onSome: (r) => r.said ?? r.error,
        })

      const Renamed = Schema.decodeUnknownOption(
        Schema.Struct({ workspace: Schema.String, from: Schema.String }),
      )

      const AddedConnection = Schema.decodeUnknownOption(
        Schema.Struct({
          connection: Schema.Struct({ name: Schema.String, credential: CredentialOwner }),
          listed: Schema.Struct({ waiting: Schema.optional(Schema.String) }),
        }),
      )

      const results = Effect.fnUntraced(function* () {
        const everyone = yield* people.active(EVERYONE)
        const levels = yield* connections.levels(everyone)

        return {
          everyone,
          levels,
          flat: new Map(
            levels.flatMap((c) =>
              Object.entries(c.result).map(
                ([id, r]) => [`${id} ${c.connection}`, r.level] as const,
              ),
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

        return Object.fromEntries(
          levels.map((l, i) => {
            const who: WhoHas = {
              uses: uses[i] ?? { people: 0, workspace: false, apps: 0 },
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

      /**
       * The published apps (openbelt.json "public") whose public name, <app>--<workspace>, would be over a DNS label's 63 characters under
       * the name `to`: only an app whose own name is long enough is asked whether it is published.
       */
      /** Why apps here couldn't have a host if the workspace were called `to` (`<app>--<to>` passes a DNS label's 63 characters). */
      const hostsTooLong = Effect.fnUntraced(function* (to: string) {
        const long = yield* (yield* sql.exec<{ name: string }>(
          "SELECT name FROM apps WHERE length(name) > ?",
          MAX_LABEL - APP_SEPARATOR.length - to.length,
        )).toArray()

        return long.flatMap((row) => hostProblem(row.name, to) ?? [])
      })

      /**
       * Rename the workspace, for its admins: its name changes in the directory (ApexDO.renameWorkspace, one transaction), and nothing here
       * does. Its id, objects, tokens and data stay as they are, and its old names keep reaching it. Asked again once done, it
       * answers the same.
       */
      const rename = Effect.fnUntraced(function* (
        workspace: WorkspaceName,
        caller: Member,
        method: string,
        text: string,
        trace: string,
      ) {
        const fail = (status: number, code: ErrorCode, error: string) => ({
          status,
          body: { error, code, trace },
        })

        if (method !== "POST")
          return fail(405, "method", 'POST /_workspace/rename {"to": "<new name>"}')

        if (caller.role !== "admin") {
          const admins = yield* people.admins()

          return fail(
            403,
            "not_admin",
            admins.length === 0
              ? `renaming ${workspace} is for its admins, and it has none yet: whoever runs this OpenBelt names one (POST /_ops/workspace-admins)`
              : `renaming ${workspace} is for its admins (${admins.join(", ")}), and ${caller.email} is a member: ask one of them`,
          )
        }

        const unclaimed = shutUntilClaimed(state.storage)

        if (unclaimed !== undefined)
          return fail(403, "not_allowed", `${unclaimed}. Its name stays ${workspace} until then`)

        const asked = Option.getOrUndefined(decodeRename(text))

        if (asked === undefined) return fail(400, "invalid", 'send JSON like {"to": "acme-labs"}')

        const to = Option.getOrUndefined(decodeWorkspaceName(asked.to.trim().toLowerCase()))

        if (to === undefined)
          return fail(
            400,
            "invalid",
            `"${asked.to}" can't be a workspace name: use lowercase letters, digits and single dashes, at most 40, like acme-labs`,
          )

        const tooLong = yield* hostsTooLong(to)

        if (tooLong.length > 0)
          return fail(
            409,
            "conflict",
            `${workspace} can't become ${to}: ${tooLong.join("; ")}. Nothing was renamed`,
          )

        const done = yield* apex.renameWorkspace(
          Schema.decodeUnknownSync(WorkspaceId)(state.id.toString()),
          to,
        )

        if (done.kind === "taken")
          return fail(
            409,
            "conflict",
            `${to} is another workspace's name, now or before (a workspace keeps its old names): pick another`,
          )

        if (done.kind === "full")
          return fail(
            409,
            "conflict",
            `${workspace} has had ${done.names} names, the most a workspace keeps (${MAX_WORKSPACE_NAMES}: each stays reserved for it): rename it to one of its old names instead`,
          )

        if (done.changed)
          yield* Effect.logInfo(`${caller.email} renamed the workspace ${done.from} → ${to}`).pipe(
            Effect.annotateLogs({ trace, workspace: state.id.toString() }),
          )

        return {
          status: 200,
          body: { workspace: to, from: done.from, renamed: done.changed, trace },
        }
      })

      /**
       * An admin's or a person's route (/_workspace/..., /_me/...), from a token or a settings page. `held`: the apps the calling
       * agent is limited to and how far it goes (HOLDS_ALL for a settings page). Only one that holds everything is an admin
       * here or changes anything, but for making a token no wider than itself.
       */
      const act = Effect.fnUntraced(function* (
        workspace: WorkspaceName,
        origin: string,
        who: Member,
        route: string,
        method: string,
        text: string,
        trace: string,
        held: Held,
      ) {
        const within = held.apps

        const caller: Member =
          within === "every" && held.level === "all" ? who : { ...who, role: "member" }

        if (method !== "GET" && held.level !== "all" && route !== "me/tokens/create")
          return yield* new Refused({
            message: levelRefusal(
              held.level,
              "all",
              "change the workspace's people, connections, access or anyone's agents",
              who.email,
            ),
          })

        if (route === "workspace/rename")
          return yield* rename(workspace, caller, method, text, trace)

        const done = (body: Readonly<Record<string, Json>>) => ({
          status: 200,
          body: { ...body, trace },
        })

        if (route === "workspace/join-requests" && method === "GET") {
          if (caller.role !== "admin")
            return {
              status: 403,
              body: {
                error: "listing join requests requires a workspace admin",
                code: "not_admin",
                trace,
              },
            }

          return done({ requests: yield* joinAsks.pending() })
        }

        if (route === "workspace/billing" && method === "GET") {
          if (caller.role !== "admin")
            return {
              status: 403,
              body: {
                error: "reading workspace billing requires a workspace admin",
                code: "not_admin",
                trace,
              },
            }

          const snap = yield* billingSnapshot()

          return done({
            workspaceId: snap.workspaceId,
            enabled: snap.enabled,
            plan: snap.record.plan,
            effectivePlan: snap.record.effectivePlan,
            status: snap.record.status,
            hasCustomer: snap.record.stripeCustomerId !== null,
            hasSubscription: snap.record.stripeSubscriptionId !== null,
            currentPeriodEnd: snap.record.currentPeriodEnd,
            limits: {
              maxWorkspaces: snap.limits.maxWorkspaces,
              maxPeople: snap.limits.maxPeople,
              maxApps: snap.limits.maxApps,
              maxStorageBytes: snap.limits.maxStorageBytes,
              publicApps: snap.limits.publicApps,
              connectionAccessControls: snap.limits.connectionAccessControls,
              scim: snap.limits.scim,
            },
            usage: snap.usage,
          })
        }

        if (route === "workspace/billing/checkout" && method === "POST") {
          if (caller.role !== "admin")
            return {
              status: 403,
              body: {
                error: "starting billing checkout requires a workspace admin",
                code: "not_admin",
                trace,
              },
            }

          const asked = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Struct({ plan: PaidPlan })),
          )(text).pipe(
            Effect.mapError(
              () =>
                new Refused({
                  message: 'send {"plan":"pro"}',
                  said: "Choose Pro.",
                }),
            ),
          )

          const session = yield* billing.createCheckout(
            Schema.decodeUnknownSync(WorkspaceId)(state.id.toString()),
            asked.plan,
            caller.email,
            origin,
          )

          yield* Effect.logInfo(
            `${caller.email} started Stripe checkout for ${asked.plan} (${session.id})`,
          ).pipe(Effect.annotateLogs({ trace, workspace: state.id.toString() }))

          return done({ id: session.id, url: session.url, plan: asked.plan })
        }

        if (route === "workspace/billing/portal" && method === "POST") {
          if (caller.role !== "admin")
            return {
              status: 403,
              body: {
                error: "opening the billing portal requires a workspace admin",
                code: "not_admin",
                trace,
              },
            }

          const portal = yield* billing.createPortal(origin)

          yield* Effect.logInfo(`${caller.email} opened Stripe billing portal`).pipe(
            Effect.annotateLogs({ trace, workspace: state.id.toString() }),
          )

          return done({ url: portal.url })
        }

        if (route === "me/signins" && method === "GET")
          return done({ signins: yield* oauth.signedIn(caller.id) })

        if (route === "me/signins/apps" && method === "POST") {
          if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

          const asked = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Struct({ id: Schema.String, apps: AgentApps })),
          )(text).pipe(
            Effect.mapError(
              () =>
                new Refused({
                  message:
                    'send {"id":"<sign-in id>","apps":"every" | "yours" | ["<app>"]}: agent_signins lists your signed-in agents',
                }),
            ),
          )

          if ((yield* oauth.setApps(caller.id, asked.id, asked.apps)) === 0)
            return yield* new Refused({
              message: `there's no agent sign-in "${asked.id}" of yours: agent_signins lists them`,
            })

          return done({ id: asked.id, apps: asked.apps })
        }

        if (route === "me/signins/level" && method === "POST") {
          if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

          const asked = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Struct({ id: Schema.String, level: AgentLevel })),
          )(text).pipe(
            Effect.mapError(
              () =>
                new Refused({
                  message:
                    'send {"id":"<sign-in id>","level":"look" | "draft" | "live" | "all"}: agent_signins lists your signed-in agents',
                }),
            ),
          )

          if ((yield* oauth.setLevel(caller.id, asked.id, asked.level)) === 0)
            return yield* new Refused({
              message: `there's no agent sign-in "${asked.id}" of yours: agent_signins lists them`,
            })

          return done({ id: asked.id, level: asked.level })
        }

        if (route === "me/signins/revoke" && method === "POST") {
          if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

          const asked = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
          )(text).pipe(
            Effect.mapError(
              () =>
                new Refused({
                  message: 'send {"id":"<sign-in id>"}: agent_signins lists your signed-in agents',
                }),
            ),
          )

          const revoked = yield* oauth.signOut(caller.id, asked.id, `${caller.email} signed it out`)

          if (!revoked)
            return yield* new Refused({
              message: `there's no agent sign-in "${asked.id}" of yours: agent_signins lists them`,
            })

          yield* Effect.logInfo(`${caller.email} signed out agent ${asked.id}`).pipe(
            Effect.annotateLogs({ trace, workspace }),
          )

          return done({ revoked: asked.id })
        }

        if (route === "me/consents" && method === "GET") {
          const names = new Map(
            (yield* (yield* sql.exec<Row>(APPS)).toArray()).map((r) => [r.id, r.name]),
          )

          return done({
            consents: (yield* connections.consents(caller.id)).map((c) => ({
              app: names.get(c.app) ?? c.app,
              connection: c.connection,
              tools: c.tools,
              granted: c.granted,
            })),
            requests: (yield* connections.asks(caller.id)).map((a) => ({
              app: names.get(a.app) ?? a.app,
              connection: a.connection,
              asked: a.asked,
            })),
          })
        }

        if (/^me\/consents\/(grant|revoke|dismiss)$/.test(route) && method === "POST") {
          const asked = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Struct({
                app: Schema.String,
                connection: Schema.String,
                tools: Schema.optionalKey(Schema.Array(Schema.String)),
                preview: Schema.optionalKey(Schema.String),
              }),
            ),
          )(text).pipe(
            Effect.mapError(
              () =>
                new Refused({
                  message: 'send {"app":"<app>","connection":"<connection>","tools":["<tool>"]}',
                }),
            ),
          )

          if (within !== "every" && (yield* outsideOf(within, caller, [asked.app])) !== undefined)
            return yield* new Refused({ message: notInApps(within, asked.app) })

          const calling = yield* callingApp(asked.app, asked.preview)
          const person = yield* people.find(caller.id)
          let tools: ReadonlyArray<string> = []

          if (route === "me/consents/grant") {
            if (asked.tools === undefined || asked.tools.length === 0)
              return yield* new Refused({
                message:
                  "connection_consent_grant needs the explicit tools you allow: app_info shows the app's tool bindings",
              })
            tools = yield* connections.grant(person, calling, asked.connection, asked.tools)
          } else if (route === "me/consents/revoke") {
            yield* connections.revokeConsent(person, calling.id, asked.connection)
          } else {
            yield* connections.dismissAsk(person, calling.id, asked.connection)
          }

          const line = `${route.split("/")[2]} ${calling.name}'s consent for ${asked.connection}`
          yield* Effect.logInfo(`${caller.email}: ${line}`).pipe(
            Effect.annotateLogs({ trace, workspace }),
          )
          yield* appDOs.getByName(calling.id).note("info", trace, `${caller.email}: ${line}`)

          return done({ app: calling.name, connection: asked.connection, tools, changed: true })
        }

        return CONNECTION_ROUTES.test(route)
          ? yield* connections
              .act(workspace, origin, caller, route, method, text, trace, directory)
              .pipe(Effect.annotateLogs({ trace }))
          : yield* people.act(workspace, origin, caller, route, method, text, trace, held)
      })

      /** A valid token's request to /_workspace/... or /_me/... (WorkspaceDO.api), answered. */
      const apiAnswer = Effect.fnUntraced(
        function* (
          workspace: WorkspaceName,
          check: Extract<Effect.Success<ReturnType<typeof checkToken>>, { readonly kind: "valid" }>,
          route: string,
          method: string,
          text: string,
          trace: string,
          origin: string,
        ) {
          const secretRoute = /^me\/apps\/([^/]+)\/secrets\/([^/]+)$/.exec(route)

          if (secretRoute !== null) {
            const [, appName = "", secret = ""] = secretRoute

            const fail = (status: number, code: ErrorCode, error: string) => ({
              check,
              answer: { status, body: { error, code, trace } },
            })

            if (method !== "POST")
              return fail(
                405,
                "method",
                "POST /_me/apps/<app>/secrets/<NAME> with the value as the body",
              )

            if (
              check.apps !== "every" &&
              (yield* outsideOf(check.apps, check.person, [appName])) !== undefined
            )
              return fail(403, "not_allowed", notInApps(check.apps, appName))

            if (check.level !== "all")
              return fail(
                403,
                "not_allowed",
                levelRefusal(check.level, "all", "set a secret", check.person.email),
              )

            const record = yield* app(appName)

            if (record === null)
              return fail(
                404,
                "missing",
                `there's no app "${appName}" in ${workspace}: search({ query }) finds the ones that exist`,
              )

            const problem = secretNameProblem(secret)
            const value = text.trim()

            if (problem !== undefined) return fail(400, "invalid", problem)

            const tooShortOrLong = secretValueProblem(value)

            if (tooShortOrLong !== undefined) return fail(400, "invalid", tooShortOrLong)

            if (record.owner !== check.person.email && check.person.role !== "admin")
              return fail(
                403,
                "not_admin",
                `only ${record.owner} (who owns ${appName}) or a workspace admin (${(yield* people.admins()).join(", ")}) may set its secrets: ask one of them`,
              )

            const said = yield* Effect.result(
              appDOs.getByName(record.id).setSecret(secret, value, check.person.email, trace),
            )

            if (Result.isFailure(said)) return fail(400, "invalid", said.failure.message)

            return {
              check,
              answer: {
                status: 200,
                body: { app: appName, name: secret, ...said.success, trace },
              },
            }
          }

          return {
            check,
            answer: yield* act(
              workspace,
              origin,
              check.person,
              route,
              method,
              text,
              trace,
              check,
            ).pipe(
              Effect.catchTag("Refused", (cause) =>
                Effect.succeed({
                  status: 400,
                  body: { error: cause.message, code: "invalid" as const, trace },
                }),
              ),
            ),
          }
        },
        Effect.map((done) => done.answer),
      )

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
          Match.when(
            "connections/client",
            () => `workspace/connections/${field("connection")}/client`,
          ),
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
          act(workspace, origin, caller, route, "POST", text, trace, HOLDS_ALL),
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

      const claimApp = Effect.fn("WorkspaceDO.claim")(function* (
        name: string,
        user: string,
        person: string,
        description: string | undefined,
        by: AgentApps,
        deploying = false,
        /** The app's id, for one built before it is claimed (a remix); a new one otherwise. */
        id: string = crypto.randomUUID(),
      ) {
        const existing = yield* app(name)

        if (existing !== null && existing.owner !== user) {
          const taken = yield* Effect.forEach([2, 3, 4, 5, 6, 7, 8, 9], (n) =>
            app(`${name}-${n}`).pipe(Effect.map((s) => (s === null ? `${name}-${n}` : undefined))),
          )

          const free = taken.find((n) => n !== undefined)

          return yield* new Refused({
            message: `the app "${name}" belongs to ${existing.owner}, so you can't deploy over it. Pick another name${free === undefined ? "" : `, like "${free}"`}, or ask ${existing.owner} to deploy it.`,
          })
        }

        if (existing !== null) {
          yield* sql.exec("UPDATE apps SET reach = ? WHERE name = ?", storedApps(by), name)

          const first = deploying ? firsts.get(name) : undefined
          const joined = first !== undefined && first.id === existing.id

          if (joined) first.deploying += 1

          if (description !== undefined) yield* describe(name, description)

          return {
            ...existing,
            description: description ?? existing.description,
            first: joined,
          }
        }

        const [counted] = yield* (yield* sql.exec<{ n: number }>(
          "SELECT COUNT(*) AS n FROM apps",
        )).toArray()

        yield* billing.checkAppLimit(counted?.n ?? 0)

        const record: AppRecord = {
          name,
          id,
          owner: user,
          created: new Date().toISOString(),
          description: description ?? "",
        }

        yield* sql.exec(
          "INSERT INTO apps (name, id, owner, owner_person, created, description, reach) VALUES (?, ?, ?, ?, ?, ?, ?)",
          record.name,
          record.id,
          record.owner,
          person,
          record.created,
          record.description,
          storedApps(by),
        )
        yield* appDirectory.put(record.id, {
          updated: null,
          shot: null,
          tools: [],
          functions: [],
          collections: [],
        })

        if (deploying) firsts.set(name, { id: record.id, deploying: 1, landed: false })

        return { ...record, first: deploying }
      })

      /** A first deploy claim made has ended: `landed` unless it was refused. The last to end, with none landed, gives the name back. */
      const settleApp = Effect.fn("WorkspaceDO.settle")(function* (
        name: string,
        id: string,
        landed: boolean,
      ) {
        const first = firsts.get(name)

        if (first === undefined || first.id !== id) return

        first.deploying -= 1
        first.landed ||= landed

        if (first.deploying > 0) return

        firsts.delete(name)

        if (first.landed) return

        yield* state.storage.transaction(
          Effect.gen(function* () {
            yield* sql.exec("DELETE FROM apps WHERE name = ? AND id = ?", name, id)
            yield* sql.exec("DELETE FROM directory WHERE app_id = ?", id)
            yield* appDirectory.reindex(id)
          }),
        )
      })

      /** Which starter each app came from (addStarter), by the app's id. */
      const startersOf = () => kv.get<Readonly<Record<string, string>>>("starters") ?? {}

      /**
       * Adds `starter` (starters.ts) as the app `name`, owned by `owner`, with the documents it starts with, written as OpenBelt.
       * Asked again for the same starter under the same name, it adds nothing and says so; any other app by that name refuses it.
       */
      /**
       * Each starter added here: the app it was added as (named otherwise when added so) and its owner, who with an admin may
       * remove it. A starter added twice (as tasks, then tasks-2) is its first app.
       */
      const startersHere = Effect.fn("WorkspaceDO.startersHere")(function* () {
        const from = startersOf()

        const apps = yield* (yield* sql.exec<{ name: string; id: string; owner: string }>(
          "SELECT name, id, owner FROM apps ORDER BY created DESC",
        )).toArray()

        return Object.fromEntries(
          apps.flatMap((a) =>
            from[a.id] === undefined
              ? []
              : [[from[a.id], { app: a.name, owner: a.owner }] as const],
          ),
        )
      })

      /**
       * Each starter whose name an app not from it already has: that app, as the directory lists it, and the first free name to
       * add the starter as instead (journal-2, journal-3…).
       */
      const startersTaken = Effect.fn("WorkspaceDO.startersTaken")(function* () {
        const from = startersOf()
        const taken: Record<string, { readonly app: Listed; readonly free: string }> = {}

        for (const starter of STARTERS) {
          const there = yield* app(starter.name)

          if (there === null || from[there.id] === starter.name) continue

          const entry = yield* appDirectory.listed(there.id)
          let n = 2

          while ((yield* app(`${starter.name}-${n}`)) !== null) n++

          if (entry !== null) taken[starter.name] = { app: entry, free: `${starter.name}-${n}` }
        }

        return taken
      })

      const addStarter = Effect.fn("WorkspaceDO.addStarter")(function* (
        starterName: string,
        name: string,
        owner: { readonly email: string; readonly person: string },
        origin: string,
        trace: string,
      ) {
        const starter = STARTERS.find((s) => s.name === starterName)

        if (starter === undefined)
          return yield* new Refused({
            message: `there's no starter "${starterName}": starter_list lists them (${STARTERS.map((s) => s.name).join(", ")})`,
          })

        const existing = yield* app(name)

        if (existing !== null) {
          if (existing.owner === owner.email && startersOf()[existing.id] === starter.name)
            return { added: false }

          return yield* new Refused({
            message: `there's already an app "${name}" (${existing.owner}'s), so the ${starter.name} starter wasn't added: add it under another name, starter_add({ starter: "${starter.name}", app: "${name}-2" })`,
            said: `There's already an app called "${name}".`,
          })
        }

        const workspace = Schema.decodeUnknownSync(WorkspaceId)(state.id.toString())
        const record = yield* claimApp(name, owner.email, owner.person, undefined, "every", true)
        const target = appDOs.getByName(record.id)

        yield* target
          .deploy(
            name,
            {
              files: starter.files,
              keepOthers: false,
              remove: [],
              edits: [],
              base: undefined,
              env: undefined,
              by: owner.email,
              trace,
              // A starter is OpenBelt's own app: what it reaches was reviewed with it.
              reach: true,
            },
            false,
            { workspace, origin },
          )
          .pipe(
            Effect.onExit((exit) =>
              record.first ? settleApp(name, record.id, Exit.isSuccess(exit)) : Effect.void,
            ),
          )

        kv.put("starters", { ...startersOf(), [record.id]: starter.name })

        const { description } = yield* target.config()

        if (description !== undefined) yield* describe(name, description)

        yield* Effect.forEach(
          starter.seed,
          ({ collection, writes }) =>
            target.writeMany(
              undefined,
              collection,
              writes,
              { writer: STARTER_WRITER, rules: "bypass", testFor: null },
              trace,
            ),
          { discard: true },
        )

        yield* target.starterPicture(starter.name, appUrl(origin, name))
        yield* Effect.logInfo(
          `added the ${starter.name} starter as ${name} for ${owner.email}`,
        ).pipe(Effect.annotateLogs({ trace, workspace }))

        return { added: true }
      })

      /**
       * An app a remix built and never put in the workspace (its documents didn't fit, or its name was taken meanwhile), taken
       * out by its id: what the workspace counted for it, then the app's own storage. It had no record, so nothing names it.
       */
      const scrapApp = Effect.fn("WorkspaceDO.scrapApp")(function* (id: string, trace: string) {
        yield* sql.exec("DELETE FROM data_usage WHERE app_id = ?", id)
        yield* appDOs.getByName(id).destroy(trace)
        yield* Runtime.away(Effect.promise(() => Runtime.sleepActor(objectFileId("AppDO", id))))
      })

      /**
       * The ids of remixes being built, kept so one a restart cut short isn't counted against the workspace's storage for
       * good: an id kept here that this process isn't building is such a one, and is taken out the next time a remix is asked
       * for or looked at.
       */
      const building = new Set<string>()

      const buildsBegun = () => kv.get<ReadonlyArray<string>>("remixBuilds") ?? []

      const sweepBuilds = Effect.fnUntraced(function* (trace: string) {
        for (const id of buildsBegun()) {
          if (building.has(id)) continue

          yield* Effect.ignore(scrapApp(id, trace))
          kv.put(
            "remixBuilds",
            buildsBegun().filter((begun) => begun !== id),
          )
          yield* Effect.logWarning(`a remix's build (${id}) was cut short by a restart: taken out`)
        }
      })

      /** Where each remix here came from, by the remix's id. */
      const remixedOf = () => kv.get<Readonly<Record<string, RemixedFrom>>>("remixed") ?? {}

      /**
       * App `name` here as a remix's source for `remixer` (null: someone of another workspace, who gets only a public app): its id
       * its owner's name, and whether `remixer` opens it as a member. Null when there's no such app; whether it is public is the
       * app's to say (AppDO.remixSource), so a private app and a missing one read the same to whoever it is private from.
       */
      const remixOffer = Effect.fn("WorkspaceDO.remixOffer")(function* (
        name: string,
        remixer: string | null,
      ) {
        if (shutUntilClaimed(state.storage) !== undefined) return null

        const found = yield* standable(name)

        if (found === null) return null

        // Whether `remixer` opens it as a member does. One it is private from still gets it if it is public, as anyone does.
        const person =
          remixer === null
            ? null
            : yield* people.find(remixer).pipe(Effect.orElseSucceed(() => null))

        const owner = yield* people.find(found.record.owner).pipe(Effect.orElseSucceed(() => null))
        const entry = yield* appDirectory.listed(found.record.id)

        return {
          id: found.record.id,
          member: standingOf(person, found.owned) !== "none",
          // A name only: an owner with none set is nobody to another workspace, never their email.
          by: owner !== null && owner.name !== "" && owner.name !== owner.email ? owner.name : null,
          color: entry?.color ?? null,
        }
      })

      const others = Runtime.namespaceOf<
        {
          remixOffer: (name: string, remixer: string | null) => ReturnType<typeof remixOffer>
        },
        WorkspaceId
      >("WorkspaceDO")

      const mcps = Runtime.namespaceOf<{
        taskProgress: (taskId: string, status: string, promote?: boolean) => Effect.Effect<void>
      }>("McpDO")

      const activeTaskCalls = new Map<
        string,
        {
          readonly cancelSignal: Deferred.Deferred<void>
          readonly finished: Deferred.Deferred<void>
          cancelled: boolean
        }
      >()

      /** A remix's source, found: the app's object and who made it, or a refusal that names no private app. */
      const remixFound = Effect.fn("WorkspaceDO.remixFound")(function* (
        source: { readonly workspace: WorkspaceId; readonly app: string },
        remixer: string,
      ) {
        const here = Schema.decodeUnknownSync(WorkspaceId)(state.id.toString())
        const same = source.workspace === here

        // A name nobody has made a workspace under is asked nothing: asking would make that workspace's file.
        const offer = same
          ? yield* remixOffer(source.app, remixer)
          : Runtime.hasFile("WorkspaceDO", source.workspace)
            ? yield* others.getByName(source.workspace).remixOffer(source.app, null)
            : null

        const none = new Refused({
          message: `there's no app "${source.app}" you can see there, so nothing was remixed`,
          said: `There's no app called "${source.app}" that you can see.`,
        })

        if (offer === null) return yield* none

        const reader =
          same && offer.member
            ? ({ audience: "workspace", me: remixer } as const)
            : ({ audience: "public" } as const)

        const copy = yield* appDOs.getByName(offer.id).remixSource(reader)

        // To another workspace an app that isn't public reads as one that isn't there: the same refusal, so no private app's
        // name is confirmed. Any other refusal (it has no live version) is about an app they can see.
        if (copy === null) return yield* none

        return { here, offer, copy, reader }
      })

      /**
       * The first name free here for a remix of `name`: the name itself, else name-2, name-3…, each cut to the `room` an app's
       * name has here, so a name offered is one that can be taken.
       */
      const freeName = Effect.fnUntraced(function* (name: string, room: number) {
        if ((yield* app(name)) === null) return name

        let n = 2

        while ((yield* app(fitted(name, `-${n}`, room))) !== null) n++

        return fitted(name, `-${n}`, room)
      })

      /** What a remix under a name this workspace already has is told: the name is taken, and one that is free. */
      const taken = Effect.fnUntraced(function* (name: string, room: number) {
        const free = yield* freeName(name, room)

        return new Refused({
          message: `there's already an app "${name}" here, so nothing was remixed: remix it under another name, like "${free}"`,
          said: `There's already an app called "${name}". Try "${free}".`,
        })
      })

      /** What a remix of `source` would copy, for the page that asks before it does: counts and names, no contents. */
      const remixLook = Effect.fn("WorkspaceDO.remixLook")(function* (
        source: { readonly workspace: WorkspaceId; readonly app: string },
        remixer: string,
        workspaceName: string,
      ) {
        yield* sweepBuilds("-")

        const { offer, copy } = yield* remixFound(source, remixer)
        const room = appNameRoom(workspaceName)

        return {
          by: offer.by,
          color: offer.color,
          free: yield* freeName(remixNameOf(source.app, room), room),
          // Its functions are listed by name, so they aren't counted with its pages and files.
          files: [...copy.files, ...copy.refs].filter(
            (f) => f.path !== "openbelt.json" && !f.path.startsWith("functions/"),
          ).length,
          collections: copy.collections.map((c) => ({ name: c.collection, docs: c.docs })),
          functions: copy.functions,
          secrets: copy.secrets,
        }
      })

      /**
       * A remix: `source` copied as the app `name` here, owned by `owner` (remix.ts). Its files go live as a first deploy, then
       * its documents are written as they were; this workspace keeps where it came from and the source keeps the remix. A name
       * already taken refuses it and offers a free one.
       */
      const remix = Effect.fn("WorkspaceDO.remix")(function* (
        source: {
          readonly workspace: WorkspaceId
          readonly app: string
          /** Its page, for the remix's "Remixed from". */
          readonly url: string
        },
        name: string,
        owner: { readonly email: string; readonly person: string },
        at: {
          readonly origin: string
          readonly workspaceName: string
          /**
           * Whether whoever asks may make live a version that reaches outside (its network, secrets and connections), as
           * deploy_app asks: a person on the page, an agent at level "all".
           */
          readonly reach: boolean
          /**
           * The apps whoever asks may use, kept with the remix as a deploy keeps them: its pages read no app its maker
           * couldn't. A person on the page may use every app; an agent, the ones its sign-in or token holds.
           */
          readonly apps: AgentApps
        },
        trace: string,
      ) {
        const room = appNameRoom(at.workspaceName)

        if ((yield* app(name)) !== null) return yield* yield* taken(name, room)

        const { here, offer, copy, reader } = yield* remixFound(source, owner.email)
        const from = appDOs.getByName(offer.id)

        // The app is built whole before the workspace has it: its files go live and its documents are written under an id no
        // name leads to yet, so nobody opens, writes to or deploys over a half-made remix, and one that can't be finished (its
        // documents don't fit the workspace's storage) is taken out with nothing else touched.
        yield* sweepBuilds(trace)

        const id = crypto.randomUUID()
        const target = appDOs.getByName(id)

        building.add(id)
        kv.put("remixBuilds", [...buildsBegun(), id])

        // Built or taken out, it is no longer a build under way.
        const settled = Effect.sync(() => {
          building.delete(id)
          kv.put(
            "remixBuilds",
            buildsBegun().filter((begun) => begun !== id),
          )
        })

        const built = yield* Effect.gen(function* () {
          // Its files' bytes come across in chunks of about REMIX_CHUNK, a few at once, before its first deploy names them.
          const chunks: Array<Array<string>> = []
          let size = REMIX_CHUNK

          for (const ref of copy.refs) {
            if (size + ref.size > REMIX_CHUNK) {
              chunks.push([])
              size = 0
            }

            chunks.at(-1)?.push(ref.hash)
            size += ref.size
          }

          yield* Runtime.away(
            Effect.forEach(
              chunks,
              (hashes) => Effect.flatMap(from.remixBlobs(hashes), (chunk) => target.blobsIn(chunk)),
              { concurrency: REMIX_CALLS, discard: true },
            ),
          )

          const deployed = yield* target.deploy(
            name,
            {
              refs: copy.refs,
              files: copy.files,
              keepOthers: false,
              remove: [],
              edits: [],
              base: undefined,
              env: undefined,
              by: owner.email,
              trace,
              reach: at.reach,
            },
            false,
            { workspace: here, origin: at.origin },
          )

          // Then its documents, oldest first: the next chunk is read there while this one is written here.
          let docs = 0
          let after = 0
          let chunk = yield* from.remixDocs(reader, after)

          while (chunk.last > after) {
            after = chunk.last

            const [written, next] = yield* Runtime.away(
              Effect.all([target.remixDocsIn(chunk, trace), from.remixDocs(reader, after)], {
                concurrency: 2,
              }),
            )

            docs += written
            chunk = next
          }

          return { version: deployed.version, docs }
        }).pipe(Effect.onError(() => Effect.andThen(Effect.ignore(scrapApp(id, trace)), settled)))

        // The name is taken only now, with nothing between the look and the claim: another remix or a deploy may have taken it
        // while this one was built, and then this one is taken out instead.
        if ((yield* app(name)) !== null) {
          yield* Effect.ignore(scrapApp(id, trace))
          yield* settled

          return yield* yield* taken(name, room)
        }

        const record = yield* claimApp(
          name,
          owner.email,
          owner.person,
          copy.description,
          at.apps,
          false,
          id,
        )

        yield* settled

        // A remix starts private: it may hold what its source keeps from others (a private app's documents, or the ones only
        // its remixer may read), so its owner is the one who shares it.
        yield* sql.exec("UPDATE apps SET view = 'private' WHERE id = ?", record.id)

        const now = new Date().toISOString()

        kv.put("remixed", {
          ...remixedOf(),
          [record.id]: {
            workspace: source.workspace,
            id: offer.id,
            app: source.app,
            by: offer.by,
            url: source.url,
            at: now,
          },
        })

        // What the app said of itself while it had no record went nowhere, and it won't say it again unasked: asked now that
        // it has one, as the directory asks an app it has no entry for. Its picture is taken as after any first deploy.
        yield* appDirectory.put(record.id, yield* target.entry())
        yield* target.shootSoon(appUrl(at.origin, name))

        const me = yield* people.find(owner.email).pipe(Effect.orElseSucceed(() => null))

        yield* appDOs.getByName(offer.id).remixed({
          id: record.id,
          workspace: here,
          workspaceName: at.workspaceName,
          app: name,
          by: me !== null && me.name !== "" && me.name !== me.email ? me.name : null,
          at: now,
        })

        yield* Effect.logInfo(
          `remixed ${source.app} (${source.workspace}) as ${name} for ${owner.email}: ${copy.files.length + copy.refs.length} files, ${built.docs} documents`,
        ).pipe(Effect.annotateLogs({ trace, workspace: here }))

        return {
          version: built.version,
          files: copy.files.length + copy.refs.length,
          docs: built.docs,
          needs: yield* target.unsetSecrets(built.version),
        }
      })

      return {
        environment,

        /** The key a browser subscribes to the workspace's notifications with. */
        pushKey: Effect.fn("WorkspaceDO.pushKey")(function* () {
          return yield* push.key()
        }),

        /** `viewer` takes notifications on this device (a member only), or not any more (`device` null), or asks whether it does. */
        pushDevice: Effect.fn("WorkspaceDO.pushDevice")(function* (
          viewer: Viewer,
          action: "subscribe" | "unsubscribe" | "status",
          device: PushSubscription,
        ) {
          const admission = yield* people.admit(viewer)

          if (admission.kind !== "member")
            return yield* new Refused({ message: "only the workspace's people take notifications" })

          const { email } = admission.person

          if (action === "subscribe") yield* push.subscribe(email, device)

          if (action === "unsubscribe") yield* push.unsubscribe(email, device.endpoint)

          return { on: yield* push.subscribed(email, device.endpoint) }
        }),

        /**
         * An app's notification to `to` (the workspace's people, by email), on each device they turned notifications on for. Someone
         * not in the workspace is refused, so an app learns nothing it couldn't from the people list.
         */
        notify: Effect.fn("WorkspaceDO.notify")(function* (
          appName: string,
          to: ReadonlyArray<string>,
          message: PushMessage,
          subject: string,
        ) {
          const emails = [...new Set(to.map((email) => email.trim().toLowerCase()))]

          for (const email of emails) {
            const standing = yield* people.standing(email)

            if (standing.status !== "active")
              return yield* new Refused({
                message: `${email} isn't one of the workspace's people: notify sends only to them`,
              })
          }

          const record = yield* app(appName)

          if (record === null) return yield* new Refused({ message: `there's no app "${appName}"` })

          const { on, not } = yield* push.allowed(record.id, emails)

          return { ...(yield* push.send(on, message, subject)), notOptedIn: not }
        }),

        /** Where `viewer` stands with app `name`'s notifications; with `on`, their answer first (Allow, Not now, the panel's switch). */
        pushApp: Effect.fn("WorkspaceDO.pushApp")(function* (
          viewer: Viewer,
          name: string,
          on: boolean | null,
        ) {
          const admission = yield* people.admit(viewer)

          if (admission.kind !== "member")
            return yield* new Refused({ message: "only the workspace's people take notifications" })

          const found = yield* panelOf(name, viewer)

          if (found === null || found.access === "none")
            return yield* new Refused({ message: `there's no app "${name}"` })

          const { email } = admission.person

          if (on !== null) yield* push.answer(email, found.record.id, on)

          return { state: yield* push.appState(email, found.record.id) }
        }),

        environments: Effect.fn("WorkspaceDO.environments")(function* (appId?: string) {
          const rows = yield* (yield* appId === undefined
            ? sql.exec<EnvRow>(`${ENVIRONMENTS} ORDER BY e.touched DESC`)
            : sql.exec<EnvRow>(
                `${ENVIRONMENTS} WHERE e.name IN (SELECT env FROM environment_apps WHERE app_id = ?) ORDER BY e.touched DESC`,
                appId,
              )).toArray()

          return rows.map(toEnvironment)
        }),

        join: Effect.fn("WorkspaceDO.join")(function* (
          env: string,
          appId: string,
          by: string,
          note: string | undefined,
        ) {
          const [member] = yield* (yield* sql.exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM environment_apps WHERE env = ? AND app_id = ?",
            env,
            appId,
          )).toArray()

          if ((member?.n ?? 0) === 0 && previewLive(env) !== null) {
            kv.delete(`preview-live:${env}`)
            yield* Effect.logInfo(
              `preview environment ${env}: outside effects previewed again, as ${by} deployed another app into it`,
            )
          }

          yield* sql.exec(
            `INSERT INTO environments (name, note, touched, touched_by) VALUES (?, ?, ?, ?)
             ON CONFLICT (name) DO UPDATE SET note = COALESCE(?, note), touched = excluded.touched,
               touched_by = excluded.touched_by`,
            env,
            note ?? "",
            Date.now(),
            by,
            note ?? null,
          )
          yield* sql.exec(
            "INSERT OR IGNORE INTO environment_apps (env, app_id) VALUES (?, ?)",
            env,
            appId,
          )

          yield* schedule()

          return yield* environment(env)
        }),

        touch: Effect.fn("WorkspaceDO.touch")(touch),

        /** An app the public host may show: none in a trial nobody has claimed (trials.ts), whose apps open only in check_app. */
        publicApp: Effect.fn("WorkspaceDO.publicApp")(function* (name: string) {
          if (shutUntilClaimed(state.storage) !== undefined) return null

          // A Personal workspace's apps are its own: the public host answers none of them until it upgrades.
          if (!(yield* billing.publicApps())) return null

          return yield* app(name)
        }),

        /** Whether this workspace's apps may be public (its plan): the app panel asks before it makes one public. */
        publicAppsAllowed: Effect.fn("WorkspaceDO.publicAppsAllowed")(function* () {
          return yield* billing.publicApps()
        }),

        panelOf,

        /** Whether `email` wants `appId`'s pages to reload automatically on deploy (default true). */
        autoUpdate: Effect.fn("WorkspaceDO.autoUpdate")(function* (email: string, appId: string) {
          const [row] = yield* (yield* sql.exec<{ enabled: number }>(
            "SELECT enabled FROM app_auto_update WHERE email = ? AND app_id = ?",
            email,
            appId,
          )).toArray()

          return row?.enabled !== 0
        }),

        /** Save whether `viewer` wants app `name` to reload automatically on deploy, for any member who can open it. */
        setAutoUpdate: Effect.fn("WorkspaceDO.setAutoUpdate")(function* (
          name: string,
          viewer: Viewer,
          enabled: boolean,
        ) {
          const found = yield* panelOf(name, viewer)

          if (found === null) return yield* new Refused({ message: `there's no app "${name}"` })

          if (found.access === "none")
            return yield* new Refused({ message: `you don't have access to "${name}"` })

          yield* sql.exec(
            `INSERT INTO app_auto_update (email, app_id, enabled, changed) VALUES (?, ?, ?, ?)
             ON CONFLICT (email, app_id) DO UPDATE SET enabled = excluded.enabled, changed = excluded.changed`,
            viewer.email,
            found.record.id,
            enabled ? 1 : 0,
            new Date().toISOString(),
          )

          return enabled
        }),

        /** What an app's panel shows besides the app itself: its owner's name and its colour from the directory. */
        panelAbout: Effect.fn("WorkspaceDO.panelAbout")(function* (
          id: string,
          owner: string,
          viewer: string | null = null,
        ) {
          const person = yield* people.find(owner).pipe(Effect.orElseSucceed(() => null))
          const entry = yield* appDirectory.listed(id)

          return {
            ownerName: person?.name ?? null,
            color: entry?.color ?? null,
            entry: entry ?? null,
            admin: viewer !== null && (yield* people.standing(viewer)).admin,
          }
        }),

        /** Who can view app `name` in the workspace: only its owner or a workspace admin may change it. */
        setView: Effect.fn("WorkspaceDO.setView")(function* (
          name: string,
          viewer: Viewer,
          view: StoredView,
        ) {
          const found = yield* panelOf(name, viewer)

          if (found === null) return yield* new Refused({ message: `there's no app "${name}"` })

          if (found.access !== "manage")
            return yield* new Refused({
              message: `only the owner of "${name}" (${found.record.owner}) or a workspace admin may change who can view it`,
            })

          yield* sql.exec("UPDATE apps SET view = ? WHERE name = ?", view, name)

          return found
        }),

        /**
         * Delete an app, asked by its owner or a workspace admin: first everything the workspace keeps about it (so it 404s at
         * once and a new app can take the name with nothing left over), then the app's own storage (its files, data, pages, jobs).
         * Activity logs (connection and tool calls) stay, as the workspace's history.
         */
        deleteApp: Effect.fn("WorkspaceDO.deleteApp")(function* (
          name: string,
          viewer: Viewer,
          trace: string,
        ) {
          const found = yield* panelOf(name, viewer)

          if (found === null) return yield* new Refused({ message: `there's no app "${name}"` })

          if (found.access !== "manage")
            return yield* new Refused({
              message: `only the owner of "${name}" (${found.record.owner}) or a workspace admin may delete it`,
            })

          const id = found.record.id

          // A remix that is deleted is no remix of its source any more: the source stops counting it, wherever it is.
          const { [id]: from, ...stillRemixes } = remixedOf()

          if (from !== undefined) {
            kv.put("remixed", stillRemixes)
            yield* Effect.ignore(appDOs.getByName(from.id).remixesGone([id]))
          }

          const envs = yield* (yield* sql.exec<{ env: string }>(
            "SELECT env FROM environment_apps WHERE app_id = ?",
            id,
          )).toArray()

          yield* state.storage.transaction(
            Effect.gen(function* () {
              yield* sql.exec("DELETE FROM apps WHERE id = ?", id)
              yield* sql.exec("DELETE FROM file_usage WHERE app_id = ?", id)
              yield* sql.exec("DELETE FROM data_usage WHERE app_id = ?", id)
              yield* sql.exec("DELETE FROM environment_apps WHERE app_id = ?", id)
              yield* sql.exec("DELETE FROM visits WHERE app = ?", id)
              yield* sql.exec("DELETE FROM app_consents WHERE app = ?", id)
              yield* sql.exec("DELETE FROM app_asks WHERE app = ?", id)
              yield* sql.exec("DELETE FROM app_auto_update WHERE app_id = ?", id)
              yield* sql.exec("DELETE FROM app_pins WHERE app_id = ?", id)
              yield* sql.exec("DELETE FROM directory WHERE app_id = ?", id)

              // A preview environment with no app left in it goes too, as an expired one does.
              for (const { env } of envs) {
                const [left] = yield* (yield* sql.exec<{ n: number }>(
                  "SELECT COUNT(*) AS n FROM environment_apps WHERE env = ?",
                  env,
                )).toArray()

                if ((left?.n ?? 0) === 0) {
                  yield* sql.exec("DELETE FROM environments WHERE name = ?", env)
                  state.storage.kv.delete(`preview-live:${env}`)
                }
              }

              // The apps allowed to frame others are kept by name: a new app with this name doesn't inherit it.
              const embed = people.embedding()

              if (embed.includes(name))
                state.storage.kv.put("embed", JSON.stringify(embed.filter((n) => n !== name)))
            }),
          )

          yield* appDirectory.reindex(id)

          // The record goes first, so nothing routes to the app while it empties its storage: no page, data or function call
          // reaches it, and a second delete is told there's no such app.
          yield* appDOs.getByName(id).destroy(trace)

          // Out of memory too, so nothing it cached outlives it; its next wake (if any) finds an empty file.
          yield* Runtime.away(Effect.promise(() => Runtime.sleepActor(objectFileId("AppDO", id))))

          yield* Effect.logInfo(`app ${name} (${id}) deleted by ${viewer.email}`).pipe(
            Effect.annotateLogs({ trace }),
          )

          return { name, id }
        }),

        route: Effect.fn("WorkspaceDO.route")(function* (
          name: string,
          env: string | undefined,
          writer: string | undefined,
          viewer: Viewer | null,
          checked: boolean,
        ) {
          const admission = checked ? { kind: "anonymous" as const } : yield* people.admit(viewer)

          if (admission.kind !== "member" && admission.kind !== "anonymous")
            return { admission, record: null, envMissing: false, inEnv: false, hidden: false }

          const record = yield* app(name)

          // Nobody signed in (an open workspace, OPENBELT_SIGNIN=off) is a stranger to a private app, as no list names it to them:
          // under sign-in off it opens only for its owner's agents (MCP, check_app, whose sessions are `checked`).
          const hidden =
            record !== null &&
            (admission.kind === "member"
              ? yield* hiddenFrom(name, admission.person)
              : !checked && (yield* standable(name))?.view === "private")

          if (record !== null && admission.kind === "member") {
            const person = admission.person.id
            const id = record.id

            yield* Effect.addFinalizer(() =>
              people
                .visited(person, id)
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("route: a visit wasn't saved", cause),
                  ),
                ),
            )
          }

          if (record === null || env === undefined)
            return { admission, record, envMissing: false, inEnv: false, hidden }

          const [found] = yield* (yield* sql.exec<{ member: number }>(
            "SELECT EXISTS (SELECT 1 FROM environment_apps WHERE env = ? AND app_id = ?) AS member FROM environments WHERE name = ?",
            env,
            record.id,
            env,
          )).toArray()

          if (found === undefined)
            return { admission, record, envMissing: true, inEnv: false, hidden }

          if (writer !== undefined && found.member === 1) yield* touch(env, writer)

          return { admission, record, envMissing: false, inEnv: found.member === 1, hidden }
        }),

        alarm: () => expire(),

        admit: Effect.fn("WorkspaceDO.admit")(people.admit),

        /** View as: the person `email` for the admin `by`; null for anyone but an admin, or nobody here. */
        viewingAs: Effect.fn("WorkspaceDO.viewingAs")(function* (by: Viewer, email: string) {
          const seen = yield* people.admit({ email, name: "", viewedBy: by.email })

          if (seen.kind !== "member") return null

          const of = newMemberOf(seen.person.email)

          if (of === undefined)
            return {
              kind: "person",
              email: seen.person.email,
              name: seen.person.name,
            } satisfies ViewingAs

          return {
            kind: "new_member",
            email: seen.person.email,
            name: seen.person.name,
            group: of.group,
            groups: yield* people.groups(),
          } satisfies ViewingAs
        }),

        /** Whom the admin `by` may View as: everyone else here with their groups, and the groups (each a new member of it); null for anyone but an admin. */
        viewAsPeople: Effect.fn("WorkspaceDO.viewAsPeople")(function* (by: Viewer) {
          const admission = yield* people.admit(by)

          if (admission.kind !== "member" || admission.person.role !== "admin") return null

          return {
            people: (yield* people.active(5000))
              .filter((p) => p.email !== by.email)
              .map((p) => ({ email: p.email, name: p.name, groups: p.groups })),
            groups: yield* people.groups(),
          }
        }),

        /**
         * Whom the admin `by` may add to `group`: the first 20 active people whose name or email holds `q`, those already in it
         * marked, and how many match in all; null for anyone but an admin.
         */
        groupCandidates: Effect.fn("WorkspaceDO.groupCandidates")(function* (
          by: Viewer,
          group: string,
          q: string,
        ) {
          const admission = yield* people.admit(by)

          if (admission.kind !== "member" || admission.person.role !== "admin") return null

          const found = yield* people.search(q, 20, null)

          return {
            people: found.people.map((p) => ({
              email: p.email,
              name: p.name,
              in: p.groups.includes(group),
            })),
            matching: found.matching,
          }
        }),

        /**
         * A group's people for its page, as the admin `by` sees them: the first `shown` whose name or email holds `q`, with
         * their pictures, and how many match; null for anyone but an admin.
         */
        groupMembers: Effect.fn("WorkspaceDO.groupMembers")(function* (
          by: Viewer,
          group: string,
          q: string,
          shown: number,
        ) {
          const admission = yield* people.admit(by)

          if (admission.kind !== "member" || admission.person.role !== "admin") return null

          const found = yield* people.search(q, shown, group)
          const avatars = yield* people.avatarsAll()

          return {
            people: found.people.map((p) => ({ ...p, avatar: avatars[p.id] ?? null })),
            matching: found.matching,
          }
        }),

        loginViewer: Effect.fn("WorkspaceDO.loginViewer")(function* (session: string) {
          const parent = yield* login.parent(session)

          if (parent !== null && !(yield* apex.browserActive(parent))) return null

          return yield* login.viewer(session)
        }),

        loginParent: Effect.fn("WorkspaceDO.loginParent")(login.parent),

        loginEndParent: Effect.fn("WorkspaceDO.loginEndParent")(function* (parent: string) {
          for (const email of yield* login.endParent(parent))
            yield* people.closePages(email, "they signed out")
        }),

        loginSignOut: Effect.fn("WorkspaceDO.loginSignOut")(function* (session: string) {
          const email = yield* login.signOut(session)

          if (email !== null) yield* people.closePages(email, "they signed out")

          return email
        }),

        /** The apps that may frame this workspace's other apps (the gateway's frame-ancestors). */
        embedding: Effect.fn("WorkspaceDO.embedding")(() => Effect.sync(people.embedding)),

        loginLink: Effect.fn("WorkspaceDO.loginLink")(login.link),

        loginLinkFor: Effect.fn("WorkspaceDO.loginLinkFor")(login.linkFor),

        loginRedeemLink: Effect.fn("WorkspaceDO.loginRedeemLink")(login.redeemLink),

        loginHandoff: Effect.fn("WorkspaceDO.loginHandoff")(login.handoff),

        loginRedeemHandoff: Effect.fn("WorkspaceDO.loginRedeemHandoff")(login.redeemHandoff),

        loginCarry: Effect.fn("WorkspaceDO.loginCarry")(login.carry),

        loginRedeemCarry: Effect.fn("WorkspaceDO.loginRedeemCarry")(login.redeemCarry),

        checkToken: Effect.fn("WorkspaceDO.checkToken")(checkToken),

        oauthRegister: Effect.fn("WorkspaceDO.oauthRegister")(oauth.register),

        oauthAuthorize: Effect.fn("WorkspaceDO.oauthAuthorize")(function* (
          workspace: WorkspaceName,
          asked: AuthorizeRequest,
          issuer: string,
          viewer: Viewer | null,
          navigated: boolean,
        ) {
          const checked = yield* oauth.authorize(asked, issuer, undefined)

          if (checked.kind !== "consent") return checked

          const who = yield* agentPerson(workspace, viewer, asked, checked)

          if (who.kind === "refused") return who

          const person = who.person

          // A device sign-in always asks: its code is the person's only check that the sign-in is the one in their terminal.
          if (
            navigated &&
            checked.userCode === null &&
            (yield* oauth.remembered(person.id, checked.client.id, asked.redirectUri))
          )
            return yield* allowAgent(asked, issuer, person, checked, "allowed before")

          return {
            ...checked,
            person: { email: person.email, name: person.name },
            handle: yield* oauth.pend(person.id, asked),
            chosen: (yield* oauth.lastHeld(
              person.id,
              checked.client.name,
              checked.redirectHost,
            )) ?? {
              apps: "every" as const,
              level: DEFAULT_LEVEL,
            },
            counts: yield* agentAppCounts(person.id),
          }
        }),

        oauthDecide: Effect.fn("WorkspaceDO.oauthDecide")(function* (
          workspace: WorkspaceName,
          handle: string,
          issuer: string,
          viewer: Viewer | null,
          decision: "allow" | "deny",
          /** What the person chose on the page; undefined, the agent's last sign-in's (or every app, Everything). */
          chosen: Held | undefined,
        ) {
          const pending = yield* oauth.take(handle)

          if (pending === undefined)
            return {
              kind: "page" as const,
              title: "This sign-in page was used",
              message:
                "Each sign-in page answers once, within 10 minutes: start again from your agent.",
            }

          const checked = yield* oauth.authorize(pending.asked, issuer, undefined)

          if (checked.kind !== "consent") return checked

          const who = yield* agentPerson(workspace, viewer, pending.asked, checked)

          if (who.kind === "refused") return who

          if (who.person.id !== pending.person)
            return {
              kind: "page" as const,
              title: "Not your sign-in page",
              message: `This page asked someone else, not ${who.person.email}: start again from your agent.`,
            }

          if (decision === "deny")
            return { kind: "redirect" as const, location: oauth.denied(pending.asked, issuer) }

          if (checked.userCode === null)
            yield* oauth.remember(who.person.id, checked.client.id, pending.asked.redirectUri)

          return yield* allowAgent(
            pending.asked,
            issuer,
            who.person,
            checked,
            "allowed",
            undefined,
            chosen,
          )
        }),

        oauthToken: Effect.fn("WorkspaceDO.oauthToken")(function* (
          form: Readonly<Record<string, string>>,
          basic: { readonly id: string; readonly secret: string } | undefined,
          issuer: string,
        ) {
          return yield* oauth.token(form, basic, people.isActive, issuer)
        }),

        oauthRevoke: Effect.fn("WorkspaceDO.oauthRevoke")(oauth.revoke),

        oauthDeviceStart: Effect.fn("WorkspaceDO.oauthDeviceStart")(oauth.deviceStart),

        oauthDeviceFind: Effect.fn("WorkspaceDO.oauthDeviceFind")(oauth.deviceFind),

        oauthDeviceDone: Effect.fn("WorkspaceDO.oauthDeviceDone")(oauth.deviceDone),

        /** Where someone stands here, for the base host's consent page and free-workspace limit (people.ts standing, billing.ts limits). */
        standing: Effect.fn("WorkspaceDO.standing")(function* (email: string) {
          return {
            ...(yield* people.standing(email)),
            plan: (yield* billing.limits()).id,
          }
        }),

        /** Someone at the work domain of whoever made this workspace asks to be let in (joins.ts): its admins, to say who decides. */
        askToJoin: Effect.fn("WorkspaceDO.askToJoin")(function* (email: string) {
          yield* joinAsks.ask(email)
          yield* Effect.logInfo(`people: ${email} asked to join`)

          return yield* people.admins()
        }),

        /** This workspace as a trial an agent started (trials.ts): its placeholder admin's token, and the claim code. */
        trialStart: Effect.fn("WorkspaceDO.trialStart")(trial.start),

        /** Whether this is a trial nobody has claimed: its apps open to nobody yet, and it gets no certificate. */
        trialUnclaimed: Effect.fn("WorkspaceDO.trialUnclaimed")(trial.unclaimed),

        trialClaim: Effect.fn("WorkspaceDO.trialClaim")(trial.claim),

        /** A new server's claim link (claims.ts): a code while nobody is admin, whether one may be used, and its use. */
        ownerClaimMake: Effect.fn("WorkspaceDO.ownerClaimMake")(ownerClaim.make),

        ownerClaimUsable: Effect.fn("WorkspaceDO.ownerClaimUsable")(ownerClaim.usable),

        ownerClaimRedeem: Effect.fn("WorkspaceDO.ownerClaimRedeem")(ownerClaim.redeem),

        /** Someone made this workspace at the base host: they're its first admin (people.ts found). */
        found: Effect.fn("WorkspaceDO.found")(people.found),

        /**
         * An agent's sign-in at the base host that chose this workspace: the client it registered there is kept here, and the code is this
         * workspace's, for `viewer` if they're let in (an invite is accepted by it), so the token is too.
         */
        oauthIssue: Effect.fn("WorkspaceDO.oauthIssue")(function* (
          workspace: WorkspaceName,
          asked: AuthorizeRequest,
          issuer: string,
          viewer: Viewer,
          client: ClientRow | null,
          /** A device sign-in's user code, when the base host found one waiting there (it keeps those, not this workspace). */
          deviceElsewhere: string | null,
        ) {
          if (client !== null) yield* oauth.adopt(client)

          const elsewhere = deviceElsewhere ?? undefined
          const checked = yield* oauth.authorize(asked, issuer, undefined, elsewhere)

          if (checked.kind !== "consent") return checked

          const who = yield* agentPerson(workspace, viewer, asked, checked)

          if (who.kind === "refused") return who

          return yield* allowAgent(
            asked,
            issuer,
            who.person,
            checked,
            "allowed at the base host",
            elsewhere,
          )
        }),

        tokenFor: Effect.fn("WorkspaceDO.tokenFor")(people.tokenFor),

        makeAdmin: Effect.fn("WorkspaceDO.makeAdmin")(people.makeAdmin),

        whoami: Effect.fn("WorkspaceDO.whoami")(people.whoami),

        scim: Effect.fn("WorkspaceDO.scim")(function* (
          workspace: WorkspaceName,
          token: string,
          method: string,
          path: string,
          search: string,
          text: string,
          trace: string,
          origin: string,
        ) {
          return yield* people.scim(
            workspace,
            token,
            method,
            path,
            new URLSearchParams(search),
            text,
            trace,
            origin,
          )
        }),

        api: Effect.fn("WorkspaceDO.api")(function* (
          workspace: WorkspaceName,
          token: string,
          route: string,
          method: string,
          text: string,
          trace: string,
          origin: string,
        ) {
          const check = yield* checkToken(token)

          if (check.kind !== "valid") return { check, answer: null }

          const answer = (status: number, body: Readonly<Record<string, Json>>) => ({
            check,
            answer: { status, body },
          })

          const answered = yield* method === "POST" && !READ_ONLY_POSTS.has(route)
            ? recordedChange(
                {
                  client: "api",
                  credential: check.credential,
                  person: check.person.email,
                  tool: `/_${route}`,
                  // A secret's value is the whole body.
                  text: route.startsWith("me/apps/") ? "" : text,
                  trace,
                },
                apiAnswer(workspace, check, route, method, text, trace, origin),
              )
            : apiAnswer(workspace, check, route, method, text, trace, origin)

          return answer(answered.status, answered.body)
        }),

        management: Effect.fn("WorkspaceDO.management")(function* (
          workspace: WorkspaceName,
          person: string,
          route: string,
          method: "GET" | "POST",
          text: string,
          trace: string,
          origin: string,
          held: Held,
        ) {
          const caller = yield* people.find(person)

          if (caller.status === "removed")
            return yield* new Refused({
              message: `${caller.email} was removed from ${workspace}: ask its admins to invite them again`,
            })

          return yield* act(workspace, origin, caller, route, method, text, trace, held)
        }),

        toolOnlyReads: Effect.fn("WorkspaceDO.toolOnlyReads")(function* (qualified: string) {
          return yield* connections.onlyReads(qualified)
        }),

        functionTool: Effect.fn("WorkspaceDO.functionTool")(function* (
          name: string,
          env: string | undefined,
          authority: RunAuthority,
          via: string,
          connection: string,
          tool: string,
          input: Json,
          as: "workspace" | "me" | undefined,
          trace: string,
          origin: string,
        ) {
          const record = yield* app(name)

          if (record === null)
            return {
              ok: false as const,
              error: `there's no app "${name}" in this workspace`,
              sent: false,
            }

          const qualified = `${connection}.${tool}`

          const found = (email: string, why: string) =>
            Effect.mapError(
              directory.find(email),
              (e) =>
                `${qualified}: ${why} ${email} isn't one of the workspace's people (${e.message})`,
            )

          const runner = yield* Effect.result(
            Match.value(authority).pipe(
              Match.discriminatorsExhaustive("kind")({
                person: (p) =>
                  p.testFor === null
                    ? Effect.map(found(p.email, "the run's person"), (person): FunctionRunner => ({
                        kind: "person",
                        person,
                        present: p.present,
                      }))
                    : Effect.map(
                        found(p.testFor, "the person who ran the check,"),
                        (person): FunctionRunner => ({ kind: "test", person, test: p.email }),
                      ),
                signed_out: () => Effect.succeed<FunctionRunner>({ kind: "signed_out" }),
                public: () => Effect.succeed<FunctionRunner>({ kind: "signed_out" }),
                nobody: () =>
                  Effect.map(
                    found(
                      record.owner,
                      `a run no person started is held to its app's owner's level, and ${name}'s owner`,
                    ),
                    (owner): FunctionRunner => ({ kind: "nobody", owner }),
                  ),
              }),
            ),
          )

          if (Result.isFailure(runner))
            return {
              ok: false as const,
              error: `${runner.failure}, so it can't act as them`,
              sent: false,
            }

          const calling: CallingApp = { id: record.id, name, tools: {}, env }

          const called = yield* connections
            .callForFunction(
              runner.success,
              via,
              calling,
              connection,
              tool,
              input,
              as,
              trace,
              directory,
              origin,
              { preview: env === undefined ? null : { env, live: previewLive(env) !== null } },
            )
            .pipe(Effect.annotateLogs({ trace }))

          if (called.kind === "previewed")
            return {
              ok: true as const,
              text: called.message,
              structured: {
                previewed: true,
                tool: called.tool,
                input: called.input,
                note: called.message,
              },
              isError: false,
              runsAs: "-",
              ms: called.ms,
              readOnly: false,
              previewed: true,
            }

          if (called.kind !== "ran")
            return {
              ok: false as const,
              error: called.message,
              sent: called.kind === "failed" && !called.readOnly,
            }

          return {
            ok: true as const,
            text: textOf(called.result),
            structured: called.result.structuredContent ?? null,
            isError: called.result.isError ?? false,
            runsAs: RUNS_AS[called.runsAs],
            ms: called.ms,
            readOnly: called.readOnly,
            previewed: false,
          }
        }),

        previewLive: (env: string) => Effect.sync(() => previewLive(env) !== null),

        setPreviewLive: Effect.fn("WorkspaceDO.setPreviewLive")(function* (
          env: string,
          on: boolean,
          by: string,
        ) {
          if (on) kv.put(`preview-live:${env}`, { by, at: new Date().toISOString() })
          else kv.delete(`preview-live:${env}`)

          yield* Effect.logInfo(
            `preview environment ${env}: outside effects ${on ? "sent for real" : "previewed"}, set by ${by}`,
          )

          return previewLive(env)
        }),

        catalogFor: Effect.fn("WorkspaceDO.catalogFor")(function* (query: string, limit: number) {
          return yield* connections.notAdded(query, limit)
        }),

        connectionCount: Effect.fn("WorkspaceDO.connectionCount")(function* () {
          return yield* connections.count()
        }),

        findConnections: Effect.fn("WorkspaceDO.findConnections")(function* (
          person: string,
          origin: string,
          query: string,
          limit: number,
        ) {
          return yield* connections.find(
            yield* people.find(person),
            directory,
            origin,
            query,
            limit,
          )
        }),

        connections: Effect.fn("WorkspaceDO.connections")(function* (
          person: string,
          origin: string,
          only: string | undefined,
          listing?: Listing,
        ) {
          return yield* connections.view(
            yield* people.find(person),
            directory,
            origin,
            only,
            listing,
          )
        }),

        connectionSkills: Effect.fn("WorkspaceDO.connectionSkills")(function* (
          person: string,
          origin: string,
        ) {
          return yield* connections.skillsFor(yield* people.find(person), directory, origin)
        }),

        connectionSkillRead: Effect.fn("WorkspaceDO.connectionSkillRead")(function* (
          person: string,
          origin: string,
          uri: string,
        ) {
          return yield* connections.skillRead(yield* people.find(person), directory, origin, uri)
        }),

        connectionCall: Effect.fn("WorkspaceDO.connectionCall")(function* (
          person: string,
          tool: string,
          input: Json,
          as: "workspace" | "me" | undefined,
          trace: string,
          origin: string,
          task?: { readonly id: string; readonly mcpActor: string },
        ) {
          const found = yield* people.find(person).pipe(Effect.orDie)

          if (task === undefined) {
            return yield* connections
              .call(found, tool, input, as, trace, directory, origin)
              .pipe(Effect.annotateLogs({ trace }))
          }

          const callState = {
            cancelSignal: Deferred.makeUnsafe<void>(),
            finished: Deferred.makeUnsafe<void>(),
            cancelled: false,
          }

          activeTaskCalls.set(task.id, callState)

          const notify = (status: string, promote: boolean) =>
            Runtime.tell(
              mcps
                .getByName(task.mcpActor)
                .taskProgress(task.id, status, promote)
                .pipe(Effect.ignore),
            )

          return yield* connections
            .call(found, tool, input, as, trace, directory, origin, {
              onTaskStarted: (status) => notify(status, true),
              onProgress: (status) => notify(status, false),
              cancelSignal: callState.cancelSignal,
              isCancelled: () => callState.cancelled,
            })
            .pipe(
              Effect.annotateLogs({ trace }),
              Effect.ensuring(
                Effect.sync(() => {
                  activeTaskCalls.delete(task.id)
                  Deferred.doneUnsafe(callState.finished, Exit.void)
                }),
              ),
            )
        }),

        connectionCallCancel: Effect.fn("WorkspaceDO.connectionCallCancel")(function* (
          taskId: string,
        ) {
          const callState = activeTaskCalls.get(taskId)

          if (callState === undefined) return

          callState.cancelled = true
          Deferred.doneUnsafe(callState.cancelSignal, Exit.void)

          yield* Runtime.holdingTimeout(Duration.seconds(5))(
            Runtime.idle(Deferred.await(callState.finished)),
          )
        }),

        pageTools: Effect.fn("WorkspaceDO.pageTools")(function* (
          workspace: WorkspaceName,
          name: string,
          env: string | undefined,
          viewer: Viewer | null,
          test: string | null,
          checkedBy: string | null,
          call: {
            readonly tool: string
            readonly input: Json
            readonly fields: ReadonlyArray<string> | undefined
          } | null,
          trace: string,
          origin: string,
          readonly: boolean,
        ) {
          const answer = (status: number, body: Readonly<Record<string, Json>>) => ({
            status,
            body: { ...body, trace },
          })

          const fail = (status: number, code: ErrorCode, error: string, fix: string) =>
            answer(status, { error, code, fix })

          const who = yield* pageWho(viewer, test, checkedBy)

          if (who.kind === "refused")
            return fail(
              403,
              "not_member",
              refusalOf(workspace, who.admission) ?? "",
              "Ask the workspace's admins to let you in",
            )

          const hidden =
            who.kind === "person"
              ? who.person !== null && (yield* hiddenFrom(name, who.person))
              : checkedBy === null && (yield* standable(name))?.view === "private"

          if (hidden)
            return fail(403, "private", privateApp(name, workspace), "Ask its owner to share it")

          const found = yield* Effect.result(callingApp(name, env))

          if (Result.isFailure(found))
            return fail(404, "missing", found.failure.message, "Deploy the app first")

          const calling = found.success
          const record = appDOs.getByName(calling.id)

          if (call === null) {
            const tools = yield* connections.listForApp(who, calling, directory, origin)

            return answer(200, { tools })
          }

          if (readonly && !(yield* connections.onlyReads(call.tool)))
            return fail(
              423,
              "check_readonly",
              `check_app is read-only (readonly: true), and ${call.tool} changes things (it isn't a read-only tool), so it wasn't sent`,
              "To check a call that changes things, run check_app with readonly: false, or in a preview environment",
            )

          const called = yield* connections
            .callForApp(who, calling, call.tool, call.input, trace, directory, origin)
            .pipe(Effect.annotateLogs({ trace }))

          const by = Match.value(who).pipe(
            Match.discriminatorsExhaustive("kind")({
              person: (p) => p.person.email,
              test_person: (t) => `${t.email} (a test person)`,
              signed_out: () => "a signed-out visitor",
            }),
          )

          if (called.kind === "refused") {
            yield* record.note(
              "warn",
              trace,
              `tools.call ${call.tool} refused for ${by} (${called.setting}): ${called.message}`,
            )

            const refusal = {
              error: called.message,
              code: called.code,
              fix: called.fix,
              setting: called.setting,
              tool: call.tool,
            }

            return answer(403, called.url === undefined ? refusal : { ...refusal, url: called.url })
          }

          if (called.kind === "failed") {
            yield* record.note(
              "error",
              trace,
              `tools.call ${call.tool} failed for ${by} after ${called.ms}ms: ${called.message}`,
            )

            return fail(
              502,
              "upstream_failed",
              `${call.tool}'s server didn't answer: ${called.message}`,
              "Try again; if it keeps failing, the connection's server may be down (the workspace's admins can check)",
            )
          }

          const runsAs = RUNS_AS[called.runsAs]

          yield* record.note(
            called.outcome === "ok" ? "info" : "warn",
            trace,
            `tools.call ${call.tool} ${called.outcome} in ${called.ms}ms for ${by}, with ${runsAs}${call.fields === undefined ? "" : `, fields ${call.fields.join(", ").slice(0, 200)}`}`,
          )

          const result = keepFields(called.result, call.fields)

          return answer(200, {
            tool: call.tool,
            outcome: called.outcome,
            runsAs: called.runsAs,
            ms: called.ms,
            content: result.content,
            structuredContent: result.structuredContent ?? null,
            isError: result.isError ?? false,
            text: textOf(result),
          })
        }),

        account: Effect.fn("WorkspaceDO.account")(function* (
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

                  const calling = yield* Effect.result(callingApp(ask.app, ask.env))

                  if (Result.isFailure(calling)) return unasked(calling.failure.message)

                  const bound = calling.success

                  if (!views.some((v) => v.connection === ask.connection))
                    return unasked(`there's no connection "${ask.connection}" in ${workspace}`)

                  if (connections.viewerTools(bound.tools, ask.connection).length === 0)
                    return unasked(
                      `${ask.app} doesn't ask to use your ${ask.connection}: its openbelt.json binds none of its tools to "viewer"`,
                    )

                  const account = Effect.fnUntraced(function* (connection: string) {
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

                  const accounts = yield* Effect.forEach(named, account)

                  return {
                    asked:
                      accounts.find((a) => a.connection === ask.connection) ??
                      (yield* account(ask.connection)),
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
        }),

        /** A person's picture, for someone signed in here (/_avatars/<id>). */
        avatarImage: Effect.fn("WorkspaceDO.avatarImage")(function* (
          viewer: Viewer | null,
          person: string,
        ) {
          const who = yield* pageWho(viewer, null, null)

          return who.kind === "person" ? yield* people.avatarImage(person) : undefined
        }),

        /** Where the top bar shows `email`'s picture from, or null for their initials. */
        avatarOf: Effect.fn("WorkspaceDO.avatarOf")(people.avatarOf),

        /** Where the top bar shows the workspace's icon from, or null for its first letter. */
        iconOf: Effect.fn("WorkspaceDO.iconOf")(people.iconOf),

        /** The workspace's icon, for someone signed in here (/_icon). */
        iconImage: Effect.fn("WorkspaceDO.iconImage")(function* (viewer: Viewer | null) {
          const who = yield* pageWho(viewer, null, null)

          return who.kind === "person" ? yield* people.iconImage() : undefined
        }),

        /**
         * Someone signed in with Google arrived (base.ts carry): keep their Google picture as their avatar, unless they uploaded one or
         * it's the one kept already. A picture that can't be fetched leaves things as they were; signing in goes on either way.
         */
        adoptPicture: Effect.fn("WorkspaceDO.adoptPicture")(function* (email: string, url: string) {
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
        }),

        connectionIcon: Effect.fn("WorkspaceDO.connectionIcon")(function* (
          viewer: Viewer | null,
          connection: string,
        ) {
          const who = yield* pageWho(viewer, null, null)

          return who.kind === "person" ? yield* connections.icon(connection) : undefined
        }),

        clientDocumented: Effect.fn("WorkspaceDO.clientDocumented")(function* (
          origin: string,
          registration: string,
        ) {
          return yield* connections.documents(origin, registration)
        }),

        signInReturned: Effect.fn("WorkspaceDO.signInReturned")(function* (
          workspace: WorkspaceName,
          viewer: Viewer | null,
          query: Readonly<Record<string, string>>,
          trace: string,
          origin: string,
          arrived: string,
        ) {
          const who = yield* pageWho(viewer, null, null)

          if (who.kind !== "person")
            return failed(
              `nobody is signed in to ${workspace} here, so there's no one to connect it for: open the sign-in link in a browser signed in to the workspace`,
            )

          const answer = Schema.decodeUnknownOption(SignInReturn)(query)

          if (Option.isNone(answer))
            return failed(
              "this isn't a sign-in coming back from a connection's server (it has no state): start with Connect on Connections",
            )

          const done = yield* Effect.result(
            connections
              .finishSignIn(who.person, answer.value, origin, arrived)
              .pipe(Effect.annotateLogs({ trace })),
          )

          if (Result.isFailure(done)) {
            yield* Effect.logInfo(
              `${who.person.email}: a sign-in didn't finish: ${done.failure.message}`,
            ).pipe(Effect.annotateLogs({ trace, workspace }))

            return failed(done.failure.message)
          }

          const { connection, back } = done.success
          const then = allowAfterSignIn(back, connection)

          if (then === undefined)
            return {
              ok: true as const,
              connection,
              back,
              allowed: false,
              message: done.success.message,
            }

          const allowed = yield* Effect.result(
            Effect.gen(function* () {
              const calling = yield* callingApp(then.app, then.env)
              const granted = yield* connections.grant(who.person, calling, connection, then.tools)
              const line = `allowed ${calling.name} to use their ${connection} token for ${granted.join(", ")}`

              yield* Effect.logInfo(`${workspace}: ${who.person.email} ${line} (settings)`).pipe(
                Effect.annotateLogs({ trace, workspace }),
              )
              yield* appDOs.getByName(calling.id).note("info", trace, `${who.person.email} ${line}`)
            }),
          )

          if (Result.isFailure(allowed))
            yield* Effect.logInfo(
              `${who.person.email}: connected ${connection}, but ${then.app} wasn't allowed: ${allowed.failure.message}`,
            ).pipe(Effect.annotateLogs({ trace, workspace }))

          const left = new URL(back, origin)

          left.searchParams.delete("next")
          left.searchParams.delete("tools")

          return {
            ok: true as const,
            connection,
            back: `${left.pathname}${left.search}`,
            allowed: Result.isSuccess(allowed),
            message: done.success.message,
          }
        }),

        accountAction: Effect.fn("WorkspaceDO.accountAction")(function* (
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

          /** What the person chose in the page's two lists (dials.ts); a form without them chooses everything. */
          const chosenOf = () =>
            fields["level"] === undefined && fields["apps"] === undefined
              ? Effect.succeed(HOLDS_ALL)
              : heldFromForm({
                  level: field("level"),
                  apps: field("apps"),
                  picked: field("picked"),
                })

          const connection = field("connection")

          const log = (line: string) =>
            Effect.logInfo(`${workspace}: ${person.email} ${line} (settings)`).pipe(
              Effect.annotateLogs({ trace, workspace }),
            )

          const run: Effect.Effect<Notice, Refused, Runtime.HoldingTurn> = Match.value(action).pipe(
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
                const env = field("env")
                const calling = yield* callingApp(field("app"), env === "" ? undefined : env)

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
                    yield* appDOs
                      .getByName(calling.id)
                      .note("info", trace, `${person.email} ${line}`)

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
                const record = yield* app(field("app"))

                if (record === null)
                  return refusedNotice(`there's no app "${field("app")}" in ${workspace}`)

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
                const record = yield* app(field("app"))

                if (record === null)
                  return refusedNotice(`there's no app "${field("app")}" in ${workspace}`)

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

                if (Option.isNone(level))
                  return refusedNotice("choose all, read or none for yourself")

                yield* connections.setOwn(person, connection, { level: level.value }, log)

                const label = connectionLabel(connection)

                return doneNotice(
                  Match.value(level.value).pipe(
                    Match.when("all", () => `${label}: everything your workspace gives you.`),
                    Match.when("read", () => `${label}: only the tools that read, for you.`),
                    Match.when(
                      "none",
                      () => `${label} is off for you. Turn it back on here any time.`,
                    ),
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
                const want = Schema.decodeUnknownOption(Schema.Literals(["read", "all"]))(
                  field("want"),
                )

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

                return doneNotice(`Saved: ${dialsLine(held.apps, held.level)}.`)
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
        }),

        workspacePage: Effect.fn("WorkspaceDO.workspacePage")(function* (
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
              Effect.map(
                Effect.orDie(Effect.fromNullishOr(statuses.get(l.connection))),
                (status) => ({ ...l, status }),
              ),
            ),
            registered: yield* connections.appsAt(),
            platform: connections.platformAt,
            icons: yield* connections.icons(),
          }

          return { kind: "page" as const, page }
        }),

        billingPage: Effect.fn("WorkspaceDO.billingPage")(function* (viewer: Viewer | null) {
          const who = yield* pageWho(viewer, null, null)
          const admins = yield* people.admins()

          if (who.kind !== "person" || who.person.role !== "admin")
            return { kind: "refused" as const, admins }

          return { kind: "page" as const, page: yield* billingSnapshot() }
        }),

        applyStripeEvent: Effect.fn("WorkspaceDO.applyStripeEvent")(function* (
          event: StripeEventPayload,
          trace: string,
        ) {
          const applied = yield* billing.applyEvent(event)

          yield* Effect.logInfo(
            `billing: Stripe event ${event.id} (${event.type}) ${applied.duplicate ? "duplicate ignored" : applied.handled ? `applied -> ${applied.record.plan} (${applied.record.status})` : "recorded (ignored type)"}`,
          ).pipe(Effect.annotateLogs({ trace, workspace: state.id.toString() }))

          return applied
        }),

        setBillingPlan: Effect.fn("WorkspaceDO.setBillingPlan")(function* (
          plan: Plan,
          trace: string,
        ) {
          const record = yield* billing.setPlan(plan)

          yield* Effect.logInfo(`billing: the operator set the plan to ${plan}`).pipe(
            Effect.annotateLogs({ trace, workspace: state.id.toString() }),
          )

          return record
        }),

        eventsPage: Effect.fn("WorkspaceDO.eventsPage")(function* (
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
                words: [
                  event.tool,
                  event.person,
                  event.client,
                  event.token,
                  event.app,
                  event.trace,
                ],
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
        }),

        /** A connection's last few uses, newest first, for its page: admins only, as Activity is. */
        recentUses: Effect.fn("WorkspaceDO.recentUses")(function* (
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
        }),

        /** The last few calls one of the viewer's own agents made (its sign-in's or token's id), newest first, for the agent's page. */
        agentUses: Effect.fn("WorkspaceDO.agentUses")(function* (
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
        }),

        /** One person's API tokens and last few uses, for their page: admins only, as Activity is. */
        personDetail: Effect.fn("WorkspaceDO.personDetail")(function* (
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
        }),

        /** The numbers beside Settings' list: what needs the viewer on Connections, and the open requests for an admin. */
        navCounts: Effect.fn("WorkspaceDO.navCounts")(function* (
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
        }),

        /** One request's review (a connection and the level asked for): who asked, why, and who can use it now. */
        requestPage: Effect.fn("WorkspaceDO.requestPage")(function* (
          viewer: Viewer | null,
          connection: string,
          want: Want,
        ) {
          const who = yield* pageWho(viewer, null, null)
          const admins = yield* people.admins()

          if (who.kind !== "person" || who.person.role !== "admin")
            return { kind: "refused" as const, admins }

          const everyone = yield* people.active(EVERYONE)

          const level = (yield* connections.levels(everyone)).find(
            (l) => l.connection === connection,
          )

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
        }),

        asksPage: Effect.fn("WorkspaceDO.asksPage")(function* (viewer: Viewer | null) {
          const who = yield* pageWho(viewer, null, null)
          const admins = yield* people.admins()

          if (who.kind !== "person" || who.person.role !== "admin")
            return { kind: "refused" as const, admins }

          const page: AsksData = {
            groups: yield* connections.askGroups(yield* people.active(EVERYONE)),
          }

          return { kind: "page" as const, page }
        }),

        toolWarnings: Effect.fn("WorkspaceDO.toolWarnings")(function* (tools: AppTools) {
          return yield* connections.warnings(tools)
        }),

        apps: Effect.fn("WorkspaceDO.apps")(function* () {
          return yield* (yield* sql.exec<Row>(`${APPS} ORDER BY name`)).toArray()
        }),

        /** The workspace's apps as a page's db.apps() lists them to `viewer` (an email; null for nobody signed in): the ones they can see. */
        appsSeenBy: Effect.fn("WorkspaceDO.appsSeenBy")(function* (viewer: string | null) {
          const seen = yield* seenFor(viewer)

          return yield* (yield* sql.exec<Row>(
            `SELECT a.name, a.id, a.owner, a.created, a.description FROM apps a WHERE ${seen.where} ORDER BY a.name`,
            ...seen.bindings,
          )).toArray()
        }),

        /** An app's entry in the workspace's directory, sent by the app itself (app.ts); none for a deleted app's id. */
        list: Effect.fn("WorkspaceDO.list")(function* (appId: string, entry: DirectoryEntry) {
          const [known] = yield* (yield* sql.exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM apps WHERE id = ?",
            appId,
          )).toArray()

          if ((known?.n ?? 0) > 0) yield* appDirectory.put(appId, entry)
        }),

        /** A page of the home page's gallery, and for an admin viewing it (`viewer`), who asked to join (joins.ts). */
        gallery: Effect.fn("WorkspaceDO.gallery")(function* (
          asked: Omit<PageAsk, "seen">,
          shelf: number,
          viewer: string | null,
        ) {
          const seen = yield* seenFor(viewer)

          const page = yield* appDirectory.page(
            {
              ...asked,
              seen,
            },
            viewer,
          )

          const admin = viewer !== null && (yield* people.standing(viewer)).admin

          const jump =
            viewer === null ? [] : yield* appDirectory.openedBy(viewer, JUMP_BACK_IN, seen)

          const allApps =
            asked.q === "" &&
            asked.owner === undefined &&
            asked.offset === 0 &&
            page.apps.length === page.total
              ? page.apps
              : undefined

          return {
            ...page,
            admin,
            /** Where the viewer's picture is shown from (the top bar), with the page's one call. */
            avatar: viewer === null ? null : yield* people.avatarOf(viewer),
            icon: yield* people.iconOf(),
            asks: admin ? yield* joinAsks.pending() : [],
            requests: admin ? yield* connections.askCount(yield* people.active(EVERYONE)) : 0,
            recent: yield* appDirectory.recent(
              shelf,
              new Date(Date.now() - 7 * 86_400_000).toISOString(),
              seen,
            ),
            jump,
            // Today's Most used and New: the apps most people opened, and the newest made.
            popular: (yield* appDirectory.page(
              {
                q: "",
                sort: "people",
                offset: 0,
                limit: shelf,
                seen,
              },
              null,
            )).apps,
            newest: (yield* appDirectory.page(
              {
                q: "",
                sort: "created",
                offset: 0,
                limit: shelf,
                seen,
              },
              null,
            )).apps,
            // The starters added here, for the Apps page's Starters tab and Just updated: in this call, not one more.
            starters: viewer === null ? {} : yield* startersHere(),
            taken: viewer === null ? {} : yield* startersTaken(),
            sidebar: yield* sidebarOf(viewer, seen, { opened: jump, allApps }),
          }
        }),

        /** Sidebar data for any workspace page or framed app (GET /_sidebar). */
        sidebar: Effect.fn("WorkspaceDO.sidebar")(function* (viewer: string | null) {
          const seen = yield* seenFor(viewer)
          const admin = viewer !== null && (yield* people.standing(viewer)).admin

          return {
            ...(yield* sidebarOf(viewer, seen)),
            admin,
            avatar: viewer === null ? null : yield* people.avatarOf(viewer),
            icon: yield* people.iconOf(),
          }
        }),

        /** Pin or unpin an app in `viewer`'s workspace sidebar. */
        pinApp: Effect.fn("WorkspaceDO.pinApp")(function* (
          name: string,
          viewer: Viewer,
          pinned: boolean,
        ) {
          const found = yield* panelOf(name, viewer)

          if (found === null) return yield* new Refused({ message: `there's no app "${name}"` })

          if (found.access === "none")
            return yield* new Refused({
              message: `you don't have access to "${name}"`,
            })

          yield* appDirectory.pin(viewer.email, found.record.id, pinned, new Date().toISOString())

          return { app: found.record.name, pinned }
        }),

        /** ⌘K (palette.ts): the apps best matching `q` for `viewer`, the ones they use most, and whether they're an admin. */
        palette: Effect.fn("WorkspaceDO.palette")(function* (
          q: string,
          limit: number,
          viewer: string | null,
        ) {
          const seen = yield* seenFor(viewer)

          return {
            // With nothing typed, the apps most people opened: what someone who has opened none yet sees first.
            apps: (yield* appDirectory.page(
              {
                q,
                sort: "people",
                offset: 0,
                limit,
                seen,
              },
              viewer,
            )).apps,
            // Only with nothing typed: the palette keeps them while you type.
            used:
              viewer === null || q.trim() !== ""
                ? []
                : yield* appDirectory.usedBy(viewer, limit, seen),
            admin: viewer !== null && (yield* people.standing(viewer)).admin,
          }
        }),

        /** That `person` (an email) opened one of an app's pages, sent by the app itself (app.ts): Jump back in. */
        appOpened: appDirectory.opened,

        /** The few apps best matching `query` (directory.ts find), among those `viewer` (a person's id) can see. */
        findApps: Effect.fnUntraced(function* (
          viewer: string,
          query: string,
          limit: number,
          needs: Needs,
          apps: AgentApps,
          who?: { readonly owner: string; readonly person: string },
        ) {
          return yield* appDirectory.find(query, limit, yield* seenFor(viewer, apps), needs, who)
        }),
        appUsed: appDirectory.used,
        /** McpDO's record of one call to OpenBelt's own tools (tool-calls.ts). */
        toolCalled: toolCalls.record,
        /** The `limit` latest calls `person` made to OpenBelt's own tools, newest first: what feedback_submit keeps with a report. */
        recentToolCalls: (person: string, limit: number) =>
          toolCalls.list({
            person,
            credential: undefined,
            app: undefined,
            tool: undefined,
            outcome: undefined,
            limit,
          }),
        /** The `limit` apps updated most recently, then the ones the directory has no time for (in preview only, or not entered yet). */
        recentApps: Effect.fn("WorkspaceDO.recentApps")(function* (
          viewer: string,
          limit: number,
          reached: AgentApps,
        ) {
          const { apps } = yield* appDirectory.page(
            {
              q: "",
              sort: "updated",
              offset: 0,
              limit,
              seen: yield* seenFor(viewer, reached),
            },
            null,
          )

          return apps
        }),
        ownApps: appDirectory.ownedBy,
        /** A page of the workspace's apps for an agent: matching `q`, made by `owner`, in `sort` order, with how many there are. */
        appsPage: Effect.fn("WorkspaceDO.appsPage")(function* (
          viewer: string,
          ask: Omit<PageAsk, "seen">,
          reached: AgentApps,
        ) {
          return yield* appDirectory.page({ ...ask, seen: yield* seenFor(viewer, reached) }, null)
        }),
        skilledApps: Effect.fn("WorkspaceDO.skilledApps")(function* (
          viewer: string,
          offset: number,
          limit: number,
          reached: AgentApps,
        ) {
          return yield* appDirectory.skilled(offset, limit, yield* seenFor(viewer, reached))
        }),

        /**
         * A page of the apps person `viewer` (an id) picks from for an agent: those they can use, or with `yours` those they own,
         * holding `q` (directory.ts picks). With `names`, every match's name alone (up to PICK_ALL), for Pick all.
         */
        agentPicks: Effect.fn("WorkspaceDO.agentPicks")(function* (
          viewer: string,
          ask: {
            readonly q: string
            readonly yours: boolean
            readonly offset: number
            readonly limit: number
          },
        ) {
          const seen = yield* seenFor(viewer, ask.yours ? "yours" : "every")

          return yield* appDirectory.picks({ q: ask.q, offset: ask.offset, limit: ask.limit, seen })
        }),

        /** How many apps person `viewer` (an id) can use, and how many of them they own: the counts the agent choices show. */
        agentAppCounts: Effect.fn("WorkspaceDO.agentAppCounts")(function* (viewer: string) {
          return yield* agentAppCounts(viewer)
        }),

        /** The first of `names` an agent holding `apps` for person `id` may not use, if any (door.ts reaches). */
        outsideApps: Effect.fn("WorkspaceDO.outsideApps")(function* (
          apps: AgentApps,
          id: string,
          names: ReadonlyArray<string>,
        ) {
          if (apps === "every") return undefined

          const person = yield* people.find(id).pipe(Effect.orElseSucceed(() => null))

          return person === null ? names[0] : yield* outsideOf(apps, person, names)
        }),

        /** Whether anyone made this workspace: it has people (the first admin, a token's) or apps. A made-up name has neither. */
        inUse: Effect.fn("WorkspaceDO.inUse")(function* () {
          const [row] = yield* (yield* sql.exec<{ used: number }>(
            "SELECT EXISTS (SELECT 1 FROM people) OR EXISTS (SELECT 1 FROM apps) AS used",
          )).toArray()

          return row?.used === 1
        }),

        tokens: Effect.fn("WorkspaceDO.tokens")(function* () {
          const [row] = yield* (yield* sql.exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM api_tokens",
          )).toArray()

          return row?.n ?? 0
        }),

        app,

        /**
         * App `name` and how person `id` stands to it (door.ts): they manage it, it's shared with them, or it isn't theirs to
         * see. Null when there's no such app.
         */
        appStanding: Effect.fn("WorkspaceDO.appStanding")(function* (
          name: string,
          id: string,
          apps: AgentApps,
        ) {
          const found = yield* standable(name)

          if (found === null) return null

          const person = yield* people.find(id).pipe(Effect.orElseSucceed(() => null))
          const known = person === null || person.status === "removed" ? null : person

          return {
            record: found.record,
            standing: standingOf(known, found.owned),
            /** Whether the agent asking, holding `apps`, may use it (door.ts reaches). */
            reached: known !== null && reaches(apps, known, name, found.owned),
          }
        }),
        describe,

        /** Room for `bytes` more of `appId`'s files, taken at once (so two uploads can't both fit in the last of it), or the workspace's use. */
        filesReserve: Effect.fn("WorkspaceDO.filesReserve")(function* (
          appId: string,
          bytes: number,
          limit: number,
        ) {
          const used = yield* filesUsed()
          const cap = yield* billing.storageCap(limit)

          if (cap.fromPlan) {
            const total = used + (yield* dataUsed())

            if (cap.limit > 0 && total + bytes > cap.limit)
              return {
                ok: false as const,
                used: total,
                message: billing.storageRefusalMessage(cap.spec, total),
              }
          } else if (cap.limit > 0 && used + bytes > cap.limit) {
            return { ok: false as const, used, message: undefined }
          }

          yield* sql.exec(
            "INSERT INTO file_usage (app_id, bytes) VALUES (?, ?) ON CONFLICT (app_id) DO UPDATE SET bytes = bytes + excluded.bytes",
            appId,
            bytes,
          )

          return { ok: true as const, used: used + bytes, message: undefined }
        }),

        dataReserve: Effect.fn("WorkspaceDO.dataReserve")(function* (
          appId: string,
          bytes: number,
          limit: number,
        ) {
          const [row] = yield* sql
            .exec<{ total: number; previous: number }>(
              "SELECT COALESCE(SUM(bytes), 0) AS total, COALESCE(MAX(CASE WHEN app_id = ? THEN bytes ELSE 0 END), 0) AS previous FROM data_usage",
              appId,
            )
            .pipe(Effect.flatMap((rows) => rows.toArray()))

          const dataTotal = (row?.total ?? 0) - (row?.previous ?? 0) + bytes
          const cap = yield* billing.storageCap(limit)

          if (cap.fromPlan) {
            const combined = dataTotal + (yield* filesUsed())

            if (cap.limit > 0 && combined > cap.limit && bytes > (row?.previous ?? 0))
              return {
                ok: false as const,
                total: combined,
                message: billing.storageRefusalMessage(cap.spec, combined),
              }
          } else if (cap.limit > 0 && dataTotal > cap.limit && bytes > (row?.previous ?? 0)) {
            return { ok: false as const, total: dataTotal, message: undefined }
          }

          yield* sql.exec(
            "INSERT INTO data_usage (app_id, bytes) VALUES (?, ?) ON CONFLICT (app_id) DO UPDATE SET bytes = excluded.bytes",
            appId,
            bytes,
          )

          return { ok: true as const, total: dataTotal, message: undefined }
        }),

        dataUsage: Effect.fn("WorkspaceDO.dataUsage")(function* (appId: string, bytes: number) {
          yield* sql.exec(
            "INSERT INTO data_usage (app_id, bytes) VALUES (?, ?) ON CONFLICT (app_id) DO UPDATE SET bytes = excluded.bytes",
            appId,
            bytes,
          )

          const [row] = yield* (yield* sql.exec<{ n: number | null }>(
            "SELECT SUM(bytes) AS n FROM data_usage",
          )).toArray()

          return row?.n ?? 0
        }),

        /** `bytes` of `appId`'s files given back: an upload that didn't finish, or files deleted. */
        filesRelease: Effect.fn("WorkspaceDO.filesRelease")(function* (
          appId: string,
          bytes: number,
        ) {
          yield* sql.exec(
            "UPDATE file_usage SET bytes = MAX(0, bytes - ?) WHERE app_id = ?",
            bytes,
            appId,
          )
        }),

        /** Each app's files' bytes, most first, with the app's name. */
        filesUsage: Effect.fn("WorkspaceDO.filesUsage")(function* () {
          return yield* (yield* sql.exec<{ app: string; bytes: number }>(
            "SELECT COALESCE(apps.name, file_usage.app_id) AS app, file_usage.bytes AS bytes FROM file_usage LEFT JOIN apps ON apps.id = file_usage.app_id WHERE file_usage.bytes > 0 ORDER BY file_usage.bytes DESC",
          )).toArray()
        }),

        /**
         * Whether app `own`'s pages may read app `target` across (/a/<target>/): the apps of the agent that deployed `own` last, as
         * its owner holds them (door.ts reaches). Undefined when they may; else those apps, for the refusal.
         */
        crossRead: Effect.fn("WorkspaceDO.crossRead")(function* (own: string, target: string) {
          const [row] = yield* (yield* sql.exec<{
            reach: string
            owner: string
            owner_person: string | null
          }>("SELECT reach, owner, owner_person FROM apps WHERE name = ?", own)).toArray()

          if (row === undefined) return undefined

          const limits = decodeAgentApps(row.reach)

          if (limits === "every") return undefined

          const found = yield* standable(target)
          const owner = { id: row.owner_person ?? "", email: row.owner }

          return reaches(limits, owner, target, found?.owned ?? null) ? undefined : limits
        }),

        /**
         * `name` for `user`: theirs already, or made theirs now. With `deploying` (deploy_app), `first` says this call is a first
         * deploy, its own or one at once with another: it must `settle`, so a refused one gives the name back.
         */
        claim: claimApp,

        /** A first deploy claim made has ended: `landed` unless it was refused. The last to end, with none landed, gives the name back. */
        settle: settleApp,

        addStarter,
        remixOffer,
        remixLook,
        /** The name a remix of app `source` gets here when none is given: `<app>-remix`, or the first free count of it. */
        remixName: Effect.fn("WorkspaceDO.remixName")(function* (
          source: string,
          workspaceName: string,
        ) {
          const room = appNameRoom(workspaceName)

          return yield* freeName(remixNameOf(source, room), room)
        }),
        remix,
        /** Where the app with this id was remixed from, or null for one that wasn't. */
        remixedFrom: (id: string) => Effect.sync(() => remixedOf()[id] ?? null),

        /** The apps here that are starters, by starter: { tasks: { app: "tasks", owner } }. */
        startersAdded: startersHere,

        aiStatusFor: Effect.fn("WorkspaceDO.aiStatusFor")(function* (
          appName: string,
          env: string | undefined,
          viewer: Viewer | null,
          test: string | null,
          checkedBy: string | null,
          workspaceOrigin: string,
        ) {
          const who = yield* pageWho(viewer, test, checkedBy)

          if (who.kind === "refused") {
            return {
              status: 200,
              body: aiStatusOf(aiConfig, null, false, undefined, {
                code: "signed_out",
                message: refusalOf("this workspace", who.admission) ?? "Sign in to this workspace",
                fix: "Sign in to this workspace first",
              }),
            }
          }

          const record = yield* app(appName)
          const meta = record === null ? null : yield* appDOs.getByName(record.id).aiMeta(env)

          if (meta === null || !meta.enabled) {
            return {
              status: 200,
              body: aiStatusOf(aiConfig, null, false, undefined, {
                code: "not_allowed",
                message: `"${appName}" does not have AI enabled`,
                fix: 'Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy',
              }),
            }
          }

          let personEmail: string | null = null

          if (who.kind === "person") personEmail = who.person.email
          else if (who.kind === "test_person") personEmail = who.by.email
          else personEmail = who.by?.email ?? null

          if (personEmail === null && aiConfig.stub !== "on") {
            return {
              status: 200,
              body: aiStatusOf(aiConfig, null, false, undefined, {
                code: "signed_out",
                message: "Sign in to this workspace to use AI",
                fix: "Sign in to this workspace first",
              }),
            }
          }

          const auth = yield* aiAuthForPerson(personEmail)
          const connectUrl = `${workspaceOrigin}/_ai/connect?app=${encodeURIComponent(appName)}`

          return {
            status: 200,
            body: aiStatusOf(aiConfig, auth, meta.webSearch, connectUrl),
          }
        }),

        aiResolveStep: Effect.fn("WorkspaceDO.aiResolveStep")(function* (
          appName: string,
          env: string | undefined,
          viewer: Viewer | null,
          test: string | null,
          checkedBy: string | null,
          workspaceOrigin: string,
        ) {
          const who = yield* pageWho(viewer, test, checkedBy)

          if (who.kind === "refused") {
            return {
              ok: false as const,
              status: 403,
              body: {
                error: refusalOf("this workspace", who.admission) ?? "Sign in to this workspace",
                code: "not_member",
              },
            }
          }

          const record = yield* app(appName)

          if (record === null) {
            return {
              ok: false as const,
              status: 404,
              body: { error: `there's no app "${appName}" in this workspace`, code: "missing" },
            }
          }

          const meta = yield* appDOs.getByName(record.id).aiMeta(env)

          if (meta === null) {
            return {
              ok: false as const,
              status: 404,
              body: {
                error:
                  env === undefined
                    ? `"${appName}" has no live version yet`
                    : `"${appName}" isn't deployed into preview environment "${env}"`,
                code: "missing",
              },
            }
          }

          if (!meta.enabled) {
            return {
              ok: false as const,
              status: 403,
              body: {
                error: `"${appName}" does not have AI enabled`,
                code: "not_allowed",
                fix: 'Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy',
              },
            }
          }

          let personEmail: string | null = null

          if (who.kind === "person") personEmail = who.person.email
          else if (who.kind === "test_person") personEmail = who.by.email
          else personEmail = who.by?.email ?? null

          if (personEmail === null && aiConfig.stub !== "on") {
            return {
              ok: false as const,
              status: 401,
              body: {
                error: "Sign in to this workspace to use AI",
                code: "signed_out",
                fix: "Sign in to this workspace first",
              },
            }
          }

          const auth = yield* aiAuthForPerson(personEmail)
          const connectUrl = `${workspaceOrigin}/_ai/connect?app=${encodeURIComponent(appName)}`

          if (auth === null) {
            return {
              ok: false as const,
              status: 401,
              body: {
                error:
                  "Connect your ChatGPT account (or configure OPENBELT_AI_API_KEY) to use AI in this app",
                code: "needs_token",
                fix: "Open the connect link to sign in with ChatGPT",
                url: connectUrl,
              },
            }
          }

          return {
            ok: true as const,
            appId: record.id,
            auth,
            webSearchAllowed: meta.webSearch,
            functions: meta.functions,
          }
        }),

        aiResolveFunction: Effect.fn("WorkspaceDO.aiResolveFunction")(function* (
          appName: string,
          personEmail: string | null,
          workspaceOrigin: string,
        ) {
          const auth = yield* aiAuthForPerson(personEmail)
          const connectUrl = `${workspaceOrigin}/_ai/connect?app=${encodeURIComponent(appName)}`

          return { auth, connectUrl }
        }),

        aiConnectInfo: Effect.fn("WorkspaceDO.aiConnectInfo")(function* (viewer: Viewer | null) {
          if (viewer === null) return { ok: false as const }
          const admission = yield* people.admit(viewer)

          if (admission.kind !== "member") return { ok: false as const }
          const person = admission.person.email

          const [row] = yield* (yield* sql.exec<{ email: string | null; updated: string }>(
            "SELECT email, updated FROM ai_credentials WHERE person = ?",
            person,
          )).toArray()

          return {
            ok: true as const,
            person,
            connected: row !== undefined,
            chatgptEmail: row?.email ?? null,
            updated: row?.updated ?? null,
            apiKeyConfigured: apiKeyFromConfig(aiConfig) !== null,
            stub: aiConfig.stub === "on",
            manageUrl: SIWC_MANAGE_URL,
          }
        }),

        aiSiwcStart: Effect.fn("WorkspaceDO.aiSiwcStart")(function* (
          viewer: Viewer | null,
          redirectUri: string,
          returnTo: string,
        ) {
          if (viewer === null)
            return { ok: false as const, error: "Sign in to this workspace first" }
          const admission = yield* people.admit(viewer)

          if (admission.kind !== "member")
            return { ok: false as const, error: "Only workspace members can connect ChatGPT" }
          const person = admission.person.email

          const [existing] = yield* (yield* sql.exec<{ client_id: string; host_id: string }>(
            "SELECT client_id, host_id FROM ai_credentials WHERE person = ?",
            person,
          )).toArray()

          const pkce = siwcPkce()
          const hostId = existing?.host_id ?? `urn:uuid:${crypto.randomUUID()}`
          const clientId = existing?.client_id ?? null

          yield* sql.exec("DELETE FROM ai_pending WHERE created < ?", Date.now() - 15 * 60_000)
          yield* sql.exec(
            `INSERT INTO ai_pending (state, person, verifier, nonce, redirect_uri, client_id, host_id, return_to, created)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            pkce.state,
            person,
            pkce.verifier,
            pkce.nonce,
            redirectUri,
            clientId,
            hostId,
            returnTo,
            Date.now(),
          )

          const authorizeUrl = siwcAuthorizeUrl({
            clientId,
            redirectUri,
            hostId,
            state: pkce.state,
            nonce: pkce.nonce,
            challenge: pkce.challenge,
          })

          return { ok: true as const, authorizeUrl, state: pkce.state }
        }),

        aiSiwcFinish: Effect.fn("WorkspaceDO.aiSiwcFinish")(function* (
          viewer: Viewer | null,
          params: {
            readonly code: string
            readonly state: string
            readonly clientId: string | null
          },
        ) {
          if (viewer === null)
            return { ok: false as const, error: "Sign in to this workspace first" }
          const admission = yield* people.admit(viewer)

          if (admission.kind !== "member")
            return { ok: false as const, error: "Only workspace members can connect ChatGPT" }
          const person = admission.person.email

          const [pending] = yield* (yield* sql.exec<{
            state: string
            person: string
            verifier: string
            nonce: string
            redirect_uri: string
            client_id: string | null
            host_id: string
            return_to: string
            created: number
          }>(
            "SELECT state, person, verifier, nonce, redirect_uri, client_id, host_id, return_to, created FROM ai_pending WHERE state = ? AND person = ?",
            params.state,
            person,
          )).toArray()

          if (pending === undefined)
            return {
              ok: false as const,
              error: "Sign-in state expired or did not match; start again",
            }

          yield* sql.exec("DELETE FROM ai_pending WHERE state = ?", params.state)

          if (Date.now() - pending.created > 15 * 60_000)
            return { ok: false as const, error: "Sign-in session expired; start again" }

          const effectiveClientId =
            params.clientId !== null && params.clientId.trim() !== ""
              ? params.clientId.trim()
              : pending.client_id

          if (effectiveClientId === null || effectiveClientId === "")
            return {
              ok: false as const,
              error: "Missing ChatGPT client_id in callback; reconnect from the connect page",
            }

          const exchanged = yield* Runtime.away(
            Effect.promise(() =>
              siwcExchangeCode({
                clientId: effectiveClientId,
                code: params.code,
                verifier: pending.verifier,
                redirectUri: pending.redirect_uri,
                nonce: pending.nonce,
              }),
            ),
          )

          if (!exchanged.ok) return { ok: false as const, error: exchanged.error }

          const sealedAccess = yield* aiSealer.seal(exchanged.accessToken, person)
          const sealedRefresh = yield* aiSealer.seal(exchanged.refreshToken, person)

          yield* sql.exec(
            `INSERT INTO ai_credentials (person, provider, client_id, host_id, email, scopes, access_token, refresh_token, expires_at, updated)
             VALUES (?, 'chatgpt', ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(person) DO UPDATE SET
               client_id = excluded.client_id,
               host_id = excluded.host_id,
               email = excluded.email,
               scopes = excluded.scopes,
               access_token = excluded.access_token,
               refresh_token = excluded.refresh_token,
               expires_at = excluded.expires_at,
               updated = excluded.updated`,
            person,
            effectiveClientId,
            pending.host_id,
            exchanged.email,
            exchanged.scopes.join(" "),
            sealedAccess,
            sealedRefresh,
            exchanged.expiresAt,
            new Date().toISOString(),
          )

          return { ok: true as const, email: exchanged.email, returnTo: pending.return_to }
        }),

        aiSiwcDisconnect: Effect.fn("WorkspaceDO.aiSiwcDisconnect")(function* (
          viewer: Viewer | null,
        ) {
          if (viewer === null) return { ok: false as const }
          const admission = yield* people.admit(viewer)

          if (admission.kind !== "member") return { ok: false as const }
          const person = admission.person.email

          const [row] = yield* (yield* sql.exec<{ client_id: string; refresh_token: string }>(
            "SELECT client_id, refresh_token FROM ai_credentials WHERE person = ?",
            person,
          )).toArray()

          yield* sql.exec("DELETE FROM ai_credentials WHERE person = ?", person)
          yield* sql.exec("DELETE FROM ai_pending WHERE person = ?", person)

          if (row !== undefined) {
            const refresh = yield* aiSealer.open(row.refresh_token, person)

            if (refresh !== undefined)
              yield* Runtime.away(Effect.promise(() => siwcRevokeToken(row.client_id, refresh)))
          }

          return { ok: true as const }
        }),
      }
    })
  }),
) {}

/** WorkspaceDO, reached only by a workspace's id (WorkspaceId): a stub asked for by a name is a type error. */
/** How many apps the home page's Jump back in shows: the ones the viewer opened last. */
const JUMP_BACK_IN = 6

const SIDEBAR_RECENT = 5

/** The pictures a person may have, and the most one may be (a page makes an upload 256 pixels across first). */
const AVATAR_TYPES: ReadonlyArray<string> = ["image/jpeg", "image/png", "image/webp", "image/gif"]

const AVATAR_MOST = 1_000_000

/** Back to the page a form named (a path here), else Settings. */
const backOf = (path: string) => (/^\/(?!\/)[^\s]*$/.test(path) ? path : "/settings")

export default Runtime.keyedBy<WorkspaceId>()(WorkspaceObject)
