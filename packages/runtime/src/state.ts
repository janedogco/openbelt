// What a Durable Object is given when it starts: who it is, its storage, and the pages connected to it.
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type { Socket } from "./socket.ts"
import type { DurableObjectStorage, HoldingTurn } from "./storage.ts"

export type EphemeralWebSocketHandler = {
  /** Return true if this frame was handled ephemerally (bypasses the turn queue, settle(), and journal). */
  readonly onMessage: (socket: Socket, data: string | ArrayBuffer) => boolean
  /** Runs synchronously on socket close without waiting for the turn queue (e.g. instant presence eviction). */
  readonly onClose?: (socket: Socket) => void
}

export type ObjectState = {
  /** The class this object is an instance of. */
  readonly cls: string
  /** The object's name, as `getByName` gave it. */
  readonly id: { readonly toString: () => string }
  readonly storage: DurableObjectStorage
  /** The pages connected now. */
  readonly getWebSockets: () => Effect.Effect<ReadonlyArray<Socket>>
  /** Take a page's socket as this object's: its messages and close come to `webSocketMessage` and `webSocketClose`. */
  readonly acceptWebSocket: (socket: Socket) => Effect.Effect<void>
  /** A page's `request` is answered `response` by the runtime, without waking the object's code. */
  readonly setWebSocketAutoResponse: (request: string, response: string) => Effect.Effect<void>
  /**
   * Handle ephemeral WebSocket frames directly without entering the object's serialized turn queue, settle(), or journal.
   * Must never touch storage or durable state.
   */
  readonly setWebSocketEphemeralHandler: (handler: EphemeralWebSocketHandler) => Effect.Effect<void>
  /**
   * Run `effect` as an event of this object of its own, `delayMs` from now: in line behind the events before it, in its own turn,
   * its writes durable at its end. Fire and forget: it doesn't run if the object is put to sleep first. For work an event starts
   * and doesn't wait for that touches the object (a live query's refresh): a fiber left running after its event ended holds no
   * turn, and its storage lands in whatever event runs then.
   */
  readonly ownEvent: (
    what: string,
    effect: Effect.Effect<void, never, HoldingTurn>,
    delayMs?: number,
  ) => Effect.Effect<void>
}

export class DurableObjectState extends Context.Service<DurableObjectState, ObjectState>()(
  "openbelt/DurableObjectState",
) {}
