import type { DurableObjectStorage, HoldingTurn, SqlValue } from "@openbelt/runtime"
import { connectionsOf, decodeAgentApps, levelOf } from "@openbelt/model"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { pinned, type Reach, urlProblem } from "../connections/upstream.ts"
import { exchange, textUpTo } from "../lib/outbound.ts"
import {
  ACCESS_PREFIX,
  type ClientRow,
  decodeDocument,
  decodeMetadata,
  DEVICE_GRANT,
  DOCUMENT_BYTES,
  DOCUMENT_MS,
  EXPIRED_KEPT_MS,
  hashOf,
  hex,
  nameOf,
  oauthError,
  type Pair,
  redirectProblem,
  REFRESH_MS,
  REFRESH_PREFIX,
  SCOPE,
  toClient,
  type TokenAnswer,
  UNUSED_CLIENT_MS,
  UNUSED_CLIENTS_KEPT,
} from "./oauth-protocol.ts"

export const openOAuthStore = Effect.fnUntraced(function* (
  storage: DurableObjectStorage,
  reach: Reach,
  accessMs: number,
  secret: string,
  onGrantRevoked?: (grant: string) => Effect.Effect<void, never, HoldingTurn>,
) {
  const { sql } = storage

  const rows = <T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  const written = (query: string, ...bindings: Array<string | number | null>) =>
    Effect.flatMap(sql.exec(query, ...bindings), (cursor) => cursor.rowsWritten)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS oauth_clients (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL, secret_hash TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('registered', 'document')), created TEXT NOT NULL,
    fetched INTEGER)`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS oauth_grants (
    id TEXT PRIMARY KEY, client TEXT NOT NULL, client_name TEXT NOT NULL,
    redirect_host TEXT NOT NULL, person TEXT NOT NULL, scope TEXT NOT NULL, created TEXT NOT NULL,
    used TEXT NOT NULL, revoked TEXT, revoked_why TEXT, refresh_current TEXT,
    refresh_previous TEXT)`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS oauth_grants_person ON oauth_grants (person)")
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS oauth_codes (
    hash TEXT PRIMARY KEY, client TEXT NOT NULL, person TEXT NOT NULL, redirect_uri TEXT NOT NULL,
    challenge TEXT NOT NULL, scope TEXT NOT NULL, expires INTEGER NOT NULL, grant_id TEXT,
    used INTEGER NOT NULL DEFAULT 0)`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS oauth_tokens (
    hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')), expires INTEGER NOT NULL,
    used INTEGER)`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens (grant_id)")
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS oauth_consents (
    person TEXT NOT NULL, client TEXT NOT NULL, destination TEXT NOT NULL, granted TEXT NOT NULL,
    PRIMARY KEY (person, client, destination))`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS oauth_pending (
    hash TEXT PRIMARY KEY, person TEXT NOT NULL, request TEXT NOT NULL, expires INTEGER NOT NULL)`)

  const grantColumns = (yield* rows<{ name: string }>("PRAGMA table_info(oauth_grants)")).map(
    (c) => c.name,
  )

  // apps and level: which apps the sign-in may use and what it can do (model.ts AgentApps, AgentLevel); no level stored is the
  // default, "all". connections: what it may do with each connection (model.ts AgentConnections); none stored follows its level.
  for (const column of ["refresh_current", "refresh_previous", "apps", "level", "connections"]) {
    if (!grantColumns.includes(column))
      yield* sql.exec(`ALTER TABLE oauth_grants ADD COLUMN ${column} TEXT`)
  }

  // "every" was once no value at all.
  yield* sql.exec(`UPDATE oauth_grants SET apps = '"every"' WHERE apps IS NULL`)

  // What the person chose on the consent page for the sign-in a code makes (none: what the agent's last sign-in had).
  const codeColumns = (yield* rows<{ name: string }>("PRAGMA table_info(oauth_codes)")).map(
    (c) => c.name,
  )

  for (const column of ["apps", "level"]) {
    if (!codeColumns.includes(column))
      yield* sql.exec(`ALTER TABLE oauth_codes ADD COLUMN ${column} TEXT`)
  }

  const key = yield* Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(`openbelt-oauth:${secret}`),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
  )

  const mac = (text: string) =>
    Effect.promise(() => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))).pipe(
      Effect.map((signed) => new Uint8Array(signed)),
    )

  /** The PKCE verifier of a device sign-in: derived from its device code, so it is never stored and only the client can trade. */
  const verifierOf = (deviceCode: string) =>
    Effect.map(mac(`device-verifier:${deviceCode}`), (bytes) =>
      bytes.toBase64({ alphabet: "base64url", omitPadding: true }),
    )

  const successorOf = Effect.fnUntraced(function* (refresh: string) {
    const derive = (label: string) =>
      Effect.map(mac(`${label}:${refresh}`), (bytes) => bytes.toHex())

    const access = `${ACCESS_PREFIX}${yield* derive("access")}`
    const next = `${REFRESH_PREFIX}${yield* derive("refresh")}`

    return {
      access,
      refresh: next,
      accessHash: yield* hashOf(access),
      refreshHash: yield* hashOf(next),
    } satisfies Pair
  })

  const freshPair = Effect.fnUntraced(function* () {
    const access = `${ACCESS_PREFIX}${hex(32)}`
    const refresh = `${REFRESH_PREFIX}${hex(32)}`

    return {
      access,
      refresh,
      accessHash: yield* hashOf(access),
      refreshHash: yield* hashOf(refresh),
    } satisfies Pair
  })

  const commit = <A, E, R>(effect: Effect.Effect<A, E, R>) => storage.transaction(effect)

  const stored = Effect.fnUntraced(function* (id: string) {
    const [row] = yield* rows<ClientRow & { fetched: number | null }>(
      "SELECT id, name, redirect_uris, secret_hash, kind, fetched FROM oauth_clients WHERE id = ?",
      id,
    )

    return row
  })

  const pruneClients = Effect.fnUntraced(function* () {
    const unused = `id NOT IN (SELECT client FROM oauth_grants) AND id NOT IN (SELECT client FROM oauth_codes)
         AND id NOT IN (SELECT client FROM oauth_consents)`

    yield* sql.exec(
      `DELETE FROM oauth_clients WHERE created < ? AND ${unused}`,
      new Date(Date.now() - UNUSED_CLIENT_MS).toISOString(),
    )
    yield* sql.exec(
      `DELETE FROM oauth_clients WHERE id IN (
         SELECT id FROM oauth_clients WHERE ${unused} ORDER BY created DESC LIMIT -1 OFFSET ?)`,
      UNUSED_CLIENTS_KEPT,
    )
  })

  const fetchDocument = Effect.fnUntraced(function* (id: string) {
    const problem = urlProblem(id, reach, "client")

    if (problem !== undefined)
      return oauthError("invalid_client", `the client_id ${id} can't be fetched: ${problem}`)

    const at = yield* Effect.result(pinned(id))

    if (Result.isFailure(at))
      return oauthError(
        "invalid_client",
        `the client_id ${id} can't be fetched: ${at.failure.message}`,
      )

    const text = yield* exchange(
      {
        kind: "client-document",
        url: id,
        at: at.success,
        headers: { accept: "application/json" },
        timeoutMs: 5000,
      },
      (answer) =>
        answer.status < 200 || answer.status >= 300
          ? Effect.succeed(`HTTP ${answer.status}`)
          : textUpTo(answer, DOCUMENT_BYTES).pipe(Effect.map((got) => got ?? "over 10 KB")),
    ).pipe(Effect.orElseSucceed(() => "no answer"))

    const document = decodeDocument(text)

    if (Option.isNone(document))
      return oauthError(
        "invalid_client",
        `the client_id ${id} is a URL, so OpenBelt fetched it for the client's metadata, and got ${text.startsWith("HTTP") || text === "no answer" || text === "over 10 KB" ? text : "JSON without client_id and redirect_uris"}`,
      )

    if (document.value.client_id !== id)
      return oauthError(
        "invalid_client",
        `the metadata document at ${id} names ${document.value.client_id} as its client_id: it must name its own URL`,
      )

    const redirects = document.value.redirect_uris ?? []
    const bad = redirects.map(redirectProblem).find((p) => p !== undefined)

    if (bad !== undefined)
      return oauthError("invalid_client", `the metadata document at ${id}: ${bad}`)

    const name = nameOf(document.value.client_name, new URL(id).host)
    const uris = JSON.stringify(redirects)

    yield* sql.exec(
      `INSERT INTO oauth_clients (id, name, redirect_uris, secret_hash, kind, created, fetched)
       VALUES (?, ?, ?, NULL, 'document', ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, redirect_uris = excluded.redirect_uris,
         fetched = excluded.fetched`,
      id,
      name,
      uris,
      new Date().toISOString(),
      Date.now(),
    )

    yield* pruneClients()

    return {
      ok: true as const,
      client: toClient({ id, name, redirect_uris: uris, secret_hash: null, kind: "document" }),
    }
  })

  const clientOf = Effect.fnUntraced(function* (id: string) {
    const row = yield* stored(id)
    const isDocument = id.startsWith("https://") || (reach.allowLocal && id.startsWith("http://"))

    if (
      row !== undefined &&
      (row.kind === "registered" || (row.fetched ?? 0) + DOCUMENT_MS > Date.now())
    )
      return { ok: true as const, client: toClient(row) }

    if (isDocument) {
      const fetched = yield* fetchDocument(id)

      return !fetched.ok && row !== undefined
        ? { ok: true as const, client: toClient(row) }
        : fetched
    }

    return oauthError(
      "invalid_client",
      `there's no client "${id.slice(0, 80)}" in this workspace: register first (POST /_oauth/register), or use an https URL to your client's metadata document as client_id`,
      401,
    )
  })

  const secretMatches = Effect.fnUntraced(function* (id: string, given: string | undefined) {
    const row = yield* stored(id)

    if (row === undefined || row.secret_hash === null) return true

    return given !== undefined && (yield* hashOf(given)) === row.secret_hash
  })

  const keepPair = Effect.fnUntraced(function* (grant: string, pair: Pair) {
    const now = Date.now()

    yield* sql.exec(
      `INSERT INTO oauth_tokens (hash, grant_id, kind, expires) VALUES (?, ?, 'access', ?), (?, ?, 'refresh', ?)
       ON CONFLICT (hash) DO UPDATE SET expires = MAX(expires, excluded.expires)`,
      pair.accessHash,
      grant,
      now + accessMs,
      pair.refreshHash,
      grant,
      now + REFRESH_MS,
    )

    yield* sql.exec(
      "DELETE FROM oauth_tokens WHERE (kind = 'refresh' AND expires < ?) OR expires < ?",
      now,
      now - EXPIRED_KEPT_MS,
    )
    yield* sql.exec("DELETE FROM oauth_codes WHERE expires < ?", now)
    yield* sql.exec("DELETE FROM oauth_pending WHERE expires < ?", now)
  })

  const pairBody = (pair: Pair, scope: string) => ({
    access_token: pair.access,
    token_type: "Bearer",
    expires_in: Math.round(accessMs / 1000),
    refresh_token: pair.refresh,
    scope,
  })

  const notifyGrantEnded = (grant: string) =>
    onGrantRevoked === undefined ? Effect.void : onGrantRevoked(grant)

  const signOutGrant = Effect.fnUntraced(function* (grant: string, why: string) {
    const count = yield* written(
      "UPDATE oauth_grants SET revoked = ?, revoked_why = ? WHERE id = ? AND revoked IS NULL",
      new Date().toISOString(),
      why,
      grant,
    )

    if (count > 0) yield* notifyGrantEnded(grant)

    return count
  })

  const isGrantActive = Effect.fnUntraced(function* (grant: string) {
    const [row] = yield* rows<{ id: string }>(
      "SELECT id FROM oauth_grants WHERE id = ? AND revoked IS NULL",
      grant,
    )

    return row !== undefined
  })

  const isGrantFull = Effect.fnUntraced(function* (grant: string) {
    const [row] = yield* rows<{
      apps: string
      level: string | null
      connections: string | null
    }>("SELECT apps, level, connections FROM oauth_grants WHERE id = ? AND revoked IS NULL", grant)

    return (
      row !== undefined &&
      decodeAgentApps(row.apps) === "every" &&
      levelOf(row.level) === "all" &&
      connectionsOf(row.connections) === "level"
    )
  })

  /** The client a token or device request is from: its client_id (or Authorization: Basic), and its secret when it has one. */
  const authenticated = Effect.fnUntraced(function* (
    form: Readonly<Record<string, string>>,
    basic: { readonly id: string; readonly secret: string } | undefined,
  ) {
    const clientId = basic?.id ?? form["client_id"] ?? ""

    if (clientId === "")
      return oauthError("invalid_client", "send client_id (or Authorization: Basic)", 401)

    const found = yield* clientOf(clientId)

    if (!found.ok) return found

    if (!(yield* secretMatches(clientId, basic?.secret ?? form["client_secret"])))
      return oauthError("invalid_client", "the client_secret isn't this client's", 401)

    return found
  })

  const forgetConsent = (person: string, client: string) =>
    sql.exec("DELETE FROM oauth_consents WHERE person = ? AND client = ?", person, client)

  /** A client as it is stored, to copy into another object (one MCP address: registered at the base host, signed in to a workspace). */
  const clientRow = Effect.fnUntraced(function* (id: string) {
    const row = yield* stored(id)

    return row === undefined
      ? null
      : ({
          id: row.id,
          name: row.name,
          redirect_uris: row.redirect_uris,
          secret_hash: row.secret_hash,
          kind: row.kind,
        } satisfies ClientRow)
  })

  /** A client registered elsewhere (the base host), kept here as it was, so this workspace can sign it in and trade its codes. */
  const adopt = Effect.fnUntraced(function* (row: ClientRow) {
    yield* sql.exec(
      `INSERT INTO oauth_clients (id, name, redirect_uris, secret_hash, kind, created, fetched)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      row.id,
      row.name,
      row.redirect_uris,
      row.secret_hash,
      row.kind,
      new Date().toISOString(),
      row.kind === "document" ? Date.now() : null,
    )
  })

  const register = Effect.fnUntraced(function* (text: string) {
    const asked = decodeMetadata(text)

    if (Option.isNone(asked))
      return oauthError(
        "invalid_client_metadata",
        'send JSON with redirect_uris, like {"client_name": "My agent", "redirect_uris": ["http://127.0.0.1:33418/callback"]}',
      )

    const metadata = asked.value
    const redirects = metadata.redirect_uris ?? []
    const bad = redirects.map(redirectProblem).find((p) => p !== undefined)

    if (bad !== undefined) return oauthError("invalid_redirect_uri", bad)

    // Liberal in what it takes: grant types and response types it doesn't do are left out of
    // the answer (RFC 7591 3.2.1), not refused; only one with neither authorization_code nor
    // the device code is.
    const grants = metadata.grant_types ?? ["authorization_code"]
    const device = grants.includes(DEVICE_GRANT)

    if (!grants.includes("authorization_code") && !device)
      return oauthError(
        "invalid_client_metadata",
        `OpenBelt signs agents in with authorization_code or ${DEVICE_GRANT} (and refresh_token), and grant_types has ${grants.join(", ") || "none"}`,
      )

    if (redirects.length === 0 && !device)
      return oauthError(
        "invalid_redirect_uri",
        `send redirect_uris (where to send the person back), or sign in with a device code (grant_types with ${DEVICE_GRANT}), which needs none`,
      )

    const asksFor = metadata.token_endpoint_auth_method ?? "none"

    const method = ["none", "client_secret_post", "client_secret_basic"].includes(asksFor)
      ? asksFor
      : "client_secret_basic"

    const id = `c_${hex(12)}`
    const clientSecret = method === "none" ? undefined : `prs_${hex(24)}`
    const name = nameOf(metadata.client_name, "An unnamed agent")
    const now = new Date()

    yield* sql.exec(
      `INSERT INTO oauth_clients (id, name, redirect_uris, secret_hash, kind, created)
       VALUES (?, ?, ?, ?, 'registered', ?)`,
      id,
      name,
      JSON.stringify(redirects),
      clientSecret === undefined ? null : yield* hashOf(clientSecret),
      now.toISOString(),
    )
    yield* pruneClients()

    const registered = {
      client_id: id,
      client_id_issued_at: Math.floor(now.getTime() / 1000),
      client_name: name,
      redirect_uris: [...redirects],
      grant_types: ["authorization_code", "refresh_token", DEVICE_GRANT],
      response_types: ["code"],
      token_endpoint_auth_method: method,
      scope: SCOPE,
    }

    const body: TokenAnswer["body"] =
      clientSecret === undefined
        ? registered
        : { ...registered, client_secret: clientSecret, client_secret_expires_at: 0 }

    return { ok: true as const, id, name, body }
  })

  return {
    sql,
    accessMs,
    rows,
    written,
    commit,
    verifierOf,
    successorOf,
    freshPair,
    clientOf,
    keepPair,
    pairBody,
    signOutGrant,
    notifyGrantEnded,
    isGrantActive,
    isGrantFull,
    authenticated,
    forgetConsent,
    clientRow,
    adopt,
    register,
  }
})

export type OAuthStore = Effect.Success<ReturnType<typeof openOAuthStore>>
