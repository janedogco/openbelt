// One event at a time per object. A Durable Object handles a request, a call, an alarm or a socket message to its end before the
// next begins, except while it waits on something outside itself (another object, a function's sandbox, the network): there another
// event may run. Calls into an object arrive side by side; this keeps the rule, because OpenBelt's code assumes it (a
// read-modify-write in one event can't be torn by another).
//
// An event holds the object's lock. `outside` gives it up for the length of a wait, and takes it back after. A callback from the
// sandbox into the object (a function's db call) runs as part of the event that started the sandbox: `reenter`.
//
// The lock knows which event holds it, and checks its own rules as it goes (`violated`): three bugs of this code each stopped an
// object for good in a way nobody saw until people did. A broken rule is an error line with the object's turns, a metric, and a
// count scripts/turns-fuzz.ts reads; and where a safe way on exists, the lock takes it instead of hanging.
import { AsyncLocalStorage } from "node:async_hooks"
import { recordTurnViolation, recordTurnWait } from "./metrics.ts"
import { say, spanOfWire } from "./observe.ts"

type Entry = {
  /** Called with true when the turn is handed to `owner`; false when its own event turned out to hold it already. */
  readonly resolve: (handed: boolean) => void
  readonly owner: Held
  readonly who: string
  readonly at: number
}

class Lock {
  #queue: Array<Entry> = []

  /** The event (or callback) that has the turn: only it may give the turn up. */
  holder: Held | undefined

  /** Who has the turn (what its event is), and since when: /_ops/turns. */
  owner: { who: string; at: number } | undefined

  /** A check of the holder is due (`audit`). */
  checking = false

  constructor(readonly actorId: string) {}

  /** Whether an event has the turn now. */
  get held() {
    return this.holder !== undefined
  }

  /** Events waiting for their turn. */
  get queued() {
    return this.#queue.length
  }

  /** The first few in line, oldest first. */
  line(count: number) {
    return this.#queue.slice(0, count).map(({ who, at }) => ({ who, at }))
  }

  /**
   * Resolves true once `owner` has the turn. False, at once, when `owner` holds it already: standing in line for a turn its own event
   * holds can only wait forever (the event waits for the wait that waits for the event: prod, 2026-11-22), and the event is one
   * holder, so its wait may go on in the turn it has.
   */
  async acquire(owner: Held, who: string): Promise<boolean> {
    const holder = this.holder

    if (holder === undefined) {
      this.holder = owner
      this.owner = { who, at: Date.now() }

      return true
    }

    if (holder === owner) {
      violated(this, "self-wait", `${who} went in line for a turn its own event holds; it goes on`)

      return false
    }

    if (suspect(holder)) audit(this)

    if (waitsFor(owner, holder)) {
      violated(
        this,
        "cycle",
        `${who} went in line behind ${holder.what}, which waits for it: neither can end`,
      )

      // A transaction keeps its turn to its end, and it waits for this: a call that would never be answered fails instead.
      if (holder.pinned > 0)
        throw new Error(
          `${who} would wait forever for ${this.actorId}: ${holder.what} holds its turn in a transaction and waits for this call`,
        )
    }

    owner.queued++

    return await new Promise((resolve) => this.#queue.push({ resolve, owner, who, at: Date.now() }))
  }

  /** `by` gives the turn up: to the first in line, or to nobody. Only the holder can; anyone else is a bug, refused. */
  release(by: Held) {
    if (this.holder !== by) {
      violated(
        this,
        "foreign release",
        `${by.what} gave up a turn ${this.holder?.what ?? "nobody"} holds; refused`,
      )

      return
    }

    const next = this.#queue.shift()

    if (next === undefined) {
      this.holder = undefined
      this.owner = undefined

      return
    }

    next.owner.queued--
    this.holder = next.owner
    this.owner = { who: next.who, at: Date.now() }
    next.resolve(true)

    // Its event stood in line twice: the other place in line is the same holder's, and shares the turn it was just handed.
    if (next.owner.queued > 0) {
      violated(this, "self-wait", `${next.who} has the turn and stands in line for it again`)
      this.#share(next.owner)
    }

    if (suspect(next.owner)) audit(this)
  }

  #share(owner: Held) {
    const own = this.#queue.filter((entry) => entry.owner === owner)

    this.#queue = this.#queue.filter((entry) => entry.owner !== owner)
    owner.queued = 0

    for (const entry of own) entry.resolve(false)
  }
}

