---
title: Run on Tailscale
description: Run OpenBelt on macOS or Linux for your Tailscale tailnet with automatic Tailscale sign-in, safe upgrades, rollbacks, and local backups.
group: Self-hosting
order: 2
---

# Run on Tailscale

`bun run tailnet up` runs OpenBelt as a background service (`launchd` on macOS, `systemd --user` on Linux) for everyone on your Tailscale tailnet. Agents on any device connect over MCP, teammates open apps in the browser signed in as their Tailscale identity, and nothing is exposed to the public internet.

You need Tailscale running and signed in, plus a wildcard domain configured once (see [A domain for the tailnet](#a-domain-for-the-tailnet) below). Then start the service from your OpenBelt checkout:

```sh
bun run tailnet up
```

When it finishes starting, `tailnet up` prints:

- Your workspace URL (`https://acme.<your-domain>:8444`), where everyone on your tailnet signs in automatically with their Tailscale account, and each app runs on `https://<app>--acme.<your-domain>:8444`.
- Ready-to-paste MCP commands (with a minted `pr_...` API token) for connecting Claude Code, Codex, or other agents from any device on your tailnet.

## A domain for the tailnet

Every app runs on its own origin (`<app>--acme.<domain>`, see [Who is viewing](./viewers.md#every-app-on-its-own-host)), whereas `tailscale serve` answers only the host's single `.ts.net` name. `bun run tailnet` and `bun run dev` run a lightweight front door (`scripts/lib/frontdoor.ts`) that terminates HTTPS for your wildcard domain, identifies peers through Tailscale, and holds requests while the platform restarts.

Configure the domain once:

1. Pick a domain whose DNS you control, such as `openbelt.example.com`.
2. Add two DNS-only (unproxied) `A` records pointing `openbelt.example.com` and `*.openbelt.example.com` at this host's tailnet IP (`tailscale ip -4`). The address is private to your tailnet, and MagicDNS resolves the public DNS records for every device on the tailnet.
3. Save the domain and a Cloudflare DNS API token (zone DNS edit permission) in `~/.config/openbelt/dev.env` and restrict permissions (`chmod 600 ~/.config/openbelt/dev.env`):

```sh
CLOUDFLARE_DNS_API_TOKEN=...
OPENBELT_DEV_DOMAIN=openbelt.example.com
OPENBELT_DEV_CERT=~/.config/openbelt/dev-cert/certificates/openbelt.example.com.crt
OPENBELT_DEV_KEY=~/.config/openbelt/dev-cert/certificates/openbelt.example.com.key
```

`bun run tailnet` and `bun run dev` load these `OPENBELT_DEV_*` variables automatically (shell environment variables take precedence).

4. Obtain a wildcard certificate via DNS challenge with [lego](https://go-acme.github.io/lego/) v5 (`brew install lego` on macOS, or your Linux package manager / `go install`):

```sh
lego run --env-file ~/.config/openbelt/dev.env --path ~/.config/openbelt/dev-cert \
  --dns cloudflare --dns.propagation.wait 60s --accept-tos --email you@example.com \
  -d openbelt.example.com -d '*.openbelt.example.com'
```

`--dns.propagation.wait 60s` avoids local DNS lookup failures on networks that intercept port 53. Certificates expire after 90 days; `bun run tailnet up` and `bun run dev` print the expiry date and warn starting 14 days ahead with the renewal command.

Once set up, `bun run tailnet up` serves `https://acme.openbelt.example.com:8444` (and `bun run dev` uses port `8445`). The front door also answers the host's `.ts.net` name using Tailscale's certificate so older links and MCP URLs keep working.

To connect another person's agent on the tailnet, mint a token for them:

```sh
bun run tailnet token teammate@example.com
```

## Commands

| Command                             | What it does                                                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run tailnet up [ref] [--drop]` | Start or upgrade the service to `ref` (branch, tag, or commit; default `main`; use `origin/main` to track remote without moving your local branch). |
| `bun run tailnet status`            | Show running state, active commit, commits behind `main`, and the available rollback target.                                                        |
| `bun run tailnet rollback [--data]` | Revert to the previous release. Pass `--data` to also restore the pre-upgrade data snapshot.                                                        |
| `bun run tailnet token [email]`     | Mint an API token (defaults to your Tailscale login) and print ready-to-paste MCP commands.                                                         |
| `bun run tailnet logs [--follow]`   | Print the last 50 log lines (or stream with `--follow`).                                                                                            |
| `bun run tailnet down`              | Stop both the platform and front-door services. Data stays intact.                                                                                  |

Set `OPENBELT_TAILNET=<name>` before any command to run a separate isolated tailnet instance with its own paths, services, and ports.

## How it runs and who is signed in

- **Two background services.** `bun run tailnet` installs two user services that start at login and auto-restart on failure: the platform server listening only on `127.0.0.1`, and the HTTPS front door listening on your host's tailnet IP (port `8444` or the next free port).
- **Isolated releases.** Each `up` deploys from its own cloned release directory, so editing your git checkout never reloads or affects the running tailnet server.
- **Automatic Tailscale identity.** The front door runs `tailscale whois` on each peer IP, strips any client-supplied identity headers, and injects `Tailscale-User-Login` and `Tailscale-User-Name`. Everyone on the tailnet signs in automatically (`db.me()` returns their Tailscale `{ email, name }`). Tagged devices (such as servers or exit nodes) have no user login and appear signed out.

> [!WARNING]
> Because the platform trusts identity headers arriving on `127.0.0.1`, any local process on the host could forge headers directly against the loopback port. Run `bun run tailnet` only on a machine you control.

## Upgrading and rollbacks

Pull updates into `main` (or pass `origin/main`) and run `bun run tailnet up`:

1. **Dry-run on a live copy.** `up` starts the new version on spare ports against a copy of your live data while the current version keeps serving. If startup fails or any apps, live versions, documents, previews, or tokens go missing, `up` aborts with zero impact.
2. **Snapshot and swap.** `up` stops the old server, snapshots the data directory, and starts the new release. The front door holds requests for a few seconds during the swap so browsers and agents see a brief pause instead of an error (past 30 seconds, pages show an auto-reloading "Updating" screen and API callers get `503`).
3. **Automatic rollback.** If the new release fails to answer within 2 minutes or drops an app that the dry-run had, `up` restores the previous version and snapshot automatically.

If a release intentionally drops stored data listed under `dropped` in `apps/platform/storage.json`, `up` prints what will be removed and stops until you re-run with `--drop`.

`bun run tailnet rollback` reverts one release (add `--data` to restore the pre-upgrade data snapshot, discarding writes made since). Both `up` and `rollback` refuse to switch to an older version that neither runs nor drains an alarm job kind booked by the current version (see [Running on a server](./running.md#running-on-a-server)).

## Data, backups, and settings

State lives under `~/.local/share/openbelt/`:

- `tailnet-data/data/`: Durable Object SQLite files (`tailnet` namespace). Take a live backup anytime with:

```sh
bun run data backup ~/openbelt-backup --data ~/.local/share/openbelt/tailnet-data/data
```

See [Backups](./running.md#backups) for restore instructions. Delete this folder (after `bun run tailnet down`) to start fresh.

- `tailnet-snapshots/`: Automatic pre-upgrade snapshots (last 5 retained).
- `tailnet-releases/`: Current and previous releases with their dependencies.
- `tailnet/`: Internal git clone used to build releases.
- `tailnet-front.js` and `tailnet-front.json`: Front-door script and routing state.

Secrets and settings live in `~/.config/openbelt/tailnet.env` (`0600`), generated on the first `up`. Optional feature flags (`OPENBELT_STUDIO`, `OPENBELT_STUDIO_MODEL`, `OPENBELT_UPLOADS`, `OPENBELT_AI_CHATGPT`, `OPENBELT_AI_API_KEY`, `OPENBELT_AI_BASE_URL`, `OPENBELT_AI_API`, `OPENBELT_AI_MODEL_*`, `OPENBELT_AI_STUB`, `OPENBELT_BROWSER`, `OPENBELT_APP_PAGES`, `OPENBELT_PROCESSES`, `OPENBELT_ALLOW_LOCAL_CONNECTIONS`) set in `tailnet.env` are forwarded into the service environment (`launchd` plist on macOS, `systemd --user` env file on Linux). Run `bun run tailnet up` after editing `tailnet.env` to validate and reload.

## AI on your tailnet

Apps with `"ai": true` (see [AI](./ai.md)) can use each member's personal ChatGPT subscription without configuring a server-wide API key:

1. Open **Settings** (`/settings`) and choose **AI** (`/_ai/connect`).
2. Complete the ChatGPT sign-in flow.
3. Because the server runs on your tailnet rather than `localhost`, copy the final `127.0.0.1` redirect URL from your browser's address bar and paste it into the OpenBelt form.

Credentials are sealed in this instance's SQLite storage and remain isolated from hosted `openbelt.com` and from other workspace members.

## Limits

- **Headless Linux hosts.** `bun run tailnet` uses `systemd --user` on Linux. Enable `loginctl enable-linger "$USER"` so services keep running after you log out.
- **Single host availability.** When the host sleeps or powers off, apps and MCP connections are unavailable.
- **Non-443 port.** Port `443` is often occupied on workstations, so the front door binds port `8444` (or the next available port).
- **Platform hangs.** Requests have no global process CPU cap; if a platform bug hangs the server process, run `bun run tailnet up` to restart it.
