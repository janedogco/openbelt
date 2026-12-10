import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Result from "effect/Result"
import { decideForApp, isRead, NO_OWN, type Facts, type Policy } from "./access.ts"
import { Refused, type Json, type RunsAs } from "@openbelt/model"
import type { HoldingTurn } from "@openbelt/runtime"
import { checkConnectionRate } from "../lib/rate.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import type { ConnectionsBase } from "./context.ts"
import {
  decodeJson,
  decodeNames,
  firstLine,
  limitsOf,
  rateRefusalMessage,
  refusalFor,
  shownRefusal,
  splitTool,
  viewerTools,
  whoOf,
  type AppCalled,
  type CallingApp,
  type ConnectionRow,
  type Directory,
  type PageWho,
  type SendFailure,
} from "./shared.ts"
import type { ToolResult } from "./upstream.ts"

type SendConnectionCall = (
  row: ConnectionRow,
  runsAs: RunsAs,
  who: string,
  tool: string,
  input: Json,
  origin: string,
) => Effect.Effect<ToolResult, SendFailure, HoldingTurn>

const refreshViewer = (current: PageWho, directory: Directory) =>
  Match.value(current).pipe(
    Match.discriminatorsExhaustive("kind")({
      person: (p) =>
        Effect.map(directory.find(p.person.id), (fresh): PageWho => ({
          kind: "person",
          person: fresh,
        })),
      test_person: (t) =>
        Effect.map(directory.find(t.by.id), (fresh): PageWho => ({ ...t, by: fresh })),
      signed_out: (s) =>
        s.by === undefined
          ? Effect.succeed<PageWho>(s)
          : Effect.map(directory.find(s.by.id), (fresh): PageWho => ({
              kind: "signed_out",
              by: fresh,
            })),
    }),
  )

export const openConnectionsAppCalls = (base: ConnectionsBase, send: SendConnectionCall) => {
  const { workspaceId, storage, sql, rows, connectionRow, toolsOf, factsOf, recordCall } = base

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

    const evaluateApp = Effect.fnUntraced(function* (
      currentViewer: PageWho,
      currentApp: CallingApp,
    ) {
      const judged = yield* Effect.result(
        judgeApp(qualified, currentViewer, currentApp, directory, origin),
      )

      if (Result.isFailure(judged)) {
        return {
          ok: false as const,
          result: yield* finish(
            {
              kind: "refused",
              setting: "tool",
              ...refusalFor("tool", currentApp, name, origin, yield* directory.admins()),
              message: judged.failure.message,
              ms: Date.now() - started,
            },
            "-",
          ),
        }
      }

      const { row, decision, facts } = judged.success

      if (!decision.allowed) {
        if (
          currentViewer.kind === "person" &&
          (decision.setting === "token" || decision.setting === "consent")
        )
          yield* sql.exec(
            `INSERT INTO app_asks (person, app, connection, asked) VALUES (?, ?, ?, ?)
             ON CONFLICT (person, app, connection) DO UPDATE SET asked = excluded.asked`,
            who.id,
            currentApp.id,
            name,
            at,
          )

        return {
          ok: false as const,
          result: yield* finish(
            {
              kind: "refused",
              setting: decision.setting,
              ...refusalFor(decision.setting, currentApp, name, origin, yield* directory.admins()),
              message: decision.message,
              ms: Date.now() - started,
            },
            "-",
          ),
        }
      }

      if (row === undefined) return yield* Effect.die("an allowed call has its connection")

      return { ok: true as const, row, decision, facts }
    })

    const initial = yield* evaluateApp(viewer, app)

    if (!initial.ok) return initial.result

    let active = initial

    if (platformPlugins.hooks.count("connection.call.before") > 0) {
      const beforeCall = yield* platformPlugins.hooks.triggerAway("connection.call.before", {
        workspaceId,
        connection: active.row.name,
        tool,
        input,
        caller: who.email,
        app: app.name,
        runsAs: active.decision.runsAs,
      })

      if (beforeCall.denyReason !== undefined)
        return yield* finish(
          {
            kind: "refused",
            setting: "tool",
            code: "denied",
            fix: beforeCall.denyReason,
            url: undefined,
            message: beforeCall.denyReason,
            ms: Date.now() - started,
          },
          active.decision.runsAs,
        )

      const [freshViewer, freshApp] = yield* Effect.all([
        Effect.result(refreshViewer(viewer, directory)),
        Effect.result(directory.app(app.name, app.env)),
      ])

      if (Result.isFailure(freshViewer))
        return yield* finish(
          {
            kind: "refused",
            setting: "tool",
            ...refusalFor("tool", app, name, origin, yield* directory.admins()),
            message: freshViewer.failure.message,
            ms: Date.now() - started,
          },
          "-",
        )

      if (Result.isFailure(freshApp))
        return yield* finish(
          {
            kind: "refused",
            setting: "tool",
            ...refusalFor("tool", app, name, origin, yield* directory.admins()),
            message: freshApp.failure.message,
            ms: Date.now() - started,
          },
          "-",
        )

      const rechecked = yield* evaluateApp(freshViewer.success, freshApp.success)

      if (!rechecked.ok) return rechecked.result

      active = rechecked
    }

    const { row, decision, facts } = active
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
    consentOf,
    consentedFor,
    judgeApp,
    callForApp,
    listForApp,
  }
}
