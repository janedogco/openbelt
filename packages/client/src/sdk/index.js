// OpenBelt SDK: import { db, files, ai, env, appUrl, theme, tools, device, desktop, realtime } from "/sdk.js"
import { ai } from "./ai.js"
import { connection } from "./connection.js"
import { db } from "./db.js"
import { desktop } from "./desktop.js"
import { device } from "./device.js"
import { appSeparator, env, own, previewPath, theme, workspaceHost } from "./env.js"
import { files } from "./files.js"
import { realtime } from "./realtime.js"
import { tools } from "./tools.js"
import { initWebMcp } from "./webmcp.js"

if (own !== null) connection(previewPath)

/** @type {Set<string | null>} */
const inEnv =
  env === null
    ? new Set()
    : await fetch("/_apps?env=" + encodeURIComponent(env))
        .then((r) => (r.ok ? r.json() : []))
        .then((/** @type {Array<{ app: string; env: string | null }>} */ apps) => {
          /** @type {Set<string | null>} */
          const names = new Set()

          for (const a of apps) if (a.env !== null) names.add(a.app)

          return names
        })
        .catch(() => new Set([own]))

/**
 * A page of an app (this one, or another), on its own host: in this page's environment when it's there.
 * @param {string} name
 * @param {string} [path]
 */
export const appUrl = (name, path = "") => {
  const page = path.replace(/^\//, "")
  const origin = location.protocol + "//" + name + appSeparator + workspaceHost

  return origin + (name === own || inEnv.has(name) ? previewPath : "") + "/" + page
}

initWebMcp()

export { ai, db, desktop, device, env, files, realtime, theme, tools }
