// The turn table: one object's mailbox and the phase of each event (or callback) on it, as plain data and pure transitions. No
// timers, promises or I/O: the runtime (events.ts) and the model checker (scripts/proofs/turns-model/index.ts) drive these same functions.
//
//   Queued ──grant──▶ Holding ──leave──▶ Away ──complete (its last away block)──▶ Resuming ──grant──▶ Holding ──end──▶ Ended
//
// An object has a FIFO mailbox: an event's start, an event's resume (its away block came back), a callback's start. Its head gets
// the turn when nobody holds it. Only a Holding event holds the turn. A wait inside a transaction (pinned) keeps the turn: the event
// stays Holding. An event that gives up on its away blocks (a timeout) bumps its generation: their late completions are dropped.
//
// Every illegal transition throws a TurnViolation, named, before it changes anything, carrying `recover`: the fail-safe, which keeps
// the object answering. A kernel bug costs one event at most, never the object; nothing loops (the pump takes one message per round,
// and `apply` gives up after a few nested recoveries). The fail-safes, by kind:
//
//   misuse: the platform's code did it; refused, and counted with its callsite
//     concurrent-leave     a second leave while the event is away: that wait fails (one away per event)
//     callback-after-end   a callback of an event that ended
//     stale-callback       a callback handed out by an away block its event gave up on
//     cycle                an event would wait behind a pinned holder that waits for it (its caller gets an error)
//   kernel bugs: any is a bug in this table or in events.ts
//     leave-before-grant   the code acts as holding nothing: its wait runs and nothing comes back
//     resume-unexpected    a completion for an event that isn't away: dropped
//     grant-mismatch       the mailbox's head isn't waiting for the turn: dropped, the next one gets it
//     holder-mismatch      the one giving the turn up doesn't hold it: the turn goes to the next in line anyway
//     pin-not-holding, unpin-unpinned, abandon-before-grant   ignored
//     pin-left             an event ended inside a transaction: unpinned, then ended
//     end-before-grant     an event ended that never had its turn: its start leaves the mailbox

export type Phase = "Queued" | "Holding" | "Away" | "Resuming" | "Ended"

export type Kind = "event" | "callback"

export type Entity = {
  readonly id: number
  readonly kind: Kind
  phase: Phase
  /** Away blocks in flight in this generation: 0 or 1. */
  out: number
  /** Bumped when the event gives up on its away blocks (abandon): their completions carry the old one and are dropped. */
  gen: number
  /** Transactions open: a leave keeps the turn. */
  pinned: number
}

export type Message = {
  readonly t: "start" | "resume" | "callback"
  readonly id: number
  readonly seq: number
}

export type Box = {
  holder: number | undefined
  queue: Array<Message>
  seq: number
  readonly ents: Map<number, Entity>
  /** The object stopped (slept, or woke as a new instance): this mailbox takes nothing more. */
  retired: boolean
}

/**
 * What the runtime does after a transition: `grant`, the entity now holds the turn (wake its waiters); `free`, the kernel ended
 * it (wake its waiters, who go on holding nothing); `refuse`, it was queued and will never run (fail its caller).
 */
export type Note =
  | { readonly t: "grant"; readonly e: Entity; readonly seq: number; readonly m: Message["t"] }
  | { readonly t: "free"; readonly e: Entity }
  | { readonly t: "refuse"; readonly e: Entity; readonly why: "retired" | "cycle" }

export const MISUSE = ["concurrent-leave", "callback-after-end", "stale-callback", "cycle"] as const

export type Misuse = (typeof MISUSE)[number]

export type Bug =
  | "leave-before-grant"
  | "resume-unexpected"
  | "grant-mismatch"
  | "holder-mismatch"
  | "pin-not-holding"
  | "unpin-unpinned"
  | "abandon-before-grant"
  | "pin-left"
  | "end-before-grant"

/** Not an Error: `apply` always catches it, and a stack for each cost a fuzz run 4%. */
export class TurnViolation {
  constructor(
    readonly kind: Misuse | Bug,
    readonly id: number,
    /** The fail-safe: applies it, and answers what the transition would have. */
    readonly recover: () => unknown,
  ) {}
}

