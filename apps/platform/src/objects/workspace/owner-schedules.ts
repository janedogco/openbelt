/**
 * WorkspaceDO's version-pinned, browser-consented grants for owner-authorized personal schedules.
 *
 * Every grant pins (app_id, schedule_fn, owner_person_id, code_digest, epoch, tools, ai_enabled,
 * ai_functions). While any grant row exists for an app, door.ts treats the app as sealed: only its
 * owner stands as "manage" (admins retain delete and revoke only). Grants are created exclusively
 * from a verified browser session token (never McpDO) and re-verified on every scheduled tick,
 * connection call, and AI call.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as Runtime from "@openbelt/runtime"
import { PersonId, Refused, type Person, type Viewer } from "@openbelt/model"
import { owns } from "../../auth/door.ts"
import type { WorkspaceBase } from "./context.ts"

const SHA256_HEX = /^[0-9a-f]{64}$/

/** Default maximum age of the browser login session used to approve an owner-authorized schedule (15 minutes). */
export const OWNER_SCHEDULE_FRESH_SESSION_MS = 15 * 60 * 1000

/** Per-schedule daily cap on ctx.ai.run calls executed under owner_schedule authority. */
const OWNER_SCHEDULE_DAILY_AI_CAP = 50

type GrantRow = {
  app_id: string
  schedule_fn: string
  owner_person_id: string
  code_digest: string
  epoch: number
  tools_json: string
  ai_enabled: number
  ai_functions_json: string
  granted_at: number
}

type AppOwnerRow = {
  id: string
  name: string
  owner: string
  owner_person: string | null
  view: string
}

export type OwnerScheduleGrantSummary = {
  readonly fn: string
  readonly ownerPersonId: string
  readonly codeDigest: string
  readonly epoch: number
  readonly tools: ReadonlyArray<string>
  readonly aiEnabled: boolean
  readonly aiFunctions: ReadonlyArray<string>
  readonly grantedAt: number
}

type OwnerScheduleSpecFacts = {
  readonly codeDigest: string
  readonly epoch: number
  readonly tools: ReadonlyArray<string>
  readonly aiEnabled: boolean
  readonly aiFunctions: ReadonlyArray<string>
  readonly hasWritable: boolean
  readonly hasWebhooks: boolean
  readonly hasPublic: boolean
}

const decodeStringArray = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)

const sameSorted = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => {
  if (a.length !== b.length) return false

  const sa = [...a].toSorted()
  const sb = [...b].toSorted()

  return sa.every((v, i) => v === sb[i])
}

const rowToSummary = (row: GrantRow): OwnerScheduleGrantSummary | null => {
  const tools = Option.getOrUndefined(decodeStringArray(row.tools_json))
  const aiFunctions = Option.getOrUndefined(decodeStringArray(row.ai_functions_json))

  if (tools === undefined || aiFunctions === undefined) return null

  return {
    fn: row.schedule_fn,
    ownerPersonId: row.owner_person_id,
    codeDigest: row.code_digest,
    epoch: row.epoch,
    tools,
    aiEnabled: row.ai_enabled === 1,
    aiFunctions,
    grantedAt: row.granted_at,
  }
}

const configEligibilityProblem = (
  row: AppOwnerRow,
  facts: OwnerScheduleSpecFacts,
): string | undefined => {
  if (row.owner_person === null)
    return "legacy apps without an owner person id cannot enable owner-authorized schedules"

  if (row.view !== "private")
    return "owner-authorized schedules require the app's visibility to be private"

  if (facts.hasPublic)
    return 'owner-authorized schedules cannot run on an app with an openbelt.json "public" block'

  if (facts.hasWritable)
    return 'owner-authorized schedules cannot run on an app with "writable" cross-app collections'

  if (facts.hasWebhooks) return 'owner-authorized schedules cannot run on an app with "webhooks"'

  if (!SHA256_HEX.test(facts.codeDigest) || !Number.isInteger(facts.epoch) || facts.epoch < 1)
    return "invalid code digest or epoch"

  if (facts.tools.some((t) => t.includes("*")))
    return 'wildcards ("*") are not allowed on owner-authorized schedules'

  if (facts.tools.length === 0 && !facts.aiEnabled)
    return "owner-authorized schedule must declare at least one tool or ai.enabled"

  return undefined
}

