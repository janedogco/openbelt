import * as Effect from "effect/Effect"
import { defineInternal } from "../../../kernel/host.ts"
import { checkerLayer } from "./checker.ts"
import { checkMcpPack } from "./mcp.ts"

export const checkPlugin = defineInternal({
  id: "check",
  effect: Effect.fn("plugin.check")(function* (host) {
    yield* host.internal.registerChecker({
      enabled: true,
      layer: checkerLayer,
    })
    yield* host.internal.registerMcpToolPack(checkMcpPack)
  }),
})
