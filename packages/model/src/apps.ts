import * as Schema from "effect/Schema"
import { RuleSet } from "./config.ts"

export const deviceTargets = ["widget", "mac", "menubar"] as const

export const DeviceTarget = Schema.Literals(deviceTargets)

export type DeviceTarget = typeof DeviceTarget.Type

export const AppFile = Schema.Struct({
  path: Schema.String.annotate({
    description: 'Path inside the app, e.g. "index.html" or "css/app.css"',
  }),
  content: Schema.optionalKey(Schema.String).annotate({
    description: "The file's text",
  }),
  base64: Schema.optionalKey(Schema.String).annotate({
    description:
      "The file's bytes in base64, instead of content, for a binary file or text that must stay byte-exact. A model copying base64 can drop characters: for a stored file, send file instead",
  }),
  file: Schema.optionalKey(Schema.String).annotate({
    description:
      "Instead of content or base64: the id of one of this app's stored files, whose bytes become this file, with no base64",
  }),
  blob: Schema.optionalKey(Schema.String).annotate({
    description:
      "Instead of content, base64, or file: the 64-character lowercase SHA-256 hex digest of a deploy blob pre-uploaded to /_deploy/<app>/blobs/<hash>",
  }),
})

export type AppFile = typeof AppFile.Type

export const AppEdit = Schema.Struct({
  path: Schema.String.annotate({ description: 'An existing text file, e.g. "app.js"' }),
  find: Schema.String.annotate({
    description:
      "Text copied exactly from the file (indentation and line breaks included) that occurs exactly once in it, as the earlier edits left it; a line or a few is usually enough",
  }),
  replace: Schema.String.annotate({ description: 'What find becomes ("" removes it)' }),
})

export type AppEdit = typeof AppEdit.Type

export const LineRange = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[1-9][0-9]*(-[1-9][0-9]*)?$/, {
      description: 'A 1-based line range like "40-80", or one line like "40"',
      message: 'lines is a 1-based line range like "40-80", or one line like "40"',
    }),
  ),
)

const Excerpt = Schema.Struct({
  from: Schema.Number.annotate({ description: "First line (1-based)" }),
  to: Schema.Number.annotate({ description: "Last line" }),
  text: Schema.String.annotate({
    description:
      "Lines from-to as in the file, except lines past 400 characters, cut around the match and marked ⟪… N chars⟫ (never copy that marker into a find)",
  }),
})

export type Excerpt = typeof Excerpt.Type

export const Deployed = Schema.Struct({
  app: Schema.String,
  url: Schema.String,
  version: Schema.String,
  live: Schema.Boolean.annotate({
    description: "false for a preview: the live app still serves its previous version",
  }),
  env: Schema.optionalKey(Schema.String).annotate({
    description: "The preview environment this version now runs in (preview deploys only)",
  }),
  previewUrl: Schema.optionalKey(Schema.String).annotate({
    description:
      "Where this version runs in the environment, over the environment's data (preview deploys only)",
  }),
  seeded: Schema.optionalKey(
    Schema.Struct({
      docs: Schema.Number.annotate({ description: "Live documents copied into the environment" }),
      capped: Schema.Boolean.annotate({
        description: "true: the app has more live documents than the cap; the newest were copied",
      }),
      skipped: Schema.optionalKey(Schema.String).annotate({
        description: "Why nothing was copied: the environment already had this app's data",
      }),
    }),
  ).annotate({ description: 'What seed: "live" copied' }),
  previous: Schema.NullOr(Schema.String).annotate({
    description:
      "The version this one replaced: the live one, or for a preview deploy the one the environment ran (null when it's new there)",
  }),
  changed: Schema.Array(Schema.String).annotate({
    description:
      "Paths this version adds, changes or removes compared to base_version (the live version without one)",
  }),
  diff: Schema.optionalKey(Schema.String).annotate({
    description:
      "With edits: a unified diff of the edited files against base_version. Past 4 KB it's cut, and its last line is the app_diff call that reads on",
  }),
  files: Schema.Number,
  uploaded: Schema.Number,
  bytes: Schema.Number,
  warnings: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: "What deployed but may not do what you meant, e.g. a rule nobody can pass",
  }),
})

