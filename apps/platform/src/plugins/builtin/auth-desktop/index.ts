// Built-in desktop auth plugin: serves /_desktop/signin, /_desktop/connect, /_desktop/redeem,
// and /_desktop/devices/<id> while keeping core login/device stores in core.
// Disableable via OPENBELT_PLUGINS=-auth-desktop.
import * as Effect from "effect/Effect"
import type { DesktopAuthGatewayFeature } from "../../contracts/auth-extras.ts"
import { defineInternal } from "../../kernel/host.ts"
import { openDesktopAuthGateway } from "./routes.ts"

const builtinDesktopAuthFeature: DesktopAuthGatewayFeature = {
  enabled: true,
  openGateway: (deps) => openDesktopAuthGateway(deps),
}

export const authDesktopPlugin = defineInternal({
  id: "auth-desktop",
  effect: Effect.fn("plugin.auth-desktop")(function* (host) {
    yield* host.internal.registerDesktopAuth(builtinDesktopAuthFeature)
  }),
})
