// What an agent sees of OpenBelt over MCP: two tools. search finds operations (each with its input schema) and the
// workspace's apps and connections; call runs one operation. Every operation is still a tool of the MCP server (the
// openbelt CLI calls them by name), but tools/list shows only these two, and McpDO turns a call into the operation's own
// tools/call before the server sees it (unwrapCall), so its checks, permissions, tool_calls row and metric are the
// operation's own. The harness composes calls (its own code mode, if it has one): OpenBelt runs no second sandbox for it.
import type { McpSchema } from "effect/ai"
import { Base64 } from "effect/encoding"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { Json } from "@openbelt/model"
import { wordsIn } from "../../lib/words.ts"

/** The tools tools/list shows on /mcp. */
const LISTED: ReadonlySet<string> = new Set(["search", "call"])

/**
 * The curated discrete first-party tools exposed on /mcp/directory (for plugin/connector
 * directories that disallow generic search+call dispatchers and require explicit per-tool
 * schemas and annotations).
 */
export const DIRECTORY_TOOLS: ReadonlySet<string> = new Set([
  "whoami",
  "docs",
  "starter_list",
  "starter_add",
  "app_list",
  "app_info",
  "app_files",
  "app_logs",
  "deploy_app",
  "promote_app",
  "check_app",
  "collection_list",
  "collection_add",
  "collection_update",
  "collection_delete",
  "call_function",
])

/** Server instructions shown to clients connected to /mcp/directory. */
export const DIRECTORY_INSTRUCTIONS =
  'OpenBelt builds and runs small web and desktop apps for a workspace (pages, data, functions and native desktop capabilities). Read docs({ page: "apps" }) and docs({ page: "sdk" }) (or docs({ page: "desktop" }) for floating windows and menu-bar apps) before deploying an app, use a preview environment for browser writes, and run check_app to verify the result. Never ask for credentials in chat.'

/** The client whose tools/list has every tool: the openbelt CLI makes a command of each (cli/src/mcp.rs, CLIENT). */
export const LISTS_EVERY_TOOL = "openbelt-cli"

/** How many operations search gives, best first, each with its input schema. */
const OPERATIONS_FOUND = 6

export const CALL_DESCRIPTION =
  'Run one OpenBelt operation: call({ tool: "<operation>", args: { ... } }). search({ query }) finds the operation for a task, with its input schema; search({ query: "" }) lists every operation. args must fit that schema; every call checks your permissions, and a refusal says what to change. For example call({ tool: "docs", args: { page: "apps" } }), call({ tool: "deploy_app", args: { app, files } }).'

export const CALL_INPUT = {
  type: "object",
  properties: {
    tool: {
      type: "string",
      description: 'An operation\'s name from search, e.g. "deploy_app"',
    },
    args: {
      type: "object",
      description: "The operation's input, fitting its input schema from search",
      additionalProperties: true,
    },
  },
  required: ["tool"],
} as const

type Node = { readonly [key: string]: Json }

const isNode = (v: Json | undefined): v is Node =>
  v !== undefined &&
  v !== null &&
  !Predicate.isString(v) &&
  !Predicate.isNumber(v) &&
  !Predicate.isBoolean(v) &&
  !Array.isArray(v)

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const CALL_KEYS: ReadonlySet<string> = new Set(["tool", "args"])

/**
 * What's wrong with call's arguments, or undefined when they name an operation and give it an object. Never guessed: args
 * that aren't an object (a JSON string, say) would otherwise run the operation with nothing, its defaults (token_create's
 * widest), and no word to the agent.
 */
export const callProblem = (asked: Json | undefined): string | undefined => {
  const example = 'call({ tool: "deploy_app", args: { app, files } })'

  if (!isNode(asked)) return `call takes { tool, args }: ${example}`

  const tool = asked["tool"]
  const args = asked["args"]
  const extra = Object.keys(asked).filter((k) => !CALL_KEYS.has(k))

  if (!Predicate.isString(tool) || tool === "" || tool === "call")
    return `call needs tool, an operation's name from search (not "call"), and args, its input: ${example}. search({ query: "<the task>" }) finds the operation.`

  if (extra.length > 0)
    return `call takes only tool and args, not ${extra.join(", ")}: put the operation's input in args, ${example}`

  if (args !== undefined && !isNode(args))
    return `call's args is the operation's input as a JSON object, not ${Array.isArray(args) ? "an array" : `a ${args === null ? "null" : Predicate.isString(args) ? "string" : "value"}`}: call({ tool: "${tool}", args: { ... } }). search gives its input schema.`

  return undefined
}

const unwrapOne = (message: Json): Json => {
  if (!isNode(message) || message["method"] !== "tools/call") return message

  const params = message["params"]

  if (!isNode(params) || params["name"] !== "call") return message

  const asked = params["arguments"]

  // Left as it is, call's own handler refuses it and says why (callProblem).
  if (!isNode(asked) || callProblem(asked) !== undefined) return message

  return Object.assign({}, message, {
    params: Object.assign({}, params, {
      name: asked["tool"],
      arguments: isNode(asked["args"]) ? asked["args"] : {},
    }),
  })
}

