import { joinHint } from "../app.ts"
import { member, unreadNote } from "../contracts.ts"
import { type Action, actorFor, type Caller, readerFor } from "../door.ts"
import { type WorkspaceOp } from "../execute.ts"
import { FUNCTION_LIMITS, thrown } from "../functions.ts"
import { appOfHost, appUrl, inWorkspace } from "../hosts.ts"
import {
  AppName,
  type BatchWrite,
  envNameProblem,
  FunctionName,
  type Json,
  LogLine,
  Refused,
  RunView,
} from "../model.ts"
import { AUDIENCE_HEADER } from "../public.ts"
import * as Runtime from "../runtime/index.ts"
import { outsideHeaders } from "../session.ts"
import { DIDNT_RUN, runFailed } from "../tool-calls.ts"
import { textOf } from "../upstream.ts"
import { type McpContext } from "./context.ts"
import {
  asThrown,
  CATALOG_APPS,
  codePath,
  envOf,
  howSigned,
  newTrace,
  pathNames,
  Preview,
  remote,
  RULE_OPS_OF,
  schemaJson,
  searchWords,
  toolValue,
  Traced,
} from "./remote.ts"
import { Tool } from "effect/ai"
import * as Effect from "effect/Effect"
import { fromWeb } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"

export const AppLogs = Tool.make("app_logs", {
  description:
    "An app's log, newest first: deploys, promotions, data writes (in an environment they say preview <env>), 404s, and errors from people's browsers (uncaught errors, rejections, console.error, failed SDK calls). Pass a trace id from any tool result to see only what that call did.",
  parameters: Schema.Struct({
    app: AppName,
    trace: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  }),
  success: Traced({ lines: Schema.Array(LogLine) }),
  failure: Refused,
})
  .annotate(Tool.Title, "Read App Logs")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const CallFunction = Tool.make("call_function", {
  description:
    'Run an app\'s function as you (search finds one by what it does, with its input schema). input is the JSON its signature takes (search, app_info); input that doesn\'t fit its schema is refused before it runs. The result is what it returns, with console lines, run id and attempts, and a note naming input keys it never read. key makes a retry safe (replayed: true). inputs: [...] starts one run per input at the same moment, to test contention. as: "schedule" | "webhook" | "data" | "later" runs it as that trigger would (caller null), to prove one without waiting. preview: "<env>" runs the version there, on its data.',
  parameters: Schema.Struct({
    app: AppName,
    function: FunctionName,
    input: Schema.optionalKey(Schema.Json).annotate({
      description:
        'Its input, any JSON value (default null, or {} when its schema takes an object with nothing required), as its openbelt.json line describes. With as "schedule": default the schedule\'s input; "webhook": the delivery\'s body; "data": { collection, id } (the change is made from the document as it is now; op, doc, before to set them)',
    }),
    as: Schema.optionalKey(Schema.Literals(["schedule", "webhook", "data", "later"])).annotate({
      description:
        "Run it as this trigger would, by hand: caller null, via the trigger, its ctx (ctx.schedule for a schedule) and input shape; recorded as run by you, its connection calls judged as you. A webhook run this way skips the signature check (curl the hook's URL to test that). Only the app's owner or a workspace admin may, live or in a preview (its functions have the real secrets there too)",
    }),
    key: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    ).annotate({
      description:
        "An idempotency key: a run with this key that went ok in the last 24h is answered from its result instead of running again (replayed: true); the same key with a different input is refused",
    }),
    inputs: Schema.optionalKey(
      Schema.Array(
        Schema.Union([
          Schema.Record(Schema.String, Schema.Json),
          Schema.Array(Schema.Json),
          Schema.String,
          Schema.Finite,
          Schema.Boolean,
          Schema.Null,
        ]),
      ).check(Schema.isMinLength(2), Schema.isMaxLength(20)),
    ).annotate({
      description:
        "2-20 inputs, instead of input: one run each, all started at once (they really overlap, as calls from many people would), to test a function under contention. result is { ok, failed } and runs has each outcome, in order. Not with key or as.",
    }),
    preview: Preview,
  }),
  success: Traced({
    app: Schema.String,
    function: Schema.String,
    version: Schema.String.annotate({ description: "The version whose function ran" }),
    result: Schema.Json.annotate({ description: "What the function returned" }),
    run: Schema.String.annotate({ description: "The run's id: function_runs shows its record" }),
    attempts: Schema.Number.annotate({
      description: "1, or more when what it read changed before it committed and it ran again",
    }),
    replayed: Schema.Boolean.annotate({
      description: "Answered from an earlier run with the same key: it didn't run again",
    }),
    ms: Schema.Number,
    calls: Schema.Number.annotate({ description: "db calls it made" }),
    logs: Schema.Array(
      Schema.Struct({ level: Schema.Literals(["info", "warn", "error"]), text: Schema.String }),
    ).annotate({ description: "What it wrote with console.log, warn and error" }),
    runs: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          ok: Schema.Boolean,
          result: Schema.optionalKey(Schema.Json),
          kind: Schema.optionalKey(Schema.String),
          error: Schema.optionalKey(Schema.String),
          attempts: Schema.Number,
          run: Schema.String,
        }),
      ),
    ).annotate({ description: "With inputs: each run's outcome, in the order of inputs" }),
    note: Schema.optionalKey(Schema.String).annotate({
      description:
        "Keys its input had that the function never read (a misspelt key changes nothing), and the keys it reads",
    }),
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Run App Function")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

