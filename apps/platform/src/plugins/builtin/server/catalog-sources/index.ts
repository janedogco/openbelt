import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { text as envText } from "@openbelt/runtime/settings"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import type {
  CatalogFeedPlugin,
  CatalogRefreshStatus,
  RawCatalogFeedEntry,
} from "../../../contracts/catalog.ts"
import { define } from "../../../kernel/host.ts"

const FeedIconUrl = Schema.String.check(
  Schema.isPattern(/^https:\/\/[^\s/]+(?:\/\S*)?$/, { description: "an https icon URL" }),
)

const FeedEntrySchema = Schema.Struct({
  family: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,29}$/)),
  icon: Schema.optionalKey(FeedIconUrl),
  provider: Schema.Json,
})

const CatalogFeedSchema = Schema.Struct({
  version: Schema.Literal(1),
  updatedAt: Schema.optionalKey(Schema.String),
  providers: Schema.Array(FeedEntrySchema),
})

type CatalogFeed = typeof CatalogFeedSchema.Type

const CacheRecordSchema = Schema.Struct({
  url: Schema.String,
  etag: Schema.optionalKey(Schema.String),
  feed: CatalogFeedSchema,
})

type CacheRecord = typeof CacheRecordSchema.Type

const decodeFeed = Schema.decodeUnknownOption(Schema.fromJsonString(CatalogFeedSchema))

const decodeCache = Schema.decodeUnknownOption(Schema.fromJsonString(CacheRecordSchema))

const FETCH_TIMEOUT_MS = 10_000

const MAX_FEED_BYTES = 4 * 1024 * 1024

const REFRESH_INTERVAL_MS = 10 * 60 * 1000

type ApplyEntries = (entries: ReadonlyArray<RawCatalogFeedEntry>) => void

let lastEtag: string | undefined

let overlayCount = 0

let refreshTimer: ReturnType<typeof setInterval> | undefined

let activeApply: ApplyEntries | undefined

let activeUrl: string | undefined

let inFlight: Promise<CatalogRefreshStatus> | undefined

let inFlightUrl: string | undefined

const catalogFeedUrl = (): string | undefined => {
  const raw = envText("OPENBELT_CATALOG_URL", "").trim()

  if (raw === "" || raw.toLowerCase() === "off") return undefined

  return raw
}

const cachePath = () => {
  const base = envText("OPENBELT_DATA", "").trim() || join(homedir(), ".openbelt", "data")

  return join(base, "catalog-cache.json")
}

const toRawEntries = (feed: CatalogFeed): ReadonlyArray<RawCatalogFeedEntry> =>
  feed.providers.map((entry): RawCatalogFeedEntry =>
    entry.icon === undefined
      ? { family: entry.family, provider: entry.provider }
      : { family: entry.family, provider: entry.provider, icon: entry.icon },
  )

const loadDiskCache = (url: string, apply: ApplyEntries) => {
  try {
    const file = cachePath()

    if (!existsSync(file)) return false

    const parsed = decodeCache(readFileSync(file, "utf8"))

    if (Option.isNone(parsed) || parsed.value.url !== url) return false

    apply(toRawEntries(parsed.value.feed))
    overlayCount = parsed.value.feed.providers.length
    lastEtag = parsed.value.etag

    return true
  } catch {
    return false
  }
}

const saveDiskCache = (url: string, etag: string | undefined, feed: CatalogFeed) => {
  try {
    const file = cachePath()

    mkdirSync(dirname(file), { recursive: true })

    const record: CacheRecord = etag === undefined ? { url, feed } : { url, feed, etag }

    writeFileSync(file, JSON.stringify(record))
  } catch {
    // Non-fatal: in-memory snapshot stays active even if disk cache isn't writable.
  }
}

const urlAllowed = (raw: string): string | undefined => {
  if (!URL.canParse(raw)) return "OPENBELT_CATALOG_URL isn't a valid URL"

  const parsed = new URL(raw)

  if (parsed.protocol === "https:") return undefined

  const allowLocal = envText("OPENBELT_ALLOW_LOCAL_CONNECTIONS", "") === "1"

  if (
    allowLocal &&
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
  )
    return undefined

  return "OPENBELT_CATALOG_URL must use https://"
}

