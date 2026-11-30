// Tagged JSON value codec, statement digest helpers, callsite reader, and deterministic per-turn PRNG for journal.ts.
//
// An away block's answer, a message's arguments and an event's result are any value: tagged JSON keeps what JSON alone loses
// (undefined, bytes, dates, maps, errors, Exits, Options, requests and responses). A class instance keeps its fields and its class's
// name, not its prototype: `$cls`, counted as lossy (a replay that hands it back may diverge, and says why).
import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { real } from "./clock.ts"
import { STREAMED_BODY } from "./events.ts"

const B64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")

const fromB64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"))

/** What could not be kept whole, by tag, since the process started. */
export const lossy = new Map<string, number>()

const lose = (tag: string) => {
  lossy.set(tag, (lossy.get(tag) ?? 0) + 1)
}

/** Bodies read later (a response's, a request's): the walk is synchronous, the bytes come after. */
export type Pending = Array<Promise<void>> & { readonly out?: true; readonly consume?: boolean }

/** The walk of an output (an event's result): bodies are marked and hashed, not copied (a replay makes them again). */
/** `consume`: read the body itself, not a copy (a replay); false: don't read it at all (undefined: a copy, the recording). */
export const outputs = (consume?: boolean): Pending =>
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
  if (STREAMED_BODY in from) {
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

export const walk = (v: unknown, seen: Set<object>, depth: number, pending?: Pending): unknown => {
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

/** What a turn does to its object: writes, schema, and transactions' structure (the digest keeps these; it counts the rest). */
const WRITES =
  /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|SAVEPOINT|RELEASE|ROLLBACK)\b/i

export const isWrite = (query: string) => WRITES.test(query)

// ---- callsite and per-turn PRNG ----

const OWN =
  /runtime[/\\]src[/\\](?:journal(?:-[a-z-]+)?|events(?:-[a-z-]+)?|clock)\.ts|scripts[/\\]replay-worker\.ts|^Error|node:/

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
        .replace(/^.*\/(packages\/(?:model|runtime|client|platform)\/src|node_modules)\//, "$1/"),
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
