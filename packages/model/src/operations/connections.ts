import * as Schema from "effect/Schema"
import {
  CatalogAdd,
  ConnectionLimitsBody,
  CredentialOwner,
  Level,
  NOTE_MAX,
} from "../connections.ts"
import { defineOperation } from "./spec.ts"

const named = { connection: Schema.String }

const requestedLevel = Schema.Literals(["read", "all"])

const policy = Schema.Literals(["none", "read", "all", "unset"])

export const CONNECTION_OPERATIONS = {
  connection_connect: defineOperation({
    name: "connection_connect",
    description:
      "Connect a connection with your own account (OAuth sign-in or personal API token). Opens OpenBelt's browser prompt via URL elicitation on supporting clients, or returns a link to open; connection discovery shows when it is ready.",
    usage: "connection connect <connection>",
    route: "me/connections/<connection>/connect",
    method: "POST",
    parameters: { ...named, scope: Schema.optionalKey(Schema.String) },
  }),
  connection_disconnect: defineOperation({
    name: "connection_disconnect",
    description:
      "Disconnect your account from a connection, clearing its credential. Apps can no longer use it as you until you connect again.",
    usage: "connection disconnect <connection>",
    route: "me/connections/<connection>/token/clear",
    method: "POST",
    parameters: named,
  }),
  connection_token_set: defineOperation({
    name: "connection_token_set",
    description:
      "Set your personal token for a connection. Omit token in agent chats to open OpenBelt's secure token prompt via URL elicitation; CLI callers pipe token on stdin.",
    usage: "connection token <connection> [token]",
    route: "me/connections/<connection>/token",
    method: "POST",
    parameters: { ...named, token: Schema.optionalKey(Schema.String) },
    inputMode: "raw-text",
    rawField: "token",
  }),
  connection_preferences_set: defineOperation({
    name: "connection_preferences_set",
    description:
      "Restrict a connection for yourself to none, read, or all the tools your workspace grants you. This cannot increase your workspace access; connection_access_request asks for more.",
    usage: "connection access <connection>",
    route: "me/connections/<connection>/own",
    method: "POST",
    parameters: { ...named, level: Level },
  }),
  connection_tool_preferences_set: defineOperation({
    name: "connection_tool_preferences_set",
    description: "Turn one connection tool on or off for yourself, within your workspace access.",
    usage: "connection tool <connection> <tool>",
    route: "me/connections/<connection>/own/tool",
    method: "POST",
    parameters: { ...named, tool: Schema.String, on: Schema.Boolean },
  }),
  connection_access_request: defineOperation({
    name: "connection_access_request",
    description:
      "Ask workspace admins for read or all access to a connection. The request does not grant access; include a note saying why it is needed.",
    usage: "connection request <connection> <want>",
    route: "me/connections/<connection>/ask",
    method: "POST",
    parameters: {
      ...named,
      want: requestedLevel,
      note: Schema.optionalKey(Schema.String).annotate({
        description: `Why you need access, at most ${NOTE_MAX} characters`,
      }),
    },
  }),
  connection_access_request_cancel: defineOperation({
    name: "connection_access_request_cancel",
    description: "Withdraw your pending request for more access to a connection.",
    usage: "connection request-cancel <connection>",
    route: "me/connections/<connection>/ask/cancel",
    method: "POST",
    parameters: named,
  }),
  connection_consent_list: defineOperation({
    name: "connection_consent_list",
    description:
      "List the apps you allowed to use your personal connections, the exact tools allowed, and pending requests from apps.",
    usage: "connection consent list",
    route: "me/consents",
    method: "GET",
    parameters: {},
    readonly: true,
  }),
  connection_consent_grant: defineOperation({
    name: "connection_consent_grant",
    description:
      "Allow an app to use your personal connection, as you, for its exact viewer-bound tools. Pass bare tool names without the connection prefix; app_info shows its bindings. This grants no other person's credentials.",
    usage: "connection consent grant <app> <connection>",
    route: "me/consents/grant",
    method: "POST",
    parameters: {
      app: Schema.String,
      ...named,
      tools: Schema.Array(Schema.String),
      preview: Schema.optionalKey(Schema.String),
    },
  }),
  connection_consent_revoke: defineOperation({
    name: "connection_consent_revoke",
    description: "Revoke an app's use of your personal connection.",
    usage: "connection consent revoke <app> <connection>",
    route: "me/consents/revoke",
    method: "POST",
    parameters: { app: Schema.String, ...named },
  }),
  connection_consent_dismiss: defineOperation({
    name: "connection_consent_dismiss",
    description:
      "Dismiss an app's pending request to use your personal connection. It may ask again when someone next needs the tool.",
    usage: "connection consent dismiss <app> <connection>",
    route: "me/consents/dismiss",
    method: "POST",
    parameters: { app: Schema.String, ...named },
  }),
  connection_signin_refresh: defineOperation({
    name: "connection_signin_refresh",
    description: "Refresh your connection's OAuth credential now, without changing its account.",
    usage: "connection renew <connection>",
    route: "me/connections/<connection>/signin/refresh",
    method: "POST",
    parameters: named,
  }),
  connection_admin_list: defineOperation({
    name: "connection_admin_list",
    description:
      "List all configured workspace connections and their setup, access policies, and credential status. Workspace admin only.",
    usage: "connection list",
    route: "workspace/connections",
    method: "GET",
    parameters: {},
    admin: true,
    workspace: true,
    readonly: true,
  }),
  connection_admin_info: defineOperation({
    name: "connection_admin_info",
    description:
      "Inspect a connection's workspace configuration and access policy. Workspace admin only.",
    usage: "connection info <connection>",
    route: "workspace/connections/<connection>",
    method: "GET",
    parameters: named,
    admin: true,
    workspace: true,
    readonly: true,
  }),
  connection_add: defineOperation({
    name: "connection_add",
    description:
      "Add a connection from OpenBelt's provider catalog. connections search returns provider ids in notAdded. An optional name selects another account of the same provider. Workspace admin only.",
    usage: "connection add <provider>",
    route: "workspace/connections/add",
    method: "POST",
    parameters: CatalogAdd.fields,
    admin: true,
  }),
  connection_mcp_add: defineOperation({
    name: "connection_mcp_add",
    description:
      "Add a custom MCP server to the workspace. credential chooses none, workspace, person, or both; everyone defaults to read. Workspace admin only.",
    usage: "connection mcp-add <name> <url>",
    route: "workspace/connections/add",
    method: "POST",
    parameters: {
      name: Schema.String,
      url: Schema.String,
      credential: CredentialOwner,
      everyone: Schema.optionalKey(Level),
      signIn: Schema.optionalKey(Schema.Literals(["oauth", "token"])),
      scopes: Schema.optionalKey(Schema.String),
      authorizeParams: Schema.optionalKey(Schema.String),
    },
    admin: true,
  }),
  connection_api_add: defineOperation({
    name: "connection_api_add",
    description:
      "Add an OpenAPI or GraphQL connection. OpenAPI needs spec; GraphQL needs url. auth is bearer, basic, header:<name>, or query:<name>. Workspace admin only.",
    usage: "connection api-add <name> <kind>",
    route: "workspace/connections/add",
    method: "POST",
    parameters: {
      name: Schema.String,
      kind: Schema.Literals(["openapi", "graphql"]),
      spec: Schema.optionalKey(Schema.String),
      url: Schema.optionalKey(Schema.String),
      credential: CredentialOwner,
      everyone: Schema.optionalKey(Level),
      auth: Schema.optionalKey(Schema.String),
      tags: Schema.optionalKey(Schema.Array(Schema.String)),
      signIn: Schema.optionalKey(Schema.Literals(["oauth", "token"])),
      scopes: Schema.optionalKey(Schema.String),
      authorizeParams: Schema.optionalKey(Schema.String),
    },
    admin: true,
  }),
  connection_remove: defineOperation({
    name: "connection_remove",
    description:
      "Remove a workspace connection, its credentials, app consents, and access settings. Workspace admin only.",
    usage: "connection remove <connection>",
    route: "workspace/connections/remove",
    method: "POST",
    parameters: named,
    body: ({ connection }) => ({ name: connection }),
    admin: true,
  }),
  connection_refresh: defineOperation({
    name: "connection_refresh",
    description:
      "Refresh a connection's tool list from its server or specification. Workspace admin only.",
    usage: "connection refresh <connection>",
    route: "workspace/connections/refresh",
    method: "POST",
    parameters: named,
    body: ({ connection }) => ({ name: connection }),
    admin: true,
  }),
  connection_workspace_connect: defineOperation({
    name: "connection_workspace_connect",
    description:
      "Connect a connection with the workspace's shared account (OAuth sign-in or shared API key). Opens OpenBelt's browser prompt via URL elicitation on supporting clients, or returns a link to open. Workspace admin only.",
    usage: "connection connect <connection>",
    route: "workspace/connections/<connection>/connect",
    method: "POST",
    parameters: { ...named, scope: Schema.optionalKey(Schema.String) },
    admin: true,
    workspace: true,
  }),
  connection_workspace_disconnect: defineOperation({
    name: "connection_workspace_disconnect",
    description: "Disconnect a connection's shared workspace credential. Workspace admin only.",
    usage: "connection disconnect <connection>",
    route: "workspace/connections/<connection>/token/clear",
    method: "POST",
    parameters: named,
    admin: true,
    workspace: true,
  }),
  connection_workspace_token_set: defineOperation({
    name: "connection_workspace_token_set",
    description:
      "Set a connection's shared workspace token. Omit token in agent chats to open OpenBelt's secure token prompt via URL elicitation; CLI callers pipe token on stdin. Workspace admin only.",
    usage: "connection token <connection> [token]",
    route: "workspace/connections/<connection>/token",
    method: "POST",
    parameters: { ...named, token: Schema.optionalKey(Schema.String) },
    inputMode: "raw-text",
    rawField: "token",
    admin: true,
    workspace: true,
  }),
  connection_client_set: defineOperation({
    name: "connection_client_set",
    description:
      "Set a connection's registered OAuth client id and optional client secret. The result gives its callback URL. Workspace admin only.",
    usage: "connection client <connection> <clientId>",
    route: "workspace/connections/<connection>/client",
    method: "POST",
    parameters: { ...named, clientId: Schema.String, secret: Schema.optionalKey(Schema.String) },
    admin: true,
  }),
  connection_icon_set: defineOperation({
    name: "connection_icon_set",
    description:
      "Set a connection's icon from a base64 image, at most 64 KB. type is its image MIME type. Workspace admin only.",
    usage: "connection icon set <connection>",
    route: "workspace/connections/<connection>/icon",
    method: "POST",
    parameters: { ...named, type: Schema.String, base64: Schema.String },
    admin: true,
  }),
  connection_icon_clear: defineOperation({
    name: "connection_icon_clear",
    description: "Reset a connection's icon. Workspace admin only.",
    usage: "connection icon clear <connection>",
    route: "workspace/connections/<connection>/icon/clear",
    method: "POST",
    parameters: named,
    admin: true,
  }),
  connection_limits_set: defineOperation({
    name: "connection_limits_set",
    description:
      "Set per-person and workspace-wide call rate limits for a connection, or pass null for both to clear limits. Workspace admin only.",
    usage: "connection limits <connection>",
    route: "workspace/connections/<connection>/limits",
    method: "POST",
    parameters: { ...named, ...ConnectionLimitsBody.fields },
    admin: true,
  }),
  connection_access_set: defineOperation({
    name: "connection_access_set",
    description:
      "Set workspace access to a connection for everyone, a group, or a person. who is everyone, group:<name>, or person:<email>. unset removes an exception. Workspace admin only.",
    usage: "connection access <connection>",
    route: "workspace/access",
    method: "POST",
    parameters: { ...named, who: Schema.String, level: policy },
    admin: true,
    workspace: true,
  }),
  connection_tool_policy_set: defineOperation({
    name: "connection_tool_policy_set",
    description:
      "Disable, enable, or classify a connection tool as read-only for the workspace. read and unread change its classification. Workspace admin only.",
    usage: "connection tool <connection> <tool>",
    route: "workspace/access/tool",
    method: "POST",
    parameters: {
      ...named,
      tool: Schema.String,
      change: Schema.Literals(["disable", "enable", "read", "unread"]),
    },
    admin: true,
    workspace: true,
  }),
  connection_access_requests: defineOperation({
    name: "connection_access_requests",
    description:
      "List people's pending requests for more connection access, grouped by connection and desired level. Workspace admin only.",
    usage: "connection requests",
    route: "workspace/access/asks",
    method: "GET",
    parameters: {},
    admin: true,
    readonly: true,
  }),
  connection_access_request_grant: defineOperation({
    name: "connection_access_request_grant",
    description:
      "Grant pending requests for a connection and level to one person, comma-separated people, or all pending requesters when neither is given. Workspace admin only.",
    usage: "connection request-grant <connection> <want>",
    route: "workspace/access/asks/grant",
    method: "POST",
    parameters: {
      ...named,
      want: requestedLevel,
      person: Schema.optionalKey(Schema.String),
      people: Schema.optionalKey(Schema.String),
    },
    admin: true,
  }),
  connection_access_request_close: defineOperation({
    name: "connection_access_request_close",
    description:
      "Close pending requests for a connection and level without granting access. Restrict to person or comma-separated people, or leave both out for all. Workspace admin only.",
    usage: "connection request-close <connection> <want>",
    route: "workspace/access/asks/close",
    method: "POST",
    parameters: {
      ...named,
      want: requestedLevel,
      person: Schema.optionalKey(Schema.String),
      people: Schema.optionalKey(Schema.String),
    },
    admin: true,
  }),
  connection_access_explain: defineOperation({
    name: "connection_access_explain",
    description:
      "Check a person's effective access and explain why they can or cannot use a connection tool, optionally through an app. as selects workspace or personal credentials for an agent call. Workspace admin only.",
    usage: "connection explain <person> <tool>",
    route: "workspace/explain",
    method: "POST",
    parameters: {
      person: Schema.String,
      tool: Schema.String,
      as: Schema.optionalKey(Schema.Literals(["workspace", "me"])),
      app: Schema.optionalKey(Schema.String),
    },
    admin: true,
    readonly: true,
  }),
  connection_workspace_signin_refresh: defineOperation({
    name: "connection_workspace_signin_refresh",
    description:
      "Refresh a shared workspace connection's OAuth credential now. Workspace admin only.",
    usage: "connection renew <connection>",
    route: "workspace/connections/<connection>/signin/refresh",
    method: "POST",
    parameters: named,
    admin: true,
    workspace: true,
  }),
} as const
