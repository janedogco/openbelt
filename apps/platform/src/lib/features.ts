// Feature-enabled checks for optional built-in plugins, exposed through platform-lib so web pages stay Fallow-compliant.
import { platformPlugins } from "../plugins/kernel/index.ts"

export const scimEnabled = () => platformPlugins.scim().enabled

export const connectionsEnabled = () => platformPlugins.connections().enabled

export const desktopAuthEnabled = () => platformPlugins.desktopAuth().enabled
