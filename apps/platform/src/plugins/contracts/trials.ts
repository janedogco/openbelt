import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import type { Refused, Viewer, Workspace, WorkspaceId, WorkspaceName } from "@openbelt/model"

export type TrialsRouteDeps = {
  readonly viewerOf: () => Effect.Effect<
    { readonly viewer: Viewer | null; readonly session: string | null },
    never,
    HttpServerRequest
  >
  readonly workspaceNamed: (name: WorkspaceName) => Effect.Effect<Workspace>
  readonly workspaceExists: (workspace: Workspace) => Effect.Effect<boolean>
  readonly workspaceOrigin: (url: URL, workspace: Workspace) => string
  readonly billingEnabled: boolean
  readonly formToken: (email: string, host: string) => Effect.Effect<string>
  readonly verifyForm: (
    url: URL,
    viewer: Viewer,
  ) => Effect.Effect<Readonly<Record<string, string>> | undefined, never, HttpServerRequest>
  readonly freeWorkspaceOf: (
    email: string,
    exclude?: WorkspaceId,
  ) => Effect.Effect<{ readonly id: WorkspaceId; readonly name: WorkspaceName } | null>
  readonly claimTrial: (
    workspaceId: WorkspaceId,
    viewer: Viewer,
  ) => Effect.Effect<
    | { readonly kind: "allowed" }
    | {
        readonly kind: "limit"
        readonly workspace: { readonly id: WorkspaceId; readonly name: WorkspaceName }
      }
  >
  readonly listed: (workspaceId: WorkspaceId, emails: ReadonlyArray<string>) => Effect.Effect<void>
  readonly trialStart: (
    workspaceId: WorkspaceId,
    workspaceName: WorkspaceName,
  ) => Effect.Effect<
    { readonly token: string; readonly code: string; readonly expires: string },
    Refused
  >
  readonly trialClaim: (
    workspaceId: WorkspaceId,
    code: string,
    viewer: Viewer,
  ) => Effect.Effect<{ readonly kind: "claimed" | "taken" | "expired" | "wrong" }>
}

type TrialsGatewayHandle = {
  readonly enabled: boolean
  readonly route: (
    url: URL,
    path: string,
    trace: string,
    deps: TrialsRouteDeps,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, Refused, HttpServerRequest>
}

export type TrialsFeature = {
  readonly open: () => Effect.Effect<TrialsGatewayHandle>
}

export const NOOP_TRIALS_FEATURE: TrialsFeature = {
  open: () =>
    Effect.succeed({
      enabled: false,
      route: () => Effect.succeed(undefined),
    }),
}
