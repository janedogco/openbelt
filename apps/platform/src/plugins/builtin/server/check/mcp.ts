import { appOrigin, appUrl } from "@openbelt/model/hosts"
import {
  AppName,
  CHECK_ACTIONS,
  CheckReport,
  CheckStep,
  type Json,
  PersonName,
  Refused,
  testEmail,
  testName,
} from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { McpSchema, McpServer, Tool } from "effect/ai"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import { Base64 } from "effect/encoding"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { publicUrl } from "../../../../lib/public.ts"
import AppDO from "../../../../objects/app/index.ts"
import {
  cli,
  envOf,
  EnvParam,
  isName,
  newTrace,
  remote,
  testPeopleIn,
  toolError,
  Traced,
  wireCallToolResult,
} from "../../../../objects/mcp/remote.ts"
import {
  completeToolResponse,
  sleepAbortable,
  TASK_FAST_PATH_MS,
} from "../../../../objects/mcp/tasks-core.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import {
  Checker,
  type CheckPerson,
  type McpFastTaskRunner,
  type McpFastTaskWorkContext,
  type McpPackHost,
  type McpTaskableCall,
  type McpToolPack,
} from "../../../contracts/index.ts"
import { readCheckArgs } from "./args.ts"
import { flowProblem, label, stepProblem } from "./steps.ts"

const MAX_PEOPLE = 5

const CHECK_WAIT_MS = 20_000

const CHECK_TASK_WAIT_MS = 60_000

const CHECK_TASK_SLOT_STEP_MS = 2_000

const PICTURE_TASK_WAIT_MS = 60_000

const PICTURE_TASK_POLL_MS = 400

const CheckApp = Tool.make("check_app", {
  description:
    'Open an app\'s page in a real headless browser, run steps (a whole flow in one call), and report what a person would see: each step ok or FAILED with why, JS and console errors at your files\' line:column, failed requests, dialogs, the visible text, and the controls with their values. Assert with expect steps (status: 403 for a refused write). A check starts signed out, with empty storage; in a preview, people: ["alice", "bob"] signs in test people, each in their own browser. Pass readonly: true on a live app. A check reaches only this app and its preview\'s apps: to check a page that calls db.app("other"), deploy both into one preview. docs({ page: "debugging" }) has every action.',
  parameters: Schema.Struct({
    app: AppName,
    path: Schema.optionalKey(Schema.String).annotate({
      description: 'A page inside the app, default its first page; e.g. "admin.html?tab=2"',
    }),
    preview: Schema.optionalKey(EnvParam).annotate({
      description:
        "A preview environment to check the app in (at its previewUrl, over the environment's data). Default: the live app.",
    }),
    steps: Schema.optionalKey(Schema.Array(CheckStep).check(Schema.isMaxLength(40))).annotate({
      description: "Up to 40 actions to run in order after the page loads",
    }),
    people: Schema.optionalKey(
      Schema.Array(
        Schema.Union([
          PersonName,
          Schema.Struct({
            name: PersonName,
            groups: Schema.Array(Schema.String).check(Schema.isMaxLength(10)),
          }),
        ]),
      ).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_PEOPLE)),
    ).annotate({
      description: `With preview only. Up to ${MAX_PEOPLE} test people, e.g. ["alice", "bob"]: each gets a browser of their own, signed in as <name>@<app>.test, with the page open before step 1. Pages stay open, so an expect as bob sees what alice just did. To test a group gate, give one groups: [{ "name": "ed", "groups": ["editors"] }, "viv"]: the app's functions see them in caller.groups (only groups you're in, unless you own every app in the preview or are a workspace admin; their connection calls are judged as you, with the workspace's token). Default: the people steps name in as.`,
    }),
    as: Schema.optionalKey(PersonName).annotate({
      description: 'One test person for the whole check: as: "alice" is people: ["alice"]',
    }),
    width: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 320, maximum: 1600 })).annotate({
        description: "Viewport width in px: default 1024, 390 for a phone",
      }),
    ),
    screenshot: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "Take a JPEG of the page after the steps (default false): an image over MCP; the openbelt CLI saves it and prints its path as screenshot",
    }),
    public: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        'true: open the app as anyone on the internet does, on its public host, signed out (an app whose live openbelt.json has "public"). Not with preview or test people. What that page shows (pictures, files) is what a visitor gets.',
    }),
    readonly: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "Send no writes: the page's saves get a 423 (code check_readonly) and are listed in blocked, so data stays as it was; its functions run but may only read (a write, a later, a fetch other than GET or HEAD gets the same 423), so a page that loads data with one works. Use it to check a live app people are using.",
    }),
  }),
  success: Traced({ app: Schema.String, ...CheckReport.fields }),
  failure: Refused,
}).annotate(Tool.Readonly, true)

