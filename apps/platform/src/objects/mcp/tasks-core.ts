import type { DurableObjectStorage } from "@openbelt/runtime"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { Json } from "@openbelt/model"

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks"

export const TASK_FAST_PATH_MS = 1_500

export const TASK_DEFAULT_POLL_MS = 500

export const TASK_DEFAULT_TTL_MS = 10 * 60 * 1000

export const MAX_ACTIVE_TASKS = 16

export const CHANGES_TASK_WAIT_MAX_S = 600

const TASKABLE_TOOLS = new Set([
  "check_app",
  "app_picture",
  "connection_call",
  "collection_changes",
  "execute",
  "call_function",
])

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled"

type TaskError = {
  readonly code: number
  readonly message: string
}

export type TaskRecord = {
  readonly taskId: string
  readonly tool: string
  readonly status: TaskStatus
  readonly statusMessage: string | null
  readonly createdAt: string
  readonly lastUpdatedAt: string
  readonly ttlMs: number
  readonly pollIntervalMs: number
  readonly resultJson: string | null
  readonly errorJson: string | null
}

type TaskRow = {
  task_id: string
  tool: string
  status: string
  status_message: string | null
  created_at: string
  last_updated_at: string
  ttl_ms: number
  poll_interval_ms: number
  result_json: string | null
  error_json: string | null
}

const isTaskStatus = (value: string): value is TaskStatus =>
  value === "working" ||
  value === "input_required" ||
  value === "completed" ||
  value === "failed" ||
  value === "cancelled"

const rowToRecord = (row: TaskRow): TaskRecord => ({
  taskId: row.task_id,
  tool: row.tool,
  status: isTaskStatus(row.status) ? row.status : "failed",
  statusMessage: row.status_message,
  createdAt: row.created_at,
  lastUpdatedAt: row.last_updated_at,
  ttlMs: row.ttl_ms,
  pollIntervalMs: row.poll_interval_ms,
  resultJson: row.result_json,
  errorJson: row.error_json,
})

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const decodeTaskError = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.Number, message: Schema.String })),
)

const ClientMetaSchema = Schema.Struct({
  "io.modelcontextprotocol/clientCapabilities": Schema.optionalKey(
    Schema.Struct({
      extensions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
})

const TaskRpcSchema = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Union([Schema.String, Schema.Number]),
    method: Schema.Literals(["tasks/get", "tasks/cancel", "tasks/update"]),
    params: Schema.optionalKey(
      Schema.Struct({
        taskId: Schema.optionalKey(Schema.String),
        _meta: Schema.optionalKey(ClientMetaSchema),
      }),
    ),
  }),
)

const decodeTaskRpc = Schema.decodeUnknownOption(TaskRpcSchema)

export type TaskRpc = {
  readonly id: string | number
  readonly method: "tasks/get" | "tasks/cancel" | "tasks/update"
  readonly taskId: string | undefined
  readonly hasTaskCapability: boolean
}

export const taskRpcOf = (body: string): TaskRpc | undefined => {
  if (!body.includes('"tasks/')) return undefined

  const parsed = Option.getOrUndefined(decodeTaskRpc(body))

  if (parsed === undefined) return undefined

  const exts = parsed.params?.["_meta"]?.["io.modelcontextprotocol/clientCapabilities"]?.extensions

  return {
    id: parsed.id,
    method: parsed.method,
    taskId: parsed.params?.taskId,
    hasTaskCapability: exts !== undefined && Object.hasOwn(exts, TASKS_EXTENSION),
  }
}

const TaskableCallSchema = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Union([Schema.String, Schema.Number]),
    method: Schema.Literal("tools/call"),
    params: Schema.Struct({
      name: Schema.String,
      arguments: Schema.optionalKey(Schema.Json),
      requestState: Schema.optionalKey(Schema.String),
      inputResponses: Schema.optionalKey(Schema.Json),
      _meta: Schema.optionalKey(ClientMetaSchema),
    }),
  }),
)

const decodeTaskableCall = Schema.decodeUnknownOption(TaskableCallSchema)

