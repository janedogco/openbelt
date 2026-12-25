import { widgetWarnings } from "../../lib/widget.ts"
import { unreadNote } from "@openbelt/model/contracts"
import { FUNCTION_LIMITS } from "../app/functions.ts"
import {
  AppName,
  envNameProblem,
  FunctionName,
  type Json,
  LogLine,
  Refused,
  RunView,
} from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { DIDNT_RUN, runFailed } from "../../activity/tool-calls.ts"
import { type McpContext } from "./context.ts"
import { envOf, howSigned, newTrace, Preview, remote, Traced } from "./remote.ts"
import { openWorkspaceAnswer } from "./tools-execute.ts"
import { Tool } from "effect/ai"
import * as Effect from "effect/Effect"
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
        'Its input, any JSON value (default null, or {} when its schema takes an object with nothing required), as its openbelt.json line describes. With as "schedule": default the schedule\'s input; "webhook": the delivery\'s body (the function gets { body, headers, raw }; a "callback" webhook\'s key comes only through a link, so test one with webhook_test and key); "data": { collection, id } (the change is made from the document as it is now; op, doc, before to set them)',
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
    warnings: Schema.optionalKey(Schema.Array(Schema.String)),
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
    "An app's function runs, newest first, whatever started them (page, app:<name>, agent, schedule, webhook, data, later): who, version, input, attempts, writes, outcome, error kind and message, the last console lines and the trace for app_logs. Use it to see that a schedule, webhook or trigger ran and what it did.",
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
    'A webhook\'s URL and secret (openbelt.json "webhooks", once deployed), how a delivery is signed, and a curl that sends a signed test one (webhook_test does it for you). The secret is made the first time you ask and shown only then: give it to the sender, never put it in a page or the app\'s files. rotate: true makes a new one; the old one stops at once. A webhook whose openbelt.json entry names "secret" (Stripe: {"verify": "stripe", "secret": "STRIPE_WHSEC"}) is checked with that app secret instead, which a person pastes from the sender through set_secret. preview: "<env>" gives that environment\'s own URL and secret (a preview\'s never works on live). Only the app\'s owner or a workspace admin.',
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
    'Send a webhook a test delivery exactly as an outside sender would, through the same signature checks and run (no shell needed): sign: "good" signs body with the webhook\'s secret, "bad" with a wrong one, "none" sends no signature; a "callback" webhook gets a signed link made as ctx.webhooks.url would, carrying key. The reply is the status (200, or 401 before any code runs) and body the sender would get, and the run\'s id for function_runs (a refused delivery is no run: app_info\'s webhooks counts it). preview: "<env>" delivers to the webhook there (its own secret, that environment\'s data). Only the app\'s owner or a workspace admin, live or in a preview.',
  parameters: Schema.Struct({
    app: AppName,
    function: FunctionName,
    body: Schema.Json.annotate({ description: "The delivery's JSON body" }),
    sign: Schema.optionalKey(Schema.Literals(["good", "bad", "none"])).annotate({
      description: "Default good",
    }),
    key: Schema.optionalKey(Schema.String).annotate({
      description:
        'For a "verify": "callback" webhook: the key its link carries, as ctx.webhooks.url\'s key (the function gets it as input.key). The test makes the signed link itself; sign "bad" breaks its signature, "none" sends no link',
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
    readonly: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "true: the code may only read. Each write is refused before it is sent (423 check_readonly): a data write, a function's write (the function still runs and reads), a connection tool not marked read-only, a fetch other than GET or HEAD. To look into a live app's data safely",
    }),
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

export const decodeExecute = Schema.decodeUnknownEffect(Execute.parametersSchema)

export const encodeExecute = Schema.encodeSync(Execute.successSchema)

export const decodeCallFunction = Schema.decodeUnknownEffect(CallFunction.parametersSchema)

export const encodeCallFunction = Schema.encodeSync(CallFunction.successSchema)

export const openRuntimeToolHandlers = (ctx: McpContext) => {
  const {
    runCode,
    caller,
    atLevel,
    workspace,
    outsideApps,
    outsideOf,
    hostOf,
    through,
    appOf,
    noEnvironment,
    whereOf,
    noteUse,
    wrote,
  } = ctx

  const workspaceAnswer = openWorkspaceAnswer(ctx)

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

    const warnings = params.function === "widget" ? widgetWarnings(params.app, ran.result) : []

    const validation = warnings.length === 0 ? {} : { warnings }

    const answer = {
      ...validation,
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

    const warnings =
      params.function === "widget"
        ? ran.flatMap((r, i) =>
            r.ok
              ? widgetWarnings(params.app, r.result).map((message) => `inputs[${i}] ${message}`)
              : [],
          )
        : []

    const validation = warnings.length === 0 ? {} : { warnings }

    const answer = {
      ...validation,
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

      const kept =
        made.named !== null
          ? `${signing} The secret is the sender's own, kept in the app secret ${made.named}: ${made.at === null ? `it isn't set yet, so every delivery is a 401 until set_secret({ app: "${params.app}", name: "${made.named}" }) gives the link where a person pastes it (Stripe: the endpoint's signing secret, whsec_…)` : `set ${made.at}; set_secret replaces it`}. rotate does nothing here.`
          : made.secret === null && made.at !== null
            ? `${signing} The secret was shown when it was made (${made.at}) and isn't shown again: rotate: true makes a new one.`
            : signing

      return {
        url: made.verify === "token" && made.secret !== null ? `${base}/${made.secret}` : base,
        verify: made.verify,
        header: made.header,
        secret: made.secret,
        made: made.at,
        signing: kept,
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
        params.key,
      )

      yield* wrote(env)

      if (!got.secretSet && (params.sign ?? "good") === "good" && got.status === 401) {
        return yield* new Refused({
          message:
            got.named === null
              ? `the webhook ${params.function} has no secret yet${env === undefined ? "" : ` in preview ${env}`}, so its delivery was refused (401): webhook_secret({ app: "${params.app}", function: "${params.function}"${env === undefined ? "" : `, preview: "${env}"`} }) makes one`
              : `the webhook ${params.function} is checked with the app secret ${got.named}, which isn't set yet, so its delivery was refused (401): set_secret({ app: "${params.app}", name: "${got.named}" }) gives the link where a person pastes the signing secret the sender made`,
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
        answer: (op) => workspaceAnswer(op, env, trace, notes, params.readonly === true),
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
