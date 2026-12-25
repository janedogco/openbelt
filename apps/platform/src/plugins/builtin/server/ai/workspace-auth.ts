import { type Person, privateApp, type Viewer } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { standingOf } from "../../../../auth/door.ts"
import {
  AiPickerProviderIdSchema,
  findAiProviderMeta,
  studioKeylessFallback,
  type AiRuntimeConfig,
  type AiScope,
} from "../../../../lib/ai-shared.ts"
import { refusalOf } from "../../../../people/index.ts"
import type {
  AiResolveAgentResult,
  ResolvedAiAuth,
  WorkspaceAiAdmission,
  WorkspaceOwnerSchedulePort,
} from "../../../contracts/ai.ts"
import type { StandableAppRow } from "../../../contracts/quota.ts"
import { accountRows, assignedAccount } from "./accounts.ts"
import { WORKSPACE_AI_OWNER, aiProviderManageUrl, parseStoredAiMeta } from "./providers.ts"
import {
  type AiFunctionTool,
  type AiStatusPayload,
  aiStatusOf,
  apiKeyFromConfig,
} from "./schemas.ts"
import { siwcRefreshToken } from "./siwc.ts"

type AiCredRow = {
  provider: string
  client_id: string
  email: string | null
  scopes: string
  access_token: string
  refresh_token: string
  expires_at: number
  base_url: string | null
  model: string | null
  label: string | null
  meta: string | null
  updated: string
}

type AppRow = {
  name: string
  id: string
  owner: string
  created: string
  description: string
}

export type AppAiMeta = {
  readonly enabled: boolean
  readonly webSearch: boolean
  readonly functions: ReadonlyArray<AiFunctionTool>
}

export type AiSealer = Effect.Success<ReturnType<typeof Runtime.sealing>>

export type WorkspaceAiAuthEnv = {
  readonly sql: Runtime.DurableObjectStorage["sql"]
  readonly kv: Runtime.DurableObjectStorage["kv"]
  readonly aiConfig: AiRuntimeConfig
  readonly aiSealer: AiSealer
  readonly appAiMeta: (
    appId: string,
    env: string | undefined,
  ) => Effect.Effect<AppAiMeta | null, never, Runtime.HoldingTurn>
  readonly findPerson: (who: string) => Effect.Effect<Person | null, never, Runtime.HoldingTurn>
  readonly admitViewer: (
    viewer: Viewer | null,
  ) => Effect.Effect<WorkspaceAiAdmission, never, Runtime.HoldingTurn>
  readonly standable: (
    name: string,
  ) => Effect.Effect<StandableAppRow | null, never, Runtime.HoldingTurn>
  readonly ownerSchedule: WorkspaceOwnerSchedulePort | undefined
}

const decodePickerProvider = Schema.decodeUnknownOption(AiPickerProviderIdSchema)

export type AiStatusForResult = {
  readonly status: number
  readonly body: AiStatusPayload
}

export type AiResolveStepResult =
  | {
      readonly ok: false
      readonly status: number
      readonly body: {
        readonly error: string
        readonly code: string
        readonly fix?: string
        readonly url?: string
      }
    }
  | {
      readonly ok: true
      readonly appId: string
      readonly auth: ResolvedAiAuth
      readonly webSearchAllowed: boolean
      readonly functions: ReadonlyArray<AiFunctionTool>
    }

export type AiResolveFunctionResult = {
  readonly auth: ResolvedAiAuth | null
  readonly connectUrl: string
}

export type AiResolveOwnerScheduleArgs = {
  readonly appName: string
  readonly scheduleFn: string
  readonly ownerPersonId: string
  readonly codeDigest: string
  readonly epoch: number
  readonly workspaceOrigin: string
}

export type AiResolveOwnerScheduleResult =
  | {
      readonly ok: false
      readonly code: "not_allowed" | "rate_limited"
      readonly message: string
    }
  | {
      readonly ok: false
      readonly code: "needs_token"
      readonly message: string
      readonly connectUrl: string
    }
  | {
      readonly ok: true
      readonly auth: ResolvedAiAuth
      readonly aiFunctions: ReadonlyArray<string>
      readonly connectUrl: string
    }

