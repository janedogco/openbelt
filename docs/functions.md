---
title: Functions
description: Functions for DuckDB SQL, WASI commands, atomic transactions, live queries, secrets, external APIs, webhooks, schedules, triggers, long jobs, and Stripe payments.
group: Building apps
order: 3
---

# Functions

A server function is JavaScript that runs on OpenBelt (`functions/<name>.js`), declared under `"functions"` in `openbelt.json`. Use functions for atomic writes, caller/group authorization, shared logic across apps and agents, secrets, outbound HTTP, and background runs.

```json
{ "functions": { "rsvp": "RSVPs the caller to a meetup. input { event }; returns { spots }" } }
```

```js
// functions/rsvp.js
export default async ({ event }, { db, caller }) => {
  if (caller === null) throw new Error("sign in to RSVP")
  const meetup = await db.collection("events").get(event)
  const spots = meetup?.data.spots ?? 0
  if (spots < 1) throw new Error("this meetup is full")
  await db.collection("events").update(event, { spots: spots - 1 })
  await db.collection("rsvps").set(`${event}:${caller.email}`, { event })
  return { spots: spots - 1 }
}
```

Twenty users RSVPing for the last 8 spots concurrently get exactly 8: every run commits atomically and retries on read conflicts, so plain read-check-write logic needs no locks.

## Writing a function

- **Module format:** standard JS module (no TypeScript, no imports) with default export `async (input, ctx) => result`. Names: 1-40 lowercase letters, digits, `_`, and `-`.
- **Declaration:** add a one-line description (up to 500 chars) or `{ description, kind?: "query", internal?: true, http?: true, input?, output? }` in `openbelt.json` `"functions"`. `"internal": true` restricts calls to this app's own functions; `"http": true` (or `{ "methods": ["GET", "POST"] }`) exposes a custom HTTP endpoint at `/_http/<name>` (below).
- **I/O and errors:** `input` is the caller's JSON (`null` when omitted), the return value is serialized as JSON (return created ids), and throwing returns the error message to the caller.
- **Deploy check:** deploy loads every listed function and aborts if any fails to load. Listed files are never served to browsers.

## Function context (ctx)

