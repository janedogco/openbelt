// Wire protocol schemas for OpenBelt Desktop's thin Studio runner <-> WorkspaceDO <-> AgentDO.
// Every message crossing the runner WebSocket is decoded at the boundary with Effect Schema.
import * as Schema from "effect/Schema"

const RunnerProviderName = Schema.Literals(["claude", "codex"])

export type RunnerProviderName = typeof RunnerProviderName.Type

const RunnerProviderSummary = Schema.Struct({
  available: Schema.Boolean,
  email: Schema.optionalKey(Schema.NullOr(Schema.String)),
  subscriptionType: Schema.optionalKey(Schema.NullOr(Schema.String)),
  apiProvider: Schema.optionalKey(Schema.NullOr(Schema.String)),
  planType: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export type RunnerProviderSummary = typeof RunnerProviderSummary.Type

const StudioRunnerEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("meta"),
    provider: Schema.String,
    model: Schema.NullOr(Schema.String),
    sessionId: Schema.NullOr(Schema.String),
    apiKeySource: Schema.optionalKey(Schema.NullOr(Schema.String)),
    subscriptionType: Schema.optionalKey(Schema.NullOr(Schema.String)),
    toolsCount: Schema.optionalKey(Schema.Number),
  }),
  Schema.Struct({
    kind: Schema.Literal("thinking_start"),
  }),
  Schema.Struct({
    kind: Schema.Literal("thinking_delta"),
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool_stream_start"),
    tool: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool_stream_delta"),
    partialJson: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool_stream_end"),
  }),
  Schema.Struct({
    kind: Schema.Literal("text_delta"),
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool_use"),
    toolUseId: Schema.String,
    tool: Schema.String,
    files: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("tool_result"),
    toolUseId: Schema.String,
    tool: Schema.String,
    isError: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("done"),
    status: Schema.Literals(["done", "error", "stopped"]),
    text: Schema.String,
    error: Schema.NullOr(Schema.String),
    sessionId: Schema.NullOr(Schema.String),
    ttftMs: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    durationMs: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    numTurns: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    costUsd: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  }),
])

export type StudioRunnerEvent = typeof StudioRunnerEvent.Type

export const RunnerInbound = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("hello"),
      deviceName: Schema.optionalKey(Schema.String),
      defaultProvider: Schema.NullOr(RunnerProviderName),
      claude: RunnerProviderSummary,
      codex: RunnerProviderSummary,
    }),
    Schema.Struct({
      type: Schema.Literal("ping"),
    }),
    Schema.Struct({
      type: Schema.Literal("event"),
      actorId: Schema.String,
      runId: Schema.String,
      event: StudioRunnerEvent,
    }),
  ]),
)

export const RunnerSocketTag = Schema.Struct({
  socketId: Schema.String,
  personId: Schema.String,
  email: Schema.String,
  deviceId: Schema.String,
  deviceName: Schema.String,
  ready: Schema.Boolean,
  defaultProvider: Schema.NullOr(RunnerProviderName),
  claude: RunnerProviderSummary,
  codex: RunnerProviderSummary,
  connectedAt: Schema.Number,
})

export type RunnerSocketTag = typeof RunnerSocketTag.Type

export type StudioRunnerStatus = {
  readonly connected: boolean
  readonly deviceId: string | null
  readonly deviceName: string | null
  readonly defaultProvider: RunnerProviderName | null
  readonly claude: RunnerProviderSummary | null
  readonly codex: RunnerProviderSummary | null
  readonly connectedAt: number | null
  readonly activeRuns: number
}

export type StudioRunnerDispatchRequest = {
  readonly runId: string
  readonly actorId: string
  readonly app: string
  readonly preview: string
  readonly prompt: string
  readonly instructions: string
  readonly mcpUrl: string
  readonly mcpToken: string
  readonly provider?: RunnerProviderName
  readonly resumeSessionId?: string | null
}
