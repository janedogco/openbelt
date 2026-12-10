import * as Runtime from "@openbelt/runtime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Match from "effect/Match"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { type Change, type Json, RunAuthority } from "@openbelt/model"

export const MAX_ATTEMPTS = 6

/** The longest a first attempt waits for a re-run, and a re-run for the first attempts in flight: past it, each goes on. */
const RERUN_WAIT_MS = 2000

/** Waits for a latch of the re-runs' gate, off its event's turn, RERUN_WAIT_MS at most. */
const gateWait = (latch: Deferred.Deferred<void>) =>
  Runtime.idle(Deferred.await(latch).pipe(Runtime.holdingTimeout(Duration.millis(RERUN_WAIT_MS))))

/** A first attempt's place among those a re-run waits for: not while it waits on its own ctx.calls (`away` of them). */
export type Seat = { away: number; left: boolean }

/**
 * What lets a re-run commit. A run that read what another run changed runs again (execute), one re-run at a time, and
 * lost again to any first attempt that committed meanwhile: under steady calls on one document, one run in 150 used up
 * MAX_ATTEMPTS and failed. So first attempts make way for a re-run. `first` seats an attempt, after the re-run going;
 * `alone` holds new attempts back, waits for the seated ones, then runs the re-run; `away` unseats an attempt while it
 * waits on a ctx.call, whose own re-run would otherwise wait for it. Every wait gives up its event's turn and ends by
 * itself after RERUN_WAIT_MS: a slow run delays the others that long at most, and what goes on anyway can only cost
 * the re-run another attempt.
 */
export const rerunGate = () => {
  let seated = 0
  let held: Deferred.Deferred<void> | undefined
  let emptied: Deferred.Deferred<void> | undefined

  const unseat = () => {
    seated -= 1

    if (seated === 0 && emptied !== undefined) Deferred.doneUnsafe(emptied, Exit.void)
  }

  return {
    first: <A, E, R>(attempt: (seat: Seat) => Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.gen(function* () {
          if (held !== undefined) yield* gateWait(held)

          const seat: Seat = { away: 0, left: false }

          seated += 1

          return seat
        }),
        attempt,
        (seat) =>
          Effect.sync(() => {
            seat.left = true

            if (seat.away === 0) unseat()
          }),
      ),
    away: <A, E, R>(seat: Seat, call: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          seat.away += 1

          if (seat.away === 1 && !seat.left) unseat()
        }),
        () => call,
        () =>
          Effect.sync(() => {
            seat.away -= 1

            if (seat.away === 0 && !seat.left) seated += 1
          }),
      ),
    alone: <A, E, R>(rerun: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.gen(function* () {
          const mine = Deferred.makeUnsafe<void>()

          held = mine

          if (seated > 0) {
            const empty = Deferred.makeUnsafe<void>()

            emptied = empty
            yield* gateWait(empty)

            if (emptied === empty) emptied = undefined
          }

          return mine
        }),
        () => rerun,
        (mine) =>
          Effect.sync(() => {
            if (held === mine) held = undefined

            Deferred.doneUnsafe(mine, Exit.void)
          }),
      ),
  }
}

export type RerunGate = ReturnType<typeof rerunGate>

export const MAX_CHAIN = 4

export const MAX_LATERS = 1000

const LATER_DAYS = 30

const LATER_SOONEST_MS = 1000

export const LATER_MAX_RETRIES = 10

const LATER_RETRY_BASE_MS = 1000

const LATER_RETRY_MAX_MS = 300_000

export type LaterBackoff = "exponential" | "linear" | "constant"

export const laterBackoffMs = (backoff: LaterBackoff, failedAttempt: number) => {
  const raw = Match.value(backoff).pipe(
    Match.when("constant", () => LATER_RETRY_BASE_MS),
    Match.when("linear", () => LATER_RETRY_BASE_MS * failedAttempt),
    Match.when("exponential", () => LATER_RETRY_BASE_MS * 2 ** (failedAttempt - 1)),
    Match.exhaustive,
  )

  const capped = Math.min(raw, LATER_RETRY_MAX_MS)
  const jitter = 0.8 + 0.4 * Math.random()

  return Math.max(100, Math.round(capped * jitter))
}

