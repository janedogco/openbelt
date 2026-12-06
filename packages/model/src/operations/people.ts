import * as Schema from "effect/Schema"
import { AgentApps, AgentLevel } from "../agents.ts"
import { Email, GroupIcon } from "../people.ts"
import { defineOperation } from "./spec.ts"

const role = Schema.Literals(["admin", "member"])

export const PEOPLE_OPERATIONS = {
  token_list: defineOperation({
    name: "token_list",
    description:
      "List your API tokens by id, expiry, last use, and access; token values are never returned.",
    usage: "token list",
    route: "me/tokens",
    method: "GET",
    parameters: {},
    readonly: true,
  }),
  token_create: defineOperation({
    name: "token_create",
    description:
      'Create an API token acting as you in this workspace. Its value is returned once with mcp_url, the only address that accepts it (this workspace\'s host, not the base host\'s one MCP address); keep both in a credential store. Without days it does not expire. apps: "every" (the default), "yours" (the apps you own, and each one you make later) or a list of names; an agent using it can\'t see, open, make or change any other. level, what it can do: "look" (Read only), "draft" (Write (drafts only)), "live" (Write), "all" (Everything, the default). A token gets no more apps or level than the agent that makes it.',
    usage: "token create",
    route: "me/tokens/create",
    method: "POST",
    parameters: {
      label: Schema.optionalKey(Schema.String),
      days: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))),
      apps: Schema.optionalKey(AgentApps),
      level: Schema.optionalKey(AgentLevel),
    },
  }),
  token_apps_set: defineOperation({
    name: "token_apps_set",
    description:
      'Set which apps one of your API tokens (by id from token_list) may use: "every", "yours" (the apps you own, and each one you make later) or a list of names. It takes effect on its next request.',
    usage: "token apps <id> <apps...>",
    route: "me/tokens/apps",
    method: "POST",
    parameters: { id: Schema.String, apps: AgentApps },
  }),
  token_level_set: defineOperation({
    name: "token_level_set",
    description:
      'Set what one of your API tokens (by id from token_list) can do: "look" (Read only), "draft" (Write (drafts only)), "live" (Write) or "all" (Everything). It takes effect on its next request. Only an agent at Everything changes it; a person does it in Settings, Agents.',
    usage: "token level <id> <level>",
    route: "me/tokens/level",
    method: "POST",
    parameters: { id: Schema.String, level: AgentLevel },
  }),
  token_revoke: defineOperation({
    name: "token_revoke",
    description:
      "Revoke one of your API tokens by id from token_list. Requests using it stop working immediately.",
    usage: "token revoke <id>",
    route: "me/tokens/revoke",
    method: "POST",
    parameters: { id: Schema.String },
  }),
  agent_signins: defineOperation({
    name: "agent_signins",
    description: "List agents signed in as you with OAuth, including their grant ids and last use.",
    usage: "agent list",
    route: "me/signins",
    method: "GET",
    parameters: {},
    readonly: true,
  }),
  agent_apps_set: defineOperation({
    name: "agent_apps_set",
    description:
      'Set which apps one of your signed-in agents (by grant id from agent_signins) may use: "every", "yours" (the apps you own, and each one you make later) or a list of names. Its next sign-in keeps the same apps.',
    usage: "agent apps <id> <apps...>",
    route: "me/signins/apps",
    method: "POST",
    parameters: { id: Schema.String, apps: AgentApps },
  }),
  agent_level_set: defineOperation({
    name: "agent_level_set",
    description:
      'Set what one of your signed-in agents (by grant id from agent_signins) can do: "look" (Read only), "draft" (Write (drafts only)), "live" (Write) or "all" (Everything). Its next sign-in keeps the same. Only an agent at Everything changes it; a person does it in Settings, Agents.',
    usage: "agent level <id> <level>",
    route: "me/signins/level",
    method: "POST",
    parameters: { id: Schema.String, level: AgentLevel },
  }),
  agent_connection_set: defineOperation({
    name: "agent_connection_set",
    description:
      'Set what one of your signed-in agents or API tokens (by grant id from agent_signins or token id from token_list) may do on a connection: "off", "read" (read-only tools), "all" (read and edit), or "custom" (start from its current tools to toggle individually). Only an agent at Everything changes it.',
    usage: "agent connection <id> <connection> <choice>",
    route: "me/signins/connection",
    method: "POST",
    parameters: {
      id: Schema.String,
      connection: Schema.String,
      choice: Schema.Literals(["off", "read", "all", "custom"]),
    },
  }),
  agent_tool_set: defineOperation({
    name: "agent_tool_set",
    description:
      'Turn one connection tool on or off for one of your signed-in agents or API tokens (by grant id from agent_signins or token id from token_list). Pass the bare tool name without the connection prefix; the grant settles to "read" or "all" when the resulting set matches. Only an agent at Everything changes it.',
    usage: "agent tool <id> <connection> <tool>",
    route: "me/signins/tool",
    method: "POST",
    parameters: {
      id: Schema.String,
      connection: Schema.String,
      tool: Schema.String,
      on: Schema.Boolean,
    },
  }),
  agent_tools_set: defineOperation({
    name: "agent_tools_set",
    description:
      "Turn every read or every edit tool of a connection on or off at once for one of your signed-in agents or API tokens (by grant id from agent_signins or token id from token_list). Only an agent at Everything changes it.",
    usage: "agent tools <id> <connection> <group>",
    route: "me/signins/tools",
    method: "POST",
    parameters: {
      id: Schema.String,
      connection: Schema.String,
      group: Schema.Literals(["read", "edit"]),
      on: Schema.Boolean,
    },
  }),
  agent_signout: defineOperation({
    name: "agent_signout",
    description:
      "Sign out one of your OAuth agents by grant id from agent_signins. Its access and refresh tokens are revoked.",
    usage: "agent signout <id>",
    route: "me/signins/revoke",
    method: "POST",
    parameters: { id: Schema.String },
  }),
  people_list: defineOperation({
    name: "people_list",
    description:
      "List workspace people, roles, status, groups, and the joining policy. Workspace admin only.",
    usage: "people list",
    route: "workspace/people",
    method: "GET",
    parameters: {},
    admin: true,
    readonly: true,
  }),
  people_invite: defineOperation({
    name: "people_invite",
    description:
      "Invite someone into this workspace, or restore a removed person. Workspace admin only; role defaults to member.",
    usage: "people invite <email>",
    route: "workspace/people/invite",
    method: "POST",
    parameters: {
      email: Email,
      name: Schema.optionalKey(Schema.String),
      role: Schema.optionalKey(role),
    },
    admin: true,
  }),
  people_remove: defineOperation({
    name: "people_remove",
    description:
      "Remove someone from the workspace, revoking their credentials and closing their app pages. Workspace admin only; the last admin cannot be removed.",
    usage: "people remove <person>",
    route: "workspace/people/remove",
    method: "POST",
    parameters: { person: Schema.String },
    admin: true,
  }),
  people_role_set: defineOperation({
    name: "people_role_set",
    description:
      "Set a person's workspace role to admin or member. Workspace admin only; the last admin cannot be demoted.",
    usage: "people role <person> <role>",
    route: "workspace/people/role",
    method: "POST",
    parameters: { person: Schema.String, role },
    admin: true,
  }),
  group_list: defineOperation({
    name: "group_list",
    description: "List workspace groups and their members. Workspace admin only.",
    usage: "group list",
    route: "workspace/groups",
    method: "GET",
    parameters: {},
    admin: true,
    readonly: true,
  }),
  group_create: defineOperation({
    name: "group_create",
    description:
      "Create a workspace group. Workspace admin only; use lowercase letters, digits, and dashes.",
    usage: "group create <name>",
    route: "workspace/groups/create",
    method: "POST",
    parameters: { name: Schema.String },
    admin: true,
  }),
  group_icon_set: defineOperation({
    name: "group_icon_set",
    description:
      "Set a workspace group's icon by icon name, or pass null to reset it to the default icon picked from its name. Workspace admin only.",
    usage: "group icon <name> <icon>",
    route: "workspace/groups/icon",
    method: "POST",
    parameters: {
      name: Schema.String,
      icon: Schema.NullOr(Schema.Union([GroupIcon, Schema.Literal("")])),
    },
    admin: true,
  }),
  group_delete: defineOperation({
    name: "group_delete",
    description:
      "Delete a workspace-managed group and its access levels. Directory-synced groups must be changed in the directory. Workspace admin only.",
    usage: "group delete <name>",
    route: "workspace/groups/delete",
    method: "POST",
    parameters: { name: Schema.String },
    admin: true,
  }),
  group_member_add: defineOperation({
    name: "group_member_add",
    description: "Add a workspace person to a workspace-managed group. Workspace admin only.",
    usage: "group add <group> <person>",
    route: "workspace/groups/add",
    method: "POST",
    parameters: { group: Schema.String, person: Schema.String },
    admin: true,
  }),
  group_member_remove: defineOperation({
    name: "group_member_remove",
    description: "Remove a person from a workspace-managed group. Workspace admin only.",
    usage: "group remove <group> <person>",
    route: "workspace/groups/remove",
    method: "POST",
    parameters: { group: Schema.String, person: Schema.String },
    admin: true,
  }),
  workspace_token_list: defineOperation({
    name: "workspace_token_list",
    description:
      "List API tokens across the workspace, without token values. Workspace admin only.",
    usage: "token list",
    route: "workspace/tokens",
    method: "GET",
    parameters: {},
    admin: true,
    workspace: true,
    readonly: true,
  }),
  workspace_token_revoke: defineOperation({
    name: "workspace_token_revoke",
    description: "Revoke any API token in the workspace by id. Workspace admin only.",
    usage: "token revoke <id>",
    route: "workspace/tokens/revoke",
    method: "POST",
    parameters: { id: Schema.String },
    admin: true,
    workspace: true,
  }),
  scim_status: defineOperation({
    name: "scim_status",
    description:
      "List directory-sync tokens and recent provisioning requests. Workspace admin only.",
    usage: "scim status",
    route: "workspace/scim",
    method: "GET",
    parameters: {},
    admin: true,
    readonly: true,
  }),
  scim_token_create: defineOperation({
    name: "scim_token_create",
    description: "Create a SCIM directory-sync token, returned once. Workspace admin only.",
    usage: "scim token create",
    route: "workspace/scim/token",
    method: "POST",
    parameters: { label: Schema.optionalKey(Schema.String) },
    admin: true,
  }),
  scim_token_revoke: defineOperation({
    name: "scim_token_revoke",
    description: "Revoke a directory-sync token by id from scim_status. Workspace admin only.",
    usage: "scim token revoke <id>",
    route: "workspace/scim/revoke",
    method: "POST",
    parameters: { id: Schema.String },
    admin: true,
  }),
} as const
