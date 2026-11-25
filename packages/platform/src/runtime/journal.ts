// The journal (OPENBELT_JOURNAL=<dir>): what makes an object's turns non-deterministic, recorded so they can be
// replayed offline (scripts/replay.ts) against a copy of its SQLite file, turn for turn.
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
import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { real, wallNow } from "./clock.ts"
import * as K from "./events.ts"
import { openSink, type Sink } from "./journal-sink.ts"
import { noteTrace } from "./journal-window.ts"
import { recordJournalDropped } from "./metrics.ts"
import { say } from "./observe.ts"
import { type RawDb, watchStatements } from "./sql.ts"

// ---- values as JSON, and back ----
//
// An away block's answer, a message's arguments and an event's result are any value: tagged JSON keeps what JSON alone loses
// (undefined, bytes, dates, maps, errors, Exits, Options, requests and responses). A class instance keeps its fields and its class's
// name, not its prototype: `$cls`, counted as lossy (a replay that hands it back may diverge, and says why).

const B64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")

const fromB64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"))

/** What could not be kept whole, by tag, since the process started. */
const lossy = new Map<string, number>()

const lose = (tag: string) => {
  lossy.set(tag, (lossy.get(tag) ?? 0) + 1)
}

/** Bodies read later (a response's, a request's): the walk is synchronous, the bytes come after. */
type Pending = Array<Promise<void>> & { readonly out?: true; readonly consume?: boolean }

/** The walk of an output (an event's result): bodies are marked and hashed, not copied (a replay makes them again). */
/** `consume`: read the body itself, not a copy (a replay); false: don't read it at all (undefined: a copy, the recording). */
const outputs = (consume?: boolean): Pending =>
  Object.assign(
    [],
    consume === undefined ? { out: true as const } : { out: true as const, consume },
  )

/** A result body is hashed if it ends within this (bigger, or a stream still open at BODY_MS: marked only, not compared). */
const RESULT_HASH_MAX = 1024 * 1024

const BODY_MS = 30_000

/**
 * The most of one body a journal keeps (OPENBELT_JOURNAL_BODY_MB, default 17: past the 16 MB the platform reads of a reply, so a replay sees it go over too).
 * The copy is read only this far and then cancelled: read to its end, the copy of an endless reply grew one process to 6 GB in
 * 10 s, and the copies of requests the platform refuses unread (MCP past 64 MB) held them whole. A body cut short is lossy.
 */
const BODY_MAX = Number(process.env["OPENBELT_JOURNAL_BODY_MB"] ?? "17") * 1024 * 1024

/** A body's bytes, read up to BODY_MAX and for at most BODY_MS; the copy is cancelled when the read stops early. */
const readUpTo = async (stream: ReadableStream<Uint8Array>): Promise<Record<string, unknown>> => {
  const reader = stream.getReader()
  const chunks: Array<Uint8Array> = []
  let size = 0
  let cut: "slow" | "big" | undefined = undefined
  const deadline = Bun.sleep(BODY_MS).then(() => "slow" as const)

  for (;;) {
    const next = await Promise.race([reader.read(), deadline])

    if (next === "slow" || next.done) {
      if (next === "slow") cut = "slow"

      break
    }

    if (size + next.value.byteLength > BODY_MAX) {
      cut = "big"

      break
    }

    chunks.push(next.value)
    size += next.value.byteLength
  }

  if (cut === undefined) return { $b: B64(Buffer.concat(chunks)) }

  void reader.cancel().catch(() => undefined)
  lose(`body-${cut}`)

  // What was read is kept: code that stops at its own limit (an endless reply read to 10 KB) reads the same in a replay.
  return { $b: B64(Buffer.concat(chunks)), cut, n: size }
}

