import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { AiProviderId, AiScope } from "../../ai/providers.ts"
import type { Device } from "../../auth/devices.ts"
import type { Top } from "../home/index.ts"
import type { Inbox } from "../../auth/inbox.ts"
import {
  type AgentApps,
  type AgentLevel,
  type AppCounts,
  type SettingsAction,
  Want,
  type Workspace,
  type WorkspaceId,
} from "@openbelt/model"
import type { ProviderButton } from "../../auth/oidc.ts"
import type {
  Member,
  NavCounts,
  Notice,
  WorkspaceData,
} from "../../objects/workspace/view-models.ts"

export {
  doneNotice,
  refusedNotice,
  type AccountData,
  type AgentUse,
  type Ask,
  type Asked,
  type AsksData,
  type Member,
  type NavCounts,
  type Notice,
  type PersonDetail,
  type RequestData,
  type Result,
  type WhoHas,
  type WorkspaceData,
} from "../../objects/workspace/view-models.ts"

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
  | { readonly kind: "import" }
  | { readonly kind: "provider"; readonly id: string }
  | { readonly kind: "address" }
  | { readonly kind: "billing" }
  | { readonly kind: "settings" }

export const isConnectionsPage = (page: WorkspacePage) =>
  page.kind === "catalog" ||
  page.kind === "import" ||
  page.kind === "provider" ||
  page.kind === "address"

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
    Match.when("connections/import", () => ({ kind: "import" as const })),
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

export const warnNotice = (message: string): Notice => ({
  ok: true,
  message,
  made: null,
  tone: "warning",
})

/** The top bar's facts, and the counts for Settings' list. */
export type SettingsTop = Top & {
  readonly counts: NavCounts
  /** Whether this server bills (OPENBELT_STRIPE_SECRET_KEY set): the list shows Billing. */
  readonly billing: boolean
}

export type AiProviderSummary = {
  readonly provider: AiProviderId
  readonly label: string | null
  readonly email: string | null
  readonly baseUrl: string | null
  readonly model: string | null
  readonly manageUrl: string | null
  readonly creditRemaining: number | null
  readonly creditLimit: number | null
}

export type AiSummary = {
  readonly personal: AiProviderSummary | null
  readonly workspace: AiProviderSummary | null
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
  readonly admin: boolean
  readonly scope: AiScope
  readonly chatgptEnabled: boolean
  readonly personal: AiProviderSummary | null
  readonly workspace: AiProviderSummary | null
  readonly apiKeyConfigured: boolean
  readonly initialProvider: AiProviderId | null
  readonly changing: boolean
  readonly app: string
  readonly returnTo: string
  readonly formToken: string
  readonly notice: string
  readonly error: string
}

/** Which section of Connections is open; Workspace (admins) carries the workspace's connections. */
export type ConnectionsTab =
  | { readonly kind: "yours" }
  | { readonly kind: "browse" }
  | { readonly kind: "apps" }
  | { readonly kind: "needs" }
  | { readonly kind: "ai" }
  | { readonly kind: "workspace"; readonly data: WorkspaceData }

/** One use of a connection, for its page's Recent uses. */
export type RecentUse = {
  readonly at: string
  readonly person: string
  readonly tool: string
  readonly app: string
  readonly outcome: string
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
  /** True when the OAuth client requested `apps:open` (can open workspace apps in a browser view). */
  readonly appOpen?: boolean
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
      /** Configured in OPENBELT_SIGNIN_FIXED: no email was sent; prompt directly for the static sign-in code. */
      readonly fixed?: boolean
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
