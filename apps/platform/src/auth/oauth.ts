import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { type Held, type PersonId, storedApps } from "@openbelt/model"
import type { Reach } from "../connections/upstream.ts"
import { openOAuthDevices } from "./oauth-devices.ts"
import {
  type Authorize,
  type AuthorizeRequest,
  CHALLENGE,
  CODE_MS,
  CODE_PREFIX,
  decodePending,
  decodePersonId,
  destinationOf,
  DEVICE_HOST,
  DEVICE_PATH,
  hashOf,
  hex,
  hostOf,
  PENDING_MS,
  redirectMatches,
  resolveScope,
} from "./oauth-protocol.ts"
import { openOAuthStore } from "./oauth-store.ts"
import { openOAuthTokens } from "./oauth-tokens.ts"

export {
  ACCESS_PREFIX,
  APP_OPEN_SCOPE,
  type AuthorizeRequest,
  challengeHeader,
  type ClientRow,
  DEVICE_GRANT,
  DEVICE_HOST,
  DEVICE_PATH,
  hasHeadlessScope,
  isMcpOf,
  metadataOf,
  SCOPE,
  scopesOf,
  type SignedIn,
  STUDIO_SCOPE,
  WORKSPACE_READ_SCOPE,
  workspaceHintOf,
} from "./oauth-protocol.ts"

