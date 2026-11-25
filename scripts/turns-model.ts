// Exhaustive model checker for the turn table (packages/platform/src/runtime/turn.ts, the same module the runtime runs on):
// every interleaving of small configurations (a few events on one object: away blocks finishing in every order, waits side by
// side, timeouts that give up on an away, callbacks from outside, a transaction, tells, a call back into the object, a restart of
// the object, the break-glass release), breadth first, each state once (hashed).
//
//   bun scripts/turns-model.ts                  every configuration on the real table; exit 1 on the first broken oracle, its trace
//   bun scripts/turns-model.ts --mutants        each seeded bug of scripts/turns-model-mutants.json must be caught (exit 1 if not)
//   bun scripts/turns-model.ts --only <name>    one configuration;  --table <file>: a copy of turn.ts to check instead
//
// A configuration may have a second object (`others`, its events) and calls from an away block to the other object (`call`): a
// transaction's wait on another object (app.ts storageCommit's dataReserve, which keeps the app's turn) is checked there. A
// configuration with `hazard` must break that oracle: a shape the kernel doesn't prevent, shown to exist (two objects whose
// transactions each wait on the other deadlock: the platform keeps its transactions' waits one way, AppDO to WorkspaceDO).
//
// Oracles, after every step:
//   deadlock      work is left (an event not ended, a block out, a waiter) and nothing can move
//   exclusion     two entities hold one object's turn (the table's phases, its holder, and the grants it handed out disagree)
//   fifo          the mailbox handed a turn out of the order the messages arrived in
//   quiescence    everything ended and a turn is still held, or the mailbox still holds something
//   fence         storage passed for an entity that doesn't hold the object's turn (in an away block, in a tell, after it ended,
//                 from an older instance), or was refused to the holder
//   pin           a pinned entity (in a transaction) stopped holding its turn
//   inline        a callback ran inline in its event's turn while the event didn't hold it
//   kernel        the table threw a kernel-bug violation (misuse is allowed: it is refused)
/* oxlint-disable no-await-in-loop -- configurations and mutants run one after another, each timed */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { Schema } from "effect"
import * as Real from "../packages/platform/src/runtime/turn.ts"

type Table = typeof Real

type Box = Real.Box

type Entity = Real.Entity

type Note = Real.Note

// ---- configurations: data ----

type Block = {
  /** Callbacks the block makes into the object (a sandbox's db calls), one after another. */
  readonly cb?: number
  /** A call into the same object from the block (a new event), waited for. */
  readonly sub?: ReadonlyArray<Step>
  /** The block touches the object's storage (it must be refused). */
  readonly touch?: boolean
  /** A call to the other object (a new event there), waited for. */
  readonly call?: ReadonlyArray<Step>
}

type Step =
  | { readonly t: "crit" }
  | { readonly t: "away"; readonly block: Block; readonly giveUp?: "reclaim" | "end" }
  | { readonly t: "fan"; readonly n: number; readonly block: Block }
  | { readonly t: "pin" }
  | { readonly t: "unpin" }
  | { readonly t: "tell" }

type Config = {
  readonly name: string
  readonly events: ReadonlyArray<ReadonlyArray<Step>>
  readonly restarts?: number
  readonly revokes?: number
  /** Events on a second object; a block's `call` goes from either object to the other. */
  readonly others?: ReadonlyArray<ReadonlyArray<Step>>
  /** The oracle this configuration must break (a hazard the kernel doesn't prevent): it holds if that oracle fails. */
  readonly hazard?: string
}

const crit: Step = { t: "crit" }

const away = (block: Block = {}, giveUp?: "reclaim" | "end"): Step =>
  giveUp === undefined ? { t: "away", block } : { t: "away", block, giveUp }

