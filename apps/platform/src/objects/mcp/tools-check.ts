import { type Person } from "../../check/index.ts"
import { readCheckArgs } from "../../check/args.ts"
import { appOrigin, appUrl } from "@openbelt/model/hosts"
import {
  AppName,
  CHECK_ACTIONS,
  CheckReport,
  CheckStep,
  type Json,
  NetworkHost,
  PersonName,
  Refused,
  SecretName,
  testEmail,
  testName,
} from "@openbelt/model"
import { publicUrl } from "../../lib/public.ts"
import * as Runtime from "@openbelt/runtime"
import { flowProblem, label, stepProblem } from "../../check/steps.ts"
import { type McpContext } from "./context.ts"
import {
  cli,
  elicitActionOf,
  elicitUrl,
  envOf,
  EnvParam,
  isName,
  newTrace,
  remote,
  supportsUrlElicitation,
  supportsUrlElicitation2025,
  testPeopleIn,
  toolError,
  Traced,
  urlElicitationErrorResult,
} from "./remote.ts"
import { McpSchema, McpServer, Tool } from "effect/ai"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

const MAX_PEOPLE = 5

export const CheckApp = Tool.make("check_app", {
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

/** check_app is registered by hand (checkAppTool): its result carries an image, which toolkits can't. */
/** The workspace a call is in (the gateway sends both, x-openbelt-workspace and x-openbelt-workspace-name): its id keys objects, its name is shown. */

const checkAppInput = Schema.decodeUnknownSync(McpSchema.ToolJson)(
  Schema.toJsonSchemaDocument(CheckApp.parametersSchema).schema,
)

const checkAppOutput = Schema.decodeUnknownSync(McpSchema.ToolOutputJson)(
  Schema.toJsonSchemaDocument(CheckApp.successSchema).schema,
)

export const decodeCheckApp = Schema.decodeUnknownEffect(CheckApp.parametersSchema)

/** check_app's arguments, and each of its steps, as sent: JSON fields, before the parameters judge them. */
const SentStepSchema = Schema.Record(Schema.String, Schema.Json)

export const SentFields = Schema.decodeUnknownOption(SentStepSchema)

/** A step, or check_app's arguments, as sent: its JSON fields by name. */
type SentStep = typeof SentStepSchema.Type

const SentText = Schema.decodeUnknownOption(Schema.String)

const SentNumber = Schema.decodeUnknownOption(Schema.Number)

/** The actions a step may name as its one key, { click: "#save" }. */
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

/** Where a shorthand step's value goes: { wait: 1000 } is ms, { eval: "..." } a script, { click: "#save" } a selector. */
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

/** A step's fields without some of them. */
const without = (fields: SentStep, keys: ReadonlyArray<string>): SentStep =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => !keys.includes(key)))

/**
 * One step as its writer meant it: { eval: "..." } is { action: "eval", script: "..." }, { fill: "#q", text: "x" } fills #q with x,
 * an eval's js or code is its script, and a step with only assert checks it.
 */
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

/** check_app's arguments as meant (check-args.ts), with what was read differently; or why they can't be read. */
export const readCheck = (sent: SentStep) =>
  readCheckArgs(
    sent,
    Object.keys(CheckApp.parametersSchema.fields),
    Object.keys(CheckStep.fields),
    CHECK_ACTIONS,
    (step) => Option.match(SentFields(step), { onNone: () => step, onSome: stepAsMeant }),
  )

export const encodeCheckApp = Schema.encodeSync(CheckApp.successSchema)

