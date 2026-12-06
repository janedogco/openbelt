import { slugOf, workspaceNameProblem } from "../apex/index.ts"
import { freeWorkspaceRefusalMessage } from "../../billing/index.ts"
import { type JsonSchema } from "@openbelt/model/contracts"
import { DOC_PAGES } from "./guide.ts"
import { openManagement } from "./management.ts"
import {
  AgentApps,
  AgentLevel,
  appsMay,
  CONNECTIONS_LIMITED_CANT_MANAGE,
  type ErrorCode,
  HOLDS_ALL,
  levelRefusal,
  ManagementAnswer,
  notInApps,
  Refused,
  WhoAmI,
  WorkspaceName,
} from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { SCHEME, SKILL_FILE } from "../../lib/skills.ts"
import { STARTERS } from "../workspace/starters.ts"
import { CALL_DESCRIPTION, CALL_INPUT, callProblem, operationsFor } from "./two-tools.ts"
import { queryWords, wordsIn } from "../../lib/words.ts"
import { idOfNewWorkspace } from "../apex/workspace-names.ts"
import { type McpContext } from "./context.ts"
import { cli, newTrace, remote, toolError, Traced, WORKSPACES_PER_HOUR } from "./remote.ts"
import {
  calledResult,
  ConnectionCall,
  ConnectionsTool,
  decodeConnectionCall,
  openConnectionToolHandlers,
} from "./tools-connections.ts"
import { openSkillsToolHandlers, SkillsTool } from "./tools-skills.ts"
import { McpSchema, McpServer, Tool } from "effect/ai"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export { calledResult, ConnectionCall, ConnectionsTool, decodeConnectionCall, SkillsTool }

export const WhoAmITool = Tool.make("whoami", {
  description:
    "Who this token is in the workspace: the person (id, email, name, role, status), their groups, the workspace, how people join it (open or invite), its admins, and what this agent may do there (agent: level, apps, and mcp_url, the workspace's own MCP address). What your writes are stamped with.",
  success: Traced({
    ...WhoAmI.fields,
    agent: Schema.Struct({
      level: AgentLevel,
      apps: AgentApps,
      mcp_url: Schema.String.annotate({
        description:
          "This workspace's own MCP address: put it in an agent's config to always land here",
      }),
    }),
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Who Am I")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const FeedbackSubmit = Tool.make("feedback_submit", {
  description:
    "Tell OpenBelt's team about a problem you hit here: a bug, something OpenBelt can't do yet, or docs, a schema or a refusal that misled you. Say what you were trying to do and what happened instead; don't propose a fix. Your recent calls go with it, so don't paste them. Leave out the workspace's data and secrets. One report per problem.",
  parameters: Schema.Struct({
    category: Schema.Literals(["bug", "not_possible", "confusing", "other"]).annotate({
      description:
        "bug: OpenBelt did something wrong; not_possible: it can't do what the task needs; confusing: docs, a schema or a refusal misled you",
    }),
    summary: Schema.String.check(Schema.isMaxLength(200)).annotate({
      description: "One line, no workspace data",
    }),
    goal: Schema.String.check(Schema.isMaxLength(1000)).annotate({
      description: "What the person you're helping wanted",
    }),
    details: Schema.String.check(Schema.isMaxLength(4000)).annotate({
      description: "What you did, what happened, what you expected",
    }),
    tool: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))).annotate({
      description: "The operation involved, e.g. deploy_app",
    }),
  }),
  success: Traced({ id: Schema.String, message: Schema.String }),
  failure: Refused,
})

export const Docs = Tool.make("docs", {
  description:
    "How to build and deploy an app or manage workspace settings, a page at a time. With no arguments, the index: each page with a line on what it covers and its sections. page returns one page; page and section one section of it. Read apps and sdk before your first deploy; functions covers server code, webhooks, long jobs (work that takes minutes at an outside service) and Stripe payments; workspace covers people, groups, connections and personal settings.",
  parameters: Schema.Struct({
    page: Schema.optionalKey(Schema.Literals(DOC_PAGES)).annotate({
      description: "One page of the index, whole (check_app's actions and examples: debugging)",
    }),
    section: Schema.optionalKey(Schema.String).annotate({
      description:
        'One section of page, by its heading as the index lists it (or its start), e.g. "Limits"',
    }),
  }),
  success: Schema.String,
  failure: Refused,
})
  .annotate(Tool.Title, "Read OpenBelt Docs")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const SEARCH_OUTPUT = Schema.decodeUnknownSync(McpSchema.ToolOutputJson)(
  Schema.toJsonSchemaDocument(
    Schema.Struct({
      operations: Schema.Array(Schema.Json),
      apps: Schema.Array(Schema.Json),
      connections: Schema.Array(Schema.Json),
      notAdded: Schema.Array(Schema.Json),
      starters: Schema.Array(Schema.Json),
      note: Schema.String,
    }),
  ).schema,
)

