import { joinHint } from "../app/index.ts"
import { member, unreadNote } from "@openbelt/model/contracts"
import { type Action, actorFor, type Caller, readerFor } from "../../auth/door.ts"
import { type WorkspaceOp } from "./execute.ts"
import { thrown } from "../app/functions.ts"
import { appOfHost, appUrl, inWorkspace } from "@openbelt/model/hosts"
import { type BatchWrite, type Json } from "@openbelt/model"
import { AUDIENCE_HEADER } from "../../lib/public.ts"
import { outsideHeaders } from "../../auth/session.ts"
import { textOf } from "../../connections/upstream.ts"
import { type McpContext } from "./context.ts"
import {
  asThrown,
  CATALOG_APPS,
  codePath,
  pathNames,
  remote,
  RULE_OPS_OF,
  schemaJson,
  searchWords,
  toolValue,
} from "./remote.ts"
import * as Effect from "effect/Effect"
import { fromWeb } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"

/** What execute with readonly: true refuses, before anything is sent. */
const readOnly = (what: string) =>
  Effect.fail(
    thrown(
      `execute is read-only (readonly: true), so ${what} was refused and nothing was sent. Run it without readonly to change things`,
      423,
      "check_readonly",
    ),
  )

export const openWorkspaceAnswer = (ctx: McpContext) => {
  const {
    apps,
    caller,
    grantOf,
    connectionOff,
    atLevel,
    workspace,
    outsideApps,
    unlisted,
    through,
    noteUse,
    catalog,
  } = ctx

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
      groups: found.groups,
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
    readonly: boolean,
  ) {
    const { target, me } = yield* codeApp(op.app, env)
    const user = caller().user

    yield* codeThrough(op.app, me, "run", env, "run its functions")

    const { groups } = yield* remote(
      workspace().whoami(caller().workspaceName, caller().person),
    ).pipe(asThrown)

    const ran = yield* remote(
      target.call(env, op.fn, op.input, { email: user, name: user, groups }, trace, { readonly }),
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
          Match.when("check_readonly", () =>
            thrown(`${called}: ${ran.error}`, 423, "check_readonly"),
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
    readonly: boolean,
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
              where: call.where,
              orderBy: call.orderBy,
              search: call.search,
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

    if (readonly)
      return yield* readOnly(
        `${codePath("workspace.apps", op.app)}.collection("${collection}").${call.op}(), a write,`,
      )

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
    readonly: boolean,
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

    if (readonly && !(yield* workspace().toolOnlyReads(qualified)))
      return yield* readOnly(`${shown}, a connection tool not marked read-only,`)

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
          "list({ limit, cursor, where, orderBy, search }) → { docs: [{ id, data, seq, author, ... }], cursor }; get(id); add(data); set(id, data, { ifSeq }); update(id, patch, { ifSeq }); delete(id, { ifSeq })",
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
    readonly: boolean,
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

    if (readonly && mutates) return yield* readOnly(`fetch ${op.method} ${target.pathname}`)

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

    if (readonly) headers.set("x-openbelt-readonly", "1")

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
    readonly: boolean,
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
        fn: (call) => codeFn(call, env, trace, notes, readonly),
        data: (call) => codeData(call, env, trace, readonly),
        tool: (call) => codeTool(call, trace, readonly),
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
        fetch: (call) => codeFetch(call, env, trace, readonly),
      }),
    )

    return answered
  })

  return workspaceAnswer
}
