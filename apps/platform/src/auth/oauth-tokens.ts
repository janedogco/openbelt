import type { HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import {
  type AgentApps,
  type AgentConnections,
  type AgentLevel,
  connectionsOf,
  decodeAgentApps,
  DEFAULT_LEVEL,
  type Held,
  levelOf,
  type PersonId,
  storedApps,
  storedConnections,
} from "@openbelt/model"
import type { OAuthDevices } from "./oauth-devices.ts"
import {
  type AccessCheck,
  challengeOf,
  decodePersonId,
  DEVICE_GRANT,
  DEVICE_HOST,
  DEVICE_PATH,
  type GrantRow,
  hashOf,
  hex,
  hostOf,
  oauthError,
  scopesOf,
  type SignedIn,
  type TokenAnswer,
  tokenFail,
  USED_EVERY_MS,
  VERIFIER,
} from "./oauth-protocol.ts"
import type { OAuthStore } from "./oauth-store.ts"

export const openOAuthTokens = (store: OAuthStore, devices: OAuthDevices) => {
  const {
    sql,
    accessMs,
    rows,
    written,
    commit,
    successorOf,
    freshPair,
    keepPair,
    pairBody,
    signOutGrant,
    notifyGrantEnded,
    authenticated,
    forgetConsent,
  } = store

  return {
    token: Effect.fnUntraced(function* (
      form: Readonly<Record<string, string>>,
      basic: { readonly id: string; readonly secret: string } | undefined,
      active: (person: PersonId) => Effect.Effect<boolean, never, HoldingTurn>,
      issuer: string,
    ): Effect.fn.Return<TokenAnswer, never, HoldingTurn> {
      const fail = tokenFail
      const found = yield* authenticated(form, basic)

      if (!found.ok) return fail(found)

      const client = found.client
      const grantType = form["grant_type"] ?? ""

      const trade = Effect.fnUntraced(function* (
        code: string,
        verifier: string,
        redirectUri: string | undefined,
      ): Effect.fn.Return<TokenAnswer, never, HoldingTurn> {
        if (verifier === "")
          return fail(
            oauthError(
              "invalid_request",
              "code_verifier is required: OpenBelt signs in with PKCE (S256) only",
            ),
          )

        if (!VERIFIER.test(verifier))
          return fail(
            oauthError(
              "invalid_request",
              "code_verifier must be 43-128 characters of A-Z a-z 0-9 - . _ ~",
            ),
          )

        const hash = yield* hashOf(code)
        const challenge = yield* challengeOf(verifier)
        const pair = yield* freshPair()

        return yield* commit(
          Effect.gen(function* () {
            const [row] = yield* rows<{
              client: string
              person: string
              redirect_uri: string
              challenge: string
              scope: string
              expires: number
              grant_id: string | null
              apps: string | null
              level: string | null
            }>(
              "SELECT client, person, redirect_uri, challenge, scope, expires, grant_id, apps, level FROM oauth_codes WHERE hash = ?",
              hash,
            )

            if (row === undefined || row.client !== client.id)
              return fail(
                oauthError(
                  "invalid_grant",
                  "that code isn't one this workspace gave this client: sign in again",
                ),
              )

            // Used once: a second use means it leaked, so what it made is signed out (RFC 6749 4.1.2).
            if (
              (yield* written(
                "UPDATE oauth_codes SET used = 1 WHERE hash = ? AND used = 0",
                hash,
              )) === 0
            ) {
              if (row.grant_id !== null)
                yield* signOutGrant(
                  row.grant_id,
                  "its sign-in code was used twice, so OpenBelt signed it out",
                )

              return fail(oauthError("invalid_grant", "that code was used already: sign in again"))
            }

            if (row.expires < Date.now())
              return fail(
                oauthError(
                  "invalid_grant",
                  "that code expired (they last 5 minutes): sign in again",
                ),
              )

            if (redirectUri !== undefined && redirectUri !== row.redirect_uri)
              return fail(
                oauthError("invalid_grant", "redirect_uri isn't the one the code was given for"),
              )

            if (challenge !== row.challenge)
              return fail(
                oauthError(
                  "invalid_grant",
                  "code_verifier doesn't match the code_challenge it was given for",
                ),
              )

            const person = decodePersonId(row.person)

            if (!(yield* active(person)))
              return fail(
                oauthError(
                  "invalid_grant",
                  "the person who signed in isn't in the workspace any more",
                ),
              )

            const grant = `g_${hex(8)}`
            const now = new Date().toISOString()

            const redirectHost =
              row.redirect_uri === `${issuer}${DEVICE_PATH}`
                ? DEVICE_HOST
                : hostOf(row.redirect_uri)

            // What the person chose on the consent page; with no page (allowed before), a new sign-in by the same agent (its name,
            // and where it sends you back) keeps the apps and the level its last one had.
            const [last] = yield* rows<{
              apps: string
              level: string | null
              connections: string | null
            }>(
              "SELECT apps, level, connections FROM oauth_grants WHERE person = ? AND client_name = ? AND redirect_host = ? ORDER BY created DESC LIMIT 1",
              person,
              client.name,
              redirectHost,
            )

            yield* sql.exec(
              `INSERT INTO oauth_grants (id, client, client_name, redirect_host, person, scope, created,
                 used, refresh_current, apps, level, connections) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              grant,
              client.id,
              client.name,
              redirectHost,
              person,
              row.scope,
              now,
              now,
              pair.refreshHash,
              row.apps ?? last?.apps ?? storedApps("every"),
              row.level ?? last?.level ?? DEFAULT_LEVEL,
              last?.connections ?? null,
            )
            yield* sql.exec("UPDATE oauth_codes SET grant_id = ? WHERE hash = ?", grant, hash)
            yield* keepPair(grant, pair)

            return { status: 200, body: pairBody(pair, row.scope) } satisfies TokenAnswer
          }),
        )
      })

      // RFC 8628: once the person approved, the device code stands for the authorization code their
      // approval made, traded with the verifier only this server derives from the device code.
      if (grantType === DEVICE_GRANT) {
        const polled = yield* devices.pollDevice(form["device_code"] ?? "", client.id)

        return polled.kind === "answer"
          ? polled.answer
          : yield* trade(polled.code, polled.verifier, undefined)
      }

      if (grantType === "authorization_code")
        return yield* trade(form["code"] ?? "", form["code_verifier"] ?? "", form["redirect_uri"])

      if (grantType === "refresh_token") {
        const presented = form["refresh_token"] ?? ""
        const hash = yield* hashOf(presented)
        const next = yield* successorOf(presented)

        return yield* commit(
          Effect.gen(function* () {
            const [row] = yield* rows<GrantRow & { kind: string; expires: number }>(
              `SELECT g.*, t.kind, t.expires FROM oauth_tokens t
               JOIN oauth_grants g ON g.id = t.grant_id WHERE t.hash = ?`,
              hash,
            )

            const which =
              row === undefined
                ? "unknown"
                : hash === row.refresh_current
                  ? "current"
                  : hash === row.refresh_previous
                    ? "previous"
                    : "older"

            yield* Effect.logInfo(
              `oauth/refresh client=${client.name} grant=${row?.id ?? "-"} token=${hash.slice(0, 8)} is=${which}${row?.revoked === null || row === undefined ? "" : " revoked"}`,
            )

            if (row === undefined || row.kind !== "refresh")
              return fail(
                oauthError(
                  "invalid_grant",
                  "that refresh token isn't one this workspace gave: sign in again",
                ),
              )

            if (row.client !== client.id) {
              yield* signOutGrant(
                row.id,
                `its refresh token was presented by another client (${client.name}), so OpenBelt signed it out`,
              )

              return fail(
                oauthError(
                  "invalid_grant",
                  "that refresh token isn't this client's: sign in again",
                ),
              )
            }

            if (row.revoked !== null)
              return fail(
                oauthError(
                  "invalid_grant",
                  `this sign-in was signed out on ${row.revoked.slice(0, 10)}: ${row.revoked_why ?? ""}. Sign in again`,
                ),
              )

            if (row.expires < Date.now())
              return fail(
                oauthError(
                  "invalid_grant",
                  "that refresh token expired (unused for 30 days): sign in again",
                ),
              )

            if (which === "older")
              return fail(
                oauthError(
                  "invalid_grant",
                  "that refresh token was replaced twice since (another copy of this client refreshed): sign in again",
                ),
              )

            if (!(yield* active(decodePersonId(row.person)))) {
              yield* signOutGrant(row.id, "the person isn't in the workspace any more")

              return fail(
                oauthError(
                  "invalid_grant",
                  "the person who signed in isn't in the workspace any more",
                ),
              )
            }

            if (which === "current")
              yield* sql.exec(
                "UPDATE oauth_grants SET refresh_previous = ?, refresh_current = ? WHERE id = ?",
                hash,
                next.refreshHash,
                row.id,
              )

            yield* keepPair(row.id, next)

            return { status: 200, body: pairBody(next, row.scope) } satisfies TokenAnswer
          }),
        )
      }

      return fail(
        oauthError(
          grantType === "" ? "invalid_request" : "unsupported_grant_type",
          `grant_type must be authorization_code, refresh_token or ${DEVICE_GRANT}${grantType === "" ? "" : `, not ${grantType}`}`,
        ),
      )
    }),

    check: Effect.fnUntraced(function* (token: string) {
      const hash = yield* hashOf(token)

      const [row] = yield* rows<{
        id: string
        person: string
        client_name: string
        scope: string
        used: string
        revoked: string | null
        revoked_why: string | null
        kind: string
        expires: number
        apps: string
        level: string | null
        connections: string | null
      }>(
        `SELECT g.id, g.person, g.client_name, g.scope, g.used, g.revoked, g.revoked_why, t.kind, t.expires, g.apps, g.level, g.connections FROM oauth_tokens t
         JOIN oauth_grants g ON g.id = t.grant_id WHERE t.hash = ?`,
        hash,
      )

      if (row === undefined || row.kind !== "access") {
        yield* Effect.logInfo(`oauth/use access=${hash.slice(0, 8)} is=unknown`)

        return { kind: "unknown" } satisfies AccessCheck
      }

      if (row.revoked !== null)
        return {
          kind: "revoked",
          revoked: row.revoked,
          why: row.revoked_why ?? "",
        } satisfies AccessCheck

      const now = Date.now()

      if (row.expires <= now) {
        yield* Effect.logInfo(
          `oauth/use access=${hash.slice(0, 8)} grant=${row.id} is=expired ${Math.round((now - row.expires) / 1000)}s ago`,
        )

        return {
          kind: "expired",
          expired: new Date(row.expires).toISOString(),
        } satisfies AccessCheck
      }

      if (row.expires - now < accessMs / 2)
        yield* sql.exec("UPDATE oauth_tokens SET expires = ? WHERE hash = ?", now + accessMs, hash)

      if (Date.parse(row.used) + USED_EVERY_MS < now)
        yield* sql.exec(
          "UPDATE oauth_grants SET used = ? WHERE id = ?",
          new Date(now).toISOString(),
          row.id,
        )

      return {
        kind: "valid",
        person: decodePersonId(row.person),
        grant: row.id,
        client: row.client_name,
        apps: decodeAgentApps(row.apps),
        level: levelOf(row.level),
        connections: connectionsOf(row.connections),
        scopes: scopesOf(row.scope),
      } satisfies AccessCheck
    }),

    /**
     * POST /_oauth/revoke (RFC 7009): sign out the grant an access or refresh token is of, when
     * the client is the grant's. Answers 200 either way, as the RFC says.
     */
    revoke: Effect.fnUntraced(function* (token: string, clientId: string) {
      const [row] = yield* rows<{ grant_id: string; client: string; person: string }>(
        `SELECT t.grant_id, g.client, g.person FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
         WHERE t.hash = ?`,
        yield* hashOf(token),
      )

      if (row === undefined || (clientId !== "" && row.client !== clientId)) return false

      yield* forgetConsent(row.person, row.client)

      return (yield* signOutGrant(row.grant_id, "its client signed it out (revoked its token)")) > 0
    }),

    signedIn: Effect.fnUntraced(function* (person: PersonId) {
      const found = yield* rows<GrantRow>(
        "SELECT * FROM oauth_grants WHERE person = ? AND revoked IS NULL ORDER BY created DESC",
        person,
      )

      return found.map((g): SignedIn => ({
        id: g.id,
        client: g.client,
        clientName: g.client_name,
        redirectHost: g.redirect_host,
        created: g.created,
        used: g.used,
        apps: decodeAgentApps(g.apps),
        level: levelOf(g.level),
        connections: connectionsOf(g.connections),
      }))
    }),

    setLevel: Effect.fnUntraced(function* (person: PersonId, grant: string, level: AgentLevel) {
      const count = yield* written(
        "UPDATE oauth_grants SET level = ? WHERE id = ? AND person = ? AND revoked IS NULL",
        level,
        grant,
        person,
      )

      if (count > 0 && level !== "all") yield* notifyGrantEnded(grant)

      return count
    }),

    /** Both at once, as the Change sheet saves them. */
    setHeld: Effect.fnUntraced(function* (person: PersonId, grant: string, held: Held) {
      const count = yield* written(
        "UPDATE oauth_grants SET apps = ?, level = ? WHERE id = ? AND person = ? AND revoked IS NULL",
        storedApps(held.apps),
        held.level,
        grant,
        person,
      )

      if (count > 0 && (held.apps !== "every" || held.level !== "all"))
        yield* notifyGrantEnded(grant)

      return count
    }),

    /** What a sign-in may do with each connection (model.ts AgentConnections), as its Connections pages save it. */
    setConnections: Effect.fnUntraced(function* (
      person: PersonId,
      grant: string,
      connections: AgentConnections,
    ) {
      const count = yield* written(
        "UPDATE oauth_grants SET connections = ? WHERE id = ? AND person = ? AND revoked IS NULL",
        storedConnections(connections),
        grant,
        person,
      )

      if (count > 0 && connections !== "level") yield* notifyGrantEnded(grant)

      return count
    }),

    /** What the newest sign-in of agent `clientName` back to `redirectHost` holds: what its next one starts with. */
    lastHeld: Effect.fnUntraced(function* (
      person: PersonId,
      clientName: string,
      redirectHost: string,
    ) {
      const [last] = yield* rows<{ apps: string; level: string | null }>(
        "SELECT apps, level FROM oauth_grants WHERE person = ? AND client_name = ? AND redirect_host = ? ORDER BY created DESC LIMIT 1",
        person,
        clientName,
        redirectHost,
      )

      return last === undefined
        ? undefined
        : ({ apps: decodeAgentApps(last.apps), level: levelOf(last.level) } satisfies Held)
    }),

    setApps: Effect.fnUntraced(function* (person: PersonId, grant: string, apps: AgentApps) {
      const count = yield* written(
        "UPDATE oauth_grants SET apps = ? WHERE id = ? AND person = ? AND revoked IS NULL",
        storedApps(apps),
        grant,
        person,
      )

      if (count > 0 && apps !== "every") yield* notifyGrantEnded(grant)

      return count
    }),

    signOut: Effect.fnUntraced(function* (person: PersonId, grant: string, why: string) {
      const [row] = yield* rows<{ person: string; client: string }>(
        "SELECT person, client FROM oauth_grants WHERE id = ? AND revoked IS NULL",
        grant,
      )

      if (row === undefined || row.person !== person) return false

      yield* forgetConsent(person, row.client)

      return (yield* signOutGrant(grant, why)) > 0
    }),

    signOutPerson: Effect.fnUntraced(function* (person: PersonId, why: string) {
      yield* sql.exec("DELETE FROM oauth_consents WHERE person = ?", person)
      yield* sql.exec("DELETE FROM oauth_pending WHERE person = ?", person)

      const ended = yield* rows<{ id: string }>(
        "UPDATE oauth_grants SET revoked = ?, revoked_why = ? WHERE person = ? AND revoked IS NULL RETURNING id",
        new Date().toISOString(),
        why,
        person,
      )

      for (const row of ended) yield* notifyGrantEnded(row.id)

      return ended.length
    }),
  }
}
