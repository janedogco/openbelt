// The process's own clock and randomness, never journaled. A journal (journal.ts) routes the globals (Date.now, new Date(),
// Math.random, crypto.randomUUID, crypto.getRandomValues) through the kernel so an object's turns can be recorded and replayed;
// the runtime's own bookkeeping (log timestamps, when an object was last used, how long a statement waited) reads these instead, so
// it is not mistaken for something the object's code read. Kept on globalThis: whichever module loads first keeps the real ones.
const KEY = Symbol.for("openbelt/real-clock")

type Real = {
  readonly now: () => number
  readonly random: () => number
  readonly uuid: () => string
  readonly bytes: <T extends ArrayBufferView | null>(array: T) => T
  readonly Date: DateConstructor
}

// SAFETY: one slot on the global object under a private symbol, set only here.
const holder = globalThis as { [KEY]?: Real }

holder[KEY] ??= {
  now: Date.now.bind(Date),
  random: Math.random.bind(Math),
  uuid: crypto.randomUUID.bind(crypto),
  bytes: crypto.getRandomValues.bind(crypto),
  Date,
}

/** The real clock, randomness and Date, as they were before any journal patched the globals. */
export const real: Real = holder[KEY]

/** The wall clock, for the runtime's bookkeeping (never journaled). */
export const wallNow = (): number => real.now()

/** An ISO timestamp of the wall clock, for log lines (never journaled). */
export const wallIso = (): string => new real.Date(real.now()).toISOString()
