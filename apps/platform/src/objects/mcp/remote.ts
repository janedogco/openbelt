import { member } from "@openbelt/model/contracts"
import { thrown } from "../app/functions.ts"
import {
  type Actor,
  type BatchWrite,
  type Conflict,
  type Denied,
  envProblem,
  type Json,
  type Missing,
  newTrace as mintTrace,
  PersonName,
  Refused,
  TEST_PEOPLE_LIVE,
  testEmail,
  type Webhook,
  WorkspaceId,
  WorkspaceName,
  type Writer,
} from "@openbelt/model"
import { type RuleOp } from "@openbelt/model/rules"
import * as Runtime from "@openbelt/runtime"
import { positive } from "@openbelt/runtime/settings"
import { type SignIn } from "../../auth/session.ts"
import { SCHEME, type SkillEntry, type SkillFile } from "../../lib/skills.ts"
import { McpSchema } from "effect/ai"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as HttpBody from "effect/http/HttpBody"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

export const DEPLOYS_PER_HOUR = positive("OPENBELT_DEPLOYS_PER_HOUR", 1000)

export const DEPLOYS_KEY = "deploys:recent"

/** A tool's trace id, findable by drive trace and /_ops/trace whether or not the tool logs anything under it. */
export const newTrace = () => Runtime.tracedHere(mintTrace())

export const reachOf = (origin: string, signIn: SignIn) => {
  const workspace = URL.canParse(origin) ? new URL(origin).hostname : origin
  const host = `${workspace}/a/<app>`

  if (signIn === "tailscale")
    return `Anyone on the tailnet can open it at ${host}, each signed in as their Tailscale login (db.me() is them; a tagged device is signed out and writes as anonymous). Nobody off the tailnet can reach it.`

  if (signIn === "email")
    return `Whoever signs in to ${workspace} with an email code (a member, or anyone not removed when its joining is open) can open it at ${host}, signed in as themselves (db.me() is them). Anyone else is sent to sign in.`

  return `Only this computer can open it at ${host}, signed in automatically as your local user (db.me() is you). Nothing off this machine can reach it.`
}

export const Reach = Schema.String.annotate({
  description:
    "Who can open the URL: this computer only (local dev), or anyone who reaches the workspace's host",
})

export const Traced = <S extends Schema.Struct.Fields>(fields: S) =>
  Schema.Struct({
    ...fields,
    trace: Schema.String.annotate({
      description: "This call's trace id: app_logs with trace shows what it did",
    }),
  })

export const EnvParam = Schema.Union([Schema.String, Schema.Boolean])

export const Preview = Schema.optionalKey(EnvParam).annotate({
  description:
    "A preview environment's name, e.g. \"triage\": that environment's data (which only its pages see) instead of the live data. The app must be deployed into it.",
})

export const As = Schema.optionalKey(PersonName).annotate({
  description:
    'A test person, e.g. "alice": write as alice@<app>.test, as from her browser (author is hers, and the app\'s rules apply). Only with preview: "<env>".',
})

export const decodeWorkspaceId = Schema.decodeUnknownSync(WorkspaceId)

export const decodeWorkspaceName = Schema.decodeUnknownSync(WorkspaceName)

export const cli = (
  ...commands: ReadonlyArray<
    readonly [usage: string, summary: string, options?: { readonly secretEndpoint?: string }]
  >
) => ({
  "openbelt/cli": commands.map(([usage, summary, options]) =>
    options?.secretEndpoint === undefined
      ? { usage, summary }
      : { usage, summary, secretEndpoint: options.secretEndpoint },
  ),
})

/** How many workspaces one person may make with workspace_create in an hour (counted by ApexDO, with those made in the browser). */
export const WORKSPACES_PER_HOUR = 5

export const SESSION = "mcp-session-id"

/** The header an MCP request names the agent acting for the person with (docs/cli.md, --agent), when its call's _meta doesn't. */
export const AGENT_HEADER = "openbelt-agent"

export const MCP_NAME = "mcp-name"

