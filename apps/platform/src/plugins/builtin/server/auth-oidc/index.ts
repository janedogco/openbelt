import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import type {
  OidcProviderConfig,
  OidcProviderPlugin,
  OidcProviderSlug,
} from "../../../contracts/oidc.ts"
import { define } from "../../../kernel/host.ts"

const providerOf = (
  slug: OidcProviderSlug,
  name: string,
  client: string,
  secret: Option.Option<Redacted.Redacted>,
  issuer: string,
): OidcProviderConfig | null =>
  client === "" || issuer === "" || Option.isNone(secret) || Redacted.value(secret.value) === ""
    ? null
    : { slug, name, client, secret: secret.value, issuer: issuer.replace(/\/$/, "") }

const GOOGLE_CONFIG = Config.all({
  client: Config.String("OPENBELT_GOOGLE_CLIENT_ID").pipe(Config.withDefault("")),
  secret: Config.Redacted("OPENBELT_GOOGLE_CLIENT_SECRET").pipe(Config.option),
  issuer: Config.String("OPENBELT_GOOGLE_ISSUER").pipe(
    Config.withDefault("https://accounts.google.com"),
  ),
})

const SSO_CONFIG = Config.all({
  client: Config.String("OPENBELT_SSO_CLIENT_ID").pipe(Config.withDefault("")),
  secret: Config.Redacted("OPENBELT_SSO_CLIENT_SECRET").pipe(Config.option),
  issuer: Config.String("OPENBELT_SSO_ISSUER").pipe(Config.withDefault("")),
  name: Config.String("OPENBELT_SSO_NAME").pipe(Config.withDefault("")),
})

const googleOidcProvider: OidcProviderPlugin = {
  id: "google",
  slug: "google",
  load: Effect.fn("Oidc.loadGoogle")(function* () {
    const c = yield* GOOGLE_CONFIG.pipe(Effect.orDie)

    return providerOf("google", "Google", c.client, c.secret, c.issuer)
  }),
}

const ssoOidcProvider: OidcProviderPlugin = {
  id: "sso",
  slug: "sso",
  load: Effect.fn("Oidc.loadSso")(function* () {
    const c = yield* SSO_CONFIG.pipe(Effect.orDie)

    return providerOf("sso", c.name.trim() || "single sign-on", c.client, c.secret, c.issuer)
  }),
}

/** The built-in OIDC providers, Google first; none configured, and the base host signs in with codes alone. */
export const authOidcPlugin = define({
  id: "auth-oidc",
  effect: Effect.fn("plugin.auth-oidc")(function* (host) {
    yield* host.auth.registerOidcProvider(googleOidcProvider)
    yield* host.auth.registerOidcProvider(ssoOidcProvider)
  }),
})
