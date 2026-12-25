import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type { WorkspaceId } from "@openbelt/model"
import type { ScimFeature } from "../../../contracts/scim.ts"
import { defineInternal } from "../../../kernel/host.ts"
import { scimError } from "./protocol.ts"
import { readScimStatus } from "./scim.ts"
import { scimWorkspaceModule, type ScimWorkspaceMembers } from "./workspace-module.ts"

const scimWorkspaces = Runtime.namespaceOf<ScimWorkspaceMembers, WorkspaceId>("WorkspaceDO")

const builtinScimFeature: ScimFeature = {
  enabled: true,
  errorResponse: (status, detail) => scimError(status, detail),
  scimStatus: (storage, recent) => readScimStatus(storage, recent),
  scimRpc: (workspaceId, workspaceName, token, method, path, search, text, trace, origin) =>
    scimWorkspaces
      .getByName(workspaceId)
      .scim(workspaceName, token, method, path, search, text, trace, origin),
}

export const scimPlugin = defineInternal({
  id: "scim",
  effect: Effect.fn("plugin.scim")(function* (host) {
    yield* host.internal.registerWorkspaceModule(scimWorkspaceModule)
    yield* host.internal.registerScim(builtinScimFeature)
  }),
})