export const UNKNOWN_SESSION = "x-openbelt-unknown-session"

export type SavedSession = { readonly id: string; readonly initialize: string }

export const KEEP_SESSIONS = 50

export const INITIALIZED = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })

const Initialize = Schema.fromJsonString(
  Schema.Struct({
    method: Schema.Literal("initialize"),
    params: Schema.optionalKey(
      Schema.Struct({ protocolVersion: Schema.optionalKey(Schema.String) }),
    ),
  }),
)

const decodeInitialize = Schema.decodeUnknownOption(Initialize)

export const isInitialize = (body: string) => Option.isSome(decodeInitialize(body))

export const initializeProtocolOf = (body: string) =>
  Option.match(decodeInitialize(body), {
    onNone: () => undefined,
    onSome: (m) => m.params?.protocolVersion,
  })

const InitializedNotification = Schema.fromJsonString(
  Schema.Struct({ method: Schema.Literal("notifications/initialized") }),
)

const decodeInitializedNotification = Schema.decodeUnknownOption(InitializedNotification)

export const isInitializedNotification = (body: string) =>
  body.includes('"notifications/initialized"') && Option.isSome(decodeInitializedNotification(body))

const FastToolsList = Schema.fromJsonString(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.Union([Schema.String, Schema.Number]),
    method: Schema.Literal("tools/list"),
    params: Schema.optionalKey(Schema.Struct({ cursor: Schema.optionalKey(Schema.Undefined) })),
  }),
)

const decodeFastToolsList = Schema.decodeUnknownOption(FastToolsList)

export const fastToolsListId = (body: string) =>
  body.includes('"tools/list"')
    ? Option.map(decodeFastToolsList(body), (m) => m.id)
    : Option.none<string | number>()

const ToolsListResultReply = Schema.Struct({ result: Schema.Json })

export const toolsListResultOf = Schema.decodeUnknownOption(ToolsListResultReply)

const mediaTypesOf = (header: string | undefined) =>
  (header ?? "")
    .split(",")
    .map((part) => part.split(";")[0]?.trim().toLowerCase() ?? "")
    .filter((part) => part !== "")

export const acceptsMcpPost = (
  method: string,
  headers: Readonly<Record<string, string | undefined>>,
  sessionProtocol: string | undefined,
) => {
  if (method !== "POST") return false

  if (headers[MCP_NAME] !== undefined) return false

  if (mediaTypesOf(headers["content-type"])[0] !== "application/json") return false

  const accept = mediaTypesOf(headers["accept"])

  if (!accept.includes("application/json") || !accept.includes("text/event-stream")) return false

  const asked = headers["mcp-protocol-version"]

  if (asked !== undefined && sessionProtocol !== undefined && asked !== sessionProtocol)
    return false

  return true
}

const requestIdOf = (body: string) =>
  Option.match(
    Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Struct({ id: Schema.Union([Schema.String, Schema.Number]) })),
    )(body),
    { onNone: () => null, onSome: ({ id }) => id },
  )

export type Resumed = Data.TaggedEnum<{
  Resumed: { readonly session: string }
  Lost: { readonly reason: string; readonly unknown: boolean }
}>

export const Resumed = Data.taggedEnum<Resumed>()

/**
 * The reply to a request on a session that can't be resumed: 404, which tells an MCP client to
 * start a new session (the spec), with a JSON-RPC error that says so for anyone reading it.
 * -32001 is the code the MCP SDKs use for "session not found".
 */
export const lostSession = (body: string, session: string, reason: string, trace: string) =>
  HttpServerResponse.jsonUnsafe(
    {
      jsonrpc: "2.0",
      id: requestIdOf(body),
      error: {
        code: -32001,
        message: `MCP session ${session} can't be resumed: ${reason}. Start a new session: send initialize again without the mcp-session-id header (MCP clients do this on a 404). Trace ${trace}.`,
        data: { session, reason, trace },
      },
    },
    { status: 404 },
  )

