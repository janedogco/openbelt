// Core types, process-local registries, durability fence, Effect execution, and local event dispatch for Durable Objects.
import { existsSync } from "node:fs"
import { join as joinPath } from "node:path"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Predicate from "effect/Predicate"
import type * as Scope from "effect/Scope"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { Browser, browser } from "./browser.ts"
import { event, ObjectRestarted, othersUnderWay, progressed, waitsForCommit } from "./events.ts"
import { type JobBook, Jobs } from "./jobs.ts"
import type { JournalObject } from "./journal.ts"
import { dataDir } from "./localdb.ts"
import { objectFileId, objectHash } from "./object-id.ts"
import type { Envelope, ObjectMembers } from "./object.ts"
import { observed, SPAN_HEADER, underParent } from "./observe.ts"
import { loader, WorkerLoader } from "./sandbox.ts"
import type { Socket, Wire } from "./socket.ts"
import { commit, drained, type RawDb, whenCommitted } from "./sql.ts"
import { DurableObjectState, type EphemeralWebSocketHandler, type ObjectState } from "./state.ts"
import { HOLDING_TURN, HoldingTurn } from "./storage.ts"
import { fromWire, toWire } from "./wire.ts"

/** What an object's runtime offers its code: its id and key, its database, its wake-up, and keeping it awake. */
export type ActorContext = {
  readonly actorId: string
  readonly key: ReadonlyArray<string>
  readonly db: RawDb
  /** Book the object's one wake-up for `at` (a timer here and a row in this process's wake file), or none. */
  readonly wake: (at: number | null) => void
  /** Holds the object awake until the promise settles. */
  readonly keepAwake: <T>(promise: Promise<T>) => Promise<T>
  /** Aborts when the object is put to sleep. */
  readonly abortSignal: AbortSignal
}

/** A page's end of a socket, as a bridge in this process holds it (serve.ts, the internal server). */
export type PageEnd = Wire

/** What the page's messages and its close go to, once bridged here. */
export type LocalPeer = {
  readonly message: (data: string | ArrayBuffer) => void
  readonly close: (code: number, reason: string) => void
  readonly drain?: () => void
}

export type Instance = {
  readonly cls: string
  readonly name: string
  readonly members: ObjectMembers
  readonly state: ObjectState
  readonly book: JobBook
  readonly sockets: Set<Socket>
  readonly scope: Scope.Closeable
  autoResponse: { readonly request: string; readonly response: string } | undefined
  ephemeralHandler: EphemeralWebSocketHandler | undefined
  /** This process's own timer for a job due soon (see arm). */
  soon: ReturnType<typeof setTimeout> | undefined
  /** The actor's context, for calls this process makes to it directly (callHere). */
  readonly ctx: ActorContext
  /** Set once it is being put to sleep: calls go through the engine again, to wherever it wakes next. */
  stopping: boolean
  /** Set once it restarted (retireLocal): an event that reaches it before its code begins is sent again to the fresh one. */
  restarted: boolean
  /** Pages bridged to it in this process (attachHere): closed when it stops, so they connect again to wherever it wakes. */
  readonly pages: Set<{ readonly page: PageEnd; readonly ended: () => void }>
}

/** An object's fence: shut when its instance is retired with events under way (`onGone` notifies waiters then), or once it is asleep. */
export type Fence = { open: boolean; readonly onGone: Set<() => void> }

export const makeFence = (): Fence => ({ open: true, onGone: new Set() })

export const closeFence = (fence: Fence) => {
  fence.open = false

  if (fence.onGone.size === 0) return

  const waiters = [...fence.onGone]

  fence.onGone.clear()

  for (const wake of waiters) wake()
}

export type LocalObject = {
  readonly cls: string
  readonly name: string
  readonly ctx: ActorContext
  readonly abort: AbortController
  /** Shut when the object restarts: its old instance's statements are refused, never run on the file the fresh one opens. */
  readonly fence: Fence
  active: number
  used: number
  sleeping: Promise<void> | undefined
  readonly journal: JournalObject | undefined
}

export type HostOptions = {
  readonly namespace: string
}

export type Host = {
  /** A page's socket bridged to its object in this process, if the object and its socket are here. */
  readonly attach: (cls: string, name: string, sid: string, page: PageEnd) => LocalPeer | undefined
  /** The internal server's address for a page's socket whose object another process of this machine holds. */
  readonly peerSocket: (cls: string, name: string, sid: string) => string | undefined
}

/** One object: its class and name, its id, and whether a process of this machine holds it awake. */
export type ActorView = {
  readonly object: string
  readonly id: string
  readonly state: "awake" | "asleep"
  readonly created: string | null
}