export const initOwnerScheduleGrantsSchema = Effect.fnUntraced(function* (
  sql: Runtime.DurableObjectStorage["sql"],
) {
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS owner_schedule_grants (
    app_id TEXT NOT NULL,
    schedule_fn TEXT NOT NULL,
    owner_person_id TEXT NOT NULL,
    code_digest TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    tools_json TEXT NOT NULL,
    ai_enabled INTEGER NOT NULL DEFAULT 0,
    ai_functions_json TEXT NOT NULL DEFAULT '[]',
    granted_at INTEGER NOT NULL,
    PRIMARY KEY (app_id, schedule_fn))`)

  yield* sql.exec(
    "CREATE INDEX IF NOT EXISTS owner_schedule_grants_owner ON owner_schedule_grants (owner_person_id)",
  )
})

export const openWorkspaceOwnerSchedules = (
  base: WorkspaceBase,
  deps: {
    readonly loginViewer: (
      session: string,
    ) => Effect.Effect<Viewer | null, never, Runtime.HoldingTurn>
    readonly sessionInfo: (
      session: string,
    ) => Effect.Effect<
      { readonly email: string; readonly created: number; readonly expires: number } | null,
      never,
      Runtime.HoldingTurn
    >
    readonly onAppSealed: (
      appName: string,
      appId: string,
      ownerEmail: string,
    ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  },
) => {
  const { sql, kv, people, standable } = base

  const appById = Effect.fnUntraced(function* (appId: string) {
    const [row] = yield* (yield* sql.exec<AppOwnerRow>(
      "SELECT id, name, owner, owner_person, view FROM apps WHERE id = ?",
      appId,
    )).toArray()

    return row ?? null
  })

  const appByName = Effect.fnUntraced(function* (appName: string) {
    const [row] = yield* (yield* sql.exec<AppOwnerRow>(
      "SELECT id, name, owner, owner_person, view FROM apps WHERE name = ?",
      appName,
    )).toArray()

    return row ?? null
  })

  const grantRow = Effect.fnUntraced(function* (appId: string, scheduleFn: string) {
    const [row] = yield* (yield* sql.exec<GrantRow>(
      "SELECT * FROM owner_schedule_grants WHERE app_id = ? AND schedule_fn = ?",
      appId,
      scheduleFn,
    )).toArray()

    return row ?? null
  })

  const activeOwnerById = Effect.fnUntraced(function* (personId: string) {
    if (!Schema.is(PersonId)(personId)) return null

    const person = yield* people.find(personId).pipe(Effect.orElseSucceed(() => null))

    return person === null || person.status === "removed" ? null : person
  })

  /**
   * Called by AppDO before running an `"as": "owner"` cron tick or resuming an `owner_schedule`
   * `ctx.later` job. Fails closed on any mismatch.
   */
  const checkGrant = Effect.fn("WorkspaceDO.checkOwnerScheduleGrant")(function* (args: {
    readonly appId: string
    readonly scheduleFn: string
    readonly facts: OwnerScheduleSpecFacts
  }) {
    const row = yield* appById(args.appId)

    if (row === null) return { ok: false as const, reason: "app not found" }

    const ineligible = configEligibilityProblem(row, args.facts)

    if (ineligible !== undefined) return { ok: false as const, reason: ineligible }

    const grant = yield* grantRow(args.appId, args.scheduleFn)

    if (grant === null)
      return {
        ok: false as const,
        reason: `owner schedule "${args.scheduleFn}" is not approved yet`,
      }

    const summary = rowToSummary(grant)

    if (summary === null)
      return { ok: false as const, reason: "stored owner-schedule grant is unreadable" }

    if (summary.ownerPersonId !== row.owner_person)
      return { ok: false as const, reason: "app owner changed since grant was approved" }

    if (summary.codeDigest !== args.facts.codeDigest || summary.epoch !== args.facts.epoch)
      return {
        ok: false as const,
        reason: "app functions, config, or secrets changed since grant was approved",
      }

    if (
      !sameSorted(summary.tools, args.facts.tools) ||
      summary.aiEnabled !== args.facts.aiEnabled ||
      !sameSorted(summary.aiFunctions, args.facts.aiFunctions)
    )
      return {
        ok: false as const,
        reason: "schedule tools or AI config changed since grant was approved",
      }

    const person = yield* activeOwnerById(summary.ownerPersonId)

    if (person === null)
      return { ok: false as const, reason: "app owner is no longer an active workspace member" }

    return {
      ok: true as const,
      ownerPersonId: person.id,
      ownerEmail: person.email,
      tools: summary.tools,
      aiEnabled: summary.aiEnabled,
      aiFunctions: summary.aiFunctions,
    }
  })

  /**
   * Called on every connection call and ctx.ai.run made under `owner_schedule` authority inside
   * WorkspaceDO so rollback, deploy, secret changes, visibility changes, or revocations fail closed
   * even mid-run or on pending ctx.later jobs.
   */
  const verifyForCall = (args: {
    readonly appId: string
    readonly scheduleFn: string
    readonly ownerPersonId: string
    readonly codeDigest: string
    readonly epoch: number
  }): Effect.Effect<
    | {
        readonly ok: true
        readonly person: Person
        readonly tools: ReadonlyArray<string>
        readonly aiEnabled: boolean
        readonly aiFunctions: ReadonlyArray<string>
      }
    | { readonly ok: false; readonly reason: string },
    never,
    Runtime.HoldingTurn
  > =>
    Effect.gen(function* () {
      const row = yield* appById(args.appId)

      if (row === null) return { ok: false, reason: "app not found" }

      if (row.owner_person === null || row.owner_person !== args.ownerPersonId)
        return { ok: false, reason: "app owner does not match the schedule grant" }

      if (row.view !== "private")
        return { ok: false, reason: "app is no longer private; owner schedule grant is inactive" }

      const grant = yield* grantRow(args.appId, args.scheduleFn)

      if (grant === null) return { ok: false, reason: "owner schedule grant has been revoked" }

      const summary = rowToSummary(grant)

      if (summary === null) return { ok: false, reason: "stored grant is invalid" }

      if (
        summary.ownerPersonId !== args.ownerPersonId ||
        summary.codeDigest !== args.codeDigest ||
        summary.epoch !== args.epoch
      )
        return {
          ok: false,
          reason: "app code or secrets changed since the owner schedule was approved",
        }

      const person = yield* activeOwnerById(args.ownerPersonId)

      if (person === null)
        return { ok: false, reason: "owner is no longer active in this workspace" }

      return {
        ok: true,
        person,
        tools: summary.tools,
        aiEnabled: summary.aiEnabled,
        aiFunctions: summary.aiFunctions,
      }
    })

  /**
   * Browser-only grant approval. Requires a live login session token verified directly by
   * WorkspaceDO (uncallable from McpDO) and fresh sign-in within `OWNER_SCHEDULE_FRESH_SESSION_MS`.
   */
  const grantFromBrowser = Effect.fn("WorkspaceDO.grantOwnerScheduleFromBrowser")(function* (args: {
    readonly appName: string
    readonly scheduleFn: string
    readonly sessionToken: string
    readonly facts: OwnerScheduleSpecFacts
    readonly maxSessionAgeMs?: number | undefined
  }) {
    if (args.sessionToken === "")
      return {
        ok: false as const,
        code: "cookie_required" as const,
        reason: "Approving an owner-authorized schedule requires a browser cookie session.",
      }

    const info = yield* deps.sessionInfo(args.sessionToken)
    const viewer = yield* deps.loginViewer(args.sessionToken)

    if (info === null || viewer === null)
      return {
        ok: false as const,
        code: "reauth" as const,
        reason: "Your sign-in session is no longer active. Sign in again to approve this schedule.",
      }

    const maxAge = args.maxSessionAgeMs ?? OWNER_SCHEDULE_FRESH_SESSION_MS

    if (Date.now() - info.created > maxAge)
      return {
        ok: false as const,
        code: "reauth" as const,
        reason: "Sign in again to approve an owner-authorized schedule (recent sign-in required).",
      }

    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return {
        ok: false as const,
        code: "denied" as const,
        reason: "You are not an active member of this workspace.",
      }

    const row = yield* appByName(args.appName)

    if (row === null)
      return { ok: false as const, code: "missing" as const, reason: `No app "${args.appName}".` }

    const ineligible = configEligibilityProblem(row, args.facts)

    if (ineligible !== undefined)
      return { ok: false as const, code: "ineligible" as const, reason: ineligible }

    if (row.owner_person !== admission.person.id)
      return {
        ok: false as const,
        code: "denied" as const,
        reason: `Only the app's owner (${row.owner}) may approve its personal schedule.`,
      }

    const sortedTools = [...args.facts.tools].toSorted()
    const sortedAiFns = [...args.facts.aiFunctions].toSorted()
    const now = Date.now()

    yield* sql.exec(
      `INSERT INTO owner_schedule_grants
        (app_id, schedule_fn, owner_person_id, code_digest, epoch, tools_json, ai_enabled, ai_functions_json, granted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (app_id, schedule_fn) DO UPDATE SET
        owner_person_id = excluded.owner_person_id,
        code_digest = excluded.code_digest,
        epoch = excluded.epoch,
        tools_json = excluded.tools_json,
        ai_enabled = excluded.ai_enabled,
        ai_functions_json = excluded.ai_functions_json,
        granted_at = excluded.granted_at`,
      row.id,
      args.scheduleFn,
      admission.person.id,
      args.facts.codeDigest,
      args.facts.epoch,
      JSON.stringify(sortedTools),
      args.facts.aiEnabled ? 1 : 0,
      JSON.stringify(sortedAiFns),
      now,
    )

    yield* deps.onAppSealed(row.name, row.id, admission.person.email)

    yield* Effect.logInfo(
      `${admission.person.email} approved owner schedule ${row.name}.${args.scheduleFn} (epoch ${args.facts.epoch}, digest ${args.facts.codeDigest.slice(0, 12)})`,
    )

    return {
      ok: true as const,
      appId: row.id,
      app: row.name,
      fn: args.scheduleFn,
      codeDigest: args.facts.codeDigest,
      epoch: args.facts.epoch,
    }
  })

  /** Revoke an owner-schedule grant. Allowed for the app's owner OR a workspace admin (and agents). */
  const revokeGrant = Effect.fn("WorkspaceDO.revokeOwnerSchedule")(function* (
    appName: string,
    scheduleFn: string,
    caller: { readonly id: string; readonly email: string; readonly role: string },
  ) {
    const found = yield* standable(appName)

    if (found === null) return yield* new Refused({ message: `there's no app "${appName}"` })

    if (!owns(caller, found.owned) && caller.role !== "admin")
      return yield* new Refused({
        message: `only ${found.record.owner} (who owns ${appName}) or a workspace admin may revoke its owner schedule`,
      })

    const res = yield* sql.exec(
      "DELETE FROM owner_schedule_grants WHERE app_id = ? AND schedule_fn = ?",
      found.record.id,
      scheduleFn,
    )

    return { revoked: (yield* res.rowsWritten) > 0, app: appName, fn: scheduleFn }
  })

  const listGrantsForApp = Effect.fnUntraced(function* (appId: string) {
    const rows = yield* (yield* sql.exec<GrantRow>(
      "SELECT * FROM owner_schedule_grants WHERE app_id = ? ORDER BY schedule_fn",
      appId,
    )).toArray()

    return rows.flatMap((r) => {
      const s = rowToSummary(r)

      return s === null ? [] : [s]
    })
  })

  /** Enforce daily AI call cap per (appId, scheduleFn). Returns remaining budget Problem if exceeded. */
  const consumeDailyAiBudget = (appId: string, scheduleFn: string): string | undefined => {
    const day = new Date().toISOString().slice(0, 10)
    const key = `owner-sched-ai:${appId}:${scheduleFn}`
    const current = kv.get<{ readonly day: string; readonly count: number }>(key)
    const count = current?.day === day ? current.count : 0

    if (count >= OWNER_SCHEDULE_DAILY_AI_CAP)
      return `owner schedule "${scheduleFn}" reached its daily AI limit of ${OWNER_SCHEDULE_DAILY_AI_CAP} calls for ${day}`

    kv.put(key, { day, count: count + 1 })

    return undefined
  }

  return {
    checkGrant,
    verifyForCall,
    grantFromBrowser,
    revokeGrant,
    listGrantsForApp,
    consumeDailyAiBudget,
  }
}
