import { actionPath, type SettingsAction } from "../settings.ts"
import type { OperationName } from "./index.ts"

/**
 * Closed set of reasons a browser or local-device capability cannot be executed directly over MCP.
 * No generic "other" or free-form escape hatch is permitted.
 */
export type HumanOnlyKind =
  | "oauth-browser-redirect"
  | "browser-owner-consent"
  | "stripe-hosted-page"
  | "browser-push-api"
  | "local-desktop-loopback"
  | "cli-stdin-secret"
  | "read-only-impersonation"

/**
 * Closed set of non-user-management gateway infrastructure endpoints (operator ops, app runtime,
 * browser session auth, telemetry beacons, and short-lived iframe/WS ticket minting).
 */
export type GatewayInfraKind =
  | "operator-ops"
  | "app-runtime"
  | "browser-session-auth"
  | "telemetry-beacon"
  | "headless-ticket"

export type ParityEntry<ToolName extends string = string> =
  | { readonly via: "mcp"; readonly tool: ToolName; readonly also?: ReadonlyArray<ToolName> }
  | { readonly via: "human-only"; readonly kind: HumanOnlyKind; readonly note: string }
  | { readonly via: "legacy-gap"; readonly trackingId: string }

export type GatewayRouteParity = (
  | ParityEntry
  | { readonly via: "delegated"; readonly map: "SettingsActionParity" | "PanelChangeParity" }
  | { readonly via: "infra"; readonly kind: GatewayInfraKind; readonly note: string }
) & { readonly file: string }

/**
 * Exhaustive parity contract for every OwnAction and AdminAction in settings.ts.
 * Adding a new SettingsAction fails TypeScript compilation until mapped here.
 */
export const SettingsActionParity = {
  // OwnAction (personal settings)
  avatar: { via: "legacy-gap", trackingId: "parity-own-avatar" },
  "avatar/clear": { via: "legacy-gap", trackingId: "parity-own-avatar-clear" },
  token: {
    via: "mcp",
    tool: "connection_token_set",
    also: ["connection_workspace_token_set"],
  },
  "token/clear": {
    via: "mcp",
    tool: "connection_disconnect",
    also: ["connection_workspace_disconnect"],
  },
  connect: {
    via: "mcp",
    tool: "connection_connect",
    also: ["connection_workspace_connect"],
  },
  disconnect: {
    via: "mcp",
    tool: "connection_disconnect",
    also: ["connection_workspace_disconnect"],
  },
  allow: { via: "mcp", tool: "connection_consent_grant" },
  revoke: { via: "mcp", tool: "connection_consent_revoke" },
  "asks/dismiss": { via: "mcp", tool: "connection_consent_dismiss" },
  "mine/level": { via: "mcp", tool: "connection_preferences_set" },
  "mine/tool": { via: "mcp", tool: "connection_tool_preferences_set" },
  "mine/tools": { via: "mcp", tool: "connection_tool_preferences_set" },
  "mine/ask": { via: "mcp", tool: "connection_access_request" },
  "mine/unask": { via: "mcp", tool: "connection_access_request_cancel" },
  "tokens/create": { via: "mcp", tool: "token_create" },
  "tokens/revoke": { via: "mcp", tool: "token_revoke" },
  "tokens/change": { via: "mcp", tool: "token_apps_set", also: ["token_level_set"] },
  "signins/revoke": { via: "mcp", tool: "agent_signout" },
  "signins/change": { via: "mcp", tool: "agent_apps_set", also: ["agent_level_set"] },
  "signins/connection": { via: "mcp", tool: "agent_connection_set" },
  "signins/tool": { via: "mcp", tool: "agent_tool_set" },
  "signins/tools": { via: "mcp", tool: "agent_tools_set" },
  "signins/app": { via: "mcp", tool: "agent_apps_set" },
  "devices/want": { via: "legacy-gap", trackingId: "parity-devices-want" },
  "devices/forget": { via: "legacy-gap", trackingId: "parity-devices-forget" },

  // AdminAction (workspace admin settings: 100% backed by OPERATIONS)
  "people/invite": { via: "mcp", tool: "people_invite" },
  "people/remove": { via: "mcp", tool: "people_remove" },
  "people/role": { via: "mcp", tool: "people_role_set" },
  joining: { via: "mcp", tool: "workspace_joining_set" },
  rename: { via: "mcp", tool: "workspace_rename" },
  icon: { via: "mcp", tool: "workspace_icon_set" },
  "icon/clear": { via: "mcp", tool: "workspace_icon_clear" },
  "scim/token": { via: "mcp", tool: "scim_token_create" },
  "scim/revoke": { via: "mcp", tool: "scim_token_revoke" },
  "groups/create": { via: "mcp", tool: "group_create" },
  "groups/icon": { via: "mcp", tool: "group_icon_set" },
  "groups/delete": { via: "mcp", tool: "group_delete" },
  "groups/add": { via: "mcp", tool: "group_member_add" },
  "groups/remove": { via: "mcp", tool: "group_member_remove" },
  "people/tokens/revoke": { via: "mcp", tool: "workspace_token_revoke" },
  access: { via: "mcp", tool: "connection_access_set" },
  "access/tool": { via: "mcp", tool: "connection_tool_policy_set" },
  "access/asks/grant": { via: "mcp", tool: "connection_access_request_grant" },
  "access/asks/close": { via: "mcp", tool: "connection_access_request_close" },
  "connections/add": {
    via: "mcp",
    tool: "connection_add",
    also: ["connection_mcp_add", "connection_api_add"],
  },
  "connections/client": { via: "mcp", tool: "connection_client_set" },
  "connections/icon": { via: "mcp", tool: "connection_icon_set" },
  "connections/icon/clear": { via: "mcp", tool: "connection_icon_clear" },
  "connections/remove": { via: "mcp", tool: "connection_remove" },
} as const satisfies Record<SettingsAction, ParityEntry<OperationName>>

