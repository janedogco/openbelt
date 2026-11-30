// The journal (OPENBELT_JOURNAL=<dir>): what makes an object's turns non-deterministic, recorded so they can be
// replayed offline (scripts/ops/replay/index.ts) against a copy of its SQLite file, turn for turn.
//
// Per object instance: a copy of its file as it was before it started (snap/), then, in the order of its mailbox, each turn's grant
// (the message that started an event: a call's method and arguments, a request, an alarm, a socket message), each away block's
// answer (value, failure or Exit) and the order the blocks came back in, each callback into the object (the sandbox's db calls) with
// its arguments and answer, the clock and randomness each turn read, each turn's writes (as a digest: the statement and a hash of
// its bindings, the bindings themselves when small and plain; its other statements counted), and each event's result. Where the
// records go is the sink's (journal-sink.ts); how a record is encoded, journal-format.ts.
//
// The clock and randomness: the globals (Date.now, new Date(), Math.random, crypto.randomUUID, crypto.getRandomValues) are routed
// through the kernel (events.ts now/random/uuid/randomBytes) for the whole process, and a read is recorded only when made by an
// event holding its object's turn, or by an object being built. The runtime's own bookkeeping reads clock.ts instead.
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { real, wallNow } from "./clock.ts"
import * as K from "./events.ts"
import {
  bindingsHash,
  encode,
  isWrite,
  lossy,
  outputs,
  type Pending,
  readCallsite,
  seededRandom,
  shownBindings,
  statementText,
  walk,
} from "./journal-codec.ts"
import { openSink, type Sink } from "./journal-sink.ts"
import { noteTrace } from "./journal-window.ts"
import { recordJournalDropped } from "./metrics.ts"
import { say } from "./observe.ts"
import { type RawDb, watchStatements } from "./sql.ts"

export {
  bindingsHash,
  canonical,
  decode,
  encode,
  encodeAsync,
  encodeResult,
  isWrite,
  readCallsite,
  seededRandom,
  shownBindings,
  statementText,
} from "./journal-codec.ts"

// ---- the record ----

/** A record's kinds: process, statement text, object, built, grant, away, callback, turn digest, end, stray statement, stats. */
type Rec =
  | { readonly t: "proc"; readonly [k: string]: unknown }
  | { readonly t: "q"; readonly i: number; readonly q: string }
  | { readonly t: "obj"; readonly o: number; readonly [k: string]: unknown }
  | {
      readonly t: "b" | "g" | "a" | "cb" | "w" | "end" | "x"
      readonly o: number
      readonly [k: string]: unknown
    }
  | { readonly t: "stats"; readonly [k: string]: unknown }

/** Where a journal writes, and what it counted. */
type Out = {
  readonly dir: string
  readonly sink: Sink
  readonly bytes: Record<string, number>
  readonly records: Record<string, number>
}

let out: Out | undefined = undefined

const write = (rec: Rec) => {
  if (out === undefined) return

  const frame = JSON.stringify(rec)
  // A line's length (UTF-16 units: its bytes for ASCII), its newline included.
  const size = frame.length + 1

  out.bytes[rec.t] = (out.bytes[rec.t] ?? 0) + size
  out.records[rec.t] = (out.records[rec.t] ?? 0) + 1
  out.sink.append("o" in rec && typeof rec.o === "number" ? rec.o : 0, frame)
}

/** Statement texts already written, by text: each is written once per file and named by its number after. */
const texts = new Map<string, number>()

/** A statement as the digest names it: its text's number (writes only) and whether it writes. */
type Text = { readonly id: number; readonly write: boolean }

/** By the statement as asked for (most are asked for again and again); cleared when it grows past QUERIES. */
const byQuery = new Map<string, Text>()

const QUERIES = 10_000

const textId = (query: string) => {
  const text = statementText(query)
  const known = texts.get(text)

  if (known !== undefined) return known

  const id = texts.size + 1

  texts.set(text, id)
  write({ t: "q", i: id, q: text })

  return id
}

const textOf = (query: string): Text => {
  const known = byQuery.get(query)

  if (known !== undefined) return known

  if (byQuery.size >= QUERIES) byQuery.clear()

  const writes = isWrite(query)
  const made = { id: writes ? textId(query) : 0, write: writes }

  byQuery.set(query, made)

  return made
}

