import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"
import { APP_ICON_NAMES } from "./app-icons.ts"
import {
  APP_CATEGORY_IDS,
  AppCategory,
  AppTags,
  MAX_APP_TAG_LENGTH,
  MAX_APP_TAGS,
} from "./categories.ts"
import { type JsonSchema, JsonSchemaCodec } from "./contracts.ts"
import { cronProblem } from "./cron.ts"
import { type RuleOp, ruleProblem, unstatedOps } from "./rules.ts"
import { Collection, ConnectionKey, FunctionName, NetworkHost, SecretName } from "./ids.ts"

const CollectionKey = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,39}$|^[a-z0-9][a-z0-9_-]{0,38}\*$/, {
      description: 'a collection name, or a prefix ending in * (e.g. "posts" or "v_*")',
    }),
  ),
)

const RuleExpression = (op: RuleOp) =>
  Schema.String.check(Schema.makeFilter((source: string) => ruleProblem(op, source) ?? true))

export const RuleSet = Schema.Struct({
  read: Schema.String,
  create: Schema.String,
  update: Schema.String,
  delete: Schema.String,
})

const Rules = Schema.Record(
  CollectionKey,
  Schema.Struct({
    read: Schema.optionalKey(RuleExpression("read")),
    create: Schema.optionalKey(RuleExpression("create")),
    update: Schema.optionalKey(RuleExpression("update")),
    delete: Schema.optionalKey(RuleExpression("delete")),
  }),
).pipe(
  Schema.check(Schema.makeFilter((rules) => unstatedOps(rules) ?? true)),
  Schema.decodeTo(
    Schema.Record(CollectionKey, RuleSet),
    SchemaTransformation.passthroughSupertype(),
  ),
)

export const CONFIG_LIMITS = {
  title: 60,
  description: 300,
  tags: MAX_APP_TAGS,
  tagLength: MAX_APP_TAG_LENGTH,
  collection: 500,
  indexesPerCollection: 8,
  indexFields: 4,
  searchFields: 8,
  tools: 100,
  functions: 50,
  function: 500,
  schedules: 10,
  webhooks: 20,
  triggers: 20,
  secrets: 20,
  network: 20,
  uses: 10,
} as const

const CONFIG_HARD_LIMITS = {
  description: 450,
  collection: 750,
  function: 750,
} as const

const QUALIFIED_TOOL = /^[a-z][a-z0-9-]{0,29}\.[A-Za-z0-9_.-]{1,128}$/

const ToolBinding = Schema.Literals(["workspace", "viewer"])

export type ToolBinding = typeof ToolBinding.Type

export type AppTools = Readonly<Record<string, ToolBinding>>

const atMost = (max: number, what: string, hardMax = max) =>
  Schema.String.check(
    Schema.makeFilter(
      (text: string) =>
        text.length <= hardMax ||
        `${what} is ${text.length} characters, over the limit of ${max}; shorten it to one line`,
    ),
  )

const OwnerScheduleTool = Schema.String.check(
  Schema.makeFilter(
    (tool: string) =>
      QUALIFIED_TOOL.test(tool) ||
      `"${tool.slice(0, 80)}" is not an exact "<connection>.<tool>" name (wildcards like "*" are not allowed on owner schedules)`,
  ),
)

const OwnerScheduleTools = Schema.Array(OwnerScheduleTool).check(
  Schema.makeFilter((tools: ReadonlyArray<string>) => {
    if (tools.length > 50) return `an owner schedule lists at most 50 tools (got ${tools.length})`

    return (
      new Set(tools).size === tools.length ||
      "an owner schedule cannot repeat the same tool in tools"
    )
  }),
)

const OwnerScheduleAi = Schema.Struct({
  enabled: Schema.Boolean,
  functions: Schema.optionalKey(
    Schema.Array(FunctionName).check(
      Schema.makeFilter((fns: ReadonlyArray<string>) => {
        if (fns.length > 20)
          return `schedule ai.functions lists at most 20 functions (got ${fns.length})`

        return (
          new Set(fns).size === fns.length ||
          "schedule ai.functions cannot repeat the same function"
        )
      }),
    ),
  ),
})

export type OwnerScheduleAi = typeof OwnerScheduleAi.Type

