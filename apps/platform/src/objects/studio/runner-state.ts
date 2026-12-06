// Durable conversation & live streaming state for external Desktop Studio runner turns inside AgentDO.
// Persists items + provider session IDs in AgentDO's KV store, shares OpenBelt's single
// createDeployHtmlExtractor / labelOf / toolStreamLabel helpers, and projects straight into StudioView.
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { Kv } from "@openbelt/runtime/storage"
import type { AgentStreamActivity } from "./agent-model.ts"
import { labelOf, type ModelDebugInfo, type StudioItem, type StudioView } from "./agent-protocol.ts"
import type { RunnerProviderName, StudioRunnerEvent } from "../workspace/studio-runner-protocol.ts"
import {
  createDeployHtmlExtractor,
  type DeployHtmlExtractor,
  formatBytes,
  toolStreamLabel,
} from "./stream.ts"

const MAX_ITEMS = 80

const STREAM_THROTTLE_MS = 150

const KV_ITEMS = "runner:items"

const KV_SESSIONS = "runner:sessions"

const KV_ENDED = "runner:ended"

const StoredItemSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("you"), id: Schema.String, text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("thought"), id: Schema.String, text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("agent"), id: Schema.String, text: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("step"),
    id: Schema.String,
    tool: Schema.String,
    label: Schema.String,
    failed: Schema.Boolean,
    version: Schema.optionalKey(Schema.String),
    files: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
])

const StoredItems = Schema.fromJsonString(Schema.Array(StoredItemSchema))

const RunnerSessions = Schema.Struct({
  claude: Schema.optionalKey(Schema.String),
  codex: Schema.optionalKey(Schema.String),
})

type RunnerSessions = typeof RunnerSessions.Type

const StoredSessions = Schema.fromJsonString(RunnerSessions)

const decodeItems = Schema.decodeUnknownOption(StoredItems)

const decodeSessions = Schema.decodeUnknownOption(StoredSessions)

type ActiveTurn = {
  readonly runId: string
  readonly provider: RunnerProviderName
  readonly deviceId: string
  readonly startedAt: number
  step: string
  runningTool: string | null
  text: string
  textChunkCount: number
  thinkingAcc: string
  activeToolName: string | null
  readonly extractor: DeployHtmlExtractor
  toolArgBytes: number
  lastDraftAt: number
  lastActivityAt: number
  emittedDraft: boolean
  deployedOk: boolean
  readonly toolMeta: Map<
    string,
    { readonly tool: string; readonly label: string; readonly files: ReadonlyArray<string> }
  >
  readonly seenToolResults: Set<string>
  liveStepCount: number
}

export type RunnerEventOutcome = {
  readonly needsBroadcast: boolean
  readonly needsRefreshSnapshot: boolean
  readonly modelDebug?: ModelDebugInfo
}

