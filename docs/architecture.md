---
title: Architecture
description: How OpenBelt is built: the gateway, Durable Objects on per-object SQLite files, the turn-based runtime, QuickJS sandboxes, and configuration reference.
group: Self-hosting
order: 4
---

# Architecture

OpenBelt is a single Bun + Effect v4 server (`apps/platform/src/entry/server.ts`) combining a stateless HTTP gateway with four Durable Object classes (`WorkspaceDO`, `AppDO`, `McpDO`, and the singleton `ApexDO`) hosted on OpenBelt's own runtime (`packages/runtime/src/`). Every object owns a dedicated SQLite file inside `OPENBELT_DATA`. With `OPENBELT_PROCESSES > 1`, a supervisor spreads workers across one port via `SO_REUSEPORT`, hashes each object to one worker, and routes cross-worker calls over loopback.

```text
browser / agent
      │  <domain>,  <workspace>.<domain>  or  <app>--<workspace>.<domain>
      ▼
 Gateway (apps/platform/src/gateway/index.ts)        host -> workspace (+ app), trace id per request
   base host (email sign-in; gateway/base.ts):
   ├─ /, /auth.md, /start.md, /llms.txt        agent onboarding and base host entry
   ├─ /signin, /_oauth/*, /start ───► ApexDO   base sign-ins, OAuth clients, workspace directory
   └─ /mcp, /_oauth/token ──────────► WorkspaceDO / McpDO  workspace-prefixed token routing
   workspace host:
   ├─ /mcp ─────────────────────────► McpDO (workspace/person)  MCP server calling WorkspaceDO & AppDO
   ├─ /.well-known/oauth-*, /_oauth/* ─► WorkspaceDO            MCP client OAuth
   ├─ /scim/v2/* ───────────────────► WorkspaceDO               SCIM 2.0 directory sync
   └─ /, /settings, /_workspace, /_me, /_ops ─► WorkspaceDO (workspace)
                                        └─► upstream MCP servers and APIs
   app host:
   ├─ /... ─────────────────────────► AppDO (app id)  files, versions, documents, WebSockets, logs
   ├─ /_fn/<name> ──────────────────► AppDO           sandboxed function execution
   ├─ /a/<other>/_db, /_ws, /_fn ───► AppDO           cross-app reads and calls
   ├─ /_hook/<fn> ──────────────────► AppDO           signed external webhooks
   ├─ /_tools, /_tools/call ────────► WorkspaceDO     viewer/workspace connection tools
   └─ /sdk.js                                         SDK served directly by the gateway
```

