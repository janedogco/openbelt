// Deterministic simulation of OpenBelt's object runtime: the real events.ts, actor.ts (startHost, callOwned, callHere, fireLocal,
// sleepLocal), object.ts, storage.ts, sql.ts and jobs.ts, run by a seeded loop with a virtual clock (loop.ts). Simulated: each
// object's database (simdb.ts: real SQLite in memory, seeded latency), the network between processes (here: a forwarded call's
// delivery, latency, loss and resets), and the clients. One seed = one run: a world of Hub/Leaf objects (world.ts) and a stream of
// requests and faults, all chosen from the seed.
//
// Import this module first: it patches the globals and swaps the database module before the runtime loads.
import { readFileSync } from "node:fs"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EPOCH, loop, realNow, rngOf, type Rng } from "./loop.ts"

const root = join(import.meta.dir, "../..")

const runtime = join(root, "packages/platform/src/runtime")

process.env["OPENBELT_LOG_LEVEL"] = "warn"

process.env["OPENBELT_DATA"] = mkdtempSync(join(tmpdir(), "openbelt-sim-"))
// Only the host's wake-up index lives there (the objects' databases are in memory): gone with the process.
process.on("exit", () =>
  rmSync(process.env["OPENBELT_DATA"] ?? "", { recursive: true, force: true }),
)

process.env["OPENBELT_ACTOR_SLEEP_SECONDS"] = "3"

delete process.env["OPENBELT_PROCESSES"]

