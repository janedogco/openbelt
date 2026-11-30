import type * as Deferred from "effect/Deferred"
import type * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { Json, Refused } from "@openbelt/model"
import type * as Runtime from "@openbelt/runtime"

export const PROTOCOL = "2025-11-25"

export const PROTOCOL_2026 = "2026-07-28"

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks"

export const CLIENT_INFO = { name: "openbelt", version: "1.0.0" } as const

export const TASK_POLL_DEFAULT_MS = 500

export const TASK_POLL_MIN_MS = 100

export const TASK_POLL_MAX_MS = 5_000

const MAX_RESULT_CHARS = 100_000

/** How long a server has to answer initialize and tools/list. */
export const OPEN_MS = 20_000

/**
 * How long a tool call may take: some run for minutes (a model run, a crawl). Waiting holds nothing: the request and every read
 * of its streamed answer leave the object's turn (runtime/events.ts yieldOnFetch).
 */
export const CALL_MS = 600_000

/**
 * The most a connection's server may answer one call with: past it the rest isn't read. Every byte read is held in the platform
 * process until the reply is decoded: a server that answered tools/list with 1.2 GB ended the process (out of memory).
 */
export const MAX_REPLY_BYTES = 16 * 1024 * 1024

export type UpstreamTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: Json
  readonly annotations: Json
  readonly readOnly: boolean
}

export type UpstreamCredential =
  | {
      readonly kind: "unsigned"
      readonly token: string | undefined
      readonly challenged: (challenge: string) => Effect.Effect<never, Refused, Runtime.HoldingTurn>
    }
  | {
      readonly kind: "signed_in"
      readonly token: string
      readonly renew: Effect.Effect<string, Refused, Runtime.HoldingTurn>
      readonly turnedDown: Effect.Effect<void, never, Runtime.HoldingTurn>
      readonly missingScope: (scope: string) => Refused
    }

export type UpstreamCallHooks = {
  readonly onTaskStarted?: ((statusMessage: string) => Effect.Effect<void>) | undefined
  readonly onProgress?: ((statusMessage: string) => Effect.Effect<void>) | undefined
  readonly cancelSignal?: Deferred.Deferred<void> | undefined
  readonly isCancelled?: (() => boolean) | undefined
}

export type Upstream = {
  readonly connection: string
  readonly url: string
  readonly key: string
  readonly credential: UpstreamCredential
}

export const tokenOf = (upstream: Upstream) => upstream.credential.token

export type Attempt = Upstream & { readonly renewed: boolean }

const RpcReply = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String, Schema.Null])),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
})

export type RpcReply = typeof RpcReply.Type

export const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(RpcReply))

const ListedTool = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  inputSchema: Schema.optionalKey(Schema.Json),
  annotations: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
})

const ToolsPage = Schema.Struct({
  tools: Schema.Array(ListedTool),
  nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const decodeToolsPage = Schema.decodeUnknownOption(Schema.fromJsonString(ToolsPage))

const InitializeResult = Schema.Struct({
  protocolVersion: Schema.String,
  capabilities: Schema.optionalKey(
    Schema.Struct({
      extensions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
})

export const decodeInitialize = Schema.decodeUnknownOption(InitializeResult)

const DiscoverResult = Schema.Struct({
  supportedVersions: Schema.Array(Schema.String),
  capabilities: Schema.optionalKey(
    Schema.Struct({
      extensions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
})

export const decodeDiscover = Schema.decodeUnknownOption(DiscoverResult)

const UpstreamSkillResource = Schema.Struct({
  uri: Schema.String,
  digest: Schema.String,
  size: Schema.Number,
})

const UpstreamSkillFrontmatter = Schema.StructWithRest(
  Schema.Struct({
    name: Schema.String,
    description: Schema.String,
    license: Schema.optionalKey(Schema.String),
    compatibility: Schema.optionalKey(Schema.String),
    metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    "allowed-tools": Schema.optionalKey(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Json)],
)

const UpstreamSkillEntry = Schema.Struct({
  uri: Schema.String,
  frontmatter: UpstreamSkillFrontmatter,
  resources: Schema.Array(UpstreamSkillResource),
})

export type UpstreamSkillEntry = typeof UpstreamSkillEntry.Type

const SkillsPage = Schema.Struct({
  skills: Schema.Array(UpstreamSkillEntry),
  nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const decodeSkillsPage = Schema.decodeUnknownOption(Schema.fromJsonString(SkillsPage))

const ReadResourceResult = Schema.Struct({
  contents: Schema.Array(
    Schema.Struct({
      uri: Schema.String,
      mimeType: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
      blob: Schema.optionalKey(Schema.String),
    }),
  ),
})

export const decodeReadResource = Schema.decodeUnknownOption(
  Schema.fromJsonString(ReadResourceResult),
)

export type UpstreamResourceContent =
  | { readonly mimeType: string; readonly text: string }
  | { readonly mimeType: string; readonly blob: string }

const ToolResult = Schema.Struct({
  content: Schema.Array(Schema.Json),
  structuredContent: Schema.optionalKey(Schema.Json),
  isError: Schema.optionalKey(Schema.Boolean),
})

export type ToolResult = typeof ToolResult.Type

export const decodeToolResult = Schema.decodeUnknownOption(Schema.fromJsonString(ToolResult))

const TaskStatus = Schema.Literals([
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled",
])

const UpstreamTask = Schema.Struct({
  taskId: Schema.String,
  status: TaskStatus,
  statusMessage: Schema.optionalKey(Schema.String),
  pollIntervalMs: Schema.optionalKey(Schema.Number),
  ttlMs: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  result: Schema.optionalKey(ToolResult),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
})

export type UpstreamTask = typeof UpstreamTask.Type

const CreateTaskReply = Schema.Struct({
  resultType: Schema.Literal("task"),
  ...UpstreamTask.fields,
})

export const decodeCreateTask = Schema.decodeUnknownOption(Schema.fromJsonString(CreateTaskReply))

export const decodeTaskReply = Schema.decodeUnknownOption(Schema.fromJsonString(UpstreamTask))

export type Session = {
  readonly id: string | undefined
  readonly protocol: string
  readonly hasSkills: boolean
}

export type Sent = {
  readonly status: number
  readonly session: string | undefined
  readonly reply: RpcReply | undefined
  readonly challenge: string | null
  readonly said: string
  readonly retryAfter: string | null
  /** Its reply went past MAX_REPLY_BYTES and wasn't read. */
  readonly tooLarge: boolean
}

const decodeText = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
    Schema.Struct({
      type: Schema.Literal("resource"),
      resource: Schema.Struct({ text: Schema.String }),
    }),
  ]),
)

const blockText = (block: Json) =>
  Option.map(decodeText(block), (b) => (b.type === "text" ? b.text : b.resource.text))

export const capped = (result: ToolResult): ToolResult => {
  if (JSON.stringify(result).length <= MAX_RESULT_CHARS) return result

  let left = MAX_RESULT_CHARS

  const content = result.content.map((block): Json => {
    const said = Option.getOrUndefined(blockText(block))

    if (said === undefined) return block

    const kept = said.slice(0, Math.max(0, left))

    left -= kept.length

    return kept.length === said.length
      ? block
      : {
          type: "text",
          text: `${kept}\n... (OpenBelt cut this: the server's reply was ${said.length} characters, past the ${MAX_RESULT_CHARS} a result keeps; ask for less)`,
        }
  })

  return { content, isError: result.isError ?? false }
}

export const textOf = (result: ToolResult) =>
  result.content.flatMap((block) => Option.toArray(blockText(block))).join("\n")
