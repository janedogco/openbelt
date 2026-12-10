import type { WorkspaceId } from "@openbelt/model"
import { agentActorId, studioAnyEnabled, studioEnabledFor } from "../../../lib/studio.ts"
import type { StudioFeature } from "../../contracts/studio.ts"
import { defineInternal } from "../../kernel/host.ts"
import { platformPlugins } from "../../kernel/index.ts"
import AgentDO from "./agent/agent.ts"
import { studioMcpPack } from "./mcp.ts"
import { openStudioGateway } from "./routes.ts"
import { archivedTab, STUDIO_ARCHIVED_CSS, STUDIO_ARCHIVED_SCRIPT } from "./web/archived.ts"
import { studioDockSlot } from "./web/dock.ts"
import { STUDIO_CSS } from "./web/page.ts"
import { studioWorkspaceModule, studioWorkspaces } from "./workspace-module.ts"
import * as Effect from "effect/Effect"

const resolveDraftPreview = Effect.fn("studio.resolveDraftPreview")(function* (
  workspaceId: WorkspaceId,
  personId: string,
  appName: string,
) {
  const agentNs = yield* AgentDO
  const meta = yield* agentNs.getByName(agentActorId(workspaceId, personId, appName)).meta()

  return meta?.preview ?? null
})

const archivedFor = Effect.fn("studio.archivedFor")(function* (
  workspaceId: WorkspaceId,
  viewerEmail: string,
) {
  return yield* studioWorkspaces.getByName(workspaceId).studioArchivedFor(viewerEmail)
})

const runnerConnected = Effect.fn("studio.runnerConnected")(function* (
  workspaceId: WorkspaceId,
  viewerEmail: string,
) {
  return yield* studioWorkspaces.getByName(workspaceId).studioRunnerConnectedForEmail(viewerEmail)
})

const builtinStudioFeature: StudioFeature = {
  enabledFor: (config, workspaceName) =>
    platformPlugins.ai().enabled && studioEnabledFor(config, workspaceName),
  anyEnabled: (config) => platformPlugins.ai().enabled && studioAnyEnabled(config),
  resolveDraftPreview,
  archivedFor,
  runnerConnected,
  openGateway: (deps) => openStudioGateway(deps),
}

export const studioPlugin = defineInternal({
  id: "studio",
  effect: Effect.fn("plugin.studio")(function* (host) {
    yield* host.internal.registerStudio(builtinStudioFeature)
    yield* host.internal.registerWorkspaceModule(studioWorkspaceModule)
    yield* host.internal.registerInternalUiSlot({
      slot: "shell-dock",
      id: "studio-dock",
      render: (form) => studioDockSlot(form).value,
    })
    yield* host.internal.registerInternalUiSlot({
      slot: "frame-css",
      id: "studio-frame-css",
      css: STUDIO_CSS,
    })
    yield* host.internal.registerInternalUiSlot({
      slot: "home-archived-tab",
      id: "studio-archived-tab",
      css: STUDIO_ARCHIVED_CSS,
      script: STUDIO_ARCHIVED_SCRIPT,
      render: (items) => archivedTab(items).value,
    })
    yield* host.internal.registerMcpToolPack(studioMcpPack)
  }),
})