/** An object asked for once its process began to stop: nothing ran; it starts in the next process. */
export class HostStopping extends Error {
  constructor(key: string) {
    super(
      `${key}: this process is stopping, so it starts no object; send it again once OpenBelt is back`,
    )
  }
}

/** The objects alive in this process, by actor id, and by class and name (for a call an object makes to itself). */
export const instances = new Map<string, Promise<Instance>>()

export const live = new Map<string, Instance>()

export const localObjects = new Map<string, LocalObject>()

export const starting = new Map<string, Promise<LocalObject>>()

const fences = new WeakMap<RawDb, Fence>()

export const SELF = Number(process.env["OPENBELT_PROCESS"] ?? "-1")

export const shared =
  Number(process.env["OPENBELT_PROCESSES"] ?? "1") > 1 && process.send !== undefined

const PROCESS_COUNT = Math.max(1, Number(process.env["OPENBELT_PROCESSES"] ?? "1"))

/** Nothing to do (a placeholder before a promise's resolve is known). */
export const nothing = () => undefined

export const nameOf = (cls: string, name: string) => `${cls}/${name}`

/** Which process owns the object. */
export const ownerOf = (cls: string, name: string) => objectHash(nameOf(cls, name)) % PROCESS_COUNT

export const isMine = (cls: string, name: string) =>
  PROCESS_COUNT === 1 || ownerOf(cls, name) === SELF

/** The namespace this process serves (startHost): its objects' files are under <data>/<namespace>. */
let namespace = ""

/** The namespace this process serves (startHost). */
export const hostNamespace = () => namespace

export const setHostNamespace = (next: string) => {
  namespace = next
}

/** Set when stopHost begins: from then this process starts no object. */
let hostStopping = false

export const isHostStopping = () => hostStopping

export const setHostStopping = (next: boolean) => {
  hostStopping = next
}

let replaying = false

export const isReplaying = () => replaying

export const setReplaying = (next: boolean) => {
  replaying = next
}

/** The actor ids of the objects awake in this process (what /_ops/actors calls awake: the engine's list doesn't say). */
export const awakeHere = (): ReadonlySet<string> => new Set(instances.keys())

/** Whether an object has a file in this namespace (it was ever started), asked without starting it or making one. */
export const hasFile = (cls: string, name: string) =>
  existsSync(joinPath(dataDir(), namespace, `${objectFileId(cls, name)}.sqlite`))

/** The object, if it is awake in this process and not being put to sleep: a call to it then runs here (callHere, fetchHere). */
export const here = (cls: string, name: string) => {
  const instance = live.get(nameOf(cls, name))

  return instance === undefined || instance.stopping ? undefined : instance
}

/** Close the pages bridged to it here: the SDK opens them again, to wherever the object wakes next. */
export const closePages = (instance: Instance) => {
  for (const end of instance.pages) {
    end.ended()

    try {
      end.page.close(1012, "the object moved")
    } catch {
      // already closed
    }
  }

  instance.pages.clear()
}

/** No call runs in this instance again (it is going to sleep): its pages close, and open again to wherever it wakes next. */
export const retireHere = (instance: Instance) => {
  instance.stopping = true

  if (live.get(nameOf(instance.cls, instance.name)) === instance) {
    live.delete(nameOf(instance.cls, instance.name))
  }

  closePages(instance)
}

/**
 * The object's database as its instance sees it: refused once the object restarted (the old instance's events may still run, and
 * the file reopens under the same key), and each answer a sign the object moves (events.ts watchTurns).
 */
export const fenced = (actorId: string, db: RawDb, fence: Fence): RawDb => {
  const executeBatch = db.executeBatch

  const guarded: RawDb = {
    cls: db.cls,
    execute: async (query, bindings) => {
      if (!fence.open) throw new ObjectRestarted(actorId, true)

      const result = await db.execute(query, bindings)

      progressed(actorId)

      return result
    },
    ...(executeBatch === undefined
      ? {}
      : {
          executeBatch: async (statements) => {
            if (!fence.open) throw new ObjectRestarted(actorId, true)

            const results = await executeBatch(statements)

            progressed(actorId)

            return results
          },
        }),
  }

  fences.set(guarded, fence)

  return guarded
}

// An output gate, for requests (call, http): the event gives its turn up as soon as its code is done, and its answer waits for its
// writes to be durable outside it, so the next event runs meanwhile and shares the commit. Waiting inside the turn made an object's
// writes one at a time, each paying for its own commit: 32 writers got 58 writes a second, as many as one did; with the gate, 277.

