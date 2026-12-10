import type * as Effect from "effect/Effect"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import type * as Layer from "effect/Layer"
import type { HoldingTurn } from "@openbelt/runtime"
import type { McpSchema, McpServer } from "effect/ai"
import type { Checker } from "./check.ts"
import type {
  AgentApps,
  AgentConnections,
  AgentLevel,
  Json,
  Refused,
  Workspace,
  WorkspaceId,
  WorkspaceName,
} from "@openbelt/model"

export type McpCallerView = {
  readonly workspace: WorkspaceId
  readonly workspaceName: WorkspaceName
  readonly user: string
  readonly person: string
  readonly origin: string
  readonly apps: AgentApps
  readonly level: AgentLevel
  readonly connections: AgentConnections
  readonly scopes: ReadonlyArray<string> | undefined
  readonly agent: string | undefined
}

export type McpAppStanding = "none" | "view" | "manage"

export type McpAppAction = "open" | "reach" | "write"

export type SkillRpcRequest = {
  readonly id: string | number
  readonly method: "skills/list" | "skills/get" | "resources/read"
  readonly params?: {
    readonly uri?: string
    readonly cursor?: string
  }
}

export type McpTaskableCall = {
  readonly id: string | number
  readonly name: string
  readonly args: Json
}

export type McpFastTaskWorkContext = {
  readonly taskId: string
  readonly controller: AbortController
  readonly isCancelled: () => boolean
  readonly setStatus: (status: string) => void
  readonly setOnCancel: (fn: () => Effect.Effect<void>) => void
  readonly snap: McpCallerView
}

export type McpFastTaskOptions = {
  readonly rpcId: string | number
  readonly tool: string
  readonly args: Json
  readonly trace: string
  readonly session: string
  readonly credential: string
  readonly initialStatus: string
  readonly fastPathMs: number
  readonly ttlMs?: number
  readonly pollIntervalMs?: number
  readonly work: (
    ctx: McpFastTaskWorkContext,
  ) => Effect.Effect<Readonly<Record<string, Json>>, Refused>
}

export type McpFastTaskRunner = (
  options: McpFastTaskOptions,
) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, HoldingTurn>

export type McpPackHost = {
  readonly caller: () => McpCallerView
  readonly atLevel: (needs: AgentLevel, doing: string) => Effect.Effect<void, Refused>
  readonly outsideApps: (app: string) => Effect.Effect<never, Refused>
  readonly unlisted: (name: string) => boolean
  readonly checkAppAccess: (
    app: string,
    standing: McpAppStanding,
    groups: ReadonlyArray<string>,
    action: McpAppAction,
    env: string | undefined,
    doing: string,
  ) => Effect.Effect<void, Refused>
  readonly appOf: (app: string) => Effect.Effect<
    {
      readonly id: string
      readonly name: string
      readonly owner: string
    },
    Refused
  >
  readonly inEnv: (app: string, appId: string, env: string) => Effect.Effect<void, Refused>
  readonly previewUrl: (app: string, env: string) => string
  readonly publicHost: string
  readonly recentToolCalls: (
    user: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<Json>, Refused>
  readonly isWorkspaceAdmin: () => boolean
  readonly mcpActorId: string
  readonly deployAllowed: () => Effect.Effect<void, Refused>
  readonly workspaceNamed: (name: WorkspaceName) => Effect.Effect<Workspace>
}

export type McpManagementToolHandler = (
  payload: Json | undefined,
) => Effect.Effect<
  McpSchema.CallToolResult | McpSchema.InputRequired,
  never,
  McpSchema.McpRequestContext
>

export type McpSearchExtras = {
  readonly connections?: ReadonlyArray<Json> | undefined
  readonly notAdded?: ReadonlyArray<Json> | undefined
}

export type McpToolPackHandle = {
  readonly layer: Layer.Layer<never, never, McpServer.McpServer>
  readonly answerSkills?: (
    rpc: SkillRpcRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
  readonly answerTaskableCall?: (
    call: McpTaskableCall,
    session: string,
    credential: string,
    trace: string,
    runFastOrTask: McpFastTaskRunner,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, Refused, HoldingTurn>
  readonly wrapManagementTool?:
    | ((toolName: string, next: McpManagementToolHandler) => McpManagementToolHandler | undefined)
    | undefined
  readonly searchExtras?: ((query: string) => Effect.Effect<McpSearchExtras>) | undefined
}

export type McpToolPack = {
  readonly id: string
  readonly toolNames: ReadonlyArray<string>
  readonly readonlyToolNames?: ReadonlyArray<string> | undefined
  readonly skillsExtension?: boolean | undefined
  readonly open: (host: McpPackHost) => Effect.Effect<McpToolPackHandle, never, Checker>
}