const checkAppInput = Schema.decodeUnknownSync(McpSchema.ToolJson)(
  Schema.toJsonSchemaDocument(CheckApp.parametersSchema).schema,
)

const checkAppOutput = Schema.decodeUnknownSync(McpSchema.ToolOutputJson)(
  Schema.toJsonSchemaDocument(CheckApp.successSchema).schema,
)

const decodeCheckApp = Schema.decodeUnknownEffect(CheckApp.parametersSchema)

const SentStepSchema = Schema.Record(Schema.String, Schema.Json)

const SentFields = Schema.decodeUnknownOption(SentStepSchema)

type SentStep = typeof SentStepSchema.Type

const SentText = Schema.decodeUnknownOption(Schema.String)

const SentNumber = Schema.decodeUnknownOption(Schema.Number)

const SHORT_ACTIONS = new Set([
  "click",
  "hover",
  "check",
  "uncheck",
  "scroll",
  "press",
  "goto",
  "open",
  "eval",
  "wait",
  "fill",
  "type",
  "select",
])

const shorthandOf = (action: string, value: Json): SentStep | undefined => {
  const text = SentText(value)
  const ms = SentNumber(value)

  if (action === "wait" && Option.isSome(ms)) return { ms: ms.value }

  if (Option.isNone(text)) return undefined

  if (action === "eval") return { script: text.value }

  if (action === "press" || action === "goto" || action === "open") return { value: text.value }

  if (action === "scroll" && (text.value === "top" || text.value === "bottom"))
    return { value: text.value }

  return { selector: text.value }
}

const without = (fields: SentStep, keys: ReadonlyArray<string>): SentStep =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => !keys.includes(key)))

const stepAsMeant = (step: SentStep): SentStep => {
  const named = Object.keys(step).filter((key) => SHORT_ACTIONS.has(key))
  const [action] = named
  const short = step["action"] === undefined && named.length === 1 ? action : undefined
  const spread = short === undefined ? undefined : shorthandOf(short, step[short] ?? null)

  const acting =
    spread === undefined || short === undefined
      ? step
      : { ...without(step, [short]), action: short === "open" ? "goto" : short, ...spread }

  const checking =
    acting["action"] === undefined && acting["assert"] !== undefined
      ? { ...acting, action: "eval", script: "return null" }
      : acting

  const script = SentText(checking["js"] ?? checking["code"] ?? null)

  const scripted =
    checking["action"] === "eval" && checking["script"] === undefined && Option.isSome(script)
      ? { ...without(checking, ["js", "code"]), script: script.value }
      : checking

  const typed = SentText(scripted["text"] ?? null)

  return (scripted["action"] === "fill" || scripted["action"] === "type") &&
    scripted["value"] === undefined &&
    Option.isSome(typed)
    ? { ...without(scripted, ["text"]), value: typed.value }
    : scripted
}

const readCheck = (sent: SentStep) =>
  readCheckArgs(
    sent,
    Object.keys(CheckApp.parametersSchema.fields),
    Object.keys(CheckStep.fields),
    CHECK_ACTIONS,
    (step) => Option.match(SentFields(step), { onNone: () => step, onSome: stepAsMeant }),
  )

const encodeCheckApp = Schema.encodeSync(CheckApp.successSchema)

const refusedCheck = (
  message: string,
  trace: string,
  params: typeof CheckApp.parametersSchema.Type | undefined,
) =>
  new McpSchema.CallToolResult({
    isError: true,
    content: [{ type: "text", text: `${message} (trace ${trace})` }],
    structuredContent: encodeCheckApp({
      app: params?.app ?? "",
      url: "",
      status: null,
      title: "",
      errors: [message],
      console: [],
      dialogs: [],
      failedRequests: [],
      denied: [],
      expectedDenials: [],
      blocked: [],
      refusedTools: [],
      steps: (params?.steps ?? []).map((step) => `not run: ${label(step)}`),
      text: "",
      controls: [],
      incomplete: `nothing ran: ${message}`,
      ms: 0,
      trace,
    }),
  })

