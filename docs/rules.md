---
title: Access rules
description: Declarative openbelt.json rules enforced by the platform on every collection read, create, update, and delete.
group: Building apps
order: 5
---

# Access rules

Declare access rules in `openbelt.json` to control who can read, create, update, and delete documents in each collection. OpenBelt enforces these rules on every request to `/_db` from your pages, other apps, and HTTP clients.

> [!WARNING]
> Hiding a button in the UI is not security: anyone in the workspace can call `/_db` directly. Enforce ownership and state checks in `openbelt.json` rules.

In this poll app, only a poll's author can edit or delete it, and each signed-in user gets one vote per open poll:

<!-- example: polls -->

```json
{
  "collections": {
    "polls": "one doc per poll: { title, options, closed }",
    "votes": "one doc per person per poll, id <poll>:<email>: { poll, choice }"
  },
  "rules": {
    "polls": {
      "read": "anyone",
      "create": "signedIn",
      "update": "doc.author == me",
      "delete": "doc.author == me"
    },
    "votes": {
      "read": "anyone",
      "create": "signedIn && id == newDoc.data.poll + ':' + me && get('polls', newDoc.data.poll) != null && get('polls', newDoc.data.poll).data.closed != true",
      "update": "doc.author == me && newDoc.data.poll == doc.data.poll && get('polls', doc.data.poll) != null && get('polls', doc.data.poll).data.closed != true",
      "delete": "doc.author == me && get('polls', doc.data.poll) != null && get('polls', doc.data.poll).data.closed != true"
    }
  }
}
```

```js
await db.collection("votes").set(poll.id + ":" + me.email, { poll: poll.id, choice }) // set: the rule checks the id
await db.collection("polls").update(poll.id, { closed: true }) // closing is an update: its author only
```

- **All four ops required:** a collection listed under `rules` (by exact name or prefix like `"v_*"`) must state `read`, `create`, `update`, and `delete` (`"anyone"` for an open op). Deploy refuses partial rule blocks. A collection omitted from `rules` is open to anyone in the workspace.
- **Create vs update:** `set(id)` runs the `create` rule when the id is new, and `update` with `ifSeq: 0` runs `create`.
- **Every clause matters:** without `votes.delete`, anyone can delete someone else's vote; without the poll check on `votes.update`, a voter can move their vote to another poll or change it after closing.
- Close a poll rather than delete it. Once a poll is deleted, anyone signed in can create a poll with its id (and its old votes), and no rule can refuse that.

## Rule syntax

| Identifier         | Meaning                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `anyone`, `nobody` | Always allow (`true`) or always refuse (`false`).                                                                                            |
| `signedIn`         | `true` when a user is signed in; `false` when signed out.                                                                                    |
| `me`               | The signed-in viewer's email, or `null` when signed out.                                                                                     |
| `groups`           | The viewer's workspace groups, a list: `'editors' in groups`. Empty when signed out and on the public host.                                  |
| `id`               | The target document's id.                                                                                                                    |
| `doc`              | Existing stored document (`doc.author`, `doc.updatedBy`, `doc.id`, `doc.data.<field>`). Not available in `create`.                           |
| `newDoc`           | Document after the write (`create` and `update`).                                                                                            |
| `get('coll', id)`  | Reads another document in this app, or `null`. At most 2 distinct `(collection, id)` pairs per rule (repeating the same lookup counts once). |

- **Operators and literals:** `== != < <= > >= in && || ! + ( )`, single-quoted strings (`'text'`), numbers, `true`, `false`, and `null`. A missing field evaluates to `null`.
- **Comparisons:** `< <= > >=` hold only between two numbers or two strings; anything else is false (`'5' > 0` is false, as is a missing field). `"create": "signedIn && newDoc.data.qty > 0 && newDoc.data.qty <= 100"` refuses a quantity outside 1 to 100.
- **Lists:** `x in list` is true when the list holds `x`, and false when the right side isn't a list. `"update": "me in doc.data.editors"` lets the people named in a document's `editors` edit it; add `&& newDoc.data.editors == doc.data.editors` so they can't change who edits. Rules can't write a list themselves, so the list comes from a document.
- **Trusted identity fields:** `author` is the creator and never changes; `updatedBy` is the last writer. Both come from the session. Anything under `data` comes from the client, so compare it against `me`.
- **Group checks:** `"create": "'editors' in groups"` lets only the `editors` group create; a person's agent is judged with that person's groups. A read rule about the viewer alone (`'staff' in groups`, no `doc`) applies to the whole collection at once, so lists stay indexed and [aggregates](./sdk.md) count it. A change to someone's groups applies to their next request; their open pages reconnect. For a list of people that isn't a group, keep it in a document whose rules let only its owner change it, and check `me in get('teams', 'editors').data.people`. For a check rules can't express, set the write rule to `"nobody"` and write in a [server function](./functions.md) that checks `caller.groups`. On live, an agent's direct write to a `"nobody"` collection is also refused when an app function writes that collection (call the function instead); with no such function (like seed-only data), owner and admin writes go through.

