// The objects a simulated run drives: real Durable Objects (runtime/object.ts's DurableObject), hosted by the real actor.ts, on the
// real storage.ts and sql.ts. Their behaviour mimics WorkspaceDO and AppDO where turns matter:
//
//   Hub (WorkspaceDO)   disconnect: calls many Leafs side by side inside one away block (Runtime.away(Effect.forEach(...,
//                       { concurrency: 8 })): WorkspaceDO.disconnect, as the platform writes it). One fan-out in four (by its size)
//                       without a timeout is written as it was on 2026-11-22, side by side from the turn: the kernel must refuse it
//                       touch: a read-modify-write held across a database round trip (the guarantee turns exist for)
//                       txThenCall: a transaction (storage.transaction, pins the turn), then a call whose callee calls back
//                       runFunction: a sandbox run (an away) that calls back into the object (events.ts reenter, as sandbox.ts)
//   Leaf (AppDO)        disconnect: a read-modify-write, sometimes a call back to the Hub (the others calling back), sometimes a
//                       transaction, sometimes a job booked for later (jobs.ts: the alarm path, actor.ts fireLocal)
//
// Every piece of object code that reads and writes the object's state does it through `step`, which checks the safety oracle: no
// other event's step on the object began between this one's read and its write.
import * as Effect from "effect/Effect"
import { DurableObject, namespaceOf } from "../../packages/platform/src/runtime/object.ts"
import { DurableObjectState, type ObjectState } from "../../packages/platform/src/runtime/state.ts"
import { HoldingTurn } from "../../packages/platform/src/runtime/storage.ts"
import { makeCallback } from "../../packages/platform/src/runtime/jobs.ts"
import {
  away as awayPromise,
  current,
  reenter,
} from "../../packages/platform/src/runtime/events.ts"
import { objectFileId } from "../../packages/platform/src/runtime/object-id.ts"
import { away, holdingTimeout } from "../../packages/platform/src/runtime/wait.ts"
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
  /** The stuck profile: how long hangThenWrite holds the turn, nothing moving, before it writes (past the watchdog's limit). */
  hangMs: 15_000,
  /** The stuck profile: what the run's acknowledged bumps wrote (n), and what the late writes did. */
  acked: [] as Array<number>,
  late: { refused: 0, landed: 0, ran: 0 },
  /** Restarts the runtime logged this run (sim.ts counts its ": restarted: " lines). */
  restarts: 0,
  /** Requests of the run not yet answered (sim.ts). */
  pending: () => 0,
  /** The chaos profile: events that stopped moving while they held their turn (by event number), and since when (virtual ms). */
  hanging: new Map<number, number>(),
  /** The chaos profile: the highest n a bump answered with, by object. */
  ackedBy: new Map<string, number>(),
  /** The chaos profile: a call a retired event made that was answered (it must reach nothing outside its object). */
  zombieCalls: 0,
  /** The chaos profile: how long an instance's scope takes to close (a finalizer that waits), 0 for at once. */
  slowCloseMs: 0,
}

/** Start a run's world afresh. */
export const resetWorld = () => {
  inStep.clear()
  stepIds = 0
  probe.acked = []
  probe.late = { refused: 0, landed: 0, ran: 0 }
  probe.restarts = 0
  probe.hanging.clear()
  probe.ackedBy.clear()
  probe.zombieCalls = 0
}

/**
 * Which event is inside a step of each object's instance, and its step's label. By instance: an event whose object restarted under
 * it runs on, on the old instance, whose writes are refused; what the oracle guards is the live one.
 */
const inStep = new Map<unknown, { who: string; label: string }>()

let stepIds = 0

