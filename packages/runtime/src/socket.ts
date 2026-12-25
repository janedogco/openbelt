// A page's WebSocket as a Durable Object holds it: the server end of a pair, with an attachment (what the object knows about this
// socket: who opened it, what it watches). The other end is the browser's, which the gateway bridges to it (serve.ts).
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Schema from "effect/Schema"
import { DurableObjectState } from "./state.ts"

/** An attachment could not be encoded, decoded, or isn't there. */
class SocketAttachmentError extends Data.TaggedError("SocketAttachmentError")<{
  readonly reason: "encode" | "decode" | "missing"
  readonly message: string
  readonly cause?: unknown
}> {}

/** What the actor's raw socket does for a Socket: send to the page, close it. */
export type Wire = {
  readonly native?: {
    readonly server: Pick<Bun.Server<unknown>, "publish">
    readonly peer: Pick<Bun.ServerWebSocket<unknown>, "subscribe" | "unsubscribe">
  }
  readonly send: (data: string | ArrayBuffer) => number | void
  readonly close: (code: number, reason: string) => void
  readonly bufferedAmount?: () => number
}

export type Socket = {
  readonly id: string
  /** The page went away, or this end closed. */
  readonly closed: () => boolean
  /** The page's end is connected: what was sent before it was goes out now. */
  readonly connect: (wire: Wire) => void
  /** The page's end went away. */
  readonly disconnected: () => void
  readonly send: (data: string | ArrayBuffer) => Effect.Effect<void>
  /**
   * Durable latest-value send: respects the output gate, and when the socket is backpressured past
   * the high-water mark, coalesces superseded frames by `key` (preserving latest insertion order)
   * until the socket drains.
   */
  readonly sendLatest: (key: string, data: string) => Effect.Effect<void>
  /** Notify the socket that the underlying wire's send buffer drained. */
  readonly drain: () => void
  /**
   * Synchronous best-effort send for ephemeral frames (bypasses Effect allocation).
   * Returns false if the socket is closed or backpressured past `maxBufferedBytes`.
   */
  readonly trySend: (data: string, maxBufferedBytes?: number) => boolean
  readonly close: (code: number, reason: string) => Effect.Effect<void>
  readonly setAttachment: <S extends Schema.Constraint>(
    schema: S,
    value: NoInfer<S["Type"]>,
  ) => Effect.Effect<void, SocketAttachmentError, S["EncodingServices"]>
  readonly getAttachment: <S extends Schema.Constraint>(
    schema: S,
  ) => Effect.Effect<S["Type"], SocketAttachmentError, S["DecodingServices"]>
}

/** Sockets by id until the page's end connects: `upgrade()` makes one, the gateway's bridge finds it by the id the response carries. */
const waiting = new Map<string, Socket>()

/** The socket a response named, taken: it is handed to the bridge once. */
export const claimSocket = (id: string): Socket | undefined => {
  const found = waiting.get(id)

  waiting.delete(id)

  return found
}

/** The most text one batch frame carries; a replay of more goes out as several. */
const BATCH_BYTES = 256 * 1024

/** Keep ordered sends below Bun's drop threshold. A stalled reader must see a disconnect. */
export const ORDERED_BUFFER_LIMIT = 8 * 1024 * 1024

/** Per-socket send buffer threshold above which `sendLatest` starts coalescing instead of growing wire buffers. */
const COALESCE_HIGH_WATER = 64 * 1024

/** Hard cap on distinct coalesced keys held for one stalled socket before disconnecting with 1013. */
const COALESCE_MAX_BYTES = 512 * 1024

/** Fallback poll while coalesced frames wait for the wire's drain callback. */
const COALESCE_DRAIN_MS = 100

const wireBackpressured = (wire: Wire) => (wire.bufferedAmount?.() ?? 0) > COALESCE_HIGH_WATER

const sendFrame = (wire: Wire, frame: string): "ok" | "backpressure" | "dropped" => {
  if ((wire.bufferedAmount?.() ?? 0) > ORDERED_BUFFER_LIMIT) return "dropped"

  const sent = wire.send(frame)

  if (sent === 0 && frame.length > 0) return "dropped"

  if (sent === -1 || wireBackpressured(wire)) return "backpressure"

  return "ok"
}

