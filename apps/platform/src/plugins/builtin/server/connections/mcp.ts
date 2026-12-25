import { AGENT_CHARS, Fields, forAgent, keepFields } from "../../../../connections/answers.ts"
import { type Called } from "../../../../connections/index.ts"
import { connectionLabel } from "../../../../connections/labels.ts"
import { connectUrl, tokenUrl } from "../../../../connections/signins/context.ts"
import { textOf } from "../../../../connections/upstream.ts"
import {
  ConnectLink,
  ConnectionView,
  goesTo,
  grantFor,
  grantRefusal,
  levelRefusal,
  Refused,
} from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import {
  cli,
  codePath,
  elicitActionOf,
  elicitUrl,
  LISTED_MAX,
  newTrace,
  remote,
  supportsUrlElicitation,
  supportsUrlElicitation2025,
  TOOLS_LISTED,
  toolValue,
  Traced,
  urlElicitationErrorResult,
  wireCallToolResult,
} from "../../../../objects/mcp/remote.ts"
import { completeToolResponse, TASK_FAST_PATH_MS } from "../../../../objects/mcp/tasks-core.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import {
  CONNECTIONS_MCP_TOOL_NAMES,
  type ExecuteConnectionCall,
  type ExecuteConnectionFailure,
} from "../../../contracts/connections.ts"
import type {
  McpFastTaskRunner,
  McpFastTaskWorkContext,
  McpManagementToolHandler,
  McpPackHost,
  McpTaskableCall,
  McpToolPack,
} from "../../../contracts/mcp-pack.ts"
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

const FOUND = 5

const ConnectionsTool = Tool.make("connections", {
  description:
    "Search first: before building an app, connections({ search: \"pokemon\" }) (what it's about: its data or service) lists the few connections that match, with their tools, and what OpenBelt's catalog could add. Connections are the MCP servers and HTTP or GraphQL APIs the workspace's admins added, as you see them: whose token each uses, your level (none, read or all) and why, each tool usable or not. connections({ connection }) gives one's tools' input schemas; connection_call runs a tool. One that signs in with OAuth gives connect.url to send the person. Never ask anyone for a token: they set their own (setYourToken says how).",
  parameters: Schema.Struct({
    connection: Schema.optionalKey(Schema.String).annotate({
      description: "One connection's name: just it, with each tool's input schema",
    }),
    search: Schema.optionalKey(Schema.String).annotate({
      description:
        'Words for what you need ("pokemon", "weather forecast", "list repos for a user"). Without connection: the few connections that match best, each with its matching tools (connection, plus search, gives their input schemas). With connection: only its tools that match, best first, with their input schemas',
    }),
  }),
  success: Traced({
    connections: Schema.Array(ConnectionView),
    notAdded: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          provider: Schema.String,
          name: Schema.String,
          about: Schema.String,
          signIn: Schema.String,
        }),
      ),
    ).annotate({
      description:
        "OpenBelt's catalog entries this workspace hasn't added that match the search: use connection_add if available to you; otherwise ask a workspace admin to add one. Don't make up its data",
    }),
    note: Schema.String,
  }),
  failure: Refused,
}).annotate(Tool.Readonly, true)

const ConnectionsToolkit = Toolkit.make(
  ConnectionsTool.annotate(
    Tool.Meta,
    cli(
      [
        "connection list [search...]",
        "The services the workspace connects to, which you can use and why",
      ],
      [
        "connection info <connection>",
        "One connection: its tools, their inputs, whether you're connected",
      ],
    ),
  ),
)