/** One read-modify-write of the object's counter, with a database round trip between the read and the write (inside the turn). */
const step = (obj: string, label: string) =>
  Effect.suspend(() => {
    const id = ++stepIds
    let who = `#${id}`

    return Effect.gen(function* () {
      const state = yield* DurableObjectState
      who = `${current()?.what ?? "?"} step ${id}`

      if (current()?.retired === true) {
        probe.trace(
          `${who}: "${label}" ran after its object restarted under it (its writes are refused)`,
        )
        yield* state.storage.sql.exec("INSERT INTO steps (label) VALUES (?)", `${label} (retired)`)

        return
      }

      const before = state.storage.kv.get<number>("n") ?? 0
      const other = inStep.get(state)

      if (other !== undefined)
        probe.violation({
          kind: "safety",
          detail: `${probe.name(obj)}: "${label}" (${who}) began while "${other.label}" (${other.who}) was mid read-modify-write: two events of one object at once`,
        })

      inStep.set(state, { who, label })

      yield* state.storage.sql.exec("INSERT INTO steps (label) VALUES (?)", label)
      const after = state.storage.kv.get<number>("n") ?? 0

      if (after !== before)
        probe.violation({
          kind: "safety",
          detail: `${probe.name(obj)}: "${label}" read n=${before}, another event wrote n=${after} before it wrote back: a torn read-modify-write`,
        })

      state.storage.kv.put("n", before + 1)
    }).pipe(
      Effect.ensuring(
        Effect.flatMap(DurableObjectState, (state) =>
          Effect.sync(() => {
            if (inStep.get(state)?.who === who) inStep.delete(state)
          }),
        ),
      ),
    )
  })

/** A bump's answer reached its caller: the object's file must hold at least that n from now on, whatever happens to the object. */
export const acked = (file: string, n: number) =>
  probe.ackedBy.set(file, Math.max(n, probe.ackedBy.get(file) ?? 0))

/** This event holds its turn from now with nothing moving: with others in line, the watchdog may restart its object after its limit. */
const hangs = (label: string) => {
  const id = /#(\d+)/.exec(current()?.what ?? "")?.[1]

  if (id !== undefined && !probe.hanging.has(Number(id))) probe.hanging.set(Number(id), loop.now)
  probe.trace(`${label}: holds its turn from now, nothing moving (${current()?.what ?? "?"})`)
}

const chaos = (me: string, state: ObjectState) => {
  const insert = (label: string) =>
    state.storage.sql.exec("INSERT INTO steps (label) VALUES (?)", label)

  const stall = (label: string, ms: number) =>
    Effect.suspend(() => {
      hangs(label)

      return Effect.promise(() => Bun.sleep(ms))
    })

  return {
    hangInTx: (label: string) =>
      state.storage.transaction(
        Effect.gen(function* () {
          yield* insert(`once:${label}: uncommitted`)
          hangs(label)

          return yield* Effect.never
        }),
      ),
    stallInTx: (label: string, ms: number) =>
      Effect.gen(function* () {
        let retiredAtWrite = false

        const done = yield* Effect.exit(
          state.storage.transaction(
            Effect.gen(function* () {
              yield* insert(`once:${label}: pair`)
              yield* stall(label, ms)
              retiredAtWrite = current()?.retired === true
              yield* insert(`once:${label}: pair`)
            }),
          ),
        )

        if (done._tag === "Success" && retiredAtWrite) probe.late.landed++
        probe.trace(
          `${label}: transaction ${done._tag === "Success" ? "committed" : "failed"} (${retiredAtWrite ? "retired" : "not retired"} at its second write)`,
        )

        return 1
      }),
    slowTx: (label: string, gaps: ReadonlyArray<number>) =>
      state.storage
        .transaction(
          Effect.gen(function* () {
            for (const gap of gaps) {
              yield* insert(`${label}: slow`)
              yield* Effect.promise(() => Bun.sleep(gap))
            }
          }),
        )
        .pipe(Effect.as(1)),
    stallThenWrite: (label: string, ms: number) =>
      Effect.gen(function* () {
        yield* step(me, `once:${label} (then it stalls ${ms} ms)`)
        yield* stall(label, ms)

        const retired = current()?.retired === true

        const wrote = yield* Effect.exit(
          Effect.gen(function* () {
            state.storage.kv.put("late", label)
            yield* insert(`${label}: late`)
          }),
        )

        if (wrote._tag === "Success" && retired) probe.late.landed++
        else if (wrote._tag === "Success") probe.late.ran++
        else probe.late.refused++

        probe.trace(
          `${label}: late write ${wrote._tag === "Success" ? "ran" : "refused"} (${retired ? "retired" : "not retired"} when it wrote)`,
        )

        return 1
      }),
    stallThenCall: (label: string, ms: number, leaf: string, hub: string) =>
      Effect.gen(function* () {
        yield* step(me, `once:${label} (then it stalls ${ms} ms and calls)`)
        yield* stall(label, ms)

        const retired = current()?.retired === true
        const called = yield* Effect.exit(leaves.getByName(leaf).disconnect(hub, 0, false, 0))

        if (called._tag === "Success" && retired) probe.zombieCalls++
        probe.trace(
          `${label}: its call after the stall ${called._tag === "Success" ? "was answered" : "failed"} (${retired ? "retired" : "not retired"} when it called)`,
        )

        return 1
      }),
    hangAfter: (label: string) =>
      step(me, `once:${label} (then it hangs)`).pipe(
        Effect.andThen(Effect.sync(() => hangs(label))),
        Effect.andThen(Effect.never),
      ),
    bumpOnce: (label: string) =>
      step(me, `once:bump ${label}`).pipe(Effect.map(() => state.storage.kv.get<number>("n") ?? 0)),
  }
}

