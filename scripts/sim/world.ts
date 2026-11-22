// The objects a simulated run drives: real Durable Objects (runtime/object.ts's DurableObject), hosted by the real actor.ts, on the
// real storage.ts and sql.ts. Their behaviour mimics WorkspaceDO and AppDO where turns matter:
//
//   Hub (WorkspaceDO)   disconnect: calls many Leafs side by side (Effect.forEach, concurrency 8: WorkspaceDO.disconnect, verbatim)
//                       touch: a read-modify-write held across a database round trip (the guarantee turns exist for)
//                       txThenCall: a transaction (storage.transaction, pins the turn), then a call whose callee calls back
//                       runFunction: a sandbox run (an outside wait) that calls back into the object (events.ts reenter, as sandbox.ts)
//   Leaf (AppDO)        disconnect: a read-modify-write, sometimes a call back to the Hub (the others calling back), sometimes a
//                       transaction, sometimes a job booked for later (jobs.ts: the alarm path, actor.ts fireLocal)
//
// Every piece of object code that reads and writes the object's state does it through `step`, which checks the safety oracle: no
// other event's step on the object began between this one's read and its write.
import * as Effect from "effect/Effect"
import { DurableObject, namespaceOf } from "../../packages/platform/src/runtime/object.ts"
import { DurableObjectState } from "../../packages/platform/src/runtime/state.ts"
import { makeCallback } from "../../packages/platform/src/runtime/jobs.ts"
import { current, outside, reenter } from "../../packages/platform/src/runtime/events.ts"
import { holdingTimeout } from "../../packages/platform/src/runtime/wait.ts"
import { loop } from "./loop.ts"

export type Violation = { readonly kind: string; readonly detail: string }

/** What the run's oracles and trace see: set by run.ts for each run. */
export const probe = {
  trace: (_line: string) => {},
  violation: (_v: Violation) => {},
  name: (n: string) => n,
  /** Sandbox runs: how long one takes, and how many callbacks it makes. */
  sandbox: { maxMs: 30, callbacks: 3 },
  /** Fan-out branches that write after their call returns (off in the prod-shaped world: see the report). */
  branchWrites: false,
  /** A fan-out whose calls have a timeout writes after it (off in the prod-shaped world: see the report). */
  writeAfterTimeout: false,
}

/** Start a run's world afresh. */
export const resetWorld = () => {
  inStep.clear()
  stepIds = 0
}

/** Which event is inside a step of each object, and its step's label. */
const inStep = new Map<string, { who: string; label: string }>()

let stepIds = 0

/** One read-modify-write of the object's counter, with a database round trip between the read and the write (inside the turn). */
const step = (obj: string, label: string) =>
  Effect.suspend(() => {
    const id = ++stepIds
    let who = `#${id}`

    return Effect.gen(function* () {
      const state = yield* DurableObjectState
      who = `${current()?.what ?? "?"} step ${id}`
      const other = inStep.get(obj)

      if (other !== undefined)
        probe.violation({
          kind: "safety",
          detail: `${probe.name(obj)}: "${label}" (${who}) began while "${other.label}" (${other.who}) was mid read-modify-write: two events of one object at once`,
        })

      inStep.set(obj, { who, label })

      const before = state.storage.kv.get<number>("n") ?? 0
      yield* state.storage.sql.exec("INSERT INTO steps (label) VALUES (?)", label)
      const after = state.storage.kv.get<number>("n") ?? 0

      if (after !== before)
        probe.violation({
          kind: "safety",
          detail: `${probe.name(obj)}: "${label}" read n=${before}, another event wrote n=${after} before it wrote back: a torn read-modify-write`,
        })

      state.storage.kv.put("n", before + 1)
    }).pipe(
      // A step that failed (its database closed under it) is over too.
      Effect.ensuring(
        Effect.sync(() => {
          if (inStep.get(obj)?.who === who) inStep.delete(obj)
        }),
      ),
    )
  })

const tables = Effect.gen(function* () {
  const state = yield* DurableObjectState

  yield* state.storage.sql.exec(
    "CREATE TABLE IF NOT EXISTS steps (id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
  )

  return state
})

/** A transaction (pins the turn), then the runtime's invariant: once it's over, the event's turn is unpinned again. */
const transaction = (obj: string, label: string) =>
  Effect.gen(function* () {
    const state = yield* DurableObjectState
    const pinnedBefore = current()?.pinned ?? 0

    yield* state.storage.transaction(
      Effect.gen(function* () {
        yield* step(obj, `${label} (in a transaction)`)
        yield* state.storage.sql.exec("INSERT INTO steps (label) VALUES (?)", `${label} again`)
      }),
    )

    const held = current()

    if (held !== undefined && !held.ended && held.pinned !== pinnedBefore)
      probe.violation({
        kind: "pin",
        detail: `${probe.name(obj)}: "${label}": its transaction is over but the event's turn is still pinned (${held.pinned}): its later waits keep the turn`,
      })
  })

