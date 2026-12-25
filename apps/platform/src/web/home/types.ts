import type { DeviceTarget } from "../../lib/device-apps.ts"
import type { AppCollections } from "../../objects/workspace/app-collections.ts"
import type { Plan } from "@openbelt/model"
import type { AppCategory, ClassificationSource } from "@openbelt/model/categories"
import type { Sort } from "../../objects/workspace/directory.ts"
import type { SafeHtml } from "../ui/html.ts"
import type { Inside } from "../../objects/workspace/starters.ts"
import type { ArchivedDraft } from "../../plugins/contracts/index.ts"

export type Card = {
  readonly unopened?: boolean
  readonly name: string
  /** Its openbelt.json "title", or null to show its URL slug. */
  readonly title: string | null
  readonly description: string
  readonly owner: string
  readonly created: string
  readonly updated: string | null
  readonly shot: string | null
  readonly backgrounds?: string | null
  /** The tint behind its picture, as CSS: its own colour or its name's (colors.ts). */
  readonly color: string
  /** Its Lucide icon's `<svg>` (app-icons.ts), or null for its first letter. */
  readonly icon: string | null
  readonly category: AppCategory | null
  readonly categorySource: ClassificationSource | null
  readonly tags: ReadonlyArray<string>
  readonly tagsSource: ClassificationSource | null
  readonly coming: boolean
  /** Whether the workspace's directory has the app's entry yet (an app deployed before it is asked for it soon after). */
  readonly entered: boolean
  /** Whether the viewer may delete it: its owner or a workspace admin (the workspace checks again when asked). */
  readonly manage: boolean
  /** How many people opened it in the last 90 days. */
  readonly people: number
}

/** What the home page shows: one page of the apps asked for, out of `total`; `next` is where the next page starts. */
export type Gallery = {
  readonly availableDevices: readonly DeviceTarget[]
  readonly cards: ReadonlyArray<Card>
  readonly total: number
  readonly next: number | null
  readonly filter: "new" | "recent" | "pinned" | DeviceTarget | null
  readonly q: string
  readonly sort: Sort
  /** Active category filter (?category=), or null for All apps. */
  readonly category: AppCategory | null
  /** Non-empty categories in canonical order with counts visible to the viewer. */
  readonly categories: ReadonlyArray<{ readonly id: AppCategory; readonly count: number }>
  readonly collection: string | null
  readonly directory: boolean
  readonly fromDirectory?: boolean
  readonly collections: AppCollections | null
}

export type PluginBanner = {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly tone: "info" | "warn"
  readonly href?: string | undefined
  readonly linkLabel?: string | undefined
}

export type Home = {
  /** While an admin views the workspace as someone (View as): the band that says who. */
  readonly band: string
  readonly workspace: string
  readonly workspaceOrigin: string
  readonly switcher: string
  /** Workspaces the signed-in viewer can switch to from the unified top menu. */
  readonly workspaces?: ReadonlyArray<WorkspaceChoice> | undefined
  /** Where the workspace's icon is shown from; null, its first letter stands in. */
  readonly icon: string | null
  /** The MCP address an agent signs in to by itself from here (the Connect dialog's one command). */
  readonly mcp: string
  readonly viewer: {
    readonly email: string
    readonly name: string
    /** Where their picture is shown from (people.ts avatarPath); null or missing, their initials stand in. */
    readonly avatar?: string | null | undefined
  } | null
  /** The viewer's form token for this host, sent with a delete; null signed out. */
  readonly form: string | null
  readonly signOut: boolean
  readonly gallery: Gallery
  /** People who asked to join and aren't invited yet, shown to an admin. */
  readonly asks: ReadonlyArray<string>
  /** Which tab on Apps: the workspace's apps (all, or only the viewer's with `mine`), the starter apps anyone can add, archived Studio drafts, or Trash. */
  readonly tab: "apps" | "starters" | "archived" | "trash"
  readonly mine: boolean
  readonly admin: boolean
  /** Open the Change sheet for this app as the page loads (?change=<app>, from Change on its store page or panel). */
  readonly changing: string | null
  /** On Starters, the starter whose page is open (?starter=), or null for them all. */
  readonly starter: string | null
  /** Every starter app (starters.ts), in order: Yours lists the first few not added beside Just updated, Starters all of them. */
  readonly starters: ReadonlyArray<StarterCard>
  /** Whether built-in Studio (New app, Archived tab, In progress dock) is enabled for this workspace. */
  readonly studioEnabled?: boolean | undefined
  /** Whether the signed-in viewer has an AI provider ready to enter /build directly. */
  readonly aiConnected?: boolean | undefined
  /** Archived unsaved Studio drafts shown on Apps → Archived. */
  readonly archived?: ReadonlyArray<ArchivedDraft> | undefined
  /** Soft-deleted apps kept in Trash for 30 days, shown on Apps → Trash. */
  readonly trash?: ReadonlyArray<TrashedApp> | undefined
  /** Pinned apps, newest apps and nav counts for the workspace sidebar. */
  readonly sidebar: SidebarData
  /** Structured SafeHtml banners contributed by platform plugins for the workspace-banner slot. */
  readonly pluginBanners?: ReadonlyArray<PluginBanner> | undefined
}

