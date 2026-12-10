// Static front-door path constants and feature check for OpenBelt's installer & download endpoints.
import { platformPlugins } from "../plugins/kernel/index.ts"

export const CLI_ROUTE = /^\/(install|_cli\/openbelt-[a-z0-9_-]+(\.exe)?(\.sha256)?)$/

export const SERVER_INSTALL_ROUTE = "/server"

export const DESKTOP_DOWNLOAD_ROUTE = "/_desktop/download"

export const downloadsEnabled = () => platformPlugins.downloads().enabled
