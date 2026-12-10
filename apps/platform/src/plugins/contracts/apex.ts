import type * as Effect from "effect/Effect"
import type {
  DurableObjectStorage,
  HoldingTurn,
  ObjectMembers,
  ObjectServices,
} from "@openbelt/runtime"
import type { ApexQuota } from "./quota.ts"

export type ApexPorts = {
  readonly allowWithin: (
    table: string,
    who: string,
    limit: number,
  ) => Effect.Effect<
    { readonly ok: true } | { readonly ok: false; readonly retryAfter: number },
    never,
    HoldingTurn
  >
}

export type ApexObjectModule = {
  readonly id: string
  readonly memberNames: ReadonlyArray<string>
  /** Optional ApexQuota implementation exposed synchronously via platformPlugins.apexQuota(). */
  readonly quota?: ApexQuota | undefined
  /** Optional phase-1 quota provider initialized alongside ApexDO before directory checks run. */
  readonly initQuota?: (() => Effect.Effect<ApexQuota>) | undefined
  readonly init: (
    storage: DurableObjectStorage,
    ports: ApexPorts,
  ) => Effect.Effect<ObjectMembers, never, ObjectServices>
}
