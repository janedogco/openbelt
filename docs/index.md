---
title: OpenBelt
description: OpenBelt documentation: connect AI agents over MCP, build and host apps with /sdk.js, configure server functions and OAuth connections, or self-host.
group: Start here
order: 1
---

# OpenBelt

OpenBelt is a workspace where AI agents build and deploy small web apps for your team over MCP. People open the apps in a browser, and agents create, test, and update them from any MCP client or the CLI.

Every app is a folder of static files (HTML, CSS, and JavaScript) paired with one shared module at `/sdk.js`. That module gives each app SQLite-backed collections, live realtime sync, server functions, built-in AI, and external connections with zero build step.

A deploy goes live immediately at its own URL, or lands in a named preview environment over separate test data first so you can verify changes across one or more apps before promoting them.

## Pick your path

- **[Build your first app in 1 minute](./quickstart.md)**: Connect your agent to `openbelt.com` and deploy a live team app.
- **[Browse real example apps](./examples.md)**: Explore complete apps built with collections, access rules, functions, and AI.
- **[Connect your AI agent](./mcp.md)**: Configure Claude Code, Codex, Claude, ChatGPT, or custom MCP clients with OAuth or API tokens.
- **[Self-host on Docker or Tailscale](./running.md)**: Run OpenBelt on your own server or private tailnet.

## How requests route

One gateway serves every workspace and app across two host patterns:

| Host                              | Path                                   | Purpose                                                                                   |
| --------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------- |
| `<workspace>.openbelt.app`        | `/`                                    | Workspace home: your apps and starter templates (`/?tab=starters`).                       |
| `<workspace>.openbelt.app`        | `/mcp`                                 | MCP endpoint for agents (`search`, `call`, `deploy_app`, `check_app`).                    |
| `<workspace>.openbelt.app`        | `/_apps/<app>?run=1`                   | Live app with details. Apps, deploy results and shared links open here.                   |
| `<workspace>.openbelt.app`        | `/a/<app>/<path>`                      | Expanded frame and links to specific pages.                                               |
| `<workspace>.openbelt.app`        | `/connections`, `/agents`, `/settings` | Personal connections, signed-in agents, and workspace settings.                           |
| `<workspace>.openbelt.app`        | `/admin/...`                           | Admin pages for people, groups, activity, and workspace connections.                      |
| `<app>--<workspace>.openbelt.app` | `/...`                                 | The app's isolated origin: static files, `/sdk.js`, data (`/_db`), and realtime (`/_ws`). |
| `<app>--<workspace>.openbelt.app` | `/_preview/<env>/`                     | Named preview environment running over isolated test data.                                |
| `<app>--<workspace>.openbelt.app` | `/a/<other>/_db`, `/_ws`               | Cross-app data and realtime access as the current viewer.                                 |

Each app runs in its own Durable Object backed by SQLite, keeping its files, versions, live and preview data, realtime sockets, and logs together. Public apps (when opted in via `openbelt.json`) serve on a separate public host (`<app>--<workspace>.openbelt.page`).

## All documentation

<!-- generated:docs-index:start -->

### Start here

- **[Quickstart](./quickstart.md)**: Connect an AI agent to OpenBelt, deploy your first live app, and iterate safely with previews.
- **[Examples](./examples.md)**: Complete, production-ready OpenBelt apps synced directly from tested starter code: tasks with server functions, live message board, and cross-app dashboard.
- **[Connect an agent (MCP)](./mcp.md)**: Connect an AI agent to OpenBelt over MCP with OAuth or an API token, plus every tool and operation it gets.
- **[CLI](./cli.md)**: Install the openbelt CLI, sign in once, configure your agents, and run workspace operations from a terminal or script.

### Building apps

- **[Apps](./apps.md)**: Deploying static web apps, preview environments, openbelt.json configuration, public apps, remixes, and agent skills.
- **[SDK](./sdk.md)**: The /sdk.js browser module for documents, aggregates, files people upload (files.put, a url for `<img>`), functions, connections, theme and device APIs.
- **[Functions](./functions.md)**: Functions for DuckDB SQL, WASI commands, atomic transactions, live queries, secrets, external APIs, webhooks, schedules, triggers, long jobs, and Stripe payments.
- **[AI](./ai.md)**: Built-in AI inference (ai.stream, ai.run, ai.status, ctx.ai) for streaming text, structured JSON, vision and PDFs, web search, and app function tools.
- **[Access rules](./rules.md)**: Declarative openbelt.json rules enforced by the platform on every collection read, create, update, and delete.
- **[Users & auth](./viewers.md)**: How apps identify signed-in users with db.me(), auth modes (email code, OIDC, Tailscale), multi-user testing, and app installation.
- **[Debugging](./debugging.md)**: Verify apps in a headless browser with check_app, inspect browser errors in app_logs, and trace requests end to end.
- **[Code (execute)](./code.md)**: Run short JavaScript scripts on OpenBelt with the execute tool across workspace apps, data, and connections.

### Workspaces & connections

- **[Connections](./connections.md)**: Connect MCP servers, OpenAPI specs, and GraphQL endpoints to a workspace with shared or personal OAuth credentials, per-tool access control, and app consent.
- **[People & groups](./people.md)**: Manage workspace members, roles, groups, invite-only access, offboarding, workspace renames, and SCIM 2.0 directory sync.
- **[Workspace automation](./workspace.md)**: Manage people, groups, connections, access policies, API tokens, app consent, and signed-in agents through MCP or the openbelt CLI.

### Self-hosting

- **[Self-hosting](./running.md)**: Run OpenBelt with Docker or the compiled binary (Linux and macOS): DNS, HTTPS, sign-in, SQLite storage, backups, uploads, logs, limits, and restarts.
- **[Run on Tailscale](./tailnet.md)**: Run OpenBelt on macOS or Linux for your Tailscale tailnet with automatic Tailscale sign-in, safe upgrades, rollbacks, and local backups.
- **[Feature flags](./feature-flags.md)**: Every OpenBelt feature toggle and capability gate, its defaults across dev, self-hosted, and hosted deploys, and how to add a new flag.
- **[Architecture](./architecture.md)**: How OpenBelt is built: the gateway, Durable Objects on per-object SQLite files, the turn-based runtime, QuickJS sandboxes, and configuration reference.
- **[Platform plugins](./plugins.md)**: Extend a self-hosted OpenBelt server with local plugins: lifecycle hooks, HTTP routes, MCP tools and prompts, workspace banners, KV storage, and live hot-reload.

<!-- generated:docs-index:end -->
