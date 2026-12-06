import { keepFields } from "../../connections/answers.ts"
import { CHANGES_DEFAULT_LIMIT, CHANGES_WAIT_MAX_S } from "../app/index.ts"
import { readerFor } from "../../auth/door.ts"
import { type Json, Refused } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import {
  type ActiveTask,
  completeToolResponse,
  createTaskResponse,
  MAX_ACTIVE_TASKS,
  missingTasksCapabilityResponse,
  newTaskId,
  sleepAbortable,
  TASK_DEFAULT_POLL_MS,
  TASK_DEFAULT_TTL_MS,
  TASK_FAST_PATH_MS,
  type taskableCallOf,
  taskAckResponse,
  taskErrorResponse,
  taskGetResponse,
  taskHeaderProblem,
  type taskRpcOf,
} from "./tasks-core.ts"
import { appOfArgs, keptArgs } from "../../activity/tool-calls.ts"
import { type CallerSnapshot, type McpContext } from "./context.ts"
import { envOf, remote, toolError, wireCallToolResult } from "./remote.ts"
import {
  decodeAppPicture,
  decodeCheckApp,
  encodeAppPicture,
  encodeCheckApp,
  type openCheckToolHandlers,
  readCheck,
  refusedCheck,
  SentFields,
} from "./tools-check.ts"
import { decodeCollectionChanges, encodeCollectionChanges } from "./tools-data.ts"
import {
  decodeCallFunction,
  decodeExecute,
  encodeCallFunction,
  encodeExecute,
  type openRuntimeToolHandlers,
} from "./tools-runtime.ts"
import { calledResult, decodeConnectionCall } from "./tools-workspace.ts"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { Base64 } from "effect/encoding"
import * as Exit from "effect/Exit"
import { type HttpServerRequest } from "effect/http/HttpServerRequest"
import * as Option from "effect/Option"
import * as Result from "effect/Result"

const CHECK_TASK_WAIT_MS = 60_000

const CHECK_TASK_SLOT_STEP_MS = 2_000

const PICTURE_TASK_WAIT_MS = 60_000

const PICTURE_TASK_POLL_MS = 400

export type McpTaskDeps = {
  readonly ctx: McpContext
  readonly prepareCheckApp: ReturnType<typeof openCheckToolHandlers>["prepareCheckApp"]
  readonly callConcurrently: ReturnType<typeof openRuntimeToolHandlers>["callConcurrently"]
  readonly workspaceAnswer: ReturnType<typeof openRuntimeToolHandlers>["workspaceAnswer"]
  readonly clientOf: (session: string) => string
}

