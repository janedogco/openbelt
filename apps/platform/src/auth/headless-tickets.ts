import type { DurableObjectStorage, HoldingTurn, SqlValue } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { type AgentApps, decodeAgentApps, PersonId, storedApps } from "@openbelt/model"
import * as Schema from "effect/Schema"

export type HeadlessTicketKind = "studio_ws" | "app_session"

const MAX_ACTIVE_PER_PERSON = 50

const decodePersonId = Schema.decodeUnknownSync(PersonId)

const hex = (bytes: number) => crypto.getRandomValues(new Uint8Array(bytes)).toHex()

const hashOf = (ticket: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(ticket))).pipe(
    Effect.map((digest) => new Uint8Array(digest).toHex()),
  )

/**
 * Short-lived single-use tickets stored in WorkspaceDO SQLite (so OPENBELT_PROCESSES > 1 workers share them):
 * - `studio_ws`: 30s browser/renderer WebSocket auth ticket bound to (person, app, host, credential, apps).
 * - `app_session`: 60s 1-hop app-host session ticket bound to (person, email, app, host, grant, embed).
 */
export const openHeadlessTickets = Effect.fn("HeadlessTickets.open")(function* (
  storage: DurableObjectStorage,
) {
  const { sql } = storage

  const rows = <T extends Record<string, SqlValue>>(query: string, ...bindings: Array<SqlValue>) =>
    Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS headless_tickets (
    hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('studio_ws', 'app_session')),
    person TEXT NOT NULL,
    email TEXT NOT NULL,
    app TEXT NOT NULL,
    host TEXT NOT NULL,
    grant_id TEXT NOT NULL DEFAULT '',
    apps_json TEXT NOT NULL DEFAULT '"every"',
    embed INTEGER NOT NULL DEFAULT 0,
    expires INTEGER NOT NULL
  )`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS headless_studio_ws (
    grant_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    PRIMARY KEY (grant_id, actor_id)
  )`)

  return {
    make: Effect.fnUntraced(function* (input: {
      readonly kind: HeadlessTicketKind
      readonly person: PersonId
      readonly email: string
      readonly app: string
      readonly host: string
      readonly grantId: string
      readonly apps: AgentApps
      readonly embed: boolean
      readonly ttlMs: number
    }): Effect.fn.Return<
      { readonly ticket: string; readonly expires: number },
      never,
      HoldingTurn
    > {
      const now = Date.now()
      const expires = now + input.ttlMs
      const ticket = `ht_${hex(24)}`

      yield* sql.exec("DELETE FROM headless_tickets WHERE expires <= ?", now)
      yield* sql.exec(
        `DELETE FROM headless_tickets WHERE hash IN (
          SELECT hash FROM headless_tickets WHERE person = ? ORDER BY expires DESC LIMIT -1 OFFSET ?
        )`,
        input.person,
        MAX_ACTIVE_PER_PERSON - 1,
      )
      yield* sql.exec(
        `INSERT INTO headless_tickets (hash, kind, person, email, app, host, grant_id, apps_json, embed, expires)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        yield* hashOf(ticket),
        input.kind,
        input.person,
        input.email,
        input.app,
        input.host,
        input.grantId,
        storedApps(input.apps),
        input.embed ? 1 : 0,
        expires,
      )

      return { ticket, expires }
    }),

    redeem: Effect.fnUntraced(function* (
      ticket: string,
      expected: {
        readonly kind: HeadlessTicketKind
        readonly app: string
        readonly host: string
      },
    ): Effect.fn.Return<
      | {
          readonly kind: "ok"
          readonly person: PersonId
          readonly email: string
          readonly grantId: string
          readonly apps: AgentApps
          readonly embed: boolean
        }
      | { readonly kind: "gone" },
      never,
      HoldingTurn
    > {
      if (ticket === "") return { kind: "gone" as const }

      const now = Date.now()

      const [row] = yield* rows<{
        person: string
        email: string
        grant_id: string
        apps_json: string
        embed: number
      }>(
        `DELETE FROM headless_tickets
         WHERE hash = ? AND kind = ? AND app = ? AND host = ? AND expires > ?
         RETURNING person, email, grant_id, apps_json, embed`,
        yield* hashOf(ticket),
        expected.kind,
        expected.app,
        expected.host,
        now,
      )

      if (row === undefined) return { kind: "gone" as const }

      return {
        kind: "ok" as const,
        person: decodePersonId(row.person),
        email: row.email,
        grantId: row.grant_id,
        apps: decodeAgentApps(row.apps_json),
        embed: row.embed === 1,
      }
    }),

    trackStudioWs: Effect.fnUntraced(function* (grantId: string, actorId: string) {
      if (grantId === "" || actorId === "") return

      yield* sql.exec(
        "INSERT OR IGNORE INTO headless_studio_ws (grant_id, actor_id) VALUES (?, ?)",
        grantId,
        actorId,
      )
    }),

    revokeGrant: Effect.fnUntraced(function* (grantId: string) {
      yield* sql.exec("DELETE FROM headless_tickets WHERE grant_id = ?", grantId)

      const tracked = yield* rows<{ actor_id: string }>(
        "DELETE FROM headless_studio_ws WHERE grant_id = ? RETURNING actor_id",
        grantId,
      )

      return tracked.map((r) => r.actor_id)
    }),

    revokePersonStudioWs: Effect.fnUntraced(function* (workspaceId: string, personId: string) {
      const prefix = `${workspaceId}/${personId}/`

      const tracked = yield* rows<{ actor_id: string }>(
        "DELETE FROM headless_studio_ws WHERE substr(actor_id, 1, ?) = ? RETURNING actor_id",
        prefix.length,
        prefix,
      )

      return [...new Set(tracked.map((r) => r.actor_id))]
    }),
  }
})
