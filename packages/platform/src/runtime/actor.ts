import { objectHash, objectFileId } from "./object-id.ts"
// Durable Objects, run in this process. Each object lives in one of the machine's platform processes, the one its key hashes to
// (runtime/supervisor.ts starts OPENBELT_PROCESSES of them): started on first use, its SQLite a file in OPENBELT_DATA named after its key
// (localdb.ts), put to sleep when idle. Every way in (a call, an HTTP request, a page's socket, a job coming due) is one event
// (events.ts): one at a time per object. A request that lands on another process goes to the owner over loopback.
import { Database } from "bun:sqlite"
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
} from "node:fs"
import { join as joinPath } from "node:path"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Predicate from "effect/Predicate"
import * as Scope from "effect/Scope"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import {
  building,
  current,
  event,
  away,
  eventsEnded,
  eventsUnderWay,
  ObjectRestarted,
  objectStarted,
  onFlush,
  othersUnderWay,
  progressed,
  refusedAsleep,
  releaseTurn,
  retireObject,
  STUCK_MS,
  turnsNow,
  unyieldedFetch,
  waitsForCommit,
  watchTurns,
} from "./events.ts"
import {
  type LogQuery,
  type LogRecord,
  logsOf,
  mergeLogs,
  mergeTraces,
  observed,
  resolveTrace,
  say,
  SPAN_HEADER,
  traceView,
  type TraceView,
  underParent,
  inflight,
} from "./observe.ts"
import { mergeMetrics, prometheusText, recordObjectRestart } from "./metrics.ts"
import { type JobBook, Jobs, makeJobBook, stopJobs } from "./jobs.ts"
import {
  type Envelope,
  implOf,
  type ObjectMembers,
  type Transport,
  useTransport,
} from "./object.ts"
import { Browser, browser } from "./browser.ts"
import { fromPlatform, internalHeaders } from "./internal-key.ts"
import { fromWire, toWire } from "./wire.ts"
import { loader, WorkerLoader } from "./sandbox.ts"
import { claimSocket, type Socket } from "./socket.ts"
import { DurableObjectState, type ObjectState } from "./state.ts"
import { HOLDING_TURN, HoldingTurn, makeStorage } from "./storage.ts"
import { commit, drained, type RawDb } from "./sql.ts"
import { closeLocal, dataDir, openLocal } from "./localdb.ts"
import { wallNow } from "./clock.ts"
import { type JournalObject, journaling, journalObject } from "./journal.ts"
import { capture, type CaptureRequest } from "./journal-bundle.ts"
import {
  flushBundleUploads,
  nudgeBundleUpload,
  startBundleUploader,
  uploadStatus,
} from "./journal-upload.ts"
import { CAP_BYTES, WINDOW_MS } from "./journal-segment.ts"
import {
  actorsOfTrace,
  crashedProcesses,
  crashSeen,
  heldIncident,
  journalBytes,
  onIncident,
  runtimeIncident,
  windowSink,
} from "./journal-window.ts"
import { positive } from "./settings.ts"