export type Later = {
  readonly fn: string
  readonly input: Json
  readonly at: number
  readonly key: string
  readonly booking: string
  readonly maxRetries: number
  readonly backoff: LaterBackoff
}

const Job = Schema.Struct({
  kind: Schema.Literals(["data", "later"]),
  fn: Schema.String,
  input: Schema.Json,
  key: Schema.String,
  enqueuedBy: Schema.NullOr(Schema.String),
  chain: Schema.Array(Schema.String),
  env: Schema.optionalKey(Schema.NullOr(Schema.String)),
  booking: Schema.optionalKey(Schema.String),
  origin: Schema.optionalKey(RunAuthority),
  tree: Schema.optionalKey(Schema.NullOr(Schema.String)),
  heldSince: Schema.optionalKey(Schema.Number),
  aiDbOnly: Schema.optionalKey(Schema.Boolean),
  trace: Schema.optionalKey(Schema.String),
})

export const laterEnv = (env: string | undefined) => env ?? ""

export const laterBooking = (env: string | undefined, key: string) =>
  env === undefined ? key : `preview ${env}: ${key}`

export const decodeJob = Schema.decodeUnknownOption(Job)

/** A pending job's payload as it is stored (JSON text). */
export const decodeJobText = Schema.decodeUnknownOption(Schema.fromJsonString(Job))

export const decodeDataInput = Schema.decodeUnknownOption(
  Schema.Struct({
    collection: Schema.String,
    id: Schema.String,
    op: Schema.optionalKey(Schema.Literals(["add", "update", "delete"])),
    doc: Schema.optionalKey(Schema.Json),
    before: Schema.optionalKey(Schema.Json),
  }),
)

export const matches = (on: string, op: Change["op"], collection: string) => {
  const [want = "", name = ""] = on.split(":", 2)

  if (name !== collection) return false

  return want === "write" || want === op || (want === "set" && op !== "delete")
}

const UNITS = new Map([
  ["s", 1000],
  ["m", 60_000],
  ["h", 3600_000],
  ["d", 86_400_000],
])

export const inMs = (wait: string | number) => {
  if (Predicate.isNumber(wait)) return wait

  const [, count = "", unit = ""] = /^(\d+)\s*(s|m|h|d)$/.exec(wait.trim()) ?? []
  const ms = UNITS.get(unit)

  return ms === undefined ? undefined : Number(count) * ms
}

export const laterAt = (op: { readonly at?: string | number; readonly in?: string | number }) => {
  const now = Date.now()
  const wait = op.in === undefined ? 0 : inMs(op.in)

  const at =
    op.at === undefined ? now + (wait ?? 0) : Predicate.isNumber(op.at) ? op.at : Date.parse(op.at)

  if (Number.isNaN(at))
    return Result.fail(
      `ctx.later's at is a Date, an ISO time or ms since 1970; "${String(op.at).slice(0, 40)}" isn't one`,
    )

  if (op.at === undefined && wait === undefined)
    return Result.fail(
      `ctx.later's in is ms, or a string like "30s", "10m", "2h", "1d"; "${String(op.in).slice(0, 40)}" isn't one`,
    )

  if (Predicate.isNumber(op.in) && op.in > 0 && op.in < LATER_SOONEST_MS)
    return Result.fail(
      `ctx.later's in is ms, and a later runs at the soonest ${LATER_SOONEST_MS / 1000}s after it's booked: ${op.in} is ${op.in}ms. Write "${op.in}s" for seconds, or ${LATER_SOONEST_MS} or more`,
    )

  if (at > now + LATER_DAYS * 86_400_000)
    return Result.fail(`ctx.later books at most ${LATER_DAYS} days ahead`)

  return Result.succeed(Math.max(at, now + LATER_SOONEST_MS))
}