// ---- objects and their turns ----

/** OPENBELT_JOURNAL_STACKS=1: each read keeps where it was made (costly; for finding who reads the clock). */
const STACKS = process.env["OPENBELT_JOURNAL_STACKS"] === "1"

/** What a turn did so far: its reads, its writes, and how many statements only read. */
type Acc = {
  readonly e: number
  readonly k: number
  /** Reads other than the clock and Math.random (uuids, random bytes, inputs), each with its value. */
  readonly reads: Array<readonly [string, number | string]>
  /** Clock reads: how many, and each value that differed from the one before it in the turn, as [nth, value] flat. */
  nn: number
  readonly ck: Array<number>
  last: number
  /** Math.random reads: how many, and the seed of the turn's generator. */
  nx: number
  seed: number
  rand: (() => number) | undefined
  /** OPENBELT_JOURNAL_STACKS=1: every read's kind and callsite. */
  readonly cs: Array<string>
  /** Its writes: the statement's number, its bindings' hash, the bindings when small and plain. */
  readonly stmts: Array<readonly [number, string, unknown]>
  /** Its other statements (SELECTs), counted: a replay reports a difference; the writes decide. */
  nr: number
}

type Obj = {
  readonly o: number
  readonly actorId: string
  /** Turns not yet written (one or two: the holder's, an event's that ended). */
  open: Array<Acc>
  /** The object being built: its reads and statements, written once it's built. */
  build: Acc | undefined
  /** The last grant's place in the mailbox: a stray statement is placed after it. */
  seq: number
}

/** Each object's current instance, by id, and by its database. */
const objects = new Map<string, Obj>()

const byDb = new WeakMap<RawDb, Obj>()

let instances = 0

/** Away blocks come back in this order (a counter over the process): a replay sends them back in it. */
let completions = 0

/** Statements made by something not holding the object's turn, by why: they aren't in any turn's digest. */
const strays = new Map<string, number>()

const newAcc = (e: number, k: number): Acc => ({
  e,
  k,
  reads: [],
  nn: 0,
  ck: [],
  last: Number.NaN,
  nx: 0,
  seed: 0,
  rand: undefined,
  cs: [],
  stmts: [],
  nr: 0,
})

/** A record being built: its kind, its object instance, its fields. */
type Draft = { t: "b" | "g" | "a" | "cb" | "w" | "end" | "x"; o: number; [k: string]: unknown }

/** A turn's digest record (`w`, or `b` for the object's build), its reads included. */
const turnRecord = (t: "w" | "b", o: number, acc: Acc) => {
  const r: Draft = { t, o, e: acc.e, k: acc.k, s: acc.stmts, nr: acc.nr, rd: acc.reads }

  if (acc.nn > 0) {
    r["nn"] = acc.nn
    r["ck"] = acc.ck
  }

  if (acc.nx > 0) {
    r["nx"] = acc.nx
    r["rs"] = acc.seed
  }

  if (STACKS) r["cs"] = acc.cs

  return r
}

const accOf = (obj: Obj, e: number, k: number): Acc => {
  if (k < 0) {
    obj.build ??= newAcc(0, -1)

    return obj.build
  }

  for (const acc of obj.open) if (acc.e === e && acc.k === k) return acc

  const made = newAcc(e, k)

  obj.open.push(made)

  return made
}

const writeTurn = (obj: Obj, acc: Acc) => {
  write(turnRecord("w", obj.o, acc))
}

/** The object's turns so far are over (a new one was granted): their digests are written. */
const closeTurns = (obj: Obj) => {
  for (const acc of obj.open) writeTurn(obj, acc)

  obj.open = []
}

const objOf = (actorId: string): Obj => {
  const found = objects.get(actorId)

  if (found !== undefined) return found

  // An object the runtime didn't announce (a script driving the kernel directly): no starting state.
  const made: Obj = { o: ++instances, actorId, open: [], build: undefined, seq: -1 }

  objects.set(actorId, made)
  write({ t: "obj", o: made.o, id: actorId, snap: null })

  return made
}

/**
 * A record's last field `key` is a value: encoded and written at once when it has no body to read (most), else once its bodies
 * are read.
 */