| Component       | Keyed by                 | Responsibilities                                                                                                                                                                                                                                                                                                                                                       |
| --------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Gateway**     | Stateless                | Resolves host to workspace and app, mints trace ids, serves `/sdk.js`, authenticates viewers (front door or session cookie), checks membership with `WorkspaceDO`, and proxies requests and WebSockets.                                                                                                                                                                |
| **WorkspaceDO** | Workspace id             | People, roles, groups, joining policy, API token hashes ([People & groups](./people.md)), MCP OAuth grants ([MCP](./mcp.md#signing-in-oauth)), connections, sealed tokens, access rules, consents, upstream MCP sessions, OAuth refresh sweeps ([Connections](./connections.md)), app registry and directory cards (so home and search wake no app), and preview TTLs. |
| **AppDO**       | Permanent app id         | Content-addressed files, manifests, live and preview pointers, documents, change log, WebSockets, logs, usage metrics, sealed secrets, and durable jobs (live queries, schedules, triggers, `ctx.later`, preview screenshots). Runs functions in QuickJS WASM sandboxes and commits their writes atomically.                                                           |
| **ApexDO**      | Platform singleton       | Base-host email sign-ins, base OAuth clients, email-to-workspace membership index, workspace creation and domain discovery, trial quotas, and the workspace rename directory.                                                                                                                                                                                          |
| **McpDO**       | Workspace id + person id | Per-person MCP server exposing platform operations, `execute` sandboxes, and rate-limit buckets.                                                                                                                                                                                                                                                                       |

## Packages and layers

The codebase separates Layer-0 shared packages (`packages/`) from deployable apps (`apps/`) with strict downward boundaries enforced by `bun run arch` (`fallow architecture` via `.fallowrc.json`) and `scripts/check/guard/index.ts`:

```text
packages/model/src/       Layer 0: pure schemas, IDs, errors, hosts, openbelt.json config, rules
packages/plugin/src/      Layer 0: public plugin SDK (@openbelt/plugin): hooks, telemetry/audit sinks, file stores, app capabilities
packages/runtime/src/     Layer 0: Durable Objects on SQLite, turns, jobs, sockets, QuickJS sandbox, Chromium
packages/client/src/      Layer 0: browser scripts (*.browser.js, sdk.browser.js) and Solid Studio bundle
apps/platform/src/        Server application in strict layers:
  plugins/                Layer 0.5: contracts, kernel, hosted extensions and built-ins grouped by execution location
    builtin/server/       Platform capabilities and worker processes (WASM, DuckDB, AI, connections)
    builtin/browser/      Browser SDK entry, WebGPU and WebRTC. Each plugin owns client.js and its server registration in index.ts
  lib/                    Layer 1: stateless helpers (HTTP, files, mail, outbound fetch, upstream egress, AI shared helpers, rate limits, redaction, skills)
  activity/               Layer 2: domain modules (acyclic: auth -> connections -> activity; people standalone)
  auth/                            email sign-in, OIDC, OAuth server, device/headless stores, session, front door
  connections/                     upstream MCP servers, APIs, OAuth signins/, access policy, provider catalog
  people/                          people, groups, admission, tokens, avatars
  objects/                Layer 3: Durable Objects (apex/, app/, workspace/, mcp/) extended via WorkspaceObjectModule, ApexObjectModule, and McpToolPack
  web/                    Layer 4: SafeHtml views and static assets (ui/, public/, home/, frame/, pages/) extended via registerInternalUiSlot
  gateway/                Layer 5: stateless HTTP & WebSocket router
  entry/                  Layer 6: server and compiled-binary entrypoints
apps/cli/                 Rust `openbelt` CLI
apps/www/                 Marketing site
```

- **Leaf packages stay pure.** `packages/model`, `packages/runtime`, and `packages/client` import no other workspace package.
- **Dependencies flow strictly downward.** Layer 2 domains never import `objects/`, `web/`, `gateway/`, or `entry/`; `objects/` never imports `web/`, `gateway/`, or `entry/`; `web/` never imports `gateway/` or `entry/`; `gateway/` never imports `entry/`.
- **Zero cycles and complete coverage.** Package cycles, circular imports, loose files at `apps/platform/src/`, and sibling `<name>.ts` + `<name>/` pairs fail `bun run check`. Run `bunx fallow guard <file>` before editing to inspect a file's allowed import zones.

## Why one Durable Object per app

An app's files, documents, realtime feed, and logs are always accessed together. Co-locating them in one SQLite-backed object serves pages in one hop, promotes versions in one transaction, prevents noisy neighbors from sharing a database lock, and reduces idle apps to zero CPU cost.

## The runtime

Platform code targets `packages/runtime/src/` (`Runtime.DurableObject`, `state.storage.sql.exec`, `Runtime.makeCallback`):

- **Single-threaded turns (`events.ts`, `turn.ts`).** Every request, RPC, timer, or WebSocket message queues in the object's mailbox and runs exclusively until it finishes or yields an _away_ wait (another object, sandbox, network, or `Runtime.idle`). Before yielding, writes flush durably so another event can take a turn; when the wait finishes, the event re-enters the queue. Read-modify-write sequences inside a turn never interleave.
  - **One away at a time.** Parallel external calls must share one `Runtime.away(...)` block that does not touch object storage.
  - **Background work.** Use `Runtime.tell(effect)` for fire-and-forget calls to other objects, or `ObjectState.ownEvent(what, effect)` for queued work on the same object (`Effect.forkDetach` is banned by `scripts/check/guard/index.ts`).
  - **Storage and timeouts.** Storage calls (`sql.exec`, `kv`, `transaction`, jobs) are enforced at runtime to run only while holding an active turn. Timeouts use `Runtime.holdingTimeout(duration)` rather than `Effect.timeout*`.
  - **Violation detection.** Any rule violation throws immediately, logs a `turns:` error, and increments `openbelt_turn_violations_total{kind}`. `scripts/proofs/turns.ts`, `scripts/proofs/turns-model/index.ts`, `scripts/proofs/turns-fuzz.ts`, and `scripts/proofs/sim/` verify the turn kernel continuously.
- **SQLite storage (`storage.ts`, `localdb.ts`).** `sql.exec` runs on dedicated worker threads (synced ~1/sec; see [Self-hosting](./running.md#the-data)), `kv` lives in the same SQLite database, and `transaction` wraps both in a savepoint.
- **Durable jobs (`jobs.ts`).** `makeCallback` persists jobs inside the same transaction that schedules them, providing at-least-once delivery across restarts via per-process wake files.
- **Sockets (`socket.ts`, `serve.ts`).** The gateway bridges browser WebSockets to the owning object (over loopback if hosted by another worker).
- **QuickJS sandboxes (`sandbox.ts`, `sandbox-process.ts`, `sandbox-confine.ts`).** Functions and agent `execute` calls run in QuickJS WASM inside per-workspace sandbox processes (never shared across workspaces, running as `nobody` in Docker) confined via Linux Landlock + seccomp or macOS `sandbox_init` (no filesystem, no exec, no sockets, no cross-process signals). Each concurrent call gets a memory-capped WASM instance.
- **Browser (`browser.ts`) and lifecycle (`actor.ts`, `supervisor.ts`).** `check_app` launches isolated headless Chromium sessions. Objects wake on demand and sleep after 10 minutes idle with no open sockets. Each deployment instance isolates its data in a namespace folder under `OPENBELT_DATA`.

## Why not workerd

OpenBelt preserves the Durable Object programming model so platform code remains portable to Cloudflare's `workerd`, but runs its own Bun runtime for throughput and isolation. Benchmarked on a Hetzner CCX33 (3 runs each, `workerd 1.20261115.1` with functions and `check_app` stubbed):

| Metric                             | Bun runtime | workerd  |
| ---------------------------------- | ----------- | -------- |
| App pages/sec (32 clients)         | 1,748       | 704      |
| App pages p99                      | 29 ms       | 91 ms    |
| Document writes/sec (32 clients)   | 551         | 282      |
| p99 at 1,000 pages/sec             | 2 ms        | 42 ms    |
| Broadcast to 10,000 sockets p99    | 137 ms      | 1,264 ms |
| Restart with 2,000 objects on disk | 409 ms      | 27 ms    |
| Memory while serving pages         | 638 MB      | 392 MB   |

While `workerd` restarts faster and uses less memory, standalone `workerd` cannot enforce per-script CPU or memory caps on user code (`while (true) {}` blocks the process and memory bombs abort it). Running QuickJS sandboxes, Chromium checks, and SQLite backups alongside the objects in Bun avoids operating two separate runtimes.

## Workspaces and hosts

The first DNS label identifies the workspace (`acme.<OPENBELT_HOST>`), and each app gets its own origin (`<app>--<workspace>.<OPENBELT_HOST>`, parsed in `packages/model/src/hosts.ts`). The gateway passes the caller app in `x-openbelt-caller` and serves `/_db` and `/_tools` only to that app's own origin. Reserved labels (`www`, `staging`, `api`, `admin`, `docs`, `status`, `mail`, `dev`, `pr`) cannot be workspace names. Workspaces share no objects, data, or tokens.

### Workspace names and ids

A workspace's **id** (`WorkspaceId`) is its original creation name and never changes; all Durable Object keys and base-host tokens reference the id. Its **name** (`WorkspaceName`) is the live hostname label, which admins can change ([Renaming the workspace](./people.md#renaming-the-workspace)).

`ApexDO` stores renamed workspaces in `workspace_names` (every current and historical name, max 10 per workspace), `workspace_current`, and `workspace_ids`. Unrenamed workspaces need no rows. Every worker caches the small rename table in memory (`apps/platform/src/objects/apex/workspace-names.ts`) and refreshes it every 2 seconds (or within 250 ms on a cache miss under email sign-in), redirecting page requests on historical hosts via `308` while routing API and MCP calls transparently.

## Configuration

For every feature toggle and capability gate across dev, self-hosted, and hosted deploys, see [Feature flags](./feature-flags.md).

| Setting                                                                    | Default                  | Purpose                                                                                                                                                 |
| -------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENBELT_HOST`                                                            | `localhost`              | Wildcard domain for workspaces (`<ws>.`) and apps (`<app>--<ws>.`).                                                                                     |
| `OPENBELT_BASE_HOST`                                                       | `OPENBELT_HOST`          | Dedicated domain under email sign-in for landing pages, sign-in, and shared `/mcp`.                                                                     |
| `OPENBELT_PUBLIC_HOST`                                                     | none                     | Dedicated domain under email sign-in for `"public"` apps (`<app>--<ws>.<public-host>`).                                                                 |
| `OPENBELT_APP_PAGES`                                                       | `frame`                  | `frame` redirects app-host browser loads into `/a/<app>/...`; `host` serves directly.                                                                   |
| `OPENBELT_DEFAULT_WORKSPACE`                                               | `acme`                   | Workspace used for hosts without a workspace label.                                                                                                     |
| `OPENBELT_PORT`                                                            | `1337`                   | HTTP listen port.                                                                                                                                       |
| `OPENBELT_PROCESSES`                                                       | `1`                      | Worker count (`auto`: 1 per 2 CPUs, max 4; default in `compose.yaml`).                                                                                  |
| `OPENBELT_DATA`                                                            | `~/.openbelt/data`       | Root directory for per-object SQLite files ([Self-hosting](./running.md#the-data)).                                                                     |
| `OPENBELT_NAMESPACE`                                                       | `openbelt`               | Subdirectory inside `OPENBELT_DATA` for this instance.                                                                                                  |
| `OPENBELT_ADMIN_TOKEN`                                                     | required                 | Operator bearer token for `/_ops/*` routes.                                                                                                             |
| `OPENBELT_SECRETS_KEY`                                                     | required                 | AES-GCM key sealing connection tokens, app secrets, and webhook secrets.                                                                                |
| `OPENBELT_SESSION_SECRET`                                                  | `OPENBELT_ADMIN_TOKEN`   | Signs browser session cookies. Set separately in production.                                                                                            |
| `OPENBELT_SIGNIN`                                                          | `local`                  | Viewer auth mode: `local` (loopback-only), `tailscale`, or `email`.                                                                                     |
| `OPENBELT_SIGNIN_ALLOW`                                                    | anyone                   | Comma-separated emails and `@domains` permitted under `OPENBELT_SIGNIN=email`.                                                                          |
| `OPENBELT_MAIL_TOKEN`                                                      | none                     | Cloudflare Email Sending token (`OPENBELT_MAIL_ACCOUNT`, `OPENBELT_MAIL_FROM`).                                                                         |
| `OPENBELT_UPLOADS`                                                         | `off`                    | Enable (`on`) or disable (`off`) app file uploads ([Self-hosting](./running.md#files)).                                                                 |
| `OPENBELT_FILES`                                                           | local disk               | File store backend for app uploads and spilled deploy assets: local disk or `s3://<key>:<secret>@<host>/<bucket>` ([Self-hosting](./running.md#files)). |
| `OPENBELT_MAX_FILE_MB` / `OPENBELT_BLOB_SPILL_KB` / `_INLINE_APP_MB`       | `10` / `64` / `16`       | Per-file deploy cap (MB), external blob spillover threshold (KB), and per-app inline SQLite blob cap (MB).                                              |
| `OPENBELT_BLOB_CACHE_MB` / `OPENBELT_BLOB_GC_HOURS`                        | `4096` / `24`            | Local NVMe LRU cache size (MB, remote stores only) and delayed GC grace period (hours) for unreferenced external deploy blobs.                          |
| `OPENBELT_FILES_MAX_MB` / `_WORKSPACE_MB` / `_DISK_FLOOR_MB`               | `100` / `10240` / `2048` | File size, workspace uploads and disk headroom in MiB. The hosted upload default is 512000 MiB for workspaces explicitly assigned Enterprise.           |
| `OPENBELT_FILES_IN_FLIGHT` / `_ORPHAN_HOURS` / `_SWEEP_SECONDS`            | `16` / `24` / `3600`     | Concurrent upload streams, orphan file TTL, and partial-upload sweep interval.                                                                          |
| `OPENBELT_PUBLIC_APP_WRITES_PER_MINUTE` / `_ADDRESS_SHARE` / `_DATA_SHARE` | `6000` / `2` / `50`      | Public-host rate cap, single-IP percent share, and max percent of app storage writable publicly.                                                        |
| `OPENBELT_CLI_DIR`                                                         | `apps/cli/dist`          | Directory of prebuilt `openbelt` CLI binaries served at `/install` and `/_cli/*`.                                                                       |
| `OPENBELT_CHROME_PATH`                                                     | auto-detected            | Path to local Chrome/Chromium executable for `check_app`.                                                                                               |
| `OPENBELT_ALLOW_LOCAL_CONNECTIONS`                                         | off                      | `1` permits `http://localhost` MCP connections (local dev and verify only).                                                                             |
| `OPENBELT_DOOR_PORT` / `OPENBELT_HTTPS_PORT`                               | none                     | Local `bun run dev` owner door and tailnet HTTPS ports.                                                                                                 |
| `OPENBELT_PREVIEW_TTL_SECONDS`                                             | 7 days                   | Idle lifetime before unused preview environments expire.                                                                                                |
| `OPENBELT_HIDDEN_SOCKET_SECONDS`                                           | 5 minutes                | Delay before hidden browser tabs close WebSockets so apps can sleep.                                                                                    |
| `OPENBELT_CHECK_TIME_LIMIT_SECONDS` / `OPENBELT_FUNCTION_SECONDS`          | `30` / `30`              | Max wall time for `check_app` and function runs.                                                                                                        |
| `OPENBELT_SANDBOX_WARM_SECONDS` / `OPENBELT_LIVE_CLOCK_SECONDS`            | `30` / `60`              | Extra warm sandbox retention and live-query clock refresh interval.                                                                                     |
| `OPENBELT_REFRESH_HOLD_SECONDS` / `OPENBELT_REFRESH_BACKOFF_SECONDS`       | `60` / `30`              | OAuth refresh cooldown after a 401 and initial transient-error backoff.                                                                                 |
| `OPENBELT_OAUTH_ACCESS_TTL_SECONDS`                                        | 30 days                  | Sliding idle TTL for MCP OAuth access tokens.                                                                                                           |
| `OPENBELT_JOURNAL` / `OPENBELT_TURNS_REPORT`                               | none                     | Diagnostic turn replay journal (`scripts/ops/replay/index.ts`) and turn-violation report output directories.                                            |
| `OPENBELT_PLUGINS` / `OPENBELT_PLUGIN_CONFIG` / `OPENBELT_PLUGIN_WATCH`    | none / `{}` / off        | Local platform plugin entry paths, JSON config map by plugin id, and `1` for dev file-watch hot-reload ([Platform plugins](./plugins.md)).              |

## Current architectural limits

- **Single-machine storage.** Each deployment keeps its SQLite files on one server's disk; scale horizontally by running separate deployments rather than clustering one workspace across nodes.
- **Custom domains.** Workspaces and apps use subdomains under `OPENBELT_HOST` (and `OPENBELT_PUBLIC_HOST`) rather than arbitrary per-app custom domains.