## More on rule syntax

- An exact collection name beats a prefix key (`"v_*"`); between two prefixes, the longer wins.
- `id` for `add()` is the generated random id. `doc.data` traverses nested objects (`doc.data.owner.email`). In `update`, `newDoc.data` is the stored document merged with the patch. `get()` reads the same environment (live or preview).
- `+` adds numbers and concatenates strings (`null` if either side is `null`). A rule passes when its result is truthy in JavaScript (`null`, `false`, `0`, and `""` fail). Property access on `null` evaluates to `null`: `get('polls', x).data.closed != true` is true when the poll does not exist, so pair it with `!= null`. No loops, regexes, or extra functions exist.
- Signed-out writes have author `"anonymous"`, which never equals `me`. Start rules with `signedIn &&` when signed-out visitors must be blocked.
- An id convention like `<poll>:<email>` enforces nothing without a rule checking `id`. Setting `"delete": "nobody"` on `polls` makes closing the only way to end a poll.
- Rules govern who can write which document, not field shapes. Use `collections.<name>.schema` in `openbelt.json` to validate document shapes.

## Denials

- A refused write returns HTTP 403 and changes nothing: `{ error: "denied by rules.polls.update: doc.author == me", code: "denied", hint }`. The SDK error exposes `e.status`, `e.code`, and `e.rule`. For an `&&` chain, the error names the failing clause: `denied by rules.votes.update (failed: get('polls', ...).data.closed != true)`. Denials are logged as `"rule denied ..."` and are not reported as browser errors.
- A `read` rule filters denied documents out of `list`, `get` (`null`), and `watch`.
- Rules run before `ifSeq`: `set(id, data, { ifSeq: 0 })` on an existing id returns 403 if `update` refuses, and 409 otherwise.
- Deploy refuses invalid rules (`doc.title` instead of `doc.data.title`, `=` instead of `==`). When sign-in is off, deploy warns if rules reference `me`, `signedIn`, `author`, or `updatedBy`. `app_info` lists each collection's active rules.
- Test denials in a preview environment with `check_app` and `people` ([Test as several people](./viewers.md#test-as-several-people)): run the SDK write in `eval`, then `{ action: "expect", status: 403 }`.

## Testing a denial

Here `alice` creates a poll and `carol` (not the author) attempts to close it:

<!-- example: polls-denial -->

```json
{
  "app": "polls",
  "preview": "rules",
  "people": ["alice", "carol"],
  "steps": [
    {
      "as": "alice",
      "action": "eval",
      "save": "pollId",
      "script": "const { db } = await import('/sdk.js'); return (await db.collection('polls').add({ title: 'Lunch?', closed: false })).id"
    },
    {
      "as": "carol",
      "action": "eval",
      "script": "const { db } = await import('/sdk.js'); await db.collection('polls').update('{{pollId}}', { closed: true }).catch(() => {})"
    },
    { "as": "carol", "action": "expect", "status": 403 }
  ]
}
```

The `expect` step passes when the write is refused (`answered 403 (rules.polls.update)`) and fails with `expected 403 from PATCH /_db/polls/<id>, got 200` if it succeeds. Target a document that exists: updating or deleting a missing id returns 404 before rules run.

Deploy also refuses `doc` in a `create` rule (use `newDoc`) and a third distinct `get()`. Rules take effect with their version; test rule changes in a preview before promoting. A `read` rule can return fewer than `limit` documents on a page while `cursor` is still non-null. When an update hides a document from a viewer, their `watch` receives a `delete` event with `data: null`.

## MCP writes

An agent gets the same access as its user's browser, unless that user owns the app or is a workspace admin:

- **App owner or workspace admin:** without `as`, `collection_add`, `collection_update`, and `collection_delete` write as the token's user and bypass rules (for seeding and data fixes). `collection_list` reads every document.
- **Any other member:** rules evaluate with them as `me`, and `read` rules filter `collection_list`, `collection_changes`, and `execute`. A denial matches the browser's (`denied by rules.polls.update: doc.author == me (403)`). Ask the app's owner (`app_info` names them) to make changes outside the rules.
- **Test people in previews:** passing `as: "carol"` with `preview` runs the write as that test person and evaluates rules as her page would.

For migrations (merging duplicates or re-keying documents), owner and admin writes without `as` may specify `author` and `updatedBy` per document so the original owner keeps control. Passing `author` or `updatedBy` with `as` is refused. A batch (`docs: [...]`, up to 500) is atomic: if any document is refused, nothing writes and the error lists each refusal.

<!-- example: polls-move -->

```js
// bob's vote moves from duplicate poll p1 to p2, still his
collection_update({
  app: "polls",
  collection: "votes",
  docs: [
    {
      id: "p2:bob@acme.com",
      data: { poll: "p2", choice: "Tacos" },
      replace: true,
      ifSeq: 0,
      author: "bob@acme.com",
      updatedBy: "bob@acme.com",
    },
  ],
})
```
