// Sign in with an OpenID Connect provider on the base host (under email sign-in): the provider says who someone is instead of a
// code sent to them. Two can be set up, each with its own button: Google (OPENBELT_GOOGLE_CLIENT_ID and _SECRET) and a company's
// own (OPENBELT_SSO_ISSUER, _CLIENT_ID, _CLIENT_SECRET and _NAME: Okta, Microsoft Entra ID, Keycloak, any provider with a discovery
// document). The base host is the provider's OpenID Connect client: PKCE, a nonce, and a state kept by the base host's object
// (apex.ts, login.ts) and bound to this browser by a cookie. The ID token comes straight from the provider's token endpoint over
// TLS, as the answer to a code and the client's secret, so its claims are checked (issuer, audience, expiry, nonce, a verified
// email) but not its signature (OpenID Connect Core 3.1.3.7). OPENBELT_GOOGLE_ISSUER is Google unless a check points it at a
// stand-in.
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { exchange, textUpTo } from "../lib/outbound.ts"

const TIMEOUT_MS = 10_000

const MOST_BYTES = 64 * 1024

/** The browser's half of a provider sign-in: the state the base host sent the provider, for 10 minutes. */
export const OIDC_COOKIE = "__Host-openbelt_oidc"

export const oidcCookie = (state: string) =>
  `${OIDC_COOKIE}=${state}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`

export const CLEARED_OIDC_COOKIE = `${OIDC_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`

/** Which provider: its paths are /_signin/<slug>, /_signin/<slug>/callback and /_signin/<slug>/other. */
export type ProviderSlug = "google" | "sso"

export const PROVIDER_SLUGS: ReadonlyArray<ProviderSlug> = ["google", "sso"]

export type Provider = {
  readonly slug: ProviderSlug
  /** What its button and pages call it: "Continue with <name>". */
  readonly name: string
  readonly client: string
  readonly secret: Redacted.Redacted
  readonly issuer: string
}

/** What a sign-in page shows of a provider. */
export type ProviderButton = { readonly slug: ProviderSlug; readonly name: string }

const providerOf = (
  slug: ProviderSlug,
  name: string,
  client: string,
  secret: Option.Option<Redacted.Redacted>,
  issuer: string,
): Provider | null =>
  client === "" || issuer === "" || Option.isNone(secret) || Redacted.value(secret.value) === ""
    ? null
    : { slug, name, client, secret: secret.value, issuer: issuer.replace(/\/$/, "") }

/** The providers set up, Google first; none, and the base host signs in with codes alone. */
export const PROVIDERS = Config.all({
  googleClient: Config.String("OPENBELT_GOOGLE_CLIENT_ID").pipe(Config.withDefault("")),
  googleSecret: Config.Redacted("OPENBELT_GOOGLE_CLIENT_SECRET").pipe(Config.option),
  googleIssuer: Config.String("OPENBELT_GOOGLE_ISSUER").pipe(
    Config.withDefault("https://accounts.google.com"),
  ),
  ssoClient: Config.String("OPENBELT_SSO_CLIENT_ID").pipe(Config.withDefault("")),
  ssoSecret: Config.Redacted("OPENBELT_SSO_CLIENT_SECRET").pipe(Config.option),
  ssoIssuer: Config.String("OPENBELT_SSO_ISSUER").pipe(Config.withDefault("")),
  ssoName: Config.String("OPENBELT_SSO_NAME").pipe(Config.withDefault("")),
}).pipe(
  Config.map((c): ReadonlyArray<Provider> =>
    [
      providerOf("google", "Google", c.googleClient, c.googleSecret, c.googleIssuer),
      providerOf(
        "sso",
        c.ssoName.trim() || "single sign-on",
        c.ssoClient,
        c.ssoSecret,
        c.ssoIssuer,
      ),
    ].filter((p) => p !== null),
  ),
)

/** Where the base host's sign-in with `slug` comes back. */
const redirectOf = (origin: string, slug: ProviderSlug) => `${origin}/_signin/${slug}/callback`

const Discovery = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      issuer: Schema.String,
      authorization_endpoint: Schema.String,
      token_endpoint: Schema.String,
    }),
  ),
)

const TokenAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id_token: Schema.String })),
)

const Flag = Schema.Union([Schema.Boolean, Schema.String, Schema.Number])

const Claims = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      iss: Schema.String,
      aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
      exp: Schema.Number,
      nonce: Schema.optionalKey(Schema.String),
      email: Schema.optionalKey(Schema.String),
      email_verified: Schema.optionalKey(Flag),
      picture: Schema.optionalKey(Schema.String),
      // Microsoft Entra ID never sends email_verified: its optional claim xms_edov says the email's domain is one the tenant owns.
      xms_edov: Schema.optionalKey(Flag),
    }),
  ),
)

const yes = (flag: boolean | string | number | undefined) =>
  flag === true || flag === "true" || flag === 1 || flag === "1"

export type Endpoints = {
  readonly authorize: string
  readonly token: string
  readonly issuer: string
}

