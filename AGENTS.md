# OpenBelt

A platform for small apps: agents build them over MCP, people use them in the browser. An app is a
folder of static files plus a shared SDK (`/sdk.js`) for data and realtime, with no build step.

This repository is a published copy of OpenBelt's source. Issues are welcome; pull requests are not
accepted. Report vulnerabilities privately ([SECURITY.md](SECURITY.md)).

- How it's built: [docs/architecture.md](docs/architecture.md). What agents building apps read: `docs/`.
- Domain words: [GLOSSARY.md](GLOSSARY.md). Use them; never use its _Avoid_ words.
- Run it: `docker compose up -d` ([README.md](README.md#self-host)), or `bun install && bun run dev`.
- Check a change: `bun run check` (format, lint, types, architecture boundaries, dead code, secrets). Run `bun run arch` (`fallow architecture`) or `bunx fallow guard <file>` to inspect and verify layer boundaries.

## Structure

Layer-0 shared packages (`packages/`) and deployable apps (`apps/`) with strict downward boundaries (`.fallowrc.json`):

```
packages/model/src/       Layer 0: pure schemas, IDs, errors, hosts, config, rules
packages/plugin/src/      Public plugin SDK (@openbelt/plugin): define, definePromise, config schemas, hooks, telemetry/audit sinks, file stores, app capabilities, provider contracts
packages/runtime/src/     Layer 0: Durable Objects on SQLite, turns, jobs, sockets, QuickJS sandbox, Chromium
packages/client/src/      Layer 0: browser scripts (*.browser.js, sdk.browser.js) and Solid Studio client
apps/platform/src/        Strict server layers (no loose files at src/):
  plugins/                Layer 0.5: plugin kernel (`kernel/`), contracts (`contracts/`), and 25 built-in plugins (`builtin/`: mail, push, files-local/s3, AI, connections, OIDC, front door, oauth-devices, desktop, headless, downloads, owner-schedules, remix, catalogs, CDN, check, SCIM, skills, Studio)
  lib/                    Layer 1: stateless utilities (http, files, mail, outbound, upstream-egress, ai-shared, rate, redaction, skills, app-cards, reporter, timing, words)
  activity/               Layer 2: domains (acyclic: auth -> connections -> activity; people standalone)
  auth/                            email sign-in, OIDC, OAuth server, device/desktop/headless stores, session, front door
  connections/                     upstream MCP servers, APIs, OAuth signins/, access policy, provider catalog
  people/                          workspace people, groups, admission, tokens, avatars
  objects/                Layer 3: Durable Objects (apex/, app/, workspace/, mcp/) extended via WorkspaceObjectModule, ApexObjectModule, and McpToolPack; never import web/, gateway/, entry/
  web/                    Layer 4: SafeHtml views (ui/, public/, home/, frame/, pages/) extended via registerInternalUiSlot; never import gateway/, entry/
  gateway/                Layer 5: stateless HTTP & WebSocket router
  entry/                  Layer 6: server and compiled-binary entrypoints, plus `profile.ts` (seals the self-hosted profile at startup; hosted plugins live outside this public repository)
apps/desktop/             Electron desktop host, app shims and macOS packaging
apps/cli/                 Rust `openbelt` CLI
```

The repository is public. Keep personal details, hostnames, IP addresses, tokens and real data out of
commits, issues and screenshots.
