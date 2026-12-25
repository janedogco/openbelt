import type { AiScope, PersonId, Viewer, WorkspaceId } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import { AI_CONFIG } from "../../../../lib/ai-shared.ts"
import { REACH } from "../../../../lib/upstream-egress.ts"
import type {
  AiConnectInfo,
  AiResolveAgentResult,
  WorkspaceAiAdmission,
  WorkspaceOwnerSchedulePort,
} from "../../../contracts/ai.ts"
import type {
  WorkspaceApiAnswerHandler,
  WorkspaceManagementHandler,
  WorkspaceObjectModule,
  WorkspacePeoplePort,
  WorkspacePorts,
} from "../../../contracts/quota.ts"
import {
  type AiResolveFunctionResult,
  type AiResolveOwnerScheduleArgs,
  type AiResolveOwnerScheduleResult,
  type AiResolveStepResult,
  type AiStatusForResult,
  type AppAiMeta,
  openWorkspaceAiAuth,
} from "./workspace-auth.ts"
import { accountHandler, accountRows } from "./accounts.ts"
import { openWorkspaceAiConnect } from "./workspace-connect.ts"
import { openWorkspaceAiRoutes } from "./workspace-routes.ts"

export type AiWorkspaceMembers = {
  readonly aiStatusFor: (
    appName: string,
    env: string | undefined,
    viewer: Viewer | null,
    test: string | null,
    checkedBy: string | null,
    workspaceOrigin: string,
  ) => Effect.Effect<AiStatusForResult, never, Runtime.HoldingTurn>
  readonly aiResolveStep: (
    appName: string,
    env: string | undefined,
    viewer: Viewer | null,
    test: string | null,
    checkedBy: string | null,
    workspaceOrigin: string,
  ) => Effect.Effect<AiResolveStepResult, never, Runtime.HoldingTurn>
  readonly aiResolveFunction: (
    appName: string,
    personEmail: string | null,
    workspaceOrigin: string,
  ) => Effect.Effect<AiResolveFunctionResult, never, Runtime.HoldingTurn>
  readonly aiResolveOwnerSchedule: (
    args: AiResolveOwnerScheduleArgs,
  ) => Effect.Effect<AiResolveOwnerScheduleResult, never, Runtime.HoldingTurn>
  readonly aiResolveAgent: (
    personEmail: string,
    workspaceOrigin: string,
    returnTo: string,
    selection?: { provider: string; account?: string | undefined; model?: string },
  ) => Effect.Effect<AiResolveAgentResult, never, Runtime.HoldingTurn>
  readonly aiConnectInfo: (
    viewer: Viewer | null,
  ) => Effect.Effect<AiConnectInfo, never, Runtime.HoldingTurn>
}

export const aiWorkspaces = Runtime.namespaceOf<AiWorkspaceMembers, WorkspaceId>("WorkspaceDO")

type AppAiMethods = {
  readonly aiMeta: (
    env: string | undefined,
  ) => Effect.Effect<AppAiMeta | null, never, Runtime.HoldingTurn>
}

const aiApps = Runtime.namespaceOf<AppAiMethods>("AppDO")

const AI_WORKSPACE_MEMBER_NAMES = [
  "aiStatusFor",
  "aiResolveStep",
  "aiResolveFunction",
  "aiResolveOwnerSchedule",
  "aiResolveAgent",
  "aiConnectInfo",
] as const

type AiWorkspacePorts = WorkspacePorts & {
  readonly ownerSchedule?: WorkspaceOwnerSchedulePort | undefined
  readonly people: WorkspacePeoplePort & {
    readonly admit?:
      | ((viewer: Viewer | null) => Effect.Effect<WorkspaceAiAdmission, never, Runtime.HoldingTurn>)
      | undefined
  }
}