const Schedule = Schema.Struct({
  cron: Schema.String,
  timezone: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Json),
  as: Schema.optionalKey(Schema.Literals(["workspace", "owner"])),
  tools: Schema.optionalKey(OwnerScheduleTools),
  ai: Schema.optionalKey(OwnerScheduleAi),
}).check(
  Schema.makeFilter(
    (schedule: {
      readonly cron: string
      readonly timezone?: string
      readonly as?: "workspace" | "owner"
      readonly tools?: ReadonlyArray<string>
      readonly ai?: OwnerScheduleAi
    }) => {
      const problem = cronProblem(schedule.cron, schedule.timezone)

      if (problem !== undefined) return problem

      if (schedule.as !== "owner") {
        if (schedule.tools !== undefined || schedule.ai !== undefined)
          return 'only schedules with "as": "owner" may declare "tools" or "ai"'

        return true
      }

      const hasTools = (schedule.tools?.length ?? 0) > 0
      const hasAi = schedule.ai?.enabled === true

      if (!hasTools && !hasAi)
        return 'an "as": "owner" schedule must declare at least one exact tool in "tools" or set "ai": { "enabled": true }'

      if (!hasAi && (schedule.ai?.functions?.length ?? 0) > 0)
        return 'schedule "ai.functions" requires "ai": { "enabled": true }'

      return true
    },
  ),
)

export type Schedule = typeof Schedule.Type

export const isOwnerSchedule = (schedule: Schedule | undefined): boolean => schedule?.as === "owner"

export const ownerScheduleToolsOf = (schedule: Schedule | undefined): ReadonlyArray<string> =>
  schedule?.as === "owner" ? [...(schedule.tools ?? [])].toSorted() : []

export const ownerScheduleAiOf = (
  schedule: Schedule | undefined,
): { readonly enabled: boolean; readonly functions: ReadonlyArray<string> } =>
  schedule?.as === "owner" && schedule.ai?.enabled === true
    ? { enabled: true, functions: [...(schedule.ai.functions ?? [])].toSorted() }
    : { enabled: false, functions: [] }

const Webhook = Schema.Struct({
  verify: Schema.Literals(["hmac-sha256", "github", "stripe", "token", "callback", "none"]),
  header: Schema.optionalKey(Schema.String),
  prefix: Schema.optionalKey(Schema.String),
  encoding: Schema.optionalKey(Schema.Literals(["hex", "base64"])),
  key: Schema.optionalKey(Schema.String),
  secret: Schema.optionalKey(SecretName),
}).check(
  Schema.makeFilter(
    (hook: { readonly verify: string; readonly secret?: string }) =>
      hook.secret === undefined ||
      ["hmac-sha256", "github", "stripe"].includes(hook.verify) ||
      `a webhook's "secret" names the app secret holding the signing secret its sender made, so it goes with "verify": "stripe", "github" or "hmac-sha256", not "${hook.verify}"`,
  ),
)

export type Webhook = typeof Webhook.Type

const TriggerOn = Schema.String.check(
  Schema.makeFilter(
    (on: string) =>
      /^(add|update|delete|set|write):[a-z0-9][a-z0-9_-]{0,39}$/.test(on) ||
      `"${on.slice(0, 60)}" isn't a data change: name one as "<op>:<collection>", op one of add, update, delete, set (add or update) or write (any of them), e.g. "add:members"`,
  ),
)

const Trigger = Schema.Struct({
  on: Schema.Union([TriggerOn, Schema.Array(TriggerOn)]),
})

type Trigger = typeof Trigger.Type

const collectionLine = atMost(
  CONFIG_LIMITS.collection,
  "this collection's line (what a document holds)",
  CONFIG_HARD_LIMITS.collection,
)

export const FIELD_PATH_PATTERN =
  /^[A-Za-z_][A-Za-z0-9_]{0,63}(?:\.[A-Za-z_][A-Za-z0-9_]{0,63}){0,3}$/

const INDEX_FIELD_PATTERN = /^-?[A-Za-z_][A-Za-z0-9_]{0,63}(?:\.[A-Za-z_][A-Za-z0-9_]{0,63}){0,3}$/

const IndexField = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(INDEX_FIELD_PATTERN, {
      description: 'a field path like "status" or "-createdAt" ("-" for descending)',
      message:
        'each index field is a field path like "status" or "-createdAt" (optional "-" for descending, segments of letters, digits and "_", up to 4 levels deep)',
    }),
  ),
)

