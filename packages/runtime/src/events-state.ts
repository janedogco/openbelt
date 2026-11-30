// Shared kernel state, types, and delivery primitives for events.ts and its sibling modules (events-diagnostics.ts,
// events-clock.ts, events-effect.ts). Kept as a leaf module so every sibling imports downward with no cycles.
import { AsyncLocalStorage } from "node:async_hooks"
import { wallNow } from "./clock.ts"
import { recordTurnWait } from "./metrics.ts"
import * as T from "./turn.ts"

// ---- what the platform hands the kernel, and what a journal sees ----

/** What started an event, as its caller passed it: its first turn's journal entry. */
export type Message = {
  readonly kind: "call" | "fetch" | "alarm" | "socket-message" | "socket-close" | "callback" | "own"
  readonly method?: string
  readonly args?: ReadonlyArray<unknown>
  /** A socket message's or close's socket (its id), so a replay finds the socket the upgrade made. */
  readonly socket?: string
  /** A call's caller's span (its trace goes on in the callee's): a replay passes it again, or its trace ids differ. */
  readonly parent?: string
}

export type TurnInfo = {
  readonly actorId: string
  readonly cls: string
  readonly name: string
  readonly what: string
  /** The event (or callback), unique in the process; a callback's event is `parent`. */
  readonly event: number
  readonly parent: number | undefined
  /** Its turns so far, 0 for the first. */
  readonly turn: number
  /** The message that handed it this turn: its start, a resume (an away block came back), a callback's start. */
  readonly by: T.Message["t"]
  /** On the first turn: what started it. */
  readonly message: Message | undefined
  /** The message's place in the mailbox (FIFO): replaying an object's events in this order replays its turns. */
  readonly seq: number
  /** A callback's place: which away block of its event handed it out, and which callback of the event it is (0 for the first). */
  readonly callback: { readonly away: number; readonly index: number } | undefined
}

export type AwayInfo = {
  readonly actorId: string
  readonly event: number
  /** The turn the event left from, and which away of the event this is (0 for the first). */
  readonly turn: number
  readonly index: number
  /** "promise": `run` answers the block's value (or rejects); "effect": `run` answers its Exit. */
  readonly flavor: "promise" | "effect"
  /** The event keeps its turn while the block runs (it waits inside a transaction): no resume comes back for it. */
  readonly held: boolean
  /** The callback the block hands out (the sandbox's db calls), if it said so (handingOut). */
  readonly host: ((...args: ReadonlyArray<never>) => Promise<unknown>) | undefined
  /** Its event had already ended: work the event started and didn't wait for left from its context. */
  readonly late: boolean
}

export type CallbackInfo = {
  readonly actorId: string
  /** The event whose away block handed the callback out, that block, and which callback of the event this is. */
  readonly parent: number
  readonly away: number
  readonly index: number
  /** Run inline in the event's turn (it waits inside a transaction), else in a turn of its own (`event` is its entity). */
  readonly inline: boolean
  readonly event: number | undefined
  /** Its event had already ended (a callback of a run the event didn't wait for). */
  readonly late: boolean
}

export type ReadInfo = {
  readonly actorId: string
  readonly event: number
  readonly turn: number
  /** "now", "random", "uuid", "bytes", or an input's name (`input`: a fact outside the object the turn read). */
  readonly kind: string
}

/**
 * A recorder (or a replayer) attached to the kernel: it sees every turn's message, wraps every away block (call `run` to do it
 * and record what it answered, or answer without running it to replay), and every clock and randomness read made through
 * `now`/`random`/`uuid` (answer the value to use). Each hook runs synchronously inside the kernel: keep it cheap.
 */
export type Journal = {
  readonly turn?: (info: TurnInfo) => void
  readonly away?: (info: AwayInfo, run: () => Promise<unknown>) => Promise<unknown>
  /** Answers the value the turn gets (a different kind than `value`'s is ignored: the turn gets `value`). */
  readonly read?: (info: ReadInfo, value: number | string) => number | string
  /** Wraps each callback into the object (inline or in a turn of its own): call `run` to run it and record what it answered. */
  readonly callback?: (
    info: CallbackInfo,
    args: ReadonlyArray<unknown>,
    run: () => Promise<unknown>,
  ) => Promise<unknown>
  /**
   * Asked before an event joins its object's mailbox: a replay holds an event the object sent itself (no message from outside)
   * until its recorded place comes. Undefined (or no hook): it joins at once.
   */
  readonly admit?: (info: {
    readonly actorId: string
    readonly what: string
    readonly message: Message | undefined
  }) => Promise<void> | undefined
  /** The event (or callback) ended: what it answered (`value`) or threw (`value` too, with `ok` false). */
  readonly ended?: (info: {
    readonly actorId: string
    readonly event: number
    readonly ok: boolean
    readonly value: unknown
  }) => void
}

let journal: Journal | undefined = undefined

export const getJournal = () => journal

/** Attach a journal (one at a time), or detach it with undefined. */
export const attachJournal = (attached: Journal | undefined) => {
  journal = attached
}