/** Every mutable field accepted by POST /a/<app>/_panel (gateway/panel.ts PanelChange). */
export type PanelMutableField = "view" | "public" | "preview" | "live" | "autoUpdate" | "device"

/**
 * Exhaustive parity contract for every mutable field of PanelChange in gateway/panel.ts.
 * Adding a new mutable field to PanelChange fails TypeScript compilation until mapped here.
 */
export const PanelChangeParity = {
  view: { via: "mcp", tool: "app_visibility" },
  public: { via: "mcp", tool: "deploy_app" },
  preview: { via: "mcp", tool: "deploy_app" },
  live: { via: "mcp", tool: "promote_app" },
  autoUpdate: { via: "legacy-gap", trackingId: "parity-panel-auto-update" },
  device: { via: "legacy-gap", trackingId: "parity-panel-app-device" },
} as const satisfies Record<PanelMutableField, ParityEntry>

/**
 * Backend workspace/me routes handled in auth-api.ts, people/routes.ts, or connections/act.ts
 * that intentionally do not have a 1:1 entry in OPERATIONS because they are either already
 * served by a core MCP tool or restricted to direct CLI stdin secret upload.
 */
export const MANAGEMENT_ROUTE_EXEMPTIONS = {
  "GET me/whoami": { via: "mcp", tool: "whoami" },
  "GET me/connections": { via: "mcp", tool: "connections" },
  "GET workspace/joining": { via: "mcp", tool: "people_list", also: ["whoami"] },
  "POST me/apps/<app>/secrets/<name>": {
    via: "human-only",
    kind: "cli-stdin-secret",
    note: "App secret values never pass through MCP tool arguments; set_secret advertises secretEndpoint for direct CLI stdin/--from-env upload.",
  },
  "POST me/ai/key/<provider>": {
    via: "human-only",
    kind: "cli-stdin-secret",
    note: "Personal AI API keys never pass through MCP tool arguments; ai_key_set advertises secretEndpoint for direct CLI stdin/--from-env upload.",
  },
  "POST workspace/ai/key/<provider>": {
    via: "human-only",
    kind: "cli-stdin-secret",
    note: "Workspace AI API keys never pass through MCP tool arguments; ai_workspace_key_set advertises secretEndpoint for direct CLI stdin/--from-env upload.",
  },
  "POST me/ai/openrouter/finish": {
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Completes the browser OpenRouter OAuth PKCE callback; agents start the flow via ai_openrouter_connect / ai_workspace_openrouter_connect.",
  },
  "POST me/ai/chatgpt/start": {
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Starts the browser Sign in with ChatGPT OAuth PKCE flow on /_ai/connect.",
  },
  "POST me/ai/chatgpt/finish": {
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Completes the browser Sign in with ChatGPT OAuth PKCE callback.",
  },
} as const satisfies Readonly<Record<string, ParityEntry>>