const ConnectionCall = Tool.make("connection_call", {
  description:
    'Call a tool of one of the workspace\'s connections, e.g. connection_call({ tool: "deepwiki.ask_wiki_question", input: { repoName: "facebook/react", question: "How does Suspense work?" } }). The result is the server\'s own content (isError when its tool failed), then a line with the outcome, ms and trace. A tool you can\'t use is refused before it reaches the server, saying which setting refused it and who can change it. Some servers take 10-60s.',
  parameters: Schema.Struct({
    tool: Schema.String.annotate({ description: "<connection>.<tool>, as connections lists it" }),
    input: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)).annotate({
      description: "The tool's arguments, as its input schema says (connections({ connection }))",
    }),
    as: Schema.optionalKey(Schema.Literals(["workspace", "me"])).annotate({
      description:
        "Whose token: the workspace's or your own. Needed only when the connection has both; connections says",
    }),
    fields: Schema.optionalKey(Fields),
  }),
  success: Schema.Struct({
    tool: Schema.String,
    outcome: Schema.Literals(["ok", "tool_error", "refused", "failed"]).annotate({
      description:
        "ok; tool_error: the server ran it and said it failed; refused: OpenBelt didn't send it (a setting, the text says which); failed: the server didn't answer or refused OpenBelt",
    }),
    runsAs: Schema.String.annotate({
      description: "Whose token it ran with: workspace, me, none, or -",
    }),
    text: Schema.String.annotate({ description: "The result's text, or why it didn't run" }),
    structured: Schema.NullOr(Schema.Json).annotate({
      description: "The server's own structuredContent, when it sent one",
    }),
    connect: Schema.optionalKey(ConnectLink).annotate({
      description:
        "When a person connecting fixes it (not connected, a sign-in that stopped working, a scope the tool needs, an admin's setup first): the link to send them, and why",
    }),
    ms: Schema.Number,
    trace: Schema.String.annotate({ description: "app_logs with trace finds the call's line" }),
  }),
})

const connectionCallInput = Schema.decodeUnknownSync(McpSchema.ToolJson)(
  Schema.toJsonSchemaDocument(ConnectionCall.parametersSchema).schema,
)

const connectionCallOutput = Schema.decodeUnknownSync(McpSchema.ToolOutputJson)(
  Schema.toJsonSchemaDocument(ConnectionCall.successSchema).schema,
)

const decodeConnectionCall = Schema.decodeUnknownEffect(ConnectionCall.parametersSchema)

const encodeConnectionCall = Schema.encodeSync(ConnectionCall.successSchema)

const decodeBlock = Schema.decodeUnknownOption(McpSchema.ContentBlock)

const ConnectionOnly = Schema.decodeUnknownOption(
  Schema.Struct({
    connection: Schema.String,
    token: Schema.optionalKey(Schema.Undefined),
  }),
)

const ConnectAsk = Schema.decodeUnknownOption(
  Schema.Struct({
    connection: Schema.String,
    scope: Schema.optionalKey(Schema.String),
  }),
)

const refusedResult = (cause: Refused) =>
  new McpSchema.CallToolResult({
    isError: true,
    structuredContent: { error: cause.message, code: "refused" },
    content: [{ type: "text", text: JSON.stringify({ error: cause.message, code: "refused" }) }],
  })

const calledResult = (tool: string, called: Called, trace: string) => {
  if (called.kind === "not_run") {
    const said = {
      tool,
      outcome: called.outcome,
      runsAs: "-",
      text: called.message,
      structured: null,
      ms: called.ms,
      trace,
    }

    return new McpSchema.CallToolResult({
      isError: true,
      content: [
        {
          type: "text",
          text: `${called.outcome === "refused" ? "Refused by OpenBelt" : "The server failed"}: ${called.message} (trace ${trace})`,
        },
      ],
      structuredContent: encodeConnectionCall(
        called.connect === undefined ? said : { ...said, connect: called.connect },
      ),
    })
  }

  const { result } = called

  return new McpSchema.CallToolResult({
    isError: result.isError ?? false,
    content: [
      ...result.content.map((block) => {
        const decoded = Option.getOrElse(decodeBlock(block), (): McpSchema.ContentBlock => ({
          type: "text",
          text: JSON.stringify(block),
        }))

        return decoded.type === "text" && decoded.text.length > AGENT_CHARS
          ? { type: "text" as const, text: forAgent(decoded.text) }
          : decoded
      }),
      {
        type: "text",
        text: `(openbelt: ${tool} ${called.outcome} in ${called.ms}ms as ${called.runsAs}, trace ${trace})`,
      },
    ],
    structuredContent: encodeConnectionCall({
      tool,
      outcome: called.outcome,
      runsAs: called.runsAs,
      text: forAgent(textOf(result)),
      structured: result.structuredContent ?? null,
      ms: called.ms,
      trace,
    }),
  })
}

