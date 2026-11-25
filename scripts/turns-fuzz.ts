// Random schedules against the real turn code (runtime/events.ts, storage.ts's transactions, wait.ts's idle): many objects and
// events, waits side by side inside one away block that end in any order (and, now and then, side by side from the turn: refused),
// nested waits, calls into other objects (and back: cycles), callbacks from outside (reenter), abandoned waits, transactions
// (pinTurn) and interrupted idles. Three bugs of this code reached prod or nearly did, each one interleaving nobody wrote a test
// for; this writes thousands.
//
//   bun scripts/turns-fuzz.ts                    the fixed set `bun run check` runs (seeds 1..N, a few seconds)
//   bun scripts/turns-fuzz.ts --seed 1234        one schedule, its program printed: what a failure says to rerun
//   bun scripts/turns-fuzz.ts --seconds 60 --from 1000000    a longer soak from other seeds (--keep-going: count every failing seed)
//
// Fails (exit 1, the seed first) when
//   liveness: an event (or a wait it abandoned) never ends: nothing moved for HANG_MS;
//   safety:   two events of one object both ran holding its turn (each critical section says who it is);
//   leftover: everything ended, and an object still has a turn held, a line, or an event under way (turnsNow);
//   invariant: events.ts said its own turn-keeping broke (turnViolations), whatever it then did about it;
//   fence:    storage was asked for by an event that didn't hold its object's turn.
// Schedules use setImmediate hops and microtasks only, so a seed replays the same interleaving.
/* oxlint-disable no-await-in-loop -- a schedule's steps run in order, and schedules one at a time: a seed is one interleaving */
import * as Effect from "effect/Effect"
import { parseArgs } from "node:util"

const { values } = parseArgs({
  options: {
    seed: { type: "string" },
    from: { type: "string", default: "1" },
    schedules: { type: "string", default: "1500" },
    seconds: { type: "string" },
    "keep-going": { type: "boolean" },
  },
})

// Before the runtime loads: its log level is read once. A violation's error line would bury the seed.
process.env["OPENBELT_LOG_LEVEL"] ??= "fatal"

const {
  away,
  event,
  fenceTotal,
  objectStarted,
  reenter,
  retireObject,
  tell,
  turnsNow,
  turnViolations,
} = await import("../packages/platform/src/runtime/events.ts")

const { HOLDING_TURN, HoldingTurn, makeStorage } =
  await import("../packages/platform/src/runtime/storage.ts")

const { idle } = await import("../packages/platform/src/runtime/wait.ts")

/** Nothing moved for this long, with events still under way: stuck. A schedule's events all end in a few ms. */
const HANG_MS = 150

const MAX_DEPTH = 3

// ---- programs: data, so a failure can print the one it ran ----

type Wait = {
  /** Work in the event before the wait gives its turn up (callOwned wakes the object first): waits of one fan-out start apart. */
  readonly lead: number
  readonly pre: number
  readonly act:
    | { readonly t: "none" }
    | { readonly t: "call"; readonly obj: number; readonly body: ReadonlyArray<Step> }
    | { readonly t: "nested"; readonly waits: ReadonlyArray<Wait> }
    | { readonly t: "callbacks"; readonly hops: ReadonlyArray<number> }
  readonly post: number
}

type Step =
  | { readonly t: "crit"; readonly hops: number }
  | { readonly t: "inline"; readonly hops: number }
  | { readonly t: "tell" }
  /** `side`: the waits are made side by side from the turn (the 2026-11-22 shape): all but the first are refused. */
  | { readonly t: "waits"; readonly waits: ReadonlyArray<Wait>; readonly side: boolean }
  | { readonly t: "txn"; readonly hops: number; readonly away: number }
  | { readonly t: "idle"; readonly hops: number; readonly cut: number }
  | { readonly t: "abandon"; readonly wait: Wait; readonly after: number }

type Root = { readonly obj: number; readonly delay: number; readonly body: ReadonlyArray<Step> }

type Retire = { readonly obj: number; readonly delay: number }

type Program = {
  readonly objects: number
  readonly roots: ReadonlyArray<Root>
  readonly retires: ReadonlyArray<Retire>
}

/** mulberry32: a seed's whole schedule. */
const prng = (seed: number) => {
  let a = seed >>> 0

  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p: number) => next() < p,
  }
}

