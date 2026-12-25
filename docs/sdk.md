---
title: SDK
description: The /sdk.js browser module for documents, aggregates, files people upload (files.put, a url for `<img>`), functions, connections, theme and device APIs.
group: Building apps
order: 2
---

# SDK

Import `/sdk.js` from any page in your app to store live JSON documents, call server functions, invoke workspace connections, and access theme and device APIs. It binds to the current app automatically with no keys or setup:

```html
<script type="module">
  import { db } from "/sdk.js"

  const cards = db.collection("cards")
  const card = await cards.add({ title: "Ship login", column: "todo" }) // { id, data, seq, ... }
  await cards.update(card.id, { column: "doing" }) // shallow merge fields
  await cards.delete(card.id)
  await db.collection("votes").set("ada", { place: "tacos" }) // custom id: one per person
  cards.watch((docs, change) => render(docs)) // initial snapshot, then every change live
</script>
```

For immutable writes, include all four permissions in `openbelt.json`. Use the same collection names in the rules, aggregate and page.

<!-- example: immutable-submissions -->

```json
{
  "rules": {
    "entries": { "create": "signedIn", "read": "signedIn", "update": "nobody", "delete": "nobody" },
    "questions": {
      "create": "signedIn",
      "read": "doc.author == me",
      "update": "nobody",
      "delete": "nobody"
    }
  },
  "aggregates": { "total": { "collection": "entries", "op": "count" } }
}
```

- Create with `await db.collection(name).set(id, data, { ifSeq: 0 })`. After a lost reply, 403 or 409, read `const doc = await db.collection(name).get(id)`. Confirm only if the document exists, `doc.data` matches and `doc.author === (await db.me()).email`.
- For a shared count, use a fresh `crypto.randomUUID()` per click and reuse it on retry. Show `db.aggregate("total").watch(({ count }) => render(count))`. Counts respect read rules.
- For a form, get or create the pending ID **inside the submit handler**. Keep it in `sessionStorage` across reloads for that person and action. Clear it after confirmation so the next submission gets a new ID even for identical text.

## Documents

Keep one mutable document per entity (a card, a vote) and update it in place rather than appending an event log. Collections are created on first write.

| Method                                                 | Behavior                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `add(data)`                                            | Creates a document with a generated id and returns it.                                                                                                                                                                                                                                                                                                                             |
| `addMany(docs)`                                        | Creates 1-500 documents in one atomic transaction (all or none) and returns the created documents.                                                                                                                                                                                                                                                                                 |
| `get(id)`                                              | Resolves to the document or `null` (200 with `null`, not a failed request).                                                                                                                                                                                                                                                                                                        |
| `set(id, data, { ifSeq? })`                            | Creates or replaces `id` (1-100 chars: letters, digits, `_ . : @ + -`).                                                                                                                                                                                                                                                                                                            |
| `update(id, patch, { ifSeq? })`                        | Shallow-merges fields into `id` (nested objects replace whole). 404 if missing.                                                                                                                                                                                                                                                                                                    |
| `delete(id, { ifSeq? })`                               | Deletes `id`. 404 if missing.                                                                                                                                                                                                                                                                                                                                                      |
| `list({ limit?, cursor?, where?, orderBy?, search? })` | Returns `{ docs, cursor }` (`limit` 1-1000, default 100; `cursor` is `null` at end). `where` filters exact values (`{ status: "open" }`) or ranges (`eq`, `gt`, `gte`, `lt`, `lte`) and `orderBy` sorts (`"field"` or `"-field"`, up to 4) using declared `openbelt.json` `indexes`; `search` runs BM25 full-text search across declared `search` fields (read rules still apply). |
| `watch(listener, { onError? })`                        | Reads all documents (paging automatically), then fires on every change with no gap. Returns a stop function.                                                                                                                                                                                                                                                                       |
| `subscribe(({ op, doc }) => ...)`                      | Raw realtime feed (`"add"`, `"update"`, `"delete"` where `data` is `null`), catching up to the latest state per changed document on reconnect. Returns a stop function.                                                                                                                                                                                                            |

