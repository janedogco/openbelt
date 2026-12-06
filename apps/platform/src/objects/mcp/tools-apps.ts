import { can, readerFor } from "../../auth/door.ts"
import { appUrl, hostProblem } from "@openbelt/model/hosts"
import { appNameProblem, type AppView, envNameProblem, Refused } from "@openbelt/model"
import { publicUrl } from "../../lib/public.ts"
import { signedOutWarnings } from "@openbelt/model/rules"
import * as Runtime from "@openbelt/runtime"
import { STARTERS } from "../workspace/starters.ts"
import { type McpContext } from "./context.ts"
import { envOf, newTrace, remote } from "./remote.ts"
import {
  APP_LIST_DEFAULT,
  AppDelete,
  AppDiff,
  AppFiles,
  AppInfoTool,
  AppListTool,
  DEPLOY_DIFF,
  DIFF_PAGE,
  DeployApp,
  PreviewReset,
  PromoteApp,
  RemixApp,
  StarterAdd,
  StarterList,
  appDiffCall,
  diffPage,
} from "./tools-apps-defs.ts"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"

export {
  AppDelete,
  AppDiff,
  AppFiles,
  AppInfoTool,
  AppListTool,
  DeployApp,
  PreviewReset,
  PromoteApp,
  RemixApp,
  StarterAdd,
  StarterList,
}