/**
 * The object's writes so far have run (queued kv writes included); each async statement is durable when it returns.
 *
 * Outside the turn (a request's or a call's answer), the commit waits a moment to be shared when other events are under way, and
 * for the transaction its writes are in, even when another event holds it open. Inside the turn (`holdingTurn`: before an event
 * waits outside, an alarm's or a socket message's end) it commits at once: the events it would wait for are queued behind this
 * turn, so they could add nothing, and waiting held the object for 10 ms each time. One app's function, called by 8 clients at
 * once, went from 764 calls a second with one client to 153 (each run's wait for its sandbox began with that wait).
 */
export const durable = async (c: ActorContext, holdingTurn = true) => {
  const fence = fences.get(c.db)

  // An answer on its way out (the turn given up) waits for the commit as someone in line waits for the turn: the watchdog counts it.
  const waited = holdingTurn ? undefined : waitsForCommit(c.actorId)

  const saved = (async () => {
    await commit(c.db, !holdingTurn && othersUnderWay(c.actorId), !holdingTurn)
    await drained(c.db)
  })().finally(() => waited?.())

  if (fence === undefined) return await saved

  if (!fence.open) {
    saved.catch(() => undefined)

    throw new ObjectRestarted(c.actorId, true)
  }

  // The object restarted while this waited for its writes to commit: they were in the transaction the restart rolled back.
  const first = await new Promise<"saved" | "gone">((resolve, reject) => {
    let settled = false

    const onGone = () => {
      if (settled) return

      settled = true
      resolve("gone")
    }

    fence.onGone.add(onGone)
    void saved.then(
      () => {
        fence.onGone.delete(onGone)

        if (!settled) {
          settled = true
          resolve("saved")
        }

        return undefined
      },
      (error) => {
        fence.onGone.delete(onGone)

        if (!settled) {
          settled = true
          reject(error)
        }
      },
    )
  })

  if (first === "gone") {
    saved.catch(() => undefined)

    throw new ObjectRestarted(c.actorId, true)
  }
}

/**
 * Output gate for WebSocket sends on `c`: returns undefined when no transaction or queued statement is uncommitted,
 * else resolves true once `c.db` commits and false if it rolls back or the object restarts/fences first.
 */
export const outputGate = (c: ActorContext): Promise<boolean> | undefined => {
  const fence = fences.get(c.db)

  if (fence !== undefined && !fence.open) return Promise.resolve(false)

  const committed = whenCommitted(c.db)

  if (committed === undefined) return undefined

  if (fence === undefined) return committed

  return new Promise<boolean>((resolve, reject) => {
    let settled = false

    const onGone = () => {
      if (settled) return

      settled = true
      resolve(false)
    }

    fence.onGone.add(onGone)
    void committed.then(
      (ok) => {
        fence.onGone.delete(onGone)

        if (!settled) {
          settled = true
          resolve(ok)
        }

        return undefined
      },
      (error) => {
        fence.onGone.delete(onGone)

        if (!settled) {
          settled = true
          reject(error)
        }
      },
    )
  })
}

/** Book the object's one wake-up for its earliest job (or none), then make the booking durable before anyone is told it is. */
export const arm = async (c: ActorContext, instance: Instance) => {
  c.wake(await instance.book.next())
  // At once: inside the turn, nobody else can add to the commit (see durable).
  await commit(c.db, false)
  instance.book.settled()
}

/** Run the jobs that are due (and the object's own `alarm`), arm the next wake-up, and make it all durable. */
export const fire = async (c: ActorContext, instance: Instance) => {
  await execute(instance, instance.book.dispatch())

  if (Object.hasOwn(instance.members, "alarm")) {
    await execute(instance, member(instance, "alarm", [{ retryCount: 0, isRetry: false }]))
  }

  // The wake-up that fired is spent; arm the next.
  await arm(c, instance)
  await settle(c, instance)
}

/** A job the event booked has its wake-up: done before the event gives its turn up. */
const booked = async (c: ActorContext, instance: Instance) => {
  if (instance.book.changed()) await arm(c, instance)
}

/** The end of an event that keeps its turn to the end (an alarm, a socket message): a booked job armed, its writes durable. */
export const settle = async (c: ActorContext, instance: Instance) => {
  await booked(c, instance)
  await durable(c)
}

// ---- running an object's code ----

const encodeError = (error: unknown): unknown => {
  if (typeof error !== "object" || error === null) return error

  const out: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(error)) out[key] = value

  if (error instanceof Error && !("message" in out)) out["message"] = error.message

  return out
}

export const encode = <A, E>(exit: Exit.Exit<A, E>): Envelope => {
  if (Exit.isSuccess(exit)) return { ok: true, json: toWire(exit.value) }

  const failure = exit.cause.reasons.find(Cause.isFailReason)

  if (failure !== undefined) return { ok: false, error: toWire(encodeError(failure.error)) }

  const squashed = Cause.squash(exit.cause)

  return {
    ok: false,
    defect: {
      message: squashed instanceof Error ? squashed.message : String(squashed),
      ...(squashed instanceof Error && squashed.stack !== undefined
        ? { stack: squashed.stack }
        : {}),
    },
  }
}

