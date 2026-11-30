// Studio agent protocol schemas, MCP reply decoding, tool label/file formatters, and
// ConversationView -> StudioView projection for AgentDO.
import type { ConversationView } from "@earendil-works/pi-durable"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import { type Json, WorkspaceId, WorkspaceName } from "@openbelt/model"

export const MAX_TURNS = 30

const ITEMS = 80

const About = Schema.Struct({
  workspace: Schema.Struct({ id: WorkspaceId, name: WorkspaceName }),
  app: Schema.String,
  person: Schema.Struct({ id: Schema.String, email: Schema.String }),
  origin: Schema.String,
})

export type AgentAbout = typeof About.Type

export const Kept = Schema.fromJsonString(
  Schema.Struct({ ...About.fields, preview: Schema.String }),
)

export type ConnectState = {
  readonly needsConnect: boolean
  readonly connectUrl: string | null
}

export type ModelDebugInfo = {
  readonly model: string
  readonly provider: string
  readonly authKind: string
  readonly error?: string
}

type MutableStepItem = {
  kind: "step"
  id: string
  tool: string
  label: string
  failed: boolean
  version?: string
  files?: ReadonlyArray<string>
}

type StudioItem =
  | { readonly kind: "you"; readonly id: string; readonly text: string }
  | { readonly kind: "thought"; readonly id: string; readonly text: string }
  | { readonly kind: "agent"; readonly id: string; readonly text: string }
  | {
      readonly kind: "step"
      readonly id: string
      readonly tool: string
      readonly label: string
      readonly failed: boolean
      readonly version?: string
      readonly files?: ReadonlyArray<string>
    }

export type StudioView = {
  readonly app: string
  readonly preview: string | null
  readonly state: "idle" | "working"
  readonly step: string | null
  readonly runningTool: string | null
  readonly startedAt: number | null
  readonly text: string
  readonly queued: ReadonlyArray<string>
  readonly items: ReadonlyArray<StudioItem>
  readonly draftVersion: string | null
  readonly ended: string | null
  readonly needsConnect: boolean
  readonly connectUrl: string | null
}

const RpcReply = Schema.Struct({
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
})

export const Initialized = Schema.Struct({ instructions: Schema.optionalKey(Schema.String) })

export const Listed = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.optionalKey(Schema.String),
      inputSchema: Schema.Record(Schema.String, Schema.Json),
      annotations: Schema.optionalKey(
        Schema.Struct({ readOnlyHint: Schema.optionalKey(Schema.Boolean) }),
      ),
    }),
  ),
})

export const Called = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optionalKey(Schema.String),
      data: Schema.optionalKey(Schema.String),
      mimeType: Schema.optionalKey(Schema.String),
    }),
  ),
  isError: Schema.optionalKey(Schema.Boolean),
  structuredContent: Schema.optionalKey(Schema.Json),
})

export const Versioned = Schema.Struct({ version: Schema.String })

const StepDetails = Schema.Struct({
  tool: Schema.String,
  label: Schema.String,
  version: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
})

const LiveDocRecord = Schema.Struct({
  run: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ startedAt: Schema.optionalKey(Schema.Number) })),
  ),
  generation: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        attempt: Schema.optionalKey(Schema.Number),
        retry: Schema.optionalKey(
          Schema.Struct({
            at: Schema.Number,
            error: Schema.String,
          }),
        ),
        message: Schema.optionalKey(
          Schema.Struct({
            content: Schema.optionalKey(
              Schema.Array(
                Schema.Struct({
                  type: Schema.String,
                  text: Schema.optionalKey(Schema.String),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  ),
  tools: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        status: Schema.String,
        details: Schema.optionalKey(Schema.Json),
      }),
    ),
  ),
  runFailure: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        reason: Schema.String,
        detail: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
})

const InboxDocRecord = Schema.Struct({
  items: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        mode: Schema.String,
        content: Schema.Json,
      }),
    ),
  ),
})

const InputContent = Schema.Union([
  Schema.String,
  Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })),
])

const JsonRecord = Schema.Record(Schema.String, Schema.Json)

const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(RpcReply))

const decodeDetails = Schema.decodeUnknownOption(StepDetails)

export const decodeLive = Schema.decodeUnknownOption(LiveDocRecord)

const decodeInbox = Schema.decodeUnknownOption(InboxDocRecord)

const decodeInput = Schema.decodeUnknownOption(InputContent)

export const decodeJsonRecord = Schema.decodeUnknownOption(JsonRecord)

export const replyOf = (text: string) => {
  const direct = decodeReply(text)

  if (Option.isSome(direct)) return direct

  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue
    const found = decodeReply(line.slice(5).trim())

    if (Option.isSome(found)) return found
  }

  return Option.none()
}

export type StudioAppSnapshot = {
  readonly liveVersion: string | null
  readonly previewVersion: string | null
  readonly files: ReadonlyArray<string>
}

export const EMPTY_SNAPSHOT: StudioAppSnapshot = {
  liveVersion: null,
  previewVersion: null,
  files: [],
}

const DeployArgs = Schema.Struct({
  files: Schema.optionalKey(Schema.Array(Schema.Struct({ path: Schema.String }))),
  edits: Schema.optionalKey(Schema.Array(Schema.Struct({ path: Schema.String }))),
  keep_others: Schema.optionalKey(Schema.Boolean),
  delete: Schema.optionalKey(Schema.Array(Schema.String)),
})

export const decodeDeployArgs = Schema.decodeUnknownOption(DeployArgs)