/** The lock as one event (or callback) holds it: `held.lock.release()` gives up that holder's turn, and no one else's. */
class Turn {
  constructor(
    readonly of: Lock,
    readonly owner: Held,
  ) {}

  get holder() {
    return this.of.holder
  }

  acquire(who: string) {
    return this.of.acquire(this.owner, who)
  }

  release() {
    this.of.release(this.owner)
  }
}

/**
 * An object that makes its callers wait is the first thing to look for when something is slow, and nothing else says so: an event
 * that waited this long for its object's turn, and one that held the turn this long (its waits on the outside don't count: it
 * gives the turn up for those).
 */
const SLOW_TURN_MS = 1000

const SLOW_EVENT_MS = 5000

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

/** The event running here: which object, and whether it has given its turn up while it waits. */
class Held {
  readonly lock: Turn

  began = Date.now()

  /** Waits in flight that have given the turn up: the first gives it up, the last takes it back. */
  waiting = 0

  /** Whether the event has the turn right now. */
  holding = false

  pinned = 0

  /** The event is over: a fiber it forked, or a wait it abandoned, that outlived it holds nothing and takes nothing. */
  ended = false

  /** Milliseconds it has spent outside, without the turn, so far; and since when, while it is. */
  away = 0

  awaySince = 0

  /** The event standing in line to take its turn back: its other waits that end meanwhile wait for that, not in line again. */
  takingBack: Promise<void> | undefined = undefined

  /** Its places in line right now: more than one is the bug `acquire` and `release` look for. */
  queued = 0

  /**
   * Bumped when the event takes its turn back while waits are still out (`reclaimTurn`: a timeout gave up on them): their late
   * returns belong to an older generation and give nothing back and take nothing.
   */
  generation = 0

  constructor(
    lock: Lock,
    readonly cls: string,
    readonly name: string,
    /** What the event is (`AppDO.disconnect`, `GET /`), for /_ops/turns. */
    readonly what: string,
    /**
     * The event that waits for this one, in this process: the one whose wait started it (callOwned's call), or whose callback it is.
     * Whom a cycle runs through. An event merely started from another's code (a socket's close, fired and forgotten) has none.
     */
    readonly caller: Held | undefined,
  ) {
    this.lock = new Turn(lock, this)
  }

  get actorId() {
    return this.lock.of.actorId
  }
}

/**
 * Whether `holder` is one of the events `owner` runs for: then `owner` waiting for it waits for itself. An event that ended waits for
 * nobody (a wait it abandoned made the call), so the chain stops there.
 */
const waitsFor = (owner: Held, holder: Held) => {
  for (let up = owner.caller; up !== undefined && !up.ended; up = up.caller)
    if (up === holder) return true

  return false
}

type Violation =
  | "self-wait"
  | "foreign release"
  | "lost turn"
  | "held while waiting"
  | "cycle"
  | "turnless callback"
  | "pin left"

const violations = new Map<Violation, number>()

/** What events.ts found broken in its own turn-keeping since the process started, by kind: scripts/turns-fuzz.ts fails on any. */
export const turnViolations = (): Readonly<Record<string, number>> => Object.fromEntries(violations)

/** At most one line per object and kind this often; the metric counts every one. A bug on a hot path logged 14,346 lines in 20 s. */
const VIOLATION_LOG_MS = 60_000

const violationLogged = new Map<string, { at: number; since: number }>()

const violated = (lock: Lock, kind: Violation, text: string) => {
  violations.set(kind, (violations.get(kind) ?? 0) + 1)
  recordTurnViolation(kind)

  const key = `${lock.actorId} ${kind}`
  const last = violationLogged.get(key)
  const now = Date.now()

  if (last !== undefined && now - last.at < VIOLATION_LOG_MS) {
    last.since++

    return
  }

  violationLogged.set(key, { at: now, since: 0 })
  say(
    "error",
    `turns: ${lock.actorId}: ${text} (${kind})${last === undefined || last.since === 0 ? "" : `; ${last.since} more since the last line`}`,
    { actor: lock.actorId, kind, turns: turnsNow().filter((t) => t.actorId === lock.actorId) },
  )
}

/** A holder that ended, or has waits out: on the right path it gives its turn on within microtasks, so `audit` looks again then. */
const suspect = (held: Held) => held.ended || held.waiting > 0

