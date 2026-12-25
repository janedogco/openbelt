// The machine's other platform processes: peer port discovery, HTTP wire serialization, forwarded RPC client calls,
// fan-out queries across peers, and the loopback internal server each process runs under OPENBELT_PROCESSES > 1.
import * as Effect from "effect/Effect"
import {
  isMine,
  type LocalPeer,
  localObjects,
  nameOf,
  ownerOf,
  type PageEnd,
  SELF,
  shared,
} from "./actor-state.ts"
import { clockOffset, logicalNow, virtualClockEnabled, wallNow } from "./clock.ts"
import { nextWakeAt } from "./actor-wakes.ts"
import { releaseTurn, turnsNow, unyieldedFetch } from "./events.ts"
import { fromPlatform, internalHeaders } from "./internal-key.ts"
import { actorsOfTrace, windowSink } from "./journal-window.ts"
import { prometheusText } from "./metrics.ts"
import { inflight, type LogQuery, logsOf, resolveTrace, traceView } from "./observe.ts"

// ---- a request across the actor boundary ----

type SerializedRequest = {
  readonly method: string
  readonly url: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly body: string | null
}

type SerializedResponse = {
  readonly status: number
  readonly statusText: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly body: string | null
}

// SAFETY: Buffer.from reads the bytes of an ArrayBuffer or a view alike; its overloads don't say so.
const base64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as ArrayBuffer).toString("base64")

export const serializeRequest = async (request: Request): Promise<SerializedRequest> => ({
  method: request.method,
  url: request.url,
  headers: [...request.headers.entries()],
  body:
    request.body === null || request.method === "GET" || request.method === "HEAD"
      ? null
      : base64(await request.arrayBuffer()),
})

const requestOf = (s: SerializedRequest) =>
  new Request(s.url, {
    method: s.method,
    headers: s.headers.map(([k, v]): [string, string] => [k, v]),
    ...(s.body === null ? {} : { body: Buffer.from(s.body, "base64") }),
  })

const NO_BODY = new Set([101, 204, 205, 304])

const serializeResponse = async (response: Response): Promise<SerializedResponse> => ({
  status: response.status,
  statusText: response.statusText,
  headers: [...response.headers.entries()],
  body: NO_BODY.has(response.status) ? null : base64(await response.arrayBuffer()),
})

const responseOf = (s: SerializedResponse) =>
  new Response(s.body === null ? null : Buffer.from(s.body, "base64"), {
    status: s.status,
    statusText: s.statusText,
    headers: s.headers.map(([k, v]): [string, string] => [k, v]),
  })

// ---- the machine's other platform processes ----
//
// With several processes (runtime/supervisor.ts) a request lands on any of them (the kernel spreads connections), and an object
// lives in the one its key hashes to (ownerOf). A call, a request or a socket for an object another process owns goes straight to
// that process over loopback (its internal server); the supervisor tells each process the others' ports.

/** Each process's internal server's port. */
const peers = new Map<number, number>()

/** What a platform process and its supervisor say about the processes' internal servers. */
export type PeerMessage =
  | { readonly t: "peer"; readonly port: number }
  | { readonly t: "peers"; readonly ports: ReadonlyArray<readonly [number, number]> }

/** Calls waiting for a peer's port (portFor), woken when the supervisor sends the ports. */
const peersTold = new Set<() => void>()

if (shared)
  process.on("message", (message: PeerMessage) => {
    if (typeof message !== "object" || message === null || message.t !== "peers") return

    peers.clear()

    for (const [index, port] of message.ports) peers.set(index, port)

    for (const told of peersTold) told()
  })

const internal = (port: number, path: string, cls: string, name: string) =>
  `http://127.0.0.1:${port}${path}?cls=${encodeURIComponent(cls)}&name=${encodeURIComponent(name)}`

/** Send a forwarded RPC call over loopback to the peer process owning the object (caller wraps in `away`). */
export const sendPeerCall = async (
  port: number,
  cls: string,
  name: string,
  method: string,
  args: string,
  parent: string | undefined,
): Promise<unknown> => {
  const response = await unyieldedFetch(internal(port, "/call", cls, name), {
    method: "POST",
    headers: { ...internalHeaders, "content-type": "application/json" },
    body: JSON.stringify({ method, args, parent: parent ?? null }),
  })

  if (!response.ok)
    throw new Error(
      `the process holding ${cls}/${name} answered ${response.status}: ${await response.text()}`,
    )

  return await response.json()
}

/**
 * How long a forwarded request waits for the process holding its object: the front door's idle limit (serve.ts), past which the
 * request it serves is gone anyway. Unbounded, fetch's own limit (300 s) held MCP calls 5 minutes under a 900 requests a second
 * overload.
 */
const FORWARD_MS = 120_000