const SEARCH_INPUT = Schema.decodeUnknownSync(McpSchema.ToolJson)({
  type: "object",
  properties: {
    query: {
      type: "string",
      description:
        'A few words for the task ("deploy an app", "set a secret", "expense reports", "pokemon"); "" lists every operation',
    },
  },
  required: ["query"],
})

/** app_picture is registered by hand (appPictureTool): its result carries an image, which toolkits can't. */

const FOUND = 5

const FOUND_FUNCTIONS = 4

const SEARCH_DESCRIPTION =
  'Search first, for anything on OpenBelt. search({ query: "<the task or its data: deploy an app, set a secret, expense reports, pokemon>" }) gives the operations that do it (each with its input schema: run one with call({ tool, args })), the few apps the workspace already has that match (yours and the ones many people use first; each function with its input schema and the exact call_function call; collections; skills, read with call({ tool: "skills", args: { uri } })), and the few connections, and starters (ready apps; starter_add adds one). search({ query: "" }) lists every operation. Before building, use an app that fits instead of making it again; if nothing fits, build without it.'

const refusedResult = (cause: Refused) =>
  new McpSchema.CallToolResult({
    isError: true,
    structuredContent: { error: cause.message, code: "refused" },
    content: [{ type: "text", text: JSON.stringify({ error: cause.message, code: "refused" }) }],
  })

