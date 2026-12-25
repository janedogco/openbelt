---
title: Workspace automation
description: Manage people, groups, connections, access policies, API tokens, app consent, and signed-in agents through MCP or the openbelt CLI.
group: Workspaces & connections
order: 3
---

# Manage a workspace

Use the same MCP connection or `openbelt` CLI sign-in you use for apps. `whoami()` returns your workspace, role, groups, and what this agent is permitted to do (access level, allowed apps, and workspace MCP URL). Search and CLI help list only operations your role can run; admins can manage workspace settings, while every member can manage their own connection preferences, API tokens, and app consent. Every call checks your live permissions.

## Find operations

Use `search({ query: "effective access" })` to find matching management operations with input schemas, or `search({ query: "" })` to list all operations available to you. Run any operation with `call({ tool: "<operation>", args: { ... } })`.

```sh
openbelt help
openbelt search effective access
```

## People and groups

Admins manage membership with `people_list`, `people_invite`, `people_remove`, and `people_role_set`. Check pending join requests with `workspace_join_requests` and invite a requester to admit them. Manage groups with `group_create`, `group_member_add`, `group_member_remove`, `group_list`, and `group_delete` (SCIM-synced groups change in the directory).

```sh
openbelt people invite ada@example.com
openbelt group create support
openbelt group add support ada@example.com
openbelt workspace joining invite
openbelt workspace rename acme-labs
```

The last admin cannot be removed or demoted. See [People & groups](./people.md) for joining modes, offboarding, renaming, and SCIM sync.

## Apps that embed other apps

By default, no app can embed another app in an `<iframe>` (`frame-ancestors`, [Who is viewing](./viewers.md)) to prevent clickjacking. For app-builder apps that need to render a live or preview app beside a chat UI, admins can allowlist up to 10 embedder apps with `workspace_embed_set` (`[]` resets to none; all processes pick up changes within 5 seconds):

```sh
openbelt workspace embed builder
```

During `check_app`, an embedded app loads only when both apps share the same preview environment.

## Make another workspace

Under email sign-in, any signed-in member can create a separate workspace (for example, for a client or side project) with `workspace_create`:

```sh
openbelt workspace create studio-lab
```

- You become the new workspace's first admin, and it starts invite-only.
- Your current MCP session stays attached to the original workspace. The response returns `workspace_url`, `mcp_url`, and a one-time non-expiring `token` acting as you in the new workspace. Send `Authorization: Bearer <token>` to `mcp_url` (adding it as an MCP server, or POSTing JSON-RPC `initialize` followed by `tools/call` with the returned `mcp-session-id`, as shown in `next`).
- Names use lowercase letters, digits, and single dashes (`"Studio Lab"` becomes `studio-lab`). Names held now or previously by another workspace are refused. Unclaimed trials must be claimed first.
- Limit: 5 new workspaces per person per hour. When Stripe billing is enabled, the Personal plan includes 1 free workspace; additional workspaces can start on Pro ($29/month) at `/start/new` or upgrade at `/admin/billing`.

## Connections and access

Search with `connections` before adding a service. Admins add connections using `connection_add` (catalog), `connection_mcp_add` (custom MCP URL), or `connection_api_add` (OpenAPI or GraphQL), and inspect them without secrets via `connection_admin_info`:

```sh
openbelt connection add github
openbelt connection info github --workspace
openbelt connection access github --workspace --who group:support --level read
openbelt connection access github --level read
```

- **Personal vs. workspace scope.** Personal settings are the default (`connection_preferences_set`, `connection_tool_preferences_set`). Workspace policy sets the ceiling and requires an admin (`connection_access_set`, `connection_tool_policy_set`) with an explicit `who` target (`person:<email>`, `group:<name>`, or `everyone`). The CLI selects workspace-scoped tools via `--workspace`; an unavailable workspace operation is refused rather than silently falling back to personal settings.
- **Access requests and audits.** Members ask for higher access with `connection_access_request`. Admins inspect requests with `connection_access_requests`, resolve them with `connection_access_request_grant` or `connection_access_request_close`, diagnose effective access with `connection_access_explain`, and inspect recent tool calls with `workspace_activity`. Pending requests include scoped `nextActions`; prefer granting the named person rather than widening `everyone` access.
- **Credentials.** `connection_connect` (or `connection_workspace_connect` for admins) returns an OAuth link for the user to open in a browser; re-read the connection to confirm completion. For token-based services, pipe tokens into `openbelt connection token <connection>` (add `--workspace` for a shared token) rather than pasting secrets in chat.

See [Connections](./connections.md) for credential ownership and how policy levels combine.

## Tokens, consent and agent sign-outs