/**
 * Whether the holder keeps a turn it should have given up, checked once the microtasks under way have run (a take-back handed the
 * turn of an event that ended gives it on in one): the holder ended, or it has a wait out (the first wait gives the turn up). Either way nobody else would ever get the turn, so it goes to the next in line.
 */
const audit = (lock: Lock) => {
  if (lock.checking) return

  lock.checking = true

  setImmediate(() => {
    lock.checking = false

    const holder = lock.holder

    if (holder === undefined) return

    if (holder.ended) {
      violated(
        lock,
        "lost turn",
        `${holder.what} ended holding its turn; given to the next in line`,
      )
      lock.release(holder)
    } else if (holder.holding && holder.waiting > 0) {
      violated(
        lock,
        "held while waiting",
        `${holder.what} kept its turn while it waits outside; taken`,
      )
      holder.holding = false
      holder.awaySince = performance.now()
      lock.release(holder)
    }
  })
}

const als = new AsyncLocalStorage<Held>()

/** What makes an object's writes so far durable, by object (set once its actor is up). */
const flushes = new Map<string, () => Promise<void>>()

export const onFlush = (actorId: string, flush: () => Promise<void>) => {
  flushes.set(actorId, flush)
}

const locks = new Map<string, Lock>()

/**
 * Whether events of the object are under way, asked from outside its turn: one holding it, or one in line for it. A commit is worth
 * delaying a moment to share only then; alone, it goes at once.
 */
export const othersUnderWay = (actorId: string) => {
  const lock = locks.get(actorId)

  if (lock === undefined) return false

  return lock.queued > 0 || lock.held
}

/** The event running in this async context, if any. */
export const current = (): Held | undefined => als.getStore()

/** Each object's events under way (queued, running or waiting outside), and who waits for them to end. */
const underWay = new Map<string, { count: number; ended: Array<() => void> }>()

/**
 * Resolves once the object's events under way have ended, or after `ms`. An object put to sleep (a deploy's other slot taking it
 * over, or a process stopping) lets them finish first: closing it mid-event cut an agent's call_function off with "-32603 Internal
 * error", every swap.
 */
export const eventsEnded = async (actorId: string, ms: number) => {
  const under = underWay.get(actorId)

  if (under === undefined) return

  await Promise.race([new Promise<void>((resolve) => under.ended.push(resolve)), Bun.sleep(ms)])
}

/**
 * Run `f` as one event of the object `actorId` (`cls`/`name`): after the one before it, and before the one after. `caller`: the span
 * of whoever asked (`traceId:spanId`), the trace a slow turn's line belongs to.
 */
export const event = async <T>(
  actorId: string,
  cls: string,
  name: string,
  f: () => Promise<T>,
  caller?: string,
  what = `${cls} event`,
): Promise<T> => {
  const under = underWay.get(actorId) ?? { count: 0, ended: [] }

  under.count++
  underWay.set(actorId, under)

  try {
    return await turn(actorId, cls, name, f, caller, what)
  } finally {
    under.count--

    if (under.count === 0) {
      underWay.delete(actorId)

      for (const resolve of under.ended) resolve()
    }
  }
}

const lockOf = (actorId: string) => {
  const found = locks.get(actorId)

  if (found !== undefined) return found

  const made = new Lock(actorId)

  locks.set(actorId, made)

  return made
}

const turn = async <T>(
  actorId: string,
  cls: string,
  name: string,
  f: () => Promise<T>,
  caller: string | undefined,
  what: string,
): Promise<T> => {
  const held = new Held(lockOf(actorId), cls, name, what, calling)
  const lock = held.lock

  const asked = performance.now()
  const ahead = lock.of.queued

  await lock.acquire(what)

  const started = performance.now()

  recordTurnWait(started - asked)

  if (started - asked > SLOW_TURN_MS) {
    say(
      "warn",
      `slow: ${cls}/${name} waited ${seconds(started - asked)} for its turn (${ahead} events ahead of it)`,
      {
        actor: `${cls}/${name}`,
        ms: Math.round(started - asked),
      },
      spanOfWire(caller),
    )
  }

  held.began = Date.now()
  held.holding = true
  running.add(held)

  try {
    return await als.run(held, f)
  } finally {
    held.ended = true
    running.delete(held)

    const took = performance.now() - started - held.away

    if (took > SLOW_EVENT_MS) {
      say(
        "warn",
        `slow: ${cls}/${name} held its turn for ${seconds(took)} (${seconds(held.away)} more waiting outside); others wait for it`,
        { actor: `${cls}/${name}`, ms: Math.round(took) },
        spanOfWire(caller),
      )
    }

    // An event that ended while it was waiting (the wait was abandoned: a timeout) has already given the turn up.
    if (held.holding) {
      held.holding = false
      lock.release()
    }

    if (lock.holder === held) audit(lock.of)

    if (held.pinned > 0)
      violated(
        lock.of,
        "pin left",
        `${what} ended with ${held.pinned} transactions pinning its turn`,
      )
  }
}

