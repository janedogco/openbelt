---
title: Connections
description: Connect MCP servers, OpenAPI specs, and GraphQL endpoints to a workspace with shared or personal OAuth credentials, per-tool access control, and app consent.
group: Workspaces & connections
order: 1
---

# MCP Gateway & Connections

For setup, access changes, and personal connection settings through MCP or the `openbelt` CLI, see [Workspace automation](./workspace.md). Admin operations appear only for workspace admins.

OpenBelt acts as a single MCP gateway and proxy for your workspace's connections: external MCP servers (like DeepWiki or Linear), HTTP APIs from OpenAPI specs (each operation becomes a tool), and GraphQL endpoints (each Query and Mutation field becomes a tool). Agents and app pages call connection tools through OpenBelt, which holds the OAuth and token credentials, enforces per-tool access policies, and logs every call:

- `connections({ search: "pokemon" })` finds matching connections and tools across a large workspace. Search before building an app.
- `connections()` lists connections you can see with credential state, your effective level (`none`, `read`, or `all`), the rule that set it, and each tool's status. Workspaces with more than 25 connections return a count and prompt you to search.
- `connections({ connection: "deepwiki" })` adds each tool's input schema. Connections with more than 60 tools require a search query: `connections({ connection: "github", search: "latest release" })` returns the top 10 matching tools with input schemas.
- `connection_call({ tool: "<connection>.<tool>", input: { ... } })` runs a tool with its schema input. Results return the upstream content (`isError` on tool failure) plus a summary line with outcome, duration, and trace id (`structuredContent` carries the same `outcome`). Upstream calls can take 10 to 60 seconds.

OpenBelt's own MCP tool list never grows as connections are added; every connection tool runs through `connection_call` by `<connection>.<tool>`.

## Finding one

Search by topic or service before building an app:

```js
connections({ search: "pokemon" }) // pokeapi: pokemon_retrieve, pokemon_list, ...
connections({ search: "weather forecast" }) // weather-gov
connections({ search: "a team lunch poll" }) // none: build without a connection
```

- Search spans all MCP servers and APIs and returns at most 5 connections with up to 3 matching tools each (without schemas). Follow up with `connections({ connection, search })` to inspect input schemas.
- Matching splits identifiers into whole words (`pet` matches `addPet` and `pet_list`, not `competitor`) and weights rare words higher than common verbs like `list` or `get`.
- When nothing in the workspace matches, `notAdded` lists relevant providers from OpenBelt's catalog that a workspace admin can add in **Settings > Connections**. Ask the user rather than inventing mock data.

## Skills from connections

When an MCP server advertises the MCP skills extension (`io.modelcontextprotocol/skills`), OpenBelt snapshots up to 50 skills (2 MB total per connection) on add and `refresh`. Each skill is namespaced as `<connection>-<name>` at `skill://_connection/<connection>/<connection>-<name>/SKILL.md` with content-hashed digests.

Connection skills obey the connection's access level: members with effective level `none` cannot see or read them. Everyone else sees them in `skills/list`, the `skills` tool, `connections()`, and `search`. Servers that do not advertise the extension receive no `skills/*` calls.

## Whose token

Each connection declares who supplies credentials:

| Credential  | Who supplies the token                                     | How a call runs                                                            |
| ----------- | ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `none`      | Nobody (unauthenticated server such as DeepWiki)           | No token                                                                   |
| `workspace` | A workspace admin, once for everyone                       | Workspace token                                                            |
| `person`    | Each member, individually                                  | Caller's own token                                                         |
| `both`      | Workspace has a shared token and members may add their own | Whichever exists; requires `as: "workspace"` or `as: "me"` when both exist |

When both tokens exist, `connection_call` refuses calls that omit `as` and names both options.

For token-based services (not OAuth), members paste their token on `<workspace host>/connections/<name>/token` (or `?for=workspace` for admins), or pipe it via CLI/HTTP (`setYourToken` shows the exact command). On MCP `2026-07-28` clients supporting URL elicitation (and MCP `2025-11-25` via `-32042`), `connection_call`, `connection_connect`, and `connection_token_set` (with `token` omitted) prompt the client to open the focused token entry page and continue automatically after saving:

