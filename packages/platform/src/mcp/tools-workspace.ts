import { AGENT_CHARS, Fields, forAgent, keepFields } from "../answers.ts"
import { slugOf, workspaceNameProblem } from "../apex.ts"
import { freeWorkspaceRefusalMessage } from "../billing.ts"
import { type Called } from "../connections.ts"
import { type JsonSchema } from "../contracts.ts"
import { DOC_PAGES } from "../guide.ts"
import { openManagement } from "../management.ts"
import {
  AgentApps,
  AgentLevel,
  appsMay,
  ConnectLink,
  ConnectionView,
  type ErrorCode,
  HOLDS_ALL,
  levelRefusal,
  ManagementAnswer,
  notInApps,
  Refused,
  WhoAmI,
  WorkspaceName,
} from "../model.ts"
import * as Runtime from "../runtime/index.ts"
import {
  CONNECTION_NAMESPACE,
  parseSkillUri,
  SCHEME,
  SKILL_FILE,
  type SkillFile,
} from "../skills.ts"
import { STARTERS } from "../starters.ts"
import { CALL_DESCRIPTION, CALL_INPUT, callProblem, operationsFor } from "../two-tools.ts"
import { textOf } from "../upstream.ts"
import { queryWords, wordsIn } from "../words.ts"
import { idOfNewWorkspace } from "../workspace-names.ts"
import { type McpContext } from "./context.ts"
import {
  cli,
  elicitActionOf,
  elicitUrl,
  LISTED_MAX,
  newTrace,
  remote,
  SKILL_PAGE,
  skillError,
  skillResult,
  type SkillResult,
  type skillRpcOf,
  supportsUrlElicitation,
  toolError,
  TOOLS_LISTED,
  Traced,
  WORKSPACES_PER_HOUR,
} from "./remote.ts"
import { McpSchema, McpServer, Tool } from "effect/ai"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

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
    "How to build and deploy an app or manage workspace settings, a page at a time. With no arguments, the index: each page with a line on what it covers and its sections. page returns one page; page and section one section of it. Read apps and sdk before your first deploy; workspace covers people, groups, connections and personal settings.",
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

export const SkillsTool = Tool.make("skills", {
  description:
    "The workspace's skills (Agent Skills: a SKILL.md of instructions and the files it refers to). Every app has one OpenBelt writes, skill://<app>/SKILL.md, on how to use its data and functions; an app can ship more in skills/<name>/ (docs page apps, Skills). With no uri, lists them; with uri, reads that SKILL.md or one of its files. MCP clients that support skills load the same ones themselves.",
  parameters: Schema.Struct({
    uri: Schema.optionalKey(Schema.String).annotate({
      description:
        'A skill\'s SKILL.md or one of its files, e.g. "skill://expenses/SKILL.md" or "skill://expenses/file-expense/references/policy.md"',
    }),
    cursor: Schema.optionalKey(Schema.String).annotate({
      description: "The next page of the list, from the last one's end",
    }),
  }),
  success: Traced({
    skills: Schema.Array(
      Schema.Struct({
        uri: Schema.String,
        name: Schema.String,
        description: Schema.String,
        files: Schema.Number,
      }),
    ).annotate({ description: "The listed skills (empty when you read one)" }),
    next: Schema.NullOr(Schema.String).annotate({
      description: "The cursor for the next page of the list, or null",
    }),
    file: Schema.NullOr(
      Schema.Struct({
        uri: Schema.String,
        mimeType: Schema.String,
        text: Schema.NullOr(Schema.String).annotate({ description: "The file, when it's text" }),
        base64: Schema.NullOr(Schema.String).annotate({
          description: "The file's bytes, when it isn't text",
        }),
        files: Schema.Array(Schema.String).annotate({
          description: "For a SKILL.md, its skill's other files: read each by its uri",
        }),
      }),
    ).annotate({ description: "The file read (null when listing)" }),
    note: Schema.String,
  }),
  failure: Refused,
}).annotate(Tool.Readonly, true)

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

const OWN_SKILL_APPS = 20

const FOUND = 5

const FOUND_FUNCTIONS = 4

