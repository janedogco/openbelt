// A remix: a remix of an app someone can see, as an app of their own (WorkspaceDO.remix). It copies the live version's files, with
// openbelt.json's "public" taken out, and the documents its remixer may read; never a secret's value or a connection. The remix
// keeps where it came from (its panel's "Remixed from") and the app it came from keeps its remixes (its panel's "Remixes").
// Because a remix copies an app's code, making an app public looks for keys written into its files first (lib/publish-secrets.ts).
import type { AppFile, WorkspaceId } from "@openbelt/model"

/**
 * About how much of a remix crosses from one app's object to the other in one call: its files' bytes, or its documents' data. A
 * remix of any size moves in calls of this size, a few at once, so neither object holds more than a few of them; the app's own
 * budgets (OPENBELT_VERSIONS_APP_MB, OPENBELT_DATA_APP_MB) are what limit it.
 */
export const REMIX_CHUNK = 8_000_000

/** How many chunks of a remix's files are under way at once (a lab: 4 was quickest of 1, 2 and 4, with 4 processes). */
export const REMIX_CALLS = 4

/** At most this many documents in one call, however small they are. */
export const REMIX_CHUNK_DOCS = 20_000

/** A file of the live version a remix names by its hash, its bytes copied before the remix's first deploy. */
export type RemixRef = {
  readonly path: string
  readonly hash: string
  readonly size: number
  readonly store?: "inline" | "external"
}

/**
 * A chunk of a remix's documents, oldest first: a JSON array of [collection, id, data, author, authorName, updatedBy, created,
 * updated] each, `n` of them, the last of them at seq `last` in the app they came from.
 */
export type RemixDocs = { readonly rows: string; readonly n: number; readonly last: number }

/** How many of an app's newest remixes it keeps to list; it counts them all. */
export const REMIXES_KEPT = 200

/** How many of an app's newest remixes its panel asks about (whether each is still there and public). */
export const REMIXES_SHOWN = 30

/** `name` with `suffix`, cut so that both fit in `room` characters and no dash is left doubled or at the cut. */
export const fitted = (name: string, suffix: string, room: number) =>
  `${name.slice(0, Math.max(1, room - suffix.length)).replace(/-+$/, "")}${suffix}`

/**
 * The name a remix of `app` takes unless its remixer gives one: the app's name with -remix, in the `room` an app's name has in
 * the remixer's workspace (hosts.ts appNameRoom). A remix's own remix keeps the one suffix (potluck-remix, not
 * potluck-remix-remix), so a taken name counts up instead: potluck-remix-2.
 */
export const remixNameOf = (app: string, room: number) =>
  fitted(app.replace(/-remix(-\d+)?$/, ""), "-remix", room)

/**
 * What an app hands a remix of it (AppDO.remixSource): no bytes and no documents, which come after in chunks (AppDO.remixBlobs,
 * AppDO.remixDocs). openbelt.json comes whole, without its "public"; every other file by its hash.
 */
export type RemixSource = {
  readonly files: ReadonlyArray<AppFile>
  readonly refs: ReadonlyArray<RemixRef>
  readonly sourceWorkspace?: WorkspaceId | undefined
  readonly sourceAppId?: string | undefined
  /** How many documents of each collection its remixer may read: all of them come across. */
  readonly collections: ReadonlyArray<{ readonly collection: string; readonly docs: number }>
  readonly description: string | undefined
  /** Its functions' names, and the secrets they name: the remix needs its own value for each. */
  readonly functions: ReadonlyArray<string>
  readonly secrets: ReadonlyArray<string>
}

/** Where a remix came from, kept by the workspace that holds the remix. */
export type RemixedFrom = {
  readonly workspace: WorkspaceId
  /** The source's own id, so a remix that is deleted can tell it. */
  readonly id: string
  readonly app: string
  /** The owner's name, when they have one: never their email, which another workspace's people must not learn. */
  readonly by: string | null
  /** Its page when it was remixed: the public host's for another workspace's app, its frame for one of this workspace's. */
  readonly url: string
  readonly at: string
}

/** One remix of an app, kept by the app it came from. */
export type RemixRecord = {
  readonly id: string
  readonly workspace: WorkspaceId
  readonly workspaceName: string
  readonly app: string
  readonly by: string | null
  readonly at: string
}
