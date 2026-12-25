---
title: Connect an agent (MCP)
description: Connect an AI agent to OpenBelt over MCP with OAuth or an API token, plus every tool and operation it gets.
group: Start here
order: 4
---

# Connect an agent (MCP)

Agents talk to OpenBelt over Streamable HTTP MCP at `https://openbelt.com/mcp` (which picks or creates your workspace at sign-in) or at a workspace's own address (`https://<workspace>.openbelt.app/mcp`). Protocol revisions from `2025-03-26` through `2026-07-28` are supported.

Every MCP request carries `Authorization: Bearer <token>`, either an OAuth access token from signing in or an API token you created. Every token belongs to one person in one workspace ([People and groups](./people.md)), writes are attributed to that person (`author` is their email), and `whoami` reports the active identity and permissions.

## OAuth vs API tokens

Choose how your agent authenticates based on where it runs:

| Method        | Best for                                                             | Setup                                                                                                                                  | Expiry and revocation                                                                              |
| ------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **OAuth**     | Interactive agents (Claude Code, Codex, Claude, ChatGPT, Cursor, pi) | Add `https://openbelt.com/mcp` (or run `curl -fsSL https://openbelt.com/install \| sh`) and approve in the browser.                    | Access tokens last 30 days unused and slide on activity. Sign out anytime in `<workspace>/agents`. |
| **API token** | CI jobs, scripts, headless servers, or clients without OAuth         | Create a token at `<workspace>/agents` or with `openbelt token create`, and send `Authorization: Bearer <token>` to `<workspace>/mcp`. | No refresh needed; lasts until its optional expiry or until you revoke it.                         |

## Quick setup

- **CLI (configures installed local agents automatically):**
  ```sh
  curl -fsSL https://openbelt.com/install | sh
  ```
- **Claude Code:**
  ```sh
  claude mcp add --transport http openbelt https://openbelt.com/mcp
  ```
  Then run `/mcp`, choose `openbelt`, and select **Authenticate**.
- **Codex:**
  ```sh
  codex mcp add openbelt --url https://openbelt.com/mcp
  codex mcp login openbelt
  ```
- **T3 Code:** Turn on **Settings > Labs > MCP gateway**, add `https://openbelt.com/mcp` (or `https://<workspace>.openbelt.app/mcp`) in **Settings > Tools**, and click **Sign in**. Or ask any T3 Code agent to add it with `t3_mcp_server_update`.
- **Claude (claude.ai, desktop, mobile):** Open the [Add custom connector dialog](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=OpenBelt&connectorUrl=https%3A%2F%2Fopenbelt.com%2Fmcp), click **Continue**, **Add**, then **Connect**, and sign in.
- **ChatGPT:** Open `https://chatgpt.com/plugins`, click **Add**, then **Add custom MCP server**, set **Name** to `OpenBelt` and **Server URL** to `https://openbelt.com/mcp`, confirm, click **Create as a plugin**, and **Connect OpenBelt**.

An agent that is not connected yet can also read `https://openbelt.com/auth.md` (or `<workspace origin>/auth.md`) for machine-readable setup steps, or `https://openbelt.com/start.md` for the interactive first-app walkthrough ([Getting started](./start.md)).

## Signing in (OAuth)

Any MCP client that supports OAuth needs only the server URL:

```sh
claude mcp add --transport http openbelt https://acme.openbelt.app/mcp
```

Its first unauthenticated request receives a `401` whose `WWW-Authenticate` header points to `/.well-known/oauth-protected-resource/mcp` (RFC 9728) and the authorization server metadata at `/.well-known/oauth-authorization-server` (RFC 8414). The client registers via `/_oauth/register` (RFC 7591) or uses an HTTPS Client ID Metadata Document URL as its `client_id` (as Claude Code, Codex, and OpenCode do), then opens `/_oauth/authorize` in your browser.

Key OAuth details:

- **PKCE required:** `S256` PKCE (`code_challenge` and `code_verifier`) is enforced on every grant, and responses include `iss` (RFC 9207).
- **Consent and scope:** The consent screen shows the agent's name, its redirect host, what level of access it gets, and which apps it can touch (defaults to Everything and Every app unless you narrow it). You approve once per agent and redirect host; repeat logins keep the previous scope until you change it in Settings ([Manage a workspace](./workspace.md)).
- **Redirect URIs:** Allowed for any HTTPS origin, custom app schemes, or loopback HTTP (`localhost`, `127.0.0.1`, `[::1]` on any port).
- **Login hint:** Clients that know the user's email can pass `login_hint=<email>` to prefill the sign-in form.
- **Registration bounds:** Unauthenticated dynamic registrations are capped at 5 redirect URIs (512 characters each), 10 KB for metadata documents, and 500 unused clients per workspace (pruned after 24 hours; signed-in clients are never pruned).
- **Workspace isolation:** Grants are bound to one workspace. Tokens from one workspace are rejected on every other workspace host, and `resource` values naming another workspace are refused.
- **Signing out:** Visit `<workspace origin>/agents` to inspect recent calls, edit an agent's access level, or sign it out (`/agents/<id>`). Clients can also revoke themselves at `/_oauth/revoke` (RFC 7009). Removing a person from a workspace signs out all of their agents immediately.

### Device code flow (no browser or OAuth client)

Scripts, shells, and CLIs over SSH can sign in with OAuth device authorization (RFC 8628):

```sh
# 1. Register once and save client_id
curl -s -X POST https://openbelt.com/_oauth/register \
  -H 'content-type: application/json' \
  -d '{"client_name":"my-script","grant_types":["urn:ietf:params:oauth:grant-type:device_code"],"token_endpoint_auth_method":"none"}'

# 2. Request a device code; open verification_uri_complete and confirm user_code
curl -s -X POST https://openbelt.com/_oauth/device_authorization \
  -d client_id=<client_id>

# 3. Poll every interval seconds until access_token is returned
curl -s -X POST https://openbelt.com/_oauth/token \
  -d grant_type=urn:ietf:params:oauth:grant-type:device_code \
  -d device_code=<device_code> \
  -d client_id=<client_id>
```

Open `verification_uri_complete` (or `<origin>/_oauth/device`) on any phone or computer, verify the short code, pick a workspace if prompted, and approve. Codes expire after 10 minutes and work once. Polling returns `authorization_pending` until approved (or `slow_down` if polled faster than `interval`).

### One address for every workspace

Under email sign-in (`OPENBELT_SIGNIN=email`), the base host (`https://openbelt.com/mcp`, or `https://<OPENBELT_BASE_HOST>/mcp` when self-hosted) acts as one MCP address for every workspace.

```sh
claude mcp add --transport http openbelt https://openbelt.com/mcp
```