const VersionEntry = Schema.Struct({
  version: Schema.String,
  kind: Schema.Literals(["full", "patch"]).annotate({
    description:
      "full: deployed as the whole app; patch: edits or keep_others, on top of another version",
  }),
  by: Schema.String,
  deployedAt: Schema.String,
  promotedAt: Schema.NullOr(Schema.String).annotate({
    description: "When it last went live; null for a preview that never did",
  }),
  files: Schema.Number,
})

export type VersionEntry = typeof VersionEntry.Type

const CollectionSummary = Schema.Struct({
  name: Schema.String,
  about: Schema.NullOr(Schema.String).annotate({
    description: "What a document in it holds, from the app's openbelt.json (null: not described)",
  }),
  holds: Schema.optionalKey(Schema.String).annotate({
    description:
      "The TypeScript type its openbelt.json schema holds every write to (left out: no schema, any JSON)",
  }),
  indexes: Schema.optionalKey(Schema.Array(Schema.Array(Schema.String))).annotate({
    description:
      "Declared secondary index tuples from openbelt.json (left out: none); list({ where, orderBy }) requires a covering index",
  }),
  search: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description:
      "Declared full-text search field paths from openbelt.json (left out: none); list({ search }) searches these fields",
  }),
  docs: Schema.Number,
  lastWrite: Schema.NullOr(Schema.String).annotate({
    description: "When a document in it was last added or changed",
  }),
  writable: Schema.Boolean.annotate({
    description: "Whether other apps' pages may write to it (openbelt.json writable)",
  }),
  rules: Schema.NullOr(
    Schema.Struct({
      key: Schema.String.annotate({
        description: 'The openbelt.json rules key: its name, or "v_*"',
      }),
      ...RuleSet.fields,
    }),
  ).annotate({
    description:
      "Who may read, create, update and delete its documents (openbelt.json rules). null: no rules, anyone may (unless app_info's unreadable says its openbelt.json can't be read: then nobody may).",
  }),
})

export type CollectionSummary = typeof CollectionSummary.Type

const Environment = Schema.Struct({
  env: Schema.String,
  note: Schema.String.annotate({ description: "What it's for, from deploy_app's note" }),
  apps: Schema.Array(Schema.String).annotate({ description: "The apps deployed into it" }),
  lastWrite: Schema.String.annotate({
    description: "Its last deploy or data write; 7 days after it, the environment is deleted",
  }),
  by: Schema.String.annotate({ description: "Who made that deploy or write" }),
})

export type Environment = typeof Environment.Type

