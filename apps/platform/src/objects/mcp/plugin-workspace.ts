// Permission-safe workspace data & app file handles exposed to external MCP plugins
// via PluginMcpToolContext.workspace. Every method snapshots the calling credential
// before Runtime.away and enforces the exact same door/standing/level/preview checks
// as OpenBelt's built-in MCP tools without touching McpDO's own storage off-turn.
import {
  type AgentLevel,
  AppFile,
  appNameProblem,
  type BatchWrite,
  Collection,
  DocId,
  goesTo,
  levelRefusal,
  notInApps,
  onApps,
  privateApp,
  Refused,
  testEmail,
  testName,
} from "@openbelt/model"
import { appUrl, launchUrl, hostProblem } from "@openbelt/model/hosts"
import type {
  PluginAddDocsInput,
  PluginDeployFilesInput,
  PluginListDocsInput,
  PluginReadAppFilesInput,
  PluginWorkspaceAccess,
} from "@openbelt/plugin"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { type Action, actorFor, type Caller, can, readerFor } from "../../auth/door.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { MAX_LIMIT } from "../app/data.ts"
import { joinHint } from "../app/index.ts"
import type { CallerSnapshot, McpContext } from "./context.ts"
import { envOf, remote, RULE_OPS_OF, testActor, testPeopleIn } from "./remote.ts"

const PLUGIN_LIST_DEFAULT = 100

const PLUGIN_LIST_BYTES = 500_000

const PLUGIN_MAX_BATCH = 500

const decodeCollection = Schema.decodeUnknownOption(Collection)

const decodeDocId = Schema.decodeUnknownOption(DocId)

const decodeAppFiles = Schema.decodeUnknownOption(Schema.Array(AppFile))

export type PluginWorkspaceSnapshot = {
  readonly caller: CallerSnapshot
  readonly workspace: ReturnType<McpContext["workspace"]>
  readonly agentProblem: string
  readonly mcpSurface: string
  readonly trace: string
  readonly checkDeploySlot: () => Effect.Effect<void, Refused>
}