export const openOAuth = Effect.fn("OAuth.open")(function* (
  storage: DurableObjectStorage,
  reach: Reach,
  accessMs: number,
  secret: string,
  onGrantRevoked?: (grant: string) => Effect.Effect<void, never, HoldingTurn>,
) {
  const store = yield* openOAuthStore(storage, reach, accessMs, secret, onGrantRevoked)
  const devices = openOAuthDevices(store)
  const tokens = openOAuthTokens(store, devices)
  const { sql, rows, clientOf } = store

  return {
    clientRow: store.clientRow,
    adopt: store.adopt,
    register: store.register,

    authorize: Effect.fnUntraced(function* (
      asked: AuthorizeRequest,
      issuer: string,
      person: PersonId | undefined,
      /** A device sign-in another object keeps (the base host's), already found waiting there: its user code. */
      deviceElsewhere?: string,
      /** What the person chose on the consent page; absent, the sign-in holds what the agent's last one held. */
      chosen?: Held,
    ): Effect.fn.Return<Authorize, never, HoldingTurn> {
      if (asked.clientId === "")
        return {
          kind: "page",
          title: "Invalid sign-in link",
          message: "Go back to your agent and sign in again.",
        }

      const found = yield* clientOf(asked.clientId)

      if (!found.ok)
        return { kind: "page", title: "Unknown client", message: `${found.description}.` }

      const client = found.client

      // A device sign-in's code comes back to this host's own page: only for a device sign-in of this client that is waiting,
      // started at /_oauth/device_authorization and opened from the device page (its state and challenge).
      const device = asked.redirectUri === `${issuer}${DEVICE_PATH}`

      const userCode = !device
        ? undefined
        : (deviceElsewhere ??
          (yield* devices.waitingDevice(client.id, asked.state, asked.challenge)))

      if (device && userCode === undefined)
        return {
          kind: "page",
          title: "This sign-in code was used or ran out",
          message: "Go back to your terminal and sign in again.",
        }

      if (
        asked.redirectUri === "" ||
        (!device && !redirectMatches(asked.redirectUri, client.redirectUris))
      )
        return {
          kind: "page",
          title: "Unknown redirect",
          message: `${client.name} didn't register ${asked.redirectUri === "" ? "a redirect_uri on this link" : asked.redirectUri} as where to send you back, so OpenBelt won't send you there. Start again from your agent.`,
        }

      // RFC 9207: iss on every answer, so a client talking to several servers knows whose it is.
      const back = (params: Readonly<Record<string, string>>) => {
        const url = new URL(asked.redirectUri)

        for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)

        if (asked.state !== undefined) url.searchParams.set("state", asked.state)

        url.searchParams.set("iss", issuer)

        return { kind: "redirect" as const, location: url.toString() }
      }

      const fail = (error: string, description: string) =>
        back({ error, error_description: description })

      if (asked.responseType !== "code")
        return fail("unsupported_response_type", "OpenBelt answers response_type=code only")

      if (asked.challenge === "" || !CHALLENGE.test(asked.challenge))
        return fail(
          "invalid_request",
          "PKCE is required: send code_challenge (43 base64url characters) with code_challenge_method=S256",
        )

      if (asked.challengeMethod !== "S256")
        return fail(
          "invalid_request",
          `code_challenge_method must be S256${asked.challengeMethod === "" ? "" : `, not ${asked.challengeMethod}`}`,
        )

      if (asked.resource !== undefined && !asked.resource.ours)
        return fail(
          "invalid_target",
          `${asked.resource.url} isn't this workspace's MCP server: a sign-in here is for ${issuer}/mcp only`,
        )

      const scope = resolveScope(asked.scope)

      if (person === undefined)
        return {
          kind: "consent",
          client,
          redirectHost: device ? DEVICE_HOST : hostOf(asked.redirectUri),
          scope,
          userCode: userCode ?? null,
        }

      const code = `${CODE_PREFIX}${hex(24)}`

      yield* sql.exec(
        `INSERT INTO oauth_codes (hash, client, person, redirect_uri, challenge, scope, expires, apps, level)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        yield* hashOf(code),
        client.id,
        person,
        asked.redirectUri,
        asked.challenge,
        scope,
        Date.now() + CODE_MS,
        chosen === undefined ? null : storedApps(chosen.apps),
        chosen?.level ?? null,
      )

      return back({ code })
    }),

    denied: (asked: AuthorizeRequest, issuer: string) => {
      const url = new URL(asked.redirectUri)

      url.searchParams.set("error", "access_denied")
      url.searchParams.set("error_description", "the person didn't allow it")

      if (asked.state !== undefined) url.searchParams.set("state", asked.state)

      url.searchParams.set("iss", issuer)

      return url.toString()
    },

    remembered: Effect.fnUntraced(function* (
      person: PersonId,
      client: string,
      redirectUri: string,
    ) {
      const [row] = yield* rows<{ n: number }>(
        "SELECT COUNT(*) AS n FROM oauth_consents WHERE person = ? AND client = ? AND destination = ?",
        person,
        client,
        destinationOf(redirectUri),
      )

      return (row?.n ?? 0) > 0
    }),

    remember: Effect.fnUntraced(function* (person: PersonId, client: string, redirectUri: string) {
      yield* sql.exec(
        `INSERT INTO oauth_consents (person, client, destination, granted) VALUES (?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET granted = excluded.granted`,
        person,
        client,
        destinationOf(redirectUri),
        new Date().toISOString(),
      )
    }),

    pend: Effect.fnUntraced(function* (person: PersonId, asked: AuthorizeRequest) {
      const handle = `h_${hex(16)}`

      yield* sql.exec(
        "INSERT INTO oauth_pending (hash, person, request, expires) VALUES (?, ?, ?, ?)",
        yield* hashOf(handle),
        person,
        JSON.stringify(asked),
        Date.now() + PENDING_MS,
      )

      return handle
    }),

    take: Effect.fnUntraced(function* (handle: string) {
      const hash = yield* hashOf(handle)

      const [row] = yield* rows<{ person: string; request: string; expires: number }>(
        "SELECT person, request, expires FROM oauth_pending WHERE hash = ?",
        hash,
      )

      if (row === undefined) return undefined

      yield* sql.exec("DELETE FROM oauth_pending WHERE hash = ?", hash)

      const asked = decodePending(row.request)

      return row.expires < Date.now() || Option.isNone(asked)
        ? undefined
        : { person: decodePersonId(row.person), asked: asked.value }
    }),

    token: tokens.token,
    deviceStart: devices.deviceStart,
    deviceFind: devices.deviceFind,
    deviceDone: devices.deviceDone,
    devicePoll: devices.devicePoll,
    check: tokens.check,
    isGrantActive: store.isGrantActive,
    isGrantFull: store.isGrantFull,
    revoke: tokens.revoke,
    signedIn: tokens.signedIn,
    setLevel: tokens.setLevel,
    setHeld: tokens.setHeld,
    setConnections: tokens.setConnections,
    lastHeld: tokens.lastHeld,
    setApps: tokens.setApps,
    signOut: tokens.signOut,
    signOutPerson: tokens.signOutPerson,
  }
})