/**
 * Complete census of mutating HTTP handlers (POST, PUT, PATCH, DELETE) in apps/platform/src/gateway/*.ts.
 * Enforced by scripts/check/guard/mcp.ts so no new mutating gateway route can ship unregistered.
 */
export const GatewayMutatingRoutes = {
  // plugins/builtin/owner-schedules/routes.ts
  "POST /owner-schedules/<app>/<fn>": {
    file: "plugins/builtin/owner-schedules/routes.ts",
    via: "human-only",
    kind: "browser-owner-consent",
    note: "Enabling an owner-authorized personal schedule requires a fresh owner browser session bound to the displayed code digest and epoch; agents may only inspect status or revoke.",
  },

  // gateway/app-host.ts
  "POST /_files": {
    file: "app-host.ts",
    via: "mcp",
    tool: "file_upload_url",
    also: ["file_from_url"],
  },
  "DELETE /_files/<id>": { file: "app-host.ts", via: "mcp", tool: "file_delete" },
  "POST /_hook/<fn>": { file: "app-host.ts", via: "mcp", tool: "webhook_test" },

  // plugins/builtin/connections/routes.ts & plugins/builtin/ai/routes-app.ts
  "POST /_tools/call": {
    file: "plugins/builtin/connections/routes.ts",
    via: "mcp",
    tool: "connection_call",
  },
  "POST /_ai/step": {
    file: "plugins/builtin/ai/routes-app.ts",
    via: "infra",
    kind: "app-runtime",
    note: "In-app AI SDK streaming endpoint called by deployed pages.",
  },

  // gateway/auth.ts
  "POST /signin": {
    file: "auth.ts",
    via: "infra",
    kind: "browser-session-auth",
    note: "Email sign-in code request.",
  },
  "POST /signin/code": {
    file: "auth.ts",
    via: "infra",
    kind: "browser-session-auth",
    note: "Email sign-in code verification.",
  },
  "POST /signin/link": {
    file: "auth.ts",
    via: "infra",
    kind: "browser-session-auth",
    note: "One-time sign-in link redemption.",
  },
  "POST /signout": {
    file: "auth.ts",
    via: "infra",
    kind: "browser-session-auth",
    note: "Browser session cookie sign-out.",
  },
  "POST /claim/<code>": {
    file: "auth-claim.ts",
    via: "infra",
    kind: "browser-session-auth",
    note: "Trial workspace ownership claim flow.",
  },

  // gateway/base.ts
  "POST /_event": {
    file: "base.ts",
    via: "infra",
    kind: "telemetry-beacon",
    note: "Apex landing funnel analytics beacon.",
  },

  // gateway/base-oauth.ts
  "POST /_oauth/authorize": {
    file: "base-oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Apex OAuth 2.1 browser consent submission.",
  },
  "POST /_oauth/device": {
    file: "base-oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Apex OAuth device code approval.",
  },
  "POST /_oauth/register": {
    file: "base-oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Apex OAuth dynamic client registration.",
  },
  "POST /_oauth/device_authorization": {
    file: "base-oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Apex OAuth device authorization grant start.",
  },
  "POST /_oauth/revoke": {
    file: "base-oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Apex OAuth token revocation endpoint.",
  },
  "POST /_oauth/token": {
    file: "base-oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Apex OAuth token exchange endpoint.",
  },

  // gateway/base-start.ts
  "POST /start": { file: "base-start.ts", via: "mcp", tool: "workspace_create" },
  "POST /start/new": { file: "base-start.ts", via: "mcp", tool: "workspace_create" },

  // plugins/builtin/auth-desktop/routes.ts
  "POST /_desktop/connect": {
    file: "plugins/builtin/auth-desktop/routes.ts",
    via: "human-only",
    kind: "local-desktop-loopback",
    note: "Desktop app pairing code exchange.",
  },
  "POST /_desktop/redeem": {
    file: "plugins/builtin/auth-desktop/routes.ts",
    via: "human-only",
    kind: "local-desktop-loopback",
    note: "Desktop app one-time token redemption.",
  },
  "PUT /_desktop/devices/<id>": {
    file: "plugins/builtin/auth-desktop/routes.ts",
    via: "human-only",
    kind: "local-desktop-loopback",
    note: "Desktop host device registration.",
  },
  "POST /_desktop/devices/<id>": {
    file: "plugins/builtin/auth-desktop/routes.ts",
    via: "human-only",
    kind: "local-desktop-loopback",
    note: "Desktop host install status report.",
  },
  "POST /_desktop/studio-runner/ticket": {
    file: "plugins/builtin/studio/routes.ts",
    via: "human-only",
    kind: "local-desktop-loopback",
    note: "Mints a short-lived WebSocket ticket for OpenBelt Desktop's local Studio runner.",
  },

  // plugins/builtin/auth-headless/routes.ts
  "POST /_api/v1/app-ticket": {
    file: "plugins/builtin/auth-headless/routes.ts",
    via: "infra",
    kind: "headless-ticket",
    note: "Mints a short-lived iframe ticket for headless API embeds.",
  },

  // gateway/home.ts & plugins/builtin/remix/routes.ts
  "POST /_starters/<starter>": { file: "home.ts", via: "mcp", tool: "starter_add" },
  "POST /remix": { file: "plugins/builtin/remix/routes.ts", via: "mcp", tool: "remix_app" },

  // gateway/index.ts
  "POST /_theme": { file: "index.ts", via: "legacy-gap", trackingId: "parity-theme-set" },
  "POST /_timing": {
    file: "index.ts",
    via: "infra",
    kind: "telemetry-beacon",
    note: "Browser navigation performance timing beacon.",
  },

  // gateway/oauth.ts
  "POST /_oauth/authorize (workspace)": {
    file: "oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Workspace OAuth 2.1 browser consent submission.",
  },
  "POST /_oauth/device (workspace)": {
    file: "oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Workspace OAuth device code approval.",
  },
  "POST /_oauth/register (workspace)": {
    file: "oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Workspace OAuth dynamic client registration.",
  },
  "POST /_oauth/revoke (workspace)": {
    file: "oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Workspace OAuth token revocation endpoint.",
  },
  "POST /_oauth/device_authorization (workspace)": {
    file: "oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Workspace OAuth device authorization grant start.",
  },
  "POST /_oauth/token (workspace)": {
    file: "oauth.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "Workspace OAuth token exchange endpoint.",
  },

  // gateway/ops.ts
  "POST /_ops/turns/release": {
    file: "ops.ts",
    via: "infra",
    kind: "operator-ops",
    note: "Operator turn-lock recovery endpoint.",
  },
  "POST /_ops/journal/capture": {
    file: "ops.ts",
    via: "infra",
    kind: "operator-ops",
    note: "Operator replay journal capture.",
  },
  "POST /_ops/actors/sleep": {
    file: "ops.ts",
    via: "infra",
    kind: "operator-ops",
    note: "Operator Durable Object sleep command.",
  },
  "POST /_ops/catalog/refresh": {
    file: "ops.ts",
    via: "infra",
    kind: "operator-ops",
    note: "Operator provider catalog refresh.",
  },
  "POST /_ops/plugins/reload": {
    file: "ops.ts",
    via: "infra",
    kind: "operator-ops",
    note: "Operator hot-reload of configured platform plugins.",
  },

  // gateway/panel.ts
  "POST /a/<app>/_panel": { file: "panel.ts", via: "delegated", map: "PanelChangeParity" },
  "POST /a/<app>/_delete": { file: "panel.ts", via: "mcp", tool: "app_delete" },
  "POST /a/<app>/_pin": { file: "panel.ts", via: "legacy-gap", trackingId: "parity-app-pin" },
  "POST /a/<app>/_classify": {
    file: "panel.ts",
    via: "legacy-gap",
    trackingId: "parity-app-classify",
  },

  // gateway/panel-secrets.ts
  "POST /secrets/<app>/<name>": {
    file: "panel-secrets.ts",
    via: "human-only",
    kind: "cli-stdin-secret",
    note: "Browser form for app secrets; CLI sends secrets directly via secretEndpoint.",
  },

  // gateway/settings.ts
  "POST /settings/<action>": {
    file: "settings.ts",
    via: "delegated",
    map: "SettingsActionParity",
  },
  "POST /admin/<action>": {
    file: "settings.ts",
    via: "delegated",
    map: "SettingsActionParity",
  },
  "POST /admin/view-as": {
    file: "settings.ts",
    via: "human-only",
    kind: "read-only-impersonation",
    note: "Admin browser View-as read-only impersonation cookie.",
  },
  "POST /admin/view-as/stop": {
    file: "settings.ts",
    via: "human-only",
    kind: "read-only-impersonation",
    note: "Exit admin browser View-as mode.",
  },
  "POST /admin/connections/import": {
    file: "settings.ts",
    via: "mcp",
    tool: "connection_add",
    also: ["connection_mcp_add"],
  },
  "POST /admin/connections/import/token": {
    file: "settings.ts",
    via: "mcp",
    tool: "connection_token_set",
    also: ["connection_workspace_token_set"],
  },

  // gateway/settings-account.ts
  "POST /connections/<connection>/token": {
    file: "settings-account.ts",
    via: "mcp",
    tool: "connection_token_set",
    also: [
      "connection_workspace_token_set",
      "connection_disconnect",
      "connection_workspace_disconnect",
    ],
  },

  // plugins/builtin/ai/routes.ts
  "POST /_ai/connect/openrouter/start": {
    file: "plugins/builtin/ai/routes.ts",
    via: "mcp",
    tool: "ai_openrouter_connect",
    also: ["ai_workspace_openrouter_connect"],
  },
  "POST /_ai/connect/start": {
    file: "plugins/builtin/ai/routes.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "ChatGPT browser sign-in flow start.",
  },
  "POST /_ai/connect/finish": {
    file: "plugins/builtin/ai/routes.ts",
    via: "human-only",
    kind: "oauth-browser-redirect",
    note: "ChatGPT browser sign-in callback completion.",
  },
  "POST /_ai/connect/key": {
    file: "plugins/builtin/ai/routes.ts",
    via: "mcp",
    tool: "ai_key_set",
    also: ["ai_workspace_key_set"],
  },
  "POST /_ai/connect/disconnect": {
    file: "plugins/builtin/ai/routes.ts",
    via: "mcp",
    tool: "ai_disconnect",
    also: ["ai_workspace_disconnect"],
  },

  // gateway/settings-push.ts
  "POST /_push/apps/<app>": {
    file: "settings-push.ts",
    via: "human-only",
    kind: "browser-push-api",
    note: "Per-app browser Web Push opt-in toggle.",
  },
  "POST /_push": {
    file: "settings-push.ts",
    via: "human-only",
    kind: "browser-push-api",
    note: "Browser PushManager subscription registration.",
  },
  "DELETE /_push": {
    file: "settings-push.ts",
    via: "human-only",
    kind: "browser-push-api",
    note: "Browser PushManager subscription removal.",
  },
  "POST /_push/status": {
    file: "settings-push.ts",
    via: "human-only",
    kind: "browser-push-api",
    note: "Browser PushManager subscription status check.",
  },

  // plugins/builtin/studio/routes.ts
  "POST /_studio/build": {
    file: "plugins/builtin/studio/routes.ts",
    via: "mcp",
    tool: "studio_build",
  },
  "POST /_studio/apps/<app>/ws-ticket": {
    file: "plugins/builtin/studio/routes.ts",
    via: "infra",
    kind: "headless-ticket",
    note: "Short-lived WebSocket ticket for Studio live stream.",
  },
  "POST /_studio/apps/<app>/say": {
    file: "plugins/builtin/studio/routes.ts",
    via: "mcp",
    tool: "studio_say",
  },
  "POST /_studio/apps/<app>/stop": {
    file: "plugins/builtin/studio/routes.ts",
    via: "mcp",
    tool: "studio_stop",
  },
  "POST /_studio/apps/<app>/save": {
    file: "plugins/builtin/studio/routes.ts",
    via: "mcp",
    tool: "studio_save",
  },
  "POST /_studio/apps/<app>/discard": {
    file: "plugins/builtin/studio/routes.ts",
    via: "mcp",
    tool: "studio_discard",
  },
  "POST /_studio/apps/<app>/archive": {
    file: "plugins/builtin/studio/routes.ts",
    via: "mcp",
    tool: "studio_archive",
  },
  "POST /_studio/apps/<app>/restore": {
    file: "plugins/builtin/studio/routes.ts",
    via: "mcp",
    tool: "studio_restore",
  },
  "POST /_studio/apps/<app>/delete": {
    file: "plugins/builtin/studio/routes.ts",
    via: "mcp",
    tool: "studio_delete",
  },

  // gateway/workspace-host.ts
  "POST /_ops/tokens": {
    file: "workspace-host.ts",
    via: "infra",
    kind: "operator-ops",
    note: "Operator bootstrap API token creation.",
  },
  "POST /_ops/workspace-admins": {
    file: "workspace-host.ts",
    via: "infra",
    kind: "operator-ops",
    note: "Operator workspace admin bootstrap.",
  },
  "POST /_ops/signin-links": {
    file: "workspace-host.ts",
    via: "infra",
    kind: "operator-ops",
    note: "Operator one-time sign-in link creation.",
  },
  "POST /_ops/claims": {
    file: "workspace-host.ts",
    via: "infra",
    kind: "operator-ops",
    note: "Operator workspace claim token creation.",
  },
} as const satisfies Readonly<Record<string, GatewayRouteParity>>

