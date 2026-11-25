import type { EventsChart, EventsData, WorkspaceEvent } from "./events.ts"
import { type BillingSnapshot, type Plan, PLANS } from "./billing.ts"
import { sizeOf } from "./files.ts"
import { PWA_HEAD } from "./pwa.ts"
import logoCss from "../../../brand/css/logo.css" with { type: "text" }
import { THEME_SCRIPT } from "./theme.ts"
import baseCss from "../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../brand/css/components.css" with { type: "text" }
import tokensCss from "../../../brand/css/tokens.css" with { type: "text" }
import slotSvg from "../../../brand/logo/slot.svg" with { type: "text" }
import wordmarkSvg from "../../../brand/logo/openbelt.svg" with { type: "text" }
import { AVATAR_CSS, colorOfName, TINT_CSS, TINT_STYLE_JS, tintStyle } from "./colors.ts"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { connectLink, RANK } from "./access.ts"
import { NOTE_MAX } from "./connections.ts"
import {
  connectionLabel,
  escape,
  icon,
  MAIN_CSS,
  MAIN_SCRIPT,
  NAV_PREFETCH,
  switcherPreconnect,
  tiles,
  toolSaid,
  workspaceShell,
  personMenu,
  personHref,
  avatarEdit,
  avatarSpan,
  viewerAvatar,
  realName,
  type You,
  AVATAR_SCRIPT,
  type Place,
  type Top,
  workspacePages,
  headingHtml,
  sub,
  AGENT_CONNECT_CSS,
  agentConnectDialog,
  copyField,
  LOGO_MARK,
  workspaceMark,
} from "./home.ts"
import type { ProviderButton } from "./oidc.ts"
import { type Inbox, inboxLink } from "./inbox.ts"
import {
  type AgentApps,
  type AgentLevel,
  DEFAULT_LEVEL,
  type ApiToken,
  type ConnectionView,
  type CredentialOwner,
  type Group,
  type GroupIcon,
  type Joining,
  type Json,
  type Workspace,
  type WorkspaceId,
  Level,
  type Person,
  type ViewingAs,
  Want,
  newMemberEmail,
  actionPath,
  type AdminAction,
  type SettingsAction,
} from "./model.ts"
import { DEVICE_HOST, DEVICE_PATH, type SignedIn } from "./oauth.ts"
import { type AppCounts, DIALS_CSS, DIALS_SCRIPT, dialsHtml, dialsLine } from "./dials.ts"
import { callbackOf, registrationOf } from "./oauth-client.ts"
import { CATALOG, type Provider, providerById } from "./providers.ts"
import { MARK_CSS, markOf } from "./marks.ts"
import { aboutOf } from "./connection-about.ts"
import { GROUP_ICON_NAMES, GROUP_ICON_WORDS, GROUP_ICONS } from "./group-icons.ts"
import { AGENT_MARK_CSS, agentMark, agentOf } from "./agents.ts"

/** A person on a settings page: who they are, and where their picture is shown from (null: their initials). */
export type Member = Person & { readonly avatar: string | null }

export const Section = Schema.Literals(["agents", "people", "groups", "sync", "events"])

type Section = typeof Section.Type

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
    Match.when(Match.is("avatar", "avatar/clear"), () => "agents" as const),
    Match.when(
      Match.is(
        "tokens/create",
        "tokens/revoke",
        "tokens/change",
        "signins/revoke",
        "signins/change",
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
  readonly uses: { readonly people: number; readonly workspace: boolean; readonly apps: number }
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

/** How to set up Sync with, for the dialogs' Guide link. */
const SYNC_GUIDE =
  "https://github.com/janedogco/openbelt/blob/main/docs/people.md#sync-with-a-directory-scim"

/**
 * The directories Sync with lists: each one's logo (its own colors, on a white chip) and the words its SCIM settings use,
 * so the made dialog reads like the screen it's pasted into. A SCIM token's label names one; any other label is Other.
 */
const DIRECTORIES = [
  {
    name: "Okta",
    short: "Okta",
    logo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#007dc1" d="M12 0C5.389 0 0 5.35 0 12s5.35 12 12 12 12-5.35 12-12S18.611 0 12 0zm0 18c-3.325 0-6-2.675-6-6s2.675-6 6-6 6 2.675 6 6-2.675 6-6 6z"/></svg>',
    where:
      "In Okta, open your app, then <b>Provisioning</b> › <b>Integration</b> › <b>Configure API Integration</b>.",
    url: "SCIM connector base URL",
    token: "Authorization (Bearer)",
    also: [
      ["Unique identifier field for users", "userName"],
      ["Authentication Mode", "HTTP Header"],
    ],
  },
  {
    name: "Microsoft Entra ID",
    short: "Entra ID",
    logo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#f25022" d="M1 1h10.5v10.5H1z"/><path fill="#7fba00" d="M12.5 1H23v10.5H12.5z"/><path fill="#00a4ef" d="M1 12.5h10.5V23H1z"/><path fill="#ffb900" d="M12.5 12.5H23V23H12.5z"/></svg>',
    where:
      "In Entra ID, open your enterprise app, then <b>Provisioning</b>, mode <b>Automatic</b>, <b>Admin Credentials</b>.",
    url: "Tenant URL",
    token: "Secret Token",
    also: [],
  },
  {
    name: "authentik",
    short: "authentik",
    logo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#fd4b2d" d="M13.96 9.01h-.84V7.492h-1.234v3.663H5.722c.34.517.538.982.538 1.152 0 .46-1.445 3.059-3.197 3.059C.8 15.427-.745 12.8.372 10.855a3.062 3.062 0 0 1 2.691-1.606c1.04 0 1.971.915 2.557 1.755V6.577a3.773 3.773 0 0 1 3.77-3.769h10.84C22.31 2.808 24 4.5 24 6.577v10.845a3.773 3.773 0 0 1-3.77 3.769h-1.6V17.5h-7.64v3.692h-1.6a3.773 3.773 0 0 1-3.77-3.769v-3.41h12.114v-6.52h-1.59v.893h-.84v-.893H13.96v1.516Zm-9.956 1.845c-.662-.703-1.578-.544-2.209 0-2.105 2.054 1.338 5.553 3.302 1.447a5.395 5.395 0 0 0-1.093-1.447Z"/></svg>',
    where:
      "In authentik, open <b>Applications</b> › <b>Providers</b> › <b>Create</b> › <b>SCIM Provider</b>.",
    url: "URL",
    token: "Token",
    also: [],
  },
] as const

type Directory = {
  readonly name: string
  readonly short: string
  readonly logo: string | null
  readonly where: string
  readonly url: string
  readonly token: string
  readonly also: ReadonlyArray<readonly [string, string]>
}

const OTHER_DIRECTORY: Directory = {
  name: "Other SCIM app",
  short: "your directory",
  logo: null,
  where: "Paste both into your directory's SCIM provisioning settings.",
  url: "Base URL",
  token: "Bearer token",
  also: [],
}

/** The directory a SCIM token's label names: its name or a word of it ("okta", "entra"), else Other. */
const directoryOf = (label: string): Directory => {
  const said = label.trim().toLowerCase()

  return (
    DIRECTORIES.find(
      (d) =>
        said !== "" &&
        (d.name.toLowerCase() === said || d.name.toLowerCase().split(" ").includes(said)),
    ) ?? { ...OTHER_DIRECTORY, short: label.trim() === "" ? OTHER_DIRECTORY.short : label.trim() }
  )
}

const dirLogo = (d: Directory, size = "") =>
  `<span class="dir-logo${size === "" ? "" : ` ${size}`}${d.logo === null ? " other" : ""}">${d.logo ?? icon("link")}</span>`

const SYNC_CSS = `
.dir-logo { display: grid; place-items: center; justify-content: center; align-items: center; flex: none; width: 40px; height: 40px; border-radius: 10px; background: #fff; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.06), 0 1px 2px rgb(0 0 0 / 0.08); }
.dir-logo svg { width: 22px; height: 22px; }
.dir-logo.other { background: var(--openbelt-color-surface); color: var(--openbelt-color-muted); }
.dir-logo.other .icon { width: 20px; height: 20px; }
.dir-logo.sm { width: 32px; height: 32px; border-radius: 8px; }
.dir-logo.sm svg { width: 18px; height: 18px; }
.dir-logo.sm .icon { width: 16px; height: 16px; }
.dir-stack { display: inline-flex; flex: none; }
.dir-stack > span { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; corner-shape: round; background: #fff; box-shadow: 0 0 0 2px var(--ring); }
.dir-stack > span + span { margin-left: -5px; }
.dir-stack svg { width: 16px; height: 16px; }
.sync-strip { --ring: var(--openbelt-color-surface); display: flex; align-items: center; gap: var(--openbelt-space-sm); width: 100%; min-height: 56px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); color: inherit; font: var(--openbelt-type-body-sm); text-align: left; cursor: pointer; transition: background var(--openbelt-duration) var(--openbelt-ease), transform 120ms var(--openbelt-ease); }
.sync-strip:hover { --ring: var(--openbelt-color-subtle); background: var(--openbelt-color-subtle); }
.sync-strip:active { --ring: var(--openbelt-color-border); background: var(--openbelt-color-border); transform: scale(0.995); }
.sync-strip, .sync-strip:hover { text-decoration: none; }
.sync-strip > b { flex: 1; min-width: 0; font-weight: 600; text-decoration: none; }
.sync-strip > .icon { width: 16px; height: 16px; color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.sync-strip:hover > .icon { transform: translateX(2px); }
.sync-strip:focus-visible, .dir-pick button:focus-visible { outline: 2px solid var(--openbelt-color-primary); outline-offset: 2px; }
.sdot { display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 50%; corner-shape: round; background: var(--openbelt-color-success); }
.sdot.wait { background: var(--openbelt-color-warning); }
.sdot.bad { background: var(--openbelt-color-error); }
.tabs .sdot { margin-left: 6px; vertical-align: 1px; }
.dir-start .dir-pick { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.dir-logo.xs { width: 20px; height: 20px; border-radius: 5px; }
.dir-logo.xs svg, .dir-logo.xs .icon { width: 12px; height: 12px; }
.event-feed.sync-history { --event-cols: minmax(0, 1fr) 92px 72px 16px; }
.event-feed.sync-history.several { --event-cols: minmax(0, 2fr) minmax(0, 1fr) 92px 72px 16px; }
.sync-history .event-what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.sync-history .event:has(.is-error) .event-action > .icon { color: var(--openbelt-color-error); }
.sync-history .event-dir { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.sync-history .event-dir > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dir-row { padding: 0; }
.dir-row > summary { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; min-height: 52px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); list-style: none; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.dir-row > summary::-webkit-details-marker { display: none; }
.dir-row > summary:hover, .dir-row[open] > summary { background: var(--openbelt-color-surface); }
.dir-row > summary:active { background: var(--openbelt-color-subtle); }
.dir-row > summary:focus-visible { outline: 2px solid var(--openbelt-color-primary); outline-offset: -2px; }
.dir-row .name { flex: 1; min-width: 0; display: grid; gap: 1px; }
.dir-row .name b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dir-row .name small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.dir-row .state.is-success { --tone: var(--openbelt-color-success); }
.dir-row .state.is-warning { --tone: var(--openbelt-color-warning); }
.dir-row .state.is-error { --tone: var(--openbelt-color-error); color: var(--openbelt-color-error); }
.dir-row > summary > .icon { width: 16px; height: 16px; color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.dir-row[open] > summary > .icon { transform: rotate(180deg); }
.dir-row .dir-logo.row { display: grid; width: 28px; height: 28px; border-radius: 7px; }
.dir-logo.row svg, .dir-logo.row .icon { width: 16px; height: 16px; }
.dir-more { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-sm) var(--openbelt-space-md) var(--openbelt-space-md) calc(var(--openbelt-space-md) + 28px + var(--openbelt-space-sm)); background: var(--openbelt-color-surface); }
.dir-more .small { color: var(--openbelt-color-muted); }
.dir-pick { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--openbelt-space-xs); }
.dir-pick button { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: 14px; min-height: 112px; padding: 14px; border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-subtle); color: inherit; font: var(--openbelt-type-body-sm); font-weight: 600; text-align: left; cursor: pointer; transition: background var(--openbelt-duration) var(--openbelt-ease), transform 120ms var(--openbelt-ease); }
.dir-pick button:hover { background: var(--openbelt-color-border); }
.dir-pick button:active { transform: scale(0.97); }
.dir-pick button > .icon { position: absolute; top: 14px; right: 12px; width: 16px; height: 16px; color: var(--openbelt-color-muted); opacity: 0; transform: translateX(-4px); transition: opacity var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.dir-pick button:hover > .icon, .dir-pick button:focus-visible > .icon { opacity: 1; transform: none; }
.sync-pick h2 { outline: none; }
.sync-made header { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
.sync-made .dir-also { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--openbelt-space-sm); }
.sync-made .val { display: flex; align-items: center; min-height: var(--openbelt-control-height); padding: 0 12px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); font: var(--openbelt-type-mono-sm); }
.sync-made .once { display: flex; align-items: center; gap: 6px; margin-top: var(--openbelt-space-xs); color: var(--openbelt-color-warning); font: var(--openbelt-type-body-sm); }
.sync-made .once .icon { width: 14px; height: 14px; flex: none; }
.sync-made .actions { display: flex; justify-content: space-between; }
@media (max-width: 700px) { .dir-more { padding-left: var(--openbelt-space-md); } .sync-history .event-dir { grid-column: 1 / -1; grid-row: 2; padding-left: 23px; } }
@media (max-width: 640px) { .sync-made .dir-also, .dir-start .dir-pick { grid-template-columns: repeat(2, minmax(0, 1fr)); } .sync-made .dir-also { grid-template-columns: minmax(0, 1fr); } }
`

const STYLE = `${SYNC_CSS}
[hidden] { display: none !important; }
form[aria-busy="true"] { cursor: progress; }
form[aria-busy="true"] :is(button, select, input, textarea, .select) { pointer-events: none; }
form[aria-busy="true"] :is(button, select, .input)[aria-busy="true"] { opacity: 0.6; animation: busy 1.1s ease-in-out infinite; }
@keyframes busy { 50% { opacity: 0.35; } }
main { min-width: 0; width: 100%; max-width: 864px; padding: var(--openbelt-space-lg) var(--openbelt-space-xl) var(--openbelt-space-3xl); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-xl); align-content: start; }
.top { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
.head h1 { font: var(--openbelt-type-h2); letter-spacing: var(--openbelt-tracking-h2); }
@media (max-width: 820px) { .head h1 { font: var(--openbelt-type-h3); letter-spacing: var(--openbelt-tracking-h3); } }
.select select { text-overflow: ellipsis; }
.head p { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
.head-act { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--openbelt-space-md); }
.head-act > div { flex: 1 1 auto; min-width: 0; }
.head-act > .btn { flex: none; }
.head-act > .actions { flex: none; display: flex; gap: var(--openbelt-space-xs); }
.addform { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
.addform fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
.addform legend { padding: 0; margin-bottom: var(--openbelt-space-2xs); }
.addform .field .small { font-weight: 400; }
.setup { display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); justify-items: start; }
.setup > .field { width: 100%; }
#catalog .list { margin-top: var(--openbelt-space-xs); }
#catalog .crow .name small { white-space: normal; }

.head h1 .state { height: 24px; padding: 0 10px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: color-mix(in srgb, var(--tone) 16%, transparent); color: var(--tone); font-weight: 550; letter-spacing: 0; }
.head .act { flex: none; display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.head .act form { margin: 0; }
.lack { display: flex; gap: var(--openbelt-space-sm); align-items: flex-start; padding: var(--openbelt-space-md); }
.lack > .icon { flex: none; margin-top: 2px; color: var(--openbelt-color-warning); }
#problem > .icon { color: var(--openbelt-color-error); }
.lack > div { flex: 1; min-width: 0; display: grid; gap: var(--openbelt-space-sm); justify-items: start; }
.lack p { color: var(--openbelt-color-muted); }
.lack p b { color: var(--openbelt-color-primary); font-weight: 550; }
.lack code, .steps code { font: var(--openbelt-type-mono-sm); overflow-wrap: anywhere; }
.steps { margin: 0; padding: 0; list-style: none; counter-reset: step; display: grid; gap: var(--openbelt-space-sm); width: 100%; }
.steps li { position: relative; counter-increment: step; padding-left: 32px; display: grid; gap: var(--openbelt-space-xs); justify-items: start; }
.steps li::before { content: counter(step); position: absolute; left: 0; top: 0; width: 22px; height: 22px; display: grid; place-items: center; border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); corner-shape: round; font: var(--openbelt-type-label); font-size: 11px; color: var(--openbelt-color-muted); }
.steps li .copy-field { width: 100%; }
form.setup { max-width: 640px; }
.clientform { display: grid; gap: var(--openbelt-space-md); width: 100%; }
.keys { display: grid; grid-template-columns: 1fr 1fr; gap: var(--openbelt-space-sm); width: 100%; }
.keys .input { width: 100%; }
@media (max-width: 640px) { .keys { grid-template-columns: minmax(0, 1fr); } }
.app-row { width: 100%; display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.app-row:hover { background: var(--openbelt-color-subtle); }
.app-row:active { transform: translateY(1px); }
.app-row > b { flex: 1; min-width: 0; font-weight: 550; }
.app-row .icon { width: 16px; height: 16px; flex: none; color: var(--openbelt-color-muted); }
#app-keys { width: min(520px, calc(100vw - 32px)); }
#app-keys .clientform { margin-top: var(--openbelt-space-md); }
#app-keys .actions { justify-content: flex-end; }
.recipes { border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); }
.recipe + .recipe { border-top: 1px solid var(--openbelt-color-border); }
.recipe > summary { list-style: none; cursor: pointer; display: flex; align-items: center; gap: var(--openbelt-space-sm); min-height: 44px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); }
.recipe > summary::-webkit-details-marker { display: none; }
.recipe > summary > span { flex: 1; min-width: 0; }
.recipe > summary b { margin-right: var(--openbelt-space-xs); font: var(--openbelt-type-label); }
.recipe > summary .icon { flex: none; color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
.recipe[open] > summary .icon { transform: rotate(180deg); }
.recipe > div { display: grid; gap: var(--openbelt-space-xs); padding: 0 var(--openbelt-space-md) var(--openbelt-space-md); }
#token .row + .row { padding-top: var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); }
#signins .row { flex-wrap: nowrap; gap: var(--openbelt-space-sm); }
#signins .row > form { flex: none; }
section { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-md); align-content: start; }
section > header h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
section > header p { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
section > header code, .head code { font: var(--openbelt-type-mono-sm); overflow-wrap: anywhere; }
.small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.row { display: flex; align-items: center; gap: var(--openbelt-space-md); }
.row .about { flex: 1; min-width: 0; display: grid; gap: 2px; }
.row .about b { font-weight: 550; overflow-wrap: anywhere; }
.row .about code { font: var(--openbelt-type-mono-sm); }
.row form { flex: none; }
#consents .ntile { width: 28px; height: 28px; font-size: 13px; }
.cgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 160px), 1fr)); gap: var(--openbelt-space-sm); }
@media (max-width: 480px) { .ccard { padding: var(--openbelt-space-sm); } .ccard-top > .mark { width: 40px; height: 40px; border-radius: 10px; } }
.ccard { display: grid; gap: 2px; align-content: start; min-width: 0; padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); }
.ccard[hidden] { display: none; }
.ccard-top { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-xs); }
.ccard-top > .mark { width: 48px; height: 48px; border-radius: 12px; }
.ccard-name { font-weight: 600; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.ccard-name:hover { text-decoration: underline; text-underline-offset: 3px; }
.ccard > .small { color: var(--openbelt-color-muted); }
.btn.add { flex: none; gap: 4px; height: 32px; padding: 0 12px 0 10px; }
.btn.add .icon { width: 14px; height: 14px; }
.requested { flex: none; display: inline-flex; align-items: center; height: 32px; padding: 0 12px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
.tools-off { display: grid; gap: var(--openbelt-space-sm); }
.asked-act { display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.tgroups { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: var(--openbelt-space-sm); }
.tgroup { padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); }
.tgroup h3 { margin: 0 0 var(--openbelt-space-xs); font: var(--openbelt-type-label); color: var(--openbelt-color-muted); }
.tgroup h3 .n { margin-left: 4px; font: var(--openbelt-type-mono-sm); }
.tgroup ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
.tgroup li[hidden] { display: none; }
.tgroup .tname { font-weight: 400; }
.tools-off > [data-showall] { justify-self: start; }
#browse-foot { display: flex; justify-content: center; }
#browse-foot:empty { display: none; }
#browse-foot > .small { margin: 0; color: var(--openbelt-color-muted); }
.showmore { min-width: 160px; justify-content: center; }
.showmore[aria-busy="true"] { opacity: 0.6; pointer-events: none; animation: busy 1.1s ease-in-out infinite; }
.adddlg .addform { display: grid; gap: var(--openbelt-space-md); }
.add-head { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
.add-head h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); margin: 0; }
.add-head .small { margin: 2px 0 0; color: var(--openbelt-color-muted); }
.add-mark .mark { width: 48px; height: 48px; border-radius: 12px; }
.levels { display: grid; gap: var(--openbelt-space-xs); }
.level { display: flex; gap: var(--openbelt-space-sm); align-items: flex-start; padding: var(--openbelt-space-sm) var(--openbelt-space-md); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); cursor: pointer; }
.level[hidden] { display: none; }
.level:has(input:checked) { box-shadow: inset 0 0 0 2px var(--openbelt-color-primary); }
.level input { margin-top: 3px; accent-color: var(--openbelt-color-action); }
.level > span { display: grid; gap: 2px; }
.level .small { color: var(--openbelt-color-muted); }
.adddlg textarea { resize: vertical; min-height: 64px; padding-top: 10px; }
.adddlg .actions { display: flex; justify-content: flex-end; gap: var(--openbelt-space-xs); }
#consents .marks { flex: none; display: flex; gap: 4px; }
#consents .marks .mark { width: 22px; height: 22px; border-radius: 6px; }
@media (max-width: 640px) { #consents .marks { display: none; } }
.mark { flex: none; width: 32px; height: 32px; display: grid; place-items: center; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-tile-radius); background: var(--openbelt-color-surface); color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
#consents .ntile, .nrow .ntile { flex: none; width: 32px; height: 32px; border-radius: var(--openbelt-radius-sm); display: grid; place-items: center; font: 600 15px/1 var(--openbelt-font-body); }
.named { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
.named > div { flex: 1; min-width: 0; display: grid; gap: 2px; }
.named > .acts { flex: none; display: flex; gap: var(--openbelt-space-xs); }
.named a { font-weight: 550; color: inherit; text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.named a:hover, .crow:hover .name { text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; }
.crow { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; min-height: 52px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); color: inherit; text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.crow:hover { background: var(--openbelt-color-surface); }
.crow .mark { width: 28px; height: 28px; }
${MARK_CSS}.ws-named { display: flex; align-items: end; gap: var(--openbelt-space-sm); }
.ws-named > .make { flex: 1; min-width: 0; flex-wrap: nowrap; }
.ws-named > .make .grow { flex-basis: 0; min-width: 0; }
.ws-icon-edit .mark-edit { border-radius: calc(44px * 0.26); }
.crow .name { flex: 1; min-width: 0; display: grid; gap: 1px; }
.crow .name b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.crow .name small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.crow > .icon { color: var(--openbelt-color-muted); }
#withheld .list { margin-top: var(--openbelt-space-xs); }
.list-of { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-sm); }
.list-of > header { display: flex; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-md); flex-wrap: wrap; }
.list-of h2, details > summary h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); display: flex; align-items: baseline; gap: var(--openbelt-space-xs); }
.n { font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); font-weight: 400; }
details.list-of > summary { list-style: none; cursor: pointer; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: var(--openbelt-space-2xs) var(--openbelt-space-sm); }
details.list-of > summary::-webkit-details-marker, details.names > summary::-webkit-details-marker { display: none; }
@media (max-width: 640px) { details.list-of > summary { grid-template-columns: minmax(0, 1fr) auto; } details.list-of > summary > .small { grid-area: 2 / 1 / 3 / -1; } }
details.list-of > summary > .icon { color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
details[open].list-of > summary > .icon { transform: rotate(180deg); }
#connections { gap: var(--openbelt-space-xl); }
#connections:has(> .tabs) { gap: var(--openbelt-space-md); }
section.empty, #connections.empty { gap: var(--openbelt-space-2xs); }
.crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-2xs); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.crumbs a { color: var(--openbelt-color-muted); text-decoration: none; }
.crumbs a:hover { color: var(--openbelt-color-primary); text-decoration: underline; text-underline-offset: 3px; }
.crumbs .icon { width: 14px; height: 14px; color: var(--openbelt-color-border-strong); }
.crumbs [aria-current] { color: var(--openbelt-color-primary); font-weight: 550; }
.lvpick { display: inline-flex; gap: 2px; width: fit-content; padding: 2px; border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); }
.lvpick .btn { height: calc(var(--openbelt-control-height) - 6px); padding: 0 var(--openbelt-space-sm); color: var(--openbelt-color-muted); }
.lvpick .btn[aria-pressed="true"] { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font-weight: 550; }
.lvpick .btn:disabled { opacity: 0.6; cursor: not-allowed; }
.lvpick .btn .icon { width: 14px; height: 14px; }
.askform { display: grid; gap: var(--openbelt-space-sm); }
.askform details.why > summary { width: fit-content; cursor: pointer; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-decoration: underline; text-underline-offset: 3px; list-style: none; }
.askform details.why > summary::-webkit-details-marker { display: none; }
.askform details.why[open] > summary { display: none; }
.askform details.why .input { width: 100%; }
.askform .list, .askform .trows > .trow { border: 0; padding: 0; background: none; }
.askform .trows { gap: var(--openbelt-space-2xs); }
.askform .trow .tname { font-weight: 400; }
.askform .field { color: var(--openbelt-color-primary); gap: 2px; }
.askform .field .small { font-weight: 400; }
.askform .field .input { margin-top: var(--openbelt-space-xs); }
.count { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); letter-spacing: normal; }
.asked { display: grid; gap: var(--openbelt-space-xs); justify-items: start; }
.trows > .trow { display: flex; align-items: center; gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-md); }
.trow .about { flex: 1; min-width: 0; display: grid; gap: 2px; }
#tools .trow .about { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px var(--openbelt-space-sm); }
#tools .trows > .trow { padding-block: var(--openbelt-space-xs); min-height: 48px; }
#tools .tbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-sm); }
#tools .tbar .find { flex: 1 1 220px; max-width: none; }
#tools .tbar .chips > button { height: 32px; }
#tools .tbar .tn { font-weight: 400; opacity: 0.7; }
.trow .tname { font-weight: 550; overflow-wrap: anywhere; }
.trow code { font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); }
.trow .small { display: flex; align-items: flex-start; gap: 4px; overflow-wrap: anywhere; }
.trow .small .icon { width: 12px; height: 12px; flex: none; margin-top: 3px; }
.trow.locked code { color: var(--openbelt-color-muted); }
.switch:disabled { opacity: 0.4; cursor: not-allowed; }
.qlabel { font: var(--openbelt-type-label); color: var(--openbelt-color-primary); letter-spacing: normal; }
.mark.xs { width: 24px; height: 24px; border-radius: var(--openbelt-radius-full); corner-shape: round; }
.mark.xs .icon { width: 13px; height: 13px; }
.tail { color: var(--openbelt-color-primary); }
.verdict { display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-lg); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-lg); }
.verdict .line { display: flex; gap: var(--openbelt-space-sm); align-items: flex-start; }
.verdict .big { flex: none; width: 36px; height: 36px; display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; }
.verdict.is-yes .big { color: var(--openbelt-color-success); background: color-mix(in srgb, var(--openbelt-color-success) 14%, transparent); }
.verdict.is-no .big { color: var(--openbelt-color-error); background: color-mix(in srgb, var(--openbelt-color-error) 14%, transparent); }
.verdict .line p { color: var(--openbelt-color-muted); }
.verdict > :not(.line) { margin-left: 48px; }
.trail { list-style: none; margin: 0; padding: 0; display: grid; }
.trail li { position: relative; display: grid; grid-template-columns: 20px 52px minmax(0, 1fr); gap: var(--openbelt-space-sm); padding: 6px 0; line-height: 20px; }
.trail li::before { content: ""; position: absolute; left: 9.5px; top: 28px; bottom: -6px; width: 1px; background: var(--openbelt-color-border); }
.trail li:last-child::before { display: none; }
.trail li > :last-child { min-width: 0; overflow-wrap: anywhere; }
.trail .st { width: 20px; height: 20px; display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; border: 1px solid color-mix(in srgb, var(--openbelt-color-success) 45%, transparent); color: var(--openbelt-color-success); }
.trail .st .icon { width: 12px; height: 12px; }
.layer { font: var(--openbelt-type-body-sm); line-height: 20px; color: var(--openbelt-color-muted); }
.verdict .line p.why { color: var(--openbelt-color-primary); margin-top: var(--openbelt-space-2xs); }
.verdict .tech ol { list-style: none; margin: var(--openbelt-space-xs) 0 0; padding: 0; display: grid; gap: var(--openbelt-space-2xs); }
.verdict .tech li { display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: var(--openbelt-space-sm); font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); }
.verdict .tech li > :last-child { min-width: 0; overflow-wrap: anywhere; }
.verdict .tech .layer { font: var(--openbelt-type-body-sm); line-height: inherit; }
#directory-requests .tech ol { list-style: none; margin: var(--openbelt-space-xs) 0 0; padding: 0; display: grid; gap: var(--openbelt-space-2xs); }
#directory-requests .tech li { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow-wrap: anywhere; }
#directory-requests .tech code { font: var(--openbelt-type-mono-sm); }
#directory-requests .more-rows > summary { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); cursor: pointer; padding: var(--openbelt-space-xs) var(--openbelt-space-md); }
#directory-requests .more-rows > summary:hover { color: var(--openbelt-color-primary); }
/* Settings on a wide screen: each section's title on the left, its controls on the right at a width they read well at. */
@media (min-width: 821px) {
  main:has(> #joining) > section { grid-template-columns: 220px minmax(0, 560px); column-gap: var(--openbelt-space-2xl); }
  main:has(> #joining) > section > header { grid-column: 1; grid-row: 1; }
  main:has(> #joining) > section > :not(header) { grid-column: 2; }
}
details.names > .trail { margin-top: var(--openbelt-space-xs); }
.grants { display: grid; margin-top: var(--openbelt-space-sm); border-top: 1px solid var(--openbelt-color-border); }
.grant { display: flex; align-items: flex-start; gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) 0; border-bottom: 1px solid var(--openbelt-color-border); }
.grant .about { flex: 1; min-width: 0; display: grid; gap: 2px; }
.grant b { font-weight: 550; }
details.names > summary { list-style: none; cursor: pointer; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); text-decoration: underline; text-underline-offset: 3px; width: fit-content; }
details.names > .list { margin-top: var(--openbelt-space-xs); }
.nope { color: var(--openbelt-color-error); }
.kept .row > span:first-child { flex: none; display: inline-flex; align-self: flex-start; margin-top: 2px; }
.kept a { color: inherit; text-decoration: none; }
.kept a:hover b { text-decoration: underline; text-underline-offset: 3px; }
.kept code { font: var(--openbelt-type-mono-sm); }
main:has(.reqs) { max-width: 1160px; }
.reqs { --req-cols: minmax(0, 1.1fr) 136px minmax(0, 1.6fr) 96px 16px; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); overflow: hidden; }
.req-cols, .req-row { display: grid; grid-template-columns: var(--req-cols); align-items: center; gap: var(--openbelt-space-md); padding: 0 var(--openbelt-space-md); }
.req-cols { height: 36px; background: var(--openbelt-color-surface); border-bottom: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-body-sm); font-weight: 500; color: var(--openbelt-color-muted); }
.req + .req { border-top: 1px solid var(--openbelt-color-border); }
.req-row { min-height: 52px; padding-top: var(--openbelt-space-xs); padding-bottom: var(--openbelt-space-xs); color: inherit; text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
a.req-row:hover { background: var(--openbelt-color-surface); }
a.req-row:active { background: var(--openbelt-color-subtle); }
.req-row > .icon { color: var(--openbelt-color-muted); }
.req-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.req-conn, .req-who { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
.req-conn .mark { width: 24px; height: 24px; }
.req-conn b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.req-level { justify-self: start; padding: 2px var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); font: var(--openbelt-type-body-sm); white-space: nowrap; }
.req-level.is-all { color: var(--openbelt-color-warning); background: color-mix(in srgb, var(--openbelt-color-warning) 12%, transparent); }
.req-faces { display: flex; flex: none; }
.req-faces > .avatar { --size: 26px; }
.req-faces > .avatar + .avatar { margin-left: -4px; }
.req-when { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
@media (max-width: 760px) {
  .req-cols { display: none; }
  .req-row { grid-template-columns: minmax(0, 1fr) auto; gap: var(--openbelt-space-2xs) var(--openbelt-space-sm); padding-top: var(--openbelt-space-sm); padding-bottom: var(--openbelt-space-sm); }
  .req-conn { grid-column: 1; grid-row: 1; }
  .req-row > .icon { grid-column: 2; grid-row: 1 / 4; }
  .req-level { grid-column: 1; grid-row: 2; margin-left: calc(24px + var(--openbelt-space-sm)); }
  .req-who { grid-column: 1 / -1; grid-row: 3; padding-left: calc(24px + var(--openbelt-space-sm)); font: var(--openbelt-type-body-sm); }
  .req-when { display: none; }
}
main:has(> #requests) { gap: var(--openbelt-space-lg); }
.list > .nrow { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-height: 60px; padding: 10px var(--openbelt-space-sm) 10px var(--openbelt-space-md); }
.nrow > .mark, .nrow > .ntile { width: 32px; height: 32px; }
.nrow .t { flex: 1; min-width: 0; display: grid; gap: 2px; }
.nrow .t b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nrow .t span { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.nrow .t .warn { color: var(--openbelt-color-error); }
.nrow .acts, .rv-row .acts { flex: none; display: flex; align-items: center; gap: var(--openbelt-space-2xs); }
.nrow .acts .btn, .rv-row .acts .btn { height: 30px; padding: 0 var(--openbelt-space-sm); font: var(--openbelt-type-body-sm); font-weight: 550; }
.nrow .acts .btn-square { width: 30px; padding: 0; }
main:has(.rv) { max-width: 1160px; }
.back { display: inline-flex; align-items: center; gap: 4px; width: fit-content; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-decoration: none; transition: color var(--openbelt-duration) var(--openbelt-ease); }
.back:hover { color: var(--openbelt-color-primary); }
.back .icon { width: 14px; height: 14px; }
.rv-head { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
.rv-head .mark { width: 40px; height: 40px; }
.rv-head h1 { font: var(--openbelt-type-h3); letter-spacing: var(--openbelt-tracking-h3); }
.rv-head p { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.rv { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: var(--openbelt-space-lg); align-items: start; }
.rv-main { display: grid; gap: var(--openbelt-space-sm); min-width: 0; }
.rv-tools { display: flex; gap: var(--openbelt-space-xs); }
.rv-tools .find { flex: 1; }
.rv-pick { position: relative; flex: none; }
.rv-pick > summary { list-style: none; }
.rv-pick > summary::-webkit-details-marker { display: none; }
.rv-pick > summary .gi { width: 15px; height: 15px; color: var(--openbelt-color-muted); }
.rv-pick > summary > .icon:last-child { width: 14px; height: 14px; color: var(--openbelt-color-muted); }
.rv-pick > .menu { position: absolute; z-index: 5; right: 0; top: calc(100% + 6px); width: 260px; max-height: 360px; overflow: auto; box-shadow: 0 0 0 1px var(--openbelt-color-border), 0 12px 32px rgb(0 0 0 / 0.16); }
.rv-pick .menu-item { height: 36px; font: var(--openbelt-type-body-sm); }
.rv-pick .menu-item .gi { width: 14px; height: 14px; color: var(--openbelt-color-muted); }
.rv-pick .menu-item .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-pick .menu-item[aria-checked="true"] { background: var(--openbelt-color-subtle); font-weight: 550; }
.ck { flex: none; width: 18px; height: 18px; margin: 5px 2px 0 0; accent-color: var(--openbelt-color-primary); cursor: pointer; }
.list > .rv-all { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-height: 40px; padding: 0 var(--openbelt-space-md); background: var(--openbelt-color-surface); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); cursor: pointer; }
.rv-all .ck { margin: 0 2px 0 0; }
.list > .rv-row { display: flex; align-items: flex-start; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-sm) var(--openbelt-space-md); cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease); }
.rv-row:hover { background: var(--openbelt-color-surface); }
.rv-row.sel { background: var(--openbelt-color-subtle); }
.rv-row > .avatar { --size: 28px; margin-top: 2px; font-size: 10px; }
.rv-row .t { flex: 1; min-width: 0; display: grid; gap: 4px; }
.rv-row .l1 { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.rv-row .l1 b { margin-right: 2px; font-weight: 550; }
.rv-row .acts { align-self: center; }
.rv-row .why { font: var(--openbelt-type-body-sm); }
.rv-row .why.none { color: var(--openbelt-color-muted); }
.p-groups .gl.none { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--openbelt-space-xs); border: 1px dashed var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.list > .rv-done { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-height: 44px; padding: 0 var(--openbelt-space-md); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.rv-done .icon, .rv-res .icon { flex: none; width: 16px; height: 16px; }
.rv-done .ok, .rv-res .ok { color: var(--openbelt-color-success); }
.rv-done b { color: var(--openbelt-color-primary); font-weight: 550; }
.rv-done .said { flex: 1; min-width: 0; }
.rv-done.bad .said { color: var(--openbelt-color-error); }
.lnk { padding: 0; border: 0; background: none; color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); font-weight: 550; text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; cursor: pointer; }
.lnk:hover { text-decoration-color: currentColor; }
.lnk:active { opacity: 0.7; }
.rv-access { position: sticky; top: 76px; display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); }
.rv-access > h3 { font: var(--openbelt-type-label); font-weight: 600; }
.rv-access > p { margin-top: calc(-1 * var(--openbelt-space-sm)); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.rv-lvl { display: grid; gap: 6px; }
.rv-lvl + .rv-lvl { padding-top: var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); }
.rv-lvl h4 { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.rv-g { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-height: 32px; font: var(--openbelt-type-body-sm); }
.rv-g .gtile { --size: 28px; background: var(--openbelt-color-neutral); }
.rv-g .gtile .icon { width: 15px; height: 15px; }
.rv-g .nm { min-width: 0; display: grid; }
.rv-g b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-g i { font-style: normal; color: var(--openbelt-color-muted); }
.morelink { justify-self: start; padding: 0; border: 0; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; cursor: pointer; }
.morelink:hover { color: var(--openbelt-color-primary); }
.rv-access-m { display: none; }
.rv-bar { position: fixed; z-index: 8; left: 50%; bottom: var(--openbelt-space-lg); transform: translate(-50%, 12px); opacity: 0; pointer-events: none; display: flex; align-items: center; gap: 6px; padding: 6px; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-surface); box-shadow: 0 0 0 1px var(--openbelt-color-border), 0 12px 32px rgb(0 0 0 / 0.18); white-space: nowrap; transition: opacity var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.rv-bar.on { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }
.rv-bar .btn { height: 32px; }
.rv-bar .btn-square { width: 32px; }
.rv-res { display: inline-flex; align-items: center; gap: var(--openbelt-space-xs); min-height: 32px; padding: 0 var(--openbelt-space-xs) 0 var(--openbelt-space-sm); font: var(--openbelt-type-body-sm); font-weight: 550; }
.rv-res .lnk { margin-left: 4px; }
@media (max-width: 820px) {
  .rv-bar { left: 12px; right: 12px; bottom: calc(72px + env(safe-area-inset-bottom)); transform: translateY(12px); justify-content: space-between; }
  .rv-bar.on { transform: none; }
  .rv-bar .btn { height: 40px; }
  .rv-bar .btn-square { width: 40px; }
  .rv-bar .btn-primary { flex: 1; }
}
@media (max-width: 760px) {
  .rv { grid-template-columns: minmax(0, 1fr); }
  .rv-access { display: none; }
  .rv-access-m { display: block; margin-bottom: var(--openbelt-space-2xs); border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); }
  .rv-access-m > summary { list-style: none; display: flex; align-items: center; gap: var(--openbelt-space-sm); min-height: 56px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); cursor: pointer; }
  .rv-access-m > summary::-webkit-details-marker { display: none; }
  .rv-access-m .tt { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .rv-access-m .tt b { font: var(--openbelt-type-label); font-weight: 600; }
  .rv-access-m .tt span { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
  .rv-access-m .stack { display: flex; gap: 0; padding-left: 6px; }
  .rv-access-m .stack .gtile { --size: 26px; margin-left: -6px; background: var(--openbelt-color-neutral); box-shadow: 0 0 0 2px var(--openbelt-color-subtle); }
  .rv-access-m .stack .gtile .icon { width: 14px; height: 14px; }
  .rv-access-m > summary > .icon { color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
  .rv-access-m[open] > summary > .icon { transform: rotate(90deg); }
  .rv-access-m .body { display: grid; gap: var(--openbelt-space-md); padding: 0 var(--openbelt-space-md) var(--openbelt-space-md); }
  .list > .rv-row { display: grid; grid-template-columns: auto 28px minmax(0, 1fr); column-gap: 10px; row-gap: var(--openbelt-space-sm); padding: var(--openbelt-space-md); }
  .rv-row > .ck { grid-column: 1; grid-row: 1; margin: 5px 0 0; }
  .rv-row > .avatar { grid-column: 2; grid-row: 1; margin: 0; }
  .rv-row > .t { grid-column: 3; grid-row: 1; }
  .rv-row > .acts { grid-column: 3; grid-row: 2; gap: var(--openbelt-space-xs); }
  .rv-row .acts .btn { height: 36px; padding: 0 var(--openbelt-space-md); font-size: 14px; }
  .list > .rv-all { min-height: 48px; }
  .list > .rv-done { min-height: 52px; }
  .list > .nrow { flex-wrap: wrap; }
  .nrow .t { flex-basis: calc(100% - 48px); }
  .nrow > .acts { margin-left: 44px; }
}
.never { display: inline-flex; align-items: center; gap: var(--openbelt-space-2xs); color: var(--openbelt-color-warning); }
.never .icon { width: 12px; height: 12px; }
.state { flex: none; display: inline-flex; align-items: center; gap: 6px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); white-space: nowrap; }
.state::before { content: ""; width: 7px; height: 7px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--tone); }
.is-success { --tone: var(--openbelt-color-success); }
.is-error { --tone: var(--openbelt-color-error); }
.is-muted { --tone: var(--openbelt-color-muted); }
.is-warning { --tone: var(--openbelt-color-warning); }

main:has(> .event-feed) { max-width: 1160px; }
.event-controls { display: grid; gap: var(--openbelt-space-sm); }
.event-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs); }
.find.event-search { flex: 1 1 280px; max-width: 420px; }
.event-count { margin-left: auto; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.event-shortcuts, .event-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.event-shortcuts .btn { font: var(--openbelt-type-label); font-weight: 500; padding: 0 10px; gap: 6px; color: var(--openbelt-color-muted); }
.event-shortcuts .btn:hover, .event-filter[open] > summary { color: var(--openbelt-color-primary); background: var(--openbelt-color-surface); }
.event-shortcuts .icon { width: 14px; height: 14px; flex: 0 0 14px; }
.event-filter { position: relative; }
.event-filter > summary { list-style: none; cursor: pointer; }
.event-filter > summary::-webkit-details-marker { display: none; }
.event-picker { position: absolute; z-index: 5; top: calc(100% + 6px); left: 0; width: min(320px, calc(100vw - 32px)); padding: var(--openbelt-space-xs); background: var(--openbelt-color-neutral); border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); box-shadow: 0 16px 48px rgb(0 0 0 / 0.18); }
.event-picker.is-end { left: auto; right: 0; }
.event-picker .input { width: 100%; margin-bottom: var(--openbelt-space-2xs); }
.event-values { max-height: 280px; overflow: auto; display: grid; }
.event-values a { display: flex; align-items: center; gap: var(--openbelt-space-xs); padding: 6px var(--openbelt-space-xs); min-height: 34px; border-radius: var(--openbelt-radius-sm); text-decoration: none; overflow-wrap: anywhere; }
.event-values a:hover, .event-values a:focus-visible { background: var(--openbelt-color-subtle); }
.event-values a[aria-current="true"] { font-weight: 550; }
.event-values a[aria-current="true"]::after { content: "✓"; margin-left: auto; }
.event-picker .small { display: block; color: var(--openbelt-color-muted); padding: var(--openbelt-space-2xs) var(--openbelt-space-xs) 0; }
.event-chip { height: 28px; padding: 0 6px 0 10px; gap: 6px; background: none; border-color: var(--openbelt-color-border-strong); corner-shape: round; font: var(--openbelt-type-body-sm); max-width: 100%; overflow-wrap: anywhere; }
.event-chip .muted { color: var(--openbelt-color-muted); }
.event-chip .icon { width: 12px; height: 12px; color: var(--openbelt-color-muted); }
.event-chips .btn-ghost { height: 28px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.event-values [hidden], .event-chips:empty { display: none; }
.event-feed { --event-cols: minmax(0, 1.3fr) minmax(0, .9fr) minmax(0, .9fr) minmax(0, 1fr) 84px 64px 72px 16px; display: grid; gap: 0; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); overflow: hidden; background: var(--openbelt-color-neutral); }
.event-cols, .event summary { display: grid; grid-template-columns: var(--event-cols); align-items: center; gap: var(--openbelt-space-md); padding: 0 var(--openbelt-space-md); }
.event-cols { height: 36px; background: var(--openbelt-color-surface); border-bottom: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-body-sm); font-weight: 500; color: var(--openbelt-color-muted); }
.event-cols .num, .event .num { text-align: right; justify-self: end; }
.event-list { list-style: none; padding: 0; margin: 0; }
.event + .event { border-top: 1px solid var(--openbelt-color-border); }
.event summary { min-height: 44px; padding-top: 6px; padding-bottom: 6px; cursor: pointer; list-style: none; font: var(--openbelt-type-body-md); }
.event summary::-webkit-details-marker { display: none; }
.event summary:active { background: var(--openbelt-color-subtle); }
.event summary:hover, .event details[open] > summary { background: var(--openbelt-color-surface); }
.event summary:focus-visible { outline: 2px solid var(--openbelt-color-primary); outline-offset: -2px; }
.event-action, .event-person, .event-client { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; }
.event-action > .brand-mark { width: 14px; height: 14px; flex: 0 0 15px; color: var(--openbelt-color-muted); }
.event-action > .mark { width: 18px; height: 18px; flex: 0 0 18px; margin: 0 -1.5px; display: inline-grid; place-items: center; border-radius: 5px; font-size: 10px; font-weight: 600; }
.event-action code { font: var(--openbelt-type-mono-sm); font-weight: 500; color: var(--openbelt-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.event-app { display: flex; align-items: center; gap: var(--openbelt-space-xs); min-width: 0; color: var(--openbelt-color-muted); }
.event-app > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.event-app .agent-mark, .event-client .agent-mark { --size: 20px; border-radius: 6px; }
.event-app .agent-mark .icon, .event-client .agent-mark .icon { width: 12px; height: 12px; color: var(--openbelt-color-muted); }
.event-sub { display: none; }
.event-none { padding-left: 4px; opacity: .6; }
.event-person span:last-child, .event-client { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.event-client { display: flex; color: var(--openbelt-color-muted); }
.event-client > span:last-child { overflow: hidden; text-overflow: ellipsis; }
.event-client .agent-mark { color: var(--openbelt-color-primary); }
.event .state { font: var(--openbelt-type-body-md); color: var(--openbelt-color-muted); }
.event .state.is-error, .event .state.is-warning { color: var(--tone); }
.event-duration, .event-when { font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; color: var(--openbelt-color-muted); white-space: nowrap; }
.event-duration.is-slow { color: var(--openbelt-color-warning); }
.event summary > .icon { width: 16px; height: 16px; color: var(--openbelt-color-muted); transition: transform .15s; }
.event details[open] > summary > .icon { transform: rotate(180deg); }
.event-detail { display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-md) var(--openbelt-space-lg) calc(var(--openbelt-space-md) + 23px); background: var(--openbelt-color-surface); border-top: 1px dashed var(--openbelt-color-border); }
.event-detail dl { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: var(--openbelt-space-sm) var(--openbelt-space-lg); margin: 0; }
.event-detail dt, .event-detail h3 { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); margin: 0 0 2px; }
.event-detail dd { margin: 0; overflow-wrap: anywhere; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-primary); }
.event-detail dd code { font: var(--openbelt-type-mono-sm); }
.event-detail pre { margin: 0; max-height: 320px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: var(--openbelt-type-mono-sm); padding: var(--openbelt-space-sm); background: var(--openbelt-color-neutral); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-sm); }
.event-detail .is-error pre { color: var(--openbelt-color-error); }
.event-empty { padding: var(--openbelt-space-2xl) var(--openbelt-space-xl); text-align: center; }
.event-empty h2 { font: var(--openbelt-type-h5); }
.event-footer { display: flex; justify-content: space-between; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-xs) var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); background: var(--openbelt-color-surface); color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.event-footer .btn { height: 28px; }
.event-chart { display: grid; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-md) var(--openbelt-space-md) var(--openbelt-space-xs); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); }
.event-chart .chart-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--openbelt-space-xs) var(--openbelt-space-md); }
.event-chart h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); display: flex; flex-wrap: wrap; align-items: baseline; column-gap: var(--openbelt-space-xs); }
.event-chart h2 small { font: var(--openbelt-type-body-sm); letter-spacing: 0; color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.event-chart .chart-sub { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-sm) var(--openbelt-space-lg); }
.event-chart [data-tone] { --tone-c: color-mix(in srgb, var(--openbelt-color-muted) 55%, transparent); }
.event-chart [data-tone="1"] { --tone-c: var(--openbelt-color-art-blue); }
.event-chart [data-tone="2"] { --tone-c: var(--openbelt-color-art-coral); }
.event-chart [data-tone="3"] { --tone-c: var(--openbelt-color-art-teal); }
.event-chart [data-tone="4"] { --tone-c: var(--openbelt-color-art-violet); }
.chart-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font: var(--openbelt-type-body-sm); min-width: 0; }
.chart-legend .lg-i { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; color: var(--openbelt-color-primary); text-decoration: none; }
.chart-legend a.lg-i { padding: 2px 8px 2px 6px; margin: -2px -8px -2px -6px; border-radius: var(--openbelt-radius-sm); }
.chart-legend a.lg-i:hover { background: var(--openbelt-color-subtle); }
.chart-legend .lg-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chart-legend .lg-n { color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.chart-sw { width: 10px; height: 10px; border-radius: 3px; flex: none; background: var(--tone-c); }
.chart { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-rows: 132px 22px; column-gap: var(--openbelt-space-xs); }
.chart-y { display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; margin: -7px 0; min-width: 24px; font-size: 11px; line-height: 14px; color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.chart-plot { position: relative; touch-action: pan-y; }
.chart-grid { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: space-between; pointer-events: none; }
.chart-grid i { border-top: 1px dashed var(--openbelt-color-border); }
.chart-grid i:last-child { border-top: 1px solid var(--openbelt-color-border-strong); }
.chart-bars { position: absolute; inset: 0; display: flex; align-items: flex-end; }
.chart-bars > div { flex: 1; height: 100%; display: flex; align-items: flex-end; justify-content: center; padding: 0 1px; }
.chart-stack { width: 100%; max-width: 12px; display: flex; flex-direction: column-reverse; gap: 1px; }
.chart-stack i { display: block; min-height: 1px; background: var(--tone-c); }
.chart-stack i:last-child { border-radius: 3px 3px 0 0; }
.chart-plot.is-on .chart-bars > div:not(.is-on) .chart-stack { opacity: .45; }
.chart-x { grid-column: 2; position: relative; font-size: 11px; color: var(--openbelt-color-muted); }
.chart-x span { position: absolute; top: 6px; white-space: nowrap; }
.chart-x span::before { content: ""; position: absolute; left: 0; top: -6px; height: 4px; border-left: 1px solid var(--openbelt-color-border-strong); }
.chart-none { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.chart-tip { position: absolute; z-index: 3; top: -6px; min-width: 176px; max-width: 280px; pointer-events: none; display: grid; gap: 3px; padding: 8px 10px; border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-sm); background: var(--openbelt-color-surface); box-shadow: 0 8px 24px rgb(0 0 0 / .25); font: var(--openbelt-type-body-sm); }
.chart-tip b { font-weight: 550; margin-bottom: 2px; }
.chart-tip span { display: flex; align-items: center; gap: 6px; color: var(--openbelt-color-muted); min-width: 0; }
.chart-tip span > em { font-style: normal; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chart-tip span > strong { margin-left: auto; padding-left: 12px; font-weight: 500; color: var(--openbelt-color-primary); font-variant-numeric: tabular-nums; }
.chart-tip .chart-sw:not([data-tone]) { visibility: hidden; }
@media (max-width: 700px) {
  .event-chart .chart-head .seg { margin-left: auto; }
  .chart-x span:nth-child(even) { display: none; }
}
@media (max-width: 1100px) {
  .event-feed { --event-cols: minmax(0, 1.4fr) minmax(0, .9fr) minmax(0, 1.1fr) 88px 60px 64px 16px; }
  .event-client { display: none; }
}
@media (max-width: 700px) {
  .find.event-search { max-width: none; flex-basis: 100%; }
  .event-shortcuts { position: relative; }
  .event-filter { position: static; }
  .event-cols { display: none; }
  .event summary { grid-template-columns: minmax(0, 1fr) auto auto 16px; gap: 2px var(--openbelt-space-xs); padding: 10px var(--openbelt-space-md); }
  .event-action { grid-column: 1; grid-row: 1; }
  .event .state { grid-column: 2; grid-row: 1; font-size: 12px; }
  .event-when { grid-column: 3; grid-row: 1; }
  .event summary > .icon { grid-column: 4; grid-row: 1; }
  .event-app, .event-person, .event-duration { display: none; }
  .event-sub { display: flex; grid-column: 1 / -1; grid-row: 2; padding-left: 23px; min-width: 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
  .event-sub span { flex: none; max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .event-sub span + span::before { content: "\\00a0·\\00a0"; }
  .event-detail { padding-left: var(--openbelt-space-md); }
  .event-detail dl { grid-template-columns: 1fr 1fr; }
  .event .state.is-success { font-size: 0; gap: 0; }
  .event-shortcuts { gap: 4px; }
  .event-shortcuts .btn { padding: 0 8px; gap: 4px; }
  .event-shortcuts .icon { display: none; }
  .event-duration { display: none; }
  .event-detail { padding-left: var(--openbelt-space-md); }
}

.verdict .line b { font-weight: 600; }
.verdict .why b { font-weight: 600; }
.verdict.answer { gap: var(--openbelt-space-sm); padding: 0; border: 0; border-radius: 0; }
.verdict.answer > * { margin-left: 0; }
.answer .reason { font-weight: 550; }
.answer .fixrow { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs) var(--openbelt-space-md); }
.answer .fixrow > details[open] { flex-basis: 100%; }
.answer .grants { margin: 0; border: 0; gap: var(--openbelt-space-xs); }
.answer .grant { align-items: center; gap: var(--openbelt-space-sm); padding: 0; border: 0; flex-wrap: wrap; }
.answer .grant .small { color: var(--openbelt-color-muted); }
#who tr:not(.add) td:last-child { width: 200px; }
#who .subj { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
#who .subj > span:last-child { display: grid; gap: 1px; }
#who .subj b { font: var(--openbelt-type-body-md); font-weight: 550; }
#who .subj-icon { flex: none; width: 28px; height: 28px; display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); }
#who .subj-icon .icon { width: 14px; height: 14px; }
#who tr:not(.add) td { padding-block: var(--openbelt-space-xs); }
.offpanel { padding: var(--openbelt-space-lg); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); gap: var(--openbelt-space-sm); }
.offpanel h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.offpanel h2 .icon { width: 18px; height: 18px; color: var(--openbelt-color-muted); }
.offpanel .askform { max-width: 520px; }
#mine[open] > section + section { margin-top: var(--openbelt-space-lg); }
@media (max-width: 820px) {
  #who tr:not(.add) { grid-template-columns: minmax(0, 1fr) 192px; align-items: center; }
  #who tr:not(.add) > td { min-width: 0; }
  #who tr:not(.add) > td:last-child { width: auto; padding-left: 0; }
  #who td form, #who td .select { min-width: 0; }
}
#who .select, #who .select .input { width: 100%; }
#who td form { display: flex; gap: var(--openbelt-space-xs); }
#who tr.add .add-who { flex-wrap: wrap; }
#who tr.add .select { width: auto; }
#who tr.add span.select:nth-of-type(1) { flex: 1; min-width: 12rem; }
#who tr.add span.select:nth-of-type(2) { flex: none; width: 200px; }
#who td a { color: inherit; }
@media (max-width: 640px) {
  #who tr:not(.add) { display: grid; padding: var(--openbelt-space-xs) 0; border-bottom: 1px solid var(--openbelt-color-border); }
  #who tr:not(.add) > td { border: 0; width: auto; padding: 2px var(--openbelt-space-sm); }
  #who table, #who tbody { display: block; }
}
.find { max-width: 360px; }
.pair { display: flex; gap: var(--openbelt-space-xs); width: 100%; max-width: 520px; }
.pair .input { flex: 1 1 auto; min-width: 0; }
.pair .btn { flex: none; }
.make { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-sm); align-items: end; }
.make .grow { flex: 1 1 220px; }
.make .input { width: 100%; }
.make .select { width: 148px; }
.ask { padding: var(--openbelt-space-lg); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-md); border-color: var(--openbelt-color-border-strong); }
.ask h2 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.ask.bare { padding: 0; }
.ask h2.qlabel { display: block; font: var(--openbelt-type-label); letter-spacing: normal; }
.ask header p { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
.ask .list { border: 0; }
.ask .asked-tools { margin: 0; padding: 0; list-style: none; display: grid; gap: 2px; color: var(--openbelt-color-muted); overflow-wrap: anywhere; }
.ask .list > *, .ask .list > :not([hidden]) ~ :not([hidden]), .askform .list > :not([hidden]) ~ :not([hidden]) { padding: var(--openbelt-space-2xs) 0; display: grid; gap: 2px; border: 0; }
main:has(.ppl) { max-width: 1160px; }
.ppl { --ppl-cols: minmax(0, 1.5fr) 96px minmax(0, 1fr) 112px 104px 16px; overflow: hidden; }
.p-seen { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); white-space: nowrap; }
.ppl > .ppl-cols, .ppl > .person { display: grid; grid-template-columns: var(--ppl-cols); align-items: center; gap: var(--openbelt-space-md); }
.ppl > .ppl-cols { padding: 0 var(--openbelt-space-md); height: 36px; background: var(--openbelt-color-surface); font: var(--openbelt-type-body-sm); font-weight: 500; color: var(--openbelt-color-muted); }
.ppl > .person { position: relative; min-height: 52px; padding: var(--openbelt-space-xs) var(--openbelt-space-md); }
.ppl > .person:hover { background: var(--openbelt-color-surface); }
.ppl > .person:active, details.list-of > summary:active, .recipe > summary:active { background: var(--openbelt-color-subtle); }
.ppl > .person > .icon { color: var(--openbelt-color-muted); }
.ppl a.p-open { color: inherit; text-decoration: none; min-width: 0; }
.ppl a.p-open::after { content: ""; position: absolute; inset: 0; }
.ppl a.p-open:focus-visible { outline: none; }
.ppl > .person:has(a.p-open:focus-visible) { outline: 2px solid var(--openbelt-color-primary); outline-offset: -2px; }
.ppl .p-groups a.gl { position: relative; }
.pp-head { display: flex; align-items: center; gap: var(--openbelt-space-md); min-width: 0; }
.pp-head .avatar { --size: 56px; flex: none; font-size: 20px; }
.pp-head > div { min-width: 0; }
.pp-head h1 { overflow-wrap: anywhere; }
.pp-head h1 .you { font: var(--openbelt-type-body-md); color: var(--openbelt-color-muted); }
.pp-head p { overflow-wrap: anywhere; }
#role .setting .mark .icon { width: 14px; height: 14px; }
#role .setting > .lvl { justify-self: end; }
#role .setting > form { display: flex; gap: var(--openbelt-space-xs); }
#role .setting > form .select { flex: 1; min-width: 0; }
.gline { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs); margin-top: 4px; }
.gchip { display: inline-flex; align-items: center; gap: 2px; height: 28px; padding: 0 4px 0 var(--openbelt-space-sm); border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); corner-shape: round; }
.gchip:not(:has(form)) { padding-right: var(--openbelt-space-sm); }
.gchip a.gl { display: inline-flex; align-items: center; gap: 4px; color: var(--openbelt-color-primary); }
.gchip a.gl .icon { width: 12px; height: 12px; color: var(--openbelt-color-muted); }
.gchip form { display: contents; }
.gchip button { display: grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: var(--openbelt-radius-full); corner-shape: round; background: none; color: var(--openbelt-color-muted); cursor: pointer; }
.gchip button:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.gchip button .icon { width: 12px; height: 12px; }
#levels .small.exc { color: var(--openbelt-color-warning); }
@media (max-width: 820px) { :is(#levels, #role).pp-levels .setting { grid-template-columns: minmax(0, 1fr); } }
.row.use { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) auto 112px; }
.row.use code { font: var(--openbelt-type-mono-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row.use > .small { color: var(--openbelt-color-muted); }
.row.use > :last-child { text-align: right; }
@media (max-width: 640px) {
  .pp-head .avatar { --size: 44px; font-size: 16px; }
  .row.use { grid-template-columns: minmax(0, 1fr) auto; row-gap: 2px; }
  .row.use > :nth-child(2) { grid-row: 2; }
  .row.use > :last-child { grid-row: 2; grid-column: 2; }
}
.ppl .who .avatar { --size: 28px; }
.p-role { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.p-role.is-admin { justify-self: start; padding: 2px var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font-weight: 500; }
.p-groups { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-2xs); min-width: 0; }
.p-groups a.gl { display: inline-flex; align-items: center; gap: 2px; height: 22px; padding: 0 var(--openbelt-space-xs); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-full); corner-shape: round; color: var(--openbelt-color-primary); }
.p-groups a.gl .icon { width: 11px; height: 11px; color: var(--openbelt-color-muted); }
.p-none, .p-exc { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.p-exc { color: var(--openbelt-color-warning); }
@media (max-width: 820px) {
  .ppl > .ppl-cols { display: none; }
  .ppl > .person { grid-template-columns: minmax(0, 1fr) auto 16px; row-gap: var(--openbelt-space-2xs); }
  .ppl .who { grid-column: 1; grid-row: 1; }
  .ppl .p-role { grid-column: 2; grid-row: 1; }
  .ppl > .person > .icon { grid-column: 3; grid-row: 1; }
  .ppl .p-groups { grid-column: 1 / -1; grid-row: 2; padding-left: calc(28px + var(--openbelt-space-sm)); }
  .ppl .p-exc { grid-column: 1 / -1; grid-row: 3; padding-left: calc(28px + var(--openbelt-space-sm)); }
  .ppl .p-exc:empty, .ppl .p-groups:has(.p-none), .ppl .p-seen { display: none; }
}
.ask .list b { font-weight: 550; }
.ask .list code { font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); overflow-wrap: anywhere; }
.ask .list span { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.ask .when { color: var(--openbelt-color-muted); }
.appname { white-space: nowrap; }
.head h1.says { display: block; }
.askform h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
.askform .actions { gap: var(--openbelt-space-xs) var(--openbelt-space-sm); }
.askform .actions .small { color: var(--openbelt-color-muted); }
#technical > div { display: grid; gap: var(--openbelt-space-2xs); margin-top: var(--openbelt-space-xs); color: var(--openbelt-color-muted); }
.actions { display: flex; gap: var(--openbelt-space-xs); flex-wrap: wrap; align-items: center; }
.made { width: min(560px, calc(100vw - 2 * var(--openbelt-space-md))); max-height: calc(100vh - 2 * var(--openbelt-space-md)); overflow-y: auto; margin: auto; padding: var(--openbelt-space-lg); color: inherit; border-radius: var(--openbelt-radius-lg); }
.made[open] { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-md); }
.made { background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border-strong); }
.made::backdrop { background: rgb(0 0 0 / 0.6); }
.made .actions { justify-content: flex-end; }
.make-group { display: grid; gap: var(--openbelt-space-md); }
.make-group .input { width: 100%; }
.made h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
.made header p { margin-top: var(--openbelt-space-2xs); color: var(--openbelt-color-muted); }
.scroll { position: relative; overflow-x: auto; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); }
table { width: 100%; border-collapse: collapse; font: var(--openbelt-type-body-sm); }
th, td { text-align: left; padding: var(--openbelt-space-xs) var(--openbelt-space-sm); border-bottom: 1px solid var(--openbelt-color-border); vertical-align: middle; white-space: nowrap; }
tbody tr:last-child td { border-bottom: 0; }
th { font: var(--openbelt-type-label); color: var(--openbelt-color-muted); background: var(--openbelt-color-surface); vertical-align: bottom; }
td code { font: var(--openbelt-type-mono-sm); }
td.why { white-space: normal; min-width: 240px; color: var(--openbelt-color-muted); }
.yes { color: var(--openbelt-color-success); }
.held { color: var(--openbelt-color-muted); }
.denied p + p { margin-top: var(--openbelt-space-xs); }
.denied p { overflow-wrap: anywhere; }
.denied .trace { margin-top: var(--openbelt-space-xl); font: var(--openbelt-type-mono-sm); color: var(--openbelt-color-muted); }
.denied .trace summary { width: max-content; cursor: pointer; }
.denied .trace p { margin-top: var(--openbelt-space-2xs); }
.crumb { display: inline-flex; align-items: center; gap: var(--openbelt-space-2xs); width: fit-content; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-decoration: none; }
.crumb:hover { color: var(--openbelt-color-primary); }
.head h1 { display: flex; align-items: center; gap: var(--openbelt-space-sm); flex-wrap: wrap; }
main .who { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
main .who > span:last-child { min-width: 0; display: grid; }
main .who b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main .who small { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chips { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-2xs); align-items: center; }
.chip { display: inline-flex; align-items: center; gap: var(--openbelt-space-2xs); height: 24px; padding: 0 var(--openbelt-space-xs); border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); corner-shape: round; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); text-decoration: none; white-space: nowrap; }
a.chip:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.chip .icon { width: 12px; height: 12px; }
.role { margin-left: 6px; font-weight: 400; font-size: 12px; color: var(--openbelt-color-muted); }
header.sect { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-xs) var(--openbelt-space-md); margin-bottom: var(--openbelt-space-sm); }
header.sect h2 { font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); display: flex; align-items: baseline; gap: var(--openbelt-space-xs); }
.lvls { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-2xs); }
.lvl { padding: 2px var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); white-space: nowrap; }
.lvl.is-all { color: var(--openbelt-color-warning); background: color-mix(in srgb, var(--openbelt-color-warning) 12%, transparent); }
.lvl.is-read { color: var(--openbelt-color-primary); }
#levels .setting[data-level="none"] b { color: var(--openbelt-color-muted); font-weight: 500; }
#levels details.others { margin-top: var(--openbelt-space-sm); }
#levels .list > .setting { padding-block: var(--openbelt-space-xs); }
:is(#levels, #role) .setting > .conn { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-width: 0; }
:is(#levels, #role) .setting > .conn > div { display: grid; gap: 2px; min-width: 0; }
:is(#levels, #role) .setting .mark { width: 24px; height: 24px; }
:is(#levels, #role) .setting { grid-template-columns: minmax(0, 1fr) 240px; }
@media (max-width: 820px) { :is(#levels, #role) .setting { grid-template-columns: minmax(0, 1fr) 132px; } }
#members .member .who .avatar { --size: 28px; }
#members header.sect { align-items: center; }
.add-people .picks { max-height: min(50vh, 420px); overflow-y: auto; }
.add-people .pick { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-md); cursor: pointer; }
.add-people .pick[hidden] { display: none; }
.add-people .pick:hover { background: var(--openbelt-color-surface); }
.add-people .pick input { flex: none; width: 18px; height: 18px; margin: 0; accent-color: var(--openbelt-color-primary); cursor: pointer; }
.add-people .pick .avatar { --size: 28px; }
.add-people .pick.is-in { cursor: default; opacity: 0.6; }
.add-people .pick.is-in:hover { background: none; }
.add-people .picks:empty { display: none; }
.add-people .find { max-width: none; }
.add-people form { display: grid; gap: var(--openbelt-space-sm); }
.add-people textarea { width: 100%; resize: vertical; min-height: 72px; padding-top: 10px; }
.add-people textarea[hidden], .add-people [data-note][hidden] { display: none; }
.add-people .picked { display: flex; flex-wrap: wrap; gap: var(--openbelt-space-2xs); }
.add-people .picked[hidden] { display: none; }
.add-people .picked .chip { height: 28px; padding-right: 4px; }
.add-people .picked .chip button { display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: var(--openbelt-radius-full); background: none; color: var(--openbelt-color-muted); cursor: pointer; }
.add-people .picked .chip button:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.add-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); flex-wrap: wrap; }
.add-foot .actions { margin-left: auto; }
.add-foot [data-paste-open][hidden] { display: none; }
.g-head .gtile.lg { --size: 56px; }
.g-head .gtile.lg .icon { width: 26px; height: 26px; }
.g-head .gtile-btn { align-self: center; }
.g-head h1 { display: flex; align-items: center; gap: var(--openbelt-space-sm); flex-wrap: wrap; }
.g-head p { color: var(--openbelt-color-muted); }
#members .mfind { margin-bottom: var(--openbelt-space-sm); }
#members .mfind .find { max-width: none; }
#members .member.nobody .mark { width: 28px; height: 28px; }
#members .member.nobody .mark .icon { width: 14px; height: 14px; }
.mfoot { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); margin-top: var(--openbelt-space-sm); }
#delete-group .setting { grid-template-columns: minmax(0, 1fr) auto; }
#delete-group details.danger { justify-items: end; }
#delete-group details.danger[open] { grid-column: 1 / -1; justify-items: start; }
#levels details.others > summary { display: flex; align-items: center; gap: var(--openbelt-space-sm); width: auto; padding: var(--openbelt-space-sm) var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-md); text-decoration: none; }
#levels details.others > summary b { flex: 1; font-weight: 550; }
#levels details.others > summary .icon { color: var(--openbelt-color-muted); transition: transform var(--openbelt-duration) var(--openbelt-ease); }
#levels details.others[open] > summary .icon { transform: rotate(90deg); }
.head-act > #delete { flex: none; }
.head-act > #delete .btn-danger { height: 28px; }
a.gl { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); text-decoration: none; }
a.gl:hover { color: var(--openbelt-color-primary); text-decoration: underline; text-underline-offset: 3px; }
.fieldhead { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); }
.fieldhead .copy-cmd { height: 24px; padding: 0 var(--openbelt-space-xs); font: var(--openbelt-type-body-sm); }
.row .apps-of { color: var(--openbelt-color-primary); }
.row .acts { flex: none; display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.row .acts form { display: contents; }
dialog.appsd { width: min(560px, calc(100vw - 2 * var(--openbelt-space-md))); max-height: calc(100dvh - 2 * var(--openbelt-space-md)); margin: max(var(--openbelt-space-md), 8dvh) auto auto; padding: 0; overflow: hidden; }
dialog.appsd:has(.pick:not([hidden])) { height: min(720px, calc(100dvh - 2 * var(--openbelt-space-md))); }
dialog.appsd[open] { display: block; }
.appsd form { height: 100%; display: flex; flex-direction: column; }
.appsd header { padding: var(--openbelt-space-lg) var(--openbelt-space-lg) var(--openbelt-space-md); }
.appsd header h2 { display: block; }
.appsd header .who { color: var(--openbelt-color-muted); overflow-wrap: anywhere; }
.appsd header .who:not(:empty)::before { content: " · "; }
.appsd .choices { margin: 0 var(--openbelt-space-lg); }
.appsd .pick { flex: 1; display: grid; grid-template-rows: auto auto minmax(0, 1fr); gap: var(--openbelt-space-sm); min-height: 0; padding: var(--openbelt-space-md) var(--openbelt-space-lg) 0; }
.appsd .pick[hidden] { display: none; }
.appsd .every-note { padding: var(--openbelt-space-md) var(--openbelt-space-lg); color: var(--openbelt-color-muted); }
.appsd .filters { display: flex; gap: var(--openbelt-space-2xs); overflow-x: auto; scrollbar-width: none; }
.appsd .filters button { flex: none; height: 30px; padding: 0 var(--openbelt-space-sm); border: 0; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); cursor: pointer; }
.appsd .filters button:hover { background: var(--openbelt-color-border); }
.appsd .filters button:active { transform: scale(0.97); }
@supports not (corner-shape: squircle) { .appsd .filters button:not(:focus-visible) { border-radius: 0; mask: var(--openbelt-squircle-capsule); } }
.appsd .filters button span { color: var(--openbelt-color-muted); margin-left: 4px; }
.appsd .filters button[aria-pressed="true"] { background: var(--openbelt-color-primary); color: var(--openbelt-color-neutral); }
.appsd .filters button[aria-pressed="true"] span { color: inherit; opacity: 0.7; }
.appsd .found { overflow-y: auto; margin: 0 calc(-1 * var(--openbelt-space-xs)); padding-bottom: var(--openbelt-space-sm); }
.appsd .found label { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-xs); border-radius: var(--openbelt-radius-sm); cursor: pointer; }
.appsd .found label:hover { background: var(--openbelt-color-subtle); }
.appsd .found label span { flex: 1; min-width: 0; display: grid; }
.appsd .found label b { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.appsd .found label small { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.appsd .found input { appearance: none; flex: none; order: 2; display: grid; place-items: center; width: 18px; height: 18px; margin: 0; border: 1px solid var(--openbelt-color-border-strong); border-radius: 5px; background: transparent; }
.appsd .found input:checked { background: var(--openbelt-color-primary); border-color: var(--openbelt-color-primary); }
.appsd .found input:checked::before { content: ""; width: 9px; height: 5px; margin-top: -2px; border: solid var(--openbelt-color-neutral); border-width: 0 0 2px 2px; transform: rotate(-45deg); }
.appsd .found .more { padding: var(--openbelt-space-xs); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.appsd footer { display: flex; align-items: center; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-lg); border-top: 1px solid var(--openbelt-color-border); }
.appsd footer .count { flex: 1; font-weight: 550; }
.appsd footer .count span { color: var(--openbelt-color-muted); font-weight: 400; }
@media (max-width: 640px) {
  dialog.appsd, dialog.appsd:has(.pick:not([hidden])) { width: 100vw; max-width: 100vw; height: 92dvh; margin: auto 0 0; border-radius: var(--openbelt-radius-md) var(--openbelt-radius-md) 0 0; }
  .appsd header, .appsd .pick, .appsd footer { padding-inline: var(--openbelt-space-md); }
  .appsd .choices { margin-inline: var(--openbelt-space-md); }
}
.nowrap { white-space: nowrap; }
main .btn-ghost:not(.btn-square) { color: var(--openbelt-color-primary); }
.ppl > .person:hover a.p-open b { text-decoration: underline; text-decoration-color: var(--openbelt-color-border-strong); text-underline-offset: 3px; }
.more-of { display: grid; gap: var(--openbelt-space-md); margin-top: var(--openbelt-space-md); padding-top: var(--openbelt-space-md); border-top: 1px solid var(--openbelt-color-border); }
.more-of h3 { font: var(--openbelt-type-label); }
.more-of > div > p { margin-top: 2px; }
.setting { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: var(--openbelt-space-xs) var(--openbelt-space-md); align-items: center; }
.setting > div:first-child { display: grid; gap: 2px; min-width: 0; }
.setting b { font-weight: 550; }
.setting form { display: flex; gap: var(--openbelt-space-xs); }
.setting .select { flex: 1; min-width: 0; }
a.group { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto 16px; gap: var(--openbelt-space-md); align-items: center; color: inherit; text-decoration: none; }
a.group:hover { background: var(--openbelt-color-surface); }
a.group:first-child { border-radius: var(--openbelt-radius-md) var(--openbelt-radius-md) 0 0; }
a.group:last-child { border-radius: 0 0 var(--openbelt-radius-md) var(--openbelt-radius-md); }
a.group:only-child { border-radius: var(--openbelt-radius-md); }
a.group > div { display: grid; gap: 2px; min-width: 0; }
a.group b { display: flex; align-items: center; gap: var(--openbelt-space-xs); font-weight: 600; }
a.group > .icon { color: var(--openbelt-color-muted); }
.stack { display: flex; gap: 2px; }
.gtile { --size: 36px; width: var(--size); height: var(--size); flex: none; display: grid; place-items: center; border-radius: var(--openbelt-tile-radius); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.gtile .icon { width: 18px; height: 18px; color: inherit; }
.gtile.lg { --size: 44px; border-radius: var(--openbelt-tile-radius); }
.gtile.lg .icon { width: 22px; height: 22px; }
.gtile-btn { flex: none; display: inline-flex; padding: 0; border: 0; background: none; color: inherit; cursor: pointer; border-radius: var(--openbelt-radius-md); anchor-name: --gtile; transition: box-shadow var(--openbelt-duration) var(--openbelt-ease); }
.gtile-btn:hover .gtile { background: var(--openbelt-color-sidebar-selected); }
.gtile-btn:focus-visible, body:has(.gpicker:popover-open) .gtile-btn { box-shadow: 0 0 0 2px var(--openbelt-color-backdrop), 0 0 0 4px var(--openbelt-color-primary); outline: none; }
.gpicker { width: min(344px, calc(100vw - 2 * var(--openbelt-space-md))); padding: var(--openbelt-space-sm); color: var(--openbelt-color-primary); font: var(--openbelt-type-body); letter-spacing: normal; background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); box-shadow: 0 12px 32px rgb(0 0 0 / 0.35); }
.gpicker:popover-open { display: grid; gap: var(--openbelt-space-sm); }
@supports (position-area: bottom) { .gpicker { position-anchor: --gtile; position-area: bottom span-right; position-try-fallbacks: flip-block, flip-inline; inset: auto; margin: var(--openbelt-space-xs) 0; } }
.gpicker .find { max-width: none; }
.ggrid { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 2px; max-height: 220px; overflow-y: auto; }
.gpick { aspect-ratio: 1; display: grid; place-items: center; padding: 0; border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-primary); cursor: pointer; }
.gpick[hidden] { display: none; }
.gpick .icon { width: 18px; height: 18px; color: inherit; }
.gpick:hover { background: var(--openbelt-color-subtle); }
.gpick[aria-pressed="true"] { background: var(--openbelt-color-subtle); box-shadow: inset 0 0 0 1.5px var(--openbelt-color-primary); }
.gpicker .gfoot { display: flex; justify-content: flex-end; padding-top: var(--openbelt-space-2xs); border-top: 1px solid var(--openbelt-color-border); }
.name-row { display: flex; align-items: flex-end; gap: var(--openbelt-space-sm); }
.name-row .field { flex: 1; min-width: 0; }
.name-row .gtile { --size: var(--openbelt-control-height); }
.make .gtile { --size: var(--openbelt-control-height); }
.make .gtile-btn { align-self: flex-end; }
.p-groups a.gl .icon.gi { width: 12px; height: 12px; margin-right: 2px; }
.done { display: grid; justify-items: center; align-content: center; gap: var(--openbelt-space-xs); min-height: 60vh; text-align: center; }
.done .ok { width: 40px; height: 40px; margin-bottom: var(--openbelt-space-xs); display: grid; place-items: center; border-radius: var(--openbelt-radius-full); corner-shape: round; color: var(--openbelt-color-success); background: color-mix(in srgb, var(--openbelt-color-success) 14%, transparent); }
.done h1 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.done p { color: var(--openbelt-color-muted); }
.done a { margin-top: var(--openbelt-space-sm); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); text-underline-offset: 3px; }
.crew { display: flex; align-items: center; gap: var(--openbelt-space-sm); }
details.others > .list { margin-top: var(--openbelt-space-sm); }
.member { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); }
#members .list > .member { padding-block: var(--openbelt-space-sm); }
.add { display: flex; gap: var(--openbelt-space-xs); flex-wrap: wrap; }
.add .select { flex: 1 1 240px; min-width: 0; }
details.danger { display: grid; gap: var(--openbelt-space-sm); justify-items: start; }
details.danger > summary { list-style: none; }
details.danger > summary::-webkit-details-marker { display: none; }
details.danger:not([open]) .opened, details.danger[open] .closed { display: none; }
details.danger form { display: grid; gap: var(--openbelt-space-sm); justify-items: start; }
.btn-danger { color: var(--openbelt-color-error); }
@media (max-width: 820px) {
  .setting { grid-template-columns: minmax(0, 1fr); }
  a.group { grid-template-columns: auto minmax(0, 1fr) auto 16px; }
  a.group .stack { display: none; }
}
@media (max-width: 820px) {
  main { padding: var(--openbelt-space-lg) var(--openbelt-space-md) var(--openbelt-space-3xl); gap: var(--openbelt-space-xl); }
  .ask, .made { padding: var(--openbelt-space-md); }
  .ask-q, .verdict { padding: var(--openbelt-space-md); }
  .verdict > :not(.line) { margin-left: 0; }
  .sentence { display: grid; gap: var(--openbelt-space-sm); }
  .sentence .w, .sentence .tail { display: none; }
  .qf, .from.qf { display: grid; gap: var(--openbelt-space-2xs); }
  .sentence .qlabel, .from .qlabel { display: block; font: var(--openbelt-type-label); color: var(--openbelt-color-primary); }
  .slot-of, .qslot, .slot-of .input { width: 100%; }
  .qslot { justify-content: space-between; }
  main:has(> #ask) { gap: var(--openbelt-space-lg); }
  .from .seg { display: none; }
  .from .select { display: flex; width: 100%; }
  .grant { flex-wrap: wrap; }
  .agrp > :not(.named) { margin-left: 0; }
  .row { flex-wrap: wrap; }
  .crow .name small { white-space: normal; }
  .crow:has(> .state) { display: grid; grid-template-columns: auto minmax(0, 1fr) 16px; column-gap: var(--openbelt-space-sm); row-gap: 2px; }
  .crow:has(> .state) > .mark { grid-row: 1 / span 2; align-self: start; }
  .crow:has(> .state) > .state { grid-column: 2; grid-row: 2; }
  .crow:has(> .state) > .icon { grid-column: 3; grid-row: 1 / span 2; align-self: center; }
}
`

const PAGE_SCRIPT = `
// A form being sent is busy until the next page: its fields and buttons dim and stop taking input, its button says so.
// After the browser has read the form (a task later), so disabled fields are still sent.
document.addEventListener("submit", (e) => {
  const form = e.target
  if (e.defaultPrevented || !(form instanceof HTMLFormElement) || form.method === "dialog") return
  setTimeout(() => {
    form.setAttribute("aria-busy", "true")
    ;(e.submitter ?? form.querySelector("button:not([type=button]), select[data-save]"))?.setAttribute("aria-busy", "true")
  })
})
addEventListener("pageshow", () => { for (const b of document.querySelectorAll("form[aria-busy], form [aria-busy]")) b.removeAttribute("aria-busy") })
// A workspace icon: an SVG up to 64 KB goes as it is; any other picture becomes a 256-pixel square PNG (a JPEG when that's over 60 KB).
for (const f of document.querySelectorAll("input[type=file][data-shrink]")) {
  f.addEventListener("change", async () => {
    const chosen = f.files[0]
    if (chosen === undefined) return
    if (!(chosen.type === "image/svg+xml" && chosen.size <= 64000)) {
      try {
        const bitmap = await createImageBitmap(chosen)
        const side = Math.min(bitmap.width, bitmap.height)
        const canvas = document.createElement("canvas")
        canvas.width = canvas.height = 256
        canvas.getContext("2d").drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256)
        const blob = (type) => new Promise((done) => canvas.toBlob(done, type, 0.85))
        let made = await blob("image/png")
        if (made.size > 60000) made = await blob("image/jpeg")
        const files = new DataTransfer()
        files.items.add(new File([made], made.type === "image/png" ? "icon.png" : "icon.jpg", { type: made.type }))
        f.files = files.files
      } catch {}
    }
    f.form.requestSubmit()
  })
}
for (const f of document.querySelectorAll("input[type=file][data-save]")) {
  f.addEventListener("change", () => f.files.length > 0 && f.form.requestSubmit())
}
for (const s of document.querySelectorAll("select[data-save]")) {
  s.form.querySelector(".save")?.setAttribute("hidden", "")
  s.addEventListener("change", () => s.form.requestSubmit())
}
const made = document.getElementById("made")
if (made?.showModal) {
  made.close()
  made.showModal()
  made.addEventListener("cancel", (e) => e.preventDefault())
}
document.addEventListener("click", (e) => {
  const open = e.target.closest("[data-open]")
  if (open) document.getElementById(open.dataset.open)?.showModal()
  e.target.closest("[data-close]")?.closest("dialog")?.close()
  const b = e.target.closest("[data-copy]")
  if (!b) return
  navigator.clipboard?.writeText(b.dataset.copy).catch(() => {})
  b.dataset.label ??= b.getAttribute("aria-label") ?? ""
  b.dataset.was ??= b.innerHTML
  b.style.minWidth = b.offsetWidth + "px"
  b.innerHTML = ${JSON.stringify(icon("check"))} + (b.textContent.trim() === "" ? "" : "Copied")
  b.setAttribute("aria-label", "Copied")
  clearTimeout(b.t)
  b.t = setTimeout(() => { b.innerHTML = b.dataset.was; b.setAttribute("aria-label", b.dataset.label) }, 1400)
})`

/** What a search that matched nothing shows, for FIND_SCRIPT to show and hide: "No people match", and a way back. */
const noMatch = (what: string) =>
  `<div class="empty boxed compact" id="none" hidden><b>No ${what} match</b><p>Try another search.</p><button class="btn btn-secondary" type="button" data-clear-find>Clear search</button></div>`

const FIND_SCRIPT = `
const find = document.getElementById("find")
if (find) {
  const items = [...document.querySelectorAll("main [data-find]")]
  const none = document.getElementById("none")
  const folded = [...document.querySelectorAll("main details.list-of")]
  const apply = () => {
    const q = find.value.trim().toLowerCase()
    let matched = 0
    for (const r of items) {
      const hit = q === "" || r.dataset.find.includes(q)
      if (hit) matched++
      r.hidden = !hit
    }
    for (const d of folded) {
      const any = [...d.querySelectorAll("[data-find]")].some((r) => !r.hidden)
      d.hidden = q !== "" && !any
      if (q !== "" && any) d.open = true
    }
    if (none) none.hidden = matched > 0
  }
  find.addEventListener("input", apply)
  none?.querySelector("[data-clear-find]")?.addEventListener("click", () => {
    find.value = ""
    apply()
    find.focus()
  })
  addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.target.closest("input, textarea, select")) return
    e.preventDefault()
    find.focus()
  })
}`

const TOOLS_SCRIPT = `;(() => {
  const tools = document.getElementById("tools")
  const rows = tools ? [...tools.querySelectorAll("[data-kind]")] : []
  if (rows.length === 0) return
  const find = document.getElementById("tool-find")
  const chips = [...tools.querySelectorAll("[data-show]")]
  const none = document.getElementById("tools-none")
  const key = "tools:" + location.pathname
  let show = "all"
  const apply = () => {
    const q = (find?.value ?? "").trim().toLowerCase()
    let shown = 0
    for (const r of rows) {
      const fits = show === "all" || (show === "off" ? r.dataset.on === "false" : r.dataset.kind === show)
      r.hidden = !(fits && (q === "" || r.dataset.find.includes(q)))
      if (!r.hidden) shown++
    }
    for (const c of chips) c.setAttribute("aria-pressed", String(c.dataset.show === show))
    if (none) none.hidden = shown > 0
    sessionStorage.setItem(key, JSON.stringify({ show, q: find?.value ?? "" }))
  }
  try {
    const kept = JSON.parse(sessionStorage.getItem(key) ?? "null")
    if (kept && chips.some((c) => c.dataset.show === kept.show)) show = kept.show
    if (kept && find) find.value = kept.q
  } catch {}
  for (const c of chips) c.addEventListener("click", () => { show = c.dataset.show; apply() })
  find?.addEventListener("input", apply)
  find?.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault() })
  apply()
})()`

/** A group's people: search and Show more fetch the same page with ?q= or ?shown= and take its rows, so rows are drawn one way. */
const MEMBERS_SCRIPT = `{
  const rows = document.getElementById("member-rows")
  const section = rows?.closest("section")
  let asked = 0
  const load = async (url, append) => {
    const mine = ++asked
    const html = await (await fetch(url, { headers: { accept: "text/html" }, signal: life })).text()
    if (mine !== asked) return
    const page = new DOMParser().parseFromString(html, "text/html")
    const got = [...(page.getElementById("member-rows")?.children ?? [])]
    if (append) rows.append(...got.slice(rows.children.length))
    else rows.replaceChildren(...got)
    document.getElementById("members-foot").replaceWith(page.getElementById("members-foot"))
    history.replaceState(null, "", url)
  }
  section?.addEventListener("click", async (e) => {
    const more = e.target.closest("#more")
    if (!more) return
    e.preventDefault()
    more.setAttribute("aria-busy", "true")
    await load(more.href, true).catch(() => { location.href = more.href })
  }, { signal: life })
  const find = document.getElementById("mfind")
  if (find) {
    const url = () => { const u = new URL(find.form.action); if (find.value.trim() !== "") u.searchParams.set("q", find.value.trim()); return u.href }
    let timer
    find.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => load(url(), false), 200) }, { signal: life })
    find.form.addEventListener("submit", (e) => { e.preventDefault(); clearTimeout(timer); load(url(), false) }, { signal: life })
  }
}`

/**
 * A group's Add people dialog: search asks the server for the workspace's people (20 at a time), a tick keeps the person as a chip
 * while you search again, Paste emails takes a list, and Add sends them all as one people field.
 */
const ADD_PEOPLE_SCRIPT = `{
  const box = document.getElementById("add-people")
  const f = box.querySelector("form")
  const found = f.querySelector("[data-found]")
  const note = f.querySelector("[data-note]")
  const chips = f.querySelector("[data-picked]")
  const paste = f.querySelector("[data-paste]")
  const add = f.querySelector("[data-add]")
  const q = f.querySelector("input[type=search]")
  const picked = new Map()
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
  const letters = (p) => { const w = p.name.trim().split(/\\s+/).filter(Boolean); return (w.length > 1 ? w[0][0] + w.at(-1)[0] : (w[0] ?? p.email).slice(0, 2)).toUpperCase() }
  const tint = ${TINT_STYLE_JS}
  const X = ${JSON.stringify(icon("x"))}
  const pasted = () => paste.value.split(/[\\s,;]+/).map((s) => s.trim().toLowerCase()).filter((s) => s.includes("@"))
  const everyone = () => [...new Set([...picked.keys(), ...pasted()])]
  const count = () => {
    const n = everyone().length
    add.disabled = n === 0
    add.textContent = n === 0 ? "Add" : n === 1 ? "Add 1 person" : "Add " + n + " people"
  }
  const drawChips = () => {
    chips.hidden = picked.size === 0
    chips.innerHTML = [...picked].map(([email, name]) => '<span class="chip" data-email="' + esc(email) + '">' + esc(name || email) + '<button type="button" aria-label="Unpick ' + esc(name || email) + '">' + X + '</button></span>').join("")
  }
  let asked = 0
  const search = async () => {
    const mine = ++asked
    const answer = await fetch(box.dataset.people + "?q=" + encodeURIComponent(q.value.trim()), { signal: life }).then((r) => r.ok ? r.json() : null).catch(() => null)
    if (mine !== asked) return
    if (answer === null) { note.hidden = false; note.textContent = "Couldn't search people. Reload the page."; return }
    found.innerHTML = answer.people.map((p) => '<label class="pick' + (p.in ? ' is-in' : '') + '"><span class="who"><span class="avatar" style="' + tint(p.email) + '" aria-hidden="true">' + esc(letters(p)) + '</span><span><b>' + esc(p.name || p.email) + '</b><small>' + esc(p.email) + '</small></span></span>' + (p.in ? '<span class="small">In this group</span>' : '<input type="checkbox" value="' + esc(p.email) + '" data-name="' + esc(p.name) + '"' + (picked.has(p.email) ? " checked" : "") + '>') + '</label>').join("")
    note.hidden = answer.matching !== 0 && answer.matching <= answer.people.length
    note.textContent = answer.matching === 0 ? "Nobody matches." : answer.people.length + " of " + answer.matching.toLocaleString("en") + " match. Type more to narrow it."
  }
  document.querySelector('[data-open="add-people"]')?.addEventListener("click", () => { search(); q.focus() }, { signal: life })
  let timer
  q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(search, 150) })
  q.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault() })
  f.addEventListener("change", (e) => {
    const b = e.target.closest(".pick input")
    if (!b) return
    if (b.checked) picked.set(b.value, b.dataset.name)
    else picked.delete(b.value)
    drawChips()
    count()
  })
  chips.addEventListener("click", (e) => {
    const chip = e.target.closest("button")?.closest(".chip")
    if (!chip) return
    picked.delete(chip.dataset.email)
    for (const b of found.querySelectorAll(".pick input")) if (b.value === chip.dataset.email) b.checked = false
    drawChips()
    count()
  })
  f.querySelector("[data-paste-open]").addEventListener("click", (e) => {
    paste.hidden = false
    e.currentTarget.hidden = true
    paste.focus()
  })
  paste.addEventListener("input", count)
  f.addEventListener("submit", (e) => {
    if (everyone().length === 0) return e.preventDefault()
    f.elements.people.value = everyone().join(",")
  })
}`

type Nav = "none" | "member" | "admin"

type NavPage = Section | "connections" | "requests" | "billing" | "workspace"

/** Where each settings page sits in the top bar's person menu and settings' list (home.ts WORKSPACE_PAGES). */
const PLACE: Record<NavPage, Place> = {
  agents: "agents",
  people: "people",
  groups: "people",
  sync: "people",
  connections: "connections",
  requests: "requests",
  events: "activity",
  billing: "billing",
  workspace: "settings",
}

/**
 * A settings page: the top bar, then the list on the left (above the page on a phone) and the page. The list holds You (and an admin's
 * View as…), then what the viewer may open of the workspace's pages: Connections and Agents, then for admins the admins' pages under
 * Admin. Connections counts what needs the viewer, Requests the open requests; neither shows a 0. Nobody signed in gets no list.
 */
const frame = (page: {
  readonly title: string
  readonly css: string
  readonly top: SettingsTop
  readonly workspace: string
  readonly nav: Nav
  readonly here: Place
  readonly body: string
  readonly address: string
  readonly script: string
}) => {
  const { counts } = page.top

  const pages = workspacePages(page.top.billing)

  const link = (p: (typeof pages)[number]) => {
    const n = Match.value(p.place).pipe(
      Match.when("connections", () => counts.needs),
      Match.when("requests", () => counts.requests),
      Match.orElse(() => 0),
    )

    return `<a href="${p.href}"${p.place === page.here ? ' aria-current="page"' : ""}>${icon(p.glyph)}<span>${p.name}</span>${n === 0 ? "" : `<span class="count">${n}</span>`}</a>`
  }

  const showNav =
    page.nav === "admin" &&
    page.here !== "you" &&
    page.here !== "connections" &&
    page.here !== "agents"

  const list = !showNav
    ? ""
    : `<nav class="wsnav" aria-label="Admin"><span class="wsnav-label">Admin</span>${pages
        .filter((p) => p.admin)
        .map(link)
        .join("")}<span class="wsnav-sep" aria-hidden="true"></span>${VIEW_AS_PICKER}</nav>`

  const sidebar =
    page.top.sidebar === undefined
      ? undefined
      : {
          ...page.top.sidebar,
          needs: page.top.counts.needs,
          requests: page.top.counts.requests,
        }

  const content = showNav
    ? `${page.top.band ?? ""}<div class="adm-shell"><header class="adm-bar"><div class="adm-bar-in"><a class="tb-ws adm-back" href="/">${icon("arrowLeft")}${workspaceMark(page.workspace, page.top.icon)}<span>Back to ${escape(page.workspace)}</span></a><div class="adm-bar-col2"><span class="adm-crumb">Workspace admin</span></div></div></header><div class="wsl adm-wsl">${list}<main>${page.body}</main></div></div>`
    : workspaceShell(
        {
          ...page.top,
          workspace: page.workspace,
          admin: page.nav === "admin",
          here: page.here,
          sidebar,
        },
        `<div class="wsl alone"><main>${page.body}</main></div>`,
      )

  return `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
${switcherPreconnect(page.top.switcher)}
${NAV_PREFETCH}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="same-origin">
<title>${escape(page.title)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">${PWA_HEAD}
<style>${MAIN_CSS}${AGENT_MARK_CSS}${STYLE}${WSL_CSS}${AGENTS_CSS}${page.css}</style>
</head>
<body>
${content}
<script>${page.address}
{ const cur = document.querySelector('.wsnav [aria-current="page"]'); if (cur && matchMedia("(max-width: 820px)").matches) cur.scrollIntoView({ inline: "center", block: "nearest", behavior: "instant" }) }
${MAIN_SCRIPT}
${PAGE_SCRIPT}
${AVATAR_SCRIPT}
${page.script}
${page.nav === "admin" ? VIEW_AS_SCRIPT : ""}</script>
</body>
</html>`
}

/**
 * View as… under You in an admin's list, filled when it opens (/admin/view-as/people). Only Everyone to pick (nobody else, no groups):
 * it views as a new member at once. No people: the groups. People: People and Groups as tabs; typing searches both.
 */
const VIEW_AS_PICKER = `<button type="button" class="wsnav-btn vas-open" popovertarget="vas-pick">${icon("eye")}<span>View as…</span></button><div class="vas-pick" id="vas-pick" popover><div class="vas-top"><label class="vas-find" hidden>${icon("search")}<input class="input" type="search" placeholder="Search" autocomplete="off" aria-label="Search"></label><div class="vas-tabs" role="tablist" hidden><button type="button" role="tab" data-tab="people" aria-selected="true">People<span class="n"></span></button><button type="button" role="tab" data-tab="groups" aria-selected="false">Groups<span class="n"></span></button></div></div><div class="vas-list" role="list"><p class="small vas-note">Loading…</p></div></div>`

const VIEW_AS_SCRIPT = `{
  const pick = document.getElementById("vas-pick")
  const list = pick?.querySelector(".vas-list")
  const finder = pick?.querySelector(".vas-find")
  const find = finder?.querySelector("input")
  const tabs = pick?.querySelector(".vas-tabs")
  let got = null
  let tab = "people"
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
  const letters = (p) => { const w = p.name.trim().split(/\\s+/).filter(Boolean); return (w.length > 1 ? w[0][0] + w.at(-1)[0] : (w[0] ?? p.email).slice(0, 2)).toUpperCase() }
  const tint = ${TINT_STYLE_JS}
  const row = (email, lead, title, sub) => '<form method="post" action="/admin/view-as" role="listitem"><input type="hidden" name="form" value="' + esc(got.form) + '"><input type="hidden" name="email" value="' + esc(email) + '"><input type="hidden" name="return" value="' + esc(location.pathname) + '"><button type="submit" class="vas-row">' + lead + '<span class="vas-who"><span>' + esc(title) + '</span>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span></button></form>'
  const person = (p) => row(p.email, '<span class="avatar avatar-sm" style="' + tint(p.email) + '" aria-hidden="true">' + esc(letters(p)) + '</span>', p.name || p.email, p.email)
  const group = (g) => row(g.email, '<span class="vas-tile" aria-hidden="true">' + g.glyph + '</span>', g.name)
  const sec = (title) => '<p class="vas-sec">' + title + '</p>'
  const note = (text) => '<p class="small vas-note">' + text + '</p>'
  const show = () => {
    const q = find.value.trim().toLowerCase()
    const groups = got.groups.filter((g) => q === "" || g.name.toLowerCase().includes(q))
    const people = got.people.filter((p) => q === "" || (p.name + " " + p.email + " " + p.groups.join(" ")).toLowerCase().includes(q)).slice(0, 50)
    tabs.hidden = got.people.length === 0 || q !== ""
    list.innerHTML = got.people.length === 0
      ? (groups.length === 0 ? note("No group matches.") : sec("A new member of") + groups.map(group).join(""))
      : q !== ""
        ? (groups.length === 0 ? "" : sec("Groups") + groups.map(group).join("")) + (people.length === 0 ? "" : sec("People") + people.map(person).join("")) || note("Nothing matches.")
        : tab === "groups" ? sec("A new member of") + groups.map(group).join("") : people.map(person).join("")
  }
  pick?.addEventListener("toggle", async (event) => {
    if (event.newState !== "open" || got !== null) return
    const answer = await fetch("/admin/view-as/people", { signal: life }).then((r) => r.ok ? r.json() : null).catch(() => null)
    if (answer === null) { list.innerHTML = note("Couldn't load people. Reload the page."); return }
    got = { form: answer.form, people: answer.people, groups: [answer.everyone, ...answer.groups] }
    if (got.groups.length === 1 && got.people.length === 0) {
      list.innerHTML = group(answer.everyone)
      list.querySelector("button").setAttribute("aria-busy", "true")
      list.querySelector("form").requestSubmit()
      return
    }
    finder.hidden = got.people.length === 0 && got.groups.length <= 8
    tabs.querySelector('[data-tab="people"] .n').textContent = got.people.length
    tabs.querySelector('[data-tab="groups"] .n').textContent = got.groups.length
    show()
    if (!finder.hidden) find.focus()
  }, { signal: life })
  find?.addEventListener("input", () => { if (got !== null) show() }, { signal: life })
  tabs?.addEventListener("click", (event) => {
    const to = event.target.closest("[data-tab]")
    if (to === null || got === null) return
    tab = to.dataset.tab
    for (const b of tabs.querySelectorAll("[data-tab]")) b.setAttribute("aria-selected", String(b === to))
    show()
  }, { signal: life })
  list?.addEventListener("submit", (event) => { event.target.querySelector("button")?.setAttribute("aria-busy", "true") }, { signal: life })
}`

/** What View as… lists for each group: a new member of it, at their address, with the group's icon (Everyone first). */
export const viewAsGroups = (
  groups: ReadonlyArray<{ readonly name: string; readonly icon?: GroupIcon | null }>,
) => ({
  everyone: { name: "Everyone", email: newMemberEmail(null), glyph: icon("users") },
  groups: groups.map((g) => ({
    name: g.name,
    email: newMemberEmail(g.name),
    glyph: groupGlyph(groupIcon(g)),
  })),
})

/**
 * The band across every page while an admin views the workspace as someone: Viewing as who, and the ways back to the admin's own
 * view: a person's name opens their person page, × stays on this page. A new member's group is a switch to another group.
 */
export const viewAsBand = (as: ViewingAs, form: string, back: string) => {
  const stop = (inner: string) =>
    `<form class="vas" role="status" method="post" action="/admin/view-as/stop"><input type="hidden" name="form" value="${escape(form)}">${inner}<button type="submit" class="btn btn-square btn-on-action" name="return" value="${escape(back)}" aria-label="Back to admin" title="Back to admin">${icon("x")}</button></form>`

  if (as.kind === "person") {
    const name = as.name || as.email

    return stop(
      `<span class="vas-label">Viewing as</span><button type="submit" class="vas-person" name="return" value="/admin/people/${escape(encodeURIComponent(as.email))}" title="Open ${escape(name)}'s page">${avatar(as, true)}<b class="vas-name">${escape(name)}</b></button>`,
    )
  }

  if (as.groups.length === 0)
    return stop(`<span class="vas-label">Viewing as</span><b class="vas-name">a new member</b>`)

  const { everyone, groups } = viewAsGroups(as.groups)
  const all = [everyone, ...groups]
  const current = all.find((g) => g.email === as.email) ?? everyone

  const item = (g: (typeof all)[number]) =>
    `<button type="submit" form="vas-to" name="email" value="${escape(g.email)}" role="menuitemradio" aria-checked="${g === current}" data-name="${escape(g.name.toLowerCase())}">${g.glyph}<span>${escape(g.name)}</span>${g === current ? icon("check") : ""}</button>`

  return `${stop(
    `<span class="vas-label">Viewing as a new member of</span><button type="button" class="vas-switch" popovertarget="vas-groups" aria-haspopup="menu">${current.glyph}<b class="vas-name">${escape(current.name)}</b>${icon("chevron-down")}</button>`,
  )}<form id="vas-to" method="post" action="/admin/view-as" hidden><input type="hidden" name="form" value="${escape(form)}"><input type="hidden" name="return" value="${escape(back)}"></form><div class="vas-menu" id="vas-groups" popover role="menu">${all.length > 8 ? `<label class="vas-find">${icon("search")}<input class="input" type="search" placeholder="Search groups" autocomplete="off" aria-label="Search groups"></label>` : ""}<div class="vas-items">${[current, ...all.filter((g) => g !== current)].map(item).join("")}</div></div><script>{
  const menu = document.getElementById("vas-groups")
  const find = menu.querySelector("input")
  find?.addEventListener("input", () => { const q = find.value.trim().toLowerCase(); for (const b of menu.querySelectorAll("[data-name]")) b.hidden = q !== "" && !b.dataset.name.includes(q) })
  menu.addEventListener("toggle", (event) => { if (event.newState === "open") find?.focus() })
  menu.addEventListener("click", (event) => event.target.closest("[data-name]")?.setAttribute("aria-busy", "true"))
}</script>`
}

const WSL_CSS = `
.wsl.alone { width: 100%; max-width: 1000px; margin: 0 auto; padding: var(--openbelt-space-lg) var(--openbelt-space-xl) var(--openbelt-space-3xl); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--openbelt-space-lg); }
.wsl.alone > main { max-width: 900px; padding-left: 0; padding-right: 0; }
.adm-shell { min-height: 100dvh; background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
.adm-bar { position: sticky; top: 0; z-index: 20; background: var(--openbelt-color-neutral); border-bottom: 1px solid var(--openbelt-color-border); padding-top: env(safe-area-inset-top); }
.adm-bar-in { max-width: 1240px; margin: 0 auto; height: 54px; padding: 0 var(--openbelt-space-xl); display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: var(--openbelt-space-xl); align-items: center; }
.adm-back { flex: none; width: auto; justify-self: start; gap: 8px; padding: 0 var(--openbelt-space-sm); font-weight: 550; }
.adm-bar-col2 { max-width: 900px; width: 100%; display: flex; align-items: center; justify-content: flex-end; }
.adm-crumb { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-weight: 500; white-space: nowrap; }
.wsl.adm-wsl { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: var(--openbelt-space-xl); max-width: 1240px; margin: 0 auto; padding: 0 var(--openbelt-space-xl) var(--openbelt-space-3xl); }
.wsl.adm-wsl > main { max-width: 900px; padding: var(--openbelt-space-lg) 0 var(--openbelt-space-3xl); }
.wsnav { position: sticky; top: 54px; align-self: start; display: grid; gap: 2px; padding-top: var(--openbelt-space-lg); }
.wsnav-label { padding: var(--openbelt-space-xs) var(--openbelt-space-sm) 4px; color: var(--openbelt-color-muted); font: 550 11.5px/1.2 var(--openbelt-font-body); }
.wsnav a { display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 var(--openbelt-space-sm); border-radius: var(--openbelt-radius-sm); color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-decoration: none; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.wsnav a:hover { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.wsnav a:active { transform: translateY(1px); }
.wsnav a[aria-current] { background: var(--openbelt-color-sidebar-selected); color: var(--openbelt-color-primary); }
.wsnav .icon { width: 16px; height: 16px; flex: none; }
.wsnav .avatar { --size: 20px; flex: none; font-size: 9px; }
.wsnav .count { margin-left: auto; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-variant-numeric: tabular-nums; }
.wsnav a[aria-current] .count { color: var(--openbelt-color-primary); }
.wsnav-sep { height: 1px; margin: var(--openbelt-space-sm); background: var(--openbelt-color-border); }
.wsnav-btn { display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 var(--openbelt-space-sm); border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); text-align: left; cursor: pointer; white-space: nowrap; anchor-name: --vas; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.wsnav-btn:hover, .wsnav-btn:has(+ :popover-open) { background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.wsnav-btn:active { transform: translateY(1px); }
@media (max-width: 820px) {
  .wsl.alone { gap: var(--openbelt-space-md); padding: var(--openbelt-space-sm) var(--openbelt-space-md) var(--openbelt-space-2xl); }
  .adm-bar-in { display: flex; justify-content: space-between; gap: 8px; padding: 0 var(--openbelt-space-md); }
  .adm-back { padding: 0 8px 0 4px; margin-left: -4px; }
  .adm-bar-col2 { width: auto; max-width: none; }
  .wsl.adm-wsl { grid-template-columns: minmax(0, 1fr); gap: 0; padding: 0 var(--openbelt-space-md) var(--openbelt-space-2xl); }
  .wsl.adm-wsl > main { padding: var(--openbelt-space-md) 0 var(--openbelt-space-2xl); }
  .wsnav { position: static; display: flex; align-items: center; gap: var(--openbelt-space-2xs); overflow-x: auto; margin: 0 calc(-1 * var(--openbelt-space-md)); padding: var(--openbelt-space-sm) var(--openbelt-space-md); border-bottom: 1px solid var(--openbelt-color-border); scrollbar-width: none; }
  .wsnav-label, .wsnav-sep { display: none; }
  .wsnav a { flex: none; height: var(--openbelt-control-height); border-radius: var(--openbelt-radius-full); }
  .wsnav a .icon, .wsnav a .avatar { display: none; }
  .wsnav .count { margin-left: 0; }
  .wsnav-btn { flex: none; height: var(--openbelt-control-height); border-radius: var(--openbelt-radius-full); background: none; }
  .wsnav-btn .icon { display: none; }
}
.vas-pick { position: fixed; position-anchor: --vas; top: anchor(bottom); left: anchor(left); width: 300px; max-height: min(420px, 70vh); margin: 6px 0 0; padding: var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); box-shadow: 0 12px 32px rgb(0 0 0 / 0.16), 0 0 0 1px var(--openbelt-color-border); overflow: auto; }
.vas-find { position: relative; display: block; margin-bottom: var(--openbelt-space-xs); }
.vas-find .icon { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); width: 16px; height: 16px; color: var(--openbelt-color-muted); }
.vas-find .input { width: 100%; padding-left: 32px; }
.vas-row { display: flex; align-items: center; gap: 10px; width: 100%; height: 48px; padding: 0 var(--openbelt-space-xs); border: 0; border-radius: var(--openbelt-radius-sm); background: none; color: var(--openbelt-color-primary); font: var(--openbelt-type-label); text-align: left; cursor: pointer; }
.vas-row:hover, .vas-row:focus-visible { background: var(--openbelt-color-subtle); }
.vas-row:active { transform: translateY(1px); }
.vas-row[aria-busy="true"] { opacity: 0.6; }
.vas-who { display: grid; min-width: 0; line-height: 1.25; }
.vas-who b, .vas-who small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vas-who small { color: var(--openbelt-color-muted); font: var(--openbelt-type-small); font-weight: 400; }
.vas-note { padding: var(--openbelt-space-xs); color: var(--openbelt-color-muted); }
.vas-top { position: sticky; top: calc(-1 * var(--openbelt-space-xs)); z-index: 1; margin: calc(-1 * var(--openbelt-space-xs)) calc(-1 * var(--openbelt-space-xs)) 0; padding: var(--openbelt-space-xs) var(--openbelt-space-xs) 0; background: var(--openbelt-color-neutral); }
.vas-top:not(:has(> :not([hidden]))) { display: none; }
.vas-tabs { display: flex; gap: 2px; margin-bottom: var(--openbelt-space-xs); padding: 3px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); }
.vas-tabs button { flex: 1; height: 30px; border: 0; border-radius: 6px; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), color var(--openbelt-duration) var(--openbelt-ease); }
.vas-tabs button:hover { color: var(--openbelt-color-primary); }
.vas-tabs button:active { transform: translateY(1px); }
.vas-tabs button[aria-selected="true"] { background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); box-shadow: 0 1px 2px rgb(0 0 0 / 0.12); }
.vas-tabs .n { margin-left: 6px; color: var(--openbelt-color-muted); font: var(--openbelt-type-mono-sm); }
.vas-sec { margin: 0; padding: var(--openbelt-space-xs) var(--openbelt-space-xs) 2px; color: var(--openbelt-color-muted); font: var(--openbelt-type-small); }
.vas-row:not(:has(small)) { height: 44px; }
.vas-who > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--openbelt-type-body-md); }
.vas-tile { display: inline-grid; flex: none; place-items: center; width: 28px; height: 28px; border-radius: var(--openbelt-radius-sm); clip-path: var(--openbelt-squircle-sm); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.vas-tile .icon { width: 15px; height: 15px; }
@media (max-width: 820px) {
  .vas-pick { inset: 112px 12px auto 12px; width: auto; margin: 0; }
}
/* Capsules this page draws itself: squircle where corner-shape isn't drawn (components.css). */
@supports not (corner-shape: squircle) {
  @media (max-width: 820px) {
    :is(.wsnav a, .wsnav-btn):not(:focus-visible) { border-radius: 0; mask: var(--openbelt-squircle-capsule); }
  }
}
`

/** A settings page's address: Agents is anyone's, the rest are under /admin. */
const pagePath = (here: NavPage) => (here === "agents" ? "/agents" : `/admin/${here}`)

const shell = (
  workspace: string,
  top: SettingsTop,
  nav: Nav,
  here: NavPage | "",
  body: string,
  path = here === "" ? null : pagePath(here),
  script = "",
) =>
  frame({
    title: `Settings · ${workspace} · OpenBelt`,
    css: "",
    top,
    workspace,
    nav,
    here: here === "" ? null : PLACE[here],
    body,
    address:
      path === null
        ? ""
        : `if (${path.includes("?") ? "location.pathname + location.search" : "location.pathname"} !== ${JSON.stringify(path)}) history.replaceState(null, "", ${JSON.stringify(path)} + location.hash)`,
    script,
  })

const YOU_CSS = `
.you-list .setting { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--openbelt-space-md); min-height: 56px; }
.you-list .v { color: var(--openbelt-color-muted); text-align: right; overflow-wrap: anywhere; }
.you-list .avatar-wrap .avatar { --size: 40px; font-size: 14px; }
.you-list .gline { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; }
.you-list { margin-top: var(--openbelt-space-lg); }
.you-list:focus { outline: none; }
.you-list .conn > div { display: grid; gap: 2px; }
.you-list .theme-cards-row { display: block; padding-top: 14px; padding-bottom: 16px; }
.theme-cards-head { margin-bottom: 12px; }
.theme-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.theme-card { display: grid; gap: 8px; padding: 8px; border: 1.5px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); font-weight: 500; text-align: left; cursor: pointer; transition: border-color var(--openbelt-duration) var(--openbelt-ease), background-color var(--openbelt-duration) var(--openbelt-ease); }
.theme-card:hover { border-color: var(--openbelt-color-muted); }
.theme-card[aria-pressed="true"] { border-color: var(--openbelt-color-action); background: var(--openbelt-color-neutral); }
.theme-card-preview { position: relative; height: 62px; border-radius: 6px; overflow: hidden; border: 1px solid rgb(128 128 128 / 0.22); display: grid; grid-template-columns: 28% 72%; }
.tc-light { background: #f4f2ee; }
.tc-light .tc-sb { padding: 6px 5px; display: grid; gap: 4px; align-content: start; }
.tc-light .tc-cv { margin: 3px 3px 3px 0; border-radius: 4px; background: #fffefb; padding: 6px; display: grid; gap: 4px; align-content: start; }
.tc-light .tc-bar { height: 5px; border-radius: 3px; background: #dedad2; }
.tc-light .tc-bar.acc { width: 55%; background: #e8590c; }
.tc-light .tc-card { height: 22px; border-radius: 4px; background: #f5f3ef; border: 1px solid #e6e2da; }
.tc-dark { background: #171614; }
.tc-dark .tc-sb { padding: 6px 5px; display: grid; gap: 4px; align-content: start; }
.tc-dark .tc-cv { margin: 3px 3px 3px 0; border-radius: 4px; background: #0c0b0a; padding: 6px; display: grid; gap: 4px; align-content: start; }
.tc-dark .tc-bar { height: 5px; border-radius: 3px; background: #302e2a; }
.tc-dark .tc-bar.acc { width: 55%; background: #ff6b2b; }
.tc-dark .tc-card { height: 22px; border-radius: 4px; background: #181715; border: 1px solid #2b2926; }
.tc-sys { grid-template-columns: 50% 50%; }
.tc-sys-half { display: grid; grid-template-columns: 36% 64%; height: 100%; }
.tc-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.tc-foot .tc-dot { width: 14px; height: 14px; border-radius: 50%; corner-shape: round; border: 1.5px solid var(--openbelt-color-border); display: inline-grid; place-items: center; flex: none; }
.theme-card[aria-pressed="true"] .tc-dot { border-color: var(--openbelt-color-action); background: var(--openbelt-color-action); }
.theme-card[aria-pressed="true"] .tc-dot::after { content: ""; width: 5px; height: 5px; border-radius: 50%; background: var(--openbelt-color-on-action); }
.theme-cards-row [data-theme-status] { display: block; margin-top: 8px; color: var(--openbelt-color-error); }
.theme-cards-row [data-theme-status]:empty { display: none; }
.you-out { margin: var(--openbelt-space-lg) 0 0; }
@media (max-width: 600px) {
  .theme-cards { gap: 8px; }
  .theme-card { padding: 6px; gap: 6px; }
  .theme-card-preview { height: 40px; }
}
`

const APPEARANCE_CARDS = `<div class="setting theme-cards-row"><div class="theme-cards-head"><b>Appearance</b></div><div class="theme-cards" role="group" aria-label="Appearance"><button type="button" class="theme-card" data-theme-choice="system" aria-pressed="false"><span class="theme-card-preview tc-sys" aria-hidden="true"><span class="tc-sys-half tc-light"><span class="tc-sb"><span class="tc-bar acc"></span><span class="tc-bar"></span></span><span class="tc-cv"><span class="tc-bar"></span><span class="tc-card"></span></span></span><span class="tc-sys-half tc-dark"><span class="tc-sb"><span class="tc-bar acc"></span><span class="tc-bar"></span></span><span class="tc-cv"><span class="tc-bar"></span><span class="tc-card"></span></span></span></span><span class="tc-foot"><span>System</span><span class="tc-dot"></span></span></button><button type="button" class="theme-card" data-theme-choice="light" aria-pressed="false"><span class="theme-card-preview tc-light" aria-hidden="true"><span class="tc-sb"><span class="tc-bar acc"></span><span class="tc-bar"></span><span class="tc-bar"></span></span><span class="tc-cv"><span class="tc-bar"></span><span class="tc-card"></span></span></span><span class="tc-foot"><span>Light</span><span class="tc-dot"></span></span></button><button type="button" class="theme-card" data-theme-choice="dark" aria-pressed="false"><span class="theme-card-preview tc-dark" aria-hidden="true"><span class="tc-sb"><span class="tc-bar acc"></span><span class="tc-bar"></span><span class="tc-bar"></span></span><span class="tc-cv"><span class="tc-bar"></span><span class="tc-card"></span></span></span><span class="tc-foot"><span>Dark</span><span class="tc-dot"></span></span></button></div><span class="small" data-theme-status></span></div>`

/** One row of You: a label (and a line under it), and its value on the right. */
const youLine = (label: string, value: string, said = "") =>
  `<div class="setting"><div class="conn"><div><b>${label}</b>${said === "" ? "" : `<span class="small">${said}</span>`}</div></div>${value}</div>`

export type AiSummary = {
  readonly connected: boolean
  readonly chatgptEmail: string | null
  readonly apiKeyConfigured: boolean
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
  readonly notice: string
  readonly error: string
}

const AI_CONNECT_CSS = `
.ai-card { display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-lg); }
.ai-head { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); flex-wrap: wrap; }
.ai-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-sm); }
.ai-card .recipes { margin-top: var(--openbelt-space-xs); }
.ai-card .input { width: 100%; }
`

/**
 * You: your picture (to change), name, email, role, groups, AI provider and appearance in one list, Sign out under it. An admin's groups
 * change on their page in People.
 */
const youList = (
  person: NonNullable<Top["viewer"]>,
  you: You,
  signOut: boolean,
  ai: AiSummary | null,
) => {
  const named = realName(person)

  const groups =
    you.groups.length === 0
      ? `<span class="v">None</span>`
      : you.groups.map((g) => `<span class="gchip">${escape(g)}</span>`).join("")

  const aiRow =
    ai === null
      ? ""
      : youLine(
          "AI",
          `<span class="gline"><span class="v">${
            ai.connected
              ? `ChatGPT (${escape(ai.chatgptEmail ?? "connected")})`
              : ai.apiKeyConfigured
                ? "Server API key"
                : "Not connected"
          }</span><a href="/_ai/connect">${ai.connected ? "Manage" : "Connect"}</a></span>`,
          "Personal ChatGPT account for AI apps",
        )

  const rows = [
    youLine(
      "Picture",
      avatarEdit(
        viewerAvatar(person),
        person.avatar !== null && person.avatar !== undefined,
        you.formToken,
        "/settings",
      ),
    ),
    named === null ? "" : youLine("Name", `<span class="v">${escape(named)}</span>`),
    youLine("Email", `<span class="v">${escape(person.email)}</span>`),
    youLine(
      "Role",
      `<span class="v">${you.role === "admin" ? "Admin" : "Member"}</span>`,
      you.role === "admin" ? "Another admin can change it" : "An admin can change it",
    ),
    youLine(
      "Groups",
      `<span class="gline">${groups}${you.role === "admin" ? `<a href="${escape(personHref(person.email))}">Change</a>` : ""}</span>`,
    ),
    aiRow,
    APPEARANCE_CARDS,
  ].join("")

  return `<section id="you-list" class="you-list" tabindex="-1" aria-label="You"><div class="list">${rows}</div></section>${
    signOut
      ? `<form class="you-out" method="post" action="/signout"><button class="btn btn-secondary" type="submit">${icon("logOut")}Sign out</button></form>`
      : ""
  }`
}

/**
 * Settings (/settings), which Settings in the person menu opens. Signed in, it is You (with visual Appearance cards);
 * signed out, it shows the guest menu card.
 */
export const settingsHomePage = (
  workspace: string,
  top: SettingsTop,
  admin: boolean,
  you: You | null,
  ai: AiSummary | null = null,
) =>
  frame({
    title: `Settings · ${workspace} · OpenBelt`,
    css: YOU_CSS,
    top,
    workspace,
    nav: top.viewer === null || you === null ? "none" : admin ? "admin" : "member",
    here: "you",
    body:
      top.viewer === null || you === null
        ? `<div class="top"><div class="head">${headingHtml("h1", "Settings")}</div></div>${personMenu(null, top.signOut, "you", true)}`
        : `<div class="top"><div class="head">${headingHtml("h1", "You")}</div></div>${youList(top.viewer, you, top.signOut, ai)}`,
    address: "",
    script: "",
  })

/** Personal AI provider settings (/_ai/connect): Sign in with ChatGPT, callback paste fallback, and disconnect. */
export const aiConnectPage = (
  workspace: string,
  top: SettingsTop,
  admin: boolean,
  view: AiConnectView,
) => {
  const banners = [
    view.notice === "" ? "" : noticeHtml(true, `<p>${escape(view.notice)}</p>`),
    view.error === "" ? "" : noticeHtml(false, `<p>${escape(view.error)}</p>`),
  ].join("")

  const cardBody = !view.ok
    ? `<p>Sign in to <b>${escape(workspace)}</b> to connect your ChatGPT account.</p>`
    : view.connected
      ? `<div class="ai-head"><b>ChatGPT</b><span class="state is-success">Connected</span></div>
         <p>Signed in as <b>${escape(view.chatgptEmail ?? "ChatGPT user")}</b>.</p>
         <p><a href="${escape(view.manageUrl)}" target="_blank" rel="noopener">Manage usage in ChatGPT</a></p>
         <div class="ai-actions">
           ${view.returnTo !== "/_ai/connect" ? `<a class="btn btn-primary" href="${escape(view.returnTo)}">Return to app</a>` : ""}
           <button class="btn btn-secondary" type="button" id="disconnect">Disconnect ChatGPT</button>
           <a class="btn btn-ghost" href="/settings">Back to Settings</a>
         </div>`
      : `<div class="ai-head"><b>ChatGPT</b><span class="state">Not connected</span></div>
         <p>Use your own ChatGPT subscription in ${view.app !== "" ? `<b>${escape(view.app)}</b>` : `<b>${escape(workspace)}</b>`}.</p>
         ${view.apiKeyConfigured ? `<p class="small">Server API key fallback is active.</p>` : ""}
         <div class="ai-actions">
           <button class="btn btn-primary" type="button" id="start">Sign in with ChatGPT</button>
           <a class="btn btn-ghost" href="/settings">Back to Settings</a>
         </div>
         <div class="recipes">
           <details class="recipe" id="manual">
             <summary><span>Paste callback URL</span>${icon("chevronDown")}</summary>
             <div>
               <label class="field" for="cbUrl">Redirect URL
                 <input class="input" id="cbUrl" type="url" placeholder="http://127.0.0.1:.../auth/callback?code=...&state=...">
               </label>
               <div class="ai-actions">
                 <button class="btn btn-secondary" type="button" id="finish">Complete sign-in</button>
               </div>
             </div>
           </details>
         </div>`

  const script = `
{
  const host = document.getElementById("ai-status")
  const show = (text, err) => {
    if (!host) return
    const box = document.createElement("div")
    box.className = "notice " + (err ? "notice-error" : "notice-success")
    box.setAttribute("role", "status")
    const wrap = document.createElement("div")
    const p = document.createElement("p")
    p.textContent = text
    wrap.appendChild(p)
    box.appendChild(wrap)
    host.replaceChildren(box)
  }
  document.getElementById("start")?.addEventListener("click", async () => {
    const res = await fetch("/_ai/connect/start?return=" + encodeURIComponent(${JSON.stringify(view.returnTo)}), { method: "POST" })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return show(data.error || "Could not start sign-in", true)
    if (data.loopback && data.loopback.startsWith(location.origin)) {
      location.href = data.authorizeUrl
    } else {
      window.open(data.authorizeUrl, "_blank", "noopener")
      const det = document.getElementById("manual")
      if (det) det.open = true
      show("Opened ChatGPT sign-in in a new tab. After approving, paste the callback URL below.", false)
    }
  })
  document.getElementById("finish")?.addEventListener("click", async () => {
    const input = document.getElementById("cbUrl")
    const val = input && "value" in input ? String(input.value) : ""
    const res = await fetch("/_ai/connect/finish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ callbackUrl: val }) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return show(data.error || "Sign-in failed", true)
    location.href = data.returnTo || "/_ai/connect?notice=ChatGPT+connected"
  })
  document.getElementById("disconnect")?.addEventListener("click", async () => {
    await fetch("/_ai/connect/disconnect", { method: "POST" })
    location.reload()
  })
}`

  return frame({
    title: `AI · ${workspace} · OpenBelt`,
    css: AI_CONNECT_CSS,
    top,
    workspace,
    nav: top.viewer === null || !view.ok ? "none" : admin ? "admin" : "member",
    here: "you",
    body: `<div class="top"><div class="head">${headingHtml("h1", "AI", sub("Personal ChatGPT account for AI apps"))}</div>${banners}<div id="ai-status" aria-live="polite"></div></div><section class="card ai-card">${cardBody}<p class="small">Credentials stay private to your account.</p></section>`,
    address: "",
    script,
  })
}

const mainShell = (
  title: string,
  workspace: string,
  top: SettingsTop,
  nav: Nav,
  body: string,
  path: string,
) =>
  frame({
    title: `${title} · ${workspace} · OpenBelt`,
    css: "",
    top,
    workspace,
    nav,
    here: "connections",
    body,
    address: `if (location.pathname !== ${JSON.stringify(path.split("?")[0])}) history.replaceState(null, "", ${JSON.stringify(path)} + location.hash)`,
    script: `${FIND_SCRIPT}\n${TOOLS_SCRIPT}\n${BROWSE_SCRIPT}`,
  })

const form = (
  action: SettingsAction,
  formToken: string,
  hidden: Readonly<Record<string, string>>,
  inner: string,
  className = "pair",
) =>
  `<form class="${className}" method="post" action="${actionPath(action)}"><input type="hidden" name="form" value="${escape(formToken)}">${Object.entries(
    hidden,
  )
    .map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`)
    .join("")}${inner}</form>`

const DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
})

const MOMENT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
})

const day = (iso: string) => {
  const at = new Date(iso)

  return Number.isNaN(at.getTime()) ? iso : DAY.format(at)
}

const moment = (iso: string) => {
  const at = new Date(iso)

  return Number.isNaN(at.getTime()) ? iso : MOMENT.format(at)
}

const sentence = (text: string) =>
  /^[a-z][a-z']*\s/.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text

const SHORT_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
})

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`

const ago = (iso: string, now = Date.now()) => {
  const at = new Date(iso).getTime()

  if (Number.isNaN(at)) return ""

  const minutes = Math.round((now - at) / 60_000)

  if (minutes < 1) return "just now"

  if (minutes < 60) return plural(minutes, "minute")

  const hours = Math.round(minutes / 60)

  if (hours < 24) return plural(hours, "hour")

  const days = Math.round(hours / 24)

  if (days === 1) return "yesterday"

  return days < 7 ? plural(days, "day") : `on ${SHORT_DAY.format(at)}`
}

const since = (iso: string, now = Date.now()) => {
  const at = new Date(iso).getTime()

  if (Number.isNaN(at)) return ""

  const seconds = Math.max(0, Math.round((now - at) / 1000))

  if (seconds < 45) return "now"

  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m ago`

  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`

  return seconds < 7 * 86_400 ? `${Math.round(seconds / 86_400)}d ago` : SHORT_DAY.format(at)
}

const either = (names: ReadonlyArray<string>) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`

const and = (items: ReadonlyArray<string>) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`

const askAdmins = (admins: ReadonlyArray<string>) =>
  admins.length === 0 ? "an admin" : either(admins)

type Known = { readonly connection: string; readonly provider?: string }

const providerOf = (view: Known) =>
  view.provider === undefined ? undefined : providerById(view.provider)

const makerOf = (view: Known) => {
  const p = providerOf(view)

  return p?.maker ?? p?.name ?? connectionLabel(view.connection)
}

type Stopped = {
  readonly kind: "refused" | "forgotten" | "stopped"
  readonly at: string | null
  readonly whose: "me" | "workspace"
}

const stoppedOf = (view: ConnectionView): Stopped | undefined => {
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

const stoppedSaid = (stopped: Stopped, label: string) => {
  const when = stopped.at === null ? "" : ` ${ago(stopped.at)}`
  const whose = stopped.whose === "workspace" ? "the workspace's" : "your"

  return Match.value(stopped.kind).pipe(
    Match.when("refused", () => `${label} stopped accepting ${whose} sign-in${when}.`),
    Match.when(
      "forgotten",
      () => `${label} no longer recognizes OpenBelt${when}, so ${whose} sign-in stopped working.`,
    ),
    Match.when("stopped", () =>
      stopped.whose === "workspace"
        ? `The workspace's ${label} sign-in stopped working${when}.`
        : `Your ${label} sign-in stopped working${when}.`,
    ),
    Match.exhaustive,
  )
}

const needsAppOf = (view: ConnectionView, admin: boolean) => admin && view.needsApp === true

const scopeWords = (scope: string) =>
  /write|modify|manage|admin|delete|send|compose/i.test(scope)
    ? "write access"
    : /read/i.test(scope)
      ? "read access"
      : "more access"

const PASTE = (label: string) =>
  `<input class="input" type="password" name="token" autocomplete="off" placeholder="Personal access token" aria-label="Your ${escape(label)} token" required><button class="btn btn-primary" type="submit">Save</button>`

const signInForm = (
  action: "connect" | "disconnect",
  label: string,
  formToken: string,
  hidden: Readonly<Record<string, string>>,
  here: string,
  whose: "me" | "workspace",
  again = false,
  says?: string,
) =>
  form(
    action,
    formToken,
    { ...hidden, whose, here },
    action === "connect"
      ? `<button class="btn btn-primary" type="submit" data-connect="${whose}">${icon("plug")}${escape(says ?? (again ? "Connect again" : whose === "workspace" ? `Connect ${label} for the workspace` : `Connect ${label}`))}</button>`
      : `<button class="btn btn-secondary" type="submit" data-disconnect="${whose}">${escape(says ?? (whose === "workspace" ? "Disconnect for the workspace" : "Disconnect"))}</button>`,
    "actions",
  )

const connectButton = (connection: string, words: string) =>
  `<a class="btn btn-primary" href="${escape(connectLink("", connection))}" data-connect="me">${icon("plug")}${escape(words)}</a>`

const offFor = (from: string, label: string) =>
  from.startsWith("group:")
    ? `Off for the ${from.slice("group:".length)} group.`
    : from.startsWith("person:")
      ? `An admin turned ${label} off for you.`
      : `Off for everyone not in a group that has it.`

const connectionState = (
  view: ConnectionView,
  label: string,
  admins: ReadonlyArray<string>,
  admin: boolean,
) => {
  const ask = escape(askAdmins(admins))

  if (view.level === "none")
    return {
      word: "Not given to you",
      tone: "muted" as const,
      about: admin
        ? `Your level on ${escape(label)} is none: see <a href="#who">Who has access</a>.`
        : escape(offFor(view.levelFrom, label)),
    }

  if (view.ownLevel === "none")
    return {
      word: "Off (your choice)",
      tone: "muted" as const,
      about: `You turned it off for yourself: your agents and apps can't use it for you. Your workspace gives you ${GIVES[view.level]}; turn it back on below.`,
    }

  if (view.problem !== undefined)
    return {
      word: "Not working",
      tone: "error" as const,
      about: admin
        ? ""
        : `OpenBelt couldn't reach ${escape(label)} the last time it checked${view.tools.length === 0 ? ", so it has no tools yet" : ", so calls may fail"}. Ask ${ask} to look at it.`,
    }

  const stopped = stoppedOf(view)

  if (stopped !== undefined)
    return {
      word: stopped.whose === "me" || admin ? "Needs you" : "Stopped working",
      tone: "error" as const,
      about: `${escape(stoppedSaid(stopped, label))} ${
        stopped.whose === "me"
          ? `Agents and apps can't use ${escape(label)} as you until you connect it again.`
          : admin
            ? `Agents and apps can't use the workspace's ${escape(label)} until you connect it again.`
            : `Agents and apps can't use the workspace's ${escape(label)} until ${ask} connects it again.`
      }`,
    }

  if (needsAppOf(view, admin))
    return {
      word: "Needs setup",
      tone: "warning" as const,
      about: "",
    }

  const set =
    view.credential === "none" || view.yourToken === "set" || view.workspaceToken === "set"

  if (set && view.tools.length > 0 && view.tools.every((t) => !t.usable))
    return {
      word: "No tools for you",
      tone: "muted" as const,
      about:
        view.level === "read"
          ? `You can use the tools that only read, and none of its ${view.tools.length} do.${admin ? "" : ` Ask ${ask} if you need one.`}`
          : `An admin turned off the tools you could use.${admin ? "" : ` Ask ${ask} if you need one.`}`,
    }

  if (view.credential === "none")
    return {
      word: "Ready",
      tone: "success" as const,
      about: "It takes no sign-in: nothing to set up.",
    }

  if (view.yourToken === "set")
    return {
      word: "Connected",
      tone: "success" as const,
      about:
        view.signIn === "oauth"
          ? `Agents and apps use ${escape(label)} as you. OpenBelt keeps your sign-in fresh.`
          : `Agents and apps use ${escape(label)} as you, with your own token.`,
    }

  if (view.workspaceToken === "set")
    return {
      word: "Ready",
      tone: "success" as const,
      about:
        view.yourToken === "missing"
          ? `Calls use the workspace's account. To use ${escape(label)} as yourself instead, ${view.signIn === "oauth" ? "connect your own" : "paste your own token"}.`
          : "Calls use the workspace's account. Nothing to set up.",
    }

  if (view.yourToken === "missing")
    return {
      word: "Not connected",
      tone: "muted" as const,
      about:
        view.signIn === "oauth"
          ? `Connect to use ${escape(label)} as you: you sign in to ${escape(makerOf(view))} and allow OpenBelt.`
          : `Paste a personal access token to use ${escape(label)} as you.`,
    }

  return {
    word: "Not set up",
    tone: "muted" as const,
    about: admin
      ? `Not connected for the workspace yet. ${view.signIn === "oauth" ? "Connect it once, for everyone." : "Add the workspace's token once, for everyone."}`
      : `Not set up yet. Ask ${ask} to ${view.signIn === "oauth" ? "connect it for the workspace" : "add the workspace's token"}.`,
  }
}

const askFields = (ask: Ask, back: string | null) => {
  const fields = new Map([
    ["connect", ask.connection],
    ["for", ask.app],
  ])

  if (ask.env !== undefined) fields.set("env", ask.env)

  if (back !== null) fields.set("return", back)

  return Object.fromEntries(fields)
}

const askQuery = (ask: Ask, back: string | null) => {
  const query = new URLSearchParams({ connect: ask.connection, app: ask.app })

  if (ask.env !== undefined) query.set("env", ask.env)

  if (back !== null) query.set("return", back)

  return query.toString()
}

const askNeedsToken = (data: AccountData, ask: Asked) => {
  const view = data.connections.find((c) => c.connection === ask.connection)

  return (
    ask.problem === null &&
    !ask.consented &&
    view !== undefined &&
    view.yourToken === "missing" &&
    view.level !== "none"
  )
}

const askedTools = (ask: Asked) =>
  ask.tools.map((t) => t.tool.slice(ask.connection.length + 1)).join(",")

/** One Allow for every account on an app's review page that's connected and not yet allowed: "tools:<connection>" each. */
const allowForm = (
  ask: Asked,
  open: ReadonlyArray<Asked>,
  formToken: string,
  back: string | null,
  cancel: string,
  ready: boolean,
) =>
  form(
    "allow",
    formToken,
    {
      ...askFields(ask, back),
      app: ask.app,
      connection: open.map((a) => a.connection).join(","),
      ...Object.fromEntries(open.map((a) => [`tools:${a.connection}`, askedTools(a)])),
    },
    `${cancel}<button class="btn btn-primary" type="submit"${ready ? "" : " disabled"}>Allow</button>`,
    "actions",
  )

const appName = (app: string) => `<span class="appname">${escape(app)}</span>`

const allowedSaid = (data: AccountData, connection: string, tools: ReadonlyArray<string>) => {
  const listed = data.connections.find((v) => v.connection === connection)?.tools ?? []

  return tools
    .map((t) =>
      t === "*"
        ? "every tool"
        : toolSaid(
            `${connection}.${t}`,
            listed.find((l) => l.tool === `${connection}.${t}`)?.description ?? "",
          ).name,
    )
    .map((said, i) => (i === 0 ? said : said.charAt(0).toLowerCase() + said.slice(1)))
    .join(", ")
}

/** What an app asks to do with one account, a line each. */
const toolLines = (ask: Asked) =>
  `<ul class="asked-tools">${ask.tools
    .map(
      (t) =>
        `<li data-tool="${escape(t.tool)}">${escape(
          t.tool === `${ask.connection}.*`
            ? `Every ${connectionLabel(ask.connection)} tool, including ones added later`
            : toolSaid(t.tool, t.description).name,
        )}</li>`,
    )
    .join("")}</ul>`

/** An app's ask outside its review page: why it can't be asked, that it's allowed, or a link to review it. */
const askCard = (data: AccountData, ask: Asked, back: string | null) => {
  const label = connectionLabel(ask.connection)
  const view = data.connections.find((c) => c.connection === ask.connection)
  const app = appName(ask.app)

  if (ask.problem !== null) {
    return `<section class="card ask" id="ask"><header>${headingHtml("h2", `${app} asked for your ${escape(label)}`, sub(escape(sentence(ask.problem))))}</header>${back === null ? "" : `<div class="actions"><a class="btn btn-secondary" href="${escape(back)}">${icon("arrowLeft")}Back to ${app}</a></div>`}</section>`
  }

  // Once allowed there's nothing to decide: Apps you allowed lists it. Only a way back to the app keeps the card.
  if (ask.consented && back === null && (view === undefined || view.level !== "none")) return ""

  const action =
    view !== undefined && view.level === "none"
      ? `<p class="muted">Your access to ${escape(label)} is off, so ${app} can't use it for you. Ask ${escape(askAdmins(data.admins))} to turn it on.</p>`
      : ask.consented
        ? `<div class="actions"><span class="badge badge-success">${icon("check")}Allowed</span>${back === null ? "" : `<a class="btn btn-primary" href="${escape(back)}">Back to ${app}</a>`}</div>`
        : `<div class="actions"><a class="btn btn-primary" href="${escape(`/connections?${askQuery(ask, back)}`)}">Review</a></div>`

  return `<section class="card ask" id="ask">
<header><h2>${app} wants to use your ${escape(label)}</h2></header>
${toolLines(ask)}
${action}
</section>`
}

/**
 * An app's review page: a row for each account it uses (Connect, Connected, Allowed, or off for you; its tools under it), then one
 * Allow for every connected one. Allow waits until each account it needs is connected. Connect signs in, or opens the token step.
 */
const reviewBody = (
  data: AccountData,
  ask: Asked,
  accounts: ReadonlyArray<Asked>,
  formToken: string,
  back: string | null,
) => {
  const here = `/connections?${askQuery(ask, back)}`
  const viewOf = (name: string) => data.connections.find((v) => v.connection === name)
  const usable = (a: Asked) => (viewOf(a.connection)?.level ?? "none") !== "none"

  const row = (a: Asked) => {
    const view = viewOf(a.connection)
    const label = connectionLabel(a.connection)
    const count = a.tools.length === 1 ? "1 tool" : `${a.tools.length} tools`

    const state =
      view === undefined || view.level === "none"
        ? `<span class="state">Off for you</span>`
        : a.consented
          ? `<span class="state">${icon("check")}Allowed</span>`
          : !askNeedsToken(data, a)
            ? `<span class="state">${icon("check")}Connected</span>`
            : view.signIn === "oauth"
              ? form(
                  "connect",
                  formToken,
                  { ...askFields(a, back), connection: a.connection, whose: "me", here },
                  `<button class="btn btn-secondary" type="submit" data-connect="me">Connect</button>`,
                  "",
                )
              : `<a class="btn btn-secondary" href="${escape(`/connections?${askQuery(a, back)}&step=token`)}" data-connect="token">Connect</a>`

    return `<div class="acct" data-account="${escape(a.connection)}">${markOf(view ?? { connection: a.connection }, label, data.icons[a.connection])}<div class="who"><b>${escape(label)}</b><details><summary>${count}${icon("chevronDown")}</summary>${toolLines(a)}</details></div>${state}</div>`
  }

  const open = accounts.filter((a) => usable(a) && !a.consented)
  const cancel = `<a class="btn btn-secondary" href="${escape(back ?? "/connections")}">Cancel</a>`

  return `<section class="ask bare" id="ask"><div class="accounts">${accounts.map(row).join("")}</div>
${allowForm(
  ask,
  open,
  formToken,
  back,
  cancel,
  open.every((a) => !askNeedsToken(data, a)),
)}</section>`
}

/** Connect's token step for an account that takes only a token: the field alone, then back to the review page. */
const tokenStep = (ask: Asked, formToken: string, back: string | null) =>
  `<section class="ask bare" id="ask">${form(
    "token",
    formToken,
    { ...askFields(ask, back), connection: ask.connection },
    `${PASTE(connectionLabel(ask.connection))}<a class="btn btn-secondary" href="${escape(`/connections?${askQuery(ask, back)}`)}">Cancel</a>`,
  )}</section>`

const madePanel = (made: NonNullable<Notice["made"]>, mcp: string) => {
  if (made.kind === "scim") {
    const base = mcp.replace(/\/mcp$/, "/scim/v2")
    const d = directoryOf(made.label ?? "")

    return `<dialog class="card made overlay sync-made" id="made" data-made="${escape(made.id)}" aria-labelledby="made-title" closedby="none" open>
<header>${dirLogo(d, "sm")}<h2 id="made-title">Sync with ${escape(d.short)}</h2></header>
<p class="small">${d.where}</p>
<div class="field">${d.url}${copyField(base, d.url, "scim-base")}</div>
${d.also.length === 0 ? "" : `<div class="dir-also">${d.also.map(([k, v]) => `<div class="field">${k}<span class="val">${v}</span></div>`).join("")}</div>`}
<div class="field">${d.token}${copyField(made.token, "token", "new-token")}<p class="once">${icon("alert")}You see this token once.</p></div>
<form method="dialog" class="actions"><a class="btn btn-ghost" href="${SYNC_GUIDE}" target="_blank" rel="noopener">${icon("externalLink")}Guide</a><button class="btn btn-primary" type="submit" autofocus>Done</button></form>
</dialog>`
  }

  const install = `curl -fsSL ${mcp.replace(/\/mcp$/, "")}/install | sh -s -- --token "$OPENBELT_TOKEN" -y\nopenbelt app deploy ./my-app`

  const tabs = [
    { id: "cli", name: "CLI", inner: copyField(install, "commands") },
    {
      id: "mcp",
      name: "MCP",
      inner: `<div class="field">Address${copyField(mcp, "MCP address", "mcp-url")}</div><div class="field">Header${copyField(`Authorization: Bearer ${made.token}`, "header")}</div>`,
    },
  ]

  return `<dialog class="card made overlay" id="made" data-made="${escape(made.id)}" aria-labelledby="made-title" closedby="none" open>
<header><div><h2 id="made-title">Token created</h2></div></header>
<div class="field">Token${copyField(made.token, "token", "new-token")}</div>
<div class="made-tabs"><span class="lbl">Use it with</span><div class="seg" role="tablist" aria-label="Use it with">${tabs.map((t, i) => `<button type="button" role="tab" id="made-tab-${t.id}" aria-controls="made-${t.id}" aria-selected="${i === 0}" aria-pressed="${i === 0}" data-made-tab="${t.id}">${t.name}</button>`).join("")}</div>
${tabs.map((t, i) => `<div role="tabpanel" class="made-panel" id="made-${t.id}" aria-labelledby="made-tab-${t.id}"${i === 0 ? "" : " hidden"}>${t.inner}</div>`).join("")}</div>
<form method="dialog" class="actions"><button class="btn btn-primary" type="submit" autofocus>Done</button></form>
</dialog>`
}

const noticeHtml = (ok: boolean, inner: string, id = "") =>
  `<div class="notice ${ok ? "notice-success" : "notice-error"}"${id === "" ? "" : ` id="${id}"`} role="status">${icon(ok ? "check" : "alert")}<div>${inner}</div></div>`

const saidHtml = (notice: Notice | null, mcp: string) =>
  notice === null
    ? ""
    : notice.made === null
      ? noticeHtml(notice.ok, `<p>${escape(sentence(notice.message))}</p>`)
      : madePanel(notice.made, mcp)

const navOf = (data: AccountData): Nav => (data.person.role === "admin" ? "admin" : "member")

const connectionHref = (connection: string, keep: Readonly<Record<string, string>>) => {
  const query = new URLSearchParams(keep).toString()

  return `/connections/${encodeURIComponent(connection)}${query === "" ? "" : `?${query}`}`
}

const fromYou = (from: string) =>
  from.startsWith("group:")
    ? `the ${from.slice("group:".length)} group`
    : from.startsWith("person:")
      ? "an exception an admin set for you"
      : "everyone's level"

const GIVES: Readonly<Record<Level, string>> = {
  all: "every tool",
  read: "the tools that only read",
  none: "nothing",
}

const LEVEL_BUTTON: Readonly<Record<Level, string>> = {
  all: "Read and change",
  read: "Read only",
  none: "Off",
}

const LEVEL_SAID: Readonly<Record<Level, string>> = {
  all: "Read and change",
  read: "Read only",
  none: "Off",
}

const rowLine = (view: ConnectionView) => {
  const chose = view.ownLevel !== "all" && RANK[view.ownLevel] < RANK[view.level]

  return [
    ...(chose ? [`${LEVEL_SAID[view.gets]}, your choice`] : []),
    ...(view.ownOff.length === 0 || view.gets === "none"
      ? []
      : [`${view.ownOff.length} ${view.ownOff.length === 1 ? "tool" : "tools"} off by you`]),
    ...(view.asked === undefined
      ? []
      : [`you asked for ${LEVEL_BUTTON[view.asked].toLowerCase()}`]),
  ].join(" · ")
}

const connectionLink = (
  view: ConnectionView,
  admins: ReadonlyArray<string>,
  admin: boolean,
  keep: Readonly<Record<string, string>>,
  icons: AccountData["icons"],
) => {
  const label = connectionLabel(view.connection)
  const said = connectionState(view, label, admins, admin)
  const { tone } = said
  const word = said.word === "Connected" ? "Ready" : said.word

  return `<a class="crow" href="${escape(connectionHref(view.connection, keep))}" data-connection="${escape(view.connection)}" data-find="${escape(`${label} ${view.connection}`.toLowerCase())}">${markOf(view, label, icons[view.connection])}<span class="name"><b>${escape(label)}</b>${rowLine(view) === "" ? "" : `<small>${escape(rowLine(view))}</small>`}</span>${tone === "success" || word === "Not connected" ? "" : `<span class="state is-${tone}">${escape(word)}</span>`}${icon("chevronRight")}</a>`
}

/**
 * What Connections' Needs you lists for its viewer: each sign-in of theirs that stopped, on a connection they can use, and each app
 * waiting for their accounts. The Connections count beside Settings' list is how many.
 */
export const needsOf = (data: Pick<AccountData, "connections" | "asks">) => ({
  stopped: data.connections.filter((v) => v.level !== "none" && stoppedOf(v)?.whose === "me"),
  apps: Map.groupBy(data.asks, (a) => a.app),
})

/** Which tab of Connections is open; Workspace (admins) carries the workspace's connections. */
export type ConnectionsTab =
  | { readonly kind: "yours" }
  | { readonly kind: "browse" }
  | { readonly kind: "needs" }
  | { readonly kind: "workspace"; readonly data: WorkspaceData }

/** An app that asked for accounts while you used it: its tile and name, what it wants, then Review and Not now (×). */
const needRow = (
  app: string,
  asked: ReadonlyArray<AccountData["asks"][number]>,
  formToken: string,
) => {
  const named = asked.map((a) => a.connection)
  const review = `/connections?${new URLSearchParams({ connect: named[0] ?? "", app }).toString()}`

  const notNow = form(
    "asks/dismiss",
    formToken,
    { connection: named.join(","), app, tab: "needs" },
    `<button class="btn btn-ghost btn-square" type="submit" aria-label="Not now" title="Not now">${icon("x")}</button>`,
    "",
  )

  return `<div class="nrow" data-ask="${escape(app)}">${nameTile(app)}<span class="t"><b>${escape(app)}</b><span>Wants to use your ${escape(and(named.map((n) => connectionLabel(n))))}</span></span><span class="acts"><a class="btn btn-secondary" href="${escape(review)}">Review</a>${notNow}</span></div>`
}

const BROWSE_PAGE = 24

const upper = (html: string) => html.charAt(0).toUpperCase() + html.slice(1)

/** Browse: a card for each connection the workspace doesn't give you: its mark, name, what it holds (aboutOf), and Add. */
const browseGrid = (
  views: ReadonlyArray<ConnectionView>,
  data: AccountData,
  admin: boolean,
  keep: Readonly<Record<string, string>>,
) =>
  `<div class="cgrid" id="browse">${views
    .map((v) => {
      const label = connectionLabel(v.connection)
      const about = aboutOf(v)
      const href = connectionHref(v.connection, keep)
      const action = addAction(v, href, admin, "btn-secondary")

      return `<div class="ccard" data-connection="${escape(v.connection)}" data-find="${escape(`${label} ${v.connection} ${about}`.toLowerCase())}"><div class="ccard-top">${markOf(v, label, data.icons[v.connection])}${action}</div><a class="ccard-name" href="${escape(href)}">${escape(label)}</a>${about === "" ? "" : `<span class="small">${escape(about)}</span>`}</div>`
    })
    .join("")}</div>`

/**
 * Add on a connection you don't have: Requested once you asked. An admin's goes to its page, where they give themselves
 * access; a member's opens the request window (addDialog), or the page without JavaScript.
 */
const addAction = (
  v: ConnectionView,
  href: string,
  admin: boolean,
  kind: "btn-primary" | "btn-secondary",
) => {
  if (v.asked !== undefined) return `<span class="requested">Requested</span>`

  const label = connectionLabel(v.connection)
  const reads = v.tools.filter((t) => t.readOnly)
  const changes = v.tools.filter((t) => !t.readOnly)

  const asks = admin
    ? ""
    : ` data-add data-label="${escape(label)}" data-about="${escape(aboutOf(v))}" data-read="${reads.length === 0 ? "" : upper(doing(reads))}" data-change="${changes.length === 0 ? "" : `Also ${doing(changes)}`}"`

  return `<a class="btn ${kind} add" href="${escape(href)}"${asks}>${icon("plus")}Add</a>`
}

/** A connection's tools for someone who doesn't have it: what reads and what changes, five of each until Show all. */
const toolsOffHtml = (tools: ConnectionView["tools"]) => {
  const reads = tools.filter((t) => t.readOnly)
  const changes = tools.filter((t) => !t.readOnly)
  const each = reads.length > 0 && changes.length > 0 ? 5 : 10

  const group = (title: string, list: typeof tools) =>
    list.length === 0
      ? ""
      : `<div class="tgroup"><h3>${title} <span class="n">${list.length}</span></h3><ul>${list.map((t, i) => `<li${i < each ? "" : " hidden"}>${toolTitle(t)}</li>`).join("")}</ul></div>`

  return `<section id="tools" class="tools-off"><header><h2>Tools</h2></header><div class="tgroups">${group("Read", reads)}${group("Change", changes)}</div>${
    reads.length > each || changes.length > each
      ? `<button class="btn btn-secondary" type="button" data-showall>Show all ${tools.length} tools</button>`
      : ""
  }</section>`
}

/** What Add opens: how much to ask for, and why. BROWSE_SCRIPT fills it from the card or the page. */
const addDialog = (formToken: string, back: Readonly<Record<string, string>>) =>
  `<dialog class="sheet overlay adddlg" id="add" aria-labelledby="add-title">${form(
    "mine/ask",
    formToken,
    { connection: "", ...back },
    `<div class="add-head"><span class="add-mark"></span><div>${headingHtml("h2", "Add", sub(""), { id: "add-title", cls: "small add-about" })}</div></div>
<div class="levels"><label class="level"><input type="radio" name="want" value="read" checked><span><b>Read only</b><span class="small add-read"></span></span></label><label class="level add-all"><input type="radio" name="want" value="all"><span><b>Read and change</b><span class="small add-change"></span></span></label></div>
<textarea class="input" name="note" rows="2" maxlength="${NOTE_MAX}" placeholder="Why do you need it? (optional)" aria-label="Why do you need it? (optional)"></textarea>
<div class="actions"><button type="button" class="btn btn-secondary" data-close>Cancel</button><button type="submit" class="btn btn-primary">Send request</button></div>`,
    "addform",
  )}</dialog>`

const BROWSE_SCRIPT = `{
  const box = document.getElementById("add")
  if (box) {
    const form = box.querySelector("form")
    const set = (sel, text) => { const el = box.querySelector(sel); el.textContent = text; el.hidden = text === "" }
    document.addEventListener("click", (e) => {
      const add = e.target.closest("[data-add]")
      if (!add) return
      e.preventDefault()
      const card = add.closest("[data-connection]")
      form.elements.connection.value = card.dataset.connection
      box.querySelector("#add-title").textContent = "Add " + add.dataset.label
      set(".add-about", add.dataset.about)
      set(".add-read", add.dataset.read)
      set(".add-change", add.dataset.change)
      box.querySelector(".add-all").hidden = add.dataset.change === ""
      form.elements.want.value = "read"
      form.elements.note.value = ""
      box.querySelector(".add-mark").replaceChildren(card.querySelector(".mark").cloneNode(true))
      box.showModal()
    })
    box.querySelector("[data-close]").addEventListener("click", () => box.close())
    box.addEventListener("click", (e) => { if (e.target === box) box.close() })
  }
  const grid = document.getElementById("browse")
  if (grid) {
    // Show more and search fetch the same page with ?shown= or ?q= and take its cards: no second way to draw them.
    let asked = 0
    const load = async (url, append) => {
      const mine = ++asked
      const html = await (await fetch(url, { headers: { accept: "text/html" } })).text()
      if (mine !== asked) return
      const page = new DOMParser().parseFromString(html, "text/html")
      const cards = [...(page.getElementById("browse")?.children ?? [])]
      if (append) grid.append(...cards.slice(grid.children.length))
      else grid.replaceChildren(...cards)
      document.getElementById("browse-foot").replaceWith(page.getElementById("browse-foot"))
      history.replaceState(null, "", url)
    }
    document.addEventListener("click", async (e) => {
      const more = e.target.closest("#more")
      if (!more) return
      e.preventDefault()
      more.setAttribute("aria-busy", "true")
      await load(more.href, true).catch(() => { location.href = more.href })
    })
    const find = document.getElementById("bfind")
    if (find) {
      const url = () => { const u = new URL(find.form.action); for (const [k, v] of new FormData(find.form)) if (v !== "") u.searchParams.set(k, v); return u.href }
      let timer
      find.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => load(url(), false), 200) })
      find.form.addEventListener("submit", (e) => { e.preventDefault(); clearTimeout(timer); load(url(), false) })
      addEventListener("keydown", (e) => {
        if (e.key !== "/" || e.target.closest("input, textarea, select")) return
        e.preventDefault()
        find.focus()
      })
    }
  }
  for (const all of document.querySelectorAll("[data-showall]")) all.addEventListener("click", () => {
    for (const li of all.closest("section").querySelectorAll("li[hidden]")) li.hidden = false
    all.remove()
  })
  const sent = document.querySelector("[data-sent]")
  if (sent) setTimeout(() => { sent.hidden = true }, 4000)
}`

export const connectionsPage = (
  workspace: string,
  origin: string,
  top: SettingsTop,
  data: AccountData,
  formToken: string,
  back: string | null,
  notice: Notice | null,
  connected: string | null = null,
  step: "token" | null = null,
  tab: ConnectionsTab = { kind: "yours" },
  browse: { readonly q: string; readonly shown: number } = { q: "", shown: BROWSE_PAGE },
) => {
  if (connected !== null && data.ask === null)
    return mainShell(
      "Connections",
      workspace,
      top,
      navOf(data),
      `<div class="done"><span class="ok">${icon("check")}</span>${headingHtml("h1", `${escape(connectionLabel(connected))} is connected`, sub("Go back to your agent; you can close this tab."))}<a href="/connections/${encodeURIComponent(connected)}">See its tools</a></div>`,
      "/connections",
    )

  const ask = data.ask
  const asking: Readonly<Record<string, string>> = ask === null ? {} : askFields(ask, back)
  const said = saidHtml(notice, `${origin}/mcp`)
  const viewOf = (name: string) => data.connections.find((v) => v.connection === name)

  const admin = data.person.role === "admin"

  // Your own sign-ins that stopped, then each app waiting for your accounts, unless its review page is the one open.
  const needs = needsOf({
    connections: data.connections,
    asks: data.asks.filter((a) => a.app !== ask?.app),
  })

  const needRows = [
    ...needs.stopped.map((v) => {
      const label = connectionLabel(v.connection)

      return `<div class="nrow" data-reconnect="${escape(v.connection)}">${markOf(v, label, data.icons[v.connection])}<span class="t"><b>${escape(label)}</b><span class="warn">Your sign-in stopped</span></span><span class="acts"><a class="btn btn-secondary" href="${escape(connectLink("", v.connection))}" data-connect="me">Connect again</a></span></div>`
    }),
    ...[...needs.apps].map(([app, its]) => needRow(app, its, formToken)),
  ]

  const sorted = data.connections.toSorted(
    (a, b) =>
      Number(b.problem !== undefined) - Number(a.problem !== undefined) ||
      connectionLabel(a.connection).localeCompare(connectionLabel(b.connection)),
  )

  const given = sorted.filter((v) => v.level !== "none")
  const withheld = sorted.filter((v) => v.level === "none")

  const rows = (views: ReadonlyArray<ConnectionView>) =>
    views.map((v) => connectionLink(v, data.admins, admin, asking, data.icons)).join("")

  // Yours: what the workspace gives you. Workspace (admins): every connection the workspace has. Browse (members): the rest,
  // as cards to add (ask for). Needs you: what waits on you. A tab shows only once it has something.
  const shown: ConnectionsTab["kind"] =
    (tab.kind === "browse" && (admin || withheld.length === 0)) ||
    (tab.kind === "needs" && needRows.length === 0)
      ? "yours"
      : tab.kind

  const browsing = shown === "browse"

  const tabHref = (to: ConnectionsTab["kind"]) => {
    const params = new URLSearchParams(asking)

    if (to !== "yours") params.set("tab", to)

    const query = params.toString()

    return `/connections${query === "" ? "" : `?${query}`}`
  }

  const tabList: ReadonlyArray<readonly [ConnectionsTab["kind"], string, number]> = [
    ["yours", "Yours", given.length],
    ...(admin
      ? [["workspace", "Workspace", data.connections.length] as const]
      : withheld.length === 0
        ? []
        : [["browse", "Browse", withheld.length] as const]),
    ...(needRows.length === 0 ? [] : [["needs", "Needs you", needRows.length] as const]),
  ]

  const tabs =
    tabList.length === 1
      ? ""
      : `<nav class="tabs" aria-label="Connections">${tabList
          .map(
            ([to, text, n]) =>
              `<a href="${escape(tabHref(to))}"${to === shown ? ' aria-current="page"' : ""}>${text} <span class="count">${n}</span></a>`,
          )
          .join("")}</nav>`

  // Browse shows a page at a time; its search runs on the server, so it finds what isn't shown yet.
  const q = browse.q.trim().toLowerCase()

  const matching =
    q === ""
      ? withheld
      : withheld.filter((v) =>
          `${connectionLabel(v.connection)} ${v.connection} ${aboutOf(v)}`
            .toLowerCase()
            .includes(q),
        )

  const many = Math.min(Math.max(browse.shown, BROWSE_PAGE), matching.length)

  const browseHref = (more: number) => {
    const params = new URLSearchParams(asking)

    params.set("tab", "browse")

    if (q !== "") params.set("q", browse.q.trim())

    if (more > BROWSE_PAGE) params.set("shown", String(more))

    return `/connections?${params.toString()}`
  }

  const find = browsing
    ? withheld.length > 8 || q !== ""
      ? `<form class="find" method="get" action="/connections" role="search">${Object.entries(
          asking,
        )
          .map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`)
          .join(
            "",
          )}<input type="hidden" name="tab" value="browse">${icon("search")}<input class="input" id="bfind" name="q" type="search" value="${escape(browse.q)}" placeholder="Search ${withheld.length} connections" autocomplete="off" aria-label="Search connections"></form>`
      : ""
    : shown === "yours" && given.length > 8
      ? `<label class="find">${icon("search")}<input class="input" id="find" type="search" placeholder="Search your ${given.length} connections" autocomplete="off" aria-label="Search connections"></label>`
      : ""

  const browseFoot = `<div id="browse-foot">${
    matching.length === 0
      ? `<div class="empty boxed compact"><b>No connections match</b><p>Try another search.</p><a class="btn btn-secondary" href="${escape(`/connections?${new URLSearchParams({ ...asking, tab: "browse" }).toString()}`)}">Clear search</a></div>`
      : many < matching.length
        ? `<a class="btn btn-secondary showmore" id="more" href="${escape(browseHref(many + BROWSE_PAGE))}">Show more</a>`
        : ""
  }</div>`

  const lists =
    data.connections.length === 0
      ? `<section id="connections" class="empty boxed">${tiles(icon("plug"))}<b>No connections yet</b><p>${admin ? "Add GitHub, Linear or another tool, and your apps and agents can use it." : `Ask ${escape(askAdmins(data.admins))} to add one, like GitHub or Linear.`}</p>${admin ? `<a class="btn btn-primary" href="/admin/connections/add">${icon("plus")}Add a connection</a>` : ""}</section>`
      : `<section id="connections">
${tabs}${find}
${
  tab.kind === "workspace"
    ? workspaceList(tab.data)
    : shown === "needs"
      ? `<div class="list" id="needs">${needRows.join("")}</div>`
      : browsing
        ? `${browseGrid(matching.slice(0, many), data, admin, asking)}${browseFoot}`
        : given.length === 0
          ? ""
          : `<div class="list-of" id="usable"><div class="list">${rows(given)}</div></div>`
}
${noMatch("connections")}
</section>${browsing ? addDialog(formToken, { tab: "browse" }) : ""}`

  // A request sent from Browse says so in a toast, not a notice at the top.
  const sent = browsing && notice !== null && notice.ok && notice.made === null

  // One row per app: the accounts it may use, since the first was allowed; Revoke takes back all of them.
  const consents = `<div class="list">${[...Map.groupBy(data.consents, (c) => c.app)]
    .map(([app, its]) => {
      const named = its.map((c) => c.connection)
      const first = its.map((c) => c.granted).toSorted()[0] ?? ""

      const what = its
        .map((c) => `${connectionLabel(c.connection)}: ${allowedSaid(data, c.connection, c.tools)}`)
        .join("\n")

      return `<div class="row" data-consent="${escape(app)}/${escape(named.join(","))}">${nameTile(app)}<div class="about"><b>${escape(app)}</b><span class="small" title="${escape(what)}">${escape(and(named.map(connectionLabel)))} · since ${escape(day(first))}</span></div><span class="marks">${named.map((n) => markOf(viewOf(n) ?? { connection: n }, connectionLabel(n), data.icons[n])).join("")}</span>${form("revoke", formToken, { ...asking, app, connection: named.join(",") }, `<button class="btn btn-secondary" type="submit">Revoke</button>`, "")}</div>`
    })
    .join("")}</div>`

  const accounts = data.accounts
  const usable = (a: Asked) => (viewOf(a.connection)?.level ?? "none") !== "none"

  const deciding =
    ask !== null && ask.problem === null && accounts.some((a) => usable(a) && !a.consented)

  const tokening =
    step === "token" && ask !== null && ask.problem === null && askNeedsToken(data, ask)

  const markFor = (name: string) =>
    markOf(viewOf(name) ?? { connection: name }, connectionLabel(name), data.icons[name])

  const head =
    ask !== null && tokening
      ? headingHtml(
          "h1",
          `Connect your ${escape(connectionLabel(ask.connection))}`,
          sub(escape(ask.app)),
          { cls: "for" },
        )
      : ask !== null && deciding
        ? headingHtml(
            "h1",
            `Allow this app to use your ${escape(accounts.length === 1 ? connectionLabel(accounts[0]?.connection ?? "") : "accounts")}`,
            sub(escape(ask.env === undefined ? ask.app : `${ask.app}, live and every preview`)),
            { cls: "for" },
          )
        : `<h1>Connections</h1>`

  const body =
    ask !== null && (tokening || deciding)
      ? `<div class="top"><div class="head">${head}</div>${said}
${tokening ? tokenStep(ask, formToken, back) : reviewBody(data, ask, accounts, formToken, back)}</div>`
      : `<div class="top">${
          admin && ask === null && data.connections.length > 0
            ? `<div class="head head-act"><div>${head}</div><div class="actions"><a class="btn btn-primary" href="/admin/connections/add">${icon("plus")}Add a connection</a></div></div>`
            : `<div class="head">${head}</div>`
        }${sent ? "" : said}
${ask === null ? "" : askCard(data, ask, back)}
</div>
${lists}
${shown !== "yours" || data.consents.length === 0 ? "" : `<section id="consents"><header><h2>Allowed apps</h2></header>${consents}</section>`}${sent ? `<aside class="toast toast-status" role="status" data-sent>${icon("circleCheck").replace('class="icon"', 'class="toast-icon"')}<span class="toast-title">Request sent</span></aside>` : ""}`

  const address =
    ask === null
      ? shown === "yours"
        ? "/connections"
        : `/connections?tab=${shown}`
      : `/connections?${askQuery(ask, back)}${tokening ? "&step=token" : ""}`

  // Up to three accounts' marks by the app's tile, then how many more.
  const marks = (named: ReadonlyArray<string>) =>
    named.length === 1
      ? markFor(named[0] ?? "")
      : `<span class="stack">${named.slice(0, 3).map(markFor).join("")}${named.length > 3 ? `<span class="more">+${named.length - 3}</span>` : ""}</span>`

  return ask !== null && (tokening || deciding)
    ? decisionPage(
        tokening ? `Connect ${connectionLabel(ask.connection)}` : `Allow ${ask.app}`,
        body,
        address,
        pairHtml(
          nameTile(ask.app),
          marks(tokening ? [ask.connection] : accounts.map((a) => a.connection)),
        ),
      )
    : mainShell("Connections", workspace, top, navOf(data), body, address)
}

/** What tools let you do, as one phrase: "see your profile and your pull requests" (a shared verb said once). */
const doing = (
  tools: ReadonlyArray<{ readonly tool: string; readonly description: string }>,
  wrap = (t: string, html: string) => html,
) => {
  const names = tools.map((t) =>
    toolSaid(t.tool, t.description).name.replace(/^./, (c) => c.toLowerCase()),
  )

  const verb = names[0]?.split(" ")[0] ?? ""
  const shared = names.length > 1 && names.every((n) => n.split(" ")[0] === verb)

  return `${shared ? `${verb} ` : ""}${and(names.map((n, i) => wrap(tools[i]?.tool ?? "", escape(shared ? n.slice(verb.length + 1) : n))))}`
}

const toolTitle = (t: ConnectionView["tools"][number]) =>
  `<span class="tname" title="${escape(t.tool)}">${escape(toolSaid(t.tool, t.description).name)}</span>`

/** One of the Tools filters: All, Reads, Changes, Off, with how many each shows. */
const toolChip = (show: string, label: string, count: number) =>
  `<button type="button" data-show="${show}" aria-pressed="${show === "all"}">${label}<span class="tn">${count}</span></button>`

/** Past this many tools, a connection's list gets a search and Reads / Changes / Off filters. */
const TOOLS_FILTERED = 8

/**
 * A connection's Tools: for a long list, a search and filters, then a row per tool with its switch (TOOLS_SCRIPT filters
 * them in the page).
 */
const toolsHtml = (
  tools: ReadonlyArray<{ readonly readOnly: boolean }>,
  on: number,
  rows: string,
) => {
  const n = tools.length
  const reads = tools.filter((t) => t.readOnly).length
  const off = n - on

  const bar =
    n <= TOOLS_FILTERED
      ? ""
      : `<div class="tbar"><label class="find">${icon("search")}<input class="input" id="tool-find" type="search" placeholder="Find a tool" autocomplete="off" aria-label="Find a tool"></label><div class="chips" role="group" aria-label="Show">${toolChip("all", "All", n)}${reads === 0 || reads === n ? "" : `${toolChip("read", "Reads", reads)}${toolChip("change", "Changes", n - reads)}`}${off === 0 ? "" : toolChip("off", "Off", off)}</div></div>`

  return `<section id="tools"><header><h2>Tools</h2></header>${bar}<div class="list trows">${rows}</div><p class="muted" id="tools-none" hidden>No tool matches.</p></section>`
}

/** A row to give a group or a person a level of their own on a connection. */
const addWhoRow = (who: WhoHas, keep: Readonly<Record<string, string>>, formToken: string) =>
  who.unset.groups.length === 0 && who.unset.people.length === 0
    ? ""
    : `<tr class="add"><td colspan="2">${form(
        "access",
        formToken,
        keep,
        `<input type="hidden" name="level" value="read"><span class="select"><select class="input" name="who" aria-label="Add a group or person" required data-save><option value="">Add a group or person</option>${
          who.unset.groups.length === 0
            ? ""
            : `<optgroup label="Groups">${who.unset.groups.map((g) => `<option value="group:${escape(g)}">${escape(g)}</option>`).join("")}</optgroup>`
        }<optgroup label="People">${who.unset.people.map((p) => `<option value="person:${escape(p.email)}">${escape(p.name.trim() === "" ? p.email : p.name)}</option>`).join("")}</optgroup></select>${icon("chevronDown")}</span><button class="btn btn-secondary save" type="submit">Add</button>`,
        "add-who",
      )}</td></tr>`

const whoGlyph = (key: string) => (key === "everyone" ? icon("building") : icon("user"))

/** Who has access, for admins on a connection's page: each row's level changes right there. */
const whoHasHtml = (
  who: WhoHas | undefined,
  connection: string,
  formToken: string,
  you: string,
) => {
  if (who === undefined) return ""

  const label = connectionLabel(connection)
  const keep = { back: "connection", c: connection, connection }

  // A person shows their tinted initials, as on People; everyone and a group, their icon.
  const row = (
    key: string,
    name: string,
    through: string,
    select: string,
    mark = `<span class="subj-icon" aria-hidden="true">${whoGlyph(key)}</span>`,
  ) =>
    `<tr data-who="${escape(key)}"><td><span class="subj">${mark}<span><b>${name}</b><span class="small">${through}</span></span></span></td><td>${form("access", formToken, { ...keep, who: key }, select, "")}</td></tr>`

  return `<section id="who"><header><h2>Who has access</h2></header><div class="scroll"><table><tbody>${row("everyone", "Everyone", "workspace default", levelSelect(`Everyone on ${label}`, who.everyone, null))}${you}${who.groups
    .map((g) =>
      row(
        `group:${g.name}`,
        `<a href="/admin/groups/${escape(g.name)}">${escape(g.name)}</a>`,
        `group of ${g.members}`,
        levelSelect(`${g.name} on ${label}`, g.level, "Workspace default"),
        `<span class="subj-icon" aria-hidden="true">${groupGlyph(groupIcon(g))}</span>`,
      ),
    )
    .join("")}${who.people
    .map((p) =>
      row(
        `person:${p.email}`,
        escape(p.name.trim() === "" ? p.email : p.name),
        "exception",
        levelSelect(`${p.email} on ${label}`, p.level, "No exception"),
        avatar(p),
      ),
    )
    .join("")}${addWhoRow(who, keep, formToken)}</tbody></table></div></section>`
}

/** One use of a connection, for its page's Recent uses. */
export type RecentUse = {
  readonly at: string
  readonly person: string
  readonly tool: string
  readonly app: string
  readonly outcome: string
}

/** A connection's last few uses (admins see them, as on Activity), and the way to all of them there. */
const recentHtml = (view: ConnectionView, recent: ReadonlyArray<RecentUse>) =>
  recent.length === 0
    ? ""
    : `<section id="recent"><header class="sect"><h2>Recent uses</h2><a href="/admin/events?${new URLSearchParams({ source: "connections", q: `${view.connection}.` }).toString()}">All in Activity</a></header><div class="list">${recent
        .map(
          (u) =>
            `<div class="row">${avatar({ name: "", email: u.person }, true)}<div class="about"><b>${escape(u.person)}</b><span class="small">${escape(toolSaid(`${view.connection}.${u.tool}`, view.tools.find((t) => t.tool === `${view.connection}.${u.tool}`)?.description ?? "").name)}${u.app === "" ? "" : ` · ${escape(u.app)}`} · ${escape(ago(u.at))}</span></div>${u.outcome === "ok" ? "" : `<span class="badge badge-error">${escape(u.outcome === "refused" ? "Refused" : "Failed")}</span>`}</div>`,
        )
        .join("")}</div></section>`

export const connectionPage = (
  workspace: string,
  origin: string,
  top: SettingsTop,
  data: AccountData,
  view: ConnectionView,
  formToken: string,
  back: string | null,
  notice: Notice | null,
  scope: string | null = null,
  recent: ReadonlyArray<RecentUse> = [],
) => {
  const ask = data.ask
  const keep: Readonly<Record<string, string>> = ask === null ? {} : askFields(ask, back)
  const label = connectionLabel(view.connection)
  const admin = data.person.role === "admin"
  const state = connectionState(view, label, data.admins, admin)
  const { word, tone } = state

  // Beside a healthy status: who added the connection and when (a sign-in says whose account); otherwise what to do about
  // it.
  const added = data.added[view.connection]

  const addedSaid =
    added === undefined ? "" : `Added by ${escape(added.by)} · ${escape(day(added.at))}`

  const about =
    word === "Connected" && view.signIn === "oauth"
      ? `as ${escape(data.person.email)}`
      : word === "Connected" || (word === "Ready" && view.credential === "none")
        ? addedSaid
        : state.about

  const hidden = { ...keep, c: view.connection, connection: view.connection }

  const picked: Level =
    view.ownLevel === "all"
      ? view.level
      : RANK[view.ownLevel] < RANK[view.level]
        ? view.ownLevel
        : view.level

  const option = (level: Level) => {
    const above = RANK[level] > RANK[view.level]

    return `<button class="btn btn-ghost" type="submit" name="level" value="${level}" aria-pressed="${picked === level}"${above ? ` disabled title="Above your workspace's limit, which its admins set"` : ""}>${above ? icon("lock") : ""}${LEVEL_BUTTON[level]}</button>`
  }

  const from = fromYou(view.levelFrom)
  const chose = view.ownLevel !== "all" && RANK[view.ownLevel] < RANK[view.level]

  const sayLevel =
    view.level === "none"
      ? `Your workspace gives you nothing on ${escape(label)}, from ${escape(from)}.${view.ownLevel === "all" ? "" : ` Your own choice (${LEVEL_BUTTON[view.ownLevel].toLowerCase()}) is kept for when it does.`}`
      : chose
        ? `You chose ${LEVEL_BUTTON[view.ownLevel].toLowerCase()}. Your workspace gives you ${GIVES[view.level]}, from ${escape(from)}.`
        : view.levelFrom.startsWith("group:")
          ? `The ${escape(view.levelFrom.slice("group:".length))} group gives you ${LEVEL_SAID[view.level].toLowerCase()}.`
          : view.levelFrom.startsWith("person:")
            ? `An exception gives you ${LEVEL_SAID[view.level].toLowerCase()}.`
            : ""

  const more: Level = view.level === "none" ? "read" : "all"

  const asking =
    view.level === "all"
      ? ""
      : admin
        ? ""
        : view.asked !== undefined
          ? `<div class="asked">${noticeHtml(true, `<p>You asked for ${LEVEL_BUTTON[view.asked].toLowerCase()}.</p>`)}${form("mine/unask", formToken, hidden, `<button class="btn btn-ghost" type="submit">Take back the ask</button>`, "")}</div>`
          : form(
              "mine/ask",
              formToken,
              { ...hidden, want: more },
              `<input class="input" name="note" maxlength="${NOTE_MAX}" autocomplete="off" placeholder="Reason (optional)" aria-label="Reason (optional)"><div class="actions"><button class="btn ${view.level === "none" ? "btn-primary" : "btn-secondary"}" type="submit">Ask for ${LEVEL_BUTTON[more].toLowerCase()}</button></div>`,
              "askform",
            )

  const use =
    view.level === "none"
      ? `<section id="use">${asking}</section>`
      : `<section id="use"><header>${headingHtml("h2", "Your access")}</header>
${form("mine/level", formToken, hidden, `${option("all")}${option("read")}${option("none")}`, "lvpick")}
<p class="small" id="level-said"${sayLevel === "" ? " hidden" : ""}>${sayLevel}</p>
${asking}</section>`

  const toolName = (t: ConnectionView["tools"][number]) => t.tool.slice(view.connection.length + 1)

  const toolRow = (t: ConnectionView["tools"][number]) => {
    const name = toolName(t)
    const mine = view.ownOff.includes(name)
    const gets = view.gets

    const locked = t.disabled
      ? "Off for everyone: an admin turned it off"
      : view.level === "none"
        ? "Your workspace hasn't given you this"
        : gets === "none"
          ? "Off: you turned this connection off"
          : gets === "read" && !t.readOnly
            ? view.level === "read"
              ? "Changes things: needs All, above your workspace's limit"
              : "Changes things: you chose read only"
            : undefined

    const on = locked === undefined && !mine

    // Reading is the norm: a row says Changes, and why it's locked or off, and nothing for a tool that only reads.
    const what = locked ?? (mine ? "You turned it off" : t.readOnly ? "" : "Changes")

    const toggle = form(
      "mine/tool",
      formToken,
      { ...hidden, tool: name, on: on ? "false" : "true" },
      `<button class="switch" type="submit" role="switch" aria-checked="${on}" aria-label="${escape(toolSaid(t.tool, t.description).name)} for you"${locked === undefined ? "" : " disabled"}></button>`,
      "",
    )

    const find = `${name} ${toolSaid(t.tool, t.description).name}`.toLowerCase()

    return `<div class="trow${locked === undefined ? "" : " locked"}" data-tool="${escape(name)}" data-kind="${t.readOnly ? "read" : "change"}" data-on="${on}" data-find="${escape(find)}"><div class="about">${toolTitle(t)}${what === "" ? "" : `<span class="small">${locked === undefined ? "" : icon("lock")}${escape(what)}</span>`}</div>${toggle}</div>`
  }

  const onFor = (t: ConnectionView["tools"][number]) =>
    !t.disabled &&
    view.level !== "none" &&
    view.gets !== "none" &&
    !(view.gets === "read" && !t.readOnly) &&
    !view.ownOff.includes(toolName(t))

  const reads = view.tools.filter((t) => t.readOnly && !t.disabled)

  const gives =
    reads.length === 0
      ? `<p class="muted">None of its tools only read yet.</p>`
      : `<p>Read only lets you ${doing(reads)}.</p>`

  const tools =
    view.tools.length === 0
      ? `<section id="tools"><header><h2>Tools</h2></header><div class="empty-row">${view.problem !== undefined ? `Its tools show here once ${escape(label)} answers again.` : view.signIn === "oauth" ? "Its tools show here once someone connects it." : "No tools yet"}</div></section>`
      : view.level === "none"
        ? ""
        : toolsHtml(view.tools, view.tools.filter(onFor).length, view.tools.map(toolRow).join(""))

  const here = connectionHref(view.connection, keep)

  // A member looking at a connection they don't have: what it does, its tools, and Add, as on Browse.
  const browsing = view.level === "none" && !admin && view.tools.length > 0
  const sent = browsing && notice !== null && notice.ok && notice.made === null
  const p = providerOf(view)
  const maker = makerOf(view)
  const stopped = stoppedOf(view)
  const asked = ask !== null && ask.connection === view.connection

  const lacking = scope ?? (view.scopes?.missing.length ? view.scopes.missing.join(" ") : null)

  const lackingCard =
    lacking === null || view.signIn !== "oauth" || view.yourToken !== "set"
      ? ""
      : `<div class="card lack" data-lacking="${escape(lacking)}">${icon("alert")}<div><p><b>${escape(
          scope === null
            ? maker === label
              ? `${maker} didn't grant everything OpenBelt asked for.`
              : `You didn't allow ${label} on ${maker}'s screen.`
            : `${maker} didn't grant ${scopeWords(scope)}, which a tool needs.`,
        )}</b> Tools that need it are refused until you connect again and allow it.</p>${signInForm(
          "connect",
          label,
          formToken,
          { ...hidden, scope: lacking },
          here,
          "me",
          true,
          `Connect again and allow ${scope === null && maker !== label ? label : "it"}`,
        )}${
          admin
            ? `<details class="names"><summary>Details for admins</summary><p class="small">Missing: ${lacking
                .split(" ")
                .map((x) => `<code>${escape(x)}</code>`)
                .join(
                  ", ",
                )}${view.scopes?.granted === undefined ? "" : `. Granted: ${view.scopes.granted.map((x) => `<code>${escape(x)}</code>`).join(", ")}`}</p></details>`
            : ""
        }</div></div>`

  const refusedSignIn = view.problem !== undefined && /HTTP 40[13]/.test(view.problem)

  const problemCard =
    view.problem === undefined || !admin
      ? ""
      : `<div class="card lack" id="problem">${icon("alert")}<div><p><b>${refusedSignIn ? (view.signIn === "oauth" ? `Reconnect ${escape(label)}` : `${escape(label)} needs a new token`) : `${escape(label)} isn't answering`}</b></p><p>${
          refusedSignIn
            ? view.signIn === "oauth"
              ? `Its sign-in expired or was revoked. Disconnect it above and connect it again.`
              : `${escape(label)} refused the token OpenBelt has. Ask your agent to update the ${escape(label)} connection with a new one.</p><p><button class="btn btn-secondary" type="button" data-copy="Update the ${escape(label)} connection in OpenBelt with a new token: ${escape(label)} refuses the one it has.">${icon("copy")}Copy request for your agent</button>`
            : `Check that the server is up and its address is right, or ask whoever runs it.`
        }</p><details class="names"><summary>Technical details</summary><p class="small">${escape(sentence(view.problem.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z?:\s*/, "")))}</p></details></div></div>`

  const needsApp = needsAppOf(view, admin)

  const action = browsing
    ? view.asked === undefined
      ? addAction(view, here, false, "btn-primary")
      : `<div class="asked-act"><span class="requested">Requested</span>${form("mine/unask", formToken, hidden, `<button class="btn btn-ghost" type="submit">Take back</button>`, "")}</div>`
    : view.level === "none" || asked || lacking !== null
      ? ""
      : needsApp
        ? ""
        : view.signIn === "oauth" &&
            view.yourToken !== "not used" &&
            (view.yourToken === "missing" || stopped?.whose === "me")
          ? connectButton(view.connection, stopped === undefined ? "Connect" : "Connect again")
          : view.signIn === "oauth" &&
              admin &&
              view.workspaceToken !== "not used" &&
              (view.workspaceToken === "missing" || stopped?.whose === "workspace")
            ? signInForm(
                "connect",
                label,
                formToken,
                hidden,
                here,
                "workspace",
                stopped !== undefined,
                stopped === undefined
                  ? "Connect for the workspace"
                  : "Connect again for the workspace",
              )
            : view.signIn !== "oauth" && view.yourToken === "missing"
              ? `<a class="btn btn-primary" href="#token">Paste your token</a>`
              : ""

  const token =
    view.yourToken === "not used" || view.level === "none" || view.signIn === "oauth"
      ? ""
      : view.yourToken === "set"
        ? `<div class="row"><div class="about"><b>Your token</b></div>${form(
            "token/clear",
            formToken,
            hidden,
            `<button class="btn btn-secondary" type="submit">Remove your token</button>`,
            "actions",
          )}</div>`
        : `<div class="field">Your token${form("token", formToken, hidden, PASTE(label))}<span class="small">Paste it here, never into a chat with an agent.</span></div>`

  const account =
    token === ""
      ? ""
      : `<section id="token"><header>${headingHtml("h2", "Runs with", view.credential === "both" ? sub("Your own account, or the workspace's while you have none.") : null)}</header>${token}</section>`

  // A sign-in's accounts, under the name: whose account calls run as, and the button that disconnects it.
  const yourSignIn =
    view.signIn !== "oauth" || view.yourToken !== "set" || view.level === "none"
      ? ""
      : `<div class="row"><span class="state is-success" aria-hidden="true"></span><div class="about"><b>Connected as ${escape(data.person.email)}</b></div>${signInForm("disconnect", label, formToken, hidden, here, "me")}</div>`

  const workspaceSignIn =
    view.signIn !== "oauth" || view.workspaceToken === "not used" || !admin
      ? ""
      : view.workspaceToken === "set"
        ? `<div class="row"><span class="state is-success" aria-hidden="true"></span><div class="about"><b>Connected for the workspace</b>${view.credential === "both" ? `<span class="small">Used while you have none</span>` : ""}</div>${signInForm("disconnect", label, formToken, hidden, here, "workspace", false, "Disconnect")}</div>`
        : `<div class="row"><span class="state is-muted" aria-hidden="true"></span><div class="about"><b>Not connected for the workspace</b></div>${signInForm("connect", label, formToken, hidden, here, "workspace", false, "Connect for the workspace")}</div>`

  const signIns =
    yourSignIn === "" && workspaceSignIn === ""
      ? ""
      : `<div class="list" id="signins">${yourSignIn}${workspaceSignIn}</div>`

  const app =
    !admin || p?.signIn !== "oauth" || p.registration.kind !== "admin"
      ? ""
      : needsApp
        ? `<div id="setup">${clientForm(formToken, view.connection, appSteps(origin, p, clientFields("")), "setup")}</div>`
        : `<section id="setup"><button class="app-row" type="button" data-open="app-keys">${icon("key")}<b>${escape(maker)} OAuth app</b><span class="small">Replace keys</span>${icon("chevronRight")}</button></section>
<dialog class="card made overlay" id="app-keys" aria-labelledby="app-keys-title"><header><h2 id="app-keys-title">Replace ${escape(maker)}'s keys</h2></header>${form(
            "connections/client",
            formToken,
            { connection: view.connection, c: view.connection },
            `<div class="field">Callback URL${copyField(callbackOf(origin, registrationOf(p.issuer)), "the callback URL")}</div><div class="keys">${clientFields("").replace('name="clientId"', 'name="clientId" autofocus')}</div><div class="actions"><button class="btn btn-ghost" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit">Save</button></div>`,
            "clientform",
          )}</dialog>`

  const uploaded = data.icons[view.connection]
  const tile = markOf(view, label, uploaded)
  const iconFields = `<input type="hidden" name="form" value="${escape(formToken)}"><input type="hidden" name="connection" value="${escape(view.connection)}"><input type="hidden" name="c" value="${escape(view.connection)}">`

  const reset =
    uploaded === undefined
      ? ""
      : `<button class="reset" type="submit" form="icon-reset" title="Reset icon" aria-label="Reset ${escape(label)}'s icon">${icon("x")}</button><form id="icon-reset" method="post" action="/admin/connections/icon/clear" hidden>${iconFields}</form>`

  const heading = !admin
    ? tile
    : `<span class="mark-wrap"><form class="iconform" method="post" action="/admin/connections/icon" enctype="multipart/form-data">${iconFields}<label class="mark-edit" title="Change icon">${tile}<span class="edit">${icon("pencil")}</span><input type="file" name="icon" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/x-icon,.ico" aria-label="Change ${escape(label)}'s icon" data-save></label></form>${reset}</span>`

  const allowed = data.consents.filter((c) => c.connection === view.connection)

  const apps =
    allowed.length === 0 || view.level === "none"
      ? ""
      : `<section id="allowed"><header><h2>Allowed apps</h2></header><div class="list">${allowed.map((c) => `<div class="row"><div class="about"><b title="${escape(allowedSaid(data, c.connection, c.tools))}, since ${escape(day(c.granted))}">${escape(c.app)}</b></div>${form("revoke", formToken, { ...hidden, app: c.app }, `<button class="btn btn-secondary" type="submit">Revoke</button>`, "")}</div>`).join("")}</div></section>`

  // An admin's page leads with Who has access, and their own level is its You row.
  const folded = data.whoHas[view.connection] !== undefined && view.level !== "none"

  const youOptions = (["none", "read", "all"] as const).flatMap((l) =>
    RANK[l] <= RANK[view.level]
      ? [`<option value="${l}"${picked === l ? " selected" : ""}>${LEVEL_SAID[l]}</option>`]
      : [],
  )

  const youRow = `<tr data-who="you"><td><span class="subj">${avatar(data.person)}<span><b>You</b></span></span></td><td>${form(
    "mine/level",
    formToken,
    hidden,
    `<span class="select"><select class="input" name="level" aria-label="Your access to ${escape(label)}" data-save>${youOptions.join("")}</select>${icon("chevronDown")}</span><button class="btn btn-secondary save" type="submit">Save</button>`,
    "",
  )}</td></tr>`

  // Connected with its sign-ins listed under the name: they already say so.
  const quiet = word === "Connected" && signIns !== ""

  // An admin removes the connection from its header; the dialog says what goes with it.
  const removable = admin && !browsing
  const uses = data.whoHas[view.connection]?.uses

  const removeButton = removable
    ? `<button class="btn btn-secondary btn-danger" type="button" data-open="remove">${icon("trash")}Remove</button>`
    : ""

  const acts = `${action}${removeButton}`

  const losses = [
    ...(uses === undefined
      ? []
      : [
          uses.people === 0
            ? "Nobody is signed in"
            : `${uses.people} ${uses.people === 1 ? "person is" : "people are"} signed in`,
          ...(uses.workspace ? ["The workspace's account is signed in"] : []),
          uses.apps === 0
            ? "No apps use it"
            : `${uses.apps} ${uses.apps === 1 ? "app uses" : "apps use"} it`,
        ]),
    "Agents lose its tools right away",
  ]

  const removeDialog = removable
    ? `<dialog class="confirm overlay" id="remove" aria-labelledby="remove-title"><h2 id="remove-title">Remove ${escape(label)}?</h2><ul>${losses.map((l) => `<li>${escape(l)}</li>`).join("")}</ul>${form(
        "connections/remove",
        formToken,
        { connection: view.connection },
        `<button type="button" class="btn btn-secondary" data-close>Cancel</button><button type="submit" class="btn btn-delete"><span class="spin"></span>${icon("trash")}Remove</button>`,
        "btns",
      )}</dialog>`
    : ""

  const body = `<div class="top">${crumbs([
    ["Connections", "/connections"],
    [label, null],
  ])}
<div class="head head-act" id="detail" data-connection="${escape(view.connection)}"><div>${headingHtml("h1", `${heading}${escape(label)}${quiet || view.level === "none" ? "" : `<span class="state is-${tone}">${escape(word)}</span>`}`, quiet ? null : browsing && aboutOf(view) !== "" ? sub(escape(aboutOf(view))) : about === "" ? null : sub(about), { cls: "said" })}</div>${acts === "" ? "" : `<div class="act">${acts}</div>`}</div>${signIns}${sent ? "" : saidHtml(notice, `${origin}/mcp`)}
${problemCard}${lackingCard}
${asked ? askCard(data, ask, back) : ""}</div>
${
  needsApp
    ? app
    : `${whoHasHtml(data.whoHas[view.connection], view.connection, formToken, folded ? youRow : "")}
${
  browsing
    ? `${toolsOffHtml(view.tools)}${addDialog(formToken, { c: view.connection })}${sent ? `<aside class="toast toast-status" role="status" data-sent>${icon("circleCheck").replace('class="icon"', 'class="toast-icon"')}<span class="toast-title">${view.asked === undefined ? "Request taken back" : "Request sent"}</span></aside>` : ""}`
    : view.level === "none"
      ? use.replace(
          '<section id="use">',
          `<section id="use" class="offpanel"><header><h2>${icon("lock")}Get access</h2></header>${gives}`,
        )
      : folded
        ? tools
        : `${use}
${tools}`
}
${recentHtml(view, recent)}
${account}
${apps}
${app}`
}${removeDialog}`

  return mainShell(label, workspace, top, navOf(data), body, connectionHref(view.connection, keep))
}

const appSteps = (
  origin: string,
  p: Extract<Provider, { readonly signIn: "oauth" }>,
  fields: string,
) => {
  const maker = p.maker ?? p.name
  const agentDocs = p.api === undefined ? AGENT_CLIENT_DOCS.get(p.issuer) : undefined

  return `<ol class="steps">
<li><span>Make an OAuth app at ${escape(maker)}.</span><a class="btn btn-secondary" href="${escape(p.registration.kind === "admin" ? p.registration.registerAt : p.docs)}" target="_blank" rel="noopener noreferrer">Open ${escape(maker)}'s app settings${icon("externalLink")}</a></li>
<li><div class="field">Callback URL${copyField(callbackOf(origin, registrationOf(p.issuer)), "the callback URL")}</div></li>
<li><span>Paste its client ID and secret.</span><div class="keys">${fields}</div></li>
</ol>${
    agentDocs === undefined
      ? ""
      : `<p class="small">Personal Mode for one account; <a href="${escape(agentDocs)}" target="_blank" rel="noopener noreferrer">team setup</a>.</p>`
  }`
}

const clientFields = (clientId: string) =>
  `<label class="field">Client ID<input class="input" name="clientId" autocomplete="off" spellcheck="false" value="${escape(clientId)}"></label>
<label class="field">Client secret<input class="input" name="secret" type="password" autocomplete="off"></label>`

const clientForm = (formToken: string, connection: string, steps: string, className: string) =>
  form(
    "connections/client",
    formToken,
    { connection, c: connection },
    `${steps}<div class="actions"><button class="btn btn-primary" type="submit">Save</button></div>`,
    className,
  )

const AGENT_CLIENT_DOCS = new Map([
  [
    "https://accounts.google.com",
    "https://developers.google.com/workspace/guides/configure-mcp-servers",
  ],
])

/** One agent's Change button: opens the sheet with its two choices (dials.ts). */
const changeButton = (
  kind: "signins" | "tokens",
  id: string,
  name: string,
  apps: AgentApps,
  level: AgentLevel,
) =>
  `<button class="btn btn-secondary" type="button" data-change="${kind}" data-id="${escape(id)}" data-name="${escape(name)}" data-level="${level}" data-apps="${escape(JSON.stringify(apps))}">Change</button>`

/** The sheet Change opens, one for every agent on the page: the same two lists and picker as the consent page's Custom sheet. */
const changeSheet = (counts: AppCounts, formToken: string) =>
  `<dialog class="sheet overlay change" id="change" aria-labelledby="change-title">${form(
    "signins/change",
    formToken,
    { id: "" },
    `<h2 id="change-title" tabindex="-1"></h2>${dialsHtml({ level: DEFAULT_LEVEL, apps: "every" }, counts)}<footer><button class="btn btn-ghost" type="button" data-close>Cancel</button><button class="btn btn-primary save" type="submit">Save</button></footer>`,
    "",
  )}</dialog>`

const CHANGE_SCRIPT = `
const changeSheet = document.getElementById("change")
if (changeSheet) {
  const f = changeSheet.querySelector("form")
  const save = changeSheet.querySelector(".save")
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-change]")
    if (!b) return
    f.action = "/settings/" + b.dataset.change + "/change"
    f.elements.id.value = b.dataset.id
    changeSheet.querySelector("h2").textContent = "Access for " + b.dataset.name
    window.dialsSet(changeSheet.querySelector("[data-dials]"), b.dataset.level, JSON.parse(b.dataset.apps))
    save.disabled = false
    save.textContent = "Save"
    changeSheet.showModal()
  })
  f.addEventListener("submit", () => {
    save.disabled = true
    save.textContent = "Saving"
  })
}
for (const f of document.querySelectorAll("form.make")) f.addEventListener("submit", () => {
  const b = f.querySelector("button[type=submit]")
  b.disabled = true
  b.setAttribute("aria-busy", "true")
})`

/** The Agents page: the token panel's tabs and the Connect sheet's steps (a tile opens one, Back and Cancel go to the first,
 * closing starts over). */
const PICK_SCRIPT = `document.getElementById("made")?.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-made-tab]")
  if (!tab) return
  for (const t of document.querySelectorAll("[data-made-tab]")) { const on = t === tab; t.setAttribute("aria-selected", String(on)); t.setAttribute("aria-pressed", String(on)); document.getElementById("made-" + t.dataset.madeTab).hidden = !on }
})
const connect = document.getElementById("connect")
if (connect) {
  const step = (name) => { for (const s of connect.querySelectorAll("[data-step]")) s.hidden = s.dataset.step !== name }
  connect.addEventListener("close", () => step("pick"))
  document.addEventListener("click", (e) => {
    const to = e.target.closest("[data-step-to]")
    if (!to) return
    step(to.dataset.stepTo)
    if (!connect.open) connect.showModal()
    connect.querySelector("[data-step]:not([hidden]) input")?.focus()
  })
}`

const AGENTS_CSS = `${AGENT_CONNECT_CSS}
.agent-connect .make { display: grid; gap: var(--openbelt-space-lg); }
.agent-connect .make .two { display: grid; grid-template-columns: minmax(0, 1fr) 160px; gap: var(--openbelt-space-md); align-items: start; }
.agent-connect .make .field .input, .agent-connect .make .select { width: 100%; }
.agent-connect .make .select { display: flex; }
.made-tabs { display: grid; gap: var(--openbelt-space-xs); }
.made-tabs .seg { display: flex; }
.made-tabs .seg > button { flex: 1; }
.made-panel { display: grid; gap: var(--openbelt-space-sm); }
#agents .crow { padding: var(--openbelt-space-xs) var(--openbelt-space-xs) var(--openbelt-space-xs) var(--openbelt-space-md); min-height: 52px; }
#agents a.crow { padding-right: var(--openbelt-space-md); }
#agents .crow .agent-mark { --size: 36px; border-radius: var(--openbelt-tile-radius); }
#agents .crow .acts { flex: none; display: flex; align-items: center; gap: 2px; }
#agents .crow .acts form { display: contents; }
#agents div.crow:hover { background: none; }
#agents div.crow:hover .name { text-decoration: none; }
@media (max-width: 560px) {
  .agent-connect .make .two { grid-template-columns: minmax(0, 1fr); }
  .head-act > .actions .long { display: none; }
}
@media (min-width: 561px) { .head-act > .actions .short { display: none; } }
.pp-head > .agent-mark { --size: 56px; }
.facts { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--openbelt-space-xs) var(--openbelt-space-xl); margin: 0; font: var(--openbelt-type-body-sm); }
.facts dt { color: var(--openbelt-color-muted); }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.facts code { font: var(--openbelt-type-mono-sm); }
.change h2 { margin: 0 0 var(--openbelt-space-lg); font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); outline: none; }
.change footer { display: flex; justify-content: flex-end; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-md); }
${DIALS_CSS}`

/** A token as its row and sheets name it: its label, capitalized. */
const tokenName = (label: string) =>
  label === "" ? "No label" : label.charAt(0).toUpperCase() + label.slice(1)

export const agentsPage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  address: string,
  data: AccountData,
  formToken: string,
  notice: Notice | null,
) => {
  const mcp = `${origin}/mcp`

  const rows = [
    ...data.signedIn.map(
      (g) =>
        `<a class="crow" href="${agentHref(g.id)}" data-signin="${escape(g.id)}">${agentMark(g.clientName, icon("bot"))}<span class="name"><b>${escape(g.clientName)}</b><small>Used ${escape(ago(g.used))}</small>${limited(g) ? `<small class="line">${escape(dialsLine(g.apps, g.level))}</small>` : ""}</span>${icon("chevronRight")}</a>`,
    ),
    ...data.tokens.map(
      (t) =>
        `<div class="crow" data-token="${escape(t.id)}"><span class="agent-mark key" aria-hidden="true">${icon("key")}</span><span class="name"><b>${escape(tokenName(t.label))}</b><small class="small line">${escape(dialsLine(t.apps, t.level))}</small><small title="Made ${escape(day(t.created))}">${t.expires === null ? "Never expires" : `Expires ${escape(day(t.expires))}`}</small></span><span class="acts">${changeButton("tokens", t.id, tokenName(t.label), t.apps, t.level)}${form("tokens/revoke", formToken, { id: t.id }, `<button class="btn btn-ghost btn-square" type="submit" aria-label="Revoke ${escape(t.label === "" ? "this token" : t.label)}" title="Revoke">${icon("x")}</button>`, "")}</span></div>`,
    ),
  ]

  const make = form(
    "tokens/create",
    formToken,
    {},
    `<div class="two"><label class="field">Label<input class="input" name="label" maxlength="60" placeholder="CI" aria-label="Label"></label><label class="field">Expires<span class="select"><select class="input" name="days" aria-label="Expires"><option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In a year</option><option value="">Never</option></select>${icon("chevronDown")}</span></label></div>${dialsHtml({ level: DEFAULT_LEVEL, apps: "every" }, data.counts)}<div class="end"><button class="btn btn-ghost" type="button" data-step-to="pick">Cancel</button><button class="btn btn-primary" type="submit">Create token</button></div>`,
    "make",
  )

  const empty = rows.length === 0

  const body = `<div class="top"><div class="head head-act"><div><h1>Agents</h1></div>${
    empty
      ? ""
      : `<div class="actions"><button type="button" class="btn btn-primary" data-open="connect">${icon("plus")}<span class="long">Connect an agent</span><span class="short">Connect</span></button></div>`
  }</div>${saidHtml(notice, mcp)}</div>
${empty ? `<section id="agents" class="empty boxed">${tiles(icon("bot"))}<b>No agents yet</b><p>Connect Claude Code, Codex, pi or opencode, and it can build and use your apps.</p><button type="button" class="btn btn-primary" data-open="connect">${icon("plus")}Connect an agent</button></section>` : `<section id="agents"><div class="list">${rows.join("")}</div></section>`}
${agentConnectDialog(origin, address, make)}
${changeSheet(data.counts, formToken)}`

  return shell(
    workspace,
    top,
    navOf(data),
    "agents",
    body,
    undefined,
    `${DIALS_SCRIPT}
${CHANGE_SCRIPT}
${PICK_SCRIPT}`,
  )
}

/** One of your agents' page: its sign-in at /agents/<id>. */
const agentHref = (id: string) => `/agents/${encodeURIComponent(id)}`

/** Access other than what a new sign-in gets (every app, everything), which the list shows. */
const limited = (g: SignedIn) => g.apps !== "every" || g.level !== DEFAULT_LEVEL

/** Where an agent signed in: on this computer, with a sign-in code in a terminal, or from its own web address. */
const signedInFrom = (g: SignedIn) =>
  isLoopback(g.redirectHost)
    ? "On this computer"
    : g.redirectHost === DEVICE_HOST
      ? "With a sign-in code"
      : `From <code>${escape(g.redirectHost)}</code>`

/** One agent signed in as you: what it may do (Change), what it did lately, how and when it signed in, and Sign out. */
export const agentPage = (
  workspace: string,
  top: SettingsTop,
  data: AccountData,
  id: string,
  uses: ReadonlyArray<AgentUse>,
  formToken: string,
  notice: Notice | null,
) => {
  const g = data.signedIn.find((s) => s.id === id)

  if (g === undefined)
    return {
      html: shell(
        workspace,
        top,
        navOf(data),
        "agents",
        `<div class="top">${crumbs([
          ["Agents", "/agents"],
          ["Not found", null],
        ])}<div class="head"><h1>No such agent</h1></div></div><p class="muted">It isn't signed in as you. <a href="/agents">All agents</a></p>`,
      ),
      status: 404,
    }

  const body = `<div class="top">${crumbs([
    ["Agents", "/agents"],
    [g.clientName, null],
  ])}<div class="head head-act"><div class="pp-head">${agentMark(g.clientName, icon("bot"))}<div>${headingHtml("h1", escape(g.clientName), sub(`${signedInFrom(g)} · used ${escape(ago(g.used))}`))}</div></div>${form("signins/revoke", formToken, { id: g.id, name: g.clientName }, `<button class="btn btn-secondary" type="submit">${icon("logOut")}Sign out</button>`, "")}</div>${saidHtml(notice, "")}</div>
<section id="access"><header class="sect"><h2>Access</h2></header><div class="list"><div class="row" data-signin="${escape(g.id)}"><div class="about"><b class="line">${escape(dialsLine(g.apps, g.level))}</b></div>${changeButton("signins", g.id, g.clientName, g.apps, g.level)}</div></div></section>
<section id="activity"><header class="sect"><h2>Recent activity</h2></header>${usesHtml(uses)}</section>
<section id="signin"><header class="sect"><h2>Sign-in</h2></header><dl class="facts"><dt>How</dt><dd>${signedInFrom(g)}</dd><dt>Signed in</dt><dd>${escape(moment(g.created))} UTC</dd><dt>Last used</dt><dd>${escape(moment(g.used))} UTC</dd></dl></section>
${changeSheet(data.counts, formToken)}`

  return {
    html: shell(
      workspace,
      top,
      navOf(data),
      "agents",
      body,
      undefined,
      `${DIALS_SCRIPT}
${CHANGE_SCRIPT}`,
    ),
    status: 200,
  }
}

const initials = (p: Pick<Member, "name" | "email">) => {
  const words = p.name
    .trim()
    .split(/\s+/)
    .filter((w) => w !== "")

  const first = words[0] ?? p.email
  const last = words.length > 1 ? (words.at(-1) ?? "") : ""

  return last === "" ? first.slice(0, 2) : `${first.charAt(0)}${last.charAt(0)}`
}

const avatar = (
  p: Pick<Member, "name" | "email"> & { readonly avatar?: string | null | undefined },
  small = false,
) => avatarSpan(p, initials(p), small ? " avatar-sm" : "")

const firstName = (p: Member) => p.name.trim().split(/\s+/)[0] || (p.email.split("@")[0] ?? p.email)

const whoHtml = (p: Member, me: string, extra = "") =>
  `<span class="who"><span><b>${escape(p.name)}${p.id === me ? " (you)" : ""}</b><small>${escape(p.email)}${extra}</small></span></span>`

const LEVEL_CHOICES: ReadonlyArray<readonly [Level, string]> = [
  ["none", "Off"],
  ["read", "Read only"],
  ["all", "Read and change"],
]

const levelSelect = (label: string, chosen: Level | "", unset: string | null) =>
  `<span class="select"><select class="input" name="level" aria-label="${escape(label)}" data-save>${[...(unset === null ? [] : [["", unset] as const]), ...LEVEL_CHOICES].map(([v, t]) => `<option value="${v}"${v === chosen ? " selected" : ""}>${escape(t)}</option>`).join("")}</select>${icon("chevronDown")}</span><button class="btn btn-secondary save" type="submit">Save</button>`

const LEVEL_WORD: Readonly<Record<Level, string>> = {
  none: "Off",
  read: "Read only",
  all: "Read and change",
}

const GETS: Readonly<Record<Level, readonly [string, string]>> = {
  none: ["can't use it", "can't use it"],
  read: ["gets read tools only", "get read tools only"],
  all: ["gets all tools", "get all tools"],
}

const andList = (names: ReadonlyArray<string>) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`

const differLine = (
  members: ReadonlyArray<Member>,
  results: Readonly<Record<string, Result>>,
  setting: Level,
) => {
  const differ = new Map<string, { level: Level; from: string; people: Array<Member> }>()

  for (const p of members) {
    const r = results[p.id]

    if (r === undefined || r.level === setting) continue

    const key = `${r.level} ${r.from}`
    const same = differ.get(key)

    if (same === undefined) differ.set(key, { level: r.level, from: r.from, people: [p] })
    else same.people.push(p)
  }

  if (differ.size === 0) return ""

  const parts = [...differ.values()].map(({ level, from, people }) => {
    const why = from.startsWith("group:")
      ? `, via ${from.slice("group:".length)}`
      : from.startsWith("person:")
        ? ", by an exception"
        : ", from everyone"

    const names = andList(
      people.map(
        (p) =>
          `<span data-person="${escape(p.email)}" data-level="${level}">${escape(firstName(p))}</span>`,
      ),
    )

    return `${names} ${GETS[level][people.length === 1 ? 0 : 1]}${why}`
  })

  return `<p class="small differ">Effective access: ${parts.join("; ")}.</p>`
}

const groupLink = (group: Group) =>
  `<a class="gl" href="/admin/groups/${encodeURIComponent(group.name)}">${groupGlyph(groupIcon(group), "icon gi")}${escape(group.name)}${group.source === "scim" ? icon("lock") : ""}</a>`

const confirmed = (label: string, warning: string, doIt: string) =>
  `<details class="danger"><summary class="btn btn-secondary btn-danger"><span class="closed">${escape(label)}</span><span class="opened">Cancel</span></summary>${doIt.replace("<!--warning-->", () => `<p class="small">${escape(warning)}</p>`)}</details>`

/** Where a person's level on a connection comes from, without their exception: their groups' lowest, else everyone's. */
const withoutException = (c: WorkspaceData["connections"][number], p: Member): Level => {
  const set = p.groups.flatMap((g) => {
    const level = c.groups[g]

    return level === undefined ? [] : [level]
  })

  return set.length === 0 ? c.everyone : set.reduce((low, l) => (RANK[l] < RANK[low] ? l : low))
}

const exceptionsOf = (p: Member, data: WorkspaceData) =>
  data.connections.filter((c) => c.people[p.id] !== undefined)

const personRow = (p: Member, data: WorkspaceData) => {
  const groups = p.groups.map((name) => {
    const group = data.groups.find((g) => g.name === name)

    return group === undefined ? `<span class="chip">${escape(name)}</span>` : groupLink(group)
  })

  const tags = p.status === "invited" ? ' <span class="role">Invited</span>' : ""
  const own = exceptionsOf(p, data)

  const exceptions =
    own.length === 0 ? "" : `${own.length} ${own.length === 1 ? "exception" : "exceptions"}`

  return `<div class="person" data-person="${escape(p.email)}" data-find="${escape(`${p.name} ${p.email} ${p.groups.join(" ")}`.toLowerCase())}"><a class="p-open" href="${escape(personHref(p.email))}">${whoHtml(
    p,
    data.me,
  )
    .replace('<span class="who">', `<span class="who">${avatar(p)}`)
    .replace(
      "</b>",
      `${tags}</b>`,
    )}</a><span class="p-role${p.role === "admin" ? " is-admin" : ""}">${p.role === "admin" ? "Admin" : "Member"}</span><span class="p-groups">${groups.length === 0 ? '<span class="p-none">No groups</span>' : groups.join("")}</span><span class="p-exc">${exceptions}</span><span class="p-seen">${data.seen[p.email] === undefined ? "–" : escape(ago(data.seen[p.email] ?? ""))}</span>${icon("chevronRight")}</div>`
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

/** A few calls, newest first: the tool, its app, how it went, when. */
const usesHtml = (uses: ReadonlyArray<AgentUse>) =>
  uses.length === 0
    ? `<div class="empty-row">No tool calls yet</div>`
    : `<div class="list">${uses
        .map(
          (u) =>
            `<div class="row use"><code>${escape(u.tool)}</code><span class="small">${u.app === "" ? "" : escape(u.app)}</span>${u.outcome === "ok" ? `<span class="small">Success</span>` : `<span class="badge badge-error">${escape(u.outcome === "refused" ? "Refused" : "Failed")}</span>`}<span class="small">${escape(ago(u.at))}</span></div>`,
        )
        .join("")}</div>`

export const personPage = (
  workspace: string,
  top: SettingsTop,
  data: WorkspaceData,
  email: string,
  detail: PersonDetail,
  formToken: string,
  notice: Notice | null,
) => {
  const p = data.people.find((x) => x.email === email)
  const address = personHref(email)

  if (p === undefined)
    return {
      html: shell(
        workspace,
        top,
        "admin",
        "people",
        `<div class="top">${crumbs([
          ["People", "/admin/people"],
          [email, null],
        ])}<div class="head">${headingHtml("h1", `Nobody ${escape(email)}`, sub(`They may have been removed from ${escape(workspace)}.`))}</div>${saidHtml(notice, "")}</div>`,
        address,
      ),
      status: 404,
    }

  const mine = p.id === data.me
  const shown = p.name.trim() === "" ? p.email : p.name
  const first = firstName(p)
  const back = { back: "person" }
  const seen = data.seen[p.email]

  const about = [
    ...(shown === p.email ? [] : [escape(p.email)]),
    p.status === "invited"
      ? "Invited, not in yet"
      : mine
        ? ""
        : seen === undefined
          ? "Not seen yet"
          : `Last seen ${escape(ago(seen))}`,
  ]
    .filter((part) => part !== "")
    .join(" · ")

  const remove = mine
    ? ""
    : `<div id="delete">${confirmed(
        "Remove from workspace",
        `Removing ${p.email} revokes their API tokens and connection tokens and closes their open pages, now.`,
        form(
          "people/remove",
          formToken,
          { person: p.email },
          `<!--warning--><button class="btn btn-secondary btn-danger" type="submit">Remove ${escape(first)}</button>`,
          "",
        ),
      )}</div>`

  const role = mine
    ? `<span class="lvl">Admin</span>`
    : form(
        "people/role",
        formToken,
        { person: p.email, ...back },
        `<span class="select"><select class="input" name="role" aria-label="${escape(p.email)}'s role" data-save><option value="member"${p.role === "member" ? " selected" : ""}>Member</option><option value="admin"${p.role === "admin" ? " selected" : ""}>Admin</option></select>${icon("chevronDown")}</span><button class="btn btn-secondary save" type="submit">Save</button>`,
        "",
      )

  const roleSaid = mine
    ? "Another admin can change it"
    : p.role === "admin"
      ? "Manages people, groups and connections"
      : "Uses apps; doesn't manage the workspace"

  const chips = p.groups
    .map((name) => {
      const group = data.groups.find((g) => g.name === name)
      const synced = group?.source === "scim"

      return `<span class="gchip" data-group="${escape(name)}">${group === undefined ? escape(name) : groupLink(group)}${synced ? "" : form("groups/remove", formToken, { group: name, person: p.email, ...back }, `<button type="submit" aria-label="Take ${escape(p.email)} out of ${escape(name)}" title="Take out of ${escape(name)}">${icon("x")}</button>`, "")}</span>`
    })
    .join("")

  const joinable = data.groups.filter((g) => g.source !== "scim" && !p.groups.includes(g.name))

  const join =
    joinable.length === 0
      ? ""
      : form(
          "groups/add",
          formToken,
          { people: p.email, ...back },
          `<span class="select"><select class="input" name="group" aria-label="Add ${escape(p.email)} to a group" required data-save><option value="" selected disabled>Add group</option>${joinable.map((g) => `<option value="${escape(g.name)}">${escape(g.name)}</option>`).join("")}</select>${icon("chevronDown")}</span><button class="btn btn-secondary save" type="submit">${icon("plus")}Add</button>`,
          "add",
        )

  const groups = `<div class="gline">${p.groups.length === 0 ? `<span class="small">No groups: gets what everyone gets</span>` : chips}</div>`

  const excepted = exceptionsOf(p, data)

  const levelRow = (c: WorkspaceData["connections"][number]) => {
    const label = connectionLabel(c.connection)
    const result = c.result[p.id]
    const own = c.people[p.id]

    const why =
      result === undefined
        ? ""
        : own === undefined
          ? `${LEVEL_WORD[result.level]}, ${result.from.startsWith("group:") ? `from ${escape(result.from.slice("group:".length))}` : "from everyone"}`
          : `${LEVEL_WORD[own]}, by an exception (${LEVEL_WORD[withoutException(c, p)].toLowerCase()} without it)`

    return `<div class="setting" data-connection="${escape(c.connection)}" data-level="${result?.level ?? own ?? c.everyone}"><div class="conn">${markOf({ connection: c.connection }, label, data.icons[c.connection])}<div><b>${escape(label)}</b><span class="small${own === undefined ? "" : " exc"}">${why}</span></div></div>${form("access", formToken, { connection: c.connection, who: `person:${p.email}`, ...back }, levelSelect(`${p.email} on ${label}`, own ?? "", "No exception"), "")}</div>`
  }

  // Their exceptions first, then what they can use; what they can't is folded under a count.
  const usable = data.connections.filter(
    (c) => c.people[p.id] === undefined && (c.result[p.id]?.level ?? c.everyone) !== "none",
  )

  const off = data.connections.filter(
    (c) => c.people[p.id] === undefined && (c.result[p.id]?.level ?? c.everyone) === "none",
  )

  const levels =
    data.connections.length === 0
      ? `<div class="empty-row">No connections yet</div>`
      : `${excepted.length + usable.length === 0 ? "" : `<div class="list">${[...excepted, ...usable].map(levelRow).join("")}</div>`}${
          off.length === 0
            ? ""
            : `<details class="names others"${excepted.length + usable.length === 0 ? " open" : ""}><summary><b>${off.length} more ${mine ? "you" : "they"} can't use</b>${icon("chevronRight")}</summary><div class="list">${off.map(levelRow).join("")}</div></details>`
        }`

  const tally =
    excepted.length === 0
      ? ""
      : `<span class="lvl is-all">${excepted.length} ${excepted.length === 1 ? "exception" : "exceptions"}</span>`

  const tokens =
    detail.tokens.length === 0
      ? `<div class="empty-row">No API tokens yet${mine ? '<a class="btn btn-secondary" href="/agents">Make one</a>' : ""}</div>`
      : `<div class="list">${detail.tokens
          .map(
            (t) =>
              `<div class="row" data-token="${escape(t.id)}"><div class="about"><b>${escape(t.label === "" ? "No label" : t.label.charAt(0).toUpperCase() + t.label.slice(1))}</b><span class="small">Made ${escape(day(t.created))} · ${t.expires === null ? "never expires" : `expires ${escape(day(t.expires))}`} · ${escape(dialsLine(t.apps, t.level))}</span></div>${form("people/tokens/revoke", formToken, { id: t.id, person: p.email }, `<button class="btn btn-secondary" type="submit">Revoke</button>`, "")}</div>`,
          )
          .join("")}</div>`

  const uses = usesHtml(detail.uses)

  const body = `<div class="top">${crumbs([
    ["People", "/admin/people"],
    [shown, null],
  ])}<div class="head head-act"><div class="pp-head">${mine ? avatarEdit(avatar(p), p.avatar !== null, formToken, address) : avatar(p)}<div>${headingHtml("h1", `${escape(shown)}${mine ? ' <span class="you">(you)</span>' : ""}${p.status === "invited" ? ' <span class="role">Invited</span>' : ""}`, sub(about))}</div></div>${remove}</div>${saidHtml(notice, "")}</div>
<section id="role" class="pp-levels"><header class="sect"><h2>Role and groups</h2></header><div class="list"><div class="setting" data-row="role"><div class="conn"><span class="mark tint" style="--hue:218">${icon("shield")}</span><div><b>Role</b><span class="small">${roleSaid}</span></div></div>${role}</div><div class="setting" data-row="groups"><div class="conn"><span class="mark tint" style="--hue:150">${icon("users")}</span><div><b>Groups</b>${groups}</div></div>${join}</div></div></section>
<section id="levels" class="pp-levels"><header class="sect"><h2>What ${mine ? "you" : "they"} can use</h2><span class="lvls">${tally}</span></header>${levels}</section>
<section id="tokens"><header class="sect"><h2>API tokens <span class="count">${detail.tokens.length}</span></h2></header>${tokens}</section>
<section id="activity"><header class="sect"><h2>Recent activity</h2><a href="/admin/events?${new URLSearchParams({ person: p.email }).toString()}">All in Activity</a></header>${uses}</section>`

  return { html: shell(workspace, top, "admin", "people", body, address), status: 200 }
}

const scimPath = (path: string) => {
  const [route = "", query] = path.split("?")

  const plain =
    query === undefined
      ? route
      : `${route}?${[...new URLSearchParams(query)].map(([k, v]) => `${k}=${v}`).join("&")}`

  return plain.length > 90 ? `${plain.slice(0, 90)}...` : plain
}

const scimAsked = (
  r: WorkspaceData["scim"]["recent"][number],
  nameOf: (emailOrId: string) => string,
) => {
  const ok = r.status < 400
  const [route = "", query = ""] = r.path.split("?")
  const filtered = /"([^"]+)"/.exec(new URLSearchParams(query).get("filter") ?? "")?.[1]
  const [, kind, id] = /^\/(Users|Groups)(?:\/([^/]+))?$/.exec(route) ?? []
  const added = ok && r.method === "POST" ? /\S+@\S+/.exec(r.note)?.[0] : undefined
  const key = id ?? filtered ?? added

  const one =
    kind === "Users"
      ? key === undefined
        ? "someone"
        : nameOf(key)
      : key === undefined
        ? "a group"
        : `the group ${key}`

  const [done, tried] =
    kind === undefined
      ? ["Checked the connection", "Couldn't check the connection"]
      : r.method === "GET"
        ? key === undefined
          ? kind === "Users"
            ? ["Listed everyone", "Couldn't list everyone"]
            : ["Listed the groups", "Couldn't list the groups"]
          : [`Looked up ${one}`, `Couldn't look up ${one}`]
        : r.method === "POST"
          ? [`Added ${one}`, `Couldn't add ${one}`]
          : r.method === "DELETE" || r.note.startsWith("deactivated ")
            ? [`Removed ${one}`, `Couldn't remove ${one}`]
            : [`Changed ${one}`, `Couldn't change ${one}`]

  return ok ? done : tried
}

/** What a directory's refused request means to the admin who has to fix it there. */
const scimSaid = (note: string) => {
  const got = /userName must be the person's email.*\(got "([^"]*)"\)/.exec(note)?.[1]

  return got === undefined
    ? sentence(note.replace(/^(refused|\d{3}): /, "")).replace(/[^.]$/, "$&.")
    : `Your directory sent "${got}" as the username. Set the app's username to the person's email there.`
}

const peoplePage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  data: WorkspaceData,
  formToken: string,
  notice: Notice | null,
  part: "people" | "settings",
) => {
  const domain = data.people.find((p) => p.id === data.me)?.email.split("@")[1] ?? "example.com"

  const invite = form(
    "people/invite",
    formToken,
    {},
    `<label class="field">Email<input class="input" type="email" name="email" required autocomplete="off" placeholder="name@${escape(domain)}"></label><label class="field">Role<span class="select"><select class="input" name="role"><option value="member">Member</option><option value="admin">Admin</option></select>${icon("chevronDown")}</span></label><div class="actions"><button class="btn btn-ghost" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit">Invite</button></div>`,
    "make-group",
  )

  const joining = form(
    "joining",
    formToken,
    {},
    `<span class="select"><select class="input" name="joining" aria-label="Who can join" data-save><option value="open"${data.joining === "open" ? " selected" : ""}>Anyone the front door lets in, on their first visit</option><option value="invite"${data.joining === "invite" ? " selected" : ""}>Only people invited here</option></select>${icon("chevronDown")}</span><button class="btn btn-secondary save" type="submit">Save</button>`,
  )

  const rename = form(
    "rename",
    formToken,
    {},
    `<label class="field grow">Name<input class="input" name="name" required autocomplete="off" maxlength="40" pattern="[a-z0-9]+(-[a-z0-9]+)*" value="${escape(workspace)}" aria-label="Workspace name"></label><button class="btn btn-secondary" type="submit">Rename</button>`,
    "make",
  )

  // The workspace's icon, beside its name: a tap picks a picture (shrunk in the browser, then sent); with one, × on hover removes it.
  const iconFields = `<input type="hidden" name="form" value="${escape(formToken)}">`

  const iconEdit = `<span class="mark-wrap ws-icon-edit"><form class="iconform" method="post" action="/admin/icon" enctype="multipart/form-data">${iconFields}<label class="mark-edit" title="Change icon">${workspaceMark(workspace, top.icon, "lg")}<span class="edit">${icon("pencil")}</span><input type="file" name="icon" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" aria-label="Change the workspace's icon" data-shrink></label></form>${
    top.icon === null
      ? ""
      : `<button class="reset" type="submit" form="ws-icon-clear" title="Remove icon" aria-label="Remove the workspace's icon">${icon("x")}</button><form id="ws-icon-clear" method="post" action="/admin/icon/clear" hidden>${iconFields}</form>`
  }</span>`

  // Until a directory syncs, the People list points at the Sync tab; after, the tab alone says so.
  const strip = data.scim.tokens.some((t) => t.revoked === null)
    ? ""
    : `<a class="sync-strip" href="/admin/sync"><span class="dir-stack">${DIRECTORIES.map((d) => `<span>${d.logo}</span>`).join("")}</span><b>Sync with Okta, Entra ID and more</b>${icon("chevronRight")}</a>`

  const body = `<div class="top"><div class="head head-act"><div><h1>People</h1></div><button class="btn btn-primary" type="button" data-open="invite">${icon("plus")}Invite someone</button></div>${peopleTabs("people", data.scim)}${saidHtml(notice, `${origin}/mcp`)}</div>
${
  data.asks.length === 0
    ? ""
    : `<section id="asks"><header>${headingHtml("h2", "Asked to join")}</header><div class="list">${data.asks
        .map(
          (email) =>
            `<div class="row"><div class="about"><b>${escape(email)}</b></div>${form("people/invite", formToken, { email, role: "member" }, `<button class="btn btn-primary" type="submit">Invite</button>`, "")}</div>`,
        )
        .join("")}</div></section>`
}
<section id="people">${strip}${data.people.length > 8 ? `<label class="find">${icon("search")}<input class="input" id="find" type="search" placeholder="Search people and groups" autocomplete="off" aria-label="Search people"></label>` : ""}<div class="list ppl"><div class="ppl-cols" aria-hidden="true"><span>Person</span><span>Role</span><span>Groups</span><span>Exceptions</span><span>Last seen</span><span></span></div>${data.people.map((p) => personRow(p, data)).join("")}</div>${noMatch("people")}</section>
<dialog class="card made overlay" id="invite" aria-labelledby="invite-title"><header>${headingHtml("h2", "Invite someone", null, { id: "invite-title" })}</header>${invite}</dialog>
`

  if (part === "people")
    return shell(workspace, top, "admin", "people", body, undefined, FIND_SCRIPT)

  const settings = `<div class="top"><div class="head"><h1>General</h1></div>${saidHtml(notice, `${origin}/mcp`)}</div>
<section id="name"><header><h2>Workspace</h2></header><div class="ws-named">${iconEdit}${rename}</div><div class="field">Address${copyField(origin, "the workspace's address")}</div></section>
<section id="joining"><header><h2>Who can join</h2></header>${joining}</section>`

  return shell(workspace, top, "admin", "workspace", settings)
}

/**
 * The Sync tab: before a directory syncs, the directories to pick from; after, each one's state (what needs a fix, what it
 * sent, where it connects) and Stop syncing. Picking one makes its SCIM token, shown once in that directory's words.
 */
const syncPage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  data: WorkspaceData,
  formToken: string,
  notice: Notice | null,
) => {
  const nameOf = (key: string) => {
    const p = data.people.find((x) => x.email === key || x.id === key)

    return p === undefined || p.name.trim() === "" ? key : p.name
  }

  const { live, failing, stateOf, failingOf } = syncState(data.scim)

  const row = (r: WorkspaceData["scim"]["recent"][number]) => {
    const ok = r.status < 400

    return `<div class="row" data-scim-request="${escape(r.trace)}"><span class="${ok ? "yes" : "nope"}">${icon(ok ? "check" : "alert")}</span><div class="about"><b>${escape(scimAsked(r, nameOf))}</b>${ok ? "" : `<span>${escape(scimSaid(r.note))}</span>`}<span class="small">${escape(ago(r.at))}</span></div></div>`
  }

  const directoryOfToken = (id: string | null) => {
    const t = id === null ? undefined : data.scim.tokens.find((x) => x.id === id)

    return t === undefined ? null : directoryOf(t.label)
  }

  // One request a row, like Activity: what it did, which directory, how it went, when; it opens to the request and its trace.
  // Which directory sent a request matters only when more than one syncs.
  const several = live.length > 1

  const historyRow = (r: WorkspaceData["scim"]["recent"][number]) => {
    const ok = r.status < 400
    const d = directoryOfToken(r.token)

    return `<li class="event" data-scim-request="${escape(r.trace)}"><details><summary><span class="event-action">${icon(ok ? "check" : "alert")}<span class="event-what">${escape(scimAsked(r, nameOf))}</span></span>${several ? `<span class="event-dir">${d === null ? "" : `${dirLogo(d, "xs")}<span>${escape(d.short)}</span>`}</span>` : ""}<span class="state ${ok ? "is-success" : "is-error"}">${ok ? "Success" : "Failed"}</span><time class="event-when num" datetime="${escape(r.at)}" title="${escape(moment(r.at))}">${escape(since(r.at))}</time>${icon("chevronDown")}</summary><div class="event-detail"><dl><div><dt>Request</dt><dd><code>${escape(r.method)} ${escape(scimPath(r.path))}</code></dd></div><div><dt>Answered</dt><dd>${r.status}</dd></div><div><dt>When</dt><dd>${escape(moment(r.at))} UTC</dd></div><div><dt>Trace</dt><dd><code>${escape(r.trace)}</code></dd></div></dl>${ok ? "" : `<div class="is-error"><h3>What to do</h3><pre>${escape(scimSaid(r.note))}</pre></div>`}</div></details></li>`
  }

  const picks = `<div class="dir-pick">${[...DIRECTORIES, OTHER_DIRECTORY]
    .map(
      (d) =>
        `<button type="submit" name="label" value="${escape(d.logo === null ? "" : d.name)}">${dirLogo(d)}${escape(d.name)}${icon("arrowRight")}</button>`,
    )
    .join("")}</div>`

  const pick = form("scim/token", formToken, {}, picks, "")
  const groups = data.groups.filter((g) => g.source === "scim").length

  // Each directory is one row, like a connection's; it opens to its token and Stop syncing.
  const directories = live
    .map((t) => {
      const d = directoryOf(t.label)
      const problems = failingOf(t.id).length
      const name = d.logo === null ? (t.label.trim() === "" ? "Your directory" : t.label) : d.name

      const [tone, word] =
        t.lastUsed === null
          ? ["warning", "Waiting"]
          : stateOf(t) === "bad"
            ? ["error", `${problems} ${problems === 1 ? "problem" : "problems"}`]
            : ["success", `Synced ${ago(t.lastUsed)}`]

      const stop = confirmed(
        "Stop syncing",
        `${d.short} stops adding and removing people here. The people and groups it added stay.`,
        form(
          "scim/revoke",
          formToken,
          { id: t.id },
          `<!--warning--><button class="btn btn-secondary btn-danger" type="submit">Stop syncing ${escape(d.short)}</button>`,
          "",
        ),
      )

      return `<details class="dir-row" data-scim-token="${escape(t.id)}"><summary>${dirLogo(d, "row")}<span class="name"><b>${escape(name)}</b>${groups === 0 ? "" : `<small>${groups} ${groups === 1 ? "group" : "groups"}</small>`}</span><span class="state is-${tone}">${escape(word)}</span>${icon("chevronDown")}</summary><div class="dir-more"><span class="small">Token made ${escape(day(t.created))} by ${escape(nameOf(t.madeBy))} · ${t.lastUsed === null ? "never used" : `last used ${escape(ago(t.lastUsed))}`}</span>${stop}</div></details>`
    })
    .join("")

  const synced =
    live.length === 0
      ? `<section id="sync" class="dir-start"><header class="sect"><h2>Pick your directory</h2></header>${pick}</section>`
      : `<section id="directories"><div class="list">${directories}</div></section>
${failing.length === 0 ? "" : `<section id="problems"><header class="sect"><h2>Needs a fix</h2></header><div class="list kept">${failing.map(row).join("")}</div></section>`}
${data.scim.recent.length === 0 ? "" : `<section id="history"><header class="sect"><h2>History</h2></header><div class="event-feed sync-history${several ? " several" : ""}"><div class="event-cols" aria-hidden="true"><span>Event</span>${several ? "<span>Directory</span>" : ""}<span>Result</span><span class="num">When</span><span></span></div><ol class="event-list">${data.scim.recent.map(historyRow).join("")}</ol></div></section>`}
<section id="connection"><header class="sect"><h2>Connection</h2></header><div class="field">Base URL${copyField(`${origin}/scim/v2`, "base URL")}</div></section>
<dialog class="card made overlay sync-pick" id="sync-pick" aria-labelledby="sync-pick-title"><header>${headingHtml("h2", "Pick your directory", null, { id: "sync-pick-title" }).replace("<h2", '<h2 tabindex="-1" autofocus')}</header>${pick}<form method="dialog" class="actions"><button class="btn btn-ghost" type="submit">Cancel</button></form></dialog>`

  const body = `<div class="top"><div class="head head-act"><div><h1>People</h1></div>${live.length === 0 ? "" : `<button class="btn btn-secondary" type="button" data-open="sync-pick">${icon("plus")}Sync with another</button>`}</div>${peopleTabs("sync", data.scim)}${saidHtml(notice, `${origin}/mcp`)}</div>
${synced}`

  return shell(workspace, top, "admin", "people", body, "/admin/sync")
}

/** The words that pick each icon (group-icons.ts), for the picker's search. */
const WORDS_OF = Map.groupBy(GROUP_ICON_WORDS, ([, name]) => name)

/**
 * The icon a group's name picks: the last of its words that picks one (support-eng picks eng's), else the first icon.
 * GROUP_ICON_SCRIPT picks the same way in the browser as a name is typed.
 */
const iconOfName = (name: string): GroupIcon => {
  for (const word of name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .toReversed()) {
    const picked =
      GROUP_ICON_WORDS.get(word) ??
      (word.endsWith("s") ? GROUP_ICON_WORDS.get(word.slice(0, -1)) : undefined)

    if (picked !== undefined) return picked
  }

  return GROUP_ICON_NAMES[0]
}

/** A group's icon: the one an admin picked, else the one its name picks. */
const groupIcon = (group: { readonly name: string; readonly icon?: GroupIcon | null }) =>
  group.icon ?? iconOfName(group.name)

const groupGlyph = (name: GroupIcon, cls = "icon") =>
  `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${GROUP_ICONS[name]}</svg>`

const groupTile = (name: GroupIcon, size: "" | " lg" = "") =>
  `<span class="gtile${size}" aria-hidden="true">${groupGlyph(name)}</span>`

/** The tile that opens a picker (`id`), for a page with one. */
const groupTileButton = (name: GroupIcon, id: string, label: string, size: "" | " lg" = "") =>
  `<button type="button" class="gtile-btn" popovertarget="${id}" aria-label="${escape(label)}" title="Change the icon">${groupTile(name, size)}</button>`

/**
 * Every icon to pick from, with a search. `choice` is what each icon's button does: submit it on a group's page, set the
 * New group form's icon field there (GROUP_ICON_SCRIPT).
 */
const groupIconPicker = (
  id: string,
  label: string,
  current: GroupIcon,
  choice: (name: GroupIcon) => string,
  foot = "",
  attrs = "",
) =>
  `<div class="gpicker" id="${id}" popover${attrs} aria-label="${escape(label)}"><label class="find">${icon("search")}<input class="input" type="search" placeholder="Search icons" autocomplete="off" aria-label="Search icons" data-icon-find></label><div class="ggrid">${GROUP_ICON_NAMES.map(
    (name) =>
      `<button class="gpick" ${choice(name)} aria-label="${name}" aria-pressed="${name === current}" data-words="${escape([name, ...(WORDS_OF.get(name) ?? []).map(([w]) => w)].join(" "))}">${groupGlyph(name)}</button>`,
  ).join("")}</div><p class="small" data-icon-none hidden>No icon matches.</p>${foot}</div>`

/** The picker's search, and the New group form's icon: picked from the name as it's typed, until someone picks one. */
const GROUP_ICON_SCRIPT = `
const ICON_WORDS = ${JSON.stringify(Object.fromEntries(GROUP_ICON_WORDS))}
const iconOfName = (name) => {
  for (const word of name.toLowerCase().split(/[^a-z0-9]+/).reverse()) {
    const picked = ICON_WORDS[word] ?? (word.endsWith("s") ? ICON_WORDS[word.slice(0, -1)] : undefined)
    if (picked !== undefined) return picked
  }
  return ${JSON.stringify(GROUP_ICON_NAMES[0])}
}
for (const find of document.querySelectorAll("[data-icon-find]")) {
  const picker = find.closest("[popover]")
  find.addEventListener("input", () => {
    const q = find.value.trim().toLowerCase()
    let any = false
    for (const b of picker.querySelectorAll(".gpick")) {
      b.hidden = q !== "" && !b.dataset.words.split(" ").some((w) => w.startsWith(q))
      any ||= !b.hidden
    }
    picker.querySelector("[data-icon-none]").hidden = any
  })
  // Enter searches, not the form: it would make the group, or pick the first icon.
  find.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault() })
  picker.addEventListener("toggle", (e) => { if (e.newState === "open") find.focus() })
}
for (const picker of document.querySelectorAll("[data-icon-for]")) {
  const form = picker.closest("form")
  const name = form.querySelector("input[name=name]")
  const field = form.querySelector("input[name=icon]")
  const tile = form.querySelector(".gtile")
  const show = (icon) => {
    for (const b of picker.querySelectorAll(".gpick")) b.setAttribute("aria-pressed", String(b.dataset.icon === icon))
    tile.innerHTML = picker.querySelector('[data-icon="' + icon + '"]').innerHTML
  }
  name.addEventListener("input", () => { if (field.value === "") show(iconOfName(name.value)) })
  picker.addEventListener("click", (e) => {
    const b = e.target.closest("[data-icon]")
    if (!b) return
    field.value = b.dataset.icon
    show(b.dataset.icon)
    picker.hidePopover()
    name.focus()
  })
}`

/** The New group form's tile, its picker and its icon field (empty: the name picks it). */
const newGroupIcon = (id: string) =>
  `${groupTileButton(GROUP_ICON_NAMES[0], id, "Change the icon")}<input type="hidden" name="icon" value="">${groupIconPicker(
    id,
    "Icon for the new group",
    GROUP_ICON_NAMES[0],
    (name) => `type="button" data-icon="${name}"`,
    "",
    " data-icon-for",
  )}`

const groupsPage = (
  workspace: string,
  top: SettingsTop,
  data: WorkspaceData,
  formToken: string,
  notice: Notice | null,
) => {
  const create = `<button class="btn btn-primary" type="button" data-open="new-group">${icon("plus")}New group</button>`

  const rows = data.groups
    .map((g) => {
      const members = data.people.filter((p) => p.groups.includes(g.name))

      const set = Map.groupBy(
        data.connections.filter((c) => c.groups[g.name] !== undefined),
        (c) => c.groups[g.name] ?? "none",
      )

      const parts = (["all", "read", "none"] as const).flatMap((level) => {
        const n = (set.get(level) ?? []).length

        return n === 0 ? [] : [[LEVEL_WORD[level], n] as const]
      })

      const [only] = parts

      const rules =
        parts.length === 1 && only !== undefined
          ? `${only[0]} for ${only[1]} ${only[1] === 1 ? "connection" : "connections"}`
          : parts.map(([word, n]) => `${word}: ${n}`).join(" · ")

      return `<a class="group" href="/admin/groups/${encodeURIComponent(g.name)}" data-group="${escape(g.name)}" data-icon="${groupIcon(g)}">${groupTile(groupIcon(g))}<div><b>${escape(g.name)}${g.source === "scim" ? `<span class="badge">${icon("lock")}From your directory</span>` : ""}</b><span class="small">${escape(rules === "" ? "Workspace default" : rules)}</span></div><span class="stack">${members
        .slice(0, 5)
        .map((p) => avatar(p, true))
        .join(
          "",
        )}</span><span class="small">${members.length === 1 ? "1 person" : `${members.length} people`}</span>${icon("chevronRight")}</a>`
    })
    .join("")

  const body = `<div class="top"><div class="head head-act"><div><h1>People</h1></div>${data.groups.length === 0 ? "" : create}</div>${peopleTabs("groups", data.scim)}${saidHtml(notice, "")}</div>
${
  data.groups.length === 0
    ? `<section id="groups" class="empty boxed">${tiles(icon("users"))}<b>No groups yet</b><p>Put people in a group, like eng or contractors, and set what they can use together.</p>${create}</section>`
    : `<section id="groups"><div class="list">${rows}</div></section>`
}
<dialog class="card made overlay" id="new-group" aria-labelledby="new-group-title"><header><h2 id="new-group-title">New group</h2></header>${form(
    "groups/create",
    formToken,
    {},
    `<div class="name-row">${newGroupIcon("new-group-icons")}<label class="field">Name<input class="input" name="name" required maxlength="40" pattern="[a-z0-9]([a-z0-9\\-]*[a-z0-9])?" title="Lowercase letters, digits and dashes, like design" autocomplete="off" placeholder="Like design"></label></div><div class="actions"><button class="btn btn-ghost" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit">Make group</button></div>`,
    "make-group",
  )}</dialog>`

  return shell(workspace, top, "admin", "groups", body, undefined, GROUP_ICON_SCRIPT)
}

const WHOSE: Readonly<Record<CredentialOwner, string>> = {
  none: "No sign-in",
  person: "Personal accounts",
  workspace: "Shared account",
  both: "Shared or personal accounts",
}

const CAN: Readonly<Record<Level, string>> = {
  none: "off by default",
  read: "read only",
  all: "read and change",
}

const crumbs = (trail: ReadonlyArray<readonly [string, string | null]>) =>
  `<nav class="crumbs" aria-label="Breadcrumbs">${trail
    .map(([name, href]) =>
      href === null
        ? `<span aria-current="page">${escape(name)}</span>`
        : `<a href="${escape(href)}">${escape(name)}</a>`,
    )
    .join(icon("chevronRight"))}</nav>`

const choices = (
  name: string,
  label: string,
  options: ReadonlyArray<readonly [value: string, title: string, sub?: string]>,
  chosen: string,
) =>
  `<fieldset class="field"><legend>${escape(label)}</legend><div class="choices">${options
    .map(
      ([value, title, line]) =>
        `<label><input type="radio" name="${escape(name)}" value="${escape(value)}"${value === chosen ? " checked" : ""}><span><b>${escape(title)}</b>${line === undefined ? "" : `<span>${escape(line)}</span>`}</span></label>`,
    )
    .join("")}</div></fieldset>`

const levelChoices = (chosen: string) =>
  choices(
    "everyone",
    "What people can do",
    [
      ["read", "Read only"],
      ["all", "Read and change"],
    ],
    chosen,
  )

/** Connections' Workspace tab: every connection the workspace has, whose account and what people can do, its state, and which fail. */
const workspaceList = (data: WorkspaceData) => {
  const people = data.people.length

  const stateOf = (c: WorkspaceData["connections"][number]) => {
    const { status } = c

    if (status.problem !== null) return { word: "Not working", tone: "error" }

    if (c.credential === "none") return { word: "Ready", tone: "success" }

    if (status.needsApp) return { word: "Needs setup", tone: "warning" }

    if (status.workspaceSignIn === "stopped")
      return { word: "Workspace sign-in stopped", tone: "error" }

    if (status.workspaceSignIn === "missing" && c.credential === "workspace")
      return { word: "Not connected", tone: "muted" }

    if (c.credential === "workspace" || status.workspaceSignIn === "set")
      return { word: "Ready", tone: "success" }

    return {
      word: `${status.connected} of ${people} connected`,
      tone: status.connected === 0 ? "muted" : "success",
    }
  }

  const rows = data.connections
    .toSorted(
      (a, b) =>
        Number(b.status.problem !== null) - Number(a.status.problem !== null) ||
        connectionLabel(a.connection).localeCompare(connectionLabel(b.connection)),
    )
    .map((c) => {
      const label = connectionLabel(c.connection)
      const state = stateOf(c)

      return `<a class="crow" href="/connections/${encodeURIComponent(c.connection)}" data-connection="${escape(c.connection)}">${markOf(c, label, data.icons[c.connection])}<span class="name"><b>${escape(label)}</b><small>${escape(`${WHOSE[c.credential]} · ${CAN[c.everyone]}`)}</small></span>${state === null ? "" : `<span class="state is-${state.tone}">${escape(state.word)}</span>`}${icon("chevronRight")}</a>`
    })
    .join("")

  const failing = data.connections.filter((c) => c.status.problem !== null)

  return `${
    failing.length === 0
      ? ""
      : noticeHtml(
          false,
          `<p>${and(failing.map((c) => `<a href="/connections/${encodeURIComponent(c.connection)}">${escape(connectionLabel(c.connection))}</a>`))} ${failing.length === 1 ? "isn't" : "aren't"} working.</p>`,
          "broken",
        )
  }<div class="list" id="workspace">${rows}</div>`
}

const catalogPage = (workspace: string, top: SettingsTop, data: WorkspaceData) => {
  const added = new Set(data.connections.map((c) => c.connection))

  const rows = CATALOG.toSorted((a, b) => a.name.localeCompare(b.name))
    .map((p) => {
      const there = added.has(p.id)
      const href = there ? `/connections/${p.id}` : `/admin/connections/add/${p.id}`

      return `<a class="crow" href="${escape(href)}" data-provider="${escape(p.id)}" data-find="${escape(`${p.name} ${p.maker ?? ""} ${p.about} ${p.id}`.toLowerCase())}">${markOf({ connection: p.id, provider: p.id }, p.name, undefined)}<span class="name"><b>${escape(p.name)}</b><small>${escape(p.about)}</small></span>${there ? `<span class="state is-success">Added</span>` : ""}${icon("chevronRight")}</a>`
    })
    .join("")

  const body = `<div class="top">${crumbs([
    ["Connections", "/connections?tab=workspace"],
    ["Add a connection", null],
  ])}<div class="head"><h1>Add a connection</h1></div></div>
<section id="catalog"><label class="find">${icon("search")}<input class="input" id="find" type="search" placeholder="Search ${CATALOG.length} services" autocomplete="off" aria-label="Search services"></label>
<div class="list">${rows}</div>
${noMatch("services")}
<p class="small">Not here? <a href="/admin/connections/address">Add one by its address</a>.</p></section>`

  return shell(workspace, top, "admin", "connections", body, "/admin/connections/add", FIND_SCRIPT)
}

const providerPage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  data: WorkspaceData,
  p: Provider,
  formToken: string,
  notice: Notice | null,
  fields: Readonly<Record<string, string>>,
) => {
  const taken = data.connections.some((c) => c.connection === p.id)
  const name = fields["name"] ?? (taken ? `${p.id}-2` : p.id)
  const maker = p.maker ?? p.name

  const whose =
    p.signIn === "none"
      ? ""
      : choices(
          "credential",
          `Whose ${maker} account`,
          [
            [
              "person",
              "Each person connects their own",
              `Agents and apps see what that person sees in ${maker}.`,
            ],
            [
              "workspace",
              "One account for everyone",
              "An admin connects it once. Good for a shared bot account.",
            ],
          ],
          fields["credential"] ?? (p.credential === "workspace" ? "workspace" : "person"),
        )

  const registered = p.signIn === "oauth" && data.registered.includes(p.issuer.replace(/\/+$/, ""))

  const register =
    p.signIn !== "oauth" ||
    p.registration.kind !== "admin" ||
    data.platform.includes(p.issuer.replace(/\/+$/, ""))
      ? ""
      : registered
        ? `<p class="small">It uses the ${escape(maker)} OAuth app your workspace already set up.</p>`
        : `<section class="setup"><header>${headingHtml("h2", `Register an OAuth app at ${escape(maker)}`, sub("Once per workspace. You can also do it later, on its page."))}</header>
${appSteps(origin, p, clientFields(fields["clientId"] ?? ""))}</section>`

  const named = taken || name !== p.id

  const nameField = named
    ? `<label class="field">Name<input class="input" name="name" required maxlength="30" pattern="[a-z][a-z0-9\\-]*" value="${escape(name)}" autocomplete="off" spellcheck="false">${taken ? `<span class="small">${escape(p.name)} is already added as ${escape(p.id)}. Add it again under another name, for a second account or workspace.</span>` : ""}</label>`
    : ""

  const inner = `${nameField}${whose}${levelChoices(fields["everyone"] ?? p.level)}${register}<div class="actions"><button class="btn btn-primary" type="submit">Add ${escape(p.name)}</button><a class="btn btn-secondary" href="/admin/connections/add">Cancel</a></div>`

  const body = `<div class="top">${crumbs([
    ["Connections", "/connections?tab=workspace"],
    ["Add a connection", "/admin/connections/add"],
    [p.name, null],
  ])}<div class="head">${headingHtml("h1", `Add ${escape(p.name)}`, p.note === undefined ? null : sub(escape(p.note)))}</div>${saidHtml(notice, "")}</div>
${form("connections/add", formToken, named ? { provider: p.id } : { provider: p.id, name, c: name }, inner, "addform")}`

  return shell(workspace, top, "admin", "connections", body, `/admin/connections/add/${p.id}`)
}

const addressPage = (
  workspace: string,
  top: SettingsTop,
  formToken: string,
  notice: Notice | null,
  fields: Readonly<Record<string, string>>,
) => {
  const inner = `<label class="field">Name<input class="input" name="name" required maxlength="30" pattern="[a-z][a-z0-9\\-]*" title="Lowercase letters, digits and dashes, starting with a letter" placeholder="team-wiki" value="${escape(fields["name"] ?? "")}" autocomplete="off" spellcheck="false"></label>
<label class="field">MCP address<input class="input" name="url" type="url" required placeholder="https://mcp.example.com/mcp" value="${escape(fields["url"] ?? "")}" autocomplete="off" spellcheck="false"></label>
${choices(
  "credential",
  "Whose account",
  [
    [
      "person",
      "Each person connects their own",
      "OpenBelt finds out whether it signs in or takes a token.",
    ],
    ["workspace", "One account for everyone", "An admin connects it, or sets its token, once."],
    ["none", "No account", "The server takes no sign-in."],
  ],
  fields["credential"] ?? "person",
)}${levelChoices(fields["everyone"] ?? "read")}<div class="actions"><button class="btn btn-primary" type="submit">Add</button><a class="btn btn-secondary" href="/admin/connections/add">Cancel</a></div>`

  const body = `<div class="top">${crumbs([
    ["Connections", "/connections?tab=workspace"],
    ["Add a connection", "/admin/connections/add"],
    ["By address", null],
  ])}<div class="head"><h1>Add by address</h1></div>${saidHtml(notice, "")}</div>
${form("connections/add", formToken, {}, inner, "addform")}`

  return shell(workspace, top, "admin", "connections", body, "/admin/connections/address")
}

export const workspaceSettingsPage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  data: WorkspaceData,
  page: Exclude<
    WorkspacePage,
    { readonly kind: "events" | "requests" | "request" | "person" | "group" | "billing" }
  >,
  formToken: string,
  notice: Notice | null,
  fields: Readonly<Record<string, string>>,
): { readonly html: string; readonly status: number } =>
  Match.value(page).pipe(
    Match.discriminatorsExhaustive("kind")({
      people: () => ({
        html: peoplePage(workspace, top, origin, data, formToken, notice, "people"),
        status: 200,
      }),
      settings: () => ({
        html: peoplePage(workspace, top, origin, data, formToken, notice, "settings"),
        status: 200,
      }),
      groups: () => ({ html: groupsPage(workspace, top, data, formToken, notice), status: 200 }),
      sync: () => ({
        html: syncPage(workspace, top, origin, data, formToken, notice),
        status: 200,
      }),
      catalog: () => ({ html: catalogPage(workspace, top, data), status: 200 }),
      address: () => ({
        html: addressPage(workspace, top, formToken, notice, fields),
        status: 200,
      }),
      provider: ({ id }) => {
        const p = providerById(id)

        return p === undefined
          ? { html: catalogPage(workspace, top, data), status: 404 }
          : {
              html: providerPage(workspace, top, origin, data, p, formToken, notice, fields),
              status: 200,
            }
      },
    }),
  )

const BILLING_CSS = `
.bill-summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.bill-plan { display: grid; gap: 4px; }
.bill-plan-title { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs); font: var(--openbelt-type-h4); }
.bill-pill { display: inline-flex; align-items: center; height: 22px; padding: 0 9px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: color-mix(in srgb, var(--tone, var(--openbelt-color-muted)) 16%, transparent); color: var(--tone, var(--openbelt-color-muted)); font: var(--openbelt-type-label); font-size: 12px; }
.bill-pill.ok { --tone: var(--openbelt-color-success); }
.bill-pill.warn { --tone: var(--openbelt-color-warning); }
.bill-pill.bad { --tone: var(--openbelt-color-error); }
.bill-bars { display: grid; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.bill-bar-row { display: grid; gap: 6px; }
.bill-bar-head { display: flex; justify-content: space-between; gap: var(--openbelt-space-sm); font: var(--openbelt-type-label); }
.bill-bar-val { color: var(--openbelt-color-muted); font-variant-numeric: tabular-nums; }
.bill-track { height: 8px; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-subtle); overflow: hidden; }
.bill-fill { height: 100%; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-action); }
.bill-fill.near { background: var(--openbelt-color-warning); }
.bill-fill.over { background: var(--openbelt-color-error); }
.bill-tiers { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--openbelt-space-sm); }
@media (max-width: 680px) { .bill-tiers { grid-template-columns: minmax(0, 1fr); } }
.bill-tier { display: flex; flex-direction: column; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.bill-tier.current { border-color: var(--openbelt-color-action); }
.bill-tier-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-xs); }
.bill-tier-head h3 { font: var(--openbelt-type-h5); }
.bill-tier-price { font: var(--openbelt-type-h4); font-variant-numeric: tabular-nums; }
.bill-tier ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.bill-tier li { display: flex; align-items: center; gap: 6px; }
.bill-tier li .icon { width: 14px; height: 14px; flex: none; color: var(--openbelt-color-success); }
.bill-tier-foot { margin-top: auto; padding-top: var(--openbelt-space-xs); }
`

const billingStatusLabel = (enabled: boolean, status: BillingSnapshot["record"]["status"]) => {
  if (!enabled) return { label: "Self-hosted", tone: "ok" }

  return Match.value(status).pipe(
    Match.when("active", () => ({ label: "Active", tone: "ok" })),
    Match.when("trialing", () => ({ label: "Trialing", tone: "ok" })),
    Match.when("past_due", () => ({ label: "Past due", tone: "warn" })),
    Match.when("canceled", () => ({ label: "Canceled", tone: "bad" })),
    Match.when("unpaid", () => ({ label: "Unpaid", tone: "bad" })),
    Match.when("incomplete", () => ({ label: "Incomplete", tone: "warn" })),
    Match.when("free", () => ({ label: "Free", tone: "" })),
    Match.exhaustive,
  )
}

const billingFeature = (text: string) => `<li>${icon("check")}<span>${escape(text)}</span></li>`

const usageMeter = (
  label: string,
  used: number,
  max: number | null,
  format: (n: number) => string,
) => {
  const pct = max === null || max <= 0 ? 0 : Math.min(100, Math.round((used / max) * 100))
  // Red only past the limit (after a downgrade); at it, as a solo Personal workspace always is, it's a warning, not an error.
  const tone = max !== null && used > max ? "over" : max !== null && pct >= 80 ? "near" : ""

  const cap =
    max === null ? `${format(used)} used (unlimited)` : `${format(used)} of ${format(max)}`

  return `<div class="bill-bar-row" data-meter="${escape(label.toLowerCase())}"><div class="bill-bar-head"><span>${escape(label)}</span><span class="bill-bar-val">${escape(cap)}</span></div><div class="bill-track"><div class="bill-fill${tone === "" ? "" : ` ${tone}`}" style="width:${max === null ? 0 : pct}%"></div></div></div>`
}

export const billingPage = (
  workspace: string,
  top: SettingsTop,
  data: BillingSnapshot,
  formToken: string,
  notice: Notice | null,
  checkoutState: string | null,
) => {
  const effective = data.enabled ? PLANS[data.record.effectivePlan] : PLANS.enterprise
  const badge = billingStatusLabel(data.enabled, data.record.status)

  const banner =
    notice !== null
      ? saidHtml(notice, "")
      : checkoutState === "success"
        ? saidHtml(
            doneNotice("Checkout finished. Your workspace plan updates when Stripe confirms."),
            "",
          )
        : checkoutState === "cancel"
          ? saidHtml(refusedNotice("Checkout was canceled. No changes were made."), "")
          : data.enabled && data.record.status === "past_due"
            ? saidHtml(
                refusedNotice(
                  "A recent payment failed. Open Manage Billing to update your payment method.",
                ),
                "",
              )
            : ""

  const portalButton =
    data.enabled && data.record.stripeCustomerId !== null
      ? form(
          "billing/portal",
          formToken,
          {},
          `<button class="btn btn-secondary" type="submit">Manage Billing</button>`,
          "",
        )
      : ""

  const currentLine = !data.enabled
    ? `<span class="small">Self-hosted mode: all features unlocked.</span>`
    : data.record.currentPeriodEnd !== null
      ? `<span class="small">Current period ends ${escape(day(data.record.currentPeriodEnd))}</span>`
      : ""

  const summary = `<section id="billing-summary"><div class="bill-summary"><div class="bill-plan"><div class="bill-plan-title"><span>${escape(data.enabled ? effective.label : "Self-hosted")}</span><span class="bill-pill${badge.tone === "" ? "" : ` ${badge.tone}`}">${escape(badge.label)}</span></div>${currentLine}</div><div class="actions">${portalButton}</div></div></section>`

  const meters = `<section id="billing-usage"><header>${headingHtml("h2", "Usage")}</header><div class="bill-bars">${usageMeter(
    "People",
    data.usage.people,
    data.enabled ? data.limits.maxPeople : null,
    (n) => String(n),
  )}${usageMeter("Apps", data.usage.apps, data.enabled ? data.limits.maxApps : null, (n) =>
    String(n),
  )}${usageMeter(
    "Storage",
    data.usage.storageBytes,
    data.enabled ? data.limits.maxStorageBytes : null,
    sizeOf,
  )}</div></section>`

  const tierCard = (spec: {
    readonly id: Plan
    readonly name: string
    readonly price: string
    readonly items: ReadonlyArray<string>
    readonly action: string
  }) => {
    const isCurrent = data.enabled && data.record.effectivePlan === spec.id

    return `<div class="bill-tier${isCurrent ? " current" : ""}" data-plan="${spec.id}"><div class="bill-tier-head"><h3>${escape(spec.name)}</h3><span class="bill-tier-price">${escape(spec.price)}</span></div><ul>${spec.items.map(billingFeature).join("")}</ul><div class="bill-tier-foot">${spec.action}</div></div>`
  }

  const upgradeButton = () => {
    if (!data.enabled) return `<span class="small">Unlocked on self-hosted servers</span>`

    if (data.record.effectivePlan === "pro" && data.record.status !== "canceled")
      return `<span class="bill-pill ok">Current plan</span>`

    if (data.record.effectivePlan === "enterprise") return ""

    return form(
      "billing/checkout",
      formToken,
      { plan: "pro" },
      `<button class="btn btn-primary" type="submit"${data.priceConfigured ? "" : " disabled"}>Upgrade to Pro</button>`,
      "",
    )
  }

  const tiers = `<section id="billing-plans"><header>${headingHtml("h2", "Plans")}</header><div class="bill-tiers">${tierCard(
    {
      id: "personal",
      name: "Personal",
      price: "Free",
      items: ["1 workspace, 1 person", "Up to 100 apps", "250 MB storage", "Private apps"],
      action:
        data.enabled && data.record.effectivePlan === "personal"
          ? `<span class="bill-pill ok">Current plan</span>`
          : portalButton !== ""
            ? `<span class="small">Change plan in Manage Billing</span>`
            : `<span class="small">Included by default</span>`,
    },
  )}${tierCard({
    id: "pro",
    name: "Pro",
    price: "$29 / mo",
    items: [
      "Up to 25 people, no per-seat fees",
      "Unlimited apps and 10 GB storage",
      "Public apps on openbelt.page",
      "Group access rules and Okta or Entra ID sync",
    ],
    action: upgradeButton(),
  })}${tierCard({
    id: "enterprise",
    name: "Enterprise",
    price: "Custom",
    items: [
      "Unlimited people, apps and storage",
      "Dedicated hosting or self-hosted support",
      "Security review and direct support",
    ],
    action: `<a class="btn btn-secondary" href="mailto:hello@openbelt.com?subject=OpenBelt%20Enterprise">Contact sales</a>`,
  })}</div></section>`

  const body = `<div class="top"><div class="head">${headingHtml("h1", "Billing")}</div>${banner}</div>${summary}${meters}${tiers}`

  return frame({
    title: `Billing · ${workspace} · OpenBelt`,
    css: BILLING_CSS,
    top,
    workspace,
    nav: "admin",
    here: "billing",
    body,
    address:
      'if (location.pathname !== "/admin/billing") history.replaceState(null, "", "/admin/billing" + location.hash)',
    script: "",
  })
}

/** How many of a group's people its page lists at first, so what it can use stays in sight; Show more adds MEMBERS_MORE. */
export const MEMBERS_PAGE = 10

const MEMBERS_MORE = 50

/** Which of a group's people its page lists: the first page or more matching `q` (name or email), and how many match. */
export type MemberList = {
  readonly q: string
  readonly people: ReadonlyArray<Member>
  readonly matching: number
}

export const groupPage = (
  workspace: string,
  top: SettingsTop,
  data: WorkspaceData,
  name: string,
  formToken: string,
  notice: Notice | null,
  list: MemberList,
) => {
  const back = crumbs([
    ["Groups", "/admin/groups"],
    [name, null],
  ])

  const group = data.groups.find((g) => g.name === name)

  if (group === undefined)
    return shell(
      workspace,
      top,
      "admin",
      "groups",
      `<div class="top">${back}<div class="head">${headingHtml("h1", `No group ${escape(name)}`, sub(`${escape(workspace)} has no group of that name: it may have been deleted.`))}</div>${saidHtml(notice, "")}</div>`,
      `/admin/groups/${name}`,
    )

  const synced = group.source === "scim"
  const address = `/admin/groups/${encodeURIComponent(name)}`
  // Who the effective-access lines name (the people this page loaded); the counts and the list come from the group itself.
  const members = data.people.filter((p) => p.groups.includes(name))
  const count = group.members.length
  const own = data.connections.filter((c) => c.groups[name] !== undefined)

  const levelRow = (c: WorkspaceData["connections"][number]) => {
    const label = connectionLabel(c.connection)
    const set = c.groups[name]
    const setting = set ?? c.everyone

    const why =
      set === undefined
        ? `${LEVEL_WORD[c.everyone]}, from everyone`
        : `${LEVEL_WORD[set]} for this group`

    return `<div class="setting" data-connection="${escape(c.connection)}" data-level="${setting}"><div class="conn">${markOf({ connection: c.connection }, label, data.icons[c.connection])}<div><b>${escape(label)}</b><span class="small">${why}</span>${differLine(members, c.result, setting)}</div></div>${form("access", formToken, { connection: c.connection, who: `group:${name}` }, levelSelect(`${name} on ${label}`, set ?? "", "No exception"), "")}</div>`
  }

  const levels =
    data.connections.length === 0
      ? `<div class="empty-row">No connections yet</div>`
      : `<div class="list">${data.connections.map(levelRow).join("")}</div>`

  // Thousands of people fit: the page lists the first page of those matching the search, and Show more asks for the next.
  const shown = list.people.length

  const listHref = (more: number) => {
    const params = new URLSearchParams()

    if (list.q !== "") params.set("q", list.q)

    if (more > MEMBERS_PAGE) params.set("shown", String(more))

    return `${address}${params.size === 0 ? "" : `?${params.toString()}`}`
  }

  const memberRow = (p: Member) =>
    `<div class="member" data-person="${escape(p.email)}">${whoHtml(p, data.me).replace('<span class="who">', `<span class="who">${avatar(p)}`)}${synced ? "" : form("groups/remove", formToken, { group: name, person: p.email }, `<button class="btn btn-ghost btn-square" type="submit" aria-label="Take ${escape(p.email)} out of this group" title="Take out of this group">${icon("x")}</button>`, "")}</div>`

  const nobody =
    count === 0
      ? `<div class="member nobody"><span class="who"><span class="mark tint" style="--hue:150">${icon("users")}</span><span><b>Nobody yet</b><small>${synced ? "Your directory hasn't put anyone in it" : "People you add get what this group can use"}</small></span></span></div>`
      : ""

  const foot =
    count === 0
      ? `<div id="members-foot" hidden></div>`
      : list.matching === 0
        ? `<div class="mfoot" id="members-foot"><span class="small">Nobody matches.</span></div>`
        : shown < list.matching
          ? `<div class="mfoot" id="members-foot"><span class="small">${shown.toLocaleString("en")} of ${list.matching.toLocaleString("en")}</span><a class="btn btn-secondary showmore" id="more" href="${escape(listHref(shown + MEMBERS_MORE))}">Show more</a></div>`
          : `<div id="members-foot" hidden></div>`

  const find =
    count > 8 || list.q !== ""
      ? `<form class="mfind" method="get" action="${escape(address)}"><label class="find">${icon("search")}<input class="input" id="mfind" name="q" type="search" value="${escape(list.q)}" placeholder="Search ${count.toLocaleString("en")} people" autocomplete="off" aria-label="Search this group's people"></label></form>`
      : ""

  const addable = !synced

  const addButton = addable
    ? `<button class="btn btn-secondary" type="button" data-open="add-people">${icon("plus")}Add people</button>`
    : ""

  // Add people: a search of the whole workspace (/admin/groups/<name>/people), the picked kept as chips, and pasted emails;
  // ADD_PEOPLE_SCRIPT sends them all as one people field.
  const addSheet = addable
    ? `<dialog class="card made overlay add-people" id="add-people" aria-labelledby="add-people-title" data-people="${escape(address)}/people"><header><h2 id="add-people-title">Add people</h2></header>${form(
        "groups/add",
        formToken,
        { group: name, people: "" },
        `<div class="picked" data-picked hidden></div><label class="find">${icon("search")}<input class="input" type="search" placeholder="Search people" autocomplete="off" aria-label="Search people"></label><div class="list picks" data-found></div><p class="small" data-note>Loading…</p><textarea class="input" data-paste rows="3" placeholder="ana@example.com, ben@example.com" aria-label="Emails to add" hidden></textarea><div class="add-foot"><button class="btn btn-ghost" type="button" data-paste-open>Paste emails</button><div class="actions"><button class="btn btn-ghost" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit" data-add disabled>Add</button></div></div>`,
        "",
      )}</dialog>`
    : ""

  const people = count === 1 ? "1 person" : `${count.toLocaleString("en")} people`

  const remove = synced
    ? ""
    : `<section id="delete-group"><div class="list"><div class="setting"><div><b>Delete this group</b><span class="small">${count === 0 ? "Nobody is in it yet." : `Takes its ${people} out of it.`}</span></div>${confirmed(
        "Delete",
        `Deleting ${name} takes ${count === 1 ? "its 1 person" : `its ${count} people`} out of it and drops its levels; their access goes back to the rest of their settings.`,
        form(
          "groups/delete",
          formToken,
          { name },
          `<!--warning--><button class="btn btn-secondary btn-danger" type="submit">Delete ${escape(name)}</button>`,
          "",
        ),
      )}</div></div></section>`

  const current = groupIcon(group)

  const picker = groupIconPicker(
    "group-icons",
    `Icon for ${name}`,
    current,
    (choice) => `type="submit" name="icon" value="${choice}"`,
    group.icon === undefined
      ? ""
      : `<div class="gfoot"><button class="btn btn-ghost btn-sm" type="submit" name="icon" value="">Reset</button></div>`,
  )

  const iconForm = form("groups/icon", formToken, { name }, picker, "")

  const set =
    own.length === 0
      ? "workspace default everywhere"
      : `${own.length} ${own.length === 1 ? "exception" : "exceptions"}`

  const about = `${people} · ${set}`

  const body = `<div class="top">${back}<div class="head"><div class="pp-head g-head">${groupTileButton(current, "group-icons", `Change ${name}'s icon`, " lg")}<div>${headingHtml("h1", `${escape(name)}${synced ? `<span class="badge">${icon("lock")}From your directory</span>` : ""}`, sub(about))}</div></div></div>${saidHtml(notice, "")}</div>
<section id="members"><header class="sect"><h2>People in this group <span class="count">${count.toLocaleString("en")}</span></h2>${addButton}</header>${find}<div class="list" id="member-rows">${nobody}${list.people.map(memberRow).join("")}</div>${foot}</section>${addSheet}
<section id="levels" class="pp-levels"><header class="sect"><h2>What this group can use</h2></header>${levels}</section>
${remove}
${iconForm}`

  return shell(
    workspace,
    top,
    "admin",
    "groups",
    body,
    listHref(shown),
    `${GROUP_ICON_SCRIPT}${MEMBERS_SCRIPT}${addable ? ADD_PEOPLE_SCRIPT : ""}`,
  )
}

const support = (trace: string, detail = "") =>
  `<details class="trace"><summary>Technical details</summary>${detail === "" ? "" : `<p>${escape(detail)}</p>`}<p>Trace ${escape(trace)}</p></details>`

export const deniedPage = (
  workspace: string,
  top: SettingsTop,
  title: string,
  message: string,
  trace: string,
) =>
  shell(
    workspace,
    top,
    top.viewer === null ? "none" : "member",
    "",
    `<div class="head denied">${headingHtml("h1", escape(title), sub(escape(message)), { cls: "lead" })}${support(trace)}</div>`,
  )

const EVENTS_SCRIPT = `
const filters = [...document.querySelectorAll('.event-filter')];
for (const filter of filters) {
  const input = filter.querySelector('input');
  const values = [...filter.querySelectorAll('.event-values a')];
  const count = filter.querySelector('[data-filter-count]');
  const narrow = () => {
    const q = input.value.trim().toLowerCase();
    let matches = 0;
    for (const value of values) {
      const match = value.textContent.toLowerCase().includes(q);
      value.hidden = !match || matches >= 40;
      if (match) matches++;
    }
    count.textContent = matches === 0 ? 'No matching values' : matches > 40 ? 'Showing 40 of ' + matches + '. Type to narrow the list.' : matches + (matches === 1 ? ' value' : ' values');
  };
  input.addEventListener('input', narrow);
  filter.addEventListener('toggle', () => {
    if (!filter.open) return;
    for (const other of filters) if (other !== filter) other.open = false;
    const picker = filter.querySelector('.event-picker');
    picker.classList.remove('is-end');
    if (picker.getBoundingClientRect().right > document.documentElement.clientWidth - 16) picker.classList.add('is-end');
    input.value = '';
    narrow();
    input.focus();
  });
  narrow();
}
document.addEventListener('click', e => {
  for (const filter of filters) if (!filter.contains(e.target)) filter.open = false;
});
const chart = document.querySelector('.event-chart');
if (chart) {
  const start = Date.parse(chart.dataset.start);
  const step = Number(chart.dataset.hours) * 3600000;
  const plot = chart.querySelector('.chart-plot');
  const tip = chart.querySelector('.chart-tip');
  const bars = [...chart.querySelectorAll('.chart-bars > div')];
  const series = [...chart.querySelectorAll('.chart-legend .lg-i')].map(e => ({ name: e.querySelector('.lg-name').textContent, tone: e.dataset.tone }));
  const ticks = chart.querySelector('.chart-x');
  const day = { weekday: 'short', day: 'numeric' };
  const clock = { hour: 'numeric', minute: '2-digit' };
  bars.forEach((bar, i) => {
    const at = new Date(start + i * step);
    const hour = at.getHours();
    const mark = step > 3600000 ? hour < step / 3600000 : hour % 6 === 0;
    if (!mark) return;
    const label = document.createElement('span');
    label.style.left = (i / bars.length * 100) + '%';
    label.textContent = step > 3600000 ? at.toLocaleDateString([], day) : at.toLocaleTimeString([], clock);
    ticks.append(label);
  });
  const row = (tone, name, n) => {
    const line = document.createElement('span');
    const sw = document.createElement('i');
    sw.className = 'chart-sw';
    if (tone !== null) sw.dataset.tone = tone;
    const em = document.createElement('em');
    em.textContent = name;
    const strong = document.createElement('strong');
    strong.textContent = n.toLocaleString();
    line.append(sw, em, strong);
    return line;
  };
  let shown = -1;
  const show = i => {
    if (i === shown) return;
    shown = i;
    for (const [j, bar] of bars.entries()) bar.classList.toggle('is-on', j === i);
    plot.classList.toggle('is-on', i >= 0);
    tip.hidden = i < 0;
    if (i < 0) return;
    const n = bars[i].dataset.n.split(',').map(Number);
    const from = new Date(start + i * step);
    const to = new Date(start + (i + 1) * step);
    const head = document.createElement('b');
    head.textContent = from.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ', ' + from.toLocaleTimeString([], clock) + '–' + to.toLocaleTimeString([], clock);
    const calls = n.reduce((a, b) => a + b, 0);
    if (calls === 0) {
      const none = document.createElement('span');
      none.textContent = 'No calls';
      tip.replaceChildren(head, none);
    } else tip.replaceChildren(head, row(null, 'Calls', calls), ...series.map((s, j) => [s, n[j]]).filter(([, v]) => v > 0).reverse().map(([s, v]) => row(s.tone, s.name, v)));
    const box = plot.getBoundingClientRect();
    const x = (i + 0.5) / bars.length * box.width;
    const w = tip.offsetWidth;
    tip.style.left = Math.max(0, Math.min(box.width - w, x + 12 + w > box.width ? x - w - 12 : x + 12)) + 'px';
  };
  const at = e => {
    const box = plot.getBoundingClientRect();
    show(Math.min(bars.length - 1, Math.max(0, Math.floor((e.clientX - box.left) / box.width * bars.length))));
  };
  plot.addEventListener('pointermove', at);
  plot.addEventListener('pointerdown', at);
  plot.addEventListener('pointerleave', () => show(-1));
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') for (const filter of filters) {
    if (filter.open) {
      filter.open = false;
      filter.querySelector('summary').focus();
    }
  }
});
`

/** A round number a little over the tallest bar, so the axis reads 0, half and it. */
const chartTop = (tallest: number) => {
  const power = 10 ** Math.floor(Math.log10(Math.max(tallest, 1)))

  return (
    [1, 2, 3, 4, 5, 6, 8, 10].map((step) => step * power).find((top) => top >= tallest) ?? tallest
  )
}

/**
 * Activity's chart: the matching calls over 24 hours or 7 days, stacked by the top 4 apps, people or agents and the rest. Each
 * bar carries its numbers (data-n) for the tooltip; the page's script writes the times in the viewer's own time zone.
 */
const eventsChart = (
  data: EventsData,
  filterHref: (name: "app" | "person" | "agent", value: string) => string,
) => {
  const { chart, shown } = data

  const chartHref = (change: Partial<Record<"split" | "range", string>>) =>
    `/admin/events?${new URLSearchParams({ ...shown, ...change, page: "0" }).toString()}`

  const named = (series: EventsChart["series"][number]) =>
    series.other
      ? "Other"
      : series.value !== ""
        ? series.value
        : shown.split === "app"
          ? "No app"
          : shown.split === "agent"
            ? "Connection calls"
            : "Unknown"

  const legend = chart.series
    .map((series) => {
      const inner = `<i class="chart-sw" data-tone="${series.tone}"></i><span class="lg-name">${escape(named(series))}</span><span class="lg-n">${series.calls.toLocaleString("en-US")}</span>`

      return series.other || series.value === "" || shown[shown.split] === series.value
        ? `<span class="lg-i" data-tone="${series.tone}">${inner}</span>`
        : `<a class="lg-i" data-tone="${series.tone}" href="${escape(filterHref(shown.split, series.value))}" title="Show only ${escape(series.value)}">${inner}</a>`
    })
    .join("")

  const top = chartTop(Math.max(0, ...chart.bars.map((bar) => bar.reduce((sum, n) => sum + n, 0))))

  const bars = chart.bars
    .map((bar) => {
      const calls = bar.reduce((sum, n) => sum + n, 0)

      return `<div data-n="${bar.join(",")}"><div class="chart-stack" style="height:${((calls / top) * 100).toFixed(1)}%">${bar
        .map((n, i) =>
          n === 0 ? "" : `<i data-tone="${chart.series[i]?.tone ?? 0}" style="flex:${n}"></i>`,
        )
        .join("")}</div></div>`
    })
    .join("")

  const seg = (
    key: "split" | "range",
    label: string,
    options: ReadonlyArray<readonly [string, string]>,
  ) =>
    `<nav class="seg" aria-label="${label}">${options
      .map(
        ([value, text]) =>
          `<a href="${escape(chartHref({ [key]: value }))}"${shown[key] === value ? ' aria-current="true"' : ""}>${text}</a>`,
      )
      .join("")}</nav>`

  const span = shown.range === "24h" ? "24 hours" : "7 days"

  return `<section class="event-chart" aria-label="Calls over time" data-start="${chart.start}" data-hours="${chart.hours}"><div class="chart-head"><h2>Calls <small>${chart.calls.toLocaleString("en-US")} in the last ${span}</small></h2>${seg(
    "range",
    "Time",
    [
      ["24h", "24 h"],
      ["7d", "7 d"],
    ],
  )}</div><div class="chart-sub">${seg("split", "Split by", [
    ["app", "App"],
    ["person", "Person"],
    ["agent", "Agent"],
  ])}<div class="chart-legend">${legend}</div></div><div class="chart" aria-hidden="true"><div class="chart-y"><span>${top.toLocaleString("en-US")}</span><span>${(top / 2).toLocaleString("en-US")}</span><span>0</span></div><div class="chart-plot"><div class="chart-grid"><i></i><i></i><i></i></div><div class="chart-bars">${bars}</div>${chart.calls === 0 ? `<p class="chart-none">No matching calls in the last ${span}</p>` : ""}<div class="chart-tip" hidden></div></div><div class="chart-x"></div></div></section>`
}

const emailInitials = (who: string) =>
  (who.split("@")[0] ?? "")
    .split(/[. _-]+/)
    .map((part) => part[0] ?? "")
    .slice(0, 2)
    .join("")
    .toUpperCase()

const DOT_LABEL = { ok: "", wait: ' aria-label="Waiting"', bad: ' aria-label="A problem"' } as const

/**
 * How each syncing directory goes: a failure since its last success (bad), no request yet (wait), or fine. The tab's dot is the
 * worst of them. A request logged before tokens were recorded counts for each directory whose token is older than it.
 */
const syncState = (scim: WorkspaceData["scim"]) => {
  const live = scim.tokens.filter((t) => t.revoked === null)

  const failingOf = (id: string) => {
    const made = live.find((t) => t.id === id)?.created ?? ""
    const mine = scim.recent.filter((r) => r.token === id || (r.token === null && r.at >= made))
    const lastOk = mine.findIndex((r) => r.status < 400)

    return mine.slice(0, lastOk === -1 ? mine.length : lastOk).filter((r) => r.status >= 400)
  }

  const stateOf = (t: (typeof live)[number]) =>
    failingOf(t.id).length > 0 ? "bad" : t.lastUsed === null ? "wait" : "ok"

  const traces = new Set(live.flatMap((t) => failingOf(t.id).map((r) => r.trace)))
  const states = live.map(stateOf)

  const worst = states.includes("bad") ? "bad" : states.includes("wait") ? "wait" : "ok"

  return {
    live,
    stateOf,
    failingOf,
    failing: scim.recent.filter((r) => traces.has(r.trace)),
    dot:
      live.length === 0
        ? ""
        : `<span class="sdot${worst === "ok" ? "" : ` ${worst}`}"${DOT_LABEL[worst]}></span>`,
  }
}

/** People's tabs: the people, the groups they're in, and Sync, with a dot for how syncing goes. */
const peopleTabs = (on: "people" | "groups" | "sync", scim: WorkspaceData["scim"]) => {
  const sync = `Sync${syncState(scim).dot}`

  return `<nav class="tabs" aria-label="People">${(
    [
      ["people", "/admin/people", "People"],
      ["groups", "/admin/groups", "Groups"],
      ["sync", "/admin/sync", sync],
    ] as const
  )
    .map(
      ([key, href, text]) =>
        `<a href="${href}"${key === on ? ' aria-current="page"' : ""}>${text}</a>`,
    )
    .join("")}</nav>`
}

/** Whose token a connection call ran with, or undefined when it was refused before it ran ("-"). */
const runsAsLabel = (runsAs: string) =>
  Match.value(runsAs).pipe(
    Match.when("workspace", () => "Workspace token"),
    Match.when("me", () => "Personal token"),
    Match.when("none", () => "No token"),
    Match.orElse(() => undefined),
  )

/**
 * Who made an event, with its mark: a person on a page, a named agent or the openbelt CLI, else the API token it came with,
 * else the MCP client's own name; for a connection call, made by an app, whose token it ran with (none when refused before
 * it ran).
 */
const callerOf = (event: WorkspaceEvent) => {
  if (event.source === "connections") {
    const runsAs = runsAsLabel(event.client)

    return runsAs === undefined ? undefined : { mark: icon("key"), name: runsAs }
  }

  if (event.client === "page") return { mark: icon("user"), name: "Browser" }

  const client = event.client || "Unknown client"
  const agent = agentOf(client)

  if (agent !== undefined)
    return { mark: agent.id === "openbelt-cli" ? icon("terminal") : agent.mark, name: agent.name }

  if (event.token !== "") return { mark: icon("key"), name: `Token "${event.token}"` }

  if (event.client === "api") return { mark: icon("key"), name: "HTTP API" }

  return { mark: icon("bot"), name: client }
}

export const eventsPage = (
  workspace: string,
  top: SettingsTop,
  data: EventsData,
  notice: Notice | null,
) => {
  const { shown } = data

  const href = (page: number) =>
    `/admin/events?${new URLSearchParams({ ...shown, page: String(page) }).toString()}`

  const fields = [
    {
      name: "person",
      label: "Person",
      glyph: "users",
      values: data.people.map((value) => [value, value] as const),
    },
    {
      name: "tool",
      label: "Tool",
      glyph: "settings",
      values: data.tools.map((value) => [value, value] as const),
    },
    {
      name: "app",
      label: "App",
      glyph: "grid",
      values: data.apps.map((value) => [value, value] as const),
    },
    {
      name: "agent",
      label: "Agent",
      glyph: "bot",
      values: data.agents.filter((value) => value !== "").map((value) => [value, value] as const),
    },
    {
      name: "outcome",
      label: "Result",
      glyph: "circleCheck",
      values: [
        ["ok", "Success"],
        ["errors", "Errors"],
        ["refused", "Refused"],
      ],
    },
    {
      name: "source",
      label: "Source",
      glyph: "plug",
      values: [
        ["tools", "OpenBelt tools"],
        ["connections", "Connections"],
      ],
    },
  ] as const

  const filterHref = (name: (typeof fields)[number]["name"], value: string) =>
    `/admin/events?${new URLSearchParams({ ...shown, [name]: value, page: "0" }).toString()}`

  const pickers = fields
    .map(({ name, label, glyph, values }) => {
      const options = [
        ...new Map([
          ...values,
          ...(shown[name] === "" || shown[name] === "all"
            ? []
            : [
                [
                  shown[name],
                  values.find(([value]) => value === shown[name])?.[1] ?? shown[name],
                ] as const,
              ]),
        ]).entries(),
      ]
        .filter(([value]) => value !== "")
        .toSorted((a, b) => a[1].localeCompare(b[1]))

      return `<details class="event-filter" data-filter="${name}"><summary class="btn btn-secondary">${icon(glyph)}${label}</summary><div class="event-picker"><label class="visually-hidden" for="filter-${name}">Search ${label.toLowerCase()}</label><input class="input" id="filter-${name}" type="search" placeholder="Search ${label.toLowerCase()}…" autocomplete="off"><div class="event-values">${options.map(([value, text]) => `<a href="${escape(filterHref(name, value))}"${shown[name] === value ? ' aria-current="true"' : ""}>${escape(text)}</a>`).join("")}</div><span class="small" data-filter-count></span></div></details>`
    })
    .join("")

  const chips = fields
    .flatMap(({ name, label, values }) => {
      if (shown[name] === "" || shown[name] === "all") return []

      const selectedLabel = values.find(([value]) => value === shown[name])?.[1] ?? shown[name]

      return `<a class="btn btn-secondary event-chip" href="${escape(filterHref(name, name === "source" || name === "outcome" ? "all" : ""))}" aria-label="Remove ${label} ${escape(selectedLabel)}"><span class="muted">${label}</span>${escape(selectedLabel)}${icon("x")}</a>`
    })
    .join("")

  const rows = data.events
    .map((event) => {
      const ok = event.outcome === "ok"
      const refused = event.outcome === "refused"

      const state = ok
        ? "Success"
        : refused
          ? "Refused"
          : event.outcome === "invalid"
            ? "Invalid"
            : event.outcome === "defect"
              ? "Internal error"
              : "Failed"

      const letters = emailInitials(event.person)

      const tool = event.source === "tools"
      const via = event.client || "Unknown client"
      const caller = callerOf(event)
      const connection = event.tool.split(".")[0] ?? event.tool

      const duration =
        event.ms >= 1000
          ? `${(event.ms / 1000).toFixed(1)} s`
          : `${event.ms.toLocaleString("en-US")} ms`

      return `<li class="event" data-trace="${escape(event.trace)}"><details><summary><span class="event-action" title="${tool ? "OpenBelt tool" : `${escape(connection)} connection`}">${tool ? LOGO_MARK : markOf({ connection }, connection, undefined)}<code>${escape(event.tool)}</code></span><span class="event-app">${event.app === "" ? '<span class="event-none" aria-label="No app">–</span>' : `<span class="agent-mark" aria-hidden="true">${icon("grid")}</span><span>${escape(event.app)}</span>`}</span><span class="event-person"><span class="avatar avatar-sm" style="${tintStyle(event.person)}" aria-hidden="true">${escape(letters)}</span><span>${escape(event.person)}</span></span><span class="event-client"${tool ? ` title="${escape(via)}"` : ""}>${caller === undefined ? "" : `<span class="agent-mark" aria-hidden="true">${caller.mark}</span><span>${escape(caller.name)}</span>`}</span>${event.app === "" && caller === undefined ? "" : `<span class="event-sub">${event.app === "" ? "" : `<span>${escape(event.app)}</span>`}${caller === undefined ? "" : `<span>${escape(caller.name)}</span>`}</span>`}<span class="state ${ok ? "is-success" : refused ? "is-warning" : "is-error"}">${state}</span><span class="event-duration num${event.ms >= 1000 ? " is-slow" : ""}">${duration}</span><time class="event-when num" datetime="${escape(event.at)}" title="${escape(moment(event.at))}">${escape(since(event.at))}</time>${icon("chevronDown")}</summary><div class="event-detail"><dl><div><dt>Person</dt><dd>${escape(event.person)}</dd></div>${tool ? `<div><dt>Client</dt><dd>${escape(via)}</dd></div>${event.token === "" ? "" : `<div><dt>Token</dt><dd>${escape(event.token)}</dd></div>`}` : caller === undefined ? "" : `<div><dt>Runs as</dt><dd>${escape(caller.name)}</dd></div>`}${event.app === "" ? "" : `<div><dt>App</dt><dd>${escape(event.app)}</dd></div>`}<div><dt>When</dt><dd>${escape(moment(event.at))}</dd></div><div><dt>Duration</dt><dd><span>${event.ms.toLocaleString("en-US")} ms</span></dd></div><div><dt>Trace</dt><dd><code>${escape(event.trace)}</code></dd></div></dl>${event.error === "" ? "" : `<div class="is-error"><h3>Reason</h3><pre>${escape(event.error)}</pre></div>`}${event.args === "" ? "" : `<div><h3>Arguments</h3><pre>${escape(event.args)}</pre></div>`}</div></details></li>`
    })
    .join("")

  const chart = eventsChart(data, filterHref)

  const body = `<div class="top"><div class="head head-act"><h1>Activity</h1><div class="actions"><a class="btn btn-secondary" href="${escape(href(shown.page))}">Refresh</a></div></div>${saidHtml(notice, "")}</div>
<div class="event-controls"><div class="event-bar"><form class="find event-search" method="get" action="/admin/events">${icon("search")}<label class="visually-hidden" for="event-query">Search events</label><input class="input" id="event-query" type="search" name="q" value="${escape(shown.q)}" placeholder="Search tools, people, apps…" aria-label="Search events">${[...fields.map(({ name }) => [name, shown[name]] as const), ["split", shown.split] as const, ["range", shown.range] as const].map(([name, value]) => `<input type="hidden" name="${name}" value="${escape(value)}">`).join("")}</form><div class="event-shortcuts">${pickers}</div><span class="event-count">${data.total.toLocaleString("en-US")} matching ${data.total === 1 ? "event" : "events"}</span></div><div class="event-chips">${chips}${chips === "" && shown.q === "" ? "" : '<a class="btn btn-ghost" href="/_settings/events">Clear</a>'}</div></div>
${chart}<section class="event-feed" aria-label="Events">${rows === "" ? `<div class="event-empty">${headingHtml("h2", "No matching events", sub("Try another search or clear the filters."))}</div>` : `<div class="event-cols" aria-hidden="true"><span>Event</span><span>App</span><span>Person</span><span>Client</span><span>Result</span><span class="num">Duration</span><span class="num">When</span><span></span></div><ol class="event-list">${rows}</ol>`}<div class="event-footer"><span class="small">${data.total === 0 ? "0" : `${(shown.page * 50 + 1).toLocaleString("en-US")}–${Math.min((shown.page + 1) * 50, data.total).toLocaleString("en-US")}`} of ${data.total.toLocaleString("en-US")}</span><div class="actions">${shown.page === 0 ? "" : `<a class="btn btn-secondary" href="${escape(href(shown.page - 1))}">Previous</a>`}${(shown.page + 1) * 50 >= data.total ? "" : `<a class="btn btn-secondary" href="${escape(href(shown.page + 1))}">Next</a>`}</div></div></section>
`

  // Nothing ever happened: no search, filters, count or pages to work, just the page's empty state.
  const none = `<div class="top"><div class="head"><h1>Activity</h1></div>${saidHtml(notice, "")}</div>
<section class="empty boxed">${tiles(icon("activity"))}<b>No events yet</b><p>Every tool call your agents make shows here.</p></section>`

  return shell(
    workspace,
    top,
    "admin",
    "events",
    data.retained === 0 ? none : body,
    href(shown.page),
    EVENTS_SCRIPT,
  )
}

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`

const requestHref = (connection: string, want: Want) =>
  `/admin/requests/${encodeURIComponent(connection)}/${want}`

const NO_REQUESTS = `<section id="requests" class="empty boxed">${tiles(icon("inbox"))}<b>No requests</b><p>When someone asks for a connection they can't use, it shows here.</p></section>`

/** Requests: a row per connection and level asked for, with who asked and when; each opens its review. */
export const requestsPage = (
  workspace: string,
  top: SettingsTop,
  data: AsksData,
  notice: Notice | null,
) => {
  const row = (g: AsksData["groups"][number]) => {
    const label = connectionLabel(g.connection)

    const latest =
      g.asks
        .map((a) => a.asked)
        .toSorted()
        .at(-1) ?? ""

    const [first] = g.asks
    const named = first === undefined ? "" : first.name || first.email

    return `<a class="req req-row" href="${escape(requestHref(g.connection, g.want))}" data-asks="${escape(g.connection)}/${g.want}" data-find="${escape(`${label} ${g.connection} ${g.asks.map((a) => `${a.name} ${a.email}`).join(" ")}`.toLowerCase())}"><span class="req-conn">${markOf({ connection: g.connection }, label, undefined)}<b>${escape(label)}</b></span><span class="req-level is-${g.want}">${LEVEL_SAID[g.want]}</span><span class="req-who"><span class="req-faces avatar-stack">${g.asks
      .slice(0, 3)
      .map((a) => avatar(a, true))
      .join(
        "",
      )}</span><span class="req-name">${escape(named)}${g.asks.length > 1 ? ` +${g.asks.length - 1}` : ""}</span></span><time class="req-when" datetime="${escape(latest)}">${escape(day(latest))}</time>${icon("chevronRight")}</a>`
  }

  const body = `<div class="top"><div class="head"><h1>Requests</h1></div>${saidHtml(notice, "")}</div>
${
  data.groups.length === 0
    ? NO_REQUESTS
    : `<section id="requests">${data.groups.length > 12 ? `<label class="find">${icon("search")}<input class="input" id="find" type="search" placeholder="Search connections and people" autocomplete="off" aria-label="Search connections and people"></label>` : ""}
<div class="reqs"><div class="req-cols" aria-hidden="true"><span>Connection</span><span>Asks for</span><span>People</span><span>Latest</span><span></span></div>${data.groups.map(row).join("")}</div>
${noMatch("requests")}</section>`
}`

  return shell(workspace, top, "admin", "requests", body, "/admin/requests", FIND_SCRIPT)
}

const ACCESS_TITLE: Readonly<Record<Level, string>> = {
  all: "Read and change",
  read: "Read only",
  none: "No access",
}

/** Who can use the connection now, a level at a time: its four biggest groups, then the rest behind a button; everyone else last. */
const accessLevels = (data: RequestData) =>
  (["all", "read", "none"] as const)
    .map((level) => {
      const groups = data.groups
        .filter((g) => g.level === level)
        .toSorted((a, b) => b.members - a.members || a.name.localeCompare(b.name))

      const rest = data.everyone === level && data.ungrouped > 0

      if (groups.length === 0 && !rest) return ""

      return `<div class="rv-lvl"><h4>${ACCESS_TITLE[level]}</h4>${groups
        .map(
          (g, i) =>
            `<div class="rv-g"${i < 4 ? "" : " hidden"}>${groupTile(groupIcon(g))}<span class="nm"><b>${escape(g.name)}</b><i>${people(g.members)}</i></span></div>`,
        )
        .join(
          "",
        )}${groups.length > 4 ? `<button class="morelink" type="button" data-more>${groups.length - 4} more groups</button>` : ""}${rest ? `<div class="rv-g"><span class="gtile" aria-hidden="true">${icon("users")}</span><span class="nm"><b>${data.groups.length === 0 ? "Everyone" : "Everyone else"}</b><i>${people(data.ungrouped)}</i></span></div>` : ""}</div>`
    })
    .join("")

/** A group in the review's group menu ("*": all of them, "": people in none), with how many of the askers are in it. */
const groupItem = (group: string, name: string, glyph: string, count: number) =>
  `<button class="menu-item" type="button" role="menuitemradio" aria-checked="${group === "*"}" data-group="${escape(group)}">${glyph}<span class="nm">${escape(name)}</span><span class="count">${count}</span></button>`

/**
 * One request's review: everyone who asked for this level on this connection, with their groups and why; Allow or Not now each, or
 * tick some and use the bar at the foot. Beside it (above it on a phone, folded), who can use the connection now.
 */
export const requestPage = (
  workspace: string,
  top: SettingsTop,
  data: RequestData,
  formToken: string,
  notice: Notice | null,
) => {
  const label = connectionLabel(data.connection)
  const n = data.asks.length
  const icons = new Map(data.groups.map((g) => [g.name, groupIcon(g)]))

  const latest = data.asks
    .map((a) => a.asked)
    .toSorted()
    .at(-1)

  const chip = (name: string) =>
    `<a class="gl" href="/admin/groups/${encodeURIComponent(name)}">${groupGlyph(icons.get(name) ?? iconOfName(name), "icon gi")}${escape(name)}</a>`

  const hidden = { back: "request", connection: data.connection, want: data.want }

  const row = (a: RequestData["asks"][number]) => {
    const name = a.name || a.email

    return `<div class="rv-row" data-email="${escape(a.email)}" data-name="${escape(name)}" data-groups="${escape(a.groups.join(","))}" data-find="${escape(`${a.name} ${a.email} ${a.groups.join(" ")} ${a.note}`.toLowerCase())}"><input class="ck" type="checkbox" aria-label="Select ${escape(name)}">${avatar(a)}<span class="t"><span class="l1"><b>${escape(name)}</b><span class="p-groups">${a.groups.length === 0 ? `<span class="gl none">No group</span>` : a.groups.map(chip).join("")}</span></span>${a.note === "" ? `<span class="why none">No reason given</span>` : `<span class="why">"${escape(a.note)}"</span>`}</span><span class="acts">${form("access/asks/grant", formToken, { ...hidden, person: a.email }, `<button class="btn btn-secondary" type="submit">Allow</button>`, "")}${form("access/asks/close", formToken, { ...hidden, person: a.email }, `<button class="btn btn-secondary" type="submit">Not now</button>`, "")}</span></div>`
  }

  const asked = [
    ...Map.groupBy(
      data.asks.flatMap((a) => (a.groups.length === 0 ? [""] : a.groups)),
      (g) => g,
    ),
  ]
    .map(([g, all]) => [g, all.length] as const)
    .toSorted(
      (a, b) =>
        Number(a[0] === "") - Number(b[0] === "") || b[1] - a[1] || a[0].localeCompare(b[0]),
    )

  const everyoneGlyph = icon("users").replace('class="icon"', 'class="icon gi"')

  const pick = `<details class="rv-pick"><summary class="btn btn-secondary">${everyoneGlyph}<span class="lbl">All groups</span>${icon("chevronDown")}</summary><div class="menu" role="menu">${groupItem("*", "All groups", everyoneGlyph, n)}<div class="menu-sep" role="separator"></div>${asked
    .map(([g, count]) =>
      g === ""
        ? groupItem("", "No group", everyoneGlyph, count)
        : groupItem(g, g, groupGlyph(icons.get(g) ?? iconOfName(g), "icon gi"), count),
    )
    .join("")}</div></details>`

  const levels = accessLevels(data)
  const before = `Who can use ${escape(label)} before these requests`

  const stack = data.groups
    .toSorted((a, b) => RANK[b.level] - RANK[a.level] || b.members - a.members)
    .slice(0, 3)
    .map((g) => groupTile(groupIcon(g)))
    .join("")

  const body = `<div class="top"><a class="back" href="/admin/requests">${icon("chevronLeft")}Requests</a><div class="rv-head">${markOf({ connection: data.connection }, label, undefined)}<div>${headingHtml("h1", escape(label), sub(`Asks for ${LEVEL_SAID[data.want].toLowerCase()} · <span id="rv-left">${people(n)}</span>${latest === undefined ? "" : ` · latest ${escape(ago(latest))}`}`))}</div></div>${saidHtml(notice, "")}</div>
${
  n === 0
    ? NO_REQUESTS
    : `<div class="rv"><div class="rv-main"><details class="rv-access-m"><summary><span class="tt"><b>Current access</b><span>${before}</span></span><span class="stack">${stack}</span>${icon("chevronRight")}</summary><div class="body">${levels}</div></details>
<div class="rv-tools"><label class="find">${icon("search")}<input class="input" id="rv-find" type="search" placeholder="Search ${people(n)}" autocomplete="off" aria-label="Search ${people(n)}"></label>${pick}</div>
<div class="list" id="rq" data-form="${escape(formToken)}" data-connection="${escape(data.connection)}" data-want="${data.want}" data-grant="${actionPath("access/asks/grant")}" data-close="${actionPath("access/asks/close")}"><label class="rv-all"><input class="ck" type="checkbox" id="rv-all">Select all</label>${data.asks.map(row).join("")}</div>
<p class="small" id="rv-none" hidden>No one matches.</p></div>
<aside class="rv-access">${headingHtml("h3", "Current access", sub(`${before}.`))}${levels}</aside></div>
<div class="rv-bar" id="rv-bar" role="status" inert></div>`
}`

  return shell(
    workspace,
    top,
    "admin",
    "requests",
    body,
    requestHref(data.connection, data.want),
    REQUEST_SCRIPT,
  )
}

/**
 * The review's decisions. Allow and Not now (a row's, or the bar's for the ticked rows) take effect on the page at once, with Undo, and
 * are sent once Undo has gone: UNDO_MS later, or as the page is left (keepalive), so an undone one never reaches the workspace.
 */
const REQUEST_SCRIPT = `{
  const list = document.getElementById("rq")
  if (list) {
    const UNDO_MS = 5000
    const OK = ${JSON.stringify(icon("check").replace('class="icon"', 'class="icon ok"'))}
    const MINUS = ${JSON.stringify(icon("minus"))}
    const X = ${JSON.stringify(icon("x"))}
    const bar = document.getElementById("rv-bar")
    const left = document.getElementById("rv-left")
    const all = document.getElementById("rv-all")
    const find = document.getElementById("rv-find")
    const none = document.getElementById("rv-none")
    const pick = document.querySelector(".rv-pick")
    const rows = [...list.querySelectorAll(".rv-row")]
    const lines = new Map()
    const pending = new Set()
    const plural = (n) => n + (n === 1 ? " person" : " people")
    let group = "*"
    let result = null
    const open = () => rows.filter((r) => r.dataset.done === undefined)
    const shown = () => open().filter((r) => !r.hidden)
    const ticked = () => shown().filter((r) => r.querySelector(".ck").checked)
    const matches = (r) => {
      const q = find.value.trim().toLowerCase()
      return (group === "*" || r.dataset.groups.split(",").includes(group)) && (q === "" || r.dataset.find.includes(q))
    }
    const draw = () => {
      const s = ticked().length
      bar.classList.toggle("on", s > 0 || result !== null)
      bar.inert = s === 0 && result === null
      if (s > 0)
        bar.innerHTML = '<button type="button" class="btn btn-ghost btn-square" data-do="clear" aria-label="Clear" title="Clear">' + X + '</button><button type="button" class="btn btn-ghost" data-do="no">Not now</button><button type="button" class="btn btn-primary" data-do="allow">Allow ' + s + "</button>"
      else if (result !== null)
        bar.innerHTML = '<span class="rv-res">' + (result.how === "allow" ? OK : MINUS) + "<span>" + result.text + '</span><button type="button" class="lnk" data-do="undo">Undo</button></span>'
    }
    const sync = () => {
      for (const r of rows) r.hidden = r.dataset.done !== undefined || !matches(r)
      for (const [r, line] of lines) line.hidden = !matches(r)
      const n = open().length
      const v = shown().length
      const s = ticked().length
      left.textContent = n === 0 ? "all decided" : plural(n) + (n < rows.length ? " left" : "")
      all.checked = v > 0 && s === v
      all.indeterminate = s > 0 && s < v
      all.closest(".rv-all").hidden = v === 0
      none.hidden = v > 0 || n === 0
      for (const r of rows) r.classList.toggle("sel", r.querySelector(".ck").checked)
      if (s > 0) result = null
      draw()
    }
    const failed = (batch, said) => {
      for (const item of batch.items) {
        item.line.classList.add("bad")
        item.line.querySelector(".said").textContent = "Not saved: " + (said || "reload the page and try again.")
      }
    }
    const send = (batch) => {
      pending.delete(batch)
      clearTimeout(batch.timer)
      if (result !== null && result.batch === batch) result = null
      draw()
      const people = [...batch.items].map((item) => item.row.dataset.email)
      for (const item of batch.items) item.line.querySelector("[data-undo]")?.remove()
      if (people.length === 0) return Promise.resolve()
      const body = new URLSearchParams({ form: list.dataset.form, back: "request", connection: list.dataset.connection, want: list.dataset.want, people: people.join(",") })
      return fetch(batch.how === "allow" ? list.dataset.grant : list.dataset.close, { method: "POST", body, keepalive: true })
        .then((r) => r.text())
        .then((html) => {
          const bad = new DOMParser().parseFromString(html, "text/html").querySelector(".notice-error p")
          if (bad !== null) failed(batch, bad.textContent)
        })
        .catch(() => failed(batch, ""))
    }
    const undo = (batch, item) => {
      batch.items.delete(item)
      item.line.remove()
      lines.delete(item.row)
      delete item.row.dataset.done
      if (batch.items.size === 0) {
        pending.delete(batch)
        clearTimeout(batch.timer)
        if (result !== null && result.batch === batch) result = null
      }
    }
    const decide = (rs, how) => {
      const batch = { how, items: new Set(), timer: 0 }
      for (const r of rs) {
        const line = document.createElement("div")
        line.className = "rv-done"
        line.innerHTML = (how === "allow" ? OK + '<span class="said"><b></b> allowed</span>' : MINUS + '<span class="said"><b></b>: not now</span>') + '<button type="button" class="lnk" data-undo>Undo</button>'
        line.querySelector("b").textContent = r.dataset.name
        const item = { row: r, line }
        line.querySelector("[data-undo]").addEventListener("click", () => { undo(batch, item); sync() })
        r.dataset.done = how
        r.querySelector(".ck").checked = false
        r.after(line)
        lines.set(r, line)
        batch.items.add(item)
      }
      pending.add(batch)
      batch.timer = setTimeout(() => send(batch), UNDO_MS)
      return batch
    }
    list.addEventListener("submit", (e) => {
      const r = e.target.closest(".rv-row")
      if (r === null || r.dataset.done !== undefined) return
      e.preventDefault()
      decide([r], e.target.action.endsWith("/grant") ? "allow" : "no")
      sync()
    })
    list.addEventListener("click", (e) => {
      const r = e.target.closest(".rv-row")
      if (r === null || e.target.closest("a, button, form")) return
      const c = r.querySelector(".ck")
      if (e.target !== c) c.checked = !c.checked
      sync()
    })
    all.addEventListener("change", () => {
      for (const r of shown()) r.querySelector(".ck").checked = all.checked
      sync()
    })
    find.addEventListener("input", sync)
    bar.addEventListener("click", (e) => {
      const to = e.target.closest("[data-do]")?.dataset.do
      if (to === "clear") for (const r of rows) r.querySelector(".ck").checked = false
      if (to === "undo" && result !== null) {
        const { batch } = result
        for (const item of [...batch.items]) undo(batch, item)
      }
      if (to === "allow" || to === "no") {
        const rs = ticked()
        if (rs.length > 0) result = { batch: decide(rs, to), how: to, text: (to === "allow" ? "Allowed " : "Not now for ") + plural(rs.length) }
        sync()
        return
      }
      sync()
    })
    pick?.addEventListener("click", (e) => {
      const item = e.target.closest("[data-group]")
      if (item === null) return
      group = item.dataset.group
      for (const i of pick.querySelectorAll("[data-group]")) i.setAttribute("aria-checked", String(i === item))
      pick.querySelector("summary .lbl").textContent = item.querySelector(".nm").textContent
      pick.querySelector("summary .gi").replaceWith(item.querySelector(".gi").cloneNode(true))
      pick.open = false
      sync()
    })
    document.addEventListener("click", (e) => { if (pick !== null && pick.open && !pick.contains(e.target)) pick.open = false })
    for (const more of document.querySelectorAll("[data-more]"))
      more.addEventListener("click", () => {
        for (const g of more.parentElement.querySelectorAll(".rv-g[hidden]")) g.hidden = false
        more.remove()
      })
    // Leaving sends what's decided first: a link waits for it, so the next page already shows it.
    document.addEventListener("click", (e) => {
      const a = e.target.closest("a[href]")
      if (a === null || pending.size === 0 || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.target !== "") return
      e.preventDefault()
      Promise.allSettled([...pending].map(send)).then(() => { location.href = a.href })
    })
    const flush = () => { for (const batch of [...pending]) send(batch) }
    addEventListener("pagehide", flush)
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush() })
    sync()
  }
}`

const ALONE = `
body { background: var(--openbelt-color-neutral); color: var(--openbelt-color-primary); }
.alone { box-sizing: border-box; max-width: 24rem; min-height: 100dvh; margin: 0 auto; padding: var(--openbelt-space-xl) var(--openbelt-space-md); display: grid; align-content: center; gap: var(--openbelt-space-xs); text-align: center; }
.alone h1 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.alone .lead { color: var(--openbelt-color-muted); overflow-wrap: anywhere; }
.alone .small { margin-top: var(--openbelt-space-xs); color: var(--openbelt-color-muted); }
.alone .brand-logo { --logo-size: 32px; margin-inline: auto; margin-bottom: var(--openbelt-space-xl); color: var(--openbelt-color-primary); }
.alone .actions, .alone .choose { display: grid; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-md); }
.alone .actions .btn, .alone .choose .btn, .alone > .btn { width: 100%; height: 40px; justify-content: center; }
.alone > .btn { margin-top: var(--openbelt-space-md); }
.alone .notice { text-align: left; }
.alone .trace { margin-top: var(--openbelt-space-xl); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.alone .trace summary { width: max-content; margin: 0 auto; cursor: pointer; list-style: none; text-decoration: underline; text-underline-offset: 3px; }
.alone .trace summary::-webkit-details-marker { display: none; }
.alone .trace p { overflow-wrap: anywhere; }
.alone .trace p { margin-top: var(--openbelt-space-2xs); }
.alone .pair { display: flex; align-items: center; justify-content: center; gap: var(--openbelt-space-sm); margin-bottom: var(--openbelt-space-lg); }
.alone .pair > .mark, .alone .pair > .ntile { flex: none; width: 48px; height: 48px; border-radius: var(--openbelt-tile-radius); }
.alone .ntile { display: grid; place-items: center; font: 600 21px/1 var(--openbelt-font-body); }
.alone .pair-link { display: grid; color: var(--openbelt-color-muted); }
.alone .pair-link .icon { width: 18px; height: 18px; }
.alone .brand-logo.foot { --logo-size: 14px; margin: var(--openbelt-space-xl) auto 0; color: var(--openbelt-color-muted); }
`

const OUTCOME = `
.alone.outcome { gap: var(--openbelt-space-xs); }
.outcome .mark { width: 44px; height: 44px; margin: 0 auto var(--openbelt-space-sm); border-radius: var(--openbelt-radius-full); corner-shape: round; display: grid; place-items: center; color: var(--openbelt-color-success); background: color-mix(in srgb, var(--openbelt-color-success) 16%, transparent); }
.outcome .mark.failed { color: var(--openbelt-color-error); background: color-mix(in srgb, var(--openbelt-color-error) 16%, transparent); }
.outcome .mark.neutral { color: var(--openbelt-color-muted); background: var(--openbelt-color-subtle); }
.outcome .mark svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2.25; stroke-linecap: round; stroke-linejoin: round; }
.outcome .actions { display: flex; justify-content: center; margin-top: var(--openbelt-space-md); }
`

const CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'

const WORDMARK = wordmarkSvg.trim().replace("<svg ", '<svg class="brand-logo" ')

const FOOT_LOGO = WORDMARK.replace('class="brand-logo"', 'class="brand-logo foot"')

/** An app's or agent's tile: its first letter on the colour its name gives it (colors.ts), as in the gallery. */
const nameTile = (name: string) =>
  `<span class="ntile" style="background:${colorOfName(name)};color:#fff" aria-hidden="true">${escape((/[a-z0-9]/i.exec(name)?.[0] ?? "?").toUpperCase())}</span>`

const OB_TILE = `<span class="agent-mark ob-mark" aria-hidden="true">${slotSvg.trim().replace("<svg ", '<svg aria-hidden="true" ')}</span>`

const deviceTile = (client: string) =>
  client.toLowerCase() === "openbelt cli" || client.toLowerCase() === "openbelt-cli"
    ? `<span class="agent-mark" aria-hidden="true">${icon("terminal")}</span>`
    : agentMark(client, icon("terminal"))

const clientHead = (action: string, client: string, extra?: string | null) =>
  `<div class="head-block">${headingHtml("h1", action, sub(escape(client)), { cls: "client-sub" })}${extra === undefined || extra === null ? "" : `<p class="lead">${extra}</p>`}</div>`

const CLIENT_HEAD_CSS = `${AGENT_MARK_CSS}
.agent-mark.ob-mark svg { width: 46%; height: 46%; }
.alone .pair { margin-bottom: var(--openbelt-space-md); }
.alone .pair > .agent-mark { --size: 48px; border-radius: var(--openbelt-tile-radius); }
.alone .head-block { display: grid; justify-items: center; gap: 6px; margin-bottom: var(--openbelt-space-xs); }
.alone .client-sub { margin: 0; font: var(--openbelt-type-body-md); color: var(--openbelt-color-muted); overflow-wrap: anywhere; text-wrap: balance; max-width: 100%; }
.alone .choose.quiet { gap: var(--openbelt-space-sm); margin-top: var(--openbelt-space-lg); }
.alone .choose.quiet .btn-ghost { color: var(--openbelt-color-muted); }
`

/** What asks and what it gets, side by side: the head of a consent page. An agent's link points one way, at the workspace. */
const pairHtml = (
  asks: string,
  gets: string,
  link: "arrowLeftRight" | "arrowRight" = "arrowLeftRight",
) =>
  `<div class="pair">${asks}<span class="pair-link" aria-hidden="true">${icon(link)}</span>${gets}</div>`

export type InviteAsk = {
  readonly admins: ReadonlyArray<string>
  readonly subject: string
  readonly body: string
}

const mailto = (ask: InviteAsk) =>
  `mailto:${ask.admins.map(encodeURIComponent).join(",")}?subject=${encodeURIComponent(ask.subject)}&body=${encodeURIComponent(ask.body)}`

export const refusedPage = (
  title: string,
  message: string,
  trace: string,
  ask?: InviteAsk,
  go?: { readonly href: string; readonly text: string },
  detail = "",
) => {
  const action =
    go !== undefined
      ? `<p class="actions"><a class="btn btn-primary" href="${escape(go.href)}">${escape(go.text)}</a></p>`
      : ask === undefined || ask.admins.length === 0
        ? ""
        : `<p class="actions"><a class="btn btn-primary" href="${escape(mailto(ask))}">Email ${ask.admins.length === 1 ? escape(ask.admins[0] ?? "") : "the admins"}</a></p>`

  return `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${escape(title)} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${ALONE}${OUTCOME}</style>
</head>
<body>
<main class="alone outcome">${WORDMARK}<div class="mark neutral">${CROSS}</div>${headingHtml("h1", escape(title), sub(escape(message)), { cls: "lead" })}${action}${support(trace, detail)}</main>
</body>
</html>`
}

/** Where a flow ends, done or not, and the person goes back to whatever sent them (a terminal, an agent): a mark, one line, nothing to do here. */
export const outcomePage = (o: {
  readonly ok: boolean
  readonly title: string
  readonly message: string
  /** Where to go from here, as a button under the message. */
  readonly action?: { readonly label: string; readonly href: string }
}) => `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${escape(o.title)} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${ALONE}${OUTCOME}</style>
</head>
<body>
<main class="alone outcome">${WORDMARK}<div class="mark${o.ok ? "" : " failed"}">${o.ok ? icon("check").replace('class="icon" ', "") : CROSS}</div>${headingHtml("h1", escape(o.title), sub(escape(o.message)), { cls: "lead" })}${o.action === undefined ? "" : `<div class="actions"><a class="btn btn-primary" href="${escape(o.action.href)}">${escape(o.action.label)}</a></div>`}</main>
</body>
</html>`

const REMIX = `
main.remix { gap: var(--openbelt-space-sm); }
main.remix .inside { border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border); text-align: left; overflow: hidden; }
main.remix .of { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: 10px var(--openbelt-space-sm); min-width: 0; }
main.remix .of .l { flex: 1; min-width: 0; }
main.remix .of .t { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main.remix .of .s { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main.remix .of > .icon, main.remix .r .icon { flex: none; color: var(--openbelt-color-muted); }
main.remix .r { display: flex; align-items: center; gap: var(--openbelt-space-sm); min-height: 40px; padding: 6px var(--openbelt-space-sm); border-top: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-body-sm); }
main.remix .r .icon { width: 14px; height: 14px; }
main.remix .r .l { flex: 1; min-width: 0; overflow-wrap: anywhere; }
main.remix .r .v { color: var(--openbelt-color-muted); white-space: nowrap; }
main.remix .r.no .l { color: var(--openbelt-color-muted); }
main.remix .mono { font: var(--openbelt-type-mono-sm); }
main.remix form { display: grid; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-sm) 0 0; text-align: left; }
main.remix form > label { font: var(--openbelt-type-label); }
main.remix .input { width: 100%; box-sizing: border-box; height: 40px; }
main.remix .addr { margin-top: -4px; color: var(--openbelt-color-muted); font: var(--openbelt-type-mono-sm); overflow-wrap: anywhere; }
main.remix .problem { margin: 0; color: var(--openbelt-color-error); font: var(--openbelt-type-body-sm); text-align: left; }
main.remix .problem:empty { display: none; }
main.remix .acts { display: flex; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-lg); }
main.remix .acts .btn { flex: 1 1 0; min-width: 0; height: 40px; }
main.remix .acts .btn-primary .icon { width: 18px; height: 18px; flex: none; }
main.remix .btn[aria-busy="true"] { opacity: 0.6; pointer-events: none; }
`

/** One thing a remix gets, or doesn't: its icon, what it is, and how much of it. */
const remixRow = (iconHtml: string, label: string, value: string, cls = "") =>
  `<div class="r${cls === "" ? "" : ` ${cls}`}">${iconHtml}<span class="l">${label}</span><span class="v">${value}</span></div>`

/** The app a remix is made from, as a card: its tile, its name and who made it, with the remix icon at its end. */
const remixCard = (app: string, by: string | null, color: string | null) =>
  `<div class="of"><span class="app-tile" style="--tile:${color !== null && /^#[0-9a-f]{6}$/.test(color) ? color : "var(--openbelt-color-muted)"}">${escape(app.slice(0, 1))}</span><span class="l"><span class="t">${escape(app)}</span>${by === null ? "" : `<span class="s">${escape(by)}</span>`}</span>${icon("gitFork")}</div>`

/**
 * Before a remix (GET /remix), laid out as the sign-in page is: the app's card with a row for each thing its remix gets, the
 * name the remix takes here, then Cancel and Remix. Its files and the documents its remixer may read come across; a secret
 * never does, so each one its functions name is a row that says so.
 */
export const remixPage = (r: {
  readonly app: string
  /** What /remix was asked for: an app here, or <app>--<workspace> on the public host. */
  readonly from: string
  /** The app's page, where Cancel goes. */
  readonly back: string
  /** The workspace's host, shown under the name as the remix's address. */
  readonly host: string
  readonly form: string
  readonly by: string | null
  readonly color: string | null
  /** The first name free here for the remix. */
  readonly free: string
  readonly files: number
  readonly collections: ReadonlyArray<{ readonly name: string; readonly docs: number }>
  readonly functions: ReadonlyArray<string>
  readonly secrets: ReadonlyArray<string>
}) => {
  const gets = [
    remixRow(icon("fileText"), "Pages and files", String(r.files)),
    ...r.collections.map((c) =>
      remixRow(
        icon("database"),
        `<span class="mono">${escape(c.name)}</span>`,
        `${c.docs} ${c.docs === 1 ? "document" : "documents"}`,
      ),
    ),
    ...r.functions.map((f) =>
      remixRow(icon("activity"), `<span class="mono">${escape(f)}</span>`, "Function"),
    ),
    ...r.secrets.map((name) =>
      remixRow(icon("key"), `<span class="mono">${escape(name)}</span>`, "Not copied", "no"),
    ),
  ].join("")

  return `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>Remix ${escape(r.app)} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${ALONE}${REMIX}</style>
</head>
<body>
<main class="alone remix">${WORDMARK}<h1>Remix</h1>
<div class="inside">${remixCard(r.app, r.by === null ? null : `By ${r.by}`, r.color)}${gets}</div>
<form id="remix" data-form="${escape(r.form)}" data-from="${escape(r.from)}" data-host="${escape(r.host)}">
<label for="name">Name</label><input class="input" id="name" name="app" value="${escape(r.free)}" autocomplete="off" autocapitalize="none" spellcheck="false" required pattern="[a-z0-9][a-z0-9-]*" maxlength="40"><span class="addr" id="address">${escape(r.host)}/a/${escape(r.free)}</span>
</form>
<p class="problem" id="problem" role="alert"></p>
<div class="acts"><a class="btn btn-secondary" href="${escape(r.back)}">Cancel</a><button class="btn btn-primary" id="go" form="remix" type="submit">${icon("gitFork")}<span>Remix</span></button></div>
</main>
<script>
(() => {
  const form = document.getElementById("remix")
  const name = document.getElementById("name")
  const go = document.getElementById("go")
  const said = go.querySelector("span")
  const problem = document.getElementById("problem")
  name.addEventListener("input", () => { document.getElementById("address").textContent = form.dataset.host + "/a/" + name.value })
  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    if (go.getAttribute("aria-busy") === "true") return
    go.setAttribute("aria-busy", "true")
    said.textContent = "Remixing…"
    problem.textContent = ""
    try {
      const answer = await fetch("/remix", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ form: form.dataset.form, from: form.dataset.from, app: name.value.trim() }) })
      const body = await answer.json().catch(() => ({}))
      if (answer.ok && body.url) { location.assign(body.url); return }
      problem.textContent = body.error || "It wasn't remixed. Try again."
    } catch { problem.textContent = "It wasn't remixed: the request didn't get through. Try again." }
    go.removeAttribute("aria-busy")
    said.textContent = "Remix"
  })
})()
</script>
</body>
</html>`
}

const SECRET = `
main.secret { gap: var(--openbelt-space-sm); }
main.secret .inside { border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border); text-align: left; overflow: hidden; }
main.secret .of { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: 10px var(--openbelt-space-sm); min-width: 0; }
main.secret .of .l { flex: 1; min-width: 0; }
main.secret .of .t { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main.secret .of .s { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
main.secret .of > .icon { flex: none; color: var(--openbelt-color-muted); }
main.secret .r { display: flex; align-items: baseline; gap: var(--openbelt-space-sm); min-height: 40px; box-sizing: border-box; padding: 10px var(--openbelt-space-sm); border-top: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-body-sm); }
main.secret .r .l { flex: none; color: var(--openbelt-color-muted); }
main.secret .r .v { flex: 1; min-width: 0; text-align: right; overflow-wrap: anywhere; }
main.secret .r .n { flex: 1; min-width: 0; overflow-wrap: anywhere; }
main.secret .mono { font: var(--openbelt-type-mono-sm); }
main.secret form { display: grid; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-sm) 0 0; text-align: left; }
main.secret form > label { font: var(--openbelt-type-label); }
main.secret .input { width: 100%; box-sizing: border-box; height: 40px; }
/* A key may have lines (a PEM key), which a password field would join: a text area, its text hidden as a password's is. */
main.secret textarea.input { display: block; padding-top: 9px; padding-bottom: 9px; resize: none; overflow: hidden; white-space: pre; font: var(--openbelt-type-mono-md); -webkit-text-security: disc; }
main.secret .safe { display: flex; align-items: flex-start; gap: var(--openbelt-space-xs); margin-top: -4px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
main.secret .safe .icon { width: 14px; height: 14px; margin-top: 1px; flex: none; color: var(--openbelt-color-success); }
main.secret .problem { margin: 0; color: var(--openbelt-color-error); font: var(--openbelt-type-body-sm); text-align: left; overflow-wrap: anywhere; }
main.secret .problem:empty { display: none; }
main.secret .acts { display: flex; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-lg); }
main.secret .acts .btn { flex: 1 1 0; min-width: 0; height: 40px; }
main.secret .btn[aria-busy="true"] { opacity: 0.6; pointer-events: none; }
`

/** One thing the secret page says of a secret: what it is for, where it goes, when it was set. */
const secretFact = (label: string, value: string) =>
  `<div class="r"><span class="l">${label}</span><span class="v">${value}</span></div>`

/**
 * Where a person gives an app a secret (GET /secrets/<app>/<NAME>, the link set_secret hands an agent): the app's card, what
 * the secret is for and the only hosts it goes to, and one field. The value goes from this page to OpenBelt and is sealed;
 * no agent sees it and no page shows it again, so a secret that is set can only be replaced or removed here.
 */
export const secretPage = (p: {
  readonly app: string
  readonly name: string
  readonly by: string | null
  readonly color: string | null
  /** What the app's openbelt.json says it is for. */
  readonly about: string | null
  /**
   * The only hosts a value set now goes to; none means it only signs (secrets.hmac). Null for a secret the app no longer
   * names: it has a value that can't be replaced, only removed.
   */
  readonly hosts: ReadonlyArray<string> | null
  /** The hosts the link named, sent back with the value; null when the app's own config decides. */
  readonly asked: ReadonlyArray<string> | null
  /** When it was set and who set it, or null for one with no value yet. */
  readonly set: { readonly on: string; readonly by: string } | null
  readonly form: string
  /** The app's page, where Cancel goes. */
  readonly back: string
}) => {
  const rows = [
    `<div class="r"><span class="n mono">${escape(p.name)}</span></div>`,
    p.about === null ? "" : secretFact("For", escape(p.about)),
    p.hosts === null
      ? secretFact("In use", "No longer named by the app")
      : secretFact(
          "Goes only to",
          p.hosts.length === 0
            ? "No host"
            : `<span class="mono">${p.hosts.map((h) => escape(h)).join(", ")}</span>`,
        ),
    p.set === null ? "" : secretFact("Set", `${escape(p.set.on)} by ${escape(p.set.by)}`),
  ].join("")

  // A secret the app no longer names keeps its value until someone removes it: no field then, only Remove.
  const field =
    p.hosts === null
      ? ""
      : `<label for="value">${p.set === null ? "Value" : "New value"}</label><textarea class="input" id="value" rows="1" placeholder="Paste the key" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required autofocus></textarea>
<span class="safe">${icon("lock")}<span>Your agent never sees this. OpenBelt encrypts it.</span></span>`

  const buttons =
    p.hosts === null
      ? `<div class="acts"><a class="btn btn-secondary" href="${escape(p.back)}">Cancel</a><button class="btn btn-primary" id="remove" type="button">Remove</button></div>`
      : `<div class="acts">${p.set === null ? `<a class="btn btn-secondary" href="${escape(p.back)}">Cancel</a>` : `<button class="btn btn-secondary" id="remove" type="button">Remove</button>`}<button class="btn btn-primary" id="go" form="secret" type="submit">${p.set === null ? "Save" : "Replace"}</button></div>`

  return `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${p.set === null ? "Add" : "Replace"} a secret · ${escape(p.app)} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${ALONE}${SECRET}</style>
</head>
<body>
<main class="alone secret">${WORDMARK}<h1>${p.hosts === null ? "Remove a secret" : p.set === null ? "Add a secret" : "Replace a secret"}</h1>
<div class="inside"><div class="of"><span class="app-tile" style="--tile:${p.color !== null && /^#[0-9a-f]{6}$/.test(p.color) ? p.color : "var(--openbelt-color-muted)"}">${escape(p.app.slice(0, 1))}</span><span class="l"><span class="t">${escape(p.app)}</span>${p.by === null ? "" : `<span class="s">By ${escape(p.by)}</span>`}</span>${icon("key")}</div>${rows}</div>
<form id="secret" data-form="${escape(p.form)}" data-hosts="${escape(p.asked === null ? "" : JSON.stringify(p.asked))}" data-set="${p.set === null ? "" : "1"}">
${field}
</form>
<p class="problem" id="problem" role="alert"></p>
${buttons}
</main>
<script>
(() => {
  const form = document.getElementById("secret")
  const value = document.getElementById("value")
  const go = document.getElementById("go")
  const remove = document.getElementById("remove")
  const problem = document.getElementById("problem")
  const hosts = form.dataset.hosts ? JSON.parse(form.dataset.hosts) : undefined
  const send = async (button, body, busy) => {
    if (button.getAttribute("aria-busy") === "true") return
    const said = button.textContent
    button.setAttribute("aria-busy", "true")
    button.textContent = busy
    problem.textContent = ""
    try {
      const answer = await fetch(location.pathname, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.assign({ form: form.dataset.form }, body)) })
      const got = await answer.json().catch(() => ({}))
      if (answer.ok && got.url) { location.assign(got.url); return }
      problem.textContent = got.error || "It wasn't saved. Try again."
    } catch { problem.textContent = "It wasn't saved: the request didn't get through. Try again." }
    button.removeAttribute("aria-busy")
    button.textContent = said
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault()
    if (!go || !value) return
    send(go, hosts === undefined ? { value: value.value.trim() } : { value: value.value.trim(), hosts }, "Saving…")
  })
  if (remove) remove.addEventListener("click", () => send(remove, { value: null }, "Removing…"))
})()
</script>
</body>
</html>`
}

/**
 * The app a sign-in is for when it leads to a remix (next is /remix?from=<app> or <app>--<workspace>): its card under "Sign in
 * to remix", with the workspace it is in when that is another one. Null for any other sign-in.
 */
const remixSignIn = (next: string) => {
  if (!next.startsWith("/remix?")) return null

  const from = new URLSearchParams(next.slice("/remix?".length)).get("from") ?? ""
  const split = from.lastIndexOf("--")
  const app = split <= 0 ? from : from.slice(0, split)

  if (!/^[a-z0-9][a-z0-9-]*$/.test(app)) return null

  return `<div class="inside">${remixCard(app, split <= 0 ? null : `In ${from.slice(split + 2)}`, null)}</div>`
}

/** One decision on a page of its own (an app asking for a connection): no sidebar, the question and its buttons. */
const decisionPage = (title: string, body: string, path: string, lead: string) => `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${escape(title)} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${STYLE}${ALONE}
main.decide { max-width: 26rem; }
main.decide .ask { text-align: center; gap: var(--openbelt-space-sm); }
main.decide .appname { white-space: normal; overflow-wrap: anywhere; }
main.decide p.for { margin: var(--openbelt-space-2xs) 0 0; color: var(--openbelt-color-muted); overflow-wrap: anywhere; text-align: center; }
main.decide .pair .stack { display: flex; align-items: center; gap: var(--openbelt-space-xs); }
main.decide .pair .stack > .mark { width: 48px; height: 48px; border-radius: var(--openbelt-tile-radius); }
main.decide .pair .stack .more { font: var(--openbelt-type-label); color: var(--openbelt-color-muted); }
main.decide .accounts { margin-top: var(--openbelt-space-xs); text-align: left; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
main.decide .acct { display: flex; align-items: flex-start; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-sm) var(--openbelt-space-md); }
main.decide .acct + .acct { border-top: 1px solid var(--openbelt-color-border); }
main.decide .acct > .mark { flex: none; }
main.decide .acct .who { flex: 1; min-width: 0; display: grid; gap: 2px; }
main.decide .acct .who b { font-weight: 600; }
main.decide .acct summary { list-style: none; display: inline-flex; align-items: center; gap: 2px; width: fit-content; cursor: pointer; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
main.decide .acct summary::-webkit-details-marker { display: none; }
main.decide .acct summary:hover { color: var(--openbelt-color-primary); }
main.decide .acct summary .icon { width: 14px; height: 14px; transition: transform var(--openbelt-duration) var(--openbelt-ease); }
main.decide .acct details[open] summary .icon { transform: rotate(180deg); }
main.decide .asked-tools { margin: var(--openbelt-space-2xs) 0 0; padding: 0; list-style: none; display: grid; gap: 2px; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow-wrap: anywhere; }
main.decide .acct .state { flex: none; align-self: center; display: inline-flex; align-items: center; gap: 4px; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
main.decide .acct .state .icon { width: 14px; height: 14px; }
main.decide .acct > form, main.decide .acct > .btn { flex: none; align-self: center; }
main.decide .ask .actions .btn:disabled { opacity: 0.4; cursor: default; }
main.decide .ask .when { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
main.decide .ask .actions { display: grid; grid-template-columns: 1fr 1fr; gap: var(--openbelt-space-sm); margin-top: var(--openbelt-space-xs); }
main.decide .ask .actions .btn { width: 100%; justify-content: center; height: 40px; }
main.decide h1 { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); justify-content: center; text-align: center; text-wrap: balance; }
</style>
</head>
<body>
<main class="alone decide">${lead}${body}${FOOT_LOGO}</main>
<script>if (location.pathname + location.search !== ${JSON.stringify(path)}) history.replaceState(null, "", ${JSON.stringify(path)})</script>
</body>
</html>`

const isLoopback = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host)

const CONSENT = `
.alone dl { display: grid; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-sm) 0; padding: var(--openbelt-space-md); border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.alone dl div { display: grid; gap: var(--openbelt-space-2xs); }
.alone dt { font: var(--openbelt-type-label); color: var(--openbelt-color-muted); }
.alone dl { text-align: left; }
.alone dd { margin: 0; overflow-wrap: anywhere; }
.alone dd .small { margin-left: var(--openbelt-space-2xs); }
.alone ul.can { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.alone ul.grants { margin: var(--openbelt-space-sm) 0 0; padding: var(--openbelt-space-sm) var(--openbelt-space-md); gap: var(--openbelt-space-xs); text-align: left; border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.alone .choose.pair { grid-template-columns: 1fr 1fr; gap: var(--openbelt-space-sm); }
.alone ul.grants li { display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.alone ul.grants .icon { flex: none; width: 15px; height: 15px; color: var(--openbelt-color-success); }
.alone dd .small { margin-left: 0; }
`

/** The consent page's head, its three choices and the sheet Custom opens (dials.ts holds the two lists and the picker). */
const ACCESS_CSS = `${AGENT_MARK_CSS}
.alone .pair > .agent-mark { --size: 48px; border-radius: var(--openbelt-tile-radius); }
.alone .choose.pair { display: grid; margin-bottom: 0; }
.alone .seg.access { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: 100%; box-sizing: border-box; margin-top: var(--openbelt-space-md); }
.alone .seg.access > button { height: 30px; padding: 0 4px; }
.alone .seg.access > button:active { transform: scale(0.97); }
@media (max-width: 820px) { .alone .seg.access > button { height: 44px; } }
.access-sheet { text-align: left; }
.access-sheet h2 { margin: 0 0 var(--openbelt-space-lg); font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); outline: none; }
.access-sheet footer { display: flex; justify-content: flex-end; margin-top: var(--openbelt-space-md); }
.access-sheet footer .btn:active { transform: translateY(1px); }
@media (max-width: 820px) { .access-sheet footer .btn { width: 100%; justify-content: center; height: 40px; } }
`

/**
 * Full access is Everything on every app, Read only is Read only on every app; any other mix is Custom. The pressed choice
 * follows the form's values, also after the sheet closes; Custom opens the sheet on what is chosen now.
 */
const ACCESS_SCRIPT = `;(() => {
  const form = document.querySelector("#consent form")
  const sheet = document.getElementById("access")
  const dials = sheet.querySelector("[data-dials]")
  const choice = () => {
    const level = form.elements.level.value
    return form.elements.apps.value !== "every" ? "custom" : level === "all" ? "full" : level === "look" ? "read" : "custom"
  }
  const paint = () => { const on = choice(); for (const b of form.querySelectorAll("[data-preset]")) b.setAttribute("aria-pressed", String(b.dataset.preset === on)) }
  form.querySelector(".seg.access").addEventListener("click", (e) => {
    const b = e.target.closest("[data-preset]")
    if (!b) return
    if (b.dataset.preset === "custom") return sheet.showModal()
    window.dialsSet(dials, b.dataset.preset === "full" ? "all" : "look", "every")
    paint()
  })
  sheet.querySelector("[data-done]").addEventListener("click", () => sheet.close())
  sheet.addEventListener("close", paint)
  paint()
})()`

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

export const consentPage = (c: Consent) => {
  const hidden = Object.entries({ ...c.fields, form: c.formToken })
    .map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`)
    .join("")

  return `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>Sign in an agent · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${ALONE}${CONSENT}${DIALS_CSS}${ACCESS_CSS}</style>
</head>
<body>
<main class="alone" id="consent">${pairHtml(agentMark(c.client.name, icon("bot")), nameTile(c.workspace), "arrowRight")}${headingHtml("h1", `${escape(c.client.name)} wants to access ${escape(c.workspace)}`, sub(`Signed in as ${escape(c.person.email)}`), { cls: "lead" })}
<form method="post" action="/_oauth/authorize">${hidden}<div class="seg access" role="group" aria-label="Access"><button type="button" data-preset="full" aria-pressed="false">Full access</button><button type="button" data-preset="read" aria-pressed="false">Read only</button><button type="button" data-preset="custom" aria-pressed="false">Custom</button></div>
<dialog class="sheet overlay access-sheet" id="access" aria-labelledby="access-title"><h2 id="access-title" tabindex="-1" autofocus>Access for ${escape(c.client.name)}</h2>${dialsHtml(c.chosen, c.counts)}<footer><button class="btn btn-primary" type="button" data-done>Done</button></footer></dialog>
<div class="choose pair"><button class="btn btn-secondary" type="submit" name="decision" value="deny">Cancel</button><button class="btn btn-primary" type="submit" name="decision" value="allow" data-allow>Allow</button></div></form>
${c.userCode !== null ? `<p class="small">Allow it only if your terminal shows <code>${escape(c.userCode)}</code></p>` : isLoopback(c.redirectHost) || c.redirectHost === DEVICE_HOST ? "" : `<p class="small">It returns to <code>${escape(c.redirectHost)}</code></p>`}${FOOT_LOGO}
</main>
<script>${DIALS_SCRIPT}
${ACCESS_SCRIPT}
document.querySelector("#consent form").addEventListener("submit", (e) => {
  const b = e.submitter
  for (const x of e.currentTarget.querySelectorAll(".choose .btn")) x.disabled = true
  const kept = Object.assign(document.createElement("input"), { type: "hidden", name: "decision", value: b.value })
  e.currentTarget.append(kept)
  b.setAttribute("aria-busy", "true")
  b.textContent = b.value === "allow" ? "Allowing" : "Canceling"
})</script>
</body>
</html>`
}

/**
 * The base host's page that asks which workspace (one MCP address, or Start building in the browser): a workspace you're in or invited to,
 * a colleague's workspace to ask to join (the same work domain), or a new one, named for you.
 */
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
  /** Set when billing is on and the person already has a free Personal workspace, blocking another until they upgrade. */
  readonly createBlocked?: { readonly workspace: string; readonly billingUrl: string } | null
}

const WORKSPACE_PICK = `
.alone .workspaces { display: grid; gap: var(--openbelt-space-xs); margin: var(--openbelt-space-sm) 0; text-align: left; }
.alone .workspaces .label { margin: var(--openbelt-space-xs) var(--openbelt-space-2xs) 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.alone .workspaces .group { border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); overflow: hidden; }
.alone .workspaces .pick { position: relative; display: flex; flex-wrap: wrap; gap: var(--openbelt-space-sm); align-items: center; width: 100%; padding: var(--openbelt-space-sm) var(--openbelt-space-md); border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; list-style: none; }
.alone .workspaces .pick + .pick { border-top: 0.5px solid var(--openbelt-color-border); }
.alone .workspaces .pick:hover { background: var(--openbelt-color-subtle); }
.alone .workspaces .pick:focus-visible { outline-offset: -2px; }
.alone .workspaces .pick::-webkit-details-marker { display: none; }
.alone .workspaces .mono { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: var(--openbelt-radius-sm); ${TINT_CSS} font-weight: 600; text-transform: uppercase; }
.alone .workspaces .mono.new { border: 0.5px dashed var(--openbelt-color-border-strong); background: none; color: inherit; }
.alone .workspaces .mono .icon { width: 16px; height: 16px; }
.alone .workspaces .what { display: grid; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.alone .workspaces .what .small { margin-top: 0; font: var(--openbelt-type-body-sm); }
.alone .workspaces .pick > .icon { flex: none; width: 18px; height: 18px; }
.alone .workspaces .tag { flex: none; padding: var(--openbelt-space-2xs) var(--openbelt-space-xs); border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); line-height: 1; }
.alone .workspaces .tag.strong { border-color: var(--openbelt-color-primary); background: var(--openbelt-color-primary); color: var(--openbelt-color-on-primary); }
.alone .workspaces label.pick input[type="radio"] { position: absolute; opacity: 0; pointer-events: none; }
.alone .workspaces label.pick:has(input:focus-visible) { outline: 2px solid var(--openbelt-color-primary); outline-offset: -2px; }
.alone .workspaces label.pick:not(:has(input:checked)) > .icon, .alone .workspaces label.pick:not(:has(input:checked)) .input { display: none; }
.alone .workspaces label.pick .input { flex-basis: 100%; }
.alone .workspaces .input, .alone .name-workspace .input { width: 100%; height: 44px; }
.alone .workspaces details .row { display: flex; gap: var(--openbelt-space-xs); padding: 0 var(--openbelt-space-md) var(--openbelt-space-sm); }
.alone .workspaces details .input { flex: 1; min-width: 0; }
.alone .workspaces details .btn { flex: none; height: 44px; }
.alone .workspaces details[open] .pick:hover { background: none; }
.alone .workspaces .create-link-wrap { display: flex; justify-content: flex-start; padding: 2px var(--openbelt-space-2xs) 0; }
.alone .workspaces .create-link-wrap:has(input:checked) { display: block; padding: 0; border: 0.5px solid var(--openbelt-color-border-strong); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); overflow: hidden; }
.alone .workspaces label.create-link { position: relative; display: inline-flex; align-items: center; gap: 6px; padding: 4px 2px; border: 0; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); cursor: pointer; transition: color 120ms ease; }
.alone .workspaces label.create-link:hover { color: var(--openbelt-color-primary); }
.alone .workspaces label.create-link input[type="radio"] { position: absolute; opacity: 0; pointer-events: none; }
.alone .workspaces label.create-link:has(input:focus-visible) { outline: 2px solid var(--openbelt-color-primary); outline-offset: 2px; border-radius: var(--openbelt-radius-sm); }
.alone .workspaces label.create-link > .plus-ic { display: inline-flex; width: 14px; height: 14px; flex: none; }
.alone .workspaces label.create-link > .plus-ic .icon { width: 14px; height: 14px; }
.alone .workspaces label.create-link > .check-ic, .alone .workspaces label.create-link > .input { display: none; }
.alone .workspaces label.create-link:has(input:checked) { display: flex; flex-wrap: wrap; width: 100%; padding: var(--openbelt-space-sm) var(--openbelt-space-md); gap: var(--openbelt-space-sm); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-md); }
.alone .workspaces label.create-link:has(input:checked) > .plus-ic { display: none; }
.alone .workspaces label.create-link:has(input:checked) > .link-text { flex: 1; font-weight: 600; }
.alone .workspaces label.create-link:has(input:checked) > .check-ic { display: inline-flex; width: 18px; height: 18px; flex: none; }
.alone .workspaces label.create-link:has(input:checked) > .check-ic .icon { width: 18px; height: 18px; }
.alone .workspaces label.create-link:has(input:checked) > .input { display: block; flex-basis: 100%; }
.alone .name-workspace { display: grid; gap: var(--openbelt-space-xs); margin-top: var(--openbelt-space-sm); }
.alone .name-workspace .btn { justify-content: center; height: 44px; }
.alone .workspaces .limit-note { margin: var(--openbelt-space-xs) 0 0; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.alone .workspaces .limit-note a { color: var(--openbelt-color-primary); text-decoration: underline; text-underline-offset: 2px; }
`

// A row marks only what changes a tap: an invite (Join) or a colleague's workspace (Ask). Being an admin doesn't.
const pickRow = (
  value: string,
  name: string,
  about: string | null,
  tag: string | null,
  origin: string | null,
) => ({
  value,
  origin,
  body: `<span class="mono" style="${tintStyle(name)}" aria-hidden="true">${escape(name.slice(0, 1))}</span><span class="what"><strong>${escape(name)}</strong>${about === null ? "" : `<span class="small">${escape(about)}</span>`}</span>${tag === null ? "" : `<span class="tag${tag === "Join" ? " strong" : ""}">${tag}</span>`}`,
})

export const workspacePickPage = (c: WorkspacePick) => {
  const action =
    c.asking.kind === "agent"
      ? "/_oauth/authorize"
      : `/start?${new URLSearchParams({ switch: "1", current: c.asking.current ?? "" }).toString()}`

  const carried: Array<[string, string]> = [["form", c.formToken]]

  if (c.asking.kind === "agent") carried.push(["handle", c.asking.handle])

  const hidden = carried
    .map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`)
    .join("")

  const problem =
    c.problem === null
      ? ""
      : `<div class="notice notice-error" role="alert">${icon("alert")}<div><p>${escape(c.problem)}</p></div></div>`

  const nameInput = (id: string) =>
    `<input class="input" id="${id}" name="name" value="${escape(c.name.value)}" aria-label="Workspace name" pattern="[a-z0-9][a-z0-9\\-]{0,39}" autocomplete="off" required>`

  const head = `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${c.asking.kind === "agent" ? "Connect an agent" : "Your workspace"} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${ALONE}${CONSENT}${CLIENT_HEAD_CSS}${WORKSPACE_PICK}</style>
</head>
<body>
<main class="alone" id="consent">${c.asking.kind === "agent" ? pairHtml(agentMark(c.asking.client.name, icon("bot")), OB_TILE, "arrowLeftRight") : WORDMARK}`

  const tail = `</main>
${
  c.asking.kind === "browser"
    ? `<div class="workspace-opening" hidden role="status" aria-label="Opening workspace"><div class="workspace-opening-mark">${slotSvg}</div><div class="workspace-opening-progress" role="progressbar" aria-label="Opening workspace"></div></div>
<script>
const opening = document.querySelector(".workspace-opening")
const forms = document.querySelectorAll("main form")
for (const pick of forms) pick.addEventListener("submit", (event) => {
  event.preventDefault()
  if (!opening.hidden) return
  const row = event.submitter
  const origin = row?.dataset.workspaceOrigin
  opening.hidden = false
  for (const form of forms) form.inert = true
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (origin) { location.assign(origin + "/?open=" + encodeURIComponent(pick.elements.form.value)); return }
    if (row?.name === "choice") {
      const chosen = pick.querySelector("input[data-chosen]") ?? pick.appendChild(Object.assign(document.createElement("input"), { type: "hidden", name: "choice" }))
      chosen.dataset.chosen = ""
      chosen.value = row.value
    }
    pick.submit()
  }))
})
addEventListener("pageshow", () => {
  opening.hidden = true
  for (const form of forms) form.inert = false
})
document.querySelector("details.create-workspace")?.addEventListener("toggle", (event) => { if (event.target.open) document.getElementById("workspace-name").focus() })
</script>`
    : `<script>
document.querySelector("input[name=choice][value=create]")?.addEventListener("change", () => document.getElementById("workspace-name")?.focus())
</script>`
}
</body>
</html>`

  // Nothing to pick from, in the browser: only the new workspace's name.
  if (c.asking.kind === "browser" && c.workspaces.length === 0 && c.colleagues.length === 0)
    return `${head}${headingHtml("h1", "Name your workspace", null)}
${problem}
<form method="post" action="${action}" class="name-workspace">${hidden}<input type="hidden" name="choice" value="create"><label class="visually-hidden" for="workspace-name">Workspace name</label>${nameInput("workspace-name")}<button class="btn btn-primary" type="submit">Continue</button></form>
${tail}`

  const currentId = c.asking.kind === "browser" ? c.asking.current : null
  const current = c.workspaces.find((o) => o.workspace.id === currentId)
  const first = c.workspaces[0]
  const colleague = c.colleagues[0]

  const selected =
    c.name.kind === "retry"
      ? "create"
      : current !== undefined
        ? `workspace:${current.workspace.id}`
        : first !== undefined
          ? `workspace:${first.workspace.id}`
          : colleague !== undefined
            ? `ask:${colleague.workspace.id}`
            : "create"

  const mine = c.workspaces
    .filter((o) => o.membership.kind === "in")
    .map((o) => pickRow(`workspace:${o.workspace.id}`, o.workspace.name, null, null, o.origin))

  const others = [
    ...c.workspaces.flatMap((o) =>
      o.membership.kind === "invited"
        ? [
            pickRow(
              `workspace:${o.workspace.id}`,
              o.workspace.name,
              o.membership.by === null ? "Invited" : `Invited by ${o.membership.by}`,
              "Join",
              o.origin,
            ),
          ]
        : [],
    ),
    ...c.colleagues.map((o) =>
      pickRow(`ask:${o.workspace.id}`, o.workspace.name, `Made by ${o.creator}`, "Ask", null),
    ),
  ]

  // Labels only when there are two lists to tell apart.
  const lists = (render: (r: ReturnType<typeof pickRow>) => string) =>
    [
      mine.length === 0
        ? ""
        : `${others.length === 0 ? "" : `<p class="label">Your workspaces</p>`}<div class="group">${mine.map(render).join("")}</div>`,
      others.length === 0
        ? ""
        : `${mine.length === 0 ? "" : `<p class="label">Other workspaces</p>`}<div class="group">${others.map(render).join("")}</div>`,
    ].join("")

  const createTitle =
    c.workspaces.length + c.colleagues.length === 0 ? "Create your workspace" : "Create a workspace"

  const createMark = `<span class="mono new" aria-hidden="true">${icon("plus")}</span>`

  const blocked = c.createBlocked ?? null

  const limitNote =
    blocked === null
      ? ""
      : `<p class="limit-note">Personal plan includes 1 free workspace. <a href="${escape(blocked.billingUrl)}">Upgrade ${escape(blocked.workspace)} to Pro</a> to create another.</p>`

  // In the browser a row is the choice: one tap opens it. Create has a name to type, so it's a form of its own.
  if (c.asking.kind === "browser") {
    const button = (r: ReturnType<typeof pickRow>) => {
      const here = r.value === `workspace:${currentId}`

      return `<button class="pick" type="submit" name="choice" value="${escape(r.value)}"${r.origin === null ? "" : ` data-workspace-origin="${escape(r.origin)}"`}${here ? ` aria-current="true"` : ""}>${r.body}${here ? icon("check") : ""}</button>`
    }

    const createBlock =
      blocked !== null
        ? `<div class="workspaces">${limitNote}</div>`
        : `<div class="workspaces"><details class="group create-workspace"${c.name.kind === "retry" ? " open" : ""}><summary class="pick">${createMark}<span class="what"><strong>${createTitle}</strong></span></summary><form method="post" action="${action}">${hidden}<input type="hidden" name="choice" value="create"><div class="row">${nameInput("workspace-name")}<button class="btn btn-primary" type="submit">Create</button></div></form></details></div>`

    return `${head}${headingHtml("h1", "Choose workspace", null, { cls: "lead" })}
${problem}
<form method="post" action="${action}">${hidden}<div class="workspaces">${lists(button)}</div></form>
${createBlock}
${tail}`
  }

  // An agent's consent: a row only selects (a check shows which); Continue grants it.
  const option = (r: ReturnType<typeof pickRow>) =>
    `<label class="pick"><input type="radio" name="choice" value="${escape(r.value)}"${r.value === selected ? " checked" : ""}>${r.body}${icon("check")}</label>`

  const agentCreateTitle =
    c.workspaces.length + c.colleagues.length === 0 ? "Create your workspace" : "New workspace"

  const create =
    blocked !== null
      ? limitNote
      : `<div class="create-link-wrap"><label class="create-link"><input type="radio" name="choice" value="create"${selected === "create" ? " checked" : ""}><span class="plus-ic" aria-hidden="true">${icon("plus")}</span><span class="link-text">${agentCreateTitle}</span><span class="check-ic" aria-hidden="true">${icon("check")}</span>${nameInput("workspace-name")}</label></div>`

  const options = `${lists(option)}${c.asking.named === null ? create : ""}`

  const { client, redirectHost, userCode } = c.asking

  // The agent's name is its own claim; where it sends you back is what proves who it is, so that shows when it runs elsewhere
  // (an agent on this computer has nothing to show: a loopback address says nothing to a person).
  const where = [
    client.kind === "document" ? `Described at <code>${escape(client.id)}</code>` : null,
    userCode !== null
      ? `Continue only if your terminal shows <code>${escape(userCode)}</code>`
      : isLoopback(redirectHost) || redirectHost === DEVICE_HOST
        ? null
        : `Sends you back to <code>${escape(redirectHost)}</code>`,
  ].filter((line) => line !== null)

  return `${head}${clientHead("Connect", client.name, where.length === 0 ? null : where.join(". "))}
${problem}
<form method="post" action="${action}">${hidden}<div class="workspaces">${options}</div>
<div class="choose quiet"><button class="btn btn-primary" type="submit" name="decision" value="allow">Continue</button><button class="btn btn-ghost" type="submit" name="decision" value="deny" formnovalidate>Cancel</button></div></form>
${tail}`
}

/** A trial workspace's claim link, opened signed in on the base host (trials.ts): one button makes it theirs. */
export const claimPage = (c: {
  readonly workspace: string
  readonly email: string
  readonly formToken: string
}) => `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Claim ${escape(c.workspace)} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${ALONE}${CONSENT}</style>
</head>
<body>
<main class="alone" id="consent">${WORDMARK}${headingHtml("h1", `Claim ${escape(c.workspace)}`, sub(`Signed in as ${escape(c.email)}. Your agent made this workspace and its apps; claimed, it's yours: you're its admin, its apps open for you and whoever you invite, and the agent goes on working, as you.`), { cls: "lead" })}
<form method="post" class="choose"><input type="hidden" name="form" value="${escape(c.formToken)}"><button class="btn btn-primary" type="submit">Claim it</button></form>
</main>
</body>
</html>`

/**
 * What the base host's sign-in pages add for an agent's sign-in (its link is where they go on to): the agent, as the consent page
 * names it, so Continue there is also Allow (the forms carry allow=1, base.ts ALLOWED_PARAM); and a button per sign-in provider
 * set up (Google, a company's own: oidc.ts), first.
 */
type SignInExtras = {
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

const SIGN_IN = `
#signin { gap: var(--openbelt-space-sm); }
#signin .inside { border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); border: 1px solid var(--openbelt-color-border); text-align: left; overflow: hidden; }
#signin .of { display: flex; align-items: center; gap: var(--openbelt-space-sm); padding: 10px var(--openbelt-space-sm); min-width: 0; }
#signin .of .l { flex: 1; min-width: 0; }
#signin .of .t { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#signin .of .s { display: block; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#signin .of > .icon { flex: none; color: var(--openbelt-color-muted); }
#signin .lead strong { color: var(--openbelt-color-primary); font-weight: 600; }
#signin form { display: grid; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-sm) 0 0; text-align: left; }
#signin form > label:not(.visually-hidden) { font: var(--openbelt-type-label); }
#signin .again form { margin: 0; }
#signin .input { width: 100%; height: 40px; }
#signin .code-input { font: var(--openbelt-type-mono-md); font-size: 24px; letter-spacing: 0.4em; height: 56px; padding-left: 0.4em; text-align: center; }
#signin .btn { justify-content: center; }
#signin .btn-primary, #signin .open-inbox { width: 100%; height: 40px; }
#signin .notice p { overflow-wrap: anywhere; }
#signin .again { display: flex; justify-content: center; flex-wrap: wrap; gap: var(--openbelt-space-2xs); }
#signin .again .btn { color: var(--openbelt-color-muted); }
#signin .btn-secondary { width: 100%; height: 40px; }
#signin .provider svg, #signin .mail .icon { width: 18px; height: 18px; flex: none; }
#signin .spin { display: none; width: 14px; height: 14px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; corner-shape: round; animation: spin 0.7s linear infinite; }
#signin .btn[aria-busy="true"] { opacity: 0.8; pointer-events: none; }
#signin .btn[aria-busy="true"] .spin { display: inline-block; }
#signin .btn[aria-busy="true"] > svg { display: none; }
@keyframes spin { to { transform: rotate(360deg); } }
/* On a phone the keyboard takes the bottom half: the form sits near the top, so its button stays in view. */
@media (max-width: 600px) { #signin { align-content: start; padding-top: var(--openbelt-space-3xl); } }
#signin .or { display: flex; align-items: center; gap: var(--openbelt-space-xs); margin: var(--openbelt-space-2xs) 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
#signin .or::before, #signin .or::after { content: ""; flex: 1; border-top: 0.5px solid var(--openbelt-color-border-strong); }
`

/** Google's "G", as its sign-in buttons show it. */
const GOOGLE_G = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`

/** The page's heading: the agent being connected (the consent page's words), else what the page would say. */
const signInHeading = (v: SignInExtras, otherwise: string) =>
  v.agent === undefined || v.agent === null
    ? headingHtml("h1", otherwise, null, { cls: "lead" })
    : clientHead(
        "Connect",
        v.agent.name,
        isLoopback(v.agent.redirectHost)
          ? null
          : `Sends you back to <code>${escape(v.agent.redirectHost)}</code>`,
      )

/** What every form on an agent's sign-in page carries: Continue is Allow. */
const allowOf = (v: SignInExtras): Record<string, string> =>
  v.agent === undefined || v.agent === null ? {} : { allow: "1" }

const SPIN = `<span class="spin" aria-hidden="true"></span>`

/** A Continue with <provider> button per provider set up: the first one filled, the rest secondary. */
const providerForms = (
  v: SignInExtras & { readonly next: string; readonly attempt: string },
  email: string,
) =>
  (v.providers ?? [])
    .map(
      (p, at) =>
        `<form method="post" action="/_signin/${p.slug}" class="provider-form">${hiddenOf({ next: v.next, attempt: v.attempt, email, ...allowOf(v) })}<button class="btn ${at === 0 ? "btn-primary" : "btn-secondary"} provider" type="submit">${p.slug === "google" ? GOOGLE_G : icon("building")}${SPIN}Continue with ${escape(p.name)}</button></form>`,
    )
    .join("")

/** A button says it's working once its form is sent; Continue with a provider takes the email typed so far. */
const SIGN_IN_SCRIPT = `<script>
document.querySelectorAll("#signin form").forEach((form) => form.addEventListener("submit", (event) => {
  const field = document.getElementById("email")
  if (form.classList.contains("provider-form") && field) form.elements.email.value = field.value
  const button = event.submitter
  if (button) setTimeout(() => button.setAttribute("aria-busy", "true"))
}))
addEventListener("pageshow", () => document.querySelectorAll("#signin [aria-busy]").forEach((b) => b.removeAttribute("aria-busy")))
</script>`

/** The sign-in page's address with the empty email form, even in a browser that remembers one. */
const anotherEmail = (next: string, attempt: string) =>
  `/signin?${new URLSearchParams({ next, attempt, another: "1" }).toString()}`

const claimHeading = (next: string, workspace: string) =>
  next.startsWith("/claim/")
    ? `Claim ${escape(/^\/claim\/([a-z0-9-]+)~/.exec(next)?.[1] ?? workspace)}: sign in and it's yours`
    : null

const problemOf = (problem: string | null) =>
  problem === null
    ? ""
    : `<div class="notice notice-error" role="alert">${icon("alert")}<div><p>${escape(problem)}</p></div></div>`

const hiddenOf = (fields: Readonly<Record<string, string>>) =>
  Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`)
    .join("")

const openInbox = (link: { readonly name: string; readonly href: string }) =>
  `<a class="btn btn-secondary open-inbox" href="${escape(link.href)}" target="_blank" rel="noopener noreferrer">Open ${escape(link.name)}${icon("externalLink")}</a>`

const signInBody = (v: SignInView) => {
  if (v.step === "email") {
    const anyProvider = (v.providers ?? []).length > 0

    const remix = remixSignIn(v.next)

    return `${signInHeading(v, remix === null ? (claimHeading(v.next, v.workspace) ?? (v.welcome === true ? "Welcome back" : "Sign in")) : "Sign in to remix")}${remix ?? ""}${problemOf(v.problem)}${anyProvider ? `${providerForms(v, v.email)}<p class="or">or</p>` : ""}
<form method="post" action="/signin">${hiddenOf({ next: v.next, attempt: v.attempt, ...allowOf(v) })}<label class="visually-hidden" for="email">Email</label><input class="input" id="email" name="email" type="email" autocomplete="email" enterkeyhint="send" placeholder="you@example.com" required${anyProvider || v.email !== "" ? "" : " autofocus"} value="${escape(v.email)}"><button class="btn ${anyProvider ? "btn-secondary" : "btn-primary"} mail" type="submit">${icon("mail")}${SPIN}Email me a code</button></form>`
  }

  if (v.step === "provider_other")
    return `${headingHtml("h1", `Different ${escape(v.provider.name)} account`, sub(`${escape(v.provider.name)} signed you in as <strong>${escape(v.email)}</strong>, not <strong>${escape(v.asked)}</strong>.`), { cls: "lead" })}
<form method="post" action="/_signin/${v.provider.slug}/other">${hiddenOf({ t: v.ticket, next: v.next, attempt: v.attempt })}<button class="btn btn-primary" type="submit">${SPIN}Continue as ${escape(v.email)}</button></form>
<form method="post" action="/signin">${hiddenOf({ email: v.asked, next: v.next, attempt: v.attempt, ...allowOf(v) })}<button class="btn btn-secondary mail" type="submit">${icon("mail")}${SPIN}Email a code to ${escape(v.asked)}</button></form>`

  if (v.step === "code")
    return `${headingHtml("h1", "Check your email", sub(`We sent a code to <strong>${escape(v.email)}</strong>.`), { cls: "lead" })}${problemOf(v.problem)}${v.inbox === null ? "" : openInbox(inboxLink(v.inbox))}
<form method="post" action="/signin/code">${hiddenOf({ email: v.email, next: v.next, attempt: v.attempt, ...allowOf(v) })}<label class="visually-hidden" for="code">Code</label><input class="input code-input" id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus><button class="btn btn-primary" type="submit">${SPIN}Sign in</button></form>
<div class="again"><form method="post" action="/signin">${hiddenOf({ email: v.email, next: v.next, attempt: v.attempt, ...allowOf(v) })}<button class="btn btn-ghost" type="submit">Send another code</button></form><a class="btn btn-ghost" href="${escape(anotherEmail(v.next, v.attempt))}">Use another email</a></div>`

  if (v.step === "link")
    return `${headingHtml("h1", "Sign in", sub(`Continue as ${escape(v.email)}.`), { cls: "lead" })}
<form method="post" action="/signin/link">${hiddenOf({ t: v.ticket })}<button class="btn btn-primary" type="submit">Sign in</button></form>`

  if (v.step === "claim")
    return `${headingHtml("h1", `Claim ${escape(v.workspace)}`, sub("You'll be its admin."), { cls: "lead" })}${problemOf(v.problem)}
<form method="post"><label for="email">Email</label><input class="input" id="email" name="email" type="email" autocomplete="email" enterkeyhint="go" placeholder="you@example.com" required autofocus><button class="btn btn-primary" type="submit">${SPIN}Claim it</button></form>`

  if (v.step === "gone")
    return `${headingHtml("h1", "This link doesn't work", sub(escape(v.message)), { cls: "lead" })}<a class="btn btn-primary" href="/signin">Sign in with your email</a>`

  return `${headingHtml("h1", "You're signed out", v.door === null ? null : sub(`${escape(v.workspace)} still opens as ${escape(v.door)} on this computer.`), { cls: "lead" })}<a class="btn btn-primary" href="/signin">Sign in</a>`
}

/** The page a device sign-in (`openbelt login`) is approved on: the code to check against the terminal, or a box to type it in. */
export type DeviceView =
  | {
      readonly kind: "confirm"
      readonly client: string
      readonly userCode: string
      readonly authorize: string
    }
  | { readonly kind: "enter"; readonly problem: string | null }

const DEVICE = `
#signin .code-shown { margin: 0; padding: var(--openbelt-space-sm); border-radius: var(--openbelt-radius-md); border: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-mono-md); font-size: 28px; letter-spacing: 0.15em; text-align: center; }
#signin .code-input { letter-spacing: 0.15em; text-transform: uppercase; }
`

export const devicePage = (v: DeviceView) => `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>Sign in · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${ALONE}${CLIENT_HEAD_CSS}${SIGN_IN}${DEVICE}</style>
</head>
<body>
<main class="alone" id="signin">${
  v.kind === "confirm"
    ? `${pairHtml(deviceTile(v.client), OB_TILE, "arrowLeftRight")}${clientHead("Confirm code", v.client)}
<p class="code-shown">${escape(v.userCode)}</p>
<a class="btn btn-primary" href="${escape(v.authorize)}">Continue</a>`
    : `${WORDMARK}${headingHtml("h1", "Enter the code from your terminal", null, { cls: "lead" })}${problemOf(v.problem)}
<form method="get" action="${DEVICE_PATH}"><label class="visually-hidden" for="code">Code</label><input class="input code-input" id="code" name="user_code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="BCDF-GHJK" maxlength="9" required autofocus><button class="btn btn-primary" type="submit">Continue</button></form>`
}</main>
</body>
</html>`

export const signInPage = (v: SignInView) => {
  const headMark =
    v.step === "email" && v.agent !== undefined && v.agent !== null
      ? pairHtml(agentMark(v.agent.name, icon("bot")), OB_TILE, "arrowLeftRight")
      : WORDMARK

  return `<!doctype html>
<html lang="en" data-theme="system">
<head>
<script>${THEME_SCRIPT}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>Sign in · ${escape(v.workspace)} · OpenBelt</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="alternate" type="text/markdown" href="/auth.md" title="For AI agents">
<style>${tokensCss}${baseCss}${componentsCss}${AVATAR_CSS}${logoCss}${ALONE}${CLIENT_HEAD_CSS}${SIGN_IN}</style>
</head>
<body>
<main class="alone" id="signin">${headMark}${signInBody(v)}</main>
${SIGN_IN_SCRIPT}
</body>
</html>`
}
