import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { connectionLabel } from "../../connections/labels.ts"
import {
  type AdminAction,
  type ApiToken,
  type AppCounts,
  type ConnectionView,
  type CredentialOwner,
  type Group,
  type GroupIcon,
  type Joining,
  type Json,
  Level,
  type Person,
  type Want,
} from "@openbelt/model"
import type { SignedIn } from "../../auth/oauth.ts"

/** A person on a settings page: who they are, and where their picture is shown from (null: their initials). */
export type Member = Person & { readonly avatar: string | null }

export type Ask = {
  readonly connection: string
  readonly app: string
  readonly env: string | undefined
}

export type Asked = Ask & {
  readonly problem: string | null
  readonly tools: ReadonlyArray<{ readonly tool: string; readonly description: string }>
  readonly consented: boolean
}

/** Who gets a connection, for its page (admins): everyone's level, then each group and exception that sets one. */
export type WhoHas = {
  readonly everyone: Level
  readonly groups: ReadonlyArray<{
    readonly name: string
    /** The icon an admin picked; null: the one its name picks. */
    readonly icon: GroupIcon | null
    readonly members: number
    readonly level: Level
  }>
  readonly people: ReadonlyArray<{
    readonly email: string
    readonly name: string
    readonly level: Level
  }>
  /** Groups and people without a level of their own here, to add one. */
  readonly unset: {
    readonly groups: ReadonlyArray<string>
    readonly people: ReadonlyArray<{ readonly email: string; readonly name: string }>
  }
  /** What removing it takes away, for its Remove dialog. */
  readonly uses: {
    /** The names (or emails) of the people signed in to it. */
    readonly people: ReadonlyArray<string>
    readonly workspace: boolean
    /** The names of the apps allowed to use it. */
    readonly apps: ReadonlyArray<string>
  }
}

export type AccountData = {
  readonly person: {
    readonly email: string
    readonly name: string
    readonly role: string
    readonly avatar: string | null
  }
  readonly connections: ReadonlyArray<ConnectionView>
  readonly consents: ReadonlyArray<{
    readonly app: string
    readonly connection: string
    readonly tools: ReadonlyArray<string>
    readonly granted: string
  }>
  readonly tokens: ReadonlyArray<ApiToken>
  readonly signedIn: ReadonlyArray<SignedIn>
  /** How many apps the person can use, and how many of those they own: what the agent choices count. */
  readonly counts: AppCounts
  readonly asks: ReadonlyArray<{
    readonly app: string
    readonly connection: string
    readonly asked: string
  }>
  readonly ask: Asked | null
  /** With an ask, every account its app binds to "viewer" (its openbelt.json order): one review page asks for them all. */
  readonly accounts: ReadonlyArray<Asked>
  readonly admins: ReadonlyArray<string>
  readonly icons: Readonly<Record<string, string>>
  /** Who added each connection and when, and its last refresh. */
  readonly added: Readonly<
    Record<string, { readonly by: string; readonly at: string; readonly refreshed: string | null }>
  >
  /** Each connection's Who has access, for admins (empty for everyone else). */
  readonly whoHas: Readonly<Record<string, WhoHas>>
}

export type NoticeTone = "success" | "warning" | "error"

export type Notice = {
  readonly ok: boolean
  readonly message: string
  readonly made: {
    readonly kind: "api" | "scim"
    readonly token: string
    readonly id: string
    readonly expires: string | null
    /** A SCIM token's label: the directory it was made for (DIRECTORIES). */
    readonly label?: string
  } | null
  readonly go?: string
  /** Keep as an inline .notice even when ok is true (for multi-sentence instructions). */
  readonly inline?: true
  /** Optional bold heading for an inline .notice block (matches brand/book.html). */
  readonly title?: string
  /** Optional tone for status toasts (defaults to success when ok, error otherwise). */
  readonly tone?: NoticeTone
}

export const doneNotice = (message: string): Notice => ({ ok: true, message, made: null })

export const inlineNotice = (title: string, message: string, ok = true): Notice => ({
  ok,
  title,
  message,
  made: null,
  inline: true,
})

const LEVEL_WORDS: Readonly<Record<Level, string>> = {
  none: "can't use it",
  read: "read tools only",
  all: "all tools",
}

const Removed = Schema.Struct({ revoked: Schema.Number, closed: Schema.Number })

const Added = Schema.Struct({
  connection: Schema.Struct({ name: Schema.String, credential: Schema.String, everyone: Level }),
  listed: Schema.Struct({
    tools: Schema.optional(Schema.Number),
    problem: Schema.optional(Schema.String),
  }),
})

const LEVEL_WORDS_ADDED: Readonly<Record<Level, string>> = {
  none: "nobody can use it yet",
  read: "everyone can use the ones that only read",
  all: "everyone can use them all",
}