const writeWith = (rec: Draft, into: Record<string, unknown>, key: string, v: unknown) => {
  const pending: Pending = []
  const encoded = walk(v, new Set(), 0, pending)

  if (pending.length === 0) {
    into[key] = encoded
    write(rec)

    return
  }

  Promise.all(pending).then(
    () => {
      into[key] = encoded
      write(rec)

      return undefined
    },
    (error: unknown) => {
      write({ t: "x", o: 0, why: "journal", error: String(error) })
    },
  )
}

/** The span trace a message ran in: a call's caller's (`traceId:spanId`), a request's x-openbelt-span. */
const traceOf = (message: K.Message | undefined): string | undefined => {
  if (message?.parent !== undefined) return message.parent.split(":")[0]

  const request = message?.args?.[0]

  return request instanceof Request
    ? request.headers.get("x-openbelt-span")?.split(":")[0]
    : undefined
}

const recorder: K.Journal = {
  turn: (info) => {
    const obj = objOf(info.actorId)

    // Which objects a trace reached, for a capture by trace id (kept in memory, plain: the journal itself may be sealed).
    noteTrace(traceOf(info.message), info.actorId)
    closeTurns(obj)
    obj.seq = info.seq
    accOf(obj, info.event, info.turn)

    // `c`: away blocks back by now (a resume with an earlier block still out was a timeout's, holdingTimeout, not that block's).
    const g: Draft = {
      t: "g",
      o: obj.o,
      e: info.event,
      k: info.turn,
      by: info.by,
      seq: info.seq,
      c: completions,
      what: info.what,
    }

    if (info.parent !== undefined) g["p"] = info.parent

    if (info.callback !== undefined) g["cb"] = [info.callback.away, info.callback.index]

    const message = info.message

    if (message === undefined) {
      write(g)

      return
    }

    const m: Record<string, unknown> = { kind: message.kind }

    if (message.method !== undefined) m["method"] = message.method

    if (message.socket !== undefined) m["socket"] = message.socket

    if (message.parent !== undefined) m["parent"] = message.parent

    g["m"] = m

    // A request's body is copied now (before the event reads it) and written with the grant once read.
    writeWith(g, m, "args", message.args ?? [])
  },
  away: async (info, run) => {
    const obj = objOf(info.actorId)

    const a: Draft = {
      t: "a",
      o: obj.o,
      e: info.event,
      i: info.index,
      k: info.turn,
      f: info.flavor,
    }

    if (info.held) a["h"] = 1

    if (info.late) a["late"] = 1

    try {
      const value = await run()

      a["c"] = ++completions
      a["ok"] = 1
      writeWith(a, a, "r", value)

      return value
    } catch (error) {
      a["c"] = ++completions
      a["ok"] = 0
      writeWith(a, a, "r", error)

      throw error
    }
  },
  read: (info, value) => {
    const obj = objects.get(info.actorId)

    if (obj === undefined) return value

    const acc = accOf(obj, info.event, info.turn)

    if (STACKS) acc.cs.push(`${info.kind} ${readCallsite()}`)

    // The clock: only a value that differs from the turn's last one is kept (most reads of a turn fall in one millisecond).
    if (info.kind === "now" && typeof value === "number") {
      if (value !== acc.last) {
        acc.ck.push(acc.nn, value)
        acc.last = value
      }

      acc.nn++

      return value
    }

    // Math.random: the turn's generator, seeded from its first real read.
    if (info.kind === "random" && typeof value === "number") {
      if (acc.rand === undefined) {
        acc.seed = Math.floor(value * 2 ** 53)
        acc.rand = seededRandom(acc.seed, acc.e, acc.k)
      }

      acc.nx++

      return acc.rand()
    }

    acc.reads.push([info.kind, value])

    return value
  },
  callback: async (info, args, run) => {
    const obj = objOf(info.actorId)
    const encodedArgs = encode(args)

    const cb: Draft = { t: "cb", o: obj.o, p: info.parent, a: info.away, i: info.index }

    if (info.inline) cb["in"] = 1

    if (info.late) cb["late"] = 1

    if (info.event !== undefined) cb["e"] = info.event

    cb["args"] = encodedArgs

    try {
      const value = await run()

      cb["ok"] = 1
      writeWith(cb, cb, "r", value)

      return value
    } catch (error) {
      cb["ok"] = 0
      writeWith(cb, cb, "r", error)

      throw error
    }
  },
  ended: (info) => {
    const obj = objects.get(info.actorId)

    if (obj === undefined) return

    if (obj.open.some((acc) => acc.e === info.event)) {
      for (const acc of obj.open) if (acc.e === info.event) writeTurn(obj, acc)

      obj.open = obj.open.filter((acc) => acc.e !== info.event)
    }

    const pending = outputs()

    const end: Rec = {
      t: "end",
      o: obj.o,
      e: info.event,
      ok: info.ok ? 1 : 0,
      v: walk(info.value, new Set(), 0, pending),
    }

    // A body being hashed: the record once it's read (a reader takes an object's `end` records by event, in any order).
    if (pending.length === 0) write(end)
    else void Promise.all(pending).then(() => write(end))
  },
}