/** A JSON-RPC body with each call({ tool, args }) turned into that operation's own tools/call. */
export const unwrapCall = (body: string) =>
  Option.match(decodeJson(body), {
    onNone: () => body,
    onSome: (message) => {
      if (Array.isArray(message)) {
        const mapped = message.map(unwrapOne)

        return mapped.some((item, i) => item !== message[i]) ? JSON.stringify(mapped) : body
      }

      const unwrapped = unwrapOne(message)

      return unwrapped === message ? body : JSON.stringify(unwrapped)
    },
  })

const BASE64_HEADER = "=?base64?"

/** Printable ASCII, not starting or ending in a space: an Mcp-Name header carries it as it is. */
const PLAIN_HEADER = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/

/**
 * The Mcp-Name header a single tools/call body needs (MCP 2026-07-28): the tool's name, base64 between =?base64? and ?=
 * when it isn't plain ASCII. A client without a session sends it, and the server refuses a request whose Mcp-Name isn't
 * the body's tool, so a call({ tool, args }) turned into the operation's own tools/call (unwrapCall) must name the operation.
 */
export const mcpNameOf = (body: string): string | undefined =>
  Option.match(decodeJson(body), {
    onNone: () => undefined,
    onSome: (message) => {
      if (!isNode(message) || message["method"] !== "tools/call") return undefined

      const params = message["params"]
      const name = isNode(params) ? params["name"] : undefined

      if (!Predicate.isString(name)) return undefined

      return PLAIN_HEADER.test(name) && !name.startsWith(BASE64_HEADER)
        ? name
        : `${BASE64_HEADER}${Base64.encode(name)}?=`
    },
  })

/** Whether a JSON-RPC body is a tools/list request. */
export const isToolsList = (body: string) =>
  Option.match(decodeJson(body), {
    onNone: () => false,
    onSome: (m) => isNode(m) && m["method"] === "tools/list",
  })

const NOT_FOUND = /^Tool '([^']*)' not found/

/** A reply to a call of an operation that doesn't exist, told how to find the one it meant. */
export const unknownOperation = (reply: Json): Json => {
  if (!isNode(reply)) return reply

  const error = reply["error"]
  const message = isNode(error) ? error["message"] : undefined
  // wording: effect/ai's McpServer answers a tool it doesn't have with InvalidParams (-32602, as a bad argument) and "Tool '<name>' not found", with no field that tells the two apart.
  const name = Predicate.isString(message) ? NOT_FOUND.exec(message)?.[1] : undefined

  if (name === undefined || !isNode(error)) return reply

  return Object.assign({}, reply, {
    error: Object.assign({}, error, {
      message: `There's no operation "${name}". search({ query: "<the task>" }) finds the operation for it, with its input schema; search({ query: "" }) lists every operation. Run it with call({ tool, args }).`,
    }),
  })
}

/** A tools/list reply with only the listed tools in it. */
export const listedOnly = (reply: Json): Json => filterListed(reply, LISTED)

/** A tools/list reply with only the curated discrete directory tools in it, with unlisted tool references cleaned up. */
export const directoryOnly = (reply: Json): Json => {
  const filtered = filterListed(reply, DIRECTORY_TOOLS)

  if (!isNode(filtered)) return filtered

  const result = filtered["result"]

  if (!isNode(result) || !Array.isArray(result["tools"])) return filtered

  return Object.assign({}, filtered, {
    result: Object.assign({}, result, {
      tools: result["tools"].map((tool) => (isNode(tool) ? directoryToolCopy(tool) : tool)),
    }),
  })
}

const CALL_FUNCTION_DIRECTORY_DESCRIPTION =
  'Run an app\'s function as you (use app_info to see an app\'s functions and input schemas). input is the JSON its signature takes; input that doesn\'t fit its schema is refused before it runs. The result is what it returns, with console lines, run id and attempts, and a note naming input keys it never read. key makes a retry safe (replayed: true). inputs: [...] starts one run per input at the same moment, to test contention. as: "schedule" | "webhook" | "data" | "later" runs it as that trigger would (caller null), to prove one without waiting. preview: "<env>" runs the version there, on its data.'

const DOCS_DIRECTORY_DESCRIPTION =
  "How to build, test, and deploy small web apps in your OpenBelt workspace, a page at a time. With no arguments, the index: each page with a line on what it covers and its sections. page returns one page; page and section one section of it. Read apps and sdk before your first deploy; functions covers sandboxed server functions, schedules, and background jobs; debugging covers browser checks and logs."

const DIRECTORY_COPY_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  [" To find an app for a job, search({ query }) instead.", ""],
  [
    `; a "callback" webhook's key comes only through a link, so test one with webhook_test and key`,
    "",
  ],
  [": function_runs shows its record", ""],
  ["; function_runs has more", ""],
  [". They aren't runs, so function_runs doesn't list them", ""],
]

