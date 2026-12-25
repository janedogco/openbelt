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

const OFFSET_KEY = Symbol.for("openbelt/virtual-clock-offset")

const PATCHED_KEY = Symbol.for("openbelt/virtual-clock-patched")

// SAFETY: two private symbol slots on globalThis shared across duplicate module evaluations.
const vclockHolder = globalThis as { [OFFSET_KEY]?: number; [PATCHED_KEY]?: boolean }

/** Whether the dev/verify virtual clock is enabled in this process (never on in prod). */
export const virtualClockEnabled = (): boolean => process.env["OPENBELT_VIRTUAL_CLOCK"] === "1"

/** Current virtual clock offset in ms (0 unless virtual clock is enabled and advanced). */
export const clockOffset = (): number => {
  if (vclockHolder[OFFSET_KEY] === undefined && virtualClockEnabled()) {
    const initial = Number(process.env["OPENBELT_VIRTUAL_CLOCK_OFFSET"] ?? "0")

    vclockHolder[OFFSET_KEY] = Number.isFinite(initial) && initial > 0 ? initial : 0
  }

  return vclockHolder[OFFSET_KEY] ?? 0
}

/** Monotonically set the virtual clock offset in ms and return the new logical timestamp. */
export const setClockOffset = (offsetMs: number): number => {
  const cur = clockOffset()

  if (Number.isFinite(offsetMs) && offsetMs > cur) vclockHolder[OFFSET_KEY] = offsetMs

  return logicalNow()
}

/** The logical epoch clock: real wall clock plus any virtual clock offset. */
export const logicalNow = (): number => real.now() + clockOffset()

/** Patch global Date.now and new Date() to read logicalNow() when OPENBELT_VIRTUAL_CLOCK=1. */
export const installVirtualClock = (): void => {
  if (!virtualClockEnabled() || vclockHolder[PATCHED_KEY] === true) return

  vclockHolder[PATCHED_KEY] = true

  const RealDate = real.Date

  RealDate.now = () => logicalNow()

  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args: Array<unknown>, newTarget: (...a: Array<unknown>) => unknown) =>
      Reflect.construct(target, args.length === 0 ? [logicalNow()] : args, newTarget),
    apply: () => new RealDate(logicalNow()).toString(),
  })
}

/** The wall clock, for the runtime's bookkeeping (never journaled). */
export const wallNow = (): number => real.now()

/** An ISO timestamp of the wall clock, for log lines (never journaled). */
export const wallIso = (): string => new real.Date(real.now()).toISOString()