/** Every event under way in this process (between its turn's start and its end, holding the turn or waiting outside). */
const running = new Set<Held>()

/**
 * Each object of this process with an event under way or in line: who has its turn and since when, its events under way (holding,
 * waiting outside, pinned) and the first in line: /_ops/turns. A stuck object is one whose line grows while the same event keeps its
 * turn (prod's, 2026-11-22: the owner and the first in line were one event, taking its turn back twice).
 */
export const turnsNow = () => {
  const now = Date.now()
  const events = new Map<string, Array<Held>>()

  for (const held of running) events.set(held.actorId, [...(events.get(held.actorId) ?? []), held])

  return [...locks]
    .flatMap(([actorId, lock]) =>
      lock.held || lock.queued > 0 || events.has(actorId)
        ? [
            {
              actorId,
              owner:
                lock.owner === undefined ? null : { who: lock.owner.who, ms: now - lock.owner.at },
              queued: lock.queued,
              // The holder's own places in line, anywhere in it: above 0, it waits for itself (2026-11-22's shape, 280 deep).
              ownerInLine: lock.holder?.queued ?? 0,
              line: lock.line(5).map(({ who, at }) => ({ who, ms: now - at })),
              events: (events.get(actorId) ?? []).map((h) => ({
                what: h.what,
                ms: now - h.began,
                holding: h.holding,
                waiting: h.waiting,
                pinned: h.pinned,
              })),
            },
          ]
        : [],
    )
    .toSorted((a, b) => b.queued - a.queued)
}

/**
 * Break glass (POST /_ops/turns/release): give the object's turn to the next in line, whoever holds it, for an object stuck in a way
 * the lock's own checks don't see. Putting the object to sleep doesn't: its lock outlives it. The holder, if it ever runs on,
 * believes it still has the turn. Answers who held it, or undefined when nobody in this process did.
 */
export const releaseTurn = (actorId: string) => {
  const lock = locks.get(actorId)
  const holder = lock?.holder

  if (lock === undefined || holder === undefined) return undefined

  say("warn", `turns: ${actorId}: ${holder.what}'s turn taken by hand, ${lock.queued} in line`, {
    actor: actorId,
    turns: turnsNow().filter((t) => t.actorId === actorId),
  })
  holder.holding = false
  lock.release(holder)

  return holder.what
}

export const pinTurn = (): (() => void) => {
  const held = als.getStore()

  if (held === undefined || held.ended) return () => undefined

  held.pinned++

  return () => {
    held.pinned--
  }
}

/** Give the event's turn up while it waits; the function returned takes it back. Nothing to give up outside an event. */
export const yieldTurn = (): (() => Promise<void>) | undefined => {
  const held = als.getStore()

  if (held === undefined || held.ended || held.pinned > 0) return undefined

  if (held.waiting++ === 0 && held.holding) {
    held.holding = false
    held.awaySince = performance.now()
    held.lock.release()
  }

  const generation = held.generation

  return async () => {
    // A wait the event gave up on (reclaimTurn): the event has its turn back already and doesn't count this one.
    if (generation !== held.generation) return

    if (--held.waiting !== 0 || held.ended) return

    // Once in line per event. Another wait that began and ended while this one stood in line (calls made side by side: WorkspaceDO's
    // disconnect fan-out, 8 at a time) went in line again behind it; this one then took the turn, and that one waited for a turn its
    // own event held, while the event waited for it: the object answered no one again (prod, 2026-11-22: a sign-out, 40 apps).
    held.takingBack ??= takeBack(held)

    await held.takingBack
  }
}

