---
title: Debugging
description: Verify apps in a headless browser with check_app, inspect browser errors in app_logs, and trace requests end to end.
group: Building apps
order: 7
---

# Debugging

Verify every app change in a real headless browser with `check_app` before promoting it to live. When something breaks for a user in production, inspect `app_logs` and follow the request's `trace` id.

## Check your work

Standard loop: deploy (`preview`) -> `check_app` with steps -> `app_logs` for browser errors -> patch -> `promote_app`.

<!-- example: standup-check -->

```
check_app({ app: "standup", preview: "standup-fix", width: 390, steps: [
  { action: "fill", selector: "#name", value: "Ada" },
  { action: "select", selector: "#mood", value: "Happy" },
  { action: "click", selector: "text=Post" },
  { action: "expect", selector: ".post", count: 1 },
  { action: "expect", selector: ".post .mood", text: "Happy" }
]})
```

`check_app` opens the page in a fresh headless Chromium browser (through Playwright) and returns each step's outcome, `errors` (uncaught errors and rejections with stacks), `console` errors and warnings, `failedRequests` (a `get(id)` miss is not one), `dialogs`, `title`, visible `text`, and `controls` (buttons, links, and fields with values and options). Stack locations map to deployed files (`app.js:12:5`, `index.html:1:345`).

### Step actions (up to 40 per call)

| Action             | Parameters & behavior                                                                                                                                                                                                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `click`, `hover`   | Click or hover the first visible match. Hover-revealed controls (`li:hover .del`) are hovered into view first.                                                                                                                                                                                                   |
| `fill`             | Sets any input value (including date `"2026-10-26"`, time `"09:30"`, color `"#ff8800"`), fires `input` and `change` without keystrokes, reads back, and fails if the value does not match.                                                                                                                       |
| `type`             | Clicks the field and types `value` key by key after existing text. Use when key handlers or autocomplete matter.                                                                                                                                                                                                 |
| `select`           | Selects a `<select>` option by value, else label, and fires `change`.                                                                                                                                                                                                                                            |
| `check`, `uncheck` | Toggles a checkbox or radio (or its label).                                                                                                                                                                                                                                                                      |
| `drag`             | Drags `selector` onto `to`, grabbing outside inner controls. Follow with `expect` (warns if nothing moved in the DOM).                                                                                                                                                                                           |
| `scroll`           | Scrolls `selector` into view, or `value`: `"top"` / `"bottom"`.                                                                                                                                                                                                                                                  |
| `press`            | Presses `value` (`"Enter"`, `"Tab"`, `"Escape"`, arrow key, character, or chord like `"Shift+Enter"`, `"Control+a"`).                                                                                                                                                                                            |
| `wait`             | Waits for `selector` (`state`: `visible` default, `hidden`, `attached`, `detached`), `ms`, or `assert`.                                                                                                                                                                                                          |
| `goto`             | Navigates to `value` (a path in this app, or another app in the same preview).                                                                                                                                                                                                                                   |
| `upload`           | Picks synthetic files for `<input type=file>` at `selector` (even hidden inputs). `value` is comma-separated names (real images for `.png`/`.jpg`/`.webp`/`.gif`, one-page `.pdf`, text for `.txt`/`.csv`/`.md`, else random bytes; `"deck.pdf:20MB"` up to 200MB tests size limits).                            |
| `expect`           | Asserts `text` (exact), `textIncludes`, `value`, `count` (`0` for none), `visible`, `checked`, or `attr: { name, value }`, retrying up to `ms` (default 3000). With `status` and no selector, asserts the last data request status (`403` for a rule denial; expected 4xx replies stay out of `failedRequests`). |
| `eval`             | Runs async JS `script` in the page and logs its JSON result. Single expressions (`document.title`) return directly. Throws fail the step (including SDK `status` and `rule`).                                                                                                                                    |