/** A body's hash (base 36), when it ends within BODY_MS and RESULT_HASH_MAX; else undefined, and the copy cancelled. */
const hashUpTo = async (stream: ReadableStream<Uint8Array>): Promise<string | undefined> => {
  const reader = stream.getReader()
  const chunks: Array<Uint8Array> = []
  let size = 0
  const deadline = Bun.sleep(BODY_MS).then(() => "slow" as const)

  for (;;) {
    const next = await Promise.race([reader.read(), deadline])

    if (next === "slow" || (!next.done && size + next.value.byteLength > RESULT_HASH_MAX)) {
      void reader.cancel().catch(() => undefined)

      return undefined
    }

    if (next.done) return Bun.hash(Buffer.concat(chunks, size)).toString(36)

    chunks.push(next.value)
    size += next.value.byteLength
  }
}

const readBody = (
  from: Request | Response,
  into: Record<string, unknown>,
  pending: Pending | undefined,
) => {
  if (from.body === null) {
    into["body"] = null

    return
  }

  // An output (an event's result): a replay makes it again, so its body isn't copied, only marked, with a hash of it when it ends
  // soon and small enough: a replay that makes another body (an away answer passed through into a reply) diverges there.
  if (pending?.out === true) {
    into["body"] = { $out: 1 }

    if (from.bodyUsed || pending.consume === false) return

    let copy: ReadableStream<Uint8Array> | null = null

    try {
      // The replay is a result's only reader: it reads the body itself (a copy's other half, never read, kept a stream open).
      copy = pending.consume === true ? from.body : from.clone().body
    } catch {
      return
    }

    if (copy !== null)
      pending.push(
        hashUpTo(copy).then(
          (h) => {
            if (h !== undefined) into["body"] = { $out: 1, h }

            return undefined
          },
          () => undefined,
        ),
      )

    return
  }

  // `yieldOnFetch` reads the body through `bodyAway` (each chunk is its own `away` record); copying it here would record it twice.
  if (K.STREAMED_BODY in from) {
    into["body"] = { $stream: 1 }

    return
  }

  if (from.bodyUsed || pending === undefined) {
    into["body"] = { $used: 1 }
    lose("body-used")

    return
  }

  let copy: ReadableStream<Uint8Array> | null

  try {
    copy = from.clone().body
  } catch {
    into["body"] = { $unclonable: 1 }
    lose("body-unclonable")

    return
  }

  if (copy === null) {
    into["body"] = null

    return
  }

  pending.push(
    readUpTo(copy).then(
      (body) => {
        into["body"] = body

        return undefined
      },
      (error: unknown) => {
        into["body"] = { $unread: String(error) }
        lose("body-unread")
      },
    ),
  )
}

const encodeCause = (cause: Cause.Cause<unknown>, seen: Set<object>, depth: number, p?: Pending) =>
  cause.reasons.map((r) =>
    Cause.isFailReason(r)
      ? { f: walk(r.error, seen, depth + 1, p) }
      : Cause.isDieReason(r)
        ? { d: walk(r.defect, seen, depth + 1, p) }
        : { i: 1 },
  )

/** A field by name, even "__proto__" (an assignment sets the object's prototype: a function input's "__proto__" field was lost). */
const own = (o: Record<string, unknown>, k: string, v: unknown) => {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
}

/** An object's own fields, each walked; a field named like a tag gets one more "$". */
const fieldsOf = (
  o: Readonly<Record<string, unknown>>,
  seen: Set<object>,
  depth: number,
  pending?: Pending,
) => {
  const fields: Record<string, unknown> = {}

  for (const k of Object.keys(o)) {
    const x = walk(o[k], seen, depth, pending)

    if (k.charCodeAt(0) === 36) fields[`$${k}`] = x
    else if (k === "__proto__") own(fields, k, x)
    else fields[k] = x
  }

  return fields
}

