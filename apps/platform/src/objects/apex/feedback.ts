// Feedback reports submitted across all workspaces (feedback_submit, CLI, and UI), kept in ApexDO's
// `feedback` and `feedback_images` tables.
import * as Effect from "effect/Effect"
import type * as Runtime from "@openbelt/runtime"
import { positive } from "@openbelt/runtime/settings"

/** How many feedback reports one workspace may send in 24 hours: enough for a fleet of agents reporting what they hit. */
const FEEDBACK_PER_DAY = positive("OPENBELT_FEEDBACK_PER_DAY", 100)

type FeedbackReport = {
  readonly workspace: string
  readonly person: string
  readonly category: string
  readonly summary: string
  readonly goal: string
  readonly details: string
  readonly tool: string
  /** The reporter's latest tool_calls rows, as JSON. */
  readonly calls: string
  /** Optional downscaled image sent from the UI composer (type + base64 bytes). */
  readonly image?: { readonly type: string; readonly base64: string } | undefined
}

export const openApexFeedback = (storage: Runtime.DurableObjectStorage) => {
  const { sql } = storage

  const rows = <T extends Record<string, Runtime.SqlValue>>(
    query: string,
    ...bindings: Array<Runtime.SqlValue>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  return {
    /** Keeps one report, or refuses it when its workspace sent FEEDBACK_PER_DAY in the last 24 hours. */
    feedbackSubmit: Effect.fn("ApexDO.feedbackSubmit")(function* (report: FeedbackReport) {
      return yield* storage.transaction(
        Effect.gen(function* () {
          const [row] = yield* rows<{ n: number }>(
            "SELECT COUNT(*) AS n FROM feedback WHERE workspace = ? AND at > ?",
            report.workspace,
            new Date(Date.now() - 86_400_000).toISOString(),
          )

          const count = row?.n ?? 0

          if (count >= FEEDBACK_PER_DAY) return { kind: "limited" as const, count }

          const [added] = yield* rows<{ id: number }>(
            `INSERT INTO feedback (at, workspace, person, category, summary, goal, details, tool, calls)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
            new Date().toISOString(),
            report.workspace,
            report.person,
            report.category,
            report.summary,
            report.goal,
            report.details,
            report.tool,
            report.calls,
          )

          const id = added?.id ?? 0

          if (report.image !== undefined && id > 0) {
            yield* sql.exec(
              "INSERT INTO feedback_images (feedback_id, type, body) VALUES (?, ?, ?)",
              id,
              report.image.type,
              new Uint8Array(Buffer.from(report.image.base64, "base64")),
            )
          }

          return { kind: "stored" as const, id }
        }),
      )
    }),

    /** Latest feedback reports across all workspaces, for the operator (GET /_ops/feedback). */
    feedbackList: Effect.fn("ApexDO.feedbackList")(function* (limit = 50) {
      const capped = Math.max(1, Math.min(200, Math.floor(limit)))

      const found = yield* rows<{
        id: number
        at: string
        workspace: string
        person: string
        category: string
        summary: string
        goal: string
        details: string
        tool: string
        status: string
        has_image: number
      }>(
        `SELECT f.id, f.at, f.workspace, f.person, f.category, f.summary, f.goal, f.details, f.tool, f.status,
                CASE WHEN i.feedback_id IS NULL THEN 0 ELSE 1 END AS has_image
         FROM feedback f
         LEFT JOIN feedback_images i ON i.feedback_id = f.id
         ORDER BY f.id DESC LIMIT ?`,
        capped,
      )

      return found.map((r) => ({
        id: r.id,
        at: r.at,
        workspace: r.workspace,
        person: r.person,
        category: r.category,
        summary: r.summary,
        goal: r.goal,
        details: r.details,
        tool: r.tool,
        status: r.status,
        hasImage: r.has_image === 1,
      }))
    }),

    /** One report's attached image, or null when it has none (GET /_ops/feedback/:id/image). */
    feedbackImage: Effect.fn("ApexDO.feedbackImage")(function* (id: number) {
      const [row] = yield* rows<{ type: string; body: ArrayBuffer }>(
        "SELECT type, body FROM feedback_images WHERE feedback_id = ?",
        id,
      )

      if (row === undefined) return null

      return {
        type: row.type,
        base64: Buffer.from(new Uint8Array(row.body)).toString("base64"),
      }
    }),
  }
}