- `db`: this app's collections (`collection(name)` with `list` including `{ where, orderBy, search, limit, cursor }` for declared indexes and search, `get`, `add`, `set`, `update`, `delete`; `collections()`), targeting preview data in a preview. Errors throw with SDK `status` and `code`. Rules do not guard functions: check `caller` explicitly.
- `caller`: `{ email, name, groups }` (plus `agent` when invoked by an agent, propagated to writes), set by OpenBelt. `null` when signed out or for background runs. In `check_app`, test people get only groups the checker is allowed to grant ([Users & auth](./viewers.md)).
- `via`: `"page"`, `"app:<name>"`, `"agent"`, `"http"`, `"schedule"`, `"webhook"`, `"data"`, or `"later"`. Also `env` (preview name or `null`), `app`, `kind`, `run` (`{ id, attempt, key }`), on scheduled runs `schedule` (`{ scheduledFor, lastOkAt, manual }`), and on HTTP routes `path` (the subpath after `/_http/<name>`, `""` when none) and `audience` (`"workspace"` or `"public"`).
- `ctx.gpuJob(input)` forwards signed-in requests to the built-in [webgpu plugin](./sdk.md#device). Invalid requests return `{ error }`.
- `call(name, input)`, `later(name, input, options)`, `cache`, `NonRetryableError`, `secrets`, `connections`: see below. Global `fetch` is available for hosts in `openbelt.json` `"network"`.
- `cache`: app-scoped stale-while-revalidate cache in SQLite (live and each preview keep their own; `preview_reset` clears a preview's). `await cache.get(key, { freshFor, staleFor, scope }, loader)` returns cached JSON while fresh (warm reads do no SQLite writes), serves stale immediately within `staleFor` while refreshing in the background (read-only guarded; failed refreshes keep the stale value), and coalesces concurrent cold misses so one `loader()` runs. `freshFor` and `staleFor` accept ms or `"500ms"`, `"30s"`, `"5m"`, `"1h"`, `"7d"` (up to 30 days). `scope` is `"app"` (default) or `"viewer"` (isolated per signed-in workspace viewer; refused for signed-out/public callers). `await cache.invalidate(keyOrPrefix, { prefix, scope })` removes one key or a prefix (`prefix: true` or trailing `"*"`), returning `{ invalidated }`; `scope` is `"app"`, `"viewer"`, or `"all"`. Queries cannot use `cache`. Max 256 KB per entry, 2 MB total per app (LRU evicted).
- `ctx.rtcSignal(input)` forwards signed-in requests to the built-in [webrtc plugin](./sdk.md#presence-and-broadcast-realtime). Invalid requests return `{ error }`.
- `files`: the app's own uploaded files ([Files](./sdk.md#files)), by id or by the object
  `files.put` gave. `await files.read(file)` is `{ id, name, type, size, bytes }` (`bytes` a
  `Uint8Array`, up to 10 MB: a fetch sends it whole). `await files.url(file, { expiresIn })` is
  `{ url, expires }`: a link anyone who has it opens without signing in, for a service that fetches
  the file itself (a social network posting a picture, say). `expiresIn` is ms or `"10m"`, `"2h"`,
  `"7d"`: an hour by default, a week at most. `await files.fromUrl(url, { name, type })` streams a
  file at a public https URL directly into the app's files (up to the file limit, bypassing the
  1 MB fetch response cap) and returns `{ id, url, name, type, size, sha256 }` (in a preview
  without `preview_side_effects`, it returns `{ previewed: true, ... }`). Reference the file in a
  document or it is deleted after 24 hours. Each is a `db` call (`fromUrl` counts as an external
  request); another app's file is `missing`, and a query can't make a link or call `fromUrl`.
- `webhooks`: `await webhooks.url(fn, { key, expiresIn })` mints a signed, time-limited callback URL (`{ url, expires, key }`) for a function in `"webhooks"` without manual `webhook_secret` setup. Deliveries verify signature and expiry, pass `key` in input, and run once per body: a redelivery of the same body is answered from its first run, and another body at the same link (progress, then done) runs as its own delivery, so make the function safe to run for each event. `expiresIn` defaults to `"1h"` (max `"7d"`). Preview URLs invoke only that preview; queries cannot mint them.
- `notify(to, { title, body, path })`: sends push notifications to workspace members (`to`: email or up to 50 emails) who opted in ([Users & auth](./viewers.md)). Tap opens `path` (default `"/"`); `title` 1-120 chars, `body` up to 500. Returns `{ devices, reached, notOptedIn }` (non-opted-in users are prompted once on next open). Outside emails fail. Counts as an external effect (no silent retries); queries cannot notify; previews require `preview_side_effects`.

```js
// functions/ready.js: notify the customer when an order is ready
export default async ({ order }, { db, notify }) => {
  const { customer } = await db.collection("orders").get(order)
  return notify(customer, {
    title: `Order ${order} is ready`,
    body: "Pick it up at the front desk",
    path: `/?order=${order}`,
  })
}
```

- `email.send({ to, subject, text, html, replyTo, inReplyTo, references, idempotencyKey })`: sends an email to active people in this workspace (`to`: one email or up to 20; outsiders are refused). Provide `text` (up to 128 KB), `html` (up to 256 KB, sanitized of scripts, inline event handlers, and `javascript:` links; plain text is derived if `text` is omitted), or both. Optional `replyTo` and RFC 5322 `inReplyTo` / `references` thread replies; OpenBelt adds `Message-ID`, `Auto-Submitted: auto-generated`, and `X-OpenBelt-App`. Pass `idempotencyKey` (1-200 chars) so retries within 24 hours replay `{ ...result, replayed: true }`. Returns `{ sent, messageId, delivered, queued, bounced }` (`logged: true` without `OPENBELT_MAIL_TOKEN`, or `error` on failure). Counts as an external request, enforces hourly limits (30 recipients/hour per app, 100/hour per workspace), fails on commit conflict without silent retry, is refused in queries and read-only `check_app`, and returns `{ sent: false, preview, previewed: true }` in previews unless `preview_side_effects` is enabled.

```js
// functions/digest.js: email an active member a daily summary
export default async ({ to, summary }, { email }) =>
  email.send({
    to,
    subject: "Daily standup summary",
    text: summary,
    idempotencyKey: `digest:${to}:${new Date().toISOString().slice(0, 10)}`,
  })
```

Do not store state or private caller data in module-level variables: sandboxes are shared across an app's functions per environment and evicted at any time.

## DuckDB SQL and WASI commands

- `await ctx.duckdb.query({ sql: "SELECT * FROM sales WHERE amount > ? LIMIT 10", params: [50], sources: { sales: { file: id } } })` returns `{ rows, engine, queryMs, bytes, requests }`. Signed-in live functions can run arbitrary SQL in a fresh in-memory DuckDB. Omit sources for pure SQL. Supply up to eight app file IDs under simple SQL names with optional `format` (default `"parquet"`, also `"csv"` and `"json"`). Check caller access before exposing an entire file. Use up to 64 scalar parameters for one statement, or send a script without parameters for the last result. No external access or persistent writes. Limit results to 2,000 rows and 240,000 bytes. Large integers and fixed-point decimals return as strings. Each call has 7.5 seconds and can read 128 MiB across 512 file ranges.

- `await ctx.wasm.run({ module: "stats", input: [1,2,3] })` runs a server-installed WASI command in a fresh instance and returns its parsed stdout directly. For example, a command that prints `{"total":6}` returns the object `{ total: 6 }`. Signed-in live functions only. Input and stdout default to JSON. For binary stdin pass a base64 string and `binary: true`. For raw stdout use `format: "base64"` or `"text"`. Each call gets 7.5 seconds, 256 KiB of input including metadata and 240,000 bytes of encoded output.

```js
// functions/revenue.js
export default async ({ file, country }, ctx) => {
  const result = await ctx.duckdb.query({
    sql: "SELECT sum(amount) AS revenue FROM sales WHERE country = ?",
    params: [country],
    sources: { sales: { file, format: "csv" } },
  })
  return result.rows
}
```

## Transactions and retries

All `db` writes in a run commit atomically on return; throws and limit errors write nothing. If what the run read changes before commit, the run retries automatically up to 6 attempts (`ctx.run.attempt`), even if it threw, so errors reflect current data. Competing runs wait up to 2 seconds while a retry commits. Reads (`get`, plain `list`, and `list` with `where` or `orderBy`) see uncommitted writes made earlier in the same run; full-text `search` and paginated `cursor` reads must run before writing to that collection.

- **Reduce contention:** read by `get(id)`, list with `where`, or keep counters in one document. A `list` with `where` ties the run to the documents it returned and the ones that match it; a plain `list`, a `search`, or a `cursor` page ties it to the whole collection; `db.collections()` ties it to the whole app.
- **Isolate independent work:** for multi-source syncs that finish within 30s, fan out with `Promise.allSettled` over `"internal": true` helpers via `ctx.call` so each source commits independently; for larger or slower syncs, have the scheduled function only enqueue `ctx.later` jobs (no inline work before queueing) so one failing source never blocks the rest.
- **Nested `ctx.call`:** read-only sub-calls share read dependencies with the caller; committing sub-calls commit immediately (re-read modified data if needed). Sub-calls cannot see the caller's uncommitted writes and throw if they touch them: pass needed values as input or write after `call` returns. Unawaited fetches and writes are still awaited before commit.
- **External effects and conflicts:** a run that sent a non-GET/HEAD `fetch`, a non-read-only connection tool, `ctx.ai.run`, or `ctx.notify` cannot retry silently and fails with kind `conflict` on DB contention. Split the atomic DB step into an `"internal": true` helper and `await call(...)` before calling the external API:

```js
// functions/join.js: atomic RSVP (may retry), then email (once)
export default async (input, { call, caller, secrets }) => {
  const { spots } = await call("rsvp", input)
  await fetch("https://mail.example.com/send", {
    method: "POST",
    headers: { authorization: `Bearer ${secrets.MAIL_KEY}` },
    body: JSON.stringify({ to: caller.email, event: input.event }),
  })
  return { spots }
}
```

## Live queries

Set `"kind": "query"` for read-only functions (no writes, fetches, `call`, `later`, `notify`, or `ai`) that pages can watch live:

```js
const stop = db.query("attendees", { event }).watch((list) => render(list))
const once = await db.query("attendees", { event })
db.app("meetups").query("attendees", { event }).watch(render) // another app's query
```

- Only watched queries whose reads a write could change re-run (for a `list` with `where`: a document it returned, or one that matches it), and identical results are not resent.
- Queries calling `Date.now()` re-run every minute (keeping the app awake while watched); pass cutoffs as input when possible.
- `db.fn` runs both functions and queries; `db.query` runs queries only.

## Input and output schemas

Declare JSON Schemas (`type`, `properties`, `required`, `items`, `enum`, `const`, `anyOf`, `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, `additionalProperties`, `description`) for strict validation:

```json
{
  "functions": {
    "rsvp": {
      "description": "RSVPs the caller to a meetup",
      "input": {
        "type": "object",
        "properties": { "event": { "type": "string" } },
        "required": ["event"]
      },
      "output": { "type": "object", "properties": { "spots": { "type": "integer" } } }
    }
  }
}
```

- **Validation:** bad input fails before execution (`bad_input`, naming only failing fields; unknown keys are rejected unless `additionalProperties` allows them). Omitted input (`null`) coerces to `{}` when the schema expects an object with no required fields (unless `null` is allowed). Webhooks and triggers skip input validation. Bad output fails the run (`output`) and rolls back all writes.
- **Discovery:** agents see typed signatures in `app_info` and input schemas in `search({ query })`. Without schemas, OpenBelt reports observed shapes (`/* observed */`, tracking keys the function reads) and adds a `note` when an agent passes unread keys (such as a typo).

## Calling functions

| Caller                 | How to invoke                                                          | Notes                                                                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App page               | `await db.fn("rsvp", { event }, { key? })`                             | Rejects with `function_failed` or `bad_input`. Preview pages run preview functions only (`live_from_preview`).                                                                |
| Another app's page     | `await db.app("meetups").fn("rsvp", input)`                            | Sets `via: "app:<yours>"`, same viewer.                                                                                                                                       |
| Agent                  | `call_function({ app, function, input, key?, preview? })` or `execute` | Discover with `search({ query })` or `app_info` (`call` is `null` for webhook/trigger/internal functions; [Code](./code.md)).                                                 |
| Browser agent (WebMCP) | Automatic via `/sdk.js` (`GET /_webmcp`)                               | Exposes callable functions as tools (queries marked read-only) running as the viewer. Skips internal/HTTP/webhook/trigger functions; on public host, only `public.functions`. |

- **Idempotency keys (`key`):** retries with the same `key` from the same signed-in caller within 24 hours replay the successful result (`replayed: true`). Reusing a key with different input or calling with a key while signed out returns 400.

### HTTP endpoints: `/_http/<name>`

Add `"http": true` (or `"http": { "methods": ["GET", "POST"] }`) to a function's `openbelt.json` entry to serve it at `/_http/<name>` (and `/_http/<name>/*`, or `/_preview/<env>/_http/<name>` in a preview) with standard Web `Request` and `Response`:

```js
// functions/calendar.js
export default async (req, { db, path, audience }) => {
  const events = (await db.collection("events").list({ limit: 100 })).docs
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...events.map((e) => `SUMMARY:${e.data.title}`),
    "END:VCALENDAR",
  ]
  return new Response(lines.join("\r\n") + "\r\n", {
    headers: { "content-type": "text/calendar; charset=utf-8" },
  })
}
```

- Use HTTP endpoints for non-JSON responses (iCal `.ics`, RSS/Atom XML, CSV, SVG badges, binary PNGs, raw `text/plain` webhook challenges) or REST subpaths (`ctx.path`). Cannot combine with `"kind": "query"`, `"internal": true`, schedules, webhooks, or triggers, and cannot be invoked via `db.fn` or `call_function`. List under `openbelt.json` `"public".functions` to expose on the public host.
- **Response security boundary:** active HTML/script Content-Types (`text/html`, `application/xhtml+xml`, `text/javascript`, `application/javascript`, XSLT) are blocked (`502 blocked_content_type`; serve HTML/JS as static files). Safe data/media types (`text/calendar`, RSS/Atom/XML, CSV, plain text, JSON, SVG, PNG, JPEG, WebP, PDF) serve inline; unknown/binary types get `Content-Disposition: attachment`. Every response sets `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`. `Set-Cookie`, `Refresh`, `X-OpenBelt-*`, `Access-Control-Allow-Credentials`, and workspace-host `Access-Control-*` headers are stripped (only `Access-Control-Allow-Origin: *` is allowed on public hosts); `Location` must be a same-origin `/` path (`unsafe_redirect`); ingress `Cookie`/`Authorization`/`X-OpenBelt-*` are stripped; mutating workspace requests enforce same-origin (`403 cross_origin`); secrets are scrubbed from body and headers. Request bodies cap at 256 KB, raw response bodies at 2 MB (`502 response_too_large`), and 32 headers (`too_many_headers`). `function_runs` records `{ status, contentType, bytes }` (`trigger: "http"`).

## Secrets, network, and connections

Functions only reach external hosts, secrets, and connections declared in `openbelt.json`:

```json
{
  "functions": { "join": "RSVPs the caller and emails a confirmation. input { event }" },
  "network": ["mail.example.com"],
  "secrets": { "MAIL_KEY": "the mail service's API key" },
  "uses": { "deepwiki": "answers questions about a repo's code" }
}
```

### Network

- `"network"` allowlists public HTTPS hosts (`"api.example.com"`). OpenBelt hosts, private/local IPs, and DNS names resolving to them are blocked (`"localhost:<port>"` works only in `bun run dev` and verify). A `fetch` goes to the address its host was checked at, so a name that changes address between the check and the connection reaches nothing private.
- Identity/proxy headers (`Tailscale-*`, `Cf-*`, `X-Forwarded-*`, `X-OpenBelt-*`, `Host`) are stripped.
- `fetch` does not follow redirects so secrets never leak across hosts: 3xx responses return as-is with `Location` (logged in `app_logs`); fetch the target yourself if its host is in `"network"`.

### Secrets

- Declare `"NAME": "purpose"` or `{ "for": "purpose", "hosts": [...] }` and deploy first.
- **Never handle secret values in chat or code:** call `set_secret({ app, name })` (app owner or workspace admin only; sending a value is refused). On MCP `2026-07-28` clients supporting URL elicitation, `set_secret` opens the secure entry form and re-checks automatically; otherwise give the user the returned `url` (8-4000 chars, no leading/trailing whitespace, no U+FFFD) and wait until saved. `set_secret` with `value: null` removes it.
- **Host pinning:** a secret only transmits to hosts allowed when it was set (or `set_secret`'s `hosts`); expanding allowed hosts in a later deploy pauses the secret until re-saved.
- **Per-run placeholders:** `secrets.NAME` returns a single-run placeholder (`{{secret:NAME:<nonce>}}`) substituted only on outbound `fetch` from that run. Always read `secrets.NAME` inside the handler, never at module top-level (reused sandboxes reject stale placeholders). Any placeholder written to `db`, `call`, `later`, connections, results, or logs degrades to inert `{{secret:NAME}}`, and untrusted input containing placeholder text is never substituted.
- **Context-aware encoding & redaction:** OpenBelt encodes substituted values to match context (percent-encoded in URLs/params, form-encoded in `application/x-www-form-urlencoded`, JSON-escaped in `application/json` strings; always set `content-type` for JSON/form bodies). Responses (bodies, status text, headers, connection outputs) echoing a secret raw, URL-encoded, form-encoded, or JSON-escaped (up to two layers) are redacted back to placeholders (note: scanning dense 1 MB escaped responses can add up to ~175 ms CPU outside the run limit; pin secrets only to their own API). OpenBelt controls `Accept-Encoding` (`gzip`, `br`) and rejects other encodings. Failed fetches return fixed messages with scrubbed runtime details in `app_logs`.
- **HMAC signing:** `await secrets.hmac("NAME", text)` returns hex HMAC-SHA256 when the secret is active for every host in `"network"`.

### Connections (uses)

- Call declared connections via `await connections.deepwiki.ask_wiki_question({ ... })` (bracket notation for dashes: `connections["cmp-deepwiki"]`). Returns structured content or parsed JSON/text directly.
- Runs as the caller at their policy level. On `"both"`-credential connections, defaults to the workspace credential; pass `{ as: "me" }` as the second argument to use the caller's own token (requires the user to invoke the app directly and grant consent on Connections).
- `later` and trigger runs evaluate under the initiating user (using workspace tokens only); `schedule` and `webhook` runs use workspace tokens at the stricter of everyone's level and the app owner's. Signed-out runs can use only tokenless connections (`signed_out`).

### Preview environments

In previews, non-GET/HEAD fetches and non-read-only connection calls do not execute externally; they return `{ previewed: true, ... }`. Check `previewed` before treating a call as real. Only an owner of every app in the preview or a workspace admin can enable real side effects via `preview_side_effects` (resets if another app joins).

## Schedules, webhooks, triggers and later: runs nobody calls

```json
{
  "schedules": { "reminders": { "cron": "0 9 * * *", "timezone": "Europe/London" } },
  "webhooks": { "tickets": { "verify": "hmac-sha256" } },
  "triggers": { "welcome": { "on": "add:rsvps" } }
}
```

Background runs execute with `caller: null` and their `via` set. Webhook, trigger, and internal functions cannot be called directly (403 `not_callable`); scheduled functions can (for "refresh now" buttons). Your own functions can reach any of them via `call` or `later`.

- **`schedules`:** 5-field cron (1-minute minimum step), IANA `timezone` (default `"UTC"`), optional `input`. Only live schedules run (`app_info` and page `await db.schedules()` show `next` and `last: { at, ok, ms, error, trace }`). Runs fire at a deterministic per-app offset within the minute; downtime-missed runs fire once. DST spring-forward shifts skipped times forward (collapsing multiple skipped times to one run at the transition); fall-back repeats `*` schedules and runs fixed-time schedules once.
- **Owner-authorized personal schedules (`"as": "owner"`):** On a private app (no `"public"`, `"writable"`, or `"webhooks"`), a schedule may set `"as": "owner"` with an explicit list of exact `"tools": ["<connection>.<tool>", ...]` (no `"*"` wildcards) and optional `"ai": { "enabled": true, "functions": [...] }` to run with the owner's personal connection tokens and personal AI provider (no workspace/platform AI fallback; `webSearch` disabled; model-called functions restricted to app-local DB reads/writes). Approval is browser-only at `/owner-schedules/<app>/<fn>` (requires a fresh email sign-in cookie; agents can inspect via `owner_schedule_status` or revoke via `owner_schedule_revoke`), seals the private app to its owner while active, and pins to the SHA-256 digest of `openbelt.json` + functions plus a monotonic epoch bumped on every code or secret change (so any change or rollback fails closed and pauses the schedule).
  **Zero-token watcher + agent wake:** Check external state deterministically in a scheduled function (0 LLM tokens when nothing changed) and write an alert document to a collection only when something needs attention: any MCP client subscribed to `collection.changed` via [MCP Events](./mcp.md#events) wakes automatically.
- **`webhooks`:** `POST https://<app>--<workspace>.openbelt.app/_hook/<function>`. Signatures verify before execution (bad signature -> 401; truncated body -> 400). `verify`: `"hmac-sha256"` (`X-Signature: sha256=<hex>`, customizable via `header`, `prefix`, `encoding`), `"github"`, `"stripe"`, `"token"`, `"callback"` (only links your function made with `webhooks.url`; see [Long jobs](#long-jobs-work-that-takes-minutes)), or `"none"` (anyone may POST). Optional `key` header (max 200 chars) dedupes identical raw bodies with 200 (different body refused); a `"stripe"` webhook with no `key` dedupes by the event's `id`. Use `webhook_secret` to create the secret and URL. A sender that makes its own signing secret (Stripe) gets `"secret": "<NAME>"`: the delivery is checked with that app secret, declared in `"secrets"` and pasted by a person through `set_secret` (see [Payments with Stripe](#payments-with-stripe)). Handler receives `{ body, headers, raw }`; return value is the 200 reply, throw is 500, queue saturation is 503 with `Retry-After`. A refused delivery (401) runs nothing and isn't a run: `app_info`'s `webhooks` counts them with the last reason and `trace`.
  **Reply fast:** external senders time out quickly (GitHub after 10s). Store the payload and enqueue slow work with `ctx.later`:

```js
// functions/tickets.js: ack immediately; functions/triage.js handles slow work
export default async ({ body }, { db, later }) => {
  await db.collection("tickets").set(String(body.id), { ...body, state: "new" })
  await later("triage", { id: String(body.id) }, { in: "1s", key: String(body.id) })
  return { ok: true }
}
```

- **`triggers`:** `on` is `"<op>:<collection>"` or an array, where `op` is `add`, `update`, `delete`, `set` (add or update), or `write` (any). Receives `{ op, collection, id, doc, before }` right after commit. A trigger's own writes never re-trigger itself; chains stop at depth 4; failures do not retry; call-tree cap is 100 runs.
- **`ctx.later(name, input, { in?, at?, key?, retries?, backoff? })`:** schedules a one-off run 1 second to 30 days ahead (`in`: ms or `"30s"`, `"10m"`, `"2h"`, `"1d"`; `at`: Date or ISO string), booked only if the run commits. `retries` (0-10, default 0) retries thrown errors with jittered `backoff` (`"exponential"`, `"linear"`, or `"constant"`, default `"exponential"`); throw `new NonRetryableError("...")` (global or `ctx.NonRetryableError`) to fail immediately without further retries. A `key` stays reserved while pending and across retries (`{ booked: false }` on duplicate), frees when done (a running `later` function can still re-book its own key), and can be cancelled with `await ctx.later.cancel(key)` (`{ cancelled, key }`). Inspect pending/retrying runs with `await ctx.later.list({ prefix?, fn?, limit? })`. Mark `later`-only functions `"internal": true`.

```js
// functions/followup.js, booked with later("followup", { event }, { in: "1d", key: event })
export default async ({ event }, { db }) => {
  const meetup = await db.collection("events").get(event)
  if (meetup?.data.cancelled) return { skipped: true }
  await db.collection("followups").set(event, { event, sent: false })
}
```

## Long jobs: work that takes minutes

A run stops after 30 s and each `fetch` after 10 s, so a job that takes minutes (image or video generation, transcription, an export) runs at an outside service's queue API, and your app keeps a document per job:

1. **Start** (a function a page calls): add a `jobs` document, make a callback link for it with `webhooks.url("done", { key: jobId, expiresIn: "2h" })`, send the job with that link to the service, mark the document `status: "running"` with a `deadline`, and book a poll with `later("poll", { jobId }, { in: "10s", key: jobId })`. If the service refuses, throw: the run commits nothing.
2. **Finish** (`done`, a webhook with `"verify": "callback"`): look the job up by `key`, and write the result only if it isn't finished yet (a function run is one transaction, so a second delivery, or a poll that won, changes nothing). Cancel the poll with `later.cancel(key)`.
3. **Poll** (`poll`, `"internal": true`): the fallback when a webhook is lost. Ask the service for the status; if it's done, finish the job as `done` does; past `deadline`, cancel at the service and write `status: "failed"`; otherwise book itself again (a running `later` function may re-book its own key).
4. **Page**: watch `jobs` live (`db.collection("jobs").watch`) and give `jobs` rules a page can't write.

```json
{
  "functions": {
    "start": "starts a generation. input { prompt }; returns { jobId }",
    "done": "the service's callback: finishes the job",
    "poll": { "description": "checks a job the callback hasn't finished", "internal": true }
  },
  "webhooks": { "done": { "verify": "callback" } },
  "secrets": { "FAL_KEY": { "for": "fal's API key", "hosts": ["queue.fal.run"] } },
  "network": ["queue.fal.run"],
  "rules": {
    "jobs": { "read": "signedIn", "create": "nobody", "update": "nobody", "delete": "nobody" }
  }
}
```

```js
// functions/start.js
export default async ({ prompt }, { db, later, webhooks, secrets }) => {
  const { id: jobId } = await db.collection("jobs").add({ prompt, status: "starting" })
  const { url } = await webhooks.url("done", { key: jobId, expiresIn: "2h" })
  const r = await fetch(
    `https://queue.fal.run/fal-ai/flux/dev?fal_webhook=${encodeURIComponent(url)}`,
    {
      method: "POST",
      headers: { authorization: `Key ${secrets.FAL_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ prompt }),
    },
  )
  if (!r.ok) throw new Error(`fal refused the job: ${r.status}`)
  const fal = await r.json() // { request_id, status_url, response_url, cancel_url }
  await db.collection("jobs").update(jobId, {
    status_url: fal.status_url,
    response_url: fal.response_url,
    cancel_url: fal.cancel_url,
    status: "running",
    deadline: Date.now() + 15 * 60_000,
  })
  await later("poll", { jobId }, { in: "10s", key: jobId })
  return { jobId }
}
```

```js
// functions/done.js: fal POSTs { request_id, status: "OK" | "ERROR", payload, error }
export default async ({ key, body }, { db, later }) => {
  const job = await db.collection("jobs").get(key)
  if (job === null || job.data.status === "done" || job.data.status === "failed")
    return { ok: true }
  await db
    .collection("jobs")
    .update(
      key,
      body.status === "OK"
        ? { status: "done", result: body.payload }
        : { status: "failed", error: String(body.error ?? "the service failed") },
    )
  await later.cancel(key)
  return { ok: true }
}
```

```js
// functions/poll.js
export default async ({ jobId }, { db, later, secrets }) => {
  const job = await db.collection("jobs").get(jobId)
  if (job === null || job.data.status !== "running") return
  const auth = { authorization: `Key ${secrets.FAL_KEY}` }
  if (Date.now() > job.data.deadline) {
    await fetch(job.data.cancel_url, { method: "PUT", headers: auth })
    await db.collection("jobs").update(jobId, { status: "failed", error: "timed out" })
    return
  }
  const { status } = await (await fetch(job.data.status_url, { headers: auth })).json()
  if (status === "COMPLETED") {
    const result = await (await fetch(job.data.response_url, { headers: auth })).json()
    await db.collection("jobs").update(jobId, { status: "done", result })
    return
  }
  await later("poll", { jobId }, { in: "10s", key: jobId })
}
```

- **`"verify": "callback"`:** only a link the app made runs `done` (it carries `key`, `expires` and `sig`); any other POST, a changed `key` or an expired link is a 401 and runs nothing, so nobody can finish a job they didn't start. A link survives a redeploy and a restart; a delivery while OpenBelt is down is retried by the sender, and the poll finishes the job if none arrives.
- **App secret or connection:** call the service with an app secret (`secrets.FAL_KEY` in `fetch`) when the poll must work alone: `later`, `schedules` and webhooks run with no signed-in person, and a connection then runs only with a workspace credential. A connection that each person signs in to (`connections.fal...`, per-person) works in `start`, which a person calls, but not in `poll`.
- **Costs:** each poll is a run, so poll every 10-30 s, not every second; the app keeps 1000 run records and 1000 pending `later` runs. Copy a result you keep with `files.fromUrl` before the service's link expires.

## Payments with Stripe

Bring your own Stripe account: a function starts a Checkout, Stripe's webhook stores the plan, and pages read it but can't write it.

```json
{
  "functions": {
    "checkout": "starts a Stripe Checkout for the caller. returns { url }",
    "cancel": "cancels the caller's subscription at Stripe",
    "stripe": "Stripe's webhook: stores the payer's plan"
  },
  "webhooks": { "stripe": { "verify": "stripe", "secret": "STRIPE_WHSEC" } },
  "secrets": {
    "STRIPE_KEY": { "for": "Stripe's secret API key", "hosts": ["api.stripe.com"] },
    "STRIPE_WHSEC": { "for": "the signing secret of Stripe's webhook endpoint", "hosts": [] }
  },
  "network": ["api.stripe.com"],
  "rules": {
    "plans": { "read": "id == me", "create": "nobody", "update": "nobody", "delete": "nobody" },
    "customers": { "read": "nobody", "create": "nobody", "update": "nobody", "delete": "nobody" }
  }
}
```

```js
// functions/checkout.js
export default async (input, { caller, secrets }) => {
  if (caller === null) throw new Error("sign in to upgrade")
  const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${secrets.STRIPE_KEY}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": "price_…",
      "line_items[0][quantity]": "1",
      client_reference_id: caller.email,
      success_url: "https://<app>--<workspace>.openbelt.app/?paid=1",
      cancel_url: "https://<app>--<workspace>.openbelt.app/",
    }),
  })
  const session = await r.json()
  if (!r.ok) throw new Error(session.error?.message ?? "Stripe refused the checkout")
  return { url: session.url }
}
```

```js
// functions/stripe.js
export default async ({ body }, { db }) => {
  const s = body.data.object
  if (body.type === "checkout.session.completed") {
    await db.collection("plans").set(s.client_reference_id, {
      plan: "pro",
      customer: s.customer,
      subscription: s.subscription,
    })
    await db.collection("customers").set(s.customer, { email: s.client_reference_id })
  }
  if (body.type === "customer.subscription.deleted") {
    const payer = await db.collection("customers").get(s.customer)
    if (payer)
      await db.collection("plans").set(payer.data.email, { plan: "free", customer: s.customer })
  }
  return { ok: true }
}
```

```js
// functions/cancel.js: asks Stripe only; the webhook moves the plan to free
export default async (input, { caller, db, secrets }) => {
  if (caller === null) throw new Error("sign in to cancel")
  const plan = await db.collection("plans").get(caller.email)
  if (plan === null || plan.data.plan !== "pro") return { plan: "free" }
  const r = await fetch(`https://api.stripe.com/v1/subscriptions/${plan.data.subscription}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${secrets.STRIPE_KEY}` },
  })
  if (!r.ok) throw new Error((await r.json()).error?.message ?? "Stripe refused the cancel")
  return { plan: "cancelling" }
}
```

1. Deploy, then `set_secret` for `STRIPE_KEY` and give the person its link.
2. In Stripe's dashboard, add a webhook endpoint at `webhook_secret`'s `url` (`/_hook/stripe` on the app's workspace host) for the events you handle. Stripe makes the endpoint's signing secret (`whsec_…`).
3. `set_secret({ app, name: "STRIPE_WHSEC" })`: the person pastes that signing secret. Until then every delivery is a 401.

- OpenBelt checks `Stripe-Signature` with `STRIPE_WHSEC` before the function runs: no, a bad, or a signature more than 300 s old is a 401. `"hosts": []` keeps the signing secret out of every `fetch`.
- Each event `id` runs once: a replay or Stripe's redelivery is answered from the first run. Ids are kept 24 hours and Stripe retries for 3 days, so write plans with `set` (the same result twice), not by counting.
- Only the webhook writes `plans`. Stripe can deliver `customer.subscription.deleted` before its answer to `cancel`'s DELETE arrives: a `cancel` that also wrote the plan would find it changed, and a run that already called Stripe isn't run again, so it fails although the cancel worked. The page watches `plans` and shows Free when the webhook lands. `deploy_app` warns when a function that isn't a webhook reads and writes a collection a webhook writes, around a `fetch` that changes something outside.
- Pages open the Checkout with `location = url` (`window.top.location` inside the OpenBelt frame). A function checks the plan with `await db.collection("plans").get(caller.email)`.

## Testing functions

- **Simulate triggers:** `call_function` with `as: "schedule" | "webhook" | "data" | "later"` (`as: "data"` takes `{ collection, id }`) runs webhook, trigger, and internal functions immediately in live or preview with realistic connection permissions.
- **Test webhook signatures:** `webhook_test({ app, function, body, sign: "good" | "bad" | "none" })` tests real signature verification; for a `"verify": "callback"` webhook, add `key` and it delivers at a signed link as `webhooks.url` makes one (`call_function` with `as: "webhook"` passes no `key`). Both `as` and `webhook_test` (and `webhook_secret`) require app owner or workspace admin (preview functions have real secrets).
- **Test contention:** `call_function` with `inputs: [...]` (2-20 raw JSON objects, do not stringify) fires runs concurrently.
- **Inspect history:** `function_runs({ app, function?, failed?, trace? })` lists runs with trigger, caller, version, attempts, writes, outcome, error `kind`, logs, and `trace` (pass `trace` to see a full `ctx.call` tree).

## Limits

| Category           | Limit                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Concurrency        | 6 runs/workspace, 16/server (`OPENBELT_SANDBOX_TENANT_RUNS`, `OPENBELT_SANDBOX_RUNS`); queues up to 60s (`OPENBELT_SANDBOX_LINE_MS`) before 503 `busy` with `Retry-After`. Up to 8/workspace (16/server) parked waiting on `ctx.call` (`OPENBELT_SANDBOX_TENANT_PARKED`, `OPENBELT_SANDBOX_PARKED`).                                                                                                             |
| Per attempt        | 30s wall time (starts after queueing), 10s CPU time, 200 `db` calls (`list` max 1000), 50 fetches/connection calls/`ctx.call`s (10s per fetch, 10 MB request body, 1 MB response body), 50 console lines.                                                                                                                                                                                                        |
| Per call tree      | 100 total runs (including retries, `call`, and triggers), 2000 `db` calls, 200 fetches/connection calls, max `call` nesting depth 4. Batch items or fan out via `later` for large jobs.                                                                                                                                                                                                                          |
| Payloads & runtime | 100 KB JSON input, 256 KB JSON result (HTTP endpoints: 256 KB request body, 2 MB raw response body, 32 headers). QuickJS interpreter with 128 MB heap (~10x slower than V8 for heavy compute). Web globals (`fetch`, `URL`, `URLSearchParams`, `Request`, `Response`, `Headers`, `crypto` digests/HMAC, `TextEncoder`, `atob`, `Intl`, timers, `structuredClone`); no Node APIs, filesystem, or child processes. |
| Per app            | 50 functions, 10 schedules, 20 webhooks, 20 triggers, 20 secrets (8-4000 chars), 20 network hosts, 10 `uses` connections, 1000 pending `later` runs (separate per preview; cleared on `preview_reset`), 1000 retained run records.                                                                                                                                                                               |
