/**
 * Pure security policy checks for the local OpenBelt Desktop helper HTTP server (127.0.0.1:47821).
 * Kept free of Electron imports so plain Node/Bun scripts can inspect and validate the policy directly.
 */

/**
 * @param {string | undefined} hostHeader
 * @param {number | null} helperPort
 * @returns {boolean}
 */
function isTrustedHelperHost(hostHeader, helperPort) {
  if (helperPort === null) return false

  return [`127.0.0.1:${helperPort}`, `localhost:${helperPort}`].includes(hostHeader || "")
}

/**
 * Whether `hostname` is an untrusted public-app host (`*.openbelt.page`).
 * @param {string} hostname
 * @returns {boolean}
 */
function isPublicAppHostname(hostname) {
  const host = hostname.toLowerCase()

  return host === "openbelt.page" || host.endsWith(".openbelt.page")
}

/**
 * Whether `hostname` is a trusted workspace host (never an app subdomain containing `--`, and never `*.openbelt.page`).
 * @param {string} hostname
 * @param {ReadonlyMap<string, Pick<import("./types.d.ts").DeviceSyncHandle, "workspaceHost">>} deviceSyncs
 * @returns {boolean}
 */
function isTrustedWorkspaceHostname(hostname, deviceSyncs) {
  const host = hostname.toLowerCase()

  if (host === "" || host.includes("--") || isPublicAppHostname(host)) return false

  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".localhost") ||
    host.endsWith(".ts.net") ||
    host === "openbelt.com" ||
    host.endsWith(".openbelt.com") ||
    host.endsWith(".openbelt.app")
  ) {
    return true
  }

  for (const sync of deviceSyncs.values()) {
    const wsHost = (sync.workspaceHost.split(":")[0] ?? "").toLowerCase()

    if (
      wsHost !== "" &&
      !wsHost.includes("--") &&
      !isPublicAppHostname(wsHost) &&
      host === wsHost
    ) {
      return true
    }
  }

  return false
}

/**
 * Whether an HTTP `Origin` header comes from a trusted workspace page.
 * Rejects missing/malformed origins, `*.openbelt.page`, and any app subdomain containing `--`.
 * @param {string | null | undefined} originHeader
 * @param {ReadonlyMap<string, Pick<import("./types.d.ts").DeviceSyncHandle, "workspaceHost">>} deviceSyncs
 * @returns {boolean}
 */
function isTrustedHelperOrigin(originHeader, deviceSyncs) {
  if (typeof originHeader !== "string" || originHeader === "") return false

  /** @type {URL} */
  let parsed

  try {
    parsed = new URL(originHeader)
  } catch {
    return false
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false

  return isTrustedWorkspaceHostname(parsed.hostname, deviceSyncs)
}

/**
 * Whether `origin` is a valid OpenBelt app origin that `/prefetch` or `/open-install` may fetch/install.
 * Must be an `<app>--<workspace>` http/https origin, never under `*.openbelt.page`, and its workspace must either
 * match a currently synced workspace or be a trusted workspace host.
 * @param {string} origin
 * @param {ReadonlyMap<string, Pick<import("./types.d.ts").DeviceSyncHandle, "workspaceHost">>} deviceSyncs
 * @param {(origin: string | null | undefined) => unknown} syncForOrigin
 * @returns {boolean}
 */
function isAllowedTargetOrigin(origin, deviceSyncs, syncForOrigin) {
  /** @type {URL} */
  let parsed

  try {
    parsed = new URL(origin)
  } catch {
    return false
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false

  const host = parsed.hostname.toLowerCase()

  if (isPublicAppHostname(host)) return false

  const sep = host.indexOf("--")

  if (sep <= 0) return false

  const wsHost = host.slice(sep + 2)

  if (wsHost === "" || wsHost.includes("--") || isPublicAppHostname(wsHost)) return false

  if (syncForOrigin(parsed.origin)) return true

  return isTrustedWorkspaceHostname(wsHost, deviceSyncs)
}

module.exports = {
  isTrustedHelperHost,
  isTrustedHelperOrigin,
  isAllowedTargetOrigin,
}
