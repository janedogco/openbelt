import * as Effect from "effect/Effect"
import { define } from "../../../kernel/host.ts"
import { graphqlProtocolAdapter } from "./graphql.ts"
import { openApiProtocolAdapter } from "./openapi.ts"

export const connProtocolsPlugin = define({
  id: "conn-protocols",
  effect: Effect.fn("plugin.conn-protocols")(function* (host) {
    yield* host.catalog.registerProtocol(openApiProtocolAdapter)
    yield* host.catalog.registerProtocol(graphqlProtocolAdapter)
  }),
})
