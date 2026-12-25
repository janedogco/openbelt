// Local Durable Object lifecycle: instance construction, alarms, idle sleep, stuck-actor restart, and retirement.
import { join as joinPath } from "node:path"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { machineCapture } from "./actor-inspect.ts"
import { fromPeers, sleepInPeers } from "./actor-peers.ts"
import {
  type ActorContext,
  arm,
  closeFence,
  closePages,
  durable,
  execute,
  type Fence,
  fenced,
  makeFence,
  fire,
  hostNamespace,
  HostStopping,
  type Instance,
  instances,
  isHostStopping,
  isReplaying,
  live,
  type LocalObject,
  localObjects,
  nameOf,
  outputGate,
  retireHere,
  settle,
  starting,
} from "./actor-state.ts"
import { advanceWakes, nextWakeAt, updateWake } from "./actor-wakes.ts"
import { Browser, browser } from "./browser.ts"
import { clockOffset, logicalNow, setClockOffset, virtualClockEnabled, wallNow } from "./clock.ts"
import {
  building,
  event,
  eventsEnded,
  eventsUnderWay,
  ObjectRestarted,
  objectStarted,
  onFlush,
  refusedAsleep,
  retireObject,
  turnsNow,
} from "./events.ts"
import { Jobs, makeJobBook } from "./jobs.ts"
import { runtimeIncident, windowSink } from "./journal-window.ts"
import { journaling, journalObject } from "./journal.ts"
import { closeLocal, dataDir, openLocal } from "./localdb.ts"
import { recordObjectRestart } from "./metrics.ts"
import { objectFileId } from "./object-id.ts"
import { implOf } from "./object.ts"
import { observed, say } from "./observe.ts"
import { loader, WorkerLoader } from "./sandbox.ts"
import { positive } from "./settings.ts"
import { gateSocket, type Socket } from "./socket.ts"
import { commit, drained, type RawDb } from "./sql.ts"
import { DurableObjectState, type ObjectState } from "./state.ts"
import { HOLDING_TURN, HoldingTurn, makeStorage } from "./storage.ts"

/** How long an object with nothing to do stays in memory before it sleeps (its state is kept; the next call wakes it). */
const sleepMs = positive("OPENBELT_ACTOR_SLEEP_SECONDS", 600) * 1000

/** How long an object being put to sleep waits for its events under way, within the process's stop (shutdown.ts). */
const SLEEP_DRAIN_MS = 4000

/** How long a restart waits for the old instance's scope to close (its finalizers may wait on what is stuck). */
const RESTART_CLOSE_MS = 2000

/** Restarts of one object within RESTART_WINDOW_MS past which it isn't restarted again: it is broken, and a person looks. */
const MAX_RESTARTS = positive("OPENBELT_MAX_RESTARTS", 3)

const RESTART_WINDOW_MS = 10 * 60_000

const restartsOf = new Map<string, Array<number>>()

export const instanceOf = (c: ActorContext, cls: string): Promise<Instance> => {
  const existing = instances.get(c.actorId)

  if (existing !== undefined) return existing

  // A caller that found the object before it began to sleep (callOwned's ensureLocal, then this): its next instance, not a second
  // one on the context and file being put to sleep. Started here, it ran beside the old one's events still under way (a new
  // instance retires the old mailbox: scripts/sim, sim:fleet seed 353410951).
  const name = c.key[1] ?? ""
  const local = localObjects.get(nameOf(cls, name))

  if (c.abortSignal.aborted || (local?.ctx === c && local.sleeping !== undefined))
    return ensureLocal(cls, name).then(async (next) => {
      // The same context again would ask again, forever, in microtasks alone: timers starved (a stop's deadline among them).
      if (next.ctx === c) throw new Error(`${nameOf(cls, name)} is closed and no next one started`)

      return await instanceOf(next.ctx, cls)
    })

  const began = performance.now()

  // Recorded, its start-up is its own (its reads and waits aren't those of whoever woke it).
  const made =
    journaling() || isReplaying()
      ? building(c.actorId, async () => await start(c, cls))
      : start(c, cls)

  objectStarted(c.actorId, c.db, made, c.abortSignal)
  onFlush(c.actorId, async () => await durable(c))
  instances.set(c.actorId, made)
  made.then(
    () => {
      say("info", `actor: ${nameOf(cls, c.key[1] ?? "")} awake`, {
        actor: nameOf(cls, c.key[1] ?? ""),
        ms: Math.round(performance.now() - began),
      })

      return undefined
    },
    (error: unknown) => {
      instances.delete(c.actorId)
      say("error", `actor: ${nameOf(cls, c.key[1] ?? "")} failed to start`, {
        actor: nameOf(cls, c.key[1] ?? ""),
        cause: error instanceof Error ? (error.stack ?? error.message) : String(error),
      })

      return undefined
    },
  )

  return made
}