export const adminSaid = (
  action: AdminAction,
  asked: Readonly<Record<string, string>>,
  answer: Readonly<Record<string, Json>>,
  workspace: string,
) =>
  Match.value(action)
    .pipe(
      Match.when("people/invite", () =>
        answer["invited"] === true
          ? `Invited ${asked["email"]} as ${asked["role"] === "admin" ? "an admin" : "a member"}.`
          : `${asked["email"]} is already in ${workspace}.`,
      ),
      Match.when("people/remove", () => {
        const counts = Schema.decodeUnknownOption(Removed)(answer)

        return `Removed ${asked["person"]}${Option.isSome(counts) ? `: ${counts.value.revoked} API ${counts.value.revoked === 1 ? "token" : "tokens"} revoked, ${counts.value.closed} open ${counts.value.closed === 1 ? "page" : "pages"} closed` : ""}.`
      }),
      Match.when(
        "people/role",
        () => `${asked["person"]} is now ${asked["role"] === "admin" ? "an admin" : "a member"}.`,
      ),
      Match.when(Match.is("joining", "rename", "icon", "icon/clear"), (a) =>
        a === "icon"
          ? "The workspace has your icon now, for everyone."
          : a === "icon/clear"
            ? `Removed ${workspace}'s icon: it shows its first letter again.`
            : a === "rename"
              ? `The workspace is called ${workspace} now. Its old names still reach it, and pages opened there come here. Signed in with an email? Sign in again here.`
              : asked["joining"] === "invite"
                ? `Only people invited here can join ${workspace} now.`
                : `Anyone the front door lets in joins ${workspace} on their first visit now.`,
      ),
      Match.when("scim/token", () => "Made a SCIM token."),
      Match.when(
        "scim/revoke",
        () =>
          "Stopped syncing: the directory's SCIM token is revoked, and it can't change people here any more.",
      ),
      Match.when("groups/create", () =>
        answer["created"] === true
          ? `Made the group ${asked["name"]}. Add people to it below.`
          : `There's already a group ${asked["name"]}.`,
      ),
      Match.when("groups/icon", () =>
        asked["icon"] === ""
          ? `${asked["name"]}'s icon comes from its name again.`
          : `Changed ${asked["name"]}'s icon.`,
      ),
      Match.when("groups/delete", () => `Deleted the group ${asked["name"]}.`),
      Match.when("groups/add", () => {
        const people = (asked["people"] ?? asked["person"] ?? "").split(",")

        return `Added ${people.length === 1 ? people[0] : `${people.length} people`} to ${asked["group"]}.`
      }),
      Match.when("groups/remove", () => `Took ${asked["person"]} out of ${asked["group"]}.`),
      Match.when(
        "people/tokens/revoke",
        () => `Revoked token ${asked["id"]}: an agent using it is refused now.`,
      ),
      Match.when("access", () => {
        const who = asked["who"] ?? ""
        const level = Schema.decodeUnknownOption(Level)(asked["level"])
        const group = who.startsWith("group:")
        const name = group ? who.slice("group:".length) : who.slice("person:".length)

        const words = Option.isSome(level)
          ? LEVEL_WORDS[level.value]
          : group
            ? "the same as everyone"
            : "no exception"

        return `${connectionLabel(asked["connection"] ?? "")} for ${name === "everyone" ? "everyone" : name}: ${words}.`
      }),
      Match.when(
        "access/tool",
        () =>
          `${asked["connection"]}.${asked["tool"]} is ${asked["change"] === "disable" ? "off" : "back on"} for everyone.`,
      ),
      Match.when("access/asks/grant", () => {
        const n = Array.isArray(answer["people"]) ? answer["people"].length : 0

        return `Gave ${n === 1 ? "them" : `${n} people`} ${asked["want"]} on ${connectionLabel(asked["connection"] ?? "")}, as an exception each, as they asked.`
      }),
      Match.when("access/asks/close", () => {
        const n = Array.isArray(answer["people"]) ? answer["people"].length : 0

        return `Not now: closed ${n === 1 ? "the ask" : `${n} asks`} for ${asked["want"]} on ${connectionLabel(asked["connection"] ?? "")}. They can ask again.`
      }),
      Match.when("connections/client", () => `Saved the OAuth app. People can connect it now.`),
      Match.when(Match.is("connections/icon", "connections/icon/clear"), (done) =>
        done === "connections/icon"
          ? `${connectionLabel(asked["connection"] ?? "")} has your icon now, for everyone.`
          : `Removed ${connectionLabel(asked["connection"] ?? "")}'s icon: it's back to its own.`,
      ),
      Match.when("connections/remove", () => `Removed ${connectionLabel(asked["name"] ?? "")}.`),
      Match.when("connections/add", () => {
        const added = Schema.decodeUnknownOption(Added)(answer)

        if (Option.isNone(added)) return "Added it."

        const { connection, listed } = added.value
        const label = connectionLabel(connection.name)

        if (listed.tools !== undefined)
          return `Added ${label}, with ${listed.tools} ${listed.tools === 1 ? "tool" : "tools"}: ${LEVEL_WORDS_ADDED[connection.everyone]}.`

        if (listed.problem !== undefined)
          return `Added ${label}, but it isn't answering like an MCP server yet. Open it to see why.`

        return connection.credential === "person"
          ? `Added ${label}. People connect their own the first time an agent or app needs it.`
          : `Added ${label}. Open it to connect the workspace's account, once, for everyone.`
      }),
    )
    .pipe(
      Match.when(Match.is("billing/checkout", "billing/portal"), (done) =>
        done === "billing/checkout"
          ? "Opening Stripe Checkout."
          : "Opening the Stripe billing portal.",
      ),
      Match.exhaustive,
    )