export const ConnectionsTool = Tool.make("connections", {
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

export const ConnectionCall = Tool.make("connection_call", {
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

export const decodeConnectionCall = Schema.decodeUnknownEffect(ConnectionCall.parametersSchema)

const encodeConnectionCall = Schema.encodeSync(ConnectionCall.successSchema)

const decodeBlock = Schema.decodeUnknownOption(McpSchema.ContentBlock)

export const calledResult = (tool: string, called: Called, trace: string) => {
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

const SEARCH_DESCRIPTION =
  'Search first, for anything on OpenBelt. search({ query: "<the task or its data: deploy an app, set a secret, expense reports, pokemon>" }) gives the operations that do it (each with its input schema: run one with call({ tool, args })), the few apps the workspace already has that match (yours and the ones many people use first; each function with its input schema and the exact call_function call; collections; skills, read with call({ tool: "skills", args: { uri } })), and the few connections, and starters (ready apps; starter_add adds one). search({ query: "" }) lists every operation. Before building, use an app that fits instead of making it again; if nothing fits, build without it.'

export const openWorkspaceToolHandlers = (ctx: McpContext) => {
  const {
    workspaces,
    apex,
    apps,
    skillsOf,
    signIn,
    guide,
    caller,
    held,
    grantOf,
    connectionOff,
    workspace,
    outsideApps,
    unlisted,
    isWorkspaceAdmin,
    url,
    through,
    foundApps,
  } = ctx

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
          ),
        ).pipe(
          Effect.flatMap((answer) =>
            Schema.decodeUnknownEffect(ManagementAnswer)(answer).pipe(Effect.orDie),
          ),
        ),
  )

  const managementTools = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      for (const entry of management) {
        if (entry.emailSignIn && signIn !== "email") continue

        yield* registry.addTool({
          tool: entry.tool,
          annotations: entry.admin
            ? Context.make(McpSchema.EnabledWhen, () => isWorkspaceAdmin())
            : Context.empty(),
          handle: entry.handle,
        })
      }
    }),
  ).pipe(Layer.provide(McpServer.McpServer.layer))

  /** Where people open an app (the workspace's frame); hostOf is where its page, data and webhooks are served. */

  const listSkills = Effect.fnUntraced(function* (cursor: string | undefined) {
    const offset = cursor === undefined ? 0 : Number(cursor)

    if (!Number.isSafeInteger(offset) || offset < 0)
      return yield* new Refused({
        message: `"${cursor}" isn't a cursor this server gave: list again without one`,
      })

    const own =
      offset === 0
        ? (yield* workspace().ownApps(caller().user, OWN_SKILL_APPS)).filter(
            (r) => !unlisted(r.name),
          )
        : []

    const skilled = yield* workspace().skilledApps(
      caller().person,
      offset,
      SKILL_PAGE + 1,
      caller().apps,
    )

    const [owned, shipped] = yield* Runtime.away(
      Effect.all([
        Effect.forEach(
          own,
          (r) => Effect.map(skillsOf(r.id, r.name), (entries) => entries.slice(0, 1)),
          { concurrency: 8 },
        ),
        Effect.forEach(
          skilled.slice(0, SKILL_PAGE),
          (r) => Effect.map(skillsOf(r.id, r.name), (entries) => entries.slice(1)),
          { concurrency: 8 },
        ),
      ]),
    )

    const connSkills =
      offset === 0 && caller().apps === "every"
        ? (yield* remote(workspace().connectionSkills(caller().person, caller().origin)).pipe(
            Effect.orElseSucceed(() => []),
          )).map((item) => item.entry)
        : []

    const seen = new Set<string>()

    const skills = [...connSkills, ...owned.flat(), ...shipped.flat()].filter((e) =>
      seen.has(e.uri) ? false : (seen.add(e.uri), true),
    )

    return {
      skills,
      next: skilled.length > SKILL_PAGE ? String(offset + SKILL_PAGE) : undefined,
    }
  })

  const skillAt = Effect.fnUntraced(function* (uri: string) {
    const at = parseSkillUri(uri)

    if (at === undefined)
      return yield* new Refused({
        message: `"${uri}" isn't a skill's URI: they look like skill://<app>/SKILL.md or skill://<app>/<skill>/SKILL.md`,
      })

    if (unlisted(at.app)) return yield* outsideApps(at.app)

    const found = yield* workspace().appStanding(at.app, caller().person, caller().apps)

    if (found === null)
      return yield* new Refused({
        message: `there's no app "${at.app}" in ${caller().workspaceName}, so no skill at ${uri}; skills lists those there are`,
      })

    if (!found.reached) return yield* outsideApps(at.app)

    yield* through(
      at.app,
      { user: caller().user, standing: found.standing, level: caller().level },
      "open",
      undefined,
      "read its skills",
    )

    return { ...at, record: found.record }
  })

  /** One skill's entry by its SKILL.md's URI (listed or not). */
  const getSkill = Effect.fnUntraced(function* (uri: string) {
    const parsed = parseSkillUri(uri)

    if (parsed?.app === CONNECTION_NAMESPACE) {
      if (caller().apps !== "every")
        return yield* new Refused({
          message: `this agent is limited to specific apps and can't read connection skill ${uri}`,
        })

      const list = yield* remote(workspace().connectionSkills(caller().person, caller().origin))
      const found = list.find((item) => item.entry.uri === uri)

      if (found === undefined)
        return yield* new Refused({
          message: `no accessible connection skill at ${uri}: skills lists the ones you may read`,
        })

      return found.entry
    }

    const { record } = yield* skillAt(uri)
    const found = (yield* apps.getByName(record.id).skills()).find((e) => e.uri === uri)

    if (found === undefined)
      return yield* new Refused({
        message: `${record.name} has no skill at ${uri}: app_info({ app: "${record.name}" }) lists its skills`,
      })

    return found
  })

  /** One file of a skill, by its URI. */
  const readSkill = Effect.fnUntraced(function* (uri: string) {
    const parsed = parseSkillUri(uri)

    if (parsed?.app === CONNECTION_NAMESPACE) {
      if (caller().apps !== "every")
        return yield* new Refused({
          message: `this agent is limited to specific apps and can't read connection skill ${uri}`,
        })

      return yield* remote(workspace().connectionSkillRead(caller().person, caller().origin, uri))
    }

    const { record, path } = yield* skillAt(uri)
    const file: SkillFile | null = yield* apps.getByName(record.id).skillFile(path)

    if (file === null)
      return yield* new Refused({
        message: `${record.name} has no skill file at ${uri}: a skill's files are listed in its entry (skills/get, or the skills tool with its SKILL.md's uri)`,
      })

    return file
  })

  /** The extension's three methods, answered here: Effect's MCP server only routes the methods its protocol versions know. */
  const answerSkills = Effect.fnUntraced(function* (
    rpc: NonNullable<ReturnType<typeof skillRpcOf>>,
  ) {
    const uri = rpc.params?.uri ?? ""

    const done = yield* Match.value(rpc.method).pipe(
      Match.when("skills/list", () =>
        Effect.map(listSkills(rpc.params?.cursor), ({ skills, next }): SkillResult =>
          next === undefined ? { skills } : { skills, nextCursor: next },
        ),
      ),
      Match.when("skills/get", () =>
        Effect.map(getSkill(uri), (skill): SkillResult => ({ skill })),
      ),
      Match.when("resources/read", () =>
        Effect.map(readSkill(uri), (file): SkillResult => ({ contents: [file] })),
      ),
      Match.exhaustive,
      Effect.result,
    )

    return Result.match(done, {
      onSuccess: (result) => skillResult(rpc.id, result),
      onFailure: (e) => skillError(rpc.id, -32602, e.message),
    })
  })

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
                      called.connect !== undefined &&
                      supportsUrlElicitation(request)
                    ) {
                      const connection = params.tool.split(".")[0] ?? params.tool

                      return elicitUrl(
                        "connect",
                        `${called.connect.why} Open OpenBelt to connect ${connection}:`,
                        called.connect.url,
                        JSON.stringify({ tool: params.tool }),
                      )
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

  // resources/read of a skill:// URI is answered before the server sees it (answerSkills); the template is here so the
  // server says it has resources, as the Skills extension asks, and lists where each app's own skill is.
  const skillTemplate =
    McpServer.resource`skill://${McpSchema.param("app", Schema.String)}/SKILL.md`({
      name: "app skill",
      description:
        "How to use an app: its data, its functions and its own skills (OpenBelt writes it for every app)",
      mimeType: "text/markdown",
      content: (uri) =>
        readSkill(uri).pipe(Effect.map((file) => ("text" in file ? file.text : ""))),
    })

  const workspaceHandlers = {
    docs: (asked: typeof Docs.parametersSchema.Type) => guide.docsFor(asked),

    skills: Effect.fn("tool.skills")(function* ({
      uri,
      cursor,
    }: typeof SkillsTool.parametersSchema.Type) {
      if (uri === undefined) {
        const { skills, next } = yield* listSkills(cursor)

        return {
          skills: skills.map((k) => ({
            uri: k.uri,
            name: k.frontmatter.name,
            description: k.frontmatter.description,
            files: k.resources.length,
          })),
          next: next ?? null,
          file: null,
          note: `${skills.length === 0 ? "None listed: no app ships a skill in skills/, and you have no apps of your own. " : "skills({ uri }) reads one. "}Every app has its own skill on how to use it, listed or not: skills({ uri: "skill://<app>/SKILL.md" }).`,
          trace: newTrace(),
        }
      }

      const read = yield* readSkill(uri)

      const entry = uri.endsWith(`/${SKILL_FILE}`)
        ? yield* getSkill(uri).pipe(Effect.option)
        : Option.none()

      const files = Option.match(entry, {
        onNone: () => [],
        onSome: (e) => e.resources.filter((r) => r.uri !== uri).map((r) => r.uri),
      })

      return {
        skills: [],
        next: null,
        file: {
          uri,
          mimeType: read.mimeType,
          text: "text" in read ? read.text : null,
          base64: "blob" in read ? read.blob : null,
          files,
        },
        note:
          files.length === 0
            ? "Follow it as written; a relative link in it is a file of the same skill (skills({ uri }) with its skill:// URI)."
            : "Follow it as written; read one of its files with skills({ uri }) when it says to.",
        trace: newTrace(),
      }
    }),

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
