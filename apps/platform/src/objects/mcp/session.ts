import { agentOf as knownAgent } from "../../lib/agents.ts"
import {
  eventError,
  eventRpcOf,
  isServerDiscover,
  withEventsCapability,
} from "../../lib/mcp-events.ts"
import { agentNameProblem, type Json, WhoAmI } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { taskableCallOf, taskErrorResponse, taskRpcOf } from "./tasks-core.ts"
import {
  agentMetaIn,
  agentOf,
  appOfArgs,
  type CallOnWire,
  callsIn,
  clientIn,
  clientNameIn,
  idOf,
  judge,
  type Judged,
  keptArgs,
  sessionLost,
  settleBody,
  withTrace,
} from "../../activity/tool-calls.ts"
import {
  directoryOnly,
  disallowedDirectoryReply,
  isToolsList,
  listedOnly,
  LISTS_EVERY_TOOL,
  mcpNameOf,
  unknownOperation,
  unwrapCall,
  withDirectoryInstructions,
} from "./two-tools.ts"
import { type McpContext } from "./context.ts"
import { openMcpEvents } from "./events.ts"
import { currentGuideInstructions } from "./guide.ts"
import { openMcpPluginOverlay } from "./plugins.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import {
  acceptsMcpPost,
  AGENT_HEADER,
  fastToolsListId,
  INITIALIZED,
  initializeProtocolOf,
  isInitialize,
  isInitializedNotification,
  KEEP_SESSIONS,
  lostSession,
  MCP_NAME,
  remote,
  Resumed,
  type SavedSession,
  SESSION,
  skillError,
  skillRpcOf,
  toolsListResultOf,
  UNKNOWN_SESSION,
  upgradeUrlElicitationError,
  whole,
} from "./remote.ts"
import { openMcpTasks } from "./tasks.ts"
import { type openRuntimeToolHandlers } from "./tools-runtime.ts"
import { type openWorkspaceToolHandlers } from "./tools-workspace.ts"
import type { McpToolPackHandle } from "../../plugins/contracts/index.ts"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as HttpEffect from "effect/http/HttpEffect"
import type * as HttpServerError from "effect/http/HttpServerError"
import { fromWeb, HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

export type McpSessionDeps = {
  readonly ctx: McpContext
  readonly toolNames: ReadonlySet<string>
  readonly serve: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpServerError.HttpServerError,
    HttpServerRequest | Scope.Scope
  >
  readonly management: ReturnType<typeof openWorkspaceToolHandlers>["management"]
  readonly answerSkills: McpToolPackHandle["answerSkills"]
  readonly packTaskHandlers: ReadonlyArray<NonNullable<McpToolPackHandle["answerTaskableCall"]>>
  readonly callConcurrently: ReturnType<typeof openRuntimeToolHandlers>["callConcurrently"]
  readonly workspaceAnswer: ReturnType<typeof openRuntimeToolHandlers>["workspaceAnswer"]
}

export const openMcpSession = (deps: McpSessionDeps) => {
  const {
    ctx,
    toolNames,
    serve,
    management,
    answerSkills,
    packTaskHandlers,
    callConcurrently,
    workspaceAnswer,
  } = deps

  const { kv, getHeader, putHeader, caller, workspace, isWorkspaceAdmin, setWorkspaceAdmin } = ctx

  const known = new Map<string, string>()

  let savedCache: ReadonlyArray<SavedSession> | undefined

  const saved = () => (savedCache ??= kv.get<ReadonlyArray<SavedSession>>("mcp:sessions") ?? [])

  const saveSessions = (next: ReadonlyArray<SavedSession>) => {
    savedCache = next
    kv.put("mcp:sessions", next)
  }

  const adopt = (session: SavedSession) =>
    saveSessions([session, ...saved()].slice(0, KEEP_SESSIONS))

  let cachedToolsRevision = -1
  const cachedTools = new Map<string, Json>()

  /**
   * `body` to the MCP server as a request like `template`, on `session` when given, answered whole.
   *
   * The server streams a reply (SSE) when anything reaches it before the result (a notification), and its tool goes on
   * writing it after. Read to the end here, before toHandled closes the request's scope (the reply's queue lives in it),
   * the reply is complete when the request's event answers: the tool and everything after it (observed's note) run in
   * that event, holding the object's turn, never after it has ended.
   */
  const handle = Effect.fnUntraced(function* (
    template: HttpServerRequest,
    body: string,
    session: string | undefined,
  ) {
    const headers = new Headers(template.headers)

    if (session === undefined) headers.delete(SESSION)
    else headers.set(SESSION, session)

    const name = headers.has(MCP_NAME) ? mcpNameOf(body) : undefined

    if (name !== undefined) headers.set(MCP_NAME, name)

    const request = new Request(new URL(template.url, "http://mcp.internal").href, {
      method: template.method,
      headers,
      body: template.method === "GET" || template.method === "HEAD" ? null : body,
    })

    // A rebuilt request carries its own pre-response handlers (they add the session header),
    // which toHandled applies; the response it settles on is the one to send.
    const sent: Array<HttpServerResponse.HttpServerResponse> = []

    yield* HttpEffect.toHandled(serve, (_, response) =>
      Effect.map(whole(response), (answered) => {
        sent.push(answered)
      }),
    ).pipe(Effect.provideService(HttpServerRequest, fromWeb(request)))

    return sent[0] ?? HttpServerResponse.empty({ status: 500 })
  })

  const start = Effect.fnUntraced(function* (template: HttpServerRequest, id: string) {
    const session = saved().find((s) => s.id === id)

    if (session === undefined) {
      return Resumed.Lost({
        reason: `this instance has no record of it (it never issued it, or it was forgotten: only a user's newest ${KEEP_SESSIONS} sessions are kept)`,
        unknown: true,
      })
    }

    const initialized = yield* handle(template, session.initialize, undefined)
    const started = initialized.headers[SESSION]

    if (started === undefined) {
      return Resumed.Lost({
        reason: `replaying its saved initialize got ${initialized.status} and no session`,
        unknown: false,
      })
    }

    yield* handle(template, INITIALIZED, started)
    known.set(id, started)
    yield* Effect.logInfo(`MCP session ${id} restarted after this instance was evicted`)

    return Resumed.Resumed({ session: started })
  })

  const restarting = new Map<string, Deferred.Deferred<Resumed>>()

  const restart = Effect.fnUntraced(function* (template: HttpServerRequest, id: string) {
    const pending = restarting.get(id)

    if (pending !== undefined) return yield* Runtime.idle(Deferred.await(pending))

    const deferred = Deferred.makeUnsafe<Resumed>()

    restarting.set(id, deferred)

    yield* Deferred.into(start(template, id), deferred).pipe(
      Effect.ensuring(Effect.sync(() => restarting.delete(id))),
    )

    return yield* Deferred.await(deferred)
  })

  const resume = (template: HttpServerRequest, id: string) => {
    const session = known.get(id)

    return session === undefined
      ? restart(template, id)
      : Effect.succeed(Resumed.Resumed({ session }))
  }

  /** Each session's client ("claude-code 2.1.3") and negotiated protocol, read once from its saved initialize. */
  const clients = new Map<
    string,
    {
      readonly label: string
      readonly name: string
      readonly protocol: string | undefined
    }
  >()

  /** The client and protocol a session's initialize named. */
  const sessionClient = (session: string) => {
    const cached = clients.get(session)

    if (cached !== undefined) return cached

    const initialize = saved().find((s) => s.id === session)?.initialize

    const client =
      initialize === undefined
        ? { label: "", name: "", protocol: undefined }
        : {
            label: clientIn(initialize),
            name: clientNameIn(initialize),
            protocol: initializeProtocolOf(initialize),
          }

    if (initialize !== undefined) clients.set(session, client)

    return client
  }

  const clientOf = (session: string) => sessionClient(session).label

  const agentIn = (session: string) =>
    agentOf(getHeader("oauthClient"), sessionClient(session).name)

  /**
   * One call to a tool, kept: the workspace's tool_calls (written after the answer, so an agent never waits on it), a log line, the
   * metric. Kept even when the workspace's record of it fails: that only logs.
   */
  const note = (
    call: CallOnWire,
    judged: Judged,
    ms: number,
    session: string,
    credential: string,
    trace: string,
  ) => {
    const who = caller()
    const client = clientOf(session)
    const agent = agentIn(session)
    const app = appOfArgs(call.args)

    const tool =
      toolNames.has(call.tool) ||
      management.some((entry) => entry.tool.name === call.tool) ||
      platformPlugins.getMcpTool(call.tool) !== undefined
        ? call.tool
        : "unknown"

    const line = `tool call: ${call.tool} ${judged.outcome} in ${ms} ms by ${who.user || "nobody"}${client === "" ? "" : ` (${client})`}${judged.error === "" ? "" : `: ${judged.error.slice(0, 200)}`}`

    return Effect.all(
      [
        Runtime.recordToolCall(tool, judged.outcome, ms),
        (judged.outcome === "defect" ? Effect.logWarning(line) : Effect.logInfo(line)).pipe(
          Effect.annotateLogs({ tool: call.tool, outcome: judged.outcome, ms, agent }),
          Effect.annotateLogs(app === "" ? {} : { app }),
        ),
        Runtime.tell(
          workspace()
            .toolCalled({
              at: new Date().toISOString(),
              trace: judged.trace === "" ? trace : judged.trace,
              person: who.user,
              client,
              session,
              credential,
              tool: call.tool,
              app,
              args: keptArgs(call.tool, call.args),
              outcome: judged.outcome,
              ms,
              error: judged.error,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(`the workspace's record of a ${call.tool} call failed`, cause),
              ),
            ),
        ),
        platformPlugins.hooks.fire("mcp.tool.after", {
          workspace: who.workspaceName,
          workspaceId: who.workspace,
          user: who.user,
          tool: call.tool,
          outcome: judged.outcome === "ok" ? "ok" : "error",
          ms,
          error: judged.error === "" ? undefined : judged.error,
        }),
      ],
      { discard: true },
    )
  }

  /**
   * `respond`'s answer to a body with tools/call in it, each call kept (note) and each error given the trace (settleBody). A
   * call the reply never answers (the session was lost) is kept as invalid (a 4xx) or a defect.
   */
  const observed = Effect.fnUntraced(function* <R>(
    calls: ReadonlyArray<CallOnWire>,
    session: string,
    credential: string,
    trace: string,
    respond: Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>,
  ) {
    const started = Date.now()
    const pending = new Map(calls.map((call) => [call.id, call] as const))
    const outcomes: Array<string> = []

    const settle = (answered: Json) => {
      const reply = upgradeUrlElicitationError(unknownOperation(answered))
      const id = idOf(reply)
      const call = pending.get(id)

      if (call === undefined) return Effect.succeed(reply)

      pending.delete(id)

      if (sessionLost(reply)) return Effect.succeed(reply)

      const judged = judge(reply)

      outcomes.push(judged.outcome)

      return note(call, judged, Date.now() - started, session, credential, trace).pipe(
        Effect.as(
          judged.outcome === "ok"
            ? reply
            : withTrace(reply, judged.trace === "" ? trace : judged.trace),
        ),
      )
    }

    const unanswered = (status: number) =>
      Effect.suspend(() =>
        Effect.forEach(
          [...pending.values()],
          (call) =>
            note(
              call,
              {
                outcome: status >= 400 && status < 500 ? "invalid" : "defect",
                error: `no answer to the call (HTTP ${status})`,
                trace: "",
              },
              Date.now() - started,
              session,
              credential,
              trace,
            ),
          { discard: true },
        ),
      )

    const response = yield* respond
    const body = yield* settleBody(response.body, settle, unanswered(response.status))

    yield* Effect.annotateCurrentSpan({ "openbelt.outcome": outcomes.join(",") })

    return body === response.body ? response : HttpServerResponse.setBody(response, body)
  })

  const answer = Effect.fnUntraced(function* (request: HttpServerRequest, trace: string) {
    const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""))
    const claimed = request.headers[SESSION]

    // The agent acting for the person: what this call names in _meta, else the request's header, else its client, if OpenBelt knows it.
    const named = agentMetaIn(rawBody) ?? request.headers[AGENT_HEADER]

    const session =
      claimed === undefined ? { label: "", name: "", protocol: undefined } : sessionClient(claimed)

    const applyRequestHeaders = () => {
      putHeader("workspace", request.headers["x-openbelt-workspace"] ?? "")
      putHeader("workspaceName", request.headers["x-openbelt-workspace-name"] ?? "")
      putHeader("user", request.headers["x-openbelt-user"] ?? "")
      putHeader("person", request.headers["x-openbelt-person"] ?? "")
      putHeader("origin", request.headers["x-openbelt-origin"] ?? "")
      putHeader("oauthClient", decodeURIComponent(request.headers["x-openbelt-oauth-client"] ?? ""))
      putHeader("apps", decodeURIComponent(request.headers["x-openbelt-apps"] ?? ""))
      putHeader("level", request.headers["x-openbelt-level"] ?? "")
      putHeader("connections", decodeURIComponent(request.headers["x-openbelt-connections"] ?? ""))
      putHeader("scopes", request.headers["x-openbelt-scopes"] ?? "")
      putHeader("mcpSurface", request.headers["x-openbelt-mcp-surface"] ?? "")
      putHeader("agentProblem", named === undefined ? "" : (agentNameProblem(named) ?? ""))
      putHeader(
        "agent",
        named ?? knownAgent(session.name)?.id ?? knownAgent(getHeader("oauthClient"))?.id ?? "",
      )
    }

    applyRequestHeaders()

    const directory = request.headers["x-openbelt-mcp-surface"] === "directory"

    if (directory) {
      const denied = disallowedDirectoryReply(rawBody)

      if (denied !== undefined) return HttpServerResponse.jsonUnsafe(denied, { status: 200 })
    }

    // call({ tool, args }) becomes the operation's own tools/call here, so everything below sees the operation.
    const body = directory ? rawBody : unwrapCall(rawBody)
    const calls = callsIn(body)
    const listing = isToolsList(body)
    const cliListing = listing && !directory && session.name === LISTS_EVERY_TOOL

    const controlOnly =
      calls.length === 0 &&
      !cliListing &&
      (listing || isInitialize(body) || isInitializedNotification(body) || isServerDiscover(body))

    if (!controlOnly) {
      const identity = yield* remote(
        workspace().whoami(caller().workspaceName, caller().person),
      ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(WhoAmI)), Effect.orDie)

      setWorkspaceAdmin(
        identity.person.role === "admin" &&
          identity.person.status !== "removed" &&
          caller().apps === "every" &&
          caller().level === "all" &&
          caller().connections === "level",
      )
    }

    const advertiseEvents =
      isServerDiscover(body) || (isInitialize(body) && initializeProtocolOf(body) === "2026-07-28")

    const advertisePrompts = isInitialize(body) && platformPlugins.mcpPrompts().length > 0
    const refreshInstructions = !directory && isInitialize(body)

    if (
      advertiseEvents ||
      advertisePrompts ||
      refreshInstructions ||
      (directory && isInitialize(body))
    ) {
      const started = yield* respond(request, body, claimed, trace)

      const rewritten = yield* settleBody(
        started.body,
        (reply) => {
          let out = directory && isInitialize(body) ? withDirectoryInstructions(reply) : reply

          if (refreshInstructions) out = withGuideInstructions(out, currentGuideInstructions())

          if (advertiseEvents) out = withEventsCapability(out)

          if (advertisePrompts) out = withPromptsCapability(out)

          return Effect.succeed(out)
        },
        Effect.void,
      )

      return rewritten === started.body ? started : HttpServerResponse.setBody(started, rewritten)
    }

    if (
      isInitializedNotification(body) &&
      claimed !== undefined &&
      acceptsMcpPost(request.method, request.headers, session.protocol)
    ) {
      return yield* Resumed.$match(yield* resume(request, claimed), {
        Lost: ({ reason, unknown }) =>
          Effect.logWarning(
            `MCP session ${claimed} can't be resumed: ${reason}; ${unknown ? "the gateway looks for it where it lived before people, else the client starts a new session" : "told the client to start a new session"}`,
          ).pipe(
            Effect.as(
              unknown
                ? HttpServerResponse.setHeader(
                    lostSession(body, claimed, reason, trace),
                    UNKNOWN_SESSION,
                    "1",
                  )
                : lostSession(body, claimed, reason, trace),
            ),
          ),
        Resumed: () =>
          Effect.succeed(
            HttpServerResponse.empty({ status: 202, headers: { [SESSION]: claimed } }),
          ),
      })
    }

    // /mcp/directory lists curated discrete first-party tools; /mcp lists search and call; openbelt-cli gets every tool (admin tools gated by role).
    if (listing) {
      let surface: "directory" | "agent" | "cli:admin" | "cli:member" = "agent"

      if (directory) surface = "directory"
      else if (cliListing) surface = isWorkspaceAdmin() ? "cli:admin" : "cli:member"

      const pluginRevision = platformPlugins.revision()

      if (pluginRevision !== cachedToolsRevision) {
        cachedTools.clear()
        cachedToolsRevision = pluginRevision
      }

      const cached = cachedTools.get(surface)
      const fastId = fastToolsListId(body)

      if (
        cached !== undefined &&
        claimed !== undefined &&
        Option.isSome(fastId) &&
        acceptsMcpPost(request.method, request.headers, session.protocol)
      ) {
        return yield* Resumed.$match(yield* resume(request, claimed), {
          Lost: ({ reason, unknown }) =>
            Effect.logWarning(
              `MCP session ${claimed} can't be resumed: ${reason}; ${unknown ? "the gateway looks for it where it lived before people, else the client starts a new session" : "told the client to start a new session"}`,
            ).pipe(
              Effect.as(
                unknown
                  ? HttpServerResponse.setHeader(
                      lostSession(body, claimed, reason, trace),
                      UNKNOWN_SESSION,
                      "1",
                    )
                  : lostSession(body, claimed, reason, trace),
              ),
            ),
          Resumed: () =>
            Effect.succeed(
              HttpServerResponse.jsonUnsafe(
                { jsonrpc: "2.0", id: fastId.value, result: cached },
                { headers: { [SESSION]: claimed } },
              ),
            ),
        })
      }

      const listed = yield* respond(request, body, claimed, trace)

      const only = yield* settleBody(
        listed.body,
        (reply) => {
          const out = Match.value(surface).pipe(
            Match.when("directory", () => directoryOnly(reply)),
            Match.when("agent", () => listedOnly(reply)),
            Match.when("cli:admin", () => appendPluginTools(reply, true)),
            Match.when("cli:member", () => appendPluginTools(reply, false)),
            Match.exhaustive,
          )

          const parsed = toolsListResultOf(out)

          if (Option.isSome(parsed) && platformPlugins.revision() === cachedToolsRevision) {
            cachedTools.set(surface, parsed.value.result)
          }

          return Effect.succeed(out)
        },
        Effect.void,
      )

      return only === listed.body ? listed : HttpServerResponse.setBody(listed, only)
    }

    if (calls.length === 0) return yield* respond(request, body, claimed, trace)

    if (calls.some((call) => call.missingId)) {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: 'Invalid Request: "tools/call" requires a string or number "id".',
          },
        },
        { status: 400 },
      )
    }

    if (platformPlugins.hooks.count("mcp.tool.before") > 0) {
      if (claimed !== undefined) {
        const resumed = yield* resume(request, claimed)

        if (Resumed.$is("Lost")(resumed)) {
          const { reason, unknown } = resumed

          yield* Effect.logWarning(
            `MCP session ${claimed} can't be resumed: ${reason}; ${unknown ? "the gateway looks for it where it lived before people, else the client starts a new session" : "told the client to start a new session"}`,
          )

          return unknown
            ? HttpServerResponse.setHeader(
                lostSession(body, claimed, reason, trace),
                UNKNOWN_SESSION,
                "1",
              )
            : lostSession(body, claimed, reason, trace)
        }
      }

      const started = Date.now()
      const me = caller()
      const admin = isWorkspaceAdmin()
      const deniedReasons = new Map<string, string>()

      for (const call of calls) {
        const before = yield* platformPlugins.hooks.triggerAway("mcp.tool.before", {
          workspace: me.workspaceName,
          workspaceId: me.workspace,
          user: me.user,
          isAdmin: admin,
          level: me.level,
          tool: call.tool,
          args: call.args,
        })

        if (before.denyReason !== undefined && !deniedReasons.has(call.id)) {
          deniedReasons.set(call.id, before.denyReason)
        }
      }

      // Restore per-request headers and admin flag after yielding McpDO's turn in triggerAway
      // so an interleaved request for the same person with another token cannot clobber them.
      applyRequestHeaders()
      setWorkspaceAdmin(admin)

      if (deniedReasons.size > 0) {
        const parsedBody = Option.getOrUndefined(decodeJson(body))
        const isBatch = Array.isArray(parsedBody)

        if (isBatch && session.protocol !== undefined && session.protocol !== "2025-03-26") {
          return HttpServerResponse.jsonUnsafe(
            {
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32600,
                message: "JSON-RPC batches are not supported",
              },
            },
            { status: 400 },
          )
        }

        const ms = Date.now() - started
        const headers = claimed === undefined ? undefined : { [SESSION]: claimed }
        const credential = request.headers["x-openbelt-credential"] ?? ""
        const rawItems = isBatch ? parsedBody : parsedBody === undefined ? [] : [parsedBody]
        const rawIds = new Map<string, string | number>()

        for (const item of rawItems) {
          if (!Predicate.isObject(item) || Array.isArray(item)) continue

          const rawId = item["id"]

          if (Predicate.isString(rawId) || Predicate.isNumber(rawId)) {
            rawIds.set(String(rawId), rawId)
          }
        }

        const buildDenied = (call: CallOnWire, reason: string) => ({
          jsonrpc: "2.0" as const,
          id: rawIds.get(call.id) ?? call.id,
          result: {
            isError: true,
            structuredContent: { error: reason, code: "not_allowed", trace },
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: reason, code: "not_allowed", trace }),
              },
            ],
          },
        })

        const callReplies = new Map<string, ReturnType<typeof buildDenied>>()

        for (const call of calls) {
          const reason =
            deniedReasons.get(call.id) ??
            "Batch aborted because another tool call was denied by policy."

          callReplies.set(call.id, buildDenied(call, reason))

          yield* note(
            call,
            { outcome: "refused", error: reason, trace },
            ms,
            claimed ?? "",
            credential,
            trace,
          )
        }

        if (!isBatch) {
          const first = calls[0]

          return HttpServerResponse.jsonUnsafe(
            first === undefined ? null : (callReplies.get(first.id) ?? null),
            headers === undefined ? undefined : { headers },
          )
        }

        const batchReplies: Array<Json> = []

        for (const item of rawItems) {
          if (!Predicate.isObject(item) || Array.isArray(item)) continue

          const rawId = item["id"]

          if (!Predicate.isString(rawId) && !Predicate.isNumber(rawId)) continue

          const key = String(rawId)
          const toolReply = callReplies.get(key)

          if (toolReply !== undefined) {
            batchReplies.push(toolReply)
          } else {
            batchReplies.push({
              jsonrpc: "2.0",
              id: rawId,
              error: {
                code: -32000,
                message: "Batch aborted because a tool call in the batch was denied by policy.",
              },
            })
          }
        }

        return HttpServerResponse.jsonUnsafe(
          batchReplies,
          headers === undefined ? undefined : { headers },
        )
      }
    }

    const tools = calls.map((c) => c.tool).join(",")

    // The credential is this request's, not the object's: one object answers several of a person's agents at once.
    return yield* observed(
      calls,
      claimed ?? "",
      request.headers["x-openbelt-credential"] ?? "",
      trace,
      respond(request, body, claimed, trace),
    ).pipe(
      Effect.withSpan(`McpDO.tool ${tools}`, {
        attributes: {
          "openbelt.tool": tools,
          "openbelt.person": caller().user,
          "openbelt.client": clientOf(claimed ?? ""),
          "openbelt.agent": agentIn(claimed ?? ""),
        },
      }),
    )
  })

  const { answerEventRpc } = openMcpEvents(ctx)

  const { answerTaskRpc, answerTaskableCall } = openMcpTasks({
    ctx,
    packTaskHandlers,
    callConcurrently,
    workspaceAnswer,
    clientOf,
  })

  const {
    withGuideInstructions,
    withPromptsCapability,
    appendPluginTools,
    answerPluginPromptRpc,
    answerPluginToolCall,
  } = openMcpPluginOverlay(ctx, toolNames)

  const respond = Effect.fnUntraced(function* (
    request: HttpServerRequest,
    body: string,
    claimed: string | undefined,
    trace: string,
  ) {
    const pluginPromptAnswer = yield* answerPluginPromptRpc(body, claimed, trace)

    if (pluginPromptAnswer !== undefined) return pluginPromptAnswer

    const pluginAnswer = yield* answerPluginToolCall(body, claimed, trace)

    if (pluginAnswer !== undefined) return pluginAnswer
    const skillRpc = skillRpcOf(body)

    if (skillRpc !== undefined && answerSkills !== undefined)
      return yield* answerSkills(skillRpc).pipe(
        Effect.catchCause((cause) =>
          Effect.logError(`${skillRpc.method} failed`, cause).pipe(
            Effect.as(
              skillError(
                skillRpc.id,
                -32603,
                `${skillRpc.method} failed inside the platform; try again (trace ${trace})`,
              ),
            ),
          ),
        ),
      )

    const taskRpc = taskRpcOf(body)

    if (taskRpc !== undefined)
      return yield* answerTaskRpc(request, taskRpc).pipe(
        Effect.catchCause((cause) =>
          Effect.logError(`${taskRpc.method} failed`, cause).pipe(
            Effect.as(
              taskErrorResponse(
                taskRpc.id,
                -32603,
                `${taskRpc.method} failed inside the platform; try again (trace ${trace})`,
              ),
            ),
          ),
        ),
      )

    const eventRpc = eventRpcOf(body)

    if (eventRpc !== undefined)
      return yield* answerEventRpc(eventRpc).pipe(
        Effect.catchCause((cause) =>
          Effect.logError(`${eventRpc.method} failed`, cause).pipe(
            Effect.as(
              eventError(
                eventRpc.id,
                -32603,
                `${eventRpc.method} failed inside the platform; try again (trace ${trace})`,
              ),
            ),
          ),
        ),
      )

    const taskable = taskableCallOf(body)

    if (taskable !== undefined) {
      const answered = yield* answerTaskableCall(
        taskable,
        claimed ?? "",
        request.headers["x-openbelt-credential"] ?? "",
        trace,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logError(`taskable ${taskable.name} failed`, cause).pipe(
            Effect.as(
              taskErrorResponse(
                taskable.id,
                -32603,
                `${taskable.name} failed inside the platform; try again (trace ${trace})`,
              ),
            ),
          ),
        ),
      )

      if (answered !== undefined) return answered
    }

    if (claimed === undefined) {
      const response = yield* handle(request, body, undefined)
      const started = response.headers[SESSION]

      if (started !== undefined && isInitialize(body)) {
        known.set(started, started)
        saveSessions([{ id: started, initialize: body }, ...saved()].slice(0, KEEP_SESSIONS))
      }

      return response
    }

    return yield* Resumed.$match(yield* resume(request, claimed), {
      Lost: ({ reason, unknown }) =>
        Effect.logWarning(
          `MCP session ${claimed} can't be resumed: ${reason}; ${unknown ? "the gateway looks for it where it lived before people, else the client starts a new session" : "told the client to start a new session"}`,
        ).pipe(
          Effect.as(
            unknown
              ? HttpServerResponse.setHeader(
                  lostSession(body, claimed, reason, trace),
                  UNKNOWN_SESSION,
                  "1",
                )
              : lostSession(body, claimed, reason, trace),
          ),
        ),
      Resumed: ({ session }) =>
        handle(request, body, session).pipe(
          Effect.map((response) =>
            response.headers[SESSION] === undefined
              ? response
              : HttpServerResponse.setHeader(response, SESSION, claimed),
          ),
        ),
    })
  })

  return {
    saved,
    adopt,
    answer,
  }
}
