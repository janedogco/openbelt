/**
 * Gateway SSE handler for MCP Events push delivery (`events/stream`, SEP-3415).
 * Streams collection changes from `AppDO.changes` without holding an `McpDO` or `AppDO` turn.
 */
import { randomUUID } from "node:crypto"
import * as Effect from "effect/Effect"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import { can, readerFor, type Caller } from "../auth/door.ts"
import {
  ARGS_HINT,
  COLLECTION_CHANGED,
  decodeCollectionChangedArgs,
  decodeStreamParams,
  eventError,
  eventStreamNotification,
  MAX_PUSH_STREAMS_PER_PERSON,
  MAX_PUSH_STREAMS_PER_WORKSPACE,
  PUSH_HEARTBEAT_MS,
  sseFrame,
  wants,
  type EventStreamRpc,
  type EventStreamWireMessage,
} from "../connections/mcp-events.ts"
import { privateApp, type AgentApps, type AgentLevel, type Workspace } from "@openbelt/model"
import type { GatewayContext } from "./context.ts"

type StreamCaller = {
  readonly person: { readonly id: string; readonly email: string }
  readonly client: string | null
  readonly apps: AgentApps
  readonly level: AgentLevel
}

const STREAM_PAGE_LIMIT = 100

const activeByPerson = new Map<string, number>()

const activeByWorkspace = new Map<string, number>()

const claimStreamSlot = (workspaceId: string, personId: string) => {
  const personKey = `${workspaceId}:${personId}`
  const wsCount = activeByWorkspace.get(workspaceId) ?? 0
  const personCount = activeByPerson.get(personKey) ?? 0

  if (personCount >= MAX_PUSH_STREAMS_PER_PERSON)
    return {
      ok: false as const,
      message: `TooManyStreams: at most ${MAX_PUSH_STREAMS_PER_PERSON} open event streams per person`,
    }

  if (wsCount >= MAX_PUSH_STREAMS_PER_WORKSPACE)
    return {
      ok: false as const,
      message: `TooManyStreams: at most ${MAX_PUSH_STREAMS_PER_WORKSPACE} open event streams per workspace`,
    }

  activeByWorkspace.set(workspaceId, wsCount + 1)
  activeByPerson.set(personKey, personCount + 1)

  let released = false

  return {
    ok: true as const,
    release: () => {
      if (released) return
      released = true

      const nextWs = (activeByWorkspace.get(workspaceId) ?? 1) - 1

      if (nextWs <= 0) activeByWorkspace.delete(workspaceId)
      else activeByWorkspace.set(workspaceId, nextWs)

      const nextPerson = (activeByPerson.get(personKey) ?? 1) - 1

      if (nextPerson <= 0) activeByPerson.delete(personKey)
      else activeByPerson.set(personKey, nextPerson)
    },
  }
}

const parseCursor = (
  raw: string | null | undefined,
): { readonly ok: true; readonly seq: number | undefined } | { readonly ok: false } => {
  if (raw === undefined || raw === null) return { ok: true, seq: undefined }

  if (!/^\d+$/.test(raw)) return { ok: false }

  const n = Number(raw)

  if (!Number.isSafeInteger(n) || n < 0) return { ok: false }

  return { ok: true, seq: n }
}