/** A provider's endpoints, from its discovery document (read once per object). */
export const endpointsOf = (provider: Provider) =>
  exchange(
    {
      kind: "oauth",
      url: `${provider.issuer}/.well-known/openid-configuration`,
      // The deployment's own identity provider, named in its environment: it may be on the operator's private network.
      at: undefined,
      timeoutMs: TIMEOUT_MS,
    },
    (answer) =>
      textUpTo(answer, MOST_BYTES).pipe(
        Effect.map((text) =>
          Option.map(Discovery(text ?? ""), (d): Endpoints => ({
            authorize: d.authorization_endpoint,
            token: d.token_endpoint,
            issuer: d.issuer,
          })),
        ),
      ),
  ).pipe(
    Effect.catchTag("OutboundFailed", () => Effect.succeed(Option.none<Endpoints>())),
    Effect.map(Option.getOrUndefined),
  )

/** The link that sends someone to the provider: an email they're expected to use is offered first. */
export const authorizeLink = (
  endpoints: Endpoints,
  provider: Provider,
  p: {
    readonly origin: string
    readonly state: string
    readonly nonce: string
    readonly challenge: string
    readonly hint: string | null
  },
) => {
  const link = new URL(endpoints.authorize)

  const params = new URLSearchParams({
    response_type: "code",
    client_id: provider.client,
    redirect_uri: redirectOf(p.origin, provider.slug),
    // Google's account picture comes with profile (a workspace keeps it as the person's avatar); a company's provider is asked for less.
    scope: provider.slug === "google" ? "openid email profile" : "openid email",
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
  })

  if (p.hint !== null) params.set("login_hint", p.hint)

  link.search = params.toString()

  return link.toString()
}

/**
 * The account picture's address, from Google only, and only on Google's image host (or the issuer's own, a check's stand-in): a
 * workspace fetches it, so it may not point anywhere else. Google's addresses end in a size ("=s96-c"): asked at 256 pixels instead.
 */
const pictureOf = (provider: Provider, issuer: string, picture: string | undefined) => {
  if (provider.slug !== "google" || picture === undefined || !URL.canParse(picture)) return null

  const url = new URL(picture)

  const google = url.protocol === "https:" && /(^|\.)googleusercontent\.com$/.test(url.hostname)

  if (!google && url.origin !== new URL(issuer).origin) return null

  return google ? url.toString().replace(/=s\d+(-c)?$/, "=s256-c") : url.toString()
}

/** Who the provider says signed in: their verified email, or why not (for the log; the page says the sign-in didn't work). */
export const emailFromProvider = Effect.fnUntraced(function* (
  endpoints: Endpoints,
  provider: Provider,
  p: {
    readonly origin: string
    readonly code: string
    readonly verifier: string
    readonly nonce: string
  },
) {
  const reply = yield* exchange(
    {
      kind: "oauth",
      method: "POST",
      url: endpoints.token,
      at: undefined,
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: p.code,
        redirect_uri: redirectOf(p.origin, provider.slug),
        client_id: provider.client,
        client_secret: Redacted.value(provider.secret),
        code_verifier: p.verifier,
      }).toString(),
      timeoutMs: TIMEOUT_MS,
    },
    (answer) =>
      textUpTo(answer, MOST_BYTES).pipe(Effect.map((text) => ({ status: answer.status, text }))),
  ).pipe(
    Effect.catchTag("OutboundFailed", (error) =>
      Effect.succeed({ status: 0, text: `unreachable: ${error.detail}` }),
    ),
  )

  const token = TokenAnswer(reply.text ?? "")

  if (reply.status !== 200 || Option.isNone(token))
    return {
      ok: false as const,
      why: `${provider.name}'s token endpoint answered ${reply.status}: ${(reply.text ?? "").slice(0, 200)}`,
    }

  const payload = token.value.id_token.split(".")[1] ?? ""

  const claims = Claims(
    new TextDecoder().decode(Uint8Array.fromBase64(payload, { alphabet: "base64url" })),
  )

  if (Option.isNone(claims)) return { ok: false as const, why: "an ID token it couldn't read" }

  const c = claims.value
  const audience = Array.isArray(c.aud) ? c.aud : [c.aud]
  // Google's tokens name it either way (its documentation): with the scheme, or without.
  const issuers = [endpoints.issuer, endpoints.issuer.replace(/^https:\/\//, "")]

  const why = !issuers.includes(c.iss)
    ? `the ID token is from ${c.iss}`
    : !audience.includes(provider.client)
      ? "the ID token is for another client"
      : c.exp * 1000 < Date.now()
        ? "the ID token expired"
        : c.nonce !== p.nonce
          ? "the ID token's nonce isn't this sign-in's"
          : c.email === undefined
            ? `${provider.name} didn't send an email (the ID token has no email claim)`
            : !(yes(c.email_verified) || yes(c.xms_edov))
              ? `${provider.name} didn't say the email is verified (neither email_verified nor xms_edov)`
              : null

  return why === null
    ? {
        ok: true as const,
        email: (c.email ?? "").toLowerCase(),
        picture: pictureOf(provider, endpoints.issuer, c.picture),
      }
    : { ok: false as const, why }
})