const IndexTuple = Schema.Array(IndexField).check(
  Schema.makeFilter((fields: ReadonlyArray<string>) => {
    if (fields.length === 0 || fields.length > CONFIG_LIMITS.indexFields)
      return `each index lists 1 to ${CONFIG_LIMITS.indexFields} field paths, e.g. ["status", "-createdAt"]`

    const base = fields.map((f) => (f.startsWith("-") ? f.slice(1) : f))

    return (
      new Set(base).size === base.length ||
      `an index cannot repeat the same field (${fields.join(", ")})`
    )
  }),
)

const CollectionIndexes = Schema.Array(IndexTuple).check(
  Schema.makeFilter((indexes: ReadonlyArray<ReadonlyArray<string>>) => {
    if (indexes.length > CONFIG_LIMITS.indexesPerCollection)
      return `a collection declares at most ${CONFIG_LIMITS.indexesPerCollection} indexes (got ${indexes.length})`

    const seen = new Set(indexes.map((tuple) => JSON.stringify(tuple)))

    return seen.size === indexes.length || "a collection's indexes cannot repeat the same tuple"
  }),
)

const SearchField = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(FIELD_PATH_PATTERN, {
      description: 'a text field path like "title" or "meta.body"',
      message:
        'each search field is a field path like "title" or "meta.body" (segments of letters, digits and "_", up to 4 levels deep)',
    }),
  ),
)

const CollectionSearch = Schema.Array(SearchField).check(
  Schema.makeFilter((fields: ReadonlyArray<string>) => {
    if (fields.length > CONFIG_LIMITS.searchFields)
      return `a collection declares at most ${CONFIG_LIMITS.searchFields} search fields (got ${fields.length})`

    return (
      new Set(fields).size === fields.length ||
      "a collection's search fields cannot repeat the same field"
    )
  }),
)

/** A collection's line, or the line with optional JSON Schema, declared indexes, and full-text search fields. */
const CollectionEntry = Schema.Union([
  collectionLine,
  Schema.Struct({
    description: collectionLine,
    schema: Schema.optionalKey(JsonSchemaCodec),
    indexes: Schema.optionalKey(CollectionIndexes),
    search: Schema.optionalKey(CollectionSearch),
  }),
])

export type CollectionEntry = typeof CollectionEntry.Type

const isCollectionLine = Schema.is(collectionLine)

/** What a collection's documents hold, in words. */
export const collectionLineOf = (entry: CollectionEntry) =>
  isCollectionLine(entry) ? entry : entry.description

/** The JSON Schema every write to the collection must fit, if its entry gives one. */
export const collectionSchemaOf = (entry: CollectionEntry | undefined): JsonSchema | undefined =>
  entry === undefined || isCollectionLine(entry) ? undefined : entry.schema

/** The declared secondary index tuples for a collection, if any. */
export const collectionIndexesOf = (
  entry: CollectionEntry | undefined,
): ReadonlyArray<ReadonlyArray<string>> =>
  entry === undefined || isCollectionLine(entry) ? [] : (entry.indexes ?? [])

/** The declared full-text search field paths for a collection, if any. */
export const collectionSearchOf = (entry: CollectionEntry | undefined): ReadonlyArray<string> =>
  entry === undefined || isCollectionLine(entry) ? [] : (entry.search ?? [])

const functionLine = atMost(
  CONFIG_LIMITS.function,
  "this function's line (what it does, its input and result)",
  CONFIG_HARD_LIMITS.function,
)

export const HTTP_ROUTE_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const

export type HttpRouteMethod = (typeof HTTP_ROUTE_METHODS)[number]

const HttpRouteConfig = Schema.Union([
  Schema.Boolean,
  Schema.Struct({
    methods: Schema.optionalKey(
      Schema.Array(Schema.Literals(HTTP_ROUTE_METHODS)).check(
        Schema.makeFilter(
          (methods: ReadonlyArray<HttpRouteMethod>) =>
            (methods.length > 0 && new Set(methods).size === methods.length) ||
            'http.methods lists 1 or more unique HTTP methods ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")',
        ),
      ),
    ),
  }),
])

type HttpRouteConfig = typeof HttpRouteConfig.Type

export type HttpRouteSpec = {
  readonly methods: ReadonlyArray<HttpRouteMethod> | undefined
}

