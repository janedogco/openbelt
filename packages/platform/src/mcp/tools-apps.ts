import { can, readerFor } from "../door.ts"
import { appUrl, hostProblem } from "../hosts.ts"
import {
  AppEdit,
  AppFile,
  AppInfo,
  AppName,
  appNameProblem,
  Deployed,
  envNameProblem,
  FileContent,
  LineRange,
  PublicView,
  Refused,
  WorkspaceName,
} from "../model.ts"
import { publicUrl } from "../public.ts"
import { signedOutWarnings } from "../rules.ts"
import * as Runtime from "../runtime/index.ts"
import { STARTERS } from "../starters.ts"
import { type McpContext } from "./context.ts"
import { envOf, EnvParam, newTrace, Reach, remote, Traced } from "./remote.ts"
import { Tool } from "effect/ai"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"

export const DeployApp = Tool.make("deploy_app", {
  description:
    'Publish an app\'s files as a new version; the first deploy creates the app (its name is then yours). Without preview it goes live at once; with preview: "<env>" it goes into that preview environment, over its own data, and promote_app takes it live. To change an app, read it with app_files, then send edits ({ path, find, replace }) with base_version. The result has the URL, who can open it (reach), the public URL and what anyone reaches there when openbelt.json has "public" (public), and, for edits, a diff. If anything is wrong nothing deploys, and the refusal says what to fix.',
  parameters: Schema.Struct({
    app: AppName,
    files: Schema.optionalKey(Schema.Array(AppFile)).annotate({
      description:
        "Whole files: the whole app, or with edits or keep_others only new or rewritten files. Leave it out with keep_others: true to deploy the app as it is (into a preview environment).",
    }),
    edits: Schema.optionalKey(Schema.Array(AppEdit)).annotate({
      description:
        'Changes to base_version\'s text files, applied in order (a later edit sees the earlier ones), e.g. [{ path: "app.js", find: "const title = \'Standup\'", replace: "const title = \'Daily standup\'" }]. Any edits make the deploy a patch; one bad edit refuses them all.',
    }),
    preview: Schema.optionalKey(EnvParam).annotate({
      description:
        "A preview environment's name: 1-40 lowercase letters, digits and dashes, named after the change (\"triage\"). Don't go live; deploy into that environment (made on first use) and return its previewUrl. Put every app the change touches in the same one. A patch without base_version goes on the version already there.",
    }),
    seed: Schema.optionalKey(Schema.Literal("live")).annotate({
      description:
        "With preview: copy this app's newest 5000 live documents into the environment, once, while its data there is empty. Default: it starts empty.",
    }),
    note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))).annotate({
      description:
        "With preview: what the environment is for, shown in app_info and to anyone else who deploys into it, so teammates know whose work it is",
    }),
    base_version: Schema.optionalKey(Schema.String).annotate({
      description:
        "The version your edits and files start from: from app_files, app_info, or your last deploy_app (a preview's too). Default: the live version, or with preview, the app's version in that environment once it's deployed there (so fixes pile up). A deploy that would undo someone else's newer change is refused, and nothing changes.",
    }),
    keep_others: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "true: a patch. Files you don't send stay as they are in base_version (by default the live version, or with preview the app's version in that environment). Default false: the new version is exactly files.",
    }),
    delete: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
      description: "With edits or keep_others: true, paths to remove",
    }),
    description: Schema.optionalKey(Schema.String).annotate({
      description:
        "One line for the workspace's app list (an openbelt.json description, when the app has one, wins)",
    }),
  }),
  success: Traced({
    ...Deployed.fields,
    url: Schema.String.annotate({
      description:
        "Where people open it: the app in the workspace's frame, in a browser. Give this link to people, with a page's path after it (url + \"/about.html\")",
    }),
    host: Schema.String.annotate({
      description:
        "The app's own host, where its pages and data are served: for curl or fetch, not for people (url is theirs). url answers anything but a browser with a 302 here, signed in or not; to see a page as a person does, use check_app (never make the app public to test it)",
    }),
    reach: Reach,
    public: PublicView,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Deploy App")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

export const PromoteApp = Tool.make("promote_app", {
  description:
    "Make versions live. { apps: [...], env }: each app goes live with the version it runs in that preview environment, all or none (every app is checked first, and if one fails the others are put back). It's refused if an app's live version changed since its environment version was made, saying who and when. { app, version }: one version, e.g. an earlier one to roll back to (app_info lists the last 20). Open pages reload. It never copies data: live apps keep their live data.",
  parameters: Schema.Struct({
    apps: Schema.optionalKey(Schema.Array(AppName).check(Schema.isMinLength(1))).annotate({
      description: "With env: the apps to take live together",
    }),
    env: Schema.optionalKey(Schema.String).annotate({
      description: "The preview environment whose versions go live",
    }),
    app: Schema.optionalKey(AppName).annotate({ description: "With version: one app" }),
    version: Schema.optionalKey(Schema.String),
  }),
  success: Traced({
    reach: Reach,
    promoted: Schema.Array(
      Schema.Struct({
        app: Schema.String,
        url: Schema.String,
        version: Schema.String,
        previous: Schema.NullOr(Schema.String).annotate({
          description: "The version that was live before: promote it to undo this",
        }),
      }),
    ),
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Promote Preview to Live")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

export const AppDelete = Tool.make("app_delete", {
  description:
    "Delete an app for good: every version, its data, files, functions' runs and logs, its preview environments and the connections allowed to it. Its link 404s at once, its open pages reload, and a new app can take the name. There is no undo: ask the person first, naming the app, unless they asked for this delete. Only the app's owner or a workspace admin may.",
  parameters: Schema.Struct({
    app: AppName,
    confirm: Schema.String.annotate({
      description: "The app's name again, to confirm",
    }),
  }),
  success: Traced({
    deleted: Schema.String.annotate({ description: "The app's name, now free" }),
  }),
  failure: Refused,
})

export const StarterList = Tool.make("starter_list", {
  description:
    "The starter apps you can add to the workspace: tested apps, each live in a second with its first data and a skill of its own. One for each pick docs page start offers (messages, journal, tasks, sketch), pulse, a live view of the others, and cut, a video editor. starter_add adds one.",
  parameters: Tool.EmptyParams,
  success: Traced({
    starters: Schema.Array(
      Schema.Struct({
        starter: Schema.String,
        description: Schema.String,
        added: Schema.NullOr(Schema.String).annotate({
          description: "The app it already is in this workspace, or null",
        }),
      }),
    ),
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "List Starter Apps")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const StarterAdd = Tool.make("starter_add", {
  description:
    "Add a starter app (starter_list) to the workspace as yours: a tested app with its first data and a skill, live at once. When someone picks one of docs page start's picks, add it instead of building it, then change it like any app (app_files, then deploy_app with edits). Adding the same starter again changes nothing.",
  parameters: Schema.Struct({
    starter: Schema.String.annotate({ description: 'A starter\'s name, e.g. "tasks"' }),
    app: Schema.optionalKey(AppName).annotate({
      description:
        "The app's name, if not the starter's (when the workspace already has one by that name)",
    }),
  }),
  success: Traced({
    app: Schema.String,
    url: Schema.String,
    added: Schema.Boolean.annotate({
      description: "false: it was already in the workspace, and nothing changed",
    }),
    next: Schema.String,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Add Starter App")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const RemixApp = Tool.make("remix_app", {
  description:
    "Remix an app: a new app in this workspace, the caller's own, made from another app and live at once. It copies the live version's files (functions and skills too) and the documents the caller may read, with their ids and authors; never a secret's value or a connection, and the remix isn't public until its owner makes it so. app is an app of this workspace the caller can open, or with workspace a public app of another workspace (https://<app>--<workspace>.<public host>). needs lists the secrets its functions name that the remix has no value for: set each with set_secret. Then change it like any app (app_files, deploy_app with edits).",
  parameters: Schema.Struct({
    app: AppName.annotate({ description: "The app to remix" }),
    workspace: Schema.optionalKey(WorkspaceName).annotate({
      description:
        "The workspace of a public app, when it isn't this one: the part after -- in its public address",
    }),
    as: Schema.optionalKey(AppName).annotate({
      description:
        "The remix's name. Default: the app's name with -remix (potluck-remix); give one when this workspace already has an app by that name",
    }),
  }),
  success: Traced({
    app: Schema.String,
    url: Schema.String,
    files: Schema.Number,
    docs: Schema.Number.annotate({
      description: "How many documents were copied",
    }),
    needs: Schema.Array(Schema.String).annotate({
      description: "Secrets its functions name that the remix has no value for yet",
    }),
    next: Schema.String,
  }),
  failure: Refused,
})

export const PreviewReset = Tool.make("preview_reset", {
  description:
    "Delete a preview environment's data on every app in it (or only app's), to start a test over. The versions there stay; live data is untouched; open pages in the environment reload. An environment with no deploys or writes for 7 days is deleted by itself.",
  parameters: Schema.Struct({
    env: Schema.String,
    app: Schema.optionalKey(AppName).annotate({ description: "Only this app's data there" }),
  }),
  success: Traced({
    env: Schema.String,
    apps: Schema.Array(Schema.Struct({ app: Schema.String, deleted: Schema.Number })),
    deleted: Schema.Number,
  }),
  failure: Refused,
})

export const AppInfoTool = Tool.make("app_info", {
  description:
    "An app's URL (and public: its public URL or null), owner, live version and files (unreadable: null, or why openbelt.json couldn't be read; pages and functions stop until redeployed), last 20 versions, usage, live collections (about, docs, lastWrite, writable, rules, sample: newest document you may read), functions (kind, signature, schemas, own tool, triggers: schedule, webhook, data:<op>:<collection>, last run), reach (network, secrets and set status, uses), webhooks (URL, verify, secret set), ctx.later runs, schedules (next, last) and preview environments (version, previewUrl, note, other apps, collections).",
  parameters: Schema.Struct({ app: AppName }),
  success: Traced(AppInfo.fields),
  failure: Refused,
})
  .annotate(Tool.Title, "Get App Details")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

/** How many apps one page of app_list holds by default, and at most. */
const APP_LIST_DEFAULT = 20

const APP_LIST_MAX = 50

export const AppListTool = Tool.make("app_list", {
  description: `Every app in the workspace, a page at a time: name, URL, description, owner and last update, with total (how many match) and nextOffset (null on the last page). owner (an email, or "me") lists the apps one person made; sort is updated (default, newest first), created or name; limit 1-${APP_LIST_MAX}, default ${APP_LIST_DEFAULT}. To find an app for a job, search({ query }) instead.`,
  parameters: Schema.Struct({
    owner: Schema.optionalKey(
      Schema.String.annotate({
        description: 'Only the apps this person made: their email, or "me"',
      }),
    ),
    sort: Schema.optionalKey(
      Schema.Literals(["updated", "created", "name"]).annotate({
        description: "updated (default, newest first), created or name",
      }),
    ),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: APP_LIST_MAX })).annotate({
        description: `1-${APP_LIST_MAX}, default ${APP_LIST_DEFAULT}`,
      }),
    ),
    offset: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: "The nextOffset the previous page gave",
      }),
    ),
  }),
  success: Traced({
    apps: Schema.Array(
      Schema.Struct({
        app: Schema.String,
        title: Schema.NullOr(Schema.String),
        url: Schema.String,
        description: Schema.String,
        owner: Schema.String,
        updated: Schema.String,
      }),
    ),
    total: Schema.Number,
    nextOffset: Schema.NullOr(Schema.Number),
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "List Apps")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const AppFiles = Tool.make("app_files", {
  description:
    'A version\'s source files with their contents (default: the live version), and that version to pass to deploy_app as base_version. Read it before changing an app. Text comes back as content, binary files as base64. One result carries about 400 KB of content in all: files past that are listed with omitted (ask for them by path). For just the part you\'ll edit, pass around (text to look for) or lines ("40-80"): text files then come back as excerpts ({ from, to, text }) instead of content, and files without a match are left out. E.g. app_files({ app, paths: ["app.js"], around: "function render", context: 20 }).',
  parameters: Schema.Struct({
    app: AppName,
    version: Schema.optionalKey(
      Schema.String.annotate({ description: "Any of the last 20 versions, e.g. a preview's" }),
    ),
    paths: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({ description: "Only these files (default: all)" }),
    ),
    around: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Return only the places this text occurs (exact, case-sensitive), with context lines either side",
      }),
    ),
    context: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200 })).annotate({
        description: "Lines either side of each around match, 0-200 (default 10)",
      }),
    ),
    lines: Schema.optionalKey(LineRange),
  }),
  success: Traced({
    app: Schema.String,
    version: Schema.String,
    files: Schema.Array(FileContent),
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Read App Files")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const DEPLOY_DIFF = 4000

const DIFF_PAGE = 16_000

const appDiffCall = (
  app: string,
  from: string | null,
  to: string,
  paths: ReadonlyArray<string> | undefined,
  offset: number,
) =>
  `app_diff({ app: "${app}", from: "${from ?? ""}", to: "${to}"${paths === undefined ? "" : `, paths: ${JSON.stringify(paths)}`}, offset: ${offset} })`

const diffPage = (text: string, offset: number, size: number, more: (next: number) => string) => {
  const window = text.slice(offset, offset + size)
  const end = offset + size >= text.length ? text.length : offset + size
  const lineEnd = window.lastIndexOf("\n")
  const next = end === text.length ? null : lineEnd > size / 2 ? offset + lineEnd + 1 : end
  const shown = next === null ? text.slice(offset) : text.slice(offset, next)

  return {
    text:
      next === null
        ? shown
        : `${shown}${shown.endsWith("\n") ? "" : "\n"}... (cut at ${next} of ${text.length} characters: ${more(next)} shows the rest)`,
    next,
  }
}

export const AppDiff = Tool.make("app_diff", {
  description: `What changed between two of an app's versions, as a unified diff, ${DIFF_PAGE / 1000} KB a page: e.g. the rest of a deploy_app diff that was cut (its last line gives this call). Lines past 400 characters are cut around the change, marked ⟪… N chars⟫.`,
  parameters: Schema.Struct({
    app: AppName,
    from: Schema.String.annotate({ description: "The earlier version, e.g. your base_version" }),
    to: Schema.optionalKey(Schema.String).annotate({
      description: "The later version (default: the live one)",
    }),
    paths: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
      description: "Only these files (default: every file that differs)",
    }),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
      description: "Where in the diff to start, in characters: the next value from the last page",
    }),
  }),
  success: Traced({
    app: Schema.String,
    from: Schema.String,
    to: Schema.String,
    changed: Schema.Array(Schema.String).annotate({
      description: "Every path that differs between the two versions",
    }),
    diff: Schema.String,
    total: Schema.Number.annotate({ description: "The whole diff's length in characters" }),
    next: Schema.NullOr(Schema.Number).annotate({
      description: "offset for the next page; null at the end",
    }),
  }),
  failure: Refused,
}).annotate(Tool.Readonly, true)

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
              'openbelt.json names no icon, so the app\'s tile shows its first letter: add "icon", the name of a Lucide icon that says what the app does (lucide.dev/icons, e.g. "scissors" for a video editor), "color" to go behind it, and "title" for its human-readable display name',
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

      yield* appOf(app)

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
      const { record, target, me } = yield* appOf(app)
      // The owner and admins see everything; anyone else, the samples their read rules allow and only their own uploads.
      const reads = can(me, "read", "live")
      const owns = can(me, "inspect", "live").allow

      const info = yield* target.info(
        reads.allow ? readerFor(me, reads) : { audience: "workspace", me: me.user },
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

      const answer = {
        app,
        url: url(app),
        public: info.version === null ? null : publicOf(app, yield* target.config(info.version)),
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
