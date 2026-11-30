import { text as envText } from "@openbelt/runtime/settings"
import * as Effect from "effect/Effect"
import { normalized } from "./signins/oauth-wire.ts"
import { catalogFamilies, catalogVersion } from "./providers.ts"

/**
 * OpenBelt's own OAuth app at a provider that lets nobody register by themselves (no DCR, no client metadata documents: GitHub,
 * Google, Asana, LinkedIn), set up once per deploy, so a workspace connects in one click instead of an admin registering an app of its own.
 * Every workspace's sign-ins with it come back to one callback on the base host, /_oauth/callback/<family>, which sends each on
 * to its workspace (the workspace's name leads the sign-in's state); the workspace then finishes it as it finishes any other.
 */
export type PlatformApp = {
  readonly family: string
  readonly issuer: string
  readonly clientId: string
  readonly secret: string | undefined
}

const settingOf = (family: string, what: string) =>
  `OPENBELT_CONNECT_${family.toUpperCase().replace(/-/g, "_")}_${what}`

const readConfiguredApps = (): ReadonlyArray<PlatformApp> => {
  const out: Array<PlatformApp> = []

  for (const [family, defaultIssuer] of catalogFamilies()) {
    const clientId = envText(settingOf(family, "CLIENT_ID"), "").trim()

    if (clientId === "") continue

    const secret = envText(settingOf(family, "CLIENT_SECRET"), "").trim() || undefined
    const issuer = envText(settingOf(family, "ISSUER"), "").trim() || defaultIssuer

    out.push({ family, issuer: normalized(issuer), clientId, secret })
  }

  return out
}

/**
 * The apps this deploy has, from OPENBELT_CONNECT_<FAMILY>_CLIENT_ID and _CLIENT_SECRET (GitHub's: OPENBELT_CONNECT_GITHUB_…);
 * _ISSUER moves one to a test provider. A family without a client id has none: its admins register their own, as before.
 */
export const PLATFORM_APPS: Effect.Effect<ReadonlyArray<PlatformApp>> = Effect.sync(() =>
  readConfiguredApps(),
)

const indexApps = (apps: ReadonlyArray<PlatformApp>) => ({
  byIssuer: new Map(apps.map((a) => [a.issuer, a])),
  byFamily: new Map(apps.map((a) => [a.family, a])),
  issuers: apps.map((a) => a.issuer),
})

export const platformApps = (initial?: ReadonlyArray<PlatformApp>) => {
  let version = catalogVersion()
  let indexed = indexApps(initial ?? readConfiguredApps())

  const live = () => {
    const now = catalogVersion()

    if (now !== version) {
      version = now
      indexed = indexApps(readConfiguredApps())
    }

    return indexed
  }

  return {
    at: (issuer: string) => live().byIssuer.get(normalized(issuer)),
    family: (family: string) => live().byFamily.get(family),
    get issuers() {
      return live().issuers
    },
  }
}

export type PlatformApps = ReturnType<typeof platformApps>

/** Where every workspace's sign-ins with OpenBelt's app at `family` come back: the base host's, one for all. */
export const platformCallbackOf = (base: string, family: string) =>
  `${base}/_oauth/callback/${family}`

/** The base host beside a workspace's origin (localhost beside *.localhost), on its scheme and port, as the gateway's baseOf. */
export const baseOriginOf = (origin: string, baseHost: string) => {
  const url = new URL(origin)

  url.hostname =
    url.hostname === "localhost" || url.hostname.endsWith(".localhost") ? "localhost" : baseHost

  return url.origin
}

/** The workspace a sign-in's state names: what leads it, before the first dot (flow.ts's start). */
export const workspaceOfState = (state: string) => {
  const dot = state.indexOf(".")

  return dot <= 0 ? undefined : state.slice(0, dot)
}
