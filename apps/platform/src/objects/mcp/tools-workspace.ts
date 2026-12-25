import { slugOf, workspaceNameProblem } from "../apex/index.ts"
import { type JsonSchema } from "@openbelt/model/contracts"
import { DOC_PAGES } from "./guide.ts"
import { disabledManagementOperationReason, openManagement } from "./management.ts"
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
import { startersList } from "../workspace/starters.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import type { McpManagementToolHandler, McpToolPackHandle } from "../../plugins/contracts/index.ts"
import { CALL_DESCRIPTION, CALL_INPUT, callProblem, operationsFor } from "./two-tools.ts"
import { queryWords, wordsIn } from "../../lib/words.ts"
import { idOfNewWorkspace } from "../apex/workspace-names.ts"
import { type McpContext } from "./context.ts"
import { cli, newTrace, remote, toolError, Traced, WORKSPACES_PER_HOUR } from "./remote.ts"
import { McpSchema, McpServer, Tool } from "effect/ai"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const WhoAmITool = Tool.make("whoami", {
  description:
    "Who this token is in the workspace: the person (id, email, name, role, status), their groups, the workspace, how people join it (open or invite), its admins, and what this agent may do there (agent: level, apps, and mcp_url, the workspace's own MCP address). What your writes are stamped with.",
  success: Traced({
    ...WhoAmI.fields,
    workspace_id: Schema.String,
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

export const Docs = Tool.make("docs", {
  description:
    'How to build and deploy an app or manage workspace settings, a page at a time. For an iPhone widget, use page "widgets". With no arguments, the index: each page with a line on what it covers and its sections. page returns one page; page and section one section of it. Read apps and sdk before your first deploy; functions covers server code, webhooks, long jobs (work that takes minutes at an outside service) and Stripe payments; workspace covers people, groups, connections and personal settings.',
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

export const openWorkspaceToolHandlers = (
  ctx: McpContext,
  openedPacks: ReadonlyArray<McpToolPackHandle> = [],
) => {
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

    const beforeCreate = yield* platformPlugins.hooks.triggerAway("workspace.create.before", {
      email: viewer.email,
      name,
    })

    if (beforeCreate.denyReason !== undefined)
      return fail(403, "not_allowed", beforeCreate.denyReason)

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
        platformPlugins
          .apexQuota()
          .freeWorkspaceRefusalMessage(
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

  const managementTools = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      for (const entry of management) {
        if (entry.emailSignIn && signIn !== "email") continue

        let handle: McpManagementToolHandler = entry.handle

        for (const pack of openedPacks) {
          const wrapped = pack.wrapManagementTool?.(entry.tool.name, handle)

          if (wrapped !== undefined) handle = wrapped
        }

        yield* registry.addTool({
          tool: entry.tool,
          annotations: entry.admin
            ? Context.make(McpSchema.EnabledWhen, () => isWorkspaceAdmin())
            : Context.empty(),
          handle,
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

            const reservedToolNames = new Set([
              "search",
              "call",
              ...registry.tools.map((entry) => entry.tool.name),
            ])

            const pluginOps = platformPlugins
              .mcpTools()
              .filter((t) => !reservedToolNames.has(t.name) && (!t.adminOnly || isWorkspaceAdmin()))
              .map(
                (t) =>
                  new McpSchema.Tool({
                    name: t.name,
                    description: t.description,
                    inputSchema: t.inputSchema,
                  }),
              )

            const operations = operationsFor(
              [
                ...registry.tools
                  .filter((entry) => {
                    if (disabledManagementOperationReason(entry.tool.name) !== undefined)
                      return false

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
                ...pluginOps,
              ],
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

            const extraConnections: Array<unknown> = []
            const extraNotAdded: Array<unknown> = []

            for (const pack of openedPacks) {
              if (pack.searchExtras === undefined) continue

              const extras = yield* pack.searchExtras(query)

              if (extras.connections !== undefined) extraConnections.push(...extras.connections)

              if (extras.notAdded !== undefined) extraNotAdded.push(...extras.notAdded)
            }

            const here = yield* remote(workspace().startersAdded(caller().person))

            const starters = startersList()
              .filter(
                (st) => here[st.name] === undefined && matches(`${st.name} ${st.description}`),
              )
              .map((st) => ({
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
              connections: extraConnections,
              notAdded: extraNotAdded,
              starters,
              note:
                appsFound.length + extraConnections.length === 0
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

    whoami: Effect.fn("tool.whoami")(function* () {
      return {
        ...(yield* remote(workspace().whoami(caller().workspaceName, caller().person))),
        workspace_id: caller().workspace,
        agent: {
          level: caller().level,
          apps: caller().apps,
          mcp_url: `${caller().origin}/mcp`,
        },
        trace: newTrace(),
      }
    }),
  }

  return {
    management,
    managementTools,
    searchTool,
    callTool,
    workspaceHandlers,
  }
}