// ---- shared constants and errors ----

export const NO_NOTES: ReadonlyArray<T.Note> = []

export const noNotes = () => NO_NOTES

const LEFT_FREE: T.Left = { left: "free", gen: -1, notes: NO_NOTES }

export const leftFree = () => LEFT_FREE

export const nothing = () => undefined

/** An event refused because its object went to sleep (or its process stopped) before it had its turn: it didn't run. */
export class Retired extends Error {
  constructor(
    readonly actorId: string,
    message: string,
  ) {
    super(message)
  }
}

/**
 * The object restarted (`retireObject`): `started` false for an event whose code never began (its caller sends it again, to the
 * fresh object), true for one that was under way (what it did is unknown: its caller gets this as its answer).
 */
export class ObjectRestarted extends Error {
  constructor(
    readonly actorId: string,
    readonly started: boolean,
  ) {
    super(
      started
        ? `${actorId} restarted while this was under way: it was stuck; what it did before is kept, the rest is not. Send it again`
        : `${actorId} restarted before this began`,
    )
  }
}

/** Whether `error` is an event refused because its object went to sleep (or restarted) before its turn: sending it again is safe. */
export const refusedAsleep = (error: unknown, actorId?: string) =>
  (error instanceof Retired && (actorId === undefined || error.actorId === actorId)) ||
  (error instanceof ObjectRestarted &&
    !error.started &&
    (actorId === undefined || error.actorId === actorId))

// ---- objects, events, contexts ----

/** One instance of an object: its mailbox, its events under way, whether it is still being built. */
export type Gen = {
  readonly actorId: string
  readonly box: T.Box
  under: number
  readonly ended: Array<() => void>
  building: boolean
  /** Events and callbacks whose code is currently executing on this instance (abandoned on restart). */
  readonly running: Set<Rt>
  /** Counts moves (handoffs, completed waits, DB statements): hot path reads no clock; watchdog samples it. */
  moves: number
  seenMoves: number
  movedAt: number
  /** Output-gated answers waiting for commit (waitsForCommit), and when the watchdog first saw any. */
  gated: number
  gatedAt: number | undefined
  /** Longest stall step warned for the current holder. */
  stallSaid: number
}

export type Waiter = { readonly resolve: () => void; readonly reject: (error: Error) => void }

/**
 * The table's entity (T.newEntity's fields) with the runtime's view of it: a note from the table names an entity, and this finds its
 * Rt without a lookup. `rt` is cleared when the kernel is done with it (freed or refused), as a map entry was deleted.
 */
export class Ent implements T.Entity {
  phase: T.Phase = "Queued"

  out = 0

  gen = 0

  pinned = 0

  rt: Rt | undefined = undefined

  constructor(
    readonly id: number,
    readonly kind: T.Kind,
  ) {}
}

/** The runtime's entity of a table entity, while the kernel keeps it. */
export const rtOf = (e: T.Entity | undefined) => (e instanceof Ent ? e.rt : undefined)

/** The entity holding `box`'s turn, as the runtime keeps it. */
export const holderOf = (box: T.Box) =>
  box.holder === undefined ? undefined : rtOf(box.ents.get(box.holder))

/** An event or a callback, as the runtime keeps it beside its table entity. */
export class Rt {
  /** When it first held its turn (performance.now()). The clock is read as few times as can be: each read cost an event 0.1 us. */
  began = 0

  /** Since when it has stood in line (to start, or to resume); from a grant, since when it holds the turn. */
  since = performance.now()

  /** Wall clock instant when it last entered the mailbox queue (for the watchdog). */
  queuedAt = wallNow()

  /** Rejects the event's running promise when the object restarts under it (retireObject). */
  abandon: (error: ObjectRestarted) => void = nothing

  /** The caller's span (`traceId:spanId`), included in restart log lines. */
  span: string | undefined = undefined

  away = 0

  awaySince = 0

  turns = 0

  aways = 0

  /** Callbacks it handed out so far: the next one's number (the journal's place for it). */
  callbackIndex = 0

  /** The callback the next away block hands out (handingOut), for the journal. */
  handing: ((...args: ReadonlyArray<never>) => Promise<unknown>) | undefined = undefined

  /** A callback's place (its event's away block, its number), for the journal. */
  place: { readonly away: number; readonly index: number } | undefined = undefined

  readonly waiters: Array<Waiter> = []

  /** Told in its turn, run when the turn ends: made on the first (most turns tell nothing). */
  tells: Array<() => unknown> | undefined = undefined

  constructor(
    readonly e: Ent,
    readonly gen: Gen,
    readonly cls: string,
    readonly name: string,
    readonly what: string,
    /** Who waits for it: the entity whose away block started it, or whose callback it is. */
    public caller: Rt | undefined,
    /**
     * Kept only until its first turn's journal entry (deliver), then dropped, as `caller` is when it ends: a timer or a promise made in
     * its turn keeps its context, so the Rt, alive, and a request's `Request` and body with it (2k of them after a run of perf/mem.ts).
     */
    public message: Message | undefined,
  ) {}

