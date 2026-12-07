// Admission: every request the server takes goes through `admit`, the one place that decides whether it is served now or refused
// at once (503, Retry-After) instead of joining a queue that only grows until every request in it times out.
//
// What a request may hold (requests under way, bytes of bodies being received) comes from budgets, and which budgets it draws on
// depends on its sender's class. A class comes only from what the server verified itself, never from what a sender says. The
// evidence for each, in the order budgetsOf asks:
//
// | Class    | Evidence (all of it checked here, cheaply, before the body)                     | Budgets                          |
// |----------|---------------------------------------------------------------------------------|----------------------------------|
// | operator | Authorization carries OPENBELT_ADMIN_TOKEN (constant time)                      | operators'                       |
// | person   | the front door proved itself (frontDoorProved) and names them in                | people's, and that person's      |
// |          | Tailscale-User-Login, under a sign-in that isn't off (as the gateway believes)  |                                  |
// | person   | a person session cookie, signature and expiry checked, that the gateway found   | people's, and that person's      |
// |          | live in this process (sessionChecked): keyed by the person, not the cookie      |                                  |
// | person   | a check, test or shot cookie, signature and expiry checked (15 minutes)         | people's, and its person's       |
// | session  | a person session cookie, signature and expiry checked, not checked by the       | unchecked sessions', and its     |
// |          | gateway in this process yet (after a restart, or first seen in this process)    | address's                        |
// | agent    | any bearer token (not checked: anyone can send one)                             | agents', the token's, address's  |
// | machine  | the connection's own address is loopback and it carries no X-Forwarded-For      | the machine's                    |
// | unknown  | anything else, a session the gateway found ended included                       | unknown's, and its address's     |
//
// A signed session is not a person until the gateway has checked it with its workspace: the cookie's signature still checks for 30
// days after its person signed out or was removed, and a removed person may hold many. Until then it draws on a share of its own,
// by address, as senders with no credential do but apart from them: a flood of either can't hold the other's first requests back,
// and neither reaches people's. Its first request served checks it. The address is the connection's, or, only through
// a front door that proved itself, the last X-Forwarded-For hop (senderAddress). So no load from senders with no credential,
// however slow or large, can take what agents, people and operators need, and one address can't take all of what agents, or
// senders with no credential, share. (Many addresses sending made-up tokens can fill the agents' share: a token is checked only
// once the request is served.) There is no list of paths: a path says nothing about who sent it. The one answer that holds nothing
// and must always come, a load balancer's GET /_health by address (the gateway answers it with no object), takes no budget.
//
// A body up to RECEIVE_BYTES is received whole before its request takes a slot, its bytes counted against its budgets as they
// come; a larger body streams in under a slot and is cut when it stalls or falls behind a floor rate. The slot is taken (or the
// request refused) after the body is in, in one step with the check: a burst that waited on its bodies can't overshoot.
//
// Not the event loop's delay: refusing when the loop ran late (over 50 ms, with 16 or more requests under way) refused 3 to 15% of
// a cold 500 requests a second on 4 processes, and protected nothing (a lab: 0 refused, p99 36 ms by the second minute).
import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { userInfo } from "node:os"
import { recordShed } from "./metrics.ts"
import { say } from "./observe.ts"

const number = (name: string, fallback: number) => {
  const set = Number(process.env[name])

  return Number.isFinite(set) && set > 0 ? set : fallback
}

/** Requests under way from people, all together, past which a person's new one is refused. */
const MAX_UNDER_WAY = number("OPENBELT_SHED_UNDER_WAY", 256)

/** A body up to this size is received whole before its request is admitted. */
const RECEIVE_BYTES = number("OPENBELT_RECEIVE_BYTES", 1024 * 1024)

/** How long a sender has to send a body of up to RECEIVE_BYTES, and how long a larger body may stall with no bytes. */
const RECEIVE_MS = number("OPENBELT_RECEIVE_SECONDS", 20) * 1000

/** Bytes of bodies people may have coming in at once, all together. */
const RECEIVING_BYTES = number("OPENBELT_RECEIVING_MB", 256) * 1024 * 1024

/**
 * The slowest a larger body may come on average, after RECEIVE_MS of grace: it streams in while its request holds a slot, so
 * without a floor a sender that sends one byte just inside every stall holds the slot for as long as it likes. 16 KB/s is a
 * phone's upload on a poor 3G link; a 100 MB file at that rate is still cut only after about 1 h 45 min.
 */
