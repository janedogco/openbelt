---
title: Platform plugins
description: Extend a self-hosted OpenBelt server with local plugins: lifecycle hooks, HTTP routes, MCP tools and prompts, workspace banners, KV storage, and live hot-reload.
group: Self-hosting
order: 5
---

# Platform plugins

Platform plugins extend a self-hosted OpenBelt server in-process without forking the codebase. Built-in OpenBelt features (mail transports, CDN purgers, Web Push delivery, file stores, AI providers and runtime, content classification, front-door authentication, OIDC providers, OAuth device flow, headless API tickets, starter catalogs, catalog feeds, connection protocols and MCP/app tool surfaces, browser checks, downloads, owner-authorized schedules, remixing, SCIM directory sync, Agent Skills, and Studio) register through the same `PluginHost` kernel that external plugins use. One plugin can intercept or supply transports, file stores, and catalogs, register sandboxed `ctx.<name>` app capabilities, subscribe to scrubbed telemetry and audit sinks, enforce sign-in, MCP tool, connection call, publish, or deploy policies, add workspace or base HTTP routes, register live MCP tools, prompts, and guide instructions, render SafeHtml workspace banners, sign-in footer notes, and declarative settings pages, and store per-workspace data in `WorkspaceDO`.

Built-in plugins live under `apps/platform/src/plugins/builtin/`. Choose the directory by where the app's work runs.

- `server/<name>/` runs on the platform, including worker processes such as WASM and DuckDB.
- `browser/<name>/` keeps the SDK helper in `client.js` alongside its server registration and coordination in `index.ts`. WebGPU runs on the viewer's device and WebRTC connects peers.

Register both kinds in `builtin/index.ts`. Export browser helpers through `apps/platform/src/plugins/builtin/browser/sdk.js` and run `bun run build:client`. The browser bundle is static. Disabling a plugin removes its server capabilities while the helper stays available in the SDK.

## Enable plugins

Pass one or more local `.ts` or `.js` entry files to the server with `OPENBELT_PLUGINS`:

```sh
OPENBELT_PLUGINS=/etc/openbelt/plugins/mail-smtp.ts,/etc/openbelt/plugins/policy.ts \
OPENBELT_PLUGIN_CONFIG='{"acme.policy":{"blockedPrefix":"forbidden-"}}' \
OPENBELT_PLUGIN_WATCH=1 \
openbelt-server
```

