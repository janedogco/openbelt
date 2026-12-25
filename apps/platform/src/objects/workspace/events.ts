/**
 * WorkspaceDO's MCP event subscription registry and durable retry engine.
 *
 * Subscriptions live in WorkspaceDO's SQLite (`mcp_event_subscriptions`) with AES-256-GCM sealed
 * `whsec_` secrets. WorkspaceDO pushes the active summary per app to AppDO so AppDO does zero work
 * on writes when an app has 0 subscribers and evaluates collection read rules + fast-path delivery
 * post-turn without touching WorkspaceDO on 2xx. Only retries (5xx/429/timeout), 404/410
 * deactivations, revocations, and failure tracking run here, with durable retries on WorkspaceDO's
 * own `__jobs` (never AppDO's).
 */
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { standingOf } from "../../auth/door.ts"
import {
  type ActiveEventSub,
  BASE_RETRY_MS,
  buildWebhookHeaders,
  type CollectionChangedArgs,
  decodeCollectionChangedArgs,
  DELIVERY_TIMEOUT_MS,
  type EventDeliveryReport,
  MAX_CONSECUTIVE_FAILURES,
  MAX_RETRIES,
  MAX_SUBS_PER_APP,
  MAX_SUBS_PER_PERSON,
  pinnedWebhookPost,
} from "../../lib/mcp-events.ts"
import { Refused } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import type { WorkspaceBase } from "./context.ts"

type EventSubRow = {
  id: string
  person_id: string
  person_email: string
  standing: string
  app_id: string
  app_name: string
  collection: string
  event_name: string
  args_json: string
  url: string
  sealed_secret: string
  expires_at: number
  created_at: number
  consecutive_failures: number
  active: number
}

type EventRetryPayload = {
  readonly subId: string
  readonly webhookId: string
  readonly payload: string
  readonly attempt: number
}

const decodeArgsJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const rowToActive = (
  row: EventSubRow,
  groups: ReadonlyArray<string>,
): ActiveEventSub | undefined => {
  const raw = Option.getOrUndefined(decodeArgsJson(row.args_json))
  const args = Option.getOrUndefined(decodeCollectionChangedArgs(raw))

  if (args === undefined) return undefined

  return {
    id: row.id,
    personId: row.person_id,
    personEmail: row.person_email,
    groups,
    standing: row.standing === "manage" ? "manage" : "view",
    collection: row.collection,
    eventName: row.event_name,
    args,
    url: row.url,
    sealedSecret: row.sealed_secret,
    expiresAt: row.expires_at,
    consecutiveFailures: row.consecutive_failures,
  }
}