/** Read-only GET filter/search forms rendered on dashboard pages and their equivalent read MCP tool. */
const DashboardSearchForms = {
  "GET /connections": { via: "mcp", tool: "connections" },
  "GET /admin/events": { via: "mcp", tool: "workspace_activity" },
  "GET /admin/groups/<group>": { via: "mcp", tool: "group_list" },
  "GET /agents/<id>/apps/pick": { via: "mcp", tool: "app_list" },
  "GET /agents/<id>/activity": { via: "mcp", tool: "workspace_activity" },
} as const satisfies Readonly<Record<string, ParityEntry>>

/**
 * Frozen upper bound on total "legacy-gap" entries across SettingsActionParity,
 * PanelChangeParity, and GatewayMutatingRoutes. This ceiling may only ratchet down.
 */
export const LEGACY_GAP_BASELINE = 9

type ToolFromEntry<E> = E extends { readonly via: "mcp"; readonly tool: infer T extends string }
  ? E extends { readonly also: ReadonlyArray<infer A extends string> }
    ? T | A
    : T
  : never

/** Exact union of every MCP tool name referenced anywhere in the parity contract. */
export type ParityMcpToolName =
  | ToolFromEntry<(typeof SettingsActionParity)[keyof typeof SettingsActionParity]>
  | ToolFromEntry<(typeof PanelChangeParity)[keyof typeof PanelChangeParity]>
  | ToolFromEntry<(typeof MANAGEMENT_ROUTE_EXEMPTIONS)[keyof typeof MANAGEMENT_ROUTE_EXEMPTIONS]>
  | ToolFromEntry<(typeof GatewayMutatingRoutes)[keyof typeof GatewayMutatingRoutes]>
  | ToolFromEntry<(typeof DashboardSearchForms)[keyof typeof DashboardSearchForms]>

