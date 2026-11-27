import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { AppCounts } from "../dials.ts"
import type { Device } from "../devices.ts"
import { connectionLabel, type Top } from "../home.ts"
import type { Inbox } from "../inbox.ts"
import {
  type AdminAction,
  type AgentApps,
  type AgentLevel,
  type ApiToken,
  type ConnectionView,
  type CredentialOwner,
  type Group,
  type GroupIcon,
  type Joining,
  type Json,
  Level,
  type Person,
  type SettingsAction,
  Want,
  type Workspace,
  type WorkspaceId,
} from "../model.ts"
import type { SignedIn } from "../oauth.ts"
import type { ProviderButton } from "../oidc.ts"

/** A person on a settings page: who they are, and where their picture is shown from (null: their initials). */
export type Member = Person & { readonly avatar: string | null }

export const Section = Schema.Literals(["agents", "people", "groups", "sync", "events"])

export type Section = typeof Section.Type

export type Nav = "none" | "member" | "admin"

export type NavPage = Section | "connections" | "requests" | "billing" | "workspace"

export type WorkspacePage =
  | { readonly kind: "people" }
  | { readonly kind: "groups" }
  | { readonly kind: "sync" }
  | { readonly kind: "group"; readonly name: string }
  | { readonly kind: "person"; readonly email: string }
  | { readonly kind: "events" }
  | { readonly kind: "requests" }
  | { readonly kind: "request"; readonly connection: string; readonly want: Want }
  | { readonly kind: "catalog" }
  | { readonly kind: "provider"; readonly id: string }
  | { readonly kind: "address" }
  | { readonly kind: "billing" }
  | { readonly kind: "settings" }

export const isConnectionsPage = (page: WorkspacePage) =>
  page.kind === "catalog" || page.kind === "provider" || page.kind === "address"

const decodeWant = Schema.decodeUnknownOption(Want)

export const workspacePageAt = (below: string): WorkspacePage | undefined => {
  const group = /^groups\/([a-z0-9-]{1,40})$/.exec(below)?.[1]

  if (group !== undefined) return { kind: "group", name: group }

  const person = /^people\/([^/]{3,320})$/.exec(below)?.[1]

  if (person !== undefined)
    return Option.match(Option.liftThrowable(decodeURIComponent)(person), {
      onNone: () => undefined,
      onSome: (email) =>
        email.includes("@") ? { kind: "person", email: email.toLowerCase() } : undefined,
    })

  const provider = /^connections\/add\/([a-z][a-z0-9-]{0,29})$/.exec(below)?.[1]

  if (provider !== undefined) return { kind: "provider", id: provider }

  const [, connection, want] = /^requests\/([a-z][a-z0-9-]{0,29})\/(read|all)$/.exec(below) ?? []

  if (connection !== undefined && want !== undefined)
    return Option.match(decodeWant(want), {
      onNone: () => undefined,
      onSome: (w) => ({ kind: "request", connection, want: w }),
    })

  return Match.value(below).pipe(
    Match.when("requests", () => ({ kind: "requests" as const })),
    Match.when("connections/add", () => ({ kind: "catalog" as const })),
    Match.when("connections/address", () => ({ kind: "address" as const })),
    Match.when("billing", () => ({ kind: "billing" as const })),
    Match.when("workspace", () => ({ kind: "settings" as const })),
    Match.orElse(() => undefined),
  )
}

