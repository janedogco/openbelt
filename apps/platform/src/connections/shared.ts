import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as Effect from "effect/Effect"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import { KEEP_TOOL_CALLS } from "../activity/tool-calls.ts"
import { levelOf, type Decision, type Policy, type Setting } from "./access.ts"
import {
  ConnectionLimitsBody,
  CredentialOwner,
  Level,
  NOTE_MAX,
  Want,
  type AppTools,
  type ConnectLink,
  type ErrorCode,
  type Group,
  type Json,
  type Person,
  type Refused,
  type Role,
  type RunsAs,
} from "@openbelt/model"
import { BEARER, decodeApiSource, type ApiAuth } from "./apis.ts"
import type { ConnectionLimits, ConnectionRateRefusal } from "../lib/rate.ts"
import type { ToolResult } from "./upstream.ts"
import { SkillEntry as SkillEntrySchema, type SkillEntry } from "../lib/skills.ts"

export const KEEP_CALLS = 500

export const ASK_DAYS = 30

export { ConnectionLimitsBody, NOTE_MAX }

export const CONNECTION_SKILL_MAX_BYTES = 2 * 1024 * 1024

export const CONNECTION_SKILL_MAX_FILES = 64

export const decodeSkillEntry = Schema.decodeUnknownOption(Schema.fromJsonString(SkillEntrySchema))

export type SnapshottedFile = {
  readonly uri: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly isText: boolean
  readonly digest: string
}

export type SnapshottedSkill = {
  readonly uri: string
  readonly name: string
  readonly description: string
  readonly entry: SkillEntry
  readonly files: ReadonlyArray<SnapshottedFile>
}

export type Directory = {
  readonly find: (who: string) => Effect.Effect<Person, Refused, HoldingTurn>
  readonly group: (name: string) => Effect.Effect<Group, Refused, HoldingTurn>
  readonly admins: () => Effect.Effect<ReadonlyArray<string>, never, HoldingTurn>
  readonly app: (name: string, env?: string) => Effect.Effect<CallingApp, Refused, HoldingTurn>
  readonly everyone: () => Effect.Effect<ReadonlyArray<Person>, never, HoldingTurn>
}

export type Who = {
  readonly id: string
  readonly email: string
  readonly name: string
  readonly groups: ReadonlyArray<string>
  readonly role: Role
  readonly status?: Person["status"]
}

export type PageWho =
  | { readonly kind: "person"; readonly person: Person }
  | { readonly kind: "signed_out"; readonly by?: Person }
  | { readonly kind: "test_person"; readonly email: string; readonly by: Person }

type OwnerScheduleVerifyResult =
  | {
      readonly ok: true
      readonly person: Person
      readonly tools: ReadonlyArray<string>
    }
  | { readonly ok: false; readonly reason: string }

export type FunctionRunner =
  | { readonly kind: "person"; readonly person: Person; readonly present: boolean }
  | {
      readonly kind: "owner_schedule"
      readonly person: Person
      readonly allowedTools: ReadonlyArray<string>
      readonly reverify: () => Effect.Effect<OwnerScheduleVerifyResult, never, HoldingTurn>
    }
  | { readonly kind: "test"; readonly person: Person; readonly test: string }
  | { readonly kind: "nobody"; readonly owner: Person }
  | { readonly kind: "signed_out" }

/** Remove any owner-schedule grants that reference tools belonging to `connection`. */
export const clearOwnerScheduleGrantsForConnection = (
  sql: DurableObjectStorage["sql"],
  connection: string,
) =>
  sql.exec(
    "DELETE FROM owner_schedule_grants WHERE EXISTS (SELECT 1 FROM json_each(tools_json) WHERE substr(value, 1, instr(value, '.') - 1) = ?)",
    connection,
  )

export type CallingApp = {
  readonly id: string
  readonly name: string
  readonly tools: AppTools
  readonly env: string | undefined
}