/** What an object's runtime offers its code: its id and key, its database, its wake-up, and keeping it awake. */
type ActorContext = {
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

type Instance = {
  readonly cls: string
  readonly name: string
  readonly members: ObjectMembers
  readonly state: ObjectState
  readonly book: JobBook
  readonly sockets: Set<Socket>
  readonly scope: Scope.Closeable
  autoResponse: { readonly request: string; readonly response: string } | undefined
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

/** The objects alive in this process, by actor id, and by class and name (for a call an object makes to itself). */
const instances = new Map<string, Promise<Instance>>()

const live = new Map<string, Instance>()

const nameOf = (cls: string, name: string) => `${cls}/${name}`

/** The actor ids of the objects awake in this process (what /_ops/actors calls awake: the engine's list doesn't say). */
export const awakeHere = (): ReadonlySet<string> => new Set(instances.keys())

const instanceOf = (c: ActorContext, cls: string): Promise<Instance> => {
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
    journaling() || replaying ? building(c.actorId, async () => await start(c, cls)) : start(c, cls)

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

  const state: ObjectState = {
    cls,
    id: { toString: () => name },
    storage,
    getWebSockets: () => Effect.sync(() => [...sockets].filter((socket) => !socket.closed())),
    acceptWebSocket: (socket) =>
      Effect.sync(() => {
        sockets.add(socket)
      }),
    setWebSocketAutoResponse: (request, response) =>
      Effect.sync(() => {
        autoResponse = { request, response }

        const found = live.get(nameOf(cls, name))

        if (found !== undefined) found.autoResponse = autoResponse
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

/** Book the object's one wake-up for its earliest job (or none), then make the booking durable before anyone is told it is. */
const arm = async (c: ActorContext, instance: Instance) => {
  c.wake(await instance.book.next())
  // At once: inside the turn, nobody else can add to the commit (see durable).
  await commit(c.db, false)
  instance.book.settled()
}

/** Run the jobs that are due (and the object's own `alarm`), arm the next wake-up, and make it all durable. */
const fire = async (c: ActorContext, instance: Instance) => {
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
const settle = async (c: ActorContext, instance: Instance) => {
  await booked(c, instance)
  await durable(c)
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
/** An object's fence: shut when its instance is retired with events under way (`gone` resolves then), or once it is asleep. */
type Fence = { open: boolean; readonly gone: PromiseWithResolvers<void> }

const fences = new WeakMap<RawDb, Fence>()

const durable = async (c: ActorContext, holdingTurn = true) => {
  const fence = fences.get(c.db)

  // An answer on its way out (the turn given up) waits for the commit as someone in line waits for the turn: the watchdog counts it.
  const waited = holdingTurn ? undefined : waitsForCommit(c.actorId)

  const saved = (async () => {
    await commit(c.db, !holdingTurn && othersUnderWay(c.actorId), !holdingTurn)
    await drained(c.db)
  })().finally(() => waited?.())

  if (fence === undefined) return await saved

  // The object restarted while this waited for its writes to commit: they were in the transaction the restart rolled back.
  const first = await Promise.race([
    saved.then(() => "saved" as const),
    fence.gone.promise.then(() => "gone" as const),
  ])

  if (first === "gone") {
    saved.catch(() => undefined)

    throw new ObjectRestarted(c.actorId, true)
  }
}

// ---- running an object's code ----

const encodeError = (error: unknown): unknown => {
  if (typeof error !== "object" || error === null) return error

  const out: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(error)) out[key] = value

  if (error instanceof Error && !("message" in out)) out["message"] = error.message

  return out
}

const encode = <A, E>(exit: Exit.Exit<A, E>): Envelope => {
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
const argsOf = (text: string): ReadonlyArray<unknown> => {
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
const member = (instance: Instance, method: string, args: ReadonlyArray<unknown>) =>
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

const execute = async <A, E, R>(
  instance: Instance,
  effect: Effect.Effect<A, E, R>,
  parent?: string,
) => await Effect.runPromiseExit(observed(underParent(provided(instance, effect), parent)))

// ---- a request across the actor boundary ----

type SerializedRequest = {
  readonly method: string
  readonly url: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly body: string | null
}

type SerializedResponse = {
  readonly status: number
  readonly statusText: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly body: string | null
}

// SAFETY: Buffer.from reads the bytes of an ArrayBuffer or a view alike; its overloads don't say so.
const base64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as ArrayBuffer).toString("base64")

const serializeRequest = async (request: Request): Promise<SerializedRequest> => ({
  method: request.method,
  url: request.url,
  headers: [...request.headers.entries()],
  body:
    request.body === null || request.method === "GET" || request.method === "HEAD"
      ? null
      : base64(await request.arrayBuffer()),
})

const requestOf = (s: SerializedRequest) =>
  new Request(s.url, {
    method: s.method,
    headers: s.headers.map(([k, v]): [string, string] => [k, v]),
    ...(s.body === null ? {} : { body: Buffer.from(s.body, "base64") }),
  })

const NO_BODY = new Set([101, 204, 205, 304])

const serializeResponse = async (response: Response): Promise<SerializedResponse> => ({
  status: response.status,
  statusText: response.statusText,
  headers: [...response.headers.entries()],
  body: NO_BODY.has(response.status) ? null : base64(await response.arrayBuffer()),
})

const responseOf = (s: SerializedResponse) =>
  new Response(s.body === null ? null : Buffer.from(s.body, "base64"), {
    status: s.status,
    statusText: s.statusText,
    headers: s.headers.map(([k, v]): [string, string] => [k, v]),
  })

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

// ---- a call to an object in this process ----

/** No call runs in this instance again (it is going to sleep): its pages close, and open again to wherever it wakes next. */
const retireHere = (instance: Instance) => {
  instance.stopping = true

  if (live.get(nameOf(instance.cls, instance.name)) === instance) {
    live.delete(nameOf(instance.cls, instance.name))
  }

  closePages(instance)
}

/** Close the pages bridged to it here: the SDK opens them again, to wherever the object wakes next. */
const closePages = (instance: Instance) => {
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

/** The object, if it is awake in this process and not being put to sleep: a call to it then runs here (callHere, fetchHere). */
const here = (cls: string, name: string) => {
  const instance = live.get(nameOf(cls, name))

  return instance === undefined || instance.stopping ? undefined : instance
}

/** A call to an object in this process, in its turn: its booked jobs armed, its writes durable before the answer. */
const callHere = async (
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
const fetchHere = async (instance: Instance, request: Request) => {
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

// ---- a page's socket bridged in this process ----

/** A page's message to the object, as one event (settled: a booked job armed, its writes durable). */
const socketMessage = async (instance: Instance, socket: Socket, data: string | ArrayBuffer) =>
  await event(
    instance.ctx.actorId,
    instance.cls,
    instance.name,
    async () => {
      await execute(instance, member(instance, "webSocketMessage", [socket, data]))
      await settle(instance.ctx, instance)
    },
    undefined,
    `${instance.cls}.webSocketMessage`,
    { kind: "socket-message", args: [data], socket: socket.id },
  )

/** The page went away: the socket is let go, and the object hears of it as one event. */
const socketClose = async (instance: Instance, socket: Socket, code: number, reason: string) => {
  socket.disconnected()
  instance.sockets.delete(socket)

  await event(
    instance.ctx.actorId,
    instance.cls,
    instance.name,
    async () => {
      await execute(instance, member(instance, "webSocketClose", [socket, code, reason, true]))
      await settle(instance.ctx, instance)
    },
    undefined,
    `${instance.cls}.webSocketClose`,
    { kind: "socket-close", args: [code, reason], socket: socket.id },
  )
}

/** A page's end of a socket, as a bridge in this process holds it (serve.ts, the internal server). */
export type PageEnd = {
  readonly send: (data: string | ArrayBuffer) => void
  readonly close: (code: number, reason: string) => void
}

/** What the page's messages and its close go to, once bridged here. */
export type LocalPeer = {
  readonly message: (data: string | ArrayBuffer) => void
  readonly close: (code: number, reason: string) => void
}

/**
 * Bridge a page's socket to an object awake in this process. The object is kept awake while the page is open (keepAwake).
 * Undefined when the object or the socket isn't here.
 */
const attachHere = (
  cls: string,
  name: string,
  sid: string,
  page: PageEnd,
): LocalPeer | undefined => {
  const instance = here(cls, name)

  if (instance === undefined) return undefined

  const socket = claimSocket(sid)

  if (socket === undefined) return undefined

  const c = instance.ctx

  let release: () => void = nothing

  const open = new Promise<void>((resolve) => {
    release = resolve
  })

  const end = { page, ended: () => release() }

  instance.pages.add(end)

  try {
    void c.keepAwake(open)
  } catch {
    // a context already stopping: its pages close with it
  }

  socket.connect({
    send: (data) => page.send(data),
    close: (code, reason) => page.close(code, reason),
  })

  return {
    message: (data) => {
      if (instance.autoResponse !== undefined && data === instance.autoResponse.request) {
        page.send(instance.autoResponse.response)

        return
      }

      void socketMessage(instance, socket, data).catch(() => undefined)
    },
    close: (code, reason) => {
      instance.pages.delete(end)
      release()
      void socketClose(instance, socket, code, reason).catch(() => undefined)
    },
  }
}

// ---- the machine's other platform processes ----
//
// With several processes (runtime/supervisor.ts) a request lands on any of them (the kernel spreads connections), and an object
// lives in the one its key hashes to (ownerOf). A call, a request or a socket for an object another process owns goes straight to
// that process over loopback (its internal server); the supervisor tells each process the others' ports.

const SELF = Number(process.env["OPENBELT_PROCESS"] ?? "-1")

const shared = Number(process.env["OPENBELT_PROCESSES"] ?? "1") > 1 && process.send !== undefined

/** Each process's internal server's port. */
const peers = new Map<number, number>()

/** What a platform process and its supervisor say about the processes' internal servers. */
export type PeerMessage =
  | { readonly t: "peer"; readonly port: number }
  | { readonly t: "peers"; readonly ports: ReadonlyArray<readonly [number, number]> }

if (shared)
  process.on("message", (message: PeerMessage) => {
    if (typeof message !== "object" || message === null || message.t !== "peers") return

    peers.clear()

    for (const [index, port] of message.ports) peers.set(index, port)

    for (const told of peersTold) told()
  })

/** Calls waiting for a peer's port (portFor), woken when the supervisor sends the ports. */
const peersTold = new Set<() => void>()

/** Nothing to do (a placeholder before a promise's resolve is known). */
const nothing = () => undefined

const internal = (port: number, path: string, cls: string, name: string) =>
  `http://127.0.0.1:${port}${path}?cls=${encodeURIComponent(cls)}&name=${encodeURIComponent(name)}`

/** A call sent to the process holding the object (its internal server): one away for the whole RPC, matching callOwned. */
const forwardCall = async (
  port: number,
  cls: string,
  name: string,
  method: string,
  args: string,
  parent: string | undefined,
): Promise<unknown> =>
  await away(async () => {
    const response = await unyieldedFetch(internal(port, "/call", cls, name), {
      method: "POST",
      headers: { ...internalHeaders, "content-type": "application/json" },
      body: JSON.stringify({ method, args, parent: parent ?? null }),
    })

    if (!response.ok)
      throw new Error(
        `the process holding ${cls}/${name} answered ${response.status}: ${await response.text()}`,
      )

    return await response.json()
  })

/**
 * How long a forwarded request waits for the process holding its object: the front door's idle limit (serve.ts), past which the
 * request it serves is gone anyway. Unbounded, fetch's own limit (300 s) held MCP calls 5 minutes under a 900 requests a second
 * overload.
 */
const FORWARD_MS = 120_000

/** A request sent to the process holding the object, answered as the engine answers one (a serialized response: a 101 too). */
const forwardFetch = async (port: number, cls: string, name: string, request: Request) => {
  const body = JSON.stringify(await serializeRequest(request))

  return await away(async () => {
    const response = await unyieldedFetch(internal(port, "/fetch", cls, name), {
      method: "POST",
      headers: { ...internalHeaders, "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(FORWARD_MS),
    })

    if (!response.ok)
      throw new Error(
        `the process holding ${cls}/${name} answered ${response.status}: ${await response.text()}`,
      )

    // SAFETY: the internal server answers what serializeResponse made.
    return responseOf((await response.json()) as SerializedResponse)
  })
}

/** How long an object with nothing to do stays in memory before it sleeps (its state is kept; the next call wakes it). */
const sleepMs = positive("OPENBELT_ACTOR_SLEEP_SECONDS", 600) * 1000

/** How long an object being put to sleep waits for its events under way, within the process's stop (shutdown.ts). */
const SLEEP_DRAIN_MS = 4000

// ---- hosting ----

export type HostOptions = {
  readonly namespace: string
}

export type Host = {
  /** A page's socket bridged to its object in this process, if the object and its socket are here. */
  readonly attach: (cls: string, name: string, sid: string, page: PageEnd) => LocalPeer | undefined
  /** The internal server's address for a page's socket whose object another process of this machine holds. */
  readonly peerSocket: (cls: string, name: string, sid: string) => string | undefined
}

/** Stop the objects this process runs; set once the host runs. */
export let stopHost: () => Promise<void> = async () => undefined

/** Set when stopHost begins: from then this process starts no object. */
let hostStopping = false

/** An object asked for once its process began to stop: nothing ran; it starts in the next process. */
class HostStopping extends Error {
  constructor(key: string) {
    super(
      `${key}: this process is stopping, so it starts no object; send it again once OpenBelt is back`,
    )
  }
}

// ---- where objects live, and their wake-ups ----
//
// Each object lives in the process its key hashes to (FNV-1a over cls/name, mod OPENBELT_PROCESSES). A process starts an object the
// first time something asks for it, gives it a context of its own (its file in OPENBELT_DATA, named after its key), and puts it to
// sleep when it has been idle for OPENBELT_ACTOR_SLEEP_SECONDS with no page open. A wake-up it books is a timer in this process and a
// row in <data>/<namespace>/.wakes-<process>.sqlite; a process that starts arms the rows it owns, so a job comes due after a crash.

/** The namespace this process serves (startHost): its objects' files are under <data>/<namespace>. */
let namespace = ""

/** The namespace this process serves (startHost). */
export const hostNamespace = () => namespace

const PROCESS_COUNT = Math.max(1, Number(process.env["OPENBELT_PROCESSES"] ?? "1"))

/** Which process owns the object. */
const ownerOf = (cls: string, name: string) => objectHash(nameOf(cls, name)) % PROCESS_COUNT

/** A file-safe id from the object's key: readable, and unique by its hash. */
/** Whether an object has a file in this namespace (it was ever started), asked without starting it or making one. */
export const hasFile = (cls: string, name: string) =>
  existsSync(joinPath(dataDir(), namespace, `${objectFileId(cls, name)}.sqlite`))

type LocalObject = {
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

const localObjects = new Map<string, LocalObject>()

/** Wake-ups booked by objects this process owns (asleep or awake), by key. */
const localTimers = new Map<
  string,
  { readonly at: number; readonly timer: ReturnType<typeof setTimeout> }
>()

let wakeIndex: Database | undefined

const wakeRow = (key: string, cls: string, name: string, at: number | null) => {
  if (wakeIndex === undefined) return

  if (at === null) wakeIndex.query("DELETE FROM wakes WHERE key = ?").run(key)
  else
    wakeIndex
      .query(
        "INSERT INTO wakes (key, cls, name, at) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET at = excluded.at",
      )
      .run(key, cls, name, at)
}

/**
 * The object's alarm: started if it isn't, its due jobs run in its turn. One refused while this process stops didn't run, and its
 * wake-up row stays: the next process to start arms it, so it is due then (scripts/shutdown-wakes.ts counts every one). One refused
 * because its object went to sleep under it, outside a stop, goes to the object's next instance: its timer is spent, so nothing else
 * would run its jobs until something woke the object.
 */
const fireLocal = async (cls: string, name: string, refused = 0): Promise<void> => {
  try {
    const object = await ensureLocal(cls, name)

    object.used = wallNow()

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

    if (hostStopping && (error instanceof HostStopping || refusedAsleep(error, id)))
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
 * a minute late (scripts/shutdown-wakes.ts --stop sleep).
 */
const alarmHere = async (object: LocalObject, cls: string, name: string) =>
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

const armLocalTimer = (cls: string, name: string, at: number) => {
  const key = nameOf(cls, name)

  clearTimeout(localTimers.get(key)?.timer)

  const wait = Math.max(0, at - wallNow())

  const timer = setTimeout(
    () => {
      localTimers.delete(key)

      // Woken early (setTimeout holds at most 24.8 days): look again.
      if (wallNow() < at) return armLocalTimer(cls, name, at)

      void fireLocal(cls, name)
    },
    Math.min(wait, 3_600_000),
  )

  localTimers.set(key, { at, timer })
}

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
    wake: (at) => {
      if (replaying) return

      const armed = localTimers.get(key)

      // Unchanged: nothing to write (an every-minute schedule books its next run each minute; most bookings change nothing).
      if (armed?.at === (at ?? undefined)) return

      if (at === null) {
        clearTimeout(armed?.timer)
        localTimers.delete(key)
      } else armLocalTimer(cls, name, at)

      wakeRow(key, cls, name, at)
    },
    keepAwake: async (promise) => {
      const object = localObjects.get(key)

      if (object !== undefined) object.active++

      try {
        return await promise
      } finally {
        if (object !== undefined) {
          object.active--
          object.used = wallNow()
        }
      }
    },
    abortSignal: abort.signal,
  }
}

const starting = new Map<string, Promise<LocalObject>>()

/**
 * The object's instance, never a new one for an object on its way to sleep: put to sleep while it started, its instance is gone
 * again, and one started for it now would outlive it, on a database about to be shut. The caller sends the event again to the next.
 */
const instanceAwake = (object: LocalObject, cls: string): Promise<Instance> => {
  if (object.sleeping !== undefined) throw new ObjectRestarted(object.ctx.actorId, false)

  return instanceOf(object.ctx, cls)
}

/** The object in this process, started (its file opened, its code built) if it isn't. */
const ensureLocal = async (cls: string, name: string): Promise<LocalObject> => {
  const key = nameOf(cls, name)
  const found = localObjects.get(key)

  if (found !== undefined && found.sleeping === undefined) {
    found.used = wallNow()

    return found
  }

  if (found?.sleeping !== undefined) await found.sleeping

  // Started now, it would run on files the stop is closing (a wake-up's jobs ran there: "Database is closed").
  if (hostStopping) throw new HostStopping(key)

  const pending = starting.get(key)

  if (pending !== undefined) return await pending

  const made = (async () => {
    const id = objectFileId(cls, name)
    const fence: Fence = { open: true, gone: Promise.withResolvers<void>() }

    const recorded = journalObject(joinPath(dataDir(), namespace, `${id}.sqlite`), id, cls, name)

    const db = fenced(id, await openLocal(namespace, id, { cls, name }), fence)

    recorded?.opened(db)

    const abort = new AbortController()

    const object: LocalObject = {
      cls,
      name,
      ctx: localContext(cls, name, db, abort),
      abort,
      fence,
      active: 0,
      used: wallNow(),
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
 * The object's database as its instance sees it: refused once the object restarted (the old instance's events may still run, and
 * the file reopens under the same key), and each answer a sign the object moves (events.ts watchTurns).
 */
const fenced = (actorId: string, db: RawDb, fence: Fence): RawDb => {
  const guarded: RawDb = {
    cls: db.cls,
    execute: async (query, bindings) => {
      if (!fence.open) throw new ObjectRestarted(actorId, true)

      const result = await db.execute(query, bindings)

      progressed(actorId)

      return result
    },
  }

  fences.set(guarded, fence)

  return guarded
}

/** How long a restart waits for the old instance's scope to close (its finalizers may wait on what is stuck). */
const RESTART_CLOSE_MS = 2000

/** Restarts of one object within RESTART_WINDOW_MS past which it isn't restarted again: it is broken, and a person looks. */
const MAX_RESTARTS = positive("OPENBELT_MAX_RESTARTS", 3)

const RESTART_WINDOW_MS = 10 * 60_000

const restartsOf = new Map<string, Array<number>>()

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
  object.fence.open = false
  object.fence.gone.resolve()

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
        Effect.runPromise(Scope.close(old.scope, Exit.void)).catch(() => undefined),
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
const restartStuck = (actorId: string, stallMs: number) => {
  for (const [key, object] of localObjects)
    if (object.ctx.actorId === actorId) return restartLocal(key, object, stallMs)
}

/** Put the object to sleep: what it is doing finishes, its writes commit, its file closes. Its booked wake-up stays armed. */
const sleepLocal = async (object: LocalObject) => {
  const c = object.ctx
  const sleeping = live.get(nameOf(object.cls, object.name))

  if (sleeping !== undefined) sleeping.stopping = true

  // A replay's events still under way are the recording's unfinished ones: nothing to wait for.
  if (!(await eventsEnded(c.actorId, replaying ? 0 : SLEEP_DRAIN_MS))) {
    const { retired, closing } = retireLocal(nameOf(object.cls, object.name), object)

    if (!replaying)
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
  object.fence.open = false
  await closeLocal(c.actorId, object.cls)
  object.journal?.ended()
}

/**
 * The object's finalizers (an app's usage flush) run as its last event, in its own turn: their writes are the object's, as any
 * event's, and not made beside whatever event runs then (or in the context of another object that put it to sleep). An event stuck
 * holding the turn past SLEEP_DRAIN_MS: they run anyway, without it (the fence refuses their storage then, and says so).
 */
const lastTurn = async (c: ActorContext, instance: Instance) => {
  const close = async () => await Effect.runPromise(Scope.close(instance.scope, Exit.void))
  let started = false
  let gaveUp = false

  const last = event(
    c.actorId,
    instance.cls,
    instance.name,
    async () => {
      if (gaveUp) return

      started = true
      await close()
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

  // Refused (the mailbox retired) or not had in time (an event stuck holding the turn): the finalizers run anyway.
  gaveUp = true
  say(
    "warn",
    `actor: ${nameOf(instance.cls, instance.name)}: no last turn within ${SLEEP_DRAIN_MS} ms; closed without one`,
    {
      actor: nameOf(instance.cls, instance.name),
    },
  )
  await close()
}

const sleepIdle = () => {
  const now = wallNow()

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

const putToSleep = (key: string, object: LocalObject) => {
  object.sleeping ??= sleepLocal(object).finally(() => {
    if (localObjects.get(key) === object) localObjects.delete(key)
  })

  return object.sleeping
}

/** Put the object with this id to sleep, if this process holds it (/_ops/actors/sleep). */
const sleepHere = async (id: string) => {
  for (const [key, object] of localObjects) {
    if (object.ctx.actorId !== id) continue

    await putToSleep(key, object)

    return true
  }

  return false
}

/** Put one object to sleep (its next call wakes it), in whichever of the machine's processes holds it. */
/** Break glass: give a stuck object's turn to the next in line, in whichever process holds it (events.ts releaseTurn). Who held it. */
export const releaseActorTurn = async (id: string): Promise<string | undefined> => {
  const mine = releaseTurn(id)

  if (mine !== undefined) return mine

  const answers = await fromPeers(
    `/admin/turns/release?id=${encodeURIComponent(id)}`,
    // SAFETY: a peer's /admin/turns/release answers releaseTurn's holder.
    async (r) => (await r.json()) as string,
  )

  return answers[0]
}

export const sleepActor = async (id: string): Promise<boolean> => {
  if (await sleepHere(id)) return true

  for (const port of peers.values()) {
    // oxlint-disable-next-line no-await-in-loop -- one process after another, until one holds it
    const answered = await unyieldedFetch(
      `http://127.0.0.1:${port}/sleep?id=${encodeURIComponent(id)}`,
      {
        method: "POST",
        headers: internalHeaders,
      },
    ).catch(() => undefined)

    if (answered?.ok === true) return true
  }

  return false
}

const ownerPort = (cls: string, name: string) => peers.get(ownerOf(cls, name))

/**
 * How long a call waits for the owner's port: a process serves before the supervisor has sent it every other process's port, and a
 * process started again has none until it's up (a call in that window failed at once, "whose port isn't known yet", at 4 processes).
 */
const PORT_WAIT_MS = 10_000

/** The port of the process holding the object, once the supervisor has said it (PORT_WAIT_MS at most). */
const portFor = async (cls: string, name: string) => {
  const deadline = wallNow() + PORT_WAIT_MS

  for (;;) {
    const port = ownerPort(cls, name)

    if (port !== undefined) return port

    const left = deadline - wallNow()

    if (left <= 0) return notHere(cls, name)

    // oxlint-disable-next-line no-await-in-loop -- each message from the supervisor may or may not hold this port
    await new Promise<void>((done) => {
      const told = () => {
        clearTimeout(timer)
        peersTold.delete(told)
        done()
      }

      const timer = setTimeout(told, left)

      peersTold.add(told)
    })
  }
}

/**
 * A call or a request, run on the object's instance here. One refused because that instance went to sleep before it had its turn
 * (put to sleep by hand, or its app deleted) never ran: it goes to the next instance, once, instead of failing its caller. While the
 * process stops it fails, as every new event does then. All of it is one away block of the caller: finding or starting the object
 * too, so a call refused before it reached the object (the process stopping) is an answer the journal keeps, as a replay asks it.
 */
const onInstance = async <A>(
  cls: string,
  name: string,
  run: (instance: Instance) => Promise<A>,
): Promise<A> => await away(async () => await reach(cls, name, run, 0))

const reach = async <A>(
  cls: string,
  name: string,
  run: (instance: Instance) => Promise<A>,
  attempt: number,
): Promise<A> => {
  const id = objectFileId(cls, name)

  try {
    const object = await ensureLocal(cls, name)
    const instance = await instanceAwake(object, cls)

    object.used = wallNow()

    return await run(instance)
  } catch (error) {
    // Only this object's sleep/restart before this event began: another object's restart from a nested call means this event ran.
    if (attempt >= 2 || hostStopping || !refusedAsleep(error, id)) throw error

    return await reach(cls, name, run, attempt + 1)
  }
}

const callOwned = async (
  cls: string,
  name: string,
  method: string,
  args: string,
  parent: string | undefined,
) => await onInstance(cls, name, (instance) => callHere(instance, method, argsOf(args), parent))

/** A request the object's restart caught under way answers 503: its outcome is unknown, and sending it again is the client's call. */
const fetchOwned = async (cls: string, name: string, request: Request) =>
  await onInstance(cls, name, (instance) => fetchHere(instance, request)).catch(
    (error: unknown) => {
      if (!(error instanceof ObjectRestarted) || error.actorId !== objectFileId(cls, name))
        throw error

      return new Response(`${error.message}\n`, {
        status: 503,
        headers: {
          "retry-after": "1",
          "x-openbelt-restarted": "1",
          "content-type": "text/plain",
        },
      })
    },
  )

const notHere = (cls: string, name: string): never => {
  throw new Error(
    `${nameOf(cls, name)} belongs to process ${ownerOf(cls, name)}, whose port isn't known yet`,
  )
}

/**
 * Calls and requests from objects to objects: an object calling itself runs the member in its turn; one this process owns runs here;
 * another's goes to its process. Replaying (`live` false), nothing is sent: local and forwarded calls both take one away block.
 */
const transportWith = (
  mine: (cls: string, name: string) => boolean,
  isLive: boolean,
): Transport => ({
  call: async (cls, name, method, args, parent) => {
    const held = current()

    if (held !== undefined && held.cls === cls && held.name === name && !held.ended) {
      const instance = live.get(nameOf(cls, name))

      if (instance !== undefined)
        return encode(await execute(instance, member(instance, method, argsOf(args)), parent))
    }

    if (!isLive) return await away(async () => await unsent(cls, name))

    if (mine(cls, name)) return await callOwned(cls, name, method, args, parent)

    return await forwardCall(await portFor(cls, name), cls, name, method, args, parent)
  },
  fetch: async (cls, name, request) => {
    if (!isLive) return await away(async () => await unsent(cls, name))

    if (mine(cls, name)) return await fetchOwned(cls, name, request)

    return await forwardFetch(await portFor(cls, name), cls, name, request)
  },
})

const unsent = async (cls: string, name: string): Promise<never> =>
  await Promise.reject(new Error(`replay: a call to ${nameOf(cls, name)} was not sent`))

/** Run this process's objects: arm the wake-ups it owns, sleep idle objects, and serve the machine's other processes. */
export const startHost = async (options: HostOptions): Promise<Host> => {
  namespace = options.namespace

  const where = joinPath(dataDir(), options.namespace)

  mkdirSync(where, { recursive: true })
  // Every workspace's data is in there: the platform's user alone may open it, not the sandboxes' or check_app's Chrome's.
  chmodSync(dataDir(), 0o700)

  // One file per process (each writes only the objects it owns; several opening one file at start raced, "database is locked").
  const ownWakeFile = `.wakes-${Math.max(0, SELF)}.sqlite`

  const openWake = (file: string) => {
    const db = new Database(joinPath(where, file), { create: true, strict: false })

    try {
      db.exec("PRAGMA busy_timeout = 5000")
      db.exec("PRAGMA journal_mode = WAL")
      // Synced with the WAL's next checkpoint, not on each booking: one write per booking on the main thread, no fsync of its own.
      db.exec("PRAGMA synchronous = NORMAL")

      const check = db.query("PRAGMA quick_check").values()[0]?.[0]

      if (check !== "ok") throw new Error(`quick_check: ${String(check).slice(0, 300)}`)

      db.exec(
        "CREATE TABLE IF NOT EXISTS wakes (key TEXT PRIMARY KEY, cls TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL)",
      )

      const found = db
        .query("SELECT cls, name, at FROM wakes")
        .values()
        .map(([cls, name, at]) => {
          if (typeof cls !== "string" || typeof name !== "string" || typeof at !== "number")
            throw new Error(`wake row of the wrong shape`)

          return { cls, name, at }
        })

      return { db, found }
    } catch (error) {
      db.close()
      throw error
    }
  }

  const setAsideWake = (file: string) => {
    const stamp = Date.now()

    for (const suffix of ["", "-wal", "-shm"]) {
      const from = joinPath(where, `${file}${suffix}`)

      try {
        if (lstatSync(from, { throwIfNoEntry: false }) !== undefined)
          renameSync(from, joinPath(where, `${file}${suffix}.damaged-${stamp}`))
      } catch {
        // Another process moved it aside first.
      }
    }

    return `${file}.damaged-${stamp}`
  }

  let needsRebuild = false
  let ownRows: Array<{ cls: string; name: string; at: number }> = []

  try {
    const opened = openWake(ownWakeFile)

    wakeIndex = opened.db
    ownRows = opened.found
  } catch (error) {
    const aside = setAsideWake(ownWakeFile)

    say(
      "error",
      `runtime: wake file ${ownWakeFile} was damaged (${error instanceof Error ? error.message : String(error)}); moved to ${aside} and rebuilding from object files`,
      { file: ownWakeFile, aside },
    )
    wakeIndex = openWake(ownWakeFile).db
    needsRebuild = true
  }

  // The wake-ups this process owns, booked before it (or the process before it) stopped: in any process's file, since a different
  // number of processes owns differently.
  const rows = [
    ...ownRows,
    ...readdirSync(where)
      .filter(
        (file) => file.startsWith(".wakes-") && file.endsWith(".sqlite") && file !== ownWakeFile,
      )
      .flatMap((file) => {
        try {
          const opened = openWake(file)

          opened.db.close()

          return opened.found
        } catch (error) {
          say(
            "warn",
            `runtime: wake file ${file} could not be read (${error instanceof Error ? error.message : String(error)}); rebuilding owned wake-ups`,
            { file },
          )
          needsRebuild = true

          return []
        }
      }),
  ]

  const mine = (cls: string, name: string) => PROCESS_COUNT === 1 || ownerOf(cls, name) === SELF

  let armed = 0

  for (const row of rows) {
    if (!mine(row.cls, row.name)) continue

    armLocalTimer(row.cls, row.name, row.at)
    armed++
  }

  if (needsRebuild) {
    void (async () => {
      let rebuilt = 0
      let read = 0

      for (const file of readdirSync(where)) {
        if (!file.endsWith(".sqlite") || file.startsWith(".")) continue

        const id = file.slice(0, -".sqlite".length)
        const match = /^([A-Za-z]+)-(.*)-[0-9a-f]{8}$/.exec(id)

        if (match === null) continue

        const [, cls = "", name = ""] = match

        if (objectFileId(cls, name) !== id || !mine(cls, name)) continue

        // oxlint-disable-next-line no-await-in-loop -- yield to the event loop between batches
        if (++read % 32 === 0) await Bun.sleep(0)

        try {
          const db = new Database(joinPath(where, file), { readonly: true })

          try {
            db.exec("PRAGMA busy_timeout = 0")

            const hasJobs = db
              .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__jobs'")
              .values()

            if (hasJobs.length > 0) {
              const at = db.query("SELECT MIN(run_at) FROM __jobs").values()[0]?.[0]

              if (typeof at === "number") {
                armLocalTimer(cls, name, at)
                wakeRow(`${cls}/${name}`, cls, name, at)
                rebuilt++
              }
            }
          } finally {
            db.close()
          }
        } catch {
          // Locked by an awake object (whose wake-ups are already armed) or unreadable.
        }
      }

      say("info", `runtime: rebuilt ${rebuilt} wake-ups from object files`, { rebuilt })
    })()
  }

  say("info", `runtime: local, ${armed} booked wake-ups armed`, { armed })

  setInterval(sleepIdle, 5000).unref()

  if (!replaying && STUCK_MS > 0) watchTurns(restartStuck)

  stopHost = async () => {
    hostStopping = true
    stopJobs()

    // The objects with an event under way as the process stops: their windows are an incident (events cut short, or never ending).
    // Captured first, at most STOP_CAPTURE_MS: an event that never ends holds the sleep below past the stop's cap.
    const busy = turnsNow().map((t) => t.actorId)
    const sink = windowSink()

    if (sink !== undefined && busy.length > 0)
      await Promise.race([
        capture(sink.dir, { why: "process stop", actors: busy, auto: true, last: true }).catch(
          (error: unknown) => {
            say("warn", `journal: the stop's capture failed: ${String(error)}`, {})
          },
        ),
        Bun.sleep(STOP_CAPTURE_MS),
      ])

    // putToSleep, as an idle sleep: each object is marked sleeping, so nothing that asks for it meanwhile gets its closing context.
    await Promise.all([...localObjects].map(async ([key, o]) => await putToSleep(key, o)))

    await sink?.drain()
    await flushBundleUploads(3000)
  }

  const sink = windowSink()

  if (sink !== undefined) {
    startBundleUploader(sink.dir)

    // A trigger (a 5xx, a turns: error line, a slow event) captures the objects it names, or its trace's.
    onIncident((why, about) => {
      void machineCapture({ why, auto: true, ...about }).catch((error: unknown) => {
        say("warn", `journal: a capture (${why}) failed: ${String(error)}`, {})
      })
    })

    // An event holding its turn too long is an incident while it holds (one that never ends never logs its slow: line).
    setInterval(() => {
      for (const t of turnsNow()) if (t.owner !== null) heldIncident(t.actorId, t.owner.ms)
    }, 5000).unref()

    // A process of this machine that died without stopping (a kill, a crash): its objects' last windows.
    setTimeout(() => {
      for (const pid of crashedProcesses(sink.dir)) {
        crashSeen(sink.dir, pid)
        void capture(sink.dir, {
          why: `process ${pid} ended without stopping`,
          auto: true,
          last: true,
          actors: readdirSync(joinPath(sink.dir, "o")).filter((actor) =>
            readdirSync(joinPath(sink.dir, "o", actor)).some((n) => n.split("-")[1] === pid),
          ),
        }).catch(() => undefined)
      }
    }, 5000).unref()
  }

  if (shared) {
    type Pipe = {
      readonly cls: string
      readonly name: string
      readonly sid: string
      peer?: LocalPeer | undefined
    }

    const server = Bun.serve<Pipe>({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 120,
      fetch: async (request, bun) => {
        // Only the platform's own processes: anything else on the machine reaches loopback too.
        if (!fromPlatform(request)) return new Response("forbidden\n", { status: 403 })

        const url = new URL(request.url)
        const cls = url.searchParams.get("cls") ?? ""
        const name = url.searchParams.get("name") ?? ""

        try {
          if (url.pathname === "/call") {
            // SAFETY: forwardCall's body.
            const sent = (await request.json()) as {
              method: string
              args: string
              parent: string | null
            }

            return Response.json(
              await callOwned(cls, name, sent.method, sent.args, sent.parent ?? undefined),
            )
          }

          if (url.pathname === "/fetch") {
            // SAFETY: forwardFetch's body.
            const original = requestOf((await request.json()) as SerializedRequest)

            return Response.json(await serializeResponse(await fetchOwned(cls, name, original)))
          }

          if (url.pathname === "/awake")
            return Response.json([...localObjects.values()].map((o) => o.ctx.actorId))

          // What this process kept for the operator's views (gateway /_ops/logs, trace, metrics): each process keeps its own.
          if (url.pathname === "/admin/logs")
            // SAFETY: machineLogs's query, as JSON.
            return Response.json(logsOf(JSON.parse(url.searchParams.get("q") ?? "{}") as LogQuery))

          if (url.pathname === "/admin/resolve")
            return new Response(resolveTrace(url.searchParams.get("id") ?? "") ?? "")

          if (url.pathname === "/admin/trace")
            return Response.json(
              traceView(
                url.searchParams.get("id") ?? "",
                url.searchParams.get("span") ?? undefined,
              ),
            )

          if (url.pathname === "/admin/metrics")
            return new Response(await Effect.runPromise(prometheusText))

          if (url.pathname === "/admin/turns") return Response.json(turnsNow())

          if (url.pathname === "/admin/journal/flush") {
            await windowSink()?.drain()

            return Response.json(true)
          }

          if (url.pathname === "/admin/journal/trace")
            return Response.json(actorsOfTrace(url.searchParams.get("id") ?? ""))

          if (url.pathname === "/admin/inflight") return Response.json(inflight(INFLIGHT))

          if (url.pathname === "/admin/turns/release") {
            const was = releaseTurn(url.searchParams.get("id") ?? "")

            return was === undefined
              ? new Response("not here\n", { status: 404 })
              : Response.json(was)
          }

          if (url.pathname === "/sleep") {
            const slept = await sleepHere(url.searchParams.get("id") ?? "")

            return new Response(slept ? "asleep\n" : "not here\n", { status: slept ? 200 : 404 })
          }

          if (url.pathname === "/ws") {
            const sid = url.searchParams.get("sid") ?? ""

            if (bun.upgrade(request, { data: { cls, name, sid } })) return undefined

            return new Response("couldn't upgrade\n", { status: 500 })
          }

          return new Response("not found\n", { status: 404 })
        } catch (error) {
          return new Response(String(error).slice(0, 500), { status: 502 })
        }
      },
      websocket: {
        open: (ws) => {
          ws.data.peer = attachHere(ws.data.cls, ws.data.name, ws.data.sid, {
            send: (data) => ws.send(data),
            close: (code, reason) => ws.close(code, reason),
          })

          if (ws.data.peer === undefined) ws.close(1011, "the socket's object isn't here")
        },
        message: (ws, message) => {
          ws.data.peer?.message(
            typeof message === "string" ? message : new Uint8Array(message).slice().buffer,
          )
        },
        close: (ws, code, reason) => ws.data.peer?.close(code, reason),
      },
    })

    process.send?.({ t: "peer", port: server.port ?? 0 } satisfies PeerMessage)
  }

  useTransport(transportWith(mine, true))

  return {
    attach: attachHere,
    peerSocket: (cls, name, sid) => {
      if (mine(cls, name)) return undefined

      const port = ownerPort(cls, name)

      return port === undefined
        ? undefined
        : `ws://127.0.0.1:${port}/ws?cls=${encodeURIComponent(cls)}&name=${encodeURIComponent(name)}&sid=${encodeURIComponent(sid)}`
    },
  }
}

/** One object: its class and name, its id, and whether a process of this machine holds it awake. */
export type ActorView = {
  readonly object: string
  readonly id: string
  readonly state: "awake" | "asleep"
  readonly created: string | null
}

/** What each other process of this platform answers at `path` on its internal server (nothing from one that doesn't answer). */
const fromPeers = async <A>(path: string, read: (response: Response) => Promise<A>) =>
  (
    await Promise.all(
      [...peers]
        .flatMap(([index, port]) => (index === SELF ? [] : [port]))
        .map(async (port) => {
          const answered = await unyieldedFetch(`http://127.0.0.1:${port}${path}`, {
            headers: internalHeaders,
            signal: AbortSignal.timeout(5000),
          }).catch(() => undefined)

          return answered?.ok === true ? [await read(answered)] : []
        }),
    )
  ).flat()

/** /_ops/logs for the whole platform: each process keeps the lines it logged. */
export const machineLogs = async (query: LogQuery): Promise<ReadonlyArray<LogRecord>> =>
  mergeLogs(
    [
      logsOf(query),
      ...(await fromPeers(
        `/admin/logs?q=${encodeURIComponent(JSON.stringify(query))}`,
        // SAFETY: a peer's /admin/logs answers logsOf's lines.
        async (r) => (await r.json()) as ReadonlyArray<LogRecord>,
      )),
    ],
    query.limit,
  )

/**
 * /_ops/trace for the whole platform: a call into an object another process owns ran its spans there. Asked by the span trace
 * this process resolved the id to, which only the process the request entered knows.
 */
export const machineTrace = async (id: string): Promise<TraceView> => {
  // The span trace the id ran in, from whichever process the request entered.
  const spanTrace =
    resolveTrace(id) ??
    (
      await fromPeers(`/admin/resolve?id=${encodeURIComponent(id)}`, async (r) => await r.text())
    ).find((answer) => answer !== "") ??
    id

  const ownTrace = traceView(id, spanTrace)

  return mergeTraces([
    ownTrace,
    ...(await fromPeers(
      `/admin/trace?id=${encodeURIComponent(id)}&span=${encodeURIComponent(spanTrace)}`,
      // SAFETY: a peer's /admin/trace answers traceView's view.
      async (r) => (await r.json()) as TraceView,
    )),
  ])
}

/** How long a stop waits for the capture of its busy objects before it puts them to sleep anyway. */
const STOP_CAPTURE_MS = 3000

/** What a capture names: objects (actor ids, or `cls/name`), a trace (an OpenBelt or span trace id), or a time range. */
export type MachineCapture = Omit<CaptureRequest, "actors"> & {
  readonly actors?: ReadonlyArray<string>
  readonly trace?: string
}

const actorIdOf = (named: string) => {
  const slash = named.indexOf("/")

  return slash < 0 ? named : objectFileId(named.slice(0, slash), named.slice(slash + 1))
}

/**
 * Capture for the whole machine (/_ops/journal/capture, and the triggers): a trace's objects from every process, every process's
 * records flushed, then one bundle. Undefined when the journal is off, a trigger's rate limit refuses, or nothing has a window.
 */
export const machineCapture = async (request: MachineCapture) => {
  const sink = windowSink()

  if (sink === undefined) return undefined

  const fromTrace =
    request.trace === undefined
      ? []
      : await (async () => {
          const id = request.trace ?? ""

          const span =
            resolveTrace(id) ??
            (
              await fromPeers(
                `/admin/resolve?id=${encodeURIComponent(id)}`,
                async (r) => await r.text(),
              )
            ).find((answer) => answer !== "") ??
            id

          return [
            ...actorsOfTrace(span),
            ...(
              await fromPeers(
                `/admin/journal/trace?id=${encodeURIComponent(span)}`,
                // SAFETY: a peer's /admin/journal/trace answers actorsOfTrace's ids.
                async (r) => (await r.json()) as ReadonlyArray<string>,
              )
            ).flat(),
          ]
        })()

  await fromPeers("/admin/journal/flush", async (r) => await r.json())

  const { trace: _trace, actors: _actors, ...rest } = request

  const made = await capture(
    sink.dir,
    request.actors === undefined && request.trace === undefined
      ? rest
      : { ...rest, actors: [...(request.actors ?? []).map(actorIdOf), ...fromTrace] },
  )

  if (made !== undefined) nudgeBundleUpload()

  return made
}

/** GET /_ops/journal: what the journal keeps on this machine, against its cap, and the bundles ready to download. */
export const journalStatus = () => {
  const sink = windowSink()

  if (sink === undefined) return { on: false }

  const bundles = existsSync(joinPath(sink.dir, "bundles"))
    ? readdirSync(joinPath(sink.dir, "bundles"))
        .filter((n) => n.endsWith(".obb"))
        .map((n) => ({ id: n, bytes: statSync(joinPath(sink.dir, "bundles", n)).size }))
    : []

  return {
    on: true,
    bytes: journalBytes(sink.dir),
    cap: CAP_BYTES,
    windowMs: WINDOW_MS,
    sealed: (process.env["OPENBELT_JOURNAL_KEY"] ?? "") !== "",
    objects: readdirSync(joinPath(sink.dir, "o")).length,
    dropped: sink.dropped(),
    upload: uploadStatus(sink.dir),
    bundles,
  }
}

/** A bundle's file by its name (`<id>.obb`), if this machine has it. */
export const journalBundle = (name: string) => {
  const sink = windowSink()

  if (sink === undefined || !/^[\w.-]+\.obb$/.test(name)) return undefined

  const path = joinPath(sink.dir, "bundles", name)

  return existsSync(path) ? Bun.file(path) : undefined
}

/** /_ops/metrics for the whole platform: each process's counters added up. */
export const machineMetrics = async (): Promise<string> =>
  mergeMetrics([
    await Effect.runPromise(prometheusText),
    ...(await fromPeers("/admin/metrics", async (r) => await r.text())),
  ])

/** /_ops/turns for the whole platform: each process's objects with an event under way or in line (events.ts turnsNow). */
export const machineTurns = async () => [
  ...turnsNow(),
  ...(
    await fromPeers(
      "/admin/turns",
      // SAFETY: a peer's /admin/turns answers its turnsNow() (the internal server, above).
      async (r) => (await r.json()) as ReturnType<typeof turnsNow>,
    )
  ).flat(),
]

/** How many spans under way /_ops/inflight gives, oldest first: a stuck object's callers pile up there by the hundred. */
const INFLIGHT = 500

/** /_ops/inflight for the whole platform: each process's spans under way, oldest first. */
export const machineInflight = async () =>
  [
    ...inflight(INFLIGHT),
    ...(
      await fromPeers(
        "/admin/inflight",
        // SAFETY: a peer's /admin/inflight answers its inflight() (the internal server, above).
        async (r) => (await r.json()) as ReturnType<typeof inflight>,
      )
    ).flat(),
  ]
    .toSorted((a, b) => a.at - b.at)
    .slice(0, INFLIGHT)

/** Every object of the namespace with a file, awake (held by a process of this machine) or asleep: /_ops/actors. */
export const localActors = async (): Promise<ReadonlyArray<ActorView>> => {
  const where = joinPath(dataDir(), namespace)

  const elsewhere = await Promise.all(
    [...peers.values()].map(async (port) => {
      const answered = await unyieldedFetch(`http://127.0.0.1:${port}/awake`, {
        headers: internalHeaders,
      }).catch(() => undefined)

      // SAFETY: the internal server's /awake answers a list of ids.
      return answered?.ok === true ? ((await answered.json()) as ReadonlyArray<string>) : []
    }),
  )

  const awake = new Set([
    ...[...localObjects.values()].map((o) => o.ctx.actorId),
    ...elsewhere.flat(),
  ])

  return readdirSync(where)
    .filter((file) => file.endsWith(".sqlite") && !file.startsWith("."))
    .map((file) => {
      const id = file.slice(0, -".sqlite".length)
      const cls = id.split("-")[0] ?? ""

      return {
        object: `${cls}/${id.slice(cls.length + 1)}`,
        id,
        state: awake.has(id) ? ("awake" as const) : ("asleep" as const),
        created: new Date(statSync(joinPath(where, file)).birthtimeMs).toISOString(),
      }
    })
}

// ---- replay (scripts/replay.ts) ----
//
// An object rebuilt from a recorded starting state, fed its recorded messages through the same paths a live process runs them on
// (callHere, fetchHere, the alarm, a page's socket). No wake-ups are armed and nothing is sent: the journal answers every wait.

let replaying = false

/** This process replays: objects' files are under <data>/<ns>, wake-ups are off, and calls go nowhere. */
export const replayHost = (ns: string) => {
  namespace = ns
  replaying = true
  useTransport(
    transportWith((cls, name) => PROCESS_COUNT === 1 || ownerOf(cls, name) === SELF, false),
  )
}

/** A recorded message, as the journal holds it (args decoded). */
export type ReplayMessage = {
  readonly kind: string
  readonly method?: string
  readonly args: ReadonlyArray<unknown>
  readonly socket?: string
  readonly parent?: string
}

/** The object's instance, started from its file if it isn't (its constructor runs). */
export const replayObject = async (cls: string, name: string) => {
  const object = await ensureLocal(cls, name)

  await instanceOf(object.ctx, cls)
}

/**
 * The instance's socket `id`, waiting up to 5 s for it: a page's message or close can be sent the moment the upgrade's event has the
 * turn, before its code reaches `upgrade()` (a preview's `_ws` reads its environment first). Live, the page can't send before the
 * 101; replayed, nothing orders the two but this wait.
 */
const socketIn = async (instance: Instance, id: string) => {
  const until = wallNow() + 5000

  for (;;) {
    const found = [...instance.sockets].find((s) => s.id === id)

    if (found !== undefined || wallNow() > until) return found

    // oxlint-disable-next-line no-await-in-loop -- polling for the upgrade's event to reach upgrade(), a replay only
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

/** Send the object one recorded message, on the path a live process runs it on. */
export const replayMessage = async (cls: string, name: string, message: ReplayMessage) => {
  const object = await ensureLocal(cls, name)
  const instance = await instanceOf(object.ctx, cls)

  switch (message.kind) {
    case "call":
      return await callHere(instance, message.method ?? "", message.args, message.parent)
    case "fetch":
      // SAFETY: a fetch's one argument is its request (decoded from the journal).
      return await fetchHere(instance, message.args[0] as Request)
    case "alarm":
      return await alarmHere(object, cls, name)
    case "socket-message":
    case "socket-close": {
      const socket = await socketIn(instance, message.socket ?? "")

      if (socket === undefined) throw new Error(`replay: no socket ${message.socket ?? "?"} here`)

      // SAFETY: a socket message's argument is its data; a close's are its code and reason (actor.ts wrote them).
      return message.kind === "socket-message"
        ? await socketMessage(instance, socket, message.args[0] as string | ArrayBuffer)
        : await socketClose(instance, socket, Number(message.args[0]), String(message.args[1]))
    }

    default:
      throw new Error(`replay: no way to send a "${message.kind}" message`)
  }
}

/** Put the replayed object to sleep (its file closed), so the next replay starts from its own copy. */
export const replayStop = async (cls: string, name: string) => {
  const key = nameOf(cls, name)
  const object = localObjects.get(key)

  if (object !== undefined) await putToSleep(key, object)
}