Bun.plugin({
  name: "openbelt-sim",
  setup(build) {
    build.onLoad({ filter: /runtime\/localdb\.ts$/ }, () => ({
      contents: `export * from ${JSON.stringify(join(import.meta.dir, "simdb.ts"))}`,
      loader: "ts",
    }))
    // Labels only: each event's `what` gets a number (`Hub.touch #12`), so a trace tells two events of one method apart. No logic
    // changes: the text replaced is the turn's first line.
    build.onLoad({ filter: /runtime\/events\.ts$/ }, (args) => {
      const source = readFileSync(args.path, "utf8")

      const first = "  const held = new Held(lockOf(actorId), cls, name, what, calling)\n"

      if (source.split(first).length !== 2)
        throw new Error("sim: events.ts's turn() changed; update the label hook in sim.ts")

      return {
        // And /_ops/turns lists the whole line, not its first 5 (the diagnosis needs every take-back in it).
        contents: `${source.replace(first, `  what = \`\${what} #\${++simEventIds}\`\n${first}`).replace("line: lock.line(5)", "line: lock.line(1000)")}\nlet simEventIds = 0\nexport const simResetIds = () => {\n  simEventIds = 0\n}\n`,
        loader: "ts",
      }
    })
    // The transport the host set, so the simulated network can wrap it (object.ts keeps it private).
    build.onLoad({ filter: /runtime\/object\.ts$/ }, (args) => ({
      contents: `${readFileSync(args.path, "utf8")}\nexport const simTransport = () => transport\n`,
      loader: "ts",
    }))
  },
})

loop.install()

const Effect = await import("effect/Effect")

const Exit = await import("effect/Exit")

const Cause = await import("effect/Cause")

const actor = await import(join(runtime, "actor.ts"))

const events = await import(join(runtime, "events.ts"))

const object = (await import(
  join(runtime, "object.ts")
)) as typeof import("../../packages/platform/src/runtime/object.ts") & {
  simTransport: () => import("../../packages/platform/src/runtime/object.ts").Transport
}

const { objectFileId } = await import(join(runtime, "object-id.ts"))

const simdb = await import("./simdb.ts")

const world = await import("./world.ts")

type Transport = import("../../packages/platform/src/runtime/object.ts").Transport

// ---- the run's record ----

let trace: Array<string> = []

let violations: Array<{ kind: string; detail: string; at: number }> = []

const names = new Map<string, string>()

const vt = () => ((loop.now - EPOCH) / 1000).toFixed(4).padStart(9)

const ID = /\b(?:Hub|Leaf)-[\w.-]+?-[0-9a-f]{8}\b/g

const logical = (text: string) =>
  text.includes("-") ? text.replace(ID, (id) => names.get(id) ?? id) : text

const say = (line: string) => trace.push(`${vt()}s ${line}`)

world.probe.trace = say

// Every task the loop runs, in the trace (SIM_TASKS=1): for chasing a run that isn't deterministic.
if (process.env["SIM_TASKS"] === "1") loop.onTask = (label, lane) => say(`task ${label} [${lane}]`)

world.probe.violation = (v) => {
  violations.push({ ...v, at: loop.now - EPOCH })
  say(`VIOLATION ${v.kind}: ${v.detail}`)
}

// The runtime's own log lines (slow turns, failed alarms, actors waking) go into the trace.
const stderrWrite = process.stderr.write.bind(process.stderr)

let capture = false

process.stderr.write = (chunk: string | Uint8Array, ...rest: Array<unknown>) => {
  if (!capture) return stderrWrite(chunk, ...(rest as []))

  for (const line of String(chunk).split("\n")) {
    if (line === "") continue

    try {
      const r = JSON.parse(line) as { level: string; msg: string }
      // Not its cause: the engine gives the same failure's stack sometimes as "Error: <message>", sometimes as just "Error".
      say(`log ${r.level}: ${logical(r.msg)}`)
    } catch {
      say(`stderr: ${logical(line)}`)
    }
  }

  return true
}

// ---- the host and the network ----

await loop.hostSetup(() => actor.startHost({ namespace: "sim" }))

const direct: Transport = object.simTransport()

export type Knobs = {
  /** Share of calls between objects that cross processes (over the network), the rest in-process (callOwned). */
  remote: number
  latency: { lo: number; hi: number; tail: number; tailMs: number }
  /** Per crossing: a request or answer lost. Lost under a caller's timeout: never answered; else the connection resets. */
  loss: number
}

let knobs: Knobs = { remote: 0.5, latency: { lo: 0, hi: 3, tail: 0.05, tailMs: 50 }, loss: 0 }

let callIds = 0

const outstanding = new Map<number, string>()

/** Calls whose loss the caller's timeout absorbs (Hub's fan-out with a timeout): these may go unanswered. */
let silentLoss = false

const latency = () =>
  loop.rng.chance(knobs.latency.tail)
    ? loop.rng.between(0, knobs.latency.tailMs)
    : loop.rng.between(knobs.latency.lo, knobs.latency.hi)

const who = () => {
  const held = events.current()

  return held === undefined ? "client" : `${held.what}@${logical(held.actorId)}`
}

const network: Transport = {
  call: async (cls, name, method, args, parent) => {
    const held = events.current()

    // An object calling itself runs the method in its own event (actor.ts).
    if (held !== undefined && held.cls === cls && held.name === name && !held.ended)
      return await direct.call(cls, name, method, args, parent)

    const from = who()
    const to = `${cls}/${world.probe.name(name)}.${method}`

    if (!loop.rng.chance(knobs.remote)) return await direct.call(cls, name, method, args, parent)

    // Across processes: the caller's wait is a fetch (yieldOnFetch: outside), the callee's process runs callOwned outside any event.
    const id = ++callIds

    // Only Hub.disconnect's fan-out puts a timeout on its calls: only there may a lost call go unanswered.
    const lossy =
      silentLoss &&
      method === "disconnect" &&
      cls === "Leaf" &&
      held?.what.startsWith("Hub.disconnect") === true

    return await events.outside(
      () =>
        new Promise((resolve, reject) => {
          outstanding.set(id, `#${id} ${from} -> ${to}`)
          say(`net #${id} ${from} -> ${to}: sent`)

          const lose = (what: string) => {
            if (lossy) {
              say(`net #${id} ${what} lost: never answered`)

              return
            }

            loop.deliver(
              () => {
                outstanding.delete(id)
                say(`net #${id} ${what} lost: connection reset`)
                reject(new Error(`the process holding ${to} reset the connection`))
              },
              latency(),
              `net #${id} reset`,
            )
          }

          if (loop.rng.chance(knobs.loss)) return lose("request")

          loop.deliver(
            () => {
              say(`net #${id} -> ${to}: delivered`)
              direct.call(cls, name, method, args, parent).then(
                (answer) => {
                  if (loop.rng.chance(knobs.loss)) return lose("answer")
                  loop.deliver(
                    () => {
                      outstanding.delete(id)
                      say(`net #${id} ${to}: answered`)
                      resolve(answer)
                    },
                    latency(),
                    `net #${id} answer`,
                  )
                },
                (error: unknown) =>
                  loop.deliver(
                    () => {
                      outstanding.delete(id)
                      say(`net #${id} ${to}: failed (${String(error).slice(0, 80)})`)
                      reject(error)
                    },
                    latency(),
                    `net #${id} failure`,
                  ),
              )
            },
            latency(),
            `net #${id} request`,
          )
        }),
    )
  },
  fetch: (cls, name, request) => direct.fetch(cls, name, request),
}

