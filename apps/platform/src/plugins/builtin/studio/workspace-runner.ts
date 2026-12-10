// WorkspaceDO Desktop Studio runner bridge: manages authenticated outbound WebSockets from
// OpenBelt Desktop instances, tracks local Claude/Codex availability per workspace member,
// dispatches Studio turns from AgentDO to Desktop, and forwards normalized turn events back.
import type { WorkspaceId } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { WorkspacePeoplePort } from "../../contracts/quota.ts"
import {
  RunnerInbound,
  type RunnerProviderName,
  RunnerSocketTag,
  type StudioRunnerDispatchRequest,
  type StudioRunnerEvent,
  type StudioRunnerStatus,
} from "./studio-runner-protocol.ts"

const RUNNER_TICKET_TTL_MS = 30_000

const decodeInbound = Schema.decodeUnknownOption(RunnerInbound)

const hex = (bytes: number) => crypto.getRandomValues(new Uint8Array(bytes)).toHex()

type PendingTicket = {
  readonly personId: string
  readonly email: string
  readonly deviceId: string
  readonly expiresAt: number
}

type ActiveRunnerRun = {
  readonly runId: string
  readonly actorId: string
  readonly personId: string
  readonly socketId: string
  readonly app: string
  readonly startedAt: number
}

const EMPTY_STATUS: StudioRunnerStatus = {
  connected: false,
  deviceId: null,
  deviceName: null,
  defaultProvider: null,
  claude: null,
  codex: null,
  connectedAt: null,
  activeRuns: 0,
}

const readAttachment = (socket: Runtime.Socket) =>
  socket.getAttachment(RunnerSocketTag).pipe(Effect.orElseSucceed(() => undefined))