export const filesOf = (tool: string, input: Json): Array<string> => {
  if (tool !== "deploy_app") return []
  const parsed = Option.getOrUndefined(decodeDeployArgs(input))

  if (parsed === undefined) return []

  return [...new Set([...(parsed.files ?? []), ...(parsed.edits ?? [])].map((f) => f.path))]
}

export const labelOf = (tool: string, files: ReadonlyArray<string>): string => {
  switch (tool) {
    case "docs":
    case "skills":
      return "Read docs"
    case "app_info":
      return "Inspect app"
    case "app_files":
      return "Read app files"
    case "app_diff":
      return "Compare versions"
    case "deploy_app":
      return files.length === 0
        ? "Deploy draft"
        : files.length <= 2
          ? `Deploy ${files.join(", ")}`
          : `Deploy ${files.slice(0, 2).join(", ")} +${files.length - 2}`
    case "check_app":
      return "Check draft in browser"
    case "app_logs":
    case "function_runs":
      return "Read logs"
    case "collection_list":
      return "Read data"
    case "collection_add":
    case "collection_update":
    case "collection_delete":
      return "Update data"
    case "call_function":
      return "Run function"
    case "preview_reset":
      return "Reset draft data"
    case "connections":
    case "connection_call":
      return "Use connection"
    default:
      return tool
  }
}

const textOf = (
  content: string | ReadonlyArray<{ readonly type: string; readonly text?: string | undefined }>,
) =>
  Predicate.isString(content)
    ? content
    : content
        .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
        .join("")

const endedSaid = (reason: string, detail: string | undefined) =>
  reason === "aborted"
    ? "Stopped."
    : reason === "model_error" || reason === "no_model"
      ? (detail ?? "The model request failed.")
      : reason === "turn_limit"
        ? `Stopped after ${MAX_TURNS} steps. Send a message to continue.`
        : reason === "nothing_to_answer"
          ? null
          : "Interrupted. Send a message to continue."

export const viewOf = (
  app: string,
  preview: string | null,
  value: ConversationView | undefined,
  connectInfo: ConnectState,
  fallbackStartedAt: number | null = null,
): StudioView => {
  if (value === undefined) {
    return {
      app,
      preview,
      state: "idle",
      step: null,
      runningTool: null,
      startedAt: null,
      text: "",
      queued: [],
      items: [],
      draftVersion: null,
      ended: null,
      needsConnect: connectInfo.needsConnect,
      connectUrl: connectInfo.connectUrl,
    }
  }

  const items: Array<StudioItem> = []
  let draftVersion: string | null = null

  for (const entry of value.entries) {
    const message = entry.model?.[0]

    if (message === undefined) continue

    if (message.role === "user" && entry.kind === "pi.user") {
      items.push({ kind: "you", id: String(entry.id), text: textOf(message.content) })
    } else if (message.role === "assistant") {
      const thought = message.content
        .flatMap((part) =>
          part.type === "thinking" && part.thinking !== "" ? [part.thinking] : [],
        )
        .join("\n\n")
        .trim()

      if (thought !== "")
        items.push({ kind: "thought", id: `thought-${String(entry.id)}`, text: thought })

      const text = textOf(
        message.content.flatMap((part) => (part.type === "text" ? [part] : [])),
      ).trim()

      if (text !== "") items.push({ kind: "agent", id: String(entry.id), text })
    } else if (message.role === "toolResult") {
      const details = Option.getOrUndefined(decodeDetails(message.details))

      if (details?.version !== undefined && !message.isError) draftVersion = details.version

      const stepItem: MutableStepItem = {
        kind: "step",
        id: String(entry.id),
        tool: details?.tool ?? message.toolName,
        label: details?.label ?? message.toolName,
        failed: message.isError,
      }

      if (details?.version !== undefined) stepItem.version = details.version

      if (details?.files !== undefined && details.files.length > 0) stepItem.files = details.files

      items.push(stepItem)
    }
  }

  const live = Option.getOrUndefined(decodeLive(value.docs["pi.live"] ?? {}))
  const inbox = Option.getOrUndefined(decodeInbox(value.docs["pi.inbox"] ?? { items: [] }))
  const running = live?.tools?.find((slot) => slot.status === "running")
  const runningDetails = Option.getOrUndefined(decodeDetails(running?.details))
  const activeRun = live?.run !== undefined && live?.run !== null
  const retrying = live?.generation?.retry !== undefined
  const failure = live?.runFailure ?? undefined

  return {
    app,
    preview,
    state: activeRun ? "working" : "idle",
    step: activeRun
      ? (runningDetails?.label ??
        (running !== undefined
          ? labelOf(running.name, [])
          : retrying
            ? "Retrying…"
            : live?.generation !== undefined && live?.generation !== null
              ? "Thinking"
              : "Working"))
      : null,
    runningTool: activeRun ? (running?.name ?? null) : null,
    startedAt: activeRun ? (live?.run?.startedAt ?? fallbackStartedAt) : null,
    text: textOf(live?.generation?.message?.content ?? []),
    queued: (inbox?.items ?? []).flatMap((item) =>
      item.mode === "write"
        ? []
        : Option.match(decodeInput(item.content), {
            onNone: () => [],
            onSome: (input) => [textOf(input)],
          }),
    ),
    items: items.slice(-ITEMS),
    draftVersion,
    ended: !activeRun && failure !== undefined ? endedSaid(failure.reason, failure.detail) : null,
    needsConnect: connectInfo.needsConnect,
    connectUrl: connectInfo.connectUrl,
  }
}
