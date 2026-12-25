import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type { ActivityHours } from "../activity/hours.ts"
import type { DurableObjectStorage, HoldingTurn, SqlValue } from "@openbelt/runtime"
import type { ToolCalls } from "../activity/tool-calls.ts"
import { NO_OWN, takesMine, takesWorkspace, type Facts, type Own, type Policy } from "./access.ts"
import { Refused, type Json, type Role } from "@openbelt/model"
import { platformPlugins } from "../plugins/kernel/index.ts"
import { callApi, decodeBinding, tagCounts, type ApiAuth } from "./apis.ts"
import { connectUrl } from "./signins/context.ts"
import { keyOf, scopesOf, type openSignIns } from "./signins/index.ts"
import {
  textOf,
  type Reach,
  type Upstream,
  type UpstreamCredential,
  type upstreamClient,
} from "./upstream.ts"
import {
  apiOf,
  authShown,
  decodeCredential,
  decodeJson,
  decodeLevel,
  decodeNames,
  firstLine,
  KEEP_CALLS,
  limitsOf,
  type CallRow,
  type ConnectionRow,
  type Directory,
  type ToolRow,
  type Who,
} from "./shared.ts"

type SignIns = Effect.Success<ReturnType<typeof openSignIns>>

type UpstreamClient = ReturnType<typeof upstreamClient>

