// Built-in OAuth device authorization UI plugin: serves /_oauth/device (RFC 8628 verification page)
// and gates /_oauth/device_authorization + device-flow advertisements.
// Disableable via OPENBELT_PLUGINS=-auth-oauth-devices.
import * as Effect from "effect/Effect"
import type { OAuthDevicesGatewayFeature } from "../../../contracts/auth-extras.ts"
import { defineInternal } from "../../../kernel/host.ts"
import { deviceRoute } from "./routes.ts"

const builtinOAuthDevicesFeature: OAuthDevicesGatewayFeature = {
  enabled: true,
  routeDevice: (url, signIns) => deviceRoute(url, signIns),
}

export const authOAuthDevicesPlugin = defineInternal({
  id: "auth-oauth-devices",
  effect: Effect.fn("plugin.auth-oauth-devices")(function* (host) {
    yield* host.internal.registerOAuthDevices(builtinOAuthDevicesFeature)
  }),
})
