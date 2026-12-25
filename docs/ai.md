---
title: AI
description: Built-in AI inference (ai.stream, ai.run, ai.status, ctx.ai) for streaming text, structured JSON, vision and PDFs, web search, and app function tools.
group: Building apps
order: 4
---

# AI

OpenBelt provides built-in AI inference for both browser pages and server functions. Stream text, extract structured JSON from images or PDFs, search the web with citations, and let models call your app's functions without managing API keys or provider SDKs.

## Enable AI in openbelt.json

Add `"ai": true` to `openbelt.json`, or `{ "webSearch": true }` if the app also uses live web search:

```json
{
  "description": "Receipt scanner and research helper",
  "ai": { "webSearch": true },
  "functions": {
    "listTasks": {
      "description": "Lists open tasks",
      "kind": "query"
    },
    "createTask": {
      "description": "Creates a task",
      "input": {
        "type": "object",
        "properties": { "title": { "type": "string" } },
        "required": ["title"]
      }
    }
  }
}
```

## Browser SDK: ai.stream, ai.run, ai.status

Import `ai` from `/sdk.js`.

| Method           | Behavior                                                                                                                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai.status()`    | Non-throwing probe before the user acts. Returns readiness, active provider, capabilities, model tiers, and context window.                                                                                          |
| `ai.stream(req)` | Async iterable of stream events. Never throws; pre-flight failures, disconnects, and aborts yield a terminal `error` event.                                                                                          |
| `ai.run(req)`    | Awaits `ai.stream(req)` to completion and returns `{ text, data?, sources, calls, messages, usage }`. Throws an `Error` with `code`, `fix`, `url`, `retryable`, `partialText`, `sources`, and `messages` on failure. |

`ai.status()` resolves to:

```js
{
  ready: boolean,
  provider: "openrouter" | "opencode" | "openai" | "anthropic" | "gemini" | "custom" | "chatgpt" | "api_key" | "stub" | null,
  scope?: "personal" | "workspace",
  email?: string | null,
  label?: string | null,
  creditRemaining?: number | null,
  creditLimit?: number | null,
  code?: string,
  message?: string,
  fix?: string,
  url?: string,
  manageUrl?: string,
  capabilities: { vision, pdf, webSearch, webSearchWithTools, jsonSchema, tools },
  tiers: { fast, balanced, deep },
  contextWindow: number,
}
```

### Request options and message shapes

Both `ai.stream(req)` and `ai.run(req)` accept:

| Option                | Description                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------- |
| `prompt` / `messages` | A single prompt string, or an array of conversation messages (`user`, `assistant`, `tool`).               |
| `system`              | Optional system prompt string.                                                                            |
| `files`               | Array of `files.put()` refs (`file` or `file.id`) or browser `File`/`Blob` objects (when using `prompt`). |
| `schema`              | OpenBelt JSON Schema for strict structured JSON output (returned as `data`).                              |
| `functions`           | Explicit allowlist of this app's callable function names.                                                 |
| `toolChoice`          | `"auto" \| "required" \| "<functionName>"` (applies to step 0, then resets to `"auto"`).                  |
| `maxSteps`            | Maximum reasoning and tool steps (default `5`, max `20`).                                                 |
| `webSearch`           | Boolean (requires `"ai": { "webSearch": true }` in `openbelt.json`).                                      |
| `tier` / `model`      | `"fast" \| "balanced" \| "deep"`, or an explicit `model` string.                                          |
| `signal`              | `AbortSignal` to cancel streaming or an in-flight `onToolCall` prompt.                                    |
| `onToolCall`          | Async approval hook `(call, { signal }) => "run" \| { run: editedInput } \| "deny" \| { deny: string }`.  |
| `connectPrompt`       | Set `false` to suppress OpenBelt's automatic connect sheet on `needs_token`.                              |

Message shapes for `messages`:

- User: `{ role: "user", content: string, files?: [...] }`
- Assistant: `{ role: "assistant", content: string, calls?: [{ id, name, input }] }`
- Tool result: `{ role: "tool", callId: string, name: string, result: json, isError?: boolean }`

`ev.messages` on `done` and `error` contains **only the newly committed messages produced during this call** (excluding your input `prompt` or `messages`), so multi-turn chats append them directly: `history.push(userMsg, ...ev.messages)`. If aborted while paused in `onToolCall`, the uncommitted tool call is omitted so `history` never holds an unpaired tool call.

### Streaming text and web search

```js
import { ai } from "/sdk.js"