export const Inventory = Schema.Struct({
  apps: Schema.Array(
    Schema.Struct({
      app: Schema.String,
      version: Schema.NullOr(Schema.String),
      docs: Schema.Number,
      /** Its live version's files read back (index.html's): a platform that can't read what it stored says false. */
      serves: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  environments: Schema.Array(Schema.String),
  tokens: Schema.Number,
})

export type Inventory = typeof Inventory.Type

const CollectionDetail = Schema.Struct({
  ...CollectionSummary.fields,
  sample: Schema.NullOr(Schema.Json).annotate({
    description:
      "The newest document's data, as an example (cut short past 1500 characters). A sample isn't a contract: about is.",
  }),
})

export type CollectionDetail = typeof CollectionDetail.Type

export const RunView = Schema.Struct({
  id: Schema.String,
  function: Schema.String,
  trigger: Schema.String.annotate({
    description:
      "What started it: page, app:<name> (another app's page), agent (call_function), schedule, webhook, data (a trigger) or later (ctx.later)",
  }),
  caller: Schema.NullOr(Schema.String).annotate({
    description: "Who it ran for; null for schedule, webhook, data and later runs",
  }),
  manual: Schema.NullOr(Schema.String).annotate({
    description: "Run by hand with call_function's `as`: who ran it",
  }),
  version: Schema.NullOr(Schema.String).annotate({
    description: "The version whose code ran",
  }),
  enqueuedBy: Schema.NullOr(Schema.String).annotate({
    description: "For data and later runs: the version that booked it",
  }),
  env: Schema.NullOr(Schema.String),
  started: Schema.String,
  ms: Schema.Number,
  attempts: Schema.Number.annotate({
    description:
      "How many times it ran: more than 1 when what it read changed before it could commit, so it ran again on the new data",
  }),
  reads: Schema.Number,
  writes: Schema.Number.annotate({
    description: "Documents it committed (0 when it failed)",
  }),
  outcome: Schema.Literals(["ok", "error"]),
  error: Schema.NullOr(
    Schema.Struct({
      kind: Schema.String.annotate({
        description:
          "threw, timeout, load, busy (it didn't start: the workspace's runs were busy past their line, or the server was restarting; send it again), conflict (what it read changed: it ran again until it didn't, or it had done something outside that a re-run would repeat), signature (a webhook that wasn't signed right), bad_input (its input doesn't fit its schema; it didn't run), output (its result doesn't fit its schema; nothing kept), input (a key reused with another input), kind (db.query of a function that isn't a query), check_readonly",
      }),
      message: Schema.String,
    }),
  ),
  key: Schema.NullOr(Schema.String).annotate({
    description: "Its idempotency key",
  }),
  replayed: Schema.Boolean.annotate({
    description: "Answered from an earlier run with the same key, without running",
  }),
  input: Schema.Struct({
    bytes: Schema.Number,
    hash: Schema.String,
    preview: Schema.String,
  }),
  result: Schema.NullOr(Schema.String).annotate({
    description: "What it returned, cut short",
  }),
  logs: Schema.Array(Schema.String).annotate({
    description: "The last console lines",
  }),
  trace: Schema.String.annotate({
    description: "app_logs with this trace shows the run",
  }),
})

export type RunView = typeof RunView.Type

const ScheduleView = Schema.Struct({
  function: Schema.String,
  cron: Schema.String,
  timezone: Schema.String,
  next: Schema.NullOr(Schema.String).annotate({
    description: "When it runs next (ISO, UTC)",
  }),
  last: Schema.NullOr(
    Schema.Struct({
      at: Schema.String,
      ok: Schema.Boolean,
      ms: Schema.Number,
      error: Schema.NullOr(Schema.String),
      trace: Schema.String.annotate({ description: "app_logs with this trace shows the run" }),
    }),
  ).annotate({ description: "Its last run; null before the first" }),
})

export type ScheduleView = typeof ScheduleView.Type

const FunctionSummary = Schema.Struct({
  name: Schema.String,
  about: Schema.String.annotate({
    description: "What it does, its input and its result, from the app's openbelt.json",
  }),
  kind: Schema.Literals(["function", "query"]).annotate({
    description:
      "function: reads and writes, all or nothing; query: reads only, and pages can watch it live (db.query(name).watch)",
  }),
  signature: Schema.String.annotate({
    description:
      "Its TypeScript signature: from its openbelt.json input/output schemas (checked on every call), or /* observed */ from its real calls when it declares none",
  }),
  call: Schema.NullOr(Schema.String).annotate({
    description:
      "How an agent runs it as you: call_function({ app, function, input }); null when only its own app runs it (a webhook's, a trigger's or an internal function)",
  }),
})

export type FunctionSummary = typeof FunctionSummary.Type

const FunctionDetail = Schema.Struct({
  ...FunctionSummary.fields,
  typed: Schema.Boolean.annotate({
    description:
      "true when openbelt.json declares its input schema: OpenBelt refuses input that doesn't fit before it runs",
  }),
  input: Schema.NullOr(Schema.Json).annotate({
    description:
      "Its input's JSON Schema: declared, or observed from real calls (null: no calls yet)",
  }),
  output: Schema.NullOr(Schema.Json).annotate({
    description: "Its result's JSON Schema: declared, or observed (null: no calls yet)",
  }),
  triggers: Schema.Array(Schema.String).annotate({
    description:
      'What runs it besides calls: "schedule", "webhook", "data:<op>:<collection>"; call_function with `as` runs it as any of them',
  }),
  last: Schema.NullOr(RunView).annotate({
    description: "Its last run; function_runs has more",
  }),
})

export type FunctionDetail = typeof FunctionDetail.Type

/** A webhook's deliveries refused before its function ran, kept as one count rather than as runs. */
export const HookRefusals = Schema.Struct({
  count: Schema.Number,
  at: Schema.String,
  error: Schema.String,
  trace: Schema.String,
})

const WebhookView = Schema.Struct({
  function: Schema.String,
  url: Schema.String.annotate({
    description:
      "Where outside systems POST it (verify token: webhook_secret shows the URL with its token)",
  }),
  verify: Schema.String,
  header: Schema.NullOr(Schema.String).annotate({
    description: "Where the signature goes",
  }),
  secret: Schema.String.annotate({
    description:
      'Whether it has one yet: webhook_secret makes it and shows it once (or, with "secret" in openbelt.json, whether that app secret is set)',
  }),
  refused: Schema.NullOr(HookRefusals).annotate({
    description:
      "Deliveries refused before the function ran (no or a bad signature, a wrong or expired signed link): how many, and the last one's time, reason and trace for app_logs; null: none. They aren't runs, so function_runs doesn't list them",
  }),
})

/** A published app on the public host, as deploy_app and app_info say it: where, and exactly what anyone there reaches. */
export const PublicView = Schema.NullOr(
  Schema.Struct({
    url: Schema.String.annotate({
      description: "The app's page for anyone, signed in or not: <app>--<workspace>.<public host>",
    }),
    reaches: Schema.Array(Schema.String).annotate({
      description:
        'What anyone there reaches: the files, then each collection with its ops and each function with the secrets and connections it may use (openbelt.json "public")',
    }),
  }),
).annotate({
  description:
    'null: not public (no openbelt.json "public" in the live version, or this OpenBelt has no public host). Otherwise the public URL and what anyone there reaches',
})

const UsageWindow = Schema.Struct({
  people: Schema.Number.annotate({ description: "People who opened its page, each once" }),
  opens: Schema.Number.annotate({ description: "Pages opened, by people and on the public host" }),
  visitors: Schema.Number.annotate({
    description: "Visitors on the public host, each counted once a day",
  }),
  runs: Schema.Number.annotate({ description: "Its functions' runs on live data" }),
  failed: Schema.Number.annotate({ description: "Of those runs, how many failed" }),
})

/**
 * Who can view an app: only its owner and the workspace's admins ("private"), every member ("workspace"), or anyone on the public
 * host too ("public"). The workspace keeps private or workspace; public is the live openbelt.json's "public" block, whatever that is.
 */
export const AppView = Schema.Literals(["private", "workspace", "public"])

export type AppView = typeof AppView.Type

export const AppLimitSource = Schema.Literals(["default", "override"])

export type AppLimitSource = typeof AppLimitSource.Type

export const AppLimitEntry = Schema.Struct({
  bytes: Schema.Number,
  source: AppLimitSource,
})

export type AppLimitEntry = typeof AppLimitEntry.Type

export const AppLimitsOverride = Schema.Struct({
  versionsMb: Schema.optionalKey(
    Schema.NullOr(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  ),
  maxFileMb: Schema.optionalKey(
    Schema.NullOr(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThan(0))),
  ),
  dataMb: Schema.optionalKey(
    Schema.NullOr(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  ),
  inlineMb: Schema.optionalKey(
    Schema.NullOr(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  ),
})

export type AppLimitsOverride = typeof AppLimitsOverride.Type

export const AppLimitsView = Schema.Struct({
  versions: AppLimitEntry,
  maxFile: AppLimitEntry,
  data: AppLimitEntry,
  inline: AppLimitEntry,
})

export type AppLimitsView = typeof AppLimitsView.Type

export const AppStorageView = Schema.Struct({
  inlineBytes: Schema.Number,
  externalBytes: Schema.Number,
  retainedBytes: Schema.Number,
})

export type AppStorageView = typeof AppStorageView.Type

export const AppInfo = Schema.Struct({
  app: Schema.String,
  title: Schema.NullOr(Schema.String).annotate({
    description: 'The app\'s openbelt.json "title" (display name), or null when unset',
  }),
  url: Schema.String,
  view: AppView.annotate({
    description:
      'Who can open it: "private" (owner and admins only), "workspace" (every workspace member), or "public" (anyone on the public host too)',
  }),
  public: PublicView,
  owner: Schema.String,
  usage: Schema.Struct({
    last7: UsageWindow,
    last30: UsageWindow,
    lastOpened: Schema.NullOr(Schema.String).annotate({
      description: "The UTC day it was last opened, or null: never",
    }),
  }).annotate({
    description:
      "How much it's used, in UTC days with today: the last 7 and 30. Page opens in a browser count (not agents' calls or check_app); preview environments don't",
  }),
  version: Schema.NullOr(Schema.String).annotate({ description: "The live version" }),
  deployedAt: Schema.NullOr(Schema.String),
  promotedAt: Schema.NullOr(Schema.String),
  files: Schema.Array(Schema.String),
  storage: Schema.optionalKey(AppStorageView).annotate({
    description:
      "Bytes held by this app's retained deploy versions: inline in SQLite, external in the file store, and their sum",
  }),
  limits: Schema.optionalKey(AppLimitsView).annotate({
    description:
      "Effective byte caps for this app's deployed versions, single deployed file, SQLite data, and inline SQLite blobs (0 means unlimited where allowed), each marked default or override",
  }),
  uploads: Schema.optionalKey(
    Schema.Struct({
      count: Schema.Number,
      bytes: Schema.Number,
      workspaceBytes: Schema.Number,
      workspaceLimit: Schema.NullOr(Schema.Number),
      fileLimit: Schema.Number,
      recent: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          url: Schema.String,
          name: Schema.NullOr(Schema.String),
          type: Schema.String,
          size: Schema.Number,
          author: Schema.String,
          env: Schema.NullOr(Schema.String),
          created: Schema.String,
        }),
      ),
    }).annotate({
      description:
        "Files people uploaded with files.put (not the app's source files): how many and their bytes, the workspace's bytes against its limit (null: none), the largest one file may be, and the newest 20",
    }),
  ),
  description: Schema.String,
  unreadable: Schema.NullOr(Schema.String).annotate({
    description:
      "null, unless this OpenBelt can't read the live version's openbelt.json (a later OpenBelt's, after a rollback): then why. Until the app is deployed again, every page read and write is refused, whatever collections' rules say",
  }),
  collections: Schema.Array(CollectionDetail).annotate({
    description: "The live data: what people see",
  }),
  functions: Schema.Array(FunctionDetail).annotate({
    description:
      "The live version's functions (openbelt.json functions), each with what triggers it and its last run: call_function runs one",
  }),
  webhooks: Schema.Array(WebhookView).annotate({
    description: "The live version's webhooks (openbelt.json webhooks)",
  }),
  secrets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      about: Schema.NullOr(Schema.String),
      hosts: Schema.NullOr(Schema.Array(Schema.String)).annotate({
        description: 'The hosts it may be sent to; null: any host in openbelt.json "network"',
      }),
      set: Schema.Boolean,
      at: Schema.NullOr(Schema.String),
    }),
  ).annotate({
    description:
      "The live openbelt.json's secrets and any set with set_secret: whether each is set (values are never shown)",
  }),
  network: Schema.Array(Schema.String).annotate({
    description: "The hosts the live version's functions may fetch (openbelt.json network)",
  }),
  ai: Schema.Union([Schema.Literal(false), Schema.Struct({ webSearch: Schema.Boolean })]).annotate({
    description:
      'Whether built-in AI inference is enabled (openbelt.json "ai"), and whether web search is allowed',
  }),
  skills: Schema.Array(
    Schema.Struct({
      uri: Schema.String,
      name: Schema.String,
      description: Schema.String,
      files: Schema.Number,
    }),
  ).annotate({
    description:
      "Its skills (Agent Skills): first the one OpenBelt writes on how to use it (skill://<app>/SKILL.md), then those in its skills/<name>/ folders. The skills tool reads one; MCP clients with skills support load them themselves",
  }),
  uses: Schema.Array(Schema.Struct({ connection: Schema.String, why: Schema.String })).annotate({
    description:
      "The connections the live version's functions call with ctx.connections (openbelt.json uses)",
  }),
  later: Schema.Array(
    Schema.Struct({
      function: Schema.String,
      at: Schema.String,
      key: Schema.String,
      env: Schema.NullOr(Schema.String).annotate({
        description: "The preview environment it runs in (null: live)",
      }),
      attempts: Schema.optionalKey(Schema.Number),
      maxRetries: Schema.optionalKey(Schema.Number),
      state: Schema.optionalKey(Schema.Literals(["pending", "retrying"])),
      lastError: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ).annotate({
    description: "Runs booked with ctx.later that haven't run yet (the next 20)",
  }),
  schedules: Schema.Array(ScheduleView).annotate({
    description:
      "The live version's schedules (openbelt.json schedules): when each runs next, and its last run",
  }),
  environments: Schema.Array(
    Schema.Struct({
      ...Environment.fields,
      version: Schema.String.annotate({ description: "The version this app runs there" }),
      previewUrl: Schema.String,
      collections: Schema.Array(CollectionSummary).annotate({
        description: "This app's data in the environment",
      }),
    }),
  ).annotate({ description: "The preview environments this app is deployed into" }),
  versions: Schema.Array(VersionEntry).annotate({
    description: "The last 20 versions, newest first; promote_app makes any of them live",
  }),
})

export const FileContent = Schema.Struct({
  path: Schema.String,
  size: Schema.Number,
  content: Schema.optionalKey(Schema.String),
  base64: Schema.optionalKey(Schema.String),
  omitted: Schema.optionalKey(
    Schema.String.annotate({ description: "Why content isn't here, and how to get it" }),
  ),
  lineCount: Schema.optionalKey(
    Schema.Number.annotate({ description: "With around or lines: the file's line count" }),
  ),
  excerpts: Schema.optionalKey(
    Schema.Array(Excerpt).annotate({
      description: "With around or lines: just those parts of the file, instead of content",
    }),
  ),
})

export type FileContent = typeof FileContent.Type

export const LogLine = Schema.Struct({
  at: Schema.String,
  level: Schema.Literals(["info", "warn", "error"]),
  trace: Schema.String,
  app: Schema.String,
  message: Schema.String,
})

export type LogLine = typeof LogLine.Type

const AppRecord = Schema.Struct({
  name: Schema.String,
  id: Schema.String,
  owner: Schema.String,
  created: Schema.String,
  description: Schema.String,
})

export type AppRecord = typeof AppRecord.Type

/** Why a member may not open a private app: only its owner and the workspace's admins may. */
export const privateApp = (app: string, workspace: string) =>
  `"${app}" is private: only its owner and admins of ${workspace} can open it. Ask its owner to share it with the workspace.`

/** What the workspace keeps of an app's view: public comes from its openbelt.json. */
export const StoredView = Schema.Literals(["private", "workspace"])

export type StoredView = typeof StoredView.Type
