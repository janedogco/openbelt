// The HTTP front: a Bun server that answers each request with the worker's `fetch`, and bridges a page's WebSocket (a 101 from an
// object, naming its socket) to the actor that holds it.
import * as Cause from "effect/Cause"
import { damagedIn } from "./damaged.ts"
import { admit } from "./admission.ts"
import * as Effect from "effect/Effect"
import * as HttpBody from "effect/http/HttpBody"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as Tracer from "effect/Tracer"
import type { Host, LocalPeer } from "./actor.ts"
import { internalHeaders } from "./internal-key.ts"
import { answerIncident } from "./journal-window.ts"
import { recordOpen, recordRequest } from "./metrics.ts"
import { linkTrace, observed, RequestSpan, say, serverTiming } from "./observe.ts"
import { ORDERED_BUFFER_LIMIT, UPGRADE } from "./socket.ts"
import type { WorkerEntry } from "./worker.ts"

type Bridge = {
  readonly cls: string
  readonly name: string
  readonly id: string
}

/** The actor's end of a page's socket, as the bridge uses it. */
type Upstream = {
  readonly readyState: number
  readonly send: (data: string | ArrayBuffer) => void
  readonly close: (code: number, reason: string) => void
}

type BridgeState =
  | {
      readonly t: "connecting"
      /** What the page sent before its actor end was open. */
      readonly queued: Array<string | Buffer>
    }
  | {
      readonly t: "local"
      /** The object's end in this process, when it is here (no engine between). */
      readonly peer: LocalPeer
    }
  | {
      readonly t: "remote"
      readonly upstream: Upstream
      readonly drain: () => void
      readonly clear: () => void
    }
  | {
      readonly t: "closed"
      readonly code: number
      readonly reason: string
    }

type Page = {
  readonly bridge: Bridge
  state: BridgeState
}

export type ServeOptions = {
  readonly port: number
  readonly hostname?: string
  readonly host: Host
  readonly worker: WorkerEntry
}

const REMOTE_COALESCE_HIGH_WATER = 64 * 1024

const REMOTE_COALESCE_MAX_BYTES = 512 * 1024

const REMOTE_COALESCE_DRAIN_MS = 100

const QUERY_SUB_PREFIX = /^\{"type":"query","sub":"([^"\\]+)"/

const CoalesceMessage = Schema.Struct({
  type: Schema.Literal("query"),
  sub: Schema.String,
})

const BatchFrame = Schema.Struct({
  type: Schema.Literal("batch"),
  messages: Schema.Array(Schema.Unknown),
})

const decodeCoalesceMessage = Schema.decodeUnknownOption(CoalesceMessage)

const decodeCoalesceJson = Schema.decodeUnknownOption(Schema.fromJsonString(CoalesceMessage))

const decodeBatchJson = Schema.decodeUnknownOption(Schema.fromJsonString(BatchFrame))

const coalesceKeyOfMessage = (msg: typeof CoalesceMessage.Type): string => `q:${msg.sub}`

const coalesceKeyOf = (raw: string): string | undefined => {
  if (raw.startsWith('{"type":"query"')) {
    const match = QUERY_SUB_PREFIX.exec(raw)

    if (match?.[1] !== undefined) return `q:${match[1]}`
  } else {
    return undefined
  }

  const decoded = decodeCoalesceJson(raw)

  return Option.isSome(decoded) ? coalesceKeyOfMessage(decoded.value) : undefined
}

const closeCode = (code: number | undefined) =>
  code !== undefined && code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000

/** A request slower than this is logged whatever its answer. */
const SLOW_REQUEST_MS = 1000

/** A request's path as logs and spans show it: a token webhook's token (/_hook/<function>/<token>) is left out. */
const shownPath = (path: string) => path.replace(/(\/_hook\/[^/]+)\/.+$/, "$1/<token>")

/**
 * Text a page or an agent reads, worth compressing, in a body held whole (MCP's answers are JSON, held whole too). Events
 * (text/event-stream) are left as they are: a client reads each as it comes.
 */
const COMPRESSIBLE = /^(text\/(?!event-stream)|application\/(json|javascript|xml)|image\/svg\+xml)/

/** Below this, gzip's header costs about what it saves. */
const COMPRESS_FROM_BYTES = 1024

/** The headers a 304 keeps: what says which version it is and how long it may be kept. */
const NOT_MODIFIED_KEEPS = [
  "etag",
  "cache-control",
  "vary",
  "x-openbelt-trace",
  "x-openbelt-version",
]