export const openMcpTasks = (deps: McpTaskDeps) => {
  const { ctx, prepareCheckApp, callConcurrently, workspaceAnswer, clientOf } = deps

  const {
    state,
    workspaces,
    checker,
    runCode,
    checksAtOnce,
    checksPerWorkspace,
    tryTakeCheckSlot,
    tasks,
    caller,
    grantOf,
    connectionOff,
    pinCaller,
    atLevel,
    through,
    appOf,
    whereOf,
    wrote,
  } = ctx

  type TaskWorkContext = {
    readonly taskId: string
    readonly entry: ActiveTask
    readonly snap: CallerSnapshot
  }

  const runFastOrTask = Effect.fnUntraced(function* (options: {
    readonly rpcId: string | number
    readonly tool: string
    readonly args: Json
    readonly trace: string
    readonly session: string
    readonly credential: string
    readonly initialStatus: string
    readonly fastPathMs: number
    readonly ttlMs?: number
    readonly pollIntervalMs?: number
    readonly work: (ctx: TaskWorkContext) => Effect.Effect<Readonly<Record<string, Json>>, Refused>
  }) {
    if (tasks.activeCount() >= MAX_ACTIVE_TASKS) {
      return completeToolResponse(
        options.rpcId,
        wireCallToolResult(
          toolError(
            `too many background tasks are already running (${MAX_ACTIVE_TASKS} max): wait for one to finish or cancel it before starting another (trace ${options.trace})`,
          ),
        ),
      )
    }

    const snap = caller()
    const taskId = newTaskId()
    const entry = tasks.register(taskId, options.tool, options.initialStatus)
    const done = Deferred.makeUnsafe<Readonly<Record<string, Json>>>()
    const started = Date.now()
    const targetWorkspace = workspaces.getByName(snap.workspace)

    const runEvent = Effect.gen(function* () {
      const outcome = yield* options.work({ taskId, entry, snap }).pipe(
        Effect.catchTag("Refused", (e) =>
          Effect.succeed(wireCallToolResult(toolError(`${e.message} (trace ${options.trace})`))),
        ),
        Effect.catchDefect((defect) =>
          Effect.logError(`task ${options.tool} (${taskId}) failed`, defect).pipe(
            Effect.as(
              wireCallToolResult(
                toolError(
                  `${options.tool} failed inside the platform. Try again; if it keeps failing, report trace ${options.trace}`,
                ),
              ),
            ),
          ),
        ),
      )

      if (!entry.promoted) {
        Deferred.doneUnsafe(done, Exit.succeed(outcome))

        return
      }

      if (entry.cancelled) return

      yield* tasks.complete(taskId, outcome)

      const isErr = outcome["isError"] === true
      const ms = Date.now() - started

      yield* Runtime.recordToolCall(options.tool, isErr ? "refused" : "ok", ms)
      yield* Runtime.tell(
        targetWorkspace
          .toolCalled({
            at: new Date().toISOString(),
            trace: options.trace,
            person: snap.user,
            client: clientOf(options.session),
            session: options.session,
            credential: options.credential,
            tool: options.tool,
            app: appOfArgs(options.args),
            args: keptArgs(options.tool, options.args),
            outcome: isErr ? "refused" : "ok",
            ms,
            error: isErr ? "task completed with tool error" : "",
          })
          .pipe(Effect.ignore),
      )
    }).pipe(
      Effect.annotateLogs({ trace: options.trace, task: taskId, tool: options.tool }),
      Effect.ensuring(Effect.sync(() => tasks.unregister(taskId))),
    )

    yield* state.ownEvent(`task.${options.tool}`, runEvent)

    if (options.fastPathMs > 0) {
      const waited = yield* Runtime.holdingTimeout(Duration.millis(options.fastPathMs))(
        Runtime.idle(
          Effect.raceFirst(
            Deferred.await(done).pipe(Effect.map((result) => ({ kind: "done" as const, result }))),
            Deferred.await(entry.promote).pipe(Effect.as({ kind: "promote" as const })),
          ),
        ),
      )

      if (Option.isSome(waited) && waited.value.kind === "done")
        return completeToolResponse(options.rpcId, waited.value.result)
    }

    entry.promoted = true

    const created = yield* tasks.create({
      taskId,
      tool: options.tool,
      statusMessage: entry.statusMessage,
      ttlMs: options.ttlMs ?? TASK_DEFAULT_TTL_MS,
      pollIntervalMs: options.pollIntervalMs ?? TASK_DEFAULT_POLL_MS,
    })

    return createTaskResponse(options.rpcId, created)
  })

  const answerTaskRpc = Effect.fnUntraced(function* (
    request: HttpServerRequest,
    rpc: NonNullable<ReturnType<typeof taskRpcOf>>,
  ) {
    const headerProblem = taskHeaderProblem(request.headers, rpc)

    if (headerProblem !== undefined) return taskErrorResponse(rpc.id, -32020, headerProblem, 400)

    if (!rpc.hasTaskCapability) return missingTasksCapabilityResponse(rpc.id)

    if (rpc.method === "tasks/update")
      return taskErrorResponse(rpc.id, -32601, "OpenBelt tasks do not pause for tasks/update input")

    if (rpc.taskId === undefined || rpc.taskId === "")
      return taskErrorResponse(rpc.id, -32602, "params.taskId is required")

    if (rpc.method === "tasks/get") {
      const found = yield* tasks.get(rpc.taskId)

      if (found === undefined)
        return taskErrorResponse(rpc.id, -32602, `Unknown or expired task "${rpc.taskId}"`)

      return taskGetResponse(rpc.id, found)
    }

    const cancelled = yield* tasks.cancel(rpc.taskId)

    if (cancelled === "missing")
      return taskErrorResponse(rpc.id, -32602, `Unknown or expired task "${rpc.taskId}"`)

    if (cancelled === "terminal")
      return taskErrorResponse(
        rpc.id,
        -32602,
        `Task "${rpc.taskId}" is already in a terminal state`,
      )

    return taskAckResponse(rpc.id)
  })

  const answerTaskableCall = Effect.fnUntraced(function* (
    call: NonNullable<ReturnType<typeof taskableCallOf>>,
    session: string,
    credential: string,
    trace: string,
  ) {
    if (call.name === "check_app") {
      const noNotes: ReadonlyArray<string> = []

      const read = Option.match(SentFields(call.args), {
        onNone: () => ({ args: call.args, notes: noNotes }),
        onSome: readCheck,
      })

      if ("refused" in read)
        return completeToolResponse(
          call.id,
          wireCallToolResult(refusedCheck(read.refused, trace, undefined)),
        )

      const parsed = yield* Effect.result(
        decodeCheckApp(read.args).pipe(
          Effect.mapError(
            (e) =>
              new Refused({
                message: `check_app's arguments don't fit its parameters: ${e.message.replaceAll(/\s*\n\s*/g, " ")}. Each step is { action, ... }; docs page debugging lists every action.`,
              }),
          ),
        ),
      )

      if (Result.isFailure(parsed))
        return completeToolResponse(
          call.id,
          wireCallToolResult(refusedCheck(parsed.failure.message, trace, undefined)),
        )

      const params = parsed.success
      const prepared = yield* Effect.result(prepareCheckApp(params, trace))

      if (Result.isFailure(prepared))
        return completeToolResponse(
          call.id,
          wireCallToolResult(refusedCheck(prepared.failure.message, trace, params)),
        )

      const ready = prepared.success

      return yield* runFastOrTask({
        rpcId: call.id,
        tool: "check_app",
        args: call.args,
        trace,
        session,
        credential,
        initialStatus: `Checking ${ready.app}...`,
        fastPathMs: TASK_FAST_PATH_MS,
        work: Effect.fnUntraced(function* ({ entry }: TaskWorkContext) {
          let slot: (() => void) | undefined
          let full: "workspace" | "machine" = "machine"
          const waitStart = Date.now()

          while (slot === undefined && !entry.cancelled) {
            const got = tryTakeCheckSlot(ready.workspaceSlot)

            if (got.slot !== undefined) {
              slot = got.slot
              break
            }

            full = got.full

            const waitedMs = Date.now() - waitStart

            if (waitedMs >= CHECK_TASK_WAIT_MS) break

            entry.statusMessage = `Waiting for a browser slot (${Math.floor(waitedMs / 1000)}s)...`

            const chunkMs = Math.min(CHECK_TASK_SLOT_STEP_MS, CHECK_TASK_WAIT_MS - waitedMs)

            yield* Runtime.away(sleepAbortable(chunkMs, entry.controller.signal))
          }

          if (entry.cancelled) {
            if (slot !== undefined) slot()

            return wireCallToolResult(refusedCheck("cancelled", trace, params))
          }

          if (slot === undefined) {
            return wireCallToolResult(
              refusedCheck(
                full === "workspace"
                  ? `${checksPerWorkspace} of ${ready.workspaceName}'s checks were running for ${CHECK_TASK_WAIT_MS / 1000} s: let one finish, then try check_app again.`
                  : `${checksAtOnce} checks were running on this server for ${CHECK_TASK_WAIT_MS / 1000} s: try check_app again in a minute.`,
                trace,
                params,
              ),
            )
          }

          entry.statusMessage = `Running browser check on ${ready.app}...`

          const checked = yield* checker
            .check(ready.target)
            .pipe(Effect.ensuring(Effect.sync(slot)))

          const base = { app: ready.app, ...checked.report, trace }

          const encoded = encodeCheckApp(
            read.notes.length === 0 ? base : { ...base, notes: read.notes },
          )

          const content: Array<Json> = [{ type: "text", text: JSON.stringify(encoded) }]

          if (checked.screenshot !== undefined) {
            content.push({
              type: "image",
              data: Base64.encode(checked.screenshot),
              mimeType: "image/jpeg",
            })
          }

          return { structuredContent: encoded, content }
        }),
      })
    }

    if (call.name === "app_picture") {
      const parsed = yield* Effect.result(decodeAppPicture(call.args))

      if (Result.isFailure(parsed))
        return completeToolResponse(
          call.id,
          wireCallToolResult(
            toolError(
              `app_picture's arguments don't fit its parameters: ${parsed.failure.message.replaceAll(/\s*\n\s*/g, " ")} (trace ${trace})`,
            ),
          ),
        )

      const { app, theme } = parsed.success
      const found = yield* Effect.result(appOf(app))

      if (Result.isFailure(found))
        return completeToolResponse(
          call.id,
          wireCallToolResult(toolError(`${found.failure.message} (trace ${trace})`)),
        )

      const { target } = found.success
      const wantTheme = theme ?? "light"
      let picture = yield* remote(target.picture(wantTheme))

      if (picture !== null) {
        const encoded = encodeAppPicture({
          app,
          picture: { theme: picture.theme, version: picture.version, taken: picture.at },
          trace,
        })

        return completeToolResponse(call.id, {
          structuredContent: encoded,
          content: [
            { type: "text", text: JSON.stringify(encoded) },
            { type: "image", data: picture.image, mimeType: "image/webp" },
          ],
        })
      }

      return yield* runFastOrTask({
        rpcId: call.id,
        tool: "app_picture",
        args: call.args,
        trace,
        session,
        credential,
        initialStatus: `Capturing picture for ${app}...`,
        fastPathMs: 0,
        work: Effect.fnUntraced(function* ({ entry }: TaskWorkContext) {
          const deadline = Date.now() + PICTURE_TASK_WAIT_MS

          while (picture === null && !entry.cancelled && Date.now() < deadline) {
            yield* Runtime.away(
              sleepAbortable(
                Math.min(PICTURE_TASK_POLL_MS, Math.max(50, deadline - Date.now())),
                entry.controller.signal,
              ),
            )

            if (entry.cancelled) break

            picture = yield* remote(target.picture(wantTheme))
          }

          const encoded = encodeAppPicture({
            app,
            picture:
              picture === null
                ? null
                : { theme: picture.theme, version: picture.version, taken: picture.at },
            trace,
          })

          const content: Array<Json> = [{ type: "text", text: JSON.stringify(encoded) }]

          if (picture !== null)
            content.push({ type: "image", data: picture.image, mimeType: "image/webp" })

          return { structuredContent: encoded, content }
        }),
      })
    }

    if (call.name === "connection_call") {
      const parsed = yield* Effect.result(decodeConnectionCall(call.args))

      if (Result.isFailure(parsed))
        return completeToolResponse(
          call.id,
          wireCallToolResult(
            calledResult(
              "",
              {
                kind: "not_run",
                outcome: "refused",
                message: `connection_call's arguments don't fit its parameters: ${parsed.failure.message.replaceAll(/\s*\n\s*/g, " ")}`,
                connect: undefined,
                ms: 0,
              },
              trace,
            ),
          ),
        )

      const params = parsed.success
      const snap = caller()
      const grant = grantOf(params.tool)
      const off = connectionOff(params.tool)

      if (off !== undefined)
        return completeToolResponse(
          call.id,
          wireCallToolResult(
            calledResult(
              params.tool,
              { kind: "not_run", outcome: "refused", message: off, connect: undefined, ms: 0 },
              trace,
            ),
          ),
        )

      const ws = workspaces.getByName(snap.workspace)
      const mcpActor = state.id.toString()

      return yield* runFastOrTask({
        rpcId: call.id,
        tool: "connection_call",
        args: call.args,
        trace,
        session,
        credential,
        initialStatus: `Calling ${params.tool}...`,
        fastPathMs: TASK_FAST_PATH_MS,
        work: Effect.fnUntraced(function* ({ taskId, entry }: TaskWorkContext) {
          entry.onCancel = () => Runtime.tell(ws.connectionCallCancel(taskId).pipe(Effect.ignore))

          const called = yield* ws.connectionCall(
            snap.person,
            params.tool,
            params.input ?? {},
            params.as,
            trace,
            snap.origin,
            grant,
            { id: taskId, mcpActor },
          )

          return wireCallToolResult(
            calledResult(
              params.tool,
              called.kind === "not_run"
                ? called
                : { ...called, result: keepFields(called.result, params.fields) },
              trace,
            ),
          )
        }),
      })
    }

    if (call.name === "collection_changes") {
      const parsed = yield* Effect.result(decodeCollectionChanges(call.args))

      if (Result.isFailure(parsed))
        return completeToolResponse(
          call.id,
          wireCallToolResult(
            toolError(
              `collection_changes's arguments don't fit its parameters: ${parsed.failure.message.replaceAll(/\s*\n\s*/g, " ")} (trace ${trace})`,
            ),
          ),
        )

      const { app, collection, since, wait, limit, preview } = parsed.success
      const waitSec = wait ?? 0

      if (waitSec === 0) return undefined

      const checked = yield* Effect.result(
        Effect.gen(function* () {
          const { record, target, me } = yield* appOf(app)
          const env = yield* whereOf(app, record.id, preview)
          const reader = readerFor(me, yield* through(app, me, "read", env, "read its data"))

          return { target, env, reader }
        }),
      )

      if (Result.isFailure(checked))
        return completeToolResponse(
          call.id,
          wireCallToolResult(toolError(`${checked.failure.message} (trace ${trace})`)),
        )

      const { target, env, reader } = checked.success
      const pageLimit = limit ?? CHANGES_DEFAULT_LIMIT

      const initial = yield* remote(
        target.changes(env, reader, {
          collection,
          since,
          waitMs: 0,
          limit: pageLimit,
        }),
      )

      if (initial.changes.length > 0) {
        const encoded = encodeCollectionChanges({ ...initial, trace })

        return completeToolResponse(call.id, {
          structuredContent: encoded,
          content: [{ type: "text", text: JSON.stringify(encoded) }],
        })
      }

      const startCursor = initial.cursor
      const initialReset = initial.reset

      return yield* runFastOrTask({
        rpcId: call.id,
        tool: "collection_changes",
        args: call.args,
        trace,
        session,
        credential,
        initialStatus: `Watching ${app}/${collection} since ${startCursor} (up to ${waitSec}s)...`,
        fastPathMs: 0,
        ttlMs: waitSec * 1000 + 60_000,
        work: Effect.fnUntraced(function* ({ taskId, entry, snap }: TaskWorkContext) {
          entry.onCancel = () => Runtime.tell(target.cancelChanges(taskId).pipe(Effect.ignore))

          const checkAccess = () => {
            pinCaller(snap)

            return Effect.gen(function* () {
              const { record: liveRecord, target: liveTarget, me: liveMe } = yield* appOf(app)
              const liveEnv = yield* whereOf(app, liveRecord.id, preview)
              const verdict = yield* through(app, liveMe, "read", liveEnv, "read its data")

              return {
                target: liveTarget,
                env: liveEnv,
                reader: readerFor(liveMe, verdict),
              }
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  pinCaller(undefined)
                }),
              ),
            )
          }

          const deadline = Date.now() + waitSec * 1000
          let cursor = startCursor
          let reset = initialReset

          while (!entry.cancelled) {
            const leftMs = deadline - Date.now()

            if (leftMs <= 0) break

            const live = yield* checkAccess()
            const chunkMs = Math.min(CHANGES_WAIT_MAX_S * 1000, leftMs)

            const polled = yield* Runtime.away(
              Effect.raceFirst(
                remote(
                  live.target.changes(live.env, live.reader, {
                    collection,
                    since: cursor,
                    waitMs: chunkMs,
                    limit: pageLimit,
                    waiterId: taskId,
                    viewer: snap.user,
                  }),
                ),
                Deferred.await(entry.cancelDeferred).pipe(Effect.as(null)),
              ),
            )

            if (polled === null || entry.cancelled) break

            if (polled.changes.length > 0) {
              const after = yield* checkAccess()

              if (live.reader === null && after.reader !== null) continue

              cursor = polled.cursor

              if (polled.reset === true) reset = true

              const encoded = encodeCollectionChanges(
                reset === true
                  ? { changes: polled.changes, cursor, reset: true, trace }
                  : { changes: polled.changes, cursor, trace },
              )

              return {
                structuredContent: encoded,
                content: [{ type: "text", text: JSON.stringify(encoded) }],
              }
            }

            cursor = polled.cursor

            if (polled.reset === true) reset = true
          }

          const encoded = encodeCollectionChanges(
            reset === true
              ? { changes: [], cursor, reset: true, trace }
              : { changes: [], cursor, trace },
          )

          return {
            structuredContent: encoded,
            content: [{ type: "text", text: JSON.stringify(encoded) }],
          }
        }),
      })
    }

    if (call.name === "execute") {
      const parsed = yield* Effect.result(decodeExecute(call.args))

      if (Result.isFailure(parsed))
        return completeToolResponse(
          call.id,
          wireCallToolResult(
            toolError(
              `execute's arguments don't fit its parameters: ${parsed.failure.message.replaceAll(/\s*\n\s*/g, " ")} (trace ${trace})`,
            ),
          ),
        )

      const params = parsed.success

      const envCheck = yield* Effect.result(
        Effect.gen(function* () {
          const resolved = yield* envOf(params.preview)

          yield* resolved === undefined
            ? atLevel("live", "run code on live apps")
            : atLevel("draft", "run code in a preview environment")

          return resolved
        }),
      )

      if (Result.isFailure(envCheck))
        return completeToolResponse(
          call.id,
          wireCallToolResult(toolError(`${envCheck.failure.message} (trace ${trace})`)),
        )

      const env = envCheck.success

      return yield* runFastOrTask({
        rpcId: call.id,
        tool: "execute",
        args: call.args,
        trace,
        session,
        credential,
        initialStatus: "Running execute script...",
        fastPathMs: TASK_FAST_PATH_MS,
        work: Effect.fnUntraced(function* ({ entry, snap }: TaskWorkContext) {
          const notes = new Set<string>()

          const ran = yield* runCode({
            code: params.code,
            input: params.input ?? null,
            answer: (op) => {
              pinCaller(snap)

              return workspaceAnswer(op, env, trace, notes, params.readonly === true).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    pinCaller(undefined)
                  }),
                ),
              )
            },
            owner: { workspace: snap.workspace, person: snap.person },
            signal: entry.controller.signal,
            onProgress: (status) => {
              entry.statusMessage = status
            },
          })

          if (env !== undefined && !entry.cancelled) {
            pinCaller(snap)
            yield* wrote(env).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  pinCaller(undefined)
                }),
              ),
            )
          }

          const runNote = [...(ran.note === null ? [] : [ran.note]), ...notes].join(" ")

          const encoded = encodeExecute({
            ...ran,
            note: runNote === "" ? null : runNote,
            trace,
          })

          return {
            structuredContent: encoded,
            content: [{ type: "text", text: JSON.stringify(encoded) }],
          }
        }),
      })
    }

    if (call.name === "call_function") {
      const parsed = yield* Effect.result(decodeCallFunction(call.args))

      if (Result.isFailure(parsed)) return undefined

      const params = parsed.success
      const inputs = params.inputs

      if (
        inputs === undefined ||
        params.input !== undefined ||
        params.key !== undefined ||
        params.as !== undefined
      )
        return undefined

      return yield* runFastOrTask({
        rpcId: call.id,
        tool: "call_function",
        args: call.args,
        trace,
        session,
        credential,
        initialStatus: `Running ${params.app}.${params.function} (${inputs.length} inputs)...`,
        fastPathMs: TASK_FAST_PATH_MS,
        work: Effect.fnUntraced(function* ({ entry, snap }: TaskWorkContext) {
          pinCaller(snap)

          const ran = yield* callConcurrently(
            {
              app: params.app,
              function: params.function,
              inputs,
              preview: params.preview,
            },
            (status) => {
              entry.statusMessage = status
            },
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                pinCaller(undefined)
              }),
            ),
          )

          const encoded = encodeCallFunction(ran)

          return {
            structuredContent: encoded,
            content: [{ type: "text", text: JSON.stringify(encoded) }],
          }
        }),
      })
    }

    return undefined
  })

  return {
    answerTaskRpc,
    answerTaskableCall,
  }
}
