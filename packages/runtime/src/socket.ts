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
  readonly send: (data: string | ArrayBuffer) => void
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

const makeSocket = (batching: boolean): Socket => {
  const id = crypto.randomUUID()
  /** The attachment, as encoded by its schema. */
  let attachment: unknown = undefined
  let state: SocketState = { t: "pending", queued: [] }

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

    if (readyCount > 0) {
      const out = state.queued.splice(0, readyCount)
      let texts: Array<string> = []

      const sendTexts = () => {
        if (texts.length === 0) return

        for (const frame of batching ? framesOf(texts) : texts) wire.send(frame)
        texts = []
      }

      for (const entry of out) {
        if (!entry.ok) continue

        if (typeof entry.data === "string") texts.push(entry.data)
        else {
          sendTexts()
          wire.send(entry.data)
        }
      }

      sendTexts()
    }

    if (state.t === "connected" && state.pendingClose !== undefined && state.queued.length === 0) {
      const { code, reason } = state.pendingClose

      state = { t: "closed" }
      wire.close(code, reason)
    }
  }

  const enqueueFrame = (
    queued: Array<QueuedFrame>,
    data: string | ArrayBuffer,
    wait: Promise<boolean> | undefined,
  ) => {
    if (wait === undefined) {
      queued.push({ data, settled: true, ok: true })

      return false
    }

    const entry: QueuedFrame = { data, settled: false, ok: false }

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
    closed: () => state.t === "closed",
    connect: (to) => {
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
      state = { t: "closed" }
    },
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
            state = { t: "closed", pendingClose: { code, reason } }

            return

          case "connected": {
            flush()

            if (state.t === "connected" && state.queued.length > 0) {
              state.pendingClose = { code, reason }

              return
            }

            const wire = state.wire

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
