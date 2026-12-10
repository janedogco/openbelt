import type {
  AppConfig,
  Conflict,
  Denied,
  Json,
  Missing,
  Refused,
  RunAuthority,
  WorkspaceId,
} from "@openbelt/model"
import type * as Runtime from "@openbelt/runtime"
import type * as Effect from "effect/Effect"
import type { AiNestedFunctionCaller } from "./ai.ts"

export type InternalAppCapabilityOp = {
  readonly op: string
  readonly [key: string]: Json | undefined
}

export type InternalAppCapabilityCaller = {
  readonly email: string
  readonly name: string
  readonly groups: ReadonlyArray<string>
  readonly testFor?: string | undefined
  readonly agent?: string | undefined
}

/**
 * Context passed to Tier 1 internal AppDO capabilities. Passes the run's `effects` array directly
 * so each built-in capability keeps its exact side-effect recording semantics verbatim.
 */
export type InternalAppCapabilityContext = {
  readonly workspaceId: WorkspaceId | undefined
  readonly origin: string
  readonly appId: string
  readonly appName: string
  readonly env: string | undefined
  readonly version: string
  readonly fn: string
  readonly trace: string
  readonly via: string
  readonly kind: "function" | "query"
  readonly authority: RunAuthority
  readonly caller: InternalAppCapabilityCaller | null
  readonly sendsForReal: boolean
  readonly readonly: boolean
  readonly aiDbOnly: boolean
  readonly values: ReadonlyMap<string, string>
  readonly uses: Readonly<Record<string, string>> | undefined
  readonly appConfig: AppConfig
  readonly sql: Runtime.DurableObjectStorage["sql"]
  readonly callNestedFunction: AiNestedFunctionCaller
  readonly effects: Array<string>
  readonly markBlocked: () => void
  readonly log: (
    level: "info" | "warn" | "error",
    trace: string,
    text: string,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly runs: {
    readonly keyed: (
      scope: string,
      key: string,
    ) => Effect.Effect<
      { readonly input_hash: string; readonly result: string } | undefined,
      never,
      Runtime.HoldingTurn
    >
    readonly remember: (
      scope: string,
      key: string,
      run: string,
      inputHash: string,
      result: string,
    ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  }
}

export type InternalAppCapability = {
  readonly id: string
  readonly name: string
  readonly opNames: ReadonlyArray<string>
  /** Optional JS expression bound as `ctx.<name>` inside the sandbox harness `#makeCtx`. */
  readonly harnessExpr?: string | undefined
  readonly budget: "requests" | "calls" | "none"
  readonly allowInQuery?: boolean | undefined
  readonly allowInAiDbOnly?: boolean | undefined
  readonly queryRefusal?: string | undefined
  readonly aiDbOnlyRefusal?: string | undefined
  readonly isReadonly?:
    | ((
        op: InternalAppCapabilityOp,
        ctx: InternalAppCapabilityContext,
      ) => Effect.Effect<boolean, never, Runtime.HoldingTurn>)
    | undefined
  readonly readonlyRefusal?: ((op: InternalAppCapabilityOp) => string) | undefined
  readonly handle: (
    op: InternalAppCapabilityOp,
    ctx: InternalAppCapabilityContext,
  ) => Effect.Effect<Json, Refused | Denied | Missing | Conflict, Runtime.HoldingTurn>
}
