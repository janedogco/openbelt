---
title: People & groups
description: Manage workspace members, roles, groups, invite-only access, offboarding, workspace renames, and SCIM 2.0 directory sync.
group: Workspaces & connections
order: 2
---

# People & groups

Agents and scripts can manage everything on this page through MCP or the `openbelt` CLI; see [Workspace automation](./workspace.md). Admin operations appear only for workspace admins.

A workspace tracks every person who belongs to it with a permanent id (`p_3f9c0a1b2c3d4e5f`), lowercased email, display name, role (`admin` or `member`), and status (`invited`, `active`, or `removed`). The sign-in layer (email codes, OIDC, or Tailscale) proves identity; the workspace decides access. Document `author` fields store the person's email.

## Who can do what

| Role                                  | Permissions                                                                                                                                                                                                                                  |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Member**                            | Open workspace apps (except private apps), run `whoami`, manage their own API tokens, OAuth agent sign-ins, and personal connection settings/credentials.                                                                                    |
| **App owner**                         | Everything a member can do, plus on apps they own: deploy, read logs and function runs, write data past [rules](./rules.md#mcp-writes), change visibility, and delete the app.                                                               |
| **Workspace admin**                   | Everything an app owner can do on every app, plus invite/remove people, change roles, toggle joining mode, manage groups and [connections](./connections.md), revoke anyone's tokens, set SCIM sync, rename the workspace, and set its icon. |
| **Operator (`OPENBELT_ADMIN_TOKEN`)** | Mint API tokens for any email (`/_ops/tokens`) and bootstrap workspace admins (`/_ops/workspace-admins`).                                                                                                                                    |

Agents act with the exact permissions of their owner (never more). A workspace's last admin cannot be demoted or removed until another admin is appointed.

## Joining: open or invite-only

| Mode                                                       | Behavior                                                                                                                                                                                                       |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open` (default on self-hosted)                            | Anyone admitted by your sign-in mode becomes an active member on first visit.                                                                                                                                  |
| `invite` (default for workspaces created on the base host) | Only invited people can enter. Uninvited visitors get a `403` page naming workspace admins (with an option to request access), and SDK calls receive `{"code":"not_member"}`. Signed-out visitors are refused. |

Both modes apply across the workspace host and all app hosts, for pages and data alike. Removed members are refused under both modes. `check_app`'s browser authenticates with a short-lived signed session cookie (`__Host-openbelt_session`, 15 min) so preview checks still run under invite-only workspaces.

Under email sign-in, people with the same company email domain (excluding consumer mail like `gmail.com`) see invite-only workspaces under **Other workspaces** with an **Ask** button. Requests appear for admins on **Settings > People** until approved with **Invite**.

## Removing someone

Removing a member (`people_remove` or **Settings > People**) takes effect immediately across the workspace:

- Revokes all of their API tokens and signs out their OAuth agents (the next MCP call returns `401`).
- Refuses all page and data requests with a notice showing who removed them and when.
- Closes their open app WebSockets (`4403`), triggering the SDK to reload onto the removal notice.
- Removes them from all groups and deletes their personal [connection](./connections.md) credentials.

Inviting the same email again restores membership, while previously revoked tokens remain revoked.

## Renaming the workspace

Admins can rename a workspace in **Settings > General**, via `workspace_rename`, or with `openbelt workspace rename <new-name>`. The workspace host updates to `<new-name>.<domain>` and apps to `<app>--<new-name>.<domain>`. Internally, the workspace keeps its original immutable id, so no data moves.

- **Old hosts keep working permanently.** Browser page loads on an old host return `308` to the new host. API calls, `/mcp`, OAuth callbacks, app data, WebSockets, functions, and webhooks continue serving transparently without reconfiguring agents or CLIs.
- **Name reservation and limits.** Every name a workspace has ever held (up to 10 names total) stays reserved so another workspace cannot claim it. You can rename back to one of your own prior names.
- **Constraints.** Unclaimed trial workspaces cannot be renamed (`403`). Colliding names or an 11th name return `409`. Under `OPENBELT_SIGNIN=email`, members sign in once on the new host because session cookies are host-scoped. In multi-process deployments (`OPENBELT_PROCESSES > 1`), other workers pick up renames within 2 seconds.

## The workspace's icon

Admins can upload a workspace icon on **Settings > General** (browsers resize raster images to 256x256; SVGs up to 64 KB upload as-is) or via `workspace_icon_set` / `workspace_icon_clear` (PNG, JPEG, GIF, WebP, SVG, or ICO up to 64 KB). The workspace switcher displays the icon (served at `/_icon` to signed-in members) or falls back to the workspace's initial letter.

## Groups

Groups are named lists of workspace members (1 to 40 lowercase letters, digits, and dashes, such as `support`) used to assign [connection](./connections.md) access levels.

- `source: "openbelt"` groups are managed inside OpenBelt.
- `source: "scim"` groups are managed by your identity directory; their membership is read-only in OpenBelt, while connection access levels remain editable here.
- Each group automatically picks a Lucide icon from its name (`packages/model/src/group-icons.ts`, defaulting to `users`), which admins can override even on directory-synced groups.

## In Settings

Workspace admins manage members and groups at `<workspace host>/settings`:

- **People (`/admin/people`):** member list, invite form (email + role), pending join requests, joining policy, and workspace name.
- **Person detail (`/admin/people/<email>`):** role, group memberships, per-connection effective access and exceptions, active API tokens, recent calls, and removal.
- **Groups (`/admin/groups` and `/admin/groups/<name>`):** group list, icon picker, paginated searchable member list (bulk-add by search or pasted emails), per-connection access levels (highlighting individual member exceptions), and deletion (which also removes that group's access levels).
- **View as...** (under **You** in the settings sidebar): preview the workspace, apps, and Connections page exactly as another member, **Everyone**, or a hypothetical member of any group sees it. All mutations are blocked while previewing.

## Sync with a directory (SCIM)

Connect Okta, Microsoft Entra ID, authentik, or any SCIM 2.0 provider to `https://<workspace host>/scim/v2` for automated provisioning and **instant offboarding**. Deactivating a user in your directory immediately revokes their API tokens, signs out their OAuth agents, closes active app tabs, and removes them from groups, instead of waiting for session expiry.

SCIM handles lifecycle and groups, while sign-in (`OPENBELT_SIGNIN=email` with `OPENBELT_SSO_*` or a Tailscale front door) handles authentication; both match on the user's email (`userName`).

### Setup

1. Open **Settings > People > Sync** (or run `openbelt scim token create --label okta`) to mint a SCIM bearer token (shown once).
2. In your directory, configure a SCIM 2.0 app with base URL `https://<workspace host>/scim/v2`, Bearer token authentication, and `userName` mapped to the person's email.
3. Enable push for user creation, updates, deactivation, and the groups you want synced. Ensure `/scim/v2` is reachable from your directory provider.

### Sync behavior

- **Users.** Provisioned users start as `invited` members (admitting them automatically into invite-only workspaces). `active: false` or `DELETE` removes them identically to `people_remove`. `active: true` reactivates a directory-deactivated user (old tokens stay revoked), but returns `409` if an OpenBelt admin manually removed them. `userName` cannot change; provision new emails as new users.
- **Roles.** SCIM never promotes admins, and returns `409` if asked to deactivate the workspace's last admin.
- **Groups.** Pushed display names slugify into OpenBelt group names (`Support Team` becomes `support-team`). Colliding with an OpenBelt-created group returns `409`; renaming a synced group returns `400` because access policies reference group names. Group PATCH updates are atomic.
- **Troubleshooting.** OpenBelt retains the last 200 SCIM requests (with trace ids in `x-openbelt-trace`) on **Settings > People > Sync** and in `scim_status`.

| SCIM / admin route                                               | Notes                                                                                      |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `GET`/`POST /scim/v2/Users`                                      | Supports `?filter=userName eq "..."` (`id`, `externalId`), `startIndex`, `count` (max 200) |
| `GET`/`PUT`/`PATCH`/`DELETE /scim/v2/Users/<id>`                 | `<id>` is the person id (`p_...`)                                                          |
| `GET`/`POST /scim/v2/Groups`                                     | Directory-managed groups (`source: scim`)                                                  |
| `GET`/`PUT`/`PATCH`/`DELETE /scim/v2/Groups/<id>`                | `<id>` is the group slug                                                                   |
| `GET /scim/v2/ServiceProviderConfig`, `/ResourceTypes`           | Declares PATCH and filter support                                                          |
| `GET /_workspace/scim`, `POST /_workspace/scim/token`, `/revoke` | Admin inspection and SCIM token management                                                 |

## Tokens

API tokens belong to one person in one workspace ([MCP](./mcp.md#tokens)). Each token has an id (`t_1a2b3c4d5e6f`) for listing and revocation; its secret value is shown once on creation. Members manage their tokens and OAuth agent sign-ins on **Settings > Agents** (`<workspace host>/agents`) and their connection credentials on **Connections** (`<workspace host>/connections`, [Connections](./connections.md#your-settings)).

## Self-hosted CLI

On a self-hosted server, the [`openbelt` CLI](./cli.md) runs every workspace admin operation without prompts. Sign in once with an API token ([MCP](./mcp.md#tokens)); a server in local mode prints one with `openbelt-server token`:

```sh
openbelt login https://acme.example.com --token "$OPENBELT_TOKEN"
openbelt whoami
openbelt people list
openbelt people invite dave@acme.com --role member
openbelt people remove dave@acme.com
openbelt people role dave@acme.com admin
openbelt workspace joining invite
openbelt workspace rename acme-labs
openbelt group create support
openbelt group add support dave@acme.com
openbelt token create --label laptop --days 30
openbelt token list --workspace
openbelt token revoke t_1a2b3c4d5e6f --workspace
openbelt scim token create --label okta
openbelt scim status
```

`openbelt group add` takes one person per call. The operator's route has no CLI command; call it on the server itself with `OPENBELT_ADMIN_TOKEN` ([Self-hosting](./running.md#sign-in-and-access)):

```sh
curl -X POST http://127.0.0.1:1337/_ops/workspace-admins \
  -H "Host: acme.example.com" -H "Authorization: Bearer $OPENBELT_ADMIN_TOKEN" \
  -H "content-type: application/json" -d '{"email": "ada@acme.com"}'
```

## HTTP

All routes below run on the workspace host (`<workspace>.<domain>`) with `Authorization: Bearer <token>` and JSON bodies for `POST`. Browser cookies, `Origin`, and `Sec-Fetch-Mode` headers are rejected with `401`.

| Route                                       | Who      | Body                                                                 |
| ------------------------------------------- | -------- | -------------------------------------------------------------------- |
| `GET /_me/whoami`                           | Anyone   |                                                                      |
| `GET /_me/tokens`                           | Anyone   |                                                                      |
| `POST /_me/tokens/create`                   | Anyone   | `{"label":"laptop","days":30}`                                       |
| `POST /_me/tokens/revoke`                   | Anyone   | `{"id":"t_..."}`                                                     |
| `GET /_workspace/people`                    | Admin    |                                                                      |
| `POST /_workspace/people/invite`            | Admin    | `{"email":"dave@acme.com","name":"Dave","role":"member"}`            |
| `POST /_workspace/people/remove`            | Admin    | `{"person":"dave@acme.com"}` (or id)                                 |
| `POST /_workspace/people/role`              | Admin    | `{"person":"dave@acme.com","role":"admin"}`                          |
| `GET`/`POST /_workspace/joining`            | Admin    | `{"joining":"invite"}`                                               |
| `POST /_workspace/rename`                   | Admin    | `{"to":"acme-labs"}`                                                 |
| `POST /_workspace/icon`, `/icon/clear`      | Admin    | `{"type":"image/png","base64":"..."}`                                |
| `GET /_workspace/groups`                    | Admin    |                                                                      |
| `POST /_workspace/groups/create`, `/delete` | Admin    | `{"name":"support"}` (optional `"icon"`)                             |
| `POST /_workspace/groups/icon`              | Admin    | `{"name":"support","icon":"headset"}` (`null` resets)                |
| `POST /_workspace/groups/add`, `/remove`    | Admin    | `{"group":"support","person":"dave@acme.com"}` (or `"people":[...]`) |
| `GET /_workspace/tokens`                    | Admin    |                                                                      |
| `POST /_workspace/tokens/revoke`            | Admin    | `{"id":"t_..."}`                                                     |
| `POST /_ops/workspace-admins`               | Operator | `{"email":"ada@acme.com"}`                                           |

Errors return `{ error, code, trace }` where `code` is `unauthorized`, `not_admin`, `invalid`, `missing`, or `conflict`.
