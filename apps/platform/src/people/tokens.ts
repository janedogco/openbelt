import type { HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import {
  type AgentApps,
  type AgentConnections,
  type AgentLevel,
  type ApiToken,
  connectionsOf,
  decodeAgentApps,
  levelOf,
  type Person,
  type PersonId,
  Refused,
  storedApps,
  storedConnections,
} from "@openbelt/model"
import type { PeopleStore } from "./store.ts"
import {
  decodePersonId,
  defaultName,
  hashToken,
  hashTokenSync,
  hex,
  type TokenCheck,
  toMember,
} from "./types.ts"

type TokenRow = {
  id: string
  label: string
  created: string
  expires: string | null
  used: string | null
  person: string
  email: string
  apps: string
  level: string
  connections: string | null
}

const toToken = (row: TokenRow): ApiToken => ({
  id: row.id,
  person: { id: decodePersonId(row.person), email: row.email },
  label: row.label,
  created: row.created,
  expires: row.expires,
  used: row.used,
  apps: decodeAgentApps(row.apps),
  level: levelOf(row.level),
  connections: connectionsOf(row.connections),
})

const USED_EVERY_MS = 60_000

const DEFAULT_API_SCOPES = ["mcp", "workspace:read", "studio"] as const

const API_SCOPE_SET: ReadonlySet<string> = new Set(DEFAULT_API_SCOPES)

const encodeApiScopes = (callerScopes: ReadonlyArray<string> | undefined): string | null => {
  if (callerScopes === undefined) return null

  const picked = DEFAULT_API_SCOPES.filter((s) => callerScopes.includes(s))

  return picked.join(" ")
}

const decodeApiScopes = (raw: string | null): ReadonlyArray<string> => {
  if (raw === null) return DEFAULT_API_SCOPES

  return raw
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => API_SCOPE_SET.has(s))
}

