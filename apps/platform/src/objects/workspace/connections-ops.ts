import * as Runtime from "@openbelt/runtime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { keepFields } from "../../connections/answers.ts"
import type { CallingApp, FunctionRunner, Listing } from "../../connections/index.ts"
import {
  type AppTools,
  type ConnectionGrant,
  type ErrorCode,
  type Json,
  type Person,
  privateApp,
  type RunAuthority,
  type Viewer,
  type WorkspaceName,
} from "@openbelt/model"
import { refusalOf } from "../../people/index.ts"
import { SignInReturn } from "../../connections/signins/index.ts"
import { textOf } from "../../connections/upstream.ts"
import { allowAfterSignIn, failed, RUNS_AS, type WorkspaceBase } from "./context.ts"

export type WorkspaceConnectionsDeps = {
  readonly verifyOwnerScheduleCall: (args: {
    readonly appId: string
    readonly scheduleFn: string
    readonly ownerPersonId: string
    readonly codeDigest: string
    readonly epoch: number
  }) => Effect.Effect<
    | {
        readonly ok: true
        readonly person: Person
        readonly tools: ReadonlyArray<string>
        readonly aiEnabled: boolean
        readonly aiFunctions: ReadonlyArray<string>
      }
    | { readonly ok: false; readonly reason: string },
    never,
    Runtime.HoldingTurn
  >
}

