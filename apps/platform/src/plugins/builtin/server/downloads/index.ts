// Built-in downloads plugin: serves /install, /_cli/* and /server.
// Disableable via OPENBELT_PLUGINS=-downloads.
import * as Effect from "effect/Effect"
import { CLI_ROUTE, SERVER_INSTALL_ROUTE } from "../../../../lib/downloads.ts"
import { defineInternal } from "../../../kernel/host.ts"
import { cliResponse } from "./cli-dist.ts"
import { serverInstallResponse } from "./server-install.ts"

export const downloadsPlugin = defineInternal({
  id: "downloads",
  effect: Effect.fn("downloads.plugin")(function* (host) {
    yield* host.internal.registerDownloads({
      enabled: true,
      handleBaseOrWorkspace: (path, origin) => {
        if (path === SERVER_INSTALL_ROUTE) return Effect.succeed(serverInstallResponse(origin))

        return Effect.succeed(undefined)
      },
      handleCli: (path, from) => (CLI_ROUTE.test(path) ? cliResponse(path, from) : undefined),
    })
  }),
})