- **API tokens.** `token_create` mints an API token acting as you, returned once alongside this workspace's `/mcp` URL (never the base host's shared `/mcp` URL). `token_list` lists ids, expiries, last use, and access; `token_revoke` revokes your own token. Admins inspect and revoke any workspace token with `workspace_token_list` and `workspace_token_revoke` (`--workspace` in the CLI).
- **App consent.** `connection_consent_list` shows allowed apps and pending requests; `connection_consent_grant`, `connection_consent_revoke`, and `connection_consent_dismiss` manage your own consent (admins never grant consent on another person's behalf).
- **OAuth agents.** `agent_signins` lists agents signed in as you via OAuth, and `agent_signout` revokes an OAuth grant (access and refresh tokens).

### What an agent can do, and which apps

Every OAuth agent sign-in and API token carries two scopes chosen at consent time or later in **Settings > Agents**: an **access level** and an **app scope**. Both default to full access.

| Level   | Label               | Permissions                                                                                                                                          |
| ------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `look`  | Read only           | Inspect apps, code, and data. No mutations.                                                                                                          |
| `draft` | Write (drafts only) | Create and edit preview environments only. Live apps stay untouched.                                                                                 |
| `live`  | Write               | Deploy and promote live, mutate live data, run functions and `execute`, call connections.                                                            |
| `all`   | Everything          | Manage secrets, webhooks, people, connections, and agents, and deploy versions that expand `network`, `uses`, page `tools`, `webhooks`, or `public`. |

Only `all` grants workspace admin capabilities or agent management.

App scope is `"every"` (all accessible apps including future ones), `"yours"` (apps you own including future ones), or an explicit list of app names. Outside its scope, an agent cannot see, check, deploy, or edit other apps, and apps it deploys have cross-app `db.app("<other>")` reads refused (`403`) until redeployed by an unrestricted agent. Scoped-app agents are never workspace admins and cannot create workspaces.

Manage scopes via `token_create` (`apps`, `level`, bounded by the caller's own scope), `token_apps_set`, `token_level_set`, `agent_apps_set`, and `agent_level_set`.

### Which connections a sign-in may use

Each OAuth sign-in and API token follows its access level for connections (`live` and `all` can call all your accessible connections; `look` and `draft` call none) until customized on its **Settings > Agents** page. Per connection, choose **Off**, **Read only**, **Read and edit**, or **Custom** (per-tool toggles). Changes apply immediately and stay bounded by your personal and workspace access levels. Function calls triggered by an agent are not restricted by the agent's or token's per-connection filter.

```sh
openbelt token create --label laptop --days 30
openbelt token list
openbelt token revoke <id>
openbelt connection consent list
openbelt agent list
openbelt agent signout <id>
```

Admins manage directory sync with `scim_status`, `scim_token_create`, and `scim_token_revoke`. Operator tokens (`OPENBELT_ADMIN_TOKEN`) are never needed for workspace management.

## Reference: every operation

Generated from `apps/platform/src/objects/mcp/management.ts`:

<!-- generated:management-ops:start -->

| Operation                             | Summary                                                                                                                                                         |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_apps_set`                      | Set which apps one of your signed-in agents (by grant id from agent_signins) may use: "every", "yours" (the apps you own, and each one you make later) or a...  |
| `agent_connection_set`                | Set what one of your signed-in agents or API tokens (by grant id from agent_signins or token id from token_list) may do on a connection: "off", "read"...       |
| `agent_level_set`                     | Set what one of your signed-in agents (by grant id from agent_signins) can do: "look" (Read only), "draft" (Write (drafts only)), "live" (Write) or "all"...    |
| `agent_signins`                       | List agents signed in as you with OAuth, including their grant ids and last use.                                                                                |
| `agent_signout`                       | Sign out one of your OAuth agents by grant id from agent_signins.                                                                                               |
| `agent_tool_set`                      | Turn one connection tool on or off for one of your signed-in agents or API tokens (by grant id from agent_signins or token id from token_list).                 |
| `agent_tools_set`                     | Turn every read or every edit tool of a connection on or off at once for one of your signed-in agents or API tokens (by grant id from agent_signins or token... |
| `ai_disconnect`                       | Disconnect your personal AI provider credentials.                                                                                                               |
| `ai_key_set`                          | Get the browser link and CLI command to save a personal BYOK AI provider API key (openai, anthropic, gemini, opencode, or custom).                              |
| `ai_openrouter_connect`               | Start connecting your personal OpenRouter account via OAuth PKCE.                                                                                               |
| `ai_status`                           | Inspect your personal AI provider configuration and effective AI source (personal, workspace, server, or none), without ever returning raw API keys.            |
| `ai_workspace_disconnect`             | Disconnect the workspace-shared AI provider credentials.                                                                                                        |
| `ai_workspace_key_set`                | Get the browser link and CLI command to save a workspace-shared BYOK AI provider API key (openai, anthropic, gemini, opencode, or custom).                      |
| `ai_workspace_openrouter_connect`     | Start connecting a workspace-shared OpenRouter account via OAuth PKCE.                                                                                          |
| `ai_workspace_status`                 | Inspect the workspace-shared AI provider configuration (provider, label, model, and credit summary, never raw API keys).                                        |
| `app_collection`                      | Put an app in one of your collections on Apps, or take it out, by the collection's name.                                                                        |
| `app_device`                          | Save or remove an app in your workspace device lists.                                                                                                           |
| `app_purge`                           | Permanently delete an app currently in Trash right away instead of waiting 30 days.                                                                             |
| `app_restore`                         | Restore a recently deleted app from Trash (within 30 days of deletion), bringing back its URL, versions, data, files, and schedules.                            |
| `app_trash`                           | List recently deleted apps in Trash (kept for 30 days before permanent deletion) that you can restore with app_restore or permanently purge with app_purge.     |
| `app_visibility`                      | Set who in the workspace can view an app: private (owner and workspace admins only) or workspace (every member).                                                |
| `automation_ask`                      | Ask your personal model to draft an automation from a message.                                                                                                  |
| `automation_retry`                    | Retry the latest failed run using its updated timestamp from automations_list.                                                                                  |
| `automation_run`                      | Queue one extra run of an active scheduled agent without changing its schedule.                                                                                 |
| `automation_save`                     | Save a schedule by ID (lowercase alphanumeric, letter first, 21 max).                                                                                           |
| `automation_set_paused`               | Pause or resume an automation by ID.                                                                                                                            |
| `automations_list`                    | List your automations, instructions, pause state and recent runs.                                                                                               |
| `connection_access_explain`           | Check a person's effective access and explain why they can or cannot use a connection tool, optionally through an app.                                          |
| `connection_access_request`           | Ask workspace admins for read or all access to a connection.                                                                                                    |
| `connection_access_request_cancel`    | Withdraw your pending request for more access to a connection.                                                                                                  |
| `connection_access_request_close`     | Close pending requests for a connection and level without granting access.                                                                                      |
| `connection_access_request_grant`     | Grant pending requests for a connection and level to one person, comma-separated people, or all pending requesters when neither is given.                       |
| `connection_access_requests`          | List people's pending requests for more connection access, grouped by connection and desired level.                                                             |
| `connection_access_set`               | Set workspace access to a connection for everyone, a group, or a person.                                                                                        |
| `connection_add`                      | Add a connection from OpenBelt's provider catalog.                                                                                                              |
| `connection_admin_info`               | Inspect a connection's workspace configuration and access policy.                                                                                               |
| `connection_admin_list`               | List all configured workspace connections and their setup, access policies, and credential status.                                                              |
| `connection_api_add`                  | Add an OpenAPI or GraphQL connection.                                                                                                                           |
| `connection_client_set`               | Set a connection's registered OAuth client id and optional client secret.                                                                                       |
| `connection_connect`                  | Connect a connection with your own account (OAuth sign-in or personal API token).                                                                               |
| `connection_consent_dismiss`          | Dismiss an app's pending request to use your personal connection.                                                                                               |
| `connection_consent_grant`            | Allow an app to use your personal connection, as you, for its exact viewer-bound tools.                                                                         |
| `connection_consent_list`             | List the apps you allowed to use your personal connections, the exact tools allowed, and pending requests from apps.                                            |
| `connection_consent_revoke`           | Revoke an app's use of your personal connection.                                                                                                                |
| `connection_disconnect`               | Disconnect your account from a connection, clearing its credential.                                                                                             |
| `connection_icon_clear`               | Reset a connection's icon.                                                                                                                                      |
| `connection_icon_set`                 | Set a connection's icon from a base64 image, at most 64 KB.                                                                                                     |
| `connection_limits_set`               | Set per-person and workspace-wide call rate limits for a connection, or pass null for both to clear limits.                                                     |
| `connection_mcp_add`                  | Add a custom MCP server to the workspace.                                                                                                                       |
| `connection_preferences_set`          | Restrict a connection for yourself to none, read, or all the tools your workspace grants you.                                                                   |
| `connection_refresh`                  | Refresh a connection's tool list from its server or specification.                                                                                              |
| `connection_remove`                   | Remove a workspace connection, its credentials, app consents, and access settings.                                                                              |
| `connection_signin_refresh`           | Refresh your connection's OAuth credential now, without changing its account.                                                                                   |
| `connection_token_set`                | Set your personal token for a connection.                                                                                                                       |
| `connection_tool_policy_set`          | Disable, enable, or classify a connection tool as read-only for the workspace.                                                                                  |
| `connection_tool_preferences_set`     | Turn one connection tool on or off for yourself, within your workspace access.                                                                                  |
| `connection_workspace_connect`        | Connect a connection with the workspace's shared account (OAuth sign-in or shared API key).                                                                     |
| `connection_workspace_disconnect`     | Disconnect a connection's shared workspace credential.                                                                                                          |
| `connection_workspace_signin_refresh` | Refresh a shared workspace connection's OAuth credential now.                                                                                                   |
| `connection_workspace_token_set`      | Set a connection's shared workspace token.                                                                                                                      |
| `group_create`                        | Create a workspace group.                                                                                                                                       |
| `group_delete`                        | Delete a workspace-managed group and its access levels.                                                                                                         |
| `group_icon_set`                      | Set a workspace group's icon by icon name, or pass null to reset it to the default icon picked from its name.                                                   |
| `group_list`                          | List workspace groups and their members.                                                                                                                        |
| `group_member_add`                    | Add a workspace person to a workspace-managed group.                                                                                                            |
| `group_member_remove`                 | Remove a person from a workspace-managed group.                                                                                                                 |
| `owner_schedule_revoke`               | Revoke an active owner-authorized personal schedule grant so it stops running with the owner's personal tokens.                                                 |
| `owner_schedule_status`               | Inspect an app's owner-authorized schedules (active grants, whether approval is needed, and the browser approval URL).                                          |
| `people_invite`                       | Invite someone into this workspace, or restore a removed person.                                                                                                |
| `people_list`                         | List workspace people, roles, status, groups, and the joining policy.                                                                                           |
| `people_remove`                       | Remove someone from the workspace, revoking their credentials and closing their app pages.                                                                      |
| `people_role_set`                     | Set a person's workspace role to admin or member.                                                                                                               |
| `scim_status`                         | List directory-sync tokens and recent provisioning requests.                                                                                                    |
| `scim_token_create`                   | Create a SCIM directory-sync token, returned once.                                                                                                              |
| `scim_token_revoke`                   | Revoke a directory-sync token by id from scim_status.                                                                                                           |
| `token_apps_set`                      | Set which apps one of your API tokens (by id from token_list) may use: "every", "yours" (the apps you own, and each one you make later) or a list of names.     |
| `token_create`                        | Create an API token acting as you in this workspace.                                                                                                            |
| `token_level_set`                     | Set what one of your API tokens (by id from token_list) can do: "look" (Read only), "draft" (Write (drafts only)), "live" (Write) or "all" (Everything).        |
| `token_list`                          | List your API tokens by id, expiry, last use, and access; token values are never returned.                                                                      |
| `token_revoke`                        | Revoke one of your API tokens by id from token_list.                                                                                                            |
| `workspace_activity`                  | Inspect recent platform-tool and connection-tool activity, filtered by person, app, tool, connection, or outcome.                                               |
| `workspace_billing`                   | Inspect the workspace's billing plan, status, plan limits, and current usage.                                                                                   |
| `workspace_billing_checkout`          | Start a Stripe checkout session to upgrade the workspace to a paid plan.                                                                                        |
| `workspace_billing_portal`            | Create a Stripe billing portal session URL to manage the workspace's subscription and payment method.                                                           |
| `workspace_create`                    | Create a new workspace with you as its first admin, invite-only.                                                                                                |
| `workspace_embed_get`                 | List the workspace apps allowed to embed other workspace apps in a frame.                                                                                       |
| `workspace_embed_set`                 | Set which of the workspace's apps may embed its other apps in a frame (an app builder showing the app it builds, live or in a preview environment).             |
| `workspace_icon_clear`                | Remove the workspace's icon: its first letter shows instead.                                                                                                    |
| `workspace_icon_set`                  | Set the workspace's icon, shown beside its name in the top bar, from a base64 image, at most 64 KB.                                                             |
| `workspace_join_requests`             | List people waiting to join this workspace.                                                                                                                     |
| `workspace_joining_set`               | Set whether the workspace accepts anyone who can sign in or only invited people.                                                                                |
| `workspace_rename`                    | Rename the workspace and its hosts.                                                                                                                             |
| `workspace_token_list`                | List API tokens across the workspace, without token values.                                                                                                     |
| `workspace_token_revoke`              | Revoke any API token in the workspace by id.                                                                                                                    |

<!-- generated:management-ops:end -->