const statement = (db: RawDb, query: string, bindings: ReadonlyArray<unknown>) => {
  const obj = byDb.get(db)

  if (obj === undefined) return

  const at = K.journalContext()
  const text = textOf(query)

  if (at !== undefined && at.holding && at.actorId === obj.actorId) {
    const acc = accOf(obj, at.event, at.turn)

    if (text.write) acc.stmts.push([text.id, bindingsHash(bindings), shownBindings(bindings)])
    else acc.nr++

    return
  }

  const why =
    at === undefined
      ? "no-event"
      : at.actorId !== obj.actorId
        ? "other-object"
        : at.where === "building"
          ? "after-built"
          : at.where === "turn"
            ? "not-holding"
            : at.where

  strays.set(why, (strays.get(why) ?? 0) + 1)

  // A stray write changes what later turns read: kept whole, with the place in the mailbox it came after.
  if (text.write) write({ t: "x", o: obj.o, why, after: obj.seq, q: text.id, b: encode(bindings) })
}

// ---- the globals, through the kernel ----

let patched = false

/** Route Date.now, new Date(), Date(), Math.random, crypto.randomUUID and crypto.getRandomValues through the kernel's journal. */
export const patchGlobals = () => {
  if (patched) return

  patched = true

  const RealDate = real.Date

  RealDate.now = () => K.now()

  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args: Array<unknown>, newTarget: (...a: Array<unknown>) => unknown) =>
      Reflect.construct(target, args.length === 0 ? [K.now()] : args, newTarget),
    apply: () => new RealDate(K.now()).toString(),
  })
  Math.random = () => K.random()
  // SAFETY: a uuid is the template literal type randomUUID declares; the kernel's comes from randomUUID too (or the record).
  crypto.randomUUID = () => K.uuid() as ReturnType<typeof crypto.randomUUID>
  crypto.getRandomValues = <T extends ArrayBufferView | null>(array: T): T => K.randomBytes(array)
}

// ---- objects, announced by actor.ts ----

/** A recorded object instance, as actor.ts announces it: its database once open, the end of its start-up. */
export type JournalObject = {
  readonly opened: (db: RawDb) => void
  readonly built: () => void
  /** The object instance slept or retired: close its open turns and release its journal segment. */
  readonly ended: () => void
}

/**
 * An object instance starts (actor.ts, before its file is opened): its file and WAL are copied as they are, its starting state.
 * Undefined when no journal records.
 */
export const journalObject = (
  file: string,
  actorId: string,
  cls: string,
  name: string,
): JournalObject | undefined => {
  if (out === undefined) return undefined

  const o = ++instances
  const obj: Obj = { o, actorId, open: [], build: undefined, seq: -1 }
  const { snap, has } = out.sink.snapshot(o, file)
  let dbRef: RawDb | undefined
  let done = false

  objects.set(actorId, obj)
  write({ t: "obj", o, id: actorId, cls, name, snap, has })

  return {
    opened: (db) => {
      dbRef = db
      byDb.set(db, obj)
    },
    built: () => {
      const acc = obj.build

      obj.build = undefined
      write(turnRecord("b", o, acc ?? newAcc(0, -1)))
    },
    ended: () => {
      if (done) return

      done = true
      closeTurns(obj)

      if (objects.get(actorId) === obj) objects.delete(actorId)

      if (dbRef !== undefined) byDb.delete(dbRef)

      out?.sink.end(o)
    },
  }
}

