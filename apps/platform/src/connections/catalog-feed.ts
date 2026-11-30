import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { text as envText } from "@openbelt/runtime/settings"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  applyCatalogOverlay,
  catalogEntries,
  type ExternalCatalogEntry,
  ProviderSchema,
} from "./providers.ts"

const FeedIconUrl = Schema.String.check(
  Schema.isPattern(/^https:\/\/[^\s/]+(?:\/\S*)?$/, { description: "an https icon URL" }),
)

const FeedEntrySchema = Schema.Struct({
  family: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,29}$/)),
  icon: Schema.optionalKey(FeedIconUrl),
  provider: ProviderSchema,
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

export type CatalogRefreshResult = {
  readonly configured: boolean
  readonly status: "off" | "updated" | "unchanged" | "failed"
  readonly providers: number
  readonly overlay: number
  readonly etag?: string
  readonly error?: string
}

let lastEtag: string | undefined

let overlayCount = 0

let refreshTimer: ReturnType<typeof setInterval> | undefined

const catalogFeedUrl = (): string | undefined => {
  const raw = envText("OPENBELT_CATALOG_URL", "").trim()

  if (raw === "" || raw.toLowerCase() === "off") return undefined

  return raw
}

const cachePath = () => {
  const base = envText("OPENBELT_DATA", "").trim() || join(homedir(), ".openbelt", "data")

  return join(base, "catalog-cache.json")
}

const toOverlay = (feed: CatalogFeed): ReadonlyArray<ExternalCatalogEntry> =>
  feed.providers.map((entry): ExternalCatalogEntry =>
    entry.icon === undefined
      ? { family: entry.family, provider: entry.provider }
      : { family: entry.family, provider: entry.provider, icon: entry.icon },
  )

const loadDiskCache = (url: string) => {
  try {
    const file = cachePath()

    if (!existsSync(file)) return false

    const parsed = decodeCache(readFileSync(file, "utf8"))

    if (Option.isNone(parsed) || parsed.value.url !== url) return false

    overlayCount = parsed.value.feed.providers.length
    lastEtag = parsed.value.etag
    applyCatalogOverlay(toOverlay(parsed.value.feed))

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

const fetchFeedOnce = async (url: string): Promise<CatalogRefreshResult> => {
  const problem = urlAllowed(url)

  if (problem !== undefined) {
    return {
      configured: true,
      status: "failed",
      providers: catalogEntries().length,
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
      const base: CatalogRefreshResult = {
        configured: true,
        status: "unchanged",
        providers: catalogEntries().length,
        overlay: overlayCount,
      }

      return lastEtag === undefined ? base : { ...base, etag: lastEtag }
    }

    if (response.status !== 200) {
      return {
        configured: true,
        status: "failed",
        providers: catalogEntries().length,
        overlay: overlayCount,
        error: `catalog feed answered HTTP ${response.status}`,
      }
    }

    const body = await response.text()

    if (Buffer.byteLength(body) > MAX_FEED_BYTES) {
      return {
        configured: true,
        status: "failed",
        providers: catalogEntries().length,
        overlay: overlayCount,
        error: `catalog feed exceeded ${MAX_FEED_BYTES} bytes`,
      }
    }

    const parsed = decodeFeed(body)

    if (Option.isNone(parsed)) {
      return {
        configured: true,
        status: "failed",
        providers: catalogEntries().length,
        overlay: overlayCount,
        error: "catalog feed didn't match version 1 schema",
      }
    }

    const etag = response.headers.get("etag") ?? undefined
    const total = applyCatalogOverlay(toOverlay(parsed.value))

    overlayCount = parsed.value.providers.length
    lastEtag = etag
    saveDiskCache(url, etag, parsed.value)

    const base: CatalogRefreshResult = {
      configured: true,
      status: "updated",
      providers: total,
      overlay: overlayCount,
    }

    return etag === undefined ? base : { ...base, etag }
  } catch (cause) {
    return {
      configured: true,
      status: "failed",
      providers: catalogEntries().length,
      overlay: overlayCount,
      error: cause instanceof Error ? cause.message : String(cause),
    }
  }
}

export const refreshCatalogFeed = (): Effect.Effect<CatalogRefreshResult> =>
  Effect.promise(async () => {
    const url = catalogFeedUrl()

    if (url === undefined) {
      return {
        configured: false,
        status: "off" as const,
        providers: catalogEntries().length,
        overlay: overlayCount,
      }
    }

    return fetchFeedOnce(url)
  })

/** Load cached feed, fetch once at startup (non-fatal on outage), and arm background ETag refresh. */
export const startCatalogFeed = async (): Promise<CatalogRefreshResult> => {
  const url = catalogFeedUrl()

  if (url === undefined) {
    return {
      configured: false,
      status: "off",
      providers: catalogEntries().length,
      overlay: 0,
    }
  }

  loadDiskCache(url)

  const initial = await fetchFeedOnce(url)

  if (refreshTimer === undefined) {
    refreshTimer = setInterval(() => {
      void fetchFeedOnce(url)
    }, REFRESH_INTERVAL_MS)
    refreshTimer.unref()
  }

  return initial
}