export const whoOf = (viewer: PageWho): Who =>
  Match.value(viewer).pipe(
    Match.discriminatorsExhaustive("kind")({
      person: (p): Who => p.person,
      test_person: (t): Who => t.by,
      signed_out: (s): Who =>
        s.by ?? {
          id: "anonymous",
          email: "a signed-out visitor",
          name: "",
          groups: [],
          role: "member",
        },
    }),
  )

export type Caller = { readonly id: string; readonly email: string; readonly role: string }

export type Answer = { readonly status: number; readonly body: Readonly<Record<string, Json>> }

export type Called =
  | {
      readonly kind: "ran"
      readonly outcome: "ok" | "tool_error"
      readonly result: ToolResult
      readonly runsAs: RunsAs
      readonly ms: number
    }
  | {
      readonly kind: "not_run"
      readonly outcome: "refused" | "failed"
      readonly message: string
      readonly connect: ConnectLink | undefined
      readonly ms: number
    }

export type SendFailure = { readonly refusal: Refused; readonly own: boolean }

export type Refusal = {
  readonly code: ErrorCode
  readonly fix: string
  readonly url: string | undefined
}

export type AppCalled =
  | Extract<Called, { readonly kind: "ran" }>
  | { readonly kind: "failed"; readonly message: string; readonly ms: number }
  | ({
      readonly kind: "refused"
      readonly setting: Setting
      readonly message: string
      readonly ms: number
    } & Refusal)

export const settingsUrl = (origin: string, connection: string, app: CallingApp) => {
  const query = new URLSearchParams({ connect: connection, app: app.name })

  if (app.env !== undefined) query.set("env", app.env)

  return `${origin}/connections?${query.toString()}`
}

export const refusalFor = (
  setting: Setting,
  app: CallingApp,
  connection: string,
  origin: string,
  admins: ReadonlyArray<string>,
): Refusal => {
  const ask = admins.length === 0 ? "the workspace's admins" : admins.join(" or ")

  switch (setting) {
    case "binding":
      return {
        code: "not_bound",
        fix: `${app.name}'s author binds the tool in openbelt.json "tools" and deploys`,
        url: undefined,
      }
    case "signed_out":
      return { code: "signed_out", fix: "Open the page signed in", url: undefined }
    case "test_person":
      return {
        code: "test_person",
        fix: 'Expect this refusal in the check, or bind the tool to "workspace" to test it',
        url: undefined,
      }
    case "token":
      return {
        code: "needs_token",
        fix: `Connect your ${connection} on Connections`,
        url: settingsUrl(origin, connection, app),
      }
    case "consent":
      return {
        code: "needs_consent",
        fix: `Allow ${app.name} to use your ${connection} on Connections`,
        url: settingsUrl(origin, connection, app),
      }
    case "own":
      return {
        code: "not_allowed",
        fix: `You chose less for yourself on ${connection}: change it on its Connections page`,
        url: `${origin}/connections/${connection}`,
      }
    default:
      return { code: "not_allowed", fix: `Ask ${ask} if you need it`, url: undefined }
  }
}

export const shownRefusal = ({ code, fix, url }: Refusal) =>
  url === undefined ? { code, fix } : { code, fix, url }

export const viewerTools = (tools: AppTools, connection: string) =>
  Object.entries(tools)
    .flatMap(([q, b]) =>
      b === "viewer" && q.startsWith(`${connection}.`) ? [q.slice(connection.length + 1)] : [],
    )
    .toSorted()

export const decodeNames = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)

export type ConnectionRow = {
  name: string
  url: string
  credential: string
  everyone: string
  created: string
  created_by: string
  refreshed: string | null
  problem: string | null
  provider: string | null
  sign_in: string | null
  api: string | null
  limits: string | null
}

const decodeLimits = Schema.decodeUnknownOption(Schema.fromJsonString(ConnectionLimitsBody))

export const limitsOf = (row: ConnectionRow): ConnectionLimits | undefined =>
  row.limits === null ? undefined : Option.getOrUndefined(decodeLimits(row.limits))

