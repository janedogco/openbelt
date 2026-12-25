// Built-in headless auth plugin: serves GET /_api/v1/workspace, POST /_api/v1/app-ticket,
// and GET /_signin/app-ticket while keeping core headless-tickets store & revocation paths in core.
// Disableable via OPENBELT_PLUGINS=-auth-headless.
import * as Effect from "effect/Effect"
import type { HeadlessGatewayFeature } from "../../../contracts/auth-extras.ts"
import { defineInternal } from "../../../kernel/host.ts"
import { openHeadlessGateway } from "./routes.ts"

const builtinHeadlessFeature: HeadlessGatewayFeature = {
  enabled: true,
  openGateway: (deps) => openHeadlessGateway(deps),
}

export const authHeadlessPlugin = defineInternal({
  id: "auth-headless",
  effect: Effect.fn("plugin.auth-headless")(function* (host) {
    yield* host.internal.registerHeadless(builtinHeadlessFeature)
  }),
})
