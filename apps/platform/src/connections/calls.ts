import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import {
  decide,
  decideForApp,
  isRead,
  NO_OWN,
  shownDecision,
  type Facts,
  type Policy,
} from "./access.ts"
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
import type { UpstreamCallHooks } from "./upstream.ts"
import type { ConnectionsBase } from "./context.ts"
import {
  apiOf,
  decodeJson,
  decodeNames,
  firstLine,
  limitsOf,
  rateRefusalMessage,
  refusalFor,
  settingsUrl,
  shownRefusal,
  splitTool,
  viewerTools,
  whoOf,
  type AppCalled,
  type Called,
  type CallingApp,
  type ConnectionRow,
  type Directory,
  type FunctionRunner,
  type PageWho,
  type SendFailure,
  type Who,
} from "./shared.ts"

export const openConnectionsCalls = (base: ConnectionsBase) => {
  const {
    storage,
    sql,
    upstream,
    reach,
    rows,
    connectionRow,
    toolsOf,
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

  const consentOf = Effect.fnUntraced(function* (person: string, app: string, connection: string) {
    const [row] = yield* rows<{ tools: string }>(
      "SELECT tools FROM app_consents WHERE person = ? AND app = ? AND connection = ?",
      person,
      app,
      connection,
    )

    return row === undefined ? undefined : decodeNames(row.tools)
  })

  const consentedFor = Effect.fnUntraced(function* (
    viewer: PageWho,
    app: CallingApp,
    connection: string,
  ) {
    if (viewer.kind !== "person") return false

    const granted = yield* consentOf(viewer.person.id, app.id, connection)

    return (
      granted !== undefined &&
      viewerTools(app.tools, connection).every((tool) => granted.includes(tool))
    )
  })

  const judgeApp = Effect.fnUntraced(function* (
    qualified: string,
    viewer: PageWho,
    app: CallingApp,
    directory: Directory,
    origin: string,
    policy?: Policy,
  ) {
    const split = splitTool(qualified)

    if (split === undefined) {
      return yield* new Refused({
        message: `name a tool as <connection>.<tool>, like "deepwiki.ask_wiki_question": "${qualified.slice(0, 100)}" has no dot. tools.list() lists the ones this app binds.`,
      })
    }

    const [name, tool] = split
    const binding = app.tools[qualified]

    if (binding === undefined) {
      const facts: Facts = {
        connection: name,
        credential: "none",
        policy: {
          everyone: "none",
          groups: new Map(),
          people: new Map(),
          disabled: new Set(),
          read: new Set(),
        },
        tools: new Map(),
        workspaceToken: false,
        signIn: { kind: "token", workspaceBroken: undefined, ownBroken: undefined },
        person: {
          ...whoOf(viewer),
          removed: false,
          ownToken: false,
          admin: false,
          own: NO_OWN,
        },
        admins: [],
        origin,
      }

      const decision = decideForApp(facts, tool, {
        app: app.name,
        binding,
        viewer: viewer.kind,
        consented: false,
      })

      return { row: undefined, tool, decision, facts }
    }

    const row = yield* connectionRow(name, whoOf(viewer).role)
    const { facts } = yield* factsOf(row, whoOf(viewer), directory, origin, policy)
    const consented = yield* consentedFor(viewer, app, name)

    const decision = decideForApp(facts, tool, {
      app: app.name,
      binding,
      viewer: viewer.kind,
      consented,
    })

    return { row, tool, decision, facts }
  })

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
    const judged = yield* Effect.result(judge(qualified, person, as, directory, origin))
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

    if (Result.isFailure(judged))
      return yield* finish(
        {
          kind: "not_run",
          outcome: "refused",
          message: judged.failure.message,
          connect: judged.failure.connect,
          ms: Date.now() - started,
        },
        "-",
      )

    const { row, decision, facts } = judged.success

    // The calling sign-in's own grant on this connection (an agent's Connections pages), once its person's levels allow the call.
    if (decision.allowed && !grantAllows(grant, tool, isRead(facts, tool)))
      return yield* finish(
        {
          kind: "not_run",
          outcome: "refused",
          message: grantRefusal(grant, connectionLabel(name), tool, person.email),
          connect: undefined,
          ms: Date.now() - started,
        },
        "-",
      )

    if (!decision.allowed)
      return yield* finish(
        {
          kind: "not_run",
          outcome: "refused",
          message: decision.message,
          connect: decision.connect,
          ms: Date.now() - started,
        },
        "-",
      )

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

    const { who, shown, running } = Match.value(runner).pipe(
      Match.discriminatorsExhaustive("kind")({
        person: ({ person, present }) => ({
          who: person,
          shown: person.email,
          running: present
            ? `as ${person.email} (via ${via})`
            : `for ${person.email} (via ${via}), with the workspace's token only`,
        }),
        owner_schedule: ({ person }) => ({
          who: person,
          shown: person.email,
          running: `as ${person.email} via owner-authorized schedule (${via})`,
        }),
        test: ({ person, test }) => ({
          who: person,
          shown: person.email,
          running: `for test person ${test}, judged as ${person.email} who ran the check, with the workspace's token only`,
        }),
        nobody: ({ owner }) => ({
          who: owner,
          shown: `a ${via} run (no person)`,
          running: `with no person (via ${via}), held to everyone's level and its owner ${owner.email}'s, with the workspace's token only`,
        }),
        signed_out: () => ({
          who: nobody("nobody signed in"),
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

    const found = yield* Effect.result(connectionRow(connection, who.role))

    if (Result.isFailure(found)) return yield* refuse(found.failure.message)

    const row = found.success
    const { facts } = yield* factsOf(row, who, directory, origin)

    if (runner.kind === "signed_out" && facts.credential !== "none") {
      return yield* refuse(
        `nobody is signed in on the page that ran it (or that started the run that booked it), and ${connection} runs with ${facts.credential === "person" ? "each person's own token" : `${connection}'s token`}, which only the workspace's people get. Open the page signed in (through the workspace's front door: Tailscale)`,
      )
    }

    if (runner.kind === "owner_schedule") {
      if (via.startsWith("app:"))
        return yield* refuse("owner-authorized schedule authority cannot be used across apps")

      if (options.preview !== null)
        return yield* refuse("owner-authorized schedule authority cannot be used in previews")

      if (!runner.allowedTools.includes(qualified))
        return yield* refuse(
          `${qualified} is not in this owner schedule's consented tool list (${runner.allowedTools.join(", ") || "none"})`,
        )
    }

    const ownToken =
      (runner.kind === "person" && runner.present) || runner.kind === "owner_schedule"

    const admins = facts.admins.length === 0 ? "the workspace's admins" : facts.admins.join(" or ")

    const workspaceTokenToo = `ask ${admins} to set ${connection} up with a workspace token too`

    const noOwnToken = Match.value(runner).pipe(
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
      return yield* refuse(`${connection} takes each person's own token, and ${noOwnToken}`)

    if (!ownToken && as === "me")
      return yield* refuse(
        `as: "me" runs with the run's person's own token, and ${noOwnToken}. Leave as out (the workspace's token)`,
      )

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

    if (!decision.allowed) return yield* refuse(decision.message)

    if (runner.kind === "nobody") {
      const everyone = yield* factsOf(row, nobody("everyone"), directory, origin)
      const atEveryone = decide(everyone.facts, tool, chosen)

      if (!atEveryone.allowed) return yield* refuse(atEveryone.message)
    }

    if (decision.runsAs === "me") {
      if (runner.kind === "owner_schedule") {
        if (!runner.allowedTools.includes(qualified))
          return yield* refuse(`${qualified} is not in this owner schedule's consented tool list`)
      } else {
        if (runner.kind !== "person")
          return yield* Effect.die("only a person's own run is decided as them")

        const asking = yield* Effect.result(directory.app(app.name, app.env))

        if (Result.isFailure(asking)) return yield* refuse(asking.failure.message)

        const consented = yield* consentedFor(
          { kind: "person", person: runner.person },
          asking.success,
          connection,
        )

        if (!consented) {
          const granted = yield* consentOf(who.id, app.id, connection)
          const wanted = viewerTools(asking.success.tools, connection)

          return yield* refuse(
            `it would run with ${who.email}'s own ${connection} token, and they haven't allowed ${app.name} what it asks for there (${wanted.join(", ")}: "*" is every tool, which openbelt.json "uses" asks for)${granted === undefined ? "" : `, only ${granted.join(", ")}`}. ${who.email} allows it on Connections: ${settingsUrl(origin, connection, app)}`,
          )
        }
      }
    }

    if (options.preview !== null && !options.preview.live && !readOnly) {
      return yield* finish(
        {
          kind: "previewed",
          tool: qualified,
          input,
          message: `not sent: this run is in preview environment ${options.preview.env}, and ${tool} isn't a read-only tool (the server doesn't mark it readOnlyHint), so it would change the real ${connection}. Live, it's sent (it would run as ${decision.runsAs}). To test the real call, test it live, or a person lets this environment's functions send for real (preview_side_effects).`,
          ms: Date.now() - started,
        },
        decision.runsAs,
      )
    }

    const session =
      runner.kind === "person" || runner.kind === "owner_schedule" || runner.kind === "test"
        ? who.id
        : `nobody:${via}`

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

  const callForApp = Effect.fnUntraced(function* (
    viewer: PageWho,
    app: CallingApp,
    qualified: string,
    input: Json,
    trace: string,
    directory: Directory,
    origin: string,
  ) {
    const at = new Date().toISOString()
    const started = Date.now()
    const who = whoOf(viewer)
    const judged = yield* Effect.result(judgeApp(qualified, viewer, app, directory, origin))
    const [name, tool] = splitTool(qualified) ?? [qualified, ""]

    const finish = Effect.fnUntraced(function* (called: AppCalled, runsAs: string) {
      const outcome = called.kind === "ran" ? called.outcome : called.kind
      const why = called.kind === "ran" ? "" : called.message

      yield* recordCall({
        at,
        trace,
        person: who.email,
        runs_as: runsAs,
        connection: name,
        tool,
        outcome,
        ms: called.ms,
        why,
        app: app.name,
      })
      yield* Effect.logInfo(
        `connection ${qualified} from ${app.name}'s page ${outcome} in ${called.ms}ms: ${who.email} as ${runsAs}${why === "" ? "" : `: ${why.slice(0, 200)}`}`,
      ).pipe(Effect.annotateLogs({ trace, app: app.name }))

      return called
    })

    if (Result.isFailure(judged)) {
      return yield* finish(
        {
          kind: "refused",
          setting: "tool",
          ...refusalFor("tool", app, name, origin, yield* directory.admins()),
          message: judged.failure.message,
          ms: Date.now() - started,
        },
        "-",
      )
    }

    const { row, decision, facts } = judged.success

    if (!decision.allowed) {
      if (
        viewer.kind === "person" &&
        (decision.setting === "token" || decision.setting === "consent")
      )
        yield* sql.exec(
          `INSERT INTO app_asks (person, app, connection, asked) VALUES (?, ?, ?, ?)
           ON CONFLICT (person, app, connection) DO UPDATE SET asked = excluded.asked`,
          who.id,
          app.id,
          name,
          at,
        )

      return yield* finish(
        {
          kind: "refused",
          setting: decision.setting,
          ...refusalFor(decision.setting, app, name, origin, yield* directory.admins()),
          message: decision.message,
          ms: Date.now() - started,
        },
        "-",
      )
    }

    if (row === undefined) return yield* Effect.die("an allowed call has its connection")

    const lim = limitsOf(row)

    const over =
      lim === undefined
        ? undefined
        : checkConnectionRate(storage, row.name, who.id, lim, isRead(facts, tool))

    if (over !== undefined)
      return yield* finish(
        {
          kind: "refused",
          setting: "tool",
          code: "rate_limited",
          fix: `Wait ${over.retryAfter}s and try again, or ask an admin to raise ${row.name}'s call limit`,
          url: undefined,
          message: rateRefusalMessage(row.name, over),
          ms: Date.now() - started,
        },
        decision.runsAs,
      )

    const sent = yield* Effect.result(send(row, decision.runsAs, who.id, tool, input, origin))
    const ms = Date.now() - started
    const runsAs = decision.runsAs

    if (Result.isFailure(sent))
      return yield* finish({ kind: "failed", message: sent.failure.refusal.message, ms }, runsAs)

    const result = sent.success

    return yield* finish(
      {
        kind: "ran",
        outcome: result.isError === true ? "tool_error" : "ok",
        result,
        runsAs: decision.runsAs,
        ms,
      },
      runsAs,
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

  const listForApp = Effect.fnUntraced(function* (
    viewer: PageWho,
    app: CallingApp,
    directory: Directory,
    origin: string,
  ) {
    const admins = yield* directory.admins()

    const bound = Object.entries(app.tools).toSorted(([a], [b]) => a.localeCompare(b))

    return yield* Effect.forEach(bound, ([qualified, binding]) =>
      Effect.gen(function* () {
        const judged = yield* Effect.result(judgeApp(qualified, viewer, app, directory, origin))
        const shown = { tool: qualified, binding }

        if (Result.isFailure(judged)) {
          const why = refusalFor("tool", app, qualified.split(".")[0] ?? "", origin, admins)

          return {
            ...shown,
            usable: false,
            ...shownRefusal(why),
            message: judged.failure.message,
          }
        }

        const { row, tool, decision } = judged.success
        const connection = qualified.split(".")[0] ?? ""

        const about =
          row === undefined ? undefined : (yield* toolsOf(row.name)).find((t) => t.name === tool)

        const described = {
          ...shown,
          description: about === undefined ? "" : firstLine(about.description),
          input: about === undefined ? null : decodeJson(about.input),
        }

        if (decision.allowed) return { ...described, usable: true, runsAs: decision.runsAs }

        const why = refusalFor(decision.setting, app, connection, origin, admins)

        return { ...described, usable: false, ...shownRefusal(why), message: decision.message }
      }),
    )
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
