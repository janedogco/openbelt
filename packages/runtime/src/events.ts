// One event at a time per object, kept by a mailbox. The rules live in turn.ts, a pure table the model checker
// (scripts/proofs/turns-model/index.ts) explores; this file runs it: it wakes whoever the table hands the turn to, and keeps the async context
// (which event, in its turn or in an away block) that tells each wait and each storage call who asks.
//
// An event holds its object while it runs. `away(f)` is the way to leave: the event's writes are made durable, the turn goes to the
// next in line, `f` runs holding nothing, and its end is a message in the mailbox: the event goes on in a fresh turn, in its place
// in line. A wait started from the turn with no `away` (a call to another object, a fetch) is an away of that one wait. One away per
// event at a time: a second one started from the turn while one is out (Effect.forEach's children, each calling out) is refused,
// naming its callsite; waits side by side go inside one away block. A callback from outside (the sandbox's db calls) runs inline
// when its event holds the turn, else as a message of its own. Each object instance has its own mailbox: a restart retires the old
// one, so nothing a stuck event held outlives it.
//
// Storage is fenced by the turn (`storageFence`): a call from an event that doesn't hold its object's turn, from an away block or a
// tell, after its event ended, or from an older instance, is refused. Every refusal and every broken rule of the table writes a
// `turns:` error line and counts in openbelt_turn_violations_total{kind}.
import { alarm, callsite, configureDiagnostics, count, fenced, step } from "./events-diagnostics.ts"
import { turnEnded } from "./events-effect.ts"
import {
  als,
  ctxOf,
  deliver,
  Ent,
  flushes,
  type Gen,
  genOf,
  gens,
  getJournal,
  type Message,
  newGen,
  noNotes,
  nothing,
  refusal,
  Rt,
  waitTurn,
} from "./events-state.ts"
import { slowIncident } from "./journal-window.ts"
import { say, spanOfWire } from "./observe.ts"
import type { RawDb } from "./sql.ts"
import * as T from "./turn.ts"

export {
  attachJournal,
  type AwayInfo,
  type CallbackInfo,
  current,
  type Journal,
  type Message,
  ObjectRestarted,
  type ReadInfo,
  refusedAsleep,
  Retired,
  type TurnInfo,
} from "./events-state.ts"

export {
  fenceTotal,
  progressed,
  releaseTurn,
  retireObject,
  STUCK_MS,
  turnsNow,
  turnsReport,
  turnViolations,
  waitsForCommit,
  watchTurns,
} from "./events-diagnostics.ts"

export {
  building,
  handingOut,
  input,
  journalContext,
  type JournalWhere,
  now,
  random,
  randomBytes,
  uuid,
} from "./events-clock.ts"

export {
  away,
  awayE,
  holdingTimeoutE,
  idleE,
  pinTurn,
  STREAMED_BODY,
  tell,
  tellE,
  unyieldedFetch,
  yieldOnFetch,
} from "./events-effect.ts"

/** Each object database's instance (objectStarted): its storage is fenced by that instance's turn. */
const dbs = new WeakMap<RawDb, Gen>()

/** How many of a line /_ops/turns lists. */
const LINE_SHOWN = 5

const logged = new Map<string, { at: number; since: number }>()

configureDiagnostics(LINE_SHOWN, logged)

let ids = 0

const finish = (rt: Rt, ok: boolean, value: unknown) => {
  const retired = rt.gen.box.retired

  deliver(step(rt, () => T.end(rt.gen.box, rt.e.id), noNotes))
  rt.caller = undefined
  turnEnded(rt)

  // An event forcibly abandoned by a restart didn't finish: omitting its `end` record lets replay (--hangs) see it as stuck.
  if (!retired) getJournal()?.ended?.({ actorId: rt.actorId, event: rt.e.id, ok, value })
}

// ---- events ----

export const onFlush = (actorId: string, flush: () => Promise<void>) => {
  flushes.set(actorId, flush)
}

/**
 * The object `actorId` has a new instance (actor.ts, as it starts it): a mailbox of its own, and `db`'s storage fenced by it. Until
 * `ready` settles it is being built (its constructor's storage needs no turn: nothing else can run on it yet). When `stopped`
 * aborts (it was put to sleep), the mailbox retires: queued events are refused, events under way go on holding nothing.
 */
export const objectStarted = (
  actorId: string,
  db: RawDb,
  ready: Promise<unknown>,
  stopped: AbortSignal,
) => {
  const old = gens.get(actorId)

  if (old !== undefined && !old.box.retired) retireGen(old)

  const gen = newGen(actorId)

  gen.building = true
  gens.set(actorId, gen)
  dbs.set(db, gen)

  const built = () => {
    gen.building = false
  }

  ready.then(built, built)

  const stop = () => {
    if (!gen.box.retired) retireGen(gen)
  }

  if (stopped.aborted) stop()
  else stopped.addEventListener("abort", stop, { once: true })
}