export const openMcpEventStream = (ctx: GatewayContext) => {
  const { workspaces, apps } = ctx

  const resolveAccess = Effect.fnUntraced(function* (
    workspace: Workspace,
    check: StreamCaller,
    appName: string,
  ) {
    const found = yield* workspaces
      .getByName(workspace.id)
      .appStanding(appName, check.person.id, check.apps)

    if (found === null)
      return {
        ok: false as const,
        code: -32023,
        message: `NotFound: there's no app "${appName}" in ${workspace.name}`,
      }

    if (!found.reached)
      return {
        ok: false as const,
        code: -32024,
        message: `Forbidden: "${appName}" is outside this agent's apps`,
      }

    const me: Caller = {
      user: check.person.email,
      standing: found.standing,
      level: check.level,
      agent: check.client ?? undefined,
      groups: found.groups,
    }

    const verdict = can(me, "read", "live")

    if (!verdict.allow) {
      return {
        ok: false as const,
        code: -32024,
        message:
          verdict.why === "private"
            ? `Forbidden: ${privateApp(appName, workspace.name)}`
            : `Forbidden: your sign-in cannot read "${appName}" to stream its events`,
      }
    }

    return {
      ok: true as const,
      appId: found.record.id,
      reader: readerFor(me, verdict),
    }
  })

  const streamEvents = Effect.fn("gateway.mcpEventStream")(function* (
    workspace: Workspace,
    token: string,
    check: StreamCaller,
    rpc: EventStreamRpc,
    trace: string,
  ) {
    const parsed = Option.getOrUndefined(decodeStreamParams(rpc.params))

    if (parsed === undefined)
      return eventError(
        rpc.id,
        -32602,
        "InvalidParams: expected { name, arguments?, cursor?, maxAgeMs? }",
      )

    if (parsed.name !== COLLECTION_CHANGED)
      return eventError(rpc.id, -32023, `NotFound: unknown event "${parsed.name}"`)

    const args = Option.getOrUndefined(decodeCollectionChangedArgs(parsed.arguments))

    if (args === undefined || args.app.trim() === "" || args.collection.trim() === "")
      return eventError(rpc.id, -32602, `InvalidParams: ${ARGS_HINT}`)

    const parsedCursor = parseCursor(parsed.cursor)

    if (!parsedCursor.ok)
      return eventError(rpc.id, -32602, `InvalidParams: cursor "${parsed.cursor}" is not valid`)

    const initialAccess = yield* resolveAccess(workspace, check, args.app)

    if (!initialAccess.ok) return eventError(rpc.id, initialAccess.code, initialAccess.message)

    const slot = claimStreamSlot(workspace.id, check.person.id)

    if (!slot.ok) return eventError(rpc.id, -32029, slot.message)

    const target = apps.getByName(initialAccess.appId)

    const initialPage = yield* target
      .changes(undefined, initialAccess.reader, {
        collection: args.collection,
        since: parsedCursor.seq,
        waitMs: 0,
        limit: STREAM_PAGE_LIMIT,
        viewer: check.person.email,
      })
      .pipe(
        Effect.map((page) => ({ ok: true as const, page })),
        Effect.catchTag("Denied", (e) =>
          Effect.succeed({ ok: false as const, message: e.message }),
        ),
      )

    if (!initialPage.ok) {
      slot.release()

      return eventError(rpc.id, -32024, `Forbidden: ${initialPage.message}`)
    }

    const run = Effect.runPromiseWith(yield* Effect.context())
    let closed = false
    let currentWaiterId: string | undefined
    const isClosed = () => closed

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const push = (payload: EventStreamWireMessage) => {
          if (closed) return false

          try {
            controller.enqueue(sseFrame(payload))

            return true
          } catch {
            closed = true

            return false
          }
        }

        const terminate = (code: number, message: string) => {
          push(
            eventStreamNotification(rpc.id, {
              kind: "terminated",
              error: { code, message },
            }),
          )
          push({ jsonrpc: "2.0", id: rpc.id, result: { resultType: "complete" } })

          if (!closed) {
            closed = true

            try {
              controller.close()
            } catch {}
          }
        }

        const pump = async () => {
          try {
            const resuming = parsedCursor.seq !== undefined
            let truncated = initialPage.page.reset === true

            const cutoffMs =
              resuming && parsed.maxAgeMs !== undefined && Number.isFinite(parsed.maxAgeMs)
                ? Date.now() - Math.max(0, parsed.maxAgeMs)
                : undefined

            const replay = resuming
              ? initialPage.page.changes.filter((change) => {
                  if (cutoffMs !== undefined) {
                    const ts = Date.parse(change.doc.updated)

                    if (Number.isFinite(ts) && ts < cutoffMs) {
                      truncated = true

                      return false
                    }
                  }

                  return true
                })
              : []

            const startCursor =
              resuming && !truncated
                ? (parsedCursor.seq ?? initialPage.page.cursor)
                : initialPage.page.cursor

            let cursor = initialPage.page.cursor
            let reader = initialAccess.reader

            if (
              !push(
                eventStreamNotification(rpc.id, {
                  kind: "active",
                  cursor: String(startCursor),
                  truncated,
                  heartbeatMs: PUSH_HEARTBEAT_MS,
                }),
              )
            )
              return

            for (const change of replay) {
              if (!wants(change, args, check.person.email)) continue

              if (
                !push(
                  eventStreamNotification(rpc.id, {
                    kind: "event",
                    eventId: `evt_${change.doc.id}_${change.doc.seq}`,
                    name: COLLECTION_CHANGED,
                    timestamp: change.doc.updated,
                    cursor: String(change.doc.seq),
                    data: { op: change.op, doc: change.doc },
                  }),
                )
              )
                return
            }

            let lastSentAt = Date.now()

            for (;;) {
              if (isClosed()) return

              const waiterId = `evpush_${randomUUID()}`
              currentWaiterId = waiterId

              const step = await run(
                target
                  .changes(undefined, reader, {
                    collection: args.collection,
                    since: cursor,
                    waitMs: PUSH_HEARTBEAT_MS,
                    limit: STREAM_PAGE_LIMIT,
                    waiterId,
                    viewer: check.person.email,
                  })
                  .pipe(
                    Effect.map((page) => ({ ok: true as const, page })),
                    Effect.catchTag("Denied", (e) =>
                      Effect.succeed({ ok: false as const, message: e.message }),
                    ),
                  ),
              )

              currentWaiterId = undefined

              if (isClosed()) return

              if (!step.ok) {
                terminate(-32024, `Forbidden: ${step.message}`)

                return
              }

              const liveToken = await run(workspaces.getByName(workspace.id).checkToken(token))

              if (isClosed()) return

              if (liveToken.kind !== "valid" || !liveToken.scopes.includes("mcp")) {
                terminate(-32024, "Forbidden: token is no longer valid")

                return
              }

              const liveAccess = await run(resolveAccess(workspace, liveToken, args.app))

              if (isClosed()) return

              if (!liveAccess.ok) {
                terminate(liveAccess.code, liveAccess.message)

                return
              }

              reader = liveAccess.reader

              if (step.page.reset === true) {
                cursor = step.page.cursor

                if (
                  !push(
                    eventStreamNotification(rpc.id, {
                      kind: "active",
                      cursor: String(cursor),
                      truncated: true,
                      heartbeatMs: PUSH_HEARTBEAT_MS,
                    }),
                  )
                )
                  return

                lastSentAt = Date.now()
                continue
              }

              cursor = step.page.cursor
              let emitted = false

              for (const change of step.page.changes) {
                if (!wants(change, args, check.person.email)) continue
                emitted = true

                if (
                  !push(
                    eventStreamNotification(rpc.id, {
                      kind: "event",
                      eventId: `evt_${change.doc.id}_${change.doc.seq}`,
                      name: COLLECTION_CHANGED,
                      timestamp: change.doc.updated,
                      cursor: String(change.doc.seq),
                      data: { op: change.op, doc: change.doc },
                    }),
                  )
                )
                  return

                lastSentAt = Date.now()
              }

              if (!emitted && Date.now() - lastSentAt >= PUSH_HEARTBEAT_MS - 250) {
                if (
                  !push(
                    eventStreamNotification(rpc.id, {
                      kind: "heartbeat",
                      cursor: String(cursor),
                    }),
                  )
                )
                  return

                lastSentAt = Date.now()
              }
            }
          } catch (error) {
            if (!closed) {
              terminate(
                -32603,
                `events/stream failed inside the platform (trace ${trace}): ${String(error)}`,
              )
            }
          } finally {
            slot.release()
          }
        }

        void pump()
      },
      cancel() {
        closed = true
        slot.release()

        const id = currentWaiterId
        currentWaiterId = undefined

        if (id !== undefined) void run(target.cancelChanges(id)).catch(() => {})
      },
    })

    return HttpServerResponse.fromWeb(
      new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          "x-accel-buffering": "no",
          "x-openbelt-trace": trace,
        },
      }),
    )
  })

  return { streamEvents }
}