const start = async (c: ActorContext, cls: string): Promise<Instance> => {
  const impl = implOf(cls)

  if (impl === undefined) throw new Error(`no Durable Object class "${cls}" is declared here`)

  const name = c.key[1] ?? ""
  // What start-up builds (an MCP server, say) lives as long as the object does.
  const scope = Scope.makeUnsafe()
  const book = await makeJobBook(c.db)
  const storage = await makeStorage(c.db)

  const sockets = new Set<Socket>()

  // Set while the object is built (an app's constructor sets it), before its instance exists: kept here and given to the instance.
  // Looked up from `live` instead, it was lost, and a page's "ping" got no "pong".
  let autoResponse: Instance["autoResponse"]
  let ephemeralHandler: Instance["ephemeralHandler"]

  const state: ObjectState = {
    cls,
    id: { toString: () => name },
    storage,
    getWebSockets: () => Effect.sync(() => [...sockets].filter((socket) => !socket.closed())),
    acceptWebSocket: (socket) =>
      Effect.sync(() => {
        gateSocket(socket, () => outputGate(c))
        sockets.add(socket)
      }),
    setWebSocketAutoResponse: (request, response) =>
      Effect.sync(() => {
        autoResponse = { request, response }

        const found = live.get(nameOf(cls, name))

        if (found !== undefined) found.autoResponse = autoResponse
      }),
    setWebSocketEphemeralHandler: (handler) =>
      Effect.sync(() => {
        ephemeralHandler = handler

        const found = live.get(nameOf(cls, name))

        if (found !== undefined) found.ephemeralHandler = ephemeralHandler
      }),
    ownEvent: (what, effect, delayMs = 0) =>
      Effect.sync(() => {
        setTimeout(() => ownEvent(c, cls, name, what, effect), delayMs)
      }),
  }

  const exit = await Effect.runPromiseExit(
    observed(Effect.flatten(impl)).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.provideService(DurableObjectState, state),
      Effect.provideService(Jobs, book.jobs),
      Effect.provideService(WorkerLoader, loader),
      Effect.provideService(Browser, browser),
      Effect.provideService(HoldingTurn, HOLDING_TURN),
    ),
  )

  if (Exit.isFailure(exit)) throw Cause.squash(exit.cause)

  const instance: Instance = {
    cls,
    name,
    members: exit.value,
    state,
    book,
    sockets,
    scope,
    autoResponse,
    ephemeralHandler,
    soon: undefined,
    ctx: c,
    stopping: false,
    restarted: false,
    pages: new Set(),
  }

  live.set(nameOf(cls, name), instance)

  // An object put to sleep any way (idle, /_ops/actors/sleep, the process stopping) leaves no entry behind with its database
  // closed: every call made here (callHere) would fail "Database is closed". Its abort signal fires on any stop.
  const retire = () => retireHere(instance)

  if (c.abortSignal.aborted) retire()
  else c.abortSignal.addEventListener("abort", retire, { once: true })

  // A wake-up for whatever jobs it already holds: they were booked before it slept or died.
  await arm(c, instance)

  return instance
}

