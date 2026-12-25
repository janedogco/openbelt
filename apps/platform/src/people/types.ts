import { createHash } from "node:crypto"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  type AgentApps,
  type AgentConnections,
  type AgentLevel,
  emailOf,
  GroupIcon,
  Joining as JoiningSchema,
  type Person,
  PersonId,
  type Refused,
  type Role,
  Role as RoleSchema,
  strayCheck,
} from "@openbelt/model"

export const hashTokenSync = (token: string) => createHash("sha256").update(token).digest("hex")

export const hashToken = (token: string) => Effect.sync(() => hashTokenSync(token))

export const hex = (bytes: number) => crypto.getRandomValues(new Uint8Array(bytes)).toHex()

export const decodePersonId = Schema.decodeUnknownSync(PersonId)

const decodeRole = Schema.decodeUnknownSync(RoleSchema)

export const isGroupIcon = Schema.is(GroupIcon)

export const decodeJoining = Schema.decodeUnknownSync(JoiningSchema)

/** The apps a workspace lets frame its other apps (a builder showing what it builds): at most a few, by name. */
export const EmbedSchema = Schema.Array(
  Schema.String.check(Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/)),
).check(Schema.isMaxLength(10))

export const decodeEmbed = Schema.decodeUnknownOption(Schema.fromJsonString(EmbedSchema))

export const newPersonId = () => decodePersonId(`p_${hex(8)}`)

/** A new member's id (View as), the same every time for the same group: p_ffff then twelve hex digits of the group's name. */
export const newMemberId = (group: string | null) => {
  let h = 0xcbf29ce484222325n

  for (const c of new TextEncoder().encode(group ?? ""))
    h = BigInt.asUintN(64, (h ^ BigInt(c)) * 0x100000001b3n)

  return decodePersonId(`p_ffff${h.toString(16).padStart(16, "0").slice(-12)}`)
}

export type Member = {
  readonly id: PersonId
  readonly email: string
  readonly name: string
  readonly role: Role
  readonly groups: ReadonlyArray<string>
}

export type Admission =
  | { readonly kind: "member"; readonly person: Member }
  | { readonly kind: "anonymous" }
  | { readonly kind: "not_invited"; readonly email: string }
  | {
      readonly kind: "removed"
      readonly email: string
      readonly removed: string
      readonly by: string
    }
  | { readonly kind: "signed_out" }
  | {
      readonly kind: "plan_limit"
      readonly email: string
      readonly message: string
    }
  /** A trial nobody has claimed (trials.ts): no person gets in, only check_app's sealed sessions (the gateway lets those by). */
  | { readonly kind: "trial" }
  /** check_app's browser (its OpenBeltCheck/ user agent, which a page can't change) on a host its check holds no session for. */
  | { readonly kind: "stray"; readonly host: string }

export type TokenCheck =
  /**
   * client: the OAuth client the token was given to, by the name its metadata document or registration gave; null for an API token.
   * credential: the API token's or sign-in's id. apps: the apps it may use. level: what it can do. connections: what it may do
   * with each connection (an API token's follow its level).
   */
  | {
      readonly kind: "valid"
      readonly person: Member
      readonly client: string | null
      readonly credential: string
      readonly apps: AgentApps
      readonly level: AgentLevel
      readonly connections: AgentConnections
      readonly scopes: ReadonlyArray<string>
    }
  | { readonly kind: "unknown" }
  | { readonly kind: "expired"; readonly expired: string }
  | { readonly kind: "access_expired"; readonly expired: string }
  | { readonly kind: "revoked"; readonly revoked: string; readonly why: string }

export type PeopleDeps = {
  readonly storage: DurableObjectStorage
  readonly workspaceId?: string | undefined
  readonly disconnect: (
    email: string,
    apps: ReadonlyArray<string>,
    why: string,
    kind: "removed" | "regrouped" | "signed_out",
  ) => Effect.Effect<number, never, HoldingTurn>
  readonly forget: (person: PersonId, by: string) => Effect.Effect<number, never, HoldingTurn>
  readonly forgetGroup: (group: string) => Effect.Effect<void, never, HoldingTurn>
  /** Someone is in this workspace's people now (any status): the base host's index of who is in which workspace hears of it (workspace.ts). */
  readonly listed: (email: string) => Effect.Effect<void, never, HoldingTurn>
  /** Why nobody may be let in yet (an unclaimed trial, trials.ts), or undefined. */
  readonly shut: () => string | undefined
  /** The plan's limits (billing.ts): how many people, and whether SCIM. Each passes when billing is off. */
  readonly billing: {
    readonly checkAddPerson: (activeCount: number) => Effect.Effect<void, Refused, HoldingTurn>
    readonly checkScim: () => Effect.Effect<void, Refused, HoldingTurn>
  }
  /** Under OPENBELT_SIGNIN=local: the solo local owner's email, admitted as workspace admin automatically. */
  readonly localAdmin?: string | null
}