export const isMisuse = (kind: string): kind is Misuse => MISUSE.some((m) => m === kind)

/** How many recoveries in a row `apply` follows (a recovery may find another broken rule) before it gives up. */
const RECOVERIES = 4

/**
 * Run a transition; on a violation, tell `seen` and take its fail-safe. `fallback` is the answer if the fail-safes themselves keep
 * failing (a bug in the table): the object goes on, and nothing loops.
 */
export const apply = <A>(transition: () => A, seen: (v: TurnViolation) => void, fallback: A): A => {
  let next: () => unknown = transition

  for (let i = 0; i < RECOVERIES; i++) {
    try {
      // SAFETY: a transition's fail-safe answers what the transition answers (each `recover` below is written so).
      return next() as A
    } catch (error) {
      if (!(error instanceof TurnViolation)) throw error

      seen(error)
      next = error.recover
    }
  }

  return fallback
}

export const newBox = (): Box => ({
  holder: undefined,
  queue: [],
  seq: 0,
  ents: new Map(),
  retired: false,
})

export const newEntity = (id: number, kind: Kind): Entity => ({
  id,
  kind,
  phase: "Queued",
  out: 0,
  gen: 0,
  pinned: 0,
})

/** Whether an entity's waiter may go on now: it holds the turn, or it is over (and goes on holding nothing). */
export const ready = (e: Entity) => e.phase === "Holding" || e.phase === "Ended"

const enqueue = (box: Box, t: Message["t"], id: number) => {
  box.queue.push({ t, id, seq: box.seq++ })
}

const unqueue = (box: Box, id: number) => {
  box.queue = box.queue.filter((m) => m.id !== id)
}

/** Hand the turn to the mailbox's head while nobody holds it: one message off per round, so it ends. */
const pump = (box: Box, notes: Array<Note>): Array<Note> => {
  while (box.holder === undefined) {
    const m = box.queue.shift()

    if (m === undefined) break

    const e = box.ents.get(m.id)
    const waiting = m.t === "resume" ? "Resuming" : "Queued"

    if (e === undefined || e.phase !== waiting) {
      const done = [...notes]

      throw new TurnViolation("grant-mismatch", m.id, () => pump(box, done))
    }

    e.phase = "Holding"
    box.holder = e.id
    notes.push({ t: "grant", e, seq: m.seq, m: m.t })
  }

  return notes
}

/** The holder gives the turn up (it leaves or ends): to the next in line. */
const release = (box: Box, e: Entity, notes: Array<Note>) => {
  if (box.holder !== e.id) {
    throw new TurnViolation("holder-mismatch", e.id, () => {
      box.holder = undefined

      return pump(box, notes)
    })
  }

  box.holder = undefined

  return pump(box, notes)
}

/** Drop an ended entity: what's left of its code holds nothing and takes nothing. */
const drop = (box: Box, e: Entity) => {
  // Only one waiting for the turn has a message in line: an event that ends holding its turn (the usual end) has none, and
  // looking cost half of a benchmark's time (every end filtered a line hundreds long).
  const inLine = e.phase === "Queued" || e.phase === "Resuming"

  e.phase = "Ended"
  e.out = 0
  e.pinned = 0
  box.ents.delete(e.id)

  if (inLine) unqueue(box, e.id)
}

/**
 * A new event in the mailbox. `chain`: the events that wait for it (the one whose away block started it, and theirs). It is refused
 * when the holder is one of them and pinned: it would wait for the holder, which keeps its turn until this ends.
 */
export const submit = (box: Box, e: Entity, chain: ReadonlyArray<number>): Array<Note> => {
  if (box.retired) return [{ t: "refuse", e, why: "retired" }]

  const holder = box.holder === undefined ? undefined : box.ents.get(box.holder)

  if (holder !== undefined && holder.pinned > 0 && chain.includes(holder.id))
    throw new TurnViolation("cycle", e.id, (): Array<Note> => [{ t: "refuse", e, why: "cycle" }])

  box.ents.set(e.id, e)
  enqueue(box, "start", e.id)

  return pump(box, [])
}