const CONFIGS: ReadonlyArray<Config> = [
  { name: "two events, one away", events: [[crit, away(), crit], [crit]] },
  {
    name: "three events, resumes in every order",
    events: [
      [away(), crit],
      [away(), crit],
      [crit, away()],
    ],
  },
  {
    name: "fan-out of 2 from the turn, refused (prod 2026-11-22's shape: a wait ending while another stood in line; M1, M3)",
    events: [[crit, { t: "fan", n: 2, block: {} }, crit], [crit]],
  },
  {
    name: "fan-out of 2 with callbacks from the turn, refused",
    events: [[{ t: "fan", n: 2, block: { cb: 1 } }, crit], [crit]],
  },
  {
    name: "a timeout gives up on an away; its late completion is dropped (the sim's abandoned-wait bug)",
    events: [
      [away({}, "reclaim"), crit, away()],
      [crit, away()],
    ],
  },
  {
    name: "a timed-out block calls back late (stale callback)",
    events: [[away({ cb: 1 }, "reclaim"), crit], [crit]],
  },
  {
    name: "an abandoned wait ends its event; its callback comes after the end (M2: a 100-run call tree, 293 s)",
    events: [
      [crit, away({ cb: 1 }, "end")],
      [crit, away()],
    ],
  },
  {
    name: "callbacks while away (M6, H3: a callback without its turn)",
    events: [
      [away({ cb: 2 }), crit],
      [crit, away()],
    ],
  },
  {
    name: "a transaction pins the turn (its wait keeps it; a callback runs inline)",
    events: [
      [{ t: "pin" }, crit, away({ cb: 1 }), { t: "unpin" }, crit, away()],
      [crit, away()],
    ],
  },
  {
    name: "a call back into the object from inside a transaction (cycle, refused)",
    events: [[{ t: "pin" }, away({ sub: [crit] }), { t: "unpin" }, crit], [crit]],
  },
  {
    name: "a call into the object from an away block",
    events: [[crit, away({ sub: [crit, away()] }), crit], [crit]],
  },
  {
    name: "storage from inside away blocks and tells is refused",
    events: [
      [crit, { t: "tell" }, away({ touch: true }), crit],
      [{ t: "tell" }, crit],
    ],
  },
  {
    name: "the object restarts at any point (2026-11-22: sleep kept the lock; only a restart cleared it)",
    events: [[crit, away({ cb: 1 }), crit], [crit, away()], [crit]],
    restarts: 1,
  },
  {
    name: "restarts while tells and away blocks are in flight (no zombie tells or away calls)",
    events: [
      [crit, { t: "tell" }, away({ cb: 1 }), { t: "tell" }, crit],
      [{ t: "tell" }, crit],
    ],
    restarts: 1,
  },
  {
    name: "a turn released by hand (break glass)",
    events: [[crit, away(), crit], [crit, away()], [crit]],
    revokes: 1,
  },
  {
    name: "fan-out of 3 with a callback from the turn, refused",
    events: [[{ t: "fan", n: 3, block: { cb: 1 } }, crit], [crit]],
  },
  {
    name: "a transaction waits on another object (dataReserve) while that object's event calls back in (it waits its turn)",
    events: [[{ t: "pin" }, crit, away({ call: [crit] }), crit, { t: "unpin" }, crit], [crit]],
    others: [[crit, away({ call: [crit] }), crit]],
  },
  {
    name: "a transaction waits on another object whose event is away, and its callee leaves too",
    events: [[{ t: "pin" }, away({ call: [crit, away(), crit] }), { t: "unpin" }, crit]],
    others: [[crit, away(), crit], [crit]],
  },
  {
    name: "HAZARD: two objects' transactions each wait on the other (deadlock; the platform's go one way: AppDO to WorkspaceDO)",
    events: [[{ t: "pin" }, away({ call: [crit] }), { t: "unpin" }]],
    others: [[{ t: "pin" }, away({ call: [crit] }), { t: "unpin" }]],
    hazard: "deadlock",
  },
]

// ---- compiled programs and state ----

type Op =
  | { readonly op: "crit" }
  | { readonly op: "leave"; readonly block: Block; readonly giveUp: "reclaim" | "end" | undefined }
  | { readonly op: "back" }
  | { readonly op: "fan"; readonly n: number; readonly child: number }
  | { readonly op: "pin" }
  | { readonly op: "unpin" }
  | { readonly op: "tell" }
  | { readonly op: "touch" }
  | { readonly op: "end" }

type Ctx = "turn" | "away"

type Fiber = {
  readonly id: number
  readonly ent: number
  readonly ctx: Ctx
  readonly prog: number
  pc: number
  wait: "none" | "turn" | "block" | "kids" | "done"
  woken: boolean
  /** The block it waits for, how it left, and the generation its completion carries. */
  b: number
  left: Real.Left["left"] | ""
  gen: number
  kids: Array<number>
  pins: number
  failed: boolean
  readonly parent: number
}

type BlockState = {
  readonly id: number
  readonly ent: number
  readonly where: Ctx
  readonly gen: number
  readonly spec: Block
  cb: number
  sub: boolean
  call: boolean
  touch: boolean
  /** The fiber (a callback's, a sub-event's) it waits for, or -1. */
  on: number
  done: boolean
}

type EntRec = { readonly id: number; readonly box: number; readonly caller: number; tells: number }

type State = {
  boxes: Array<Box>
  cur: number
  /** The second object's box (configurations with `others`), or -1. */
  other: number
  owner: Array<number>
  lastSeq: Array<number>
  /** The table's entities, by id (the boxes hold the same objects while they're alive). */
  tents: Map<number, Entity>
  ents: Map<number, EntRec>
  fibers: Array<Fiber>
  blocks: Array<BlockState>
  unsubmitted: Array<number>
  restarts: number
  revokes: number
  nextId: number
}

type Compiled = {
  readonly progs: Array<ReadonlyArray<Op>>
  readonly roots: ReadonlyArray<number>
  /** Each root's object: 0, or 1 for the second. */
  readonly objects: ReadonlyArray<number>
}