const controller = new AbortController()
const userMsg = { role: "user", content: "What are the latest Bun release highlights?" }
let text = ""
const sources = []

for await (const ev of ai.stream({
  messages: [...history, userMsg],
  system: "Answer concisely with citations.",
  webSearch: true,
  tier: "fast",
  signal: controller.signal,
})) {
  if (ev.type === "status") setStatus(ev.detail ?? ev.stage)
  if (ev.type === "delta") {
    text += ev.text
    render(text)
  }
  if (ev.type === "source") {
    sources.push(ev)
    renderSources(sources)
  }
  if (ev.type === "done") history.push(userMsg, ...ev.messages)
  if (ev.type === "error") showError(ev.code, ev.message, ev.url)
}
```

Events emitted by `ai.stream(req)`:

| Event `type`  | Fields                                                                                         | Meaning                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `step`        | `index`                                                                                        | Start of a reasoning or tool step.                                               |
| `status`      | `stage`, `detail?`                                                                             | `"thinking" \| "searching" \| "calling_tool"`.                                   |
| `delta`       | `text`                                                                                         | Streamed text chunk.                                                             |
| `source`      | `title`, `url`                                                                                 | Deduplicated web citation.                                                       |
| `tool_call`   | `id`, `name`, `input`, `readOnly`                                                              | Model requested an app function.                                                 |
| `tool_result` | `id`, `name`, `result`, `isError`                                                              | Function result, or `{ denied: true, reason }` with `isError: true` when denied. |
| `done`        | `text`, `data?`, `sources`, `calls`, `messages`, `usage`                                       | Terminal success.                                                                |
| `error`       | `code`, `message`, `fix?`, `url?`, `retryable`, `partialText`, `sources`, `messages`, `usage?` | Terminal failure or abort.                                                       |

### Structured JSON and files (vision and PDF)

Pass `schema` (OpenBelt JSON Schema) to validate structured output, and `files` with uploaded `files.put()` refs (`file` or `file.id`) or ephemeral browser `File`/`Blob` objects:

```js
import { ai, files } from "/sdk.js"

