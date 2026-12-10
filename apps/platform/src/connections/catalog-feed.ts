import * as Runtime from "@openbelt/runtime"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type {
  CatalogFeedPlugin,
  CatalogRefreshStatus,
  RawCatalogFeedEntry,
} from "../plugins/contracts/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import {
  applyCatalogOverlay,
  catalogEntries,
  type ExternalCatalogEntry,
  ProviderSchema,
} from "./providers.ts"

export type CatalogRefreshResult = CatalogRefreshStatus & {
  readonly providers: number
}

const decodeProvider = Schema.decodeUnknownOption(ProviderSchema)

let activeGen = 0

let activeFeed: CatalogFeedPlugin | undefined

let subscribed = false

const decodeEntries = (rawEntries: ReadonlyArray<RawCatalogFeedEntry>) => {
  const entries: Array<ExternalCatalogEntry> = []

  for (const raw of rawEntries) {
    const provider = decodeProvider(raw.provider)

    if (Option.isNone(provider)) {
      throw new Error("catalog feed didn't match version 1 schema")
    }

    entries.push(
      raw.icon === undefined
        ? { family: raw.family, provider: provider.value }
        : { family: raw.family, provider: provider.value, icon: raw.icon },
    )
  }

  return entries
}

const applyForRefresh =
  (gen: number) =>
  (rawEntries: ReadonlyArray<RawCatalogFeedEntry>): void => {
    if (gen !== activeGen) return

    applyCatalogOverlay(decodeEntries(rawEntries))
  }

const applyForStart =
  (feedId: string, gen: number) =>
  (rawEntries: ReadonlyArray<RawCatalogFeedEntry>): void => {
    if (gen !== activeGen) return

    try {
      applyCatalogOverlay(decodeEntries(rawEntries))
    } catch (err) {
      Runtime.say(
        "warn",
        `catalog feed ${feedId} start update ignored: ${err instanceof Error ? err.message : String(err)}`,
        { feed: feedId },
      )
    }
  }

const withProviderCount = (status: CatalogRefreshStatus): CatalogRefreshResult => ({
  ...status,
  providers: catalogEntries().length,
})

const runFeedRefresh = Effect.fn("CatalogFeed.runRefresh")(function* (
  feed: CatalogFeedPlugin,
  gen: number,
): Effect.fn.Return<CatalogRefreshResult> {
  const status = yield* Effect.suspend(() => feed.refreshNow(applyForRefresh(gen))).pipe(
    Effect.catchCause((cause) => {
      const error = Cause.pretty(cause)

      Runtime.say("warn", `catalog feed ${feed.id} refresh failed: ${error}`, { feed: feed.id })

      return Effect.succeed({
        configured: true,
        status: "failed" as const,
        overlay: 0,
        error,
      } satisfies CatalogRefreshStatus)
    }),
  )

  return withProviderCount(status)
})

const startFeedSafely = (feed: CatalogFeedPlugin, gen: number) => {
  try {
    feed.start(applyForStart(feed.id, gen))
  } catch (err) {
    Runtime.say(
      "warn",
      `catalog feed ${feed.id} start failed: ${err instanceof Error ? err.message : String(err)}`,
      { feed: feed.id },
    )
  }
}

const syncActiveFeed = Effect.fn("CatalogFeed.sync")(function* (
  resetOverlay: boolean,
  refreshOnSwitch: boolean,
): Effect.fn.Return<CatalogFeedPlugin> {
  const next = platformPlugins.catalogFeed()

  if (next === activeFeed) return next

  activeGen += 1
  activeFeed = next

  const gen = activeGen

  if (resetOverlay) applyCatalogOverlay([])

  startFeedSafely(next, gen)

  if (refreshOnSwitch) {
    yield* runFeedRefresh(next, gen).pipe(Runtime.holdingTimeout("5 seconds"), Effect.asVoid)
  }

  return next
})

export const refreshCatalogFeed = Effect.fn("CatalogFeed.refresh")(
  function* (): Effect.fn.Return<CatalogRefreshResult> {
    const feed = yield* syncActiveFeed(true, false)

    return yield* runFeedRefresh(feed, activeGen)
  },
)

/** Load cached feed, fetch once at startup (non-fatal on outage), arm background ETag refresh, and re-sync on plugin reload. */
export const startCatalogFeed = Effect.fn("CatalogFeed.start")(
  function* (): Effect.fn.Return<CatalogRefreshResult> {
    if (!subscribed) {
      subscribed = true
      platformPlugins.onChange(() => syncActiveFeed(true, true).pipe(Effect.asVoid))
    }

    const feed = yield* syncActiveFeed(false, false)

    return yield* runFeedRefresh(feed, activeGen)
  },
)