const fetchFeedOnce = async (url: string, apply: ApplyEntries): Promise<CatalogRefreshStatus> => {
  const problem = urlAllowed(url)

  if (problem !== undefined) {
    return {
      configured: true,
      status: "failed",
      overlay: overlayCount,
      error: problem,
    }
  }

  const headers = new Headers({ accept: "application/json", "user-agent": "OpenBelt-Catalog/1" })

  if (lastEtag !== undefined) headers.set("if-none-match", lastEtag)

  try {
    const response = await fetch(url, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })

    if (response.status === 304) {
      const base: CatalogRefreshStatus = {
        configured: true,
        status: "unchanged",
        overlay: overlayCount,
      }

      return lastEtag === undefined ? base : { ...base, etag: lastEtag }
    }

    if (response.status !== 200) {
      return {
        configured: true,
        status: "failed",
        overlay: overlayCount,
        error: `catalog feed answered HTTP ${response.status}`,
      }
    }

    const body = await response.text()

    if (Buffer.byteLength(body) > MAX_FEED_BYTES) {
      return {
        configured: true,
        status: "failed",
        overlay: overlayCount,
        error: `catalog feed exceeded ${MAX_FEED_BYTES} bytes`,
      }
    }

    const parsed = decodeFeed(body)

    if (Option.isNone(parsed)) {
      return {
        configured: true,
        status: "failed",
        overlay: overlayCount,
        error: "catalog feed didn't match version 1 schema",
      }
    }

    const etag = response.headers.get("etag") ?? undefined

    const deliver = activeApply ?? apply

    deliver(toRawEntries(parsed.value))
    overlayCount = parsed.value.providers.length
    lastEtag = etag
    saveDiskCache(url, etag, parsed.value)

    const base: CatalogRefreshStatus = {
      configured: true,
      status: "updated",
      overlay: overlayCount,
    }

    return etag === undefined ? base : { ...base, etag }
  } catch (cause) {
    return {
      configured: true,
      status: "failed",
      overlay: overlayCount,
      error: cause instanceof Error ? cause.message : String(cause),
    }
  }
}

const runFetch = (url: string, apply: ApplyEntries): Promise<CatalogRefreshStatus> => {
  if (inFlight !== undefined && inFlightUrl === url) return inFlight

  const current = fetchFeedOnce(url, apply).finally(() => {
    if (inFlight === current) {
      inFlight = undefined
      inFlightUrl = undefined
    }
  })

  inFlight = current
  inFlightUrl = url

  return current
}

const catalogR2Feed: CatalogFeedPlugin = {
  id: "catalog-r2-feed",
  start: (apply) => {
    const url = catalogFeedUrl()

    if (url === undefined) return

    activeApply = apply
    activeUrl = url

    if (!loadDiskCache(url, apply)) lastEtag = undefined

    void runFetch(url, apply)

    if (refreshTimer === undefined) {
      refreshTimer = setInterval(() => {
        const nextUrl = activeUrl ?? catalogFeedUrl()

        if (nextUrl !== undefined && activeApply !== undefined) void runFetch(nextUrl, activeApply)
      }, REFRESH_INTERVAL_MS)
      refreshTimer.unref()
    }
  },
  refreshNow: (apply) =>
    Effect.promise(async () => {
      activeApply = apply

      const url = catalogFeedUrl()

      if (url === undefined) {
        overlayCount = 0
        apply([])

        return {
          configured: false,
          status: "off" as const,
          overlay: 0,
        }
      }

      activeUrl = url

      return runFetch(url, apply)
    }),
}

export const catalogSourcesPlugin = define({
  id: "catalog-sources",
  effect: Effect.fn("plugin.catalog-sources")(function* (host) {
    const scope = yield* Scope.Scope

    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        if (refreshTimer !== undefined) {
          clearInterval(refreshTimer)
          refreshTimer = undefined
        }
      }),
    )

    yield* host.catalog.registerFeed(catalogR2Feed, { priority: 100 })
  }),
})
