# Provider catalog playbook

How OpenBelt grows its catalog from dozens of services to thousands, wave by wave, while keeping every entry live-verified and fast to search. Treat this document as a living operating guide: after every wave, record real yield and failure data here, then encode recurring lessons into `scripts/assets/providers/index.ts`, `scripts/check/guard/index.ts`, or `apps/platform/src/`.

## Operating loop

Every wave follows the same five-step loop:

1. **Source candidates** from registries and vendor docs (grouped by auth model and domain).
2. **Run automated intake** (`bun run providers intake <url> --docs <url>`) on every candidate before writing a file.
3. **Commit only verified entries** that pass live discovery, DCR/CIMD/API checks, docs liveness, scope hygiene, and `bun run check`.
4. **Measure and log the wave** (yield rate, failure taxonomy, probe duration, search latency).
5. **Tune the levers** (fix recurring intake/OAuth/guard friction before starting the next wave).

## Wave roadmap

- **Wave 1 (zero-setup public MCPs and APIs):** Official remote MCP servers supporting open dynamic client registration (`dcr`), client metadata documents (`cimd`), or no sign-in (`none`), plus high-value `signIn: "none"` OpenAPI and GraphQL APIs with deterministic live tests. Zero per-workspace OAuth app setup required.
- **Wave 2 (registry harvest + allowlist DCR + minor OAuth client fixes):**
  - Automated batch intake from the Official MCP Registry (`https://registry.modelcontextprotocol.io/v0.1/servers`) and GitHub MCP Registry (`https://api.mcp.github.com/v0.1/servers`) filtered to official vendor `streamable-http` remotes.
  - Vendor outreach to allowlist hosted OpenBelt callbacks on allowlist-gated DCR servers (e.g., Square, Intercom, Gamma, Figma, CircleCI, BrowserStack, Postiz, Post Bridge).
  - Small OAuth-client compatibility improvements surfaced in Wave 1 (for example, stripping punctuation from `client_name` so strict registrars like Calendly accept DCR, and optional `scope` in DCR payloads for servers like Gong).
- **Wave 3 (operator-hosted OAuth apps for non-DCR providers):** A central callback broker on the hosted base domain for non-DCR services that require exact pre-registered redirect URIs (GitHub, Asana, Google Workspace non-restricted scopes, HubSpot, Slack, Microsoft Entra ID with `{tenantid}` issuer normalization), while self-hosted instances fall back to per-workspace `admin` registration.
- **Wave 4 (long-tail automation, 500 to 5,000+ providers):** Scheduled registry ingestion, sharded nightly drift sweeps, automatic 3-strike quarantine for dead upstreams, and catalog UI/bundle transitions below.

## The five intake gates

A candidate enters `apps/platform/providers/` only after passing all five gates:

### Gate 1: Discovery and auth classification

Run:

```sh
bun run providers intake <mcp-or-api-url> --docs <docs-url>
# For OpenAPI or GraphQL APIs:
bun run providers intake <base-url> --kind openapi --spec <spec-url> --docs <docs-url>
bun run providers intake <graphql-url> --kind graphql --docs <docs-url>
```

Rules:

- **Always verify DCR with a live POST** (enabled by default in `intake`). Advertising `registration_endpoint` in `.well-known` metadata is not enough: many servers return HTTP 400 or 403 because they restrict redirect URIs to an internal allowlist.
- **Classify hybrid servers honestly:** If a server has an allowlist-gated `registration_endpoint` AND sets `client_id_metadata_document_supported: true` (such as Vercel), set `"registration": { "kind": "cimd" }` with a `note` saying to connect from a public https workspace address. `bun run providers probe` accepts `"kind": "cimd"` whenever the server advertises CIMD support.
- **Follow canonical endpoints:** Check RFC 9728 protected resource metadata and HTTP 301/302 redirects so the catalog stores the real canonical MCP URL (for example `https://coda.io/apis/mcp` instead of `mcp.coda.io`, `https://api.tally.so/mcp` instead of `mcp.tally.so`, `https://dovetail.com/api/mcp` instead of `mcp.dovetail.com`).
- **PKCE `S256` is mandatory** for OAuth providers (enforced by `oauth-discovery.ts`).

