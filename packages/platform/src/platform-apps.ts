import * as Config from "effect/Config"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { normalized } from "./oauth-wire.ts"
import { CATALOG, FILE_NAMES } from "./providers.ts"

/**
 * OpenBelt's own OAuth app at a provider that lets nobody register by themselves (no DCR, no client metadata documents: GitHub,
 * Google, Asana), set up once per deploy, so a workspace connects in one click instead of an admin registering an app of its own.
 * Every workspace's sign-ins with it come back to one callback on the base host, /_oauth/callback/<family>, which sends each on
 * to its workspace (the workspace's name leads the sign-in's state); the workspace then finishes it as it finishes any other.
 */
export type PlatformApp = {
  readonly family: string
  readonly issuer: string
  readonly clientId: string
  readonly secret: string | undefined
}

/** The catalog's families whose sign-in needs a registered app, and the issuer each one's entries share. */
const FAMILIES: ReadonlyMap<string, string> = new Map(
  FILE_NAMES.flatMap((file, i) => {
    const p = CATALOG[i]

    return p?.signIn === "oauth" && p.registration.kind === "admin"
      ? [[file.split("/")[0] ?? file, p.issuer] as const]
      : []
  }),
)

const settingOf = (family: string, what: string) =>
  `OPENBELT_CONNECT_${family.toUpperCase().replace(/-/g, "_")}_${what}`

/**
 * The apps this deploy has, from OPENBELT_CONNECT_<FAMILY>_CLIENT_ID and _CLIENT_SECRET (GitHub's: OPENBELT_CONNECT_GITHUB_…);
 * _ISSUER moves one to a test provider. A family without a client id has none: its admins register their own, as before.
 */
export const PLATFORM_APPS = Config.all(
  [...FAMILIES].map(([family, issuer]) =>
    Config.all({
      family: Config.succeed(family),
      clientId: Config.String(settingOf(family, "CLIENT_ID")).pipe(Config.withDefault("")),
      secret: Config.Redacted(settingOf(family, "CLIENT_SECRET")).pipe(Config.option),
      issuer: Config.String(settingOf(family, "ISSUER")).pipe(Config.withDefault(issuer)),
    }),
  ),
).pipe(
  Config.map((all): ReadonlyArray<PlatformApp> =>
    all.flatMap((a) =>
      a.clientId === ""
        ? []
        : [
            {
              family: a.family,
              issuer: normalized(a.issuer),
              clientId: a.clientId,
              secret: Option.match(a.secret, {
                onNone: () => undefined,
                onSome: (s) => Redacted.value(s) || undefined,
              }),
            },
          ],
    ),
  ),
)

export const platformApps = (apps: ReadonlyArray<PlatformApp>) => {
  const byIssuer = new Map(apps.map((a) => [a.issuer, a]))
  const byFamily = new Map(apps.map((a) => [a.family, a]))

  return {
    at: (issuer: string) => byIssuer.get(normalized(issuer)),
    family: (family: string) => byFamily.get(family),
    issuers: apps.map((a) => a.issuer),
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