export const rateRefusalMessage = (connection: string, over: ConnectionRateRefusal) =>
  `${connection} reached its ${over.scope === "person" ? "per-person" : "workspace"} call limit (${over.max} per ${over.windowSeconds}s): try again in ${over.retryAfter}s`

export const apiOf = (row: ConnectionRow) =>
  row.api === null ? undefined : Option.getOrUndefined(decodeApiSource(row.api))

export type ToolRow = {
  name: string
  description: string
  input: string
  annotations: string
  read_only: number
}

export type CallRow = {
  id: number
  at: string
  trace: string
  person: string
  runs_as: string
  connection: string
  tool: string
  outcome: string
  ms: number
  why: string
  app: string
}

export const decodeCredential = Schema.decodeUnknownSync(CredentialOwner)

export const decodeLevel = Schema.decodeUnknownSync(Level)

export const decodeWant = Schema.decodeUnknownSync(Want)

export const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

export const firstLine = (text: string) => {
  const line = text.trim().split("\n")[0] ?? ""

  return line.length > 200 ? `${line.slice(0, 197)}...` : line
}

const TokenBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ token: Schema.String })),
)

export const tokenOf = (text: string) =>
  Option.match(TokenBody(text), { onNone: () => text.trim(), onSome: (b) => b.token.trim() })

export const NewConnection = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  credential: CredentialOwner,
  everyone: Schema.optionalKey(Level),
  signIn: Schema.optionalKey(Schema.Literals(["oauth", "token"])),
  scopes: Schema.optionalKey(Schema.String),
  authorizeParams: Schema.optionalKey(Schema.String),
})

export const NewApiConnection = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["openapi", "graphql"]),
  spec: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  credential: CredentialOwner,
  everyone: Schema.optionalKey(Level),
  auth: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  signIn: Schema.optionalKey(Schema.Literals(["oauth", "token"])),
  scopes: Schema.optionalKey(Schema.String),
  authorizeParams: Schema.optionalKey(Schema.String),
})

export type ApiAdd = {
  readonly name: string
  readonly kind: "openapi" | "graphql"
  readonly spec: string | undefined
  readonly url: string | undefined
  readonly credential: CredentialOwner
  readonly everyone: Level | undefined
  readonly auth?: string | undefined
  readonly tags: ReadonlyArray<string> | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly provider: string | null
  /** People sign in (OAuth) via protected resource metadata, else the catalog entry's issuer. */
  readonly signIn?: {
    readonly issuer: string | undefined
    readonly scopes: string
    readonly params: string | undefined
  }
}

export const authFrom = (written: string): ApiAuth | undefined => {
  const [where = "", name = ""] = written.split(":")

  if (written === "bearer") return BEARER

  if (written === "basic") return { in: "header", name: "authorization", prefix: "Basic " }

  if (where === "header" && name !== "") return { in: "header", name, prefix: "" }

  if (where === "query" && name !== "") return { in: "query", name }

  return undefined
}

export const authShown = (auth: ApiAuth) =>
  auth.in === "query"
    ? `query:${auth.name}`
    : auth.name === "authorization" && auth.prefix === "Bearer "
      ? "bearer"
      : auth.name === "authorization" && auth.prefix === "Basic "
        ? "basic"
        : `header:${auth.name}`

export type Listing = {
  readonly search: string | undefined
  readonly past: number
  readonly brief?: number
}

export const EVERY_TOOL: Listing = { search: undefined, past: Number.POSITIVE_INFINITY }

export const SEARCH_MAX = 10

const FILLER = new Set([
  "a",
  "an",
  "the",
  "for",
  "by",
  "of",
  "to",
  "and",
  "or",
  "in",
  "on",
  "with",
  "my",
  "all",
  "its",
])

export const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()