object.useTransport(network)

// ---- one seed's world ----

type Op = {
  readonly id: number
  readonly label: string
  readonly at: number
  readonly run: () => Promise<unknown>
}

export type Scenario = {
  readonly seed: number
  readonly leaves: ReadonlyArray<string>
  readonly ops: ReadonlyArray<Op>
  readonly knobs: Knobs
  readonly summary: string
}

const stub = (cls: string, name: string) =>
  object
    .namespaceOf<
      Record<string, (...a: Array<unknown>) => import("effect/Effect").Effect<unknown, unknown>>
    >(cls)
    .getByName(name) as unknown as Record<
    string,
    (...a: Array<unknown>) => import("effect/Effect").Effect<unknown, unknown>
  >

/** SIM_FAULTS=off: no object is put to sleep mid-run (to tell what the faults cause from what they don't). */
const FAULTS = process.env["SIM_FAULTS"] !== "off"

/** Every object of the world to sleep, side by side (actor.ts sleepActor: drains its events up to 4 s, closes its file). */
const sleepAll = (leaves: ReadonlyArray<string>) =>
  Promise.all(
    [objectFileId("Hub", "w"), ...leaves.map((l) => objectFileId("Leaf", l))].map((id) =>
      actor.sleepActor(id),
    ),
  )

/** prod: the shapes WorkspaceDO/AppDO have. branch-writes, write-after-timeout: shapes the runtime doesn't protect (see the report). */
export type Profile = "prod" | "branch-writes" | "write-after-timeout"

/** The seed's world: how many Leafs, how the network behaves, which requests arrive when, which faults strike. */
export const scenarioOf = (seed: number, profile: Profile = "prod"): Scenario => {
  const r: Rng = rngOf(seed ^ 0x5eed)
  const n = 2 + r.int(r.chance(0.3) ? 40 : 10)
  const leaves = Array.from({ length: n }, (_, i) => `a${i}`)
  const hub = "w"

  const k: Knobs = {
    remote: r.pick([0, 0.5, 1]),
    latency: r.chance(0.5)
      ? { lo: 0, hi: 1, tail: 0.02, tailMs: 20 }
      : { lo: 0, hi: r.between(1, 30), tail: r.between(0, 0.2), tailMs: r.between(20, 500) },
    loss: r.chance(0.2) ? r.between(0, 0.05) : 0,
  }

  const timeouts = r.chance(0.25)
  const ops: Array<Op> = []
  const horizon = r.pick([50, 200, 1000, 5000])
  const count = 1 + r.int(r.chance(0.2) ? 40 : 12)
  const parts: Array<string> = []

  for (let i = 0; i < count; i++) {
    const at = r.between(0, horizon)
    const kind = r.next()
    let op: Omit<Op, "id">

    if (kind < 0.35) {
      const size = 1 + r.int(n)
      const start = r.int(n)

      const plan = Array.from(
        { length: size },
        (_, j) =>
          [
            leaves[(start + j) % n] as string,
            r.chance(0.5) ? r.int(3) : 0,
            r.chance(0.15),
            r.chance(0.1) ? 1 + r.int(2000) : 0,
          ] as const,
      )

      const timeoutMs = timeouts ? r.pick([5, 20, 100, 1000]) : 0
      op = {
        label: `Hub/w.disconnect over ${size} Leafs${timeoutMs > 0 ? `, timeout ${timeoutMs} ms` : ""}`,
        at,
        run: () => Effect.runPromiseExit(stub("Hub", hub)["disconnect"]!(plan, hub, timeoutMs)),
      }
    } else if (kind < 0.6) {
      op = {
        label: "Hub/w.touch",
        at,
        run: () => Effect.runPromiseExit(stub("Hub", hub)["touch"]!("client")),
      }
    } else if (kind < 0.7) {
      const leaf = r.pick(leaves)
      op = {
        label: `Hub/w.txThenCall via ${leaf}`,
        at,
        run: () => Effect.runPromiseExit(stub("Hub", hub)["txThenCall"]!(leaf, hub)),
      }
    } else if (kind < 0.82) {
      op = {
        label: `Hub/w.runFunction f${i}`,
        at,
        run: () => Effect.runPromiseExit(stub("Hub", hub)["runFunction"]!(`f${i}`)),
      }
    } else if (kind < 0.94) {
      const leaf = r.pick(leaves)
      const tx = r.chance(0.3)
      op = {
        label: `Leaf/${leaf}.disconnect`,
        at,
        run: () => Effect.runPromiseExit(stub("Leaf", leaf)["disconnect"]!(hub, r.int(2), tx, 0)),
      }
    } else if (!FAULTS) {
      op = {
        label: "Hub/w.touch",
        at,
        run: () => Effect.runPromiseExit(stub("Hub", hub)["touch"]!("client")),
      }
    } else if (kind < 0.98) {
      const target = r.chance(0.5) ? ["Hub", hub] : ["Leaf", r.pick(leaves)]
      const id = objectFileId(target[0], target[1])
      op = {
        label: `fault: put ${target[0]}/${target[1]} to sleep (a restart of the object)`,
        at,
        run: () => actor.sleepActor(id),
      }
    } else {
      // Not stopHost: that's for a process about to exit (it leaves its objects' entries behind); this keeps serving after.
      op = {
        label: "fault: every object to sleep at once (a restart of all of them)",
        at,
        run: () => sleepAll(leaves),
      }
    }

    ops.push({ id: i, ...op })
    parts.push(op.label)
  }

  return {
    seed,
    leaves,
    ops: ops.sort((a, b) => a.at - b.at || a.id - b.id),
    knobs: k,
    summary: `${n} Leafs, ${count} requests over ${horizon} ms, remote ${k.remote}, loss ${k.loss.toFixed(3)}, timeouts ${timeouts}`,
  }
}