### Gate 2: Docs and endpoint liveness

- `GET <docs>` with `redirect: "manual"` must return `200..399` without bot-challenge blocks (403/405) or redirects to WAF interstitials. Prefer official developer docs domains (`developer.*`, `docs.*`) over help-center portals behind aggressive bot walls.
- Every URL (`url`, `docs`, `issuer`, `api.spec`, `registration.registerAt`, `tokenAt`) must be `https://` on a public host (`scripts/check/guard/index.ts`).
- One server URL maps to one provider file; duplicates are refused by `guard.ts`.

### Gate 3: Safety and scope hygiene

- Default `"level": "read"` unless the service is inherently write or generation focused (like `fal` or `apify`).
- Every scope in `"scopes"` must appear in the server's advertised scopes (when the server lists any) and must not trip `guard.ts`'s write-scope rule under `"level": "read"`.
- If an upstream server only offers a combined read/write scope (such as Todoist) or includes restricted naming tokens in a scope, set `"scopes": []` (so OpenBelt requests the server's challenge scopes) and add a short `note` clarifying that OpenBelt still defaults everyone to read-only.
- For `signIn: "none"` MCP servers, `intake` inspects `tools/list`. List tools in `readOnlyTools` only when the server omits `annotations.readOnlyHint: true`.
- For `signIn: "none"` APIs, verify `readSource` parses cleanly (set `groups` when a spec has over 300 operations) and include a fast, deterministic `api.test` (`tool`, `input`, `expect`).

### Gate 4: Metadata, brand marks, and search quality

- `about` (at most 60 chars) should carry the concrete nouns people and agents search for (`catalogFor()` indexes `id`, `name`, and `about`).
- Follow `GLOSSARY.md` wording across descriptions and notes.
- Group multiple services from one maker under one family folder with a shared `family.json` when they share an issuer or quirks.
- Add verified CC0 Simple Icons single-path SVGs to `apps/platform/src/web/ui/marks.ts` for major brands, or run `bun run providers icons <id>` to bundle the provider's official icon (`<family>/icon.<ext>`, served lazily at `/_catalog/<id>/icon?v=<hash>` with zero startup memory overhead). Always visually verify new icons in both light and dark themes; `scripts/check/guard/index.ts` requires every shipped catalog provider to have an icon (`<= 64 KB`, valid image bytes, no scripts in SVGs).

### Gate 5: Guard, probe, and verify

After writing or editing entries:

```sh
bun run providers icons
bun run providers index
bun run providers probe --concurrency 16 --write
bun run providers stats
bun run check
bun run verify catalog marks
```

Zero drift and zero check issues are required before opening a PR.

## Scaling architecture (hundreds to thousands of providers)

Avoid premature frameworks; cross each threshold only when measurements justify it:

| Catalog size                  | Search (`src/providers.ts`)                                                                           | Probing (`scripts/assets/providers/index.ts`)                                               | Bundle (`providers/index.ts`)                                                           | Admin catalog UI (`settings.ts`)                                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **10 to 150** _(current: 85)_ | Precomputed inverted index + `rareCap = max(3, ceil(N * 0.05))`; `O(1)` `BY_URL` and `BY_ISSUER` maps | Bounded pool (`--concurrency 16`) probes 85 entries in ~9 s                                 | Static JSON ES imports (8.7 KB, 179 lines)                                              | Single server-rendered list with client-side `#find` search                                        |
| **150 to 500**                | Same inverted index (< 0.05 ms p95)                                                                   | Scheduled nightly `--stale 7 --concurrency 16 --json` job                                   | Monitor `tsc` and startup time (~500 entries ~= 600 KB)                                 | Add category/auth filter pills or collapsed family groups                                          |
| **500 to 2,000**              | Same inverted index (benchmarked 0.028 ms p50 / 0.076 ms p95 at 3,000 entries)                        | CI shards (`--shard 1/4`..`4/4 --json`) opening drift reports per failing family            | Emit one compiled JSON array from `bun run providers index` instead of N static imports | Switch `/admin/connections/add` to server-side paged search (`?q=&page=`) to keep HTML under 30 KB |
| **2,000 to 5,000+**           | Add optional `tags` keywords to inverted index                                                        | Track consecutive probe failures; quarantine after 3 straight daily failures before removal | Lazy-loaded catalog chunk or SQLite FTS5 index if bundle passes 2 MB                    | Server-side search + featured default shelf + category facets                                      |

## Wave log and tuning notes

### Wave 1 (2026-11-24)

- **Catalog growth:** 31 -> 85 providers across 77 families (+54 new zero-setup entries, plus fixed `pokeapi` docs URL from 404 `/docs/v2` to 200 `/v2`).
- **Breakdown of the 54 added entries:** 42 open-DCR OAuth MCPs, 3 CIMD OAuth MCPs (`vercel`, `pagerduty`, `dovetail`), 3 `signIn: "none"` MCPs (`microsoft-learn`, `aws-knowledge`, `svelte`), and 6 `signIn: "none"` OpenAPI APIs (`osv`, `open-meteo`, `worldbank`, `crossref`, `clinicaltrials`, `spaceflight-news`).
- **Probe performance:** 85/85 matched live with `--concurrency 16` in ~9 s (0 drifted).
- **Scale benchmark (synthetic 3,000-provider catalog):** 95.8 ms cold decode + index build; `catalogFor()` p50 0.028 ms / p95 0.076 ms (28,672 queries/sec); `providerAt()` p50 0.0007 ms.
- **Rejection taxonomy (~40+ probed candidates rejected or deferred):**
  - _Allowlist-gated DCR without CIMD (8):_ Square, Intercom, Gamma, Figma (403), CircleCI, BrowserStack, Postiz, Post Bridge -> Wave 2 outreach.
  - _No DCR and no CIMD (9):_ Render, Box, Xero, HubSpot, Slack, DocuSign, Front, Chargebee, Smartsheet -> Wave 3 operator OAuth broker.
  - _OAuth client metadata friction (2):_ Calendly (rejects parentheses/dots in `client_name`, accepts plain `"OpenBelt"`), Gong (requires `scope` in DCR payload) -> Wave 2 `oauth-client.ts` tuning.
  - _Token-only, WAF-blocked, broken metadata, stdio-only, or per-account URLs (20+):_ Pipedrive, Freshdesk, HCP Terraform, QuickBooks/Intuit (403), Airbyte (403), dbt Cloud (AS metadata 400), Shopify/Gumroad/Craft/Next.js (404), Snyk/Docker/MongoDB/Bitbucket (local stdio only), Snowflake/Databricks (per-account host), Federal Register/SEC/Discogs (docs WAF/403).
- **Icon coverage:** 85/85 (50 CC0 Simple Icons brand marks in `src/marks.ts` + 35 bundled per-provider icon files served at `/_catalog/<id>/icon?v=<hash>`), enforced by `scripts/check/guard/index.ts`.
- **Lessons encoded in this wave:**
  1. Added `bun run providers intake` with live DCR `POST` verification so allowlist-gated DCR servers are caught immediately.
  2. Updated `scripts/assets/providers/index.ts` `probe()` so `"registration": { "kind": "cimd" }` is valid whenever `client_id_metadata_document_supported` is true, even if an allowlisted `registration_endpoint` is also advertised.
  3. Replaced unbounded `Promise.all` in `probe` with `--concurrency`, `--shard`, `--stale`, and `--json`, and added `bun run providers stats`.
  4. Replaced linear per-call tokenization and the fixed `<= 3` frequency cutoff in `catalogFor()` with a precomputed inverted index and a `max(3, ceil(N * 0.05))` rarity cap, plus `O(1)` `providerAt()` maps.
  5. Added bundled per-provider icon files (`<family>/icon.<ext>` indexed by hash in `index.ts`, read lazily on `GET /_catalog/<id>/icon`), the `bun run providers icons` fetcher (skipping generic code-host docs domains like `github.com`), `-api` suffix matching in `marks.ts`, and a `guard.ts` rule requiring every catalog provider to ship a valid icon.