/**
 * How a leave went: `released` the turn; `in-turn`, a wait inside a transaction, which keeps it; `free`, the entity holds nothing
 * (it ended, or the kernel ended it): its wait runs and nothing comes back; `refused`, an away is out already; `retired`, the
 * object restarted (no zombie outbound calls). `gen`: the generation its completion must carry.
 */
export type Left = {
  readonly left: "released" | "in-turn" | "free" | "refused" | "retired"
  readonly gen: number
  readonly notes: ReadonlyArray<Note>
}

/** The entity starts an away block. */
export const leave = (box: Box, id: number): Left => {
  if (box.retired) return { left: "retired", gen: -1, notes: [] }

  const e = box.ents.get(id)

  if (e === undefined) return { left: "free", gen: -1, notes: [] }

  if (e.phase === "Queued")
    throw new TurnViolation("leave-before-grant", id, (): Left => ({
      left: "free",
      gen: -1,
      notes: [],
    }))

  if (e.phase === "Holding") {
    if (e.pinned > 0) return { left: "in-turn", gen: e.gen, notes: [] }

    const notes = release(box, e, [])

    e.phase = "Away"
    e.out = 1

    return { left: "released", gen: e.gen, notes }
  }

  // Away or Resuming: another away block while one is out (waits side by side from the turn's code).
  throw new TurnViolation("concurrent-leave", id, (): Left => ({
    left: "refused",
    gen: -1,
    notes: [],
  }))
}

/** An away block (of generation `gen`) came back: it queues the event's resume. */
export const complete = (box: Box, id: number, gen: number): Array<Note> => {
  const e = box.ents.get(id)

  // The event ended, or gave up on this block (abandon): dropped.
  if (e === undefined || gen !== e.gen) return []

  if (e.phase !== "Away" || e.out <= 0) throw new TurnViolation("resume-unexpected", id, () => [])

  e.out--

  if (e.out > 0) return []

  e.phase = "Resuming"
  enqueue(box, "resume", id)

  return pump(box, [])
}

/** The entity gives up on its away blocks (a timeout): it resumes through the mailbox now; their late completions are dropped. */
export const abandon = (box: Box, id: number): Array<Note> => {
  const e = box.ents.get(id)

  if (e?.phase === "Queued") throw new TurnViolation("abandon-before-grant", id, () => [])

  if (e === undefined || e.phase !== "Away") return []

  e.gen++
  e.out = 0
  e.phase = "Resuming"
  enqueue(box, "resume", id)

  return pump(box, [])
}

/** The entity's code is done. */
export const end = (box: Box, id: number): Array<Note> => {
  const e = box.ents.get(id)

  // Ended by the kernel already (releaseTurn, a restart): what's left of it holds nothing.
  if (e === undefined) return []

  if (e.phase === "Queued")
    throw new TurnViolation("end-before-grant", id, (): Array<Note> => {
      drop(box, e)

      return [{ t: "free", e }]
    })

  if (e.pinned > 0)
    throw new TurnViolation("pin-left", id, () => {
      e.pinned = 0

      return end(box, id)
    })

  const holding = e.phase === "Holding"

  drop(box, e)

  const notes: Array<Note> = [{ t: "free", e }]

  return holding ? release(box, e, notes) : notes
}

/** A transaction begins: the entity's waits keep its turn until `unpin`. */
export const pin = (box: Box, id: number): void => {
  const e = box.ents.get(id)

  if (e === undefined || e.phase !== "Holding")
    throw new TurnViolation("pin-not-holding", id, () => undefined)

  e.pinned++
}

export const unpin = (box: Box, id: number): void => {
  const e = box.ents.get(id)

  // Ended first (by its code or by the kernel): nothing to unpin.
  if (e === undefined) return

  if (e.pinned <= 0) throw new TurnViolation("unpin-unpinned", id, () => undefined)

  e.pinned--
}