export const openWorkspaceConnections = (base: WorkspaceBase, deps: WorkspaceConnectionsDeps) => {
  const {
    kv,
    appDOs,
    app,
    standable,
    hiddenFrom,
    previewLive,
    connections,
    people,
    callingApp,
    directory,
    pageWho,
  } = base

  const mcps = Runtime.namespaceOf<{
    taskProgress: (taskId: string, status: string, promote?: boolean) => Effect.Effect<void>
  }>("McpDO")

  const activeTaskCalls = new Map<
    string,
    {
      readonly cancelSignal: Deferred.Deferred<void>
      readonly finished: Deferred.Deferred<void>
      cancelled: boolean
    }
  >()

  const toolOnlyReads = Effect.fn("WorkspaceDO.toolOnlyReads")(function* (qualified: string) {
    return yield* connections.onlyReads(qualified)
  })

  const functionTool = Effect.fn("WorkspaceDO.functionTool")(function* (
    name: string,
    env: string | undefined,
    authority: RunAuthority,
    via: string,
    connection: string,
    tool: string,
    input: Json,
    as: "workspace" | "me" | undefined,
    trace: string,
    origin: string,
  ) {
    const record = yield* app(name)

    if (record === null)
      return {
        ok: false as const,
        error: `there's no app "${name}" in this workspace`,
        sent: false,
      }

    const qualified = `${connection}.${tool}`

    const found = (email: string, why: string) =>
      Effect.mapError(
        directory.find(email),
        (e) => `${qualified}: ${why} ${email} isn't one of the workspace's people (${e.message})`,
      )

    const runner = yield* Effect.result(
      Match.value(authority).pipe(
        Match.discriminatorsExhaustive("kind")({
          person: (p) =>
            p.testFor === null
              ? Effect.map(found(p.email, "the run's person"), (person): FunctionRunner => ({
                  kind: "person",
                  person,
                  present: p.present,
                }))
              : Effect.map(
                  found(p.testFor, "the person who ran the check,"),
                  (person): FunctionRunner => ({ kind: "test", person, test: p.email }),
                ),
          signed_out: () => Effect.succeed<FunctionRunner>({ kind: "signed_out" }),
          public: () => Effect.succeed<FunctionRunner>({ kind: "signed_out" }),
          nobody: () =>
            Effect.map(
              found(
                record.owner,
                `a run no person started is held to its app's owner's level, and ${name}'s owner`,
              ),
              (owner): FunctionRunner => ({ kind: "nobody", owner }),
            ),
          owner_schedule: Effect.fnUntraced(function* (os) {
            if (env !== undefined)
              return yield* Effect.fail(
                `${qualified}: owner-authorized schedules cannot run in preview environments`,
              )

            if (via.startsWith("app:"))
              return yield* Effect.fail(
                `${qualified}: owner-authorized schedule authority cannot cross app boundaries`,
              )

            const verifyArgs = {
              appId: record.id,
              scheduleFn: os.scheduleFn,
              ownerPersonId: os.ownerPersonId,
              codeDigest: os.codeDigest,
              epoch: os.epoch,
            }

            const verified = yield* deps.verifyOwnerScheduleCall(verifyArgs)

            if (!verified.ok) return yield* Effect.fail(`${qualified}: ${verified.reason}`)

            return {
              kind: "owner_schedule",
              person: verified.person,
              allowedTools: verified.tools,
              reverify: () => deps.verifyOwnerScheduleCall(verifyArgs),
            } satisfies FunctionRunner
          }),
        }),
      ),
    )

    if (Result.isFailure(runner))
      return {
        ok: false as const,
        error: `${runner.failure}, so it can't act as them`,
        sent: false,
      }

    const calling: CallingApp = { id: record.id, name, tools: {}, env }

    const called = yield* connections
      .callForFunction(
        runner.success,
        via,
        calling,
        connection,
        tool,
        input,
        as,
        trace,
        directory,
        origin,
        { preview: env === undefined ? null : { env, live: previewLive(env) !== null } },
      )
      .pipe(Effect.annotateLogs({ trace }))

    if (called.kind === "previewed")
      return {
        ok: true as const,
        text: called.message,
        structured: {
          previewed: true,
          tool: called.tool,
          input: called.input,
          note: called.message,
        },
        isError: false,
        runsAs: "-",
        ms: called.ms,
        readOnly: false,
        previewed: true,
      }

    if (called.kind !== "ran")
      return {
        ok: false as const,
        error: called.message,
        sent: called.kind === "failed" && !called.readOnly,
      }

    return {
      ok: true as const,
      text: textOf(called.result),
      structured: called.result.structuredContent ?? null,
      isError: called.result.isError ?? false,
      runsAs: RUNS_AS[called.runsAs],
      ms: called.ms,
      readOnly: called.readOnly,
      previewed: false,
    }
  })

  const previewLiveMethod = (env: string) => Effect.sync(() => previewLive(env) !== null)

  const setPreviewLive = Effect.fn("WorkspaceDO.setPreviewLive")(function* (
    env: string,
    on: boolean,
    by: string,
  ) {
    if (on) kv.put(`preview-live:${env}`, { by, at: new Date().toISOString() })
    else kv.delete(`preview-live:${env}`)

    yield* Effect.logInfo(
      `preview environment ${env}: outside effects ${on ? "sent for real" : "previewed"}, set by ${by}`,
    )

    return previewLive(env)
  })

  const catalogFor = Effect.fn("WorkspaceDO.catalogFor")(function* (query: string, limit: number) {
    return yield* connections.notAdded(query, limit)
  })

  const connectionCount = Effect.fn("WorkspaceDO.connectionCount")(function* () {
    return yield* connections.count()
  })

  const findConnections = Effect.fn("WorkspaceDO.findConnections")(function* (
    person: string,
    origin: string,
    query: string,
    limit: number,
  ) {
    return yield* connections.find(yield* people.find(person), directory, origin, query, limit)
  })

  const connectionsMethod = Effect.fn("WorkspaceDO.connections")(function* (
    person: string,
    origin: string,
    only: string | undefined,
    listing?: Listing,
  ) {
    return yield* connections.view(yield* people.find(person), directory, origin, only, listing)
  })

  const connectionSkills = Effect.fn("WorkspaceDO.connectionSkills")(function* (
    person: string,
    origin: string,
  ) {
    return yield* connections.skillsFor(yield* people.find(person), directory, origin)
  })

  const connectionSkillRead = Effect.fn("WorkspaceDO.connectionSkillRead")(function* (
    person: string,
    origin: string,
    uri: string,
  ) {
    return yield* connections.skillRead(yield* people.find(person), directory, origin, uri)
  })

  const connectionCall = Effect.fn("WorkspaceDO.connectionCall")(function* (
    person: string,
    tool: string,
    input: Json,
    as: "workspace" | "me" | undefined,
    trace: string,
    origin: string,
    grant: ConnectionGrant | "off",
    task?: { readonly id: string; readonly mcpActor: string },
  ) {
    const found = yield* people.find(person).pipe(Effect.orDie)

    if (task === undefined) {
      return yield* connections
        .call(found, tool, input, as, trace, directory, origin, grant)
        .pipe(Effect.annotateLogs({ trace }))
    }

    const callState = {
      cancelSignal: Deferred.makeUnsafe<void>(),
      finished: Deferred.makeUnsafe<void>(),
      cancelled: false,
    }

    activeTaskCalls.set(task.id, callState)

    const notify = (status: string, promote: boolean) =>
      Runtime.tell(
        mcps.getByName(task.mcpActor).taskProgress(task.id, status, promote).pipe(Effect.ignore),
      )

    return yield* connections
      .call(found, tool, input, as, trace, directory, origin, grant, {
        onTaskStarted: (status) => notify(status, true),
        onProgress: (status) => notify(status, false),
        cancelSignal: callState.cancelSignal,
        isCancelled: () => callState.cancelled,
      })
      .pipe(
        Effect.annotateLogs({ trace }),
        Effect.ensuring(
          Effect.sync(() => {
            activeTaskCalls.delete(task.id)
            Deferred.doneUnsafe(callState.finished, Exit.void)
          }),
        ),
      )
  })

  const connectionCallCancel = Effect.fn("WorkspaceDO.connectionCallCancel")(function* (
    taskId: string,
  ) {
    const callState = activeTaskCalls.get(taskId)

    if (callState === undefined) return

    callState.cancelled = true
    Deferred.doneUnsafe(callState.cancelSignal, Exit.void)

    yield* Runtime.holdingTimeout(Duration.seconds(5))(
      Runtime.idle(Deferred.await(callState.finished)),
    )
  })

  const pageTools = Effect.fn("WorkspaceDO.pageTools")(function* (
    workspace: WorkspaceName,
    name: string,
    env: string | undefined,
    viewer: Viewer | null,
    test: string | null,
    checkedBy: string | null,
    call: {
      readonly tool: string
      readonly input: Json
      readonly fields: ReadonlyArray<string> | undefined
    } | null,
    trace: string,
    origin: string,
    readonly: boolean,
  ) {
    const answer = (status: number, body: Readonly<Record<string, Json>>) => ({
      status,
      body: { ...body, trace },
    })

    const fail = (status: number, code: ErrorCode, error: string, fix: string) =>
      answer(status, { error, code, fix })

    const who = yield* pageWho(viewer, test, checkedBy)

    if (who.kind === "refused")
      return fail(
        403,
        "not_member",
        refusalOf(workspace, who.admission) ?? "",
        "Ask the workspace's admins to let you in",
      )

    const hidden =
      who.kind === "person"
        ? who.person !== null && (yield* hiddenFrom(name, who.person))
        : checkedBy === null && (yield* standable(name))?.view === "private"

    if (hidden)
      return fail(403, "private", privateApp(name, workspace), "Ask its owner to share it")

    const found = yield* Effect.result(callingApp(name, env))

    if (Result.isFailure(found))
      return fail(404, "missing", found.failure.message, "Deploy the app first")

    const calling = found.success
    const record = appDOs.getByName(calling.id)

    if (call === null) {
      const tools = yield* connections.listForApp(who, calling, directory, origin)

      return answer(200, { tools })
    }

    if (readonly && !(yield* connections.onlyReads(call.tool)))
      return fail(
        423,
        "check_readonly",
        `check_app is read-only (readonly: true), and ${call.tool} changes things (it isn't a read-only tool), so it wasn't sent`,
        "To check a call that changes things, run check_app with readonly: false, or in a preview environment",
      )

    if (
      env !== undefined &&
      previewLive(env) === null &&
      !(yield* connections.onlyReads(call.tool))
    )
      return fail(
        403,
        "not_allowed",
        `not sent: this page is in preview environment "${env}", and ${call.tool} isn't a read-only tool, so it would change the real service. Enable preview_side_effects for "${env}" to send mutating calls from this preview`,
        `Enable preview_side_effects({ env: "${env}", send: true }) or test live`,
      )

    const called = yield* connections
      .callForApp(who, calling, call.tool, call.input, trace, directory, origin)
      .pipe(Effect.annotateLogs({ trace }))

    const by = Match.value(who).pipe(
      Match.discriminatorsExhaustive("kind")({
        person: (p) => p.person.email,
        test_person: (t) => `${t.email} (a test person)`,
        signed_out: () => "a signed-out visitor",
      }),
    )

    if (called.kind === "refused") {
      yield* record.note(
        "warn",
        trace,
        `tools.call ${call.tool} refused for ${by} (${called.setting}): ${called.message}`,
      )

      const refusal = {
        error: called.message,
        code: called.code,
        fix: called.fix,
        setting: called.setting,
        tool: call.tool,
      }

      return answer(403, called.url === undefined ? refusal : { ...refusal, url: called.url })
    }

    if (called.kind === "failed") {
      yield* record.note(
        "error",
        trace,
        `tools.call ${call.tool} failed for ${by} after ${called.ms}ms: ${called.message}`,
      )

      return fail(
        502,
        "upstream_failed",
        `${call.tool}'s server didn't answer: ${called.message}`,
        "Try again; if it keeps failing, the connection's server may be down (the workspace's admins can check)",
      )
    }

    const runsAs = RUNS_AS[called.runsAs]

    yield* record.note(
      called.outcome === "ok" ? "info" : "warn",
      trace,
      `tools.call ${call.tool} ${called.outcome} in ${called.ms}ms for ${by}, with ${runsAs}${call.fields === undefined ? "" : `, fields ${call.fields.join(", ").slice(0, 200)}`}`,
    )

    const result = keepFields(called.result, call.fields)

    return answer(200, {
      tool: call.tool,
      outcome: called.outcome,
      runsAs: called.runsAs,
      ms: called.ms,
      content: result.content,
      structuredContent: result.structuredContent ?? null,
      isError: result.isError ?? false,
      text: textOf(result),
    })
  })

  const connectionIcon = Effect.fn("WorkspaceDO.connectionIcon")(function* (
    viewer: Viewer | null,
    connection: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    return who.kind === "person" ? yield* connections.icon(connection) : undefined
  })

  const clientDocumented = Effect.fn("WorkspaceDO.clientDocumented")(function* (
    origin: string,
    registration: string,
  ) {
    return yield* connections.documents(origin, registration)
  })

  const signInReturned = Effect.fn("WorkspaceDO.signInReturned")(function* (
    workspace: WorkspaceName,
    viewer: Viewer | null,
    query: Readonly<Record<string, string>>,
    trace: string,
    origin: string,
    arrived: string,
  ) {
    const who = yield* pageWho(viewer, null, null)

    if (who.kind !== "person")
      return failed(
        `nobody is signed in to ${workspace} here, so there's no one to connect it for: open the sign-in link in a browser signed in to the workspace`,
      )

    const answer = Schema.decodeUnknownOption(SignInReturn)(query)

    if (Option.isNone(answer))
      return failed(
        "this isn't a sign-in coming back from a connection's server (it has no state): start with Connect on Connections",
      )

    const done = yield* Effect.result(
      connections
        .finishSignIn(who.person, answer.value, origin, arrived)
        .pipe(Effect.annotateLogs({ trace })),
    )

    if (Result.isFailure(done)) {
      yield* Effect.logInfo(
        `${who.person.email}: a sign-in didn't finish: ${done.failure.message}`,
      ).pipe(Effect.annotateLogs({ trace, workspace }))

      return failed(done.failure.message)
    }

    const { connection, back } = done.success
    const then = allowAfterSignIn(back, connection)

    if (then === undefined)
      return {
        ok: true as const,
        connection,
        back,
        allowed: false,
        message: done.success.message,
      }

    const allowed = yield* Effect.result(
      Effect.gen(function* () {
        const calling = yield* callingApp(then.app, then.env)
        const granted = yield* connections.grant(who.person, calling, connection, then.tools)
        const line = `allowed ${calling.name} to use their ${connection} token for ${granted.join(", ")}`

        yield* Effect.logInfo(`${workspace}: ${who.person.email} ${line} (settings)`).pipe(
          Effect.annotateLogs({ trace, workspace }),
        )
        yield* appDOs.getByName(calling.id).note("info", trace, `${who.person.email} ${line}`)
      }),
    )

    if (Result.isFailure(allowed))
      yield* Effect.logInfo(
        `${who.person.email}: connected ${connection}, but ${then.app} wasn't allowed: ${allowed.failure.message}`,
      ).pipe(Effect.annotateLogs({ trace, workspace }))

    const left = new URL(back, origin)

    left.searchParams.delete("next")
    left.searchParams.delete("tools")

    return {
      ok: true as const,
      connection,
      back: `${left.pathname}${left.search}`,
      allowed: Result.isSuccess(allowed),
      message: done.success.message,
    }
  })

  const toolWarnings = Effect.fn("WorkspaceDO.toolWarnings")(function* (tools: AppTools) {
    return yield* connections.warnings(tools)
  })

  return {
    toolOnlyReads,
    functionTool,
    previewLiveMethod,
    setPreviewLive,
    catalogFor,
    connectionCount,
    findConnections,
    connectionsMethod,
    connectionSkills,
    connectionSkillRead,
    connectionCall,
    connectionCallCancel,
    pageTools,
    connectionIcon,
    clientDocumented,
    signInReturned,
    toolWarnings,
  }
}