/**
 * A reply read to its end. One message is answered as JSON, as the server answers a result that is ready when its response
 * starts (whether it is depends on the scheduler); more than one (a notification went ahead of the result) stay SSE.
 */
const LIST_CHANGED = /^data: \{"jsonrpc":"2\.0","method":"notifications\/[a-z]+\/list_changed"/

export const whole = (response: HttpServerResponse.HttpServerResponse) => {
  const body = response.body

  if (!Predicate.isTagged(body, "Stream")) return Effect.succeed(response)

  return Stream.mkUint8Array(body.stream).pipe(
    Effect.orDie,
    Effect.map((bytes) => {
      const all = new TextDecoder()
        .decode(bytes)
        .split("\n")
        .filter((line) => line.startsWith("data: "))

      // A list_changed the server broadcasts to replies in flight (its tools registered at the McpDO's start, by a scheduler task
      // that may run before or after the first request begins) is dropped: there are no subscriptions here, a client sees new tools
      // when it lists again (layerHttp's allowSubscriptions), and with it the reply's shape depended on that timing.
      const events = all.filter((line) => !LIST_CHANGED.test(line))

      const [only] = events

      return events.length === 1 && only !== undefined
        ? HttpServerResponse.setBody(response, HttpBody.text(only.slice(6), "application/json"))
        : HttpServerResponse.setBody(response, HttpBody.uint8Array(bytes, body.contentType))
    }),
  )
}

/** A write made as a check's test person, for `user`: judged by the collection's rules, as that person's page would be. */
export const testActor = (user: string, person: Writer): Actor => ({
  writer: person,
  rules: "apply",
  testFor: user,
  groups: [],
})

export const testPeopleIn = (
  app: string,
  env: string | undefined,
  people: ReadonlyArray<string>,
) =>
  people.length === 0 || env !== undefined
    ? Effect.void
    : Effect.fail(
        new Refused({
          message: `${people.map((name) => testEmail(name, app)).join(", ")} ${people.length === 1 ? "is a test person" : "are test people"}, and ${TEST_PEOPLE_LIVE} (deploy_app({ app: "${app}", preview: "<env>", keep_others: true }) puts the live version there), then pass the same preview here.`,
        }),
      )

export const isName = Schema.is(PersonName)

export const envOf = (preview: string | boolean | undefined) => {
  if (preview === undefined || preview === false) return Effect.succeed(undefined)

  if (preview === true) {
    return Effect.fail(
      new Refused({
        message:
          'preview takes a preview environment\'s name, not true: preview: "triage", named after the change. deploy_app({ app, preview: "triage", files }) deploys into it (made on first use, with its own data); put every app the change touches in the same one, then promote_app({ apps: [...], env: "triage" }).',
      }),
    )
  }

  const problem = envProblem(preview)

  return problem === undefined
    ? Effect.succeed(preview)
    : Effect.fail(new Refused({ message: problem }))
}

/**
 * A call into another Durable Object. Its Refused, Denied, Missing or Conflict arrives as a plain
 * {_tag, message} (RPC drops the class), so it's made a Refused for the tool's result: the message
 * says what to do.
 */
export const remote = <A, R>(effect: Effect.Effect<A, Refused | Denied | Missing | Conflict, R>) =>
  effect.pipe(
    Effect.catchTags({
      Refused: (e) => Effect.fail(new Refused({ message: e.message })),
      Denied: (e) => Effect.fail(new Refused({ message: `${e.message} (403): ${e.hint}` })),
      Missing: (e) => Effect.fail(new Refused({ message: e.message })),
      Conflict: (e) => Effect.fail(new Refused({ message: e.message })),
    }),
  )

export const RULE_OPS_OF = {
  add: ["create"],
  set: ["create", "update"],
  update: ["update"],
  delete: ["delete"],
} as const satisfies Record<BatchWrite["op"], ReadonlyArray<RuleOp>>

const decodeJsonText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

export const toolValue = (structured: Json | undefined, text: string): Json =>
  structured !== undefined && structured !== null
    ? structured
    : Option.getOrElse(decodeJsonText(text), () => text)

export const searchWords = (query: string) =>
  query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .flatMap((w) => (w.length > 1 ? [w.replace(/(ing|ed|es|s)$/, "") || w] : []))

export const schemaJson = Schema.decodeUnknownSync(Schema.NullOr(Schema.Json))

export const asThrown = Effect.mapError((e: Refused) => thrown(e.message))

export const howSigned = (
  verify: Webhook["verify"],
  hook: {
    readonly header: string
    readonly prefix: string
    readonly base: string
    readonly shown: string
  },
) => {
  const { header, prefix, base, shown } = hook

  switch (verify) {
    case "none":
      return {
        signing: "Not signed: anyone may POST it (verify: none).",
        test: `curl -X POST '${base}' -H 'content-type: application/json' -d '{"test":true}'`,
      }
    case "callback":
      return {
        signing:
          "Only signed links: a delivery is run only at a link the app's own function made with ctx.webhooks.url (expires and sig in its query), which it hands to the sender; any other POST is a 401 and nothing runs.",
        test: "A function calls ctx.webhooks.url(fn, { key }) and gives the sender its url; curl -X POST '<that url>' -d '{\"test\":true}' runs it.",
      }
    case "token":
      return {
        signing: "The secret is the URL's last segment: POST to url/<secret>.",
        test: `curl -X POST '${base}/${shown}' -H 'content-type: application/json' -d '{"test":true}'`,
      }
    case "stripe":
      return {
        signing: `${header}: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the secret>`,
        test: `body='{"test":true}'; t=$(date +%s); sig=$(printf '%s' "$t.$body" | openssl dgst -sha256 -hmac '${shown}' | sed 's/^.* //'); curl -X POST '${base}' -H 'content-type: application/json' -H "${header}: t=$t,v1=$sig" -d "$body"`,
      }
    default:
      return {
        signing: `${header}: ${prefix}<hex HMAC-SHA256 of the raw body, as sent, with the secret>`,
        test: `body='{"test":true}'; sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac '${shown}' | sed 's/^.* //'); curl -X POST '${base}' -H 'content-type: application/json' -H "${header}: ${prefix}$sig" -d "$body"`,
      }
  }
}

export const SKILL_PAGE = 20

const SKILL_TTL_MS = 60_000

/** A request mcp.ts answers itself: the Skills extension's methods, and resources/read of a skill:// URI. */
const decodeSkillRpc = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Union([Schema.String, Schema.Number]),
      method: Schema.Literals(["skills/list", "skills/get", "resources/read"]),
      params: Schema.optionalKey(
        Schema.Struct({
          uri: Schema.optionalKey(Schema.String),
          cursor: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
)

export const skillRpcOf = (body: string) =>
  Option.getOrUndefined(
    Option.filter(
      decodeSkillRpc(body),
      (rpc) => rpc.method !== "resources/read" || (rpc.params?.uri ?? "").startsWith(SCHEME),
    ),
  )

/** A result of the Skills extension: complete, and cacheable for a minute by this token alone (a workspace's skills are its own). */
export type SkillResult =
  | { readonly skills: ReadonlyArray<SkillEntry>; readonly nextCursor?: string }
  | { readonly skill: SkillEntry }
  | { readonly contents: ReadonlyArray<SkillFile> }

export const skillResult = (id: string | number, result: SkillResult) =>
  HttpServerResponse.jsonUnsafe({
    jsonrpc: "2.0",
    id,
    result: { resultType: "complete", ...result, ttlMs: SKILL_TTL_MS, cacheScope: "private" },
  })

export const skillError = (id: string | number, code: number, message: string) =>
  HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id, error: { code, message } })

export const toolError = (message: string) =>
  new McpSchema.CallToolResult({ isError: true, content: [{ type: "text", text: message }] })

const encodeCallToolResult = Schema.encodeSync(McpSchema.CallToolResult)

const decodeWireRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

export const wireCallToolResult = (
  result: McpSchema.CallToolResult,
): Readonly<Record<string, Json>> => decodeWireRecord(JSON.stringify(encodeCallToolResult(result)))

export const CATALOG_APPS = 10

export const codePath = (root: string, ...names: ReadonlyArray<string>) =>
  `${root}${names.map(member).join("")}`

export const toolPath = (root: string, qualified: string) => {
  const dot = qualified.indexOf(".")

  return dot === -1
    ? codePath(root, qualified)
    : codePath(root, qualified.slice(0, dot), qualified.slice(dot + 1))
}

export const pathNames = (path: string) => {
  const names = [...path.matchAll(/\[\s*(["'])(.*?)\1\s*\]|[^.[\]\s]+/g)].map((m) => m[2] ?? m[0])

  return names[0] === "workspace" ? names.slice(1) : names
}

export const LISTED_MAX = 25

export const ENVS_NAMED = 10

export const TOOLS_LISTED = 60

const ElicitAction = Schema.decodeUnknownOption(
  Schema.Struct({ action: Schema.Literals(["accept", "decline", "cancel"]) }),
)

export const supportsUrlElicitation = (request: {
  readonly protocolVersion: string
  readonly clientCapabilities: McpSchema.ClientCapabilities
}) =>
  request.protocolVersion === "2026-07-28" &&
  request.clientCapabilities.elicitation?.url !== undefined

export const supportsUrlElicitation2025 = (request: {
  readonly protocolVersion: string
  readonly clientCapabilities: McpSchema.ClientCapabilities
}) =>
  request.protocolVersion === "2025-11-25" &&
  request.clientCapabilities.elicitation?.url !== undefined

const URL_ELICITATION_REQUIRED_CODE = -32042

const URL_ELICITATION_META = "openbelt/urlElicitation"

const UrlElicitationMeta = Schema.decodeUnknownOption(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.Union([Schema.String, Schema.Number, Schema.Null]),
    result: Schema.Struct({
      _meta: Schema.Struct({
        [URL_ELICITATION_META]: Schema.Struct({
          mode: Schema.Literal("url"),
          elicitationId: Schema.String,
          url: Schema.String,
          message: Schema.String,
        }),
      }),
    }),
  }),
)

/** Sentinel tool result that McpDO turns into a JSON-RPC -32042 URLElicitationRequiredError on MCP 2025-11-25. */
export const urlElicitationErrorResult = (message: string, url: string) =>
  new McpSchema.CallToolResult({
    isError: true,
    content: [{ type: "text", text: `${message} ${url}` }],
    _meta: {
      [URL_ELICITATION_META]: {
        mode: "url",
        elicitationId: crypto.randomUUID(),
        url,
        message,
      },
    },
  })

export const upgradeUrlElicitationError = (reply: Json): Json =>
  Option.match(UrlElicitationMeta(reply), {
    onNone: () => reply,
    onSome: (parsed) => {
      const elicitation = parsed.result["_meta"][URL_ELICITATION_META]

      return {
        jsonrpc: "2.0",
        id: parsed.id,
        error: {
          code: URL_ELICITATION_REQUIRED_CODE,
          message: elicitation.message,
          data: {
            elicitations: [elicitation],
          },
        },
      }
    },
  })

export const elicitActionOf = (
  request: {
    readonly inputResponses?: Readonly<Record<string, Readonly<Record<string, Json>>>> | undefined
  },
  key: string,
) =>
  Option.getOrUndefined(
    Option.flatMap(Option.fromNullishOr(request.inputResponses?.[key]), (raw) =>
      Option.map(ElicitAction(raw), (r) => r.action),
    ),
  )

export const elicitUrl = (key: string, message: string, url: string, state: string) =>
  new McpSchema.InputRequired({
    requestState: state,
    inputRequests: {
      [key]: {
        method: "elicitation/create",
        params: {
          mode: "url",
          message,
          url,
          elicitationId: crypto.randomUUID(),
        },
      },
    },
  })