/** An event the object sends itself (ObjectState.ownEvent), on the instance that sent it: none once that one sleeps. */
const ownEvent = (
  c: ActorContext,
  cls: string,
  name: string,
  what: string,
  effect: Effect.Effect<void, never, HoldingTurn>,
) => {
  const instance = live.get(nameOf(cls, name))

  if (instance === undefined || instance.ctx !== c || instance.stopping) return

  void event(
    c.actorId,
    cls,
    name,
    async () => {
      if (instance.stopping) return

      const exit = await execute(instance, effect.pipe(Effect.withSpan(`${cls}.${what}`)))

      await settle(c, instance)

      if (Exit.isFailure(exit))
        say("warn", `actor: ${nameOf(cls, name)}: its own event ${what} failed`, {
          actor: nameOf(cls, name),
          cause: Cause.pretty(exit.cause).slice(0, 500),
        })
    },
    undefined,
    `${cls} ${what}`,
    { kind: "own", method: what },
  ).catch(() => undefined)
}

/**
 * The object's alarm: started if it isn't, its due jobs run in its turn. One refused while this process stops didn't run, and its
 * wake-up row stays: the next process to start arms it, so it is due then (scripts/proofs/stress/shutdown-wakes.ts counts every one). One refused
 * because its object went to sleep under it, outside a stop, goes to the object's next instance: its timer is spent, so nothing else
 * would run its jobs until something woke the object.
 */
export const fireLocal = async (cls: string, name: string, refused = 0): Promise<void> => {
  try {
    const object = await ensureLocal(cls, name)

    object.used = logicalNow()

    if (await alarmHere(object, cls, name)) return

    if (refused < 3) return await fireLocal(cls, name, refused + 1)

    say(
      "error",
      `actor: ${nameOf(cls, name)} alarm not run: its object went to sleep under it 4 times`,
      {
        actor: nameOf(cls, name),
      },
    )
  } catch (error) {
    const id = objectFileId(cls, name)

    if (isHostStopping() && (error instanceof HostStopping || refusedAsleep(error, id)))
      return say(
        "info",
        `actor: ${nameOf(cls, name)} alarm not run: this process is stopping; it runs when OpenBelt starts again`,
        { actor: nameOf(cls, name) },
      )

    const again = refusedAsleep(error, id) && refused < 3

    say(
      "error",
      `actor: ${nameOf(cls, name)} alarm failed${again ? "; sent to its next instance" : ""}`,
      { cause: String(error).slice(0, 300) },
    )

    if (again) await fireLocal(cls, name, refused + 1)
  }
}

/**
 * The object's alarm, as one event: its due jobs run in its turn. False when the object went to sleep before the event had its turn:
 * its next instance is another event's (fireLocal sends the alarm there). Running the next instance's jobs from the old turn, the
 * fence refused each one's storage (stale-generation) and every job of the object waited out its 2-minute lease, 68 of 640 runs over
 * a minute late (scripts/proofs/stress/shutdown-wakes.ts --stop sleep).
 */
export const alarmHere = async (object: LocalObject, cls: string, name: string) =>
  await event(
    object.ctx.actorId,
    cls,
    name,
    async () => {
      // The instance's own context: a caller that found the object before it began to sleep gets its next one (instanceOf).
      const instance = await instanceAwake(object, cls)

      if (instance.ctx !== object.ctx) return false

      await fire(instance.ctx, instance)

      return true
    },
    undefined,
    `${cls} alarm`,
    { kind: "alarm" },
  )

const localContext = (
  cls: string,
  name: string,
  db: RawDb,
  abort: AbortController,
): ActorContext => {
  const key = nameOf(cls, name)

  return {
    actorId: objectFileId(cls, name),
    key: [cls, name],
    db,
    wake: (at) => updateWake(key, cls, name, at, fireLocal),
    keepAwake: async (promise) => {
      const object = localObjects.get(key)

      if (object !== undefined) object.active++

      try {
        return await promise
      } finally {
        if (object !== undefined) {
          object.active--
          object.used = logicalNow()
        }
      }
    },
    abortSignal: abort.signal,
  }
}