const compile = (config: Config): Compiled => {
  const progs: Array<ReadonlyArray<Op>> = []

  const add = (steps: ReadonlyArray<Step>, tail: ReadonlyArray<Op>): number => {
    const ops: Array<Op> = []
    const at = progs.length

    progs.push(ops)

    for (const s of steps) {
      if (s.t === "away")
        ops.push({ op: "leave", block: s.block, giveUp: s.giveUp }, { op: "back" })
      else if (s.t === "fan") {
        const child = add([{ t: "away", block: s.block }, crit], [])

        ops.push({ op: "fan", n: s.n, child })
      } else ops.push({ op: s.t })
    }

    ops.push(...tail)

    return at
  }

  const others = config.others ?? []
  const roots = [...config.events, ...others].map((steps) => add(steps, [{ op: "end" }]))
  const objects = [...config.events.map(() => 0), ...others.map(() => 1)]

  return { progs, roots, objects }
}

const subProgs = new Map<ReadonlyArray<Step>, number>()

class Failure extends Error {
  constructor(
    readonly oracle: string,
    readonly detail: string,
  ) {
    super(`${oracle}: ${detail}`)
  }
}

/** A state's identity: everything but the order its maps were filled in. Hand-written: JSON.stringify was most of the run. */
const key = (s: State) => {
  const parts: Array<string> = [
    `${s.cur}.${s.other}|${s.owner.join(",")}|${s.lastSeq.join(",")}|${s.unsubmitted.join(",")}|${s.restarts}|${s.revokes}|${s.nextId}`,
  ]

  for (const box of s.boxes)
    parts.push(
      `B${box.holder ?? "-"}${box.retired ? "r" : ""}.${box.seq}:${box.queue.map((m) => `${m.t[0]}${m.id}.${m.seq}`).join(",")}`,
    )

  for (const e of s.tents.values()) parts.push(`E${e.id}${e.phase[0]}${e.out}.${e.gen}.${e.pinned}`)

  for (const r of s.ents.values()) if (r.tells > 0) parts.push(`T${r.id}.${r.tells}`)

  for (const f of s.fibers)
    parts.push(
      `F${f.ent}${f.ctx[0]}${f.prog}.${f.pc}${f.wait[0]}${f.woken ? 1 : 0}${f.b}.${f.left}.${f.gen}.${f.kids.join("/")}.${f.pins}${f.failed ? 1 : 0}`,
    )

  for (const b of s.blocks)
    parts.push(
      `K${b.ent}${b.where[0]}${b.gen}.${b.cb}${b.sub ? 1 : 0}${b.call ? 1 : 0}${b.touch ? 1 : 0}${b.on}${b.done ? 1 : 0}`,
    )

  return parts.join(" ")
}

// ---- the explorer ----

type Result = {
  readonly config: string
  readonly states: number
  readonly ms: number
  readonly failure?: {
    readonly oracle: string
    readonly detail: string
    readonly trace: ReadonlyArray<string>
  }
  readonly misuse: Readonly<Record<string, number>>
}

const MAX_STATES = 2_000_000

const blankFiber = (ent: number, ctx: Ctx, prog: number, parent = -1): Omit<Fiber, "id"> => ({
  ent,
  ctx,
  prog,
  pc: 0,
  wait: "none",
  woken: false,
  b: -1,
  left: "",
  gen: -1,
  kids: [],
  pins: 0,
  failed: false,
  parent,
})