type ChaosMembers = {
  readonly hangInTx: (label: string) => Effect.Effect<number>
  readonly stallInTx: (label: string, ms: number) => Effect.Effect<number>
  readonly slowTx: (label: string, gaps: ReadonlyArray<number>) => Effect.Effect<number>
  readonly stallThenWrite: (label: string, ms: number) => Effect.Effect<number>
  readonly stallThenCall: (
    label: string,
    ms: number,
    leaf: string,
    hub: string,
  ) => Effect.Effect<number>
  readonly hangAfter: (label: string) => Effect.Effect<number>
  readonly bumpOnce: (label: string) => Effect.Effect<number>
}

const tables = Effect.gen(function* () {
  const state = yield* DurableObjectState

  yield* Effect.addFinalizer(() =>
    probe.slowCloseMs > 0 ? Effect.promise(() => Bun.sleep(probe.slowCloseMs)) : Effect.void,
  )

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
  readonly hang: (label: string) => Effect.Effect<number>
  readonly hangThenWrite: (label: string) => Effect.Effect<number>
  readonly bump: (label: string) => Effect.Effect<number>
  readonly relay: (
    label: string,
    leaf: string,
    method: string,
    args: ReadonlyArray<unknown>,
  ) => Effect.Effect<number>
  readonly hangInBranch: (
    label: string,
    plan: ReadonlyArray<string>,
    hub: string,
  ) => Effect.Effect<number>
  readonly hangInCallback: (label: string) => Effect.Effect<number>
} & ChaosMembers

type LeafMembers = {
  readonly disconnect: (
    hub: string,
    back: number,
    tx: boolean,
    job: number,
  ) => Effect.Effect<number>
  readonly ping: (hub: string) => Effect.Effect<number>
} & ChaosMembers

const hubs = namespaceOf<HubMembers>("Hub")

const leaves = namespaceOf<LeafMembers>("Leaf")

export const Hub = DurableObject(
  "Hub",
  Effect.gen(function* () {
    const state = yield* tables
    const me = state.id.toString()

    return Effect.succeed({
      // WorkspaceDO.disconnect: one call per app, 8 at a time inside one away block, each AppDO closing its pages. One app alone is
      // a plain call (an away of that one wait).
      disconnect: (plan: ReadonlyArray<LeafPlan>, hub: string, timeoutMs: number) =>
        Effect.gen(function* () {
          yield* step(me, "disconnect (before the fan-out)")

          const call = ([id, back, tx, job]: LeafPlan) =>
            leaves.getByName(id).disconnect(hub, back, tx, job)

          // Platform code that waits side by side from the turn (a bug the kernel refuses): every second call is refused, the
          // fan-out fails, and its event ends with its other calls out. Chosen by the plan's size, not the seed's randomness, so the
          // other worlds' schedules stay as they were; never one with a timeout, whose worlds test giving up on calls still out.
          const stray = timeoutMs === 0 && plan.length % 4 === 3

          const calls: Effect.Effect<ReadonlyArray<number>> =
            plan.length === 1 && plan[0] !== undefined
              ? Effect.map(call(plan[0]), (n) => [n])
              : stray
                ? Effect.forEach(plan, call, { concurrency: 8 })
                : away(Effect.forEach(plan, call, { concurrency: 8 }))

          // A caller that gives up on a slow callee, as the platform does (holdingTimeout): the wait is abandoned, still out, and the
          // event takes its turn back before it goes on.
          const closed =
            timeoutMs > 0
              ? yield* calls.pipe(
                  holdingTimeout(timeoutMs),
                  Effect.map((answer) => (answer._tag === "Some" ? answer.value : [])),
                )
              : yield* calls

          // Writes for each answer go in the turn after the away block (push.ts deletes gone devices so): never inside it.
          if (probe.branchWrites)
            for (const [id] of plan.slice(0, closed.length))
              yield* step(me, `disconnect: ${probe.name(id)} answered`)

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
          const services = yield* Effect.context<DurableObjectState | HoldingTurn>()

          const callback = reenter(async (i: number) => {
            await Effect.runPromise(
              step(me, `${label}: callback ${i}`).pipe(Effect.provideContext(services)),
            )
          })

          yield* Effect.promise(() =>
            awayPromise(async () => {
              for (let i = 0; i < probe.sandbox.callbacks; i++) {
                await Bun.sleep(loop.rng.between(0, probe.sandbox.maxMs))
                await callback(i)
              }
            }),
          )

          yield* step(me, `${label}: after the run`)

          return 1
        }),
      hang: (label: string) =>
        step(me, `${label} (then it hangs)`).pipe(Effect.andThen(Effect.never)),
      hangThenWrite: (label: string) =>
        Effect.gen(function* () {
          yield* step(me, `${label} (then it stalls)`)

          const restartsBefore = probe.restarts

          yield* Effect.promise(() => Bun.sleep(probe.hangMs))

          const restarted = probe.restarts > restartsBefore

          const wrote = yield* Effect.exit(
            Effect.gen(function* () {
              state.storage.kv.put("late", label)
              yield* state.storage.sql.exec(
                "INSERT INTO steps (label) VALUES (?)",
                `${label}: late`,
              )
            }),
          )

          if (wrote._tag === "Success" && restarted) probe.late.landed++
          else if (wrote._tag === "Success") probe.late.ran++
          else probe.late.refused++

          probe.trace(
            `${label}: late write ${wrote._tag === "Success" ? "ran" : "refused"} (${restarted ? "a restart" : "no restart"} meanwhile)`,
          )

          return 1
        }),
      bump: (label: string) =>
        step(me, `bump ${label}`).pipe(
          Effect.map(() => {
            const n = state.storage.kv.get<number>("n") ?? 0

            probe.acked.push(n)

            return n
          }),
        ),
      ...chaos(me, state),
      relay: (label: string, leaf: string, method: string, args: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          yield* step(me, `once:relay ${label} (before)`)

          const stub = leaves.getByName(leaf) as unknown as Record<
            string,
            (...a: ReadonlyArray<unknown>) => Effect.Effect<number>
          >

          const answer = yield* stub[method]!(...args)

          if (method === "bumpOnce") acked(objectFileId("Leaf", leaf), answer)
          yield* step(me, `once:relay ${label} (after)`)

          return 1
        }),
      hangInBranch: (label: string, plan: ReadonlyArray<string>, hub: string) =>
        Effect.gen(function* () {
          yield* step(me, `once:${label} (before the fan-out)`)

          yield* away(
            Effect.forEach(plan, (id) => leaves.getByName(id).disconnect(hub, 0, false, 0), {
              concurrency: 8,
            }),
          )

          hangs(label)

          return yield* Effect.never
        }),
      hangInCallback: (label: string) =>
        Effect.gen(function* () {
          const services = yield* Effect.context<DurableObjectState | HoldingTurn>()

          const callback = reenter(async () => {
            await Effect.runPromise(
              step(me, `once:${label}: its callback`).pipe(Effect.provideContext(services)),
            )
            hangs(label)
            await new Promise(() => undefined)
          })

          yield* Effect.promise(() =>
            awayPromise(async () => {
              await Bun.sleep(loop.rng.between(0, 30))
              await callback()
            }),
          )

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
      ...chaos(me, state),
    })
  }),
)
