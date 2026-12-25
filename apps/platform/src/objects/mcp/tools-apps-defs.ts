import {
  AppEdit,
  AppFile,
  AppInfo,
  AppName,
  Collection,
  Deployed,
  FileContent,
  LineRange,
  PublicView,
  Refused,
} from "@openbelt/model"
import { EnvParam, Reach, Traced } from "./remote.ts"
import { Tool } from "effect/ai"
import * as Schema from "effect/Schema"

const confirmRuleRemoval = Schema.optionalKey(Schema.Array(Collection)).annotate({
  description:
    "Only after reviewing lost access rules, name each populated collection that may lose its rule. Applies to one app.",
})

export const DeployApp = Tool.make("deploy_app", {
  description:
    'Publish an app\'s files as a new version; the first deploy creates the app (its name is then yours). Without preview it goes live at once; with preview: "<env>" it goes into that preview environment, over its own data, and promote_app takes it live. To change an app, read it with app_files, then send edits ({ path, find, replace }) with base_version. Format HTML, CSS and JS across multiple lines rather than minifying. The result has the URL, who can open it (reach), the public URL and what anyone reaches there when openbelt.json has "public" (public), and, for edits, a diff. If anything is wrong nothing deploys, and the refusal says what to fix.',
  parameters: Schema.Struct({
    app: AppName,
    confirm_rule_removal: confirmRuleRemoval,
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
    create_only: Schema.optionalKey(Schema.Boolean).annotate({
      description: "Refuse if the name is already taken, even by you",
    }),
    expected_app_id: Schema.optionalKey(Schema.String).annotate({
      description: "Only deploy to this exact app_id from app_files or deploy_app",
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
    widgetPreview: Schema.optionalKey(Schema.String).annotate({
      description:
        'Estimated iPhone layouts at all three sizes. Open this URL or use check_app with path "_widget-preview" and the same preview environment for an automatic screenshot.',
    }),
    app_id: Schema.String,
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
    confirm_rule_removal: confirmRuleRemoval,
    apps: Schema.optionalKey(Schema.Array(AppName).check(Schema.isMinLength(1))).annotate({
      description: "With env: the apps to take live together",
    }),
    env: Schema.optionalKey(Schema.String).annotate({
      description: "The preview environment whose versions go live",
    }),
    expected_app_id: Schema.optionalKey(Schema.String).annotate({
      description: "For a single app, refuse if its app_id changed",
    }),
    expected_version: Schema.optionalKey(Schema.String).annotate({
      description: "For one preview, only promote this exact version",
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
    "Move an app to Trash for 30 days: its link 404s at once, open pages close, schedules pause, and a new app can take the name. Restore it within 30 days with app_restore, or pass permanent: true to permanently destroy an active or trashed app right away. Ask the person first, naming the app, unless they asked for this delete. Only the app's owner or a workspace admin may.",
  parameters: Schema.Struct({
    app: Schema.String.annotate({
      description: "The app's name (or trashed app id when permanent is true)",
    }),
    confirm: Schema.String.annotate({
      description: "The app's name (or id) again, to confirm",
    }),
    permanent: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "Delete permanently right now instead of keeping in Trash for 30 days (also purges an app already in Trash)",
    }),
  }),
  success: Traced({
    deleted: Schema.String.annotate({ description: "The app's name, now free" }),
    id: Schema.String.annotate({ description: "The deleted app's permanent id" }),
    permanent: Schema.Boolean.annotate({
      description: "True when permanently destroyed, false when moved to Trash for 30 days",
    }),
    purgeAt: Schema.NullOr(Schema.String).annotate({
      description: "ISO timestamp when the trashed app will be permanently deleted, or null",
    }),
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
export const APP_LIST_DEFAULT = 20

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
    app_id: Schema.String,
    files: Schema.Array(FileContent),
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Read App Files")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const DEPLOY_DIFF = 4000

export const DIFF_PAGE = 16_000

export const appDiffCall = (
  app: string,
  from: string | null,
  to: string,
  paths: ReadonlyArray<string> | undefined,
  offset: number,
) =>
  `app_diff({ app: "${app}", from: "${from ?? ""}", to: "${to}"${paths === undefined ? "" : `, paths: ${JSON.stringify(paths)}`}, offset: ${offset} })`

export const diffPage = (
  text: string,
  offset: number,
  size: number,
  more: (next: number) => string,
) => {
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