/** One recently deleted app shown on the Trash tab. */
export type TrashedApp = {
  readonly id: string
  readonly name: string
  readonly title: string | null
  readonly color: string
  /** Its Lucide icon's `<svg>` (app-icons.ts), or null for its first letter. */
  readonly icon: string | null
  readonly deletedAt: string
  readonly purgeAt: string
}

/** One app row inside the workspace sidebar (Pinned or New). */
export type SidebarItem = {
  readonly name: string
  readonly title: string | null
  readonly color: string
  /** Its Lucide icon's `<svg>` (app-icons.ts), or null for its first letter. */
  readonly icon: string | null
  /** ISO timestamp when created (shown on New rows). */
  readonly time?: string
}

/** What the workspace sidebar lists: the viewer's pinned apps, newest apps, app counts, and the CSRF token for pinning. */
export type SidebarData = {
  readonly pinned: ReadonlyArray<SidebarItem>
  readonly newest: ReadonlyArray<SidebarItem>
  readonly counts: {
    readonly all: number
    readonly yours: number
    readonly starters: number
  }
  readonly needs?: number
  readonly requests?: number
  readonly form?: string | null
}

/** A starter app as Apps shows it. */
export type StarterCard = {
  readonly name: string
  readonly title: string
  readonly description: string
  /** Its Lucide icon's `<svg>` (app-icons.ts), or null for its first letter, drawn in .app-tile. */
  readonly icon: string | null
  readonly color: string
  /** Its picture made ahead, by version (GET /_starters/<name>/picture?v=), or null: its icon instead. */
  readonly picture: string | null
  /** The app it was added as in this workspace, or null when it isn't. */
  readonly app: string | null
  /** Whether the viewer may remove that app: its owner or a workspace admin. */
  readonly manage: boolean
  /** What's inside it, for its page. */
  readonly inside: Inside
  /** Another app already named as the starter is, and the free name its page adds it as instead (journal-2); else null. */
  readonly taken: { readonly card: Card; readonly free: string } | null
}

/**
 * Where a page of OpenBelt's own is: Apps sits in the sidebar, the rest in the person menu and settings' list; "you"
 * is Settings (/settings), the person menu as a page, which a phone's Settings tab opens.
 */
export type Place =
  | "apps"
  | "build"
  | "you"
  | "appearance"
  | "devices"
  | "people"
  | "connections"
  | "agents"
  | "requests"
  | "activity"
  | `slot:${string}`
  | "settings"
  | null

/** What You shows about the viewer beyond their name: their role and groups here, and the token their picture's forms send. */
export type You = {
  readonly formToken: string
  readonly role: "admin" | "member"
  readonly groups: ReadonlyArray<string>
}

/** One workspace entry shown inside the unified top workspace/account menu. */
export type WorkspaceChoice = {
  readonly name: string
  readonly href: string
  readonly current: boolean
  readonly plan?: Plan | undefined
  readonly subtitle?: string | null | undefined
}

/** What the workspace sidebar shell needs about who is looking, from the gateway. */
export type Top = {
  readonly switcher: string
  /** Workspaces the signed-in viewer can switch to from the unified top menu. */
  readonly workspaces?: ReadonlyArray<WorkspaceChoice> | undefined
  /** Where the workspace's icon is shown from (people.ts workspaceIconPath); null, its first letter stands in. */
  readonly icon: string | null
  readonly viewer: Home["viewer"]
  readonly signOut: boolean
  /** While an admin views the workspace as someone (View as): the band that says who. */
  readonly band?: string
  /** Pinned apps, recent apps, nav counts, and CSRF form token for live pinning. */
  readonly sidebar?: SidebarData | undefined
  /** Optional Studio "In progress" floating dock slot, rendered only when Studio is enabled. */
  readonly studioDock?: SafeHtml | undefined
}

/** What an app's store page shows: the app, who made it, its live version and who can open it. */
export type Store = {
  readonly launch: {
    readonly expanded: boolean
    readonly src: string
    readonly devices: readonly { target: DeviceTarget; added: boolean }[]
    readonly pinned: boolean
    readonly related: ReadonlyArray<Card>
    readonly edit: string
    readonly crossOriginIsolated: boolean
  }
  readonly workspace: string
  readonly workspaceOrigin: string
  readonly top: Top
  readonly admin: boolean
  readonly form: string | null
  readonly classifierEnabled: boolean
  readonly app: Card
  readonly ownerName: string | null
  readonly live: { readonly version: string; readonly at: string; readonly by: string } | null
  readonly view: "private" | "workspace" | "public"
  /** What it uses and keeps (AppDO.storeFacts). */
  readonly facts: {
    readonly uses: ReadonlyArray<string>
    readonly runs: ReadonlyArray<{
      readonly fn: string
      readonly cron: string
      readonly lastOk: boolean | null
      readonly lastError: string | null
      readonly lastAt: string | null
    }>
    readonly collections: number
    readonly docs: number
  }
}
