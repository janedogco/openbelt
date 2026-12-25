import SERVER_ICON from "../../../../../brand/logo/tile-ink.svg" with { type: "text" }
import { OPERATION_NAMES, type OperationName, type ParityMcpToolName } from "@openbelt/model"
import {
  Checker,
  type ConnectionsMcpToolName,
  type McpPackHost,
  type McpToolPackHandle,
  type RemixMcpToolName,
  type StudioMcpToolName,
} from "../../plugins/contracts/index.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { readonlyManagementTools } from "./management.ts"
import { EVENTS_EXTENSION, isEventWriteRpc } from "../../lib/mcp-events.ts"
import * as Runtime from "@openbelt/runtime"
import { TASKS_EXTENSION } from "./tasks-core.ts"
import { callsIn } from "../../activity/tool-calls.ts"
import { unwrapCall } from "./two-tools.ts"
import { openMcpContext, openMcpOuter } from "./context.ts"
import { cli, remote, type SavedSession, UNKNOWN_SESSION } from "./remote.ts"
import { openMcpSession } from "./session.ts"
import {
  AppDelete,
  AppDiff,
  AppFiles,
  AppInfoTool,
  AppListTool,
  DeployApp,
  openAppToolHandlers,
  PreviewReset,
  PromoteApp,
  StarterAdd,
  StarterList,
} from "./tools-apps.ts"
import {
  CollectionAdd,
  CollectionChanges,
  CollectionDelete,
  CollectionList,
  CollectionUpdate,
  openDataToolHandlers,
  UploadTools,
} from "./tools-data.ts"
import {
  AppLogs,
  CallFunction,
  Execute,
  FunctionRuns,
  openRuntimeToolHandlers,
  PreviewSideEffects,
  WebhookSecret,
  WebhookTest,
} from "./tools-runtime.ts"
import { openSecretToolHandlers, SetSecret } from "./tools-secrets.ts"
import { Docs, openWorkspaceToolHandlers, WhoAmITool } from "./tools-workspace.ts"
import { McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as HttpRouter from "effect/http/HttpRouter"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as Layer from "effect/Layer"

export { UNKNOWN_SESSION }

const Tools = Toolkit.make(
  Docs.annotate(Tool.Meta, cli(["docs [page] [section]", "How OpenBelt works, a page at a time"])),
  WhoAmITool.annotate(
    Tool.Meta,
    cli(["whoami", "Who you are in the workspace: role, groups, how people join"]),
  ),
  DeployApp.annotate(
    Tool.Meta,
    cli([
      "app deploy [dir]",
      "Deploy a folder as an app (its name: the folder's, or --app); prints its URL",
    ]),
  ),
  PromoteApp.annotate(
    Tool.Meta,
    cli(["app promote <apps> <env>", "Make a preview environment's versions live"]),
  ),
  AppDelete.annotate(
    Tool.Meta,
    cli([
      "app delete <app>",
      "Move an app to Trash for 30 days (--confirm takes its name; --permanent destroys now)",
    ]),
  ),
  PreviewReset.annotate(
    Tool.Meta,
    cli(["app reset <env>", "Delete a preview environment's data, to start a test over"]),
  ),
  StarterList.annotate(
    Tool.Meta,
    cli(["starter list", "The starter apps you can add, and which are already here"]),
  ),
  StarterAdd.annotate(
    Tool.Meta,
    cli(["starter add <starter>", "Add a starter app to the workspace, as yours (--app names it)"]),
  ),
  AppListTool.annotate(
    Tool.Meta,
    cli(["app list", "Every app in the workspace, newest first, a page at a time"]),
  ),
  AppInfoTool.annotate(
    Tool.Meta,
    cli(["app info <app>", "One app in full: URL, versions, collections, functions, schedules"]),
  ),
  AppFiles.annotate(
    Tool.Meta,
    cli(["app pull <app> [dir]", "An app's files into a folder (default: the live version)"]),
  ),
  AppDiff.annotate(
    Tool.Meta,
    cli(["app diff <app> <from> [to]", "What changed between two of an app's versions"]),
  ),
  CollectionList.annotate(
    Tool.Meta,
    cli([
      "data list <app>/<collection>",
      "An app's documents in one collection, newest first (--all: every page)",
    ]),
  ),
  CollectionChanges.annotate(
    Tool.Meta,
    cli([
      "data changes <app>/<collection>",
      "What changed in a collection since a cursor (--wait holds until something does; --follow streams every change as a JSON line)",
    ]),
  ),
  CollectionAdd.annotate(
    Tool.Meta,
    cli(["data add <app>/<collection> [data]", "Add a document (a JSON array adds several)"]),
  ),
  CollectionUpdate.annotate(
    Tool.Meta,
    cli([
      "data update <app>/<collection> [id] [data]",
      "Change a document, or many: a JSON array of { id, data } (or on stdin)",
    ]),
  ),
  CollectionDelete.annotate(
    Tool.Meta,
    cli(["data delete <app>/<collection> [id]", "Delete a document (or every one, with --all)"]),
  ),
  CallFunction.annotate(
    Tool.Meta,
    cli(["fn run <app>.<function> [input]", "Run an app's function as you"]),
  ),
  FunctionRuns.annotate(
    Tool.Meta,
    cli(["fn runs <app> [function]", "An app's function runs and their results, newest first"]),
  ),
  WebhookSecret.annotate(
    Tool.Meta,
    cli(["fn webhook-secret <app>.<function>", "A webhook's URL and secret, for the sender"]),
  ),
  WebhookTest.annotate(
    Tool.Meta,
    cli(["fn webhook-test <app>.<function> <body>", "Send a webhook a test delivery"]),
  ),
  PreviewSideEffects.annotate(
    Tool.Meta,
    cli([
      "app side-effects <env> <send>",
      "Let a preview environment's functions send for real, or not",
    ]),
  ),
  // A shell already chains commands (data list --all | jq | data update), so execute has no
  // command of its own: openbelt call execute reaches it.
  Execute.annotate(Tool.Meta, cli()),
  AppLogs.annotate(Tool.Meta, cli(["app logs <app>", "An app's log, newest first"])),
)

type RegisteredMcpToolName =
  | keyof typeof Tools.tools
  | keyof typeof UploadTools.tools
  | ConnectionsMcpToolName
  | RemixMcpToolName
  | typeof SetSecret.name
  | StudioMcpToolName
  | OperationName
  | "search"
  | "call"

const verifiedToolNames = (
  _parityOk: Exclude<ParityMcpToolName, RegisteredMcpToolName> extends never
    ? true
    : [
        "Unregistered MCP tool in packages/model/src/operations/parity.ts:",
        Exclude<ParityMcpToolName, RegisteredMcpToolName>,
      ],
  names: ReadonlyArray<string>,
): ReadonlySet<string> => new Set(names)

let cachedToolNames: ReadonlySet<string> | undefined

/** OpenBelt's own tools, each its own label on openbelt_mcp_tool_calls_total (any other name a client sends counts as "unknown"). */
const toolNames = (): ReadonlySet<string> => {
  cachedToolNames ??= verifiedToolNames(true, [
    ...Object.keys(Tools.tools),
    ...Object.keys(UploadTools.tools),
    SetSecret.name,
    ...OPERATION_NAMES,
    ...platformPlugins.operations().map((spec) => spec.name),
    ...platformPlugins.mcpToolPacks().flatMap((pack) => pack.toolNames),
    "search",
    "call",
  ])

  return cachedToolNames
}

let cachedReadonlyMcpTools: ReadonlySet<string> | undefined

/** MCP tools whose calls only read (never change data, deploy, or launch a check_app browser). */
const readonlyMcpTools = (): ReadonlySet<string> => {
  if (cachedReadonlyMcpTools === undefined) {
    const names = new Set<string>([
      "search",
      ...readonlyManagementTools(),
      ...platformPlugins.mcpToolPacks().flatMap((pack) => pack.readonlyToolNames ?? []),
    ])

    for (const tool of Object.values(Tools.tools)) {
      if (Context.get(tool.annotations, Tool.Readonly)) names.add(tool.name)
    }

    cachedReadonlyMcpTools = names
  }

  return cachedReadonlyMcpTools
}

/**
 * Whether an MCP HTTP request counts against OPENBELT_RATE_WRITES_PER_MINUTE: DELETE always does;
 * POST does only when its body carries a mutating tools/call (not initialize, notifications,
 * tools/list, skills, task reads, or read-only tools). Every request still counts against
 * OPENBELT_RATE_PER_MINUTE.
 */
export const mcpRequestIsWrite = (method: string, body: string): boolean => {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false

  if (method !== "POST") return true

  if (isEventWriteRpc(body)) return true

  return callsIn(unwrapCall(body)).some(
    (call) =>
      !readonlyMcpTools().has(call.tool) &&
      platformPlugins.getMcpTool(call.tool)?.readonly !== true,
  )
}

export default class McpDO extends Runtime.DurableObject(
  "McpDO",
  Effect.gen(function* () {
    const outer = yield* openMcpOuter()
    const checker = yield* Checker
    const { uploads, guide } = outer

    return Effect.gen(function* () {
      const ctx = yield* openMcpContext(outer)
      const { tasks } = ctx

      const appHandlers = openAppToolHandlers(ctx)
      const { uploadHandlers, dataHandlers } = openDataToolHandlers(ctx)
      const { callConcurrently, workspaceAnswer, runtimeHandlers } = openRuntimeToolHandlers(ctx)
      const { setSecretTool } = openSecretToolHandlers(ctx)

      const packHost: McpPackHost = {
        caller: ctx.caller,
        atLevel: ctx.atLevel,
        outsideApps: ctx.outsideApps,
        unlisted: ctx.unlisted,
        checkAppAccess: (app, standing, groups, action, env, doing) => {
          const me = ctx.caller()

          return Effect.asVoid(
            ctx.through(
              app,
              {
                user: me.user,
                standing,
                level: me.level,
                groups,
              },
              action,
              env,
              doing,
            ),
          )
        },
        appOf: (app) =>
          Effect.map(ctx.appOf(app), ({ record }) => ({
            id: record.id,
            name: record.name,
            owner: record.owner,
          })),
        inEnv: ctx.inEnv,
        previewUrl: ctx.previewUrl,
        publicHost: ctx.publicHost,
        recentToolCalls: (user, limit) => remote(ctx.workspace().recentToolCalls(user, limit)),
        isWorkspaceAdmin: ctx.isWorkspaceAdmin,
        mcpActorId: ctx.state.id.toString(),
        deployAllowed: ctx.deployAllowed,
        workspaceNamed: ctx.workspaceNames.named,
      }

      const packs = platformPlugins.mcpToolPacks()
      const openedPacks: Array<McpToolPackHandle> = []

      for (const pack of packs) {
        openedPacks.push(yield* pack.open(packHost).pipe(Effect.provideService(Checker, checker)))
      }

      const { management, managementTools, searchTool, callTool, workspaceHandlers } =
        openWorkspaceToolHandlers(ctx, openedPacks)

      const answerSkills = openedPacks.find((p) => p.answerSkills !== undefined)?.answerSkills

      const packTaskHandlers = openedPacks.flatMap((p) =>
        p.answerTaskableCall === undefined ? [] : [p.answerTaskableCall],
      )

      const hasSkillsExtension = packs.some((p) => p.skillsExtension === true)

      const extensions = hasSkillsExtension
        ? {
            "io.modelcontextprotocol/skills": {},
            [TASKS_EXTENSION]: {},
            [EVENTS_EXTENSION]: { delivery: ["webhook", "push"] },
          }
        : {
            [TASKS_EXTENSION]: {},
            [EVENTS_EXTENSION]: { delivery: ["webhook", "push"] },
          }

      const handlers = Tools.toLayer({
        ...workspaceHandlers,
        ...appHandlers,
        ...dataHandlers,
        ...runtimeHandlers,
      })

      const packLayer = openedPacks.reduce<Layer.Layer<never, never, McpServer.McpServer>>(
        (acc, pack) => Layer.merge(acc, pack.layer),
        Layer.empty,
      )

      const server = Layer.mergeAll(
        McpServer.toolkit(Tools),
        uploads ? McpServer.toolkit(UploadTools).pipe(Layer.provide(uploadHandlers)) : Layer.empty,
        packLayer,
        managementTools,
        setSecretTool,
        searchTool,
        callTool,
      ).pipe(
        Layer.provide(handlers),
        Layer.provideMerge(
          McpServer.layerHttp({
            name: "openbelt",
            version: "0.2.0",
            icons: [
              new McpSchema.Icon({
                src: `data:image/svg+xml;base64,${btoa(SERVER_ICON.trim())}`,
                mimeType: "image/svg+xml",
                sizes: ["any"],
              }),
            ],
            instructions: guide.instructions,
            extensions,
            path: "/mcp",
            allowSubscriptions: false,
            protocols: [
              McpProtocol.v2026_07_28,
              McpProtocol.v2025_11_25,
              McpProtocol.v2025_06_18,
              McpProtocol.v2025_03_26,
            ],
          }),
        ),
        Layer.provideMerge(HttpRouter.layer),
      )

      const serve = yield* HttpRouter.toHttpEffect(server).pipe(Effect.orDie)

      const { saved, adopt, answer } = openMcpSession({
        ctx,
        toolNames: toolNames(),
        serve,
        management,
        answerSkills,
        packTaskHandlers,
        callConcurrently,
        workspaceAnswer,
      })

      return {
        savedSession: (id: string) => Effect.sync(() => saved().find((s) => s.id === id)),
        adopt: (session: SavedSession) => Effect.sync(() => adopt(session)),
        taskProgress: Effect.fnUntraced(function* (
          taskId: string,
          status: string,
          promote = false,
        ) {
          const live = tasks.getActive(taskId)

          if (live !== undefined) {
            live.statusMessage = status

            if (promote) Deferred.doneUnsafe(live.promote, Exit.void)
          }

          yield* tasks.updateStatus(taskId, status)
        }),

        fetch: Effect.gen(function* () {
          const request = yield* HttpServerRequest
          const trace = request.headers["x-openbelt-trace"] ?? ""

          return yield* answer(request, trace).pipe(Effect.annotateLogs({ trace }))
        }),
      }
    })
  }).pipe(Effect.provide(Layer.suspend(() => platformPlugins.checker().layer))),
) {}