const generate = (seed: number): Program => {
  const r = prng(seed)

  // Swarm testing: each schedule leans on some features and leaves others out, so rare mixes come up.
  const knob = () => (r.chance(0.3) ? 0 : r.next())

  const p = {
    call: knob() * 0.5,
    nested: knob() * 0.4,
    callbacks: knob() * 0.5,
    txn: knob() * 0.4,
    idle: knob() * 0.4,
    abandon: knob() * 0.5,
    inline: knob() * 0.3,
    tell: knob() * 0.4,
    lead: knob(),
    fan: r.int(1, 8),
    side: knob() * 0.3,
    slow: r.int(0, 6),
  }

  const objects = r.int(1, 5)
  const hops = () => (r.chance(0.3) ? 0 : r.int(0, p.slow))

  const wait = (depth: number): Wait => {
    const roll = r.next()
    const total = p.call + p.nested + p.callbacks + 1e-9
    const pick = roll * Math.max(1, total)

    const act: Wait["act"] =
      pick < p.call && depth < MAX_DEPTH
        ? { t: "call", obj: r.int(0, objects - 1), body: body(depth + 1) }
        : pick < p.call + p.nested && depth < MAX_DEPTH
          ? { t: "nested", waits: Array.from({ length: r.int(1, 3) }, () => wait(depth + 1)) }
          : pick < total
            ? { t: "callbacks", hops: Array.from({ length: r.int(1, 3) }, hops) }
            : { t: "none" }

    return { lead: r.chance(p.lead) ? r.int(1, 6) : 0, pre: hops(), act, post: hops() }
  }

  const step = (depth: number): Step => {
    const roll = r.next()
    let at = 0
    const is = (q: number) => roll < (at += q * 0.25)

    if (is(p.txn)) return { t: "txn", hops: hops(), away: r.chance(0.5) ? hops() + 1 : 0 }

    if (is(p.idle)) return { t: "idle", hops: hops(), cut: r.chance(0.5) ? hops() : -1 }

    if (is(p.inline)) return { t: "inline", hops: hops() }

    if (is(p.tell)) return { t: "tell" }

    if (r.chance(0.5))
      return {
        t: "waits",
        waits: Array.from({ length: r.int(1, p.fan) }, () => wait(depth)),
        side: r.chance(p.side),
      }

    return { t: "crit", hops: hops() }
  }

  function body(depth: number): ReadonlyArray<Step> {
    const steps = Array.from({ length: r.int(1, depth === 0 ? 5 : 3) }, () => step(depth))

    // An abandoned wait ends its event: a timeout that gives up on a call ends the call that made it.
    return r.chance(p.abandon)
      ? [...steps, { t: "abandon", wait: wait(depth), after: hops() }]
      : steps
  }

  return {
    objects,
    roots: Array.from({ length: r.int(2, 24) }, () => ({
      obj: r.int(0, objects - 1),
      delay: r.int(0, 4),
      body: body(0),
    })),
    retires: r.chance(0.35)
      ? Array.from({ length: r.int(1, 2) }, () => ({
          obj: r.int(0, objects - 1),
          delay: r.int(1, 5),
        }))
      : [],
  }
}

// ---- running one ----

let progress = 0

const hop = () =>
  new Promise<void>((resolve) =>
    setImmediate(() => {
      progress++
      resolve()
    }),
  )

const hops = async (n: number) => {
  if (n === 0) {
    await Promise.resolve()
    progress++
  }

  for (let i = 0; i < n; i++) await hop()
}

/**
 * Promise.all that waits for every one before it fails: a wait that fails (a refused call, a second away) must not leave
 * its siblings running past the schedule's end, where the leftover oracle would take them for a held turn.
 */
const settleAll = async (waits: ReadonlyArray<Promise<unknown>>) => {
  const settled = await Promise.allSettled(waits)

  for (const r of settled) if (r.status === "rejected") throw r.reason
}

