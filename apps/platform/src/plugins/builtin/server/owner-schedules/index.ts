import * as Effect from "effect/Effect"
import type { OwnerSchedulesFeature } from "../../../contracts/owner-schedules.ts"
import { defineInternal } from "../../../kernel/host.ts"
import { openOwnerSchedulesGateway } from "./routes.ts"
import { ownerSchedulesWorkspaceModule } from "./workspace-module.ts"

const builtinOwnerSchedulesFeature: OwnerSchedulesFeature = {
  enabled: true,
  openGateway: (deps) => openOwnerSchedulesGateway(deps),
}

export const ownerSchedulesPlugin = defineInternal({
  id: "owner-schedules",
  effect: Effect.fn("plugin.ownerSchedules")(function* (host) {
    yield* host.internal.registerOwnerSchedules(builtinOwnerSchedulesFeature)
    yield* host.internal.registerWorkspaceModule(ownerSchedulesWorkspaceModule)
  }),
})
