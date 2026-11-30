// Violation counting, callsite attribution, /_ops/turns reporting, break-glass release, and stuck-object watchdog for events.ts.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as Fiber from "effect/Fiber"
import { wallNow } from "./clock.ts"
import {
  deliver,
  type Gen,
  gens,
  holderOf,
  NO_NOTES,
  nothing,
  ObjectRestarted,
  type Rt,
  rtOf,
} from "./events-state.ts"
import { runtimeIncident } from "./journal-window.ts"
import { recordTurnViolation } from "./metrics.ts"
import { say } from "./observe.ts"
import * as T from "./turn.ts"

/** A directory each process writes its counts to (kernel bugs, refused misuse and refused storage, by kind and callsite). */
const REPORT_DIR = process.env["OPENBELT_TURNS_REPORT"]

// ---- what the kernel refused or found broken, counted ----

type Counted = { count: number; readonly actor: string }

/** Kernel bugs (a broken rule of the table), by kind: any is a bug in turn.ts or here. */
const bugs = new Map<string, number>()

/** Platform code that broke a turn rule and was refused, by kind and callsite. */
const misuse = new Map<string, Counted>()

/** Storage refused by the fence, by kind and callsite. */
export const fenced = new Map<string, Counted>()

/** What the kernel found broken in its own turn-keeping since the process started, by kind: scripts/proofs/turns-fuzz.ts fails on any. */
export const turnViolations = (): Readonly<Record<string, number>> => Object.fromEntries(bugs)

/** Kernel bugs, refused misuse and refused storage, by kind and callsite (OPENBELT_TURNS_REPORT writes it per process). */
export const turnsReport = () => ({
  bugs: Object.fromEntries(bugs),
  misuse: Object.fromEntries(misuse),
  fenced: Object.fromEntries(fenced),
})

/** At most one line per object and kind this often: the counts count every one. */
const LOG_MS = 60_000

let lineShown = 5

let logged = new Map<string, { at: number; since: number }>()

/** Wire events.ts's LINE_SHOWN and rate-limit map (sim.ts rewrites LINE_SHOWN and clears logged at run start). */
export const configureDiagnostics = (
  shown: number,
  rateMap: Map<string, { at: number; since: number }>,
) => {
  lineShown = shown
  logged = rateMap
}

/** A `turns:` error line (rate-limited per object and kind) and one more in openbelt_turn_violations_total{kind}. */
export const alarm = (actorId: string, kind: string, text: string) => {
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
  /[/\\]runtime[/\\]src[/\\](?:events(?:-[a-z-]+)?|turn|storage|sql|jobs|object|actor|sandbox(?:-[a-z-]+)?)\.ts|node_modules|node:/

/** The kernel and storage themselves: never the answer to "whose code". */
const PLUMBING =
  /[/\\]runtime[/\\]src[/\\](?:events(?:-[a-z-]+)?|turn|storage|sql|jobs)\.ts|node_modules|node:/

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
    .replace(/^.*\/(?:packages\/(?:model|runtime|client)|apps\/platform)\/src\//, "")
    .replace(/^.*\/scripts\//, "scripts/")
}

/** The Effect span the running fiber is in, if code runs in one (cheap: read before an await loses the fiber). */
export const spanName = () => {
  const span = Fiber.getCurrent()?.cache.span

  return span !== undefined && "name" in span ? span.name : undefined
}

/** Where code is, as best known: the event, the Effect span it runs in, its frame (JSC keeps the async callers across awaits). */
export const callsite = (rt: Rt | undefined, span = spanName()) =>
  [rt?.what, span, frame()].filter((p) => p !== undefined && p !== "").join(" ← ") || "unknown"

/** Callsites kept per map: an event's name holds a request's path, so they could grow without end. Past it they count together. */
const KEYS = 1000

let fences = 0

/** Storage calls the fence refused since the process started (scripts/proofs/turns-fuzz.ts fails if any). */
export const fenceTotal = () => fences

export const count = (into: Map<string, Counted>, key: string, actor: string) => {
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
export const step = <A>(rt: Rt, transition: () => A, fallback: () => A): A => {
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

// ---- /_ops/turns, and break glass ----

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
      line: box.queue.slice(0, lineShown).map((m) => {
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
