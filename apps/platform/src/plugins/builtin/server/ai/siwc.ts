import { createHash, createPublicKey, createVerify, randomBytes } from "node:crypto"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { SIWC_RESOURCE } from "../../../../lib/ai-shared.ts"

const SIWC_ISSUER = "https://auth.openai.com"

const SIWC_AUTHORIZE = `${SIWC_ISSUER}/api/accounts/authorize`

const SIWC_TOKEN = `${SIWC_ISSUER}/api/accounts/oauth/token`

const SIWC_REVOKE = `${SIWC_ISSUER}/api/accounts/oauth/revoke`

const SIWC_JWKS = `${SIWC_ISSUER}/.well-known/jwks.json`

const SIWC_DYNAMIC_CLIENT = "dynamic_agent_client"

const SIWC_DIRECT_SCOPE = "chatgpt.tokens.use.direct"

const SIWC_SCOPES = `openid profile email offline_access resource.invoke ${SIWC_DIRECT_SCOPE}`

export const SIWC_MANAGE_URL = "https://chatgpt.com/settings/usage"

export const siwcPkce = () => {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const state = randomBytes(24).toString("base64url")
  const nonce = randomBytes(24).toString("base64url")

  return { verifier, challenge, state, nonce }
}

export const siwcAuthorizeUrl = (p: {
  readonly clientId: string | null
  readonly redirectUri: string
  readonly hostId: string
  readonly state: string
  readonly nonce: string
  readonly challenge: string
  readonly appName?: string
}) => {
  const url = new URL(SIWC_AUTHORIZE)

  const params = new URLSearchParams({
    client_id: p.clientId ?? SIWC_DYNAMIC_CLIENT,
    response_type: "code",
    redirect_uri: p.redirectUri,
    scope: SIWC_SCOPES,
    resource: SIWC_RESOURCE,
    state: p.state,
    nonce: p.nonce,
    code_challenge_method: "S256",
    code_challenge: p.challenge,
    ext_agent_host_id: p.hostId.startsWith("urn:uuid:") ? p.hostId : `urn:uuid:${p.hostId}`,
  })

  if (p.clientId === null) params.set("agent_name_hint", p.appName ?? "OpenBelt")
  url.search = params.toString()

  return url.toString()
}

const TokenResponseSchema = Schema.decodeUnknownOption(
  Schema.Struct({
    access_token: Schema.String,
    refresh_token: Schema.optionalKey(Schema.String),
    id_token: Schema.optionalKey(Schema.String),
    expires_in: Schema.Number,
    scope: Schema.optionalKey(Schema.String),
  }),
)

const JwtClaimsSchema = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      iss: Schema.String,
      aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
      exp: Schema.Number,
      nonce: Schema.optionalKey(Schema.String),
      sub: Schema.String,
      email: Schema.optionalKey(Schema.String),
    }),
  ),
)

const JwtHeaderSchema = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ kid: Schema.optionalKey(Schema.String), alg: Schema.String }),
  ),
)

