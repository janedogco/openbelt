---
title: Code (execute)
description: Run short JavaScript scripts on OpenBelt with the execute tool across workspace apps, data, and connections.
group: Building apps
order: 8
---

# Code (execute)

`execute({ code })` runs a short JavaScript script on OpenBelt as you, with the entire workspace available on the `workspace` global. Use it to coordinate across multiple apps in one call, test concurrency with `Promise.all`, or test a webhook end to end with `fetch`.

Send a function body that awaits and returns JSON:

```js
const [found] = await workspace.search("rsvp to a meetup")
const done = await workspace.apps.meetups.fn.rsvp({ event: "intro" })
const { docs } = await workspace.apps.meetups.collection("rsvps").list({ limit: 100 })
return { found: found.path, done, rsvps: docs.length }
```

## The workspace API

| Helper                                             | Behavior                                                                                                         |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `workspace.search("words")`                        | Finds functions (with signatures), collections, and connection tools. Names cannot be enumerated, only searched. |
| `workspace.describe("<path>")`                     | Returns call instructions and schema for a discovered path.                                                      |
| `workspace.apps.<app>.fn.<name>(input)`            | Runs an app function, matching `call_function`.                                                                  |
| `workspace.apps.<app>.collection(name)`            | Exposes `list`, `get`, `add`, `set`, `update`, and `delete`, matching the collection tools.                      |
| `workspace.connections.<connection>.<tool>(input)` | Calls a workspace connection tool, matching `connection_call`.                                                   |
| `workspace.me()`                                   | Returns the signed-in user.                                                                                      |

- **Non-identifier names:** use bracket notation for names with dashes or leading digits, such as `workspace.apps["hourly-joke"].fn.create_joke(input)` or `workspace.connections["cmp-deepwiki"].ask_question(input)`. `search` and `describe` print paths that way, and `describe` accepts either form.
- **Webhook testing (`fetch`):** `fetch` reaches only this workspace's app hosts, as an external sender would. Sign a payload with `crypto.subtle` and POST it to test a webhook end to end.
- **Concurrency and previews:** use `Promise.all` to test race conditions and retries. Pass `preview: "<env>"` to `execute` to target apps and data deployed in that preview environment.
- **Read-only runs:** pass `readonly: true` to look into a live app's data without any chance of changing it. Each write is refused before it is sent, with status 423 and code `check_readonly`: `add`, `set`, `update` and `delete`, a write inside a function (the function still runs and reads), a connection tool not marked read-only, and a `fetch` other than GET or HEAD.
- **No app state of its own:** `execute` has no secrets or external network access. Logic an app needs repeatedly belongs in a [server function](./functions.md).
- **Bulk imports:** use `collection_add` batches instead of looping over `add` in `execute`. See [Importing documents over MCP](./sdk.md#importing-documents-over-mcp).

## Limits

| Constraint        | Limit                |
| ----------------- | -------------------- |
| Wall timeout      | 60 seconds           |
| `workspace` calls | 300 per run          |
| Code size         | 100 KB               |
| Returned JSON     | Truncated past 24 KB |

Errors return `{ kind, message, line }`, where `kind` is `syntax`, `runtime`, `timeout`, `limit`, or `sandbox`.