export const wordsOf = (search: string) => {
  const words = plain(search)
    .split(/[^a-z0-9]+/)
    .flatMap((w) => (w.length > 1 ? [w.replace(/(ies|es|s)$/, "") || w] : []))

  const meant = words.filter((w) => !FILLER.has(w))

  return meant.length === 0 ? words : meant
}

export const NO_TOOLS: ReadonlyArray<string> = []

export const ConnectBody = Schema.Struct({ scope: Schema.optionalKey(Schema.String) })

export const IconBody = Schema.Struct({ type: Schema.String, base64: Schema.String })

export const ClientBody = Schema.Struct({
  clientId: Schema.String,
  secret: Schema.optionalKey(Schema.String),
})

export const Named = Schema.Struct({ name: Schema.String })

export const LevelChange = Schema.Struct({
  connection: Schema.String,
  who: Schema.String,
  level: Schema.Literals(["none", "read", "all", "unset"]),
})

export const ToolChange = Schema.Struct({
  connection: Schema.String,
  tool: Schema.String,
  change: Schema.Literals(["disable", "enable", "read", "unread"]),
})

export const ExplainRequest = Schema.Struct({
  person: Schema.String,
  tool: Schema.String,
  as: Schema.optionalKey(Schema.Literals(["workspace", "me"])),
  app: Schema.optionalKey(Schema.String),
})

export const OwnLevel = Schema.Struct({ level: Schema.Literals(["all", "read", "none"]) })

export const OwnTool = Schema.Struct({ tool: Schema.String, on: Schema.Boolean })

export const AskMore = Schema.Struct({
  want: Schema.optionalKey(Want),
  note: Schema.optionalKey(Schema.String),
})

export const bare = (connection: string, tool: string) =>
  tool.startsWith(`${connection}.`) ? tool.slice(connection.length + 1) : tool

export const serverOf = (url: string) => {
  const parsed = new URL(url)

  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`
}

export const AsksOf = Schema.Struct({
  connection: Schema.String,
  want: Want,
  person: Schema.optionalKey(Schema.String),
  people: Schema.optionalKey(Schema.String),
})

export type Subject = string

export const withChange = (
  policy: Policy,
  change: { readonly who: Subject; readonly level: "read" | "all" },
  people: ReadonlyMap<string, string>,
): Policy => {
  if (change.who === "everyone") return { ...policy, everyone: change.level }

  if (change.who.startsWith("group:"))
    return {
      ...policy,
      groups: new Map(policy.groups).set(change.who.slice("group:".length), change.level),
    }

  const id = people.get(change.who.slice("person:".length)) ?? change.who

  return { ...policy, people: new Map(policy.people).set(id, change.level) }
}

export const movedBy = (before: Policy, after: Policy, everyone: ReadonlyArray<Person>) =>
  everyone.filter((p) => levelOf(before, p).level !== levelOf(after, p).level)

export const ActivityRequest = Schema.Struct({
  connection: Schema.optionalKey(Schema.String),
  tool: Schema.optionalKey(Schema.String),
  person: Schema.optionalKey(Schema.String),
  app: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: KEEP_TOOL_CALLS })),
  ),
})

export const splitTool = (qualified: string) => {
  const dot = qualified.indexOf(".")

  return dot <= 0 ? undefined : ([qualified.slice(0, dot), qualified.slice(dot + 1)] as const)
}

export const RUNS_AS: Readonly<Record<RunsAs, string>> = {
  none: "no token: the server takes none",
  workspace: "the workspace's token",
  me: "your own token",
}

export const shortWhy = (decision: Decision, level: { level: string; from: string }) => {
  if (decision.allowed) return undefined

  if (decision.setting === "disabled") return "disabled for everyone by the workspace's admins"

  if (decision.setting === "level" && level.level === "none")
    return `your level is none (from ${level.from})`

  if (decision.setting === "level")
    return `not a read tool, and your level is read (from ${level.from})`

  if (decision.setting === "own") return "you chose less for yourself"

  return decision.message
}