/**
 * The object's instance, never a new one for an object on its way to sleep: put to sleep while it started, its instance is gone
 * again, and one started for it now would outlive it, on a database about to be shut. The caller sends the event again to the next.
 */
export const instanceAwake = (object: LocalObject, cls: string): Promise<Instance> => {
  if (object.sleeping !== undefined) throw new ObjectRestarted(object.ctx.actorId, false)

  return instanceOf(object.ctx, cls)
}

/** The object in this process, started (its file opened, its code built) if it isn't. */
export const ensureLocal = async (cls: string, name: string): Promise<LocalObject> => {
  const key = nameOf(cls, name)
  const found = localObjects.get(key)

  if (found !== undefined && found.sleeping === undefined) {
    found.used = logicalNow()

    return found
  }

  if (found?.sleeping !== undefined) await found.sleeping

  // Started now, it would run on files the stop is closing (a wake-up's jobs ran there: "Database is closed").
  if (isHostStopping()) throw new HostStopping(key)

  const pending = starting.get(key)

  if (pending !== undefined) return await pending

  const made = (async () => {
    const id = objectFileId(cls, name)
    const ns = hostNamespace()
    const fence: Fence = makeFence()

    const recorded = journalObject(joinPath(dataDir(), ns, `${id}.sqlite`), id, cls, name)

    const db = fenced(id, await openLocal(ns, id, { cls, name }), fence)

    recorded?.opened(db)

    const abort = new AbortController()

    const object: LocalObject = {
      cls,
      name,
      ctx: localContext(cls, name, db, abort),
      abort,
      fence,
      active: 0,
      used: logicalNow(),
      sleeping: undefined,
      journal: recorded,
    }

    localObjects.set(key, object)

    // Not recorded: the same awaits as without a journal (a `finally` is two more ticks, and the simulator's schedules count them).
    if (recorded === undefined) await instanceOf(object.ctx, cls)
    else await instanceOf(object.ctx, cls).finally(() => recorded.built())

    return object
  })()

  starting.set(key, made)

  try {
    return await made
  } finally {
    starting.delete(key)
  }
}

/**
 * Restart a stuck object, as a supervisor restarts a crashed process: its state is its file, so a fresh instance from it is cheap.
 * Its events under way end (their callers are told), its old instance's statements are refused, what its open transaction held is
 * rolled back, its file closes and reopens, and the queued events whose code never began are sent again to the fresh instance.
 */
const restartLocal = (key: string, object: LocalObject, stallMs: number) => {
  const c = object.ctx

  if (object.sleeping !== undefined || !object.fence.open) return

  const now = wallNow()
  const recent = (restartsOf.get(c.actorId) ?? []).filter((at) => now - at < RESTART_WINDOW_MS)

  if (recent.length >= MAX_RESTARTS) {
    if (recent.length === MAX_RESTARTS) {
      recent.push(now)
      runtimeIncident("restart-refused", c.actorId, "turns: restart-refused")
      say(
        "error",
        `turns: ${c.actorId}: stuck again after ${MAX_RESTARTS} restarts in ${RESTART_WINDOW_MS / 60_000} min: not restarted; it is broken (drive turns release, or restart the process)`,
        { actor: c.actorId, turns: turnsNow().filter((t) => t.actorId === c.actorId) },
      )
      recordObjectRestart("refused")
    }

    restartsOf.set(c.actorId, recent)

    return
  }

  restartsOf.set(c.actorId, [...recent, now])

  const { retired, closing } = retireLocal(key, object)

  object.sleeping = closing.finally(() => {
    if (localObjects.get(key) === object) localObjects.delete(key)
  })

  // Capture a rolling-journal bundle for this restart (last: true bypasses the per-object gap so the restart itself is always captured).
  if (windowSink() !== undefined)
    void machineCapture({
      why: "turns: restarted",
      actors: [c.actorId],
      auto: true,
      last: true,
    }).catch((error: unknown) => {
      say("warn", `journal: capture after restart of ${c.actorId} failed: ${String(error)}`, {})
    })

  say(
    "error",
    `turns: ${c.actorId}: restarted: ${retired.holder ?? "nobody"} held its turn with ${retired.sentAgain + retired.failedInLine} in line and nothing moved for ${(stallMs / 1000).toFixed(1)} s; ${retired.ended.length} events under way failed, ${retired.sentAgain} in line sent again to the fresh object`,
    {
      actor: c.actorId,
      stallMs,
      ended: retired.ended,
      sentAgain: retired.sentAgain,
      failedInLine: retired.failedInLine,
      turns: retired.turns,
      ...(retired.span === undefined ? {} : { span: retired.span }),
    },
  )
  recordObjectRestart("restarted")
}