const ensureAiTables = Effect.fn("ai.initWorkspaceSchema")(function* (
  sql: Runtime.DurableObjectStorage["sql"],
) {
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

  const aiCredCols = new Set(
    (yield* (yield* sql.exec<{ name: string }>(
      "SELECT name FROM pragma_table_info('ai_credentials')",
    )).toArray()).map((c) => c.name),
  )

  if (!aiCredCols.has("base_url"))
    yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN base_url TEXT")

  if (!aiCredCols.has("model")) yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN model TEXT")

  if (!aiCredCols.has("label")) yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN label TEXT")

  if (!aiCredCols.has("meta")) yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN meta TEXT")

  if (!aiCredCols.has("account_id")) {
    yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN account_id TEXT")
    yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN owner TEXT")
    yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN preferred INTEGER NOT NULL DEFAULT 0")
    yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN reconnect INTEGER NOT NULL DEFAULT 0")
    yield* sql.exec("UPDATE ai_credentials SET owner=person, account_id=lower(hex(randomblob(16)))")
    yield* sql.exec("CREATE UNIQUE INDEX ai_account_owner ON ai_credentials(owner, account_id)")
  }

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

  const aiPendingCols = new Set(
    (yield* (yield* sql.exec<{ name: string }>(
      "SELECT name FROM pragma_table_info('ai_pending')",
    )).toArray()).map((c) => c.name),
  )

  if (!aiPendingCols.has("provider"))
    yield* sql.exec("ALTER TABLE ai_pending ADD COLUMN provider TEXT NOT NULL DEFAULT 'chatgpt'")

  if (!aiPendingCols.has("scope"))
    yield* sql.exec("ALTER TABLE ai_pending ADD COLUMN scope TEXT NOT NULL DEFAULT 'personal'")
})