const rewriteDirectoryText = (text: string): string => {
  let out = text

  for (const [find, replace] of DIRECTORY_COPY_REPLACEMENTS) {
    out = out.replace(find, replace)
  }

  return out
}

const rewriteDescriptions = (value: Json): Json => {
  if (Array.isArray(value)) return value.map(rewriteDescriptions)

  if (!isNode(value)) return value

  const next: Record<string, Json> = {}

  for (const [key, entry] of Object.entries(value)) {
    next[key] =
      key === "description" && Predicate.isString(entry)
        ? rewriteDirectoryText(entry)
        : rewriteDescriptions(entry)
  }

  return next
}

const directoryToolCopy = (tool: Node): Node => {
  const cleaned = rewriteDescriptions(tool)

  if (!isNode(cleaned)) return tool

  if (cleaned["name"] === "call_function") {
    return Object.assign({}, cleaned, { description: CALL_FUNCTION_DIRECTORY_DESCRIPTION })
  }

  if (cleaned["name"] === "docs") {
    return Object.assign({}, cleaned, { description: DOCS_DIRECTORY_DESCRIPTION })
  }

  return cleaned
}

const filterListed = (reply: Json, allow: ReadonlySet<string>): Json => {
  if (!isNode(reply)) return reply

  const result = reply["result"]

  if (!isNode(result) || !Array.isArray(result["tools"])) return reply

  return Object.assign({}, reply, {
    result: Object.assign({}, result, {
      tools: result["tools"].filter(
        (t) => isNode(t) && Predicate.isString(t["name"]) && allow.has(t["name"]),
      ),
    }),
  })
}

/** Rewrite an initialize reply's server instructions for /mcp/directory. */
export const withDirectoryInstructions = (reply: Json): Json => {
  if (!isNode(reply)) return reply

  const result = reply["result"]

  if (!isNode(result) || !Predicate.isString(result["instructions"])) return reply

  return Object.assign({}, reply, {
    result: Object.assign({}, result, { instructions: DIRECTORY_INSTRUCTIONS }),
  })
}

const disallowedDirectoryOne = (message: Json): Json | undefined => {
  if (!isNode(message) || message["method"] !== "tools/call") return undefined

  const params = message["params"]
  const name = isNode(params) ? params["name"] : undefined

  if (!Predicate.isString(name) || DIRECTORY_TOOLS.has(name)) return undefined

  return {
    jsonrpc: "2.0",
    id: message["id"] ?? null,
    error: {
      code: -32602,
      message: `Tool '${name}' is not available on /mcp/directory.`,
    },
  }
}

/**
 * If a JSON-RPC body on /mcp/directory calls a tool outside DIRECTORY_TOOLS, return a JSON-RPC
 * InvalidParams error response; otherwise undefined.
 */
export const disallowedDirectoryReply = (body: string): Json | undefined => {
  const parsed = Option.getOrUndefined(decodeJson(body))

  if (parsed === undefined) return undefined

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      const denied = disallowedDirectoryOne(item)

      if (denied !== undefined) return denied
    }

    return undefined
  }

  return disallowedDirectoryOne(parsed)
}

const STOP = new Set([
  "a",
  "an",
  "the",
  "to",
  "of",
  "for",
  "in",
  "on",
  "my",
  "is",
  "it",
  "and",
  "or",
  "how",
  "do",
  "i",
])

const firstSentence = (text: string) => (text.split(/(?<=\.)\s/)[0] ?? "").slice(0, 200)

/**
 * The operations for a query, best first: a word in the name counts 8, in the description 1. "list apps" finds app_list
 * (plurals are singular, and "app" counts here, unlike in the workspace search). An empty query lists every operation.
 */
export const operationsFor = (tools: ReadonlyArray<McpSchema.Tool>, query: string) => {
  const offered = tools.filter((t) => !LISTED.has(t.name))
  const words = [...new Set(wordsIn(query))].filter((w) => !STOP.has(w))

  if (words.length === 0)
    return offered
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({ tool: t.name, about: firstSentence(t.description ?? "") }))

  return offered
    .flatMap((t) => {
      const name = new Set(wordsIn(t.name.replaceAll("_", " ")))
      const text = new Set(wordsIn(t.description ?? ""))
      const score = words.reduce((n, w) => n + (name.has(w) ? 8 : 0) + (text.has(w) ? 1 : 0), 0)

      return score > 0 ? [{ t, score }] : []
    })
    .toSorted((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name))
    .slice(0, OPERATIONS_FOUND)
    .map(({ t }) => ({
      tool: t.name,
      description: t.description ?? "",
      // SAFETY: an MCP tool's inputSchema is a JSON Schema object (McpSchema.ToolJson), so it is JSON.
      input: t.inputSchema as Json,
    }))
}