const walk = (v: unknown, seen: Set<object>, depth: number, pending?: Pending): unknown => {
  if (v === undefined) return { $u: 1 }

  if (v === null || typeof v === "boolean" || typeof v === "string") return v

  if (typeof v === "number")
    return Number.isFinite(v) && !Object.is(v, -0) ? v : { $n: String(Object.is(v, -0) ? "-0" : v) }

  if (typeof v === "bigint") return { $big: v.toString() }

  if (typeof v === "function") {
    lose("function")

    return { $fn: v.name }
  }

  if (typeof v === "symbol") return { $sym: v.description ?? "" }

  if (seen.has(v)) {
    lose("cycle")

    return { $cyc: 1 }
  }

  if (depth > 64) {
    lose("deep")

    return { $deep: 1 }
  }

  seen.add(v)

  try {
    const d = depth + 1

    const next = (x: unknown) => walk(x, seen, d, pending)

    if (Array.isArray(v)) {
      const items: Array<unknown> = []

      for (let i = 0; i < v.length; i++) items.push(walk(v[i], seen, d, pending))

      return items
    }

    const proto: unknown = Object.getPrototypeOf(v)

    // Most values are plain objects: their fields, before any of the checks below.
    // SAFETY: an object (every other kind returned above); its own enumerable fields, read by name.
    const o = v as Readonly<Record<string, unknown>>

    if (proto === Object.prototype || proto === null) return fieldsOf(o, seen, d, pending)

    if (v instanceof Uint8Array) return { $b: B64(v) }

    if (v instanceof ArrayBuffer) return { $ab: B64(new Uint8Array(v)) }

    if (ArrayBuffer.isView(v))
      return {
        $view: v.constructor.name,
        b: B64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)),
      }

    if (v instanceof real.Date) return { $d: String(v.getTime()) }

    if (v instanceof Map) return { $map: [...v].map(([k, x]) => [next(k), next(x)]) }

    if (v instanceof Set) return { $set: [...v].map(next) }

    if (v instanceof URL) return { $url: v.href }

    if (v instanceof Headers) return { $hdr: [...v.entries()] }

    if (v instanceof Response) {
      const out: Record<string, unknown> = {
        status: v.status,
        statusText: v.statusText,
        headers: [...v.headers.entries()],
      }

      readBody(v, out, pending)

      return { $res: out }
    }

    if (v instanceof Request) {
      const out: Record<string, unknown> = {
        method: v.method,
        url: v.url,
        headers: [...v.headers.entries()],
      }

      readBody(v, out, pending)

      return { $req: out }
    }

    if (Exit.isExit(v))
      return Exit.isSuccess(v)
        ? { $ok: next(v.value) }
        : { $fail: encodeCause(v.cause, seen, depth, pending) }

    if (Option.isOption(v)) return Option.isSome(v) ? { $some: next(v.value) } : { $none: 1 }

    if (Redacted.isRedacted(v)) return { $red: next(Redacted.value(v)) }

    if (v instanceof Error) {
      const props: Record<string, unknown> = {}

      for (const [k, x] of Object.entries(v)) if (k !== "stack") props[k] = next(x)

      if (v.cause !== undefined && !("cause" in props)) props["cause"] = next(v.cause)

      return { $err: { name: v.name, message: v.message, cls: v.constructor.name, p: props } }
    }

    const fields = fieldsOf(o, seen, d, pending)

    lose("class")

    return {
      $cls:
        typeof proto === "object" &&
        "constructor" in proto &&
        typeof proto.constructor === "function"
          ? proto.constructor.name
          : "?",
      v: fields,
    }
  } finally {
    seen.delete(v)
  }
}

/** A value as tagged JSON (synchronous: a request's or a response's body is left out). */
export const encode = (v: unknown): unknown => walk(v, new Set(), 0)

/**
 * A replayed event's result as tagged JSON, to compare with the recorded one: a body marked, and hashed when `hash`. The replay reads
 * the body itself, as the gateway does live (its only reader): code that runs as its reply is read (a reply read after its event
 * ended) runs in the replay too.
 */
export const encodeResult = async (v: unknown, hash: boolean): Promise<unknown> => {
  const pending = outputs(hash)
  const out = walk(v, new Set(), 0, pending)

  await Promise.all(pending)

  return out
}