export type Result = {
  readonly seed: number
  readonly ok: boolean
  readonly failure?: { readonly kind: string; readonly detail: string }
  readonly hash: string
  readonly tasks: number
  readonly virtualMs: number
  /** Virtual time until the last request was answered (the rest is the runtime's own timers running out). */
  readonly activeMs: number
  readonly failedRequests: Readonly<Record<string, number>>
  readonly wallMs: number
  readonly trace: ReadonlyArray<string>
  readonly report?: string
  readonly summary: string
}

/** Virtual time a run gets to finish its requests: past it, what hasn't ended is stuck. */
const BUDGET_MS = 10 * 60_000

type TurnRow = {
  readonly actorId: string
  readonly owner: { readonly who: string } | null
  readonly queued: number
  readonly line: ReadonlyArray<{ readonly who: string }>
  readonly events: ReadonlyArray<{
    readonly what: string
    readonly holding: boolean
    readonly waiting: number
    readonly pinned: number
  }>
}

const describe = (t: TurnRow) =>
  `owner ${t.owner?.who ?? "none"}, line [${t.line
    .slice(0, 5)
    .map((l) => l.who)
    .join(", ")}]${t.queued > 5 ? ` +${t.queued - 5}` : ""}, events: ${t.events
    .map(
      (e) =>
        `${e.what}${e.holding ? " (holds the turn)" : ""}${e.waiting > 0 ? ` (${e.waiting} waits out)` : ""}${e.pinned > 0 ? ` (pinned ${e.pinned})` : ""}`,
    )
    .join("; ")}`

/** /_ops/turns now (events.ts turnsNow, the real one), with logical names. */
const turnsReport = () =>
  (events.turnsNow() as ReadonlyArray<TurnRow>)
    .toSorted(
      (a, b) => b.queued - a.queued || (a.actorId < b.actorId ? -1 : a.actorId > b.actorId ? 1 : 0),
    )
    .map((t) => `  ${names.get(t.actorId) ?? t.actorId}: ${describe(t)}`)
    .join("\n") || "  (no object busy)"

/**
 * Who waits for whom, from /_ops/turns: each event in an object's line waits for the event holding its turn. An event that holds a
 * turn and also stands in line for it waits for itself (prod's 2026-11-22 hang); a longer cycle is a deadlock between events.
 */
