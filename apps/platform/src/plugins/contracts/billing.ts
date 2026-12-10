import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import type { Refused, Viewer, Workspace, WorkspaceId, WorkspaceName } from "@openbelt/model"

type PreBaseHostDeps = {
  readonly claimPaid: (
    name: WorkspaceName,
    founder: { readonly email: string; readonly name: string },
  ) => Effect.Effect<{ readonly kind: "claimed" } | { readonly kind: "taken" }>
  readonly foundWorkspace: (
    id: WorkspaceId,
    founder: { readonly email: string; readonly name: string },
  ) => Effect.Effect<boolean>
  readonly listed: (id: WorkspaceId, emails: ReadonlyArray<string>) => Effect.Effect<void>
}

type BaseStartCheckoutDeps = {
  readonly viewerOf: () => Effect.Effect<
    { readonly viewer: Viewer | null; readonly session: string | null },
    never,
    HttpServerRequest
  >
  readonly workspaceNamed: (name: WorkspaceName) => Effect.Effect<Workspace>
  readonly workspaceExists: (workspace: Workspace) => Effect.Effect<boolean>
  readonly standing: (id: WorkspaceId, email: string) => Effect.Effect<{ readonly status: string }>
  readonly browserVisit: (session: string, workspaceId: WorkspaceId) => Effect.Effect<string | null>
  readonly workspaceOrigin: (url: URL, workspace: Workspace) => string
}

type NewWorkspaceCheckoutInput = {
  readonly workspaceId: WorkspaceId
  readonly workspaceName: WorkspaceName
  readonly founder: { readonly email: string; readonly name: string }
  readonly baseOrigin: string
}

export type BillingGatewayHandle = {
  readonly enabled: boolean
  readonly proCheckoutReady: boolean
  readonly preBaseHost: (
    url: URL,
    trace: string,
    deps: PreBaseHostDeps,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
  readonly workspaceOps: (
    workspace: Workspace,
    url: URL,
    trace: string,
    isAuthorized: (authHeader: string | undefined) => boolean,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
  readonly baseStartCheckout: (
    url: URL,
    trace: string,
    deps: BaseStartCheckoutDeps,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
  readonly startNewWorkspaceCheckout?: (
    input: NewWorkspaceCheckoutInput,
  ) => Effect.Effect<{ readonly id: string; readonly url: string }, Refused>
}

export type BillingFeature = {
  readonly open: () => Effect.Effect<BillingGatewayHandle>
}

export const NOOP_BILLING_FEATURE: BillingFeature = {
  open: () =>
    Effect.succeed({
      enabled: false,
      proCheckoutReady: false,
      preBaseHost: () => Effect.succeed(undefined),
      workspaceOps: () => Effect.succeed(undefined),
      baseStartCheckout: () => Effect.succeed(undefined),
    }),
}