const MIN_BYTES_PER_MS = (number("OPENBELT_RECEIVE_MIN_KBPS", 16) * 1024) / 1000

type BudgetKind =
  | "operators"
  | "people"
  | "person"
  | "agents"
  | "token"
  | "agent-address"
  | "unchecked"
  | "session-address"
  | "machine"
  | "unknown"
  | "address"
  | "address-write"

/** A budget: requests under way and bytes being received, each with its most; `users`, the requests that hold it (a keyed one). */
type Budget = {
  slots: number
  bytes: number
  users: number
  readonly kind: BudgetKind
  readonly key: string | undefined
  readonly maxSlots: number
  readonly maxBytes: number
}

const budget = (kind: BudgetKind, maxSlots: number, maxBytes: number, key?: string): Budget => ({
  slots: 0,
  bytes: 0,
  users: 0,
  kind,
  key,
  maxSlots,
  maxBytes,
})

/** Operators' own: no one else draws on it. */
const operators = budget("operators", 32, RECEIVING_BYTES / 8)

/** All people's, together. */
const people = budget("people", MAX_UNDER_WAY, RECEIVING_BYTES)

/** All agents' (bearer tokens), together: half of people's. */
const agents = budget("agents", Math.max(4, MAX_UNDER_WAY / 2), RECEIVING_BYTES / 4)

/** One agent's token: a quarter of people's. */
const TOKEN_SLOTS = Math.max(4, MAX_UNDER_WAY / 4)

/** All agents at one address (a host running many): a quarter of people's, half the agents' share. */
const AGENT_ADDRESS_SLOTS = Math.max(2, MAX_UNDER_WAY / 4)

/** All other senders', together: isolated from people, agents and operators, with room for concurrent public app loads. */
const unknown = budget("unknown", MAX_UNDER_WAY, RECEIVING_BYTES / 4)

/** Signed sessions the gateway hasn't checked in this process yet, together: a quarter of people's. */
const unchecked = budget("unchecked", Math.max(4, MAX_UNDER_WAY / 4), RECEIVING_BYTES / 4)

/**
 * This machine's own tooling: a loopback connection with no X-Forwarded-For (the front door always sets one, so no outside
 * sender arrives so). As much as people's, and no one else's to fill.
 */
const machine = budget("machine", MAX_UNDER_WAY, RECEIVING_BYTES / 4)

/** One person's, token's or address's, made when a request first uses it and dropped when the last request using it ends. */
const each = new Map<string, Budget>()

/** Half of people's: one person, however busy, leaves the other half to everyone else. */
const PERSON_SLOTS = Math.max(4, MAX_UNDER_WAY / 2)

const PERSON_BYTES = RECEIVING_BYTES / 8

/** Per-address cap for mutating anonymous requests and unchecked sessions: tight against write/function floods. */
const ADDRESS_SLOTS = Math.max(2, MAX_UNDER_WAY / 16)

/** Per-address cap for anonymous GET/HEAD reads: covers a cold HTTP/2 public app asset burst while leaving most of `unknown` free. */
const ADDRESS_READ_SLOTS = Math.max(4, Math.floor((MAX_UNDER_WAY * 3) / 8))

const ADDRESS_BYTES = Math.max(RECEIVE_BYTES * 2, RECEIVING_BYTES / 64)

const own = (kind: BudgetKind, key: string, slots: number, bytes: number) => {
  const held = each.get(key) ?? budget(kind, slots, bytes, key)

  held.users += 1
  each.set(key, held)

  return held
}

/** A request is done with its budgets: a keyed one no request uses any more goes. */
const leave = (budgets: ReadonlyArray<Budget>) => {
  for (const b of budgets) {
    if (b.key === undefined) continue
    b.users -= 1

    if (b.users === 0) each.delete(b.key)
  }
}

const sha = (text: string) => createHash("sha256").update(text).digest()

const same = (a: string, b: string) => b !== "" && timingSafeEqual(sha(a), sha(b))

const loopback = (address: string | undefined) =>
  address !== undefined &&
  (address === "::1" || /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/i.test(address))

export const isLoopbackAddress = loopback

export const isLoopbackBind = (bind: string) => {
  const trimmed = bind.trim().replace(/^\[(.+)\]$/, "$1")

  return trimmed === "localhost" || loopback(trimmed)
}

/**
 * The single local person used under OPENBELT_SIGNIN=local (both browser visits over loopback and `openbelt-server token`),
 * so local agents and the local browser always share one owner identity.
 */
