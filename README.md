<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo/openbelt-white.svg">
    <img src="brand/logo/openbelt-black.svg" alt="OpenBelt" width="240">
  </picture>
</p>

<p align="center">
  <strong>The self-hosted, open-source agentic app platform.</strong><br>
  Any agent with MCP builds web apps in plain files. OpenBelt runs them on your hardware with SQLite, realtime, AI and connections built in.
</p>

<p align="center">
  <a href="https://openbelt.com">Website</a> ·
  <a href="#start">Start</a> ·
  <a href="docs/running.md">Server &amp; Docker</a> ·
  <a href="#docs--source">Docs</a> ·
  <a href="#license">MIT</a>
</p>

![OpenBelt workspace Apps home page](.github/home.png)

## Start

Install and start OpenBelt locally, install the `openbelt` CLI, and connect your agents in one command:

```sh
curl -fsSL https://openbelt.com/server | sh
```

Runs the server at `http://acme.localhost:1337`. To connect local agents later on the same machine:

```sh
openbelt install http://acme.localhost:1337
```

On another machine, install the CLI from your server: `curl -fsSL https://<your workspace host>/install | sh`. For Docker, Tailscale, HTTPS and SSO, see [Running OpenBelt](docs/running.md) and [Tailscale tailnet](docs/tailnet.md).

## What every app gets

| Capability                     | What it does                                                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Data & Realtime**            | One SQLite Durable Object per app. Watch a query in `/sdk.js` and open pages update live. Apps in a workspace can read each other's data.                                              |
| **Functions, Jobs & Webhooks** | Server code in a confined QuickJS WASM sandbox. Cron schedules, background work and verified webhooks from GitHub, Stripe or Shopify.                                                  |
| **Built-in AI**                | `ai.stream`, `ai.run` and `ctx.ai` with structured JSON, vision/PDF, web search and tool calls. Connect OpenRouter, OpenAI, Anthropic, Gemini or ChatGPT without putting keys in apps. |
| **Connections**                | Connect GitHub, Linear, Notion, Gmail, Stripe or any MCP server once. Keys stay sealed; set per-group access rules and inspect the activity log.                                       |
| **Previews, Starters & Remix** | Test changes in isolated preview environments over separate data, check them in a real browser (`check_app`), add starter apps or remix any app.                                       |
| **People, Public Apps & SSO**  | Email codes, Google, Okta or Entra ID sign-in with SCIM sync. Publish selected apps publicly on a separate domain.                                                                     |

## Docs & source

[Quickstart](docs/quickstart.md) · [Apps](docs/apps.md) · [SDK](docs/sdk.md) · [AI](docs/ai.md) · [Functions](docs/functions.md) · [Connections](docs/connections.md) · [MCP](docs/mcp.md) · [CLI](docs/cli.md) · [Self-hosting](docs/running.md) · [Architecture](docs/architecture.md)

```sh
bun install --frozen-lockfile && bun run dev
```

`bun run dev` serves `http://acme.localhost:1337` and prints a token. Its log also names port 2337: that is the platform's own port, behind the door on 1337. It does not build the CLI. Build it, then connect your agents with that token:

```sh
cargo build --release --manifest-path apps/cli/Cargo.toml
apps/cli/target/release/openbelt install http://acme.localhost:1337 --token <token>
```

Requires Bun 1.4.0, and Rust 1.91.1 for the CLI (Gitleaks 8.30.1 too for `bun run check`). Published mirror: issues welcome, pull requests closed.

## License

[MIT](LICENSE).