const runOne = async (seed: number, program: Program) => {
  // Objects of their own: a schedule left stuck (--keep-going) doesn't hold up the next.
  const actor = (obj: number) => `Fuzz${seed}-${obj}`
  const mine = () => turnsNow().filter((t) => t.actorId.startsWith(`Fuzz${seed}-`))
  const failures: Array<string> = []

  const fail = (text: string) => {
    failures.push(text)
  }

  // The safety oracle: who runs holding each live object instance's turn right now (nested sections of one holder count up).
  const inside = new Map<string, { who: string; depth: number }>()
  const retiredGens = new Set<string>()
  const genIds = Array.from({ length: program.objects }, () => 0)

  const crit = async (obj: number, genId: number, who: string, n: number) => {
    const slot = `${obj}@${genId}`
    const now = inside.get(slot)

    if (now !== undefined && now.who !== who)
      fail(`safety: ${who} and ${now.who} both ran holding ${actor(obj)}#${genId}'s turn`)

    if (now?.who === who) now.depth++
    else inside.set(slot, { who, depth: 1 })

    await hops(n)

    const after = inside.get(slot)

    if (after === undefined || after.who !== who)
      fail(`safety: ${after?.who ?? "nobody"} ran in ${actor(obj)}#${genId}'s turn inside ${who}'s`)
    else if (--after.depth === 0) inside.delete(slot)
  }

  const startInstance = async (obj: number) => {
    const genId = genIds[obj] ?? 0
    const db = { cls: "FuzzDO", execute: async () => await Promise.resolve({}) }

    // The object's storage, fenced by its turn.
    objectStarted(actor(obj), db, Promise.resolve(), new AbortController().signal)

    return { genId, storage: await makeStorage(db) }
  }

  const storages = await Promise.all(
    Array.from({ length: program.objects }, async (_, obj) => (await startInstance(obj)).storage),
  )

  const background: Array<Promise<unknown>> = []
  let errors = 0
  let ids = 0

  const runEvent = (obj: number, steps: ReadonlyArray<Step>) => {
    const id = `E${ids++}@${obj}`

    const inner = () => {
      const p = runSteps(obj, genIds[obj] ?? 0, id, steps)

      background.push(p.catch(() => undefined))

      return p
    }

    return event(actor(obj), "Fuzz", String(obj), inner, undefined, id)
  }

  const runWait = async (
    obj: number,
    genId: number,
    id: string,
    w: Wait,
    callback: (n: number) => Promise<void>,
  ): Promise<void> => {
    await hops(w.lead)
    await awayWait(obj, genId, id, w, callback)
  }

  const awayWait = (
    obj: number,
    genId: number,
    id: string,
    w: Wait,
    callback: (n: number) => Promise<void>,
  ): Promise<void> =>
    away(async () => {
      if (retiredGens.has(`${obj}@${genId}`))
        fail(`zombie-away: ${id} started an away block after ${actor(obj)}#${genId} retired`)

      // A call starts at once, as callOwned's does: the wait is for it (events.ts links the two, to find cycles).
      const call = w.act.t === "call" ? runEvent(w.act.obj, w.act.body) : undefined

      // Awaited after `pre`: a call refused before then (a cycle) is handled, not an unhandled rejection.
      call?.catch(() => undefined)

      await hops(w.pre)

      if (call !== undefined) await call
      else if (w.act.t === "nested")
        await settleAll(w.act.waits.map((inner) => runWait(obj, genId, id, inner, callback)))
      else if (w.act.t === "callbacks") await settleAll(w.act.hops.map((n) => callback(n)))

      await hops(w.post)
    })

  const runSteps = async (obj: number, genId: number, id: string, steps: ReadonlyArray<Step>) => {
    let calls = 0
    const storage = storages[obj]

    // Handed out while the event holds its turn, as functions.ts hands the sandbox its db: each call is part of the event, in its turn.
    const callback = reenter(
      async (n: number) => await crit(obj, genId, `${id}/callback${calls++}`, n),
    )

    for (const s of steps) {
      if (s.t === "crit") await crit(obj, genId, id, s.hops)
      else if (s.t === "inline") await reenter(async () => await crit(obj, genId, id, s.hops))()
      else if (s.t === "tell") {
        const slot = `${obj}@${genId}`

        tell(() => {
          if (retiredGens.has(slot))
            fail(`zombie-tell: ${id} ran a tell after ${actor(obj)}#${genId} retired`)
        })
      } else if (s.t === "waits") {
        const waits = () => settleAll(s.waits.map((w) => runWait(obj, genId, id, w, callback)))

        // Side by side inside one away block, as the platform writes a fan-out; or from the turn, where the second is refused.
        await (s.side || s.waits.length === 1 ? waits() : away(waits))
      } else if (s.t === "txn") {
        if (storage === undefined) throw new Error("unreachable: a storage per object")

        await Effect.runPromise(
          storage
            .transaction(
              Effect.promise(async () => {
                await crit(obj, genId, id, s.hops)

                // Pinned: a wait inside a transaction keeps the turn.
                if (s.away > 0) await away(() => hops(s.away))

                await crit(obj, genId, id, 0)
              }),
            )
            .pipe(Effect.provideService(HoldingTurn, HOLDING_TURN)),
        )
      } else if (s.t === "idle") {
        const idling = idle(Effect.promise(() => hops(s.hops)))

        // An interrupted idle (a race lost, a timeout) takes its turn back on the way out.
        await Effect.runPromise(
          s.cut < 0
            ? idling
            : Effect.raceFirst(
                idling,
                Effect.promise(() => hops(s.cut)),
              ).pipe(Effect.asVoid),
        )

        // Effect.raceFirst discards defects from the losing fiber's interrupt finalizer (real platform code uses
        // Runtime.holdingTimeout, which runs reclaimTurn in Effect.ensuring and aborts on ObjectRestarted).
        if (s.cut >= 0 && retiredGens.has(`${obj}@${genId}`)) return
      } else {
        // A call that fails (the lock refused a wait that would never end) fails its event: an answer, not a hang.
        const abandoned = runWait(obj, genId, id, s.wait, callback).catch(() => {
          errors++
        })

        background.push(abandoned)
        await Promise.race([abandoned, hops(s.after)])

        return
      }
    }
  }

  const before = JSON.stringify(turnViolations())
  const fencedBefore = fenceTotal()

  const roots = program.roots.map(async (root) => {
    await hops(root.delay)
    await runEvent(root.obj, root.body).catch(() => {
      errors++
    })
  })

  const retires = program.retires.map(async (r) => {
    await hops(r.delay)

    const oldGen = genIds[r.obj] ?? 0

    retiredGens.add(`${r.obj}@${oldGen}`)
    retireObject(actor(r.obj))
    genIds[r.obj] = oldGen + 1
    storages[r.obj] = (await startInstance(r.obj)).storage
  })

  const state = { settled: false }

  const all = (async () => {
    await Promise.all([...roots, ...retires])

    // An abandoned wait's own calls may abandon waits too, added while these end.
    for (let done = 0; done < background.length;) {
      const upTo = background.length

      await Promise.all(background.slice(done, upTo))
      done = upTo
    }

    state.settled = true
  })()

  // Liveness: a stuck schedule stops moving; one that moves is still going.
  let seen = -1
  let still = 0

  while (!state.settled) {
    await Promise.race([all, Bun.sleep(10)])

    if (state.settled) break

    if (progress === seen) still += 10
    else still = 0

    seen = progress

    if (still >= HANG_MS) {
      fail(`liveness: nothing moved for ${HANG_MS} ms with events under way`)
      break
    }
  }

  if (state.settled) {
    for (let i = 0; i < 5; i++) await hop()

    if (mine().length > 0) fail("leftover: everything ended, and an object's turn is still held")
  }

  const after = JSON.stringify(turnViolations())

  if (after !== before) fail(`invariant: events.ts reported ${after} (was ${before})`)

  if (program.retires.length === 0 && fenceTotal() !== fencedBefore)
    fail(`fence: refused ${fenceTotal() - fencedBefore} storage calls outside a turn`)

  if (failures.length === 0) return true

  console.error(`turns-fuzz: seed ${seed} failed: ${failures[0]}`)

  for (const more of failures.slice(1, 4)) console.error(`  also: ${more}`)

  console.error(
    `  ${errors} events failed with an error; rerun: bun scripts/turns-fuzz.ts --seed ${seed}`,
  )
  console.error(`  /_ops/turns would show: ${JSON.stringify(mine())}`)

  return false
}