/** How a callback runs: `inline` in its event's turn (the event holds it), `queued` as a message of its own, or `refused`. */
export type Called =
  | { readonly how: "inline" }
  | { readonly how: "queued"; readonly notes: ReadonlyArray<Note> }
  | { readonly how: "refused"; readonly why: "retired" | Misuse }

const queueCallback = (box: Box, cb: Entity): Called => {
  box.ents.set(cb.id, cb)
  enqueue(box, "callback", cb.id)

  return { how: "queued", notes: pump(box, []) }
}

/**
 * A callback into the object from outside (a sandbox's db call), handed out by entity `parentId`, from an away block of generation
 * `handedGen` (or from its turn: undefined). `cb` is what it runs as when it needs a turn of its own.
 */
export const callback = (
  box: Box,
  parentId: number,
  handedGen: number | undefined,
  cb: Entity,
): Called => {
  if (box.retired) return { how: "refused", why: "retired" }

  const parent = box.ents.get(parentId)

  const misuse: Misuse | undefined =
    parent === undefined
      ? "callback-after-end"
      : handedGen !== undefined && handedGen !== parent.gen
        ? "stale-callback"
        : undefined

  if (misuse !== undefined)
    throw new TurnViolation(misuse, cb.id, (): Called => ({ how: "refused", why: misuse }))

  if (parent?.phase === "Holding") return { how: "inline" }

  return queueCallback(box, cb)
}

/** Break glass (releaseTurn): the holder is ended by hand, and the turn goes to the next in line. */
export const revoke = (
  box: Box,
): { readonly e: Entity | undefined; readonly notes: ReadonlyArray<Note> } => {
  const e = box.holder === undefined ? undefined : box.ents.get(box.holder)

  box.holder = undefined

  if (e !== undefined) drop(box, e)

  return { e, notes: pump(box, e === undefined ? [] : [{ t: "free", e }]) }
}

/**
 * The object stops (it sleeps; its next start has a new mailbox): this one is done. What was queued never runs (refused); what was
 * under way goes on holding nothing, and its storage is refused (`fence`: stale-generation).
 */
export const retire = (box: Box): ReadonlyArray<Note> => {
  const notes: Array<Note> = []

  for (const e of box.ents.values()) {
    const queued = e.phase === "Queued"

    e.phase = "Ended"
    e.out = 0
    e.pinned = 0
    notes.push(queued ? { t: "refuse", e, why: "retired" } : { t: "free", e })
  }

  box.ents.clear()
  box.queue = []
  box.holder = undefined
  box.retired = true

  return notes
}

/** Where storage was asked from: an entity's turn code, or an away block of it. */
export type Where = "turn" | "away"

export type FenceTrip =
  | "no-event"
  | "stale-generation"
  | "other-object"
  | "ended"
  | "inside-away"
  | "not-holding"

/**
 * How a fire-and-forget `tell` runs: `drop` once the object retired (no zombie side effects), `defer` while the entity holds its
 * turn (runs after its turn ends), else `now` (from an away block or after a normal end).
 */
export type TellAction = "defer" | "now" | "drop"

export const tell = (box: Box, id: number, where: Where): TellAction => {
  if (box.retired) return "drop"

  const e = box.ents.get(id)

  return e !== undefined && where === "turn" && e.phase === "Holding" && box.holder === id
    ? "defer"
    : "now"
}

/**
 * Whether storage of the object whose mailbox is `storage` (undefined: not known) may be used by `asker` (undefined: no event
 * asked), from `where`: undefined if so, else why not.
 */
export const fence = (
  storage: Box | undefined,
  asker: { readonly box: Box; readonly id: number; readonly where: Where } | undefined,
): FenceTrip | undefined => {
  if (asker === undefined) return "no-event"

  const { box, id, where } = asker

  if (box.retired) return "stale-generation"

  if (storage !== undefined && storage !== box) return "other-object"

  const e = box.ents.get(id)

  if (e === undefined) return "ended"

  if (where === "away") return "inside-away"

  if (e.phase !== "Holding" || box.holder !== id) return "not-holding"

  return undefined
}