/** The arguments of a call, from the wire text they crossed as. */
export const argsOf = (text: string): ReadonlyArray<unknown> => {
  const parsed = fromWire(text)

  return Array.isArray(parsed) ? parsed : []
}

const provided = <A, E, R>(instance: Instance, effect: Effect.Effect<A, E, R>) =>
  // SAFETY: the object's services are the only requirements its members may have (ObjectImpl); the type system can't see through the
  // record it returned.
  Effect.scoped(effect).pipe(
    Effect.provideService(DurableObjectState, instance.state),
    Effect.provideService(Jobs, instance.book.jobs),
    Effect.provideService(WorkerLoader, loader),
    Effect.provideService(Browser, browser),
    Effect.provideService(HoldingTurn, HOLDING_TURN),
  ) as Effect.Effect<A, E>

/** A member of the object, called: an Effect. */
export const member = (instance: Instance, method: string, args: ReadonlyArray<unknown>) =>
  Effect.suspend((): Effect.Effect<unknown, unknown> => {
    if (!Object.hasOwn(instance.members, method)) {
      return Effect.die(new Error(`${instance.cls} has no method "${method}"`))
    }

    const found = instance.members[method]

    // SAFETY: a function member is called with the arguments the caller sent; what it returns is checked below.
    const result =
      typeof found === "function" ? (found as (...a: Array<unknown>) => unknown)(...args) : found

    // SAFETY: a member is an Effect or a function to one (ObjectMembers's contract); its requirements are provided in `provided`.
    return Effect.isEffect(result)
      ? (result as Effect.Effect<unknown, unknown>)
      : Effect.die(new Error(`${instance.cls}.${method} must be an Effect or return one`))
  })

export const execute = async <A, E, R>(
  instance: Instance,
  effect: Effect.Effect<A, E, R>,
  parent?: string,
) => await Effect.runPromiseExit(observed(underParent(provided(instance, effect), parent)))

const fetchEffect = Effect.fn("Runtime.fetch")(function* (instance: Instance, request: Request) {
  const handler = instance.members["fetch"]

  if (!Effect.isEffect(handler)) return new Response("Not implemented", { status: 404 })

  const context = yield* Effect.context()

  // SAFETY: `fetch` is an Effect of an HTTP response needing the request (ObjectMembers's contract).
  const response = yield* (handler as Effect.Effect<HttpServerResponse.HttpServerResponse>).pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
  )

  // The event ends with this answer: a body Effect code still makes (a stream) would run that code after it, holding no turn.
  if (Predicate.isTagged(response.body, "Stream"))
    return yield* Effect.die(
      new Error(
        `${instance.cls}'s fetch answered with a stream: an object's reply is made whole in its event (bytes, text or JSON)`,
      ),
    )

  return HttpServerResponse.toWeb(response, { context })
})

/** A call to an object in this process, in its turn: its booked jobs armed, its writes durable before the answer. */
export const callHere = async (
  instance: Instance,
  method: string,
  args: ReadonlyArray<unknown>,
  parent?: string,
) => {
  const c = instance.ctx

  const exit = await event(
    c.actorId,
    instance.cls,
    instance.name,
    async () => {
      if (instance.restarted) throw new ObjectRestarted(c.actorId, false)

      const ran = await execute(
        instance,
        member(instance, method, args).pipe(Effect.withSpan(`${instance.cls}.${method}`)),
        parent,
      )

      await booked(c, instance)

      return ran
    },
    parent,
    `${instance.cls}.${method}`,
    { kind: "call", method, args, ...(parent === undefined ? {} : { parent }) },
  )

  await durable(c, false)

  return encode(exit)
}

/** A request to an object awake in this process, run here as the actor's `http` action runs it (see callHere). */
export const fetchHere = async (instance: Instance, request: Request) => {
  const c = instance.ctx

  const exit = await event(
    c.actorId,
    instance.cls,
    instance.name,
    async () => {
      if (instance.restarted) throw new ObjectRestarted(c.actorId, false)

      const ran = await execute(
        instance,
        fetchEffect(instance, request).pipe(Effect.withSpan(`${instance.cls}.fetch`)),
        request.headers.get(SPAN_HEADER) ?? undefined,
      )

      await booked(c, instance)

      return ran
    },
    request.headers.get(SPAN_HEADER) ?? undefined,
    `${instance.cls} ${request.method} ${new URL(request.url).pathname}`,
    { kind: "fetch", method: request.method, args: [request] },
  )

  await durable(c, false)

  if (Exit.isFailure(exit)) throw Cause.squash(exit.cause)

  return exit.value
}
