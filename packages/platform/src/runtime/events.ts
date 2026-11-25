// One event at a time per object, kept by a mailbox. The rules live in turn.ts, a pure table the model checker
// (scripts/turns-model.ts) explores; this file runs it: it wakes whoever the table hands the turn to, and keeps the async context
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
import { AsyncLocalStorage } from "node:async_hooks"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import type * as Option from "effect/Option"
import { recordTurnViolation, recordTurnWait } from "./metrics.ts"
import { runtimeIncident, slowIncident } from "./journal-window.ts"
import { say, spanOfWire } from "./observe.ts"
import type { RawDb } from "./sql.ts"
import type { HoldingTurn } from "./storage.ts"
import * as T from "./turn.ts"
import { real, wallNow } from "./clock.ts"
import { setExitTurn, unyieldedFetch } from "./fetch.ts"

/** A directory each process writes its counts to (kernel bugs, refused misuse and refused storage, by kind and callsite). */
const REPORT_DIR = process.env["OPENBELT_TURNS_REPORT"]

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

/** Attach a journal (one at a time), or detach it with undefined. */
export const attachJournal = (attached: Journal | undefined) => {
  journal = attached
}

// ---- objects, events, contexts ----

/** One instance of an object: its mailbox, its events under way, whether it is still being built. */
type Gen = {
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

type Waiter = { readonly resolve: () => void; readonly reject: (error: Error) => void }

/**
 * The table's entity (T.newEntity's fields) with the runtime's view of it: a note from the table names an entity, and this finds its
 * Rt without a lookup. `rt` is cleared when the kernel is done with it (freed or refused), as a map entry was deleted.
 */
class Ent implements T.Entity {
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
const rtOf = (e: T.Entity | undefined) => (e instanceof Ent ? e.rt : undefined)

/** The entity holding `box`'s turn, as the runtime keeps it. */
const holderOf = (box: T.Box) =>
  box.holder === undefined ? undefined : rtOf(box.ents.get(box.holder))

/** An event or a callback, as the runtime keeps it beside its table entity. */
class Rt {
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
type Ctx = {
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

const ctxOf = (rt: Rt, where: T.Where, gen: number, waits: boolean): Ctx => ({
  rt,
  where,
  gen,
  waits,
  abandoned: false,
})

const als = new AsyncLocalStorage<Ctx>()

/** Each object's current instance. */
const gens = new Map<string, Gen>()

/** Each object database's instance (objectStarted): its storage is fenced by that instance's turn. */
const dbs = new WeakMap<RawDb, Gen>()

let ids = 0

const newGen = (actorId: string): Gen => ({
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
const genOf = (actorId: string) => {
  const found = gens.get(actorId)

  if (found !== undefined) return found

  const made = newGen(actorId)

  gens.set(actorId, made)

  return made
}

// ---- what the kernel refused or found broken, counted ----

type Counted = { count: number; readonly actor: string }

/** Kernel bugs (a broken rule of the table), by kind: any is a bug in turn.ts or here. */
const bugs = new Map<string, number>()

/** Platform code that broke a turn rule and was refused, by kind and callsite. */
const misuse = new Map<string, Counted>()

/** Storage refused by the fence, by kind and callsite. */
const fenced = new Map<string, Counted>()

/** What the kernel found broken in its own turn-keeping since the process started, by kind: scripts/turns-fuzz.ts fails on any. */
export const turnViolations = (): Readonly<Record<string, number>> => Object.fromEntries(bugs)

/** Kernel bugs, refused misuse and refused storage, by kind and callsite (OPENBELT_TURNS_REPORT writes it per process). */
export const turnsReport = () => ({
  bugs: Object.fromEntries(bugs),
  misuse: Object.fromEntries(misuse),
  fenced: Object.fromEntries(fenced),
})

/** At most one line per object and kind this often: the counts count every one. */
const LOG_MS = 60_000

const logged = new Map<string, { at: number; since: number }>()

/** A `turns:` error line (rate-limited per object and kind) and one more in openbelt_turn_violations_total{kind}. */
const alarm = (actorId: string, kind: string, text: string) => {
  recordTurnViolation(kind)
  reportSoon()

  const key = `${actorId} ${kind}`
  const last = logged.get(key)
  const now = wallNow()

  if (last !== undefined && now - last.at < LOG_MS) {
    last.since++

    return
  }

  logged.set(key, { at: now, since: 0 })
  runtimeIncident("turn-violation", actorId, `turns: ${kind}`)
  say(
    "error",
    `turns: ${actorId}: ${text} (${kind})${last === undefined || last.since === 0 ? "" : `; ${last.since} more since the last line`}`,
    { actor: actorId, kind, turns: turnsOf(actorId) },
  )
}

/** The first frame of the stack outside the kernel, the runtime's plumbing and Effect: whose code it was. */
const RUNTIME =
  /[/\\]runtime[/\\](?:events|turn|storage|sql|jobs|object|actor|sandbox)\.ts|node_modules|node:/

/** The kernel and storage themselves: never the answer to "whose code". */
const PLUMBING = /[/\\]runtime[/\\](?:events|turn|storage|sql|jobs)\.ts|node_modules|node:/

const frame = () => {
  const limit = Error.stackTraceLimit

  Error.stackTraceLimit = 30

  const stack = new Error().stack ?? ""

  Error.stackTraceLimit = limit

  const lines = stack.split("\n").slice(2)

  // None of the platform's own (an Effect fiber's frames are Effect's): the runtime's, short of the kernel and storage (actor.ts's
  // sleep, a finalizer).
  const found =
    lines.find((line) => line.includes("/") && !RUNTIME.test(line)) ??
    lines.find((line) => line.includes("/") && !PLUMBING.test(line))

  return found
    ?.trim()
    .replace(/^at\s+/, "")
    .replace(/^.*\/packages\/platform\/src\//, "")
    .replace(/^.*\/scripts\//, "scripts/")
}

/** The Effect span the running fiber is in, if code runs in one (cheap: read before an await loses the fiber). */
const spanName = () => {
  const span = Fiber.getCurrent()?.cache.span

  return span !== undefined && "name" in span ? span.name : undefined
}

/** Where code is, as best known: the event, the Effect span it runs in, its frame (JSC keeps the async callers across awaits). */
const callsite = (rt: Rt | undefined, span = spanName()) =>
  [rt?.what, span, frame()].filter((p) => p !== undefined && p !== "").join(" ← ") || "unknown"

/** Callsites kept per map: an event's name holds a request's path, so they could grow without end. Past it they count together. */
const KEYS = 1000

let fences = 0

/** Storage calls the fence refused since the process started (scripts/turns-fuzz.ts fails if any). */
export const fenceTotal = () => fences

const count = (into: Map<string, Counted>, key: string, actor: string) => {
  const kept =
    into.size < KEYS || into.has(key) ? key : `${key.split(" @ ")[0] ?? "?"} @ (more callsites)`

  const found = into.get(kept)

  if (found === undefined) into.set(kept, { count: 1, actor })
  else found.count++

  if (into === fenced) fences++
}

const countMisuse = (rt: Rt, kind: T.Misuse, where: string) => {
  count(misuse, `${kind} @ ${where}`, rt.actorId)
  alarm(rt.actorId, kind, `${rt.what}: ${kind}, refused, at ${where}`)
}

const seen = (rt: Rt) => (v: T.TurnViolation) => {
  if (T.isMisuse(v.kind)) {
    countMisuse(rt, v.kind, callsite(rt))

    return
  }

  bugs.set(v.kind, (bugs.get(v.kind) ?? 0) + 1)
  alarm(rt.actorId, v.kind, `the kernel broke its own rule with ${rt.what}; it goes on safely`)
}

/**
 * A transition of `rt`'s mailbox, with its violations counted and their fail-safes taken (T.apply, from the violation on). The
 * counter and the fallback are made only for a violation.
 */
const step = <A>(rt: Rt, transition: () => A, fallback: () => A): A => {
  try {
    return transition()
  } catch (error) {
    if (!(error instanceof T.TurnViolation)) throw error

    return T.apply(
      () => {
        throw error
      },
      seen(rt),
      fallback(),
    )
  }
}

let reportTimer: ReturnType<typeof setTimeout> | undefined = undefined

const writeReport = () => {
  reportTimer = undefined

  if (REPORT_DIR === undefined) return

  try {
    mkdirSync(REPORT_DIR, { recursive: true })
    writeFileSync(join(REPORT_DIR, `${process.pid}.json`), JSON.stringify(turnsReport()))
  } catch {
    // a report is a diagnostic: never a reason to fail
  }
}

const reportSoon = () => {
  if (REPORT_DIR === undefined || reportTimer !== undefined) return

  reportTimer = setTimeout(writeReport, 1000)
  reportTimer.unref()
}

if (REPORT_DIR !== undefined) process.on("exit", writeReport)

// ---- waking whoever the table says ----

const NO_NOTES: ReadonlyArray<T.Note> = []

const noNotes = () => NO_NOTES

const LEFT_FREE: T.Left = { left: "free", gen: -1, notes: NO_NOTES }

const leftFree = () => LEFT_FREE

const nothing = () => undefined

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

const refusal = (rt: Rt, why: "retired" | "cycle") => {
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

const deliver = (notes: ReadonlyArray<T.Note>) => {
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
const waitTurn = (rt: Rt): Promise<void> => {
  if (rt.gen.box.retired) return Promise.reject(new ObjectRestarted(rt.actorId, true))

  if (T.ready(rt.e)) return Promise.resolve()

  return new Promise((resolve, reject) => rt.waiters.push({ resolve, reject }))
}

/** The turn ended (the entity left or ended): its tells run now, after its writes are durable, holding nothing. */
const turnEnded = (rt: Rt) => {
  const told = rt.tells

  if (told === undefined) return

  rt.tells = undefined

  if (rt.gen.box.retired) return

  for (const f of told) runTell(rt, f)
}

const runTell = (rt: Rt | undefined, f: () => unknown) => {
  if (rt !== undefined && T.tell(rt.gen.box, rt.e.id, "away") === "drop") return

  const ctx: Ctx | undefined = rt === undefined ? undefined : ctxOf(rt, "away", rt.e.gen, false)

  void (async () => {
    if (rt !== undefined) {
      await flushes.get(rt.actorId)?.()

      if (T.tell(rt.gen.box, rt.e.id, "away") === "drop") return
    }

    await (ctx === undefined ? f() : als.run(ctx, f))
  })().catch((error: unknown) => {
    say(
      "error",
      `turns: ${rt?.actorId ?? "?"}: a tell of ${rt?.what ?? "no event"} failed (tell)`,
      {
        cause: error instanceof Error ? (error.stack ?? error.message) : String(error),
      },
    )
  })
}

const finish = (rt: Rt, ok: boolean, value: unknown) => {
  const retired = rt.gen.box.retired

  deliver(step(rt, () => T.end(rt.gen.box, rt.e.id), noNotes))
  rt.caller = undefined
  turnEnded(rt)

  // An event forcibly abandoned by a restart didn't finish: omitting its `end` record lets replay (--hangs) see it as stuck.
  if (!retired) journal?.ended?.({ actorId: rt.actorId, event: rt.e.id, ok, value })
}

// ---- events ----

/** What makes an object's writes so far durable, by object (set once its actor is up). */
const flushes = new Map<string, () => Promise<void>>()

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

/** The event running in this async context, if any (in its turn: an away block holds nothing and answers none). */
export const current = (): Rt | undefined => {
  const ctx = als.getStore()

  return ctx?.where === "turn" && !ctx.abandoned ? ctx.rt : undefined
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

  return await Promise.race([
    new Promise<boolean>((resolve) => gen.ended.push(() => resolve(true))),
    Bun.sleep(ms).then(() => false),
  ])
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
  const admitted = journal?.admit?.({ actorId, what, message })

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

// ---- leaving and coming back ----

/** A leave as the runtime keeps it: the table's answer, and whose it is. */
type Left = T.Left & { readonly rt: Rt }

/** The context code runs in, if it holds a turn it could leave: none in an away block or outside every event. */
const turnCtx = () => {
  const ctx = als.getStore()

  return ctx?.where === "turn" && !ctx.abandoned ? ctx : undefined
}

/** A second away of an event while one is out: refused, naming where it was made and how to write it. */
const awayRefusal = (rt: Rt, where: string) =>
  new Error(
    `${rt.what} started an away block while another is out, at ${where}: one away per event, so put the waits side by side inside one (Runtime.away(Effect.forEach(..., { concurrency })))`,
  )

/**
 * The entity in `ctx` leaves for an away block: its writes durable first (`flush`), then its turn to the next in line. The leave
 * itself when there is nothing to wait for first, else a promise of it chained on the flush: no async step of its own, which cost
 * every away a promise and a microtask.
 */
const leaveFrom = (ctx: Ctx, flush: boolean, span: string | undefined): Left | Promise<Left> => {
  const rt = ctx.rt

  // A second away: where it was made, while its callers are on the stack (after the flush's await they are gone).
  const early = rt.e.phase === "Away" || rt.e.phase === "Resuming" ? callsite(rt, span) : undefined
  const flushing = flush && !rt.ended ? flushes.get(rt.actorId)?.() : undefined

  return flushing === undefined
    ? leaveNow(ctx, early, span)
    : flushing.then(() => leaveNow(ctx, early, span))
}

const leaveNow = (ctx: Ctx, early: string | undefined, span: string | undefined): Left => {
  const rt = ctx.rt

  // Given up on while its writes were being made durable (a timeout during the flush): it holds nothing to leave. Leaving here gave
  // the event's turn away in the middle of its next read-modify-write (scripts/sim, write-after-timeout, seed 1769).
  if (ctx.abandoned) return { left: "free", gen: -1, notes: NO_NOTES, rt }

  const left = step(rt, () => T.leave(rt.gen.box, rt.e.id), leftFree)

  if (left.left === "retired") throw new ObjectRestarted(rt.actorId, true)

  if (left.left === "refused") throw awayRefusal(rt, early ?? callsite(rt, span))

  if (left.left === "released") {
    rt.awaySince = performance.now()
    turnEnded(rt)
  }

  deliver(left.notes)

  return { ...left, rt }
}

/**
 * The away block is over: its completion goes through the mailbox (or, given up on, the event resumes now). Answers the wait for its
 * turn back (none for a wait that kept it); the time it was away is booked when the turn is granted (deliver).
 */
const comeBack = (left: Left, interrupted: boolean): Promise<void> | undefined => {
  const { rt } = left

  if (left.left === "released") {
    rt.since = performance.now()
    rt.queuedAt = wallNow()
    rt.gen.moves++

    if (interrupted && rt.e.gen === left.gen)
      deliver(step(rt, () => T.abandon(rt.gen.box, rt.e.id), noNotes))
    else deliver(step(rt, () => T.complete(rt.gen.box, rt.e.id, left.gen), noNotes))
  }

  if (left.left === "in-turn") return undefined

  return waitTurn(rt)
}

const awayCtx = (left: Left): Ctx =>
  ctxOf(left.rt, left.left === "in-turn" ? "turn" : "away", left.gen, true)

const takeHanding = (rt: Rt) => {
  const host = rt.handing

  rt.handing = undefined

  return host
}

const journaled = (left: Left, flavor: AwayInfo["flavor"], run: () => Promise<unknown>) => {
  const hook = journal?.away
  const rt = left.rt

  if (hook === undefined) return run()

  return hook(
    {
      actorId: rt.actorId,
      event: rt.e.id,
      turn: rt.turns - 1,
      index: rt.aways++,
      flavor,
      held: left.left === "in-turn",
      host: takeHanding(rt),
      late: rt.ended,
    },
    run,
  )
}

/**
 * Wait on something outside the object without keeping its turn: an away block. What the event wrote so far is durable first. From
 * an away block (or outside any event) it just runs: there is no turn to give up.
 */
export const away = async <A>(f: () => Promise<A>): Promise<A> => {
  const store = als.getStore()

  // An event whose object restarted under it runs on in JS, but sends nothing more (a call, a request): what it does is no longer
  // anyone's. Its writes are refused by the storage fence and its database's fence (actor.ts fenced).
  if (store?.rt.gen.box.retired === true) throw new ObjectRestarted(store.rt.actorId, true)

  const ctx = turnCtx()

  if (ctx === undefined) return await f()

  const leaving = leaveFrom(ctx, true, spanName())
  const left = leaving instanceof Promise ? await leaving : leaving

  if (left.rt.gen.box.retired) throw new ObjectRestarted(left.rt.actorId, true)

  try {
    // SAFETY: a journal's away hook answers what `run` answers (the block's value), or a recorded one in its place.
    return await als.run(awayCtx(left), () => journaled(left, "promise", f) as Promise<A>)
  } finally {
    const back = comeBack(left, false)

    if (back !== undefined) await back
  }
}

/**
 * Take the event's turn back now, whatever away block is still out (a timeout gave up on it): it resumes through the mailbox, and
 * the block's late completion is dropped.
 */
const reclaimTurn = async () => {
  const ctx = turnCtx()

  if (ctx === undefined) return

  const rt = ctx.rt

  rt.since = performance.now()
  rt.queuedAt = wallNow()
  rt.gen.moves++
  deliver(step(rt, () => T.abandon(rt.gen.box, rt.e.id), noNotes))
  await waitTurn(rt)
}

/** A transaction begins: the event's waits keep its turn until the function returned is called. */
export const pinTurn = (): (() => void) => {
  const ctx = turnCtx()
  const rt = ctx?.rt

  if (rt === undefined || rt.e.phase !== "Holding" || rt.gen.box.holder !== rt.e.id)
    return () => undefined

  step(rt, () => T.pin(rt.gen.box, rt.e.id), nothing)

  return () => step(rt, () => T.unpin(rt.gen.box, rt.e.id), nothing)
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

    const hook = journal?.callback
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

/**
 * Fire and forget: `f` runs once the turn it was told in ends (the event leaves or ends), after its writes are durable, holding
 * nothing (its storage is refused). Outside a turn it runs at once.
 */
export const tell = (f: () => unknown): void => {
  const store = als.getStore()

  if (store === undefined) {
    runTell(undefined, f)

    return
  }

  const action = T.tell(store.rt.gen.box, store.rt.e.id, store.abandoned ? "away" : store.where)

  if (action === "drop") return

  if (action === "defer") (store.rt.tells ??= []).push(f)
  else runTell(store.rt, f)
}

// ---- the Effect flavors (Runtime.away, Runtime.idle, Runtime.tell, Runtime.holdingTimeout) ----

const awayEffect =
  (flush: boolean) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, Exclude<R, HoldingTurn>>,
  ): Effect.Effect<A, E, Exclude<R, HoldingTurn>> =>
    Effect.suspend(() => {
      const store = als.getStore()

      if (store?.rt.gen.box.retired === true)
        return Effect.die(new ObjectRestarted(store.rt.actorId, true))

      const ctx = turnCtx()

      if (ctx === undefined) return effect

      const span = spanName()

      // One async step, not three (acquire, use, release): each was a promise and a suspension of the fiber, a third of an away's cost.
      // Interrupted, it does what a release would: once the leave is done, the event resumes now (abandon) without waiting for the
      // block, whose late completion is dropped.
      return Effect.flatMap(Effect.context<Exclude<R, HoldingTurn>>(), (context) =>
        Effect.callback<A, E>((resume, signal) => {
          let left: Left | undefined = undefined
          let back: Promise<void> | undefined = undefined

          const goBack = (from: Left, interrupted: boolean) =>
            (back ??= comeBack(from, interrupted) ?? Promise.resolve())

          // A promise, even of a leave made at once or refused: the cancel below waits on it.
          const leaving = (async () => await leaveFrom(ctx, flush, span))()

          const run = async () => {
            const from = await leaving

            left = from

            // Interrupted while it left: the block never starts (the cancel below brings the event back).
            if (signal.aborted) return

            if (from.rt.gen.box.retired) {
              resume(Effect.die(new ObjectRestarted(from.rt.actorId, true)))

              return
            }

            // SAFETY: the journal's away hook answers what `run` answered (this Exit), or a recorded one of the same block.
            const exit = (await als.run(awayCtx(from), () =>
              journaled(
                from,
                "effect",
                async () =>
                  await Effect.runPromiseExit(Effect.provideContext(effect, context), {
                    signal,
                  }),
              ),
            )) as Exit.Exit<A, E>

            await goBack(from, Exit.hasInterrupts(exit))
            resume(exit)
          }

          run().catch((error: unknown) => {
            resume(Effect.die(error))
          })

          return Effect.promise(async () => {
            await leaving.catch(() => undefined)

            if (left !== undefined) await goBack(left, true)
          })
        }),
      )
    })

/**
 * `effect` as an away block: the event's writes durable first, then it runs holding nothing, and the event goes on in a fresh
 * turn. One per event at a time: waits side by side go inside it (`away(Effect.forEach(ids, call, { concurrency: 8 }))`), where
 * the code may not touch the object.
 */
export const awayE = awayEffect(true)

/** An away block for waiting on another event of the object (a latch, a turn of the retries): nothing is sent, so nothing to flush. */
export const idleE = awayEffect(false)

/**
 * Fire and forget: `effect` runs after the turn, holding nothing (its storage is refused). For work that touches only other
 * objects; work that touches this one is an event of its own (ObjectState.ownEvent).
 */
export const tellE = <A, E, R>(
  effect: Effect.Effect<A, E, Exclude<R, HoldingTurn>>,
): Effect.Effect<void, never, Exclude<R, HoldingTurn>> =>
  Effect.flatMap(Effect.context<Exclude<R, HoldingTurn>>(), (context) =>
    Effect.sync(() =>
      tell(async () => await Effect.runPromise(Effect.provideContext(effect, context))),
    ),
  )

/**
 * Effect.timeoutOption for code that may run in an object's event (the guard allows no other in packages/platform/src): `effect`
 * runs in a context of its own, and once the timeout gives up on it, what's left of it (a promise still going, a call's
 * continuation) leaves nothing and touches nothing: the event takes its turn back and goes on. Without that, a stub call given up
 * on while its callee was starting (callOwned's await ensureLocal) left the event's turn when it reached `away`, in the middle of the
 * event's next read-modify-write (scripts/sim, write-after-timeout).
 */
export const holdingTimeoutE =
  (duration: Duration.Input) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<Option.Option<A>, E, R> =>
    Effect.suspend(() => {
      const ctx = turnCtx()

      if (ctx === undefined) return Effect.timeoutOption(effect, duration)

      const sub: Ctx = { ...ctx, abandoned: false }

      return Effect.flatMap(Effect.context<R>(), (context) =>
        Effect.promise((signal) => {
          signal.addEventListener("abort", () => {
            sub.abandoned = true
          })

          return als.run(
            sub,
            async () =>
              await Effect.runPromiseExit(Effect.provideContext(effect, context), { signal }),
          )
        }).pipe(
          Effect.flatMap((exit) => exit),
          Effect.timeoutOption(duration),
          Effect.ensuring(Effect.promise(reclaimTurn)),
        ),
      )
    })

export { unyieldedFetch }

setExitTurn((run) => als.exit(run))

/** Marks a fetch Response whose body is read through `bodyAway` (journal.ts skips duplicating the body on the outer fetch record). */
export const STREAMED_BODY: unique symbol = Symbol("openbelt.streamedBody")

const markStreamed = (response: Response): Response => {
  if (
    response.body !== null &&
    response.status !== 204 &&
    response.status !== 205 &&
    response.status !== 304
  )
    Object.defineProperty(response, STREAMED_BODY, { value: true })

  return response
}

/**
 * Every request the platform sends (a connection's server, a webhook's sender) is a wait outside the object: an away of that one
 * wait, so an upstream that takes twenty seconds holds up that one call and not every page of the workspace.
 */
export const yieldOnFetch = () => {
  const sent = globalThis.fetch

  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
      away(() => sent(input, init).then(markStreamed)).then(bodyAway),
    sent,
  )
}

/** The answer's body is a wait outside the object too: each read of it is an away, so a slow stream (SSE) holds up no one else. */
const bodyAway = (response: Response): Response => {
  const body = response.body

  if (body === null) return response

  const reader = body.getReader()

  const stream = new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        const { done, value } = await away(() => reader.read())

        if (done) controller.close()
        else controller.enqueue(value)
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  )

  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

// ---- clock and randomness, through the kernel (a journal records or replays them) ----

/** An object's start-up code (its constructor), as `building` runs it: the object, and whether its start-up is over. */
const builds = new AsyncLocalStorage<{ readonly actorId: string; done: boolean }>()

/**
 * Run an object's start-up (actor.ts) in a context of its own, not inside the turn of whoever woke it (another object's event, a
 * timer): its waits and clock reads aren't that event's. Its storage needs no turn (objectStarted's `ready`). What it leaves running
 * (a fiber in the object's scope) keeps the context but not the start-up's place: `done` once `f` settles.
 */
export const building = <A>(actorId: string, f: () => Promise<A>): Promise<A> => {
  const mark = { actorId, done: false }

  return als.exit(() =>
    builds.run(mark, async () => {
      try {
        return await f()
      } finally {
        mark.done = true
      }
    }),
  )
}

/** Who asks, for the journal: an event holding its turn, an object being built, or someone it doesn't record (`holding` false). */
export type JournalWhere = {
  readonly actorId: string
  readonly event: number
  readonly turn: number
  readonly where: T.Where | "building" | "abandoned"
  /** In a turn its event holds now (or the object is being built): what it reads and writes is the object's own. */
  readonly holding: boolean
}

/**
 * The event holding `actorId`'s turn now, for code of that object whose own context holds nothing: an Effect fiber keeps the async
 * context it was forked in (McpDO's MCP server fibers: its start-up's, or an ended event's), so the work it does for the holder
 * carries another event's context. A journal attributes it to the holder; the fence doesn't (this is the journal's view only).
 */
const journalHolder = (actorId: string): JournalWhere | undefined => {
  const box = gens.get(actorId)?.box

  const rt = box === undefined || box.retired ? undefined : holderOf(box)

  return rt === undefined || rt.e.phase !== "Holding"
    ? undefined
    : { actorId, event: rt.e.id, turn: rt.turns - 1, where: "turn", holding: true }
}

export const journalContext = (): JournalWhere | undefined => {
  const ctx = als.getStore()

  if (ctx !== undefined) {
    const rt = ctx.rt

    // An inline callback runs in its event's context: the event holds the turn (pinned).
    const holds =
      ctx.where === "turn" &&
      !ctx.abandoned &&
      rt.e.phase === "Holding" &&
      rt.gen.box.holder === rt.e.id &&
      !rt.gen.box.retired

    const at: JournalWhere = {
      actorId: rt.actorId,
      event: rt.e.id,
      turn: rt.turns - 1,
      where: ctx.abandoned ? "abandoned" : ctx.where,
      holding: holds,
    }

    // An away block's code is the outside's (not replayed): only a turn's own context borrows the holder.
    return holds || ctx.where !== "turn" || ctx.abandoned ? at : (journalHolder(rt.actorId) ?? at)
  }

  const built = builds.getStore()

  if (built === undefined) return undefined

  if (!built.done)
    return { actorId: built.actorId, event: 0, turn: -1, where: "building", holding: true }

  return (
    journalHolder(built.actorId) ?? {
      actorId: built.actorId,
      event: 0,
      turn: -1,
      where: "building",
      holding: false,
    }
  )
}

const read = (kind: ReadInfo["kind"], value: number | string): number | string => {
  const hook = journal?.read

  if (hook === undefined) return value

  const at = journalContext()

  if (at === undefined || !at.holding) return value

  return hook({ actorId: at.actorId, event: at.event, turn: at.turn, kind }, value)
}

const readNumber = (kind: ReadInfo["kind"], value: number) => {
  const got = read(kind, value)

  return typeof got === "number" ? got : value
}

export const now = () => readNumber("now", real.now())

export const random = () => readNumber("random", real.random())

export const uuid = () => String(read("uuid", real.uuid()))

/**
 * A fact from outside the object that a turn reads and isn't a message or an away block's answer (whether a machine-wide slot was
 * free): through the journal, so a replay answers what the recorded turn saw.
 */
export const input = <V extends number | string>(name: string, value: V): V => {
  const got = read(`input:${name}`, value)

  // SAFETY: a journal answers an input with what it recorded for it, a value of the same kind.
  return (typeof got === typeof value ? got : value) as V
}

/** Random bytes into `array` (crypto.getRandomValues), through the journal as base64. */
export const randomBytes = <T extends ArrayBufferView | null>(array: T): T => {
  real.bytes(array)

  if (array === null || journal?.read === undefined) return array

  const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
  const got = read("bytes", Buffer.from(view).toString("base64"))

  if (typeof got === "string") view.set(Buffer.from(got, "base64").subarray(0, view.length))

  return array
}

/**
 * The callback the next away block of this turn hands out (the sandbox's db calls, sandbox.ts): a journal's replay calls it with
 * the recorded arguments, since the block itself doesn't run.
 */
export const handingOut = (
  host: ((...args: ReadonlyArray<never>) => Promise<unknown>) | undefined,
) => {
  const ctx = turnCtx()

  if (ctx !== undefined && journal !== undefined) ctx.rt.handing = host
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

// ---- /_ops/turns, and break glass ----

/** How many of a line /_ops/turns lists. */
const LINE_SHOWN = 5

/** An object's row of /_ops/turns; none when nothing of it is under way. */
const row = (gen: Gen, at: number) => {
  const box = gen.box

  if (box.retired || (box.holder === undefined && box.queue.length === 0 && box.ents.size === 0))
    return []

  const holder = holderOf(box)

  const events = [...box.ents.values()].flatMap((e) => {
    const rt = rtOf(e)

    return rt !== undefined && rt.e.kind === "event" && rt.e.phase !== "Queued" ? [rt] : []
  })

  return [
    {
      actorId: gen.actorId,
      owner: holder === undefined ? null : { who: holder.what, ms: Math.round(at - holder.since) },
      queued: box.queue.length,
      line: box.queue.slice(0, LINE_SHOWN).map((m) => {
        const rt = rtOf(box.ents.get(m.id))

        return {
          who: `${rt?.what ?? `#${m.id}`}${m.t === "resume" ? " (coming back)" : ""}`,
          ms: rt === undefined ? 0 : Math.round(at - rt.since),
        }
      }),
      events: events.map((rt) => ({
        what: rt.what,
        ms: Math.round(at - rt.began),
        holding: rt.e.phase === "Holding",
        waiting: rt.e.out,
        pinned: rt.e.pinned,
      })),
    },
  ]
}

/** One object's row (a `turns:` line's), without walking every object. */
const turnsOf = (actorId: string) => {
  const gen = gens.get(actorId)

  return gen === undefined ? [] : row(gen, performance.now())
}

/** Each object of this process with an event under way or in line: /_ops/turns. */
export const turnsNow = () => {
  const at = performance.now()

  return [...gens.values()].flatMap((gen) => row(gen, at)).toSorted((a, b) => b.queued - a.queued)
}

/**
 * Break glass (POST /_ops/turns/release): end the event holding the object's turn and give the turn to the next in line. What's
 * left of that event's code holds nothing (its storage is refused). Answers who held it, or undefined.
 */
export const releaseTurn = (actorId: string) => {
  const gen = gens.get(actorId)
  const holder = gen === undefined ? undefined : holderOf(gen.box)

  if (gen === undefined || holder === undefined) return undefined

  runtimeIncident("turn-released", actorId, "turns: released")
  say(
    "warn",
    `turns: ${actorId}: ${holder.what}'s turn taken by hand, ${gen.box.queue.length} in line`,
    { actor: actorId, turns: turnsOf(actorId) },
  )
  deliver(T.revoke(gen.box).notes)

  return holder.what
}

// ---- watchdog and automatic stuck-object retirement ----

/**
 * An answer waits for its event's writes to commit, until the function returned is called. With a holder that never moves, it
 * waits as someone in line does (`watchTurns`): unseen, a hung transaction with nobody in line kept the answer until STRICT_WAIT_MS
 * and let it out as if its writes were kept.
 */
export const waitsForCommit = (actorId: string): (() => void) => {
  const gen = gens.get(actorId)

  if (gen === undefined || gen.box.retired) return nothing

  gen.gated++

  return () => {
    gen.gated = Math.max(0, gen.gated - 1)
  }
}

/** A statement of the object's database answered: the object is moving (`watchTurns`). */
export const progressed = (actorId: string) => {
  const gen = gens.get(actorId)

  if (gen !== undefined && !gen.box.retired) gen.moves++
}

/**
 * Retire an object's current mailbox on a restart (or drain timeout): every event under way ends now (its caller gets
 * ObjectRestarted, started=true), queued events whose code never began get Retired (callers send them again to the fresh instance),
 * and the mailbox is retired so late writes and outbound calls are refused.
 */
export const retireObject = (actorId: string) => {
  const gen = gens.get(actorId)
  const evidence = turnsOf(actorId)
  const holder = gen === undefined ? undefined : holderOf(gen.box)
  const ended: Array<string> = []

  if (gen === undefined) {
    return {
      holder: undefined,
      span: undefined,
      ended,
      sentAgain: 0,
      failedInLine: 0,
      turns: evidence,
    }
  }

  const notes = gen.box.retired ? NO_NOTES : T.retire(gen.box)

  let sentAgain = 0
  let failedInLine = 0

  for (const n of notes) {
    if (n.t === "refuse") sentAgain++
    else if (n.t === "free" && n.e.id !== holder?.e.id) failedInLine++
  }

  deliver(notes)

  const running = [...gen.running]

  gen.running.clear()

  for (const rt of running) {
    ended.push(rt.what)
    const abandon = rt.abandon
    rt.abandon = nothing
    abandon(new ObjectRestarted(actorId, true))
  }

  return {
    holder: holder?.what,
    span: holder?.span,
    ended,
    sentAgain,
    failedInLine,
    turns: evidence,
  }
}

/**
 * How long an object's turn may sit with the same holder, others in line (or waiting for commit), and nothing moving before the
 * object is restarted. Slow work that moves is never stuck: a long transaction answers statements, a function run or fetch leaves.
 */
export const STUCK_MS = Number(process.env["OPENBELT_STUCK_SECONDS"] ?? "10") * 1000

const STALL_STEPS = [1, 2, 5]

/** Look at every object's turn every STUCK_MS / 4 (at least 100 ms): call `stuck` for each that is stuck. */
export const watchTurns = (stuck: (actorId: string, stallMs: number) => void) => {
  const every = Math.max(100, Math.min(1000, STUCK_MS / 4))
  let ticked = wallNow()

  return setInterval(() => {
    const t = wallNow()
    // The event loop was blocked (a long synchronous step): no object could move meanwhile, so the time says nothing about them.
    const blocked = t - ticked > 3 * every

    ticked = t

    // Sorted by actorId so deterministic simulation restarts simultaneous hangs in a deterministic order.
    const entries = [...gens].toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))

    for (const [actorId, gen] of entries) {
      if (gen.box.retired) continue

      if (blocked) gen.movedAt = t

      if (gen.moves !== gen.seenMoves) {
        gen.seenMoves = gen.moves
        gen.movedAt = t
      }

      if (gen.gated === 0) gen.gatedAt = undefined
      else gen.gatedAt ??= t

      const holder = holderOf(gen.box)
      const head = gen.box.queue[0]
      const oldestRt = head === undefined ? undefined : rtOf(gen.box.ents.get(head.id))

      const waitingSince = Math.min(
        oldestRt?.queuedAt ?? Number.POSITIVE_INFINITY,
        gen.gatedAt ?? Number.POSITIVE_INFINITY,
      )

      if (holder === undefined || waitingSince === Number.POSITIVE_INFINITY) continue

      const stall = t - Math.max(gen.movedAt, waitingSince)

      for (const s of STALL_STEPS)
        if (stall >= s * 1000 && gen.stallSaid < s) {
          gen.stallSaid = s
          say(
            "warn",
            `turns: ${actorId}: stalled ${s} s: ${holder.what} holds its turn, ${gen.box.queue.length} in line, nothing moved`,
            {
              actor: actorId,
              stallMs: stall,
              turns: turnsOf(actorId),
            },
          )
        }

      if (stall >= STUCK_MS) stuck(actorId, stall)
    }
    // Not unref'd: runs as long as the host does, and the simulator treats an active watchdog as live work.
  }, every)
}