const FunctionEntry = Schema.Union([
  functionLine,
  Schema.Struct({
    description: functionLine,
    kind: Schema.optionalKey(Schema.Literal("query")),
    internal: Schema.optionalKey(Schema.Boolean),
    http: Schema.optionalKey(HttpRouteConfig),
    input: Schema.optionalKey(JsonSchemaCodec),
    output: Schema.optionalKey(JsonSchemaCodec),
  }).check(
    Schema.makeFilter(
      (entry: {
        readonly kind?: "query"
        readonly internal?: boolean
        readonly http?: HttpRouteConfig
        readonly input?: JsonSchema
      }) => {
        if (Object.hasOwn(entry.input?.properties ?? {}, "_key"))
          return 'input.properties has "_key", which OpenBelt keeps for the idempotency key of the function\'s tool (it never reaches the function): rename the field, e.g. "key" or "ref"'

        const isHttp = entry.http === true || Predicate.isObject(entry.http)

        if (isHttp && entry.kind === "query")
          return 'an HTTP route ("http": true) cannot also have "kind": "query": drop "kind" (HTTP routes receive a Web Request and return a Web Response)'

        if (isHttp && entry.internal === true)
          return 'an HTTP route ("http": true) cannot also be "internal": true: drop "internal" to serve it at /_http/<name>, or drop "http" to keep it internal'

        return true
      },
    ),
  ),
])

type FunctionEntry = typeof FunctionEntry.Type

type FunctionKind = "function" | "query"

export type FunctionContract = {
  readonly about: string
  readonly kind: FunctionKind
  readonly internal: boolean
  readonly http: HttpRouteSpec | undefined
  readonly input: JsonSchema | undefined
  readonly output: JsonSchema | undefined
}

const isLine = Schema.is(Schema.String)

export const contractOf = (config: AppConfig, fn: string): FunctionContract | undefined => {
  const entry = Object.hasOwn(config.functions ?? {}, fn) ? config.functions?.[fn] : undefined

  if (entry === undefined) return undefined

  if (isLine(entry))
    return {
      about: entry,
      kind: "function",
      internal: false,
      http: undefined,
      input: undefined,
      output: undefined,
    }

  const http: HttpRouteSpec | undefined =
    entry.http === true
      ? { methods: undefined }
      : Predicate.isObject(entry.http)
        ? { methods: entry.http.methods }
        : undefined

  return {
    about: entry.description,
    kind: entry.kind ?? "function",
    internal: entry.internal ?? false,
    http,
    input: entry.input,
    output: entry.output,
  }
}

const SecretEntry = Schema.Union([
  atMost(300, "this secret's line (what it's for)"),
  Schema.Struct({
    for: atMost(300, "this secret's for (what it's for)"),
    hosts: Schema.optionalKey(Schema.Array(NetworkHost)),
  }),
])

type SecretEntry = typeof SecretEntry.Type

export type SecretDeclared = {
  readonly for: string
  readonly hosts: ReadonlyArray<string> | undefined
}

export const secretsOf = (config: AppConfig): ReadonlyMap<string, SecretDeclared> =>
  new Map(
    Object.entries(config.secrets ?? {}).map(([name, entry]) => [
      name,
      isLine(entry) ? { for: entry, hosts: undefined } : { for: entry.for, hosts: entry.hosts },
    ]),
  )

const AggregateDefinition = Schema.Union([
  Schema.Struct({ collection: Collection, op: Schema.Literal("count") }),
  Schema.Struct({
    collection: Collection,
    op: Schema.Literal("sumInteger"),
    field: Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)),
  }),
])

export type AggregateDefinition = typeof AggregateDefinition.Type

export const AggregateResult = Schema.Struct({
  count: Schema.Number,
  value: Schema.Number,
  approximate: Schema.Boolean,
})

export type AggregateResult = typeof AggregateResult.Type

/** What anyone on the internet may do with a published app's collections (openbelt.json "public".collections). */
const PUBLIC_OPS = ["read", "create", "update", "delete"] as const

export type PublicOp = (typeof PUBLIC_OPS)[number]

const PublicOps = Schema.Array(Schema.Literals(PUBLIC_OPS)).check(
  Schema.makeFilter(
    (ops: ReadonlyArray<PublicOp>) =>
      (ops.length > 0 && new Set(ops).size === ops.length) ||
      'list each of "read", "create", "update" and "delete" at most once, and at least one (leave a collection out to keep it private)',
  ),
)