export const pageAfter = (
  action: SettingsAction,
  fields: Readonly<Record<string, string>>,
  ok: boolean,
): "connections" | "workspace-connections" | "agents" | WorkspacePage =>
  Match.value(action).pipe(
    // Sent back to the page it came from (its notice's go), or refused there; the Agents page is anyone's.
    Match.when(
      Match.is("avatar", "avatar/clear", "devices/want", "devices/forget"),
      () => "agents" as const,
    ),
    Match.when(
      Match.is(
        "tokens/create",
        "tokens/revoke",
        "tokens/change",
        "signins/revoke",
        "signins/change",
        "signins/connection",
        "signins/tool",
        "signins/tools",
        "signins/app",
      ),
      () => "agents" as const,
    ),
    Match.when(
      Match.is(
        "token",
        "token/clear",
        "connect",
        "disconnect",
        "allow",
        "revoke",
        "asks/dismiss",
        "mine/level",
        "mine/tool",
        "mine/ask",
        "mine/unask",
      ),
      () => "connections" as const,
    ),
    Match.when("people/role", () =>
      fields["back"] === "person"
        ? { kind: "person" as const, email: fields["person"] ?? "" }
        : { kind: "people" as const },
    ),
    Match.when("people/tokens/revoke", () => ({
      kind: "person" as const,
      email: fields["person"] ?? "",
    })),
    Match.when(Match.is("people/invite", "people/remove"), () => ({
      kind: "people" as const,
    })),
    Match.when(Match.is("scim/token", "scim/revoke"), () => ({ kind: "sync" as const })),
    Match.when(Match.is("joining", "rename", "icon", "icon/clear"), () => ({
      kind: "settings" as const,
    })),
    Match.when("groups/create", () =>
      ok ? { kind: "group" as const, name: fields["name"] ?? "" } : { kind: "groups" as const },
    ),
    Match.when("groups/delete", () =>
      ok ? { kind: "groups" as const } : { kind: "group" as const, name: fields["name"] ?? "" },
    ),
    Match.when(Match.is("groups/add", "groups/remove"), (done) =>
      fields["back"] === "person"
        ? {
            kind: "person" as const,
            email: (done === "groups/add" ? fields["people"] : fields["person"]) ?? "",
          }
        : { kind: "group" as const, name: fields["group"] ?? "" },
    ),
    Match.when("groups/icon", () => ({ kind: "group" as const, name: fields["name"] ?? "" })),
    Match.when("access", () => {
      const who = fields["who"] ?? ""

      if (fields["back"] === "events") return { kind: "events" as const }

      if (fields["back"] === "connection") return "connections" as const

      if (fields["back"] === "person" && who.startsWith("person:"))
        return { kind: "person" as const, email: who.slice("person:".length) }

      return who.startsWith("group:")
        ? { kind: "group" as const, name: who.slice("group:".length) }
        : { kind: "people" as const }
    }),
    Match.when("access/tool", () => ({ kind: "events" as const })),
    Match.when(Match.is("access/asks/grant", "access/asks/close"), () =>
      Option.match(decodeWant(fields["want"]), {
        onNone: () => ({ kind: "requests" as const }),
        onSome: (want) => ({
          kind: "request" as const,
          connection: fields["connection"] ?? "",
          want,
        }),
      }),
    ),
    Match.when(
      Match.is("connections/client", "connections/icon", "connections/icon/clear"),
      () => "connections" as const,
    ),
    Match.when("connections/remove", () =>
      ok ? ("workspace-connections" as const) : ("connections" as const),
    ),
    Match.when("connections/add", () => {
      const provider = fields["provider"] ?? ""

      if (ok) return "workspace-connections" as const

      return provider === ""
        ? { kind: "address" as const }
        : { kind: "provider" as const, id: provider }
    }),
    Match.when(Match.is("billing/checkout", "billing/portal"), () => ({
      kind: "billing" as const,
    })),
    Match.exhaustive,
  )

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
}

export const doneNotice = (message: string): Notice => ({ ok: true, message, made: null })

const LEVEL_WORDS: Readonly<Record<Level, string>> = {
  none: "can't use it",
  read: "read tools only",
  all: "all tools",
}

const Removed = Schema.Struct({ revoked: Schema.Number, closed: Schema.Number })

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

export const refusedNotice = (message: string): Notice => ({ ok: false, message, made: null })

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

export type Result = { readonly level: Level; readonly from: string }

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

