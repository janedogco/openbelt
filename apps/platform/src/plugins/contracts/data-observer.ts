import type * as Effect from "effect/Effect"

/** A built-in can book durable work from live writes. Only document coordinates enter the job. */
export type DataObserver = {
  readonly ready: Effect.Effect<void>
  readonly watches: (app: string, collection: string, document: string) => boolean
  readonly changed: (app: string, collection: string, document: string) => Effect.Effect<void>
}