/** One Leaf's part in a fan-out: its name, how many calls back it makes, whether it runs a transaction, a job's delay (0: none). */
export type LeafPlan = readonly [id: string, back: number, tx: boolean, job: number]

type HubMembers = {
  readonly disconnect: (
    plan: ReadonlyArray<LeafPlan>,
    hub: string,
    timeoutMs: number,
  ) => Effect.Effect<number>
  readonly touch: (label: string) => Effect.Effect<number>
  readonly txThenCall: (leaf: string, hub: string) => Effect.Effect<number>
  readonly runFunction: (label: string) => Effect.Effect<number>
}

type LeafMembers = {
  readonly disconnect: (
    hub: string,
    back: number,
    tx: boolean,
    job: number,
  ) => Effect.Effect<number>
  readonly ping: (hub: string) => Effect.Effect<number>
}

const hubs = namespaceOf<HubMembers>("Hub")

const leaves = namespaceOf<LeafMembers>("Leaf")

export const Hub = DurableObject(
  "Hub",
  Effect.gen(function* () {
    const state = yield* tables
    const me = state.id.toString()

    return Effect.succeed({
      // WorkspaceDO.disconnect: one call per app, 8 at a time, each AppDO closing its pages.
      disconnect: (plan: ReadonlyArray<LeafPlan>, hub: string, timeoutMs: number) =>
        Effect.gen(function* () {
          yield* step(me, "disconnect (before the fan-out)")

          const closed = yield* Effect.forEach(
            plan,
            ([id, back, tx, job]) => {
              const call = leaves
                .getByName(id)
                .disconnect(hub, back, tx, job)
                .pipe(
                  Effect.tap(() =>
                    probe.branchWrites
                      ? step(me, `disconnect: ${probe.name(id)} answered`)
                      : Effect.void,
                  ),
                )

              // A caller that gives up on a slow callee, as the platform does (holdingTimeout): its wait is abandoned, still out, and the
              // event takes its turn back before it goes on.
              return timeoutMs > 0
                ? call.pipe(
                    holdingTimeout(timeoutMs),
                    Effect.map((answer) => (answer._tag === "Some" ? answer.value : 0)),
                  )
                : call
            },
            { concurrency: 8 },
          )

          // WorkspaceDO.disconnect ends with its fan-out (a sum); the timed-out wait case writes after it only when asked to.
          if (timeoutMs === 0 || probe.writeAfterTimeout)
            yield* step(me, "disconnect (after the fan-out)")

          return closed.reduce((sum, n) => sum + n, 0)
        }),
      touch: (label: string) => step(me, `touch from ${label}`).pipe(Effect.as(1)),
      txThenCall: (leaf: string, hub: string) =>
        Effect.gen(function* () {
          yield* transaction(me, "txThenCall")

          // After the transaction: a call whose callee calls back. With the turn still pinned, the callback waits for a turn this
          // event keeps while it waits for the callee.
          return yield* leaves.getByName(leaf).disconnect(hub, 1, false, 0)
        }),
      // A function's run: the sandbox is outside the object; its db calls come back in, as part of this event (sandbox.ts: reenter).
      runFunction: (label: string) =>
        Effect.gen(function* () {
          const services = yield* Effect.context<DurableObjectState>()

          const callback = reenter(async (i: number) => {
            await Effect.runPromise(
              step(me, `${label}: callback ${i}`).pipe(Effect.provideContext(services)),
            )
          })

          yield* Effect.promise(() =>
            outside(async () => {
              for (let i = 0; i < probe.sandbox.callbacks; i++) {
                await Bun.sleep(loop.rng.between(0, probe.sandbox.maxMs))
                await callback(i)
              }
            }),
          )

          yield* step(me, `${label}: after the run`)

          return 1
        }),
    })
  }),
)

export const Leaf = DurableObject(
  "Leaf",
  Effect.gen(function* () {
    const state = yield* tables
    const me = state.id.toString()

    const ping = yield* makeCallback("ping", (hub: string) =>
      hubs.getByName(hub).touch(`${probe.name(me)}'s job`),
    )

    return Effect.succeed({
      // AppDO.disconnect: close this person's pages; here also, sometimes, a call back to the workspace.
      disconnect: (hub: string, back: number, tx: boolean, job: number) =>
        Effect.gen(function* () {
          yield* step(me, "disconnect")

          if (tx) yield* transaction(me, "disconnect")

          if (job > 0) yield* ping.schedule("p", { payload: hub, after: `${job} millis` })

          for (let i = 0; i < back; i++) yield* hubs.getByName(hub).touch(probe.name(me))

          return 1
        }),
      ping: (hub: string) => hubs.getByName(hub).touch(`${probe.name(me)} ping`),
    })
  }),
)