| Variable                 | Default | Purpose                                                                                                                                                                                                          |
| ------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENBELT_PLUGINS`       | empty   | Comma-separated paths to local `.ts` or `.js` plugin entry files, loaded in listed order. Prefix a built-in plugin ID with `-` (for example `-studio,-check,-scim,-skills`) to disable it at boot.               |
| `OPENBELT_PLUGIN_DIR`    | empty   | Comma-separated directories scanned for drop-in plugins (top-level `.ts`/`.mts`/`.js`/`.mjs` files and `<subdir>/index.{ts,mts,js,mjs}`, lexicographically sorted). Watched live when `OPENBELT_PLUGIN_WATCH=1`. |
| `OPENBELT_PLUGIN_CONFIG` | `{}`    | JSON object mapping each plugin's `id` to its JSON configuration value (`host.config`). Malformed JSON logs an error and is surfaced in `GET /_ops/plugins` (`configError`).                                     |
| `OPENBELT_PLUGIN_WATCH`  | off     | Set to `1` to watch each plugin file, transitive local imports, and `OPENBELT_PLUGIN_DIR` directories and hot-reload on save. Leave off in production; use `POST /_ops/plugins/reload` instead.                  |

External plugins work in both source checkouts (`bun`) and the compiled `openbelt-server` binary. The host provides `@openbelt/plugin` (real TypeScript package `packages/plugin`, exporting `PLUGIN_API_VERSION`, `define`, `definePromise`, `validatePluginConfig`, `HOOK_NAMES`, `isValidOidcSlug`, `RESERVED_OIDC_SLUGS`, `isValidSettingsSlug`, `RESERVED_SETTINGS_SLUGS`, `isValidAppCapabilityName`, `RESERVED_APP_CAPABILITY_NAMES`, `isValidAiProviderSlug`, and all host/contract/hook types), `effect`, and core `effect/*` modules directly (`Cause`, `Clock`, `Context`, `Deferred`, `Duration`, `Effect`, `Exit`, `Layer`, `Match`, `Option`, `Predicate`, `Queue`, `Redacted`, `Ref`, `Schema`, `Scope`, `Semaphore`). Static and literal dynamic imports of unlisted `effect/*` subpaths are rejected before resolution, and runtime load guards block foreign `node_modules/effect` and Bun cache copies so plugins can never load a second Effect instance.

Plugins may declare optional `version?: string`, `apiVersion?: number` (checked against `PLUGIN_API_VERSION = 1` before load), and `configSchema` (either an Effect v4 `Schema` or any Standard Schema v1 validator such as Zod, Valibot, or ArkType). When `configSchema` is present, `OPENBELT_PLUGIN_CONFIG[id]` is validated before setup and passed as typed `host.config`; validation failure keeps the previous revision live.

## Write a plugin

OpenBelt accepts two plugin styles:

1. **Promise plugins (`definePromise`)**: plain sync or `async` functions with no Effect knowledge required.
2. **Effect v4 plugins (`define`)**: Effect generators with `Scope`-bound registrations and finalizers, matching OpenBelt's internal architecture.

### Promise plugin example (`definePromise`)

```ts
import { definePromise } from "@openbelt/plugin"

export default definePromise({
  id: "acme.ops",
  setup(host) {
    const blocked =
      typeof host.config === "object" && host.config !== null && "blockedPrefix" in host.config
        ? String(host.config.blockedPrefix)
        : "blocked-"

    host.onRoute({
      host: "workspace",
      method: "GET",
      path: "/_acme/status",
      async handle(ctx) {
        const note =
          ctx.workspace === undefined ? null : await host.storageFor(ctx.workspace.id).get("note")

        return {
          status: 200,
          contentType: "application/json",
          headers: { "cache-control": "no-store" },
          body: JSON.stringify({
            workspace: ctx.workspace?.name ?? null,
            viewer: ctx.viewer?.email ?? null,
            note,
          }),
        }
      },
    })

    host.onHook(
      "deploy.before",
      (event) => {
        if (event.app.startsWith(blocked)) {
          event.denyReason = `Apps starting with "${blocked}" are blocked by acme.ops.`
        }
      },
      { priority: 0 },
    )

    host.onMcpTool({
      name: "acme_note_set",
      description: "Save a workspace note in plugin storage.",
      level: "live",
      adminOnly: false,
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
      async handle(args, ctx) {
        const text = String(args["text"] ?? "")
        await ctx.storage.set("note", text)

        return { saved: text, workspace: ctx.workspaceName }
      },
    })

    host.onMcpPrompt({
      name: "acme_review",
      description: "Review the current workspace note.",
      arguments: [{ name: "focus", description: "Optional focus area", required: false }],
      async render(args, ctx) {
        const note = await ctx.storage.get("note")

        return [
          {
            role: "user",
            text: `Workspace ${ctx.workspaceName} (${args["focus"] ?? "general"}): ${JSON.stringify(note)}`,
          },
        ]
      },
    })

    host.onUiSlot({
      slot: "workspace-banner",
      id: "notice",
      render(ctx) {
        return {
          title: "Staging server",
          body: `Signed in to ${ctx.workspaceName}.`,
          tone: "info",
          href: "/_acme/status",
          linkLabel: "Status",
        }
      },
    })

    host.onDispose(() => {
      host.log("info", "acme.ops disposed")
    })
  },
})
```

### Effect v4 plugin example (`define`)

Under `define`, every registration and async capability (`routes.register`, `mcp.registerTool`, `mcp.registerPrompt`, `mcp.registerGuideFragment`, `ui.registerSlot`, `ui.registerSettingsPage`, `lifecycle.registerBootCheck`, `hooks.on`, `mail.registerTransport`, `push.registerTransport`, `ai.registerProvider`, `ai.registerClassifier`, `auth.registerOidcProvider`, `auth.registerFrontDoor`, `starters.registerCatalog`, `catalog.registerFeed`, `catalog.registerProtocol`, `cdn.registerPurger`, `telemetry.registerSink`, `audit.registerSink`, `files.registerStore`, `app.registerCapability`, `ctx.bodyText()`, `host.storageFor(wsId).get/set/remove/list`, `ctx.storage.*`, `ctx.workspace.*`, and `host.log(...)`) returns an `Effect`. Only `ui.registerSlot(...).render` is synchronous.

```ts
import { define } from "@openbelt/plugin"
import * as Effect from "effect/Effect"

export default define({
  id: "acme.mailer",
  effect: Effect.fn("plugin.acme.mailer")(function* (host) {
    yield* host.hooks.on(
      "mail.send",
      Effect.fnUntraced(function* (event) {
        if (event.handled) return

        // Setting handled = true replaces OpenBelt's built-in Cloudflare or log delivery.
        yield* host.log("info", `sending ${event.kind} mail to ${event.to.join(", ")}`)
        event.handled = true
        event.result = {
          sent: true,
          logged: false,
          messageId: `<${crypto.randomUUID()}@acme.example>`,
          delivered: [...event.to],
          queued: [],
          bounced: [],
        }
      }),
      { priority: 0 },
    )

    yield* host.mcp.registerPrompt({
      name: "acme_mail_summary",
      description: "Summarize mail status for this workspace.",
      render: Effect.fnUntraced(function* (_args, ctx) {
        const count = yield* ctx.storage.get("sentCount")

        return [
          {
            role: "user",
            text: `Workspace ${ctx.workspaceName} sent count: ${String(count ?? 0)}`,
          },
        ]
      }),
    })
  }),
})
```

Every registration attaches to that plugin's own `Scope` (and `Effect.addFinalizer` or `host.onDispose` runs on unload, including when `setup` throws partway through). When a plugin reloads, OpenBelt stages the new revision in a fresh `Scope`, swaps the published snapshot atomically on success, and only then closes the previous `Scope` so untouched plugins keep running and active hooks never drop out mid-reload.

## Extension surfaces

### Lifecycle hooks

Hooks run in ascending numeric `priority` order (default `0`). Lower numbers run first. Both `host.hooks.on` (Effect) and `host.onHook` (sync or `async` Promise, awaited in priority order) accept an optional third `{ priority?: number }` argument.

| Hook                      | Payload                                                                                         | Effect                                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `mail.send`               | `{ kind, to, subject, text, html?, replyTo?, headers?, app?, code?, where?, handled, result? }` | Set `event.handled = true` and `event.result` to replace OpenBelt's default Cloudflare Email Sending or log delivery.                 |
| `signin.before`           | `{ workspace, workspaceId?, email, denyReason? }`                                               | Set `event.denyReason` to refuse email code, OIDC provider, or sign-in link sign-ins (`403`). Fails closed on throw or 10s timeout.   |
| `signin.after`            | `{ workspace, workspaceId?, email, method }`                                                    | Observe completed code (`"code"`), sign-in link (`"link"`), or OIDC (`"oidc"`) sign-ins. Runs in the background (15s timeout).        |
| `invite.created`          | `{ workspace, workspaceId?, email, name, role, invitedBy }`                                     | Observe new or re-invited workspace members. Runs in the background after `WorkspaceDO`'s turn commits (15s timeout).                 |
| `workspace.create.before` | `{ email, name, denyReason? }`                                                                  | Set `event.denyReason` to refuse `/start/new` or `workspace_create` (`403`). Runs outside DO turns; fails closed on error/timeout.    |
| `deploy.before`           | `{ workspace, workspaceId, app, env, by, denyReason? }`                                         | Set `event.denyReason` to refuse deploys, promotions, Studio publishes, starters, and remixes. Runs outside DO turns; fails closed.   |
| `deploy.after`            | `{ workspace, workspaceId, app, version, env, by }`                                             | Observe completed live deploys, preview deploys, promotions, Studio publishes, starters, and remixes. Runs in background (15s cap).   |
| `function.failed`         | `{ workspaceId?, app, fn, env, trigger, kind, error }`                                          | Observe failed app function runs (excludes `check_readonly`). Runs in the background after `AppDO`'s turn ends (15s timeout).         |
| `mcp.tool.before`         | `{ workspace, workspaceId, user, isAdmin, level, tool, args, denyReason? }`                     | Set `event.denyReason` to refuse any MCP tool call (via `call({ tool, args })` or direct CLI). Runs outside DO turns; fails closed.   |
| `mcp.tool.after`          | `{ workspace, workspaceId, user, tool, outcome, ms, error? }`                                   | Observe completed MCP tool calls (`"ok"` or `"error"`). Runs in the background (15s timeout).                                         |
| `connection.call.before`  | `{ workspaceId, connection, tool, input, caller, app?, runsAs, denyReason? }`                   | Set `event.denyReason` to refuse an external MCP or API connection tool call (MCP, function, or page). Fails closed on error/timeout. |
| `connection.call.after`   | `{ workspaceId, connection, tool, caller, app?, runsAs, outcome, ms, error? }`                  | Observe completed external connection tool calls. Runs in the background (15s timeout).                                               |
| `app.publish.before`      | `{ workspace, workspaceId, app, by, publicHost, denyReason? }`                                  | Set `event.denyReason` to refuse making an app public (deploy, promote, or panel toggle). Fails closed on error/timeout.              |
| `app.publish.after`       | `{ workspace, workspaceId, app, version, by, publicHost }`                                      | Observe apps newly published to the public host (live deploy or promote). Runs in the background (15s timeout).                       |

Policy hooks (`signin.before`, `workspace.create.before`, `deploy.before`, `mcp.tool.before`, `connection.call.before`, `app.publish.before`) fail closed if a callback throws or times out after 10 seconds, setting `denyReason`. Observer hooks (`signin.after`, `invite.created`, `deploy.after`, `function.failed`, `mcp.tool.after`, `connection.call.after`, `app.publish.after`) run asynchronously via `Runtime.tell` with a 15-second timeout so slow webhooks never stall requests or Durable Object turns.

### HTTP routes

`routes.register` / `onRoute` binds a URL pathname pattern on either `"workspace"` (`<workspace>.<host>`) or `"base"` (`<base-host>`):

- Supports exact paths (`/health`), named path parameters (`/_acme/items/:id`), and trailing prefix wildcards (`/_acme/files/*`), ranked by specificity (`exact > :param > /*`). Matched parameters are passed on `ctx.params` (and `ctx.params["*"]` for wildcards).
- Built-in OpenBelt routes always match first; plugin routes run right before `404`.
- Workspace routes (`host: "workspace"`) always enforce OpenBelt's sign-in and front-door gate (`email`, `tailscale`, and `local` modes) and workspace membership admission, including on front-door-exempt prefixes like `/_ops/*` and `/_hook/*`. Non-GET workspace routes and authenticated non-GET base routes reject cross-origin requests (`403`) and require `Sec-Fetch-Site: same-origin` when authenticated via session cookie. Unauthenticated base routes (`host: "base"`, with no session cookie or viewer) accept external requests on the base host for webhooks or public endpoints. `host: "base"` routes require `OPENBELT_SIGNIN=email` (in `local` single-workspace mode there is no separate base host, so requests match workspace routes instead).
- `method` matches `"GET"`, `"POST"`, `"PUT"`, `"DELETE"`, or `"*"` (default `"*"`). Non-matching methods fall through to `404`; query strings are passed on `ctx.url` and do not affect pathname matching.
- Return `undefined` to fall through to the next matching route or `404`.
- `handle(ctx)` receives `{ method, path, params, url, headers, bodyText, workspace?: { id, name }, viewer?: { email, name }, trace }` and returns `{ status?: number, contentType?: string, headers?: Record<string, string>, body: string | Uint8Array | ReadableStream<Uint8Array> } | undefined` (as an `Effect` under `define`, or sync/`Promise` under `definePromise`).
- Uncaught route failures return `500` JSON with the request `trace` and do not crash the server.

### MCP tools, prompts, and guide fragments

- **Tools (`mcp.registerTool` / `onMcpTool`)**:
  - Contract: `{ name, description, inputSchema: { type: "object", properties?, required? }, level?: "look" | "draft" | "live" | "all", adminOnly?: boolean, readonly?: boolean, handle(args, ctx) }`.
  - `inputSchema` is validated eagerly at load time via `McpSchema.ToolJson` and enforced at call time (`required`, primitive `type`, and `enum` constraints return a clear MCP `isError: true` refusal before invoking `handle`).
  - `level` sets the minimum token level required to call the tool and defaults to `"live"` (Write), so read-only (`"look"`) and draft-only (`"draft"`) tokens cannot invoke undeclared plugin tools. Set `level: "look"` and `readonly: true` for read-only tools (`readonly: true` sets MCP `readOnlyHint: true` and exempts calls from the write rate limit).
  - `ctx` is `{ workspaceId, workspaceName, user, isAdmin, level, apps, trace, storage, workspace }`.
  - `ctx.workspace` lets MCP tools and prompts read or write workspace data directly as the calling token (`listDocs`, `addDocs`, `readAppFiles`, `deployFiles`; Effect methods returning `Refused` under `define`, Promises under `definePromise`) so plugins can ingest collection rows or publish generated files without routing large payloads through the agent. Every call enforces the caller's token level (`look`/`draft`/`live`), app scope, preview environment isolation, `deploy.before`/`deploy.after` hooks, and hourly deploy rate limit; refusals surface cleanly as MCP `isError: true` responses.
  - Built-in OpenBelt tool names (`search`, `call`, `whoami`, `deploy_app`, and all core operations) are reserved and always take precedence over plugin tools.
  - Appear immediately in `search({ query })` and run via `call({ tool, args })` (or directly in `tools/list` for `openbelt-cli`). Set `adminOnly: true` to require a workspace admin with full token scope (`level: "all"`, every app, full connections).
  - Uncaught failures log the cause and return an MCP `isError: true` response carrying the request `trace`.
- **Prompts (`mcp.registerPrompt` / `onMcpPrompt`)**:
  - Contract: `{ name, description, arguments?: Array<{ name, description?, required? }>, level?: "look" | "draft" | "live" | "all", adminOnly?: boolean, render(args, ctx) }`. Note the handler key is `render` (not `handle`).
  - `render(args, ctx)` returns `Array<{ role: "user" | "assistant", text: string }>` (as an `Effect` under `define`, or sync/`Promise` under `definePromise`). OpenBelt wraps each entry into MCP's `{ role, content: { type: "text", text } }` message shape automatically.
  - Served via standard MCP `prompts/list` and `prompts/get` (and advertised in `initialize` capabilities when at least one prompt is registered). Set `adminOnly: true` to restrict a prompt to workspace admins.
- **Guide fragments (`mcp.registerGuideFragment` / `onMcpGuideFragment`)**:
  - Contract: `{ id, text, priority? }`. Appends operator or workflow guidance to the MCP `initialize` `instructions` string in ascending `priority` order, updating live on reload.
- Adding, editing, or removing a plugin tool, prompt, or guide fragment updates live on reload without closing active `mcp-session-id` sessions.

### Workspace UI slots, sign-in footer, and declarative settings pages

- **`ui.registerSlot` / `onUiSlot`** supports two SafeHtml UI slots:
  - `"workspace-banner"`: renders structured banners at the top of a workspace's Apps page (`/`). `render(ctx)` receives `{ workspaceId, workspaceName, viewerEmail? }` and returns `{ title, body, tone?: "info" | "warn", href?, linkLabel? }` or `null`.
  - `"signin-footer"`: renders footer notes on the sign-in page (`/signin`). `render(ctx)` receives `{ workspace }` and returns `{ text, href?, linkLabel? }` or `null`.
  - OpenBelt escapes all text fields automatically and only renders `href` links starting with `/` (excluding `//` and `/\`), `https://`, or `http://`. Raw HTML is not accepted.
- **`ui.registerSettingsPage` / `onSettingsPage`** mounts a declarative SafeHtml page inside OpenBelt's workspace navigation at `/admin/<slug>` (default `adminOnly: true`) or `/settings/<slug>` (`adminOnly: false`):
  - `render(ctx)` returns `{ title, subtitle?, sections: Array<{ title, description?, items?, form? }> }` using OpenBelt's design system and automatic CSRF form tokens.
  - `handleAction(action, fields, ctx)` handles form submissions to `/admin/<slug>/<action>` or `/settings/<slug>/<action>` with workspace membership, admin standing, same-origin, and CSRF form-token enforcement built in.
- **`lifecycle.registerBootCheck` / `onBootCheck`** registers a startup/activation health check function (`() => Effect.Effect<void, string>` under `define`, or `() => Promise<string | void> | string | void` under `definePromise`) that runs during boot or external plugin activation; failing with an error string fails activation cleanly and preserves any prior live revision.

### Persistent storage (`plugin_kv`)

Never store durable or cross-worker state in module-level JavaScript variables. Under `OPENBELT_PROCESSES > 1`, each worker process runs its own plugin instance.

Store durable per-workspace plugin state in `WorkspaceDO`'s `plugin_kv` SQLite table (namespaced automatically by `pluginId`, so plugins cannot read each other's keys):

- `ctx.storage.get(key)` / `set(key, value)` / `remove(key)` / `list(prefix?, limit?)` inside MCP tools, prompts, and settings pages.
- `host.storageFor(workspaceId)` inside HTTP routes and hooks (returns `Effect` methods under `define`, `Promise` methods under `definePromise`).
- Missing keys return `null`. Values are JSON capped at 256 KiB per key, `list()` returns `{ key, value }` entries (1..500), and values survive plugin hot-reloads, worker restarts, and `OPENBELT_PROCESSES > 1` routing.

### Transports, providers, and catalogs

Built-in OpenBelt capabilities register on `PluginHost` at default priority `100` (Cloudflare mail transport registers at `50`). External plugins default to priority `10` so they naturally take precedence over built-ins and fall back cleanly when unloaded or reloaded:

| Effect (`define`)                    | Promise (`definePromise`)      | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host.mail.registerTransport(t)`     | `host.onMailTransport(t)`      | Ordered by `t.priority` ascending (`acme@10` runs before built-in `mail-cloudflare@50` and `mail-log@100`). Return `undefined` to fall through to the next transport.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `host.push.registerTransport(t, o)`  | `host.onPushTransport(t, o)`   | Lowest priority wins for Web Push delivery (replaces built-in `push-webpush@100`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `host.ai.registerProvider(p)`        | `host.onAiProvider(p)`         | Adds a custom AI provider slug (for example `"ollama"` or `"bedrock"`) or overrides a built-in entry (`"openrouter"`, `"opencode"`, `"openai"`, `"anthropic"`, `"gemini"`, `"custom"`) by `p.id` with matching `p.meta`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `host.ai.registerClassifier(c, o)`   | `host.onAiClassifier(c, o)`    | Lowest priority wins for app categorization (replaces built-in `ai-classifier@100`; Promise adapters accept plain string/null tokens).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `host.auth.registerOidcProvider(p)`  | `host.onOidcProvider(p)`       | Adds or overrides an OIDC provider by any valid non-reserved lowercase `p.slug` (`google`, `sso`, `okta`, `entra-id`, etc.; mounts `/_signin/<slug>`, `/callback`, `/other`). Promise adapters accept plain string `secret`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `host.auth.registerFrontDoor(f)`     | `host.onFrontDoor(f)`          | Ordered by `f.priority` ascending (external default `10` ahead of built-in `auth-front-door@100`). Return `{ email, name }` to authenticate, `null` to refuse, or `undefined` to fall through. Fails closed on error or 5s timeout; `x-openbelt-front-door` is stripped from `req.headers`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `host.starters.registerCatalog(c,o)` | `host.onStarterCatalog(c, o)`  | Priority-merged starter app catalogs; lower-priority entries win on starter name collision.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `host.catalog.registerFeed(f, o)`    | `host.onCatalogFeed(f, o)`     | Lowest priority wins as the active provider catalog feed (replaces built-in `catalog-sources@100`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `host.catalog.registerProtocol(a)`   | `host.onConnectionProtocol(a)` | Adds or overrides an API connection spec protocol adapter (`"openapi"` or `"graphql"`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `host.cdn.registerPurger(p)`         | `host.onCdnPurger(p)`          | Ordered by `p.priority` ascending (external default `10` runs before built-in `cdn-cloudflare@50`). Return `true`/`false` when handled or `undefined` to fall through.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `host.telemetry.registerSink(s)`     | `host.onTelemetrySink(s)`      | Subscribes to post-filter scrubbed `TelemetrySpanRecord` and `TelemetryLogRecord` entries; fault-isolated and never blocks spans or logs. `TelemetrySpanRecord.attributes` carries OpenBelt's filtered span keys with the internal `openbelt.` prefix stripped (such as `status`, `workspace`, `workspace.name`, `app`, `person`, `probe`, `outbound`, `db.count`, `db.errors`, `db.executionMs`, `db.queueMs`, `db.transportMs`, `db.sqlQueueMs`). Bearer tokens, OpenBelt tokens, API keys, and JWTs are redacted from `TelemetrySpanRecord.error` and `TelemetryLogRecord.message` before dispatch.                                                                                                                                                                                                      |
| `host.audit.registerSink(s)`         | `host.onAuditSink(s)`          | Subscribes to workspace `AuditRecord` events (`mcp`, `http`, `connection` sources) asynchronously outside DO turns with a 15s timeout; `summary` is scrubbed of Bearer tokens, OpenBelt tokens, API keys, and JWTs before dispatch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `host.files.registerStore(sch, f)`   | `host.onFileStore(sch, f)`     | Registers a scheme-keyed `PluginFileStore` factory selected by `OPENBELT_FILES` and sealed before host startup (enable uploads with `OPENBELT_UPLOADS=on`). Factory receives `{ namespace, url }` where `url` is the trimmed `OPENBELT_FILES` value or `"disk"` when unset. `read(key, start?, end?)` uses inclusive `end` byte offsets (matching HTTP `Range`). `diskFree()` triggers the 2 GiB free-space guard (`OPENBELT_FILES_DISK_FLOOR_MB`) when returning a number and bypasses it when returning `undefined`. Startup runs a write + read + remove self-check (`put` → `read` → `remove`). Hot-reloading or unloading the plugin owning the active sealed store is pinned until restart and reports `sealedFileStore` (with its `warning`) in `POST /_ops/plugins/reload` and `GET /_ops/plugins`. |
| `host.app.registerCapability(c)`     | `host.onAppCapability(c)`      | Exposes a sandboxed `ctx.<name>(input)` capability to app functions, running strictly outside DO turns (`Runtime.away`, 10s timeout, JSON-only up to 256 KiB, secret-leak checked and redacted, default-deny in queries/readonly/`aiDbOnly`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

First-party compiled-in plugins additionally use internal boot-only seams (`DataObserver`, `WorkspaceObjectModule`, `ApexObjectModule`, `McpToolPack`, `registerInternalUiSlot`, and internal `registerAppCapability`) that are never exposed to external plugin files.

External plugin IDs cannot collide with active built-in plugin IDs (29 total: `ai`, `ai-classifier`, `ai-providers`, `auth-front-door`, `auth-headless`, `auth-oauth-devices`, `auth-oidc`, `automations`, `catalog-sources`, `cdn-cloudflare`, `check`, `conn-protocols`, `connections`, `downloads`, `duckdb`, `files-local`, `files-s3`, `mail-cloudflare`, `mail-log`, `owner-schedules`, `push-webpush`, `remix`, `scim`, `skills`, `starters-catalog`, `studio`, `wasm`, `webgpu`, `webrtc`). Disable optional built-in plugins at boot with `-<id>` in `OPENBELT_PLUGINS` (for example `OPENBELT_PLUGINS="-studio,-check,-remix,-auth-headless"`). Disabling the plugin backing the active `OPENBELT_FILES` scheme fails boot closed with exit 1; guarded hosted plugins such as `billing-stripe` cannot be disabled this way.

### Logging

- Under `define`: `yield* host.log("info" | "warn" | "error", message)`.
- Under `definePromise`: `host.log("info" | "warn" | "error", message)`.
- All plugin logs and plugin lifecycle events write to OpenBelt's structured JSON log stream.

## Hot-reload and operations

Inspect loaded plugins and trigger a reload across all workers with `OPENBELT_ADMIN_TOKEN`:

```sh
curl -H "Authorization: Bearer $OPENBELT_ADMIN_TOKEN" http://acme.localhost:1337/_ops/plugins

curl -X POST -H "Authorization: Bearer $OPENBELT_ADMIN_TOKEN" http://acme.localhost:1337/_ops/plugins/reload
```

- **Unified status.** `GET /_ops/plugins` lists all active plugins in one `plugins` array tagged by `source` (`"builtin"`, `"hosted"`, or `"local"`), alongside registered `mailTransports`, `aiProviders`, `oidcProviders`, `connectionProtocols`, hooks, routes, MCP tools/prompts, and UI slots.
- **Scoped reloads.** Editing plugin A reloads only plugin A (closing only A's `Scope`); plugin B keeps running untouched, and open app WebSockets (`/_ws`) and MCP sessions (`mcp-session-id`) stay connected. Pass `?force=1` to `POST /_ops/plugins/reload` to force-reload unchanged plugins as well.
- **Transitive imports.** The loader hashes the entry file and every relative local module it imports. Saving a helper imported by a plugin triggers reload when `OPENBELT_PLUGIN_WATCH=1` or on `POST /_ops/plugins/reload`.
- **Automatic recovery.** Syntax errors, unsupported `effect/*` or foreign `node_modules/effect` imports, invalid registrations, and setup throws keep the existing live `Scope` running untouched (`status: "fallback"` without re-running the previous revision's setup, with the error message and file/line detail in `GET /_ops/plugins` and the server log). Fixing the file recovers automatically back to `status: "active"`.
- **Multi-process fan-out.** Under `OPENBELT_PROCESSES > 1`, `POST /_ops/plugins/reload` reloads changed plugins on the handling worker and broadcasts an IPC `plugin-reload` message through the supervisor (`packages/runtime/src/supervisor.ts`) so every peer worker reloads together.
- **Memory note.** Bun retains a small amount of native JIT/module memory per hot-reload (~100 KB). OpenBelt logs a warning after 500 reloads in one process; restart the process to reclaim it. Keep `OPENBELT_PLUGIN_WATCH` off in production and reload intentionally with `POST /_ops/plugins/reload`.

### WASI commands

The built-in `wasm` plugin runs trusted WASI preview 1 commands. Install a module by setting
`OPENBELT_PLUGIN_CONFIG` to `{"wasm":{"stats":{"path":"/opt/stats.wasm","sha256":"<sha256sum hex>"}}}`.
Every signed-in live app function can call installed commands. No workspace setup is required.
Link with a maximum linear memory of 256 MiB or less (Rust linker flag `-C link-arg=--max-memory=268435456`).
The command reads stdin and writes stdout. Optional fixed `args` may include `input.json` for an
in-memory copy of stdin. The guest receives no environment, host directories or network.
Two subprocesses per server process serve calls, reusing compilation within one workspace and app.
Busy calls fail immediately. Idle subprocesses expire after a minute. The linear memory limit
excludes host allocations. Apply process memory and CPU quotas at deployment.