/** A value as tagged JSON, bodies included (they are copied now and read after). */
export const encodeAsync = async (v: unknown): Promise<unknown> => {
  const pending: Pending = []
  const out = walk(v, new Set(), 0, pending)

  await Promise.all(pending)

  return out
}

const decodeCause = (reasons: ReadonlyArray<Record<string, unknown>>) =>
  Cause.fromReasons(
    reasons.map((r) =>
      "f" in r
        ? Cause.makeFailReason(decode(r["f"]))
        : "d" in r
          ? Cause.makeDieReason(decode(r["d"]))
          : Cause.makeInterruptReason(),
    ),
  )

const bodyOf = (body: unknown) =>
  typeof body === "object" && body !== null && "$b" in body && typeof body.$b === "string"
    ? fromB64(body.$b)
    : typeof body === "object" && body !== null && "$stream" in body
      ? new ReadableStream<Uint8Array>()
      : null

/** Tagged JSON back to a value (a class instance comes back as a plain object with its fields). */
export const decode = (x: unknown): unknown => {
  if (x === null || typeof x !== "object") return x

  if (Array.isArray(x)) return x.map(decode)

  // SAFETY: an object from encode: its keys are fields, or one tag.
  const o = x as Record<string, unknown>
  const [tag] = Object.keys(o)

  if (tag?.startsWith("$") === true && !tag.startsWith("$$")) return decodeTagged(tag, o)

  const out: Record<string, unknown> = {}

  for (const [k, v] of Object.entries(o)) own(out, k.startsWith("$$") ? k.slice(1) : k, decode(v))

  return out
}

const decodeTagged = (tag: string, o: Record<string, unknown>): unknown => {
  const v = o[tag]

  switch (tag) {
    case "$u":
      return undefined
    case "$n":
      return Number(v)
    case "$big":
      return BigInt(String(v))
    case "$fn":
      // A function an away block handed back (a slot's release, say) can't be replayed: calling it does nothing.
      return () => undefined
    case "$sym":
      return Symbol(String(v))
    case "$b":
      return fromB64(String(v))
    case "$ab":
      return fromB64(String(v)).buffer
    case "$view":
      return fromB64(String(o["b"]))
    case "$d":
      return new real.Date(Number(v))
    case "$map":
      // SAFETY: encode wrote [key, value] pairs.
      return new Map((v as Array<[unknown, unknown]>).map(([k, x]) => [decode(k), decode(x)]))
    case "$set":
      // SAFETY: encode wrote the set's values as an array.
      return new Set((v as Array<unknown>).map(decode))
    case "$url":
      return new URL(String(v))
    case "$hdr":
      // SAFETY: encode wrote header entries.
      return new Headers(v as Array<[string, string]>)
    case "$res": {
      // SAFETY: encode wrote a response's parts.
      const r = v as {
        status: number
        statusText: string
        headers: Array<[string, string]>
        body: unknown
      }

      // A fetch's 204 has an empty body, not none (Bun): null only when it was recorded null, or for a 101 (sent as a 200).
      return new Response(r.status === 101 ? null : bodyOf(r.body), {
        status: r.status === 101 ? 200 : r.status,
        statusText: r.statusText,
        headers: r.headers,
      })
    }

    case "$req": {
      // SAFETY: encode wrote a request's parts.
      const r = v as {
        method: string
        url: string
        headers: Array<[string, string]>
        body: unknown
      }

      const body = bodyOf(r.body)

      return new Request(r.url, {
        method: r.method,
        headers: r.headers,
        ...(body === null || r.method === "GET" || r.method === "HEAD" ? {} : { body }),
      })
    }

    case "$ok":
      return Exit.succeed(decode(v))
    case "$fail":
      // SAFETY: encode wrote a cause's reasons.
      return Exit.failCause(decodeCause(v as Array<Record<string, unknown>>))
    case "$some":
      return Option.some(decode(v))
    case "$none":
      return Option.none()
    case "$red":
      return Redacted.make(decode(v))
    case "$err": {
      // SAFETY: encode wrote an error's parts.
      const e = v as { name: string; message: string; cls: string; p: Record<string, unknown> }
      const error = new Error(e.message)

      Object.assign(error, decode(e.p))
      error.name = e.name

      return error
    }

    case "$cls":
      return decode(o["v"])
    default:
      return { [tag]: v }
  }
}