/**
 * End the object's instance now, with events still under way: its statements are refused from here on, its events end, and its
 * file closes (rolling back any open transaction). Answers what it ended, and the close promise.
 */
const retireLocal = (key: string, object: LocalObject) => {
  const c = object.ctx

  // All at once, before anything awaits: a caller told to send again must find the old object gone (ensureLocal waits for `sleeping`).
  closeFence(object.fence)

  const instance = live.get(key)

  if (instance !== undefined) {
    instance.restarted = true
    instance.stopping = true
    live.delete(key)
    closePages(instance)
  }

  const gone = instances.get(c.actorId)

  instances.delete(c.actorId)

  const retired = retireObject(c.actorId)

  const closing = (async () => {
    const old = await gone?.catch(() => undefined)

    if (old !== undefined)
      await Promise.race([
        Effect.runPromise(
          Scope.close(old.scope, Exit.die(new ObjectRestarted(c.actorId, true))),
        ).catch(() => undefined),
        Bun.sleep(RESTART_CLOSE_MS),
      ])

    object.abort.abort()
    // Closing rolls back any open transaction: the stuck event's unfinished writes and those of answers waiting for commit.
    await closeLocal(c.actorId, object.cls)
    object.journal?.ended()
  })()

  return { retired, closing }
}

/** The watchdog's answer to a stuck object: restart it, if this process holds it. */
export const restartStuck = (actorId: string, stallMs: number) => {
  for (const [key, object] of localObjects)
    if (object.ctx.actorId === actorId) return restartLocal(key, object, stallMs)
}

/** Put the object to sleep: what it is doing finishes, its writes commit, its file closes. Its booked wake-up stays armed. */
const sleepLocal = async (object: LocalObject) => {
  const c = object.ctx
  const sleeping = live.get(nameOf(object.cls, object.name))

  if (sleeping !== undefined) sleeping.stopping = true

  // A replay's events still under way are the recording's unfinished ones: nothing to wait for.
  if (!(await eventsEnded(c.actorId, isReplaying() ? 0 : SLEEP_DRAIN_MS))) {
    const { retired, closing } = retireLocal(nameOf(object.cls, object.name), object)

    if (!isReplaying())
      say(
        "warn",
        `actor: ${nameOf(object.cls, object.name)} asleep with ${retired.ended.length} events under way after ${SLEEP_DRAIN_MS / 1000} s: they end now`,
        {
          actor: c.actorId,
          ended: retired.ended,
          sentAgain: retired.sentAgain,
          turns: retired.turns,
        },
      )

    return await closing
  }

  const gone = instances.get(c.actorId)

  instances.delete(c.actorId)

  const instance = await gone?.catch(() => undefined)

  if (instance !== undefined) {
    say("info", `actor: ${nameOf(instance.cls, instance.name)} asleep`, {
      actor: nameOf(instance.cls, instance.name),
    })
    live.delete(nameOf(instance.cls, instance.name))
    closePages(instance)
    await lastTurn(c, instance)
  }

  object.abort.abort()
  await commit(c.db, false).catch(() => undefined)
  await drained(c.db).catch(() => undefined)
  closeFence(object.fence)
  await closeLocal(c.actorId, object.cls)
  object.journal?.ended()
}

