<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo/openbelt-white.svg">
    <img src="brand/logo/openbelt-black.svg" alt="OpenBelt" width="240">
  </picture>
</p>

<p align="center">
  <strong>The open-source agentic app platform.</strong><br>
  Any agent with MCP builds web apps in plain files. OpenBelt hosts them with data, realtime, AI and connections built in.
</p>

<p align="center">
  <a href="https://openbelt.com">Website</a> ·
  <a href="#start">Start</a> ·
  <a href="#self-host">Self-host</a> ·
  <a href="#docs--source">Docs</a> ·
  <a href="#license">MIT</a>
</p>

![OpenBelt workspace Apps home page](.github/home.png)

## Start

Install the CLI to connect your agents:

```sh
curl -fsSL https://openbelt.com/install | sh
```

## What every app gets

| Capability                     | What it does                                                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Data & Realtime**            | One SQLite Durable Object per app. Watch a query in `/sdk.js` and open pages update live. Apps in a workspace can read each other's data.                                              |
| **Functions, Jobs & Webhooks** | Server code in a confined QuickJS WASM sandbox. Cron schedules, background work and verified webhooks from GitHub, Stripe or Shopify.                                                  |
| **Built-in AI**                | `ai.stream`, `ai.run` and `ctx.ai` with structured JSON, vision/PDF, web search and tool calls. Connect OpenRouter, OpenAI, Anthropic, Gemini or ChatGPT without putting keys in apps. |
| **Connections**                | Connect GitHub, Linear, Notion, Gmail, Stripe or any MCP server once. Keys stay sealed; set per-group access rules and inspect the activity log.                                       |
| **Previews, Starters & Remix** | Test changes in isolated preview environments over separate data, check them in a real browser (`check_app`), add starter apps or remix any app.                                       |
| **People, Public Apps & SSO**  | Email codes, Google, Okta or Entra ID sign-in with SCIM sync. Publish selected apps publicly on a separate domain.                                                                     |

## Self-host

```sh
curl -fsSL https://openbelt.com/server | sh
```

Runs the server at `http://acme.localhost:1337`. Connect local agents with `curl -fsSL http://acme.localhost:1337/install | sh`. For Docker, HTTPS and SSO, see [Running on a server](docs/running.md#running-on-a-server).

## Docs & source

[Quickstart](docs/quickstart.md) · [Apps](docs/apps.md) · [SDK](docs/sdk.md) · [AI](docs/ai.md) · [Functions](docs/functions.md) · [Connections](docs/connections.md) · [MCP](docs/mcp.md) · [CLI](docs/cli.md) · [Self-hosting](docs/running.md) · [Architecture](docs/architecture.md) · [Vision](VISION.md)

```sh
bun install --frozen-lockfile && bun run dev
```

Requires Bun 1.4.0 (Rust 1.91.1 and Gitleaks 8.30.1 for `bun run check`). Published mirror: issues welcome, pull requests closed.

## License

[MIT](LICENSE).