- **Document shape:** `{ id, collection, data, author, authorName, updatedBy, agent, created, updated, seq }`. `author` and `authorName` identify the creator, `updatedBy` the last writer ([Users & auth](./viewers.md)), and `agent` the MCP agent if an agent wrote it. `seq` increases on every app write. Edited documents keep their creation order in lists.
- **Rendering from `watch()`:** always render from `docs`. If a write lands while connecting, `watch()` reloads and invokes the listener again with `change === null`.
- **Optimistic concurrency (`ifSeq`):** passing `{ ifSeq: doc.seq }` to `set`, `update`, or `delete` fails with 409 (`e.seq` holds the current seq) if the document changed since you read it. `{ ifSeq: 0 }` requires the id not to exist yet (create-only). Rules run before `ifSeq` (403 on rule denial, else 409). Without `ifSeq`, last write wins.
- **Limits:** max 64 KB per document. Collection names are 1-40 lowercase letters, digits, `_`, and `-`, starting with a letter or digit.

### Guarding active drafts on live updates

Live `watch()` and `db.query().watch()` updates can fire while someone is editing a field, or echo an older revision after a newer write. Track a `dirty` flag while typing, update `savedSeq` (and clear `dirty`) when a save resolves, and skip overwriting the input when the draft is dirty or the incoming `seq` is stale:

```js
let dirty = false,
  savedSeq = 0
input.oninput = () => {
  dirty = true
}
notes.watch((docs) => {
  const doc = docs.find((d) => d.id === id)
  if (!doc || dirty || doc.seq <= savedSeq) return
  savedSeq = doc.seq
  input.value = doc.data.text
})
```

## Importing documents over MCP

For imports and seed data, call `collection_add` with `docs: [{ data }, ...]` in groups of 100,
up to 500 per call. Use one call per group instead of a loop of single-document calls or
`Promise.all` of individual writes. From a page, use `db.collection(name).addMany(docs)` for batch inserts (1-500 documents in one transaction, up to 256 KB per request).

```json
{
  "app": "board",
  "collection": "cards",
  "docs": [
    { "id": "import-1", "data": { "title": "Ship login" } },
    { "id": "import-2", "data": { "title": "Write release notes" } }
  ]
}
```

Each group is one transaction: all documents are written or none are. The result contains
`written` and `docs` with each document's `id` and `seq`. If a later group fails, earlier groups
remain. Stop on a refusal, fix it, and resume from the failed group. After a lost response, read
back the supplied ids before retrying; an import with generated ids can duplicate documents.
Do not wait to accumulate a batch for a person's interactive write.

## Using another app's data

Apps in the same workspace can read each other's collections. Discover apps with `search({ query })` and inspect schemas with `app_info` (`about`, `docs`, `lastWrite`, `writable`, `rules`, and a newest-doc sample). Treat `openbelt.json`'s `about` as the contract; if absent, read the app with `app_files` before relying on field names.

```js
import { db } from "/sdk.js"

const votes = db.app("lunch").collection("votes") // same API as db.collection()
votes.watch((docs) => render(docs)) // get, list, subscribe, watch

await db.apps() // [{ app, title, url, description, owner, env }]
await db.app("lunch").collections() // [{ name, about, docs, lastWrite, writable, rules }]
await db.schedules() // [{ function, cron, timezone, next, last: { at, ok, ms, error, trace } | null }]
```

- **Permissions:** reads are open inside the workspace. Writes to another app fail with 403 (`not_writable`) unless its `openbelt.json` lists the collection in `writable`, and its `rules` still apply. `db.collections()` lists the current app's collections.
- **Previews and checks:** in a preview, `db.app(other)` targets `other`'s preview data if `other` is deployed there, else its live data read-only. Link with `appUrl(other, path)`. In `check_app`, `db.app(other)` works only when `other` is in the same preview (else 403 `not_allowed`; [Debugging](./debugging.md#check-your-work)).
- **Realtime and origin isolation:** `subscribe` and `watch` on another app catch up to the latest state per changed document after reconnect; deploys to another app do not reload your page. `db.app("lunch")` routes through `/a/lunch/_db/...` on your app's host so OpenBelt knows which app originated the call. Direct cross-origin requests to another app's host fail with 403 (`cross_origin`).
- **MCP writes:** `collection_add`, `collection_update`, and `collection_delete` work on any app; coordinate with the owner before modifying someone else's app.

## Files

Store user-uploaded images, PDFs, audio, and video in `files` instead of documents (documents cap at 64 KB). Save the returned file record in a document and render from `file.url`:

```js
import { db, files } from "/sdk.js"

input.onchange = async () => {
  const file = await files.put(input.files[0]) // { id, url, name, type, size, sha256 }
  await db.collection("photos").add({ file, caption: "" })
}

db.collection("photos").watch((docs) => {
  grid.innerHTML = docs.map((d) => `<img src="${d.data.file.url}" alt="">`).join("")
})

await files.delete(file.id) // removes bytes and record, reclaiming workspace quota
```

