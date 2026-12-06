import * as Schema from "effect/Schema"
import { ConnectLink, ReconnectKind } from "./errors.ts"
import { nameRule } from "./ids.ts"

const connection = nameRule(
  /^[a-z][a-z0-9-]{0,29}$/,
  'lowercase letters, digits and dashes, starting with a letter, e.g. "deepwiki"',
  (name) =>
    `"${name.slice(0, 60)}" isn't a connection name: use 1-30 lowercase letters, digits and dashes, starting with a letter (e.g. "deepwiki"); tools are called as <name>.<tool>, so no dots`,
)

export const connectionNameProblem = (name: string) =>
  connection.problem(name) ??
  (["add", "remove", "refresh"].includes(name)
    ? `"${name}" is taken by /_workspace/connections/${name}: pick another connection name`
    : undefined)

export const CredentialOwner = Schema.Literals(["none", "workspace", "person", "both"])

export type CredentialOwner = typeof CredentialOwner.Type

export const Level = Schema.Literals(["none", "read", "all"])

export type Level = typeof Level.Type

/** What a person asks an admin for on a connection: more than they have, so never none. */
export const Want = Schema.Literals(["read", "all"])

export type Want = typeof Want.Type

export const NOTE_MAX = 200

export const CatalogAdd = Schema.Struct({
  provider: Schema.String,
  name: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  spec: Schema.optionalKey(Schema.String),
  credential: Schema.optionalKey(CredentialOwner),
  everyone: Schema.optionalKey(Level),
  signIn: Schema.optionalKey(Schema.Literals(["oauth", "token"])),
  scopes: Schema.optionalKey(Schema.String),
  authorizeParams: Schema.optionalKey(Schema.String),
})

export const CapWindow = Schema.Struct({
  max: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(1_000_000)),
  windowSeconds: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(30 * 24 * 3600),
  ),
})

export const ConnectionLimitsBody = Schema.Struct({
  person: Schema.optionalKey(Schema.NullOr(CapWindow)),
  workspace: Schema.optionalKey(Schema.NullOr(CapWindow)),
  includeReads: Schema.optionalKey(Schema.Boolean),
})

const RunsAs = Schema.Literals(["workspace", "me", "none"])

export type RunsAs = typeof RunsAs.Type

const ConnectionTool = Schema.Struct({
  tool: Schema.String.annotate({ description: "<connection>.<tool>: what connection_call takes" }),
  description: Schema.String.annotate({ description: "The first line of the server's own" }),
  readOnly: Schema.Boolean.annotate({
    description: "The server marks it read-only (readOnlyHint), or an admin marked it read",
  }),
  usable: Schema.Boolean,
  disabled: Schema.Boolean.annotate({
    description: "The workspace's admins turned it off for everyone",
  }),
  why: Schema.optionalKey(Schema.String).annotate({
    description: "Why you can't use it, and who can change that",
  }),
  input: Schema.optionalKey(Schema.Json).annotate({
    description: "Its input schema (only with connections({ connection }))",
  }),
})

export const ConnectionView = Schema.Struct({
  connection: Schema.String,
  url: Schema.String,
  credential: CredentialOwner,
  workspaceToken: Schema.Literals(["set", "missing", "not used"]),
  yourToken: Schema.Literals(["set", "missing", "not used"]),
  runsAs: Schema.String.annotate({
    description: "Whose credential your calls run with, or what's missing for them to run",
  }),
  level: Level,
  levelFrom: Schema.String.annotate({ description: "Which setting gives you that level" }),
  ownLevel: Schema.Literals(["all", "read", "none"]).annotate({
    description:
      "What you chose for yourself: all is everything your level gives; read or none is less (the workspace's level still caps it)",
  }),
  ownOff: Schema.Array(Schema.String).annotate({
    description: "Tools you turned off for yourself",
  }),
  gets: Level.annotate({
    description: "What you get: the stricter of your level and your own choice",
  }),
  asked: Schema.optionalKey(Level).annotate({
    description: "The level you asked the workspace's admins for, while they haven't answered",
  }),
  kind: Schema.optionalKey(Schema.Literals(["openapi", "graphql"])).annotate({
    description:
      "An HTTP API (openapi: each tool is one of its operations) or a GraphQL endpoint (each Query and Mutation field), not an MCP server",
  }),
  toolCount: Schema.Number.annotate({
    description: "How many tools it has, whether or not tools lists them",
  }),
  moreTools: Schema.optionalKey(Schema.String).annotate({
    description:
      "When tools lists only some of them (a search), or none of them (too many to list): how to find the rest",
  }),
  tools: Schema.Array(ConnectionTool),
  setYourToken: Schema.optionalKey(Schema.String).annotate({
    description:
      "How you set your own token, or connect it (signIn oauth: the link that does it); never paste a token into a chat with an agent",
  }),
  provider: Schema.optionalKey(Schema.String).annotate({
    description: "The catalog provider it is (its id), when it is one",
  }),
  needsApp: Schema.optionalKey(Schema.Literal(true)).annotate({
    description:
      "Nobody can connect it yet: a workspace admin first registers an OAuth app at its sign-in server, on its page",
  }),
  signIn: Schema.optionalKey(Schema.Literals(["oauth"])).annotate({
    description:
      "oauth: its credentials are set by signing in to the server (Connect on Connections), and OpenBelt refreshes them",
  }),
  scopes: Schema.optionalKey(
    Schema.Struct({
      asked: Schema.Array(Schema.String),
      granted: Schema.optionalKey(Schema.Array(Schema.String)),
      missing: Schema.Array(Schema.String),
    }),
  ).annotate({
    description:
      "A sign-in's scopes: what it asks for, what yours was granted (a server with granular consent lets you untick some), and what's missing, which a tool that needs it is refused for",
  }),
  reconnect: Schema.optionalKey(Schema.String).annotate({
    description:
      "A sign-in that stopped working (yours or the workspace's): why, and who connects it again where",
  }),
  reconnectReason: Schema.optionalKey(
    Schema.Struct({
      whose: Schema.Literals(["yours", "workspace"]),
      kind: ReconnectKind,
      at: Schema.String,
    }),
  ).annotate({
    description:
      "Why the sign-in stopped working, as a kind (revoked, expired, cut_short, rapt, unsaved, registration, rejected_after_refresh), whose, and when",
  }),
  connect: Schema.optionalKey(ConnectLink).annotate({
    description:
      "While you (or the workspace) aren't connected, or a sign-in stopped working: the link that connects it straight away (send it to the person whose account it is), and why",
  }),
  skills: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        uri: Schema.String,
        name: Schema.String,
        description: Schema.String,
      }),
    ),
  ).annotate({
    description:
      "Playbooks (Agent Skills) this connection ships: read one with skills({ uri }) when relevant",
  }),
  problem: Schema.optionalKey(Schema.String).annotate({
    description: "Why the last refresh of its tool list failed (the list is the one before)",
  }),
})

export type ConnectionView = typeof ConnectionView.Type

export const Fix = Schema.Union([
  Schema.Struct({ tool: Schema.String, rename: Schema.String }),
  Schema.Struct({ tool: Schema.String, readOnly: Schema.Boolean }),
  Schema.Struct({ tool: Schema.String, require: Schema.Array(Schema.String) }),
  Schema.Struct({ tool: Schema.String, hide: Schema.Literal(true) }),
])

export type Fix = typeof Fix.Type