export const openTokens = (
  store: PeopleStore,
  onTokenRevoked?: (tokenId: string) => Effect.Effect<void, never, HoldingTurn>,
  tokenCacheEpoch?: () => number,
) => {
  const { sql, rows, byEmail, byId, add, find } = store

  const tokens = Effect.fnUntraced(function* (person: PersonId | undefined) {
    const query = `SELECT t.id, t.label, t.created, t.expires, t.used, t.person, p.email, t.apps, t.level, t.connections FROM api_tokens t
      JOIN people p ON p.id = t.person WHERE t.revoked IS NULL`

    const found = yield* person === undefined
      ? rows<TokenRow>(`${query} ORDER BY p.email, t.created`)
      : rows<TokenRow>(`${query} AND t.person = ? ORDER BY t.created`, person)

    return found.map(toToken)
  })

  const mint = Effect.fnUntraced(function* (
    person: Person,
    days: number | undefined,
    label: string | undefined,
    apps: AgentApps,
    level: AgentLevel,
    callerScopes?: ReadonlyArray<string>,
  ) {
    if (person.status === "removed") {
      return yield* new Refused({
        message: `${person.email} was removed from the workspace on ${person.removed.slice(0, 10)}, so they can't have a token: invite them again first (people/invite)`,
        said: `${person.email} was removed. Invite them again first.`,
      })
    }

    const token = `pr_${hex(24)}`
    const id = `t_${hex(6)}`
    const now = new Date()

    const expires =
      days === undefined ? null : new Date(now.getTime() + days * 86_400_000).toISOString()

    yield* sql.exec(
      "INSERT INTO api_tokens (hash, id, person, label, created, expires, apps, level, scopes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      yield* hashToken(token),
      id,
      person.id,
      label ?? "",
      now.toISOString(),
      expires,
      storedApps(apps),
      level,
      encodeApiScopes(callerScopes),
    )

    return { token, id, expires, apps, level }
  })

  const setTokenLevel = Effect.fnUntraced(function* (of: PersonId, id: string, level: AgentLevel) {
    const [row] = yield* rows<{ id: string }>(
      "SELECT id FROM api_tokens WHERE id = ? AND person = ? AND revoked IS NULL",
      id,
      of,
    )

    if (row === undefined)
      return yield* new Refused({
        message: `there's no token "${id}" of yours: token_list lists them`,
        said: "That token is already gone. Reload the page.",
      })

    yield* sql.exec("UPDATE api_tokens SET level = ? WHERE id = ?", level, id)

    if (onTokenRevoked !== undefined) yield* onTokenRevoked(id)

    return level
  })

  const setTokenApps = Effect.fnUntraced(function* (of: PersonId, id: string, apps: AgentApps) {
    const [row] = yield* rows<{ id: string }>(
      "SELECT id FROM api_tokens WHERE id = ? AND person = ? AND revoked IS NULL",
      id,
      of,
    )

    if (row === undefined)
      return yield* new Refused({
        message: `there's no token "${id}" of yours: token_list lists them`,
        said: "That token is already gone. Reload the page.",
      })

    yield* sql.exec("UPDATE api_tokens SET apps = ? WHERE id = ?", storedApps(apps), id)

    if (onTokenRevoked !== undefined) yield* onTokenRevoked(id)

    return apps
  })

  const setTokenConnections = Effect.fnUntraced(function* (
    of: PersonId,
    id: string,
    connections: AgentConnections,
  ) {
    const [row] = yield* rows<{ id: string }>(
      "SELECT id FROM api_tokens WHERE id = ? AND person = ? AND revoked IS NULL",
      id,
      of,
    )

    if (row === undefined)
      return yield* new Refused({
        message: `there's no token "${id}" of yours: token_list lists them`,
        said: "That token is already gone. Reload the page.",
      })

    yield* sql.exec(
      "UPDATE api_tokens SET connections = ? WHERE id = ?",
      storedConnections(connections),
      id,
    )

    if (onTokenRevoked !== undefined && connections !== "level") yield* onTokenRevoked(id)

    return connections
  })

  const revoke = Effect.fnUntraced(function* (id: string, why: string, of: PersonId | undefined) {
    const [row] = yield* rows<{ person: string }>(
      "SELECT person FROM api_tokens WHERE id = ? AND revoked IS NULL",
      id,
    )

    if (row === undefined || (of !== undefined && row.person !== of)) {
      yield* new Refused({
        message: `there's no token "${id}"${of === undefined ? " in the workspace" : " of yours"} to revoke: the tokens list shows their ids`,
      })
    }

    yield* sql.exec(
      "UPDATE api_tokens SET revoked = ?, revoked_why = ? WHERE id = ?",
      new Date().toISOString(),
      why,
      id,
    )

    if (onTokenRevoked !== undefined) yield* onTokenRevoked(id)
  })

  type CachedToken = {
    readonly epoch: number
    readonly id: string
    readonly expires: string | null
    usedMs: number
    readonly check: Extract<TokenCheck, { readonly kind: "valid" }>
  }

  const tokenCache = new Map<string, CachedToken>()

  const checkToken = Effect.fnUntraced(function* (token: string) {
    const hash = hashTokenSync(token)
    const epoch = tokenCacheEpoch?.()

    if (epoch !== undefined) {
      const cached = tokenCache.get(hash)

      if (cached !== undefined && cached.epoch === epoch) {
        const nowMs = Date.now()

        if (cached.expires === null || cached.expires > new Date(nowMs).toISOString()) {
          if (cached.usedMs + USED_EVERY_MS < nowMs) {
            const nowIso = new Date(nowMs).toISOString()

            yield* sql.exec("UPDATE api_tokens SET used = ? WHERE id = ?", nowIso, cached.id)
            cached.usedMs = nowMs
          }

          return cached.check
        }

        tokenCache.delete(hash)
      } else if (cached !== undefined) {
        tokenCache.clear()
      }
    }

    const [row] = yield* rows<{
      id: string
      person: string
      expires: string | null
      used: string | null
      revoked: string | null
      revoked_why: string | null
      apps: string
      level: string
      connections: string | null
      scopes: string | null
    }>(
      "SELECT id, person, expires, used, revoked, revoked_why, apps, level, connections, scopes FROM api_tokens WHERE hash = ?",
      hash,
    )

    if (row === undefined) return { kind: "unknown" } satisfies TokenCheck

    if (row.revoked !== null) {
      return {
        kind: "revoked",
        revoked: row.revoked,
        why: row.revoked_why ?? "",
      } satisfies TokenCheck
    }

    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()

    if (row.expires !== null && row.expires <= nowIso) {
      return { kind: "expired", expired: row.expires } satisfies TokenCheck
    }

    const person = yield* find(row.person)

    if (person.status === "invited") {
      yield* sql.exec("UPDATE people SET joined = ? WHERE id = ?", nowIso, person.id)
    }

    let usedMs = row.used === null ? 0 : Date.parse(row.used)

    if (row.used === null || usedMs + USED_EVERY_MS < nowMs) {
      yield* sql.exec("UPDATE api_tokens SET used = ? WHERE id = ?", nowIso, row.id)
      usedMs = nowMs
    }

    const valid = {
      kind: "valid",
      person: toMember(person),
      client: null,
      credential: row.id,
      apps: decodeAgentApps(row.apps),
      level: levelOf(row.level),
      connections: connectionsOf(row.connections),
      scopes: decodeApiScopes(row.scopes),
    } satisfies TokenCheck

    const postEpoch = tokenCacheEpoch?.()

    if (postEpoch !== undefined) {
      if (tokenCache.size >= 256) tokenCache.clear()

      tokenCache.set(hash, {
        epoch: postEpoch,
        id: row.id,
        expires: row.expires,
        usedMs,
        check: valid,
      })
    }

    return valid
  })

  const signedIn = Effect.fnUntraced(function* (
    id: PersonId,
    client: string,
    credential: string,
    apps: AgentApps,
    level: AgentLevel,
    connections: AgentConnections,
    scopes: ReadonlyArray<string>,
  ) {
    const person = yield* byId(id)

    if (person === null) return { kind: "unknown" } satisfies TokenCheck

    if (person.status === "removed")
      return {
        kind: "revoked",
        revoked: person.removed,
        why: `${person.email} was removed from the workspace by ${person.removedBy}`,
      } satisfies TokenCheck

    return {
      kind: "valid",
      person: toMember(person),
      client,
      credential,
      apps,
      level,
      connections,
      scopes,
    } satisfies TokenCheck
  })

  const tokenFor = Effect.fnUntraced(function* (
    email: string,
    days: number | undefined,
    level: AgentLevel,
  ) {
    const isLocalAdmin = store.deps.localAdmin === email

    let person =
      (yield* byEmail(email)) ??
      (yield* add(email, {
        name: defaultName(email),
        role: isLocalAdmin ? "admin" : "member",
        invitedBy: "the platform admin",
        joined: new Date().toISOString(),
      }))

    if (
      isLocalAdmin &&
      person.status !== "removed" &&
      person.role !== "admin" &&
      (yield* store.admins()).length === 0
    ) {
      yield* sql.exec("UPDATE people SET role = 'admin' WHERE id = ?", person.id)
      person = { ...person, role: "admin" }
    }

    return {
      person,
      ...(yield* mint(person, days, "made by the platform admin", "every", level)),
    }
  })

  const isTokenActive = Effect.fnUntraced(function* (id: string) {
    const [row] = yield* rows<{ id: string }>(
      "SELECT id FROM api_tokens WHERE id = ? AND revoked IS NULL AND (expires IS NULL OR expires > ?)",
      id,
      new Date().toISOString(),
    )

    return row !== undefined
  })

  /** Every API token's label by its id, revoked ones too: Activity names the token a call came with. */
  const tokenLabels = () => rows<{ id: string; label: string }>("SELECT id, label FROM api_tokens")

  return {
    tokens,
    mint,
    setTokenLevel,
    setTokenApps,
    setTokenConnections,
    revoke,
    checkToken,
    isTokenActive,
    signedIn,
    tokenFor,
    tokenLabels,
  }
}

export type PeopleTokens = ReturnType<typeof openTokens>