- **Selectors:** standard CSS (`:has()`, `:nth-child()`), `text=Label` (`text="Save"` for exact), and Playwright forms (`li:has-text("Milk") .del`, `:text-is()`, `>>` chaining like `#list >> text=Milk >> nth=0`, `role=button[name="Save"]`, `label=Email`, `placeholder=Search`). Invalid CSS fails before the check starts.
- **Hidden targets:** a hidden control fails explaining why (closed menu or `<dialog>`, `display: none`) and what to open first.
- **Inline assertions and `notes`:** any step accepts `assert` (a JS expression checked until `ms`). `check_app` normalizes common aliases (`timeout` -> `ms`, `waitFor` -> `wait`, `contains` -> `textIncludes`) and reports ignored fields in `notes`. Text assertions search the full element (only diagnostic excerpts truncate).
- **Failure handling:** stops at the first failure, except in a preview or `readonly: true` check where failed `expect` steps continue up to 3 failures so one call shows every mismatch.
- **Preview vs live (`readonly: true`):** preview data is isolated test data that persists across checks until `preview_reset`. On live data, pass `readonly: true`: writes (including from popups) and mutating functions (writes, `later`, non-GET/HEAD fetches, non-read-only connection tools) return 423 (`blocked`) with nothing saved. Rules do not run under `readonly: true`; test rules in a preview.
- **Cross-app isolation:** a check reaches only the target app and other apps deployed in the same preview that you may open. Any other `db.app(other)` call returns 403 `not_allowed`. Deploy both apps into one preview (`deploy_app({ app: "<other>", preview: "<env>", keep_others: true, seed: "live" })` by its owner) to test cross-app flows; use `goto` to `/a/<other>/_preview/<env>/`.
- **Fresh browser and `people`:** every check starts signed out with empty cookies and storage (service workers are disabled; `alert`/`confirm`/`prompt` auto-accept and log in `dialogs`). Pass `people` in a preview to test signed-in multi-user flows ([Test as several people](./viewers.md#test-as-several-people)). Use `screenshot: true` for a JPEG image and `width: 390` for phone layout. Checks time out 30 seconds after launch (plus 10 seconds per extra person).
- **Logs and traces (`app_logs`):** records deploys, promotions, writes, 404s, and automatic browser errors (`browser error on <page>: <message> (<file:line>) (<browser>, version <v>, live|preview <env>)`; `check_app` errors are marked `check`). Every tool result except `docs` includes a `trace`; pass it to `app_logs` to see only that call. Browsers receive the injected error reporter automatically; `curl` and `app_files` receive deployed files unchanged.
- **Inspecting state and data:**
  - `app_info`: live version, files, last 20 versions (`version`, `deployedAt`, `promotedAt`, `by`, `kind`), collections (`about`, `docs`, `lastWrite`, `writable`, `sample`), and active preview environments.
  - `collection_changes`: changes since a `cursor` (`wait` holds up to 50 seconds).
  - `collection_list`, `collection_add`, `collection_update`, `collection_delete`: read and mutate live or `preview` data. Owners and admins bypass rules unless `as` is set (`as: "alice"` in a preview writes as that test person); other members are judged by rules ([Access rules](./rules.md#mcp-writes)). `collection_list` pages with `cursor` (default 50, max 200 or about 100 KB). `collection_delete` with `all: true` clears a collection. `collection_add` and `collection_update` accept atomic `docs: [...]` batches (up to 500), `id`, `ifSeq` (`0` for create-only), and `author`/`updatedBy` (without `as`) for migrations.

## More on check_app

- Actions and `expect` wait up to `ms` (default 3000) for the first visible match. Skipped steps read `not run: ...`. An `expect` with no check field is refused.
- `fill` also handles `datetime-local`, `month`, `week`, and `range`; it fails if a handler rewrites the field or the value is out of range. `type` appends to existing text (run `fill` with `""` first to clear); `\n` presses Enter.
- `drag` uses pointer events and HTML5 drag and drop. If every point on the element is a control or occluded, the step fails naming the obstacle.
- `expect`'s `text` collapses whitespace; `text=Label` targets the innermost matching element. `path` on a status `expect` matches that path or any path beneath it.
- `eval` truncates results past about 1500 characters. When an `eval` step has `assert`, a thrown error becomes `result` (`{ message, status, rule, code }`) instead of failing the step. A `readonly` 423 fails a status-403 `expect`; reads, sign-in, and error reporting still work under `readonly`.
- Reports also include `denied`, `expectedDenials`, `blocked`, `refusedTools` (`tools.call` refusals, separate from `failedRequests`), `status`, `url`, and `incomplete` (when stopped early).
- A check that fails to start (bad step or selector, missing app, busy pool) returns `isError: true` with fix instructions and a `structuredContent` report showing `errors`, `incomplete`, and `not run` steps. Servers run up to `OPENBELT_CHECKS_AT_ONCE` (default 4) browsers concurrently (one workspace gets all but 2) and wait up to 20 seconds for a slot.
- Each browser page has a 512 MB JS heap cap; exceeding it logs `Page crashed` in `errors` (page through large datasets).
- `check_app` has no daily limit. On self-hosted servers, set `OPENBELT_CHROME_PATH` if Chrome is in a custom location.

## Errors from the browser

When a browser requests an app document (`Sec-Fetch-Dest: document`), OpenBelt prepends `<link rel="modulepreload" href="/sdk.js">` and a small error reporter in `<head>`. It posts uncaught errors, unhandled rejections, `console.error` calls, failed script or stylesheet loads, and failed SDK calls to `POST /_log` on the app host, producing log lines like:

```
browser error on /standup/: Uncaught TypeError: list is null (app.js:12:5) (Chrome 141, version 3f2a9c1e0b7d, live)
```

- Failed SDK calls log under that call's `trace`; `check_app` errors log under the check's `trace`.
- Studio's agent gets the last five errors people's browsers hit in the draft it's editing with each message (not `check_app`'s, and not an earlier version's), so "it broke" is enough. Pages on the public host report nothing.
- Rate limits: at most 20 distinct reports per page load, 30 per app per minute, and 1 per minute for the same error from the same page and version.

## Trace ids and logs

- Every request receives a trace id: returned in `x-openbelt-trace`, error bodies, MCP results, SDK error messages (`(trace <id>)`), and every resulting log line.
- Each app keeps its last 500 log lines: deploys, promotions, refused deploys, data writes (`added preview triage cards/...`), preview seeding/resets/expiry, 404s with serving version, and browser errors. Without `trace`, `app_logs` returns the newest lines.
- Local and server logs: `bun run dev` prints every log line and writes `.dev/logs/dev.log`; Docker deployments log to stdout (`docker compose logs openbelt`).

| Question                  | Where to look                                                          |
| ------------------------- | ---------------------------------------------------------------------- |
| Did my deploy go live?    | `deploy_app` result's `version`, and `x-openbelt-version` on the page  |
| Why is the page blank?    | `check_app`, then `app_logs` for browser errors and 404s               |
| Is it broken for users?   | `app_logs`: browser errors with page, `file:line`, and version         |
| Did the write happen?     | `collection_list`, or `app_logs` with the write's `trace`              |
| What did this request do? | `x-openbelt-trace` from the response, then `app_logs` or platform logs |