export type ConnectionStatus = {
  readonly needsApp: boolean
  readonly workspaceSignIn: "set" | "missing" | "stopped" | "not used"
  readonly connected: number
  /** Why OpenBelt couldn't list its tools the last time it tried; null while it can. */
  readonly problem: string | null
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
export type NavCounts = { readonly needs: number; readonly requests: number }

/** The top bar's facts, and the counts for Settings' list. */
export type SettingsTop = Top & {
  readonly counts: NavCounts
  /** Whether this server bills (OPENBELT_STRIPE_SECRET_KEY set): the list shows Billing. */
  readonly billing: boolean
}

export type AiSummary = {
  readonly connected: boolean
  readonly chatgptEmail: string | null
  readonly apiKeyConfigured: boolean
}

export type DevicesData = {
  readonly formToken: string
  readonly devices: ReadonlyArray<Device>
  /** The apps the viewer can see, to add to a computer. */
  readonly apps: ReadonlyArray<{
    readonly name: string
    readonly color: string
    readonly icon: string | null
  }>
}

export type AiConnectView = {
  readonly ok: boolean
  readonly person: string | null
  readonly connected: boolean
  readonly chatgptEmail: string | null
  readonly apiKeyConfigured: boolean
  readonly manageUrl: string
  readonly app: string
  readonly returnTo: string
  readonly formToken: string
  readonly notice: string
  readonly error: string
}

/** Which tab of Connections is open; Workspace (admins) carries the workspace's connections. */
export type ConnectionsTab =
  | { readonly kind: "yours" }
  | { readonly kind: "browse" }
  | { readonly kind: "needs" }
  | { readonly kind: "workspace"; readonly data: WorkspaceData }

/** One use of a connection, for its page's Recent uses. */
export type RecentUse = {
  readonly at: string
  readonly person: string
  readonly tool: string
  readonly app: string
  readonly outcome: string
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

/** Which of a group's people its page lists: the first page or more matching `q` (name or email), and how many match. */
export type MemberList = {
  readonly q: string
  readonly people: ReadonlyArray<Member>
  readonly matching: number
}

export type Consent = {
  readonly workspace: string
  readonly client: {
    readonly id: string
    readonly name: string
    readonly kind: "registered" | "document"
  }
  readonly redirectHost: string
  /** A device sign-in's code, to check against the terminal before allowing it. */
  readonly userCode: string | null
  readonly person: { readonly email: string; readonly name: string }
  readonly fields: Readonly<Record<string, string>>
  readonly formToken: string
  /** What the agent starts with: what its last sign-in held, else every app and Everything. */
  readonly chosen: { readonly level: AgentLevel; readonly apps: AgentApps }
  readonly counts: AppCounts
}

/** Where someone stands in a workspace they can open: in it, or invited (by whom, when known). */
export type Membership =
  | { readonly kind: "in" }
  | { readonly kind: "invited"; readonly by: string | null }

export type WorkspacePick = {
  readonly asking:
    | {
        readonly kind: "agent"
        readonly client: {
          readonly id: string
          readonly name: string
          readonly kind: "registered" | "document"
        }
        readonly redirectHost: string
        readonly userCode: string | null
        readonly handle: string
        /** The workspace the agent's address names (`/mcp?workspace=<name>`): offered alone, with no Create. */
        readonly named: string | null
      }
    | { readonly kind: "browser"; readonly current: WorkspaceId | null }
  readonly person: { readonly email: string; readonly name: string }
  /** Workspaces they can open: in it (as an admin or a member: the page doesn't say which), or invited (by whom, when known). */
  readonly workspaces: ReadonlyArray<{
    readonly workspace: Workspace
    readonly membership: Membership
    readonly origin: string
    readonly subtitle?: string | null | undefined
  }>
  /** Workspaces made for their work domain they aren't in: they can ask its admins to invite them. */
  readonly colleagues: ReadonlyArray<{
    readonly workspace: Workspace
    readonly creator: string
    readonly domain: string
  }>
  /** The new workspace's name: suggested (Create starts closed), or after a create that was refused (it starts open, the problem says why). */
  readonly name: { readonly kind: "suggested" | "retry"; readonly value: string }
  readonly problem: string | null
  readonly formToken: string
  /** Set when billing is on and the person already has a free Personal workspace, offering Pro checkout for a new workspace. */
  readonly createBlocked?: {
    readonly workspace: string
    readonly billingUrl: string
    readonly createProUrl?: string | null | undefined
  } | null
}

/**
 * What the base host's sign-in pages add for an agent's sign-in (its link is where they go on to): the agent, as the consent page
 * names it, so Continue there is also Allow (the forms carry allow=1, base.ts ALLOWED_PARAM); and a button per sign-in provider
 * set up (Google, a company's own: oidc.ts), first.
 */
export type SignInExtras = {
  readonly agent?: { readonly name: string; readonly redirectHost: string } | null
  readonly providers?: ReadonlyArray<ProviderButton>
}

/** The pages someone signs in on (OPENBELT_SIGNIN=email): their email, the code sent to it, a link an admin made, signed out. */
export type SignInView =
  | ({
      readonly step: "email"
      readonly workspace: string
      readonly next: string
      readonly attempt: string
      /** Filled in: what was typed, the email this browser remembers (REMEMBERED_COOKIE), or an agent's login_hint. */
      readonly email: string
      /** The email is the one this browser remembers: "Welcome back". */
      readonly welcome?: boolean
      readonly problem: string | null
    } & SignInExtras)
  | ({
      // The provider vouched for `email`, but the form named `asked` (another account picked there): which one?
      readonly step: "provider_other"
      readonly provider: ProviderButton
      readonly workspace: string
      readonly next: string
      readonly attempt: string
      readonly email: string
      readonly asked: string
      readonly ticket: string
    } & SignInExtras)
  | ({
      readonly step: "code"
      readonly workspace: string
      readonly next: string
      readonly attempt: string
      readonly email: string
      readonly problem: string | null
      readonly inbox: Inbox | null
    } & SignInExtras)
  | {
      readonly step: "link"
      readonly workspace: string
      readonly email: string
      readonly ticket: string
    }
  | { readonly step: "gone"; readonly workspace: string; readonly message: string }
  | { readonly step: "signed_out"; readonly workspace: string; readonly door: string | null }
  // A new server's claim link (claims.ts): the email typed becomes the workspace's admin, signed in.
  | { readonly step: "claim"; readonly workspace: string; readonly problem: string | null }

/** The page a device sign-in (`openbelt login`) is approved on: the code to check against the terminal, or a box to type it in. */
export type DeviceView =
  | {
      readonly kind: "confirm"
      readonly client: string
      readonly userCode: string
      readonly authorize: string
    }
  | { readonly kind: "enter"; readonly problem: string | null }