/**
 * The object's finalizers (an app's usage flush) run as its last event, in its own turn, with `Exit.void`: their writes are the
 * object's, as any event's, and not made beside whatever event runs then (or in the context of another object that put it to sleep).
 * An event stuck holding the turn past SLEEP_DRAIN_MS: they close with a failure exit and no turn so resource cleanup runs while
 * storage-writing finalizers skip.
 */
const lastTurn = async (c: ActorContext, instance: Instance) => {
  const close = async (exit: Exit.Exit<void>) =>
    await Effect.runPromise(Scope.close(instance.scope, exit))

  let started = false
  let gaveUp = false

  const last = event(
    c.actorId,
    instance.cls,
    instance.name,
    async () => {
      if (gaveUp) return

      started = true
      await close(Exit.void)
      await durable(c)
    },
    undefined,
    `${instance.cls} sleep`,
    { kind: "own", method: "sleep" },
  ).catch((error: unknown) => {
    say("warn", `actor: ${nameOf(instance.cls, instance.name)}: its last turn failed`, {
      actor: nameOf(instance.cls, instance.name),
      cause: error instanceof Error ? error.message : String(error),
    })
  })

  await Promise.race([last, Bun.sleep(SLEEP_DRAIN_MS)])

  if (started) {
    await last

    return
  }

  // Refused (the mailbox retired) or not had in time (an event stuck holding the turn): close with a failure exit so resource
  // finalizers still run while storage-writing finalizers skip.
  gaveUp = true
  say(
    "warn",
    `actor: ${nameOf(instance.cls, instance.name)}: no last turn within ${SLEEP_DRAIN_MS} ms; closed without one`,
    {
      actor: nameOf(instance.cls, instance.name),
    },
  )
  await close(Exit.die(new ObjectRestarted(c.actorId, true)))
}

export const sleepIdle = () => {
  const now = logicalNow()

  // An instance whose journal segment passed its window's bounds starts again (the next event makes a new instance and segment):
  // a window starts at an instance's start.
  const retiring = new Set(windowSink()?.retire() ?? [])

  for (const [key, object] of localObjects) {
    if (!retiring.has(object.ctx.actorId) || object.sleeping !== undefined) continue

    // Open browser pages hold keepAwake(open), but sleepLocal closes them with 1012 so the SDK reconnects to the fresh instance.
    const pageActive = live.get(key)?.pages.size ?? 0

    if (object.active > pageActive || eventsUnderWay(object.ctx.actorId)) continue

    void putToSleep(key, object)
  }

  for (const [key, object] of localObjects) {
    if (object.sleeping !== undefined || object.active > 0 || now - object.used < sleepMs) continue

    const instance = live.get(key)

    if (instance !== undefined && instance.pages.size > 0) continue

    // An event waiting outside (a call to another object, a sandbox run) holds no turn, but is under way.
    if (eventsUnderWay(object.ctx.actorId)) continue

    void putToSleep(key, object)
  }
}

export const putToSleep = (key: string, object: LocalObject) => {
  object.sleeping ??= sleepLocal(object).finally(() => {
    if (localObjects.get(key) === object) localObjects.delete(key)
  })

  return object.sleeping
}

/** Put the object with this id to sleep, if this process holds it (/_ops/actors/sleep). */
export const sleepHere = async (id: string) => {
  for (const [key, object] of localObjects) {
    if (object.ctx.actorId !== id) continue

    await putToSleep(key, object)

    return true
  }

  return false
}

/** Put one object to sleep (its next call wakes it), in whichever of the machine's processes holds it. */
export const sleepActor = async (id: string): Promise<boolean> => {
  if (await sleepHere(id)) return true

  return await sleepInPeers(id)
}