export const localViewer = (): { readonly email: string; readonly name: string } => {
  const rawEmail = (process.env["OPENBELT_LOCAL_EMAIL"] ?? "").trim().toLowerCase()
  const rawName = (process.env["OPENBELT_LOCAL_NAME"] ?? "").trim()

  const user = (() => {
    try {
      return userInfo().username.replace(/[^a-zA-Z0-9._-]/g, "") || "local"
    } catch {
      return "local"
    }
  })()

  const email = rawEmail.includes("@") ? rawEmail : `${user}@localhost`
  const name = rawName !== "" ? rawName : (email.split("@")[0] ?? user)

  return { email, name }
}

/**
 * Resolves OPENBELT_BIND for the HTTP listener. Under OPENBELT_SIGNIN=local, defaults to 127.0.0.1 and refuses any non-loopback
 * bind address so an auto-signed-in local server can never be exposed on a network by mistake.
 */
export const resolveBind = (
  signIn: string,
):
  | { readonly ok: true; readonly hostname: string | undefined }
  | { readonly ok: false; readonly error: string } => {
  const raw = (process.env["OPENBELT_BIND"] ?? "").trim()

  if (signIn === "local") {
    if (raw === "") return { ok: true, hostname: "127.0.0.1" }

    if (!isLoopbackBind(raw))
      return {
        ok: false,
        error: `OPENBELT_SIGNIN=local only binds to loopback (127.0.0.1, ::1, or localhost), not ${raw}: set OPENBELT_SIGNIN=tailscale or OPENBELT_SIGNIN=email to serve over a network`,
      }

    return { ok: true, hostname: raw.replace(/^\[(.+)\]$/, "$1") }
  }

  return { ok: true, hostname: raw === "" ? undefined : raw.replace(/^\[(.+)\]$/, "$1") }
}

/**
 * Whether a request came through the front door (the proxy people reach the platform by), from what the server can verify. With
 * OPENBELT_FRONT_DOOR_SECRET set (every hosted stage), only that secret in x-openbelt-front-door proves it, loopback included:
 * whatever runs on the machine reaches loopback. With none (bun run dev, bun run tailnet, verify: tailscale serve or
 * scripts/lib/frontdoor.ts on this machine), a loopback connection is the front door. The one rule: the gateway asks it too
 * (session.ts cameThroughFrontDoor), and so does every reader of a forwarded address (senderAddress).
 */
export const frontDoorProved = (
  remote: string | undefined,
  sent: string | null | undefined,
  secret: string,
) => (secret === "" ? loopback(remote) : same(sent ?? "", secret))

const frontDoorSecret = () => process.env["OPENBELT_FRONT_DOOR_SECRET"] ?? ""

/**
 * The address a request came from. Through a front door that proved itself: the last X-Forwarded-For hop, the one the front door
 * wrote (Caddy's `header_up X-Forwarded-For {client_ip}` sends only that one; a proxy that appends, as Caddy and tailscale serve
 * do by default, puts its own last, after whatever the client sent). Otherwise the connection's own: a forwarded address no front
 * door vouched for is the sender's claim.
 */
export const senderAddress = (
  remote: string | undefined,
  forwarded: string | null | undefined,
  sentDoor: string | null | undefined,
) =>
  (frontDoorProved(remote, sentDoor, frontDoorSecret())
    ? forwarded?.split(",").at(-1)?.trim()
    : undefined) ||
  remote ||
  "unknown"

/**
 * What the gateway last found of each person session it checked in this process (it asks the workspace on every request that
 * uses one: gateway.ts viewerOf): whose it is, or null once it ended (signed out, the person removed). Until its cookie's `until`.
 */
const checkedSessions = new Map<
  string,
  { readonly person: string | null; readonly until: number }
>()

/** Sessions remembered at most: only the server makes them (signed), so this is reached only by that many people signing in. */
const MAX_CHECKED_SESSIONS = 100_000

/** The gateway checked person session `session` (its cookie good until `until`): it is `person`'s, or (null) it ended. */
export const sessionChecked = (session: string, person: string | null, until: number) => {
  checkedSessions.delete(session)

  if (checkedSessions.size >= MAX_CHECKED_SESSIONS) {
    const oldest = checkedSessions.keys().next().value

    if (oldest !== undefined) checkedSessions.delete(oldest)
  }

  checkedSessions.set(session, { person, until })
}

