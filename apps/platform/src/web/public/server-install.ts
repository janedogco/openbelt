// The self-host installer route (/server): serves the shell script `curl -fsSL <host>/server | sh` runs.
// Public: fetched before sign-in, downloads the latest compiled server release, verifies SHA256SUMS, and runs it.
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import serverInstallScript from "./server-install.sh" with { type: "text" }

export const SERVER_INSTALL_ROUTE = "/server"

/** An origin that is only a scheme, a host's letters, digits, dots and dashes, and a port: safe inside the script's quotes. */
const PLAIN_ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i

/** /server installer script for this origin. */
export const serverInstallResponse = (origin: string) => {
  if (!PLAIN_ORIGIN.test(origin))
    return HttpServerResponse.text(
      `No server install script for ${JSON.stringify(origin)}: not a plain host name.\n`,
      { status: 400 },
    )

  return HttpServerResponse.text(serverInstallScript.replaceAll("__ORIGIN__", origin), {
    contentType: "text/x-shellscript; charset=utf-8",
    headers: { "cache-control": "no-cache" },
  })
}