export const openWorkspaceToolHandlers = (ctx: McpContext) => {
  const {
    workspaces,
    apex,
    apps,
    signIn,
    guide,
    caller,
    held,
    workspace,
    isWorkspaceAdmin,
    url,
    foundApps,
  } = ctx

  const { answerSkills, skillTemplate, skills: skillsHandler } = openSkillsToolHandlers(ctx)

  const {
    connectionCallTool,
    connections: connectionsHandler,
    elicitConnectionToken,
    elicitConnectionConnect,
  } = openConnectionToolHandlers(ctx)

  const createWorkspace = Effect.fnUntraced(function* (text: string) {
    const trace = newTrace()
    const me = caller()

    if (me.apps !== "every")
      return {
        status: 403,
        body: {
          error: `${notInApps(me.apps, "a new workspace")}; making workspaces is for an agent with every app`,
          code: "not_allowed" as const,
          trace,
        },
      }

    if (me.level !== "all")
      return {
        status: 403,
        body: {
          error: levelRefusal(me.level, "all", "make a workspace", me.user),
          code: "not_allowed" as const,
          trace,
        },
      }

    if (me.connections !== "level")
      return {
        status: 403,
        body: {
          error: CONNECTIONS_LIMITED_CANT_MANAGE,
          code: "not_allowed" as const,
          trace,
        },
      }

    const fail = (status: number, code: ErrorCode, error: string) => ({
      status,
      body: { error, code, trace },
    })

    if (yield* remote(workspace().trialUnclaimed()))
      return fail(
        403,
        "not_allowed",
        `${me.workspaceName} is a trial nobody has claimed: give the person you're helping its claim_url first; once it's theirs, workspace_create works for them`,
      )

    const asked = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ name: Schema.String })))(
        text,
      ),
    )

    if (asked === undefined) return fail(400, "invalid", 'send {"name": "acme-labs"}')

    const slug = slugOf(asked.name)
    const name = Option.getOrUndefined(Schema.decodeUnknownOption(WorkspaceName)(slug))

    if (name === undefined)
      return fail(
        400,
        "invalid",
        workspaceNameProblem(asked.name, slug) ??
          `"${asked.name}" can't be a workspace name: use lowercase letters, digits and single dashes, like acme-labs`,
      )

    const identity = yield* remote(workspace().whoami(me.workspaceName, me.person)).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(WhoAmI)),
      Effect.orDie,
    )

    const viewer = { email: identity.person.email, name: identity.person.name }

    const lately = yield* apex.madeLately(viewer.email)

    if (lately >= WORKSPACES_PER_HOUR)
      return fail(
        429,
        "rate_limited",
        `${viewer.email} made ${lately} workspaces in the last hour, the most workspace_create allows: try again in an hour, or reuse one you made`,
      )

    const id = idOfNewWorkspace(name)
    const there = workspaces.getByName(id)

    const claimed = yield* apex.claim(name, viewer, me.workspace)

    if (claimed.kind === "limit") {
      const billingOrigin = new URL(me.origin)

      billingOrigin.hostname = [
        claimed.workspace.name,
        ...billingOrigin.hostname.split(".").slice(1),
      ].join(".")

      return fail(
        403,
        "not_allowed",
        freeWorkspaceRefusalMessage(
          claimed.workspace.name,
          `${billingOrigin.origin}/admin/billing`,
        ),
      )
    }

    const made =
      claimed.kind === "claimed" &&
      !(Runtime.hasFile("WorkspaceDO", id) && (yield* there.inUse())) &&
      (yield* there.found(viewer))

    if (!made)
      return fail(
        409,
        "conflict",
        `${name} is another workspace's name, now or before: pick another (like ${name}-2)`,
      )

    const origin = new URL(me.origin)

    origin.hostname = [name, ...origin.hostname.split(".").slice(1)].join(".")

    const admission = yield* there.admit(viewer)

    if (admission?.kind !== "member")
      return yield* Effect.die(`${viewer.email} isn't in ${name}, which they just made`)

    const token = yield* remote(
      there.management(
        name,
        admission.person.id,
        "me/tokens/create",
        "POST",
        JSON.stringify({ label: `workspace_create from ${me.workspaceName}` }),
        trace,
        origin.origin,
        HOLDS_ALL,
      ),
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ManagementAnswer)), Effect.orDie)

    yield* Effect.logInfo(`mcp: ${viewer.email} made the workspace ${name}`).pipe(
      Effect.annotateLogs({ trace, workspace: id }),
    )

    return {
      status: 201,
      body: {
        workspace: name,
        workspace_url: origin.origin,
        mcp_url: `${origin.origin}/mcp`,
        token: token.body["token"] ?? null,
        token_id: token.body["id"] ?? null,
        next: `This connection stays on ${me.workspaceName}. To work in ${name} (as ${viewer.email}), add mcp_url as an MCP server with the header "Authorization: Bearer <token>". Or POST JSON-RPC to it with that header and "Accept: application/json, text/event-stream": first {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"agent","version":"1"}}}, then each {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"people_invite","arguments":{...}}} with the mcp-session-id header the first answer had. The person you're helping opens workspace_url.`,
        trace,
      },
    }
  })

  const management = openManagement((route, method, body) =>
    route === "workspaces/create"
      ? createWorkspace(body)
      : remote(
          workspace().management(
            caller().workspaceName,
            caller().person,
            route,
            method,
            body,
            newTrace(),
            caller().origin,
            held(),
            caller().scopes,
          ),
        ).pipe(
          Effect.flatMap((answer) =>
            Schema.decodeUnknownEffect(ManagementAnswer)(answer).pipe(Effect.orDie),
          ),
        ),
  )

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

  const managementTools = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      for (const entry of management) {
        if (entry.emailSignIn && signIn !== "email") continue

        const isTokenSet =
          entry.tool.name === "connection_token_set" ||
          entry.tool.name === "connection_workspace_token_set"

        const isConnect =
          entry.tool.name === "connection_connect" ||
          entry.tool.name === "connection_workspace_connect"

        const whose: "mine" | "workspace" =
          entry.tool.name === "connection_workspace_token_set" ||
          entry.tool.name === "connection_workspace_connect"
            ? "workspace"
            : "mine"

        yield* registry.addTool({
          tool: entry.tool,
          annotations: entry.admin
            ? Context.make(McpSchema.EnabledWhen, () => isWorkspaceAdmin())
            : Context.empty(),
          handle: isTokenSet
            ? (payload) =>
                Effect.gen(function* () {
                  const omitted = ConnectionOnly(payload ?? {})

                  if (Option.isSome(omitted)) {
                    const trace = newTrace()

                    return yield* elicitConnectionToken(
                      omitted.value.connection,
                      whose,
                      trace,
                    ).pipe(
                      Effect.catchTag("Refused", (cause) => Effect.succeed(refusedResult(cause))),
                    )
                  }

                  return yield* entry.handle(payload)
                })
            : isConnect
              ? (payload) =>
                  Effect.gen(function* () {
                    const asked = ConnectAsk(payload ?? {})

                    if (Option.isSome(asked)) {
                      const trace = newTrace()

                      const elicited = yield* elicitConnectionConnect(
                        asked.value.connection,
                        whose,
                        asked.value.scope,
                        trace,
                      ).pipe(
                        Effect.catchTag("Refused", (cause) => Effect.succeed(refusedResult(cause))),
                      )

                      if (elicited !== undefined) return elicited
                    }

                    return yield* entry.handle(payload)
                  })
              : entry.handle,
        })
      }
    }),
  ).pipe(Layer.provide(McpServer.McpServer.layer))

  const searchTool = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      yield* registry.addTool({
        tool: new McpSchema.Tool({
          name: "search",
          _meta: cli([
            "search <query...>",
            "Find the operations, and the workspace's apps, functions, collections and connections, that match",
          ]),
          description: SEARCH_DESCRIPTION,
          inputSchema: SEARCH_INPUT,
          outputSchema: SEARCH_OUTPUT,
          annotations: {
            title: "Search OpenBelt",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        }),
        annotations: Context.empty(),
        handle: Effect.fn("McpDO.search")(
          function* (payload) {
            const query = Option.getOrElse(
              Option.flatMap(Option.fromNullishOr(payload), (p) =>
                Schema.decodeUnknownOption(Schema.Struct({ query: Schema.String }))(p),
              ).pipe(Option.map((p) => p.query)),
              () => "",
            )

            const words = queryWords(query)

            const matches = (text: string) => words.some((w) => new Set(wordsIn(text)).has(w))

            const request = yield* McpSchema.McpRequestContext

            const operations = operationsFor(
              registry.tools
                .filter((entry) => {
                  const enabled = Context.getOrUndefined(entry.annotations, McpSchema.EnabledWhen)

                  return (
                    enabled === undefined ||
                    enabled({
                      protocolVersion: request.protocolVersion,
                      capabilities: request.clientCapabilities,
                      clientInfo: request.clientInfo,
                    })
                  )
                })
                .map((entry) => entry.tool),
              query,
            )

            const found0 = yield* foundApps(query, FOUND)

            const inputs = new Map(
              yield* Runtime.away(
                Effect.forEach(
                  found0,
                  ({ r }) =>
                    apps
                      .getByName(r.id)
                      .functionsWithInput()
                      .pipe(
                        Effect.map(
                          (fs) => [r.name, new Map(fs.map((f) => [f.name, f.input]))] as const,
                        ),
                        Effect.orElseSucceed(
                          () => [r.name, new Map<string, JsonSchema | null>()] as const,
                        ),
                      ),
                  { concurrency: 8 },
                ),
              ),
            )

            const appsFound = found0.map(({ r, ...a }) => {
              const named = new Set(r.description.split(/[^A-Za-z0-9_]+/))

              const rank = (f: { name: string; about: string }) =>
                2 * Number(matches(`${f.name} ${f.about.split("\n")[0] ?? ""}`)) +
                Number(named.has(f.name))

              const callable = a.functions
                .filter((f) => f.call !== null)
                .toSorted((x, y) => rank(y) - rank(x))

              return {
                app: r.name,
                title: r.title,
                url: url(r.name),
                description: r.description,
                owner: r.owner,
                uses: r.uses,
                functions: callable.slice(0, FOUND_FUNCTIONS).map((f) => ({
                  name: f.name,
                  about: f.about.split("\n")[0] ?? "",
                  kind: f.kind,
                  input: inputs.get(r.name)?.get(f.name) ?? null,
                  call: f.call,
                })),
                functionCount: callable.length,
                ...(callable.length > FOUND_FUNCTIONS && {
                  more: `call({ tool: "app_info", args: { app: "${r.name}" } }) lists all ${callable.length} functions with their input schemas`,
                }),
                collections: a.collections
                  .filter((c) => matches(`${c.name} ${c.about ?? ""}`))
                  .slice(0, 3)
                  .map((c) => ({ name: c.name, about: c.about, docs: c.docs })),
                skills: a.skills
                  .filter((k) => matches(`${k.name} ${k.about}`))
                  .slice(0, 3)
                  .map((k) => ({
                    uri: `${SCHEME}${r.name}/${k.name}/${SKILL_FILE}`,
                    about: k.about.split("\n")[0] ?? "",
                  })),
              }
            })

            const found = yield* remote(
              workspace().findConnections(caller().person, caller().origin, query, 5),
            ).pipe(Effect.orElseSucceed(() => []))

            const connSkillList =
              caller().apps === "every"
                ? yield* remote(
                    workspace().connectionSkills(caller().person, caller().origin),
                  ).pipe(Effect.orElseSucceed(() => []))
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

              return skills.length === 0 ? base : { ...base, skills }
            })

            const notAdded = yield* remote(workspace().catalogFor(query, 3)).pipe(
              Effect.orElseSucceed(() => []),
            )

            const here = yield* remote(workspace().startersAdded(caller().person))

            const starters = STARTERS.filter(
              (st) => here[st.name] === undefined && matches(`${st.name} ${st.description}`),
            ).map((st) => ({
              starter: st.name,
              description: st.description,
              add: { tool: "starter_add", input: { starter: st.name } },
            }))

            const ran =
              "Run an operation with call({ tool, args }), args fitting its input. Run an app's function with its call (call_function); run a connection's tool with its call (connection_call). call({ tool: \"app_info\", args: { app } }) gives an app in full; call({ tool: \"connections\", args: { connection, search } }) a connection's tools' input schemas."

            const limited = caller().apps

            const answer = {
              operations,
              apps: appsFound,
              connections: connectionsFound,
              notAdded,
              starters,
              note:
                appsFound.length + connectionsFound.length === 0
                  ? limited === "every"
                    ? `No app or connection in this workspace matches "${query.slice(0, 60)}": try other words; if nothing fits, build without it. ${ran}`
                    : `Nothing you may use matches "${query.slice(0, 60)}". This agent ${appsMay(limited)}, and other apps are hidden from it: if the task needs one, tell the person you act for to add it to this agent in Settings, Agents. ${ran}`
                  : ran,
            }

            return new McpSchema.CallToolResult({
              content: [{ type: "text", text: JSON.stringify(answer) }],
              structuredContent: answer,
            })
          },
          Effect.catchCause((cause) =>
            Effect.logError("search failed", cause).pipe(
              Effect.as(toolError("search failed inside the platform; try again")),
            ),
          ),
        ),
      })
    }),
  )

  // call({ tool, args }) reaches this only when answer() couldn't turn it into the operation's own tools/call (unwrapCall).
  const callTool = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      yield* registry.addTool({
        tool: new McpSchema.Tool({
          name: "call",
          description: CALL_DESCRIPTION,
          inputSchema: Schema.decodeUnknownSync(McpSchema.ToolJson)(CALL_INPUT),
          annotations: {
            title: "Run OpenBelt Operation",
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true,
          },
        }),
        annotations: Context.empty(),
        handle: (payload) =>
          Effect.succeed(
            toolError(
              callProblem(
                Option.getOrUndefined(Schema.decodeUnknownOption(Schema.Json)(payload)),
              ) ?? "call couldn't run this operation: search for it and call it again",
            ),
          ),
      })
    }),
  )

  const workspaceHandlers = {
    docs: (asked: typeof Docs.parametersSchema.Type) => guide.docsFor(asked),

    skills: skillsHandler,

    feedback_submit: Effect.fn("tool.feedback_submit")(function* (
      report: typeof FeedbackSubmit.parametersSchema.Type,
    ) {
      const me = caller()

      const calls = yield* remote(workspace().recentToolCalls(me.user, 20))

      const stored = yield* apex.feedbackSubmit({
        workspace: me.workspace,
        person: me.user,
        category: report.category,
        summary: report.summary,
        goal: report.goal,
        details: report.details,
        tool: report.tool ?? "",
        calls: JSON.stringify(calls),
      })

      if (stored.kind === "limited")
        return yield* new Refused({
          message: `this workspace sent ${stored.count} reports in the last 24 hours, the most feedback_submit takes: carry on with the task`,
        })

      return {
        id: `FB-${stored.id}`,
        message: "Received. Carry on with the task; don't wait for an answer.",
        trace: newTrace(),
      }
    }),

    whoami: Effect.fn("tool.whoami")(function* () {
      return {
        ...(yield* remote(workspace().whoami(caller().workspaceName, caller().person))),
        agent: {
          level: caller().level,
          apps: caller().apps,
          mcp_url: `${caller().origin}/mcp`,
        },
        trace: newTrace(),
      }
    }),

    connections: connectionsHandler,
  }

  return {
    management,
    managementTools,
    answerSkills,
    skillTemplate,
    searchTool,
    callTool,
    connectionCallTool,
    workspaceHandlers,
  }
}