/** Evict idle objects in this process and await clean sleep completion after a virtual clock jump. */
const sleepIdleNow = async (): Promise<number> => {
  const now = logicalNow()
  const sleeping: Array<Promise<void>> = []

  for (const [key, object] of localObjects) {
    if (object.sleeping !== undefined || object.active > 0 || now - object.used < sleepMs) continue

    const instance = live.get(key)

    if (instance !== undefined && instance.pages.size > 0) continue

    if (eventsUnderWay(object.ctx.actorId)) continue

    sleeping.push(putToSleep(key, object))
  }

  await Promise.all(sleeping)

  return sleeping.length
}

/** Apply a virtual clock offset in this process and inform the supervisor for restarted workers. */
export const shiftClockLocal = (offsetMs: number): void => {
  setClockOffset(offsetMs)
  process.send?.({ t: "clock-offset", offsetMs: clockOffset() })
}

/** Fire due wakes and evict idle objects in this process after its virtual clock was shifted. */
export const tickClockLocal = async () => {
  const wakesFired = await advanceWakes()
  const actorsSlept = await sleepIdleNow()

  return {
    wakesFired,
    actorsSlept,
    nextWakeAt: nextWakeAt(),
  }
}

export const machineClock = async (): Promise<{
  readonly now: number
  readonly offsetMs: number
  readonly nextWakeAt: number | null
}> => {
  const peerClocks = await fromPeers(
    "/admin/clock",
    // SAFETY: a peer's /admin/clock answers { now, offsetMs, nextWakeAt }.
    async (r) => (await r.json()) as { nextWakeAt: number | null },
  )

  const candidates = [nextWakeAt(), ...peerClocks.map((c) => c.nextWakeAt)].filter(
    (v): v is number => typeof v === "number",
  )

  return {
    now: logicalNow(),
    offsetMs: clockOffset(),
    nextWakeAt: candidates.length === 0 ? null : Math.min(...candidates),
  }
}

export const machineAdvanceClock = async (options: {
  readonly ms?: number | undefined
  readonly toNextWake?: boolean | undefined
}): Promise<{
  readonly now: number
  readonly offsetMs: number
  readonly advancedMs: number
  readonly wakesFired: number
  readonly actorsSlept: number
  readonly nextWakeAt: number | null
}> => {
  if (!virtualClockEnabled()) throw new Error("virtual clock is disabled")

  const requested = options.ms !== undefined && Number.isFinite(options.ms) ? options.ms : 0
  let deltaMs = Math.max(0, requested)

  if (options.toNextWake === true) {
    const state = await machineClock()

    if (state.nextWakeAt !== null)
      deltaMs = Math.max(deltaMs, Math.max(0, state.nextWakeAt - logicalNow() + 5))
  }

  const targetOffset = clockOffset() + deltaMs

  // Phase 1: shift every process's offset before firing any wakes so cross-process calls see the same clock.
  shiftClockLocal(targetOffset)
  await fromPeers(`/admin/clock/shift?offset=${encodeURIComponent(String(targetOffset))}`, (r) =>
    r.text(),
  )

  // Phase 2: fire due wakes and evict idle objects across all processes.
  const [ownTick, peerResults] = await Promise.all([
    tickClockLocal(),
    fromPeers(
      "/admin/clock/tick",
      // SAFETY: a peer's /admin/clock/tick answers tickClockLocal's shape.
      async (r) =>
        (await r.json()) as {
          wakesFired: number
          actorsSlept: number
          nextWakeAt: number | null
        },
    ),
  ])

  const nexts = [ownTick.nextWakeAt, ...peerResults.map((p) => p.nextWakeAt)].filter(
    (v): v is number => typeof v === "number",
  )

  return {
    now: logicalNow(),
    offsetMs: clockOffset(),
    advancedMs: deltaMs,
    wakesFired: ownTick.wakesFired + peerResults.reduce((acc, p) => acc + p.wakesFired, 0),
    actorsSlept: ownTick.actorsSlept + peerResults.reduce((acc, p) => acc + p.actorsSlept, 0),
    nextWakeAt: nexts.length === 0 ? null : Math.min(...nexts),
  }
}
