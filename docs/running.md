---
title: Self-hosting
description: Run OpenBelt with Docker or the compiled binary (Linux and macOS): DNS, HTTPS, sign-in, SQLite storage, backups, uploads, logs, limits, and restarts.
group: Self-hosting
order: 1
---

# Self-hosting

OpenBelt runs on a single machine or server from one Docker image or a compiled binary (Linux and macOS, x64 and arm64). Every workspace, app, and MCP session stores its state in its own SQLite file on a local volume, so there is no external database to manage.

## Quick start with Docker

`compose.yaml` starts the platform (`Dockerfile`: Bun, Chromium for `check_app`, and the server) with its state on the `openbelt-data` volume:

```sh
OPENBELT_HOST=openbelt.example.com docker compose up -d
```

- **Network binding and sign-in.** Compose binds port `1337` to `127.0.0.1` and defaults to `OPENBELT_SIGNIN=tailscale`, which expects a trusted identity proxy in front of the server. Set `OPENBELT_SIGNIN=email` for email code or OIDC sign-in on a public domain. On your own computer without a proxy, `OPENBELT_SIGNIN=local` binds `127.0.0.1` by default, signs loopback requests in as your local user, and refuses non-loopback `OPENBELT_BIND` addresses. Only change `OPENBELT_BIND` if you keep authentication enabled.
- **Generated keys.** On a fresh volume, if `OPENBELT_SECRETS_KEY` or `OPENBELT_ADMIN_TOKEN` is unset, the supervisor generates them into `/data/<namespace>/secrets.key` and `/data/<namespace>/admin-token.key` (`0600`) and logs their paths. Read the generated admin token with:

```sh
docker compose exec openbelt cat /data/openbelt/admin-token.key
```

> [!WARNING]
> Back up `OPENBELT_SECRETS_KEY` (or `/data/<namespace>/secrets.key`). It seals every connection token, app secret, and webhook secret. If existing SQLite files are present without the matching key, OpenBelt refuses to start rather than generating a replacement key that cannot decrypt stored secrets.

## Running on a server

### Domains and DNS

Workspaces live at `<workspace>.<OPENBELT_HOST>` and apps at `<app>--<workspace>.<OPENBELT_HOST>`. Because each workspace and app occupies a single DNS label under `OPENBELT_HOST` (up to 63 characters total, with `--` reserved as the separator), one wildcard DNS record and one wildcard TLS certificate cover every workspace and app.

Point these DNS records (A and AAAA) at your server:

| Variable               | DNS records             | Role                                                                                                                                                                                                                                 |
| ---------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OPENBELT_HOST`        | `<host>` and `*.<host>` | Workspaces (`<ws>.<host>`) and apps (`<app>--<ws>.<host>`).                                                                                                                                                                          |
| `OPENBELT_BASE_HOST`   | `<base-host>`           | Optional separate domain under `OPENBELT_SIGNIN=email` for landing pages, sign-in, and the shared `/mcp` endpoint (for example, `openbelt.com` beside `openbelt.app`). Keeps app cookies and SameSite context isolated from sign-in. |
| `OPENBELT_PUBLIC_HOST` | `*.<public-host>`       | Optional separate domain under `OPENBELT_SIGNIN=email` for apps with `"public"` in `openbelt.json` (`<app>--<ws>.<public-host>`). Visitors are never signed in and no cookies are set.                                               |

One configured domain may never be a subdomain of another; OpenBelt refuses that layout at startup.

### HTTPS and reverse proxy

Run the bundled Caddy proxy (`deploy/Caddyfile`) on ports 80 and 443 while keeping OpenBelt bound to `127.0.0.1`:

```sh
OPENBELT_SIGNIN=email OPENBELT_HOST=openbelt.example.com OPENBELT_BIND=127.0.0.1 docker compose --profile tls up -d
```

The bundled proxy needs `OPENBELT_SIGNIN=email`. Under Compose's default (`tailscale`), OpenBelt answers `403` to every page that comes through this proxy, because the proxy says nothing about who is viewing.

- **On-demand certificates.** Caddy queries `/_tls/ask` before issuing a Let's Encrypt certificate. OpenBelt approves only `OPENBELT_HOST`, `OPENBELT_BASE_HOST`, the default workspace, active workspaces, and existing apps, so random hostnames cost nothing.
- **Wildcard certificates.** Let's Encrypt caps new certificates at 50 per registered domain per week. Once you host more than a few dozen apps, or when serving `OPENBELT_PUBLIC_HOST`, use a DNS-challenge build of Caddy (`deploy/caddy.Dockerfile`) with `CLOUDFLARE_DNS_API_TOKEN` for a single `*.<domain>` certificate, or place the domain behind Cloudflare's proxy.
- **Private networks.** Set `OPENBELT_TLS=internal` to test with Caddy's internal CA (note that `check_app`'s Chromium trusts only public certificate authorities).
- **Custom proxies.** Forward the original `Host` header and set `X-Forwarded-Proto: https`. Ensure the external URL is reachable from inside the container so `check_app` can load apps. OpenBelt compresses text responses of 1 KB or larger itself and handles `If-None-Match` (`304`), so disable proxy-level gzip compression (which breaks `206` range responses).

### Sign-in and access

Choose how OpenBelt identifies people with `OPENBELT_SIGNIN` (see [Who is viewing](./viewers.md#who-says-so)):

| Mode        | How people sign in                                                                                                            | Key settings                                                                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tailscale` | Trusted front door sets `Tailscale-User-Login` and `Tailscale-User-Name` (for example, `tailscale serve` or a private proxy). | Keep OpenBelt unreachable outside the proxy, or set `OPENBELT_FRONT_DOOR_SECRET`.                                                                |
| `email`     | 6-digit email codes, optional Google OAuth, and optional company OIDC SSO.                                                    | `OPENBELT_MAIL_TOKEN`, `OPENBELT_MAIL_ACCOUNT`, `OPENBELT_GOOGLE_CLIENT_ID` / `_SECRET`, `OPENBELT_SSO_ISSUER` / `_CLIENT_ID` / `_SECRET`.       |
| `local`     | Automatic loopback-only sign-in as your local OS user (`<user>@localhost`, workspace admin).                                  | Binds `127.0.0.1` by default; refuses non-loopback `OPENBELT_BIND` or proxied requests. Optional: `OPENBELT_LOCAL_EMAIL`, `OPENBELT_LOCAL_NAME`. |