const connectionOffMessage = (
  connections: ExecuteConnectionCall["connections"],
  level: ExecuteConnectionCall["level"],
  user: string,
  qualified: string,
) => {
  const grant = grantFor(connections, level, qualified.split(".")[0] ?? qualified)

  if (grant !== "off") return undefined

  const [connection = qualified, tool = ""] = qualified.split(".")

  return connections === "level"
    ? levelRefusal(
        level,
        "live",
        `call ${qualified} (a call to a connection leaves OpenBelt)`,
        user,
      )
    : grantRefusal("off", connectionLabel(connection), tool, user)
}

export const callConnectionFromExecute = Effect.fn("connections.callFromExecute")(function* (
  call: ExecuteConnectionCall,
): Effect.fn.Return<ReturnType<typeof toolValue>, ExecuteConnectionFailure> {
  const qualified = `${call.connection}.${call.tool}`
  const shown = codePath("workspace.connections", call.connection, call.tool)

  // A call to a connection leaves OpenBelt, from code run in a preview too: one whose connections follow its level needs Write;
  // one with its own grant judges each tool by it.
  if (call.connections === "level" && !goesTo(call.level, "live")) {
    return yield* Effect.fail({
      ok: false as const,
      error: levelRefusal(call.level, "live", `call ${qualified}`, call.user),
      status: 403,
      code: "not_allowed" as const,
    })
  }

  const off = connectionOffMessage(call.connections, call.level, call.user, qualified)

  if (off !== undefined) {
    return yield* Effect.fail({
      ok: false as const,
      error: off,
      status: 403,
      code: "not_allowed" as const,
    })
  }

  const ws = (yield* WorkspaceDO).getByName(call.workspaceId)

  if (call.readonly && !(yield* ws.toolOnlyReads(qualified))) {
    return yield* Effect.fail({
      ok: false as const,
      error: `execute is read-only (readonly: true), so ${shown}, a connection tool not marked read-only, was refused and nothing was sent. Run it without readonly to change things`,
      status: 423,
      code: "check_readonly" as const,
    })
  }

  const grant = grantFor(call.connections, call.level, qualified.split(".")[0] ?? qualified)

  const called = yield* ws.connectionCall(
    call.person,
    qualified,
    call.input,
    undefined,
    call.trace,
    call.origin,
    grant,
  )

  if (called.kind === "not_run") {
    return yield* Effect.fail({
      ok: false as const,
      error: `${shown} ${called.outcome === "refused" ? "was refused by OpenBelt" : "failed: its server didn't answer"}: ${called.message}`,
      status: 403,
      code: "not_allowed" as const,
    })
  }

  if (called.outcome === "tool_error") {
    return yield* Effect.fail({
      ok: false as const,
      error: `${shown}: the server says it failed: ${textOf(called.result)}`,
      status: 502,
      code: "upstream_failed" as const,
    })
  }

  return toolValue(called.result.structuredContent, textOf(called.result))
})