/**
 * openbelt.json "public": the app's page on the public host (OPENBELT_PUBLIC_HOST), for anyone, signed in or not. Its files are
 * public; of its data and functions, only what this names, and nothing else whatever the rules say. `bar: false` takes the
 * OpenBelt bar (logo, then the app's name, a menu with Remix) off its pages there.
 */
export const PublicBlock = Schema.Struct({
  bar: Schema.optionalKey(Schema.Boolean),
  /** true: the public host serves the app's live files (its uploads, read only), so a public page can show what its people upload. */
  files: Schema.optionalKey(Schema.Boolean),
  /** true: anonymous visitors on the public host may use realtime.presence and realtime.broadcast (opaque ids, 1 KB payload cap). */
  realtime: Schema.optionalKey(Schema.Boolean),
  collections: Schema.optionalKey(Schema.Record(Collection, PublicOps)),
  functions: Schema.optionalKey(
    Schema.Record(
      FunctionName,
      Schema.Struct({
        secrets: Schema.Array(SecretName),
        uses: Schema.Array(ConnectionKey),
      }),
    ),
  ),
})

export type PublicBlock = typeof PublicBlock.Type

const AiBlock = Schema.Union([
  Schema.Boolean,
  Schema.Struct({
    webSearch: Schema.optionalKey(Schema.Boolean),
  }),
])

type AiBlock = typeof AiBlock.Type

export const aiEnabledOf = (config: AppConfig | null | undefined): boolean =>
  config?.ai === true || Predicate.isObject(config?.ai)

export const aiWebSearchOf = (config: AppConfig | null | undefined): boolean =>
  Predicate.isObject(config?.ai) && config.ai.webSearch === true

const DESKTOP_SHORTCUT =
  /^(?:(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|AltGr|Shift|Super|Meta)\+)+[A-Za-z0-9]$/

const DesktopShortcut = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(DESKTOP_SHORTCUT, {
      description: 'a desktop accelerator like "Alt+Shift+J" or "CommandOrControl+Shift+K"',
      message:
        'each shortcut is a modifier plus key accelerator like "Alt+Shift+J" or "CommandOrControl+Shift+K"',
    }),
  ),
)

const DesktopDimension = Schema.Int.check(
  Schema.isBetween(
    { minimum: 120, maximum: 3840 },
    { message: "desktop window width and height must be between 120 and 3840 pixels" },
  ),
)

const DesktopPopoverWidth = Schema.Int.check(
  Schema.isBetween(
    { minimum: 200, maximum: 800 },
    { message: "desktop.menuBar.width must be between 200 and 800 pixels" },
  ),
)

const DesktopPopoverHeight = Schema.Int.check(
  Schema.isBetween(
    { minimum: 140, maximum: 900 },
    { message: "desktop.menuBar.height must be between 140 and 900 pixels" },
  ),
)

const DESKTOP_MENUBAR_PATH = /^\/(?!\/)[^\s\\?#]{0,255}$/

const DesktopMenuBarPath = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(DESKTOP_MENUBAR_PATH, {
      description: 'a path inside the app starting with "/", like "/menubar.html"',
      message:
        'desktop.menuBar.path must start with "/" and name a file inside the app, like "/menubar.html"',
    }),
  ),
  Schema.check(
    Schema.makeFilter(
      (value: string) =>
        !value.split("/").includes("..") || 'desktop.menuBar.path cannot contain ".."',
    ),
  ),
)

const DesktopMenuBar = Schema.Struct({
  path: DesktopMenuBarPath,
  width: Schema.optionalKey(DesktopPopoverWidth),
  height: Schema.optionalKey(DesktopPopoverHeight),
  tooltip: Schema.optionalKey(atMost(120, "desktop.menuBar.tooltip")),
})

const DesktopTitleBar = Schema.Literals(["default", "hidden"])

/**
 * openbelt.json "desktop": optional desktop capabilities unlocked when a person installs this app
 * through OpenBelt Desktop (transparent floating window, tray/menu bar item or HTML popover,
 * start at login, global shortcuts, native notifications, screen capture, clipboard access,
 * window dimensions and title bar style).
 * Browser apps ignore this block and keep working in a standard window.
 */
