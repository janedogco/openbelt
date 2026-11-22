// A deterministic event loop for the runtime's real code (FoundationDB / TigerBeetle style simulation). It replaces every way the
// process schedules work or reads the time (setTimeout, setInterval, setImmediate, Bun.sleep, Date, performance.now, Math.random,
// crypto's random values) with a virtual clock and one queue of tasks. Only the loop runs a task: one at a time, then every microtask
// that task set off, then the next. Of the tasks due at one instant, a seeded PRNG picks which lane goes next (lanes keep JS's own
// order: two setTimeouts of one delay run in the order set). Same seed, same program: the same run, task for task.
import { AsyncResource } from "node:async_hooks"

export type Rng = {
  readonly next: () => number
  readonly int: (n: number) => number
  readonly chance: (p: number) => boolean
  readonly pick: <T>(xs: ReadonlyArray<T>) => T
  readonly between: (lo: number, hi: number) => number
}

/** sfc32 seeded through splitmix32: fast, and good enough to pick schedules. */
export const rngOf = (seed: number): Rng => {
  let s = seed >>> 0

  const split = () => {
    s = (s + 0x9e3779b9) >>> 0
    let z = s
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0

    return (z ^ (z >>> 16)) >>> 0
  }

  let a = split()
  let b = split()
  let c = split()
  let d = split()

  const next = () => {
    a >>>= 0
    b >>>= 0
    c >>>= 0
    d >>>= 0
    let t = (a + b) | 0
    a = b ^ (b >>> 9)
    b = (c + (c << 3)) | 0
    c = (c << 21) | (c >>> 11)
    d = (d + 1) | 0
    t = (t + d) | 0
    c = (c + t) | 0

    return (t >>> 0) / 4294967296
  }

  for (let i = 0; i < 12; i++) next()
  const int = (n: number) => Math.floor(next() * n)

  return {
    next,
    int,
    chance: (p) => next() < p,
    pick: (xs) => xs[int(xs.length)] as never,
    between: (lo, hi) => lo + next() * (hi - lo),
  }
}

type Task = {
  readonly id: number
  at: number
  readonly seq: number
  readonly lane: string
  readonly fn: () => void
  ref: boolean
  readonly every: number | undefined
  cancelled: boolean
  readonly label: string
  /** Set by the host at start-up (its sleepIdle interval): kept across runs, put back at its first due time each run. */
  readonly host: boolean
  readonly first: number
}

/** The fixed instant every run starts at: Date.now() is the same in every run of a seed. */
export const EPOCH = Date.UTC(2026, 10, 22, 9, 0, 0)

const real = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
  setImmediate: globalThis.setImmediate,
  clearImmediate: globalThis.clearImmediate,
  dateNow: Date.now,
  perfNow: performance.now.bind(performance),
  sleep: Bun.sleep,
  random: Math.random,
  Date: globalThis.Date,
  getRandomValues: crypto.getRandomValues.bind(crypto),
  randomUUID: crypto.randomUUID.bind(crypto),
}

export const realNow = () => real.perfNow()

/** A seed from outside the simulation (the real Math.random), for runs that start at a random seed. */
export const realSeed = () => Math.floor(real.random() * 1_000_000_000)

/** A turn of the real event loop: every microtask queued so far has run when it resolves. */
export const realTick = () => new Promise<void>((resolve) => real.setImmediate(resolve))

/** A timer handle as the runtime uses one: unref/ref/hasRef, and a number for clearTimeout. */
class Handle {
  constructor(readonly task: Task) {}
  unref() {
    this.task.ref = false

    return this
  }
  ref() {
    this.task.ref = true

    return this
  }
  hasRef() {
    return this.task.ref
  }
  refresh() {
    return this
  }
  [Symbol.toPrimitive]() {
    return this.task.id
  }
}

export class Loop {
  now = EPOCH
  rng: Rng = rngOf(0)
  /**
   * What the code under test draws (Math.random, crypto): a stream of its own, so a draw the code makes in one run and not the next
   * (Effect's Hash caches a random hash per object, and objects outlive runs) can't move the schedule.
   */
  ambient: Rng = rngOf(1)
  /** Called before each task runs (a debugging trace of every task: SIM_TASKS=1). */
  onTask: ((label: string, lane: string) => void) | undefined
  #tasks: Array<Task> = []
  #byId = new Map<number, Task>()
  #seq = 0
  #ids = 0
  /** Tasks the loop has run this run. */
  ran = 0
  #root = new AsyncResource("sim-root")
  #hostSetup = false
  #hostTasks: Array<Task> = []

