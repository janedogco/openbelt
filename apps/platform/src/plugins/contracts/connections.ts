import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import type {
  AgentConnections,
  AgentLevel,
  AppTools,
  ErrorCode,
  Json,
  Refused,
  Viewer,
  Workspace,
  WorkspaceId,
} from "@openbelt/model"

export const CONNECTIONS_MCP_TOOL_NAMES = ["connections", "connection_call"] as const

export type ConnectionsMcpToolName = (typeof CONNECTIONS_MCP_TOOL_NAMES)[number]

export type ExecuteConnectionCall = {
  readonly workspaceId: WorkspaceId
  readonly person: string
  readonly origin: string
  readonly user: string
  readonly level: AgentLevel
  readonly connections: AgentConnections
  readonly connection: string
  readonly tool: string
  readonly input: Json
  readonly trace: string
  readonly readonly: boolean
}

export type ExecuteConnectionFailure = {
  readonly ok: false
  readonly error: string
  readonly status: number
  readonly code: ErrorCode
}

export type ConnectionsGatewayViewer = {
  readonly viewer: Viewer | null
  readonly person: { readonly email: string } | null
  readonly checkedBy: string | null
  readonly readonly: boolean
  readonly env: string | undefined
}

export type ConnectionsGatewayDeps = {
  readonly viewerOf: (
    inPreview: boolean,
    onHost: string,
  ) => Effect.Effect<ConnectionsGatewayViewer, never, HttpServerRequest>
  readonly refererEnv: (referer: string | undefined, origin: string) => string | undefined
}

export type ConnectionsGatewayHandle = {
  readonly routeAppTools: (
    workspace: Workspace,
    name: string,
    path: string,
    origin: string,
    workspaceOrigin: string,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, Refused, HttpServerRequest>
}

export type ConnectionsFeature = {
  readonly enabled: boolean
  readonly callFromExecute: (
    call: ExecuteConnectionCall,
  ) => Effect.Effect<Json, ExecuteConnectionFailure>
  readonly toolOnlyReads: (workspaceId: WorkspaceId, qualified: string) => Effect.Effect<boolean>
  readonly toolWarnings: (
    workspaceId: WorkspaceId,
    tools: AppTools,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly openGateway: (deps: ConnectionsGatewayDeps) => ConnectionsGatewayHandle
}

export const NOOP_CONNECTIONS_FEATURE: ConnectionsFeature = {
  enabled: false,
  callFromExecute: () =>
    Effect.fail({
      ok: false,
      error: "Connections are disabled on this server",
      status: 403,
      code: "not_allowed",
    }),
  toolOnlyReads: () => Effect.succeed(false),
  toolWarnings: () => Effect.succeed([]),
  openGateway: () => ({
    routeAppTools: () => Effect.succeed(undefined),
  }),
}