export const createAgentRunnerState = (deps: {
  readonly kv: Kv
  readonly onDraftHtml: (html: string | null) => void
  readonly onActivity: (activity: AgentStreamActivity | null) => void
}) => {
  const { kv, onDraftHtml, onActivity } = deps

  let active: ActiveTurn | null = null

  const initialItemsRaw = kv.get<string>(KV_ITEMS)

  let cachedItems: Array<StudioItem> =
    initialItemsRaw === undefined
      ? []
      : [...Option.getOrElse(decodeItems(initialItemsRaw), () => [])]

  const initialSessionsRaw = kv.get<string>(KV_SESSIONS)

  let cachedSessions: RunnerSessions =
    initialSessionsRaw === undefined
      ? {}
      : Option.getOrElse(decodeSessions(initialSessionsRaw), (): RunnerSessions => ({}))

  let cachedEnded: string | null = kv.get<string>(KV_ENDED) ?? null

  const writeItems = (items: ReadonlyArray<StudioItem>) => {
    cachedItems = items.slice(-MAX_ITEMS)
    kv.put(KV_ITEMS, JSON.stringify(cachedItems))
  }

  const appendItem = (item: StudioItem) => {
    writeItems([...cachedItems, item])
  }

  const saveSession = (provider: RunnerProviderName, sessionId: string | null) => {
    if (sessionId === null || sessionId.trim() === "") return

    const next: RunnerSessions =
      provider === "claude"
        ? { ...cachedSessions, claude: sessionId.trim() }
        : { ...cachedSessions, codex: sessionId.trim() }

    cachedSessions = next
    kv.put(KV_SESSIONS, JSON.stringify(next))
  }

  const writeEnded = (msg: string | null) => {
    cachedEnded = msg

    if (msg === null) kv.delete(KV_ENDED)
    else kv.put(KV_ENDED, msg)
  }

  const flushActiveText = (turn: ActiveTurn) => {
    const trimmed = turn.text.trim()

    if (trimmed === "") return
    turn.text = ""
    turn.textChunkCount += 1
    appendItem({
      kind: "agent",
      id: `agent-${turn.runId}-${turn.textChunkCount}`,
      text: trimmed,
    })
  }

  const flushDraft = (turn: ActiveTurn, force: boolean) => {
    const now = Date.now()

    if (!force && now - turn.lastDraftAt < STREAM_THROTTLE_MS) return
    const html = turn.extractor.html()

    if (html === null || html.length < 80) return
    turn.lastDraftAt = now
    turn.emittedDraft = true
    onDraftHtml(html)
  }

  const flushActivity = (turn: ActiveTurn, force: boolean) => {
    const now = Date.now()

    if (!force && now - turn.lastActivityAt < STREAM_THROTTLE_MS) return
    turn.lastActivityAt = now

    if (turn.activeToolName !== null) {
      const isDeploy = turn.activeToolName === "deploy_app"
      const file = isDeploy ? turn.extractor.currentFile() : null
      const bytes = isDeploy ? turn.extractor.bytes() : turn.toolArgBytes

      onActivity({
        step: toolStreamLabel(turn.activeToolName, file),
        meta: bytes > 0 ? formatBytes(bytes) : null,
        thinking: turn.thinkingAcc,
        detail: isDeploy ? turn.extractor.tail(1600) : "",
      })

      return
    }

    if (turn.thinkingAcc !== "") {
      onActivity({
        step: "Thinking",
        meta: null,
        thinking: turn.thinkingAcc,
        detail: "",
      })
    }
  }

  const beginTurn = (
    runId: string,
    userText: string,
    requestId: string,
    provider: RunnerProviderName,
    deviceId: string,
  ) => {
    writeEnded(null)
    appendItem({ kind: "you", id: `you-${requestId}`, text: userText })
    onActivity(null)

    active = {
      runId,
      provider,
      deviceId,
      startedAt: Date.now(),
      step: "Thinking",
      runningTool: null,
      text: "",
      textChunkCount: 0,
      thinkingAcc: "",
      activeToolName: null,
      extractor: createDeployHtmlExtractor(),
      toolArgBytes: 0,
      lastDraftAt: 0,
      lastActivityAt: 0,
      emittedDraft: false,
      deployedOk: false,
      toolMeta: new Map(),
      seenToolResults: new Set(),
      liveStepCount: 0,
    }
  }

  const handleEvent = (runId: string, event: StudioRunnerEvent): RunnerEventOutcome => {
    if (active === null || active.runId !== runId) {
      return { needsBroadcast: false, needsRefreshSnapshot: false }
    }

    const turn = active

    switch (event.kind) {
      case "meta": {
        saveSession(turn.provider, event.sessionId)

        return {
          needsBroadcast: false,
          needsRefreshSnapshot: false,
          modelDebug: {
            model: event.model ?? turn.provider,
            provider: event.provider,
            authKind: event.apiKeySource ?? event.subscriptionType ?? "desktop-local",
          },
        }
      }

      case "thinking_start": {
        turn.step = "Thinking"
        turn.runningTool = null

        return { needsBroadcast: true, needsRefreshSnapshot: false }
      }

      case "thinking_delta": {
        if (event.text !== "") {
          turn.thinkingAcc += event.text
          flushActivity(turn, false)
        }

        return { needsBroadcast: false, needsRefreshSnapshot: false }
      }

      case "tool_stream_start": {
        turn.activeToolName = event.tool
        turn.toolArgBytes = 0

        if (event.tool === "deploy_app") turn.extractor.reset()
        flushActivity(turn, true)

        return { needsBroadcast: false, needsRefreshSnapshot: false }
      }

      case "tool_stream_delta": {
        turn.toolArgBytes += event.partialJson.length

        if (turn.activeToolName === "deploy_app") {
          if (turn.extractor.push(event.partialJson)) flushDraft(turn, false)
        }

        flushActivity(turn, false)

        return { needsBroadcast: false, needsRefreshSnapshot: false }
      }

      case "tool_stream_end": {
        if (turn.activeToolName === "deploy_app") flushDraft(turn, true)
        turn.activeToolName = null
        onActivity(null)

        return { needsBroadcast: false, needsRefreshSnapshot: false }
      }

      case "text_delta": {
        turn.text += event.text

        return { needsBroadcast: true, needsRefreshSnapshot: false }
      }

      case "tool_use": {
        const files = event.files ?? []
        const label = labelOf(event.tool, files)

        if (event.toolUseId !== "") {
          turn.toolMeta.set(event.toolUseId, { tool: event.tool, label, files })
        }

        onActivity(null)
        flushActiveText(turn)
        turn.step = label
        turn.runningTool = event.tool

        return { needsBroadcast: true, needsRefreshSnapshot: false }
      }

      case "tool_result": {
        const meta = event.toolUseId !== "" ? turn.toolMeta.get(event.toolUseId) : undefined
        const toolName = meta?.tool ?? (event.tool !== "" ? event.tool : "tool")
        const files = meta?.files ?? []
        const label = meta?.label ?? labelOf(toolName, files)

        const dedupeKey =
          event.toolUseId !== "" ? event.toolUseId : `${toolName}-${turn.liveStepCount + 1}`

        if (!turn.seenToolResults.has(dedupeKey)) {
          turn.seenToolResults.add(dedupeKey)
          turn.liveStepCount += 1
          const stepId = `step-${turn.runId}-${turn.liveStepCount}`

          const stepItem: StudioItem =
            files.length > 0
              ? {
                  kind: "step",
                  id: stepId,
                  tool: toolName,
                  label,
                  failed: event.isError,
                  files,
                }
              : {
                  kind: "step",
                  id: stepId,
                  tool: toolName,
                  label,
                  failed: event.isError,
                }

          appendItem(stepItem)
        }

        if (toolName === "deploy_app" && !event.isError) turn.deployedOk = true

        turn.step = "Thinking"
        turn.runningTool = null
        turn.thinkingAcc = ""

        return {
          needsBroadcast: true,
          needsRefreshSnapshot: toolName === "deploy_app" && !event.isError,
        }
      }

      case "done": {
        saveSession(turn.provider, event.sessionId)
        onActivity(null)

        if (turn.emittedDraft && !turn.deployedOk) onDraftHtml(null)

        if (turn.text.trim() !== "") {
          flushActiveText(turn)
        } else if (turn.textChunkCount === 0 && event.text.trim() !== "") {
          appendItem({
            kind: "agent",
            id: `agent-${turn.runId}`,
            text: event.text.trim(),
          })
        }

        if (event.status === "stopped") {
          writeEnded("Stopped.")
        } else if (event.status === "error") {
          writeEnded(event.error ?? "Local Studio run failed.")
        } else {
          writeEnded(null)
        }

        active = null

        return { needsBroadcast: true, needsRefreshSnapshot: true }
      }

      default:
        return { needsBroadcast: false, needsRefreshSnapshot: false }
    }
  }

  const handleDisconnected = (runId: string): boolean => {
    if (active === null || active.runId !== runId) return false
    flushActiveText(active)
    onActivity(null)

    if (active.emittedDraft && !active.deployedOk) onDraftHtml(null)
    writeEnded("OpenBelt Desktop disconnected before the run finished.")
    active = null

    return true
  }

  const stopActive = (): string | null => {
    if (active === null) return null
    const runId = active.runId

    flushActiveText(active)
    onActivity(null)

    if (active.emittedDraft && !active.deployedOk) onDraftHtml(null)
    writeEnded("Stopped.")
    active = null

    return runId
  }

  const project = (piView: StudioView, previewVersion: string | null): StudioView => {
    const combinedItems =
      cachedItems.length === 0 ? piView.items : [...piView.items, ...cachedItems].slice(-MAX_ITEMS)

    const draftVersion = previewVersion ?? piView.draftVersion

    if (active !== null) {
      return {
        ...piView,
        state: "working",
        step: active.step,
        runningTool: active.runningTool,
        startedAt: active.startedAt,
        text: active.text,
        items: combinedItems,
        draftVersion,
        ended: null,
        needsConnect: false,
      }
    }

    return {
      ...piView,
      items: combinedItems,
      draftVersion,
      ended: cachedEnded ?? piView.ended,
    }
  }

  const sessionFor = (provider: RunnerProviderName): string | null =>
    cachedSessions[provider] ?? null

  const activeRunId = () => active?.runId ?? null

  const debugInfo = () => ({
    active:
      active === null
        ? null
        : {
            runId: active.runId,
            provider: active.provider,
            deviceId: active.deviceId,
            step: active.step,
            runningTool: active.runningTool,
            startedAt: active.startedAt,
            textLen: active.text.length,
            liveStepCount: active.liveStepCount,
          },
    itemsCount: cachedItems.length,
    sessions: cachedSessions,
    ended: cachedEnded,
  })

  const reset = () => {
    active = null
    cachedItems = []
    cachedSessions = {}
    cachedEnded = null
  }

  return {
    beginTurn,
    handleEvent,
    handleDisconnected,
    stopActive,
    project,
    sessionFor,
    activeRunId,
    debugInfo,
    reset,
  }
}
