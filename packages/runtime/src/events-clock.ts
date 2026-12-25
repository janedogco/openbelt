// Clock, randomness, and journal context reads routed through the kernel so a journal can record or replay them.
import { AsyncLocalStorage } from "node:async_hooks"
import { logicalNow, real } from "./clock.ts"
import { als, gens, getJournal, holderOf, type ReadInfo, turnCtx } from "./events-state.ts"
import type { Where } from "./turn.ts"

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
  readonly where: Where | "building" | "abandoned"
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
  const hook = getJournal()?.read

  if (hook === undefined) return value

  const at = journalContext()

  if (at === undefined || !at.holding) return value

  return hook({ actorId: at.actorId, event: at.event, turn: at.turn, kind }, value)
}

const readNumber = (kind: ReadInfo["kind"], value: number) => {
  const got = read(kind, value)

  return typeof got === "number" ? got : value
}

export const now = () => readNumber("now", logicalNow())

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

  if (array === null || getJournal()?.read === undefined) return array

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

  if (ctx !== undefined && getJournal() !== undefined) ctx.rt.handing = host
}