const diagnose = (): Array<string> => {
  const rows = events.turnsNow() as ReadonlyArray<TurnRow>
  const base = (who: string) => who.replace(/ \((?:taking its turn back|a callback)\)$/, "")
  const out: Array<string> = []

  for (const t of rows) {
    if (t.owner === null) continue
    const owner = base(t.owner.who)

    for (const l of t.line) {
      const who = base(l.who)

      if (who === owner)
        out.push(
          `DIAGNOSIS ${names.get(t.actorId) ?? t.actorId}: ${owner} holds the turn and stands in line for it too ("${l.who}"): it waits for itself, and everyone behind it waits forever`,
        )
    }
    const twice = t.line
      .map((l) => l.who)
      .filter((who, i, all) => who.endsWith("(taking its turn back)") && all.indexOf(who) !== i)
    for (const who of new Set(twice))
      out.push(
        `DIAGNOSIS ${names.get(t.actorId) ?? t.actorId}: "${who}" stands in line twice: two waits of one event each queued to take its turn back; the first to get it holds it while the second waits behind it (the double take-back of prod's 2026-11-22 hang)`,
      )
  }

  for (const t of rows)
    if (t.owner !== null && !t.events.some((e) => e.what === base(t.owner?.who ?? "")))
      out.push(
        `DIAGNOSIS ${names.get(t.actorId) ?? t.actorId}: the turn is held by "${t.owner.who}", an event that has ended: nobody will give it back (${t.queued} in line)`,
      )

  for (const t of rows)
    if (t.owner === null && t.queued > 0)
      out.push(
        `DIAGNOSIS ${names.get(t.actorId) ?? t.actorId}: ${t.queued} in line and nobody holds the turn: a lost wake-up`,
      )

  if (out.length === 0 && rows.some((t) => t.owner !== null))
    out.push(
      `DIAGNOSIS: no event waits for itself; holders: ${rows
        .filter((t) => t.owner !== null)
        .map((t) => `${names.get(t.actorId) ?? t.actorId} by ${t.owner?.who}`)
        .join(", ")}`,
    )

  return out
}

