---
title: Quickstart
description: Connect an AI agent to OpenBelt, deploy your first live app, and iterate safely with previews.
group: Start here
order: 2
---

# Quickstart

Go from zero to a live, realtime web app running on your own machine in about 1 minute.

## 1. Connect your agent

Install and start OpenBelt locally with one command. It starts the server at `http://acme.localhost:1337`, installs the `openbelt` CLI, and connects supported local agents (Claude Code, Codex, Cursor, OpenCode, VS Code, Claude Desktop, pi, and more):

```sh
curl -fsSL https://openbelt.com/server | sh
```

### Connecting agents on another machine

Once you host OpenBelt on a server or Tailscale tailnet, install the CLI directly from your workspace host:

```sh
curl -fsSL https://<your workspace host>/install | sh
```

Or add the MCP server URL directly in your agent client:

- **Claude Code:** `claude mcp add --transport http openbelt https://<your workspace host>/mcp` (then `/mcp` → **Authenticate**)
- **Codex:** `codex mcp add openbelt --url https://<your workspace host>/mcp` then `codex mcp login openbelt`
- **Claude / ChatGPT web:** Add `https://<your workspace host>/mcp` as a custom MCP connector and sign in.

## 2. Build your first app

Once connected, ask your agent to build a real app for you or your team:

> Build and deploy a team standup board named `standup` where teammates post what they finished, what is next, and whether they are blocked. Updates should show up live across open tabs, and each person should only be able to edit or delete their own posts. Seed two example posts and verify the UI as two teammates.

Here is what the agent does over MCP:

1. Calls `docs` to read OpenBelt's `apps`, `sdk`, and `rules` guides.
2. Calls `deploy_app` with `index.html` and `openbelt.json` (which defines the `posts` collection and owner-only write rules), then `collection_add` to seed two example posts.
3. Calls `check_app` to open the app in a real headless browser as two test teammates, checking for JS errors, failed requests, and rule denials.
4. Returns your live URL (for example `http://acme.localhost:1337/_apps/standup?run=1` locally, or `https://<your workspace host>/_apps/standup?run=1` on a server).

Open that URL in two browser tabs. Posting in one tab updates the other without a reload, and every MCP call returns a `trace` id you can inspect with `app_logs` ([Debugging](./debugging.md)).

## 3. Iterate safely with previews

When you want to change a live app without touching production data, ask your agent to deploy to a named preview environment (for example `preview: "v2"` in `deploy_app`). Previews run over isolated test data at their own URL, so your agent can verify the changes with `check_app` and you can review them in the browser. When it looks right, `promote_app` switches the live app to that version immediately while live data stays intact.

## 4. Next steps

- **[Browse real example apps](./examples.md)**: See complete apps using collections, rules, server functions, and AI.
- **[Apps](./apps.md)**: Learn about `openbelt.json`, preview environments, remixes, skills, and public apps.
- **[SDK](./sdk.md)**: Reference for `/sdk.js` collections, realtime sync, files, functions, and external connections.
- **[Connect an agent (MCP)](./mcp.md)**: Pin a client to one workspace, use API tokens in CI, or explore every MCP tool.

> [!NOTE]
> Running OpenBelt on your own infrastructure? Follow [Running OpenBelt](./running.md) for Docker and Linux servers, or [OpenBelt on your tailnet](./tailnet.md) for a private Tailscale deployment.