const takeBack = async (held: Held) => {
  try {
    // The event has its turn already (the lock found the bug and said so): nothing to take back.
    if (!(await held.lock.acquire(`${held.what} (taking its turn back)`))) return

    // The event ended while this waited in line (a timeout abandoned the wait, and its end gave nothing back since it held
    // nothing): the turn it was just handed is nobody's, so it goes on to the next. Kept, it was held forever: every later event of
    // the object waited until its caller gave up (a 100-run call tree on a slow machine, 293 s).
    //
    // Or another wait of the same event began while this one stood in line (calls made side by side, one back before the other
    // left): that one gave nothing up, since the event held nothing, and takes the turn back itself when it ends. Kept here, the
    // event held its turn while that wait was out, and the wait's own return queued for a turn its event already held: the object
    // stopped for good (on local files, whose answers come fast enough to land in that window, 8 deploys at once over one MCP
    // session stalled within seconds).
    if (held.ended || held.waiting > 0) {
      held.lock.release()

      return
    }

    held.holding = true
    held.away += performance.now() - held.awaySince
  } finally {
    held.takingBack = undefined
  }
}

/**
 * Take the event's turn back now, whatever waits are still out: for code that gave up on a wait (a timeout around a call made with
 * `outside`). The wait goes on by itself, and its return later takes nothing. Without this, the event went on WITHOUT its turn while
 * the abandoned wait was out, beside another event of its object: a read-modify-write torn (found by scripts/sim, 2026-11-22).
 * `holdingTimeout` (wait.ts) is the way to use it.
 */
export const reclaimTurn = async () => {
  const held = als.getStore()

  if (held === undefined || held.ended || held.pinned > 0) return

  // Until it holds its turn: a wait that began while this stood in line made the take-back give the turn on (it would have been held
  // while a wait was out), so that wait is given up on too, and the event goes in line again.
  while (!held.holding && !held.ended) {
    if (held.takingBack !== undefined) await held.takingBack

    if (held.holding || held.ended) return

    held.generation++
    held.waiting = 0
    held.takingBack ??= takeBack(held)

    await held.takingBack
  }
}

/**
 * Wait on something outside the object without keeping its turn. What the event wrote so far is durable first: whatever the wait
 * sends (a request, a call to another object) is something the world may act on, and a crash mid-wait must not lose the record that
 * it was sent.
 */
export const outside = async <T>(f: () => Promise<T>): Promise<T> => {
  const held = als.getStore()

  if (held !== undefined && !held.ended) await flushes.get(held.actorId)?.()

  const back = yieldTurn()

  try {
    // An event `f` starts before it first awaits (callOwned's callHere) is one this event waits for: its `caller`.
    calling = held

    const waited = f()

    calling = undefined

    return await waited
  } finally {
    calling = undefined
    await back?.()
  }
}

/** The event whose wait is starting right now (synchronously, in `outside`): the caller of an event that begins meanwhile. */
let calling: Held | undefined = undefined

/** Run `f` in a turn of its own on the event's object, as part of the event (a callback while the event waits outside). */
const inTurnOf = async <R>(held: Held, f: () => Promise<R>): Promise<R> => {
  const inner = new Held(held.lock.of, held.cls, held.name, `${held.what} (a callback)`, held)

  await inner.lock.acquire(inner.what)
  inner.holding = true

  // Its own turn-keeping state: a wait inside the callback gives the turn up and takes it back like any other.
  try {
    return await als.run(inner, f)
  } finally {
    inner.ended = true

    if (inner.holding) {
      inner.holding = false
      inner.lock.release()
    }

    if (inner.lock.holder === inner) audit(inner.lock.of)
  }
}

/** A callback into the object from outside (the sandbox's db calls): it runs inside the event that handed it out, in its turn. */
export const reenter = <A extends ReadonlyArray<unknown>, R>(
  callback: (...args: A) => Promise<R>,
): ((...args: A) => Promise<R>) => {
  const held = als.getStore()

  if (held === undefined) return callback

  // Run where the event's turn is held, by the event or by a callback of it: anywhere else is a bug, and it waits for a turn of its own.
  const f = async (...args: A): Promise<R> => {
    const holder = held.lock.holder

    if (holder !== undefined && (holder === held || holder === als.getStore()))
      return await callback(...args)

    violated(
      held.lock.of,
      "turnless callback",
      `a callback of ${held.what} began while ${holder?.what ?? "nobody"} has the turn; it waits for its own`,
    )

    return await inTurnOf(held, () => callback(...args))
  }

  return async (...args) => {
    // The event still has its turn (it is not waiting): the callback is part of it.
    if (held.waiting === 0 && !held.ended) return await f(...args)

    return await inTurnOf(held, () => callback(...args))
  }
}