```sh
openbelt connection token linear < token.txt
curl -X POST https://acme.example.com/_me/connections/linear/token \
  -H "Authorization: Bearer $OPENBELT_TOKEN" --data-binary @-
```

Never paste a token into agent chat, and agents must never ask for one. OpenBelt strips tokens from results, errors, lists, and logs, replacing any echoed token with `***` in every form it sends one: as set, as HTTP Basic's base64, and percent-encoded in a query.

### Signing in with OAuth

Most catalog services (Linear, Notion, GitHub, Gmail, Jira, Confluence) use OAuth (`signIn: "oauth"` in `connections`):

- **Connecting.** When a connection is not yet linked, call `connection_connect` (or `connection_workspace_connect` for workspace credentials) or send the user the `connect` URL from `connections()` or the refusal. On MCP `2026-07-28` clients supporting URL elicitation (and MCP `2025-11-25` via `-32042`), `connection_call` and `connection_connect` prompt the client to open the link and continue automatically after sign-in. Each link is single-user and valid for 10 minutes.
- **Tasks extension.** Upstream MCP `2026-07-28` servers that advertise `io.modelcontextprotocol/tasks` are polled automatically via `tasks/get` until completion.
- **Automatic refresh and reconnect.** OpenBelt refreshes tokens automatically. Transient upstream outages only delay calls. If a provider revokes the grant or the user changes their password, `connections()` reports `reconnect` and calls return a fresh link to reconnect.
- **Granular scopes.** If a user unchecks optional permissions (such as individual Google services), `scopes` lists what is missing and tools needing that scope return a link requesting it.

## Who may use what

Each connection has a default level for `everyone`, plus optional overrides per group or per person:

| Level  | Permitted tools                                                                                                              |
| ------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `none` | No tools.                                                                                                                    |
| `read` | Tools marked read-only (`readOnlyHint`), read-only HTTP/GraphQL ops, or tools marked read by OpenBelt's catalog or an admin. |
| `all`  | All enabled tools.                                                                                                           |

**Effective level rule:** an explicit person override wins first; otherwise the lowest level across any of the person's groups that set one; otherwise the `everyone` default. Admins can also disable individual tools workspace-wide.

Workspace policy sets your ceiling. You can further restrict yourself on the connection's page (set your own level to `read` or `none`, or toggle individual tools off). OpenBelt enforces the stricter of workspace policy and your personal setting. Only you can undo a personal restriction.

Every refusal names the blocking setting (including `own` for personal settings) and who can change it: admins receive the exact command; members and app viewers receive admin email addresses. `connections()` exposes `level` (workspace), `ownLevel` and `ownOff` (personal), `gets` (effective), and `asked` (pending access request).

## In apps