/** One canonical text for a value: two values are the same for a replay when these are equal. */
export const canonical = (encoded: unknown): string => JSON.stringify(encoded)

// ---- statements as a digest ----

/** A statement's text as the digest keeps it: savepoint names (a counter of the storage) don't change what it does. */
export const statementText = (query: string) => query.replace(/\bsp_\d+\b/g, "sp_#")

const bindingText = (b: unknown): string => {
  if (typeof b === "string") return `s${b}`

  if (typeof b === "number" || typeof b === "bigint") return `n${b}`

  if (b === null || b === undefined) return "z"

  if (typeof b === "boolean") return b ? "n1" : "n0"

  if (b instanceof Uint8Array) return `b${Bun.hash(b).toString(36)}`

  if (b instanceof ArrayBuffer) return `b${Bun.hash(new Uint8Array(b)).toString(36)}`

  return `j${JSON.stringify(b)}`
}

/** A hash of a statement's bindings. */
export const bindingsHash = (bindings: ReadonlyArray<unknown>) =>
  Bun.hash(bindings.map(bindingText).join("\u001f")).toString(36)

/** Bindings small and plain enough to keep whole in the digest (a readable diff); others keep their hash only. */
const SHOWN = 400

export const shownBindings = (bindings: ReadonlyArray<unknown>): unknown => {
  let size = 0

  for (const b of bindings) {
    if (typeof b === "string") size += b.length
    else if (b === null || typeof b === "boolean" || (typeof b === "number" && Number.isFinite(b)))
      size += 8
    else return undefined

    if (size > SHOWN) return undefined
  }

  return bindings.slice()
}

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

/** What a turn does to its object: writes, schema, and transactions' structure (the digest keeps these; it counts the rest). */
const WRITES =
  /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|SAVEPOINT|RELEASE|ROLLBACK)\b/i

export const isWrite = (query: string) => WRITES.test(query)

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

const OWN = /runtime[/\\](?:journal|events|clock)\.ts|scripts[/\\]replay-worker\.ts|^Error|node:/

/** Where a read was made: the first frames outside the journal and the kernel. */
export const readCallsite = () => {
  const limit = Error.stackTraceLimit

  Error.stackTraceLimit = 25

  const stack = new Error().stack ?? ""

  Error.stackTraceLimit = limit

  return stack
    .split("\n")
    .slice(1)
    .filter((line) => !OWN.test(line))
    .slice(0, 4)
    .map((line) =>
      line
        .trim()
        .replace(/^at\s+/, "")
        .replace(/^.*\/(packages\/platform\/src|node_modules)\//, "$1/"),
    )
    .join(" < ")
}

/**
 * A turn's Math.random: a small generator (sfc32) seeded from the turn's first real random read (53 bits) and the turn's event and
 * number (no two turns of a process share a stream), so the journal keeps one seed per turn, not each value; a replay seeds the
 * same generator. 53 bits a value, like Math.random.
 */
export const seededRandom = (seed: number, event: number, turn: number) => {
  let a = (0x9e3779b9 ^ event) | 0
  let b = (0x243f6a88 ^ turn) | 0
  let c = Math.floor(seed / 2 ** 32) | 0
  let d = (seed % 2 ** 32) | 0

  const next = () => {
    const t = (((a + b) | 0) + d) | 0

    d = (d + 1) | 0
    a = b ^ (b >>> 9)
    b = (c + (c << 3)) | 0
    c = (c << 21) | (c >>> 11)
    c = (c + t) | 0

    return t >>> 0
  }

  for (let i = 0; i < 12; i++) next()

  return () => (next() * 2 ** 21 + (next() >>> 11)) / 2 ** 53
}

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