export const refusedNotice = (message: string, title?: string): Notice =>
  title === undefined
    ? { ok: false, message, made: null }
    : { ok: false, message, made: null, title }

export type Result = { readonly level: Level; readonly from: string }

export type ConnectionStatus = {
  readonly needsApp: boolean
  readonly workspaceSignIn: "set" | "missing" | "stopped" | "not used"
  readonly connected: number
  /** Why OpenBelt couldn't list its tools the last time it tried; null while it can. */
  readonly problem: string | null
}

export type WorkspaceData = {
  readonly me: string
  readonly joining: Joining
  /** Who asked to join (from the base host's workspace picker) and isn't invited yet. */
  readonly asks: ReadonlyArray<string>
  /** When each person last visited (email to time); a person never seen isn't in it. */
  readonly seen: Readonly<Record<string, string>>
  readonly scim: {
    readonly tokens: ReadonlyArray<{
      readonly id: string
      readonly label: string
      readonly created: string
      readonly madeBy: string
      readonly lastUsed: string | null
      readonly revoked: string | null
    }>
    readonly recent: ReadonlyArray<{
      readonly at: string
      readonly method: string
      readonly path: string
      readonly status: number
      readonly note: string
      readonly trace: string
      /** The SCIM token that made it; null for a request logged before tokens were recorded. */
      readonly token: string | null
    }>
  }
  readonly people: ReadonlyArray<Member>
  readonly groups: ReadonlyArray<Group>
  readonly connections: ReadonlyArray<{
    readonly connection: string
    readonly url: string
    readonly provider?: string
    readonly credential: CredentialOwner
    readonly everyone: Level
    readonly groups: Readonly<Record<string, Level>>
    readonly people: Readonly<Record<string, Level>>
    readonly result: Readonly<Record<string, Result>>
    readonly status: ConnectionStatus
  }>
  readonly registered: ReadonlyArray<string>
  /** The issuers this deploy has OpenBelt's own app at (platform-apps.ts): nothing to register there. */
  readonly platform: ReadonlyArray<string>
  readonly icons: Readonly<Record<string, string>>
}

/** Requests: people's asks for more, one group per connection and level asked for. */
export type AsksData = {
  readonly groups: ReadonlyArray<{
    readonly connection: string
    readonly want: Want
    readonly asks: ReadonlyArray<{
      readonly email: string
      readonly name: string
      readonly asked: string
    }>
  }>
}

/** One request's review: who asked and why, and who can use the connection now (each group at its level, the rest at everyone's). */
export type RequestData = {
  readonly connection: string
  readonly want: Want
  readonly asks: ReadonlyArray<{
    readonly email: string
    readonly name: string
    readonly avatar: string | null
    readonly groups: ReadonlyArray<string>
    readonly note: string
    readonly asked: string
  }>
  readonly everyone: Level
  readonly groups: ReadonlyArray<{
    readonly name: string
    readonly icon: GroupIcon | null
    readonly members: number
    readonly level: Level
  }>
  /** How many people are in no group: they get everyone's level. */
  readonly ungrouped: number
}

/** The numbers beside Settings' list: Connections' Needs you, and Requests' open groups (admins). */
export type NavCounts = {
  readonly needs: number
  readonly requests: number
  readonly agents: number
  readonly devices: number
}

/** One call a person's agent made, for their page or the agent's. */
export type AgentUse = {
  readonly at: string
  readonly tool: string
  readonly app: string
  readonly outcome: string
}

/** One person's API tokens and last few uses, for their page. */
export type PersonDetail = {
  readonly tokens: ReadonlyArray<ApiToken>
  readonly uses: ReadonlyArray<AgentUse>
}

export type Stopped = {
  readonly kind: "refused" | "forgotten" | "stopped"
  readonly at: string | null
  readonly whose: "me" | "workspace"
}

export const stoppedOf = (view: ConnectionView): Stopped | undefined => {
  const reason = view.reconnectReason

  if (reason === undefined) return undefined

  const kind = Match.value(reason.kind).pipe(
    Match.whenOr("revoked", "expired", "rejected_after_refresh", () => "refused" as const),
    Match.when("registration", () => "forgotten" as const),
    Match.whenOr("cut_short", "rapt", "unsaved", () => "stopped" as const),
    Match.exhaustive,
  )

  return { kind, at: reason.at, whose: reason.whose === "yours" ? "me" : "workspace" }
}

/**
 * What Connections' Needs you lists for its viewer: each sign-in of theirs that stopped, on a connection they can use, and each app
 * waiting for their accounts. The Connections count beside Settings' list is how many.
 */
export const needsOf = (data: Pick<AccountData, "connections" | "asks">) => ({
  stopped: data.connections.filter((v) => v.level !== "none" && stoppedOf(v)?.whose === "me"),
  apps: Map.groupBy(data.asks, (a) => a.app),
})