App pages call connection tools with `tools.call` from `/sdk.js` ([SDK](./sdk.md#connections-toolscall)) after declaring each binding in `openbelt.json` under `"tools"`:

- **`"viewer"`:** runs with the viewer's own token at their effective level. Before the first call runs, the viewer connects their account (if needed) and grants consent on `/connections` for that exact app, connection, and tool list. Adding new `"viewer"` tools in a later deploy prompts for consent again.
- **`"workspace"`:** runs with the workspace's shared token (or no token for unauthenticated servers) at the viewer's effective level. No per-user consent prompt is needed.

Signed-out visitors can call only unauthenticated (`none`) tools. Removed members get nothing, and level `none` blocks app calls just like agent calls. OpenBelt identifies the caller app strictly from its origin (`<app>--<workspace>.<domain>`) and rejects cross-origin `/_tools/call` requests.

### What's refused, and why

Refused calls reject with `{ code, message, fix, url, setting, trace }` (where `url` points to `/connections` for `needs_token` and `needs_consent`), and log to both `app_logs` and workspace activity. Deploying warns about broken bindings (unknown tool, wrong credential mode, disabled tool, unreachable level, or missing workspace token).

In `check_app`, test people hold no personal tokens: `"viewer"` tools return `test_person`, while `"workspace"` tools run at the checking user's effective level (never higher). Apps that bind tools receive 30 extra seconds per check.

App functions declaring `"uses"` in `openbelt.json` follow the same access rules ([Functions](./functions.md)):

- Interactive calls (from the app's own page, `call_function`, or manual runs by owner/admin) run as the caller and can use their personal token once they have granted consent for `<connection>.*`.
- Cross-app calls, `ctx.later` jobs, and triggers run with the workspace token only (refused on `person`-only connections).
- Schedules and webhooks (no user) run at the stricter of `everyone` and the app owner's level.

## Marks

Each connection tile displays either the provider's Simple Icons brand mark (`apps/platform/src/web/ui/marks.ts`, adapting near-black marks like GitHub and Vercel for dark mode) or its first letter on a deterministic color tint.

Admins can upload a custom icon (PNG, JPEG, GIF, WebP, SVG, or ICO up to 64 KB) from the connection's page, via `connection_icon_set`, or via `POST /_workspace/connections/<name>/icon`. Clear it to revert to the default mark. For custom connections without a built-in mark, OpenBelt attempts once at add time (up to 6 s, unauthenticated, following public-host egress rules) to fetch an icon from `/.well-known/mcp/server-card.json`, `/.well-known/mcp.json`, or the server's homepage/favicon (`apps/platform/src/connections/icon.ts`).

## Your settings

`<workspace host>/connections` lives under **Settings > Connections**, with inline tabs across the top:

- **Yours:** connections available to you as a 2-column card grid, with explicit account labels (`Workspace account` / `No sign-in`) and direct **Connect** / **Reconnect** actions.
- **Workspace** (`?tab=workspace`, admins): all workspace connections, setup status, shared sign-in health, **Add a connection** (catalog or custom URL), and **Import from agents** (`/admin/connections/import`).
- **Browse** (`?tab=browse`, members): workspace connections currently set to `none` for you, with an **Add** button to request access.
- **Allowed apps** (`?tab=apps`, shown when you have consented to apps): apps you have allowed to use your personal connections, with **Revoke**.
- **Needs you** (`?tab=needs`, shown only when action is pending): expired personal sign-ins and pending app consent requests.
- **AI** (`?tab=ai`): dual-scope view of **Your AI** (personal override) and **Workspace AI** (shared default).

Each connection's detail page (`/connections/<name>`) shows its status, personal level and per-tool toggles, an access request form when your workspace grants less than `all`, credential management, consented apps, and (for admins) **Who has access**.

When an app page requests viewer credentials or consent, OpenBelt's review sheet links to `/connections?connect=<connection>&app=<app>`, where you connect any unlinked accounts and approve all of the app's `"viewer"` tools in one step.

Additional settings live under `<workspace host>/settings`: **Agents** (`/agents`, OAuth sign-ins and API tokens) and, for admins, **People**, **Requests**, **Activity**, and **General** ([People & groups](./people.md#in-settings)). All settings pages block framing and cross-origin POSTs.

## For admins

Admins manage connections in **Settings**, via MCP / `openbelt` CLI ([Workspace automation](./workspace.md)), or the HTTP routes. The examples below use the `openbelt` CLI, signed in as a workspace admin.

### From the catalog

OpenBelt ships a catalog (`apps/platform/providers/`) of OAuth MCP servers (Linear, Notion, Jira, Confluence, Sentry, Asana, Stripe, Supabase, Cloudflare, Vercel, Neon, PostHog, Datadog, Grafana, PagerDuty, GitLab, Airtable, PayPal, Paddle, Ramp, Webflow, Canva, Miro, ClickUp, Attio, Granola, GitHub, Google Workspace, DeepWiki, Microsoft Learn, AWS Knowledge, fal, Higgsfield, Apify, and more) and unauthenticated public APIs (OSV, Open-Meteo, World Bank, Crossref, ClinicalTrials.gov, Spaceflight News, PokeAPI, Countries, National Weather Service, Frankfurter, Wikipedia, xkcd, Swagger Petstore).

Each catalog entry preconfigures URL, sign-in method, default credential mode, read-only scopes, read-only tool annotations, and (for APIs) spec fixes and a startup test call:

```sh
openbelt connection add linear
openbelt connection add stripe --credential person --everyone all
openbelt connection add linear --name linear-eng
openbelt connection add pokeapi
openbelt connection list notion   # search: catalog providers not added yet are in notAdded
```

### From your agents

When OpenBelt Desktop is running, **Settings > Connections > Workspace** detects unimported HTTP MCP servers configured in Claude Code (`~/.claude.json`), Codex (`~/.codex/config.toml`), Cursor (`~/.cursor/mcp.json`), OpenCode (`~/.config/opencode/opencode.json`), Windsurf, and Antigravity.

- **Read-only, secrets stay local:** OpenBelt Desktop reads agent config files without editing them and strips literal header values, bearer tokens, and environment values before returning discovered servers. A server's URL is returned without its user and password and without query parameters that carry a key (by name, like `api_key` or `token`, or a value of 32 or more characters); a local server is returned as its program alone, without its arguments.
- **Connect in place:** `/admin/connections/import` lists each new server with one **Connect** button (OAuth sign-in in a new tab) or **Add key** (a pasted API key). Each one is added with each person signing in and read and edit access; change both later on the connection's page. One line names what was skipped: local `stdio` servers and connections already in the workspace.
- **Without OpenBelt Desktop:** `/admin/connections/import` shows **Download for Mac** and **Open Desktop**, and updates by itself once Desktop starts.

### Signing in: what admins set up

Most OAuth servers register OpenBelt automatically via client metadata documents or Dynamic Client Registration. A few need extra setup:

- **Services without self-registration (GitHub, Asana, Google).** When the deployment configures [OpenBelt's own apps](#openbelts-own-apps), users sign in immediately. Otherwise an admin registers one OAuth app at the provider using the callback URL shown on the connection page and enters the client ID and secret (shared across every connection at that authorization server, such as all Google Workspace servers):

```sh
openbelt connection client gh Ov23li... --secret - < secret.txt
```

- **Google Workspace MCP.** Catalog entries target `/mcp/v1self` to omit interactive form-elicitation tools. Single-account setups can use Google's Personal Mode link; multi-user workspaces create a Web OAuth client in Google Cloud Console with "Use this client for an AI-powered agent" enabled ([Google's setup guide](https://developers.google.com/workspace/guides/configure-mcp-servers)).
- **HTTPS requirement.** Providers such as Linear and Zendesk require a public HTTPS callback URL (Zendesk also fetches OpenBelt's client metadata document over HTTPS).
- **Shared workspace sign-in.** After adding a `workspace` or `both` connection, connect it on its page, or run `openbelt connection connect <name> --workspace` and open the link it returns.
- **Custom scopes and token mode.** Override scopes with `--scopes`, extra authorize parameters with `--authorize-params`, force pasted tokens with `--sign-in token`, or test refresh immediately with `openbelt connection renew <name>` (your sign-in) or `openbelt connection renew <name> --workspace` (the shared one).

### By address, access, and activity

```sh
openbelt connection mcp-add deepwiki https://mcp.deepwiki.com/mcp --credential none
openbelt connection mcp-add linear https://mcp.linear.app/mcp --credential both --everyone read
openbelt connection mcp-add sentry https://sentry.example.com/mcp --credential workspace --sign-in token
openbelt connection token sentry --workspace < sentry-token.txt
# 20 calls a day for each person, 100 a day for the workspace (windowSeconds: 86400 is one day)
openbelt call connection_limits_set '{"connection":"fal","person":{"max":20,"windowSeconds":86400},"workspace":{"max":100,"windowSeconds":86400}}'
openbelt connection refresh linear
openbelt connection access linear --workspace --who everyone --level all
openbelt connection access linear --workspace --who group:contractors --level none
openbelt connection access linear --workspace --who person:dave@acme.com --level all
openbelt connection tool linear delete_issue --workspace --change disable
openbelt connection tool linear list_issues --workspace --change read
openbelt connection explain bob@acme.com linear.create_issue --app my-issues
openbelt workspace activity --connection linear --person bob@acme.com
```

Key operational rules:

- **Names and egress.** Connection names are 1 to 30 lowercase letters, digits, and dashes starting with a letter. Upstream URLs must use HTTPS on a public host (loopback, RFC1918, link-local, `*.internal`, `*.ts.net`, and OpenBelt's own hosts are refused unless `OPENBELT_ALLOW_LOCAL_CONNECTIONS=1` is set in local dev). Every request goes to the address the host was checked at (looked up once a minute), so a name that points at a private address later reaches nothing: the next lookup refuses it.
- **Safe tool refreshes.** The first tool list on add is enabled immediately for review. Any tool newly added on a later `refresh` (or whose HTTP method changed, or that newly claims `readOnlyHint`) starts **disabled** until an admin explicitly enables it (`openbelt connection tool <connection> <tool> --workspace --change enable`).
- **Tokens and offboarding.** Pipe a token in on stdin so it stays out of your shell history (`openbelt connection disconnect <connection> --workspace` removes the shared one). Removing a workspace member deletes all of their connection credentials ([People & groups](./people.md#removing-someone)).
- **Events and access requests.** **Settings > Activity** (`/admin/events`) combines the latest 5,000 MCP tool calls and 500 connection calls with search and filter chips ([Self-hosting](./running.md#agents-tool-calls)). **Settings > Requests** (`/admin/requests`) groups pending access requests by connection and desired level so admins can approve or dismiss individually or in bulk (requests auto-close once satisfied or after 30 days).

### APIs (OpenAPI and GraphQL)

Add any HTTP API from an OpenAPI 3, Swagger 2 (JSON/YAML), or Google Discovery spec (up to 32 MB), or any GraphQL endpoint:

```sh
openbelt connection api-add petstore openapi --spec https://petstore3.swagger.io/api/v3/openapi.json --credential none
openbelt connection api-add github openapi --spec https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json --credential workspace --tags repos,users
openbelt connection api-add internal openapi --spec https://internal.example.com/openapi.yaml --credential workspace --auth header:x-api-key
openbelt connection api-add countries graphql --url https://countries.trevorblades.com --credential none
```

- **Operations and tags.** OpenAPI tools use `operationId` (or method + path) with path/query/header parameters plus `body`. Specs with more than 300 operations require `--tags` (or `--tags '*'`). GraphQL tools accept field arguments plus an optional `select` selection set (tags are `query` and `mutation`).
- **Read-only classification.** `GET`, `HEAD`, `OPTIONS`, and GraphQL `query` operations require `read`; all other methods and mutations require `all`.
- **Auth and responses.** Credentials follow the spec's security scheme or `--auth bearer|basic|header:<name>|query:<name>` (or `--sign-in oauth`). Responses past 10 MB are refused; apps and `execute` receive up to 1 MB; every upstream request sends the trace id in `X-Correlation-Id`.
- **Filtering big answers with `fields`.** Agent `connection_call` outputs truncate at 24,000 characters. Pass `fields` beside `input` (or `{ fields }` in `tools.call`) to project only the needed dot-paths through arrays:

```js
connection_call({
  tool: "pokeapi.pokemon_retrieve",
  input: { id: "pikachu" },
  fields: ["name", "types.type.name", "sprites.front_default"],
})
```

## HTTP

All routes require `Authorization: Bearer <token>` on the workspace host and reject browser cookies or `Origin` headers with `401`.

| Route                                                            | Who    | Body                                                                           |
| ---------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------ |
| `GET /_me/connections`                                           | Anyone |                                                                                |
| `POST /_me/connections/<name>/token`, `/token/clear`             | Anyone | Raw token or `{"token":"..."}`                                                 |
| `POST /_me/connections/<name>/connect`                           | Anyone | Optional `{"scope":"..."}`; returns `{"url"}`                                  |
| `POST /_me/connections/<name>/signin/refresh`                    | Anyone | Empty; refreshes personal OAuth token                                          |
| `POST /_me/connections/<name>/own`                               | Anyone | `{"level":"read"}` (`all` clears restriction)                                  |
| `POST /_me/connections/<name>/own/tool`                          | Anyone | `{"tool":"create_issue","on":false}`                                           |
| `POST /_me/connections/<name>/ask`, `/ask/cancel`                | Anyone | `{"want":"all","note":"..."}` (max 200 chars)                                  |
| `GET /_workspace/connections`, `/<name>`                         | Admin  |                                                                                |
| `POST /_workspace/connections/add`                               | Admin  | `{"provider":"linear"}` or `{"name","url","credential","everyone","signIn"}`   |
| `POST /_workspace/connections/remove`, `/refresh`                | Admin  | `{"name":"deepwiki"}`                                                          |
| `POST /_workspace/connections/<name>/token`, `/token/clear`      | Admin  | Raw token or `{"token":"..."}`                                                 |
| `POST /_workspace/connections/<name>/connect`, `/signin/refresh` | Admin  | Workspace OAuth start (`{"scope"}`) or refresh                                 |
| `POST /_workspace/connections/<name>/client`                     | Admin  | `{"clientId":"...","secret":"..."}`                                            |
| `POST /_workspace/access`                                        | Admin  | `{"connection":"linear","who":"group:contractors","level":"none"}`             |
| `POST /_workspace/access/tool`                                   | Admin  | `{"connection":"linear","tool":"delete_issue","change":"disable"}`             |
| `GET /_workspace/access/asks`                                    | Admin  | Open access requests and non-widening group suggestions                        |
| `POST /_workspace/access/asks/grant`, `/asks/close`              | Admin  | `{"connection":"linear","want":"all","people":"bob@acme.com"}`                 |
| `POST /_workspace/explain`                                       | Admin  | `{"person":"bob@acme.com","tool":"linear.get_me","as":"me","app":"my-issues"}` |
| `POST /_workspace/activity`                                      | Admin  | `{"connection","person","app","tool","outcome","limit"}`                       |

`who` accepts `everyone`, `group:<name>`, or `person:<email>`. `level` accepts `none`, `read`, `all`, or `unset`. `change` accepts `disable`, `enable`, `read`, or `unread`.

## How it works

- **Execution and sealing.** `WorkspaceDO` owns all connection definitions, tool schemas, access rules, activity logs, and upstream MCP sessions. Credentials are encrypted with AES-GCM under `OPENBELT_SECRETS_KEY`, bound to connection and owner.
- **Transport and isolation.** The upstream MCP client speaks Streamable HTTP (JSON or SSE, tracking `Mcp-Session-Id` without following redirects). Sessions are isolated per connection and per credential so two users never share an upstream session. Tool calls time out at 60 s, tool listings at 20 s, replies cap at 16 MB, and text output truncates at 100,000 chars.

### Sign-ins (OAuth)

- **Discovery.** On add (or on a per-tool `401` challenge), OpenBelt discovers Protected Resource Metadata (RFC 9728) and Authorization Server Metadata (RFC 8414) requiring PKCE and HTTPS on public hosts.
- **Registration precedence.** One registration per authorization server per workspace host, resolved in order: (1) workspace admin OAuth client (`connections client`), (2) deployment-wide [OpenBelt's own apps](#openbelts-own-apps), (3) Client ID Metadata Document (`/_oauth/clients/<registration>.json`) when reachable over public HTTPS, (4) Dynamic Client Registration (RFC 7591). Callbacks return to `/_oauth/callback/<registration>`.
- **Refresh and safety.** Active sign-ins (used within 7 days) refresh 1 minute before expiry in the background, serialized per credential inside `WorkspaceDO`. Transient errors (`503`, `429`) back off exponentially (30 s to 15 min) without killing the grant; revocations (`invalid_grant`, `invalid_rapt`) halt retries and surface `reconnect`. New tokens are persisted before use, PKCE verifiers (when enabled; providers that reject `code_verifier` declare `pkce: false`) and `iss` (RFC 9207) prevent mix-up attacks, and disconnects/removals call RFC 7009 revocation only once the last connection sharing that OAuth app is removed. Provider quirks (Google `access_type=offline`, Entra `.default`, `pkce: false`, static OAuth endpoints) live in catalog data (`apps/platform/src/connections/providers.ts` or an external feed via `OPENBELT_CATALOG_URL`). OpenAPI specs can declare static request headers in top-level `x-openbelt-headers`, and empty `2xx` responses carrying `x-restli-id` or `location` return those values as JSON.

### OpenBelt's own apps

A deployment can provide shared OAuth apps for providers that block self-registration by setting `OPENBELT_CONNECT_<FAMILY>_CLIENT_ID` and `OPENBELT_CONNECT_<FAMILY>_CLIENT_SECRET` (`GITHUB`, `GOOGLE`, `ASANA`, `LINKEDIN`, or any family in `OPENBELT_CATALOG_URL`), with callback `https://<base host>/_oauth/callback/<family>`.

- State prefixes route callbacks from the base host to the workspace host, where the workspace exchanges the code using its own PKCE verifier.
- Client secrets remain strictly in server environment variables and are never stored in workspace SQLite files.
- Any workspace admin client configured via `connections client` overrides the shared app for that workspace.