const AppPicture = Schema.Struct({
  app: AppName,
  theme: Schema.optionalKey(
    Schema.Literals(["light", "dark"]).annotate({
      description: "light (default) or dark: the picture of the app in that theme",
    }),
  ),
})

const APP_PICTURE_DESCRIPTION =
  "The picture of an app's first page that the workspace's home page shows on its card (WebP, 1920×1200), as an image, with when it was taken and of which version. It is taken a few seconds after a version goes live and again at most every 5 minutes while its live data changes. picture: null when none is taken yet: one is then booked, so ask again in a minute. To see a page in a browser now, check_app with screenshot: true."

const appPictureInput = Schema.decodeUnknownSync(McpSchema.ToolJson)(
  Schema.toJsonSchemaDocument(AppPicture).schema,
)

const AppPictureResult = Schema.Struct({
  app: Schema.String,
  picture: Schema.NullOr(
    Schema.Struct({
      theme: Schema.Literals(["light", "dark"]),
      version: Schema.String,
      taken: Schema.String,
    }),
  ),
  trace: Schema.String,
})

const appPictureOutput = Schema.decodeUnknownSync(McpSchema.ToolOutputJson)(
  Schema.toJsonSchemaDocument(AppPictureResult).schema,
)

const decodeAppPicture = Schema.decodeUnknownEffect(AppPicture, {
  onExcessProperty: "error",
})

const encodeAppPicture = Schema.encodeSync(AppPictureResult)

const peopleOf = (params: typeof CheckApp.parametersSchema.Type) => {
  const named = (params.steps ?? []).flatMap((step) => (step.as === undefined ? [] : [step.as]))

  return (
    params.people?.map((p) => (isName(p) ? p : p.name)) ??
    (params.as === undefined ? [...new Set(named)] : [params.as])
  )
}

const groupsOf = (params: typeof CheckApp.parametersSchema.Type) =>
  new Map((params.people ?? []).flatMap((p) => (isName(p) ? [] : [[p.name, p.groups] as const])))