const sameTag = (a: string, b: string) =>
  a.trim().replace(/^W\//, "") === b.trim().replace(/^W\//, "")

/** Answers that say which version they are (a strong ETag: an app's files, /sdk.js) gzipped once, not on every request. */
const zipped = new Map<string, Uint8Array>()

/** gzip at level 4: about as small as the default 6 for pages this size, for less of the main thread (2% of it at 6). */
const zip = (etag: string | undefined, bytes: Uint8Array): Uint8Array => {
  const key = etag === undefined || etag.startsWith("W/") ? undefined : `${etag}:${bytes.length}`

  const known = key === undefined ? undefined : zipped.get(key)

  if (known !== undefined) return known

  const made = Bun.gzipSync(new Uint8Array(bytes), { level: 4 })

  if (key !== undefined) {
    if (zipped.size >= 1000) zipped.clear()

    zipped.set(key, made)
  }

  return made
}

/**
 * A GET answered 200 with an ETag the browser already has becomes a 304 with no body; otherwise a buffered text answer of 1 KB
 * or more, to any method, goes out gzipped to a client that accepts it (the home page 72 KB as 16, /sdk.js 23 as 7, MCP's
 * tools/list, a POST, 136 as 27). Its ETag turns weak (the bytes differ from the plain answer's), and `Vary: Accept-Encoding`
 * keeps caches from mixing the two. Only a 200: a part of a file (206) is the plain file's bytes, which its Content-Range counts.
 */
const negotiated = (request: Request, response: HttpServerResponse.HttpServerResponse) => {
  if (response.status !== 200) return response

  const etag = response.headers["etag"]
  const asked = request.headers.get("if-none-match")
  const reading = request.method === "GET" || request.method === "HEAD"

  if (
    reading &&
    etag !== undefined &&
    asked !== null &&
    asked.split(",").some((tag) => sameTag(tag, etag))
  ) {
    const kept = Object.fromEntries(
      NOT_MODIFIED_KEEPS.flatMap((name) => {
        const value = response.headers[name]

        return value === undefined ? [] : [[name, value]]
      }),
    )

    return HttpServerResponse.empty({ status: 304, headers: kept })
  }

  const body = response.body

  const compress =
    body instanceof HttpBody.Uint8Array &&
    body.body.length >= COMPRESS_FROM_BYTES &&
    COMPRESSIBLE.test(body.contentType) &&
    response.headers["content-encoding"] === undefined &&
    /\bgzip\b/.test(request.headers.get("accept-encoding") ?? "")

  if (!compress) return response

  const vary = response.headers["vary"]

  const gzipped = HttpServerResponse.setBody(
    response,
    HttpBody.uint8Array(zip(etag, body.body), body.contentType),
  ).pipe(
    HttpServerResponse.setHeaders({
      "content-encoding": "gzip",
      vary: vary === undefined ? "Accept-Encoding" : `${vary}, Accept-Encoding`,
    }),
  )

  return etag === undefined || etag.startsWith("W/")
    ? gzipped
    : HttpServerResponse.setHeader(gzipped, "etag", `W/${etag}`)
}

/**
 * One line for each request, with the trace id the answer carries (`bun run drive trace <id>`, or `app_logs` for the app's own
 * lines): at warn for a status of 400 or more (the platform's refusals included, which are most of what a person asks "why"
 * about) or a request slower than a second; at debug for the rest, which a busy instance writes a hundred a second of.
 */
const noteRequest = (request: Request, response: Response, ms: number) => {
  recordRequest(response.status, ms)

  const span = spanOf.get(response)
  const attrs = span?.attributes instanceof Map ? span.attributes : undefined

  const tag = (key: string) => {
    const value = attrs?.get(`openbelt.${key}`)

    return typeof value === "string" && value !== "" ? value : undefined
  }

  const workspace = tag("workspace")
  const app = tag("app")
  const person = tag("person")
  const probe = tag("probe") === "true"

  const url = new URL(request.url)
  const path = shownPath(url.pathname)
  const trace = response.headers.get("x-openbelt-trace") ?? undefined

  const warn =
    (response.status >= 400 && (!probe || response.status >= 500)) || ms >= SLOW_REQUEST_MS

  const fields: Record<string, string | number> = {
    method: request.method,
    host: url.host,
    path,
    status: response.status,
    ms: Math.round(ms),
  }

  if (trace !== undefined) fields["trace"] = trace

  if (workspace !== undefined) fields["workspace"] = workspace

  if (app !== undefined) fields["app"] = app

  if (person !== undefined) fields["person"] = person

  if (probe) fields["probe"] = "true"

  say(
    warn ? "warn" : "debug",
    `request: ${request.method} ${url.host}${path} answered ${response.status} in ${Math.round(ms)} ms`,
    fields,
    span,
  )
}

/** The span each answer was made in: its request line, written once the answer is out, belongs to its trace. */
const spanOf = new WeakMap<Response, Tracer.Span>()

/** Serve `worker` on a port; resolves with a way to stop. */
export const serve = (options: ServeOptions) => {
  const answered = Effect.fnUntraced(function* (request: Request, address: string | undefined) {
    const span = Option.getOrUndefined(yield* Effect.option(Effect.currentSpan))

    const web = yield* options.worker.fetch.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request).modify({
          remoteAddress: Option.fromUndefinedOr(address),
        }),
      ),
      Effect.flatMap((response) =>
        Effect.gen(function* () {
          const context = yield* Effect.context()

          // Which server trace each file a page fetched ran in, for the page's own timing report (timing.ts).
          const timed =
            span === undefined
              ? response
              : HttpServerResponse.setHeader(response, "server-timing", serverTiming(span))

          const sent = HttpServerResponse.toWeb(negotiated(request, timed), {
            withoutBody: request.method === "HEAD",
            context,
          })

          const openbelt = sent.headers.get("x-openbelt-trace")

          // The request's trace id (its answer's header, the request line's) finds its spans too.
          if (openbelt !== null && span !== undefined) linkTrace(openbelt, span.traceId)

          return sent
        }),
      ),
      Effect.catchCause((cause) => {
        if (damagedIn(Cause.squash(cause)) !== undefined)
          return Effect.logError("damaged data file", cause).pipe(
            Effect.as(
              new Response(
                "this data file is damaged and cannot be served; restore from backup\n",
                {
                  status: 503,
                  headers: { "content-type": "text/plain" },
                },
              ),
            ),
          )

        return Effect.logError("the worker failed", cause).pipe(
          Effect.as(new Response("internal error\n", { status: 500 })),
        )
      }),
      Effect.provideService(RequestSpan, span),
    )

    if (span !== undefined) {
      span.attribute("openbelt.status", String(web.status))
      spanOf.set(web, span)
    }

    answerIncident(web.status, web.headers.has("retry-after"), span?.traceId ?? "")

    return web
  })

  const answer = (request: Request, address: string | undefined) => {
    const url = new URL(request.url)

    // Load-balancer and uptime health checks run many times per second; skip span export so they do not flood traces or evict real requests.
    const skipTrace =
      (request.method === "GET" || request.method === "HEAD") && url.pathname === "/_health"

    const run = answered(request, address)

    return (
      skipTrace
        ? run
        : run.pipe(
            Effect.withSpan(`${request.method} ${url.host}${shownPath(url.pathname)}`, {
              kind: "server",
            }),
          )
    ).pipe(observed, Effect.runPromise)
  }

  const listening = Bun.serve<Page>({
    port: options.port,
    // Every address, IPv6 too (dual stack): a machine reached over IPv6 alone (boat's, many clouds' cheapest) couldn't reach
    // a platform on 0.0.0.0, the IPv4 addresses only.
    hostname: options.hostname ?? "::",
    // The supervisor's processes all serve this port (runtime/supervisor.ts): the kernel spreads connections over them (Linux).
    reusePort: Number(process.env["OPENBELT_PROCESSES"] ?? "1") > 1,
    // SPIKE: files stream in through the gateway; Bun's default refuses bodies over 128 MB.
    maxRequestBodySize: 4 * 1024 ** 3,
    idleTimeout: 120,
    fetch: async (request, server) => {
      const remote = server.requestIP(request)?.address

      const response = await admit(request, remote, async (whole) => {
        const began = performance.now()
        const out = await answer(whole, remote)

        noteRequest(whole, out, performance.now() - began)

        return out
      })

      if (response.status !== 101) return response

      const id = response.headers.get(UPGRADE.id)
      const cls = response.headers.get(UPGRADE.cls)
      const name = response.headers.get(UPGRADE.name)

      if (id === null || cls === null || name === null) {
        return new Response("a socket upgrade that names no socket\n", { status: 500 })
      }

      const bridge: Bridge = { cls, name: decodeURIComponent(name), id }

      return server.upgrade(request, { data: { bridge, state: { t: "connecting", queued: [] } } })
        ? // SAFETY: Bun answers an upgraded request itself; fetch returns nothing then.
          undefined
        : new Response("couldn't upgrade the connection\n", { status: 500 })
    },
    websocket: {
      open: async (page) => {
        const currentState = (): BridgeState => page.data.state

        if (currentState().t !== "connecting") return

        const { bridge } = page.data

        // Its object in this process: bridged here, with no engine between (actor.ts attachHere).
        const local = options.host.attach(bridge.cls, bridge.name, bridge.id, {
          native: { server: listening, peer: page },
          send: (data) => page.send(typeof data === "string" ? data : new Uint8Array(data)),
          close: (code, reason) => page.close(closeCode(code), reason),
          bufferedAmount: () => page.getBufferedAmount(),
        })

        if (local !== undefined) {
          const now = currentState()

          if (now.t !== "connecting") {
            if (now.t === "closed") local.close(now.code, now.reason)

            return
          }

          const queued = now.queued.splice(0)

          page.data.state = { t: "local", peer: local }

          for (const item of queued)
            local.message(typeof item === "string" ? item : new Uint8Array(item).slice().buffer)

          return
        }

        try {
          // Its object in another process of this machine: to that process's internal server.
          const peer = options.host.peerSocket(bridge.cls, bridge.name, bridge.id)

          if (peer === undefined) {
            page.data.state = { t: "closed", code: 1011, reason: "the socket's object isn't here" }
            page.close(1011, "the socket's object isn't here")

            return
          }

          // SAFETY: Bun's WebSocket takes headers as its second argument; the DOM type it is checked against has protocols only.
          const upstream = new WebSocket(peer, { headers: internalHeaders } as unknown as string[])

          upstream.binaryType = "arraybuffer"

          const remoteCoalesced = new Map<
            string,
            { readonly data: string; readonly bytes: number }
          >()

          let remoteCoalescedBytes = 0
          let remoteDrainTimer: ReturnType<typeof setTimeout> | undefined

          const clearRemoteCoalesced = () => {
            remoteCoalesced.clear()
            remoteCoalescedBytes = 0

            if (remoteDrainTimer !== undefined) {
              clearTimeout(remoteDrainTimer)
              remoteDrainTimer = undefined
            }
          }

          const closeRemoteStalled = () => {
            clearRemoteCoalesced()
            page.data.state = { t: "closed", code: 1013, reason: "realtime client fell behind" }
            page.close(1013, "realtime client fell behind")
            upstream.close()
          }

          const sendOrdered = (text: string) => {
            if (page.getBufferedAmount() > ORDERED_BUFFER_LIMIT || page.send(text) === 0) {
              closeRemoteStalled()

              return false
            }

            return true
          }

          const armRemoteDrain = () => {
            if (
              remoteDrainTimer !== undefined ||
              currentState().t === "closed" ||
              remoteCoalesced.size === 0
            )
              return

            remoteDrainTimer = setTimeout(() => {
              remoteDrainTimer = undefined
              drainRemote()
            }, REMOTE_COALESCE_DRAIN_MS)
            remoteDrainTimer.unref()
          }

          const drainRemote = () => {
            if (currentState().t === "closed" || remoteCoalesced.size === 0) return

            if (page.getBufferedAmount() > REMOTE_COALESCE_HIGH_WATER) {
              armRemoteDrain()

              return
            }

            for (const [key, item] of remoteCoalesced) {
              if (page.getBufferedAmount() > REMOTE_COALESCE_HIGH_WATER) break

              remoteCoalesced.delete(key)
              remoteCoalescedBytes -= item.bytes

              const sent = page.send(item.data)

              if (sent === 0 && item.data.length > 0) {
                closeRemoteStalled()

                return
              }

              if (sent === -1) break
            }

            if (remoteCoalesced.size > 0) {
              armRemoteDrain()
            } else if (remoteDrainTimer !== undefined) {
              clearTimeout(remoteDrainTimer)
              remoteDrainTimer = undefined
            }
          }

          const enqueueRemoteCoalesced = (key: string, text: string): boolean => {
            const prev = remoteCoalesced.get(key)

            if (prev !== undefined) {
              remoteCoalescedBytes -= prev.bytes
              remoteCoalesced.delete(key)
            }

            const bytes = Buffer.byteLength(text)

            remoteCoalesced.set(key, { data: text, bytes })
            remoteCoalescedBytes += bytes

            if (remoteCoalescedBytes > REMOTE_COALESCE_MAX_BYTES) {
              closeRemoteStalled()

              return false
            }

            armRemoteDrain()

            return true
          }

          // Listening before it opens: the object sends as soon as its end opens (a reconnect's replay, then its hello), and what
          // arrived before a listener was added after the open was lost (15 of a 1,200-change replay, with 4 processes).
          upstream.addEventListener("message", (message) => {
            if (currentState().t === "closed") return

            const data = message.data

            if (
              page.getBufferedAmount() > 256 * 1024 &&
              (data instanceof ArrayBuffer ||
                (typeof data === "string" && data.startsWith('{"type":"presence_')))
            ) {
              closeRemoteStalled()

              return
            }

            if (typeof data === "string") {
              if (
                remoteCoalesced.size > 0 ||
                page.getBufferedAmount() > REMOTE_COALESCE_HIGH_WATER
              ) {
                if (data.startsWith('{"type":"batch"')) {
                  const batch = decodeBatchJson(data)

                  if (Option.isSome(batch)) {
                    for (const item of batch.value.messages) {
                      const raw = JSON.stringify(item)
                      const decoded = decodeCoalesceMessage(item)

                      if (Option.isSome(decoded)) {
                        if (!enqueueRemoteCoalesced(coalesceKeyOfMessage(decoded.value), raw))
                          return
                      } else if (!sendOrdered(raw)) return
                    }

                    if (
                      remoteCoalesced.size > 0 &&
                      page.getBufferedAmount() <= REMOTE_COALESCE_HIGH_WATER
                    )
                      drainRemote()

                    return
                  }
                }

                const key = coalesceKeyOf(data)

                if (key !== undefined) {
                  if (
                    enqueueRemoteCoalesced(key, data) &&
                    page.getBufferedAmount() <= REMOTE_COALESCE_HIGH_WATER
                  )
                    drainRemote()

                  return
                }
              }

              sendOrdered(data)
            } else if (data instanceof ArrayBuffer) {
              page.send(new Uint8Array(data))
            }
          })

          // The actor's end may still be connecting: what the page sent meanwhile waits in `queued` until it is open.
          if (upstream.readyState === WebSocket.CONNECTING) {
            try {
              await new Promise<void>((resolve, reject) => {
                upstream.addEventListener("open", () => resolve())
                upstream.addEventListener("close", () => reject(new Error("closed while opening")))
              })
            } catch (error) {
              clearRemoteCoalesced()
              throw error
            }
          }

          const after = currentState()

          if (after.t !== "connecting") {
            clearRemoteCoalesced()
            upstream.close(
              after.t === "closed" ? closeCode(after.code) : 1000,
              after.t === "closed" ? after.reason : "",
            )

            return
          }

          const queued = after.queued.splice(0)

          page.data.state = {
            t: "remote",
            upstream,
            drain: drainRemote,
            clear: clearRemoteCoalesced,
          }

          upstream.addEventListener("close", (closed) => {
            clearRemoteCoalesced()

            if (currentState().t !== "closed") {
              page.data.state = {
                t: "closed",
                code: closeCode(closed.code),
                reason: closed.reason ?? "",
              }
              page.close(closeCode(closed.code), closed.reason ?? "")
            }
          })

          for (const item of queued) {
            if (upstream.readyState === WebSocket.OPEN)
              upstream.send(typeof item === "string" ? item : new Uint8Array(item).slice().buffer)
          }
        } catch {
          if (currentState().t !== "closed") {
            page.data.state = {
              t: "closed",
              code: 1011,
              reason: "the socket's object didn't answer",
            }
            page.close(1011, "the socket's object didn't answer")
          }
        }
      },
      message: (page, message) => {
        switch (page.data.state.t) {
          case "local":
            page.data.state.peer.message(
              typeof message === "string" ? message : new Uint8Array(message).slice().buffer,
            )
            break

          case "connecting":
            page.data.state.queued.push(message)
            break

          case "remote":
            if (page.data.state.upstream.readyState === WebSocket.OPEN)
              page.data.state.upstream.send(
                typeof message === "string" ? message : new Uint8Array(message).slice().buffer,
              )
            break

          case "closed":
            break
        }
      },
      close: (page, code, reason) => {
        const prev = page.data.state

        if (prev.t === "closed") return

        page.data.state = { t: "closed", code, reason }

        switch (prev.t) {
          case "local":
            prev.peer.close(code, reason)
            break

          case "remote":
            prev.clear()
            prev.upstream.close(closeCode(code), reason)
            break

          case "connecting":
            break
        }
      },
      drain: (page) => {
        if (page.data.state.t === "local") page.data.state.peer.drain?.()
        else if (page.data.state.t === "remote") page.data.state.drain()
      },
    },
  })

  // What it has under way, read from Bun's own counts: a climb that doesn't come back down is requests or streams left open.
  setInterval(
    () => recordOpen(listening.pendingRequests, listening.pendingWebSockets),
    5_000,
  ).unref()

  return listening
}
