import type { HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import {
  challengeOf,
  DEVICE_MS,
  DEVICE_PATH,
  DEVICE_POLL_S,
  DEVICE_PREFIX,
  deviceAnswer,
  type DevicePoll,
  hashOf,
  hex,
  oauthError,
  randomUserCode,
  shownUserCode,
  type TokenAnswer,
  tokenFail,
  userCodeOf,
} from "./oauth-protocol.ts"
import type { OAuthStore } from "./oauth-store.ts"

export const openOAuthDevices = (store: OAuthStore) => {
  const { sql, rows, written, commit, verifierOf, clientOf, authenticated } = store

  // Made on the first device sign-in, not when the object starts: an object's start stays as cheap as it was, and most never
  // see one.
  let devicesMade = false

  const devices = Effect.suspend(() =>
    devicesMade
      ? Effect.void
      : sql
          .exec(`CREATE TABLE IF NOT EXISTS oauth_devices (
              hash TEXT PRIMARY KEY, user_code TEXT NOT NULL UNIQUE, state TEXT NOT NULL UNIQUE,
              client TEXT NOT NULL, challenge TEXT NOT NULL, expires INTEGER NOT NULL, polled INTEGER,
              interval INTEGER NOT NULL, code TEXT, refused TEXT)`)
          .pipe(Effect.tap(() => Effect.sync(() => (devicesMade = true)))),
  )

  /** The device sign-in an authorize link is for, while it waits: the same client, state and challenge the device page gave. */
  const waitingDevice = Effect.fnUntraced(function* (
    client: string,
    state: string | undefined,
    challenge: string,
  ) {
    yield* devices

    const [row] = yield* rows<{ user_code: string }>(
      `SELECT user_code FROM oauth_devices WHERE state = ? AND client = ? AND challenge = ?
         AND code IS NULL AND refused IS NULL AND expires >= ?`,
      state ?? "",
      client,
      challenge,
      Date.now(),
    )

    return row === undefined ? undefined : shownUserCode(row.user_code)
  })

  const pollDevice = Effect.fnUntraced(function* (
    deviceCode: string,
    client: string,
  ): Effect.fn.Return<DevicePoll, never, HoldingTurn> {
    yield* devices

    const hash = yield* hashOf(deviceCode)
    const verifier = yield* verifierOf(deviceCode)

    return yield* commit(
      Effect.gen(function* () {
        const [row] = yield* rows<{
          client: string
          expires: number
          polled: number | null
          interval: number
          code: string | null
          refused: string | null
        }>(
          "SELECT client, expires, polled, interval, code, refused FROM oauth_devices WHERE hash = ?",
          hash,
        )

        if (row === undefined || row.client !== client)
          return deviceAnswer(
            "invalid_grant",
            "that device_code isn't one this host gave this client: sign in again",
          )

        const now = Date.now()
        const done = sql.exec("DELETE FROM oauth_devices WHERE hash = ?", hash)

        if (row.refused !== null) {
          yield* done

          return deviceAnswer("access_denied", row.refused)
        }

        if (row.code !== null) {
          yield* done

          return { kind: "code", code: row.code, verifier } satisfies DevicePoll
        }

        if (row.expires < now) {
          yield* done

          return deviceAnswer(
            "expired_token",
            "nobody approved this sign-in within 10 minutes: sign in again",
          )
        }

        // RFC 8628 3.5: asking sooner than the interval (a second's leeway) adds 5 seconds to it.
        const early = row.polled !== null && now - row.polled < (row.interval - 1) * 1000
        const interval = row.interval + (early ? 5 : 0)

        yield* sql.exec(
          "UPDATE oauth_devices SET polled = ?, interval = ? WHERE hash = ?",
          now,
          interval,
          hash,
        )

        return early
          ? deviceAnswer("slow_down", `ask every ${interval} seconds`)
          : deviceAnswer("authorization_pending", "the person hasn't approved this sign-in yet")
      }),
    )
  })

  return {
    waitingDevice,
    pollDevice,

    /** POST /_oauth/device_authorization (RFC 8628 3.1): a device code for the client to poll with, and a user code for the person. */
    deviceStart: Effect.fnUntraced(function* (
      form: Readonly<Record<string, string>>,
      basic: { readonly id: string; readonly secret: string } | undefined,
      issuer: string,
    ): Effect.fn.Return<TokenAnswer, never, HoldingTurn> {
      const found = yield* authenticated(form, basic)

      if (!found.ok) return tokenFail(found)

      yield* devices

      const deviceCode = `${DEVICE_PREFIX}${hex(32)}`
      const userCode = randomUserCode()
      const now = Date.now()

      yield* sql.exec("DELETE FROM oauth_devices WHERE expires < ?", now - DEVICE_MS)

      const made = yield* written(
        `INSERT INTO oauth_devices (hash, user_code, state, client, challenge, expires, interval)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        yield* hashOf(deviceCode),
        userCode,
        hex(16),
        found.client.id,
        yield* challengeOf(yield* verifierOf(deviceCode)),
        now + DEVICE_MS,
        DEVICE_POLL_S,
      )

      if (made === 0) return tokenFail(oauthError("temporarily_unavailable", "ask again", 503))

      const page = `${issuer}${DEVICE_PATH}`

      return {
        status: 200,
        body: {
          device_code: deviceCode,
          user_code: shownUserCode(userCode),
          verification_uri: page,
          verification_uri_complete: `${page}?user_code=${shownUserCode(userCode)}`,
          expires_in: DEVICE_MS / 1000,
          interval: DEVICE_POLL_S,
        },
      } satisfies TokenAnswer
    }),

    /**
     * The device sign-in a person typed or followed the code of, while it waits for them: the client's name, and the
     * authorization link that asks for their consent as any agent's sign-in does, coming back to this host's page.
     */
    deviceFind: Effect.fnUntraced(function* (typed: string, issuer: string) {
      const code = userCodeOf(typed)

      if (code === undefined) return undefined

      yield* devices

      const [row] = yield* rows<{
        client: string
        state: string
        challenge: string
        expires: number
        code: string | null
        refused: string | null
      }>(
        "SELECT client, state, challenge, expires, code, refused FROM oauth_devices WHERE user_code = ?",
        code,
      )

      if (
        row === undefined ||
        row.expires < Date.now() ||
        row.code !== null ||
        row.refused !== null
      )
        return undefined

      const found = yield* clientOf(row.client)

      if (!found.ok) return undefined

      const link = new URL(`${issuer}/_oauth/authorize`)

      for (const [k, v] of Object.entries({
        response_type: "code",
        client_id: found.client.id,
        redirect_uri: `${issuer}${DEVICE_PATH}`,
        code_challenge: row.challenge,
        code_challenge_method: "S256",
        state: row.state,
      }))
        link.searchParams.set(k, v)

      return { client: found.client.name, userCode: shownUserCode(code), authorize: link.href }
    }),

    /** The consent's answer, back on this host's device page: the code the client trades next, or why it was refused. Once, in time. */
    deviceDone: Effect.fnUntraced(function* (
      state: string,
      outcome: { readonly code: string } | { readonly refused: string },
    ) {
      yield* devices

      return (
        (yield* written(
          `UPDATE oauth_devices SET code = ?, refused = ?
           WHERE state = ? AND code IS NULL AND refused IS NULL AND expires >= ?`,
          "code" in outcome ? outcome.code : null,
          "refused" in outcome ? outcome.refused : null,
          state,
          Date.now(),
        )) > 0
      )
    }),

    /** A device code's poll where the token endpoint is another object's (the base host's, which trades the code at the workspace). */
    devicePoll: Effect.fnUntraced(function* (
      form: Readonly<Record<string, string>>,
      basic: { readonly id: string; readonly secret: string } | undefined,
    ): Effect.fn.Return<DevicePoll, never, HoldingTurn> {
      const found = yield* authenticated(form, basic)

      if (!found.ok) return { kind: "answer", answer: tokenFail(found) }

      return yield* pollDevice(form["device_code"] ?? "", found.client.id)
    }),
  }
}

export type OAuthDevices = ReturnType<typeof openOAuthDevices>