export const askAdmins = (admins: ReadonlyArray<string>, what: string) =>
  admins.length === 0
    ? `It has no admins yet: whoever runs this OpenBelt names one (POST /_ops/workspace-admins), who can ${what}.`
    : `Ask ${admins.join(" or ")} to ${what}.`

export const refusalOf = (workspace: string, admission: Admission) => {
  if (admission.kind === "member" || admission.kind === "anonymous") return undefined

  if (admission.kind === "stray") return strayCheck(admission.host)

  if (admission.kind === "trial")
    return `${workspace} is a trial until someone claims it: the agent that made it has the claim link, for the person it works for. Until then its apps open only in the agent's check_app.`

  if (admission.kind === "not_invited")
    return `${admission.email} isn't a member of ${workspace}, which is invite-only. Ask a workspace admin to invite you.`

  if (admission.kind === "removed")
    return `${admission.email} was removed from ${workspace} by ${admission.by} on ${admission.removed.slice(0, 10)}. Ask a workspace admin to invite you again if that's a mistake.`

  if (admission.kind === "plan_limit") return admission.message

  return `${workspace} is invite-only, and nobody signed you in here (the front door, Tailscale, didn't say who you are). Open it from a device signed in as a member, or ask a workspace admin to invite you.`
}

/** A token the base host's /mcp gave out (`acme~pra_...`, base-shared.ts WORKSPACE_TOKEN): no workspace's own host takes it. */
const FROM_BASE_HOST = /^[a-z0-9][a-z0-9-]{0,62}~pr[acr]_/

export const tokenRefusal = (workspace: string, check: TokenCheck, presented?: string) => {
  const another = `Ask whoever runs this OpenBelt for one (POST /_ops/tokens), or make another with a token of yours that works (bun run workspace tokens create).`

  if (check.kind === "valid") return undefined

  if (check.kind === "unknown" && presented !== undefined && FROM_BASE_HOST.test(presented))
    return `that token is from an agent's sign-in at this OpenBelt's base host, and it works only at the base host's /mcp, not on ${workspace}'s own host: send it there. ${workspace}'s own /mcp takes an API token of ${workspace} (token_create makes one).`

  if (check.kind === "unknown")
    return `that isn't an API token of ${workspace}: tokens work only on the workspace that issued them. ${another}`

  if (check.kind === "expired")
    return `this token of ${workspace} expired on ${check.expired.slice(0, 10)}. ${another}`

  if (check.kind === "access_expired")
    return `this access token of ${workspace} expired at ${check.expired}: your MCP client gets a new one with its refresh token, or signs in again`

  return `this token of ${workspace} was revoked on ${check.revoked.slice(0, 10)}: ${check.why}.`
}

export const legacyEmail = (user: string) =>
  emailOf(user) ??
  `${
    user
      .toLowerCase()
      .replaceAll(/[^a-z0-9._+-]/g, "-")
      .slice(0, 64) || "user"
  }@legacy.invalid`

/** A refusal's reason as a person reads it: a sentence, capital first and a full stop last. */
export const sentence = (text: string) => {
  const said = text.trim().replace(/[.:;,]$/, "")

  return said === "" ? "That wasn't accepted." : `${said.charAt(0).toUpperCase()}${said.slice(1)}.`
}

export const defaultName = (email: string) => email.split("@")[0] ?? email

export type PersonRow = {
  id: string
  email: string
  name: string
  role: string
  created: string
  invited_by: string | null
  joined: string | null
  removed: string | null
  removed_by: string | null
  groups: string
}

export const PEOPLE = `SELECT p.id, p.email, p.name, p.role, p.created, p.invited_by, p.joined, p.removed,
  p.removed_by, COALESCE((SELECT json_group_array(grp) FROM (SELECT grp FROM group_members
    WHERE person = p.id ORDER BY grp)), '[]') AS groups
  FROM people p`

const decodeNames = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)))

export const toPerson = (row: PersonRow): Person => {
  const base = {
    id: decodePersonId(row.id),
    email: row.email,
    name: row.name,
    role: decodeRole(row.role),
    created: row.created,
    groups: decodeNames(row.groups),
  }

  if (row.removed !== null)
    return { ...base, status: "removed", removed: row.removed, removedBy: row.removed_by ?? "" }

  if (row.joined !== null) return { ...base, status: "active", joined: row.joined }

  return { ...base, status: "invited", invitedBy: row.invited_by ?? "" }
}

export const toMember = (person: Person): Member => ({
  id: person.id,
  email: person.email,
  name: person.name,
  role: person.role,
  groups: person.groups,
})
