import SERVER_ICON from "../../../../../brand/logo/tile-ink.svg" with { type: "text" }
import { OPERATION_NAMES, type OperationName, type ParityMcpToolName } from "@openbelt/model"
import { Checker } from "../../check/index.ts"
import { READONLY_MANAGEMENT_TOOLS } from "./management.ts"
import { EVENTS_EXTENSION, isEventWriteRpc } from "../../connections/mcp-events.ts"
import * as Runtime from "@openbelt/runtime"
import { TASKS_EXTENSION } from "./tasks-core.ts"
import { callsIn } from "../../activity/tool-calls.ts"
import { unwrapCall } from "./two-tools.ts"
import { openMcpContext, openMcpOuter } from "./context.ts"
import { cli, type SavedSession, UNKNOWN_SESSION } from "./remote.ts"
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
  RemixApp,
  StarterAdd,
  StarterList,
} from "./tools-apps.ts"
import { CheckApp, openCheckToolHandlers, SetSecret } from "./tools-check.ts"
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
import {
  openStudioToolHandlers,
  StudioArchive,
  StudioBuild,
  StudioDelete,
  StudioDiscard,
  StudioRestore,
  StudioSave,
  StudioSay,
  StudioSessions,
  StudioStatus,
  StudioStop,
} from "./tools-studio.ts"
import {
  ConnectionCall,
  ConnectionsTool,
  Docs,
  FeedbackSubmit,
  openWorkspaceToolHandlers,
  SkillsTool,
  WhoAmITool,
} from "./tools-workspace.ts"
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
  SkillsTool.annotate(
    Tool.Meta,
    cli(["skills [uri]", "The workspace's skills, or one skill's text"]),
  ),
  WhoAmITool.annotate(
    Tool.Meta,
    cli(["whoami", "Who you are in the workspace: role, groups, how people join"]),
  ),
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
    cli(["app delete <app>", "Delete an app for good (--confirm takes its name again)"]),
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
  RemixApp.annotate(
    Tool.Meta,
    cli([
      "app remix <app>",
      "Remix an app you can open, as your own (--as names it; a public app elsewhere, by its workspace)",
    ]),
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
  FeedbackSubmit.annotate(
    Tool.Meta,
    cli([
      "feedback <category> <summary...>",
      "Tell OpenBelt's team about a problem: bug, not_possible, confusing or other (--goal, --details)",
    ]),
  ),
  StudioSessions.annotate(
    Tool.Meta,
    cli([
      "studio list",
      "Active or archived Studio drafts for your account (--archived for archived drafts)",
    ]),
  ),
  StudioStatus.annotate(
    Tool.Meta,
    cli([
      "studio info <app>",
      "Inspect a Studio draft: agent state, draft and live versions, URLs, and AI status",
    ]),
  ),
  StudioBuild.annotate(
    Tool.Meta,
    cli([
      "studio build <prompt...>",
      "Start building a new app in Studio, or continue an app draft (--app names it)",
    ]),
  ),
  StudioSay.annotate(
    Tool.Meta,
    cli([
      "studio say <app> <text...>",
      "Send a follow-up prompt to a Studio draft agent (--busy steer|queue)",
    ]),
  ),
  StudioStop.annotate(
    Tool.Meta,
    cli(["studio stop <app>", "Stop a running Studio agent turn on an app draft"]),
  ),
  StudioSave.annotate(
    Tool.Meta,
    cli(["studio save <app>", "Promote a Studio draft preview to the app's live version"]),
  ),
  StudioDiscard.annotate(
    Tool.Meta,
    cli([
      "studio discard <app>",
      "Discard an unsaved Studio draft on an app that already has a live version",
    ]),
  ),
  StudioArchive.annotate(
    Tool.Meta,
    cli(["studio archive <app>", "Archive an unsaved Studio draft out of your active drafts"]),
  ),
  StudioRestore.annotate(
    Tool.Meta,
    cli(["studio restore <app>", "Restore an archived Studio draft back to your active drafts"]),
  ),
  StudioDelete.annotate(
    Tool.Meta,
    cli(["studio delete <app>", "Permanently delete an unsaved Studio draft"]),
  ),
)

type RegisteredMcpToolName =
  | keyof typeof Tools.tools
  | keyof typeof UploadTools.tools
  | typeof CheckApp.name
  | typeof ConnectionCall.name
  | typeof SetSecret.name
  | OperationName
  | "app_picture"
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

/** OpenBelt's own tools, each its own label on openbelt_mcp_tool_calls_total (any other name a client sends counts as "unknown"). */
const TOOL_NAMES: ReadonlySet<string> = verifiedToolNames(true, [
  ...Object.keys(Tools.tools),
  ...Object.keys(UploadTools.tools),
  CheckApp.name,
  ConnectionCall.name,
  SetSecret.name,
  ...OPERATION_NAMES,
  "search",
  "call",
])

/** MCP tools whose calls only read (never change data, deploy, or launch a check_app browser). */
const READONLY_MCP_TOOLS: ReadonlySet<string> = new Set([
  ...Object.values(Tools.tools)
    .filter((tool) => Context.get(tool.annotations, Tool.Readonly))
    .map((tool) => tool.name),
  ...READONLY_MANAGEMENT_TOOLS,
  "search",
  "app_picture",
])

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

  return callsIn(unwrapCall(body)).some((call) => !READONLY_MCP_TOOLS.has(call.tool))
}

export default class McpDO extends Runtime.DurableObject(
  "McpDO",
  Effect.gen(function* () {
    const outer = yield* openMcpOuter()
    const { uploads, guide } = outer

    return Effect.gen(function* () {
      const ctx = yield* openMcpContext(outer)
      const { tasks } = ctx

      const appHandlers = openAppToolHandlers(ctx)
      const studioHandlers = openStudioToolHandlers(ctx)
      const { uploadHandlers, dataHandlers } = openDataToolHandlers(ctx)
      const { callConcurrently, workspaceAnswer, runtimeHandlers } = openRuntimeToolHandlers(ctx)

      const { prepareCheckApp, checkAppTool, appPictureTool, setSecretTool } =
        openCheckToolHandlers(ctx)

      const {
        management,
        managementTools,
        answerSkills,
        skillTemplate,
        searchTool,
        callTool,
        connectionCallTool,
        workspaceHandlers,
      } = openWorkspaceToolHandlers(ctx)

      const handlers = Tools.toLayer({
        ...workspaceHandlers,
        ...appHandlers,
        ...studioHandlers,
        ...dataHandlers,
        ...runtimeHandlers,
      })

      const server = Layer.mergeAll(
        McpServer.toolkit(Tools),
        uploads ? McpServer.toolkit(UploadTools).pipe(Layer.provide(uploadHandlers)) : Layer.empty,
        managementTools,
        skillTemplate,
        checkAppTool,
        appPictureTool,
        setSecretTool,
        connectionCallTool,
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
            extensions: {
              "io.modelcontextprotocol/skills": {},
              [TASKS_EXTENSION]: {},
              [EVENTS_EXTENSION]: { delivery: ["webhook", "push"] },
            },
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
        toolNames: TOOL_NAMES,
        serve,
        management,
        answerSkills,
        prepareCheckApp,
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
  }).pipe(Effect.provide(Checker.layer)),
) {}