const openCheckPack = Effect.fn("plugin.check.mcp")(function* (host: McpPackHost) {
  const apps = yield* AppDO
  const workspaces = yield* WorkspaceDO
  const checker = yield* Checker

  const checksAtOnce = yield* Config.Number("OPENBELT_CHECKS_AT_ONCE").pipe(
    Config.withDefault(4),
    Effect.orDie,
  )

  const checksPerWorkspace = Math.max(1, checksAtOnce - 2)

  const tryTakeCheckSlot = (workspaceSlot: string) => {
    const ours = Runtime.takeSlot(workspaceSlot, checksPerWorkspace)

    if (ours === undefined) return { slot: undefined, full: "workspace" as const }

    const machine = Runtime.takeSlot("check", checksAtOnce)

    if (machine !== undefined)
      return {
        slot: () => {
          machine()
          ours()
        },
        full: "machine" as const,
      }

    ours()

    return { slot: undefined, full: "machine" as const }
  }

  const { caller, atLevel, appOf, inEnv, previewUrl, publicHost } = host
  const workspace = () => workspaces.getByName(caller().workspace)

  const testGroupsAllowed = Effect.fnUntraced(function* (
    app: string,
    owner: string,
    together: ReadonlyArray<string>,
    people: ReadonlyArray<CheckPerson>,
  ) {
    const asked = [...new Set(people.flatMap((p) => p.groups))]

    if (asked.length === 0) return

    const me = yield* remote(workspace().whoami(caller().workspaceName, caller().person))

    if (me.person.role === "admin") return

    const others = together.filter((other) => other !== app)

    const owners = yield* Effect.forEach(others, (other) =>
      Effect.map(workspace().app(other), (r) => ({ app: other, owner: r?.owner })),
    )

    const notMine = owners.filter((o) => o.owner !== caller().user).map((o) => o.app)

    if (owner === caller().user && notMine.length === 0) return

    const refused = asked.filter((group) => !me.groups.includes(group))

    if (refused.length === 0) return

    const why =
      owner !== caller().user
        ? `you don't own ${app} (${owner} does)`
        : `the preview environment also holds ${notMine.join(", ")}, which you don't own`

    yield* new Refused({
      message: `test people's groups ${refused.map((g) => `"${g}"`).join(", ")} refused: you aren't in ${refused.length === 1 ? "it" : "them"}, and ${why}. A function trusts caller.groups, and in a preview it has the real secrets and connections, so a test person is only in groups you're in yourself, unless you own every app the check reaches or are a workspace admin (${me.admins.join(", ")}). Give them groups you're in, or ask the owner or an admin to run this check`,
    })
  })

  const prepareCheckApp = Effect.fn("tool.check_app.prepare")(function* (
    params: typeof CheckApp.parametersSchema.Type,
    trace: string,
  ) {
    const { app, path, preview, width, screenshot, readonly } = params
    const steps = params.steps ?? []
    const names = peopleOf(params)
    const record = yield* appOf(app)
    const target = apps.getByName(record.id)

    if (params.public === true) {
      if (preview !== undefined || names.length > 0)
        return yield* new Refused({
          message:
            "public: true opens the app as a visitor on its public host, signed out: drop preview and test people (a preview is never public)",
        })

      if (publicHost === "" || (yield* target.config()).public === undefined)
        return yield* new Refused({
          message: `${app} isn't public${publicHost === "" ? " (this OpenBelt has no public host)" : ': its live openbelt.json has no "public" (docs page apps, Public apps)'}, so there's no public page to open`,
        })
    }

    if (params.people !== undefined && params.as !== undefined) {
      return yield* new Refused({
        message: `pass people (several test people) or as (one), not both: people: ${JSON.stringify([...new Set([params.as, ...names])])}`,
      })
    }

    if (names.length > MAX_PEOPLE) {
      return yield* new Refused({
        message: `the steps name ${names.length} test people in as (${names.join(", ")}); a check signs in at most ${MAX_PEOPLE}`,
      })
    }

    if (new Set(names).size !== names.length) {
      return yield* new Refused({ message: "people has a name twice: give each person once" })
    }

    for (const [index, step] of steps.entries()) {
      const problem = stepProblem(step, index)

      if (problem !== undefined) return yield* new Refused({ message: problem })
    }

    const unfit = flowProblem(steps, names)

    if (unfit !== undefined) return yield* new Refused({ message: unfit })

    const env = yield* envOf(preview)

    if (env !== undefined) yield* atLevel("draft", `run a check of ${app} in a preview environment`)
    else if (readonly !== true)
      yield* atLevel(
        "live",
        `check ${app} live without readonly: true (what its page saves there is real)`,
      )

    yield* testPeopleIn(app, env, names)

    if (env !== undefined) yield* inEnv(app, record.id, env)

    const people = names.map((name): CheckPerson => ({
      name,
      email: testEmail(name, app),
      shown: testName(name),
      groups: groupsOf(params).get(name) ?? [],
    }))

    const together = env === undefined ? [] : ((yield* workspace().environment(env))?.apps ?? [])
    const snap = caller()

    const reached = yield* Effect.filter(
      together.filter((other) => other !== app),
      (other) =>
        Effect.map(
          workspace().appStanding(other, snap.person, snap.apps),
          (found) => found !== null && found.reached && found.standing !== "none",
        ),
    )

    yield* testGroupsAllowed(app, record.owner, reached, people)

    const bound = yield* target.tools(env)
    const tools = bound !== null && Object.keys(bound).length > 0

    const root =
      params.public === true
        ? publicUrl(snap.origin, app, snap.workspaceName, publicHost)
        : env === undefined
          ? appUrl(snap.origin, app)
          : previewUrl(app, env)

    if (path !== undefined && path !== "") {
      const rootUrl = new URL(root)
      const resolved = URL.parse(path.replace(/^\//, ""), root)

      if (
        resolved === null ||
        resolved.origin !== rootUrl.origin ||
        (rootUrl.pathname !== "/" && !resolved.pathname.startsWith(rootUrl.pathname))
      ) {
        return yield* new Refused({
          message: `path "${path}" leaves ${root}: keep path inside the app${env === undefined ? "" : ` preview "${env}"`}`,
        })
      }
    }

    return {
      app,
      workspaceSlot: `check-${snap.workspace}`,
      workspaceName: snap.workspaceName,
      target: {
        by: snap.person,
        scope: { kind: "apps" as const, apps: [app, ...reached] },
        root,
        path: path ?? "",
        steps,
        width: width ?? 1024,
        screenshot:
          (screenshot ?? (path === "_widget-preview" || path === "/_widget-preview"))
            ? ("report" as const)
            : ("none" as const),
        blockWrites: readonly === true,
        people,
        others: reached.map((other) => appOrigin(snap.origin, other)),
        trace,
        tools,
        isPublic: params.public === true,
        card: null,
      },
    }
  })

  const checkApp = Effect.fn("tool.check_app")(function* (
    params: typeof CheckApp.parametersSchema.Type,
    trace: string,
  ) {
    const prepared = yield* prepareCheckApp(params, trace)

    const free = yield* Runtime.away(
      Effect.promise(async () => {
        let full: "workspace" | "machine" = "machine"

        for (let waited = 0; waited < CHECK_WAIT_MS; waited += 250) {
          const got = tryTakeCheckSlot(prepared.workspaceSlot)

          if (got.slot !== undefined) return got

          full = got.full
          // oxlint-disable-next-line no-await-in-loop -- polling for a free browser, one look at a time
          await new Promise((resolve) => setTimeout(resolve, 250))
        }

        return { slot: undefined, full }
      }),
    )

    const slot = free.slot

    if (slot === undefined) {
      return yield* new Refused({
        message:
          free.full === "workspace"
            ? `${checksPerWorkspace} of ${prepared.workspaceName}'s checks were running for ${CHECK_WAIT_MS / 1000} s: let one finish, then try check_app again.`
            : `${checksAtOnce} checks were running on this server for ${CHECK_WAIT_MS / 1000} s: try check_app again in a minute.`,
      })
    }

    const checked = yield* checker.check(prepared.target).pipe(Effect.ensuring(Effect.sync(slot)))

    return {
      result: { app: prepared.app, ...checked.report, trace },
      image: checked.screenshot,
    }
  })

  const checkAppTool = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      yield* registry.addTool({
        tool: new McpSchema.Tool({
          name: CheckApp.name,
          _meta: cli([
            "app check <app> [path]",
            "Open an app's page in a real browser and report what it shows, errors included",
          ]),
          description: Tool.getDescription(CheckApp),
          inputSchema: checkAppInput,
          outputSchema: checkAppOutput,
          annotations: {
            title: "Verify App in Browser",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        }),
        annotations: Context.empty(),
        handle: (payload) => {
          const trace = newTrace()

          const read = Option.match(SentFields(payload ?? {}), {
            onNone: () => ({ args: payload ?? {}, notes: [] }),
            onSome: readCheck,
          })

          if ("refused" in read) return Effect.succeed(refusedCheck(read.refused, trace, undefined))

          return decodeCheckApp(read.args).pipe(
            Effect.mapError(
              (e) =>
                new Refused({
                  message: `check_app's arguments don't fit its parameters: ${e.message.replaceAll(/\s*\n\s*/g, " ")}. Each step is { action, ... }, e.g. { "action": "click", "selector": "#save" }, { "action": "eval", "script": "return document.title" } or { "action": "expect", "selector": "h1", "text": "Menu" }; docs page debugging lists every action.`,
                }),
            ),
            Effect.flatMap((params) =>
              checkApp(params, trace).pipe(
                Effect.map(({ result, image }) => {
                  const encoded = encodeCheckApp(
                    read.notes.length === 0 ? result : { ...result, notes: read.notes },
                  )

                  return new McpSchema.CallToolResult({
                    structuredContent: encoded,
                    content:
                      image === undefined
                        ? [{ type: "text", text: JSON.stringify(encoded) }]
                        : [
                            { type: "text", text: JSON.stringify(encoded) },
                            { type: "image", data: image, mimeType: "image/jpeg" },
                          ],
                  })
                }),
                Effect.catchTag("Refused", (e) =>
                  Effect.succeed(refusedCheck(e.message, trace, params)),
                ),
              ),
            ),
            Effect.catchTag("Refused", (e) =>
              Effect.succeed(refusedCheck(e.message, trace, undefined)),
            ),
            Effect.catchDefect((defect) =>
              Effect.logError(`check_app failed (trace ${trace})`, defect).pipe(
                Effect.as(
                  refusedCheck(
                    `check_app failed inside the platform: ${String(defect).slice(0, 300)}. Try again; if it keeps failing, report trace ${trace}`,
                    trace,
                    undefined,
                  ),
                ),
              ),
            ),
          )
        },
      })
    }),
  ).pipe(Layer.provide(McpServer.McpServer.layer))

  const appPictureTool = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      yield* registry.addTool({
        tool: new McpSchema.Tool({
          name: "app_picture",
          _meta: cli([
            "app picture <app>",
            "The picture of an app the workspace's home page shows on its card",
          ]),
          description: APP_PICTURE_DESCRIPTION,
          inputSchema: appPictureInput,
          outputSchema: appPictureOutput,
          annotations: {
            title: "Get App Picture",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        }),
        annotations: Context.empty(),
        handle: (payload) => {
          const trace = newTrace()

          const refusal = (message: string) =>
            new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: `${message} (trace ${trace})` }],
            })

          return decodeAppPicture(payload ?? {}).pipe(
            Effect.mapError(
              (e) =>
                new Refused({
                  message: `app_picture's arguments don't fit its parameters: ${e.message.replaceAll(/\s*\n\s*/g, " ")}`,
                }),
            ),
            Effect.flatMap(({ app, theme }) =>
              Effect.gen(function* () {
                const record = yield* appOf(app)

                const picture = yield* remote(
                  apps.getByName(record.id).picture(theme ?? "light", caller().origin),
                )

                const result = encodeAppPicture({
                  app,
                  picture:
                    picture === null
                      ? null
                      : { theme: picture.theme, version: picture.version, taken: picture.at },
                  trace,
                })

                return new McpSchema.CallToolResult({
                  structuredContent: result,
                  content:
                    picture === null
                      ? [{ type: "text", text: JSON.stringify(result) }]
                      : [
                          { type: "text", text: JSON.stringify(result) },
                          {
                            type: "image",
                            data: Uint8Array.fromBase64(picture.image),
                            mimeType: "image/webp",
                          },
                        ],
                })
              }),
            ),
            Effect.catchTag("Refused", (e) => Effect.succeed(refusal(e.message))),
            Effect.catchDefect((defect) =>
              Effect.logError(`app_picture failed (trace ${trace})`, defect).pipe(
                Effect.as(
                  refusal(
                    `app_picture failed inside the platform: ${String(defect).slice(0, 300)}. Try again; if it keeps failing, report trace ${trace}`,
                  ),
                ),
              ),
            ),
          )
        },
      })
    }),
  ).pipe(Layer.provide(McpServer.McpServer.layer))

  const answerTaskableCall = Effect.fnUntraced(function* (
    call: McpTaskableCall,
    session: string,
    credential: string,
    trace: string,
    runFastOrTask: McpFastTaskRunner,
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
        work: Effect.fnUntraced(function* (workCtx: McpFastTaskWorkContext) {
          let slot: (() => void) | undefined
          let full: "workspace" | "machine" = "machine"
          const waitStart = Date.now()

          while (slot === undefined && !workCtx.isCancelled()) {
            const got = tryTakeCheckSlot(ready.workspaceSlot)

            if (got.slot !== undefined) {
              slot = got.slot
              break
            }

            full = got.full

            const waitedMs = Date.now() - waitStart

            if (waitedMs >= CHECK_TASK_WAIT_MS) break

            workCtx.setStatus(`Waiting for a browser slot (${Math.floor(waitedMs / 1000)}s)...`)

            const chunkMs = Math.min(CHECK_TASK_SLOT_STEP_MS, CHECK_TASK_WAIT_MS - waitedMs)

            yield* Runtime.away(sleepAbortable(chunkMs, workCtx.controller.signal))
          }

          if (workCtx.isCancelled()) {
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

          workCtx.setStatus(`Running browser check on ${ready.app}...`)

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

      const target = apps.getByName(found.success.id)
      const wantTheme = theme ?? "light"
      let picture = yield* remote(target.picture(wantTheme, caller().origin))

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
        work: Effect.fnUntraced(function* (workCtx: McpFastTaskWorkContext) {
          const deadline = Date.now() + PICTURE_TASK_WAIT_MS

          while (picture === null && !workCtx.isCancelled() && Date.now() < deadline) {
            yield* Runtime.away(
              sleepAbortable(
                Math.min(PICTURE_TASK_POLL_MS, Math.max(50, deadline - Date.now())),
                workCtx.controller.signal,
              ),
            )

            if (workCtx.isCancelled()) break

            picture = yield* remote(target.picture(wantTheme, caller().origin))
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

    return undefined
  })

  return {
    layer: Layer.mergeAll(checkAppTool, appPictureTool),
    answerTaskableCall,
  }
})

export const checkMcpPack: McpToolPack = {
  id: "check",
  toolNames: ["check_app", "app_picture"],
  readonlyToolNames: ["app_picture"],
  open: openCheckPack,
}