export type TaskableCall = {
  readonly id: string | number
  readonly name: string
  readonly args: Json
}

/**
 * A 2026-07-28 tools/call that declared io.modelcontextprotocol/tasks and targets a taskable tool.
 * Multi-round-trip continuations (carrying requestState or inputResponses) stay on Effect's McpServer.
 */
export const taskableCallOf = (body: string): TaskableCall | undefined => {
  if (!body.includes(TASKS_EXTENSION) || !body.includes('"tools/call"')) return undefined

  const parsed = Option.getOrUndefined(decodeTaskableCall(body))

  if (parsed === undefined) return undefined

  if (parsed.params.requestState !== undefined || parsed.params.inputResponses !== undefined)
    return undefined

  const exts = parsed.params["_meta"]?.["io.modelcontextprotocol/clientCapabilities"]?.extensions

  if (exts === undefined || !Object.hasOwn(exts, TASKS_EXTENSION)) return undefined

  if (!TASKABLE_TOOLS.has(parsed.params.name)) return undefined

  return {
    id: parsed.id,
    name: parsed.params.name,
    args: parsed.params.arguments ?? {},
  }
}

export const newTaskId = () =>
  `tsk_${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")}`

export const taskErrorResponse = (
  id: string | number,
  code: number,
  message: string,
  status = 200,
  data?: Json,
) =>
  HttpServerResponse.jsonUnsafe(
    {
      jsonrpc: "2.0",
      id,
      error: data === undefined ? { code, message } : { code, message, data },
    },
    { status },
  )

export const missingTasksCapabilityResponse = (id: string | number) =>
  taskErrorResponse(id, -32021, "Missing required client capability", 200, {
    requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
  })

/** Validate SEP-2243 / SEP-2663 routing headers on tasks/* requests when 2026-07-28 headers are in use. */
export const taskHeaderProblem = (
  headers: Readonly<Record<string, string | undefined>>,
  rpc: TaskRpc,
): string | undefined => {
  const version = headers["mcp-protocol-version"]
  const mcpMethod = headers["mcp-method"]
  const mcpName = headers["mcp-name"]

  if (version !== "2026-07-28" && mcpMethod === undefined && mcpName === undefined) return undefined

  if (mcpMethod !== rpc.method)
    return `Mcp-Method header (${mcpMethod ?? "missing"}) does not match ${rpc.method}`

  if (rpc.taskId !== undefined && mcpName !== rpc.taskId)
    return `Mcp-Name header (${mcpName ?? "missing"}) does not match params.taskId`

  return undefined
}

const taskWireFields = (task: TaskRecord) => {
  const base = {
    taskId: task.taskId,
    status: task.status,
    createdAt: task.createdAt,
    lastUpdatedAt: task.lastUpdatedAt,
    ttlMs: Math.round(task.ttlMs),
    pollIntervalMs: Math.round(task.pollIntervalMs),
  }

  return task.statusMessage === null
    ? base
    : Object.assign({}, base, { statusMessage: task.statusMessage })
}

export const createTaskResponse = (id: string | number, task: TaskRecord) =>
  HttpServerResponse.jsonUnsafe({
    jsonrpc: "2.0",
    id,
    result: Object.assign({ resultType: "task" as const }, taskWireFields(task)),
  })

export const completeToolResponse = (id: string | number, result: Readonly<Record<string, Json>>) =>
  HttpServerResponse.jsonUnsafe({
    jsonrpc: "2.0",
    id,
    result: Object.assign({ resultType: "complete" as const }, result),
  })

export const taskGetResponse = (id: string | number, task: TaskRecord) => {
  const base = Object.assign({ resultType: "complete" as const }, taskWireFields(task))

  if (task.status === "completed" && task.resultJson !== null) {
    const decoded = Option.getOrUndefined(decodeJson(task.resultJson))

    return HttpServerResponse.jsonUnsafe({
      jsonrpc: "2.0",
      id,
      result: decoded === undefined ? base : Object.assign({}, base, { result: decoded }),
    })
  }

  if (task.status === "failed" && task.errorJson !== null) {
    const decoded = Option.getOrUndefined(decodeTaskError(task.errorJson))

    return HttpServerResponse.jsonUnsafe({
      jsonrpc: "2.0",
      id,
      result: decoded === undefined ? base : Object.assign({}, base, { error: decoded }),
    })
  }

  return HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id, result: base })
}