const started = performance.now()

if (values.seed !== undefined) {
  const seed = Number(values.seed)
  const program = generate(seed)

  console.log(JSON.stringify(program))

  const ok = await runOne(seed, program)

  console.log(
    `seed ${seed}: ${ok ? "ok" : "FAILED"} in ${Math.round(performance.now() - started)} ms`,
  )
  process.exit(ok ? 0 : 1)
}

const from = Number(values.from)

const count = values.seconds === undefined ? Number(values.schedules) : Infinity

const deadline = values.seconds === undefined ? Infinity : started + Number(values.seconds) * 1000

let ran = 0

let failed = 0

for (let seed = from; ran < count && performance.now() < deadline; seed++, ran++) {
  if (await runOne(seed, generate(seed))) continue

  if (failed++ === 0)
    console.error(
      `  after ${ran + 1} schedules, ${Math.round(performance.now() - started)} ms (first failure)`,
    )

  if (values["keep-going"] !== true) process.exit(1)
}

const seconds = (performance.now() - started) / 1000

console.log(
  `turns-fuzz: ${ran - failed} of ${ran} schedules ok (seeds ${from}..${from + ran - 1}) in ${seconds.toFixed(1)} s, ${Math.round(ran / seconds)}/s`,
)

if (failed > 0) process.exit(1)