export const openPluginWorkspaceAccess = (
  ctx: McpContext,
  snap: PluginWorkspaceSnapshot,
): PluginWorkspaceAccess => {
  const { apps, filedFiles } = ctx
  const { caller, workspace, agentProblem, mcpSurface, trace, checkDeploySlot } = snap

  const unlisted = (name: string) =>
    onApps(caller.apps, {
      every: () => false,
      yours: () => false,
      some: (listed) => !listed.includes(name),
    })

  const outsideApps = (app: string) =>
    new Refused({
      message:
        caller.apps === "every" ? `"${app}" isn't open to this agent` : notInApps(caller.apps, app),
    })

  const mayUse = (name: string) =>
    onApps(caller.apps, {
      every: () => Effect.succeed(true),
      yours: () =>
        Effect.map(
          remote(workspace.outsideApps("yours", caller.person, [name])),
          (out) => out === undefined,
        ),
      some: (listed) => Effect.succeed(listed.includes(name)),
    })

  const atLevel = Effect.fnUntraced(function* (needs: AgentLevel, doing: string) {
    if (!goesTo(caller.level, needs)) {
      yield* new Refused({
        message: levelRefusal(caller.level, needs, doing, caller.user),
      })
    }
  })

  const through = Effect.fnUntraced(function* (
    app: string,
    me: Caller,
    action: Action,
    env: string | undefined,
    doing: string,
  ) {
    if (agentProblem !== "") return yield* new Refused({ message: agentProblem })

    const verdict = can(me, action, env === undefined ? "live" : "preview")

    if (verdict.allow) return verdict

    if (verdict.why === "private") {
      return yield* new Refused({ message: privateApp(app, caller.workspaceName) })
    }

    if (verdict.why === "level") {
      return yield* new Refused({
        message: levelRefusal(me.level, verdict.needs, `${doing} (${app})`, me.user),
      })
    }

    const { admins } = yield* remote(workspace.whoami(caller.workspaceName, caller.person))
    const owner = (yield* remote(workspace.app(app)))?.owner ?? "its owner"

    return yield* new Refused({
      message: `only ${owner} (who owns ${app}) or a workspace admin (${admins.join(", ")}) may ${doing}: ask one of them`,
    })
  })

  const appOf = Effect.fnUntraced(function* (app: string) {
    if (unlisted(app)) return yield* outsideApps(app)

    const found = yield* remote(workspace.appStanding(app, caller.person, caller.apps))

    if (found === null) {
      return yield* new Refused({
        message:
          mcpSurface === "directory"
            ? `there's no app "${app}" in ${caller.workspaceName}. app_list lists the apps that exist; deploy_app creates one.`
            : `there's no app "${app}" in ${caller.workspaceName}. search({ query }) finds the ones that exist by what they do; deploy_app creates one.`,
      })
    }

    if (!found.reached) return yield* outsideApps(app)

    const me: Caller = {
      user: caller.user,
      standing: found.standing,
      level: caller.level,
      agent: caller.agent,
      groups: found.groups,
    }

    yield* through(app, me, "open", undefined, "open it")

    return { record: found.record, target: apps.getByName(found.record.id), me }
  })

  const inEnv = Effect.fnUntraced(function* (app: string, id: string, env: string) {
    const version = yield* remote(apps.getByName(id).envVersion(env))

    if (version === undefined) {
      return yield* new Refused({
        message: `${app} isn't deployed into preview environment "${env}", so it has no data or page there (pages in "${env}" read its live data, read-only). To use it in "${env}", ${joinHint(app, env)}`,
      })
    }

    return version
  })

  const whereOf = Effect.fnUntraced(function* (
    app: string,
    id: string,
    preview: string | undefined,
  ) {
    const env = yield* envOf(preview)

    if (env !== undefined) yield* inEnv(app, id, env)

    return env
  })

  const actingAs = Effect.fnUntraced(function* (
    app: string,
    env: string | undefined,
    as: string | undefined,
    me: Caller,
  ) {
    const verdict = yield* through(app, me, "write", env, "write its data")

    if (as === undefined) return actorFor(me, verdict)

    yield* testPeopleIn(app, env, [as])

    return testActor(caller.user, { author: testEmail(as, app), name: testName(as) })
  })

  const ownedRefusal = Effect.fnUntraced(function* (
    target: ReturnType<typeof apps.getByName>,
    env: string | undefined,
    as: string | undefined,
    collection: string,
    ops: ReadonlyArray<"create" | "update" | "delete">,
  ) {
    if (env !== undefined || as !== undefined) return

    const owned = yield* remote(target.ownedByFunctions(collection, ops, "a direct write from MCP"))

    if (owned !== undefined) yield* new Refused({ message: owned })
  })

  const wrote = Effect.fnUntraced(function* (env: string | undefined) {
    if (env !== undefined) yield* remote(workspace.touch(env, caller.user))
  })

  return {
    listDocs: Effect.fnUntraced(function* (input: PluginListDocsInput) {
      const collection = Option.getOrUndefined(decodeCollection(input.collection))

      if (collection === undefined) {
        return yield* new Refused({
          message: `collection "${input.collection}" is not a valid collection name`,
        })
      }

      const rawLimit = input.limit ?? PLUGIN_LIST_DEFAULT

      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LIMIT) {
        return yield* new Refused({
          message: `limit must be an integer between 1 and ${MAX_LIMIT}`,
        })
      }

      const { record, target, me } = yield* appOf(input.app)
      const env = yield* whereOf(input.app, record.id, input.preview)
      const verdict = yield* through(input.app, me, "read", env, "read its data")

      return yield* remote(
        target.list(env, readerFor(me, verdict), collection, {
          limit: rawLimit,
          cursor: input.cursor,
          maxBytes: PLUGIN_LIST_BYTES,
          where: input.where,
          orderBy: input.orderBy,
          search: input.search,
        }),
      )
    }),

    addDocs: Effect.fnUntraced(function* (input: PluginAddDocsInput) {
      const collection = Option.getOrUndefined(decodeCollection(input.collection))

      if (collection === undefined) {
        return yield* new Refused({
          message: `collection "${input.collection}" is not a valid collection name`,
        })
      }

      if (input.docs.length > PLUGIN_MAX_BATCH) {
        return yield* new Refused({
          message: `addDocs accepts at most ${PLUGIN_MAX_BATCH} documents per call (got ${input.docs.length}); split into batches`,
        })
      }

      const writes: Array<BatchWrite> = []

      for (const doc of input.docs) {
        if (doc.id !== undefined) {
          const validId = Option.getOrUndefined(decodeDocId(doc.id))

          if (validId === undefined) {
            return yield* new Refused({
              message: `document id "${doc.id.slice(0, 80)}" is not valid`,
            })
          }

          writes.push({ op: "set", id: validId, data: doc.data, ifSeq: 0 })
        } else {
          writes.push({ op: "add", data: doc.data })
        }
      }

      const { record, target, me } = yield* appOf(input.app)
      const env = yield* whereOf(input.app, record.id, input.preview)
      const by = yield* actingAs(input.app, env, input.as, me)

      if (writes.length === 0) return { written: 0, docs: [] }

      yield* ownedRefusal(target, env, input.as, collection, [
        ...new Set(writes.flatMap((w) => RULE_OPS_OF[w.op])),
      ])

      const written = yield* remote(target.writeMany(env, collection, writes, by, trace))

      yield* wrote(env)

      return {
        written: written.length,
        docs: written.map((d) => ({ id: d.id, seq: d.seq })),
      }
    }),

    readAppFiles: Effect.fnUntraced(function* (input: PluginReadAppFilesInput) {
      if (input.preview !== undefined && input.version !== undefined) {
        return yield* new Refused({
          message: "pass either preview or version to readAppFiles, not both",
        })
      }

      const { record, target } = yield* appOf(input.app)
      const env = yield* envOf(input.preview)
      const version = env === undefined ? input.version : yield* inEnv(input.app, record.id, env)

      const read = yield* remote(target.contents(version, input.paths, undefined))

      return {
        app: input.app,
        version: read.version,
        files: read.files,
      }
    }),

    deployFiles: Effect.fnUntraced(function* (input: PluginDeployFilesInput) {
      const { app, description, keepOthers, baseVersion } = input
      const problem = appNameProblem(app) ?? hostProblem(app, caller.workspaceName)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      const env = yield* envOf(input.preview)

      yield* env === undefined
        ? atLevel("live", `deploy ${app} live`)
        : atLevel("draft", `deploy ${app} into a preview environment`)

      const decodedFiles = Option.getOrUndefined(decodeAppFiles(input.files))

      if (decodedFiles === undefined) {
        return yield* new Refused({
          message: "deployFiles requires files: an array of { path, content | base64 | file }",
        })
      }

      const beforeDeploy = yield* platformPlugins.hooks.trigger("deploy.before", {
        workspace: caller.workspaceName,
        workspaceId: caller.workspace,
        app,
        env: env ?? "live",
        by: caller.user,
      })

      if (beforeDeploy.denyReason !== undefined) {
        return yield* new Refused({ message: beforeDeploy.denyReason })
      }

      yield* checkDeploySlot()

      if (!(yield* mayUse(app))) return yield* outsideApps(app)

      const record = yield* remote(
        workspace.claim(app, caller.user, caller.person, description, caller.apps, true),
      )

      const files = yield* filedFiles(decodedFiles, record.id, app, env)

      const deployed = yield* remote(
        apps.getByName(record.id).deploy(
          app,
          {
            files,
            keepOthers: keepOthers === true,
            remove: [],
            edits: [],
            base: baseVersion,
            env,
            by: caller.user,
            trace,
            reach: caller.level === "all",
          },
          false,
          { workspace: caller.workspace, origin: caller.origin },
        ),
      ).pipe(
        Effect.onExit((exit) =>
          record.first
            ? remote(
                workspace.settle(
                  app,
                  record.id,
                  !(
                    Exit.isFailure(exit) &&
                    Cause.hasFails(exit.cause) &&
                    !Cause.hasDies(exit.cause) &&
                    !Cause.hasInterrupts(exit.cause)
                  ),
                ),
              ).pipe(Effect.ignore)
            : Effect.void,
        ),
      )

      if (env === undefined) {
        const { description: deployedDesc } = yield* remote(apps.getByName(record.id).config())

        if (deployedDesc !== undefined) {
          yield* remote(workspace.describe(app, deployedDesc))
        }

        yield* remote(apps.getByName(record.id).shootSoon(appUrl(caller.origin, app)))
        yield* platformPlugins.hooks.fire("deploy.after", {
          workspace: caller.workspaceName,
          workspaceId: caller.workspace,
          app,
          version: deployed.version,
          env: "live",
          by: caller.user,
        })

        return {
          app,
          version: deployed.version,
          url: launchUrl(caller.origin, app),
          changed: deployed.changed,
        }
      }

      yield* remote(workspace.join(env, record.id, caller.user, undefined))
      yield* platformPlugins.hooks.fire("deploy.after", {
        workspace: caller.workspaceName,
        workspaceId: caller.workspace,
        app,
        version: deployed.version,
        env,
        by: caller.user,
      })

      return {
        app,
        version: deployed.version,
        url: launchUrl(caller.origin, app),
        env,
        previewUrl: appUrl(caller.origin, app, env),
        changed: deployed.changed,
      }
    }),
  }
}