const explore = (T: Table, config: Config): Result => {
  const started = performance.now()
  const compiled = compile(config)
  const { progs } = compiled
  const misuse: Record<string, number> = {}
  const BACK: ReadonlyArray<Op> = [{ op: "back" }]
  const TOUCH: ReadonlyArray<Op> = [{ op: "touch" }]
  const CALLBACK: ReadonlyArray<Op> = [{ op: "crit" }, { op: "end" }]

  const progOf = (ops: ReadonlyArray<Op>) => {
    const found = progs.indexOf(ops)

    if (found >= 0) return found

    progs.push(ops)

    return progs.length - 1
  }

  const subOf = (steps: ReadonlyArray<Step>) => {
    const known = subProgs.get(steps)

    if (known !== undefined && progs[known] !== undefined) return known

    const ops: Array<Op> = []

    for (const s of steps) {
      if (s.t === "away")
        ops.push({ op: "leave", block: s.block, giveUp: s.giveUp }, { op: "back" })
      else if (s.t === "fan") throw new Error("model: no fan-out in a sub-event")
      else ops.push({ op: s.t })
    }

    ops.push({ op: "end" })
    progs.push(ops)
    subProgs.set(steps, progs.length - 1)

    return progs.length - 1
  }

  const two = (config.others ?? []).length > 0

  const initial: State = {
    boxes: two ? [T.newBox(), T.newBox()] : [T.newBox()],
    cur: 0,
    other: two ? 1 : -1,
    owner: two ? [-1, -1] : [-1],
    lastSeq: two ? [-1, -1] : [-1],
    tents: new Map(),
    ents: new Map(),
    fibers: [],
    blocks: [],
    unsubmitted: compiled.roots.map((_, i) => i),
    restarts: config.restarts ?? 0,
    revokes: config.revokes ?? 0,
    nextId: 1,
  }

  // ---- one step's helpers, on the state being built ----

  const seen = (v: Real.TurnViolation) => {
    if (T.isMisuse(v.kind)) {
      misuse[v.kind] = (misuse[v.kind] ?? 0) + 1

      return
    }

    throw new Failure("kernel", `the table threw ${v.kind} (entity ${v.id})`)
  }

  const FALLBACK = Symbol("fallback")

  const run = <A>(s: State, f: () => A): A => {
    const r = T.apply<A | typeof FALLBACK>(f, seen, FALLBACK)

    if (r === FALLBACK) throw new Failure("kernel", "the fail-safes kept failing (apply gave up)")

    void s

    return r
  }

  const fiber = (s: State, f: Omit<Fiber, "id">): Fiber => {
    const made = { ...f, id: s.fibers.length }

    s.fibers.push(made)

    return made
  }

  const boxOf = (s: State, ent: number): Box => {
    const rec = s.ents.get(ent)

    if (rec === undefined) throw new Error(`model: no entity ${ent}`)

    const box = s.boxes[rec.box]

    if (box === undefined) throw new Error("model: no box")

    return box
  }

  const boxIndex = (s: State, ent: number) => s.ents.get(ent)?.box ?? -1

  /** Which object a box is an instance of: 1 for the second object's, else 0 (the first's, or a restart's). */
  const objectOf = (s: State, box: number) => (box === s.other ? 1 : 0)

  /** An object's current box. */
  const curOf = (s: State, object: number) => (object === 1 ? s.other : s.cur)

  const tent = (s: State, ent: number): Entity => {
    const e = s.tents.get(ent)

    if (e === undefined) throw new Error(`model: no table entity ${ent}`)

    return e
  }

  const waitTurn = (s: State, f: Fiber) => {
    f.wait = "turn"
    f.woken = T.ready(tent(s, f.ent))
  }

  const finish = (s: State, f: Fiber) => {
    f.wait = "done"

    if (f.failed && f.parent >= 0) {
      const p = s.fibers[f.parent]

      if (p !== undefined) p.failed = true
    }
  }

  const deliver = (s: State, notes: ReadonlyArray<Note>) => {
    for (const n of notes) {
      const bi = boxIndex(s, n.e.id)

      if (n.t === "grant") {
        const last = s.lastSeq[bi] ?? -1

        if (n.seq <= last)
          throw new Failure(
            "fifo",
            `entity ${n.e.id} got the turn for message #${n.seq} after #${last}`,
          )

        s.lastSeq[bi] = n.seq

        if ((s.owner[bi] ?? -1) !== -1)
          throw new Failure(
            "exclusion",
            `entity ${n.e.id} was handed the turn while entity ${s.owner[bi]} holds it`,
          )

        s.owner[bi] = n.e.id
      }

      for (const f of s.fibers) {
        if (f.ent !== n.e.id || f.wait !== "turn") continue

        if (n.t === "refuse") {
          f.failed = true
          finish(s, f)
        } else f.woken = true
      }
    }
  }

  const tellsDue = (s: State, ent: number) => {
    const rec = s.ents.get(ent)

    if (rec === undefined) return

    const box = boxOf(s, ent)

    if (box.retired) {
      rec.tells = 0

      return
    }

    for (; rec.tells > 0; rec.tells--) fiber(s, blankFiber(ent, "away", progOf(TOUCH)))
  }

  /** The turn's holder gives it up (leave, end, break glass): the independent record of who holds it says so first. */
  const released = (s: State, ent: number) => {
    const bi = boxIndex(s, ent)

    if (s.owner[bi] !== ent)
      throw new Failure("exclusion", `entity ${ent} gave up a turn entity ${s.owner[bi]} holds`)

    s.owner[bi] = -1
  }

  const storage = (s: State, ent: number, ctx: Ctx, what: string) => {
    const rec = s.ents.get(ent)

    if (rec === undefined) throw new Error("model: storage")

    const at = curOf(s, objectOf(s, rec.box))
    const cur = s.boxes[at]
    const own = s.boxes[rec.box]

    if (own === undefined || cur === undefined) throw new Error("model: storage box")

    const trip = T.fence(cur, { box: own, id: ent, where: ctx })
    const legit = ctx === "turn" && rec.box === at && s.owner[at] === ent

    if (trip === undefined && !legit)
      throw new Failure(
        "fence",
        `${what}: storage passed for entity ${ent} (${ctx}), which doesn't hold the object's turn (holder ${s.owner[at]})`,
      )

    if (trip !== undefined && legit)
      throw new Failure("fence", `${what}: storage refused (${trip}) to entity ${ent}, the holder`)
  }

  const newEnt = (s: State, kind: Real.Kind, box: number, caller: number) => {
    const id = s.nextId++
    const e = T.newEntity(id, kind)

    s.tents.set(id, e)
    s.ents.set(id, { id, box, caller, tells: 0 })

    return e
  }

  const chainOf = (s: State, ent: number) => {
    const chain: Array<number> = []

    for (let at = ent; at > 0 && chain.length < 16; at = s.ents.get(at)?.caller ?? -1) {
      if (tent(s, at).phase === "Ended") break

      chain.push(at)
    }

    return chain
  }

  const submit = (s: State, prog: number, caller: number, object = 0) => {
    const at = curOf(s, object)
    const box = s.boxes[at]

    if (box === undefined) throw new Error("model: box")

    const e = newEnt(s, "event", at, caller)
    const chain = caller > 0 ? chainOf(s, caller) : []
    const f = fiber(s, blankFiber(e.id, "turn", prog))
    const notes = run(s, () => T.submit(box, e, chain))

    waitTurn(s, f)
    deliver(s, notes)

    return f
  }

  const jumpToEnd = (s: State, f: Fiber) => {
    const ops = progs[f.prog] ?? []
    const end = ops.findIndex((o) => o.op === "end")

    if (end < 0) finish(s, f)
    else f.pc = end
  }

  // ---- the steps ----

  const stepFiber = (s: State, f: Fiber) => {
    if (f.wait === "kids" && f.kids.some((k) => s.fibers[k]?.failed === true)) {
      f.wait = "none"
      f.failed = true
      jumpToEnd(s, f)

      return
    }

    f.wait = "none"

    const op = progs[f.prog]?.[f.pc]

    if (op === undefined) {
      finish(s, f)

      return
    }

    const e = tent(s, f.ent)
    const box = boxOf(s, f.ent)

    switch (op.op) {
      case "crit":
        storage(s, f.ent, f.ctx, `entity ${f.ent}'s turn code`)
        f.pc++

        return

      case "touch":
        storage(s, f.ent, f.ctx, `a tell of entity ${f.ent}`)
        finish(s, f)

        return

      case "leave": {
        const r = run(s, () => T.leave(box, f.ent))

        if (box.retired && r.left !== "retired")
          throw new Failure(
            "zombie-away",
            `entity ${f.ent} left (${r.left}) on a retired mailbox instead of being refused`,
          )

        if (r.left === "retired") {
          f.failed = true

          if (f.parent >= 0) finish(s, f)
          else jumpToEnd(s, f)

          return
        }

        if (r.left === "refused") {
          f.failed = true

          if (f.parent >= 0) finish(s, f)
          else jumpToEnd(s, f)

          return
        }

        if (r.left === "released") {
          released(s, f.ent)
          tellsDue(s, f.ent)
        }

        deliver(s, r.notes)

        const b: BlockState = {
          id: s.blocks.length,
          ent: f.ent,
          where: r.left === "in-turn" ? "turn" : "away",
          gen: r.gen,
          spec: op.block,
          cb: op.block.cb ?? 0,
          sub: op.block.sub !== undefined,
          call: op.block.call !== undefined,
          touch: op.block.touch === true,
          on: -1,
          done: false,
        }

        s.blocks.push(b)
        f.wait = "block"
        f.b = b.id
        f.left = r.left
        f.gen = r.gen
        f.pc++

        return
      }

      case "back": {
        if (f.left === "released")
          deliver(
            s,
            run(s, () => T.complete(box, f.ent, f.gen)),
          )

        f.pc++

        if (f.left !== "in-turn") waitTurn(s, f)

        return
      }

      case "fan": {
        f.kids = Array.from(
          { length: op.n },
          () => fiber(s, blankFiber(f.ent, "turn", op.child, f.id)).id,
        )
        f.wait = "kids"
        f.pc++

        return
      }

      case "pin":
        if (f.ctx === "turn" && e.phase === "Holding" && box.holder === f.ent) {
          run(s, () => T.pin(box, f.ent))
          f.pins++
        }

        f.pc++

        return

      case "unpin":
        if (f.pins > 0) {
          run(s, () => T.unpin(box, f.ent))
          f.pins--
        }

        f.pc++

        return

      case "tell": {
        const rec = s.ents.get(f.ent)
        const action = T.tell(box, f.ent, f.ctx)

        if (box.retired && action !== "drop")
          throw new Failure(
            "zombie-tell",
            `tell from entity ${f.ent} (${f.ctx}) returned "${action}" on a retired mailbox`,
          )

        if (action === "defer" && rec !== undefined) rec.tells++
        else if (action === "now") fiber(s, blankFiber(f.ent, "away", progOf(TOUCH)))

        f.pc++

        return
      }

      case "end": {
        if (s.owner[boxIndex(s, f.ent)] === f.ent) released(s, f.ent)

        deliver(
          s,
          run(s, () => T.end(box, f.ent)),
        )
        tellsDue(s, f.ent)
        finish(s, f)
      }
    }
  }

  const stepBlock = (s: State, b: BlockState) => {
    b.on = -1

    if (b.touch) {
      b.touch = false
      storage(s, b.ent, b.where, `an away block of entity ${b.ent}`)

      return
    }

    if (b.cb > 0) {
      b.cb--

      const parentBox = boxOf(s, b.ent)
      const cb = newEnt(s, "callback", boxIndex(s, b.ent), b.ent)

      const r = run(s, () =>
        T.callback(parentBox, b.ent, b.where === "away" ? b.gen : undefined, cb),
      )

      if (r.how === "inline") {
        s.tents.delete(cb.id)
        s.ents.delete(cb.id)

        if (s.owner[boxIndex(s, b.ent)] !== b.ent)
          throw new Failure(
            "inline",
            `a callback of entity ${b.ent} ran inline in its turn, which it doesn't hold`,
          )

        storage(s, b.ent, "turn", `an inline callback of entity ${b.ent}`)
      } else if (r.how === "queued") {
        const f = fiber(s, blankFiber(cb.id, "turn", progOf(CALLBACK)))

        waitTurn(s, f)
        deliver(s, r.notes)
        b.on = f.id
      }

      return
    }

    if (b.sub && b.spec.sub !== undefined) {
      b.sub = false
      b.on = submit(s, subOf(b.spec.sub), b.ent, objectOf(s, boxIndex(s, b.ent))).id

      return
    }

    if (b.call && b.spec.call !== undefined) {
      b.call = false
      b.on = submit(s, subOf(b.spec.call), b.ent, 1 - objectOf(s, boxIndex(s, b.ent))).id

      return
    }

    b.done = true
  }

  const giveUp = (s: State, f: Fiber, how: "reclaim" | "end") => {
    const d = fiber(s, blankFiber(f.ent, "turn", progOf(BACK)))

    d.wait = "block"
    d.b = f.b
    d.left = f.left
    d.gen = f.gen

    if (how === "end") {
      f.wait = "none"
      jumpToEnd(s, f)

      return
    }

    const box = boxOf(s, f.ent)

    f.pc++

    if (f.ctx === "turn" && tent(s, f.ent).phase === "Away")
      deliver(
        s,
        run(s, () => T.abandon(box, f.ent)),
      )

    waitTurn(s, f)
  }

  const restart = (s: State) => {
    const box = s.boxes[s.cur]

    if (box === undefined) throw new Error("model: box")

    s.owner[s.cur] = -1

    const notes = T.retire(box)

    s.boxes.push(T.newBox())
    s.owner.push(-1)
    s.lastSeq.push(-1)
    deliver(s, notes)
    s.cur = s.boxes.length - 1
    s.restarts--
  }

  const revoke = (s: State) => {
    const box = s.boxes[s.cur]

    if (box === undefined) throw new Error("model: box")

    s.owner[s.cur] = -1

    const r = T.revoke(box)

    deliver(s, r.notes)
    s.revokes--
  }

  // ---- what can happen in a state ----

  type Action = { readonly label: string; readonly go: (s: State) => void }

  const runnable = (s: State, f: Fiber) => {
    if (f.wait === "none") return true

    if (f.wait === "turn") return f.woken

    if (f.wait === "block") return s.blocks[f.b]?.done === true

    if (f.wait === "kids") return f.kids.every((k) => s.fibers[k]?.wait === "done")

    return false
  }

  const actions = (s: State): Array<Action> => {
    const out: Array<Action> = []

    for (const i of s.unsubmitted)
      out.push({
        label: `E${i} arrives`,
        go: (n) => {
          n.unsubmitted = n.unsubmitted.filter((u) => u !== i)
          submit(n, compiled.roots[i] ?? -1, -1, compiled.objects[i] ?? 0)
        },
      })

    for (const f of s.fibers) {
      if (runnable(s, f)) {
        const op = progs[f.prog]?.[f.pc]?.op ?? "done"

        out.push({
          label: `fiber ${f.id} (entity ${f.ent}, ${f.ctx}) ${op}`,
          go: (n) => {
            const nf = n.fibers[f.id]

            if (nf !== undefined) stepFiber(n, nf)
          },
        })
      }

      const op = progs[f.prog]?.[f.pc - 1]

      if (
        f.wait === "block" &&
        s.blocks[f.b]?.done === false &&
        op?.op === "leave" &&
        op.giveUp !== undefined
      ) {
        const how = op.giveUp

        out.push({
          label: `fiber ${f.id} (entity ${f.ent}) gives up on its away block (${how === "reclaim" ? "a timeout" : "the event ends"})`,
          go: (n) => {
            const nf = n.fibers[f.id]

            if (nf !== undefined) giveUp(n, nf, how)
          },
        })
      }
    }

    for (const b of s.blocks) {
      if (b.done || (b.on >= 0 && s.fibers[b.on]?.wait !== "done")) continue

      const what = b.touch
        ? "touches storage"
        : b.cb > 0
          ? "calls back"
          : b.sub
            ? "calls the object"
            : b.call
              ? "calls the other object"
              : "comes back"

      out.push({
        label: `away block ${b.id} (entity ${b.ent}, gen ${b.gen}) ${what}`,
        go: (n) => {
          const nb = n.blocks[b.id]

          if (nb !== undefined) stepBlock(n, nb)
        },
      })
    }

    if (s.restarts > 0 && (s.fibers.some((f) => f.wait !== "done") || s.unsubmitted.length > 0))
      out.push({ label: "the object restarts (a new instance, a new mailbox)", go: restart })

    if (s.revokes > 0 && s.boxes[s.cur]?.holder !== undefined)
      out.push({
        label: `the turn of entity ${s.boxes[s.cur]?.holder} is released by hand`,
        go: revoke,
      })

    return out
  }

  const invariants = (s: State) => {
    s.boxes.forEach((box, bi) => {
      const holding = [...box.ents.values()].filter((e) => e.phase === "Holding")

      if (holding.length > 1)
        throw new Failure(
          "exclusion",
          `entities ${holding.map((e) => e.id).join(", ")} all hold the turn`,
        )

      if ((box.holder ?? -1) !== (s.owner[bi] ?? -1))
        throw new Failure(
          "exclusion",
          `the mailbox says entity ${box.holder ?? "none"} holds the turn; the grants say ${s.owner[bi] === -1 ? "none" : s.owner[bi]}`,
        )

      if (box.holder !== undefined && box.ents.get(box.holder)?.phase !== "Holding")
        throw new Failure("exclusion", `the holder, entity ${box.holder}, isn't Holding`)

      for (const e of box.ents.values())
        if (e.pinned > 0 && (e.phase !== "Holding" || box.holder !== e.id))
          throw new Failure(
            "pin",
            `entity ${e.id} is in a transaction and doesn't hold the turn (${e.phase})`,
          )
    })
  }

  const ended = (s: State): string | undefined => {
    const stuck = s.fibers.filter((f) => f.wait !== "done")
    const out = s.blocks.filter((b) => !b.done)

    if (stuck.length > 0 || out.length > 0 || s.unsubmitted.length > 0)
      return `deadlock: nothing can move; waiting: ${[
        ...stuck.map(
          (f) =>
            `fiber ${f.id} (entity ${f.ent}, ${f.wait} at ${progs[f.prog]?.[f.pc]?.op ?? "end"})`,
        ),
        ...out.map((b) => `block ${b.id}`),
      ].join(", ")}`

    for (const box of s.boxes)
      if (box.holder !== undefined || box.queue.length > 0 || box.ents.size > 0)
        return `quiescence: everything ended, and the mailbox still has holder ${box.holder ?? "none"}, ${box.queue.length} queued, ${box.ents.size} entities`

    return undefined
  }

  // ---- breadth first ----

  const parents = new Map<string, { readonly from: string; readonly label: string }>()
  const start = key(initial)
  const queue: Array<State | undefined> = [initial]

  parents.set(start, { from: "", label: "start" })

  const traceTo = (k: string, last?: string) => {
    const labels: Array<string> = last === undefined ? [] : [last]

    for (let at = k; at !== start;) {
      const p = parents.get(at)

      if (p === undefined) break

      labels.push(p.label)
      at = p.from
    }

    return labels.toReversed()
  }

  const fail = (oracle: string, detail: string, trace: ReadonlyArray<string>): Result => ({
    config: config.name,
    states: parents.size,
    ms: Math.round(performance.now() - started),
    failure: { oracle, detail, trace },
    misuse,
  })

  for (let head = 0; head < queue.length; head++) {
    const s = queue[head]

    if (s === undefined) break

    const k = key(s)
    const next = actions(s)

    if (next.length === 0) {
      const why = ended(s)

      if (why !== undefined) {
        const [oracle = "deadlock", ...rest] = why.split(": ")

        return fail(oracle, rest.join(": "), traceTo(k))
      }

      continue
    }

    for (const a of next) {
      const n = structuredClone(s)

      try {
        a.go(n)
        invariants(n)
      } catch (error) {
        if (error instanceof Failure) return fail(error.oracle, error.detail, traceTo(k, a.label))

        throw error
      }

      const nk = key(n)

      if (parents.has(nk)) continue

      parents.set(nk, { from: k, label: a.label })
      queue.push(n)

      if (parents.size > MAX_STATES)
        throw new Error(`model: ${config.name} passed ${MAX_STATES} states`)
    }

    queue[head] = undefined
  }

  return {
    config: config.name,
    states: parents.size,
    ms: Math.round(performance.now() - started),
    misuse,
  }
}