export const runSeed = async (
  seed: number,
  options: { profile?: Profile; turns?: boolean } = {},
): Promise<Result> => {
  const started = realNow()
  const s = scenarioOf(seed, options.profile)

  trace = []
  violations = []
  callIds = 0
  outstanding.clear()
  knobs = s.knobs
  silentLoss = s.summary.includes("timeouts true")
  world.probe.branchWrites = options.profile === "branch-writes"
  world.probe.writeAfterTimeout = options.profile === "write-after-timeout"
  world.resetWorld()
  ;(events as unknown as { simResetIds: () => void }).simResetIds()
  names.clear()
  names.set(objectFileId("Hub", "w"), "Hub/w")

  for (const l of s.leaves) names.set(objectFileId("Leaf", l), `Leaf/${l}`)
  simdb.wipe()
  loop.reset(seed)
  capture = true

  say(`seed ${seed}: ${s.summary}`)

  const pending = new Map<number, string>()
  let active = 0
  const failedRequests: Record<string, number> = {}

  for (const op of s.ops) {
    loop.timer(
      () => {
        pending.set(op.id, op.label)
        say(`request ${op.id} ${op.label}: begins`)
        op.run().then(
          (exit) => {
            pending.delete(op.id)
            active = loop.now - EPOCH
            const e = exit as import("effect/Exit").Exit<unknown, unknown> | undefined

            const how =
              e !== undefined && Exit.isExit(e)
                ? Exit.isSuccess(e)
                  ? `answered ${JSON.stringify(e.value)}`
                  : `failed: ${String(Cause.squash(e.cause)).slice(0, 120)}`
                : "done"

            say(`request ${op.id} ${op.label}: ${logical(how)}`)
            if (how.startsWith("failed: ")) {
              // What made requests fail, by kind (a fault explains "Database is closed" and resets; anything else is worth a look).
              const why = logical(how.slice(8))
                .replace(/RpcCallError: RPC call to "\w+" failed: /, "")
                .replace(/#\d+/g, "#n")
                .slice(0, 80)
              failedRequests[why] = (failedRequests[why] ?? 0) + 1
            }
          },
          (error: unknown) => {
            pending.delete(op.id)
            active = loop.now - EPOCH
            say(`request ${op.id} ${op.label}: threw ${String(error).slice(0, 120)}`)
          },
        )
      },
      op.at,
      "client",
      undefined,
      `request ${op.id}`,
      true,
    )
  }

  const lastTurns = new Map<string, string>()
  let failure: Result["failure"]

  // After every task: each busy object's turn as the runtime keeps it (owner, line, events), traced when it changes, and safety as
  // the runtime itself sees it: two events of one object both holding its turn.
  const watchTurns = () => {
    const seen = new Set<string>()

    // In name order: the runtime's own order follows its locks map, which remembers earlier runs.
    const rows = (events.turnsNow() as ReadonlyArray<TurnRow>).toSorted((a, b) =>
      a.actorId < b.actorId ? -1 : a.actorId > b.actorId ? 1 : 0,
    )

    for (const t of rows) {
      const name = names.get(t.actorId) ?? t.actorId
      seen.add(name)
      let holding = 0

      for (const e of t.events) if (e.holding) holding++
      const now = options.turns === false ? "" : describe(t)

      if (lastTurns.get(name) !== now) {
        lastTurns.set(name, now)

        if (options.turns !== false) say(`turn ${name}: ${now}`)
      }

      if (holding > 1)
        world.probe.violation({
          kind: "safety",
          detail: `${name}: ${holding} events hold its turn at once (${describe(t)})`,
        })
    }

    for (const name of lastTurns.keys())
      if (!seen.has(name)) {
        lastTurns.delete(name)

        if (options.turns !== false) say(`turn ${name}: free`)
      }
  }

  const ending = await loop.runWatched(
    { until: BUDGET_MS, maxTasks: 2_000_000, done: () => pending.size === 0 },
    watchTurns,
  )

  const stuckReport = () =>
    [
      `requests not answered: ${[...pending.values()].join("; ") || "none"}`,
      ...diagnose(),
      `turns (/_ops/turns):\n${turnsReport()}`,
      `calls on the network: ${[...outstanding.values()].join("; ") || "none"}`,
      `queued tasks: ${JSON.stringify(loop.queued().slice(0, 20))}`,
    ].join("\n")

  if (violations.length > 0) {
    const v = violations[0]!
    failure = { kind: v.kind, detail: v.detail }
  } else if (pending.size > 0) {
    failure = {
      kind: "liveness",
      detail:
        ending === "timeout"
          ? `${pending.size} requests not answered within ${BUDGET_MS / 1000} s of virtual time`
          : `${pending.size} requests will never be answered: nothing is left to run (${ending})`,
    }
  } else if (lastTurns.size > 0) {
    failure = {
      kind: "turn-held",
      detail: `every request answered, yet a turn is still held or in line:\n${turnsReport()}`,
    }
  }

  let report: string | undefined

  if (failure !== undefined) report = stuckReport()

  // Put every object to sleep (actor.ts sleepActor, each), then nothing may remain: no turn held, no event under way, none awake.
  if (failure === undefined) {
    // A job that comes due during the stop wakes its object again (its wake-up stays armed): stop again until none is awake.
    let stopped = false
    let end = "done"

    for (let round = 0; round < 5 && !(stopped && actor.awakeHere().size === 0); round++) {
      stopped = false
      void sleepAll(s.leaves).then(() => {
        stopped = true
      })
      // oxlint-disable-next-line no-await-in-loop -- one stop after another
      end = await loop.runWatched(
        { until: BUDGET_MS * 2, maxTasks: 2_000_000, done: () => stopped },
        watchTurns,
      )
    }

    if (stopped && actor.awakeHere().size > 0) stopped = false

    if (!stopped || lastTurns.size > 0) {
      failure = {
        kind: "turn-held",
        detail: `after stopping the host (${end}${stopped ? "" : ", the stop never finished"}):\n${turnsReport()}`,
      }
      report = stuckReport()
    } else if (violations.length > 0) {
      failure = { kind: violations[0]!.kind, detail: violations[0]!.detail }
      report = stuckReport()
    }
  }

  capture = false

  if (failure !== undefined) say(`FAIL ${failure.kind}: ${failure.detail}`)

  const hash = Bun.hash(trace.join("\n")).toString(16).padStart(16, "0")

  return {
    seed,
    ok: failure === undefined,
    ...(failure === undefined ? {} : { failure }),
    hash,
    tasks: loop.ran,
    virtualMs: loop.now - EPOCH,
    activeMs: active,
    failedRequests,
    wallMs: realNow() - started,
    trace,
    ...(report === undefined ? {} : { report }),
    summary: s.summary,
  }
}