export const refusedCheck = (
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

export const decodeAppPicture = Schema.decodeUnknownEffect(AppPicture, {
  onExcessProperty: "error",
})

export const encodeAppPicture = Schema.encodeSync(AppPictureResult)

/** How many of your newest apps skills/list lists the own skill of. */

export const SetSecret = Tool.make("set_secret", {
  description:
    'Get the link where a person gives an app a secret its functions send (an API key). You never hold the value: give the person url, say it keeps the key out of this chat, and wait until they say it is saved. Never ask for the value or send one (a value is refused). First list the secret in openbelt.json "secrets" ({ "MAPS_API_KEY": "what it\'s for" }) and its API\'s host in "network", and deploy; code writes ctx.secrets.MAPS_API_KEY, a placeholder filled in on the way out. The value is sealed, never shown again, and goes only to the hosts it was set for (hosts). set says whether it has a value now. value: null removes it. Only the app\'s owner or a workspace admin.',
  parameters: Schema.Struct({
    app: AppName,
    name: SecretName,
    value: Schema.optionalKey(Schema.NullOr(Schema.String)).annotate({
      description:
        "Only null, to remove the secret. Never the secret itself: the person types it at url",
    }),
    hosts: Schema.optionalKey(Schema.Array(NetworkHost)).annotate({
      description:
        'The only hosts it may be sent to, e.g. ["api.example.com"], carried in url. Default: where the live openbelt.json sends it now (its "hosts", else "network"); an openbelt.json deployed later that sends it anywhere else stops it until it\'s set again',
    }),
  }),
  success: Traced({
    app: Schema.String,
    name: Schema.String,
    set: Schema.Boolean.annotate({ description: "Whether it has a value now" }),
    at: Schema.NullOr(Schema.String),
    about: Schema.NullOr(Schema.String).annotate({
      description:
        "Its line in the live openbelt.json \"secrets\" (null: not listed there yet, so functions can't read it and the page can't set it)",
    }),
    hosts: Schema.NullOr(Schema.Array(Schema.String)).annotate({
      description: "The only hosts a value set at url goes to (null: removed, or not listed yet)",
    }),
    url: Schema.String.annotate({
      description: "The page where the person types the value: give it to them as it is",
    }),
    next: Schema.String,
  }),
  failure: Refused,
})

const setSecretInput = Schema.decodeUnknownSync(McpSchema.ToolJson)(
  Schema.toJsonSchemaDocument(SetSecret.parametersSchema).schema,
)

const setSecretOutput = Schema.decodeUnknownSync(McpSchema.ToolOutputJson)(
  Schema.toJsonSchemaDocument(SetSecret.successSchema).schema,
)

const decodeSetSecret = Schema.decodeUnknownEffect(SetSecret.parametersSchema)

const encodeSetSecret = Schema.encodeSync(SetSecret.successSchema)

const setSecretReply = (value: typeof SetSecret.successSchema.Type) => {
  const encoded = encodeSetSecret(value)

  return new McpSchema.CallToolResult({
    structuredContent: encoded,
    content: [{ type: "text", text: JSON.stringify(encoded) }],
  })
}

const peopleOf = (params: typeof CheckApp.parametersSchema.Type) => {
  const named = (params.steps ?? []).flatMap((step) => (step.as === undefined ? [] : [step.as]))

  return (
    params.people?.map((p) => (isName(p) ? p : p.name)) ??
    (params.as === undefined ? [...new Set(named)] : [params.as])
  )
}

const groupsOf = (params: typeof CheckApp.parametersSchema.Type) =>
  new Map((params.people ?? []).flatMap((p) => (isName(p) ? [] : [[p.name, p.groups] as const])))

export const openCheckToolHandlers = (ctx: McpContext) => {
  const {
    apps,
    publicHost,
    checker,
    CHECK_WAIT_MS,
    checksAtOnce,
    checksPerWorkspace,
    tryTakeCheckSlot,
    caller,
    atLevel,
    workspace,
    through,
    appOf,
    testGroupsAllowed,
    inEnv,
    previewUrl,
  } = ctx

  const prepareCheckApp = Effect.fn("tool.check_app.prepare")(function* (
    params: typeof CheckApp.parametersSchema.Type,
    trace: string,
  ) {
    const { app, path, preview, width, screenshot, readonly } = params
    const steps = params.steps ?? []
    const names = peopleOf(params)
    const { record, target } = yield* appOf(app)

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

    const people = names.map((name): Person => ({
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

    const bound = yield* apps.getByName(record.id).tools(env)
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
        screenshot: screenshot === true ? ("report" as const) : ("none" as const),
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
                const { target } = yield* appOf(app)
                const picture = yield* remote(target.picture(theme ?? "light"))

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

  const setSecretTool = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      yield* registry.addTool({
        tool: new McpSchema.Tool({
          name: SetSecret.name,
          _meta: cli([
            "app secret <app> <name>",
            "The link where a person sets a secret an app's functions send",
            { secretEndpoint: "/_me/apps/{app}/secrets/{name}" },
          ]),
          description: Tool.getDescription(SetSecret),
          inputSchema: setSecretInput,
          outputSchema: setSecretOutput,
        }),
        annotations: Context.empty(),
        handle: Effect.fn("tool.set_secret")(function* (payload) {
          const trace = newTrace()
          const request = yield* McpSchema.McpRequestContext

          return yield* decodeSetSecret(payload ?? {}).pipe(
            Effect.mapError(
              (e) =>
                new Refused({
                  message: `set_secret's arguments don't fit its parameters: ${e.message.replaceAll(/\s*\n\s*/g, " ")}`,
                }),
            ),
            Effect.flatMap((params) =>
              Effect.gen(function* () {
                const { target, me } = yield* appOf(params.app)

                yield* through(params.app, me, "reach", undefined, "set or remove its secrets")

                const link = `${caller().origin}/secrets/${params.app}/${params.name}${params.hosts === undefined ? "" : `?hosts=${params.hosts.join(",")}`}`

                if (Predicate.isString(params.value))
                  return yield* new Refused({
                    message: `set_secret takes no value, so the one you sent was not stored: an agent never holds a secret. Give the person this link, where they type it themselves, and tell them it keeps the key out of this chat: ${link}. If the value came from them in this chat, tell them to make a new key, because this one is in the transcript.`,
                  })

                if (params.value === null) {
                  const gone = yield* remote(
                    target.setSecret(params.name, null, caller().user, trace, params.hosts),
                  )

                  return setSecretReply({
                    app: params.app,
                    name: params.name,
                    set: false,
                    at: null,
                    about: gone.about,
                    hosts: null,
                    url: link,
                    next: `${params.name} is removed: ctx.secrets.${params.name} now throws. To set it again, give the person url.`,
                    trace,
                  })
                }

                const facts = yield* target.secretFacts(params.name, params.hosts)
                const action = elicitActionOf(request, "secret")

                if (action === undefined && facts.hosts !== null && facts.set === null) {
                  const prompt = `Set ${params.name} for ${params.app} in OpenBelt (keeps the secret out of chat):`

                  if (supportsUrlElicitation(request)) {
                    return elicitUrl(
                      "secret",
                      prompt,
                      link,
                      JSON.stringify({ app: params.app, name: params.name }),
                    )
                  }

                  if (supportsUrlElicitation2025(request)) {
                    return urlElicitationErrorResult(prompt, link)
                  }
                }

                const next =
                  facts.hosts === null
                    ? `${params.app}'s live openbelt.json doesn't list ${params.name} under "secrets" yet, so the page can't set it: add "secrets": { "${params.name}": "what it's for" } and its API's host in "network", deploy, then give the person url.`
                    : action === "accept"
                      ? facts.set !== null
                        ? `${params.name} is saved and ready for ${params.app}'s functions.`
                        : `${params.name} is not saved yet. Give the person url so they can save it in OpenBelt, then try again.`
                      : action === "decline"
                        ? `The person declined to set ${params.name}. Ask if they want to set it later at url.`
                        : `Give the person url. Tell them it keeps the key out of this chat, so you never see it, and to say when it is saved. Never ask for the key.${facts.set === null ? "" : " It has a value now: the page replaces or removes it."}`

                return setSecretReply({
                  app: params.app,
                  name: params.name,
                  set: facts.set !== null,
                  at: facts.set?.at ?? null,
                  about: facts.about,
                  hosts: facts.hosts,
                  url: link,
                  next,
                  trace,
                })
              }),
            ),
            Effect.catchTag("Refused", (e) =>
              Effect.succeed(toolError(`${e.message} (trace ${trace})`)),
            ),
            Effect.catchDefect((defect) =>
              Effect.logError(`set_secret failed (trace ${trace})`, defect).pipe(
                Effect.as(
                  toolError(
                    `set_secret failed inside the platform. Try again; if it keeps failing, report trace ${trace}`,
                  ),
                ),
              ),
            ),
          )
        }),
      })
    }),
  ).pipe(Layer.provide(McpServer.McpServer.layer))

  return {
    prepareCheckApp,
    checkAppTool,
    appPictureTool,
    setSecretTool,
  }
}