export const openAppToolHandlers = (ctx: McpContext) => {
  const {
    apps,
    signIn,
    publicHost,
    uploads,
    workspaceNames,
    caller,
    atLevel,
    workspace,
    outsideApps,
    mayUse,
    url,
    hostOf,
    publicOf,
    deployAllowed,
    through,
    appOf,
    describe,
    noEnvironment,
    inEnv,
    wrote,
    previewUrl,
    reach,
    filedFiles,
  } = ctx

  return {
    deploy_app: Effect.fn("tool.deploy_app")(function* (
      params: typeof DeployApp.parametersSchema.Type,
    ) {
      const { app, description, base_version, keep_others, seed, note } = params
      const trace = newTrace()
      const problem = appNameProblem(app) ?? hostProblem(app, caller().workspaceName)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      const env = yield* envOf(params.preview)

      yield* env === undefined
        ? atLevel("live", `deploy ${app} live`)
        : atLevel("draft", `deploy ${app} into a preview environment`)

      if (env === undefined && (seed !== undefined || note !== undefined)) {
        return yield* new Refused({
          message: `${seed === undefined ? "note" : 'seed: "live"'} goes with preview: "<env>": it's about the preview environment you deploy into`,
        })
      }

      yield* deployAllowed()

      if (!(yield* mayUse(app))) return yield* outsideApps(app)

      const before = env === undefined ? null : yield* workspace().environment(env)

      const theirs =
        before === null
          ? []
          : (yield* Effect.forEach(before.apps, (other) =>
              Effect.map(workspace().appStanding(other, caller().person, caller().apps), (found) =>
                found !== null &&
                found.reached &&
                found.standing !== "none" &&
                found.record.owner !== caller().user
                  ? { app: other, owner: found.record.owner }
                  : undefined,
              ),
            )).filter((o): o is { app: string; owner: string } => o !== undefined)

      const record = yield* remote(
        workspace().claim(app, caller().user, caller().person, description, caller().apps, true),
      )

      const files = yield* filedFiles(params.files, record.id, app, env)

      // A first deploy settles its claim: refused (a typed failure: nothing was written), the name goes back unless another
      // deploy of it at once lands. One that died or was cut off may have landed, so it keeps the name.
      const { review, ...deployed } = yield* remote(
        apps.getByName(record.id).deploy(
          app,
          {
            files,
            keepOthers: keep_others === true,
            remove: params.delete ?? [],
            edits: params.edits ?? [],
            base: base_version,
            env,
            by: caller().user,
            trace,
            reach: caller().level === "all",
          },
          seed === "live",
          { workspace: caller().workspace, origin: caller().origin },
        ),
      ).pipe(
        Effect.onExit((exit) =>
          record.first
            ? workspace().settle(
                app,
                record.id,
                !(
                  Exit.isFailure(exit) &&
                  Cause.hasFails(exit.cause) &&
                  !Cause.hasDies(exit.cause) &&
                  !Cause.hasInterrupts(exit.cause)
                ),
              )
            : Effect.void,
        ),
      )

      const diff =
        review === undefined
          ? {}
          : {
              diff: diffPage(review.text, 0, DEPLOY_DIFF, (offset) =>
                appDiffCall(app, review.from, deployed.version, review.paths, offset),
              ).text,
            }

      const deployedConfig = yield* apps.getByName(record.id).config(deployed.version)
      const { rules, tools } = deployedConfig
      const unset = yield* apps.getByName(record.id).unsetSecrets(deployed.version)
      const widenedSecrets = yield* apps.getByName(record.id).widenedSecrets(deployed.version)

      const unclaimed = yield* workspace().trialUnclaimed()

      const outside =
        (deployedConfig.network ?? []).length > 0 ||
        Object.keys(deployedConfig.uses ?? {}).length > 0

      const warnings = [
        ...(env !== undefined && before !== null && theirs.length > 0
          ? [
              `preview ${env} was already someone else's work in progress: ${theirs.map((o) => `${o.owner} deployed ${o.app}`).join(", ")} (last deploy or write ${before.lastWrite}${before.note === "" ? "" : `; the environment's note: "${before.note}"`}). If your change isn't part of theirs, deploy it into an environment of its own (a new name).`,
            ]
          : []),
        ...(signIn === "off" ? signedOutWarnings(rules ?? {}) : []),
        ...(tools === undefined ? [] : yield* remote(workspace().toolWarnings(tools))),
        ...unset.map(
          (secret) =>
            `the secret ${secret} isn't set yet, so a function that sends it is refused: set_secret({ app: "${app}", name: "${secret}" }) returns a link where the person types its value (never ask for it, in chat or a file)`,
        ),
        ...widenedSecrets,
        ...(yield* apps.getByName(record.id).exposedFunctions(deployed.version)),
        ...(yield* apps.getByName(record.id).sdkMisuse(deployed.version, deployed.changed)),
        ...(yield* apps.getByName(record.id).webhookRaces(deployed.version)),
        ...(env !== undefined && outside && !(yield* workspace().previewLive(env))
          ? [
              `in preview ${env}, what its functions send that changes things outside (a fetch other than GET, a connection tool that isn't read-only) is checked and logged, then answered { previewed: true } instead of sent: the servers are the real ones. GETs and read-only tools go out as usual. Live, everything is sent.`,
            ]
          : []),
        ...(deployedConfig.public !== undefined && publicHost !== "" && unclaimed
          ? [
              'openbelt.json has "public", but this is a trial workspace nobody has claimed, and none of its apps is public until someone claims it',
            ]
          : []),
        ...(deployedConfig.public !== undefined && publicHost === ""
          ? [
              'openbelt.json has "public", but this OpenBelt has no public host (OPENBELT_PUBLIC_HOST), so nothing of it is public here: it opens only for the workspace',
            ]
          : []),
        ...(deployedConfig.public !== undefined && publicHost !== "" && env !== undefined
          ? [
              `a preview is never public: openbelt.json "public" applies once this version is live (promote_app), at ${publicUrl(caller().origin, app, caller().workspaceName, publicHost)}`,
            ]
          : []),
        ...(deployedConfig.icon === undefined
          ? [
              'openbelt.json names no icon, so the app\'s tile shows its first letter: add "icon", the name of a Lucide icon that says what the app does (lucide.dev/icons, e.g. "scissors" for a video editor), "color" to go behind it, "title" for its human-readable display name, and "category" (one of productivity, business, finance, communication, data, creative, websites, developer, personal, games)',
            ]
          : deployedConfig.category === undefined
            ? [
                'openbelt.json names no category: add "category" (one of productivity, business, finance, communication, data, creative, websites, developer, personal, games) and optional "tags" for search',
              ]
            : []),
        ...(env !== undefined && Object.keys(deployedConfig.schedules ?? {}).length > 0
          ? [
              `schedules run only on the live version, so none runs in preview ${env}: prove one now with call_function({ app: "${app}", function, preview: "${env}", as: "schedule" })`,
            ]
          : []),
      ]

      const warned = warnings.length === 0 ? {} : { warnings }

      if (env === undefined) {
        yield* describe(app, record.id)
        yield* apps.getByName(record.id).shootSoon(appUrl(caller().origin, app))

        return {
          app,
          url: url(app),
          host: hostOf(app),
          ...deployed,
          ...diff,
          ...warned,
          reach: yield* reach(),
          public: unclaimed ? null : publicOf(app, deployedConfig),
          trace,
        }
      }

      yield* workspace().join(env, record.id, caller().user, note)

      return {
        app,
        url: url(app),
        host: hostOf(app),
        ...deployed,
        ...diff,
        ...warned,
        env,
        previewUrl: previewUrl(app, env),
        reach: yield* reach(),
        public: null,
        trace,
      }
    }),

    promote_app: Effect.fn("tool.promote_app")(function* (
      params: typeof PromoteApp.parametersSchema.Type,
    ) {
      const { env, version } = params
      const trace = newTrace()

      yield* atLevel("live", "make a version live")

      if (env === undefined) {
        if (params.app === undefined || version === undefined || params.apps !== undefined) {
          return yield* new Refused({
            message:
              'pass { apps: ["a", "b"], env: "triage" } to take what those apps run in a preview environment live together, or { app, version } for one version (a rollback)',
          })
        }
      } else if (version !== undefined || params.app !== undefined) {
        return yield* new Refused({
          message: `with env, name the apps in apps: [...] (even one) and leave out app and version: promote_app({ apps: ["${params.app ?? "a"}"], env: "${env}" })`,
        })
      }

      const names = params.apps ?? (params.app === undefined ? [] : [params.app])

      const targets = yield* Effect.forEach(names, (app) =>
        Effect.gen(function* () {
          yield* appOf(app)

          const record = yield* remote(
            workspace().claim(app, caller().user, caller().person, undefined, caller().apps),
          )

          if (env === undefined) return { app, id: record.id, chosen: version ?? "" }

          const chosen = yield* inEnv(app, record.id, env)
          const moved = yield* apps.getByName(record.id).movedSince(chosen)

          if (moved !== undefined) {
            return yield* new Refused({
              message: `${app}'s live version changed since its version in "${env}" (${chosen}) was made from ${moved.anchor ?? "nothing live"}: ${moved.by} made ${moved.live} live at ${moved.at}. Promoting would undo that, so nothing was promoted. Bring their change into "${env}" first: deploy_app({ app: "${app}", preview: "${env}", keep_others: true }) puts your version on top of theirs (refused with a diff if you both changed a file), then check and promote again.`,
            })
          }

          return { app, id: record.id, chosen }
        }),
      )

      const done: Array<{
        readonly id: string
        readonly previous: string | null
        readonly undo: {
          readonly version: string
          readonly promotedAt: string | null
          readonly promotedBy: string | null
          readonly n: number
        }
      }> = []

      const promoted = yield* Effect.forEach(targets, ({ app, id, chosen }) =>
        Effect.gen(function* () {
          const result = yield* remote(
            apps.getByName(id).promote(chosen, caller().user, trace, caller().level === "all"),
          )

          done.push({ id, previous: result.previous, undo: result.undo })

          return { app, url: url(app), version: result.version, previous: result.previous }
        }),
      ).pipe(
        Effect.tapError(() =>
          Effect.forEach(done, ({ id, previous, undo }) =>
            apps.getByName(id).restore(previous, trace, undo),
          ),
        ),
      )

      yield* Effect.forEach(targets, ({ app, id }) =>
        Effect.andThen(
          describe(app, id),
          apps.getByName(id).shootSoon(appUrl(caller().origin, app)),
        ),
      )

      return { promoted, reach: yield* reach(), trace }
    }),

    app_delete: Effect.fn("tool.app_delete")(function* ({
      app,
      confirm,
    }: typeof AppDelete.parametersSchema.Type) {
      const trace = newTrace()

      yield* atLevel("live", `delete ${app}`)

      if (confirm !== app)
        return yield* new Refused({
          message: `confirm must be the app's name: app_delete({ app: "${app}", confirm: "${app}" }). Nothing was deleted.`,
        })

      yield* appOf(app, { allowAdminSealed: true })

      const { name } = yield* remote(
        workspace().deleteApp(app, { email: caller().user, name: caller().user }, trace),
      )

      return { deleted: name, trace }
    }),

    starter_list: Effect.fn("tool.starter_list")(function* () {
      const added = yield* remote(workspace().startersAdded(caller().person))

      return {
        starters: STARTERS.map((s) => ({
          starter: s.name,
          description: s.description,
          added: added[s.name]?.app ?? null,
        })),
        trace: newTrace(),
      }
    }),

    starter_add: Effect.fn("tool.starter_add")(function* ({
      starter,
      app,
    }: typeof StarterAdd.parametersSchema.Type) {
      const trace = newTrace()

      yield* atLevel("live", "add a starter app (it goes live)")
      const name = app ?? starter
      const problem = appNameProblem(name) ?? hostProblem(name, caller().workspaceName)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      yield* deployAllowed()

      if (!(yield* mayUse(name))) return yield* outsideApps(name)

      const { added } = yield* remote(
        workspace().addStarter(
          starter,
          name,
          { email: caller().user, person: caller().person },
          caller().origin,
          trace,
        ),
      )

      const offered = STARTERS.find((s) => s.name === starter)?.next ?? null

      return {
        app: name,
        url: url(name),
        added,
        next: `${
          offered === null
            ? 'Send the person the url and one line: "Ask me for any change."'
            : `Send the person the url, then these next steps, exactly:\n\n${offered}\n\nWhen they pick one, do it, then offer the next steps again.`
        } To write to it as they watch, its skill (skill://${name}/SKILL.md) says how. Change it like any app, checked before it goes live: app_files({ app: "${name}" }), deploy_app with edits and preview: "<change>", check_app there as test people (people: ["alice", "bob"]; its controls show only to people signed in), then promote_app.`,
        trace,
      }
    }),

    remix_app: Effect.fn("tool.remix_app")(function* ({
      app,
      workspace: from,
      as,
    }: typeof RemixApp.parametersSchema.Type) {
      const trace = newTrace()

      yield* atLevel("live", "remix an app (the remix goes live)")
      const me = caller()
      const name = as ?? (yield* workspace().remixName(app, me.workspaceName))
      const problem = appNameProblem(name) ?? hostProblem(name, me.workspaceName)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      yield* deployAllowed()

      if (!(yield* mayUse(name))) return yield* outsideApps(name)

      // This workspace by its id, whatever name asked for it: a name it had before a rename is still this one, and its
      // apps are this agent's only as far as its own apps go.
      const asked =
        from === undefined || from === me.workspaceName ? null : yield* workspaceNames.named(from)

      const there = asked === null || asked.id === me.workspace ? null : asked

      if (there !== null && publicHost === "")
        return yield* new Refused({
          message:
            "this OpenBelt has no public host, so no app of another workspace is public here: remix an app of this workspace (leave workspace out)",
        })

      // An app of this workspace the caller's sign-in or token doesn't reach is no source either.
      if (there === null && !(yield* mayUse(app))) return yield* outsideApps(app)

      const made = yield* remote(
        workspace().remix(
          there === null
            ? { workspace: me.workspace, app, url: url(app) }
            : {
                workspace: there.id,
                app,
                url: publicUrl(me.origin, app, there.name, publicHost),
              },
          name,
          { email: me.user, person: me.person },
          {
            origin: me.origin,
            workspaceName: me.workspaceName,
            reach: me.level === "all",
            apps: me.apps,
          },
          trace,
        ),
      )

      return {
        app: name,
        url: url(name),
        files: made.files,
        docs: made.docs,
        needs: made.needs,
        next: `Send the person the url.${made.needs.length === 0 ? "" : ` Its functions name ${made.needs.join(", ")}, and a remix copies no secret: call set_secret({ app: "${name}", name }) for each and give the person the link it returns, where they type the value.`} Change it like any app, checked before it goes live: app_files({ app: "${name}" }), deploy_app with edits and preview: "<change>", check_app there, then promote_app.`,
        trace,
      }
    }),

    preview_reset: Effect.fn("tool.preview_reset")(function* ({
      env,
      app,
    }: typeof PreviewReset.parametersSchema.Type) {
      const trace = newTrace()

      yield* atLevel("draft", "reset a preview environment")
      const problem = envNameProblem(env)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      const found = yield* workspace().environment(env)

      if (found === null) return yield* yield* noEnvironment(env)

      const visible = yield* Effect.filter(found.apps, (other) =>
        Effect.map(
          workspace().appStanding(other, caller().person, caller().apps),
          (standing) => standing !== null && standing.reached && standing.standing !== "none",
        ),
      )

      if (visible.length === 0) return yield* yield* noEnvironment(env)

      if (app !== undefined && !visible.includes(app)) {
        return yield* new Refused({
          message: `${app} isn't in preview environment "${env}"; its apps are ${visible.join(", ")}`,
        })
      }

      if (app === undefined && visible.length < found.apps.length) {
        return yield* new Refused({
          message: `preview environment "${env}" holds another app you cannot reset; pass app: "<name>" to reset one of your apps`,
        })
      }

      const targets = yield* Effect.forEach(app === undefined ? visible : [app], (name) =>
        Effect.gen(function* () {
          const opened = yield* appOf(name)

          yield* through(name, opened.me, "change", env, "reset its preview")

          return { name, target: opened.target }
        }),
      )

      const reset = yield* Effect.forEach(targets, ({ name, target }) =>
        Effect.map(target.resetEnv(env, trace), ({ deleted }) => ({ app: name, deleted })),
      )

      yield* wrote(env)

      return { env, apps: reset, deleted: reset.reduce((n, r) => n + r.deleted, 0), trace }
    }),

    app_list: Effect.fn("tool.app_list")(function* ({
      owner: asked,
      sort,
      limit,
      offset,
    }: typeof AppListTool.parametersSchema.Type) {
      const owner = asked === "me" ? caller().user : (asked ?? "")
      const from = offset ?? 0

      const page = yield* workspace().appsPage(
        caller().person,
        {
          q: "",
          owner,
          sort: sort ?? "updated",
          offset: from,
          limit: limit ?? APP_LIST_DEFAULT,
        },
        caller().apps,
      )

      const next = from + page.apps.length

      return {
        apps: page.apps.map((a) => ({
          app: a.name,
          title: a.title,
          url: url(a.name),
          description: a.description,
          owner: a.owner,
          updated: a.updated ?? a.created,
        })),
        total: page.total,
        nextOffset: next < page.total && page.apps.length > 0 ? next : null,
        trace: newTrace(),
      }
    }),

    app_info: Effect.fn("tool.app_info")(function* ({
      app,
    }: typeof AppInfoTool.parametersSchema.Type) {
      const { record, view, target, me } = yield* appOf(app)
      // The owner and admins see everything; anyone else, the samples their read rules allow and only their own uploads.
      const reads = can(me, "read", "live")
      const owns = can(me, "inspect", "live").allow

      const info = yield* target.info(
        reads.allow
          ? readerFor(me, reads)
          : { audience: "workspace", me: me.user, groups: me.groups },
      )

      const rawEnvs = yield* workspace().environments(record.id)

      const known = new Map(
        yield* Effect.forEach(rawEnvs, (e) =>
          Effect.map(
            Effect.filter(e.apps, (other) =>
              other === app
                ? Effect.succeed(true)
                : Effect.map(
                    workspace().appStanding(other, caller().person, caller().apps),
                    (standing) =>
                      standing !== null && standing.reached && standing.standing !== "none",
                  ),
            ),
            (visibleApps) => [e.env, { ...e, apps: visibleApps }] as const,
          ),
        ),
      )

      const uploaded = yield* target.filesList(undefined)

      const workspaceBytes = (yield* workspace().filesUsage()).reduce((n, row) => n + row.bytes, 0)

      const pub = info.version === null ? null : publicOf(app, yield* target.config(info.version))
      const effectiveView: AppView = pub !== null ? "public" : view

      const answer = {
        app,
        url: url(app),
        view: effectiveView,
        public: pub,
        owner: record.owner,
        description: record.description,
        ...info,
        webhooks: info.webhooks.map(({ path, ...hook }) => ({
          ...hook,
          url: `${hostOf(app)}/${path}`,
        })),
        environments: info.environments.map(({ env, version, collections }) => {
          const about = known.get(env)

          return {
            env,
            version,
            previewUrl: previewUrl(app, env),
            note: about?.note ?? "",
            apps: about?.apps ?? [app],
            lastWrite: about?.lastWrite ?? "",
            by: about?.by ?? "",
            collections,
          }
        }),
        trace: newTrace(),
      }

      // Uploads off (files.ts UPLOADS): an agent isn't told about them at all.
      if (!uploads) return answer

      return {
        ...answer,
        uploads: {
          count: uploaded.length,
          bytes: uploaded.reduce((n, f) => n + f.size, 0),
          workspaceBytes,
          workspaceLimit: Runtime.fileLimits.workspace === 0 ? null : Runtime.fileLimits.workspace,
          fileLimit: Runtime.fileLimits.file,
          recent: uploaded
            .filter((f) => owns || f.author === me.user)
            .slice(0, 20)
            .map((f) => ({
              id: f.id,
              url: `${hostOf(app)}/a/${app}${f.env === "" ? "" : `/_preview/${encodeURIComponent(f.env)}`}/_files/${f.id}`,
              name: f.name,
              type: f.type,
              size: f.size,
              author: f.author,
              env: f.env === "" ? null : f.env,
              created: f.created,
            })),
        },
      }
    }),

    app_files: Effect.fn("tool.app_files")(function* (
      params: typeof AppFiles.parametersSchema.Type,
    ) {
      const { app, version, paths, around, lines } = params
      const { target } = yield* appOf(app)

      const part =
        around === undefined && lines === undefined
          ? undefined
          : { around, lines, context: params.context ?? 10 }

      const read = yield* remote(target.contents(version, paths, part))

      return { app, ...read, trace: newTrace() }
    }),

    app_diff: Effect.fn("tool.app_diff")(function* ({
      app,
      from,
      to,
      paths,
      offset,
    }: typeof AppDiff.parametersSchema.Type) {
      const { target } = yield* appOf(app)
      const found = yield* remote(target.diff(from, to, paths))
      const start = Math.min(offset ?? 0, found.text.length)

      const page = diffPage(found.text, start, DIFF_PAGE, (next) =>
        appDiffCall(app, found.from, found.to, paths, next),
      )

      return {
        app,
        from: found.from,
        to: found.to,
        changed: found.changed,
        diff: page.text,
        total: found.text.length,
        next: page.next,
        trace: newTrace(),
      }
    }),
  }
}