// ---- running ----

const { values } = parseArgs({
  options: {
    mutants: { type: "boolean" },
    only: { type: "string" },
    table: { type: "string" },
    json: { type: "boolean" },
  },
})

const configs =
  values.only === undefined ? CONFIGS : CONFIGS.filter((c) => c.name.includes(values.only ?? ""))

/** A hazard configuration holds when its oracle fails (the hazard is there, as documented), and fails when it doesn't. */
const asExpected = (config: Config, r: Result): Result => {
  if (config.hazard === undefined) return r

  if (r.failure?.oracle === config.hazard)
    return { config: r.config, states: r.states, ms: r.ms, misuse: r.misuse }

  return {
    ...r,
    failure: {
      oracle: "hazard",
      detail: `expected the ${config.hazard} oracle to fail, saw ${r.failure === undefined ? "every oracle hold" : `${r.failure.oracle}: ${r.failure.detail}`}`,
      trace: r.failure?.trace ?? [],
    },
  }
}

const checkAll = (T: Table) => {
  const results: Array<Result> = []

  for (const config of configs) {
    subProgs.clear()

    const r = asExpected(config, explore(T, config))

    results.push(r)

    if (r.failure !== undefined) break
  }

  return results
}

const TABLE = join(import.meta.dir, "../packages/platform/src/runtime/turn.ts")

