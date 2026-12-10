import type { DurableObjectStorage } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import type { Viewer, Workspace, WorkspaceId, WorkspaceName } from "@openbelt/model"

export const REMIX_MCP_TOOL_NAMES = ["remix_app"] as const

export type RemixMcpToolName = (typeof REMIX_MCP_TOOL_NAMES)[number]

export type RemixedFromRecord = {
  readonly workspace: WorkspaceId
  readonly id: string
  readonly app: string
  readonly by: string | null
  readonly url: string
  readonly at: string
}

export type RemixGatewayViewer = {
  readonly viewer: Viewer | null
  readonly checked: boolean
}

export type RemixGatewayDeps = {
  readonly publicHost: string
  readonly workspaceNamed: (name: WorkspaceName) => Effect.Effect<Workspace>
  readonly workspaceExists: (workspace: Workspace) => Effect.Effect<boolean>
  readonly viewerOf: (
    inPreview: boolean,
    onHost: string,
  ) => Effect.Effect<RemixGatewayViewer, never, HttpServerRequest>
  readonly admit: (
    workspace: Workspace,
    who: RemixGatewayViewer,
    asJson: boolean,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined>
  readonly formToken: (email: string, host: string) => Effect.Effect<string>
}

export type RemixGatewayHandle = {
  readonly routeRemix: (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
}

export type RemixFeature = {
  readonly enabled: boolean
  readonly remixedFrom: (
    workspaceId: WorkspaceId,
    appId: string,
  ) => Effect.Effect<RemixedFromRecord | null>
  readonly remixedOf: (storage: DurableObjectStorage) => Readonly<Record<string, RemixedFromRecord>>
  readonly openGateway: (deps: RemixGatewayDeps) => RemixGatewayHandle
}

export const NOOP_REMIX_FEATURE: RemixFeature = {
  enabled: false,
  remixedFrom: () => Effect.succeed(null),
  remixedOf: () => ({}),
  openGateway: () => ({
    routeRemix: () => Effect.succeed(undefined),
  }),
}