Agents upload files in the same order: deploy the app first, upload the files, then write documents referencing them (`collection_add`):

- **`file_upload_url({ app, count })`:** returns a 10-minute upload URL for up to `count` files (default 1, max 100). POST raw bytes with `x-openbelt-file-name`: `for f in *.jpg; do curl -sS --data-binary @"$f" -H "x-openbelt-file-name: $f" '<upload>'; done`. Never base64 a file into a tool call.
- **`file_from_url({ app, url })`:** copies a file from a public HTTPS URL.
- **`file_delete({ app, id })`:** deletes a file your user uploaded; remove its references from documents too.
- **No shell available:** render an `<input type="file">` with `files.put` so the user uploads directly.
- **Previews:** preview files stay in the preview; `promote_app` promotes code only, so re-upload files on live.

Put content assets (photos, receipts, PDFs) in `files`, and static app chrome (logos, icons, fonts) in deployed app files.

- **`files.put(blob, { name?, onProgress?, signal? })`:** streams a `File` or `Blob`, reports `{ loaded, total }` to `onProgress`, and cancels via `AbortSignal` (`aborted`). Dropped connections fail with `unreachable` (status 0); `busy` retries automatically. Partial/failed uploads keep nothing.
- **URLs and access:** `url` is `/a/<app>/_files/<id>`, readable by anyone in the workspace from any app host. Only the uploader can delete a file (others get 403 `denied` with `rule: "files.delete"`, not reported as a browser error). Only the app's own pages can upload or delete (403 `not_writable` from other apps).
- **24-hour garbage collection:** reference the file (`file`, `file.id`, or `file.url`, or use `file.id` as the doc id) in one of the app's documents within 24 hours, or OpenBelt deletes it (logged in `app_logs`). References in other apps do not retain it.
- **Serving and limits:** supports HTTP Range requests and immutable caching. Images, audio, video, PDF, and plain text display inline; other types (HTML, SVG, scripts, zip) download as attachments (`<img>` still displays SVGs). The defaults are 100 MiB per file and 10 GiB per workspace. Hosted workspaces explicitly assigned Enterprise get 500 GiB by default. Check `uploads.fileLimit` and `uploads.workspaceLimit` in `app_info` for the server limits. A billing plan can also limit combined file and document storage. Refusals: `file_too_large` (413), `workspace_storage_full` (507), `busy` (503, auto-retried), and `invalid` (400 on interrupted uploads).
- **Functions and logs:** server functions read uploads via `ctx.files.read` and mint temporary public URLs via `ctx.files.url` ([Function context (ctx)](./functions.md#function-context-ctx)). `app_info` summarizes uploads; `app_logs` logs uploads, refusals, and deletes. Preview files clear on `preview_reset` or preview expiry.

## Aggregates: db.aggregate

Declare dashboard totals in `openbelt.json`. OpenBelt backfills existing records on the first read and maintains totals in the same transaction as every write (pages, server functions, MCP writes, and imports).

```json
{
  "aggregates": {
    "expense-count": { "collection": "expenses", "op": "count" },
    "expense-total": { "collection": "expenses", "op": "sumInteger", "field": "cents" }
  }
}
```

```js
const total = await db.aggregate("expense-total")
// { count: 42, value: 12345, approximate: false }
const stop = db.aggregate("expense-total").watch(render, { onError: console.error })
stop()
```

- **Operations:** `count` returns visible document count in `value`; `sumInteger` sums a top-level safe integer field (store money as integer cents; missing, fractional, nonnumeric, or unsafe integers fail the sum while `count` still works). Both include `count`.
- **Read rules:** supports `anyone`, `signedIn`, `nobody`, and `doc.author == me` (or `me == doc.author`, scoping totals to the viewer's records). Other read rules refuse the aggregate.
- **Limits and scope:** up to 16 aggregates per app (collection-style names; field identifiers 1-64 chars `[A-Za-z_][A-Za-z0-9_]*`), without filters or grouping. Available in the browser SDK including `db.app(other).aggregate(name)`; server functions read collections directly.
- **Overflow and updates:** intermediate overflows fall back to integer source scans; totals beyond JS safe integers set `approximate: true`. Watches coalesce writes for 25 ms and follow `db.query().watch` reconnect behavior. Previews maintain separate totals; editing or removing a declaration discards derived state without touching source records.

## Functions: db.fn and db.query

```js
const { counts } = await db.fn("vote", { option: "tacos" }) // this app's functions/vote.js
await db.app("poll").fn("vote", { option: "tacos" }) // another app's function, as this app
const stop = db.query("totals").watch((totals) => render(totals)) // live query
```

`db.fn(name, input, { key? })` invokes a server function as the current viewer (`function_failed` or `bad_input` on error; 400 `invalid` if `key` is passed while signed out; 413 past 100 KB input). `db.query(name, input)` runs a `"kind": "query"` function once or live via `.watch(cb, { onError })`. See [Functions](./functions.md).

## Presence and broadcast: realtime

For ephemeral live state that does not belong in documents (who is online, live cursors, typing indicators, reactions, transient room events), use `realtime`. It shares the app's `/_ws` WebSocket, stays in memory (never writes to SQLite), and evicts disconnected tabs immediately.

```js
import { realtime } from "/sdk.js"

const room = realtime.presence("board:1", { x: 0, y: 0, editing: null }, (peers) => {
  // peers: [{ id, email, name, state, self }]
  renderCursors(peers.filter((p) => !p.self))
})

room.update({ x: 120, y: 80, editing: "card-4" })
room.leave()

const stop = realtime.broadcast("board:1", ({ room, event, payload, from }) => {
  // from: { id, email, name }
  if (event === "ping") showToast(`${from.name ?? "Someone"}: ${payload.text}`)
})

realtime.send("board:1", "ping", { text: "Ready!" })
stop()
```

- **Server-stamped identity:** OpenBelt stamps `id`, `email`, and `name` from the viewer's session on the workspace host (`self` is `true` for the current tab). On the public host, `email` and `name` are `null` and `id` is an opaque per-connection id.
- **Isolation and reconnects:** rooms are isolated per app, per dataset (live vs each preview), and between workspace and public hosts. When `/_ws` reconnects or a hidden tab wakes, the SDK automatically rejoins active presence, broadcast and binary rooms with the latest state.
- **Adaptive coalescing:** rooms with up to 12 viewers normally send presence updates immediately. Larger rooms combine changes for 33 ms. Leaves and disconnects evict immediately.
- **Public host:** off by default. Set `"realtime": true` in `openbelt.json` `"public"` to allow signed-out visitors on the public host (1 KB payload cap).
- **Limits and errors:** max 4 KB per message on workspace host (1 KB on public host), 20 messages/sec per connection (burst 40), 200 broadcasts/sec per room (burst 400), 64 active rooms/app, 8 rooms/connection, 1,000 viewers/room, 1 MiB total presence roster per room, room names 1-128 chars, event names 1-64 chars. Pass `{ onError }` to `realtime.presence`, `realtime.binary` or `realtime.broadcast` to handle realtime error codes (`payload_too_large`, `rate_limited`, `room_rate_limited`, `room_cap`, `socket_room_cap`, `room_full`, `room_memory_cap`, `not_joined`, `public_disabled`, `invalid`); errors never break `db` watches on the same socket.

For frequently changing values such as positions, use `realtime.binary`. Each participant sends a fixed-size `Uint8Array`. The callback receives the sender ID and a `Uint8Array` of the same length. The server gives each member a temporary numeric ID and sends the latest records to everyone in the channel, including the sender. Intermediate values can disappear. Use documents for data that must survive a disconnect.

```js
const positions = new Map()
const channel = realtime.binary(7, (id, bytes) => positions.set(id, bytes), {
  bytes: 2,
  onLeave: (id) => positions.delete(id),
  onReset: () => positions.clear(),
  onError: (err) => console.error(err),
})
channel.update(new Uint8Array([120, 80]))
// Call channel.leave() when done.
```

- Choose a channel number from 0 to 65535 and one record size for everyone (1 to 256 bytes, default 16). Open one handle per channel per page. Binary channels have their own names and share the room and update limits above.
- Each join or reconnect calls `onReset` before receiving the current records. `channel.self` holds the assigned ID after acknowledgement. IDs can change on reconnect. Updates made while disconnected replace the last value, which the SDK resends on join.
- Each batch fits in 64 KiB, including an 8-byte header and 2 bytes per member. Up to 1,000 members fit with records of 63 bytes or less. Larger records reduce capacity. The server combines changes for 33 ms in rooms of up to 250 members and 80 ms above that.
- Rooms share [outbound bandwidth](./running.md#realtime-traffic) with other rooms, apps and workspaces on the same server. When traffic is high, presence and binary updates arrive less often. The server keeps the newest value per sender and resumes faster delivery as traffic falls. A full room can take several batches to update. For smoother motion, interpolate between received positions.
- Joining a room or sending a broadcast can return `rate_limited` or `room_rate_limited`. Back off before retrying. Slow connections can be closed and rejoin automatically.

### WebRTC peers

For a data channel or live tracks between signed-in users, declare `signal` in `openbelt.json` functions and put `export default (input, ctx) => ctx.rtcSignal(input)` in `functions/signal.js`. The built-in `webrtc` plugin handles signaling. The browsers carry the data.

```js
import { rtc } from "/sdk.js"
const pc = new RTCPeerConnection({ iceServers }) // supply your STUN/TURN configuration
// Both sides use the same fresh crypto.randomUUID() shared in an invitation.
// peer is the other person's exact workspace email. Call each step in order.
// 1. Initiator
const channel = pc.createDataChannel("game")
await rtc.send(pc, peer, id)
// 2. Recipient, after accepting the invitation
pc.ondatachannel = ({ channel }) => listen(channel)
if (await rtc.receive(pc, peer, id)) await rtc.send(pc, peer, id)
// 3. Initiator, after the answer is ready
await rtc.receive(pc, peer, id)
```

`rtc.send` creates and sets the local description, waits up to ten seconds for ICE gathering and publishes it. It creates an answer after receiving an offer. `rtc.receive` sets the remote description. Let these helpers call `createOffer`, `createAnswer` and the description setters for you.

Use realtime to notify peers of a new invitation or answer. Exchange only the id there. `rtc.receive` returns false while the matching description is unavailable. Both methods take an optional fourth argument for a different function name. Add media tracks before sending and close the connection when done. Direct connections may reveal network addresses to the peer. Use relay-only ICE and short-lived TURN credentials when needed. OpenBelt provides no relay.

Each sender has one latest offer and one latest answer per app and environment. A new send replaces the previous description of that type. Only the addressed account can read it for 60 seconds. The plugin keeps the latest values in workspace storage until overwritten. Use a fresh id for each handshake and check the invitation's sender before accepting. Disable signaling with `OPENBELT_PLUGINS=-webrtc`.

## Connections: tools.call

Call workspace MCP connections (such as Linear or DeepWiki; [Connections](./connections.md)) from pages with `tools`. OpenBelt holds all tokens and enforces policy; pages never see credentials. Declare every tool and its credential binding in `openbelt.json`:

<!-- example: issues -->

```json
{
  "description": "My open issues, and ask DeepWiki about a repo",
  "tools": {
    "linear.list_issues": "viewer",
    "deepwiki.ask_wiki_question": "workspace"
  }
}
```

- **`"viewer"`:** runs with the signed-in viewer's own token at their access level after they connect and approve the app on `https://<workspace>.openbelt.app/connections` (binding new `"viewer"` tools prompts again).
- **`"workspace"`:** runs with the workspace's token (or no token for public servers like DeepWiki) at the viewer's level (`none` refuses).

```js
import { tools } from "/sdk.js"

try {
  const issues = await tools.call("linear.list_issues", { assignee: "me" })
  render(issues.structuredContent ?? JSON.parse(issues.text)) // { text, content, structuredContent, runsAs, ms, trace }
} catch (e) {
  if (e.code === "needs_token" || e.code === "needs_consent")
    show("Connect Linear to see your issues")
  else show(e.message) // not_allowed, signed_out, ...
}

await tools.list() // [{ tool, binding, usable, description, input, runsAs | code, message, fix, url }]
```

- **Results and filtering:** `tools.call` returns `{ text, content, structuredContent, runsAs, ms, trace }` (tool errors reject with `code: "tool_error"`). Pass `{ fields: ["name", "types.type.name"] }` to project only needed JSON paths through arrays.
- **Consent sheet:** on `needs_token` or `needs_consent`, OpenBelt displays a review sheet linking to the consent page (once per load). Pass `{ prompt: false }` to handle `e.url` yourself. Use `tools.list()` beforehand to render connect prompts cleanly.
- **Refusals and checks:** refusals reject with `{ code, message, fix, url, setting, trace }` (not logged as browser errors) and appear in app logs and workspace activity. External servers can take 10-60 seconds, so show loading states (`check_app` waits up to 30 seconds in `wait`/`eval`). In `check_app`, test people have no personal tokens, so `"viewer"` tools refuse with `test_person` (logged in `refusedTools`, not `failedRequests`; verify with `assert: "result.code == 'test_person'"` or call directly with `connection_call`). Signed-out pages run only tokenless tools; `readonly: true` blocks every call (423).

## Theme

Read and watch the viewer's OpenBelt theme (`"light"` or `"dark"`):

```js
import { theme } from "/sdk.js"

theme.current // "dark"
const stop = theme.watch((t) => chart.setTheme(t)) // now, then on each change
```

OpenBelt also writes `<html data-theme="dark">` or `"light"` before paint (unless your page sets `data-theme`), so CSS can style `:root[data-theme="dark"]` with no script ([Apps](./apps.md#in-the-frame)).

## Device

Use `device` instead of raw browser APIs for geolocation, camera/mic, share sheet, and wake lock: inside the workspace frame, browsers block raw permission APIs ([Users & auth](./viewers.md)), while `device` works everywhere.

```js
import { device } from "/sdk.js"

const here = await device.location() // { latitude, longitude, accuracy, altitude, heading, speed, timestamp }
video.srcObject = await device.media({ video: { facingMode: "environment" } }) // MediaStream
await device.share({ title: "Lunch", url: location.href }) // requires a user tap
const awake = await device.wakeLock() // stays on while visible; call awake.release() to stop
```

- **Per-app prompts:** location, camera, and microphone ask once per app per device (`NotAllowedError` if declined until reload; `device.share` and `device.wakeLock` need no prompt).
- **Cleanup and errors:** stop camera/mic tracks when done (`stream.getTracks().forEach((t) => t.stop())`). Rejections use standard DOM error names: `NotAllowedError`, `NotFoundError`, `TimeoutError`, `NotSupportedError`.
- **Photos without prompts:** a plain `<input type="file" accept="image/*">` offers the camera and photo library on phones with no permission prompt. Upload it with `files.put`.

### WebGPU compute

Use `import { gpu } from "/sdk.js"` and `await gpu.device()` to get a browser GPUDevice or null without an adapter. Reuse the device across frames, handle device loss and call `device.destroy()` when done. Provide a CPU fallback. Server functions have no browser GPU.

To accept jobs from your agent, declare `gpu` under `openbelt.json` functions and put `export default (input, ctx) => ctx.gpuJob(input)` in `functions/gpu.js`. The agent uses `call_function` with `{ "op": "submit", "name": "blur", "input": { "radius": 4 } }` and keeps the returned id. Call this from a Run button in the open app. The app provides the consent UI. For a headless check, use `check_app` with `people` and submit from the same test account inside the preview. A signed-out check cannot read a live agent job.

```js
import { gpu } from "/sdk.js"
const device = await gpu.device()
try {
  await gpu.run("blur", async ({ radius }) => {
    if (!Number.isInteger(radius) || radius < 1 || radius > 16) throw new Error("Invalid radius")
    return device ? blurOnGPU(device, radius) : blurOnCPU(radius)
  })
} finally {
  device?.destroy()
}
```

Supply your own blur functions returning small JSON results. Keep shaders in the app. Never execute submitted code. `gpu.run` runs once for a matching pending job, reports the result and returns true on receipt. It returns false for no match or expiry. Pass a custom function name as the third argument. Use a single worker tab and idempotent handlers since concurrent readers may both run the same job.

Read with `{ "op": "read" }` to get null, the pending job or `{ id, result }`. Check the id. Each signed-in user has one latest job per app and environment, shared with their agents. Submitting replaces it. Jobs expire after five minutes and the latest job and result remain in workspace storage until overwritten. Treat browser results as untrusted. Disable the broker with `OPENBELT_PLUGINS=-webgpu`. Local device access works independently.

## Errors

Failed calls reject with an `Error` having `status`, `code`, and `trace` (message ends with `(trace <id>)`). Always branch on `e.code`, never on message text. Rule denials (403 `denied`) include `rule` (and the failing clause for `&&` chains) and are not logged as browser errors. Unreadable `openbelt.json` after a server rollback returns 403 `denied` with `rule: "openbelt.json"`. Conflicts (409) include the current `seq`.

### Every code

| Code                                                                                                                             | Status                | Meaning                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid`                                                                                                                        | 400                   | Bad name, id, parameter, or body.                                                                                                                                                        |
| `bad_input`                                                                                                                      | 400                   | Function input failed its `openbelt.json` input schema (function did not run).                                                                                                           |
| `unauthorized`                                                                                                                   | 401                   | Missing or expired sign-in.                                                                                                                                                              |
| `denied`                                                                                                                         | 403                   | `openbelt.json` rules refused the read or write.                                                                                                                                         |
| `not_writable`                                                                                                                   | 403                   | Target app's `openbelt.json` does not list this collection in `writable`.                                                                                                                |
| `cross_origin`                                                                                                                   | 403                   | Page called another app's host directly; use `db.app(name)`.                                                                                                                             |
| `live_from_preview`                                                                                                              | 403                   | Preview page or test person attempted to write live data.                                                                                                                                |
| `not_callable`                                                                                                                   | 403                   | Function is internal, webhook-only, or trigger-only.                                                                                                                                     |
| `not_admin`, `not_member`, `private`, `uploads_off`                                                                              | 403                   | Workspace admin required, non-member, private app, or file uploads disabled.                                                                                                             |
| `not_bound`, `needs_token`, `needs_consent`, `not_allowed`, `signed_out`, `test_person`                                          | 403                   | `tools.call` / AI refusal (unbound tool, missing credential or consent with `url`, policy block, signed out, or test person).                                                            |
| `missing`, `method`                                                                                                              | 404 / 405             | no such document, app, environment or file. Or unsupported HTTP method (`method`).                                                                                                       |
| `conflict`                                                                                                                       | 409                   | `ifSeq` did not match the document's current `seq`.                                                                                                                                      |
| `file_too_large`, `workspace_storage_full`, `disk_low`, `busy`, `storage`                                                        | 413 / 507 / 503 / 502 | File upload limits or storage errors (`disk_low`: server disk nearly full; `busy`: retried by SDK; `storage`: file store failed).                                                        |
| `check_readonly`                                                                                                                 | 423                   | `check_app` with `readonly: true` blocked a write, `later`, non-GET/HEAD fetch, or mutating tool.                                                                                        |
| `rate_limited`                                                                                                                   | 429                   | Rate limit exceeded; wait `retryAfter` seconds (`Retry-After` header).                                                                                                                   |
| `function_failed`, `internal`                                                                                                    | 500                   | Function threw or hit limits (`function_failed`; [Functions](./functions.md)), or unexpected server error (`internal`).                                                                  |
| `upstream_failed`, `tool_error`                                                                                                  | 502 / tool            | External connection server did not answer (`upstream_failed`) or the tool returned an error (`tool_error`).                                                                              |
| `busy`, `unavailable`                                                                                                            | 503                   | Concurrency queue full or server restarting (`busy` on `db.fn`, retry after `Retry-After`), or upstream temporarily unavailable.                                                         |
| `storage_full`                                                                                                                   | 507                   | App, workspace, or server storage cap reached; deletes still work to free room.                                                                                                          |
| `unsupported_feature`, `quota_exceeded`, `context_too_long`, `refused`, `invalid_output`, `stream_interrupted`, `provider_error` | 400 / 402 / 422 / 502 | AI errors: unsupported capability (400), quota reached (402), prompt too long (400), model refusal (422), schema mismatch (422), dropped stream (502), or upstream provider error (502). |
| `payload_too_large`, `room_rate_limited`, `room_cap`, `socket_room_cap`, `room_full`, `public_disabled`                          | ws                    | A realtime message, room or connection exceeded a limit, or public realtime is disabled. See [realtime](#presence-and-broadcast-realtime) for details.                                   |
| `room_memory_cap`, `not_joined`                                                                                                  | ws                    | The presence roster exceeds 1 MiB or the sender has not joined the binary channel.                                                                                                       |
| `blocked_content_type`, `response_too_large`, `too_many_headers`, `unsafe_redirect`                                              | 502                   | HTTP route (`/_http/*`) errors: active HTML/script Content-Type blocked, response body >2 MB, >32 response headers, or non-relative `Location` redirect.                                 |
| `unreachable`, `aborted`                                                                                                         | 0                     | Network failure (`unreachable`), or caller's `AbortSignal` cancelled the request (`aborted`, not logged as browser error).                                                               |

## Sign-in

See `db.me()` in [Users & auth](./viewers.md).

## Examples

Watch a collection with error handling (subscribes before reading so concurrent writes are never missed or duplicated):

```js
const stop = db.collection("bugs").watch(
  (docs, change) => render(docs), // change is null on initial load, then { op, doc }
  { onError: (error) => showError(error.message) },
)
```

Create-once signup per slot with `ifSeq: 0`:

```js
try {
  await signups.set(slot + ":" + me.email, { slot }, { ifSeq: 0 })
} catch (e) {
  if (e.status !== 409) throw e // already signed up; e.seq is the existing document's seq
}
```

Page through a whole collection:

```js
let cursor = null
do {
  const page = await posts.list({ limit: 1000, cursor })
  show(page.docs)
  cursor = page.cursor
} while (cursor !== null)
```

Cursors are opaque; pass them back verbatim. `limit` over 1000 returns 400.

## Realtime and preview environments

The SDK maintains one WebSocket (`/_ws`) to the app and one to each watched cross-app target. While connected, collection subscriptions receive each visible write in order. A slow socket that fills its buffer closes with code 1013. After a disconnect the SDK retries after one second and resumes from the last sequence it received, even if the previous replay was interrupted. Replay returns each changed document once in sequence order, with its latest value or a deletion. If every transition matters across disconnects, store each event as a separate document.

- **Hot updates vs reload:** when a new version deploys, OpenBelt patches changed stylesheets, `<title>`, `<style>`, and elements with an `id` in place (preserving input, script state, and scroll). Script or structural changes reload the page (give agent-edited text elements an `id` to keep updates seamless). For accounts with automatic updates disabled, deploys wait behind an **Update available** toast with **Later** and **Reload** (forced reloads for revoked access, preview reset, or compaction still apply immediately).
- **Hidden tabs:** tabs hidden for 5 minutes close their sockets so idle apps sleep, then reconnect and replay when visible again. Background reactions belong in triggers or schedules, not pages.
- **Previews:** under `/_preview/<env>/`, SDK calls and sockets target preview data automatically:

```js
import { env, appUrl } from "/sdk.js"

env // "triage" in the triage preview, null on live
link.href = appUrl("home") // "https://home--acme.openbelt.app/_preview/triage/" if home is in triage, else "https://home--acme.openbelt.app/"
```

- **Public host:** on `<app>--<workspace>.<public host>`, `db.me()` is `null`, `appUrl("home")` points to the public host, and `db.app()`, `files`, and `tools.call` are refused ([Public apps](./apps.md#public-apps-anyone-opens-them-on-the-public-host)).

## Under the hood

`/sdk.js` wraps standard HTTP and WebSocket endpoints on the app host (`<app>--<workspace>.<domain>`, and `/a/<other>/...` for cross-app calls, or `/_preview/<env>/...` in previews):

| Endpoint                             | Methods & behavior                                                                                                                                                                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/_db`                               | `GET` lists collections (`[{ name, about, docs, lastWrite, writable, rules }]`).                                                                                                                                                                                                    |
| `/_db/<collection>`                  | `GET` lists (`?limit=&cursor=&where=&orderBy=&search=`, with `where` as JSON); `POST` adds a document.                                                                                                                                                                              |
| `/_db/<collection>/<id>`             | `GET`, `PUT`, `PATCH`, `DELETE` (`?ifSeq=`). Sending `x-openbelt-missing: null` on `GET` turns 404 into 200 `null`.                                                                                                                                                                 |
| `/_changes?collection=&since=&wait=` | Long-polling feed (up to 50s) returning `{ changes: [{ op, doc }], cursor, reset? }` filtered by read rules (for scripts/agents; pages use `watch`/`subscribe`).                                                                                                                    |
| `/_files`, `/_files/<id>`            | `POST` uploads (`Content-Type`, `Content-Length`, URL-encoded `x-openbelt-file-name`); `GET`/`HEAD` (Range-capable) reads; `DELETE` removes. `/a/<other>/_files/<id>` is read-only.                                                                                                 |
| `/_apps`, `/_me`                     | `GET /_apps` (`?env=`) lists workspace apps; `GET /_me` (`?env=`) returns `{ email, name }` or `null`.                                                                                                                                                                              |
| `/_ws?since=<seq>`                   | Replays missed changes (or `reload` after reset), emits `hello`, then streams `change` and `reload` messages (carrying changed HTML/CSS payloads up to 64 KB for in-place patching). Ephemeral `presence_*` and `broadcast*` frames share the same socket without touching storage. |

Error bodies are JSON `{ error, code, trace }` (plus `seq` on 409, and `rule`/`hint` on 403 rule denials). Origin checks use `Origin`, `Sec-Fetch-Site`, and `Referer` (`cross_origin`, `live_from_preview`, `not_writable`). Signed-in browser requests share a per-person/workspace rate-limit allowance with that person's agents (`429` with `Retry-After`); other users behind the same office IP have separate allowances under a higher shared flood ceiling.