const uploaded = await files.put(input.files[0])
const { data } = await ai.run({
  prompt: "Extract merchant, date, and total in integer cents.",
  files: [uploaded],
  schema: {
    type: "object",
    properties: {
      merchant: { type: "string" },
      date: { type: "string" },
      totalCents: { type: "integer" },
    },
    required: ["merchant", "totalCents"],
  },
})
```

### App functions as tools and human approval

Pass an explicit allowlist of your app's callable function names in `functions: [...]`. OpenBelt builds strict tool schemas from `openbelt.json`, runs each approved call via `db.fn`, and continues the multi-step loop automatically.

Use `onToolCall(call, { signal })` to gate writes or let the user edit arguments before execution (`call` is `{ id, name, input, readOnly }`):

```js
for await (const ev of ai.stream({
  messages,
  functions: ["listTasks", "createTask"],
  onToolCall: async (call, { signal }) => {
    if (call.readOnly) return "run"
    return await askUserToApprove(call, signal) // "run" | { run: editedInput } | "deny" | { deny: "reason" }
  },
})) {
  // handle delta, tool_call, tool_result, done, error
}
```

- `toolChoice` (`"auto" | "required" | "<functionName>"`) applies to step 0 and resets to `"auto"` on later steps so forced tool calls cannot infinite-loop.
- Combine `schema` with `functions` or `webSearch` freely: OpenBelt routes the final structured answer and validates it against your `schema`.

## Server functions: ctx.ai

Inside `functions/<name>.js`, use `ctx.ai.run(req)` and `ctx.ai.status()`:

```js
// functions/extractReceipt.js
export default async ({ fileId }, { db, ai }) => {
  const { data } = await ai.run({
    prompt: "Extract merchant and totalCents from this receipt.",
    files: [fileId],
    schema: {
      type: "object",
      properties: {
        merchant: { type: "string" },
        totalCents: { type: "integer" },
      },
      required: ["merchant", "totalCents"],
    },
  })
  return await db.collection("receipts").add({ fileId, ...data })
}
```

- `ctx.ai.run` resolves the app's uploaded file IDs directly on the server and records an external effect so a DB conflict never silently re-runs a spent AI call.
- Queries (`"kind": "query"`) cannot call `ctx.ai.run`. Read-only checks (`check_app` with `readonly: true` on a live app) block both browser `ai.stream`/`ai.run` (`POST /_ai/step`) and `ctx.ai.run` unless `OPENBELT_AI_STUB=on`; test AI flows in a preview environment.
- If the viewer has not connected an AI provider yet, `ctx.ai.run` fails with `code: "needs_token"` and a connect `url`, and `db.fn(...)` automatically opens the connect sheet on the page.

## Credentials and errors

OpenBelt resolves credentials per viewer in this order:

1. `OPENBELT_AI_STUB=on`: deterministic offline stub for `check_app` and tests.
2. The viewer's own connected AI provider (`/_ai/connect`, linked from `/connections` and `/settings`): **OpenRouter** (1-click OAuth PKCE), **OpenCode Go**, **OpenAI**, **Anthropic**, **Gemini**, **Other** (custom OpenAI-compatible base URL), or **Sign in with ChatGPT** when `OPENBELT_AI_CHATGPT=on`. Kept sealed and private per person.
3. The workspace's shared AI provider (configured by a workspace admin at `/connections?tab=workspace`, sealed in the workspace's SQLite database).
4. Operator-configured `OPENBELT_AI_API_KEY` (with optional `OPENBELT_AI_BASE_URL` and `OPENBELT_AI_MODEL_FAST` / `OPENBELT_AI_MODEL_BALANCED` / `OPENBELT_AI_MODEL_DEEP`).

> [!NOTE]
> Signed-out visitors never fall back to workspace AI or `OPENBELT_AI_API_KEY`. `ai.status()` returns `{ ready: false, code: "signed_out" }`, and `ai.stream` / `ai.run` return `needs_token`.

When a signed-in viewer has no credentials yet, `ai.stream` and `ai.run` open OpenBelt's connect sheet automatically. Pass `connectPrompt: false` to render your own link using `ev.url` or `status.url`.

### Manage personal accounts and models

In **Connections → AI**, use **Add provider** to keep multiple personal accounts, including two from the same provider. Select a model in a provider row to change its default. Open the account name to make it the default for Studio and apps, reconnect it, or disconnect it. The model picker searches the installed catalog. Availability depends on your provider plan. Stars are saved in this browser.

In **Automations**, open a personal automation and select **Model** to pin an account and model. Changing the Studio default leaves those choices alone. When disconnecting an account, choose replacements for affected automations and, if needed, the default provider. Cancel discards the pending choices. On the Build page, a model choice applies to that Studio draft.

### Hosted prod vs tailnet and local

Credentials never cross instances: connecting a provider on a local or tailnet OpenBelt instance stays sealed in that instance's SQLite data and does not apply to hosted `openbelt.com` (or vice versa).

| Deployment                       | How AI credentials work                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hosted prod (`openbelt.com`)** | Members connect OpenRouter (1-click OAuth) or bring their own API key at `/_ai/connect`. Admins can configure shared Workspace AI on `/connections?tab=workspace`, and operator `OPENBELT_AI_API_KEY` serves as a signed-in fallback. Sign in with ChatGPT is off by default (`OPENBELT_AI_CHATGPT=off`). Public anonymous visitors never consume workspace or operator keys. |
| **Tailnet / self-hosted**        | Members connect their own provider at `/_ai/connect` (via `/connections` or `/settings`), or admins connect one shared workspace provider. Optional `OPENBELT_AI_API_KEY` works as a member fallback.                                                                                                                                                                         |
| **Local (`bun run dev`)**        | Connect OpenRouter, an API key (OpenCode Go, OpenAI, Anthropic, Gemini, or custom URL), or Sign in with ChatGPT at `/_ai/connect`, or set `OPENBELT_AI_API_KEY`.                                                                                                                                                                                                              |

Error codes: `needs_token`, `needs_consent`, `not_allowed`, `unsupported_feature`, `quota_exceeded`, `rate_limited`, `context_too_long`, `refused`, `invalid_output`, `aborted`, `stream_interrupted`, `provider_error`, `check_readonly`.
