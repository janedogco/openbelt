// Route-level 404 gates for settings/admin paths owned by optional built-in plugins
// (scim, connections, auth-desktop) when those plugins are disabled via OPENBELT_PLUGINS.
import { platformPlugins } from "../plugins/kernel/index.ts"

const CONNECTION_OWN_ACTIONS: ReadonlySet<string> = new Set([
  "token",
  "token/clear",
  "connect",
  "disconnect",
  "allow",
  "revoke",
  "asks/dismiss",
  "mine/level",
  "mine/tool",
  "mine/tools",
  "mine/ask",
  "mine/unask",
  "signins/connection",
  "signins/tool",
  "signins/tools",
])

const CONNECTION_ADMIN_ACTIONS: ReadonlySet<string> = new Set([
  "access",
  "access/tool",
  "access/asks/grant",
  "access/asks/close",
  "connections/add",
  "connections/client",
  "connections/icon",
  "connections/icon/clear",
  "connections/remove",
])

/** True when a settings/admin path belongs to a disabled optional built-in plugin and must 404. */
export const isDisabledSettingsRoute = (path: string, method: string): boolean => {
  if (!platformPlugins.connections().enabled) {
    if (path === "/connections" || path.startsWith("/connections/")) return true

    if (method === "GET" && /^\/_oauth\/clients\/([a-z0-9][a-z0-9_.-]{0,120})\.json$/.test(path))
      return true

    if (method === "GET" && /^\/_oauth\/callback(\/[a-z0-9][a-z0-9_.-]{0,120})?$/.test(path))
      return true

    if (method === "GET" && /^\/agents\/[^/]+\/connections(\/|$)/.test(path)) return true

    if (method === "POST") {
      const mine = /^\/settings\/(.+)$/.exec(path)?.[1]

      if (
        mine !== undefined &&
        (mine === "connections" ||
          mine.startsWith("connections/") ||
          CONNECTION_OWN_ACTIONS.has(mine))
      )
        return true
    }

    const below = /^\/admin\/(.+)$/.exec(path)?.[1]

    if (
      below !== undefined &&
      (below === "connections" ||
        below.startsWith("connections/") ||
        below === "requests" ||
        below.startsWith("requests/") ||
        (method === "POST" && CONNECTION_ADMIN_ACTIONS.has(below)))
    )
      return true
  }

  if (!platformPlugins.desktopAuth().enabled) {
    if (path === "/settings/devices" && method === "GET") return true

    if (method === "POST") {
      const mine = /^\/settings\/(.+)$/.exec(path)?.[1]

      if (mine !== undefined && (mine === "devices" || mine.startsWith("devices/"))) return true
    }
  }

  if (!platformPlugins.scim().enabled) {
    const below = /^\/admin\/(.+)$/.exec(path)?.[1]

    if (below !== undefined && (below === "sync" || below === "scim" || below.startsWith("scim/")))
      return true
  }

  return false
}
