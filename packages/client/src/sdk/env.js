// Shared SDK runtime context, URL helpers, and theme state.

export const workspaceHost = __WORKSPACE_HOST__

// An app's host is <app>--<workspace host>, on the workspace's host and on the public one (<app>--<workspace>.<public host>).
export const appSeparator = "--"

export const own = location.host.endsWith(appSeparator + workspaceHost)
  ? location.host.slice(0, -workspaceHost.length - appSeparator.length)
  : null

const [, under, named] = location.pathname.split("/")

export const SDK_VERSION = "__SDK_VERSION__"

export const env = under === "_preview" && named ? decodeURIComponent(named) : null

export const previewPath = env === null ? "" : "/_preview/" + encodeURIComponent(env)

export const workspaceOrigin = location.protocol + "//" + workspaceHost

// Device features and WebMCP: the browser's own where this page has them (opened on its own, in check_app, in Fullscreen, on the public
// host). In the workspace's app frame, which grants an app none of them, the frame's page brokers calls for this app.
export const brokered = (() => {
  if (window.top === window) return false

  try {
    return parent.location.origin !== location.origin
  } catch {
    return true
  }
})()

/**
 * The person's OpenBelt theme, "light" or "dark", which OpenBelt also puts on the page's root as data-theme before it paints (unless
 * the page has its own). watch(listener) calls it now and on each change, and returns a stop function.
 */
export const theme = {
  get current() {
    return (
      globalThis.__openbeltTheme?.() ??
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
    )
  },
  /** @param {(next: "light" | "dark") => void} listener */
  watch(listener) {
    const changed = () => listener(theme.current)

    addEventListener("openbelt:theme", changed)
    changed()

    return () => removeEventListener("openbelt:theme", changed)
  },
}