export const taskAckResponse = (id: string | number) =>
  HttpServerResponse.jsonUnsafe({
    jsonrpc: "2.0",
    id,
    result: { resultType: "complete" as const },
  })

export type ActiveTask = {
  readonly taskId: string
  readonly tool: string
  readonly controller: AbortController
  readonly promote: Deferred.Deferred<void>
  readonly cancelDeferred: Deferred.Deferred<void>
  statusMessage: string
  promoted: boolean
  cancelled: boolean
  onCancel?: () => Effect.Effect<void>
}

export const sleepAbortable = (ms: number, signal: AbortSignal) =>
  Effect.promise<void>(
    () =>
      new Promise((resolve) => {
        if (signal.aborted) {
          resolve()

          return
        }

        const onAbort = () => {
          clearTimeout(timer)
          resolve()
        }

        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort)
          resolve()
        }, ms)

        signal.addEventListener("abort", onAbort, { once: true })
      }),
  )

export const openTasks = Effect.fn("Tasks.open")(function* (storage: DurableObjectStorage) {
  const { sql } = storage
  const active = new Map<string, ActiveTask>()

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS mcp_tasks (
    task_id TEXT PRIMARY KEY,
    tool TEXT NOT NULL,
    status TEXT NOT NULL,
    status_message TEXT,
    created_at TEXT NOT NULL,
    last_updated_at TEXT NOT NULL,
    ttl_ms INTEGER NOT NULL,
    poll_interval_ms INTEGER NOT NULL,
    result_json TEXT,
    error_json TEXT,
    expires_at INTEGER NOT NULL
  )`)

  yield* sql.exec("CREATE INDEX IF NOT EXISTS mcp_tasks_expires ON mcp_tasks (expires_at)")

  // Any working rows left on disk came from a prior McpDO lifecycle (eviction or restart).
  const nowIso = new Date().toISOString()

  yield* sql.exec(
    `UPDATE mcp_tasks
     SET status = 'failed',
         status_message = 'interrupted by server restart',
         error_json = ?,
         last_updated_at = ?
     WHERE status = 'working'`,
    JSON.stringify({
      code: -32603,
      message: "Task interrupted by server restart; run the tool again",
    }),
    nowIso,
  )

  const prune = Effect.fnUntraced(function* () {
    yield* sql.exec("DELETE FROM mcp_tasks WHERE expires_at <= ?", Date.now())
  })

  yield* prune()

  return {
    activeCount: () => active.size,

    register: (taskId: string, tool: string, statusMessage: string): ActiveTask => {
      const entry: ActiveTask = {
        taskId,
        tool,
        controller: new AbortController(),
        promote: Deferred.makeUnsafe<void>(),
        cancelDeferred: Deferred.makeUnsafe<void>(),
        statusMessage,
        promoted: false,
        cancelled: false,
      }

      active.set(taskId, entry)

      return entry
    },

    getActive: (taskId: string) => active.get(taskId),

    unregister: (taskId: string) => {
      active.delete(taskId)
    },

    create: Effect.fnUntraced(function* (input: {
      readonly taskId: string
      readonly tool: string
      readonly statusMessage: string
      readonly ttlMs?: number
      readonly pollIntervalMs?: number
    }) {
      yield* prune()

      const now = Date.now()
      const iso = new Date(now).toISOString()
      const ttlMs = Math.round(input.ttlMs ?? TASK_DEFAULT_TTL_MS)
      const pollIntervalMs = Math.round(input.pollIntervalMs ?? TASK_DEFAULT_POLL_MS)

      yield* sql.exec(
        `INSERT OR REPLACE INTO mcp_tasks
         (task_id, tool, status, status_message, created_at, last_updated_at, ttl_ms, poll_interval_ms, result_json, error_json, expires_at)
         VALUES (?, ?, 'working', ?, ?, ?, ?, ?, NULL, NULL, ?)`,
        input.taskId,
        input.tool,
        input.statusMessage,
        iso,
        iso,
        ttlMs,
        pollIntervalMs,
        now + ttlMs,
      )

      return {
        taskId: input.taskId,
        tool: input.tool,
        status: "working" as const,
        statusMessage: input.statusMessage,
        createdAt: iso,
        lastUpdatedAt: iso,
        ttlMs,
        pollIntervalMs,
        resultJson: null,
        errorJson: null,
      } satisfies TaskRecord
    }),

    get: Effect.fnUntraced(function* (taskId: string) {
      yield* prune()

      const [row] = yield* (yield* sql.exec<TaskRow>(
        "SELECT task_id, tool, status, status_message, created_at, last_updated_at, ttl_ms, poll_interval_ms, result_json, error_json FROM mcp_tasks WHERE task_id = ?",
        taskId,
      )).toArray()

      if (row === undefined) return undefined

      const record = rowToRecord(row)
      const live = active.get(taskId)

      if (
        live !== undefined &&
        record.status === "working" &&
        live.statusMessage !== record.statusMessage
      ) {
        const iso = new Date().toISOString()

        yield* sql.exec(
          "UPDATE mcp_tasks SET status_message = ?, last_updated_at = ? WHERE task_id = ? AND status = 'working'",
          live.statusMessage,
          iso,
          taskId,
        )

        return { ...record, statusMessage: live.statusMessage, lastUpdatedAt: iso }
      }

      return record
    }),

    updateStatus: Effect.fnUntraced(function* (taskId: string, statusMessage: string) {
      const live = active.get(taskId)

      if (live !== undefined) live.statusMessage = statusMessage

      const iso = new Date().toISOString()

      yield* sql.exec(
        "UPDATE mcp_tasks SET status_message = ?, last_updated_at = ? WHERE task_id = ? AND status = 'working'",
        statusMessage,
        iso,
        taskId,
      )
    }),

    complete: Effect.fnUntraced(function* (
      taskId: string,
      result: Readonly<Record<string, Json>>,
      statusMessage = "Completed",
    ) {
      const iso = new Date().toISOString()

      yield* sql.exec(
        "UPDATE mcp_tasks SET status = 'completed', status_message = ?, result_json = ?, last_updated_at = ? WHERE task_id = ? AND status = 'working'",
        statusMessage,
        JSON.stringify(result),
        iso,
        taskId,
      )
    }),

    fail: Effect.fnUntraced(function* (taskId: string, error: TaskError, statusMessage?: string) {
      const iso = new Date().toISOString()

      yield* sql.exec(
        "UPDATE mcp_tasks SET status = 'failed', status_message = ?, error_json = ?, last_updated_at = ? WHERE task_id = ? AND status = 'working'",
        statusMessage ?? error.message.slice(0, 200),
        JSON.stringify(error),
        iso,
        taskId,
      )
    }),

    cancel: Effect.fnUntraced(function* (taskId: string) {
      yield* prune()

      const [row] = yield* (yield* sql.exec<{ status: string }>(
        "SELECT status FROM mcp_tasks WHERE task_id = ?",
        taskId,
      )).toArray()

      if (row === undefined) return "missing"

      if (row.status !== "working" && row.status !== "input_required") return "terminal"

      const iso = new Date().toISOString()

      yield* sql.exec(
        "UPDATE mcp_tasks SET status = 'cancelled', status_message = 'Cancelled by client', last_updated_at = ? WHERE task_id = ? AND status IN ('working', 'input_required')",
        iso,
        taskId,
      )

      const live = active.get(taskId)

      if (live !== undefined) {
        live.cancelled = true
        live.controller.abort()
        Deferred.doneUnsafe(live.cancelDeferred, Exit.void)

        if (live.onCancel !== undefined) yield* live.onCancel()
      }

      return "cancelled"
    }),
  }
})