/**
 * Messages as frames. A reconnect that replays 1,200 missed changes sent 1,200 frames, and a socket between that dropped frames once
 * it was full (as Rivet's did) lost most of them and the hello after. A page that says it reads batches (`?batch=1`) gets the
 * messages sent in one go as one frame, `{"type":"batch","messages":[...]}`, 256 KB at most; one that doesn't (an SDK from before)
 * gets a frame each.
 */
const framesOf = (texts: ReadonlyArray<string>): Array<string> => {
  if (texts.length === 1) return [...texts]

  const frames: Array<string> = []
  let part: Array<string> = []
  let size = 0

  for (const text of texts) {
    if (part.length > 0 && size + text.length > BATCH_BYTES) {
      frames.push(`{"type":"batch","messages":[${part.join(",")}]}`)
      part = []
      size = 0
    }

    part.push(text)
    size += text.length + 1
  }

  if (part.length > 0)
    frames.push(
      part.length === 1 ? (part[0] ?? "") : `{"type":"batch","messages":[${part.join(",")}]}`,
    )

  return frames
}

/** Output gate attached to a socket by its owning Durable Object: undefined when clear, else resolves true on commit / false on rollback. */
export type OutputGate = () => Promise<boolean> | undefined

const gates = new WeakMap<Socket, OutputGate>()

/** Attach an object's durability output gate so durable `send()` frames never leave before their SQLite transaction commits. */
export const gateSocket = (socket: Socket, gate: OutputGate) => {
  gates.set(socket, gate)
}

type QueuedFrame = {
  readonly data: string | ArrayBuffer
  readonly coalesceKey?: string
  settled: boolean
  ok: boolean
}

type SocketState =
  | { readonly t: "pending"; readonly queued: Array<QueuedFrame> }
  | {
      readonly t: "connected"
      readonly wire: Wire
      readonly queued: Array<QueuedFrame>
      flushing: boolean
      pendingClose?: { readonly code: number; readonly reason: string }
    }
  | {
      readonly t: "closed"
      readonly pendingClose?: { readonly code: number; readonly reason: string }
    }

const connected = new WeakMap<Socket, Wire>()

const readyWire = (socket: Socket) => {
  const wire = connected.get(socket)

  if (!wire || socket.closed()) return undefined

  // Disconnect a stalled peer before another batch. Rejoining recovers a full snapshot.
  if ((wire.bufferedAmount?.() ?? 0) > 256 * 1024) {
    wire.close(1013, "realtime client fell behind")

    return undefined
  }

  return wire
}

/** Match native publish ordering. A join and its snapshot must reach the wire
 * before the next topic update, even when a database change awaits commit. */
export const sendEphemeral = (socket: Socket, ...frames: Array<string | ArrayBuffer>) => {
  const wire = readyWire(socket)

  if (!wire) return false

  for (const frame of frames) wire.send(frame)

  return true
}

/** One opaque subscription per room. The public listener and the loopback bridge
 * each own a Bun server, so publish once per participating server. */
export const openTopic = () => {
  const key = crypto.randomUUID()
  const members = new Set<Socket>()

  const leave = (socket: Socket) => {
    if (members.delete(socket)) connected.get(socket)?.native?.peer.unsubscribe(key)
  }

  return {
    join(socket: Socket) {
      connected.get(socket)?.native?.peer.subscribe(key)
      members.add(socket)
    },
    leave,
    publish(data: string | ArrayBuffer) {
      const servers = new Set<Pick<Bun.Server<unknown>, "publish">>()

      for (const socket of members) {
        const wire = readyWire(socket)

        if (!wire) leave(socket)
        else if (wire.native !== undefined) servers.add(wire.native.server)
        else wire.send(data)
      }

      for (const server of servers)
        server.publish(key, typeof data === "string" ? data : new Uint8Array(data))
    },
  }
}