export const aiWorkspaceModule: WorkspaceObjectModule = {
  id: "ai",
  memberNames: AI_WORKSPACE_MEMBER_NAMES,
  open: Effect.fn("ai.openWorkspaceModule")(function* () {
    const aiConfig = yield* AI_CONFIG.pipe(Effect.orDie)
    const reach = yield* REACH.pipe(Effect.orDie)
    const secretsKey = yield* Config.Redacted("OPENBELT_SECRETS_KEY").pipe(Effect.orDie)

    return Effect.fn("ai.initWorkspaceModule")(function* (storage: Runtime.DurableObjectStorage) {
      yield* ensureAiTables(storage.sql)

      const aiSealer = yield* Runtime.sealing(Redacted.value(secretsKey))

      const initMembers = (rawPorts: WorkspacePorts) => {
        const ports: AiWorkspacePorts = rawPorts

        const findPerson = (who: string) =>
          ports.people.find(who).pipe(Effect.orElseSucceed(() => null))

        const admitViewer = (
          viewer: Viewer | null,
        ): Effect.Effect<WorkspaceAiAdmission, never, Runtime.HoldingTurn> =>
          ports.people.admit !== undefined
            ? ports.people.admit(viewer)
            : Effect.succeed({ kind: "signed_out" as const })

        const standable = ports.standable ?? (() => Effect.succeed(null))

        const authAi = openWorkspaceAiAuth({
          sql: storage.sql,
          kv: storage.kv,
          aiConfig,
          aiSealer,
          appAiMeta: (appId, envName) => aiApps.getByName(appId).aiMeta(envName),
          findPerson,
          admitViewer,
          standable,
          ownerSchedule: ports.ownerSchedule,
        })

        const authAiConnect = openWorkspaceAiConnect({
          sql: storage.sql,
          aiConfig,
          reach,
          aiSealer,
          admitViewer,
        })

        const aiRoutes = openWorkspaceAiRoutes(authAiConnect)

        const accounts = accountHandler(storage.sql, ports, aiConfig, authAiConnect)

        const management: WorkspaceManagementHandler = Effect.fnUntraced(function* (input) {
          if (input.route === "me/ai/accounts") return yield* accounts(input)
          const { workspace, caller, origin, route, method, text, trace, held, within } = input

          if (route === "me/ai" && method === "GET")
            return yield* aiRoutes.status("personal", origin, caller, trace)

          if (route === "workspace/ai" && method === "GET")
            return yield* aiRoutes.status("workspace", origin, caller, trace)

          if (route === "me/ai/openrouter/start" && method === "POST")
            return yield* aiRoutes.openRouterStart("personal", origin, caller, within, text, trace)

          if (route === "workspace/ai/openrouter/start" && method === "POST")
            return yield* aiRoutes.openRouterStart("workspace", origin, caller, within, text, trace)

          if (route === "me/ai/openrouter/finish" && method === "POST")
            return yield* aiRoutes.openRouterFinish(caller, within, text, trace)

          if (route === "me/ai/chatgpt/start" && method === "POST")
            return yield* aiRoutes.chatgptStart(caller, within, text, trace)

          if (route === "me/ai/chatgpt/finish" && method === "POST")
            return yield* aiRoutes.chatgptFinish(caller, within, text, trace)

          if (route === "me/ai/disconnect" && method === "POST") {
            const rows = yield* accountRows(storage.sql, caller.email)

            if (
              rows.length > 1 ||
              ports.automationModels?.(caller.id).rows.some((r) => r.provider === rows[0]?.provider)
            )
              return {
                status: 409,
                body: {
                  error: "Choose replacements in Connections → AI before disconnecting.",
                  trace,
                },
              }

            return yield* aiRoutes.disconnect("personal", workspace, caller, within, trace)
          }

          if (route === "workspace/ai/disconnect" && method === "POST")
            return yield* aiRoutes.disconnect("workspace", workspace, caller, within, trace)

          if (route === "me/ai/key" && method === "POST")
            return yield* aiRoutes.keyMcp("personal", origin, caller, within, text, trace)

          if (route === "workspace/ai/key" && method === "POST")
            return yield* aiRoutes.keyMcp("workspace", origin, caller, within, text, trace)

          const aiKeyParamRoute = /^(me|workspace)\/ai\/key\/([^/]+)$/.exec(route)

          if (aiKeyParamRoute !== null && method === "POST") {
            const scope: AiScope = aiKeyParamRoute[1] === "workspace" ? "workspace" : "personal"
            const rawProvider = decodeURIComponent(aiKeyParamRoute[2] ?? "")

            return yield* aiRoutes.keyManagement(
              workspace,
              { ...held, person: caller },
              scope,
              rawProvider,
              text,
              trace,
            )
          }

          return undefined
        })

        const apiAnswer: WorkspaceApiAnswerHandler = Effect.fnUntraced(function* ({
          workspace,
          check,
          route,
          method,
          text,
          trace,
          search,
        }) {
          const aiKeyParamRoute = /^(me|workspace)\/ai\/key\/([^/]+)$/.exec(route)

          if (aiKeyParamRoute !== null) {
            const scope: AiScope = aiKeyParamRoute[1] === "workspace" ? "workspace" : "personal"
            const rawProvider = decodeURIComponent(aiKeyParamRoute[2] ?? "")

            if (method !== "POST")
              return {
                status: 405,
                body: {
                  error: `POST /_${aiKeyParamRoute[1]}/ai/key/<provider> with the API key as the body`,
                  code: "method" as const,
                  trace,
                },
              }

            const query = new URLSearchParams(search)

            return yield* aiRoutes.keyUpload(
              workspace,
              check,
              scope,
              rawProvider,
              text.trim(),
              {
                baseUrl: query.get("baseUrl") ?? query.get("base_url") ?? undefined,
                model: query.get("model") ?? undefined,
              },
              trace,
            )
          }

          if ((route === "me/ai/key" || route === "workspace/ai/key") && method === "POST") {
            const scope: AiScope = route === "workspace/ai/key" ? "workspace" : "personal"

            return yield* aiRoutes.keyDirectJson(workspace, check, scope, text, trace)
          }

          return undefined
        })

        const onPersonRemoved = Effect.fnUntraced(function* (personId: PersonId) {
          const [row] = yield* (yield* storage.sql.exec<{ email: string }>(
            "SELECT email FROM people WHERE id = ?",
            personId,
          )).toArray()

          if (row === undefined) return

          yield* storage.sql.exec("DELETE FROM ai_credentials WHERE owner = ?", row.email)
          yield* storage.sql.exec("DELETE FROM ai_pending WHERE person = ?", row.email)
        })

        const members: AiWorkspaceMembers = {
          aiStatusFor: authAi.aiStatusFor,
          aiResolveStep: authAi.aiResolveStep,
          aiResolveFunction: authAi.aiResolveFunction,
          aiResolveOwnerSchedule: authAi.aiResolveOwnerSchedule,
          aiResolveAgent: authAi.aiResolveAgent,
          aiConnectInfo: authAiConnect.aiConnectInfo,
        }

        return {
          members,
          management,
          apiAnswer,
          onPersonRemoved,
          resolveAgent: authAi.aiResolveAgent,
        }
      }

      return { initMembers }
    })
  }),
}