/** Send a forwarded HTTP request over loopback to the peer process owning the object (caller wraps in `away`). */
export const sendPeerFetch = async (port: number, cls: string, name: string, body: string) => {
  const response = await unyieldedFetch(internal(port, "/fetch", cls, name), {
    method: "POST",
    headers: { ...internalHeaders, "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(FORWARD_MS),
  })

  if (!response.ok)
    throw new Error(
      `the process holding ${cls}/${name} answered ${response.status}: ${await response.text()}`,
    )

  // SAFETY: the internal server answers what serializeResponse made.
  return responseOf((await response.json()) as SerializedResponse)
}

const ownerPort = (cls: string, name: string) => peers.get(ownerOf(cls, name))

const notHere = (cls: string, name: string): never => {
  throw new Error(
    `${nameOf(cls, name)} belongs to process ${ownerOf(cls, name)}, whose port isn't known yet`,
  )
}

/**
 * How long a call waits for the owner's port: a process serves before the supervisor has sent it every other process's port, and a
 * process started again has none until it's up (a call in that window failed at once, "whose port isn't known yet", at 4 processes).
 */
const PORT_WAIT_MS = 10_000

/** The port of the process holding the object, once the supervisor has said it (PORT_WAIT_MS at most). */
export const portFor = async (cls: string, name: string) => {
  const deadline = wallNow() + PORT_WAIT_MS

  for (;;) {
    const port = ownerPort(cls, name)

    if (port !== undefined) return port

    const left = deadline - wallNow()

    if (left <= 0) return notHere(cls, name)

    // oxlint-disable-next-line no-await-in-loop -- each message from the supervisor may or may not hold this port
    await new Promise<void>((done) => {
      const told = () => {
        clearTimeout(timer)
        peersTold.delete(told)
        done()
      }

      const timer = setTimeout(told, left)

      peersTold.add(told)
    })
  }
}

/** The internal server's WebSocket URL for a page's socket whose object another process of this machine holds. */
export const peerSocketUrl = (cls: string, name: string, sid: string): string | undefined => {
  if (isMine(cls, name)) return undefined

  const port = ownerPort(cls, name)

  return port === undefined
    ? undefined
    : `ws://127.0.0.1:${port}/ws?cls=${encodeURIComponent(cls)}&name=${encodeURIComponent(name)}&sid=${encodeURIComponent(sid)}`
}

/** What each other process of this platform answers at `path` on its internal server (nothing from one that doesn't answer). */
export const fromPeers = async <A>(path: string, read: (response: Response) => Promise<A>) =>
  (
    await Promise.all(
      [...peers]
        .flatMap(([index, port]) => (index === SELF ? [] : [port]))
        .map(async (port) => {
          const answered = await unyieldedFetch(`http://127.0.0.1:${port}${path}`, {
            headers: internalHeaders,
            signal: AbortSignal.timeout(5000),
          }).catch(() => undefined)

          return answered?.ok === true ? [await read(answered)] : []
        }),
    )
  ).flat()

/** Ask every peer process for the actor ids it currently holds awake. */
export const awakeInPeers = async (): Promise<ReadonlyArray<string>> =>
  (
    await Promise.all(
      [...peers.values()].map(async (port) => {
        const answered = await unyieldedFetch(`http://127.0.0.1:${port}/awake`, {
          headers: internalHeaders,
        }).catch(() => undefined)

        // SAFETY: the internal server's /awake answers a list of ids.
        return answered?.ok === true ? ((await answered.json()) as ReadonlyArray<string>) : []
      }),
    )
  ).flat()

/** Ask peers one by one to put the actor with `id` to sleep, stopping as soon as one holds it. */
export const sleepInPeers = async (id: string): Promise<boolean> => {
  for (const port of peers.values()) {
    // oxlint-disable-next-line no-await-in-loop -- one process after another, until one holds it
    const answered = await unyieldedFetch(
      `http://127.0.0.1:${port}/sleep?id=${encodeURIComponent(id)}`,
      {
        method: "POST",
        headers: internalHeaders,
      },
    ).catch(() => undefined)

    if (answered?.ok === true) return true
  }

  return false
}

export type PeerServerHandlers = {
  readonly callOwned: (
    cls: string,
    name: string,
    method: string,
    args: string,
    parent: string | undefined,
  ) => Promise<unknown>
  readonly fetchOwned: (cls: string, name: string, request: Request) => Promise<Response>
  readonly sleepHere: (id: string) => Promise<boolean>
  readonly shiftClockHere: (offsetMs: number) => void
  readonly tickClockHere: () => Promise<{
    readonly wakesFired: number
    readonly actorsSlept: number
    readonly nextWakeAt: number | null
  }>
  readonly attachHere: (
    cls: string,
    name: string,
    sid: string,
    page: PageEnd,
  ) => LocalPeer | undefined
  readonly inflightLimit: number
}

/** Start the loopback internal server that serves peer RPCs, WebSocket bridges, and admin queries from sibling processes. */
export const startPeerServer = (handlers: PeerServerHandlers) => {
  type Pipe = {
    readonly cls: string
    readonly name: string
    readonly sid: string
    peer?: LocalPeer | undefined
  }

  const server = Bun.serve<Pipe>({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 120,
    fetch: async (request, bun) => {
      // Only the platform's own processes: anything else on the machine reaches loopback too.
      if (!fromPlatform(request)) return new Response("forbidden\n", { status: 403 })

      const url = new URL(request.url)
      const cls = url.searchParams.get("cls") ?? ""
      const name = url.searchParams.get("name") ?? ""

      try {
        if (url.pathname === "/call") {
          // SAFETY: forwardCall's body.
          const sent = (await request.json()) as {
            method: string
            args: string
            parent: string | null
          }

          return Response.json(
            await handlers.callOwned(cls, name, sent.method, sent.args, sent.parent ?? undefined),
          )
        }

        if (url.pathname === "/fetch") {
          // SAFETY: forwardFetch's body.
          const original = requestOf((await request.json()) as SerializedRequest)

          return Response.json(
            await serializeResponse(await handlers.fetchOwned(cls, name, original)),
          )
        }

        if (url.pathname === "/awake")
          return Response.json([...localObjects.values()].map((o) => o.ctx.actorId))

        // What this process kept for the operator's views (gateway /_ops/logs, trace, metrics): each process keeps its own.
        if (url.pathname === "/admin/logs")
          // SAFETY: machineLogs's query, as JSON.
          return Response.json(logsOf(JSON.parse(url.searchParams.get("q") ?? "{}") as LogQuery))

        if (url.pathname === "/admin/resolve")
          return new Response(resolveTrace(url.searchParams.get("id") ?? "") ?? "")

        if (url.pathname === "/admin/trace")
          return Response.json(
            traceView(url.searchParams.get("id") ?? "", url.searchParams.get("span") ?? undefined),
          )

        if (url.pathname === "/admin/metrics")
          return new Response(await Effect.runPromise(prometheusText))

        if (url.pathname === "/admin/turns") return Response.json(turnsNow())

        if (url.pathname === "/admin/journal/flush") {
          await windowSink()?.drain()

          return Response.json(true)
        }

        if (url.pathname === "/admin/journal/trace")
          return Response.json(actorsOfTrace(url.searchParams.get("id") ?? ""))

        if (url.pathname === "/admin/inflight")
          return Response.json(inflight(handlers.inflightLimit))

        if (url.pathname === "/admin/turns/release") {
          const was = releaseTurn(url.searchParams.get("id") ?? "")

          return was === undefined
            ? new Response("not here\n", { status: 404 })
            : Response.json(was)
        }

        if (url.pathname === "/admin/clock") {
          if (!virtualClockEnabled()) return new Response("disabled\n", { status: 404 })

          return Response.json({
            now: logicalNow(),
            offsetMs: clockOffset(),
            nextWakeAt: nextWakeAt(),
          })
        }

        if (url.pathname === "/admin/clock/shift") {
          if (!virtualClockEnabled()) return new Response("disabled\n", { status: 404 })

          const offset = Number(url.searchParams.get("offset") ?? "0")

          if (Number.isFinite(offset) && offset > 0) handlers.shiftClockHere(offset)

          return Response.json({ offsetMs: clockOffset() })
        }

        if (url.pathname === "/admin/clock/tick") {
          if (!virtualClockEnabled()) return new Response("disabled\n", { status: 404 })

          return Response.json(await handlers.tickClockHere())
        }

        if (url.pathname === "/sleep") {
          const slept = await handlers.sleepHere(url.searchParams.get("id") ?? "")

          return new Response(slept ? "asleep\n" : "not here\n", { status: slept ? 200 : 404 })
        }

        if (url.pathname === "/ws") {
          const sid = url.searchParams.get("sid") ?? ""

          if (bun.upgrade(request, { data: { cls, name, sid } })) return undefined

          return new Response("couldn't upgrade\n", { status: 500 })
        }

        return new Response("not found\n", { status: 404 })
      } catch (error) {
        return new Response(String(error).slice(0, 500), { status: 502 })
      }
    },
    websocket: {
      open: (ws) => {
        ws.data.peer = handlers.attachHere(ws.data.cls, ws.data.name, ws.data.sid, {
          native: { server, peer: ws },
          send: (data) => ws.send(typeof data === "string" ? data : new Uint8Array(data)),
          close: (code, reason) => ws.close(code, reason),
          bufferedAmount: () => ws.getBufferedAmount(),
        })

        if (ws.data.peer === undefined) ws.close(1011, "the socket's object isn't here")
      },
      message: (ws, message) => {
        ws.data.peer?.message(
          typeof message === "string" ? message : new Uint8Array(message).slice().buffer,
        )
      },
      close: (ws, code, reason) => ws.data.peer?.close(code, reason),
      drain: (ws) => ws.data.peer?.drain?.(),
    },
  })

  process.send?.({ t: "peer", port: server.port ?? 0 } satisfies PeerMessage)
}