const DesktopBlock = Schema.Struct({
  floating: Schema.optionalKey(Schema.Boolean),
  tray: Schema.optionalKey(Schema.Boolean),
  menuBar: Schema.optionalKey(DesktopMenuBar),
  startAtLogin: Schema.optionalKey(Schema.Boolean),
  shortcuts: Schema.optionalKey(
    Schema.Array(DesktopShortcut).check(
      Schema.makeFilter(
        (items: ReadonlyArray<string>) =>
          (items.length > 0 && items.length <= 4 && new Set(items).size === items.length) ||
          'shortcuts lists 1 to 4 unique accelerators like ["Alt+Shift+J"]',
      ),
    ),
  ),
  notify: Schema.optionalKey(Schema.Boolean),
  capture: Schema.optionalKey(Schema.Boolean),
  clipboard: Schema.optionalKey(Schema.Boolean),
  width: Schema.optionalKey(DesktopDimension),
  height: Schema.optionalKey(DesktopDimension),
  titleBar: Schema.optionalKey(DesktopTitleBar),
}).check(
  Schema.makeFilter(
    (d) =>
      !(d.tray === true && d.menuBar !== undefined) ||
      'desktop cannot set both "tray" and "menuBar": use "menuBar" for an HTML popover (it includes the tray icon and desktop.setTray({ title, tooltip })), or "tray": true for a simple OS dropdown menu',
  ),
)

export type DesktopBlock = typeof DesktopBlock.Type

/** What people see for an app: its openbelt.json "title" when set, else its URL slug. */
export const appTitleOf = (slug: string, title: string | null | undefined): string =>
  title !== null && title !== undefined && title !== "" ? title : slug

const AppTitle = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((text: string) => {
      const trimmed = text.trim()

      if (trimmed === "")
        return 'title can\'t be empty; give it a short display name like "STL Studio"'

      if (trimmed !== text) return "title can't start or end with whitespace"

      if (/[\r\n]/.test(text)) return "title must be one line"

      return (
        text.length <= CONFIG_LIMITS.title ||
        `title is ${text.length} characters, over the limit of ${CONFIG_LIMITS.title}; shorten it to a short app name`
      )
    }),
  ),
)