export const openWorkspaceStudioRunner = (deps: {
  readonly workspaceId: WorkspaceId
  readonly getWebSockets: () => Effect.Effect<ReadonlyArray<Runtime.Socket>>
  readonly people: WorkspacePeoplePort
}) => {
  const { workspaceId, getWebSockets, people } = deps

  const agentRunnerDOs = Runtime.namespaceOf<{
    readonly runnerEvent: (runId: string, event: StudioRunnerEvent) => Effect.Effect<void>
    readonly runnerDisconnected: (runId: string) => Effect.Effect<void>
  }>("AgentDO")

  const tickets = new Map<string, PendingTicket>()
  const activeRuns = new Map<string, ActiveRunnerRun>()

  const pruneTickets = (now: number) => {
    for (const [k, v] of tickets) {
      if (v.expiresAt <= now) tickets.delete(k)
    }
  }

  const readyRunnerFor = Effect.fnUntraced(function* (personId: string) {
    const sockets = yield* getWebSockets()
    let best: { readonly socket: Runtime.Socket; readonly tag: RunnerSocketTag } | null = null

    for (const socket of sockets) {
      const tag = yield* readAttachment(socket)

      if (tag === undefined || tag.personId !== personId || !tag.ready) continue

      if (!tag.claude.available && !tag.codex.available) continue

      if (best === null || tag.connectedAt >= best.tag.connectedAt) {
        best = { socket, tag }
      }
    }

    return best
  })

  const studioRunnerTicketMake = Effect.fn("WorkspaceDO.studioRunnerTicketMake")(
    (personId: string, email: string, deviceId: string) =>
      Effect.sync(() => {
        const now = Date.now()

        pruneTickets(now)
        const ticket = `sr_${hex(24)}`

        tickets.set(ticket, {
          personId,
          email,
          deviceId,
          expiresAt: now + RUNNER_TICKET_TTL_MS,
        })

        return { ticket, expiresInSeconds: Math.round(RUNNER_TICKET_TTL_MS / 1000) }
      }),
  )

  const studioRunnerTicketRedeem = Effect.fn("WorkspaceDO.studioRunnerTicketRedeem")(
    (ticket: string) =>
      Effect.sync(() => {
        const now = Date.now()

        pruneTickets(now)
        const entry = tickets.get(ticket)

        if (entry === undefined) return null
        tickets.delete(ticket)

        if (entry.expiresAt <= now) return null

        return {
          personId: entry.personId,
          email: entry.email,
          deviceId: entry.deviceId,
        }
      }),
  )

  const studioRunnerStatus = Effect.fn("WorkspaceDO.studioRunnerStatus")(function* (
    personId: string,
  ): Effect.fn.Return<StudioRunnerStatus> {
    const best = yield* readyRunnerFor(personId)

    if (best === null) return EMPTY_STATUS

    let runCount = 0

    for (const run of activeRuns.values()) {
      if (run.personId === personId) runCount += 1
    }

    return {
      connected: true,
      deviceId: best.tag.deviceId,
      deviceName: best.tag.deviceName,
      defaultProvider: best.tag.defaultProvider,
      claude: best.tag.claude,
      codex: best.tag.codex,
      connectedAt: best.tag.connectedAt,
      activeRuns: runCount,
    }
  })

  const studioRunnerConnectedForEmail = Effect.fn("WorkspaceDO.studioRunnerConnectedForEmail")(
    function* (email: string) {
      const person = yield* people.find(email).pipe(Effect.orElseSucceed(() => null))

      if (person === null || person.status === "removed") return false

      return (yield* studioRunnerStatus(person.id)).connected
    },
  )

  const studioRunnerDispatch = Effect.fn("WorkspaceDO.studioRunnerDispatch")(function* (
    personId: string,
    req: StudioRunnerDispatchRequest,
  ) {
    const best = yield* readyRunnerFor(personId)

    if (best === null) {
      return { ok: false as const, reason: "NO_RUNNER_CONNECTED" }
    }

    const chosenProvider: RunnerProviderName | null =
      req.provider === "codex" && best.tag.codex.available
        ? "codex"
        : req.provider === "claude" && best.tag.claude.available
          ? "claude"
          : (best.tag.defaultProvider ??
            (best.tag.claude.available ? "claude" : best.tag.codex.available ? "codex" : null))

    if (chosenProvider === null) {
      return { ok: false as const, reason: "NO_PROVIDER_AVAILABLE" }
    }

    activeRuns.set(req.runId, {
      runId: req.runId,
      actorId: req.actorId,
      personId,
      socketId: best.tag.socketId,
      app: req.app,
      startedAt: Date.now(),
    })

    const payload = JSON.stringify({
      type: "run",
      runId: req.runId,
      actorId: req.actorId,
      app: req.app,
      preview: req.preview,
      prompt: req.prompt,
      instructions: req.instructions,
      mcpUrl: req.mcpUrl,
      mcpToken: req.mcpToken,
      provider: chosenProvider,
      resumeSessionId: req.resumeSessionId ?? null,
    })

    const sent = yield* best.socket.send(payload).pipe(
      Effect.as(true),
      Effect.catchCause(() => Effect.succeed(false)),
    )

    if (!sent) {
      activeRuns.delete(req.runId)

      return { ok: false as const, reason: "RUNNER_SEND_FAILED" }
    }

    yield* Effect.logInfo("studio.runner.dispatch").pipe(
      Effect.annotateLogs({
        workspace: workspaceId,
        personId,
        deviceId: best.tag.deviceId,
        app: req.app,
        runId: req.runId,
        provider: chosenProvider,
      }),
    )

    return {
      ok: true as const,
      deviceId: best.tag.deviceId,
      deviceName: best.tag.deviceName,
      provider: chosenProvider,
    }
  })

  const studioRunnerStop = Effect.fn("WorkspaceDO.studioRunnerStop")(function* (
    personId: string,
    runId: string,
  ) {
    const active = activeRuns.get(runId)

    if (active !== undefined && active.personId === personId) {
      activeRuns.delete(runId)
    }

    const sockets = yield* getWebSockets()
    let stopped = false

    for (const socket of sockets) {
      const tag = yield* readAttachment(socket)

      if (tag === undefined || tag.personId !== personId) continue

      if (active !== undefined && tag.socketId !== active.socketId) continue

      const sent = yield* socket.send(JSON.stringify({ type: "stop", runId })).pipe(
        Effect.as(true),
        Effect.catchCause(() => Effect.succeed(false)),
      )

      if (sent) stopped = true
    }

    yield* Effect.logInfo("studio.runner.stop").pipe(
      Effect.annotateLogs({ workspace: workspaceId, personId, runId, stopped }),
    )

    return { stopped }
  })

  const fetch = Effect.fnUntraced(function* () {
    const request = yield* HttpServerRequest

    if ((request.headers["upgrade"] ?? "").toLowerCase() !== "websocket") {
      return HttpServerResponse.text("Upgrade Required.\n", {
        status: 426,
        headers: { upgrade: "websocket" },
      })
    }

    const personId = request.headers["x-openbelt-runner-person"] ?? ""
    const email = request.headers["x-openbelt-runner-email"] ?? ""
    const deviceId = request.headers["x-openbelt-runner-device"] ?? ""

    if (personId === "" || email === "" || deviceId === "") {
      return HttpServerResponse.text("Missing runner identity.\n", { status: 403 })
    }

    // Close any superseded socket from the same device so reconnects never leave stale entries.
    const existing = yield* getWebSockets()

    for (const prev of existing) {
      const prevTag = yield* readAttachment(prev)

      if (prevTag !== undefined && prevTag.personId === personId && prevTag.deviceId === deviceId) {
        yield* prev.close(4000, "superseded").pipe(Effect.ignore)
      }
    }

    const [response, socket] = yield* Runtime.upgrade()
    const socketId = `rs_${hex(8)}`

    const initialTag: RunnerSocketTag = {
      socketId,
      personId,
      email,
      deviceId,
      deviceName: deviceId,
      ready: false,
      defaultProvider: null,
      claude: { available: false },
      codex: { available: false },
      connectedAt: Date.now(),
    }

    yield* socket.setAttachment(RunnerSocketTag, initialTag).pipe(Effect.orDie)
    yield* socket
      .send(JSON.stringify({ type: "welcome", personId, email, deviceId, socketId }))
      .pipe(Effect.ignore)

    yield* Effect.logInfo("studio.runner.connected").pipe(
      Effect.annotateLogs({ workspace: workspaceId, personId, deviceId, socketId }),
    )

    return response
  })

  const webSocketMessage = Effect.fn("WorkspaceDO.webSocketMessage")(function* (
    socket: Runtime.Socket,
    raw: string | ArrayBuffer,
  ) {
    const tag = yield* readAttachment(socket)

    if (tag === undefined) return

    const text = Predicate.isString(raw) ? raw : new TextDecoder().decode(raw)
    const parsed = decodeInbound(text)

    if (Option.isNone(parsed)) {
      yield* Effect.logWarning("studio.runner.invalid_frame").pipe(
        Effect.annotateLogs({ workspace: workspaceId, deviceId: tag.deviceId }),
      )

      return
    }

    const msg = parsed.value

    if (msg.type === "ping") {
      yield* socket.send(JSON.stringify({ type: "pong" })).pipe(Effect.ignore)

      return
    }

    if (msg.type === "hello") {
      const updated: RunnerSocketTag = {
        ...tag,
        deviceName:
          msg.deviceName && msg.deviceName.trim() !== "" ? msg.deviceName.trim() : tag.deviceName,
        ready: true,
        defaultProvider: msg.defaultProvider,
        claude: msg.claude,
        codex: msg.codex,
      }

      yield* socket.setAttachment(RunnerSocketTag, updated).pipe(Effect.orDie)
      yield* Effect.logInfo("studio.runner.hello").pipe(
        Effect.annotateLogs({
          workspace: workspaceId,
          personId: tag.personId,
          deviceId: tag.deviceId,
          deviceName: updated.deviceName,
          defaultProvider: updated.defaultProvider,
          claudeOk: updated.claude.available,
          codexOk: updated.codex.available,
        }),
      )

      return
    }

    // Strict tenant + person isolation: a runner can only push events to its own person's AgentDOs.
    const expectedPrefix = `${workspaceId}/${tag.personId}/`

    if (!msg.actorId.startsWith(expectedPrefix)) {
      yield* Effect.logWarning("studio.runner.actor_refused").pipe(
        Effect.annotateLogs({
          workspace: workspaceId,
          personId: tag.personId,
          actorId: msg.actorId,
        }),
      )

      return
    }

    if (msg.event.kind === "done") {
      activeRuns.delete(msg.runId)
    }

    yield* agentRunnerDOs
      .getByName(msg.actorId)
      .runnerEvent(msg.runId, msg.event)
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("studio.runner.forward_failed", cause).pipe(
            Effect.annotateLogs({
              workspace: workspaceId,
              actorId: msg.actorId,
              runId: msg.runId,
              kind: msg.event.kind,
            }),
          ),
        ),
      )
  })

  const webSocketClose = Effect.fn("WorkspaceDO.webSocketClose")(function* (
    socket: Runtime.Socket,
  ) {
    const tag = yield* readAttachment(socket)

    if (tag === undefined) return

    const orphaned: Array<ActiveRunnerRun> = []

    for (const [runId, run] of activeRuns) {
      if (run.socketId === tag.socketId) {
        orphaned.push(run)
        activeRuns.delete(runId)
      }
    }

    yield* Effect.logInfo("studio.runner.closed").pipe(
      Effect.annotateLogs({
        workspace: workspaceId,
        personId: tag.personId,
        deviceId: tag.deviceId,
        orphanedRuns: orphaned.length,
      }),
    )

    for (const run of orphaned) {
      yield* agentRunnerDOs.getByName(run.actorId).runnerDisconnected(run.runId).pipe(Effect.ignore)
    }
  })

  return {
    studioRunnerTicketMake,
    studioRunnerTicketRedeem,
    studioRunnerStatus,
    studioRunnerConnectedForEmail,
    studioRunnerDispatch,
    studioRunnerStop,
    fetch,
    webSocketMessage,
    webSocketClose,
  }
}
