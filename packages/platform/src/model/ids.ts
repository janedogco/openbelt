import * as Schema from "effect/Schema"
import { isWorkspaceLabel } from "../hosts.ts"

export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/

export const isSlug = (name: string) => SLUG.test(name)

/** Names that are the platform's own (its hosts, its people's), never a workspace's. */
const RESERVED_WORKSPACES: ReadonlySet<string> = new Set([
  "www",
  "staging",
  "api",
  "admin",
  "docs",
  "status",
  "mail",
  "dev",
  "pr",
  "preview",
  "grafana",
])

/** Whether `workspace` can be a workspace's name: a slug, with no "--" (an old app host, `<app>--<workspace>`), and not one of the platform's. */
export const isWorkspaceName = (workspace: string) =>
  isSlug(workspace) && isWorkspaceLabel(workspace) && !RESERVED_WORKSPACES.has(workspace)

/**
 * A workspace's name: the first label of its host (`<workspace>.<host>`), what people see and type. A workspace can be renamed; its old names
 * stay its own and still reach it (apex.ts, the directory).
 */
export const WorkspaceName = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter(
      (name: string) =>
        isWorkspaceName(name) || "lowercase letters, digits and single dashes, like acme",
    ),
  ),
  Schema.brand("WorkspaceName"),
)

export type WorkspaceName = typeof WorkspaceName.Type

/**
 * A workspace's permanent id: the name it was made with, kept when it is renamed. Its objects are keyed by it (WorkspaceDO, McpDO's
 * `<workspace>/<person>`, AppDO's workspace), and so are the tokens it gave out on the base host (`<workspace>~...`). Never shown as a name.
 */
export const WorkspaceId = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((id: string) => (isSlug(id) && isWorkspaceLabel(id)) || "a workspace's id"),
  ),
  Schema.brand("WorkspaceId"),
)

export type WorkspaceId = typeof WorkspaceId.Type

/** A workspace as a request finds it: its id (what its objects are keyed by) and its current name (what its addresses say). */
export type Workspace = { readonly id: WorkspaceId; readonly name: WorkspaceName }

export const appPath = (app: string) => `/a/${app}/`

export const nameRule = (
  pattern: RegExp,
  description: string,
  problem: (name: string) => string,
) => ({
  schema: Schema.String.pipe(Schema.check(Schema.isPattern(pattern, { description }))),
  problem: (name: string) => (pattern.test(name) ? undefined : problem(name)),
})

const appName = nameRule(
  SLUG,
  'lowercase letters, digits and dashes, e.g. "standup"',
  (name) =>
    `"${name}" isn't a valid app name: use 1-40 lowercase letters, digits and dashes, starting and ending with a letter or digit (e.g. "standup")`,
)

export const AppName = appName.schema

export const appNameProblem = (name: string) =>
  appName.problem(name) ??
  (name.includes("--")
    ? `"${name}" can't be an app name: its skill is named after it, and a skill's name has no "--". Use single dashes, e.g. "${name.replaceAll(/-{2,}/g, "-")}"`
    : undefined)

const collection = nameRule(
  /^[a-z0-9][a-z0-9_-]{0,39}$/,
  '1-40 lowercase letters, digits, "_" and "-", e.g. "posts"',
  (name) =>
    `"${name.slice(0, 60)}" isn't a collection name: use 1-40 lowercase letters, digits, "_" and "-", starting with a letter or digit (e.g. "posts")`,
)

export const Collection = collection.schema

export const collectionProblem = collection.problem

const functionName = nameRule(
  /^[a-z][a-z0-9_-]{0,39}$/,
  '1-40 lowercase letters, digits, "_" and "-", starting with a letter, e.g. "vote"',
  (name) =>
    `"${name.slice(0, 60)}" isn't a function name: use 1-40 lowercase letters, digits, "_" and "-", starting with a letter (e.g. "vote", the file functions/vote.js)`,
)

export const FunctionName = functionName.schema

const docId = nameRule(
  /^[A-Za-z0-9_.:@+-]{1,100}$/,
  '1-100 letters, digits and _ . : @ + -, e.g. "card-1" or "ada+qa@acme.com"',
  (id) =>
    `"${id.slice(0, 120)}" isn't a document id: use 1-100 letters, digits and _ . : @ + - (e.g. "card-1" or "ada+qa@acme.com")`,
)

export const DocId = docId.schema

export const docIdProblem = (id: string) =>
  docId.problem(id) ??
  // A URL path treats these as "this folder" and "the parent", so /_db/<collection>/.. can't name one.
  (id === "." || id === ".."
    ? `"${id}" can't be a document id: use something besides dots`
    : undefined)

const ENV = /^[a-z0-9-]{1,40}$/

export const envNameProblem = (name: string) =>
  ENV.test(name)
    ? undefined
    : `"${name.slice(0, 60)}" isn't a preview environment name: use 1-40 lowercase letters, digits and dashes, named after the change (e.g. "triage" or "new-search")`

export const envProblem = (name: string) =>
  envNameProblem(name) ??
  (name === "live"
    ? `"live" is an app's live data and version, not a preview environment: name the preview after the change (e.g. "triage" or "new-search")`
    : undefined)

export const DatasetName = Schema.Union([
  Schema.Literal("live"),
  Schema.TemplateLiteral(["env_", Schema.String]),
])

export type DatasetName = typeof DatasetName.Type

export const envDataset = (env: string): DatasetName => `env_${env.replaceAll("-", "_")}`

const AGENT_NAME = /^[a-z0-9._-]{1,40}$/

/** Why `name` can't name an agent, or undefined when it can: 1-40 lowercase letters, digits, ".", "_" and "-". */
export const agentNameProblem = (name: string) =>
  AGENT_NAME.test(name)
    ? undefined
    : `"${name.slice(0, 60)}" isn't an agent name: use 1-40 lowercase letters, digits, ".", "_" and "-" (e.g. "engine-architect")`

export const NetworkHost = Schema.String.check(
  Schema.makeFilter(
    (host: string) =>
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?::\d{1,5})?$/.test(
        host,
      ) ||
      `network: "${host.slice(0, 80)}" isn't a host: write just the host, like "api.example.com", or with a port, like "localhost:4599" (no https://, no path)`,
  ),
)

export const ConnectionKey = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[a-z][a-z0-9-]{0,29}$/, {
      description: 'a connection\'s name, like "deepwiki" (the connections tool lists them)',
    }),
  ),
)

export const secretNameProblem = (name: string) =>
  /^[A-Z][A-Z0-9_]{0,63}$/.test(name)
    ? undefined
    : `"${name.slice(0, 70)}" isn't a secret's name: use 1-64 capital letters, digits and "_", starting with a letter, like MAPS_API_KEY`

export const SecretName = Schema.String.check(
  Schema.makeFilter((name: string) => secretNameProblem(name) ?? true),
)