- **Who can join.** A workspace made on your own server (one claimed with the `/_ops/claims` link below) starts open: under `OPENBELT_SIGNIN=email`, anyone who signs in with any email address joins it as a member on their first visit. To let in only the people you invite, run `openbelt workspace joining invite` or change it on **Settings > People** ([Joining](./people.md#joining-open-or-invite-only)).
- **Closing sign-ups.** Under `OPENBELT_SIGNIN=email`, set `OPENBELT_SIGNIN_ALLOW` to a comma-separated list of allowed emails and `@domains` (for example, `ada@acme.com,@acme.com`) to restrict new sign-ins without logging out existing sessions.
- **Operator routes.** `/_ops/*` routes require `Authorization: Bearer <OPENBELT_ADMIN_TOKEN>`. The bundled proxy (`deploy/Caddyfile`) answers `404` to `/_ops/*`, so a leaked admin token is no use from the internet. Call these routes on the server itself, at OpenBelt's own port. `Host` names the workspace, and `X-Forwarded-Proto: https` makes the links in the answer use your public address. On a new server under `OPENBELT_SIGNIN=email`, this makes the link that signs in the first workspace admin:

```sh
curl -X POST http://127.0.0.1:1337/_ops/claims \
  -H "Host: acme.openbelt.example.com" -H "X-Forwarded-Proto: https" \
  -H "Authorization: Bearer $OPENBELT_ADMIN_TOKEN"
```

- **Your own proxy.** Refuse `/_ops/*` there too, or allow it only from loopback or your private tailnet.
- **Sessions.** Set `OPENBELT_SESSION_SECRET` separately from `OPENBELT_ADMIN_TOKEN` so an admin token leak cannot forge browser sessions.

### Processes, sandboxes, and browsers

- **Multi-process scaling.** Set `OPENBELT_PROCESSES` (`compose.yaml` defaults to `auto`: 1 process per 2 CPUs, up to 4). A supervisor (`packages/runtime/src/supervisor.ts`) binds one shared port via `SO_REUSEPORT`, hashes each Durable Object to one process, routes cross-process calls over loopback, shares one sandbox pool, and restarts a crashed worker in about 1.4 seconds.
- **Function sandboxes.** App functions and agent `execute` calls run in QuickJS compiled to WASM inside isolated sandbox processes (never shared across workspaces, running as `nobody` in the container). On Linux, sandboxes confine themselves with Landlock (kernel 5.13+, TCP rules on 6.7+) and seccomp (no sockets, no `ptrace`, self-signals only).
- **Headless browser (`check_app`).** By default (`OPENBELT_BROWSER=local`), the image runs its pinned Chromium as uid `990` with a clean environment and egress blocking (`169.254.169.254` and private networks are refused). `compose.yaml` mounts `deploy/seccomp.json` so Chromium's user-namespace sandbox works inside Docker. To offload headless Chrome, set `OPENBELT_BROWSER=cloudflare` (with `OPENBELT_BROWSER_CF_ACCOUNT` and `OPENBELT_BROWSER_CF_TOKEN`), `OPENBELT_BROWSER=cdp` (with `OPENBELT_BROWSER_CDP_URL` and optional `OPENBELT_BROWSER_CDP_TOKEN`), or `OPENBELT_BROWSER=off`. Set `OPENBELT_CHROME_PATH` to use a custom local Chrome binary.
- **App category classifier (`OPENBELT_CLASSIFIER`).** Apps can declare `"category"` and silent search `"tags"` in `openbelt.json`, or owners/admins can pin them on the App page. When omitted, `OPENBELT_CLASSIFIER` (`auto` default, `cloudflare`, `ai`, `clef`, or `off`) classifies apps asynchronously in the background: `cloudflare` calls Cloudflare Workers AI (`@cf/cloudflare/clef` via `OPENBELT_CLASSIFIER_CF_ACCOUNT` and `OPENBELT_CLASSIFIER_CF_TOKEN`), `clef` calls a self-hosted Clef-compatible endpoint (`OPENBELT_CLASSIFIER_URL` and optional `OPENBELT_CLASSIFIER_TOKEN`), and `ai` reuses `OPENBELT_AI_API_KEY` (`OPENBELT_AI_MODEL_FAST`). In `auto` mode, OpenBelt uses whichever of those is configured, or makes no outbound calls when none is set.
- **Memory limit.** `compose.yaml` sets `mem_limit: ${OPENBELT_MEMORY_LIMIT:-4g}` (6 GB on an 8 GB server). Under memory pressure, the platform sets `oom_score_adj` so the kernel terminates sandbox processes and browsers before platform workers.

### Upgrading from OpenBelt Desktop

This release removes the native host and local Studio runners. Back up the data directory before upgrading. Workspace startup drops desktop device registrations, install requests and local Studio leases.

1. Check live apps, previews and any versions you may roll back to. Remove imports of `desktop` from `/sdk.js`. An unresolved named import stops the whole module from loading, even in a browser.
2. Move `desktop.crossOriginIsolated: true` to the top level of `openbelt.json`, then remove the `desktop` block. Replace native calls with browser features where available. Test and publish these versions before upgrading. Keep a browser-ready version for rollback.
3. Add any new MCP connections by URL. Existing connections remain. Configure an AI provider for hosted Studio if you used the local runner.

Browsers that support installation can use the manifest on the app host. Browser installs do not support system-wide shortcuts, tray menus or floating native windows.

### Zero-downtime upgrades and restarts

Pull the new image and recreate the container while keeping the `openbelt-data` volume intact:

```sh
docker compose pull && docker compose up -d
```

On `SIGTERM`, the server performs an ordered shutdown (`packages/runtime/src/shutdown.ts`): `/_health` returns `503` for 600 ms while requests finish (up to 5 s), Durable Objects flush and sleep (up to 6 s), sandbox processes stop, and OTLP batches flush (typically 1 to 4 seconds, 22 s maximum). Keep `stop_grace_period` at `30s` or higher so Docker never cuts a clean shutdown short. With `OPENBELT_PROCESSES` above 1, a `SIGTERM` that arrives while the processes are still starting is kept until each one serves, then the same shutdown runs: a process that has not started serving yet can already hold objects the others call.

To upgrade without client errors, configure your reverse proxy to hold incoming requests while the container restarts and retry once `/_health` returns `200`:

```caddyfile
https:// {
	reverse_proxy openbelt:1337 {
		lb_try_duration 30s
		lb_try_interval 100ms
		health_uri /_health
		health_interval 250ms
		health_timeout 1s
		health_passes 1
		health_fails 1
		fail_duration 1s
	}
}
```

Open pages automatically reconnect their WebSockets with `?since=` and replay missed changes; MCP sessions continue across the restart.

> [!NOTE]
> Never roll back past a version that introduced a new alarm job kind that the older version neither runs nor drains, or the older server will retry those pending jobs every 30 seconds indefinitely.

## Compiled server

Install and start the latest compiled server archive in one command:

```sh
curl -fsSL https://openbelt.com/server | sh
```

The installer verifies `SHA256SUMS`, unpacks the release under `~/.local/share/openbelt/server`, links `~/.local/bin/openbelt-server` (and `~/.local/bin/openbelt` from the bundled CLI if not already installed), starts the server in the background at `http://acme.localhost:1337` with `OPENBELT_SIGNIN=local` on `127.0.0.1` (automatically picking the next free port if `1337` is busy), and offers to connect local AI agents in the same terminal. Run without a terminal (CI, an agent's shell), it prints `Connect an agent: openbelt install <url>` instead of asking. Pass `--dry-run` to check the download, `--install-only` to install without starting it, `--foreground` to stay attached, or `--no-agents` to skip agent setup (`apps/platform/src/plugins/builtin/server/downloads/server-install.sh`).

Manage the background server or run it manually in the foreground (for systemd or your own domain):

```sh
openbelt-server status
openbelt-server logs -f
openbelt-server restart
openbelt-server stop
openbelt-server token
OPENBELT_SIGNIN=email OPENBELT_BIND=127.0.0.1 OPENBELT_FRONT_DOOR_SECRET="$(openssl rand -hex 32)" \
  OPENBELT_HOST=openbelt.example.com OPENBELT_DATA=/var/lib/openbelt openbelt-server
```

- **Behind a reverse proxy, set the sign-in mode.** Without `OPENBELT_SIGNIN` the server runs in local mode, which listens on `127.0.0.1` only and answers `403` to every page a proxy forwards (a request with `X-Forwarded-For`). Use `OPENBELT_SIGNIN=email` or `tailscale` ([Sign-in and access](#sign-in-and-access)).
- **With the proxy on the same machine, set `OPENBELT_FRONT_DOOR_SECRET`.** Without it, OpenBelt treats every loopback request as coming from a trusted front door and believes its `Tailscale-User-Login` header, which a plain reverse proxy passes on from the visitor. With the secret set, OpenBelt believes that header, and `X-Forwarded-For`, only on a request that carries the secret in `X-OpenBelt-Front-Door`. A proxy that sends the secret must also remove `Tailscale-User-Login` and `Tailscale-User-Name` from incoming requests and set `X-Forwarded-For` itself.
- **Data.** The installed server keeps its data in `~/.openbelt/data` (`OPENBELT_DATA` moves it). Its log (`server.log`) and the generated `admin-token.key` and `secrets.key` are in `~/.openbelt/data/openbelt/`.
- **After a reboot.** The background server is a detached process, not a system service: it does not start again after a reboot. Run `openbelt-server start` again, or run `openbelt-server` in the foreground under a service manager such as systemd.

Re-running the installer (or `openbelt-server start` after upgrading the binary) automatically stops the old background server and restarts the new version on the same port.

The installer takes the latest release. To install one release, such as the one before an upgrade you want to test or go back from, give it that release's download address:

```sh
curl -fsSL https://openbelt.com/server |
  OPENBELT_SERVER_BASE_URL=https://github.com/janedogco/openbelt/releases/download/v2026.12.07.0023 sh
```

Every release and its tag is on [the releases page](https://github.com/janedogco/openbelt/releases). `OPENBELT_SERVER_DIR` moves the server's files (default `~/.local/share/openbelt/server`) and `OPENBELT_INSTALL_DIR` the `openbelt-server` and `openbelt` links (default `~/.local/bin`). The note on going back under [Zero-downtime upgrades and restarts](#zero-downtime-upgrades-and-restarts) applies here too.

### Automations

Open **Settings → Automations** to search your schedules, inspect the last 30 results per automation, open a published app, pause, resume or retry the latest failed run. Each automation has a SQLite-backed Durable Object. Keep the server running. No separate worker is needed.

Choose **Ask agent** and describe a task, for example "Write me a short language exercise at 8 AM on weekdays." Review the proposed instructions, time zone, model and destination. Reply with changes or type **yes** to save. Drafts expire in 30 minutes. Open an existing personal automation to ask for changes. Drafting and execution use your personal OpenCode Go, OpenAI or ChatGPT connection. A missing or different provider fails the run without falling back to a shared key.

An MCP agent with full access can use `automation_ask` or save a complete schedule directly with `automation_save`. Use the same ID to update it. You can save up to 20 schedules per workspace before connecting a provider. For example:

```json
{
  "id": "practice",
  "name": "Language practice",
  "instructions": "Write one short French exercise with an answer key.",
  "at": "08:00",
  "timeZone": "America/Edmonton",
  "days": "weekdays",
  "provider": "opencode",
  "model": "glm-5.3-flash",
  "output": "text",
  "collection": ""
}
```

Use `daily`, `weekdays` or a three-letter weekday such as `mon`. Saving or resuming after the scheduled time can run today's task immediately. Choose `output: "text"` for plain text in history or, with a collection, a dated page with clickable HTTPS citations. Choose `output: "app"` and a collection for a complete model-written HTML page with inline scripts and styles. It runs in a sandboxed frame without workspace access. The model can supply the title and link label. The label defaults to Open.

Optional `sources` lists up to five public HTTPS URLs. Every run reads each once without credentials or redirects and sends the first 16,000 characters per source to your model. Responses over 1.5 MB count as unavailable. If all sources fail, the run retries. Use trusted public URLs without secrets. Check the proposed URLs before confirming a draft. Source content can influence model output. Check generated claims and links before relying on them.

Existing personal game and research schedules convert automatically to app and text instructions with the same IDs, collections and history. Update clients that save schedules to send `app` or `text`. In self-hosted rule files replace those old kinds with `kind: "agent"`, instructions, an output and any source URLs before upgrading.

#### Self-hosted server rules

Operators can additionally configure fixed schedules and rules that react to data changes in another app.

1. Choose one workspace and one owner. Run `whoami` as that person over MCP. Use its `workspace`, `workspace_id` and `person.id` below. The server operator can run actions as that person and use their connected plan. Only a trusted operator should be able to edit the file, its directory or the server environment.
2. Create the destination collections in Apps. Open `/_collections` in the signed-in workspace to find each collection's `id`. For a temperature rule, get each app's `app_id` from `app_files`. The owner must own both apps.
3. Save the JSON below outside your apps. Replace the example IDs and remove any unused rules. Set `OPENBELT_ROUTINES` to the absolute file path and restart the server. For this example, also set `OPENBELT_ROUTINE_GO` to an OpenCode Go key and connect ChatGPT as the owner. A temperature rule works with `"connections": {}` and AI disabled.
4. Open **Settings → Automations** to see recent runs and pause or resume a rule. **Run now** (or `automation_run` with the agent ID) queues an extra run of an active scheduled agent. **Run now** opens the live run. To return to it, select **Running** or the active row in **Runs**. The heading follows the current step. **Run details** shows the start time and model, and **Event log** lists step times. Manual runs have their own history entries and apps, and leave the next scheduled run in place. The owner's `automations_list` MCP call with access to all apps shows up to 30 recent results per rule. For entries with `hasTranscript: true`, the owner can pass `{"transcript":{"id":"arcade","updated":123}}` to `automations_list` with the Everything level on all apps, using the rule ID and the entry's actual `updated` value. This returns the prompt including source excerpts, the model's text before formatting and the stop reason when available. Failed calls may have only a prompt. Transcripts expire with their history entries. Reading a saved exchange does not use external connections or require access to them. With full access, the owner can also use `automation_set_paused` with `id` and a boolean `paused`. Edit the file and restart to change the rules. Unset the variable to remove file rules. Use `OPENBELT_PLUGINS=-automations` and restart to disable the plugin.

```json
{
  "workspace": "acme",
  "workspaceId": "acme",
  "owner": "p_3f9c0a1b2c3d4e5f",
  "timeZone": "UTC",
  "connections": {
    "coding": { "provider": "opencode", "source": "OPENBELT_ROUTINE_GO" },
    "reading": { "provider": "chatgpt", "source": "personal" }
  },
  "routines": [
    {
      "id": "arcade",
      "kind": "agent",
      "output": "app",
      "instructions": "Build an original one-button game with a score and restart button.",
      "at": "07:00",
      "collection": "games-id",
      "connection": "coding",
      "model": "gpt-6-luna"
    },
    {
      "id": "watch",
      "kind": "agent",
      "output": "text",
      "instructions": "Summarize new releases and cite the originals.",
      "sources": ["https://api.github.com/repos/oven-sh/bun/releases?per_page=3"],
      "at": "08:00",
      "collection": "reports-id",
      "connection": "reading",
      "model": "gpt-6-luna"
    },
    {
      "id": "heat",
      "kind": "threshold",
      "source": "weather",
      "sourceId": "weather-app-id",
      "collection": "readings",
      "document": "outside",
      "field": "c",
      "below": 10,
      "resetAt": 11,
      "maxAgeSeconds": 120,
      "target": "switches",
      "targetId": "switches-app-id",
      "fn": "setpower",
      "channel": "heater"
    }
  ]
}
```

Each ID starts with a lowercase letter followed by up to 20 lowercase letters or digits. Keep IDs stable. They identify the rule's pause state and history. Pausing prevents new runs. Work already in progress may finish.

#### Scheduled agents

The daily rule creates a dated app such as `arcade-2026-12-13`. Its internal writer has access to that app alone and no connection grants. Publication refuses to overwrite an existing app. Normal app visibility applies. A personal collection organizes apps and does not make them private.

- A personal connection requires the owner's current provider to match `chatgpt` or `opencode`. Reconnecting the same provider can change the account used. Other sources name environment variables starting with `OPENBELT_ROUTINE_`. Use `opencode` or `openai` for a provider key, or `local` with an integer `port` for a trusted Responses API at `http://127.0.0.1:<port>/v1`. Check subscription eligibility, limits and overage settings with the provider.
- On restart the plugin resumes pending work or runs today's due rule. It skips missed days. Each run has up to three attempts and a model deadline of 270 seconds for apps or 180 seconds for text per attempt. An interruption before the draft is stored can repeat inference. After that, the server reuses the draft, verifies the live files and adds the app to the chosen collection. Changing the definition stops retries for the old version. Completed runs leave manual changes alone.

#### Temperature rule

Write a document with `c` (a number), `unit` (`"C"`), `seq` (an increasing nonnegative integer) and `observedAt` (Unix time in milliseconds) to `readings/outside`. Restrict writes to trusted producers. The rule trusts future versions of both apps. Anyone who can write the reading can cause the target function to run as the owner.

A committed live write wakes the rule. Startup and resume also read the latest document. The rule ignores malformed, future, expired or repeated readings. Below 10 °C it requests on. At 11 °C or above it requests off. Between them it keeps the previous setting. Consecutive readings on the same side do not send another command.

The target function receives `{on, seq, channel, key}`. **Set the requested state** and deduplicate external effects by `key`. Delivery can repeat after an interruption. On failure the rule checks the latest reading again after 30 seconds. Overwriting one document can skip intermediate readings. Use this when only the current state matters.

### From local mode to email sign-in

A workspace made in local mode has one admin, `<user>@localhost`, who also owns its apps. Both stay that way under email sign-in, and no mail reaches that address, so make your real address an admin before you switch. On the running local server:

```sh
curl -X POST http://acme.localhost:1337/_ops/workspace-admins \
  -H "Authorization: Bearer $(cat ~/.openbelt/data/openbelt/admin-token.key)" \
  -H "content-type: application/json" -d '{"email": "ada@example.com"}'
```

`openbelt people invite ada@example.com --role admin` and the invite form on **Settings > People** do the same. Then restart with `OPENBELT_SIGNIN=email` and sign in as that address. The apps keep `<user>@localhost` as their owner; a workspace admin can deploy, change and delete every app ([People & groups](./people.md#who-can-do-what)). On a new install, start the server with `OPENBELT_LOCAL_EMAIL=ada@example.com` instead: local mode then signs you in as that address, and it is the workspace's admin from the first request.

Each archive contains `openbelt-server` (a self-contained Bun executable), `VERSION`, and the runtime assets (`brand/`, `docs/`, starters, QuickJS WASM, icons, and CLI builds). It accepts the exact same `OPENBELT_*` environment variables as Docker and includes built-in backup commands:

```sh
./openbelt-server data backup /var/backups/openbelt --data /var/lib/openbelt
./openbelt-server data restore /var/backups/openbelt --data /var/lib/openbelt
./openbelt-server data restore-backup s3://bucket/prefix /var/lib/openbelt
```

Chromium is not bundled in the tarball. Install Chromium on the host (or set `OPENBELT_CHROME_PATH`), configure a remote browser (`OPENBELT_BROWSER=cloudflare` or `cdp`), or disable browser checks (`OPENBELT_BROWSER=off`).

## The data

Each Durable Object (workspace, app, MCP session, and the platform's `ApexDO`) keeps its state in a dedicated SQLite file under `OPENBELT_DATA` (Docker default `/data`):

```text
<OPENBELT_DATA>/<OPENBELT_NAMESPACE>/<object>-<key hash>.sqlite
```

- **Durability.** Commits write to the file's WAL and sync to disk roughly once per second (`OPENBELT_LOCAL_DB_SYNC=SECOND`, default). Process crashes (`SIGKILL`) lose zero acknowledged writes; power loss or kernel panic can lose at most about 1 second of acknowledged writes. Set `OPENBELT_LOCAL_DB_SYNC=FULL` to fsync every commit if you prefer strict per-commit durability over throughput.
- **Worker threads.** App SQLite I/O runs on dedicated worker threads (`OPENBELT_DB_THREADS`, default `4` per process), plus one dedicated control thread for `ApexDO`, `WorkspaceDO`, and `McpDO`, so disk syncs do not block HTTP requests.
- **Lifecycle and locking.** Objects wake on first request and sleep after 10 minutes idle with no open WebSockets (`OPENBELT_ACTOR_SLEEP_SECONDS`, default `600`). A process locks every SQLite file it opens; a competing process waits up to `OPENBELT_LOCAL_DB_WAIT_MS` (15 s) before refusing. Scheduled jobs and retries are stored in the process's wake file so restarts re-arm them automatically.

### Backups

#### Live local backups

Take a consistent snapshot while OpenBelt is running:

```sh
# Inside Docker
docker compose exec openbelt bun run data backup /data/backups/snap-1 --data /data

# Compiled binary or checkout
openbelt-server data backup /var/backups/snap-1 --data /var/lib/openbelt
```

The command holds `<data>/.snapshot.lock` so no SQLite file checkpoints or closes during the copy; on copy-on-write filesystems (APFS, btrfs, XFS), cloning takes milliseconds. Restore with the platform stopped:

```sh
openbelt-server data restore /var/backups/snap-1 --data /var/lib/openbelt
```

Without `--data`, both commands use `OPENBELT_DATA`, or `~/.openbelt/data` when it is unset. That is where the installed server keeps its data, so there `openbelt-server data backup <dest>` and `openbelt-server data restore <backup>` need no flag. `--data` is the data directory (the folder that holds the namespace folders), not the `Data` folder `openbelt-server status` prints: both commands refuse a namespace folder and name the folder to pass. `data backup` creates the missing parent folders of `<dest>`.

#### Continuous S3 / R2 replication

Set `OPENBELT_BACKUP_URL`, `OPENBELT_BACKUP_KEY_ID`, and `OPENBELT_BACKUP_SECRET` to replicate WAL changes continuously to any S3-compatible bucket (Cloudflare R2, Backblaze B2, AWS S3, or MinIO):

```sh
OPENBELT_BACKUP_URL=s3://my-bucket/openbelt-prod?endpoint=https://<account>.r2.cloudflarestorage.com
OPENBELT_BACKUP_KEY_ID=...
OPENBELT_BACKUP_SECRET=...
```

- Each process uploads compressed WAL deltas every `OPENBELT_BACKUP_SECONDS` (default `1`) and full file snapshots every `OPENBELT_BACKUP_SNAPSHOT_SECONDS` (default `300`), plus a clean base snapshot on startup that prunes obsolete batches.
- Give every server instance its own prefix in `OPENBELT_BACKUP_URL`. Startup pruning removes older batches under that prefix.
- Losing a machine loses at most 1 to 2 seconds of writes. To rebuild on a new machine, stop OpenBelt, restore into a clean directory, and start OpenBelt with the same `OPENBELT_SECRETS_KEY`:

```sh
openbelt-server data restore-backup "$OPENBELT_BACKUP_URL" /var/lib/openbelt
```

Continuous replication retains the latest state only. For point-in-time history, schedule `deploy/nightly.sh` to archive daily snapshots into a separate bucket with a lifecycle retention rule.

## Files

App file uploads (`files.put` in [the SDK](./sdk.md#files)) stream directly through the gateway to a file store rather than entering SQLite. Downloads read straight from the store without waking an app.

- **Disabled by default.** Set `OPENBELT_UPLOADS=on` to enable uploads. When `off`, new uploads and deletes return `403 uploads_off`, existing files remain readable, and agent docs omit upload APIs.
- **Storage backend (`OPENBELT_FILES`).** Unset, files live on disk under `<OPENBELT_DATA>/<namespace>/files/<workspace>/<app>/<id>` and are included in local backups. To store files in an S3-compatible bucket, set:

```sh
OPENBELT_FILES=s3://<key>:<secret>@<host>/<bucket>?region=auto
```

Append `&tls=off` for plain HTTP (such as local MinIO). Each process verifies write, read, and delete access at startup and exits with a clear diagnostic if credentials or bucket settings fail. Bucket files are separate from SQLite backups.

With S3 storage, each workspace tracks ownership of external deploy assets in its own `AssetDO` SQLite file. A remix in that workspace shares immutable bytes, including files deployed before sharing was enabled. Each app still pays its full storage quota. Replacing a file keeps its previous contents available for retained versions. Cross-workspace remixes copy the bytes. User uploads and secrets stay separate.

Back up and restore the namespace and bucket together. Preserve both the original `blobs/` keys and the new `assets/` keys. Older servers cannot resolve shared assets. After the first shared write, roll back only to a build that understands the ownership records or restore a matching pre-upgrade backup. The last owner releases a file after version pruning or app deletion. Physical deletion waits another `OPENBELT_BLOB_GC_HOURS` and retries on storage errors.

- **Workspace uploads.** The default is 10 GiB per workspace. On a hosted server, workspaces explicitly assigned Enterprise get 500 GiB, even with billing off. Turning billing off alone leaves the default at 10 GiB. Setting `OPENBELT_FILES_WORKSPACE_MB` overrides both defaults in MiB. A zero value removes the server cap. Any billing plan limits still apply. Document storage and deployed versions have separate limits.
- **Limits and cleanup.** Defaults cap each file at `100 MB` (`OPENBELT_FILES_MAX_MB`), local disk headroom at `2048 MB` (`OPENBELT_FILES_DISK_FLOOR_MB`), and concurrent streams at `16` per process (`OPENBELT_FILES_IN_FLIGHT`, up to ~32 MB per stream). Apps automatically sweep unreferenced uploads after `24` hours (`OPENBELT_FILES_ORPHAN_HOURS`), and each process cleans abandoned partial uploads at start and every `3600` seconds (`OPENBELT_FILES_SWEEP_SECONDS`): on disk, a partial file idle for 10 minutes; in a bucket, a multipart upload begun a day ago. An upload holds its size of the workspace's room while it runs: a dropped connection gives it back at once, and a process killed mid-upload holds it for 30 seconds at most. Store outages return `502 storage` (never `404`).

## Logs, metrics and traces

Every log line written to `stderr` is a single JSON object containing `at`, `level`, `msg`, `trace`, `span`, context fields (`workspace`, `app`, `actor`, `ms`), and `cause` on failure. Set `OPENBELT_LOG_LEVEL=debug` to log every request instead of only slow (>1 s) and `4xx`/`5xx` responses.

### Built-in operator endpoints

The server keeps recent logs (`OPENBELT_KEEP_LOGS`, default `20000`) and spans (`OPENBELT_KEEP_SPANS`, default `50000`) in memory, exposed on the workspace host with `Authorization: Bearer $OPENBELT_ADMIN_TOKEN`:

| Endpoint                                     | What it returns                                                                                                                                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /_ops/logs`                             | Recent JSON log lines (filter by `trace`, `workspace`, `app`, `level`, `since`, `text`, `limit`).                                                                                                       |
| `GET /_ops/trace?id=<trace>`                 | Full span tree (including in-flight spans) and matching log lines for one trace id.                                                                                                                     |
| `GET /_ops/actors`                           | Every Durable Object on disk and whether it is `awake` or `asleep`. `POST /_ops/actors/sleep?id=<id>` puts one to sleep.                                                                                |
| `GET /_ops/turns`                            | Active and queued Durable Object turns (useful for diagnosing a stuck object; `POST /_ops/turns/release?id=<id>` breaks glass).                                                                         |
| `GET /_ops/metrics`                          | Prometheus metrics (`openbelt_http_*`, `openbelt_function_*`, `openbelt_mcp_tool_calls_*`, `openbelt_object_commits_total`, `openbelt_sandbox_*`, `openbelt_file_*`, `openbelt_turn_violations_total`). |
| `POST /_ops/catalog/refresh`                 | Re-fetches `OPENBELT_CATALOG_URL` immediately using `If-None-Match` and updates the in-memory provider catalog snapshot.                                                                                |
| `GET /_ops/plugins`                          | Lists built-in and local platform plugins, their status (`active`, `fallback`, `failed`), hook counts, routes, MCP tools/prompts, and UI slots ([Platform plugins](./plugins.md)).                      |
| `POST /_ops/plugins/reload`                  | Re-reads configured `OPENBELT_PLUGINS`, reloads changed plugins without dropping live WebSockets or MCP sessions, and broadcasts the reload to all workers under `OPENBELT_PROCESSES > 1`.              |
| `GET`/`PUT`/`DELETE /_ops/apps/<app>/limits` | Inspects, sets, or clears per-app quota overrides (`versionsMb`, `maxFileMb`, `dataMb`, `inlineMb`; `null` restores one field to default; also available via `bun run ops:limits`).                     |

Set `OPENBELT_DB_TRACE` (`sampled` default: 1 in 16 traces, `all`, or `off`) to include SQLite worker queue and execution timings in traces.

### OpenTelemetry export

Export traces, logs, and metrics to any OTLP collector (Grafana, Honeycomb, Datadog) with standard OpenTelemetry variables:

| Variable                      | Purpose                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Collector base URL (`/v1/traces` and `/v1/logs` are appended). Empty disables export. |
| `OTEL_EXPORTER_OTLP_HEADERS`  | Comma-separated `key=value` auth headers (for example, `Authorization=Basic ...`).    |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` (default) or `http/json`.                                             |
| `OTEL_SERVICE_NAME`           | Service name (`openbelt` by default).                                                 |
| `OTEL_RESOURCE_ATTRIBUTES`    | Extra `key=value` attributes (for example, `deployment.environment.name=prod`).       |

Compose includes a local Grafana + Tempo + Loki + Prometheus stack (`grafana/otel-lgtm`) with OpenBelt's dashboards at `http://localhost:3000`:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://telemetry:4318 docker compose --profile telemetry up -d
```

### Agents' tool calls

Workspace admins can browse MCP calls and connection calls together in **Settings > Activity** (`/admin/events`), showing person, agent client, app, outcome (`ok`, `failed`, `refused`, `invalid`, `defect`), duration, shortened arguments (with secret fields stripped), and trace id.

- Each workspace retains the latest 5,000 MCP calls and 500 connection calls across restarts, plus 8 days of hourly aggregates (`activity_hours`) powering the 24h / 7d activity chart.
- Every tool call emits a structured `tool call:` log line, increments `openbelt_mcp_tool_calls_total` / `openbelt_mcp_tool_call_seconds`, and creates an `McpDO.tool <name>` span carrying `openbelt.tool`, `openbelt.person`, `openbelt.client`, `openbelt.agent`, and `openbelt.outcome`.
- Every tool refusal and JSON-RPC error ends with `(trace <id>)` so users can pass it directly to `app_logs` or `/_ops/trace`.

## Production checklist and limits

### Storage and public-app caps

| Setting                                 | Default            | What it caps                                                                                                                                                            |
| --------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENBELT_DATA_APP_MB`                  | `1024`             | One app's SQLite data (`0` disables). Refusals return `507 storage_full`. Overridable per app (`dataMb`).                                                               |
| `OPENBELT_DATA_WORKSPACE_MB`            | `10240`            | All apps in one workspace combined (`0` disables).                                                                                                                      |
| `OPENBELT_DATA_DISK_FLOOR_MB`           | `1024`             | Minimum free disk preserved across all workspaces before writes stop.                                                                                                   |
| `OPENBELT_VERSIONS_APP_MB`              | `512` (`256` disk) | Retained deploy history per app across inline SQLite and external blobs (protects live, previous live, and active previews). Overridable per app (`versionsMb`).        |
| `OPENBELT_MAX_FILE_MB`                  | `10`               | Maximum size of a single deployed app file. Overridable per app (`maxFileMb`).                                                                                          |
| `OPENBELT_BLOB_SPILL_KB`                | `64`               | Size threshold at which non-control deploy files spill from SQLite to `OPENBELT_FILES` (`openbelt.json`, HTML, `functions/`, `skills/`, and web manifests stay inline). |
| `OPENBELT_BLOB_INLINE_APP_MB`           | `16`               | Per-app cap on inline SQLite blobs before the largest remaining non-control files spill to `OPENBELT_FILES`. Overridable per app (`inlineMb`).                          |
| `OPENBELT_BLOB_CACHE_MB`                | `4096`             | Local NVMe LRU cache size for external deploy blobs when `OPENBELT_FILES` is remote (`0` disables; skipped on local disk).                                              |
| `OPENBELT_BLOB_GC_HOURS`                | `24`               | Grace period before unreferenced external deploy blobs are removed from `OPENBELT_FILES` so SQLite backup restores remain valid.                                        |
| `OPENBELT_PUBLIC_APP_WRITES_PER_MINUTE` | `6000`             | Public-host writes, function calls, and live queries per app per minute (`429`).                                                                                        |
| `OPENBELT_PUBLIC_ADDRESS_SHARE`         | `2`                | Max percent of an app's public write budget one client IP may use.                                                                                                      |
| `OPENBELT_PUBLIC_DATA_SHARE`            | `50`               | Max percent of `OPENBELT_DATA_APP_MB` writable from the public host (`507`).                                                                                            |

### Realtime traffic

Use the following settings to leave bandwidth for ordinary requests and other apps. Each is a positive whole number in megabits per second. A higher child limit cannot override its parent.

| Setting                            | Default | Covers                                                      |
| ---------------------------------- | ------: | ----------------------------------------------------------- |
| `OPENBELT_REALTIME_MBPS`           |     800 | All realtime rooms across the server's processes            |
| `OPENBELT_REALTIME_WORKSPACE_MBPS` |     600 | All apps in one workspace                                   |
| `OPENBELT_REALTIME_APP_MBPS`       |     400 | All rooms in one app, including previews and public viewers |

These rates cover outgoing realtime payloads. Allow extra capacity for WebSocket framing, TLS, control messages, database watches and other network traffic. The defaults assume a 1 Gbps link. Lower them on slower links. For example, sending one 8-byte position plus a 2-byte sender ID from each of 1,000 players to all 1,000 viewers at 10 Hz alone needs about 800 Mbps.

The supervisor divides 80% of each budget among waiting workspaces, then apps, then rooms. A busy room combines pending updates and sends the latest values as capacity becomes available. The remaining 20% handles joins, broadcasts and small updates with up to one second of burst capacity. Each process gets a fixed share of this immediate server and workspace allowance. Joins pay for the snapshot and a future departure. Apps also limit snapshots to 32 MiB/s and broadcasts to 64 MiB/s with burst allowance.

### Request, sandbox, and browser limits

| Setting                                      | Default       | What it caps                                                                                         |
| -------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------- |
| `OPENBELT_RATE_PER_MINUTE`                   | `6000`        | Requests per minute per signed-in person/workspace (persisted in `McpDO`) or anonymous IP.           |
| `OPENBELT_RATE_WRITES_PER_MINUTE`            | `3000`        | Mutating requests per minute per person/workspace or anonymous IP.                                   |
| `OPENBELT_RATE_IP_EMERGENCY_PER_MINUTE`      | `30000`       | Emergency per-IP ceiling across all traffic on each process.                                         |
| `OPENBELT_DEPLOYS_PER_HOUR`                  | `1000`        | Deploy attempts per hour per person/workspace.                                                       |
| `OPENBELT_SANDBOX_RUNS` / `_TENANT_RUNS`     | `16` / `6`    | Concurrent sandbox runs machine-wide / per workspace.                                                |
| `OPENBELT_SANDBOX_PARKED` / `_TENANT_PARKED` | `16` / `8`    | Runs parked waiting on `ctx.call` machine-wide / per workspace.                                      |
| `OPENBELT_SANDBOX_MACHINE_PROCESSES`         | `16`          | Maximum idle sandbox processes kept warm (~60 MB each at rest).                                      |
| `OPENBELT_SANDBOX_RUN_MB` / `_IDLE_MB`       | `128` / `128` | Per-run WASM heap cap / per-process cached idle WASM budget.                                         |
| `OPENBELT_SANDBOX_RECYCLE_MB`                | `160`         | RSS threshold above which an idle sandbox process exits to free memory.                              |
| `OPENBELT_CHECKS_AT_ONCE`                    | `4`           | Concurrent `check_app` Chromium instances (~150 MB each; one workspace gets all but 2; prod runs 6). |

MCP requests are capped at 64 MB (`413` past that), upstream connection replies at 16 MB, and in-flight MCP request memory per process at 192 MB total (80 MB per person, `503 busy`).

### Failure and crash recovery

| Event                                         | Behavior                                                                                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Graceful stop (`SIGTERM`, `docker stop`)      | Drains requests and sleeps all objects in 1 to 4 s (22 s max). Zero data loss.                                                                 |
| Hard kill (`SIGKILL`, OOM)                    | Restarts on the same data in under 1 s with zero acknowledged writes lost; scheduled jobs re-arm automatically.                                |
| Single worker exit (`OPENBELT_PROCESSES > 1`) | Supervisor restarts the worker in ~1.4 s while other workers keep serving.                                                                     |
| Kernel panic or power cut (disk intact)       | Same as `SIGKILL`, minus at most ~1 s of unsynced WAL writes (0 under `OPENBELT_LOCAL_DB_SYNC=FULL`).                                          |
| Machine loss (disk lost)                      | Attach the persistent volume to a new VM, or restore from `OPENBELT_BACKUP_URL` with `restore-backup` and the original `OPENBELT_SECRETS_KEY`. |

For a private single-machine install over Tailscale, see [Run on Tailscale](./tailnet.md). To extend a self-hosted server with hooks, routes, MCP tools, or custom mail delivery, see [Platform plugins](./plugins.md). For every environment toggle and capability gate, see [Feature flags](./feature-flags.md) and [Architecture](./architecture.md#configuration).