  /** Patch the globals. Do it before importing the runtime: some modules keep what they find at load. */
  install() {
    const loop = this
    const g = globalThis as Record<string, unknown>

    g["setTimeout"] = (fn: (...a: Array<unknown>) => void, ms?: number, ...args: Array<unknown>) =>
      loop.timer(
        () => fn(...args),
        ms ?? 0,
        "timer",
        undefined,
        `setTimeout(${Math.round(ms ?? 0)})`,
      )
    g["setInterval"] = (fn: (...a: Array<unknown>) => void, ms?: number, ...args: Array<unknown>) =>
      loop.timer(
        () => fn(...args),
        ms ?? 0,
        "timer",
        Math.max(1, ms ?? 0),
        `setInterval(${ms ?? 0})`,
      )
    g["setImmediate"] = (fn: (...a: Array<unknown>) => void, ...args: Array<unknown>) =>
      loop.timer(() => fn(...args), 0, "immediate", undefined, "setImmediate")

    const clear = (h: unknown) => {
      if (h instanceof Handle) h.task.cancelled = true
      else if (typeof h === "number") {
        const t = loop.#byId.get(h)

        if (t !== undefined) t.cancelled = true
      }
    }

    g["clearTimeout"] = clear
    g["clearInterval"] = clear
    g["clearImmediate"] = clear

    // SAFETY: Bun.sleep's signature, kept: a promise resolved after `ms` virtual milliseconds.
    ;(Bun as unknown as { sleep: (ms: number | Date) => Promise<void> }).sleep = (ms) =>
      new Promise<void>((resolve) => {
        loop.timer(
          resolve,
          typeof ms === "number" ? ms : ms.getTime() - loop.now,
          "timer",
          undefined,
          `Bun.sleep(${String(ms)})`,
        )
      })

    const RealDate = real.Date

    class SimDate extends RealDate {
      constructor(...args: Array<unknown>) {
        // SAFETY: Date's constructor overloads, passed through.
        if (args.length === 0) super(Math.floor(loop.now))
        else super(...(args as []))
      }
      static override now() {
        return Math.floor(loop.now)
      }
    }

    g["Date"] = SimDate
    performance.now = () => loop.now - EPOCH
    // Effect's monotonic clock (span times, Clock.monotonicTimeNanos) reads process.hrtime.bigint at each call.
    const nanos = () => BigInt(Math.round((loop.now - EPOCH) * 1_000_000))
    process.hrtime.bigint = nanos

    const hrtime = Object.assign(
      (previous?: [number, number]) => {
        const n =
          nanos() -
          (previous === undefined ? 0n : BigInt(previous[0]) * 1_000_000_000n + BigInt(previous[1]))

        return [Number(n / 1_000_000_000n), Number(n % 1_000_000_000n)] as [number, number]
      },
      { bigint: nanos },
    )

    process.hrtime = hrtime
    Math.random = () => loop.ambient.next()
    crypto.getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
      if (array === null) return array
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)

      for (let i = 0; i < bytes.length; i++) bytes[i] = loop.ambient.int(256)

