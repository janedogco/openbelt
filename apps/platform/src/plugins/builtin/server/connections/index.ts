import type { AppTools, WorkspaceId } from "@openbelt/model"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import type { ConnectionsFeature } from "../../../contracts/connections.ts"
import { defineInternal } from "../../../kernel/host.ts"
import { CONNECTIONS_CAPABILITY } from "./app-capability.ts"
import { callConnectionFromExecute, connectionsMcpPack } from "./mcp.ts"
import { openConnectionsGateway } from "./routes.ts"
import * as Effect from "effect/Effect"

const toolOnlyReads = Effect.fn("connections.toolOnlyReads")(function* (
  workspaceId: WorkspaceId,
  qualified: string,
) {
  return yield* (yield* WorkspaceDO).getByName(workspaceId).toolOnlyReads(qualified)
})

const toolWarnings = Effect.fn("connections.toolWarnings")(function* (
  workspaceId: WorkspaceId,
  tools: AppTools,
) {
  return yield* (yield* WorkspaceDO).getByName(workspaceId).toolWarnings(tools)
})

const builtinConnectionsFeature: ConnectionsFeature = {
  enabled: true,
  callFromExecute: callConnectionFromExecute,
  toolOnlyReads,
  toolWarnings,
  openGateway: (deps) => openConnectionsGateway(deps),
}

export const connectionsPlugin = defineInternal({
  id: "connections",
  effect: Effect.fn("plugin.connections")(function* (host) {
    yield* host.internal.registerConnections(builtinConnectionsFeature)
    yield* host.internal.registerMcpToolPack(connectionsMcpPack)
    yield* host.internal.registerAppCapability(CONNECTIONS_CAPABILITY)
  }),
})
