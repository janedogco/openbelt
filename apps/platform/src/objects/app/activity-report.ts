// Buffers function run summaries and hourly counts inside AppDO and flushes them in batches to WorkspaceDO,
// so high-frequency schedules or later bursts send one RPC instead of waking WorkspaceDO on every run.
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type { WorkspaceId } from "@openbelt/model"
import type { FunctionRunHourDelta, FunctionRunSummary } from "../../activity/function-runs.ts"
import { hourOf } from "../../activity/hours.ts"
import { workspaceStub } from "./shared.ts"

const FLUSH_MS = 1_500

const FLUSH_AT = 25

type AppState = Effect.Success<typeof Runtime.DurableObjectState>

const sendBatch = (batch: {
  readonly workspace: WorkspaceId
  readonly runs: ReadonlyArray<FunctionRunSummary>
  readonly deltas: ReadonlyArray<FunctionRunHourDelta>
}) =>
  workspaceStub(batch.workspace)
    .appRunsRecorded(batch.runs, batch.deltas)
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("activity: workspace didn't take function runs batch", cause),
      ),
    )

export const openActivityReport = (state: AppState, workspaceId: () => WorkspaceId | undefined) => {
  const pendingRuns: Array<FunctionRunSummary> = []
  const pendingCounts = new Map<string, FunctionRunHourDelta>()
  let scheduled = false

  const drain = () => {
    scheduled = false

    const workspace = workspaceId()

    if (workspace === undefined || (pendingRuns.length === 0 && pendingCounts.size === 0)) {
      pendingRuns.length = 0
      pendingCounts.clear()

      return undefined
    }

    const runs = pendingRuns.splice(0, pendingRuns.length)
    const deltas = [...pendingCounts.values()]

    pendingCounts.clear()

    return { workspace, runs, deltas }
  }

  /** Fire-and-forget flush during live traffic (bursts and the coalesced timer). */
  const flush: () => Effect.Effect<void> = Effect.fnUntraced(function* () {
    const batch = drain()

    if (batch === undefined) return

    yield* Runtime.tell(sendBatch(batch))
  })

  /** Awaited flush for graceful AppDO sleep, where Runtime.tell messages from the final turn are not delivered. */
  const flushOnSleep: () => Effect.Effect<void> = Effect.fnUntraced(function* () {
    const batch = drain()

    if (batch === undefined) return

    yield* sendBatch(batch)
  })

  const record: (run: FunctionRunSummary) => Effect.Effect<void> = Effect.fnUntraced(function* (
    run: FunctionRunSummary,
  ) {
    if (workspaceId() === undefined) return

    pendingRuns.push(run)

    const hour = hourOf(run.at)
    const key = `${hour}\u0000${run.app}\u0000${run.fn}\u0000${run.trigger}\u0000${run.person}\u0000${run.outcome}`
    const prev = pendingCounts.get(key)

    pendingCounts.set(key, {
      hour,
      app: run.app,
      fn: run.fn,
      trigger: run.trigger,
      person: run.person,
      outcome: run.outcome,
      calls: (prev?.calls ?? 0) + 1,
    })

    if (pendingRuns.length >= FLUSH_AT) {
      yield* flush()

      return
    }

    if (!scheduled) {
      scheduled = true
      yield* state.ownEvent("activity_flush", flush(), FLUSH_MS)
    }
  })

  return { record, flushOnSleep }
}
