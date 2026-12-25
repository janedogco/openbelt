import { newTrace, Refused } from "@openbelt/model"
import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { can, type Caller, readerFor } from "../../../../auth/door.ts"
import AppDO from "../../../../objects/app/index.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import type { Config, Threshold } from "./config.ts"
import { identity } from "./workspace.ts"

const reading = Schema.decodeUnknownOption(
  Schema.StructWithRest(
    Schema.Struct({ seq: Schema.Natural, observedAt: Schema.Natural, unit: Schema.Literal("C") }),
    [Schema.Record(Schema.String, Schema.Json)],
  ),
)

const State = Schema.Struct({
  binding: Schema.String,
  seq: Schema.Int,
  on: Schema.NullOr(Schema.Boolean),
  pending: Schema.NullOr(Schema.Struct({ key: Schema.String, seq: Schema.Natural })),
})

const load = Schema.decodeUnknownEffect(State)

export const reconcile = Effect.fn("automations.reconcile")(function* (
  config: Config,
  rule: Threshold,
  storage: Runtime.DurableObjectStorage,
): Effect.fn.Return<{ status: string }, Refused, Runtime.HoldingTurn> {
  const person = yield* identity(config)
  const workspace = (yield* WorkspaceDO).getByName(config.workspaceId)
  const apps = yield* AppDO

  const owned = Effect.fnUntraced(function* (name: string, id: string, action: "read" | "run") {
    const found = yield* workspace.appStanding(name, person.id, "yours")

    if (!found?.reached || found.record.id !== id || found.standing !== "manage")
      return yield* new Refused({ message: "Check the automation owner's apps and their IDs." })

    const caller: Caller = {
      user: person.email,
      standing: found.standing,
      groups: found.groups,
      level: action === "read" ? "look" : "live",
      agent: "automations",
    }

    const verdict = can(caller, action, "live")

    if (!verdict.allow)
      return yield* new Refused({ message: "Restore the automation owner's app permissions." })

    return { app: apps.getByName(id), caller, reader: readerFor(caller, verdict) }
  })

  const source = yield* owned(rule.source, rule.sourceId, "read")

  const doc = yield* source.app
    .get(undefined, source.reader, rule.collection, rule.document)
    .pipe(
      Effect.mapError(() => new Refused({ message: "Check the automation's source document." })),
    )

  const sample = reading(doc?.data)

  if (Option.isNone(sample)) return { status: "invalid" }

  const { seq, observedAt } = sample.value
  const value = sample.value[rule.field]

  if (!Schema.is(Schema.Finite)(value)) return { status: "invalid" }

  const now = Date.now()
  const expires = observedAt + rule.maxAgeSeconds * 1000

  if (now < observedAt || now > expires) return { status: "stale" }

  const binding = JSON.stringify([config.workspaceId, config.owner, rule])
  const initial = { binding, seq: -1, on: null, pending: null }

  const saved = yield* load(storage.kv.get("threshold") ?? initial).pipe(
    Effect.mapError(() => new Refused({ message: "Restore the saved threshold state." })),
  )

  const prior = saved.binding === binding ? saved : initial

  if (seq < prior.seq || (seq === prior.seq && prior.pending === null))
    return { status: "duplicate" }

  const on = value < rule.below ? true : value >= rule.resetAt ? false : prior.on

  if (seq === prior.seq && on !== prior.on) return { status: "duplicate" }

  const save = (state: typeof State.Type) =>
    storage.transaction(Effect.sync(() => storage.kv.put("threshold", state)))

  if (on === null || (on === prior.on && prior.pending === null)) {
    yield* save({ binding, seq, on, pending: null })

    return { status: "held" }
  }

  const target = yield* owned(rule.target, rule.targetId, "run")

  if (Date.now() > expires) return { status: "stale" }

  const pending =
    on === prior.on && prior.pending ? prior.pending : { key: crypto.randomUUID(), seq }

  yield* save({ binding, seq, on, pending })

  const result = yield* target.app
    .call(
      undefined,
      rule.fn,
      { on, seq: pending.seq, channel: rule.channel, key: pending.key },
      {
        email: person.email,
        name: person.email,
        groups: target.caller.groups,
        agent: target.caller.agent,
      },
      newTrace(),
      { key: pending.key },
    )
    .pipe(
      Effect.mapError(() => new Refused({ message: "Check the automation's target function." })),
    )

  if (!result.ok)
    return yield* new Refused({ message: "Check the automation's target function runs." })

  yield* save({ binding, seq, on, pending: null })

  return { status: on ? "on" : "off" }
})
