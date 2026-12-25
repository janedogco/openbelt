import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { FUNCTION_LIMITS, type Op } from "./functions.ts"
import { type FunctionSummary, type Json, Refused, type RunAuthority } from "@openbelt/model"
import { settingsOf } from "./versions.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import {
  type Later,
  type LaterBackoff,
  LATER_MAX_RETRIES,
  laterAt,
  laterEnv,
  lists,
  MAX_LATERS,
} from "./shared.ts"

export const openFunctionsLaters = (
  base: AppBase,
  deps: {
    readonly access: () => AppDataAccess
    readonly functionsOf: (
      version: string | undefined,
    ) => Effect.Effect<Array<FunctionSummary>, never, Runtime.HoldingTurn>
    readonly job: () => Runtime.Callback<Json>
  },
) => {
  const { sql } = base

  const latersIn = Effect.fnUntraced(function* (env: string | undefined) {
    const [count] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM laters WHERE env = ?",
      laterEnv(env),
    )).toArray()

    return count?.n ?? 0
  })

  const bookLater = Effect.fnUntraced(function* (
    env: string | undefined,
    version: string,
    op: Extract<Op, { op: "later" }>,
    laters: Array<Later>,
    cancels: Map<string, string>,
    currentLaterBooking: string | undefined,
  ) {
    const { versions } = deps.access()

    if (!lists(settingsOf(yield* versions.config(version)), op.fn)) {
      const listed = (yield* deps.functionsOf(version)).map((f) => f.name)

      return yield* new Refused({
        message: `ctx.later("${op.fn.slice(0, 40)}", ...) names no function of this app: openbelt.json "functions" lists ${listed.join(", ")}`,
      })
    }

    const due = laterAt(op)

    if (Result.isFailure(due)) return yield* new Refused({ message: due.failure })

    const at = due.success

    const input = op.input ?? null

    if (JSON.stringify(input).length > FUNCTION_LIMITS.inputBytes) {
      return yield* new Refused({
        message: `ctx.later's input is at most ${FUNCTION_LIMITS.inputBytes / 1000} KB of JSON: keep the rest in a collection and pass its id`,
      })
    }

    let maxRetries = 0

    if (op.retries !== undefined) {
      if (!Number.isInteger(op.retries) || op.retries < 0 || op.retries > LATER_MAX_RETRIES) {
        return yield* new Refused({
          message: `ctx.later's retries must be a whole number from 0 to ${LATER_MAX_RETRIES}; got ${String(op.retries)}`,
        })
      }

      maxRetries = op.retries
    }

    let backoff: LaterBackoff = "exponential"

    if (op.backoff !== undefined) {
      if (op.backoff !== "exponential" && op.backoff !== "linear" && op.backoff !== "constant") {
        return yield* new Refused({
          message: `ctx.later's backoff must be "exponential", "linear" or "constant"; got ${JSON.stringify(op.backoff)}`,
        })
      }

      backoff = op.backoff
    }

    const key = op.key ?? crypto.randomUUID()

    if (key.length > 200 || key === "")
      return yield* new Refused({
        message: "ctx.later's key is 1-200 characters",
      })

    const [booked] = yield* (yield* sql.exec<{ at: number; next_at: number; booking: string }>(
      "SELECT at, next_at, booking FROM laters WHERE env = ? AND key = ?",
      laterEnv(env),
      key,
    )).toArray()

    const selfRebook = booked !== undefined && booked.booking === currentLaterBooking
    const cancelledHere = cancels.has(key)

    if (
      laters.some((l) => l.key === key) ||
      (booked !== undefined && !selfRebook && !cancelledHere)
    )
      return {
        booked: false,
        key,
        at: new Date(
          booked === undefined ? at : booked.next_at > 0 ? booked.next_at : booked.at,
        ).toISOString(),
      }

    const replacing = selfRebook ? 1 : 0

    if ((yield* latersIn(env)) - cancels.size - replacing + laters.length >= MAX_LATERS) {
      return yield* new Refused({
        message: `this app has ${MAX_LATERS} runs booked with ctx.later${env === undefined ? "" : ` in preview ${env}`}, the most it may: wait for some to run (app_info's later lists them)`,
      })
    }

    laters.push({ fn: op.fn, input, at, key, booking: crypto.randomUUID(), maxRetries, backoff })

    return { booked: true, key, at: new Date(at).toISOString() }
  })

  const cancelLater = Effect.fnUntraced(function* (
    env: string | undefined,
    op: Extract<Op, { op: "laterCancel" }>,
    laters: Array<Later>,
    cancels: Map<string, string>,
  ) {
    if (op.key === "" || op.key.length > 200)
      return yield* new Refused({ message: "ctx.later.cancel's key is 1-200 characters" })

    const localIdx = laters.findIndex((l) => l.key === op.key)

    if (localIdx !== -1) {
      laters.splice(localIdx, 1)

      return { cancelled: true, key: op.key }
    }

    if (cancels.has(op.key)) return { cancelled: false, key: op.key }

    const [row] = yield* (yield* sql.exec<{ booking: string }>(
      "SELECT booking FROM laters WHERE env = ? AND key = ?",
      laterEnv(env),
      op.key,
    )).toArray()

    if (row === undefined) return { cancelled: false, key: op.key }

    cancels.set(op.key, row.booking)

    return { cancelled: true, key: op.key }
  })

  const listLaters = Effect.fnUntraced(function* (
    env: string | undefined,
    op: Extract<Op, { op: "laterList" }>,
    laters: ReadonlyArray<Later>,
    cancels: ReadonlyMap<string, string>,
  ) {
    const prefix = op.prefix ?? ""
    const fn = op.fn ?? null
    const limit = Math.min(Math.max(Math.trunc(op.limit ?? 50), 1), 100)

    const clauses = ["env = ?"]
    const args: Array<string | number> = [laterEnv(env)]

    if (prefix !== "") {
      clauses.push("substr(key, 1, ?) = ?")
      args.push(prefix.length, prefix)
    }

    if (fn !== null) {
      clauses.push("fn = ?")
      args.push(fn)
    }

    const rows = yield* (yield* sql.exec<{
      key: string
      fn: string
      at: number
      next_at: number
      attempts: number
      max_retries: number
      backoff: string
      state: string
      last_error: string | null
    }>(
      `SELECT key, fn, at, next_at, attempts, max_retries, backoff, state, last_error
       FROM laters
       WHERE ${clauses.join(" AND ")}
       ORDER BY next_at ASC, at ASC
       LIMIT ?`,
      ...args,
      limit + cancels.size,
    )).toArray()

    const localKeys = new Set(laters.map((l) => l.key))

    const stored = rows.flatMap((r) =>
      cancels.has(r.key) || localKeys.has(r.key)
        ? []
        : [
            {
              key: r.key,
              fn: r.fn,
              atMs: r.next_at > 0 ? r.next_at : r.at,
              attempts: r.attempts,
              maxRetries: r.max_retries,
              backoff: r.backoff,
              state: r.state === "retrying" ? ("retrying" as const) : ("pending" as const),
              lastError: r.last_error,
            },
          ],
    )

    const buffered = laters.flatMap((l) =>
      l.key.startsWith(prefix) && (fn === null || l.fn === fn)
        ? [
            {
              key: l.key,
              fn: l.fn,
              atMs: l.at,
              attempts: 0,
              maxRetries: l.maxRetries,
              backoff: l.backoff,
              state: "pending" as const,
              lastError: null,
            },
          ]
        : [],
    )

    return [...stored, ...buffered]
      .toSorted((a, b) => a.atMs - b.atMs)
      .slice(0, limit)
      .map((item) => ({
        key: item.key,
        fn: item.fn,
        at: new Date(item.atMs).toISOString(),
        attempts: item.attempts,
        maxRetries: item.maxRetries,
        backoff: item.backoff,
        state: item.state,
        lastError: item.lastError,
      }))
  })

  const laterTaken = Effect.fnUntraced(function* (
    env: string | undefined,
    laters: ReadonlyArray<Later>,
    cancels: ReadonlyMap<string, string>,
    currentLaterBooking: string | undefined,
  ) {
    let replacing = 0

    for (const later of laters) {
      const [taken] = yield* (yield* sql.exec<{ booking: string }>(
        "SELECT booking FROM laters WHERE env = ? AND key = ?",
        laterEnv(env),
        later.key,
      )).toArray()

      if (taken !== undefined) {
        if (taken.booking === currentLaterBooking || cancels.has(later.key)) {
          replacing += 1
        } else {
          return `ctx.later's key "${later.key}" was booked by another run after this one booked it`
        }
      }
    }

    if (
      laters.length > 0 &&
      (yield* latersIn(env)) - cancels.size - replacing + laters.length > MAX_LATERS
    )
      return `other runs booked ctx.later runs after this one counted ${MAX_LATERS - laters.length} or fewer`

    return undefined
  })

  const bookLaters = Effect.fnUntraced(function* (
    laters: ReadonlyArray<Later>,
    cancels: ReadonlyMap<string, string>,
    version: string,
    trace: string,
    env: string | undefined,
    chain: ReadonlyArray<string>,
    origin: RunAuthority,
  ) {
    const job = deps.job()

    for (const [key, booking] of cancels) {
      yield* sql.exec(
        "DELETE FROM laters WHERE env = ? AND key = ? AND booking = ?",
        laterEnv(env),
        key,
        booking,
      )
      yield* job.cancel(`later:${booking}`).pipe(Effect.orDie)
    }

    for (const later of laters) {
      yield* sql.exec(
        `INSERT INTO laters (env, key, fn, at, version, trace, booking, attempts, max_retries, backoff, state, next_at, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'pending', ?, NULL)
         ON CONFLICT (env, key) DO UPDATE SET
           fn = excluded.fn,
           at = excluded.at,
           version = excluded.version,
           trace = excluded.trace,
           booking = excluded.booking,
           attempts = 0,
           max_retries = excluded.max_retries,
           backoff = excluded.backoff,
           state = 'pending',
           next_at = excluded.next_at,
           last_error = NULL`,
        laterEnv(env),
        later.key,
        later.fn,
        later.at,
        version,
        trace,
        later.booking,
        later.maxRetries,
        later.backoff,
        later.at,
      )
      yield* job
        .schedule(`later:${later.booking}`, {
          at: Math.max(later.at, Date.now()),
          payload: {
            kind: "later",
            fn: later.fn,
            input: later.input,
            key: later.key,
            booking: later.booking,
            enqueuedBy: version,
            chain,
            env: env ?? null,
            origin,
          },
        })
        .pipe(Effect.orDie)
    }
  })

  return { bookLater, cancelLater, listLaters, laterTaken, bookLaters }
}

export type FunctionsLaters = ReturnType<typeof openFunctionsLaters>