      return array
    }
    crypto.randomUUID = () => {
      const h = Array.from({ length: 32 }, () => loop.ambient.int(16).toString(16)).join("")

      return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}` as `${string}-${string}-${string}-${string}-${string}`
    }
  }

  /** Mark what the host sets up at start (startHost's interval): such tasks are put back, fresh, at the start of every run. */
  hostSetup<T>(f: () => Promise<T>): Promise<T> {
    this.#hostSetup = true

    return f().finally(() => {
      this.#hostSetup = false
    })
  }

  timer(
    fn: () => void,
    ms: number,
    lane: string,
    every: number | undefined,
    label: string,
    root = false,
  ): Handle {
    const bound = root ? () => this.#root.runInAsyncScope(fn) : AsyncResource.bind(fn)
    const delay = Math.max(0, Number.isFinite(ms) ? ms : 0)

    const task: Task = {
      id: ++this.#ids,
      at: this.now + delay,
      seq: ++this.#seq,
      lane,
      fn: bound,
      ref: true,
      every,
      cancelled: false,
      label,
      host: this.#hostSetup,
      first: delay,
    }

    if (task.host) this.#hostTasks.push(task)
    this.#push(task)
    this.#byId.set(task.id, task)

    return new Handle(task)
  }

  /** Run `fn` after `ms` in a lane of its own (a message on the network), in no event's context (another process). */
  deliver(fn: () => void, ms: number, label: string): void {
    this.timer(fn, ms, `net:${this.#ids + 1}`, undefined, label, true)
  }

  /** Run `fn` after `ms`, in order with the lane's earlier tasks (a database thread answers in order), in the caller's context. */
  inLane(lane: string, fn: () => void, ms: number, label: string): void {
    const last = this.#tasks.reduce(
      (m, t) => (t.lane === lane && !t.cancelled ? Math.max(m, t.at) : m),
      0,
    )

    const h = this.timer(fn, ms, lane, undefined, label)
    h.task.at = Math.max(h.task.at, last)
    this.#sift()
  }

  #push(task: Task) {
    this.#tasks.push(task)
  }

  #sift() {
    // the queue is scanned for the minimum at each step; nothing to keep ordered
  }

  /** Tasks that keep the run alive (not unref'd, not cancelled). */
  get pending() {
    let n = 0

    for (const t of this.#tasks) if (t.ref && !t.cancelled) n++

    return n
  }

  /** What is queued, for a stuck run's report. */
  queued() {
    return this.#tasks
      .filter((t) => !t.cancelled)
      .map((t) => ({ at: t.at - EPOCH, lane: t.lane, label: t.label, ref: t.ref }))
  }

  /** Start a run: the clock back to EPOCH, the queue empty but for the host's own tasks, the PRNG seeded. */
  reset(seed: number) {
    this.now = EPOCH
    this.rng = rngOf(seed)
    this.ambient = rngOf(seed ^ 0x9e3779b9)
    this.ran = 0
    this.#seq = 0
    this.#tasks = []
    this.#byId.clear()

    for (const t of this.#hostTasks) {
      if (t.cancelled) continue
      t.at = EPOCH + t.first
      this.#tasks.push(t)
      this.#byId.set(t.id, t)
    }
  }

  /** The next task: the earliest instant, then a random lane among those due then, then that lane's oldest. */
  #take(): Task | undefined {
    let min = Number.POSITIVE_INFINITY
    let live = 0

    for (const t of this.#tasks) {
      if (t.cancelled) continue
      live++

      if (t.at < min) min = t.at
    }

    if (live === 0) {
      this.#tasks = []

      return undefined
    }

    if (live < this.#tasks.length / 2) this.#tasks = this.#tasks.filter((t) => !t.cancelled)
    const lanes = new Map<string, Task>()

    for (const t of this.#tasks) {
      if (t.cancelled || t.at !== min) continue
      const first = lanes.get(t.lane)

      if (first === undefined || t.seq < first.seq) lanes.set(t.lane, t)
    }

    const heads = [...lanes.values()].sort((a, b) => a.seq - b.seq)
    const task = heads.length === 1 ? heads[0] : this.rng.pick(heads)

    if (task === undefined) return undefined
    const i = this.#tasks.indexOf(task)
    this.#tasks.splice(i, 1)

    return task
  }

  /**
   * Run tasks until `done()` holds with no task that keeps the run alive left, the queue holds only unref'd tasks (nothing more can
   * happen: whatever hasn't ended never will), or the virtual clock passes `until`.
   */
  async runWatched(
    options: { readonly until: number; readonly maxTasks: number; readonly done: () => boolean },
    watch: () => void,
  ) {
    watch()

    for (;;) {
      if (this.pending === 0) {
        // Microtasks still in flight may set a task: let them run first.
        await realTick()

        if (this.pending === 0) return options.done() ? "done" : "quiescent"
      }

      if (this.ran >= options.maxTasks) return "runaway"
      const task = this.#take()

      if (task === undefined) return options.done() ? "done" : "quiescent"

      if (task.at - EPOCH > options.until) {
        this.#tasks.push(task)

        return "timeout"
      }

      this.now = Math.max(this.now, task.at)
      this.#byId.delete(task.id)

      if (task.every !== undefined && !task.cancelled) {
        task.at = this.now + task.every
        this.#tasks.push(task)
        this.#byId.set(task.id, task)
      }

      this.ran++
      this.onTask?.(task.label, task.lane)
      task.fn()
      await realTick()
      watch()
    }
  }

  async run(options: {
    readonly until: number
    readonly maxTasks: number
    readonly done: () => boolean
  }) {
    for (;;) {
      if (this.pending === 0) {
        // Microtasks still in flight may set a task: let them run first.
        await realTick()

        if (this.pending === 0) return options.done() ? "done" : "quiescent"
      }

      if (this.ran >= options.maxTasks) return "runaway"
      const task = this.#take()

      if (task === undefined) return options.done() ? "done" : "quiescent"

      if (task.at - EPOCH > options.until) {
        this.#tasks.push(task)

        return "timeout"
      }

      this.now = Math.max(this.now, task.at)
      this.#byId.delete(task.id)

      if (task.every !== undefined && !task.cancelled) {
        task.at = this.now + task.every
        this.#tasks.push(task)
        this.#byId.set(task.id, task)
      }

      this.ran++
      this.onTask?.(task.label, task.lane)
      task.fn()
      await realTick()
    }
  }

  /** Let the microtasks set off outside a task (a run's own setup) settle, without moving the clock. */
  async settle() {
    await realTick()
  }
}

export const loop = new Loop()