export type DashboardControlMatch = {
  readonly source: "SettingsActionParity" | "GatewayMutatingRoutes" | "DashboardSearchForms"
  readonly key: string
  readonly entry: ParityEntry | GatewayRouteParity
}

const routePattern = (routePath: string): RegExp =>
  new RegExp(
    `^${routePath.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll(/<[^>]+>/g, "[^/]+")}$`,
  )

const SETTINGS_BY_PATH = new Map<string, DashboardControlMatch>(
  Object.entries(SettingsActionParity).map(([action, entry]) => [
    actionPath(action),
    { source: "SettingsActionParity", key: action, entry },
  ]),
)

type RouteMatcher = {
  readonly method: string
  readonly exactPath: string | null
  readonly regex: RegExp | null
  readonly match: DashboardControlMatch
}

const buildMatchers = (
  source: "GatewayMutatingRoutes" | "DashboardSearchForms",
  entries: Readonly<Record<string, ParityEntry | GatewayRouteParity>>,
): ReadonlyArray<RouteMatcher> =>
  Object.entries(entries).flatMap(([key, entry]) => {
    if ("via" in entry && entry.via === "delegated") return []

    const parts = key.split(" ")
    const method = parts[0] ?? ""
    const path = parts[1] ?? ""

    if (method === "" || path === "") return []

    const hasPlaceholder = path.includes("<")

    return [
      {
        method,
        exactPath: hasPlaceholder ? null : path,
        regex: hasPlaceholder ? routePattern(path) : null,
        match: { source, key, entry },
      },
    ]
  })

const GATEWAY_MATCHERS = buildMatchers("GatewayMutatingRoutes", GatewayMutatingRoutes)

const SEARCH_MATCHERS = buildMatchers("DashboardSearchForms", DashboardSearchForms)

/**
 * Match a rendered dashboard `<form action="...">` (and optional HTTP method) directly against
 * SettingsActionParity, GatewayMutatingRoutes, and DashboardSearchForms.
 */
export const matchDashboardControl = (
  rawActionPath: string,
  method = "POST",
): DashboardControlMatch | undefined => {
  const path = rawActionPath.split("?")[0] ?? rawActionPath
  const verb = method.toUpperCase()

  if (verb === "GET") {
    for (const m of SEARCH_MATCHERS) {
      if (m.exactPath === path) return m.match

      if (m.regex !== null && m.regex.test(path)) return m.match
    }

    return undefined
  }

  for (const m of GATEWAY_MATCHERS) {
    if (m.method !== verb) continue

    if (m.exactPath === path) return m.match

    if (m.regex !== null && m.regex.test(path)) return m.match
  }

  if (verb === "POST") return SETTINGS_BY_PATH.get(path)

  return undefined
}
