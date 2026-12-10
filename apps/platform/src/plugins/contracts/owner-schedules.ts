import type {
  ManagementAnswer,
  OperationName,
  OperationParams,
  Person,
  PersonId,
  Refused,
  Viewer,
  Workspace,
} from "@openbelt/model"
import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"

export type OwnerScheduleGrantSummary = {
  readonly fn: string
  readonly ownerPersonId: string
  readonly codeDigest: string
  readonly epoch: number
  readonly tools: ReadonlyArray<string>
  readonly aiEnabled: boolean
  readonly aiFunctions: ReadonlyArray<string>
  readonly grantedAt: number
}

export type OwnerScheduleSpecFacts = {
  readonly codeDigest: string
  readonly epoch: number
  readonly tools: ReadonlyArray<string>
  readonly aiEnabled: boolean
  readonly aiFunctions: ReadonlyArray<string>
  readonly hasWritable: boolean
  readonly hasWebhooks: boolean
  readonly hasPublic: boolean
}

export type OwnerScheduleCheckGrantResult =
  | {
      readonly ok: true
      readonly ownerPersonId: PersonId
      readonly ownerEmail: string
      readonly tools: ReadonlyArray<string>
      readonly aiEnabled: boolean
      readonly aiFunctions: ReadonlyArray<string>
    }
  | { readonly ok: false; readonly reason: string }

export type OwnerScheduleVerifyCallResult =
  | {
      readonly ok: true
      readonly person: Person
      readonly tools: ReadonlyArray<string>
      readonly aiEnabled: boolean
      readonly aiFunctions: ReadonlyArray<string>
    }
  | { readonly ok: false; readonly reason: string }

export type OwnerScheduleBrowserGrantResult =
  | {
      readonly ok: true
      readonly appId: string
      readonly app: string
      readonly fn: string
      readonly codeDigest: string
      readonly epoch: number
    }
  | {
      readonly ok: false
      readonly code: "cookie_required" | "reauth" | "denied" | "missing" | "ineligible"
      readonly reason: string
    }

export type OwnerScheduleRevokeResult = {
  readonly revoked: boolean
  readonly app: string
  readonly fn: string
}

export type OwnerScheduleWorkspacePort = {
  readonly checkGrant: (args: {
    readonly appId: string
    readonly scheduleFn: string
    readonly facts: OwnerScheduleSpecFacts
  }) => Effect.Effect<OwnerScheduleCheckGrantResult, never, Runtime.HoldingTurn>
  readonly verifyForCall: (args: {
    readonly appId: string
    readonly scheduleFn: string
    readonly ownerPersonId: string
    readonly codeDigest: string
    readonly epoch: number
  }) => Effect.Effect<OwnerScheduleVerifyCallResult, never, Runtime.HoldingTurn>
  readonly consumeDailyAiBudget: (appId: string, scheduleFn: string) => string | undefined
  readonly listGrantsForApp: (
    appId: string,
  ) => Effect.Effect<ReadonlyArray<OwnerScheduleGrantSummary>, never, Runtime.HoldingTurn>
  readonly revokeGrant: (
    appName: string,
    scheduleFn: string,
    caller: { readonly id: string; readonly email: string; readonly role: string },
  ) => Effect.Effect<OwnerScheduleRevokeResult, Refused, Runtime.HoldingTurn>
  readonly grantFromBrowser: (args: {
    readonly appName: string
    readonly scheduleFn: string
    readonly sessionToken: string
    readonly facts: OwnerScheduleSpecFacts
    readonly maxSessionAgeMs?: number | undefined
  }) => Effect.Effect<OwnerScheduleBrowserGrantResult, never, Runtime.HoldingTurn>
}

export type OwnerSchedulesGatewayViewer = {
  readonly viewer: Viewer | null
  readonly checked: boolean
  readonly session: string | null
}

export type OwnerSchedulesGatewayDeps = {
  readonly viewerOf: (
    inPreview: boolean,
    onHost: string,
  ) => Effect.Effect<OwnerSchedulesGatewayViewer, never, HttpServerRequest>
  readonly formToken: (subject: string, host: string) => Effect.Effect<string>
  readonly runOperation: <K extends OperationName>(
    workspace: Workspace,
    viewer: Viewer,
    name: K,
    params: OperationParams<K>,
    trace: string,
    origin: string,
  ) => Effect.Effect<ManagementAnswer, Refused>
}

export type OwnerSchedulesGatewayHandle = {
  readonly route: (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, Refused, HttpServerRequest>
}

export type OwnerSchedulesFeature = {
  readonly enabled: boolean
  readonly openGateway: (
    deps: OwnerSchedulesGatewayDeps,
  ) => Effect.Effect<OwnerSchedulesGatewayHandle>
}

export const NOOP_OWNER_SCHEDULES_FEATURE: OwnerSchedulesFeature = {
  enabled: false,
  openGateway: () =>
    Effect.succeed({
      route: () => Effect.succeed(undefined),
    }),
}
