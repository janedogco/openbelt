// Resolves the latest OpenBelt Desktop macOS installer from OPENBELT_DESKTOP_DOWNLOAD_BASE
// (desktop/latest-mac.json, published by scripts/desktop-release.ts) and redirects /_desktop/download to it.
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const DESKTOP_DOWNLOAD_ROUTE = "/_desktop/download"

const DESKTOP_DOWNLOAD_BASE = Config.String("OPENBELT_DESKTOP_DOWNLOAD_BASE").pipe(
  Config.withDefault("https://downloads.openbelt.com"),
)

const CACHE_TTL_MS = 5 * 60_000

const FETCH_TIMEOUT_MS = 5_000

const ReleaseArtifact = Schema.Struct({
  url: Schema.String,
})

const PlatformArtifacts = Schema.Struct({
  dmg: Schema.optionalKey(ReleaseArtifact),
})

const DesktopReleaseFeed = Schema.Struct({
  version: Schema.String,
  platforms: Schema.Record(Schema.String, PlatformArtifacts),
})

const decodeReleaseFeed = Schema.decodeUnknownOption(Schema.fromJsonString(DesktopReleaseFeed))

const resolveDmgUrl = (body: string, base: string): string | null => {
  const parsed = decodeReleaseFeed(body)

  if (Option.isNone(parsed)) return null

  const dmgUrl = parsed.value.platforms["darwin-arm64"]?.dmg?.url

  if (dmgUrl === undefined || !dmgUrl.startsWith(`${base}/`)) return null

  return dmgUrl
}

const unavailable = () =>
  HttpServerResponse.text(
    "OpenBelt Desktop download is temporarily unavailable. Try again in a moment.\n",
    { status: 503, headers: { "cache-control": "no-store" } },
  )

export const openDesktopDownload = Effect.fn("DesktopDownload.open")(function* () {
  const base = (yield* DESKTOP_DOWNLOAD_BASE).trim().replace(/\/+$/, "")
  let cached: { readonly url: string; readonly expiresAt: number } | null = null

  return Effect.fn("DesktopDownload.redirect")(function* () {
    const now = Date.now()

    if (cached !== null && now < cached.expiresAt)
      return HttpServerResponse.redirect(cached.url, {
        status: 302,
        headers: { "cache-control": "no-store" },
      })

    const fetched = yield* Effect.tryPromise(async () => {
      const res = await fetch(`${base}/desktop/latest-mac.json`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })

      if (!res.ok) return null

      return resolveDmgUrl(await res.text(), base)
    }).pipe(Effect.orElseSucceed(() => null))

    if (fetched !== null) {
      cached = { url: fetched, expiresAt: now + CACHE_TTL_MS }

      return HttpServerResponse.redirect(fetched, {
        status: 302,
        headers: { "cache-control": "no-store" },
      })
    }

    if (cached !== null)
      return HttpServerResponse.redirect(cached.url, {
        status: 302,
        headers: { "cache-control": "no-store" },
      })

    return unavailable()
  })
})