export const FunctionRuns = Tool.make("function_runs", {
  description:
    "An app's function runs, newest first, whatever started them (page, app:<name>, agent, schedule, webhook, data, later): who, version, input, attempts, writes, outcome, error kind and message (a webhook refused for its signature too), the last console lines and the trace for app_logs. Use it to see that a schedule, webhook or trigger ran and what it did.",
  parameters: Schema.Struct({
    app: AppName,
    function: Schema.optionalKey(FunctionName),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
    failed: Schema.optionalKey(Schema.Boolean.annotate({ description: "Only runs that failed" })),
    trace: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only the runs of one trace (a call's trace: it and the runs it started with ctx.call)",
      }),
    ),
  }),
  success: Traced({ runs: Schema.Array(RunView) }),
  failure: Refused,
}).annotate(Tool.Readonly, true)

export const WebhookSecret = Tool.make("webhook_secret", {
  description:
    "A webhook's URL and secret (openbelt.json \"webhooks\", once deployed), how a delivery is signed, and a curl that sends a signed test one (webhook_test does it for you). The secret is made the first time you ask and shown only then: give it to the sender, never put it in a page or the app's files. rotate: true makes a new one; the old one stops at once. preview: \"<env>\" gives that environment's own URL and secret (a preview's never works on live). Only the app's owner or a workspace admin.",
  parameters: Schema.Struct({
    app: AppName,
    function: FunctionName,
    rotate: Schema.optionalKey(Schema.Boolean),
    preview: Preview,
  }),
  success: Traced({
    url: Schema.String,
    verify: Schema.String,
    header: Schema.NullOr(Schema.String),
    secret: Schema.NullOr(Schema.String).annotate({
      description: "The secret, shown once (null: it was shown when made; rotate for a new one)",
    }),
    made: Schema.NullOr(Schema.String),
    signing: Schema.String.annotate({ description: "How a sender signs a delivery" }),
    test: Schema.String.annotate({ description: "A curl that sends a signed test delivery" }),
  }),
  failure: Refused,
})

export const WebhookTest = Tool.make("webhook_test", {
  description:
    'Send a webhook a test delivery exactly as an outside sender would, through the same signature checks and run (no shell needed): sign: "good" signs body with the webhook\'s secret, "bad" with a wrong one, "none" sends no signature. The reply is the status (200, or 401 before any code runs) and body the sender would get, and the run\'s id for function_runs. preview: "<env>" delivers to the webhook there (its own secret, that environment\'s data). Only the app\'s owner or a workspace admin, live or in a preview.',
  parameters: Schema.Struct({
    app: AppName,
    function: FunctionName,
    body: Schema.Json.annotate({ description: "The delivery's JSON body" }),
    sign: Schema.optionalKey(Schema.Literals(["good", "bad", "none"])).annotate({
      description: "Default good",
    }),
    preview: Preview,
  }),
  success: Traced({
    status: Schema.Number,
    body: Schema.Json,
    run: Schema.NullOr(Schema.String),
    replayed: Schema.Boolean,
    sent: Schema.Array(Schema.String).annotate({ description: "The headers it sent" }),
  }),
  failure: Refused,
})

export const Execute = Tool.make("execute", {
  description: `Run JavaScript on OpenBelt as you, with the workspace in reach as workspace: every app's functions (await workspace.apps.<app>.fn.<name>(input)), data (workspace.apps.<app>.collection("<name>").list(), get, add, set, update, delete) and the workspace's connections (workspace.connections.<c>.<tool>({ ... })). Find names with await workspace.search("...") and workspace.describe("<path>"). Send a body that awaits and returns what you want back. Promise.all runs calls at once (to test contention); fetch reaches the workspace's own app hosts as an outside sender would (to test a webhook). Returns { result, logs, error: { kind, message, line }, calls }.`,
  parameters: Schema.Struct({
    code: Schema.String.annotate({
      description:
        'The code: a body like `const { docs } = await workspace.apps.todo.collection("items").list(); return docs.length`, or async () => { ... }',
    }),
    input: Schema.optionalKey(Schema.Json).annotate({
      description: "Any JSON, which the code reads as input",
    }),
    preview: Preview,
  }),
  success: Traced({
    ok: Schema.Boolean,
    result: Schema.Json.annotate({ description: "What the code returned (null when it failed)" }),
    logs: Schema.Array(Schema.String).annotate({ description: "Its console lines" }),
    error: Schema.NullOr(
      Schema.Struct({
        kind: Schema.Literals(["syntax", "runtime", "timeout", "limit", "sandbox"]),
        message: Schema.String,
        line: Schema.NullOr(Schema.Number).annotate({
          description: "The line of your code, when known",
        }),
      }),
    ),
    calls: Schema.Array(
      Schema.Struct({ call: Schema.String, ms: Schema.Number, ok: Schema.Boolean }),
    ).annotate({
      description: "The workspace calls it made, in order",
    }),
    note: Schema.NullOr(Schema.String),
    ms: Schema.Number,
  }),
  failure: Refused,
})