/** Whether a journal records in this process (actor.ts builds objects in a context of their own then). */
export const journaling = () => out !== undefined

/** Variables a replay needs to run as the recorded process ran (what's in OPENBELT_*); secrets as a hash unless asked otherwise. */
const SECRET = /SECRET|KEY|TOKEN|PASSWORD|PRIVATE|CREDENTIAL|DSN/i

const envOf = () =>
  Object.fromEntries(
    Object.entries(process.env)
      .filter(([k]) => k.startsWith("OPENBELT_") && k !== "OPENBELT_JOURNAL")
      .map(([k, v]) => [
        k,
        // Sealed to the owner's key (OPENBELT_JOURNAL_KEY), the values are kept: a replay elsewhere runs with them.
        SECRET.test(k) &&
        process.env["OPENBELT_JOURNAL_SECRETS"] !== "clear" &&
        (process.env["OPENBELT_JOURNAL_KEY"] ?? "") === ""
          ? { hash: Bun.hash(v ?? "").toString(36) }
          : v,
      ]),
  )

const git = (...args: Array<string>) =>
  Bun.spawnSync(["git", ...args], { cwd: import.meta.dir })
    .stdout.toString()
    .trim()

// A build or an image says its commit (OPENBELT_COMMIT); a checkout asks git.
const codeVersion = () => {
  const commit = process.env["OPENBELT_COMMIT"] ?? ""

  return commit !== ""
    ? { commit, changed: false }
    : { commit: git("rev-parse", "HEAD"), changed: git("status", "--porcelain").length > 0 }
}

const stats = () => ({
  t: "stats" as const,
  at: wallNow(),
  records: out?.records,
  bytes: out?.bytes,
  strays: Object.fromEntries(strays),
  lossy: Object.fromEntries(lossy),
  instances,
  dropped: out?.sink.dropped(),
})

/** What the journal dropped since its last line about it (a line at most every DROP_SAY_MS). */
const unsaid = {
  records: 0,
  chars: 0,
  why: new Set<string>(),
  actors: new Set<string>(),
  at: 0,
}

const DROP_SAY_MS = 10_000

const sinkHooks = {
  gap: (o: number, n: number, why: string) => JSON.stringify({ t: "gap", o, n, why }),
  cut: (actor: string, why: string) => {
    say("warn", `journal: ${actor}'s earlier windows can't be rebuilt: ${why}`, { actor })
  },
  dropped: (why: string, records: number, chars: number, actor?: string) => {
    recordJournalDropped(why, records)
    unsaid.records += records
    unsaid.chars += chars
    unsaid.why.add(why)

    if (actor !== undefined && unsaid.actors.size < 8) unsaid.actors.add(actor)

    const at = wallNow()

    if (at - unsaid.at < DROP_SAY_MS) return

    say("warn", "journal: records dropped (a replay of their objects has a hole there)", {
      records: unsaid.records,
      bytes: unsaid.chars,
      why: [...unsaid.why].join(","),
      actors: [...unsaid.actors].join(","),
    })
    unsaid.records = 0
    unsaid.chars = 0
    unsaid.why.clear()
    unsaid.actors.clear()
    unsaid.at = at
  },
}

/**
 * Start recording into `dir` (OPENBELT_JOURNAL; unset, nothing): the globals routed through the kernel, the recorder
 * attached, statements watched. Each process writes `<dir>/<pid>.jsonl` and copies object files into `<dir>/snap/`.
 */
export const startJournal = (dir = process.env["OPENBELT_JOURNAL"]) => {
  if (dir === undefined || dir === "" || out !== undefined) return

  out = { dir, sink: openSink(dir, sinkHooks), bytes: {}, records: {} }
  write({
    t: "proc",
    pid: process.pid,
    at: wallNow(),
    // A replay must run the code that was recorded: the commit, and whether the tree had changes.
    code: codeVersion(),
    argv: process.argv.slice(1),
    env: envOf(),
  })
  patchGlobals()
  K.attachJournal(recorder)
  watchStatements(statement)
  const sink = out.sink

  setInterval(sink.flush, 200).unref()
  process.on("exit", () => {
    for (const obj of objects.values()) closeTurns(obj)

    write(stats())
    sink.close()
    writeFileSync(join(dir, `${process.pid}.stats.json`), JSON.stringify(stats()))
  })
}