/** What a person session is here: its person once checked live, "unchecked" until checked, "ended" once found ended. */
const sessionPerson = (session: string) => {
  const known = checkedSessions.get(session)

  if (known === undefined || known.until <= Date.now()) {
    checkedSessions.delete(session)

    return "unchecked" as const
  }

  return known.person === null ? ("ended" as const) : `person:${known.person}`
}

const cookie = (request: Request, name: string) =>
  (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1)

/**
 * The person budget a session cookie draws on, when its signature checks and it is for this host and not expired (as session.ts
 * sessions().inspect, with its key: OPENBELT_SESSION_SECRET, else the admin token). Undefined otherwise: a forged or stale cookie,
 * or a session the gateway found ended, is no one.
 */
const sessionOf = (request: Request, host: string) => {
  const value = cookie(request, "__Host-openbelt_session")
  const secret = process.env["OPENBELT_SESSION_SECRET"] || process.env["OPENBELT_ADMIN_TOKEN"] || ""

  if (value === undefined || secret === "") return undefined

  const [payload = "", signature = "", extra] = value.split(".")

  if (payload === "" || extra !== undefined) return undefined

  const want = createHmac("sha256", `session:${secret}`).update(payload).digest()
  const got = Buffer.from(signature, "base64url")

  if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined

  try {
    // SAFETY: a payload this server signed is a session's JSON (session.ts); only these fields are read
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      kind?: string
      session?: string
      host?: string
      until?: number
      by?: string | null
      app?: string
    }

    if (session.host !== host || (session.until ?? 0) <= Date.now()) return undefined

    if (session.kind === "person") return sessionPerson(session.session ?? "")

    // check, test, shot: made by the platform for a check_app (by: who ran it) or a gallery picture (app), for 15 minutes
    return `${session.kind ?? ""}:${session.by ?? session.app ?? ""}`
  } catch {
    return undefined
  }
}

/** The budgets a request draws on, by the table at the top of this file. */
const budgetsOf = (
  request: Request,
  remote: string | undefined,
  host: string,
): ReadonlyArray<Budget> => {
  const headers = request.headers
  const bearer = /^Bearer (.+)$/.exec(headers.get("authorization") ?? "")?.[1]

  if (bearer !== undefined && same(bearer, process.env["OPENBELT_ADMIN_TOKEN"] ?? ""))
    return [operators]

  const door = headers.get("x-openbelt-front-door")
  const signIn = process.env["OPENBELT_SIGNIN"] ?? "local"

  const login =
    signIn === "local"
      ? loopback(remote) && !headers.has("x-forwarded-for")
        ? localViewer().email
        : undefined
      : frontDoorProved(remote, door, frontDoorSecret())
        ? headers.get("tailscale-user-login")?.trim().toLowerCase()
        : undefined

  const person = login !== undefined && login !== "" ? `person:${login}` : sessionOf(request, host)

  const address = senderAddress(remote, headers.get("x-forwarded-for"), door)

  if (person === "unchecked")
    return [
      unchecked,
      own("session-address", `session-address:${address}`, ADDRESS_SLOTS, ADDRESS_BYTES),
    ]

  if (person !== undefined && person !== "ended")
    return [people, own("person", person, PERSON_SLOTS, PERSON_BYTES)]

  if (bearer !== undefined)
    return [
      agents,
      own("token", `token:${sha(bearer).toString("base64")}`, TOKEN_SLOTS, PERSON_BYTES),
      own("agent-address", `agent-address:${address}`, AGENT_ADDRESS_SLOTS, ADDRESS_BYTES),
    ]

  if (loopback(remote) && !headers.has("x-forwarded-for")) return [machine]

  const addr = own("address", `address:${address}`, ADDRESS_READ_SLOTS, ADDRESS_BYTES)

  if (request.method !== "GET" && request.method !== "HEAD")
    return [
      unknown,
      addr,
      own("address-write", `address-write:${address}`, ADDRESS_SLOTS, ADDRESS_BYTES),
    ]

  return [unknown, addr]
}

/**
 * An IP address as a URL's hostname (`10.0.0.5`, `[::1]`): what a load balancer's health check sends as the host, and the gateway
 * answers /_health so with no object.
 */
const isAddress = (hostname: string) =>
  hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)

const BUSY_HEADER = "x-openbelt-busy"

const busy = () =>
  new Response("OpenBelt is busy: try again in a second\n", {
    status: 503,
    headers: { "retry-after": "1", [BUSY_HEADER]: "1", "content-type": "text/plain" },
  })

