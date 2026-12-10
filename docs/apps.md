---
title: Apps
description: Deploying static web apps, preview environments, openbelt.json configuration, public apps, remixes, and agent skills.
group: Building apps
order: 1
---

# Apps

An OpenBelt app is a folder of static files (HTML, CSS, JavaScript modules, images) served on its own origin with built-in storage, auth, and server functions. What you deploy is what OpenBelt serves: no build step, no bundler, and no TypeScript compilation.

| Surface         | URL                                               | Used by                                                           |
| --------------- | ------------------------------------------------- | ----------------------------------------------------------------- |
| Workspace frame | `https://<workspace>.openbelt.app/a/<app>/<path>` | People opening the app in a browser (the `url` tools return)      |
| App host        | `https://<app>--<workspace>.<domain>/`            | App iframe, `curl`, agent `fetch`, and link preview bots (`host`) |
| Public host     | `https://<app>--<workspace>.openbelt.page/`       | Anyone signed out, when `openbelt.json` declares `public`         |

A browser opening the app host is redirected into the workspace frame, where the address bar follows links, `history.pushState`, and hash changes so copied links open the same view ([In the frame](#in-the-frame)).

## Deploying

```js
deploy_app({
  app: "standup",
  description: "Daily updates and blockers",
  files: [
    { path: "index.html", content: "<!doctype html>..." },
    { path: "logo.png", base64: "iVBORw0..." },
  ],
})
```

- **Full deploy vs patch:** without `edits` or `keep_others`, `files` replaces the whole app (omitted files are removed). Send `{ path, content }` for text or `{ path, base64 }` for binary or byte-exact files. Format HTML, CSS, and JS across multiple lines rather than minifying so `app_files` excerpts and future `edits` match cleanly.
- **Deploy result:** returns the app's `url`, `version`, and `reach` (who can open the URL and who is signed in there). Open pages that load `/sdk.js` reload automatically when a new version goes live.
- **Relative links and cross-app links:** reference local assets relatively (`app.js`, not `/app.js`) so previews serve their own copies. Link to other apps with `appUrl("home")` from `/sdk.js` (stays inside the active preview and opens full-window from the frame).

## Files and names

- **Paths and size limits:** `index.html` is required. Use relative paths (`css/style.css`) with no `..`, no segment starting with `_` (`_db`, `_ws`, `_log`, `_shot`, `_preview` are reserved), and no top-level `a/` folder (`/a/<app>/` serves another app's data). Max 5 MB per file and 64 MB per MCP request (for larger apps, split across calls with `keep_others`). Send large deploys sequentially; concurrent saturation returns 503 `busy` with `Retry-After`.
- Pictures, PDFs, audio and video the app shows as content (photos, receipts, episodes; anything
  over 5 MB) aren't deployed: they go in its files, and documents keep their urls. Copy one at a
  public URL with `file_from_url`, send one from your computer with `file_upload_url` (docs page
  sdk, "Files"); never base64 a file into a tool call. A public app's public host doesn't serve
  uploads (below): what its public page shows is deployed with it, and `deploy_app` takes an
  upload's id for a file's bytes (`{ path: "poster.jpg", file: "<id>" }`), so upload it first;
  or `"files": true` in `public` serves its uploads there.
- **Favicons and mobile:** pages without `<link rel="icon">` use OpenBelt's icon. Use at least 16px font size on `input`, `textarea`, and `select` on phones so iOS Safari does not auto-zoom (avoid `maximum-scale`, which blocks manual zoom). OpenBelt sets `touch-action: manipulation` on `html` to prevent double-tap zoom while keeping pinch zoom; override with `touch-action: none` on custom canvases/maps or `html { touch-action: auto }`.
- **App names:** 1-40 lowercase letters, digits, and single dashes. Because `<app>--<workspace>.<domain>` must fit one 63-character DNS label, long workspace names shorten the allowed app name length. A name becomes yours on the first successful deploy (collisions return a free suggestion like `standup-2`; a refused first deploy leaves the name free). Each app keeps a permanent id so its data stays with it.

## In the frame

The workspace frame and the app page work as one page with zero setup (the app's own host gets the same theme and routes outside the frame):

- **Keys:** the app receives keyboard focus immediately on open, so shortcuts work without clicking.
- **Address and routing:** the address bar syncs with the app, and Back/Forward navigate within it. Use `location.pathname` and `history.pushState` (or hash routes like `#/issue/ENG-12`). Browser requests to extensionless paths (`/issue/ENG-12`) serve the nearest parent `index.html` with an automatic `<base>` tag (unless one is already present) so relative assets and `#` links keep working; `curl` and missing files still return 404. A folder with its own `index.html` asked for without its slash (`/deals/black-friday`) answers `308` to the slash for every client, crawlers included, so a page meant for search is a real file (`deals/black-friday/index.html`).
- **Title:** the tab reflects `document.title`. Put unread counts first: `(3) Inbox`.
- **Theme:** OpenBelt sets `<html data-theme="dark">` or `"light"` before paint (unless the page already sets `data-theme`) and exposes `theme` in `/sdk.js` ([SDK](./sdk.md#theme)). Style dark mode with `:root[data-theme="dark"] { color-scheme: dark; ... }` rather than relying solely on `prefers-color-scheme` (Chrome keeps `prefers-color-scheme` tied to the OS setting).

## Preview environments

Test changes in a preview environment before touching a live app with real data: name it after the change, seed from live if needed, include every app the change touches, verify with `check_app`, then promote them together.

> [!NOTE]
> Preview environments are isolated from live data. `promote_app` promotes code only and never copies preview data to live.

```js
deploy_app({ app: "bugbash", preview: "triage", seed: "live", note: "Duplicate status", files: [...] })
// -> { live: false, env: "triage", previewUrl: "https://bugbash--acme.openbelt.app/_preview/triage/", seeded: { docs: 10, capped: false } }
deploy_app({ app: "home", preview: "triage", keep_others: true }) // home as it is, or changed
check_app({ app: "bugbash", preview: "triage", steps: [...] })
promote_app({ apps: ["bugbash", "home"], env: "triage" })
```

- **Isolated data:** each app runs at `/_preview/<env>/` over that environment's own data (starts empty; `seed: "live"` copies the newest 5000 live documents once).
- **Multi-app previews:** apps in the same preview share preview data through `db.app(...)` under their preview `openbelt.json`. Apps not in the preview are read live and refuse writes (403); deploy them in with `keep_others: true` and no files (only an app's owner can deploy it; ask the owner named in `app_info` if needed). Inside a page, `import { env } from "/sdk.js"` returns `"triage"` (or `null` on live).
- **Iterative fixes:** patches without `base_version` build on the app's current version in that preview. `collection_list`, `collection_changes`, `collection_add`, `collection_update`, `collection_delete`, and `check_app` all take `preview: "triage"` (`preview: true` is refused).
- **Check isolation:** `check_app` only reaches the checked app and other apps in the same preview. On live, `db.app()` calls to other apps are refused during checks.
- **Promoting and rolling back:** `promote_app({ apps, env })` promotes every listed app atomically and reloads open pages. If live changed since you branched, promote refuses naming who changed it and when; deploy into the preview again with `keep_others: true` to merge, re-check, and promote. Roll back with `promote_app({ app, version })` (`app_info` lists the last 20 versions, and every result includes `previous`).
- **Lifecycle:** `app_info` lists active previews (`note`, other apps, `lastWrite`, `by`). Deploying into a preview containing someone else's app warns you. `preview_reset({ env })` clears preview data (`app` for one app). Previews expire after 7 days with no deploys or writes.

## More on environments

- Preview names are 1-40 lowercase letters, digits, and dashes (not `live`), created on first deploy. Preview data supports the full SDK and its own realtime socket. `seeded` reports how many documents were copied and whether `capped` was reached.
- A deploy's `previous` field is the prior version in that environment (`null` when newly added).
- If any app fails to switch during `promote_app`, already-switched apps roll back. Merging newer live changes into a preview refuses with a diff if both edited the same file.
- `preview_reset` keeps deployed versions and reloads open preview pages. Expired previews delete their data too. Unknown preview URLs return 404, never live data.
- Apps have no separate gate of their own: whoever reaches the app's host can open it (reported in `reach` on deploy and promote).

## Changing an existing app

1. Read the live version first with `app_files({ app: "standup" })` (returns files and `version`, e.g. `"3f2a9c1e0b7d"`). For large files, fetch excerpts with `paths`, `around` + `context`, or `lines: "40-80"`.
2. Send targeted `edits` against that `base_version`. Each `find` string must match the file verbatim and occur once. Send whole `files` only for new files or full rewrites:

```js
deploy_app({
  app: "standup",
  base_version: "3f2a9c1e0b7d",
  preview: "standup-fix",
  edits: [
    { path: "app.js", find: "const title = 'Standup'", replace: "const title = 'Daily standup'" },
  ],
  files: [{ path: "search.js", content: "..." }],
  delete: ["old.css"],
})
```

- **Sequential edits:** edits apply in order on text files only. If any `find` matches zero or multiple times, nothing deploys and the error lists closest lines or every match's line numbers.
- **Patch mode:** `edits` and `keep_others: true` preserve untouched files; `delete` removes paths.
- **Diff review:** the result's `diff` summarizes changes (truncated past 4 KB with an `app_diff` call for the rest; lines past 400 chars show a window marked `⟪… N chars⟫`, do not copy that marker into `find`). `changed` lists paths differing from `base_version`.
- **Conflict protection (`base_version`):** defaults to the preview's current version when deploying to a preview. If someone else updated live concurrently, their changes to other files are kept; deploy refuses only on overlapping files (or any file for a full deploy), returning who deployed when and a diff. Re-read `app_files`, re-apply, and deploy with the new version.

## More on reading and patching

- Without `base_version`, nothing is checked: a patch applies on live and a full deploy replaces live. Patches also refuse if live modified a file your base preview already changed.
- `app_files` accepts `version` and `paths`. Binary files return as `base64`. Past about 400 KB in one call, remaining files are marked `omitted` (request them by `paths`). Excerpts include `lineCount` (`context` defaults to 10) and omit non-matching files.
- Failed edits also report whitespace-only matches, split lines, and when a new file belongs in `files`.
- `app_diff({ app, from, to, paths?, offset? })` pages through diffs between any two kept versions in 16 KB chunks (`next` is the next `offset`, or `null`).

## Versions

A version is the immutable set of files produced by a deploy. Files are content-addressed, so redeploys upload only changed bytes (`uploaded`), and identical file sets produce identical version ids. Switching live is atomic: a refused deploy leaves the previous version serving. `promote_app` returns `{ promoted: [{ app, url, version, previous }] }` with `reach`. `app_info` lists the last 20 versions newest first (`version`, `kind`, `by`, `deployedAt`, `promotedAt`, `files`). Older versions are pruned while the live version and any version running in a preview are always kept.

## openbelt.json

Add an optional `openbelt.json` at the app root to declare collections, access rules, server functions, connections, AI, desktop capabilities, or public access.

A lunch voting app where other apps can add votes, limited to one vote per person per day:

<!-- example: lunch -->

```json
{
  "title": "Lunch Votes",
  "description": "Lunch votes, one per person per day",
  "collections": { "votes": "one doc per person per day, id <day>:<email>: { day, place }" },
  "writable": ["votes"],
  "rules": {
    "votes": {
      "read": "anyone",
      "create": "signedIn && id == newDoc.data.day + ':' + me",
      "update": "doc.author == me && newDoc.data.day == doc.data.day",
      "delete": "doc.author == me"
    }
  }
}
```

### Reference

| Field                               | Purpose                                                                                                                                                                                                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `title`                             | Human-readable display name (up to 60 chars, one line) shown in Apps, header, installed apps, and link previews. Defaults to the URL slug.                                                                                                                                                                         |
| `description`                       | One-line summary shown in `search`, Apps, and `db.apps()` (wins over `deploy_app`'s `description`).                                                                                                                                                                                                                |
| `collections`                       | Documents what each collection stores (`about`), or `{ description, schema }` to validate every write against a JSON Schema. Supports prefix wildcards (`"v_*"`).                                                                                                                                                  |
| `writable`                          | Collections other apps' pages may write via `db.app()`. Without it, only this app's pages can write.                                                                                                                                                                                                               |
| `rules`                             | Per-collection `read`, `create`, `update`, and `delete` rules enforced on every `/_db` call ([Access rules](./rules.md)). Supports prefix wildcards (`"v_*"`).                                                                                                                                                     |
| `aggregates`                        | Up to 16 maintained `count` or `sumInteger` totals read via [`db.aggregate(name)`](./sdk.md#aggregates-dbaggregate).                                                                                                                                                                                               |
| `tools`                             | Workspace connection tools pages may call with `tools.call`, bound to `"viewer"` or `"workspace"` (up to 100; [SDK](./sdk.md#connections-toolscall)). Unservable bindings warn on deploy.                                                                                                                          |
| `functions`                         | Server functions (`functions/<name>.js`): one-line description or `{ description, kind?, internal?, http?, input?, output? }` ([Functions](./functions.md)). Functions with `"http": true` serve custom HTTP endpoints at `/_http/<name>`.                                                                         |
| `schedules`, `webhooks`, `triggers` | Automated function invocations ([Functions](./functions.md#schedules-webhooks-triggers-and-later-runs-nobody-calls)).                                                                                                                                                                                              |
| `network`, `secrets`, `uses`        | Outbound hosts, secret placeholders, and workspace connections granted to functions ([Functions](./functions.md#secrets-network-and-connections)).                                                                                                                                                                 |
| `public`                            | Publishes the app signed-out on `<app>--<workspace>.<public host>` with an explicit allowlist of collections and functions ([Public apps](#public-apps-anyone-opens-them-on-the-public-host)).                                                                                                                     |
| `ai`                                | Enables built-in AI inference (`true` or `{ "webSearch": true }`) for browser `ai` and server `ctx.ai` ([AI](./ai.md)).                                                                                                                                                                                            |
| `card`                              | Unfurl card privacy: `"private"` (default: workspace card only) or `"public"` (shows `title`, `description`, and screenshot; [Link previews](#link-previews)).                                                                                                                                                     |
| `color`                             | Hex color (`"#2563eb"`) for the app tile, link preview card, and Today tint. Falls back to `<meta name="theme-color">`, screenshot dominant color, or deterministic palette.                                                                                                                                       |
| `icon`                              | Any [Lucide icon](https://lucide.dev/icons) name (`"scissors"`, `"calendar-days"`). Without it, tiles show the first letter and `deploy_app` warns.                                                                                                                                                                |
| `category`                          | Category on the Apps page: one of `"productivity"`, `"business"`, `"finance"`, `"communication"`, `"data"`, `"creative"`, `"websites"`, `"developer"`, `"personal"`, `"games"`. Manual pins on the App page override it; an omitted or unrecognized string category warns and falls back to the server classifier. |
| `tags`                              | Up to 8 short lowercase search tags (such as `["video", "3d"]`) that power search invisibly without cluttering app cards.                                                                                                                                                                                          |
| `desktop`                           | Optional OpenBelt Desktop capabilities (`floating`, `tray`, `menuBar`, `startAtLogin`, `shortcuts`, `notify`, `capture`, `clipboard`, `width`, `height`, `titleBar`). Ignored in regular browsers ([SDK](./sdk.md#desktop)).                                                                                       |

- **Collection schemas, indexes, and search:** pass `{ "description": "...", "schema": { ... }, "indexes": [...], "search": [...] }` to validate writes from pages, agents, and functions (refuses invalid writes with 400 `invalid` naming failing fields; existing documents are not re-checked). Supports the same JSON Schema subset as functions ([Input and output schemas](./functions.md#input-and-output-schemas)): `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `anyOf`, `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, `description` (not `pattern` or `format`). `app_info` renders it as a TypeScript type (`holds`). `indexes` declares up to 8 field-path tuples (such as `[["status", "-createdAt"]]`, prefix `-` for descending, up to 4 fields each) for filtered and sorted `list({ where, orderBy })` queries; `search` declares up to 8 text field paths (such as `["title", "body"]`) for BM25-ranked `list({ search })` full-text search. OpenBelt builds indexes and search tables lazily on first query and prunes removed ones on deploy; wildcard keys (`"v_*"`) cannot declare `indexes` or `search`.
- **Desktop options:** use `"menuBar": { "path": "/menubar.html", "width": 340, "height": 380 }` (width 200-800, height 140-900) for a background-alive HTML popover, or `"tray": true` for an OS dropdown menu (setting both is refused). `shortcuts` takes 1-4 modifier+key accelerators (`"Alt+Shift+J"`, `"CommandOrControl+Shift+K"`). `width` and `height` are 120-3840 (height up to 2160). On macOS, `"titleBar"` defaults to a seamless 34px draggable bar (`"default"`); set `"titleBar": "hidden"` for full-bleed floating traffic lights. OpenBelt Desktop prompts with a native permission sheet pinned to `x-openbelt-version`.
- **Validation and rollback safety:** invalid `openbelt.json` refuses the deploy with the expected shape. If OpenBelt itself rolls back to an older server version that encounters unknown keys, it skips them and stops serving `functions/`. If a known key has an unreadable shape, page data reads/writes return 403 (`rule: "openbelt.json"`, details in `app_logs` and `app_info.unreadable`), functions stop running (calls 404, webhooks 503, schedules skip, triggers/later pause), and deploys that keep the unreadable file (`keep_others`) are refused until you deploy a fixed `openbelt.json`.

<!-- generated:openbelt-json-limits:start -->

Limits from `packages/model/src/config.ts` (`CONFIG_LIMITS`): `title`: 60, `description`: 300, `collection`: 500, `indexesPerCollection`: 8, `indexFields`: 4, `searchFields`: 8, `tools`: 100, `functions`: 50, `function`: 500, `schedules`: 10, `webhooks`: 20, `triggers`: 20, `secrets`: 20, `network`: 20, `uses`: 10.

<!-- generated:openbelt-json-limits:end -->

### Link previews

Links pasted into Slack, iMessage, X, LinkedIn, Discord, or WhatsApp unfurl into a 1200x630 card generated a few seconds after deploy (served signed-out at `/_og.png` on the app host):

- By default (`"card": "private"`), previews show only the workspace card ("An app in `<workspace>`") with no app details.
- With `"card": "public"` (or on a public app's public host), previews show the app's title, description, and screenshot in the app's color. Over-saturated colors are toned down on the card (OKLCH chroma capped at 0.12), and a version keeps its initial card color unless you set `color`.

### An app without rules

A trip app where other apps can add expenses:

<!-- example: trip -->

```json
{
  "description": "Split the offsite's costs",
  "collections": {
    "expenses": "one doc per expense: { payer, cents, for: [names], title }",
    "members": "one doc per person on the trip, id = their email: { name }"
  },
  "writable": ["expenses"]
}
```

Collection descriptions are the contract other apps build on; keep them accurate when schemas change. See [Using another app's data](./sdk.md#using-another-apps-data).

## Public apps: anyone opens them on the public host

Add `"public"` to `openbelt.json` to make an app reachable by anyone without signing in at `<app>--<workspace>.<public host>` (for example `https://game--acme.openbelt.page/`, configured via `OPENBELT_PUBLIC_HOST`). Owners can also toggle public access and per-collection/per-function permissions from the app header menu (Share -> Public), which deploys a new version updating only `public`.

```json
{
  "public": {
    "collections": { "scores": ["read", "create"], "posts": ["read"] },
    "functions": { "play": { "secrets": [], "uses": [] } }
  },
  "collections": {
    "scores": "one doc per game played: { name, score }",
    "posts": "the team's notes about the game: { text }"
  },
  "functions": { "play": "scores a move. input: { moves }; returns { score }" },
  "rules": {
    "scores": { "read": "anyone", "create": "anyone", "update": "nobody", "delete": "nobody" },
    "posts": {
      "read": "anyone",
      "create": "signedIn",
      "update": "doc.author == me",
      "delete": "doc.author == me"
    }
  }
}
```

- **Static files are public:** every page, script, and image is served except `openbelt.json`, `skills/`, and `functions/`. `"public": {}` publishes static files with no data or functions.
- **Collection allowlist + rules:** `public.collections` lists allowed ops (`"read"`, `"create"`, `"update"`, `"delete"`). Unlisted collections or ops return 403 (`rule: openbelt.json "public"`). Listed ops must also pass collection `rules` for a signed-out visitor (`me` is `null`, `signedIn` is `false`). Write-only collections (without `"read"`) return only `id` and `seq`, never document data. Aggregates require `"read"` on the source collection.
- **Function allowlist:** `public.functions` lists callable functions (including `"http": true` endpoints at `/_http/<name>`) with the exact `secrets` and `uses` allowed on the public host (`[]` for none). Calls run with `ctx.caller === null`, propagate the same secret/connection cap to `ctx.call`, `ctx.later`, and triggers (evaluated against the live `public` block when deferred runs start; public-write triggers get no secrets or connections), and reject connections requiring user tokens. Rules do not guard functions, so validate inputs; documents read in public functions mask member emails as opaque ids.
- **Public realtime:** `"realtime": true` in `public` lets anonymous visitors on the public host use `realtime.presence` and `realtime.broadcast` / `realtime.send` ([SDK](./sdk.md#presence-and-broadcast-realtime)). Off by default; public rooms are isolated from workspace rooms, stamp `email` and `name` as `null` (opaque connection ids only), and cap messages at 1 KB.
- **OpenBelt bar:** browsers load the page inside a frame with OpenBelt's top bar (app name, Remix, Copy link). The bar appends `_framed=1`, which the page strips before scripts run so `location` matches the opened URL. Set `"bar": false` in `public` to remove the bar. `fetch`, `curl`, and link previews always get the bare page.
- **Anonymous visitors and privacy:** no sign-in or session cookies exist on the public host (`db.me()` is `null`, writes have author `"anonymous"`). Member authors appear as stable per-app opaque ids (`"author": "member-3f9a…"`, `"authorName": "a member"`). Keep emails out of document data and document ids in public collections.
- **Blocked surfaces:** `/mcp`, sign-in, settings, `db.app()`, previews, `/_log`, and uploads (unless `"files": true`, read-only) all return 404 on the public host. Previews are never public; removing `public` or leaving a trial unclaimed unpublishes the app.
- **Verification:** run `check_app({ app, public: true })` to verify as a signed-out visitor and catch missing assets or blocked calls.
- **CDN and limits:** behind a CDN, static files, `/sdk.js`, and barred pages cache up to 1 minute and purge immediately on deploy (`"bar": false` pages, data, and functions always hit the platform). Public rate limits: `OPENBELT_PUBLIC_APP_WRITES_PER_MINUTE` (default 6000) writes/functions/queries per app per minute, capped per client address at `OPENBELT_PUBLIC_ADDRESS_SHARE`% (default 2% = 120; refused requests do not count; watched queries recover automatically on `rate_limited`), and public writes stop at `OPENBELT_PUBLIC_DATA_SHARE`% (default 50%, HTTP 507) of the app data cap.
- **DNS label length:** `<app>--<workspace>` must fit 63 characters (deploy or workspace rename refuses otherwise; renames redirect the old public host with 308). `deploy_app` and `app_info` return a `public` summary with URL and exposed operations.

## Installable apps and notifications

- **Manifest:** put `manifest.webmanifest` at the app's root and link it from your pages (`<link rel="manifest" href="manifest.webmanifest">`). It's served as `application/manifest+json`.
- **Members install from the workspace:** the app's side panel -> **Devices** -> **This browser** (**This phone**) installs it from its own origin (`<app>--<workspace>`), private apps included. OpenBelt's manifest there takes your names, description, icons (paths read from the app's root), display, orientation, colours, language and direction. Its id and scope stay `/`, and your start page opens through `/_app` (`today.html` becomes `/_app?to=%2Ftoday.html`), so the installed app opens on its own host, outside the frame. Icons must be paths in the app or `https:` URLs; when none is, OpenBelt's icons are used. A manifest over 64 KB, or with a field of another type (a number for `name`), is ignored: the app gets the one OpenBelt makes from `openbelt.json` (`title`, `icon`, `color`).
- **Anyone installs from the public host:** the OpenBelt bar takes your page's manifest link, so Chrome offers the install, and your page in the bar's frame gets the `beforeinstallprompt` event for its own Install button. The installed app opens under the bar; `"bar": false` in `public` removes it.
- **Service worker:** register `sw.js` from the root (scope `/`) and answer from the network first, from the cache only offline. A cache-first worker keeps serving the old version after a deploy: two reloads still showed it. Leave OpenBelt's paths (`/_…`) and other origins to the network, except `/_app`: the installed app opens there, so offline the worker answers it with the page its `to` names, or the app launches to the browser's offline page.

```js
// sw.js
self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url)

  if (event.request.method !== "GET" || url.origin !== location.origin) return

  if (url.pathname === "/_app") {
    const page = url.searchParams.get("to") ?? "/"

    event.respondWith(fetch(event.request).catch(() => caches.match(page, { ignoreSearch: true })))

    return
  }

  if (url.pathname.startsWith("/_")) return

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone()

        if (response.ok) caches.open("app").then((cache) => cache.put(event.request, copy))

        return response
      })
      .catch(() => caches.match(event.request)),
  )
})
```

- **Notifications to members:** a function calls `notify(to, { title, body, path })` ([Functions](./functions.md)). Each member allows the app once; OpenBelt's own worker on the workspace host shows the notification, and a tap opens `/a/<app>/<path>`. Your `sw.js` needs no push code. On iPhone and iPad (iOS 16.4+), members install the workspace to the Home Screen first ([Users & auth](./viewers.md)).
- **Not supported:** notifications to people outside the workspace, such as public visitors. `notify` refuses an outside email, and a function can't sign Web Push itself.

## Remix: an app made from another, as your own

Anyone who can open an app (workspace members for workspace apps, or any signed-in user for public apps) can remix it into a new live app in their own workspace. **Public means remixable, code included**; there is no opt-out.

- **How:** open the app name menu -> Remix (or the public OpenBelt bar), or call `remix_app({ app })` (pass `workspace` for a public app in another workspace, e.g. `remix_app({ app: "game", workspace: "acme" })`).
- **Name and privacy:** defaults to `<app>-remix` (or `as`, with free suggestions like `potluck-remix-2` on collision). New remixes start **Private** (owner and admins only) so copied data is never exposed accidentally; share from the app panel when ready.
- **What copies:** live files (pages, `functions/`, `skills/`, and `openbelt.json` minus `public`) and every readable document in order (member remixes keep document authors; public remixes include only publicly readable docs with author `"anonymous"`). Subject to standard app size caps (`OPENBELT_VERSIONS_APP_MB`, 256 MB; `OPENBELT_DATA_APP_MB`, 1 GB).
- **What never copies:** secret values, connections, stored files, version history, logs, and stats. `remix_app`'s `needs` lists secrets the owner must configure with `set_secret` ([Functions](./functions.md)).
- **Attribution and key scan:** both apps link to each other in their panels (visible remixes only). Make public scans files for hardcoded API keys or tokens before publishing (not run on deploys that already include `public`; keep keys in secrets).

## Skills

A skill packages agent instructions (`SKILL.md` plus referenced files) in the [Agent Skills](https://agentskills.io/specification) format under `skills/<name>/`:

```
skills/file-expense/SKILL.md
skills/file-expense/references/policy.md
```

```markdown
---
name: file-expense
description: "File an expense in the expenses app: who paid, how much, for whom. Use for a reimbursement, a receipt or splitting a bill."
---

# File an expense

Read [the policy](references/policy.md) first, then add one document to expenses.
```

- **Validation:** every folder under `skills/` needs a `SKILL.md` with YAML frontmatter whose `name` matches the folder (1-64 lowercase letters, digits, single dashes; cannot match the app's own name) and a `description` (up to 1024 chars; quote if it contains `: `). Optional fields: `license`, `compatibility`, `metadata`, `allowed-tools`. Max 512 files and 16 MiB per skill; `skills/` may contain only skill folders.
- **Auto-generated app skill:** OpenBelt generates `skill://<app>/SKILL.md` per live version describing the app, collections/rules, functions/signatures, and custom skills. Ship your own skills only for workflows, valid values, and policies OpenBelt cannot infer. Preview skills are not served until promoted.
- **Discovery:** MCP clients supporting `io.modelcontextprotocol/skills` use `skills/list` (20 newest apps + all custom skills), `skills/get`, and `resources/read` (with SHA-256 and size per file). Other clients call the `skills` tool (`skills()` to list, `skills({ uri })` to read). `app_info` lists skills, `search` indexes them, and the app host serves the files statically.

## The workspace's home page

`<workspace>.<domain>/` is **Apps**, the workspace home page.

### Tabs, search, and sorting

- **Tabs:** All, Yours (`/?mine=1`, shown when you own some but not all visible apps), and Starters (`/?tab=starters`). Clicking a starter opens its detail page (`/?tab=starters&starter=<name>`) with preview, data, skills/functions, and Add (`starter_add` for agents; [MCP](./mcp.md)).
- **All view:** highlights New (horizontal strip when the workspace has more than five apps) and Jump back in (five-card mosaic of your recently opened apps, tracked per user for 90 days without waking apps) above the All apps grid and Starter apps rail.
- **Search and sort:** searches name, description, functions, collections, and owner with prefix/typo tolerance (e.g. `expen`, `paino`, `timeoff`), answered directly by the workspace without waking apps (60 per page, Show more for next 60). Sorting by Name or Newest adds a Recently updated strip (last 7 days).
- **App cards and info page:** click a card's preview to open the app directly (`/a/<app>`); click its title row underneath to open its info page (`/_apps/<app>`) for details, copyable link, category/tag editing, Change, and Delete (owner/admins only; permanently deletes versions, data, files, runs, logs, previews, and connection grants; `app_delete` / `openbelt app delete <app> --confirm <app>`).
- **Empty workspace:** displays a copyable agent prompt and a one-line Claude Code connect command (on plain HTTP under email sign-in, uses the base host `http://localhost:<port>/mcp`).
- **Navigation and chrome:** sidebar footer opens `/settings` (agents, tokens, and admin People/Groups/Events; [Connections](./connections.md#your-settings)) and theme (System/Light/Dark). Cmd+B / Ctrl+B collapses the sidebar; on phones it becomes a drawer.

### App frame and side panel

- Opening an app loads `/a/<app>` in a rounded frame following your Light/Dark/System theme (within iPhone safe areas). Click Back to return to Apps; click the app name for Fullscreen (app host without frame) or Copy link.
- The right side panel (`/a/<app>/_panel`) shows **Devices** (browser and OpenBelt Desktop installs), **Notifications**, **Auto-update** (per-account toggle: off shows an **Update available** toast with **Later** and **Reload** instead of auto-reloading on deploy), and **About**.
- Owners and admins also see **Access** (Private, Workspace, or Public; Private hides the app and refuses all access for non-owners), **Stats**, **History** (click any of the last 20 versions to preview in an isolated `history-…` preview with Make live and Undo), **Data**, and **Logs**.

### Usage stats

Stats track 7, 30, and 90 UTC days of live browser opens (unique people, page opens, function runs/failures, daily chart, top openers, and public visitors/referrers). Agent calls, `check_app`, previews, static assets, and link bots are excluded. Public visitors are counted once per UTC day with a cookieless daily hash. `app_info.usage` exposes 7-day, 30-day, and last-opened counts to agents.

### App screenshots

OpenBelt captures the top 1280x800 of each live page at 1.5x (1920x1200) in both light and dark modes (served at `/a/<app>/_shot` and `/a/<app>/_shot?theme=dark`, or via MCP `app_picture({ app, theme })`). Captures run read-only and signed-out 10-15 seconds after deploy and at most every 5 minutes on live data changes (so pages requiring sign-in to render anything appear empty). Style dark mode with `:root[data-theme="dark"]`, `@media (prefers-color-scheme)`, `theme.watch`, or a `matchMedia` listener so dark screenshots render distinctly.

## Workspaces

Each workspace has its own host (`<workspace>.<domain>`), tokens, and apps (`<app>--<workspace>.<domain>`). Workspaces are fully isolated: two workspaces can both have a `standup` app without seeing each other. Inside a workspace, apps share visibility and can read each other's data via `db.app()`, while separate app origins prevent one app from spoofing writes as another. Legacy `/a/<app>/...` links open the app in the workspace frame.
