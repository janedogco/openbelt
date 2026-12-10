// Built-in downloads plugin: serves /install, /_cli/*, /server, and /_desktop/download.
// Disableable via OPENBELT_PLUGINS=-downloads.
import * as Effect from "effect/Effect"
import { CLI_ROUTE, DESKTOP_DOWNLOAD_ROUTE, SERVER_INSTALL_ROUTE } from "../../../lib/downloads.ts"
import { defineInternal } from "../../kernel/host.ts"
import { cliResponse } from "./cli-dist.ts"
import { openDesktopDownload } from "./desktop-download.ts"
import { serverInstallResponse } from "./server-install.ts"

export const downloadsPlugin = defineInternal({
  id: "downloads",
  effect: Effect.fn("downloads.plugin")(function* (host) {
    const desktopDownload = yield* openDesktopDownload().pipe(Effect.orDie)

    yield* host.internal.registerDownloads({
      enabled: true,
      handleBaseOrWorkspace: (path, origin) => {
        if (path === SERVER_INSTALL_ROUTE) return Effect.succeed(serverInstallResponse(origin))

        if (path === DESKTOP_DOWNLOAD_ROUTE) return desktopDownload()

        return Effect.succeed(undefined)
      },
      handleCli: (path, from) => (CLI_ROUTE.test(path) ? cliResponse(path, from) : undefined),
    })
  }),
})