export const openWorkspaceAiAuth = (env: WorkspaceAiAuthEnv) => {
  const {
    sql,
    kv,
    aiConfig,
    aiSealer,
    appAiMeta,
    findPerson,
    admitViewer,
    standable,
    ownerSchedule,
  } = env

  const app = Effect.fnUntraced(function* (name: string) {
    const [row] = yield* (yield* sql.exec<AppRow>(
      "SELECT name, id, owner, created, description FROM apps WHERE name = ?",
      name,
    )).toArray()

    return row ?? null
  })

  const previewLive = (envName: string) =>
    kv.get<{ readonly by: string; readonly at: string }>(`preview-live:${envName}`) ?? null

  const hiddenFrom = Effect.fnUntraced(function* (
    name: string,
    person: { readonly id: string; readonly email: string; readonly role: string },
  ) {
    const found = yield* standable(name)

    return found !== null && standingOf(person, found.owned) === "none"
  })

  const pageWho = Effect.fnUntraced(function* (
    viewer: Viewer | null,
    test: string | null,
    checkedBy: string | null,
  ) {
    if (checkedBy !== null) {
      const by = yield* findPerson(checkedBy)

      if (by === null || by.status === "removed") {
        return {
          kind: "refused" as const,
          admission: { kind: "signed_out" as const } satisfies WorkspaceAiAdmission,
        }
      }

      return test === null
        ? { kind: "signed_out" as const, by }
        : { kind: "test_person" as const, email: test, by }
    }

    const admission = yield* admitViewer(viewer)

    if (admission.kind === "member") {
      const person = yield* findPerson(admission.person.id)

      if (person === null) {
        return {
          kind: "refused" as const,
          admission: { kind: "signed_out" as const } satisfies WorkspaceAiAdmission,
        }
      }

      return { kind: "person" as const, person }
    }

    if (admission.kind === "anonymous") {
      return { kind: "signed_out" as const, by: undefined }
    }

    return { kind: "refused" as const, admission }
  })

  const resolveStoredAiAuth = Effect.fnUntraced(function* (
    owner: string,
    scope: AiScope,
    selection?: { provider: string; account?: string | undefined; model?: string },
  ) {
    const rows = yield* accountRows(sql, owner)

    const chosen = selection
      ? rows.find(
          (r) =>
            r.provider === selection.provider &&
            r.account_id === (selection.account ?? assignedAccount(rows, selection.provider)),
        )
      : rows[0]

    if (!chosen || (chosen.reconnect && chosen.provider !== "chatgpt")) return null
    const ownerKey = chosen.person

    const [row] = yield* (yield* sql.exec<AiCredRow>(
      "SELECT provider, client_id, email, scopes, access_token, refresh_token, expires_at, base_url, model, label, meta, updated FROM ai_credentials WHERE person = ?",
      ownerKey,
    )).toArray()

    if (row === undefined) return null

    if (row.provider === "chatgpt") {
      if (aiConfig.chatgpt !== "on" || scope !== "personal") return null

      const access = yield* aiSealer.open(row.access_token, ownerKey)
      const refresh = yield* aiSealer.open(row.refresh_token, ownerKey)

      if (access !== undefined && row.expires_at > Date.now() + 60_000) {
        return {
          kind: "siwc" as const,
          model: selection?.model ?? row.model,
          accessToken: access,
          baseUrl: aiConfig.baseUrl,
          email: row.email,
        } satisfies ResolvedAiAuth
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
          const sealedAccess = yield* aiSealer.seal(refreshed.accessToken, ownerKey)
          const sealedRefresh = yield* aiSealer.seal(refreshed.refreshToken, ownerKey)

          yield* sql.exec(
            `UPDATE ai_credentials
             SET reconnect=0,email = ?, scopes = ?, access_token = ?, refresh_token = ?, expires_at = ?, updated = ?
             WHERE person = ? AND refresh_token = ?`,
            refreshed.email,
            refreshed.scopes.join(" "),
            sealedAccess,
            sealedRefresh,
            refreshed.expiresAt,
            new Date().toISOString(),
            ownerKey,
            row.refresh_token,
          )

          return {
            kind: "siwc" as const,
            model: selection?.model ?? row.model,
            accessToken: refreshed.accessToken,
            baseUrl: aiConfig.baseUrl,
            email: refreshed.email,
          } satisfies ResolvedAiAuth
        }
      }

      yield* sql.exec(
        "UPDATE ai_credentials SET reconnect=1 WHERE person=? AND refresh_token=?",
        ownerKey,
        row.refresh_token,
      )

      return null
    }

    const parsedProvider = decodePickerProvider(row.provider)

    if (Option.isNone(parsedProvider)) return null

    const provider = parsedProvider.value
    const providerMeta = findAiProviderMeta(provider)

    if (providerMeta === undefined) return null

    const opened =
      row.access_token === "" ? "" : ((yield* aiSealer.open(row.access_token, ownerKey)) ?? null)

    if (opened === null) return null

    const parsedMeta = parseStoredAiMeta(row.meta)

    const defaultBase =
      provider === "openrouter" ? aiConfig.openrouterApiUrl : providerMeta.defaultBaseUrl

    return {
      kind: "provider" as const,
      provider,
      scope,
      apiKey: opened,
      baseUrl: row.base_url !== null && row.base_url !== "" ? row.base_url : defaultBase,
      model: selection?.model ?? (row.model?.trim() || null),
      label: row.label,
      manageUrl: aiProviderManageUrl(provider),
      creditRemaining: parsedMeta?.limitRemaining ?? null,
      creditLimit: parsedMeta?.limit ?? null,
    } satisfies ResolvedAiAuth
  })

  const aiAuthForPerson = Effect.fnUntraced(function* (personEmail: string | null) {
    if (aiConfig.stub === "on") return { kind: "stub" as const } satisfies ResolvedAiAuth

    if (personEmail === null) return null

    const member = yield* findPerson(personEmail)

    if (member === null || member.status === "removed") return null

    const email = member.email
    const personal = yield* resolveStoredAiAuth(email, "personal")

    if (personal !== null) return personal

    if ((yield* accountRows(sql, email)).length) return null

    const shared = yield* resolveStoredAiAuth(WORKSPACE_AI_OWNER, "workspace")

    if (shared !== null) return shared

    const apiKey = apiKeyFromConfig(aiConfig)

    if (apiKey !== null) {
      return {
        kind: "api_key" as const,
        apiKey,
        baseUrl: aiConfig.baseUrl,
      } satisfies ResolvedAiAuth
    }

    return null
  })

  const aiStatusFor = Effect.fn("WorkspaceDO.aiStatusFor")(function* (
    appName: string,
    envName: string | undefined,
    viewer: Viewer | null,
    test: string | null,
    checkedBy: string | null,
    workspaceOrigin: string,
  ): Effect.fn.Return<AiStatusForResult, never, Runtime.HoldingTurn> {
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

    const hidden =
      who.kind === "person"
        ? yield* hiddenFrom(appName, who.person)
        : checkedBy === null && (yield* standable(appName))?.view === "private"

    if (hidden) {
      return {
        status: 403,
        body: aiStatusOf(aiConfig, null, false, undefined, {
          code: "not_allowed",
          message: privateApp(appName, "this workspace"),
          fix: "Ask its owner to share it",
        }),
      }
    }

    const record = yield* app(appName)
    const meta = record === null ? null : yield* appAiMeta(record.id, envName)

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
  })

  const aiResolveStep = Effect.fn("WorkspaceDO.aiResolveStep")(function* (
    appName: string,
    envName: string | undefined,
    viewer: Viewer | null,
    test: string | null,
    checkedBy: string | null,
    workspaceOrigin: string,
  ): Effect.fn.Return<AiResolveStepResult, never, Runtime.HoldingTurn> {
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

    const hidden =
      who.kind === "person"
        ? yield* hiddenFrom(appName, who.person)
        : checkedBy === null && (yield* standable(appName))?.view === "private"

    if (hidden) {
      return {
        ok: false as const,
        status: 403,
        body: {
          error: privateApp(appName, "this workspace"),
          code: "private",
          fix: "Ask its owner to share it",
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

    const meta = yield* appAiMeta(record.id, envName)

    if (meta === null) {
      return {
        ok: false as const,
        status: 404,
        body: {
          error:
            envName === undefined
              ? `"${appName}" has no live version yet`
              : `"${appName}" isn't deployed into preview environment "${envName}"`,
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

    if (envName !== undefined && previewLive(envName) === null && aiConfig.stub !== "on") {
      return {
        ok: false as const,
        status: 403,
        body: {
          error: `preview environment "${envName}" does not send real AI calls without preview_side_effects (or OPENBELT_AI_STUB=on)`,
          code: "not_allowed",
          fix: `Enable preview_side_effects({ env: "${envName}", send: true }) or test with OPENBELT_AI_STUB=on`,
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
          error: "Connect an AI provider (or configure OPENBELT_AI_API_KEY) to use AI in this app",
          code: "needs_token",
          fix: "Open the connect link to connect OpenRouter or add an API key",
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
  })

  const aiResolveFunction = Effect.fn("WorkspaceDO.aiResolveFunction")(function* (
    appName: string,
    personEmail: string | null,
    workspaceOrigin: string,
  ): Effect.fn.Return<AiResolveFunctionResult, never, Runtime.HoldingTurn> {
    const auth = yield* aiAuthForPerson(personEmail)
    const connectUrl = `${workspaceOrigin}/_ai/connect?app=${encodeURIComponent(appName)}`

    return { auth, connectUrl }
  })

  /**
   * Resolve AI credentials for an owner-authorized schedule run: verifies the pinned grant, enforces
   * the per-schedule daily call cap, and uses ONLY the owner's personal AI provider (never falling
   * back to workspace AI or OPENBELT_AI_API_KEY).
   */
  const aiResolveOwnerSchedule = Effect.fn("WorkspaceDO.aiResolveOwnerSchedule")(function* (
    args: AiResolveOwnerScheduleArgs,
  ): Effect.fn.Return<AiResolveOwnerScheduleResult, never, Runtime.HoldingTurn> {
    if (ownerSchedule === undefined) {
      return {
        ok: false as const,
        code: "not_allowed" as const,
        message: "owner schedule verification is unavailable",
      }
    }

    const record = yield* app(args.appName)

    if (record === null)
      return { ok: false as const, code: "not_allowed" as const, message: "app not found" }

    const verified = yield* ownerSchedule.verifyForCall({
      appId: record.id,
      scheduleFn: args.scheduleFn,
      ownerPersonId: args.ownerPersonId,
      codeDigest: args.codeDigest,
      epoch: args.epoch,
    })

    if (!verified.ok)
      return { ok: false as const, code: "not_allowed" as const, message: verified.reason }

    if (!verified.aiEnabled)
      return {
        ok: false as const,
        code: "not_allowed" as const,
        message: `owner schedule "${args.scheduleFn}" is not approved to call ctx.ai.run`,
      }

    const budgetProblem = ownerSchedule.consumeDailyAiBudget(record.id, args.scheduleFn)

    if (budgetProblem !== undefined)
      return { ok: false as const, code: "rate_limited" as const, message: budgetProblem }

    const auth: ResolvedAiAuth | null =
      aiConfig.stub === "on"
        ? ({ kind: "stub" as const } satisfies ResolvedAiAuth)
        : yield* resolveStoredAiAuth(verified.person.email, "personal")

    if (auth === null)
      return {
        ok: false as const,
        code: "needs_token" as const,
        message: `Connect your personal AI provider at ${args.workspaceOrigin}/_ai/connect (owner-authorized schedules never fall back to workspace or platform AI keys)`,
        connectUrl: `${args.workspaceOrigin}/_ai/connect?app=${encodeURIComponent(args.appName)}`,
      }

    return {
      ok: true as const,
      auth,
      aiFunctions: verified.aiFunctions,
      connectUrl: `${args.workspaceOrigin}/_ai/connect?app=${encodeURIComponent(args.appName)}`,
    }
  })

  const aiResolveAgent = Effect.fn("WorkspaceDO.aiResolveAgent")(function* (
    personEmail: string,
    workspaceOrigin: string,
    returnTo: string,
    selection?: { provider: string; account?: string | undefined; model?: string },
  ): Effect.fn.Return<AiResolveAgentResult, never, Runtime.HoldingTurn> {
    const member = selection ? yield* findPerson(personEmail) : null

    const auth = selection
      ? member && member.status === "active"
        ? yield* resolveStoredAiAuth(member.email, "personal", selection)
        : null
      : ((yield* aiAuthForPerson(personEmail)) ??
        (studioKeylessFallback(aiConfig)
          ? { kind: "api_key" as const, apiKey: "local", baseUrl: aiConfig.baseUrl }
          : null))

    const connectUrl = `${workspaceOrigin}/_ai/connect?return=${encodeURIComponent(returnTo)}`

    if (auth === null) {
      return {
        ok: false as const,
        code: "needs_token" as const,
        message: "Connect an AI provider to use OpenBelt Studio.",
        connectUrl,
      }
    }

    return {
      ok: true as const,
      auth,
      model: auth.kind === "siwc" ? (auth.model ?? aiConfig.studioModel) : aiConfig.studioModel,
      api: aiConfig.studioApi,
      connectUrl,
    }
  })

  return {
    aiStatusFor,
    aiResolveStep,
    aiResolveFunction,
    aiResolveOwnerSchedule,
    aiResolveAgent,
  }
}
