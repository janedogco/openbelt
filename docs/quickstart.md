---
title: Quickstart
description: Connect an AI agent to OpenBelt, deploy your first live app, and iterate safely with previews.
group: Start here
order: 2
---

# Quickstart

Go from zero to a live, realtime web app on `openbelt.com` in about 1 minute. Signing in creates your workspace automatically or lets you pick an existing one.

## 1. Connect your agent

Pick the setup that matches where you run your AI agent.

### CLI (fastest for local agents)

The `openbelt` CLI signs you in once and adds OpenBelt as an MCP server to every supported agent installed on your machine (Claude Code, Codex, Cursor, OpenCode, VS Code, Claude Desktop, pi, and more):

```sh
curl -fsSL https://openbelt.com/install | sh
```

### Claude Code

Add the hosted MCP server directly and sign in via OAuth:

```sh
claude mcp add --transport http openbelt https://openbelt.com/mcp
```

Then run `/mcp`, choose `openbelt`, and select **Authenticate**.

### Codex

Add the MCP server and sign in:

```sh
codex mcp add openbelt --url https://openbelt.com/mcp
codex mcp login openbelt
```

### Claude (web, desktop, and mobile)

1. Open the [Add custom connector dialog on claude.ai](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=OpenBelt&connectorUrl=https%3A%2F%2Fopenbelt.com%2Fmcp) (pre-filled with `OpenBelt` and `https://openbelt.com/mcp`).
2. Click **Continue**, then **Add**, then **Connect**.
3. Sign in on the OpenBelt page that opens, then return to your chat.

### ChatGPT

1. Open `https://chatgpt.com/plugins`, click **Add**, then **Add custom MCP server**.
2. Enter **Name**: `OpenBelt` and **Server URL**: `https://openbelt.com/mcp`.
3. Confirm the prompt, click **Create as a plugin**, then **Connect OpenBelt**, and sign in on the OpenBelt page.

> [!TIP]
> You can also paste `Read https://openbelt.com/start.md, then help me build a tool` into any agent to walk through setup and starter apps interactively.

## 2. Build your first app

Once connected, ask your agent to build a real app for your team:

> Build and deploy a team standup board named `standup` where teammates post what they finished, what is next, and whether they are blocked. Updates should show up live across open tabs, and each person should only be able to edit or delete their own posts. Seed two example posts and verify the UI as two teammates.

Here is what the agent does over MCP:

1. Calls `docs` to read OpenBelt's `apps`, `sdk`, and `rules` guides.
2. Calls `deploy_app` with `index.html` and `openbelt.json` (which defines the `posts` collection and owner-only write rules), then `collection_add` to seed two example posts.
3. Calls `check_app` to open the app in a real headless browser as two test teammates, checking for JS errors, failed requests, and rule denials.
4. Returns your live URL: `https://<workspace>.openbelt.app/a/standup`.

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
