import * as Effect from "effect/Effect"
import { AI_CONFIG } from "../../../../lib/ai-shared.ts"
import { REACH } from "../../../../lib/upstream-egress.ts"
import type { AiFeature, AiRuntime } from "../../../contracts/ai.ts"
import { defineInternal } from "../../../kernel/host.ts"
import { createAiAppCapabilities } from "./app-capability.ts"
import { buildCompletionsModel, createPlatformPiModels, resolvePlatformPiModel } from "./pi.ts"
import { createSafeCustomFetch, usesSafeCustomAiFetch } from "./providers.ts"
import { openAiGateway } from "./routes.ts"
import { aiWorkspaceModule, aiWorkspaces } from "./workspace-module.ts"

const builtinAiRuntime: AiRuntime = {
  createPlatformPiModels,
  resolvePlatformPiModel,
  buildCompletionsModel,
  createSafeCustomFetch,
  usesSafeCustomAiFetch,
}

const builtinAiFeature: AiFeature = {
  enabled: true,
  connectInfo: (workspaceId, viewer) => aiWorkspaces.getByName(workspaceId).aiConnectInfo(viewer),
  resolveAgent: (workspaceId, personEmail, workspaceOrigin, returnTo, selection) =>
    aiWorkspaces
      .getByName(workspaceId)
      .aiResolveAgent(personEmail, workspaceOrigin, returnTo, selection),
  runtime: builtinAiRuntime,
  openGateway: (deps) => openAiGateway(deps),
}

export const aiPlugin = defineInternal({
  id: "ai",
  effect: Effect.fn("plugin.ai")(function* (host) {
    const aiConfig = yield* AI_CONFIG.pipe(Effect.orDie)
    const reach = yield* REACH.pipe(Effect.orDie)

    yield* host.internal.registerAi(builtinAiFeature)
    yield* host.internal.registerWorkspaceModule(aiWorkspaceModule)

    for (const capability of createAiAppCapabilities(aiConfig, reach)) {
      yield* host.internal.registerAppCapability(capability)
    }
  }),
})