const tooSlow = () =>
  new Response(`the request's body didn't arrive within ${RECEIVE_MS / 1000} s\n`, {
    status: 408,
    headers: { connection: "close", "content-type": "text/plain" },
  })

const cut = () =>
  new Response(
    "the body was cut off before all of it arrived, so nothing ran and nothing was written: send it again\n",
    { status: 400, headers: { connection: "close", "content-type": "text/plain" } },
  )

const shedState = new Map<string, { count: number; lastSaid: number }>()

const refused = (hit: BudgetKind, resource: "slots" | "bytes", host: string, method: string) => {
  recordShed(hit, resource)

  const key = `${hit}:${resource}`
  const now = Date.now()
  const entry = shedState.get(key) ?? { count: 0, lastSaid: now - 10_001 }

  entry.count += 1
  shedState.set(key, entry)

  if (now - entry.lastSaid > 10_000) {
    const windowSeconds = Math.max(1, Math.round((now - entry.lastSaid) / 1000))

    say(
      "warn",
      `admission: busy (${hit} ${resource}), refused ${entry.count} requests in the last ${windowSeconds} s`,
      {
        shed: entry.count,
        budget: hit,
        resource,
        host,
        method,
      },
    )
    entry.count = 0
    entry.lastSaid = now
  }

  return busy()
}

type Reader = {
  readonly read: () => Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>
  readonly cancel: (reason?: unknown) => Promise<void>
}

type Read = { readonly done: boolean; readonly value?: Uint8Array | undefined } | "late"

/** The next chunk, or "late" when none comes by `by` (a time). */
const nextBefore = async (reader: Reader, by: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined

  const late = new Promise<Read>((resolve) => {
    timer = setTimeout(() => resolve("late"), Math.max(0, by - Date.now()))
  })

  try {
    return await Promise.race<Read>([reader.read(), late])
  } finally {
    clearTimeout(timer)
  }
}

/** By when the next chunk must come: RECEIVE_MS from now, and no later than the floor rate allows after `got` bytes since `began`. */
const dueBy = (began: number, got: number) =>
  Math.min(Date.now() + RECEIVE_MS, began + RECEIVE_MS + got / MIN_BYTES_PER_MS)

/** The rest of a body as a stream, after the chunks already read, that fails when it stalls or falls behind the floor. */
const watched = (reader: Reader, first: Array<Uint8Array>, began: number) => {
  let got = first.reduce((sum, chunk) => sum + chunk.byteLength, 0)

  return new ReadableStream<Uint8Array>({
    pull: async (into) => {
      const ready = first.shift()

      if (ready !== undefined) return into.enqueue(ready)

      const read = await nextBefore(reader, dueBy(began, got))

      if (read === "late") {
        void reader.cancel().catch(() => undefined)

        return into.error(
          new Error(
            `the request's body stalled or came slower than ${MIN_BYTES_PER_MS * 1000} bytes a second`,
          ),
        )
      }

      if (read.done || read.value === undefined) return into.close()

      got += read.value.byteLength
      into.enqueue(read.value)
    },
    cancel: (reason) => reader.cancel(reason),
  })
}

/**
 * Read and drop what is left of a refused upload (its watched stream keeps the floor rate and the stall limit), up to
 * RECEIVE_BYTES, then answer it with the connection closed: a refusal sent while the sender is still sending resets the connection
 * and may go with it, and a sender that keeps sending past this holds nothing.
 */
const closing = async (body: ReadableStream<Uint8Array> | null, response: Response) => {
  if (body !== null && !body.locked) {
    const reader = body.getReader()
    let size = 0

    try {
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- a body's chunks come one after another
        const read = await reader.read()

        if (read.done) break

        size += read.value.byteLength

        if (size > RECEIVE_BYTES) break
      }
    } catch {
      // stalled or under the floor: nothing more is read
    }

    void reader.cancel().catch(() => undefined)
  }

  return closed(response)
}