export const initWorkspaceEventsSchema = Effect.fnUntraced(function* (
  sql: Runtime.DurableObjectStorage["sql"],
) {
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS mcp_event_subscriptions (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL,
    person_email TEXT NOT NULL,
    standing TEXT NOT NULL,
    app_id TEXT NOT NULL,
    app_name TEXT NOT NULL,
    collection TEXT NOT NULL,
    event_name TEXT NOT NULL,
    args_json TEXT NOT NULL,
    url TEXT NOT NULL,
    sealed_secret TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1)`)

  yield* sql.exec(
    "CREATE INDEX IF NOT EXISTS mcp_event_subs_app ON mcp_event_subscriptions (app_id, active)",
  )

  yield* sql.exec(
    "CREATE INDEX IF NOT EXISTS mcp_event_subs_person ON mcp_event_subscriptions (person_id, active)",
  )

  yield* sql.exec(
    "CREATE INDEX IF NOT EXISTS mcp_event_subs_email ON mcp_event_subscriptions (person_email, active)",
  )
})

type SubscribeInput = {
  readonly id: string
  readonly personId: string
  readonly personEmail: string
  readonly standing: "manage" | "view"
  readonly appId: string
  readonly appName: string
  readonly collection: string
  readonly eventName: string
  readonly args: CollectionChangedArgs
  readonly url: string
  readonly secret: string
  readonly ttlMs: number
}

export const openWorkspaceEvents = Effect.fnUntraced(function* (base: WorkspaceBase) {
  const { sql, appDOs, aiSealer, config, standable, people } = base
  const { reach } = config

  const activeForApp = Effect.fnUntraced(function* (appId: string) {
    const now = Date.now()

    const rows = yield* (yield* sql.exec<EventSubRow>(
      "SELECT * FROM mcp_event_subscriptions WHERE app_id = ? AND active = 1 AND expires_at > ?",
      appId,
      now,
    )).toArray()

    const subs: Array<ActiveEventSub> = []

    for (const row of rows) {
      const person = yield* people.find(row.person_id).pipe(Effect.orElseSucceed(() => null))
      const sub = rowToActive(row, person?.groups ?? [])

      if (sub !== undefined) subs.push(sub)
    }

    return subs
  })

  const syncApp = Effect.fnUntraced(function* (appId: string) {
    const subs = yield* activeForApp(appId)

    yield* appDOs
      .getByName(appId)
      .setEventSubs(subs)
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`mcp events: failed to sync subs to app ${appId}`, cause),
        ),
      )
  })

  const deactivate = Effect.fnUntraced(function* (subId: string, appId: string) {
    yield* sql.exec("UPDATE mcp_event_subscriptions SET active = 0 WHERE id = ?", subId)
    yield* syncApp(appId)
  })

  const recordFailure = Effect.fnUntraced(function* (subId: string, appId: string) {
    yield* sql.exec(
      "UPDATE mcp_event_subscriptions SET consecutive_failures = consecutive_failures + 1 WHERE id = ?",
      subId,
    )

    const [row] = yield* (yield* sql.exec<{ consecutive_failures: number }>(
      "SELECT consecutive_failures FROM mcp_event_subscriptions WHERE id = ?",
      subId,
    )).toArray()

    if ((row?.consecutive_failures ?? 0) >= MAX_CONSECUTIVE_FAILURES)
      yield* deactivate(subId, appId)
  })

  const runRetry = Effect.fn("WorkspaceDO.eventRetry")(function* (job: EventRetryPayload) {
    const [row] = yield* (yield* sql.exec<EventSubRow>(
      "SELECT * FROM mcp_event_subscriptions WHERE id = ?",
      job.subId,
    )).toArray()

    if (row === undefined || row.active !== 1 || row.expires_at <= Date.now()) return

    // Live standing check before retrying: if the person was removed or the app went private, stop immediately.
    const foundApp = yield* standable(row.app_name)
    const foundPerson = yield* people.find(row.person_id).pipe(Effect.orElseSucceed(() => null))

    const activePerson =
      foundPerson === null || foundPerson.status === "removed" ? null : foundPerson

    if (foundApp === null || standingOf(activePerson, foundApp.owned) === "none") {
      yield* deactivate(row.id, row.app_id)

      return
    }

    const secret = yield* aiSealer.open(row.sealed_secret, row.id)

    if (secret === undefined) {
      yield* deactivate(row.id, row.app_id)

      return
    }

    const headers = buildWebhookHeaders({
      secret,
      subscriptionId: row.id,
      webhookId: job.webhookId,
      timestampSec: Math.floor(Date.now() / 1000),
      rawBody: job.payload,
    })

    if (headers === undefined) {
      yield* deactivate(row.id, row.app_id)

      return
    }

    const outcome = yield* Runtime.away(
      pinnedWebhookPost({
        url: row.url,
        reach,
        headers,
        body: job.payload,
        timeoutMs: DELIVERY_TIMEOUT_MS,
        readBody: false,
      }),
    )

    // Re-check row after away block in case it was unsubscribed or revoked in flight.
    const [after] = yield* (yield* sql.exec<{ active: number }>(
      "SELECT active FROM mcp_event_subscriptions WHERE id = ?",
      row.id,
    )).toArray()

    if (after?.active !== 1) return

    if (outcome.kind === "ok") {
      yield* sql.exec(
        "UPDATE mcp_event_subscriptions SET consecutive_failures = 0 WHERE id = ?",
        row.id,
      )

      if (row.consecutive_failures > 0) yield* syncApp(row.app_id)

      return
    }

    if (outcome.kind === "gone") {
      yield* Effect.logInfo(
        `mcp events: subscription ${row.id} auto-deactivated on HTTP ${outcome.status}`,
      )
      yield* deactivate(row.id, row.app_id)

      return
    }

    if (outcome.kind === "retry" && job.attempt < MAX_RETRIES) {
      const delayMs = BASE_RETRY_MS * 2 ** job.attempt

      yield* retryJob
        .schedule(`${job.webhookId}:${job.attempt + 1}`, {
          after: Duration.millis(delayMs),
          payload: {
            subId: job.subId,
            webhookId: job.webhookId,
            payload: job.payload,
            attempt: job.attempt + 1,
          },
        })
        .pipe(Effect.orDie)

      return
    }

    yield* recordFailure(row.id, row.app_id)
  })

  const retryJob: Runtime.Callback<EventRetryPayload> = yield* Runtime.makeCallback(
    "event_retry",
    runRetry,
    { retry: { delay: "30 seconds" } },
  )

  const subscribe = Effect.fn("WorkspaceDO.eventSubscribe")(function* (input: SubscribeInput) {
    const now = Date.now()

    const [existing] = yield* (yield* sql.exec<{ id: string; active: number; expires_at: number }>(
      "SELECT id, active, expires_at FROM mcp_event_subscriptions WHERE id = ?",
      input.id,
    )).toArray()

    const isRenewal = existing !== undefined && existing.active === 1 && existing.expires_at > now

    if (!isRenewal) {
      const [personCount] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM mcp_event_subscriptions WHERE person_id = ? AND active = 1 AND expires_at > ?",
        input.personId,
        now,
      )).toArray()

      if ((personCount?.n ?? 0) >= MAX_SUBS_PER_PERSON)
        return yield* new Refused({
          message: `you have ${MAX_SUBS_PER_PERSON} active event subscriptions, the most one person may hold: unsubscribe one before adding another`,
        })

      const [appCount] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM mcp_event_subscriptions WHERE app_id = ? AND active = 1 AND expires_at > ?",
        input.appId,
        now,
      )).toArray()

      if ((appCount?.n ?? 0) >= MAX_SUBS_PER_APP)
        return yield* new Refused({
          message: `"${input.appName}" already has ${MAX_SUBS_PER_APP} active event subscriptions, the most an app may hold`,
        })
    }

    const sealed = yield* aiSealer.seal(input.secret, input.id)
    const expiresAt = now + input.ttlMs
    const refreshBefore = new Date(now + Math.floor(input.ttlMs * 0.8)).toISOString()

    yield* sql.exec(
      `INSERT INTO mcp_event_subscriptions
        (id, person_id, person_email, standing, app_id, app_name, collection, event_name, args_json, url, sealed_secret, expires_at, created_at, consecutive_failures, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)
       ON CONFLICT (id) DO UPDATE SET
         person_email = excluded.person_email,
         standing = excluded.standing,
         app_id = excluded.app_id,
         app_name = excluded.app_name,
         collection = excluded.collection,
         args_json = excluded.args_json,
         url = excluded.url,
         sealed_secret = excluded.sealed_secret,
         expires_at = excluded.expires_at,
         consecutive_failures = 0,
         active = 1`,
      input.id,
      input.personId,
      input.personEmail,
      input.standing,
      input.appId,
      input.appName,
      input.collection,
      input.eventName,
      JSON.stringify(input.args),
      input.url,
      sealed,
      expiresAt,
      now,
    )

    yield* syncApp(input.appId)

    return {
      id: input.id,
      refreshBefore,
      expiresAt: new Date(expiresAt).toISOString(),
    }
  })

  const unsubscribe = Effect.fn("WorkspaceDO.eventUnsubscribe")(function* (
    subId: string,
    personId: string,
    isAdmin: boolean,
  ) {
    const [row] = yield* (yield* sql.exec<{
      id: string
      app_id: string
      person_id: string
      active: number
    }>(
      "SELECT id, app_id, person_id, active FROM mcp_event_subscriptions WHERE id = ?",
      subId,
    )).toArray()

    if (row === undefined) return { kind: "ok" as const, unsubscribed: false }

    if (row.person_id !== personId && !isAdmin)
      return {
        kind: "forbidden" as const,
        message: "Forbidden: cannot unsubscribe another person's subscription",
      }

    if (row.active === 1) yield* deactivate(row.id, row.app_id)

    return { kind: "ok" as const, unsubscribed: row.active === 1 }
  })

  const deliveryResult = Effect.fn("WorkspaceDO.eventDeliveryResult")(function* (
    report: EventDeliveryReport,
  ) {
    const [row] = yield* (yield* sql.exec<{
      id: string
      app_id: string
      active: number
      expires_at: number
      consecutive_failures: number
    }>(
      "SELECT id, app_id, active, expires_at, consecutive_failures FROM mcp_event_subscriptions WHERE id = ?",
      report.subId,
    )).toArray()

    if (row === undefined || row.active !== 1) return

    if (report.outcome === "ok") {
      if (row.consecutive_failures > 0) {
        yield* sql.exec(
          "UPDATE mcp_event_subscriptions SET consecutive_failures = 0 WHERE id = ?",
          row.id,
        )
        yield* syncApp(row.app_id)
      }

      return
    }

    if (report.outcome === "gone") {
      yield* Effect.logInfo(
        `mcp events: subscription ${row.id} auto-deactivated (${report.detail})`,
      )
      yield* deactivate(row.id, row.app_id)

      return
    }

    if (report.outcome === "retry" && row.expires_at > Date.now()) {
      yield* retryJob
        .schedule(`${report.webhookId}:1`, {
          after: Duration.millis(BASE_RETRY_MS),
          payload: {
            subId: report.subId,
            webhookId: report.webhookId,
            payload: report.payload,
            attempt: 1,
          },
        })
        .pipe(Effect.orDie)

      return
    }

    yield* recordFailure(row.id, row.app_id)
  })

  /** Immediately revoke non-owner/non-admin subscriptions when an app becomes private. */
  const revokePrivateApp = Effect.fnUntraced(function* (appName: string, appId: string) {
    const found = yield* standable(appName)

    if (found === null) return

    const rows = yield* (yield* sql.exec<{ id: string; person_id: string }>(
      "SELECT id, person_id FROM mcp_event_subscriptions WHERE app_id = ? AND active = 1",
      appId,
    )).toArray()

    if (rows.length === 0) return

    let changed = false

    for (const row of rows) {
      const person = yield* people.find(row.person_id).pipe(Effect.orElseSucceed(() => null))
      const activePerson = person === null || person.status === "removed" ? null : person

      if (standingOf(activePerson, found.owned) === "none") {
        yield* sql.exec("UPDATE mcp_event_subscriptions SET active = 0 WHERE id = ?", row.id)
        changed = true
      }
    }

    if (changed) yield* syncApp(appId)
  })

  /** The apps a person has subscriptions in, sent their subscriptions again after `change` (in the same turn). */
  const resend = Effect.fnUntraced(function* (
    where: "person_id" | "person_email",
    who: string,
    change: Effect.Effect<void, never, Runtime.HoldingTurn>,
  ) {
    const rows = yield* (yield* sql.exec<{ app_id: string }>(
      `SELECT DISTINCT app_id FROM mcp_event_subscriptions WHERE ${where} = ? AND active = 1`,
      who,
    )).toArray()

    if (rows.length === 0) return

    yield* change

    // Read remaining active subs while holding WorkspaceDO's turn, then push to apps in one away block.
    const updates: Array<{ readonly appId: string; readonly subs: ReadonlyArray<ActiveEventSub> }> =
      []

    for (const { app_id } of rows) {
      updates.push({ appId: app_id, subs: yield* activeForApp(app_id) })
    }

    yield* Runtime.away(
      Effect.forEach(
        updates,
        ({ appId, subs }) =>
          appDOs
            .getByName(appId)
            .setEventSubs(subs)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(`mcp events: failed to sync subs to app ${appId}`, cause),
              ),
            ),
        { concurrency: 8, discard: true },
      ),
    )
  })

  /** Immediately revoke all subscriptions belonging to a removed person. */
  const revokePerson = (personId: string) =>
    resend(
      "person_id",
      personId,
      Effect.asVoid(
        sql.exec(
          "UPDATE mcp_event_subscriptions SET active = 0 WHERE person_id = ? AND active = 1",
          personId,
        ),
      ),
    )

  /** A person whose groups changed: their subscriptions go to the apps again, with the groups they have now. */
  const regroupPerson = (email: string) => resend("person_email", email, Effect.void)

  return {
    subscribe,
    unsubscribe,
    deliveryResult,
    revokePrivateApp,
    revokePerson,
    regroupPerson,
  }
})
