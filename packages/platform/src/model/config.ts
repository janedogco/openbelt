import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"
import { APP_ICON_NAMES } from "../app-icons.ts"
import { type JsonSchema, JsonSchemaCodec } from "../contracts.ts"
import { cronProblem } from "../cron.ts"
import { type RuleOp, ruleProblem, unstatedOps } from "../rules.ts"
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
  collection: 500,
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

const QUALIFIED_TOOL = /^[a-z][a-z0-9-]{0,29}\.[A-Za-z0-9_.-]{1,128}$/

const ToolBinding = Schema.Literals(["workspace", "viewer"])

export type ToolBinding = typeof ToolBinding.Type

export type AppTools = Readonly<Record<string, ToolBinding>>

const atMost = (max: number, what: string) =>
  Schema.String.check(
    Schema.makeFilter(
      (text: string) =>
        text.length <= max ||
        `${what} is ${text.length} characters, over the limit of ${max}; shorten it to one line`,
    ),
  )

const Schedule = Schema.Struct({
  cron: Schema.String,
  timezone: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Json),
}).check(
  Schema.makeFilter(
    (schedule: { readonly cron: string; readonly timezone?: string }) =>
      cronProblem(schedule.cron, schedule.timezone) ?? true,
  ),
)

const Webhook = Schema.Struct({
  verify: Schema.Literals(["hmac-sha256", "github", "stripe", "token", "none"]),
  header: Schema.optionalKey(Schema.String),
  prefix: Schema.optionalKey(Schema.String),
  encoding: Schema.optionalKey(Schema.Literals(["hex", "base64"])),
  key: Schema.optionalKey(Schema.String),
})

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
)

/** A collection's line, or the line and a JSON Schema every write to it must fit. */
const CollectionEntry = Schema.Union([
  collectionLine,
  Schema.Struct({ description: collectionLine, schema: JsonSchemaCodec }),
])

type CollectionEntry = typeof CollectionEntry.Type

const isCollectionLine = Schema.is(collectionLine)

/** What a collection's documents hold, in words. */
export const collectionLineOf = (entry: CollectionEntry) =>
  isCollectionLine(entry) ? entry : entry.description

/** The JSON Schema every write to the collection must fit, if its entry gives one. */
export const collectionSchemaOf = (entry: CollectionEntry | undefined): JsonSchema | undefined =>
  entry === undefined || isCollectionLine(entry) ? undefined : entry.schema

const functionLine = atMost(
  CONFIG_LIMITS.function,
  "this function's line (what it does, its input and result)",
)

const FunctionEntry = Schema.Union([
  functionLine,
  Schema.Struct({
    description: functionLine,
    kind: Schema.optionalKey(Schema.Literal("query")),
    internal: Schema.optionalKey(Schema.Boolean),
    input: Schema.optionalKey(JsonSchemaCodec),
    output: Schema.optionalKey(JsonSchemaCodec),
  }).check(
    Schema.makeFilter(
      (entry: { readonly input?: JsonSchema }) =>
        !Object.hasOwn(entry.input?.properties ?? {}, "_key") ||
        'input.properties has "_key", which OpenBelt keeps for the idempotency key of the function\'s tool (it never reaches the function): rename the field, e.g. "key" or "ref"',
    ),
  ),
])

type FunctionEntry = typeof FunctionEntry.Type

type FunctionKind = "function" | "query"

export type FunctionContract = {
  readonly about: string
  readonly kind: FunctionKind
  readonly internal: boolean
  readonly input: JsonSchema | undefined
  readonly output: JsonSchema | undefined
}

const isLine = Schema.is(Schema.String)

export const contractOf = (config: AppConfig, fn: string): FunctionContract | undefined => {
  const entry = Object.hasOwn(config.functions ?? {}, fn) ? config.functions?.[fn] : undefined

  if (entry === undefined) return undefined

  if (isLine(entry))
    return { about: entry, kind: "function", internal: false, input: undefined, output: undefined }

  return {
    about: entry.description,
    kind: entry.kind ?? "function",
    internal: entry.internal ?? false,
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

/**
 * openbelt.json "desktop": optional desktop capabilities unlocked when a person installs this app
 * through OpenBelt Desktop (transparent floating window, tray/menu bar item or HTML popover,
 * start at login, global shortcuts, native notifications, screen capture, clipboard access).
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
  description: Schema.optionalKey(atMost(CONFIG_LIMITS.description, "description")),
  collections: Schema.optionalKey(Schema.Record(CollectionKey, CollectionEntry)),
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
      atMost(CONFIG_LIMITS.function, "this connection's line (why the app needs it)"),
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
})

export type AppConfig = typeof AppConfig.Type