export const PreviewSideEffects = Tool.make("preview_side_effects", {
  description:
    "Whether a preview environment's functions send what changes things outside OpenBelt (a fetch other than GET or HEAD, a connection tool not marked read-only). By default they don't: each is checked, logged and answered { previewed: true, ... }, since the preview's data is test data but those servers are real. send: true sends them for real (an email, a filed issue) for every app in the environment, until another app joins it or it expires; send: false previews again. Only when the person you work for asks, and tell them; only a person who owns every app in it, or a workspace admin.",
  parameters: Schema.Struct({
    env: Schema.String.annotate({ description: "The preview environment" }),
    send: Schema.Boolean.annotate({
      description:
        "true: send outside effects for real from this environment; false: preview them (the default)",
    }),
  }),
  success: Traced({
    env: Schema.String,
    send: Schema.Boolean,
    note: Schema.String,
  }),
  failure: Refused,
})

/**
 * How the openbelt CLI (cli/) says a tool: each command line (`data add <app>/<collection> [data]`:
 * `<x>` a required argument, `[x]` an optional one, `<a>/<b>` and `<a>.<b>` two in one word,
 * `[x...]` the rest of the words) and a one-line summary. The CLI builds its commands and help from
 * these and the input schema; a tool with none has no command of its own (`openbelt call` reaches it).
 */

export const decodeExecute = Schema.decodeUnknownEffect(Execute.parametersSchema)

export const encodeExecute = Schema.encodeSync(Execute.successSchema)

export const decodeCallFunction = Schema.decodeUnknownEffect(CallFunction.parametersSchema)

export const encodeCallFunction = Schema.encodeSync(CallFunction.successSchema)