const Mutant = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  edits: Schema.Array(Schema.Struct({ find: Schema.String, replace: Schema.String })),
})

const decodeMutants = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Mutant)))

type Caught = {
  readonly id: string
  readonly name: string
  readonly caught: boolean
  readonly ms: number
  readonly states: number
  readonly by: string | undefined
  readonly in: string | undefined
}

const printFailure = (r: Result) => {
  if (r.failure === undefined) return

  console.error(`  ${r.config}: ${r.failure.oracle}: ${r.failure.detail}`)

  for (const [i, line] of r.failure.trace.entries())
    console.error(`    ${String(i + 1).padStart(2)}. ${line}`)
}

if (values.mutants === true) {
  const mutants = decodeMutants(
    readFileSync(join(import.meta.dir, "turns-model-mutants.json"), "utf8"),
  )

  const source = readFileSync(TABLE, "utf8")
  const dir = mkdtempSync(join(tmpdir(), "turns-model-"))
  const report: Array<Caught> = []
  let missed = 0

  try {
    // Every mutant's file before the first import: Bun reads the directory once, and doesn't see a file written after.
    const written = mutants.map((m) => {
      let text = source

      for (const edit of m.edits) {
        if (text.split(edit.find).length !== 2)
          throw new Error(`mutant ${m.id}: its edit isn't found exactly once: ${edit.find}`)

        text = text.replace(edit.find, edit.replace)
      }

      const file = join(dir, `turn-${m.id}.ts`)

      writeFileSync(file, text)

      return { m, file }
    })

    for (const { m, file } of written) {
      // oxlint-disable-next-line no-await-in-loop -- one mutant at a time
      const T: Table = await import(file)
      const started = performance.now()
      const results = checkAll(T)
      const caught = results.find((r) => r.failure !== undefined)
      const ms = Math.round(performance.now() - started)
      const states = results.reduce((sum, r) => sum + r.states, 0)

      report.push({
        id: m.id,
        name: m.name,
        caught: caught !== undefined,
        ms,
        states,
        by: caught?.failure?.oracle,
        in: caught?.config,
      })

      if (caught === undefined) {
        missed++
        console.error(
          `turns-model: mutant ${m.id} (${m.name}) was NOT caught (${states} states, ${ms} ms)`,
        )
      } else {
        console.log(`turns-model: mutant ${m.id} caught in ${ms} ms (${states} states): ${m.name}`)

        if (values.json !== true) printFailure(caught)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  if (values.json === true) console.log(JSON.stringify(report))

  console.log(`turns-model: ${mutants.length - missed} of ${mutants.length} mutants caught`)

  if (missed > 0) process.exit(1)
} else {
  const T: Table = values.table === undefined ? Real : await import(values.table)
  const started = performance.now()
  const results = checkAll(T)
  const failed = results.find((r) => r.failure !== undefined)

  for (const r of results)
    console.log(
      `turns-model: ${r.failure === undefined ? "ok    " : "FAILED"} ${String(r.states).padStart(8)} states ${String(r.ms).padStart(6)} ms  ${r.config}${Object.keys(r.misuse).length > 0 ? `  (misuse seen: ${JSON.stringify(r.misuse)})` : ""}`,
    )

  const states = results.reduce((sum, r) => sum + r.states, 0)

  console.log(
    `turns-model: ${results.length - (failed === undefined ? 0 : 1)} of ${configs.length} configurations hold every oracle; ${states} states in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  )

  if (failed !== undefined) {
    printFailure(failed)
    process.exit(1)
  }
}