const openConnectionsPack = Effect.fn("plugin.connections.mcp")(function* (host: McpPackHost) {
  const workspaces = yield* WorkspaceDO
  const { caller } = host
  const workspace = () => workspaces.getByName(caller().workspace)

  const grantOf = (qualified: string) =>
    grantFor(caller().connections, caller().level, qualified.split(".")[0] ?? qualified)

  const connectionOff = (qualified: string) =>
    connectionOffMessage(caller().connections, caller().level, caller().user, qualified)

  const isWorkspaceAdmin = () => host.isWorkspaceAdmin()

  const elicitConnectionToken = Effect.fnUntraced(function* (
    connection: string,
    whose: "mine" | "workspace",
    trace: string,
  ) {
    const request = yield* McpSchema.McpRequestContext

    const [view] = yield* remote(
      workspace().connections(caller().person, caller().origin, connection, {
        search: undefined,
        past: 1,
      }),
    )

    if (view === undefined)
      return yield* new Refused({
        message: `there's no connection "${connection}" in ${caller().workspaceName}`,
      })

    if (view.signIn === "oauth")
      return yield* new Refused({
        message: `${connection} signs in with OAuth rather than a pasted token. Use connection_connect or open ${connectUrl(caller().origin, connection, whose)}.`,
      })

    if (whose === "workspace" && !isWorkspaceAdmin())
      return yield* new Refused({
        message: `only a workspace admin can set the shared workspace token for ${connection}`,
      })

    if (whose === "workspace" && view.workspaceToken === "not used")
      return yield* new Refused({
        message: `${connection} uses each person's own token rather than a shared workspace token. Use connection_token_set instead.`,
      })

    if (whose === "mine" && view.yourToken === "not used")
      return yield* new Refused({
        message: `${connection} uses the workspace's shared token rather than a personal token. A workspace admin can set it with connection_workspace_token_set.`,
      })

    const link = tokenUrl(caller().origin, connection, whose)
    const isSet = whose === "workspace" ? view.workspaceToken === "set" : view.yourToken === "set"
    const action = elicitActionOf(request, "connect")

    const prompt =
      whose === "workspace"
        ? `Open OpenBelt to set the shared workspace API key for ${connection} securely (keeps it out of chat):`
        : `Open OpenBelt to enter your token for ${connection} securely (keeps it out of chat):`

    if (action === undefined && supportsUrlElicitation(request)) {
      return elicitUrl("connect", prompt, link, JSON.stringify({ connection, whose }))
    }

    if (action === undefined && supportsUrlElicitation2025(request)) {
      return urlElicitationErrorResult(prompt, link)
    }

    const { message, isError } = Match.value(action).pipe(
      Match.when("accept", () => ({
        message: isSet
          ? `${connection} token is saved. You can now use ${connection} tools.`
          : `The browser prompt closed before a token was saved for ${connection}. Open ${link} to enter it securely.`,
        isError: false,
      })),
      Match.when("decline", () => ({
        message: `The user declined entering a token for ${connection}. They can set it later at ${link}.`,
        isError: true,
      })),
      Match.when("cancel", () => ({
        message: `The user cancelled entering a token for ${connection}. They can set it later at ${link}.`,
        isError: true,
      })),
      Match.when(undefined, () => ({
        message: `Never ask for a token in chat. Send the person this OpenBelt link to enter it securely: ${link}`,
        isError: false,
      })),
      Match.exhaustive,
    )

    const structured = {
      connection,
      scope: whose,
      connected: isSet,
      url: link,
      next: message,
      trace,
    }

    return new McpSchema.CallToolResult({
      isError,
      content: [{ type: "text", text: message }],
      structuredContent: structured,
    })
  })

  const elicitConnectionConnect = Effect.fnUntraced(function* (
    connection: string,
    whose: "mine" | "workspace",
    scope: string | undefined,
    trace: string,
  ) {
    const request = yield* McpSchema.McpRequestContext

    const [view] = yield* remote(
      workspace().connections(caller().person, caller().origin, connection, {
        search: undefined,
        past: 1,
      }),
    )

    if (view === undefined) return undefined

    if (view.signIn !== "oauth") {
      if (view.credential === "none") return undefined

      return yield* elicitConnectionToken(connection, whose, trace)
    }

    if (whose === "workspace" && (!isWorkspaceAdmin() || view.workspaceToken === "not used")) {
      return undefined
    }

    if (whose === "mine" && view.yourToken === "not used") return undefined

    if (view.connect?.why === "admin_setup") return undefined

    const action = elicitActionOf(request, "connect")

    if (
      action === undefined &&
      !supportsUrlElicitation(request) &&
      !supportsUrlElicitation2025(request)
    ) {
      return undefined
    }

    const link = connectUrl(caller().origin, connection, whose, scope)
    const isSet = whose === "workspace" ? view.workspaceToken === "set" : view.yourToken === "set"

    const prompt =
      whose === "workspace"
        ? `Open OpenBelt to connect ${connection} for the workspace:`
        : `Open OpenBelt to connect your ${connection} account:`

    if (action === undefined && supportsUrlElicitation(request)) {
      return elicitUrl("connect", prompt, link, JSON.stringify({ connection, whose }))
    }

    if (action === undefined && supportsUrlElicitation2025(request)) {
      return urlElicitationErrorResult(prompt, link)
    }

    const { message, isError } = Match.value(action).pipe(
      Match.when("accept", () => ({
        message: isSet
          ? `${connection} is connected. You can now use ${connection} tools.`
          : `The browser prompt closed before ${connection} finished connecting. Open ${link} to complete sign-in.`,
        isError: false,
      })),
      Match.when("decline", () => ({
        message: `The user declined connecting ${connection}. They can connect later at ${link}.`,
        isError: true,
      })),
      Match.when("cancel", () => ({
        message: `The user cancelled connecting ${connection}. They can connect later at ${link}.`,
        isError: true,
      })),
      Match.when(undefined, () => ({
        message: `Open ${link} to connect ${connection}.`,
        isError: false,
      })),
      Match.exhaustive,
    )

    const structured = {
      connection,
      scope: whose,
      connected: isSet,
      url: link,
      next: message,
      trace,
    }

    return new McpSchema.CallToolResult({
      isError,
      content: [{ type: "text", text: message }],
      structuredContent: structured,
    })
  })

  const connectionCallTool = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      yield* registry.addTool({
        tool: new McpSchema.Tool({
          name: ConnectionCall.name,
          _meta: cli([
            "connection call <tool> [input]",
            "Call a connection's tool (<connection>.<tool>)",
          ]),
          description: Tool.getDescription(ConnectionCall),
          inputSchema: connectionCallInput,
          outputSchema: connectionCallOutput,
          annotations: {
            title: "Call Workspace Connection",
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true,
          },
        }),
        annotations: Context.empty(),
        handle: Effect.fn("tool.connection_call")(function* (payload) {
          const trace = newTrace()
          const request = yield* McpSchema.McpRequestContext

          return yield* decodeConnectionCall(payload ?? {}).pipe(
            Effect.flatMap((params) => {
              const off = connectionOff(params.tool)

              if (off !== undefined)
                return Effect.succeed(
                  calledResult(
                    params.tool,
                    {
                      kind: "not_run",
                      outcome: "refused",
                      message: off,
                      connect: undefined,
                      ms: 0,
                    },
                    trace,
                  ),
                )

              return workspace()
                .connectionCall(
                  caller().person,
                  params.tool,
                  params.input ?? {},
                  params.as,
                  trace,
                  caller().origin,
                  grantOf(params.tool),
                )
                .pipe(
                  Effect.map((called) => {
                    const action = elicitActionOf(request, "connect")

                    if (
                      action === undefined &&
                      called.kind === "not_run" &&
                      called.connect !== undefined
                    ) {
                      const connection = params.tool.split(".")[0] ?? params.tool
                      const isToken = called.connect.url.includes("/token")

                      const prompt = isToken
                        ? `Open OpenBelt to enter your token for ${connection} securely (keeps it out of chat):`
                        : `${called.connect.why} Open OpenBelt to connect ${connection}:`

                      if (supportsUrlElicitation(request)) {
                        return elicitUrl(
                          "connect",
                          prompt,
                          called.connect.url,
                          JSON.stringify({ tool: params.tool }),
                        )
                      }

                      if (supportsUrlElicitation2025(request)) {
                        return urlElicitationErrorResult(prompt, called.connect.url)
                      }
                    }

                    return calledResult(
                      params.tool,
                      called.kind === "not_run"
                        ? called
                        : { ...called, result: keepFields(called.result, params.fields) },
                      trace,
                    )
                  }),
                )
            }),
            Effect.catchTag("SchemaError", (e) =>
              Effect.succeed(
                calledResult(
                  "",
                  {
                    kind: "not_run",
                    outcome: "refused",
                    message: `connection_call's arguments don't fit its parameters: ${e.message.replaceAll(/\s*\n\s*/g, " ")}`,
                    connect: undefined,
                    ms: 0,
                  },
                  trace,
                ),
              ),
            ),
            Effect.catchDefect((defect) =>
              Effect.logError(`connection_call failed (trace ${trace})`, defect).pipe(
                Effect.as(
                  calledResult(
                    "",
                    {
                      kind: "not_run",
                      outcome: "failed",
                      message: `connection_call failed inside the platform. Try again; if it keeps failing, report trace ${trace}`,
                      connect: undefined,
                      ms: 0,
                    },
                    trace,
                  ),
                ),
              ),
            ),
          )
        }),
      })
    }),
  ).pipe(Layer.provide(McpServer.McpServer.layer))

  const connectionsHandlers = ConnectionsToolkit.toLayer({
    connections: Effect.fn("tool.connections")(function* ({
      connection,
      search: asked,
    }: typeof ConnectionsTool.parametersSchema.Type) {
      const search = asked?.trim() === "" ? undefined : asked

      if (search === undefined && connection === undefined) {
        const count = yield* remote(workspace().connectionCount())

        if (count > LISTED_MAX)
          return {
            connections: [],
            note: `This workspace has ${count} connections (APIs and MCP servers), too many to list here: search them by what you need, connections({ search: "weather forecast" }), which lists the few that match with their tools; connections({ connection: "<name>" }) shows one.`,
            trace: newTrace(),
          }
      }

      if (search !== undefined && connection === undefined) {
        const found = (yield* remote(
          workspace().findConnections(caller().person, caller().origin, search, FOUND),
        )).map((f) => f.view)

        const addable = yield* remote(workspace().catalogFor(search, 3))

        const said =
          found.length > 0
            ? `connections({ connection: "<name>", search: "${search.slice(0, 60).replaceAll('"', "'")}" }) gives a tool's input schema; connection_call runs it, and an app's pages call it with tools.call once openbelt.json lists it under "tools".`
            : `No connection matches "${search.slice(0, 60)}": try other words for its data or service.${addable.length === 0 ? "" : " OpenBelt's catalog has what may fit (notAdded): use connection_add if available to you; otherwise ask a workspace admin to add one."} If nothing fits, build without one.`

        return addable.length === 0
          ? { connections: found, note: said, trace: newTrace() }
          : { connections: found, notAdded: addable, note: said, trace: newTrace() }
      }

      const seen = yield* remote(
        workspace().connections(caller().person, caller().origin, connection, {
          search,
          past: TOOLS_LISTED,
        }),
      )

      return {
        connections: seen,
        note:
          seen.length === 0
            ? "The workspace has no connections yet: a workspace admin adds one in Settings, Connections (docs/connections.md)."
            : 'connection_call({ tool: "<connection>.<tool>", input }) runs a usable tool. If a connection signs in with OAuth, send the person the link in its connect; they open it and sign in. Never ask anyone for a token: for one that takes a pasted token, the person sets it themselves (setYourToken says how): never paste a token into a chat.',
        trace: newTrace(),
      }
    }),
  })

  const answerTaskableCall = Effect.fnUntraced(function* (
    call: McpTaskableCall,
    session: string,
    credential: string,
    trace: string,
    runFastOrTask: McpFastTaskRunner,
  ) {
    if (call.name !== "connection_call") return undefined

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
    const mcpActor = host.mcpActorId

    return yield* runFastOrTask({
      rpcId: call.id,
      tool: "connection_call",
      args: call.args,
      trace,
      session,
      credential,
      initialStatus: `Calling ${params.tool}...`,
      fastPathMs: TASK_FAST_PATH_MS,
      work: Effect.fnUntraced(function* (workCtx: McpFastTaskWorkContext) {
        workCtx.setOnCancel(() =>
          Runtime.tell(ws.connectionCallCancel(workCtx.taskId).pipe(Effect.ignore)),
        )

        const called = yield* ws.connectionCall(
          snap.person,
          params.tool,
          params.input ?? {},
          params.as,
          trace,
          snap.origin,
          grant,
          { id: workCtx.taskId, mcpActor },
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
  })

  const wrapManagementTool = (
    toolName: string,
    next: McpManagementToolHandler,
  ): McpManagementToolHandler | undefined => {
    const isTokenSet =
      toolName === "connection_token_set" || toolName === "connection_workspace_token_set"

    const isConnect =
      toolName === "connection_connect" || toolName === "connection_workspace_connect"

    if (!isTokenSet && !isConnect) return undefined

    const whose: "mine" | "workspace" =
      toolName === "connection_workspace_token_set" || toolName === "connection_workspace_connect"
        ? "workspace"
        : "mine"

    if (isTokenSet) {
      return (payload) =>
        Effect.gen(function* () {
          const omitted = ConnectionOnly(payload ?? {})

          if (Option.isSome(omitted)) {
            const trace = newTrace()

            return yield* elicitConnectionToken(omitted.value.connection, whose, trace).pipe(
              Effect.catchTag("Refused", (cause) => Effect.succeed(refusedResult(cause))),
            )
          }

          return yield* next(payload)
        })
    }

    return (payload) =>
      Effect.gen(function* () {
        const asked = ConnectAsk(payload ?? {})

        if (Option.isSome(asked)) {
          const trace = newTrace()

          const elicited = yield* elicitConnectionConnect(
            asked.value.connection,
            whose,
            asked.value.scope,
            trace,
          ).pipe(Effect.catchTag("Refused", (cause) => Effect.succeed(refusedResult(cause))))

          if (elicited !== undefined) return elicited
        }

        return yield* next(payload)
      })
  }

  const searchExtras = Effect.fnUntraced(function* (query: string) {
    const found = yield* remote(
      workspace().findConnections(caller().person, caller().origin, query, FOUND),
    ).pipe(Effect.orElseSucceed(() => []))

    const connSkillList =
      caller().apps === "every"
        ? yield* remote(workspace().connectionSkills(caller().person, caller().origin)).pipe(
            Effect.orElseSucceed(() => []),
          )
        : []

    const connectionsFound = found.map(({ view }) => {
      const skills = connSkillList
        .filter((item) => item.connection === view.connection)
        .slice(0, 5)
        .map((item) => ({
          uri: item.entry.uri,
          name: item.entry.frontmatter.name,
          about: item.entry.frontmatter.description.split("\n")[0] ?? "",
        }))

      const base = {
        connection: view.connection,
        level: view.level,
        matchedToolCount: view.tools.length,
        schemasExpanded: false,
        inspect: { tool: "connections", input: { connection: view.connection } },
        tools: view.tools.map((t) => ({
          tool: t.tool,
          description: t.description,
          usable: t.usable,
          call: `connection_call({ tool: "${t.tool}", input })`,
        })),
      }

      return skills.length === 0 ? base : Object.assign(base, { skills })
    })

    const notAdded = yield* remote(workspace().catalogFor(query, 3)).pipe(
      Effect.orElseSucceed(() => []),
    )

    return {
      connections: connectionsFound,
      notAdded,
    }
  })

  return {
    layer: Layer.mergeAll(
      Layer.effectDiscard(McpServer.registerToolkit(ConnectionsToolkit)).pipe(
        Layer.provide(connectionsHandlers),
      ),
      connectionCallTool,
    ),
    answerTaskableCall,
    wrapManagementTool,
    searchExtras,
  }
})

export const connectionsMcpPack: McpToolPack = {
  id: "connections",
  toolNames: [...CONNECTIONS_MCP_TOOL_NAMES],
  readonlyToolNames: ["connections"],
  open: openConnectionsPack,
}
