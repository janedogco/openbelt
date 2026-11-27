import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"
import { GROUP_ICON_NAMES } from "../group-icons.ts"
import { SLUG, nameRule } from "./ids.ts"

/**
 * Who a page is for. `viewedBy`: an admin (that email) sees the workspace as this person sees it (View as), so the person is only read:
 * never joined, renamed or marked seen.
 */
export const Viewer = Schema.Struct({
  email: Schema.String,
  name: Schema.String,
  viewedBy: Schema.optionalKey(Schema.String),
  /** Where their picture is shown from in this workspace, or null with none; missing when the session didn't look (people.ts avatarOf). */
  avatar: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export type Viewer = typeof Viewer.Type

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/

export const emailOf = (text: string) => {
  const email = text.trim().toLowerCase()

  return EMAIL.test(email) ? email : undefined
}

export const Email = Schema.String.pipe(
  Schema.decode(SchemaTransformation.trim()),
  Schema.decode(SchemaTransformation.toLowerCase()),
  Schema.check(
    Schema.isPattern(EMAIL, {
      description: 'an email, e.g. "ada@acme.com"',
      message: 'that isn\'t an email: send one like "ada@acme.com"',
    }),
  ),
)

export const PersonId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^p_[0-9a-f]{16}$/, { description: 'like "p_3f9c0a1b2c3d4e5f"' })),
  Schema.brand("PersonId"),
)

export type PersonId = typeof PersonId.Type

export const Role = Schema.Literals(["admin", "member"])

export type Role = typeof Role.Type

export const Joining = Schema.Literals(["open", "invite"])

export type Joining = typeof Joining.Type

const group = nameRule(
  SLUG,
  'lowercase letters, digits and dashes, e.g. "support"',
  (name) =>
    `"${name.slice(0, 60)}" isn't a group name: use 1-40 lowercase letters, digits and dashes, starting and ending with a letter or digit (e.g. "support")`,
)

export const groupNameProblem = group.problem

export const PersonRef = Schema.Struct({ id: PersonId, email: Schema.String })

const PersonFields = {
  id: PersonId,
  email: Schema.String,
  name: Schema.String,
  role: Role,
  created: Schema.String,
  groups: Schema.Array(Schema.String),
}

export const Person = Schema.Union([
  Schema.Struct({
    ...PersonFields,
    status: Schema.Literal("invited"),
    invitedBy: Schema.String,
  }),
  Schema.Struct({ ...PersonFields, status: Schema.Literal("active"), joined: Schema.String }),
  Schema.Struct({
    ...PersonFields,
    status: Schema.Literal("removed"),
    removed: Schema.String,
    removedBy: Schema.String,
  }),
])

export type Person = typeof Person.Type

/** A group's icon (group-icons.ts, from Lucide). */
export const GroupIcon = Schema.Literals(GROUP_ICON_NAMES)

export type GroupIcon = typeof GroupIcon.Type

/** The icon an admin picked for a group; without one, its pages pick one from its name. */
const GroupIconField = { icon: Schema.optionalKey(GroupIcon) }

export const Group = Schema.Union([
  Schema.Struct({
    name: Schema.String,
    source: Schema.Literal("openbelt"),
    members: Schema.Array(PersonRef),
    ...GroupIconField,
  }),
  Schema.Struct({
    name: Schema.String,
    source: Schema.Literal("scim"),
    externalId: Schema.String,
    members: Schema.Array(PersonRef),
    ...GroupIconField,
  }),
])

export type Group = typeof Group.Type

/**
 * A new member (View as): a made-up person in one group, or in none (only what everyone gets), never stored. Their address is at a
 * reserved .invalid domain (RFC 6761), so nobody signs in as one: admit refuses it outside View as.
 */
const NEW_MEMBER_DOMAIN = "new-member.invalid"

export const newMemberEmail = (groupName: string | null) =>
  groupName === null ? `everyone@${NEW_MEMBER_DOMAIN}` : `group-${groupName}@${NEW_MEMBER_DOMAIN}`

/** The group a new member's address names (null: everyone's), or undefined for any other address. */
export const newMemberOf = (email: string): { readonly group: string | null } | undefined => {
  const [local = "", domain] = email.split("@")

  if (domain !== NEW_MEMBER_DOMAIN) return undefined

  if (local === "everyone") return { group: null }

  const named = /^group-(.+)$/.exec(local)?.[1]

  return named === undefined || groupNameProblem(named) !== undefined ? undefined : { group: named }
}

/** Who an admin is viewing the workspace as (View as), for the band across their pages: a person, or a new member of a group. */
export type ViewingAs =
  | { readonly kind: "person"; readonly email: string; readonly name: string }
  | {
      readonly kind: "new_member"
      readonly email: string
      readonly name: string
      /** Their group; null: only what everyone gets. */
      readonly group: string | null
      /** Every group here, for the band's switch. */
      readonly groups: ReadonlyArray<{ readonly name: string; readonly icon?: GroupIcon }>
    }

export const WhoAmI = Schema.Struct({
  workspace: Schema.String,
  person: Schema.Struct({
    id: PersonId,
    email: Schema.String,
    name: Schema.String,
    role: Role,
    status: Schema.Literals(["invited", "active", "removed"]),
  }),
  groups: Schema.Array(Schema.String),
  joining: Joining,
  admins: Schema.Array(Schema.String).annotate({ description: "The workspace's admins' emails" }),
})

export type WhoAmI = typeof WhoAmI.Type

export const ManagementAnswer = Schema.Struct({
  status: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })),
  body: Schema.Record(Schema.String, Schema.Json),
})

export type ManagementAnswer = typeof ManagementAnswer.Type