/** `response` with its connection closed after it. */
const closed = (response: Response) => {
  const headers = new Headers(response.headers)

  headers.set("connection", "close")

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/** Take n of `what` from every budget, or return the first budget that is full. */
const take = (
  budgets: ReadonlyArray<Budget>,
  what: "slots" | "bytes",
  n: number,
): BudgetKind | undefined => {
  const most = what === "slots" ? "maxSlots" : "maxBytes"
  const full = budgets.find((b) => b[what] + n > b[most])

  if (full !== undefined) return full.kind

  for (const b of budgets) b[what] += n

  return undefined
}

const give = (budgets: ReadonlyArray<Budget>, what: "slots" | "bytes", n: number) => {
  for (const b of budgets) b[what] -= n
}

/**
 * Serve `request` with `serve`, or refuse it: the one door every request comes in by (serve.ts). `remote` is the connection's
 * address.
 */
export const admit = async (
  request: Request,
  remote: string | undefined,
  serve: (request: Request) => Promise<Response>,
): Promise<Response> => {
  const url = URL.parse(request.url)

  // A request whose URL doesn't parse isn't this door's to judge: the server answers it (400) as before.
  if (url === null) return serve(request)

  if (request.method === "GET" && url.pathname === "/_health" && isAddress(url.hostname))
    return serve(request)

  const budgets = budgetsOf(request, remote, url.host)

  try {
    return await admitWith(request, budgets, url.host, serve)
  } finally {
    leave(budgets)
  }
}

const admitWith = async (
  request: Request,
  budgets: ReadonlyArray<Budget>,
  host: string,
  serve: (request: Request) => Promise<Response>,
): Promise<Response> => {
  // Refused at once when its budgets are full: it can't be served soon, whatever its body. A body is never read then, so its
  // connection goes with the refusal: kept open, it would wait for that body, a socket held with nothing counted.
  const fullEarly = budgets.find((b) => b.slots >= b.maxSlots)

  if (fullEarly !== undefined)
    return request.body === null
      ? refused(fullEarly.kind, "slots", host, request.method)
      : closed(refused(fullEarly.kind, "slots", host, request.method))

  const began = Date.now()
  const declared = Number(request.headers.get("content-length") ?? Number.NaN)
  // SAFETY: a request's body is a stream of bytes
  const reader = request.body === null ? undefined : (request.body.getReader() as Reader)

  const rebuilt = (body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>) =>
    new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body,
      signal: request.signal,
    })

  let whole: Request = request
  let streaming = false

  if (reader !== undefined) {
    const chunks: Array<Uint8Array> = []
    const by = began + RECEIVE_MS
    let size = 0

    try {
      for (;;) {
        // A body that says or shows it is larger is an upload: once its first bytes are in, the rest streams in under a slot (a
        // sender that declares a large body and sends nothing holds nothing).
        if (size > RECEIVE_BYTES || (declared > RECEIVE_BYTES && size > 0)) {
          streaming = true
          break
        }

        // oxlint-disable-next-line no-await-in-loop -- a body's chunks come one after another
        const read = await nextBefore(reader, by)

        if (read === "late") {
          void reader.cancel().catch(() => undefined)

          return tooSlow()
        }

        if (read.done || read.value === undefined) break

        const fullBytes = take(budgets, "bytes", read.value.byteLength)

        if (fullBytes !== undefined) {
          void reader.cancel().catch(() => undefined)

          return closed(refused(fullBytes, "bytes", host, request.method))
        }

        chunks.push(read.value)
        size += read.value.byteLength
      }
    } catch {
      // The sender went away mid-body (a chunked body ends early this way): nothing runs on part of a body.
      return cut()
    } finally {
      give(budgets, "bytes", size)
    }

    if (streaming) whole = rebuilt(watched(reader, chunks, began))
    else if (Number.isFinite(declared) && declared !== size) return cut()
    else {
      const bytes = new Uint8Array(size)
      let at = 0

      for (const chunk of chunks) {
        bytes.set(chunk, at)
        at += chunk.byteLength
      }

      whole = rebuilt(bytes)
    }
  }

  // The slot, taken with its check now that the body is in. An upload refused here holds no slot, so nothing of it is read: its
  // connection goes with the refusal (the sender may see the connection reset instead of the 503).
  const fullSlots = take(budgets, "slots", 1)

  if (fullSlots !== undefined) {
    if (streaming) void reader?.cancel().catch(() => undefined)

    return streaming
      ? closed(refused(fullSlots, "slots", host, request.method))
      : refused(fullSlots, "slots", host, request.method)
  }

  try {
    const response = await serve(whole)

    // A refused upload's rest is read and dropped under its slot: a sender that keeps it trickling holds its own budgets, not
    // nothing.
    return streaming && response.status >= 400 ? await closing(whole.body, response) : response
  } finally {
    give(budgets, "slots", 1)
  }
}
