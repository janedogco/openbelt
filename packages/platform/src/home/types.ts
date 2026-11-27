import type { Plan } from "../billing.ts"
import type { Sort } from "../directory.ts"
import type { Inside } from "../starters.ts"

export type Card = {
  readonly name: string
  /** Its openbelt.json "title", or null to show its URL slug. */
  readonly title: string | null
  readonly description: string
  readonly owner: string
  readonly created: string
  readonly updated: string | null
  readonly shot: string | null
  /** The tint behind its picture, as CSS: its own colour or its name's (colors.ts). */
  readonly color: string
  /** Its Lucide icon's `<svg>` (app-icons.ts), or null for its first letter. */
  readonly icon: string | null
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
  readonly cards: ReadonlyArray<Card>
  readonly total: number
  readonly next: number | null
  /** Where this page starts in the list: only the first page features its newest app. */
  readonly from: number
  readonly recent: ReadonlyArray<Card>
  /** The apps the viewer opened last, newest first, each with when (ISO): Jump back in. */
  readonly jump: ReadonlyArray<{ readonly card: Card; readonly opened: string }>
  readonly q: string
  readonly sort: Sort
  /** Today's Most used: the apps the most people opened. */
  readonly popular: ReadonlyArray<Card>
  /** Today's New: the newest apps made. */
  readonly newest: ReadonlyArray<Card>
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
  /** Which page: Today, Apps (every app, or only the viewer's with `mine`), or the starter apps anyone can add. */
  readonly tab: "today" | "apps" | "starters"
  readonly mine: boolean
  readonly admin: boolean
  /** Open the Change sheet for this app as the page loads (?change=<app>, from Change on its store page or panel). */
  readonly changing: string | null
  /** On Starters, the starter whose page is open (?starter=), or null for them all. */
  readonly starter: string | null
  /** Every starter app (starters.ts), in order: Yours lists the first few not added beside Just updated, Starters all of them. */
  readonly starters: ReadonlyArray<StarterCard>
  /** Pinned apps, recent apps and nav counts for the workspace sidebar. */
  readonly sidebar: SidebarData
}

/** One app row inside the workspace sidebar (Pinned or Recent). */
export type SidebarItem = {
  readonly name: string
  readonly title: string | null
  readonly color: string
  /** Its Lucide icon's `<svg>` (app-icons.ts), or null for its first letter. */
  readonly icon: string | null
  /** ISO timestamp when opened or updated (shown on Recent rows). */
  readonly time?: string
}

/** What the workspace sidebar lists: the viewer's pinned and recent apps, app counts, and the CSRF token for pinning. */
export type SidebarData = {
  readonly pinned: ReadonlyArray<SidebarItem>
  readonly recent: ReadonlyArray<SidebarItem>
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
  /** Its icon.svg, from this repo's starters (never what a page sent), put in the page as it is. */
  readonly icon: string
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
 * Where a page of OpenBelt's own is: Today and Apps sit in the top bar, the rest in the person menu and settings' list; "you"
 * is Settings (/settings), the person menu as a page, which a phone's Settings tab opens.
 */
export type Place =
  | "today"
  | "apps"
  | "you"
  | "people"
  | "connections"
  | "agents"
  | "requests"
  | "activity"
  | "billing"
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
}

/** What an app's store page shows: the app, who made it, its live version and who can open it. */
export type Store = {
  readonly workspace: string
  readonly workspaceOrigin: string
  readonly top: Top
  readonly admin: boolean
  readonly app: Card
  readonly ownerName: string | null
  readonly live: { readonly version: string; readonly at: string; readonly by: string } | null
  readonly view: "private" | "workspace" | "public"
  /** What it uses and keeps (AppDO.storeFacts). */
  readonly facts: {
    readonly uses: ReadonlyArray<string>
    readonly runs: ReadonlyArray<{ readonly fn: string; readonly cron: string }>
    readonly collections: number
    readonly docs: number
  }
}