  get actorId() {
    return this.gen.actorId
  }

  get ended() {
    return this.e.phase === "Ended"
  }

  /** Transactions it has open: its waits keep the turn. */
  get pinned() {
    return this.e.pinned
  }

  /** Whether this event's object instance was retired/restarted under it. */
  get retired() {
    return this.gen.box.retired
  }
}

/** Where code runs: in an entity's turn, or in an away block of it (holding nothing). `waits`: inside a wait the entity waits for. */
export type Ctx = {
  readonly rt: Rt
  readonly where: T.Where
  readonly gen: number
  readonly waits: boolean
  /**
   * Set when a timeout gave up on the code running here (holdingTimeout): what's left of it is no longer the event's. Its waits
   * leave nothing (the event goes on in its turn without it) and its storage is refused.
   */
  abandoned: boolean
}

export const ctxOf = (rt: Rt, where: T.Where, gen: number, waits: boolean): Ctx => ({
  rt,
  where,
  gen,
  waits,
  abandoned: false,
})

/** A leave as the runtime keeps it: the table's answer, and whose it is. */
export type Left = T.Left & { readonly rt: Rt }

export const als = new AsyncLocalStorage<Ctx>()

/** Each object's current instance. */
export const gens = new Map<string, Gen>()

/** What makes an object's writes so far durable, by object (set once its actor is up). */
export const flushes = new Map<string, () => Promise<void>>()

export const newGen = (actorId: string): Gen => ({
  actorId,
  box: T.newBox(),
  under: 0,
  ended: [],
  building: false,
  running: new Set(),
  moves: 0,
  seenMoves: 0,
  movedAt: wallNow(),
  gated: 0,
  gatedAt: undefined,
  stallSaid: 0,
})

/**
 * The object's current instance. One that stopped stays current until the object starts again (objectStarted): an event sent to
 * it meanwhile (a page's message to the instance that slept) is refused, not run on a mailbox of its own beside the next one.
 */
export const genOf = (actorId: string) => {
  const found = gens.get(actorId)

  if (found !== undefined) return found

  const made = newGen(actorId)

  gens.set(actorId, made)

  return made
}

/** The event running in this async context, if any (in its turn: an away block holds nothing and answers none). */
export const current = (): Rt | undefined => {
  const ctx = als.getStore()

  return ctx?.where === "turn" && !ctx.abandoned ? ctx.rt : undefined
}

/** The context code runs in, if it holds a turn it could leave: none in an away block or outside every event. */
export const turnCtx = () => {
  const ctx = als.getStore()

  return ctx?.where === "turn" && !ctx.abandoned ? ctx : undefined
}

export const refusal = (rt: Rt, why: "retired" | "cycle") => {
  if (why === "cycle") {
    const holder = holderOf(rt.gen.box)

    return new Error(
      `${rt.what} would wait forever for ${rt.actorId}: ${holder?.what ?? "its holder"} holds its turn in a transaction and waits for this call`,
    )
  }

  return new Retired(
    rt.actorId,
    `${rt.actorId} stopped (put to sleep) before ${rt.what} had its turn: it didn't run, so sending it again is safe`,
  )
}

export const deliver = (notes: ReadonlyArray<T.Note>) => {
  for (const note of notes) {
    const rt = rtOf(note.e)

    if (rt === undefined) continue

    if (note.t === "grant") {
      const at = performance.now()
      const waited = at - rt.since

      // From here, `since` is since when it holds the turn. The metric is the wait to start.
      rt.since = at
      rt.gen.moves++
      rt.gen.stallSaid = 0

      if (rt.turns === 0) {
        rt.began = at
        recordTurnWait(waited)
      }

      // Back from a released away: the time it held nothing.
      if (rt.awaySince > 0) {
        rt.away += at - rt.awaySince
        rt.awaySince = 0
      }

      journal?.turn?.({
        actorId: rt.actorId,
        cls: rt.cls,
        name: rt.name,
        what: rt.what,
        event: rt.e.id,
        parent: rt.e.kind === "callback" ? rt.caller?.e.id : undefined,
        turn: rt.turns,
        by: note.m,
        message: rt.message,
        seq: note.seq,
        callback: rt.place,
      })
      rt.turns++
      rt.message = undefined
    } else rt.e.rt = undefined

    if (rt.waiters.length === 0) continue

    for (const w of rt.waiters.splice(0)) {
      if (note.t === "refuse") w.reject(refusal(rt, note.why))
      else if (note.t === "free" && rt.gen.box.retired)
        w.reject(new ObjectRestarted(rt.actorId, true))
      else w.resolve()
    }
  }
}

/** Resolves once `rt` holds its turn, or is over (then it goes on holding nothing); rejects if refused or retired. */
export const waitTurn = (rt: Rt): Promise<void> => {
  if (rt.gen.box.retired) return Promise.reject(new ObjectRestarted(rt.actorId, true))

  if (T.ready(rt.e)) return Promise.resolve()

  return new Promise((resolve, reject) => rt.waiters.push({ resolve, reject }))
}