export const openRuntimeToolHandlers = (ctx: McpContext) => {
  const {
    apps,
    runCode,
    caller,
    grantOf,
    connectionOff,
    atLevel,
    workspace,
    outsideApps,
    outsideOf,
    unlisted,
    hostOf,
    through,
    appOf,
    noEnvironment,
    whereOf,
    noteUse,
    catalog,
    wrote,
  } = ctx

  const callAsAgent = Effect.fnUntraced(function* (params: {
    readonly app: string
    readonly function: string
    readonly input?: Json | undefined
    readonly key?: string | undefined
    readonly as?: "schedule" | "webhook" | "data" | "later" | undefined
    readonly preview?: string | boolean | undefined
  }) {
    const trace = newTrace()
    const input = params.input ?? null
    const size = new TextEncoder().encode(JSON.stringify(input)).length

    if (size > FUNCTION_LIMITS.inputBytes) {
      return yield* new Refused({
        message: `input is ${size} bytes of JSON; a function's input is at most ${FUNCTION_LIMITS.inputBytes / 1000} KB. Send less, or have the function read it from a collection.`,
      })
    }

    const { record, target, me } = yield* appOf(params.app)
    const env = yield* whereOf(params.app, record.id, params.preview)
    const user = caller().user

    yield* through(
      params.app,
      me,
      params.as === undefined ? "run" : "change",
      env,
      params.as === undefined ? "run its functions" : `run its functions as "${params.as}"`,
    )

    const { groups } = yield* remote(workspace().whoami(caller().workspaceName, caller().person))

    const ran = yield* remote(
      target.call(
        env,
        params.function,
        input,
        { email: user, name: user, groups, agent: caller().agent },
        trace,
        {
          as: params.as,
          key: params.key,
        },
      ),
    )

    yield* wrote(env)

    if (ran.ok && env === undefined && params.as === undefined) yield* noteUse(params.app)

    if (!ran.ok) {
      const logs = ran.logs.map((l) => `${l.level}: ${l.text}`).join("\n")
      const tries = ran.attempts > 1 ? ` (${ran.attempts} attempts)` : ""

      const committed = DIDNT_RUN.has(ran.kind)
        ? "it didn't run"
        : "none of its writes were committed"

      return yield* new Refused({
        message: `${runFailed(params.function, params.app, ran.ms, tries, ran.kind)}, so ${committed}: ${ran.error}${logs === "" ? "" : `\nIts console:\n${logs}`}\n(run ${ran.run}: function_runs({ app: "${params.app}", function: "${params.function}" }) has its record, app_logs({ app: "${params.app}", trace: "${trace}" }) its log)`,
      })
    }

    const answer = {
      app: params.app,
      function: params.function,
      version: ran.version,
      result: ran.result,
      run: ran.run,
      attempts: ran.attempts,
      replayed: ran.replayed,
      ms: ran.ms,
      calls: ran.calls,
      logs: ran.logs,
      trace,
    }

    return ran.unread === undefined
      ? answer
      : { ...answer, note: unreadNote(params.function, ran.unread) }
  })

  const callConcurrently = Effect.fnUntraced(function* (
    params: {
      readonly app: string
      readonly function: string
      readonly inputs: ReadonlyArray<Json>
      readonly preview?: string | boolean | undefined
    },
    onProgress?: (status: string) => void,
  ) {
    const trace = newTrace()
    const { record, target, me } = yield* appOf(params.app)
    const env = yield* whereOf(params.app, record.id, params.preview)
    const user = caller().user

    yield* through(params.app, me, "run", env, "run its functions")

    const { groups } = yield* remote(workspace().whoami(caller().workspaceName, caller().person))

    const started = Date.now()
    let completed = 0
    const total = params.inputs.length

    const ran = yield* Runtime.away(
      Effect.forEach(
        params.inputs,
        (input) =>
          remote(
            target.call(
              env,
              params.function,
              input,
              { email: user, name: user, groups },
              trace,
              {},
            ),
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                completed += 1

                if (onProgress !== undefined) {
                  const secs = ((Date.now() - started) / 1000).toFixed(1)

                  onProgress(`${completed}/${total} function runs completed (${secs}s)`)
                }
              }),
            ),
          ),
        { concurrency: "unbounded" },
      ),
    )

    yield* wrote(env)

    const runs = ran.map((r) =>
      r.ok
        ? { ok: true, result: r.result, attempts: r.attempts, run: r.run }
        : { ok: false, kind: r.kind, error: r.error, attempts: r.attempts, run: r.run },
    )

    const ok = runs.filter((r) => r.ok).length

    const notes = new Set(
      ran.flatMap((r) =>
        r.ok && r.unread !== undefined ? [unreadNote(params.function, r.unread)] : [],
      ),
    )

    const answer = {
      app: params.app,
      function: params.function,
      version: ran[0]?.version ?? "",
      result: { ok, failed: runs.length - ok },
      run: runs.map((r) => r.run).join(","),
      attempts: Math.max(...ran.map((r) => r.attempts)),
      replayed: false,
      runs,
      ms: Math.max(...ran.map((r) => r.ms)),
      calls: ran.reduce((n, r) => n + r.calls, 0),
      logs: ran.flatMap((r) => r.logs),
      trace,
    }

    return notes.size === 0 ? answer : { ...answer, note: [...notes].join(" ") }
  })

  /** `through`, for code mode: a refusal is thrown into the agent's code as the SDK's error would be. */
  const codeThrough = (
    app: string,
    me: Caller,
    action: Action,
    env: string | undefined,
    doing: string,
  ) =>
    through(app, me, action, env, doing).pipe(
      Effect.mapError((e) => thrown(e.message, 403, action === "open" ? "private" : "denied")),
    )

  const codeApp = Effect.fnUntraced(function* (name: string, env: string | undefined) {
    if (unlisted(name))
      return yield* Effect.fail(thrown(outsideApps(name).message, 403, "not_allowed"))

    const found = yield* workspace().appStanding(name, caller().person, caller().apps)

    if (found !== null && !found.reached)
      return yield* Effect.fail(thrown(outsideApps(name).message, 403, "not_allowed"))

    if (found === null)
      return yield* Effect.fail(
        thrown(
          `there's no app "${name}" in this workspace: await workspace.search("what you need") finds what there is`,
          404,
          "missing",
        ),
      )

    const me: Caller = {
      user: caller().user,
      standing: found.standing,
      level: caller().level,
      agent: caller().agent,
    }

    yield* codeThrough(name, me, "open", undefined, "open it")

    const target = apps.getByName(found.record.id)

    if (env !== undefined && (yield* target.envVersion(env)) === undefined)
      return yield* Effect.fail(
        thrown(
          `${name} isn't deployed into preview environment "${env}", so code there can't use it (a preview never changes live data). To use it in "${env}", ${joinHint(name, env)}`,
        ),
      )

    return { target, me }
  })

  const codeFn = Effect.fnUntraced(function* (
    op: Extract<WorkspaceOp, { op: "fn" }>,
    env: string | undefined,
    trace: string,
    notes: Set<string>,
  ) {
    const { target, me } = yield* codeApp(op.app, env)
    const user = caller().user

    yield* codeThrough(op.app, me, "run", env, "run its functions")

    const { groups } = yield* remote(
      workspace().whoami(caller().workspaceName, caller().person),
    ).pipe(asThrown)

    const ran = yield* remote(
      target.call(env, op.fn, op.input, { email: user, name: user, groups }, trace, {}),
    ).pipe(
      Effect.mapError((e) =>
        thrown(`${codePath("workspace.apps", op.app, "fn", op.fn)}: ${e.message}`, 404, "missing"),
      ),
    )

    if (!ran.ok) {
      const called = codePath("workspace.apps", op.app, "fn", op.fn)

      return yield* Effect.fail(
        Match.value(ran.kind).pipe(
          Match.when("bad_input", () =>
            thrown(`${called} refused (bad_input): ${ran.error}`, 400, "bad_input"),
          ),
          Match.when("not_callable", () =>
            thrown(`${called} refused (not_callable): ${ran.error}`, 403, "not_callable"),
          ),
          Match.orElse((kind) =>
            thrown(`${called} failed (${kind}): ${ran.error}`, 500, "function_failed"),
          ),
        ),
      )
    }

    if (env === undefined) yield* noteUse(op.app)

    if (ran.unread !== undefined)
      notes.add(unreadNote(`workspace.apps${member(op.app)}.fn${member(op.fn)}`, ran.unread))

    return ran.result
  })

  const codeData = Effect.fnUntraced(function* (
    op: Extract<WorkspaceOp, { op: "data" }>,
    env: string | undefined,
    trace: string,
  ) {
    const { target, me } = yield* codeApp(op.app, env)
    const { call } = op
    const collection = call.collection ?? ""
    const id = call.id ?? ""
    const data = call.data ?? null

    switch (call.op) {
      case "collections":
        return (yield* target.listing()).collections
      case "list":
        return yield* remote(
          target.list(
            env,
            readerFor(me, yield* codeThrough(op.app, me, "read", env, "read its data")),
            collection,
            {
              limit: Math.min(Math.max(Math.trunc(call.limit ?? 50), 1), 1000),
              cursor: call.cursor ?? undefined,
            },
          ),
        ).pipe(asThrown)
      case "get":
        return yield* target.get(
          env,
          readerFor(me, yield* codeThrough(op.app, me, "read", env, "read its data")),
          collection,
          id,
        )
      default:
        break
    }

    if (env === undefined) {
      const owned = yield* target.ownedByFunctions(
        collection,
        RULE_OPS_OF[call.op],
        "a write from execute",
      )

      if (owned !== undefined) return yield* Effect.fail(thrown(owned, 403, "denied"))
    }

    const actor = actorFor(me, yield* codeThrough(op.app, me, "write", env, "write its data"))

    if (call.op === "delete")
      return yield* remote(target.remove(env, collection, id, actor, trace)).pipe(asThrown)

    const write: BatchWrite = Match.value(call.op).pipe(
      Match.when("add", (): BatchWrite => ({ op: "add", data })),
      Match.when("set", (): BatchWrite => ({ op: "set", id, data, ifSeq: call.ifSeq })),
      Match.orElse((): BatchWrite => ({ op: "update", id, patch: data, ifSeq: call.ifSeq })),
    )

    const [doc] = yield* remote(target.writeMany(env, collection, [write], actor, trace)).pipe(
      asThrown,
    )

    return doc ?? null
  })

  const codeTool = Effect.fnUntraced(function* (
    op: Extract<WorkspaceOp, { op: "tool" }>,
    trace: string,
  ) {
    const qualified = `${op.connection}.${op.tool}`
    const shown = codePath("workspace.connections", op.connection, op.tool)

    // A call to a connection leaves OpenBelt, from code run in a preview too: one whose connections follow its level needs Write;
    // one with its own grant judges each tool by it.
    if (caller().connections === "level")
      yield* atLevel("live", `call ${qualified}`).pipe(
        Effect.mapError((e) => thrown(e.message, 403, "not_allowed")),
      )

    const off = connectionOff(qualified)

    if (off !== undefined) return yield* Effect.fail(thrown(off, 403, "not_allowed"))

    const called = yield* workspace().connectionCall(
      caller().person,
      qualified,
      op.input,
      undefined,
      trace,
      caller().origin,
      grantOf(qualified),
    )

    if (called.kind === "not_run")
      return yield* Effect.fail(
        thrown(
          `${shown} ${called.outcome === "refused" ? "was refused by OpenBelt" : "failed: its server didn't answer"}: ${called.message}`,
          403,
          "not_allowed",
        ),
      )

    if (called.outcome === "tool_error")
      return yield* Effect.fail(
        thrown(
          `${shown}: the server says it failed: ${textOf(called.result)}`,
          502,
          "upstream_failed",
        ),
      )

    return toolValue(called.result.structuredContent, textOf(called.result))
  })

  const codeDescribe = Effect.fnUntraced(function* (path: string, env: string | undefined) {
    const names = pathNames(path)
    const [root = "", name = "", what = "", item = ""] = names
    const shown = root === "" ? "" : codePath(root, ...names.slice(1))

    if (root === "connections" && name !== "" && what !== "") {
      const named = names.slice(2).join(".")

      const [view] = yield* remote(
        workspace().connections(caller().person, caller().origin, name, {
          search: named,
          past: Number.POSITIVE_INFINITY,
        }),
      ).pipe(asThrown)

      const tool = view?.tools.find((t) => t.tool === `${name}.${named}`)

      if (tool !== undefined)
        return {
          path: codePath("connections", name, named),
          ...tool,
          call: `await ${codePath("workspace.connections", name, named)}({ ... })`,
        }
    }

    if (root !== "apps" || name === "") {
      const found = (yield* catalog(
        root === "connections"
          ? []
          : yield* workspace().recentApps(caller().person, CATALOG_APPS, caller().apps),
      )).filter(
        (e) =>
          shown !== "" &&
          (e.path === shown || e.path.startsWith(`${shown}.`) || e.path.startsWith(`${shown}[`)),
      )

      if (found.length === 0)
        return yield* Effect.fail(
          thrown(
            `nothing at "${path}": paths are apps.<app>, apps.<app>.fn.<name>, apps.<app>.collection.<name>, connections.<connection>.<tool>, a name that isn't an identifier in brackets (apps["my-app"].fn.<name>); await workspace.search("what you need") lists them`,
            404,
            "missing",
          ),
        )

      return found
    }

    const { target, me } = yield* codeApp(name, env)
    const { collections } = yield* target.listing()
    const functions = yield* target.functionsWithInput()

    if (what === "fn") {
      const f = functions.find((x) => x.name === item)

      if (f === undefined)
        return yield* Effect.fail(
          thrown(
            `${name} has no function "${item}": it has ${functions.map((x) => x.name).join(", ") || "none"}`,
            404,
            "missing",
          ),
        )

      return {
        path: codePath("apps", name, "fn", item),
        about: f.about,
        kind: f.kind,
        signature: f.signature,
        call: `await ${codePath("workspace.apps", name, "fn", item)}(input)`,
        input: schemaJson(f.input),
      }
    }

    if (what === "collection") {
      const c = collections.find((x) => x.name === item)

      if (c === undefined)
        return yield* Effect.fail(
          thrown(
            `${name} has no collection "${item}": it has ${collections.map((x) => x.name).join(", ") || "none"}`,
            404,
            "missing",
          ),
        )

      const reader = readerFor(me, yield* codeThrough(name, me, "read", env, "read its data"))

      const [newest] = (yield* remote(
        target.list(env, reader, item, { limit: 1, cursor: undefined }),
      ).pipe(Effect.orElseSucceed(() => ({ docs: [] })))).docs

      return {
        path: codePath("apps", name, "collection", item),
        ...c,
        newest: newest === undefined ? null : newest.data,
        methods:
          "list({ limit, cursor }) → { docs: [{ id, data, seq, author, ... }], cursor }; get(id); add(data); set(id, data, { ifSeq }); update(id, patch, { ifSeq }); delete(id, { ifSeq })",
      }
    }

    return {
      path: codePath("apps", name),
      functions: functions.map((f) => ({
        name: f.name,
        about: f.about,
        kind: f.kind,
        signature: f.signature,
      })),
      collections,
    }
  })

  const codeFetch = Effect.fnUntraced(function* (
    op: Extract<WorkspaceOp, { op: "fetch" }>,
    env: string | undefined,
    trace: string,
  ) {
    const target = URL.canParse(op.url) ? new URL(op.url) : undefined
    const home = new URL(caller().origin)
    const name = target === undefined ? undefined : appOfHost(target.host, home.host)

    if (target === undefined || name === undefined || !inWorkspace(target, home))
      return yield* Effect.fail(
        thrown(
          `fetch in execute reaches only this workspace's app hosts (like ${appUrl(caller().origin, "<app>")}), as an outside sender would: to test a webhook or a page's call end to end. A function fetches the outside world (openbelt.json "network")`,
        ),
      )

    const rawPath = target.pathname.slice(1)
    const reqEnv = /^_preview\/([^/]+)(?:\/|$)/.exec(rawPath)?.[1]

    if (env !== undefined && reqEnv !== env)
      return yield* Effect.fail(
        thrown(
          `fetch in a preview "${env}" execute run only reaches /_preview/${env}/... on "${name}"`,
          403,
          "live_from_preview",
        ),
      )

    const targetEnv = env ?? reqEnv
    const { target: appTarget, me } = yield* codeApp(name, targetEnv)
    const isHook = /^(?:_preview\/[^/]+\/)?_hook(?:\/|$)/.test(rawPath)
    const isFn = /^(?:_preview\/[^/]+\/)?_fn(?:\/|$)/.test(rawPath)

    const isState = /^(?:_preview\/[^/]+\/)?_(db|files|changes|aggregates|log)(?:\/|$)/.test(
      rawPath,
    )

    const mutates = op.method !== "GET" && op.method !== "HEAD"

    if (isHook) {
      yield* codeThrough(name, me, "change", targetEnv, "send its webhooks")

      if (yield* remote(workspace().trialUnclaimed()).pipe(asThrown))
        return yield* Effect.fail(
          thrown("webhooks are unavailable on an unclaimed trial workspace", 403, "not_allowed"),
        )
    } else if (isFn) {
      yield* codeThrough(name, me, "run", targetEnv, "call its functions")
    } else if (isState) {
      yield* codeThrough(
        name,
        me,
        mutates ? "write" : "read",
        targetEnv,
        mutates ? "change its data" : "read its data",
      )
    } else {
      yield* codeThrough(
        name,
        me,
        mutates ? "run" : "read",
        targetEnv,
        mutates ? "call its routes" : "read its routes",
      )
    }

    const headers = outsideHeaders(op.headers)

    headers.set("x-openbelt-trace", trace)
    headers.set("x-openbelt-path", rawPath)
    headers.set(AUDIENCE_HEADER, "workspace")

    if (isState) {
      const who = yield* remote(workspace().whoami(caller().workspaceName, caller().person)).pipe(
        asThrown,
      )

      headers.set("x-openbelt-viewer", who.person.email)
      headers.set("x-openbelt-viewer-name", encodeURIComponent(who.person.name))
      headers.set("x-openbelt-viewer-groups", who.groups.join(","))
    }

    if (targetEnv !== undefined) headers.set("x-openbelt-caller-env", targetEnv)

    const sent = new Request(`http://app.internal${target.pathname}${target.search}`, {
      method: op.method,
      headers,
      body: op.method === "GET" || op.method === "HEAD" ? null : op.body,
    })

    const answered = HttpServerResponse.toWeb(
      yield* appTarget
        .fetch(fromWeb(sent))
        .pipe(
          Effect.mapError(() =>
            thrown(`fetch ${target.host}: the app didn't answer`, 502, "internal"),
          ),
        ),
    )

    const body = yield* Effect.promise(() => answered.text())

    return {
      status: answered.status,
      statusText: answered.statusText,
      headers: Object.fromEntries(answered.headers),
      body,
    }
  })

  /** `notes` collects what the run's calls were told beside their results (execute's note). */
  const workspaceAnswer = Effect.fnUntraced(function* (
    op: WorkspaceOp,
    env: string | undefined,
    trace: string,
    notes: Set<string>,
  ) {
    const answered: Json = yield* Match.value(op).pipe(
      Match.discriminatorsExhaustive("op")({
        me: () =>
          Effect.map(
            remote(workspace().whoami(caller().workspaceName, caller().person)).pipe(asThrown),
            (me) => ({
              email: caller().user,
              name: me.person.name,
              groups: [...me.groups],
            }),
          ),
        fn: (call) => codeFn(call, env, trace, notes),
        data: (call) => codeData(call, env, trace),
        tool: (call) => codeTool(call, trace),
        search: ({ query }) =>
          Effect.map(
            Effect.flatMap(
              searchWords(query).length === 0
                ? workspace().recentApps(caller().person, CATALOG_APPS, caller().apps)
                : workspace().findApps(caller().person, query, CATALOG_APPS, "any", caller().apps),
              catalog,
            ),
            (entries) => {
              const words = searchWords(query)

              return entries
                .filter(
                  (e) =>
                    words.length === 0 ||
                    words.some((w) => `${e.path} ${e.about}`.toLowerCase().includes(w)),
                )
                .slice(0, 30)
            },
          ),
        describe: ({ path }) => codeDescribe(path, env),
        fetch: (call) => codeFetch(call, env, trace),
      }),
    )

    return answered
  })

  /**
   * The few apps best matching `query`, from the workspace's directory, each with its collections and functions: yours (you made it
   * or ran its functions) and the ones many people use first, among those that match as well.
   */

  const runtimeHandlers = {
    call_function: Effect.fn("tool.call_function")(function* (
      params: typeof CallFunction.parametersSchema.Type,
    ) {
      if (params.inputs === undefined) return yield* callAsAgent(params)

      if (params.input !== undefined || params.key !== undefined || params.as !== undefined)
        return yield* new Refused({
          message:
            "inputs runs the function once per input, all at the same moment: send inputs alone, without input, key or as",
        })

      return yield* callConcurrently({ ...params, inputs: params.inputs })
    }),

    function_runs: Effect.fn("tool.function_runs")(function* (
      params: typeof FunctionRuns.parametersSchema.Type,
    ) {
      const { target, me } = yield* appOf(params.app)

      yield* through(params.app, me, "inspect", undefined, "read its functions' runs")

      return {
        runs: yield* target.runs({
          fn: params.function,
          limit: params.limit ?? 20,
          failed: params.failed ?? false,
          trace: params.trace,
        }),
        trace: newTrace(),
      }
    }),

    webhook_secret: Effect.fn("tool.webhook_secret")(function* (
      params: typeof WebhookSecret.parametersSchema.Type,
    ) {
      const trace = newTrace()
      const { record, target, me } = yield* appOf(params.app)
      const env = yield* whereOf(params.app, record.id, params.preview)

      yield* through(params.app, me, "reach", env, "see or make its webhooks' secrets")

      const made = yield* remote(
        target.hookSecret(params.function, params.rotate ?? false, trace, env),
      )

      const base = `${hostOf(params.app)}${env === undefined ? "" : `/_preview/${encodeURIComponent(env)}`}/_hook/${params.function}`
      const shown = made.secret ?? "<the secret>"
      const header = made.header ?? ""
      const prefix = made.prefix ?? ""

      const { signing, test } = howSigned(made.verify, { header, prefix, base, shown })

      return {
        url: made.verify === "token" && made.secret !== null ? `${base}/${made.secret}` : base,
        verify: made.verify,
        header: made.header,
        secret: made.secret,
        made: made.at,
        signing:
          made.secret === null && made.at !== null
            ? `${signing} The secret was shown when it was made (${made.at}) and isn't shown again: rotate: true makes a new one.`
            : signing,
        test,
        trace,
      }
    }),

    webhook_test: Effect.fn("tool.webhook_test")(function* (
      params: typeof WebhookTest.parametersSchema.Type,
    ) {
      const trace = newTrace()
      const { record, target, me } = yield* appOf(params.app)
      const env = yield* whereOf(params.app, record.id, params.preview)

      yield* through(params.app, me, "change", env, "send its webhooks test deliveries")

      const got = yield* target.hookTest(
        env,
        params.function,
        params.body,
        params.sign ?? "good",
        trace,
      )

      yield* wrote(env)

      if (!got.secretSet && (params.sign ?? "good") === "good" && got.status === 401) {
        return yield* new Refused({
          message: `the webhook ${params.function} has no secret yet${env === undefined ? "" : ` in preview ${env}`}, so its delivery was refused (401): webhook_secret({ app: "${params.app}", function: "${params.function}"${env === undefined ? "" : `, preview: "${env}"`} }) makes one`,
        })
      }

      return {
        status: got.status,
        body: got.body,
        run: got.run,
        replayed: got.replayed,
        sent: got.sent,
        trace,
      }
    }),

    execute: Effect.fn("tool.execute")(function* (params: typeof Execute.parametersSchema.Type) {
      const trace = newTrace()
      const env = yield* envOf(params.preview)

      yield* env === undefined
        ? atLevel("live", "run code on live apps")
        : atLevel("draft", "run code in a preview environment")

      const notes = new Set<string>()

      const ran = yield* runCode({
        code: params.code,
        input: params.input ?? null,
        answer: (op) => workspaceAnswer(op, env, trace, notes),
        owner: { workspace: caller().workspace, person: caller().person },
      })

      if (env !== undefined) yield* wrote(env)

      const note = [...(ran.note === null ? [] : [ran.note]), ...notes].join(" ")

      return { ...ran, note: note === "" ? null : note, trace }
    }),

    preview_side_effects: Effect.fn("tool.preview_side_effects")(function* ({
      env,
      send,
    }: typeof PreviewSideEffects.parametersSchema.Type) {
      const trace = newTrace()

      yield* atLevel("live", `let preview environment ${env}'s functions send for real`)
      const problem = envNameProblem(env)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      const found = yield* workspace().environment(env)

      if (found === null) return yield* yield* noEnvironment(env)

      const appStandings = yield* Effect.forEach(found.apps, (app) =>
        Effect.map(workspace().appStanding(app, caller().person, caller().apps), (standing) => ({
          app,
          owner: standing?.record.owner,
          visible: standing !== null && standing.reached && standing.standing !== "none",
          standing,
        })),
      )

      if (!appStandings.some((a) => a.visible)) return yield* yield* noEnvironment(env)

      const outside = yield* outsideOf(found.apps)

      if (outside !== undefined) {
        const match = appStandings.find((a) => a.app === outside)?.standing

        return yield* match !== null && match !== undefined && match.standing !== "none"
          ? outsideApps(outside)
          : new Refused({
              message: `preview environment "${env}" holds another app outside this agent's allowed apps`,
            })
      }

      const otherEntries = appStandings.filter(
        (
          o,
        ): o is {
          readonly app: string
          readonly owner: string
          readonly visible: boolean
          readonly standing: NonNullable<typeof o.standing>
        } => o.owner !== undefined && o.owner !== caller().user,
      )

      const visibleOthers = [...new Set(otherEntries.filter((o) => o.visible).map((o) => o.owner))]

      const me =
        otherEntries.length === 0
          ? undefined
          : yield* remote(workspace().whoami(caller().workspaceName, caller().person))

      if (me !== undefined && me.person.role !== "admin") {
        const whoElse =
          visibleOthers.length > 0
            ? `${visibleOthers.join(", ")} ${visibleOthers.length === 1 ? "owns" : "own"} apps in it too`
            : "another member owns apps in it too"

        yield* new Refused({
          message: `only a workspace admin (${me.admins.join(", ")}), or a person who owns every app in preview environment "${env}", may let its functions send for real, and ${whoElse}: ask an admin`,
        })
      }

      yield* workspace().setPreviewLive(env, send, caller().user)

      return {
        env,
        send,
        note: send
          ? `Functions in preview ${env} now send POSTs and connection tools that change things for real, on the real servers (set by ${caller().user}), until another app joins it (then they're previewed again) or it expires. Tell the person you work for; send: false goes back to previewing them.`
          : `Functions in preview ${env} preview what changes things outside: it's checked and logged, and answered { previewed: true }, not sent.`,
        trace,
      }
    }),

    app_logs: Effect.fn("tool.app_logs")(function* ({
      app,
      trace,
      limit,
    }: typeof AppLogs.parametersSchema.Type) {
      const { target, me } = yield* appOf(app)

      yield* through(app, me, "inspect", undefined, "read its logs")

      return {
        lines: yield* target.logs(trace, limit ?? 100),
        trace: newTrace(),
      }
    }),
  }

  return {
    callConcurrently,
    workspaceAnswer,
    runtimeHandlers,
  }
}