When you sign in with an email code or Google ([Email sign-in](./viewers.md#email-sign-in)), OpenBelt routes you to your workspace:

- If you belong to one workspace with no pending invites, you go straight back to your agent.
- If you belong to multiple workspaces or have an invite, a picker lets you choose (selecting an invite accepts it).
- If you have no workspace yet, OpenBelt creates one for you as its first admin (invite-only), named from your work domain or personal name.

Codes and tokens carry the workspace's permanent id (`acme~pra_...`), so workspace renames ([People and groups](./people.md)) do not break existing connections. The base host proxies `/mcp`, `/_oauth/token`, and `/_oauth/revoke` to that workspace's Durable Object.

To pin the base address to a specific workspace, pass `?workspace=<name>`:

```sh
claude mcp add --transport http openbelt-acme 'https://openbelt.com/mcp?workspace=acme'
```

The `401` challenge and protected-resource metadata include that workspace name, the picker skips workspace creation, and tokens belonging to any other workspace are refused with `401` (`error="invalid_token"`). To connect one client to two workspaces, add two entries with different `?workspace=<name>` values or use each workspace's own host (`https://<workspace>.openbelt.app/mcp`).

### Cloud clients and proxies

Cloud clients (Claude, ChatGPT, Cursor cloud agents, Grok Bot) call your MCP endpoint from their own servers, so self-hosted workspaces must be reachable from the internet (not a private tailnet-only instance). If you run a sign-in proxy in front of OpenBelt, leave `/mcp`, `/.well-known/*`, `/_oauth/token`, `/_oauth/register`, `/_oauth/device_authorization`, and `/favicon.*` open while authenticating `/_oauth/authorize` and `/_oauth/device`.

In Grok Bot, ask in chat: `Add a custom MCP server called openbelt at https://acme.openbelt.app/mcp`, then click **Authorize** on the card and **Allow** on OpenBelt within 15 minutes. Grok Bot uses Cursor's OAuth client, so the consent screen and `/agents` list it as Cursor (`www.cursor.com`).

### Token refresh behavior

Different MCP clients handle token refresh differently, especially when multiple local processes share one login:

| Client                 | When it refreshes | Two processes at once       |
| ---------------------- | ----------------- | --------------------------- |
| Codex 0.164            | Before expiry     | One refresh; both use it    |
| Claude Code 2.1        | At every start    | Serialized; no clash        |
| pi 1.4                 | Before expiry     | One refresh; both use it    |
| OpenCode 2.2           | After a `401`     | Both refresh the same token |
| MCP SDK 1.32 (scripts) | After a `401`     | Depends on caller           |

OpenBelt handles all five patterns cleanly:

- **30-day sliding TTL:** Access tokens last 30 days unused (`OPENBELT_OAUTH_ACCESS_TTL_SECONDS`) and slide forward while used, so clients that never refresh keep working. Every call checks live grant state, so signing out revokes access immediately.
- **Concurrent refresh grace:** Refreshing issues a rotated refresh token derived from the previous one. Until the new token is used, presenting the immediately preceding refresh token returns the same successor pair so racing processes or lost writes recover without forcing re-login. Anything older returns `invalid_grant` without revoking the newer copy.
- **Leak protection:** A refresh token presented by a different client, or an authorization code used twice, revokes the grant on the spot.

## Tokens

API tokens work for scripts, CI pipelines, and local agents that prefer a static header (`Authorization: Bearer <token>`). Send API tokens to the workspace's own host (`https://<workspace>.openbelt.app/mcp`), not the base host.

Create an API token in any of three ways:

1. **In the browser:** Open `https://<workspace>.openbelt.app/agents` and create a token. The token value is shown once alongside a ready-to-paste `claude mcp add` command.
2. **From the CLI or MCP:** Run `openbelt token create --label laptop` (or `POST /_me/tokens/create`). Workspace admins can list and revoke any member's tokens (`openbelt token list --workspace`, `openbelt token revoke <id> --workspace`).
3. **Platform admin API (self-hosted):** Use `OPENBELT_ADMIN_TOKEN` to mint a token for any email, adding that person to the workspace if they are new:

```sh
curl -X POST https://acme.openbelt.app/_ops/tokens \
  -H "Authorization: Bearer $OPENBELT_ADMIN_TOKEN" \
  -H "content-type: application/json" \
  -d '{"email": "ada@acme.com", "days": 30}'
```

OpenBelt stores only a hash of each token, so its plaintext is returned once. Refused tokens receive a `401` naming the reason: wrong workspace, expired (with timestamp), or revoked (with timestamp and actor).

## Tools

OpenBelt exposes two top-level MCP tools on `/mcp` so tool lists stay compact regardless of how many apps or connections a workspace has:

- `search({ query })`: Finds matching first-party operations (up to 6, with input schemas), matching workspace apps (with top functions, collections, skills, and exact `call_function` calls), unadded starter apps, and matching external connections. Pass `query: ""` to list every operation your current role can run.
- `call({ tool, args })`: Runs any operation by name, such as `call({ tool: "deploy_app", args: { app, files } })`.

Every call checks your current workspace role live. After a promotion or demotion, call `search` again; cached admin operation names do not bypass permission checks. Personal credentials and app consents always belong to the signed-in person, even for admins.

> [!NOTE]
> In `search` results, a connection's `matchedToolCount` counts matching tools for your query. When `schemasExpanded` is `false`, call `connections` (using the returned `inspect` call) to load its full tool schemas; an empty `tools` array does not mean the connection has no tools.

### Directory endpoint (`/mcp/directory`)

Connector directories that disallow generic `search` and `call` dispatchers can connect to `<origin>/mcp/directory`. It uses the same OAuth flow and workspace permissions, exposes a curated list of discrete first-party tools (`whoami`, `docs`, `starter_list`, `starter_add`, `app_list`, `app_info`, `app_files`, `app_logs`, `deploy_app`, `promote_app`, `check_app`, `collection_list`, `collection_add`, `collection_update`, `collection_delete`, `call_function`) with explicit `title`, `readOnlyHint`, `destructiveHint`, and `openWorldHint` annotations, and refuses calls outside that set. On hosted deployments, setting `OPENBELT_OPENAI_APPS_CHALLENGE` serves `/.well-known/openai-apps-challenge` as `text/plain` (hosted-only; not mounted in self-hosted builds).

### Built-in documentation (`docs`)

<!-- generated:docs-pages:start -->

The `docs` operation serves sections of [Getting started](./start.md), [Apps](./apps.md), [SDK](./sdk.md), [AI](./ai.md), [Functions](./functions.md), [Code (execute)](./code.md), [Access rules](./rules.md), [Users & auth](./viewers.md), [Debugging](./debugging.md), [Connections](./connections.md) and [Workspace automation](./workspace.md), as those pages have them.

<!-- generated:docs-pages:end -->

Call `docs({})` with no arguments for the full index, `docs({ page })` for one page, or `docs({ page, section })` for one section.

### Starter apps

Agents can inspect and install tested starter apps (each with example data and a built-in skill) using `starter_list` and `starter_add`:

| Starter    | What it provides                                           |
| ---------- | ---------------------------------------------------------- |
| `messages` | Team message board with live posts and replies             |
| `journal`  | Daily log written by people and agents                     |
| `tasks`    | Shared task list that people and agents claim and complete |
| `sketch`   | Collaborative drawing board                                |
| `pulse`    | Lightweight status check-ins and team pulse updates        |
| `cut`      | Short link and clip utility                                |

`starter_add` deploys the starter immediately under your ownership; `remix_app` copies any visible app as your own ([Apps](./apps.md#remix-an-app-made-from-another-as-your-own)).

### Operation groups

- **Discovery and identity:** `search`, `docs`, `whoami` (person, role, groups, agent scope, workspace `mcp_url`), `app_list` (paged, filterable by `owner` and `sort`), and `skills` (also exposed via the MCP skills extension `io.modelcontextprotocol/skills` with `skills/list`, `skills/get`, and `skill://` resources).
- **Apps and previews:** `app_info`, `app_files`, `app_diff`, `deploy_app`, `promote_app`, `preview_reset`, `preview_side_effects`, `remix_app`, `app_delete` (moves to Trash for 30 days, or permanently deletes with `permanent: true`; requires `confirm` matching the app name; owner or admin), `app_restore`, `app_purge`, and `app_trash`. `deploy_app` and `app_info` include `public` when public access is enabled ([Apps](./apps.md#public-apps-anyone-opens-them-on-the-public-host)).
- **Data:** `collection_list`, `collection_add`, `collection_update`, `collection_delete`, and `collection_changes`. On apps you own (or as a workspace admin), data tools bypass page rules; on other people's apps, collection rules apply ([Who can change what](./rules.md#mcp-writes)) and private apps are refused. Pass `wait` (up to 50 seconds, or 600 seconds with MCP Tasks) to `collection_changes` to tail a collection from a cursor; filter your own writes by `updatedBy` or `agent` ([Who is viewing](./viewers.md)), or use a trigger to catch every write ([Functions](./functions.md#schedules-webhooks-triggers-and-later-runs-nobody-calls)).
- **Functions and code:** `call_function`, `function_runs`, `set_secret`, `webhook_secret`, `webhook_test` ([Functions](./functions.md)), and `execute` to run JavaScript against the workspace ([Code](./code.md)).
- **Verification and logs:** `check_app` (real headless browser), `app_picture` (app card preview image), `app_logs`, and `feedback_submit` (attaches your last 20 workspace tool calls and returns an id such as `FB-12`; up to 100 per workspace per day).
- **External connections:** `connections` and `connection_call` ([Connections](./connections.md)).

### Every first-party operation

<!-- generated:mcp-tools:start -->

| Operation              | `/mcp/directory` | Summary                                                                                                                                                          |
| ---------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app_delete`           | no               | Move an app to Trash for 30 days: its link 404s at once, open pages close, schedules pause, and a new app can take the name.                                     |
| `app_diff`             | no               | What changed between two of an app's versions, as a unified diff, 16 KB a page: e.g.                                                                             |
| `app_files`            | yes              | A version's source files with their contents (default: the live version), and that version to pass to deploy_app as base_version.                                |
| `app_info`             | yes              | An app's URL (and public: its public URL or null), owner, live version and files (unreadable: null, or why openbelt.json couldn't be read; pages and...          |
| `app_list`             | yes              | Every app in the workspace, a page at a time: name, URL, description, owner and last update, with total (how many match) and nextOffset (null on the last page). |
| `app_logs`             | yes              | An app's log, newest first: deploys, promotions, data writes (in an environment they say preview <env>), 404s, and errors from people's browsers (uncaught...    |
| `call_function`        | yes              | Run an app's function as you (search finds one by what it does, with its input schema).                                                                          |
| `check_app`            | yes              | Open an app's page in a real headless browser, run steps (a whole flow in one call), and report what a person would see: each step ok or FAILED with why, JS...  |
| `collection_add`       | yes              | Add JSON documents to an app's collection, like db.collection(name).add(data): one (data) or up to 500 (docs: [{ data }, ...]) in one go, all or none.           |
| `collection_changes`   | no               | What changed in an app's collection since a cursor, oldest first: to follow a collection (a task queue, a channel) without reading it all again.                 |
| `collection_delete`    | yes              | Delete one document by id, or with all: true every document in the collection (to clear test data).                                                              |
| `collection_list`      | yes              | Read an app's documents in one collection, newest first (or filtered/sorted/searched): the same data pages read with db.collection(name).list().                 |
| `collection_update`    | yes              | Change documents by id, as pages do with update(id, patch): data's fields are merged in (shallow).                                                               |
| `connection_call`      | no               | Call a tool of one of the workspace's connections, e.g.                                                                                                          |
| `connections`          | no               | Search first: before building an app, connections({ search: "pokemon" }) (what it's about: its data or service) lists the few connections that match, with...    |
| `deploy_app`           | yes              | Publish an app's files as a new version; the first deploy creates the app (its name is then yours).                                                              |
| `docs`                 | yes              | How to build and deploy an app or manage workspace settings, a page at a time.                                                                                   |
| `execute`              | no               | Run JavaScript on OpenBelt as you, with the workspace in reach as workspace: every app's functions (await workspace.apps.<app>.fn.<name>(input)), data...        |
| `feedback_submit`      | no               | Tell OpenBelt's team about a problem you hit here: a bug, something OpenBelt can't do yet, or docs, a schema or a refusal that misled you.                       |
| `file_delete`          | no               | Delete a file from an app's files: its bytes, its record and the room it took.                                                                                   |
| `file_from_url`        | no               | Copy a file (a picture, PDF, audio, video) at a public https URL into an app's files (where pages' files.put puts them), up to the file limit (app_info...       |
| `file_upload_url`      | no               | Upload files (pictures, PDFs, audio, video) from your computer to an app's files: returns a 10-minute link storing up to count files (default 1, max 100)...     |
| `function_runs`        | no               | An app's function runs, newest first, whatever started them (page, app:<name>, agent, schedule, webhook, data, later): who, version, input, attempts...          |
| `preview_reset`        | no               | Delete a preview environment's data on every app in it (or only app's), to start a test over.                                                                    |
| `preview_side_effects` | no               | Whether a preview environment's functions send what changes things outside OpenBelt (a fetch other than GET or HEAD, a connection tool not marked read-only).    |
| `promote_app`          | yes              | Make versions live.                                                                                                                                              |
| `remix_app`            | no               | Remix an app: a new app in this workspace, the caller's own, made from another app and live at once.                                                             |
| `set_secret`           | no               | Get the link where a person gives an app a secret its functions send (an API key).                                                                               |
| `skills`               | no               | The workspace's skills (Agent Skills: a SKILL.md of instructions and the files it refers to).                                                                    |
| `starter_add`          | yes              | Add a starter app (starter_list) to the workspace as yours: a tested app with its first data and a skill, live at once.                                          |
| `starter_list`         | yes              | The starter apps you can add to the workspace: tested apps, each live in a second with its first data and a skill of its own.                                    |
| `studio_archive`       | no               | Archive an unsaved Studio draft so it moves out of your active drafts list without deleting its session or preview files.                                        |
| `studio_build`         | no               | Start building a new app in OpenBelt Studio from a prompt, or continue building an existing app by passing app.                                                  |
| `studio_delete`        | no               | Permanently delete an unsaved Studio draft and free its app slug.                                                                                                |
| `studio_discard`       | no               | Discard an unsaved Studio draft on an app that already has a live version, leaving the live version untouched.                                                   |
| `studio_restore`       | no               | Restore an archived Studio draft back into your active drafts list.                                                                                              |
| `studio_save`          | no               | Promote an app's Studio draft preview version to live.                                                                                                           |
| `studio_say`           | no               | Send a follow-up prompt to an app's Studio agent.                                                                                                                |
| `studio_sessions`      | no               | List your active Studio drafts (building or in-progress) or archived Studio drafts (with archived: true).                                                        |
| `studio_status`        | no               | Inspect one app's Studio draft state: the Studio agent view (idle or working, items, draftVersion), current liveVersion, hasDraft, archived flag, draftUrl...    |
| `studio_stop`          | no               | Stop an in-progress Studio agent turn on an app draft and return the latest view.                                                                                |
| `webhook_secret`       | no               | A webhook's URL and secret (openbelt.json "webhooks", once deployed), how a delivery is signed, and a curl that sends a signed test one (webhook_test does...    |
| `webhook_test`         | no               | Send a webhook a test delivery exactly as an outside sender would, through the same signature checks and run (no shell needed): sign: "good" signs body with...  |
| `whoami`               | yes              | Who this token is in the workspace: the person (id, email, name, role, status), their groups, the workspace, how people join it (open or invite), its...         |

<!-- generated:mcp-tools:end -->

### Results, traces, and refusals

- **Trace IDs:** Every result except `docs` includes a `trace` field, and every error ends with `(trace <id>)`. Pass that `trace` to `app_logs` to inspect the call; workspace admins also see every call in workspace activity ([Running OpenBelt](./running.md)).
- **Dual payload:** Results are returned both as JSON text and as `structuredContent` per the MCP specification so clients that read either field (such as Claude Code, Codex, OpenCode, or pi) see the full answer. Payloads stay compact: `app_files` supports `paths`, `around`, and `lines`, and `deploy_app` trims inline diffs at 4 KB (`app_diff` pages larger diffs).
- **Actionable refusals:** Failed checks return `isError: true` with an explanation of what to fix, such as a missing `index.html`, an unavailable app name (with a suggestion), or a deploy conflict (with a diff). `check_app` failures also attach the structured browser report in `structuredContent`.

## Sessions

MCP `2026-07-28` clients run sessionless and send every call directly without establishing a session.

Older `2025-*` clients open a session backed by a per-person Durable Object (`McpDO`). Each session's `initialize` request is persisted so an instance that sleeps after 10 minutes of idle time (`OPENBELT_ACTOR_SLEEP_SECONDS`) transparently resumes the session on the next call. Unknown sessions or sessions older than the newest 50 return HTTP `404` with JSON-RPC error code `-32001` prompting the client to send `initialize` again.

Every request validates the bearer token independently, so a session ID alone grants no access and removing a person stops their sessions on the next call. Because OpenBelt's tool list is static, `subscriptions/listen` returns `-32601` (method not found).

## MCP Tasks

On protocol version `2026-07-28`, OpenBelt advertises the MCP Tasks extension (`io.modelcontextprotocol/tasks`, SEP-2663). Clients that declare `io.modelcontextprotocol/tasks` in `clientCapabilities` receive a `CreateTaskResult` handle (`resultType: "task"`) for long-running operations and can poll `tasks/get` or cancel cooperatively with `tasks/cancel`:

| Operation                                  | Behavior with MCP Tasks                                                                                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check_app`, `app_picture`                 | Fast checks return synchronously; runs past 1.5s queue for browser slots up to 60s with live progress updates instead of timing out at 20s.                    |
| `connection_call`                          | Slow upstream calls upgrade to a Task, mirror upstream progress, and forward `tasks/cancel`.                                                                   |
| `collection_changes`                       | Extends `wait` from 50s to 600s as a non-blocking background watch while keeping `McpDO` free for other calls; returns synchronously if changes already exist. |
| `execute`, `call_function` (with `inputs`) | Fast runs return synchronously; runs past 1.5s report progress and `tasks/cancel` stops the QuickJS sandbox mid-run.                                           |

Clients that do not advertise `io.modelcontextprotocol/tasks` always receive synchronous responses.

## Events

OpenBelt advertises MCP Events (`io.modelcontextprotocol/events`, both `webhook` and `push` delivery profiles) on `2026-07-28` (`server/discover` and `initialize`). Clients discover events with `events/list`, open a live Streamable HTTP SSE stream with `events/stream`, or register a Standard Webhooks endpoint with `events/subscribe` and stop deliveries with `events/unsubscribe`:

- **`collection.changed`:** fires when a live document is added, updated, or deleted in a readable collection (`arguments`: `{ app, collection, ops?, where?, includeOwn? }`). Collection read rules and app visibility apply on every event; making an app private, deleting it, or removing a person revokes affected subscriptions and terminates open streams immediately.
- **Push delivery (`events/stream`):** streams JSON-RPC notifications over `text/event-stream` (`notifications/events/active`, `notifications/events/event`, `notifications/events/heartbeat` every 30 s, and `notifications/events/terminated`) correlated by `_meta["io.modelcontextprotocol/subscriptionId"]`. Passing `cursor` (and optional `maxAgeMs`) replays missed changes on reconnect, setting `truncated: true` if earlier changes were skipped or reset. Open streams are capped at 20 per person and 100 per workspace.
- **Webhook verification and signing:** `events/subscribe` rejects private, loopback, metadata, and non-HTTPS destinations (localhost allowed only with `OPENBELT_ALLOW_LOCAL_CONNECTIONS=1`), requires a Standard Webhooks `whsec_` secret (24 to 64 raw bytes), and sends a signed `{ type: "verification", subscriptionId, challenge }` POST that the receiver must echo back as `{ "challenge": "<challenge>" }`. Deliveries are signed with HMAC-SHA256 (`v1,<base64>`) in `webhook-signature` alongside `webhook-id`, `webhook-timestamp`, and `x-mcp-subscription-id`, and never follow redirects.
- **Leases and retries:** webhook subscriptions upsert deterministically per person, URL, event name, and arguments, returning `{ id, refreshBefore, expiresAt }`. Failed deliveries (`5xx`, `429`, timeouts) retry durably on `WorkspaceDO` with exponential backoff reusing `webhook-id`; `404` and `410` auto-deactivate the subscription.
