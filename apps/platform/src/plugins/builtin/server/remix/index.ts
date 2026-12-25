import type { WorkspaceId } from "@openbelt/model"
import * as Effect from "effect/Effect"
import type { RemixFeature } from "../../../contracts/remix.ts"
import { defineInternal } from "../../../kernel/host.ts"
import { remixMcpPack } from "./mcp.ts"
import { remixMenuItem } from "./page.ts"
import { openRemixGateway } from "./routes.ts"
import { readRemixedOf, remixWorkspaceModule, remixWorkspaces } from "./workspace-module.ts"

const remixedFrom = Effect.fn("remix.remixedFrom")(function* (
  workspaceId: WorkspaceId,
  appId: string,
) {
  return yield* remixWorkspaces.getByName(workspaceId).remixedFrom(appId)
})

const builtinRemixFeature: RemixFeature = {
  enabled: true,
  remixedFrom,
  remixedOf: (storage) => readRemixedOf(storage),
  openGateway: (deps) => openRemixGateway(deps),
}

export const remixPlugin = defineInternal({
  id: "remix",
  effect: Effect.fn("plugin.remix")(function* (host) {
    yield* host.internal.registerRemix(builtinRemixFeature)
    yield* host.internal.registerWorkspaceModule(remixWorkspaceModule)
    yield* host.internal.registerMcpToolPack(remixMcpPack)
    yield* host.internal.registerInternalUiSlot({
      slot: "app-panel-section",
      id: "remix-menu-item",
      render: (ctx) => remixMenuItem(ctx.appName).value,
    })
  }),
})