export const AppConfig = Schema.Struct({
  title: Schema.optionalKey(AppTitle),
  ai: Schema.optionalKey(AiBlock),
  public: Schema.optionalKey(PublicBlock),
  desktop: Schema.optionalKey(DesktopBlock),
  description: Schema.optionalKey(
    atMost(CONFIG_LIMITS.description, "description", CONFIG_HARD_LIMITS.description),
  ),
  collections: Schema.optionalKey(
    Schema.Record(CollectionKey, CollectionEntry).check(
      Schema.makeFilter((entries: Readonly<Record<string, CollectionEntry>>) => {
        for (const [key, entry] of Object.entries(entries)) {
          if (
            key.endsWith("*") &&
            (collectionIndexesOf(entry).length > 0 || collectionSearchOf(entry).length > 0)
          ) {
            return `collections."${key}": indexes and search require an exact collection name, not a wildcard prefix ending in "*"`
          }
        }

        return true
      }),
    ),
  ),
  writable: Schema.optionalKey(Schema.Array(Collection)),
  rules: Schema.optionalKey(Rules),
  aggregates: Schema.optionalKey(
    Schema.Record(Collection, AggregateDefinition).check(
      Schema.makeFilter(
        (entries) => Object.keys(entries).length <= 16 || "an app declares at most 16 aggregates",
      ),
    ),
  ),
  functions: Schema.optionalKey(
    Schema.Record(FunctionName, FunctionEntry).check(
      Schema.makeFilter(
        (functions: Readonly<Record<string, FunctionEntry>>) =>
          Object.keys(functions).length <= CONFIG_LIMITS.functions ||
          `functions lists ${Object.keys(functions).length}; an app has at most ${CONFIG_LIMITS.functions}`,
      ),
    ),
  ),
  schedules: Schema.optionalKey(
    Schema.Record(FunctionName, Schedule).check(
      Schema.makeFilter(
        (schedules: Readonly<Record<string, typeof Schedule.Type>>) =>
          Object.keys(schedules).length <= CONFIG_LIMITS.schedules ||
          `schedules lists ${Object.keys(schedules).length}; an app has at most ${CONFIG_LIMITS.schedules}`,
      ),
    ),
  ),
  webhooks: Schema.optionalKey(
    Schema.Record(FunctionName, Webhook).check(
      Schema.makeFilter(
        (hooks: Readonly<Record<string, Webhook>>) =>
          Object.keys(hooks).length <= CONFIG_LIMITS.webhooks ||
          `webhooks lists ${Object.keys(hooks).length}; an app has at most ${CONFIG_LIMITS.webhooks}`,
      ),
    ),
  ),
  secrets: Schema.optionalKey(
    Schema.Record(SecretName, SecretEntry).check(
      Schema.makeFilter(
        (secrets: Readonly<Record<string, SecretEntry>>) =>
          Object.keys(secrets).length <= CONFIG_LIMITS.secrets ||
          `secrets lists ${Object.keys(secrets).length}; an app has at most ${CONFIG_LIMITS.secrets}`,
      ),
    ),
  ),
  network: Schema.optionalKey(
    Schema.Array(NetworkHost).check(
      Schema.makeFilter(
        (hosts: ReadonlyArray<string>) =>
          hosts.length <= CONFIG_LIMITS.network ||
          `network lists ${hosts.length} hosts; an app's functions may reach at most ${CONFIG_LIMITS.network}`,
      ),
    ),
  ),
  uses: Schema.optionalKey(
    Schema.Record(
      ConnectionKey,
      atMost(
        CONFIG_LIMITS.function,
        "this connection's line (why the app needs it)",
        CONFIG_HARD_LIMITS.function,
      ),
    ).check(
      Schema.makeFilter(
        (uses: Readonly<Record<string, string>>) =>
          Object.keys(uses).length <= CONFIG_LIMITS.uses ||
          `uses lists ${Object.keys(uses).length}; an app's functions use at most ${CONFIG_LIMITS.uses} connections`,
      ),
    ),
  ),
  triggers: Schema.optionalKey(
    Schema.Record(FunctionName, Trigger).check(
      Schema.makeFilter(
        (triggers: Readonly<Record<string, Trigger>>) =>
          Object.keys(triggers).length <= CONFIG_LIMITS.triggers ||
          `triggers lists ${Object.keys(triggers).length}; an app has at most ${CONFIG_LIMITS.triggers}`,
      ),
    ),
  ),
  tools: Schema.optionalKey(
    // Keys are checked here, not as the record's key schema: a key that fails that is "unknown".
    Schema.Record(Schema.String, ToolBinding).check(
      Schema.makeFilter((tools: Readonly<Record<string, string>>) => {
        const names = Object.keys(tools)
        const bad = names.find((name) => !QUALIFIED_TOOL.test(name))

        if (bad !== undefined)
          return `tools: "${bad.slice(0, 80)}" isn't a tool: name each as "<connection>.<tool>", like "deepwiki.ask_wiki_question" (the connections tool lists them)`

        return (
          names.length <= CONFIG_LIMITS.tools ||
          `tools lists ${names.length}; an app binds at most ${CONFIG_LIMITS.tools}`
        )
      }),
    ),
  ),
  card: Schema.optionalKey(
    Schema.Literals(["private", "public"]).annotate({
      description:
        'What a link preview (Slack, iMessage, X) shows of the app to someone not signed in: "private" (the default) names the workspace only; "public" shows its name, description and a picture of it',
    }),
  ),
  color: Schema.optionalKey(
    Schema.String.pipe(
      Schema.check(
        Schema.isPattern(/^#[0-9a-fA-F]{6}$/, {
          description: 'a hex colour, e.g. "#2563eb"',
          message: 'color is a hex colour like "#2563eb"',
        }),
      ),
    ),
  ),
  icon: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter(
        (name: string) =>
          APP_ICON_NAMES.has(name) ||
          `icon is the name of a Lucide icon (lucide.dev/icons), like "scissors" or "calendar-days"; there's no "${name}"`,
      ),
    ),
  ),
  category: Schema.optionalKey(
    AppCategory.annotate({
      description: `The app's category on the Apps page: one of ${APP_CATEGORY_IDS.join(", ")}`,
    }),
  ),
  tags: Schema.optionalKey(
    AppTags.annotate({
      description: `Up to ${MAX_APP_TAGS} short lowercase search tags (e.g. ["video", "3d"]) that power search without cluttering cards`,
    }),
  ),
})

export type AppConfig = typeof AppConfig.Type