export const createConnectionsBase = (
  workspaceId: string,
  storage: DurableObjectStorage,
  upstream: UpstreamClient,
  signins: SignIns,
  reach: Reach,
  toolCalls: ToolCalls,
  hours: ActivityHours,
  checkAccessControls: () => Effect.Effect<void, Refused, HoldingTurn>,
) => {
  const { sql } = storage

  const rows = <T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  const commit = <A, E, R>(effect: Effect.Effect<A, E, R>) => storage.transaction(effect)

  /** A connection's icon, an admin's upload or the one OpenBelt found (set_by `openbelt:<url>`); its version is its hash. */
  const storeIcon = Effect.fnUntraced(function* (
    connection: string,
    type: string,
    bytes: Uint8Array<ArrayBuffer>,
    setBy: string,
  ) {
    const hash = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
      Effect.map((digest) => new Uint8Array(digest).toHex().slice(0, 16)),
    )

    yield* sql.exec(
      `INSERT INTO connection_icons (connection, type, body, hash, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (connection) DO UPDATE SET type = excluded.type, body = excluded.body,
         hash = excluded.hash, set_by = excluded.set_by, set_at = excluded.set_at`,
      connection,
      type,
      bytes,
      hash,
      setBy,
      new Date().toISOString(),
    )

    return hash
  })

  const connectionRow = Effect.fnUntraced(function* (name: string, role: Role) {
    const [row] = yield* rows<ConnectionRow>("SELECT * FROM connections WHERE name = ?", name)

    if (row === undefined) {
      const names = (yield* rows<{ name: string }>(
        "SELECT name FROM connections ORDER BY name",
      )).map((r) => r.name)

      return yield* new Refused({
        message: `there's no connection "${name}" in this workspace${names.length === 0 ? (role === "admin" ? " (it has none yet: add one with bun run workspace connections add)" : " (it has none yet: the workspace's admins add them)") : `: it has ${names.join(", ")}`}`,
      })
    }

    return row
  })

  const toolsOf = Effect.fnUntraced(function* (connection: string) {
    return yield* rows<ToolRow>(
      "SELECT name, description, input, annotations, read_only FROM connection_tools WHERE connection = ? ORDER BY name",
      connection,
    )
  })

  const policyOf = Effect.fnUntraced(function* (row: ConnectionRow) {
    const levels = yield* rows<{ subject: string; level: string }>(
      "SELECT subject, level FROM connection_levels WHERE connection = ?",
      row.name,
    )

    const marks = yield* rows<{ tool: string; mark: string }>(
      "SELECT tool, mark FROM connection_tool_marks WHERE connection = ?",
      row.name,
    )

    const subjects = (prefix: string) =>
      new Map(
        levels.flatMap((l) =>
          l.subject.startsWith(prefix)
            ? [[l.subject.slice(prefix.length), decodeLevel(l.level)] as const]
            : [],
        ),
      )

    const marked = (mark: string) =>
      new Set(marks.flatMap((m) => (m.mark === mark ? [m.tool] : [])))

    const policy: Policy = {
      everyone: decodeLevel(row.everyone),
      groups: subjects("group:"),
      people: subjects("person:"),
      disabled: marked("disabled"),
      read: marked("read"),
    }

    return policy
  })

  const { hasCredential, brokenOf } = signins

  const ownOf = Effect.fnUntraced(function* (person: string, connection: string) {
    const [row] = yield* rows<{ level: string | null; off: string }>(
      "SELECT level, off FROM connection_own WHERE person = ? AND connection = ?",
      person,
      connection,
    )

    if (row === undefined) return NO_OWN

    const own: Own = {
      level: row.level === "read" || row.level === "none" ? row.level : undefined,
      off: new Set(decodeNames(row.off)),
    }

    return own
  })

  const factsOf = Effect.fnUntraced(function* (
    row: ConnectionRow,
    person: Who,
    directory: Directory,
    origin: string,
    policy?: Policy,
  ) {
    const tools = yield* toolsOf(row.name)

    const facts: Facts = {
      connection: row.name,
      credential: decodeCredential(row.credential),
      policy: policy ?? (yield* policyOf(row)),
      tools: new Map(tools.map((t) => [t.name, t.read_only === 1])),
      workspaceToken: yield* hasCredential(row.name, "workspace"),
      signIn: {
        kind: yield* signins.kindOf(row.name),
        workspaceBroken: (yield* brokenOf(row.name, "workspace"))?.why,
        ownBroken: (yield* brokenOf(row.name, person.id))?.why,
      },
      person: {
        id: person.id,
        email: person.email,
        name: person.name,
        groups: person.groups,
        removed: person.status === "removed",
        ownToken: yield* hasCredential(row.name, person.id),
        admin: person.role === "admin",
        own: yield* ownOf(person.id, row.name),
      },
      admins: yield* directory.admins(),
      origin,
    }

    return { facts, tools }
  })

  const upstreamFor = (
    row: ConnectionRow,
    owner: string | undefined,
    session: string,
    origin: string,
    tool: string | undefined,
  ) => {
    let own: Refused | undefined

    const mine = <A, R>(effect: Effect.Effect<A, Refused, R>) =>
      Effect.tapError(effect, (refused) =>
        Effect.sync(() => {
          own = refused
        }),
      )

    const missingScope = (scope: string) => {
      // The challenge's scope is what would do: one scope, or (Google) several that each would,
      // the narrowest first. The first is what Connect again asks for.
      const would = scopesOf(scope)
      const first = would[0] ?? scope
      const url = connectUrl(origin, row.name, owner === "workspace" ? "workspace" : "mine", first)

      return new Refused({
        message: `${row.name} needs ${would.length > 1 ? `one of the scopes ${would.slice(0, 4).join(", ")}${would.length > 4 ? ", ..." : ""}` : `the scope ${first}`} for ${tool ?? "this"}, and the sign-in this ran with didn't grant it: ${owner === "workspace" ? "a workspace admin connects it again asking for it: send one this link" : "connect again asking for it: open (or send the person) this link"}, ${url}`,
        connect: { url, why: "scope" },
      })
    }

    const mode = row.sign_in === "oauth" || row.sign_in === "token" ? row.sign_in : undefined

    const reaching = Effect.gen(function* () {
      const call =
        owner === undefined ? undefined : yield* mine(signins.tokenFor(row.name, owner, origin))

      const credential: UpstreamCredential =
        call?.kind === "signed_in"
          ? {
              kind: "signed_in",
              token: call.token,
              renew: mine(call.renew),
              turnedDown: call.turnedDown,
              missingScope,
            }
          : {
              kind: "unsigned",
              token: call?.token,
              challenged: (challenge: string) =>
                mine(
                  signins.challenged(
                    row.name,
                    row.url,
                    row.credential === "none",
                    mode,
                    owner,
                    challenge,
                    origin,
                  ),
                ),
            }

      const to: Upstream = {
        connection: row.name,
        url: row.url,
        key: keyOf(row.name, session),
        credential,
      }

      return to
    })

    return { upstream: reaching, own: () => own }
  }

  const listerOf = Effect.fnUntraced(function* (row: ConnectionRow, asker: string | undefined) {
    if (row.credential === "none") return undefined

    if (yield* hasCredential(row.name, "workspace")) return "workspace"

    if (asker !== undefined && (yield* hasCredential(row.name, asker))) return asker

    return undefined
  })

  const testCall = Effect.fnUntraced(function* (
    row: ConnectionRow,
    auth: ApiAuth,
    test: { readonly tool: string; readonly input: Json; readonly expect: string },
  ) {
    const [bound] = yield* rows<{ binding: string | null }>(
      "SELECT binding FROM connection_tools WHERE connection = ? AND name = ?",
      row.name,
      test.tool,
    )

    const binding =
      bound?.binding === null || bound === undefined
        ? undefined
        : Option.getOrUndefined(decodeBinding(bound.binding))

    if (binding === undefined)
      return { tool: test.tool, ok: false, said: `${row.name} has no tool ${test.tool}` }

    const called = yield* Effect.result(
      callApi(row.name, test.tool, row.url, auth, binding, test.input, undefined, reach),
    )

    if (Result.isFailure(called))
      return { tool: test.tool, ok: false, said: called.failure.message.slice(0, 300) }

    const said = textOf(called.success)

    return {
      tool: test.tool,
      ok: called.success.isError !== true && said.includes(test.expect),
      said: said.replace(/\s+/g, " ").slice(0, 200),
    }
  })

  const recordCall = Effect.fnUntraced(function* (call: Omit<CallRow, "id">) {
    yield* sql.exec(
      `INSERT INTO connection_calls (at, trace, person, runs_as, connection, tool, outcome, ms, why, app)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      call.at,
      call.trace,
      call.person,
      call.runs_as,
      call.connection,
      call.tool,
      call.outcome,
      call.ms,
      call.why.slice(0, 300),
      call.app,
    )
    yield* sql.exec(
      "DELETE FROM connection_calls WHERE id <= (SELECT MAX(id) FROM connection_calls) - ?",
      KEEP_CALLS,
    )
    yield* hours.count({
      at: call.at,
      source: "connections",
      person: call.person,
      agent: "",
      credential: "",
      tool: `${call.connection}.${call.tool}`,
      app: call.app,
      outcome: call.outcome,
    })
    yield* platformPlugins.hooks.fire("connection.call.after", {
      workspaceId,
      connection: call.connection,
      tool: call.tool,
      caller: call.person,
      app: call.app === "" ? undefined : call.app,
      runsAs: call.runs_as,
      outcome: call.outcome,
      ms: call.ms,
      error: call.why === "" ? undefined : call.why,
    })

    try {
      platformPlugins.audit.emit({
        at: call.at,
        workspaceId,
        source: "connection",
        actor: call.person,
        tool: call.tool,
        app: call.app === "" ? undefined : call.app,
        connection: call.connection,
        ok: call.outcome === "ok",
        ms: call.ms,
        summary: call.why === "" ? undefined : call.why.slice(0, 300),
      })
    } catch {
      // An audit emit error must never roll back or fail connection call recording.
    }
  })

  /** Who added each connection and when, and when it last refreshed itself: a connection page's line under its name. */
  const addedBy = Effect.fnUntraced(function* () {
    const found = yield* rows<{
      name: string
      created: string
      created_by: string
      refreshed: string | null
    }>("SELECT name, created, created_by, refreshed FROM connections")

    const byName: Record<
      string,
      { readonly by: string; readonly at: string; readonly refreshed: string | null }
    > = {}

    for (const r of found)
      byName[r.name] = { by: r.created_by, at: r.created, refreshed: r.refreshed }

    return byName
  })

  const activity = Effect.fnUntraced(function* (
    connection: string | undefined,
    person: string | undefined,
    app: string | undefined,
    limit: number,
  ) {
    const clauses: Array<string> = []
    const bindings: Array<string | number | null> = []

    if (connection !== undefined) {
      clauses.push("connection = ?")
      bindings.push(connection)
    }

    if (person !== undefined) {
      clauses.push("person = ?")
      bindings.push(person)
    }

    if (app !== undefined) {
      clauses.push("app = ?")
      bindings.push(app)
    }

    const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")} `

    return yield* rows<CallRow>(
      `SELECT id, at, trace, person, runs_as, connection, tool, outcome, ms, why, app FROM connection_calls
       ${where}ORDER BY id DESC LIMIT ?`,
      ...bindings,
      limit,
    )
  })

  const statusOf = Effect.fnUntraced(function* (row: ConnectionRow, origin: string) {
    const credential = decodeCredential(row.credential)
    const owners = yield* signins.owners(row.name)

    return {
      needsApp: yield* signins.needsApp(row.name, origin),
      workspaceSignIn: !takesWorkspace(credential)
        ? ("not used" as const)
        : owners.includes("workspace")
          ? ("set" as const)
          : (yield* brokenOf(row.name, "workspace")) === undefined
            ? ("missing" as const)
            : ("stopped" as const),
      connected: takesMine(credential) ? owners.filter((o) => o !== "workspace").length : 0,
      problem: row.problem,
    }
  })

  const describe = Effect.fnUntraced(function* (
    row: ConnectionRow,
    directory: Directory,
    origin: string,
  ) {
    const policy = yield* policyOf(row)
    const tools = yield* toolsOf(row.name)

    const owners = yield* signins.owners(row.name)

    const people = yield* Effect.forEach([...policy.people], ([id, level]) =>
      directory.find(id).pipe(
        Effect.map((p) => [p.email, level] as const),
        Effect.orElseSucceed(() => [id, level] as const),
      ),
    )

    const limits = limitsOf(row)

    const described = {
      name: row.name,
      url: row.url,
      credential: decodeCredential(row.credential),
      workspaceToken: takesWorkspace(decodeCredential(row.credential))
        ? owners.includes("workspace")
          ? "set"
          : "missing"
        : "not used",
      peopleWithTokens: owners.filter((o) => o !== "workspace").length,
      signIn: yield* signins.shown(row.name, origin),
      status: yield* statusOf(row, origin),
      everyone: policy.everyone,
      groups: Object.fromEntries(policy.groups),
      people: Object.fromEntries(people),
      disabled: [...policy.disabled].toSorted(),
      markedRead: [...policy.read].toSorted(),
      tools: tools.map((t) => ({
        name: t.name,
        description: firstLine(t.description),
        readOnly: t.read_only === 1,
        annotations: decodeJson(t.annotations),
      })),
      refreshed: row.refreshed,
      problem: row.problem,
      created: row.created,
      createdBy: row.created_by,
    }

    const withLimits = limits === undefined ? described : { ...described, limits }
    const api = apiOf(row)

    const shown =
      api === undefined
        ? withLimits
        : {
            ...withLimits,
            api: {
              kind: api.kind,
              spec: api.spec ?? "(introspection)",
              auth: authShown(api.auth),
              tags: api.tags ?? ["(all)"],
              toolTags: Object.fromEntries(
                tagCounts(
                  tools.map((t) => ({
                    tags: Option.getOrElse(
                      Schema.decodeUnknownOption(
                        Schema.Struct({ tags: Schema.Array(Schema.String) }),
                      )(decodeJson(t.annotations)).pipe(Option.map((a) => a.tags)),
                      () => [],
                    ),
                  })),
                ),
              ),
            },
          }

    return row.provider === null ? shown : { ...shown, provider: row.provider }
  })

  return {
    workspaceId,
    storage,
    sql,
    upstream,
    signins,
    reach,
    toolCalls,
    checkAccessControls,
    rows,
    commit,
    storeIcon,
    connectionRow,
    toolsOf,
    policyOf,
    hasCredential,
    brokenOf,
    ownOf,
    factsOf,
    upstreamFor,
    listerOf,
    testCall,
    recordCall,
    addedBy,
    activity,
    statusOf,
    describe,
  }
}

export type ConnectionsBase = ReturnType<typeof createConnectionsBase>
