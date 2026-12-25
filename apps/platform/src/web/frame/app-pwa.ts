// Per-app PWA assets on an app's own host (<app>--<workspace>): manifest, rendered PNG tile icons,
// and standalone launch entry (/_app).
// Every app lives on its own origin so installing an app works even when the workspace PWA (scope "/")
// is already installed, and each installed app keeps its own icon, window and browser isolation.
import { createHash } from "node:crypto"
import { Option, Schema } from "effect"
import { nameOfSlug } from "../../lib/app-cards.ts"
import { appIconPng, appInitial, parseColorRgb, rgbToHex, type AppPwaInfo } from "./app-icon-png.ts"

export { appIconPng, type AppPwaInfo }

/** Display name for an installed app: its openbelt.json "title" when set, else from its slug ("expense-tracker" -> "Expense tracker"). */
const appDisplayName = (slug: string, title?: string | null) =>
  title !== null && title !== undefined && title !== "" ? title : nameOfSlug(slug)

/** Stable short tag for an app's icon inputs so icon updates refresh manifest caches. */
export const appIconVersion = (info: AppPwaInfo) =>
  createHash("sha256")
    .update(`${info.color}|${info.iconName ?? appInitial(info)}`)
    .digest("hex")
    .slice(0, 12)

/** The manifest OpenBelt makes from openbelt.json: its title, a tile of its icon and colour, standalone from /_app. */
const generatedManifest = (info: AppPwaInfo) => {
  const name = appDisplayName(info.slug, info.title)
  const v = appIconVersion(info)
  const themeColor = rgbToHex(parseColorRgb(info.color))
  const description = info.description.trim().slice(0, 200)

  const icons = [
    {
      src: `/_pwa/icon-192.png?v=${v}`,
      sizes: "192x192",
      type: "image/png",
      purpose: "any",
    },
    {
      src: `/_pwa/icon-512.png?v=${v}`,
      sizes: "512x512",
      type: "image/png",
      purpose: "any",
    },
    {
      src: `/_pwa/icon-512.png?v=${v}`,
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ]

  const base = {
    id: "/",
    name,
    short_name: name,
    start_url: "/_app",
    scope: "/",
    display: "standalone",
    theme_color: themeColor,
    icons,
  }

  return description === "" ? base : { ...base, description }
}

const Text = Schema.optionalKey(Schema.String)

/** What OpenBelt takes from an app's own manifest.webmanifest; a field of another type makes the whole file unreadable. */
const OwnManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Text,
      short_name: Text,
      description: Text,
      start_url: Text,
      display: Text,
      orientation: Text,
      theme_color: Text,
      background_color: Text,
      lang: Text,
      dir: Text,
      icons: Schema.optionalKey(
        Schema.Array(Schema.Struct({ src: Schema.String, sizes: Text, type: Text, purpose: Text })),
      ),
    }),
  ),
)

const ROOT = "https://app.invalid/"

/** A URL in the app's manifest, read from its root as a browser reads it there: a path on the app's own host, or another origin's URL as is. */
const fromRoot = (at: string) => {
  const url = URL.parse(at, ROOT)

  if (url === null) return undefined

  return url.origin === new URL(ROOT).origin ? url.pathname + url.search : url.href
}

/**
 * The installed app's start: always through /_app, which opens the page from the app's own host (an outside launch of "/" is sent
 * under the workspace's bar), at the page the app's manifest names.
 */
const startAt = (start: string | undefined) => {
  const at = start === undefined ? "/" : fromRoot(start)

  return at === undefined || !at.startsWith("/") || at === "/"
    ? "/_app"
    : `/_app?to=${encodeURIComponent(at)}`
}

/**
 * Web App Manifest for an individual app on its own origin (<app>--<workspace>). An app that ships its own `manifest.webmanifest`
 * (`own`) gets its name, icons, colours, display and start page; id, scope and the start through /_app stay OpenBelt's, so an
 * install made before keeps its identity.
 */
export const appManifestJson = (info: AppPwaInfo, own: string | null) => {
  const generated = generatedManifest(info)
  const theirs = own === null ? Option.none() : OwnManifest(own)

  if (Option.isNone(theirs)) return JSON.stringify(generated)

  const { icons, start_url, ...rest } = theirs.value

  // Only icons a browser can fetch for an install: a path on the app's host or an https URL. With none left, OpenBelt's own.
  const resolved = (icons ?? []).flatMap((icon) => {
    const src = fromRoot(icon.src)

    return src !== undefined && (src.startsWith("/") || src.startsWith("https://"))
      ? [{ ...icon, src }]
      : []
  })

  return JSON.stringify({
    ...generated,
    ...rest,
    short_name: rest.short_name ?? rest.name ?? generated.short_name,
    id: "/",
    scope: "/",
    start_url: startAt(start_url),
    icons: resolved.length === 0 ? generated.icons : resolved,
  })
}
