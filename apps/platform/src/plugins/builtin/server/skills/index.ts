import * as Effect from "effect/Effect"
import { defineInternal } from "../../../kernel/host.ts"
import { skillsMcpPack } from "./mcp.ts"

export const skillsPlugin = defineInternal({
  id: "skills",
  effect: Effect.fn("plugin.skills")(function* (host) {
    yield* host.internal.registerMcpToolPack(skillsMcpPack)
  }),
})