const makeSocket = (batching: boolean): Socket => {
  const id = crypto.randomUUID()
  /** The attachment, as encoded by its schema. */
  let attachment: unknown = undefined
  let state: SocketState = { t: "pending", queued: [] }
  const coalesced = new Map<string, { readonly data: string; readonly bytes: number }>()
  let coalescedBytes = 0
  let drainTimer: ReturnType<typeof setTimeout> | undefined

  const clearCoalesced = () => {
    coalesced.clear()
    coalescedBytes = 0

    if (drainTimer !== undefined) {
      clearTimeout(drainTimer)
      drainTimer = undefined
    }
  }

  const closeStalled = (wire: Wire) => {
    clearCoalesced()
    connected.delete(socket)
    state = { t: "closed" }
    wire.close(1013, "realtime client fell behind")
  }

  const armDrainFallback = () => {
    if (drainTimer !== undefined || state.t !== "connected" || coalesced.size === 0) return

    drainTimer = setTimeout(() => {
      drainTimer = undefined
      drainCoalesced()
    }, COALESCE_DRAIN_MS)
    drainTimer.unref()
  }

  const enqueueCoalesced = (wire: Wire, key: string, data: string): boolean => {
    const prev = coalesced.get(key)

    if (prev !== undefined) {
      coalescedBytes -= prev.bytes
      coalesced.delete(key)
    }

    const bytes = Buffer.byteLength(data)

    coalesced.set(key, { data, bytes })
    coalescedBytes += bytes

    if (coalescedBytes > COALESCE_MAX_BYTES) {
      closeStalled(wire)

      return false
    }

    armDrainFallback()

    return true
  }

  const drainCoalesced = () => {
    if (state.t !== "connected" || coalesced.size === 0) return

    const wire = state.wire

    if (wireBackpressured(wire)) {
      armDrainFallback()

      return
    }

    const texts: Array<string> = []
    let batchBytes = 0
    let stop: "backpressure" | "dropped" | undefined

    const flushBatch = () => {
      if (texts.length === 0) return

      const frames = batching ? framesOf(texts) : texts

      texts.length = 0
      batchBytes = 0

      for (const frame of frames) {
        const status = sendFrame(wire, frame)

        if (status === "dropped") {
          stop = "dropped"

          return
        }

        if (status === "backpressure") stop = "backpressure"
      }
    }

    for (const [key, item] of coalesced) {
      if (!batching) {
        coalesced.delete(key)
        coalescedBytes -= item.bytes

        const status = sendFrame(wire, item.data)

        if (status !== "ok") {
          stop = status
          break
        }

        continue
      }

      if (texts.length > 0 && batchBytes + item.bytes > BATCH_BYTES) {
        flushBatch()

        if (stop !== undefined) break
      }

      coalesced.delete(key)
      coalescedBytes -= item.bytes
      texts.push(item.data)
      batchBytes += item.bytes
    }

    if (stop !== "dropped") flushBatch()

    if (stop === "dropped") {
      closeStalled(wire)

      return
    }

    if (coalesced.size > 0) {
      armDrainFallback()
    } else if (drainTimer !== undefined) {
      clearTimeout(drainTimer)
      drainTimer = undefined
    }

    if (
      state.t === "connected" &&
      state.pendingClose !== undefined &&
      state.queued.length === 0 &&
      coalesced.size === 0
    ) {
      const { code, reason } = state.pendingClose

      connected.delete(socket)
      state = { t: "closed" }
      wire.close(code, reason)
    }
  }

  const scheduleFlush = () => {
    if (state.t !== "connected" || state.flushing) return

    state.flushing = true
    queueMicrotask(flush)
  }

  /** Everything ready at the head of the queue goes out in FIFO order; rolled-back frames are dropped. */
  const flush = () => {
    if (state.t !== "connected") return

    state.flushing = false

    const wire = state.wire
    let readyCount = 0

    while (readyCount < state.queued.length && state.queued[readyCount]?.settled === true)
      readyCount++

    let pressured = wireBackpressured(wire)
    let dropped = false

    if (readyCount > 0) {
      const out = state.queued.splice(0, readyCount)
      let texts: Array<string> = []
      let textsBytes = 0

      const sendTexts = () => {
        if (texts.length === 0) return

        const frames = batching ? framesOf(texts) : texts

        texts = []
        textsBytes = 0

        for (const frame of frames) {
          const status = sendFrame(wire, frame)

          if (status === "dropped") {
            dropped = true

            return
          }

          if (status === "backpressure") pressured = true
        }
      }

      for (const entry of out) {
        if (!entry.ok) continue

        if (dropped) break

        if (
          entry.coalesceKey !== undefined &&
          typeof entry.data === "string" &&
          (coalesced.size > 0 || pressured || wireBackpressured(wire))
        ) {
          sendTexts()

          if (dropped) break

          if (!enqueueCoalesced(wire, entry.coalesceKey, entry.data)) return

          continue
        }

        if (typeof entry.data === "string") {
          if (texts.length > 0 && textsBytes + entry.data.length > BATCH_BYTES) {
            sendTexts()

            if (dropped) break

            if (
              entry.coalesceKey !== undefined &&
              (coalesced.size > 0 || pressured || wireBackpressured(wire))
            ) {
              if (!enqueueCoalesced(wire, entry.coalesceKey, entry.data)) return

              continue
            }
          }

          texts.push(entry.data)
          textsBytes += entry.data.length
        } else {
          sendTexts()

          if (dropped) break

          wire.send(entry.data)
        }
      }

      if (!dropped) sendTexts()
    }

    if (dropped) {
      closeStalled(wire)

      return
    }

    if (state.t === "connected" && coalesced.size > 0 && !pressured && !wireBackpressured(wire))
      drainCoalesced()

    if (
      state.t === "connected" &&
      state.pendingClose !== undefined &&
      state.queued.length === 0 &&
      coalesced.size === 0
    ) {
      const { code, reason } = state.pendingClose

      connected.delete(socket)
      state = { t: "closed" }
      wire.close(code, reason)
    }
  }

  const enqueueFrame = (
    queued: Array<QueuedFrame>,
    data: string | ArrayBuffer,
    wait: Promise<boolean> | undefined,
    coalesceKey?: string,
  ) => {
    if (wait === undefined) {
      queued.push(
        coalesceKey === undefined
          ? { data, settled: true, ok: true }
          : { data, coalesceKey, settled: true, ok: true },
      )

      return false
    }

    const entry: QueuedFrame =
      coalesceKey === undefined
        ? { data, settled: false, ok: false }
        : { data, coalesceKey, settled: false, ok: false }

    queued.push(entry)
    void wait.then(
      (ok) => {
        entry.settled = true
        entry.ok = ok

        if (state.t === "connected") scheduleFlush()

        return undefined
      },
      () => {
        entry.settled = true
        entry.ok = false

        if (state.t === "connected") scheduleFlush()

        return undefined
      },
    )

    return true
  }

  const socket: Socket = {
    id,
    closed: () =>
      state.t === "closed" || (state.t === "connected" && state.pendingClose !== undefined),
    connect: (to) => {
      if (state.t !== "closed") connected.set(socket, to)

      switch (state.t) {
        case "closed":
          to.close(state.pendingClose?.code ?? 1000, state.pendingClose?.reason ?? "")
          break

        case "pending":
          state = { t: "connected", wire: to, queued: state.queued, flushing: false }
          flush()
          break

        case "connected":
          state = {
            t: "connected",
            wire: to,
            queued: state.queued,
            flushing: false,
            ...(state.pendingClose === undefined ? {} : { pendingClose: state.pendingClose }),
          }
          flush()
          break
      }
    },
    disconnected: () => {
      connected.delete(socket)
      clearCoalesced()
      state = { t: "closed" }
    },
    drain: () => {
      drainCoalesced()
    },
    sendLatest: (key, data) =>
      Effect.sync(() => {
        switch (state.t) {
          case "closed":
            return

          case "pending": {
            enqueueFrame(state.queued, data, gates.get(socket)?.(), key)

            return
          }

          case "connected": {
            if (state.pendingClose !== undefined) return

            const gated = enqueueFrame(state.queued, data, gates.get(socket)?.(), key)

            if (gated) return

            if (!batching && state.queued.length === 1 && coalesced.size === 0) {
              flush()

              return
            }

            scheduleFlush()
          }
        }
      }),
    send: (data) =>
      Effect.sync(() => {
        switch (state.t) {
          case "closed":
            return

          case "pending": {
            enqueueFrame(state.queued, data, gates.get(socket)?.())

            return
          }

          case "connected": {
            if (state.pendingClose !== undefined) return

            const gated = enqueueFrame(state.queued, data, gates.get(socket)?.())

            if (gated) return

            if (!batching && state.queued.length === 1) {
              flush()

              return
            }

            // What this turn sends goes out together, once it yields (or once earlier gated frames clear).
            scheduleFlush()
          }
        }
      }),
    trySend: (data, maxBufferedBytes) => {
      if (state.t === "closed") return false

      if (state.t === "pending") {
        if (state.queued.length >= 64) return false

        state.queued.push({ data, settled: true, ok: true })

        return true
      }

      if (state.pendingClose !== undefined) return false

      if (maxBufferedBytes !== undefined && (state.wire.bufferedAmount?.() ?? 0) > maxBufferedBytes)
        return false

      if (state.queued.length > 0) {
        state.queued.push({ data, settled: true, ok: true })
        scheduleFlush()

        return true
      }

      try {
        state.wire.send(data)

        return true
      } catch {
        return false
      }
    },
    close: (code, reason) =>
      Effect.sync(() => {
        switch (state.t) {
          case "closed":
            return

          case "pending":
            clearCoalesced()
            state = { t: "closed", pendingClose: { code, reason } }

            return

          case "connected": {
            flush()

            if (state.t === "connected" && state.queued.length > 0) {
              state.pendingClose = { code, reason }

              return
            }

            if (state.t !== "connected") return

            const wire = state.wire

            clearCoalesced()
            connected.delete(socket)
            state = { t: "closed" }
            wire.close(code, reason)
          }
        }
      }),
    setAttachment: (schema, value) =>
      Schema.encodeEffect(schema)(value).pipe(
        Effect.mapError(
          (cause) =>
            new SocketAttachmentError({
              reason: "encode",
              message: "Could not encode the socket's attachment",
              cause,
            }),
        ),
        Effect.flatMap((encoded) =>
          Effect.sync(() => {
            attachment = encoded
          }),
        ),
      ),
    getAttachment: (schema) =>
      attachment === undefined
        ? Effect.fail(
            new SocketAttachmentError({
              reason: "missing",
              message: "The socket has no attachment",
            }),
          )
        : Schema.decodeUnknownEffect(schema)(attachment).pipe(
            Effect.mapError(
              (cause) =>
                new SocketAttachmentError({
                  reason: "decode",
                  message: "Could not decode the socket's attachment",
                  cause,
                }),
            ),
          ),
  }

  waiting.set(id, socket)

  return socket
}

/** The headers a 101 response carries so the gateway can bridge the page to this socket (serve.ts). */
export const UPGRADE = {
  id: "x-openbelt-socket",
  cls: "x-openbelt-object-class",
  name: "x-openbelt-object-name",
}

/**
 * Accept a page's WebSocket: the response to return from `fetch` (a 101 naming the socket, which the gateway upgrades the page's
 * connection for), and the socket to send to.
 */
export const upgrade = Effect.fn("Runtime.upgrade")(function* (
  options: { readonly batching: boolean } = { batching: false },
) {
  const state = yield* DurableObjectState
  const socket = makeSocket(options.batching)

  yield* state.acceptWebSocket(socket)

  return [
    HttpServerResponse.empty({
      status: 101,
      headers: Headers.fromInput({
        [UPGRADE.id]: socket.id,
        [UPGRADE.cls]: state.cls,
        [UPGRADE.name]: encodeURIComponent(state.id.toString()),
      }),
    }),
    socket,
  ] as const
})
