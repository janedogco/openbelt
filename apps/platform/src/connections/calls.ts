import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { decide, isRead, shownDecision, type Policy } from "./access.ts"
import { openConnectionsAppCalls } from "./calls-app.ts"
import { connectionLabel } from "./labels.ts"
import {
  type ConnectionGrant,
  grantAllows,
  grantRefusal,
  Refused,
  type Json,
  type Person,
  type RunsAs,
} from "@openbelt/model"
import { callApi, decodeBinding, inputProblem } from "./apis.ts"
import { checkConnectionRate } from "../lib/rate.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import type { UpstreamCallHooks } from "./upstream.ts"
import type { ConnectionsBase } from "./context.ts"
import {
  apiOf,
  limitsOf,
  rateRefusalMessage,
  settingsUrl,
  splitTool,
  viewerTools,
  type Called,
  type CallingApp,
  type ConnectionRow,
  type Directory,
  type FunctionRunner,
  type SendFailure,
  type Who,
} from "./shared.ts"

export const openConnectionsCalls = (base: ConnectionsBase) => {
  const {
    workspaceId,
    storage,
    upstream,
    reach,
    rows,
    connectionRow,
    policyOf,
    factsOf,
    upstreamFor,
    recordCall,
  } = base

  const judge = Effect.fnUntraced(function* (
    qualified: string,
    person: Person,
    as: "workspace" | "me" | undefined,
    directory: Directory,
    origin: string,
    policy?: Policy,
  ) {
    const split = splitTool(qualified)

    if (split === undefined) {
      return yield* new Refused({
        message: `name a tool as <connection>.<tool>, like "deepwiki.ask_wiki_question": "${qualified.slice(0, 100)}" has no dot. The connections tool lists them.`,
      })
    }

    const [name, tool] = split
    const row = yield* connectionRow(name, person.role)
    const { facts } = yield* factsOf(row, person, directory, origin, policy)
    const decision = decide(facts, tool, as)

    return { row, tool, decision, facts, shown: shownDecision(decision) }
  })

  const send = Effect.fnUntraced(function* (
    row: ConnectionRow,
    runsAs: RunsAs,
    who: string,
    tool: string,
    input: Json,
    origin: string,
    hooks?: UpstreamCallHooks,
  ) {
    const owners: Readonly<Record<RunsAs, string | undefined>> = {
      workspace: "workspace",
      me: who,
      none: undefined,
    }

    const owner = owners[runsAs]

    const reached = upstreamFor(row, owner, owner ?? `none:${who}`, origin, tool)

    const api = apiOf(row)

    const [bound] =
      api === undefined
        ? []
        : yield* rows<{ binding: string | null }>(
            "SELECT binding FROM connection_tools WHERE connection = ? AND name = ?",
            row.name,
            tool,
          )

    const binding =
      bound === undefined || bound.binding === null
        ? undefined
        : Option.getOrUndefined(decodeBinding(bound.binding))

    const misfit =
      api === undefined
        ? undefined
        : binding === undefined
          ? `${row.name} has no request kept for ${tool}: an admin refreshes it (bun run workspace connections refresh ${row.name})`
          : inputProblem(row.name, tool, binding, input)

    if (misfit !== undefined) {
      const failure: SendFailure = { refusal: new Refused({ message: misfit }), own: true }

      return yield* Effect.fail(failure)
    }

    const sent = yield* Effect.result(
      Effect.flatMap(reached.upstream, (to) =>
        api === undefined || binding === undefined
          ? upstream.callTool(to, tool, input, hooks)
          : Effect.gen(function* () {
              return yield* callApi(
                row.name,
                tool,
                row.url,
                api.auth,
                binding,
                input,
                to.credential,
                reach,
                api.headers,
              )
            }),
      ),
    )

    if (Result.isSuccess(sent)) return sent.success

    const failure: SendFailure = { refusal: sent.failure, own: reached.own() === sent.failure }

    return yield* Effect.fail(failure)
  })

  const { consentOf, consentedFor, judgeApp, callForApp, listForApp } = openConnectionsAppCalls(
    base,
    send,
  )

  const call = Effect.fnUntraced(function* (
    person: Person,
    qualified: string,
    input: Json,
    as: "workspace" | "me" | undefined,
    trace: string,
    directory: Directory,
    origin: string,
    grant: ConnectionGrant | "off",
    hooks?: UpstreamCallHooks,
  ) {
    const at = new Date().toISOString()
    const started = Date.now()
    const [name, tool] = splitTool(qualified) ?? [qualified, ""]

    const finish = Effect.fnUntraced(function* (called: Called, runsAs: string) {
      const why = called.kind === "not_run" ? called.message : ""

      yield* recordCall({
        at,
        trace,
        person: person.email,
        runs_as: runsAs,
        connection: name,
        tool,
        outcome: called.outcome,
        ms: called.ms,
        why,
        app: "",
      })
      yield* Effect.logInfo(
        `connection ${qualified} ${called.outcome} in ${called.ms}ms: ${person.email} as ${runsAs}${why === "" ? "" : `: ${why.slice(0, 200)}`}`,
      ).pipe(Effect.annotateLogs({ trace }))

      return called
    })

    const evaluateCall = Effect.fnUntraced(function* (currentPerson: Person) {
      const judged = yield* Effect.result(judge(qualified, currentPerson, as, directory, origin))

      if (Result.isFailure(judged))
        return {
          ok: false as const,
          refused: yield* finish(
            {
              kind: "not_run",
              outcome: "refused",
              message: judged.failure.message,
              connect: judged.failure.connect,
              ms: Date.now() - started,
            },
            "-",
          ),
        }

      const { row, decision, facts } = judged.success

      // The calling sign-in's own grant on this connection (an agent's Connections pages), once its person's levels allow the call.
      if (decision.allowed && !grantAllows(grant, tool, isRead(facts, tool)))
        return {
          ok: false as const,
          refused: yield* finish(
            {
              kind: "not_run",
              outcome: "refused",
              message: grantRefusal(grant, connectionLabel(name), tool, currentPerson.email),
              connect: undefined,
              ms: Date.now() - started,
            },
            "-",
          ),
        }

      if (!decision.allowed)
        return {
          ok: false as const,
          refused: yield* finish(
            {
              kind: "not_run",
              outcome: "refused",
              message: decision.message,
              connect: decision.connect,
              ms: Date.now() - started,
            },
            "-",
          ),
        }

      return { ok: true as const, row, decision, facts }
    })

    const initial = yield* evaluateCall(person)

    if (!initial.ok) return initial.refused

    let active = initial

    if (platformPlugins.hooks.count("connection.call.before") > 0) {
      const beforeCall = yield* platformPlugins.hooks.triggerAway("connection.call.before", {
        workspaceId,
        connection: active.row.name,
        tool,
        input,
        caller: person.email,
        runsAs: active.decision.runsAs,
      })

      if (beforeCall.denyReason !== undefined)
        return yield* finish(
          {
            kind: "not_run",
            outcome: "refused",
            message: beforeCall.denyReason,
            connect: undefined,
            ms: Date.now() - started,
          },
          active.decision.runsAs,
        )

      const freshPerson = yield* Effect.result(directory.find(person.id))

      if (Result.isFailure(freshPerson))
        return yield* finish(
          {
            kind: "not_run",
            outcome: "refused",
            message: freshPerson.failure.message,
            connect: undefined,
            ms: Date.now() - started,
          },
          "-",
        )

      const rechecked = yield* evaluateCall(freshPerson.success)

      if (!rechecked.ok) return rechecked.refused

      active = rechecked
    }

    const { row, decision, facts } = active
    const lim = limitsOf(row)

    const over =
      lim === undefined
        ? undefined
        : checkConnectionRate(storage, row.name, person.id, lim, isRead(facts, tool))

    if (over !== undefined)
      return yield* finish(
        {
          kind: "not_run",
          outcome: "refused",
          message: rateRefusalMessage(row.name, over),
          connect: undefined,
          ms: Date.now() - started,
        },
        decision.runsAs,
      )

    const sent = yield* Effect.result(
      send(row, decision.runsAs, person.id, tool, input, origin, hooks),
    )

    const ms = Date.now() - started

    if (Result.isFailure(sent))
      return yield* finish(
        {
          kind: "not_run",
          outcome: sent.failure.own ? "refused" : "failed",
          message: sent.failure.refusal.message,
          connect: sent.failure.refusal.connect,
          ms,
        },
        decision.runsAs,
      )

    const result = sent.success

    return yield* finish(
      {
        kind: "ran",
        outcome: result.isError === true ? "tool_error" : "ok",
        result,
        runsAs: decision.runsAs,
        ms,
      },
      decision.runsAs,
    )
  })

  const callForFunction = Effect.fnUntraced(function* (
    runner: FunctionRunner,
    via: string,
    app: CallingApp,
    connection: string,
    tool: string,
    input: Json,
    as: "workspace" | "me" | undefined,
    trace: string,
    directory: Directory,
    origin: string,
    options: {
      readonly preview: { readonly env: string; readonly live: boolean } | null
    },
  ) {
    const at = new Date().toISOString()
    const started = Date.now()
    const qualified = `${connection}.${tool}`

    const nobody = (email: string): Who => ({
      id: `nobody:${via}`,
      email,
      name: "",
      groups: [],
      role: "member",
    })

    const { shown, running } = Match.value(runner).pipe(
      Match.discriminatorsExhaustive("kind")({
        person: ({ person, present }) => ({
          shown: person.email,
          running: present
            ? `as ${person.email} (via ${via})`
            : `for ${person.email} (via ${via}), with the workspace's token only`,
        }),
        owner_schedule: ({ person }) => ({
          shown: person.email,
          running: `as ${person.email} via owner-authorized schedule (${via})`,
        }),
        test: ({ person, test }) => ({
          shown: person.email,
          running: `for test person ${test}, judged as ${person.email} who ran the check, with the workspace's token only`,
        }),
        nobody: ({ owner }) => ({
          shown: `a ${via} run (no person)`,
          running: `with no person (via ${via}), held to everyone's level and its owner ${owner.email}'s, with the workspace's token only`,
        }),
        signed_out: () => ({
          shown: "nobody signed in",
          running: `with nobody signed in (via ${via})`,
        }),
      }),
    )

    const what = `${app.name}'s function${app.env === undefined ? "" : ` in preview ${app.env}`}, ${running}`

    type FnCalled =
      | (Extract<Called, { readonly kind: "ran" }> & { readonly readOnly: boolean })
      | {
          readonly kind: "previewed"
          readonly tool: string
          readonly input: Json
          readonly message: string
          readonly ms: number
        }
      | { readonly kind: "refused"; readonly message: string; readonly ms: number }
      | {
          readonly kind: "failed"
          readonly message: string
          readonly ms: number
          readonly readOnly: boolean
        }

    const finish = Effect.fnUntraced(function* (called: FnCalled, runsAs: string) {
      const { outcome, why } = Match.value(called).pipe(
        Match.discriminatorsExhaustive("kind")({
          ran: (ran) => ({ outcome: ran.outcome, why: "" }),
          previewed: () => ({ outcome: "ok" as const, why: "previewed" }),
          refused: (refused) => ({ outcome: refused.kind, why: refused.message }),
          failed: (failed) => ({ outcome: failed.kind, why: failed.message }),
        }),
      )

      yield* recordCall({
        at,
        trace,
        person: shown,
        runs_as: runsAs,
        connection,
        tool,
        outcome,
        ms: called.ms,
        why,
        app: app.name,
      })

      return called
    })

    const refuse = (message: string) =>
      finish(
        {
          kind: "refused",
          message: `${qualified} from ${what}: ${message}`,
          ms: Date.now() - started,
        },
        "-",
      )

    const whoOfRunner = (current: FunctionRunner): Who =>
      Match.value(current).pipe(
        Match.discriminatorsExhaustive("kind")({
          person: ({ person }) => person,
          owner_schedule: ({ person }) => person,
          test: ({ person }) => person,
          nobody: ({ owner }) => owner,
          signed_out: () => nobody("nobody signed in"),
        }),
      )

    const refreshRunner = (current: FunctionRunner) =>
      Match.value(current).pipe(
        Match.discriminatorsExhaustive("kind")({
          person: (r) =>
            Effect.map(directory.find(r.person.id), (fresh): FunctionRunner => ({
              ...r,
              person: fresh,
            })),
          owner_schedule: (r) =>
            Effect.flatMap(r.reverify(), (verified) =>
              verified.ok
                ? Effect.succeed<FunctionRunner>({
                    ...r,
                    person: verified.person,
                    allowedTools: verified.tools,
                  })
                : Effect.fail(new Refused({ message: verified.reason })),
            ),
          test: (r) =>
            Effect.map(directory.find(r.person.id), (fresh): FunctionRunner => ({
              ...r,
              person: fresh,
            })),
          nobody: (r) =>
            Effect.map(directory.find(r.owner.id), (fresh): FunctionRunner => ({
              ...r,
              owner: fresh,
            })),
          signed_out: (r) => Effect.succeed<FunctionRunner>(r),
        }),
      )

    const evaluateFn = Effect.fnUntraced(function* (currentRunner: FunctionRunner) {
      const currentWho = whoOfRunner(currentRunner)
      const found = yield* Effect.result(connectionRow(connection, currentWho.role))

      if (Result.isFailure(found))
        return { ok: false as const, result: yield* refuse(found.failure.message) }

      const row = found.success
      const { facts } = yield* factsOf(row, currentWho, directory, origin)

      if (currentRunner.kind === "signed_out" && facts.credential !== "none") {
        return {
          ok: false as const,
          result: yield* refuse(
            `nobody is signed in on the page that ran it (or that started the run that booked it), and ${connection} runs with ${facts.credential === "person" ? "each person's own token" : `${connection}'s token`}, which only the workspace's people get. Open the page signed in (through the workspace's front door: Tailscale)`,
          ),
        }
      }

      if (currentRunner.kind === "owner_schedule") {
        if (via.startsWith("app:"))
          return {
            ok: false as const,
            result: yield* refuse("owner-authorized schedule authority cannot be used across apps"),
          }

        if (options.preview !== null)
          return {
            ok: false as const,
            result: yield* refuse("owner-authorized schedule authority cannot be used in previews"),
          }

        if (!currentRunner.allowedTools.includes(qualified))
          return {
            ok: false as const,
            result: yield* refuse(
              `${qualified} is not in this owner schedule's consented tool list (${currentRunner.allowedTools.join(", ") || "none"})`,
            ),
          }
      }

      const ownToken =
        (currentRunner.kind === "person" && currentRunner.present) ||
        currentRunner.kind === "owner_schedule"

      const admins =
        facts.admins.length === 0 ? "the workspace's admins" : facts.admins.join(" or ")

      const workspaceTokenToo = `ask ${admins} to set ${connection} up with a workspace token too`

      const noOwnToken = Match.value(currentRunner).pipe(
        Match.discriminatorsExhaustive("kind")({
          person: ({ person }) =>
            via.startsWith("app:")
              ? `this run was called from ${via.slice(4)}'s page, not ${app.name}'s own, and only ${app.name}'s own page (or ${person.email}'s agent) runs with ${person.email}'s own token: another app's code chose this call. Have ${person.email} make it from ${app.name}'s page, or ${workspaceTokenToo}`
              : `this ${via} run was started by ${person.email}, who needn't be there when it runs, so it never runs with their own token. Make the call while they're there (from ${app.name}'s page, or their agent's call_function), or ${workspaceTokenToo}`,
          owner_schedule: () => "",
          test: () =>
            "a check_app test person has none. Test this call live as yourself (call_function), or expect this refusal in the check",
          nobody: () =>
            `this run has no person, so it can't run as anyone. Make the call from a run a person makes while they're there (${app.name}'s page, or their agent's call_function), or ${workspaceTokenToo}`,
          signed_out: () => "nobody is signed in",
        }),
      )

      if (!ownToken && facts.credential === "person")
        return {
          ok: false as const,
          result: yield* refuse(`${connection} takes each person's own token, and ${noOwnToken}`),
        }

      if (!ownToken && as === "me")
        return {
          ok: false as const,
          result: yield* refuse(
            `as: "me" runs with the run's person's own token, and ${noOwnToken}. Leave as out (the workspace's token)`,
          ),
        }

      const readOnly = isRead(facts, tool)

      const chosen = !ownToken
        ? facts.credential === "none"
          ? undefined
          : "workspace"
        : (as ??
          (facts.credential === "both" && facts.workspaceToken && facts.person.ownToken
            ? "workspace"
            : undefined))

      const decision = decide(facts, tool, chosen)

      if (!decision.allowed) return { ok: false as const, result: yield* refuse(decision.message) }

      if (currentRunner.kind === "nobody") {
        const everyone = yield* factsOf(row, nobody("everyone"), directory, origin)
        const atEveryone = decide(everyone.facts, tool, chosen)

        if (!atEveryone.allowed)
          return { ok: false as const, result: yield* refuse(atEveryone.message) }
      }

      if (decision.runsAs === "me") {
        if (currentRunner.kind === "owner_schedule") {
          if (!currentRunner.allowedTools.includes(qualified))
            return {
              ok: false as const,
              result: yield* refuse(
                `${qualified} is not in this owner schedule's consented tool list`,
              ),
            }
        } else {
          if (currentRunner.kind !== "person")
            return yield* Effect.die("only a person's own run is decided as them")

          const asking = yield* Effect.result(directory.app(app.name, app.env))

          if (Result.isFailure(asking))
            return { ok: false as const, result: yield* refuse(asking.failure.message) }

          const consented = yield* consentedFor(
            { kind: "person", person: currentRunner.person },
            asking.success,
            connection,
          )

          if (!consented) {
            const granted = yield* consentOf(currentWho.id, app.id, connection)
            const wanted = viewerTools(asking.success.tools, connection)

            return {
              ok: false as const,
              result: yield* refuse(
                `it would run with ${currentWho.email}'s own ${connection} token, and they haven't allowed ${app.name} what it asks for there (${wanted.join(", ")}: "*" is every tool, which openbelt.json "uses" asks for)${granted === undefined ? "" : `, only ${granted.join(", ")}`}. ${currentWho.email} allows it on Connections: ${settingsUrl(origin, connection, app)}`,
              ),
            }
          }
        }
      }

      if (options.preview !== null && !options.preview.live && !readOnly) {
        return {
          ok: false as const,
          result: yield* finish(
            {
              kind: "previewed",
              tool: qualified,
              input,
              message: `not sent: this run is in preview environment ${options.preview.env}, and ${tool} isn't a read-only tool (the server doesn't mark it readOnlyHint), so it would change the real ${connection}. Live, it's sent (it would run as ${decision.runsAs}). To test the real call, test it live, or a person lets this environment's functions send for real (preview_side_effects).`,
              ms: Date.now() - started,
            },
            decision.runsAs,
          ),
        }
      }

      const session =
        currentRunner.kind === "person" ||
        currentRunner.kind === "owner_schedule" ||
        currentRunner.kind === "test"
          ? currentWho.id
          : `nobody:${via}`

      return { ok: true as const, row, decision, readOnly, session }
    })

    const initial = yield* evaluateFn(runner)

    if (!initial.ok) return initial.result

    let active = initial

    if (platformPlugins.hooks.count("connection.call.before") > 0) {
      const beforeCall = yield* platformPlugins.hooks.triggerAway("connection.call.before", {
        workspaceId,
        connection: active.row.name,
        tool,
        input,
        caller: shown,
        app: app.name,
        runsAs: active.decision.runsAs,
      })

      if (beforeCall.denyReason !== undefined) return yield* refuse(beforeCall.denyReason)

      const freshRunner = yield* Effect.result(refreshRunner(runner))

      if (Result.isFailure(freshRunner)) return yield* refuse(freshRunner.failure.message)

      const rechecked = yield* evaluateFn(freshRunner.success)

      if (!rechecked.ok) return rechecked.result

      active = rechecked
    }

    const { row, decision, readOnly, session } = active
    const lim = limitsOf(row)

    const over =
      lim === undefined ? undefined : checkConnectionRate(storage, row.name, session, lim, readOnly)

    if (over !== undefined) return yield* refuse(rateRefusalMessage(row.name, over))

    const sent = yield* Effect.result(send(row, decision.runsAs, session, tool, input, origin))
    const ms = Date.now() - started

    if (Result.isFailure(sent))
      return yield* finish(
        {
          kind: "failed",
          message: `${qualified}'s server didn't answer: ${sent.failure.refusal.message}`,
          ms,
          readOnly,
        },
        decision.runsAs,
      )

    const result = sent.success

    return yield* finish(
      {
        kind: "ran",
        outcome: result.isError === true ? "tool_error" : "ok",
        result,
        runsAs: decision.runsAs,
        ms,
        readOnly,
      },
      decision.runsAs,
    )
  })

  const onlyReads = Effect.fnUntraced(function* (qualified: string) {
    const [name = "", tool = ""] = splitTool(qualified) ?? []
    const [row] = yield* rows<ConnectionRow>("SELECT * FROM connections WHERE name = ?", name)

    if (row === undefined) return true

    const [listed] = yield* rows<{ read_only: number }>(
      "SELECT read_only FROM connection_tools WHERE connection = ? AND name = ?",
      name,
      tool,
    )

    return listed === undefined || listed.read_only === 1 || (yield* policyOf(row)).read.has(tool)
  })

  return {
    judge,
    judgeApp,
    consentOf,
    call,
    callForFunction,
    callForApp,
    onlyReads,
    listForApp,
  }
}

export type ConnectionsCalls = ReturnType<typeof openConnectionsCalls>