const retireGen = (gen: Gen) => {
  const busy = gen.box.ents.size

  deliver(T.retire(gen.box))

  if (busy > 0)
    say(
      "warn",
      `turns: ${gen.actorId}: stopped with ${busy} events under way; queued ones are refused (retired)`,
      { actor: gen.actorId },
    )
}

const NO_CHAIN: ReadonlyArray<number> = []

const chainOf = (rt: Rt | undefined): ReadonlyArray<number> => {
  // Most events are waited for by no event's away block (a request, an alarm): no chain to walk.
  if (rt === undefined) return NO_CHAIN

  const chain: Array<number> = []

  for (
    let at: Rt | undefined = rt;
    at !== undefined && !at.ended && chain.length < 64;
    at = at.caller
  )
    chain.push(at.e.id)

  return chain
}

/**
 * Whether events of the object are under way, asked from outside its turn: one holding it, or one in line for it. A commit is worth
 * delaying a moment to share only then.
 */
export const othersUnderWay = (actorId: string) => {
  const gen = gens.get(actorId)

  return gen !== undefined && (gen.box.queue.length > 0 || gen.box.holder !== undefined)
}

/** Resolves true once the object's events under way have ended, or false after `ms` (an object put to sleep lets them finish first). */
export const eventsEnded = async (actorId: string, ms: number): Promise<boolean> => {
  const gen = gens.get(actorId)

  if (gen === undefined || gen.under === 0) return true

  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    return await Promise.race([
      new Promise<boolean>((resolve) => gen.ended.push(() => resolve(true))),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Whether any event of the object is under way: holding its turn, in line for it, or waiting outside with it given up. */
export const eventsUnderWay = (actorId: string) => {
  const gen = gens.get(actorId)

  return (
    gen !== undefined &&
    !gen.box.retired &&
    (gen.under > 0 || gen.box.queue.length > 0 || gen.box.holder !== undefined)
  )
}

const SLOW_TURN_MS = 1000

const SLOW_EVENT_MS = 5000

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

/** Run `f` as one event of the object `actorId` (`cls`/`name`): in its place in the object's mailbox. */
export const event = async <A>(
  actorId: string,
  cls: string,
  name: string,
  f: () => Promise<A>,
  caller?: string,
  what = `${cls} event`,
  message?: Message,
): Promise<A> => {
  const admitted = getJournal()?.admit?.({ actorId, what, message })

  if (admitted !== undefined) await admitted

  const gen = genOf(actorId)

  gen.under++

  try {
    return await turn(gen, cls, name, f, caller, what, message)
  } finally {
    gen.under--

    if (gen.under === 0 && gen.ended.length > 0)
      for (const resolve of gen.ended.splice(0)) resolve()
  }
}

const turn = async <A>(
  gen: Gen,
  cls: string,
  name: string,
  f: () => Promise<A>,
  caller: string | undefined,
  what: string,
  message: Message | undefined,
): Promise<A> => {
  const from = als.getStore()
  const waitedFor = from?.waits === true ? from.rt : undefined
  const rt = new Rt(new Ent(++ids, "event"), gen, cls, name, what, waitedFor, message)
  const ahead = gen.box.queue.length

  rt.e.rt = rt
  rt.span = caller

  const asked = rt.since

  const notes = step(
    rt,
    () => T.submit(gen.box, rt.e, chainOf(waitedFor)),
    (): ReadonlyArray<T.Note> => [{ t: "refuse", e: rt.e, why: "cycle" }],
  )

  const granted = waitTurn(rt)

  deliver(notes)
  await granted

  // Granted: `since` is when (deliver).
  const waited = rt.since - asked

  if (waited > SLOW_TURN_MS) {
    slowIncident(gen.actorId, waited)
    say(
      "warn",
      `slow: ${cls}/${name} waited ${seconds(waited)} for its turn (${ahead} events ahead of it)`,
      { actor: `${cls}/${name}`, ms: Math.round(waited) },
      spanOfWire(caller),
    )
  }

  const started = rt.since
  let ok = false
  let value: unknown = undefined

  gen.running.add(rt)

  try {
    // The object can restart under it (`retireObject`): then its caller is answered at once, and its code, which nothing can stop,
    // runs on to nothing (its writes are refused, its outbound calls are refused, its turn is gone).
    const done = await new Promise<A>((resolve, reject) => {
      rt.abandon = reject
      als.run(ctxOf(rt, "turn", rt.e.gen, false), f).then(resolve, reject)
    })

    ok = true
    value = done

    return done
  } catch (error) {
    value = error

    throw error
  } finally {
    gen.running.delete(rt)
    rt.abandon = nothing
    finish(rt, ok, value)

    const took = performance.now() - started - rt.away

    if (took > SLOW_EVENT_MS) {
      slowIncident(gen.actorId, took)
      say(
        "warn",
        `slow: ${cls}/${name} held its turn for ${seconds(took)} (${seconds(rt.away)} more away); others wait for it`,
        { actor: `${cls}/${name}`, ms: Math.round(took) },
        spanOfWire(caller),
      )
    }
  }
}

/**
 * A callback into the object from outside (the sandbox's db calls): inline in its event's turn when it holds it, else its own. One
 * that comes after its event ended, or from an away block a timeout gave up on, is refused.
 */
export const reenter = <A extends ReadonlyArray<unknown>, R>(
  callback: (...args: A) => Promise<R>,
): ((...args: A) => Promise<R>) => {
  const ctx = als.getStore()

  if (ctx === undefined) return callback

  const parent = ctx.rt
  // Handed out by code a timeout gave up on: never its event's current generation (a stale callback).
  const handed = ctx.abandoned ? -1 : ctx.where === "away" ? ctx.gen : undefined
  // The away block that handed it out: its place in the journal.
  const awayIndex = parent.aways - 1

  return async (...args) => {
    const rt = new Rt(
      new Ent(++ids, "callback"),
      parent.gen,
      parent.cls,
      parent.name,
      `${parent.what} (a callback)`,
      parent,
      { kind: "callback", args },
    )

    const called = step(
      rt,
      () => T.callback(parent.gen.box, parent.e.id, handed, rt.e),
      (): T.Called => ({ how: "refused", why: "retired" }),
    )

    const hook = getJournal()?.callback
    const place = { away: awayIndex, index: parent.callbackIndex++ }

    // No journal: the callback itself, with no extra await (the simulator's schedules count ticks).
    const run =
      hook === undefined
        ? () => callback(...args)
        : async () =>
            // SAFETY: the journal's callback hook answers what `run` answered (the callback's value), or a recorded one.
            (await hook(
              {
                actorId: parent.actorId,
                parent: parent.e.id,
                ...place,
                inline: called.how === "inline",
                event: called.how === "inline" ? undefined : rt.e.id,
                late: parent.ended,
              },
              args,
              async () => await callback(...args),
            )) as R

    if (called.how === "inline")
      return await als.run(ctxOf(parent, "turn", parent.e.gen, false), run)

    if (called.how === "refused")
      throw called.why === "retired"
        ? refusal(rt, "retired")
        : new Error(`${rt.what} came after its event ended (${called.why}): refused`)

    rt.place = place
    rt.e.rt = rt

    const granted = waitTurn(rt)

    deliver(called.notes)
    await granted

    let ok = false
    let value: unknown = undefined

    parent.gen.running.add(rt)

    try {
      const done = await new Promise<R>((resolve, reject) => {
        rt.abandon = reject
        als.run(ctxOf(rt, "turn", rt.e.gen, false), run).then(resolve, reject)
      })

      ok = true
      value = done

      return done
    } catch (error) {
      value = error

      throw error
    } finally {
      parent.gen.running.delete(rt)
      rt.abandon = nothing
      finish(rt, ok, value)
    }
  }
}

// ---- the storage fence ----

/** Why storage was refused: the table's reasons, and code a timeout gave up on (the runtime knows that one, not the table). */
type Trip = T.FenceTrip | "abandoned"

export class StorageFenceError extends Error {
  constructor(
    readonly kind: Trip,
    readonly at: string,
  ) {
    super(
      `storage refused (${kind}) at ${at}: only an event holding its object's turn may use its storage (move the work into the turn, or make it an event of its own with ObjectState.ownEvent)`,
    )
  }
}

/**
 * Storage of the object whose database is `db` is used (`op`: sql.exec, kv.put, a job...): fine when the event asking holds that
 * object's turn, or the object is being built. Otherwise refused (thrown), counted with its callsite and logged.
 */
export const storageFence = (db: RawDb, op: string) => {
  const gen = dbs.get(db)

  if (gen?.building === true) return

  const ctx = als.getStore()

  const trip: Trip | undefined =
    ctx?.abandoned === true
      ? "abandoned"
      : T.fence(
          gen?.box,
          ctx === undefined
            ? undefined
            : { box: ctx.rt.gen.box, id: ctx.rt.e.id, where: ctx.where },
        )

  if (trip === undefined) return

  const where = callsite(ctx?.rt)
  const actor = gen?.actorId ?? ctx?.rt.actorId ?? "?"

  count(fenced, `${trip} ${op} @ ${where}`, actor)
  alarm(actor, `storage-${trip}`, `storage (${op}) refused: ${trip}, at ${where}`)

  throw new StorageFenceError(trip, where)
}