const JwksSchema = Schema.decodeUnknownOption(
  Schema.Struct({
    keys: Schema.Array(
      Schema.Struct({
        kid: Schema.optionalKey(Schema.String),
        kty: Schema.String,
        n: Schema.optionalKey(Schema.String),
        e: Schema.optionalKey(Schema.String),
        alg: Schema.optionalKey(Schema.String),
        use: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
)

const verifySiwcIdToken = async (
  idToken: string,
  expectedClientId: string,
  expectedNonce: string | undefined,
): Promise<
  | { readonly ok: true; readonly sub: string; readonly email: string | null }
  | { readonly ok: false; readonly error: string }
> => {
  const parts = idToken.split(".")

  if (parts.length !== 3) return { ok: false, error: "malformed ID token" }
  const [headerB64, payloadB64, sigB64] = parts

  if (headerB64 === undefined || payloadB64 === undefined || sigB64 === undefined)
    return { ok: false, error: "malformed ID token" }

  const headerOpt = JwtHeaderSchema(Buffer.from(headerB64, "base64url").toString("utf8"))
  const claimsOpt = JwtClaimsSchema(Buffer.from(payloadB64, "base64url").toString("utf8"))

  if (Option.isNone(headerOpt) || Option.isNone(claimsOpt))
    return { ok: false, error: "unreadable ID token claims" }

  const header = headerOpt.value
  const claims = claimsOpt.value

  const jwksRes = await fetch(SIWC_JWKS, { signal: AbortSignal.timeout(10_000) }).catch(() => null)

  if (jwksRes === null || !jwksRes.ok) return { ok: false, error: "could not fetch OpenAI JWKS" }
  const jwksRaw: unknown = await jwksRes.json().catch(() => null)
  const jwksOpt = JwksSchema(jwksRaw)

  if (Option.isNone(jwksOpt)) return { ok: false, error: "invalid OpenAI JWKS document" }

  const jwk = jwksOpt.value.keys.find((k) =>
    k.kid === undefined
      ? header.kid === undefined
      : header.kid !== undefined && k.kid === header.kid,
  )

  if (jwk === undefined || jwk.n === undefined || jwk.e === undefined)
    return { ok: false, error: "no matching signing key in OpenAI JWKS" }

  const key = createPublicKey({
    key: { kty: "RSA", n: jwk.n, e: jwk.e },
    format: "jwk",
  })

  const verifier = createVerify("RSA-SHA256")

  verifier.update(`${headerB64}.${payloadB64}`)

  if (!verifier.verify(key, Buffer.from(sigB64, "base64url")))
    return { ok: false, error: "ID token signature did not verify" }

  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]

  if (claims.iss !== SIWC_ISSUER) return { ok: false, error: `ID token issuer was ${claims.iss}` }

  if (!aud.includes(expectedClientId)) return { ok: false, error: "ID token audience mismatch" }

  if (claims.exp * 1000 < Date.now() - 5_000) return { ok: false, error: "ID token expired" }

  if (expectedNonce !== undefined && claims.nonce !== expectedNonce)
    return { ok: false, error: "ID token nonce mismatch" }

  return { ok: true, sub: claims.sub, email: claims.email ?? null }
}

type SiwcTokenResult =
  | {
      readonly ok: true
      readonly accessToken: string
      readonly refreshToken: string
      readonly expiresAt: number
      readonly scopes: ReadonlyArray<string>
      readonly email: string | null
    }
  | { readonly ok: false; readonly error: string }

export const siwcExchangeCode = async (p: {
  readonly clientId: string
  readonly code: string
  readonly verifier: string
  readonly redirectUri: string
  readonly nonce: string
}): Promise<SiwcTokenResult> => {
  const res = await fetch(SIWC_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: p.clientId,
      code: p.code,
      code_verifier: p.verifier,
      redirect_uri: p.redirectUri,
      resource: SIWC_RESOURCE,
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)

  if (res === null) return { ok: false, error: "could not reach auth.openai.com" }
  const raw: unknown = await res.json().catch(() => null)

  if (!res.ok) return { ok: false, error: `OpenAI token exchange answered HTTP ${res.status}` }

  const parsed = TokenResponseSchema(raw)

  if (Option.isNone(parsed))
    return { ok: false, error: "OpenAI returned an incomplete token response" }

  const { access_token, refresh_token, id_token, expires_in, scope } = parsed.value
  const scopes = (scope ?? "").split(/\s+/).filter(Boolean)

  if (!scopes.includes(SIWC_DIRECT_SCOPE))
    return {
      ok: false,
      error: "ChatGPT plan usage was not granted; reconnect and allow plan usage",
    }

  if (refresh_token === undefined || refresh_token === "")
    return { ok: false, error: "OpenAI did not return a refresh token" }

  if (id_token === undefined || id_token === "")
    return { ok: false, error: "OpenAI did not return an ID token" }

  const verified = await verifySiwcIdToken(id_token, p.clientId, p.nonce)

  if (!verified.ok) return { ok: false, error: verified.error }

  return {
    ok: true,
    accessToken: access_token,
    refreshToken: refresh_token,
    expiresAt: Date.now() + expires_in * 1000,
    scopes,
    email: verified.email,
  }
}

export const siwcRefreshToken = async (p: {
  readonly clientId: string
  readonly refreshToken: string
  readonly previousScopes: ReadonlyArray<string>
  readonly previousEmail: string | null
}): Promise<SiwcTokenResult> => {
  const res = await fetch(SIWC_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: p.clientId,
      refresh_token: p.refreshToken,
      resource: SIWC_RESOURCE,
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)

  if (res === null) return { ok: false, error: "could not reach auth.openai.com to refresh token" }
  const raw: unknown = await res.json().catch(() => null)

  if (!res.ok) return { ok: false, error: `ChatGPT refresh answered HTTP ${res.status}` }

  const parsed = TokenResponseSchema(raw)

  if (Option.isNone(parsed))
    return { ok: false, error: "OpenAI returned an invalid refresh response" }

  const { access_token, refresh_token, id_token, expires_in, scope } = parsed.value
  const scopes = scope !== undefined ? scope.split(/\s+/).filter(Boolean) : p.previousScopes
  let email = p.previousEmail

  if (id_token !== undefined && id_token !== "") {
    const verified = await verifySiwcIdToken(id_token, p.clientId, undefined)

    if (verified.ok && verified.email !== null) email = verified.email
  }

  return {
    ok: true,
    accessToken: access_token,
    refreshToken: refresh_token ?? p.refreshToken,
    expiresAt: Date.now() + expires_in * 1000,
    scopes,
    email,
  }
}

export const siwcRevokeToken = async (clientId: string, refreshToken: string): Promise<boolean> => {
  const res = await fetch(SIWC_REVOKE, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      token: refreshToken,
      token_type_hint: "refresh_token",
      client_id: clientId,
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)

  return res !== null && res.status === 200
}
