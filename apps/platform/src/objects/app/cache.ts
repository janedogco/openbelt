// App-scoped stale-while-revalidate cache (`ctx.cache`) stored in AppDO's SQLite per dataset (live or preview env).
// Warm reads track LRU touch times in memory only so reads stay read-only in SQLite with zero journal write amplification.
// Cold misses coalesce concurrent callers in memory via Deferreds; crashed/timed-out leaders release claims via Effect.ensuring.
import * as Runtime from "@openbelt/runtime"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { scrubJson } from "./capabilities.ts"
import { type Caller, FUNCTION_LIMITS } from "./functions.ts"
import { type Json, Refused, type RunAuthority } from "@openbelt/model"

const CACHE_MAX_BYTES = 2 * 1024 * 1024

const CACHE_MAX_ENTRY_BYTES = FUNCTION_LIMITS.resultBytes

const CACHE_MAX_TTL_MS = 30 * 86_400_000

const CACHE_KEY_MAX = 256

const CACHE_UNITS = new Map<string, number>([
  ["ms", 1],
  ["s", 1000],
  ["m", 60_000],
  ["h", 3_600_000],
  ["d", 86_400_000],
])

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const parseCacheDuration = (
  value: string | number,
  field: string,
  allowZero: boolean,
): Result.Result<number, string> => {
  let ms: number | undefined

  if (Predicate.isNumber(value)) {
    ms = Number.isFinite(value) ? value : undefined
  } else {
    const match = /^(\d+)\s*(ms|s|m|h|d)$/.exec(value.trim())

    if (match !== null) {
      const unit = CACHE_UNITS.get(match[2] ?? "")

      ms = unit === undefined ? undefined : Number(match[1]) * unit
    }
  }

  if (ms === undefined || ms < 0 || (!allowZero && ms === 0) || ms > CACHE_MAX_TTL_MS) {
    return Result.fail(
      `ctx.cache ${field} must be ${allowZero ? "0 or more ms" : "positive ms"}, or a string like "500ms", "30s", "5m", "1h", "7d" (up to 30 days); got ${JSON.stringify(value)}`,
    )
  }

  return Result.succeed(Math.trunc(ms))
}

type ClaimOutcome =
  | { readonly ok: true; readonly value: Json }
  | { readonly ok: false; readonly error: string }

type Claim = {
  readonly claimId: string
  readonly attemptId: string
  readonly envKey: string
  readonly scopeKey: string
  readonly key: string
  readonly flightKey: string
  readonly deferred: Deferred.Deferred<ClaimOutcome>
  settled: boolean
}

type CacheRow = {
  value: string
  bytes: number
  stored_at: number
  fresh_until: number
  stale_until: number
}

type EvictRow = {
  env: string
  scope_key: string
  cache_key: string
  bytes: number
  last_accessed: number
  stored_at: number
}

const envKeyOf = (env: string | undefined) => env ?? ""

const flightKeyOf = (envKey: string, scopeKey: string, key: string) =>
  `${envKey}\u0000${scopeKey}\u0000${key}`

const resolveScopeKey = (
  scope: string | undefined,
  caller: Caller | null,
  authority: RunAuthority,
): Result.Result<string, string> => {
  const chosen = scope ?? "app"

  if (chosen === "app") return Result.succeed("app")

  if (chosen !== "viewer") {
    return Result.fail(`ctx.cache scope must be "app" or "viewer"; got ${JSON.stringify(chosen)}`)
  }

  if (caller === null || authority.kind === "public" || caller.email === "") {
    return Result.fail(
      'ctx.cache with scope: "viewer" requires a signed-in workspace viewer (refused for signed-out or public callers to prevent cross-viewer leakage). Use scope: "app" for shared data, or require sign-in',
    )
  }

  return Result.succeed(`viewer:${caller.email}`)
}

export const openAppCache = Effect.fn("AppCache.open")(function* (
  storage: DurableObjectStorage,
  maxBytes = CACHE_MAX_BYTES,
  maxEntryBytes = CACHE_MAX_ENTRY_BYTES,
) {
  const { sql } = storage

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_cache (
    env TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    value TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    stored_at INTEGER NOT NULL,
    fresh_until INTEGER NOT NULL,
    stale_until INTEGER NOT NULL,
    last_accessed INTEGER NOT NULL,
    PRIMARY KEY (env, scope_key, cache_key)
  )`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_cache_lru ON app_cache (last_accessed ASC)")
  yield* sql.exec("CREATE INDEX IF NOT EXISTS app_cache_stale ON app_cache (stale_until ASC)")

  // In-memory LRU touch timestamps: keeps warm reads 100% read-only in SQLite (zero journal write amplification).
  const touched = new Map<string, number>()
  const claimsByKey = new Map<string, Claim>()
  const claimsById = new Map<string, Claim>()
  const revalidating = new Set<string>()

  const settleClaim = Effect.fnUntraced(function* (claim: Claim, outcome: ClaimOutcome) {
    if (claim.settled) return

    claim.settled = true
    claimsById.delete(claim.claimId)

    if (claimsByKey.get(claim.flightKey) === claim) claimsByKey.delete(claim.flightKey)

    yield* Deferred.succeed(claim.deferred, outcome)
  })

  const enforceByteCap = Effect.fnUntraced(function* (
    keepEnv: string,
    keepScope: string,
    keepKey: string,
  ) {
    const [sum] = yield* (yield* sql.exec<{ total: number }>(
      "SELECT COALESCE(SUM(bytes), 0) AS total FROM app_cache",
    )).toArray()

    let total = sum?.total ?? 0

    if (total <= maxBytes) return

    const rows = yield* (yield* sql.exec<EvictRow>(
      "SELECT env, scope_key, cache_key, bytes, last_accessed, stored_at FROM app_cache",
    )).toArray()

    const ordered = rows
      .map((row) => {
        const fk = flightKeyOf(row.env, row.scope_key, row.cache_key)

        return {
          row,
          fk,
          effectiveAccess: Math.max(row.last_accessed, touched.get(fk) ?? 0),
        }
      })
      .toSorted((a, b) =>
        a.effectiveAccess !== b.effectiveAccess
          ? a.effectiveAccess - b.effectiveAccess
          : a.row.stored_at - b.row.stored_at,
      )

    for (const item of ordered) {
      if (total <= maxBytes) break

      if (
        item.row.env === keepEnv &&
        item.row.scope_key === keepScope &&
        item.row.cache_key === keepKey
      )
        continue

      yield* sql.exec(
        "DELETE FROM app_cache WHERE env = ? AND scope_key = ? AND cache_key = ?",
        item.row.env,
        item.row.scope_key,
        item.row.cache_key,
      )
      touched.delete(item.fk)
      total -= item.row.bytes
    }
  })

  const check = Effect.fnUntraced(function* (args: {
    readonly attemptId: string
    readonly env: string | undefined
    readonly caller: Caller | null
    readonly authority: RunAuthority
    readonly key: string
    readonly freshFor: string | number
    readonly staleFor?: string | number | undefined
    readonly scope?: string | undefined
    readonly forceRefreshKey?: string | undefined
    readonly onStale: (flightKey: string) => Effect.Effect<void, never, HoldingTurn>
  }) {
    if (args.key === "" || args.key.length > CACHE_KEY_MAX) {
      return yield* new Refused({
        message: `ctx.cache key must be 1-${CACHE_KEY_MAX} characters`,
      })
    }

    const scopeRes = resolveScopeKey(args.scope, args.caller, args.authority)

    if (Result.isFailure(scopeRes)) return yield* new Refused({ message: scopeRes.failure })

    const freshRes = parseCacheDuration(args.freshFor, "freshFor", false)

    if (Result.isFailure(freshRes)) return yield* new Refused({ message: freshRes.failure })

    const staleRes =
      args.staleFor === undefined
        ? Result.succeed(0)
        : parseCacheDuration(args.staleFor, "staleFor", true)

    if (Result.isFailure(staleRes)) return yield* new Refused({ message: staleRes.failure })

    const envKey = envKeyOf(args.env)
    const scopeKey = scopeRes.success
    const flightKey = flightKeyOf(envKey, scopeKey, args.key)
    const now = Date.now()
    const force = args.forceRefreshKey === flightKey

    if (!force) {
      const [row] = yield* (yield* sql.exec<CacheRow>(
        "SELECT value, bytes, stored_at, fresh_until, stale_until FROM app_cache WHERE env = ? AND scope_key = ? AND cache_key = ?",
        envKey,
        scopeKey,
        args.key,
      )).toArray()

      if (row !== undefined) {
        const parsed = decodeStored(row.value)

        if (Option.isSome(parsed)) {
          if (now < row.fresh_until) {
            touched.set(flightKey, now)

            return { status: "hit", value: parsed.value } as const
          }

          if (now < row.stale_until) {
            touched.set(flightKey, now)

            if (!revalidating.has(flightKey) && !claimsByKey.has(flightKey)) {
              revalidating.add(flightKey)
              yield* args.onStale(flightKey)
            }

            return { status: "stale", value: parsed.value } as const
          }
        }
      }
    }

    const existing = claimsByKey.get(flightKey)

    if (existing !== undefined) {
      const waited = yield* Runtime.idle(
        Deferred.await(existing.deferred).pipe(
          Runtime.holdingTimeout(Duration.millis(FUNCTION_LIMITS.ms)),
        ),
      )

      if (Option.isNone(waited)) {
        return yield* new Refused({
          message: `ctx.cache.get("${args.key}"): timed out waiting for another request loading this key`,
        })
      }

      if (!waited.value.ok) {
        return yield* new Refused({ message: waited.value.error })
      }

      return { status: "hit", value: waited.value.value } as const
    }

    const claimId = crypto.randomUUID()

    const claim: Claim = {
      claimId,
      attemptId: args.attemptId,
      envKey,
      scopeKey,
      key: args.key,
      flightKey,
      deferred: Deferred.makeUnsafe<ClaimOutcome>(),
      settled: false,
    }

    claimsByKey.set(flightKey, claim)
    claimsById.set(claimId, claim)

    return { status: "load", claimId } as const
  })

  const put = Effect.fnUntraced(function* (args: {
    readonly claimId: string
    readonly value: Json
    readonly freshFor: string | number
    readonly staleFor?: string | number | undefined
    readonly secretValues: ReadonlyMap<string, string>
  }) {
    const claim = claimsById.get(args.claimId)

    if (claim === undefined || claim.settled) return { stored: false }

    const freshRes = parseCacheDuration(args.freshFor, "freshFor", false)

    if (Result.isFailure(freshRes)) {
      yield* settleClaim(claim, { ok: false, error: freshRes.failure })

      return yield* new Refused({ message: freshRes.failure })
    }

    const staleRes =
      args.staleFor === undefined
        ? Result.succeed(0)
        : parseCacheDuration(args.staleFor, "staleFor", true)

    if (Result.isFailure(staleRes)) {
      yield* settleClaim(claim, { ok: false, error: staleRes.failure })

      return yield* new Refused({ message: staleRes.failure })
    }

    const clean =
      args.secretValues.size === 0 ? args.value : scrubJson(args.value, args.secretValues)

    const serialized = JSON.stringify(clean)
    const bytes = new TextEncoder().encode(serialized).byteLength

    if (bytes > maxEntryBytes) {
      const error = `ctx.cache entry "${claim.key}" is ${bytes} bytes, over the ${maxEntryBytes} byte limit: cache a smaller payload`

      yield* settleClaim(claim, { ok: false, error })

      return yield* new Refused({ message: error })
    }

    const now = Date.now()
    const freshUntil = now + freshRes.success
    const staleUntil = freshUntil + staleRes.success

    yield* sql.exec("DELETE FROM app_cache WHERE stale_until <= ?", now)
    yield* sql.exec(
      `INSERT INTO app_cache (env, scope_key, cache_key, value, bytes, stored_at, fresh_until, stale_until, last_accessed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (env, scope_key, cache_key) DO UPDATE SET
         value = excluded.value,
         bytes = excluded.bytes,
         stored_at = excluded.stored_at,
         fresh_until = excluded.fresh_until,
         stale_until = excluded.stale_until,
         last_accessed = excluded.last_accessed`,
      claim.envKey,
      claim.scopeKey,
      claim.key,
      serialized,
      bytes,
      now,
      freshUntil,
      staleUntil,
      now,
    )
    touched.set(claim.flightKey, now)

    yield* enforceByteCap(claim.envKey, claim.scopeKey, claim.key)
    yield* settleClaim(claim, { ok: true, value: clean })

    return { stored: true }
  })

  const abort = Effect.fnUntraced(function* (args: {
    readonly claimId: string
    readonly error: string
  }) {
    const claim = claimsById.get(args.claimId)

    if (claim === undefined || claim.settled) return { aborted: false }

    yield* settleClaim(claim, { ok: false, error: args.error })

    return { aborted: true }
  })

  const releaseAttempt = Effect.fnUntraced(function* (attemptId: string) {
    for (const claim of Array.from(claimsById.values())) {
      if (claim.attemptId !== attemptId || claim.settled) continue

      yield* settleClaim(claim, {
        ok: false,
        error: `ctx.cache.get("${claim.key}"): loader run ended before populating cache`,
      })
    }
  })

  const finishRevalidation = (flightKey: string) =>
    Effect.sync(() => {
      revalidating.delete(flightKey)
    })

  const invalidate = Effect.fnUntraced(function* (args: {
    readonly env: string | undefined
    readonly caller: Caller | null
    readonly authority: RunAuthority
    readonly key: string
    readonly prefix?: boolean | undefined
    readonly scope?: string | undefined
  }) {
    if (args.key === "" || args.key.length > CACHE_KEY_MAX) {
      return yield* new Refused({
        message: `ctx.cache.invalidate key must be 1-${CACHE_KEY_MAX} characters`,
      })
    }

    const isPrefix = args.prefix === true || (args.prefix === undefined && args.key.endsWith("*"))

    const target =
      args.prefix === undefined && args.key.endsWith("*") ? args.key.slice(0, -1) : args.key

    const envKey = envKeyOf(args.env)
    const scope = args.scope ?? "app"

    let removed: ReadonlyArray<{ scope_key: string; cache_key: string }>

    if (scope === "all") {
      removed = isPrefix
        ? yield* (yield* sql.exec<{ scope_key: string; cache_key: string }>(
            "DELETE FROM app_cache WHERE env = ? AND substr(cache_key, 1, ?) = ? RETURNING scope_key, cache_key",
            envKey,
            target.length,
            target,
          )).toArray()
        : yield* (yield* sql.exec<{ scope_key: string; cache_key: string }>(
            "DELETE FROM app_cache WHERE env = ? AND cache_key = ? RETURNING scope_key, cache_key",
            envKey,
            target,
          )).toArray()
    } else {
      const scopeRes = resolveScopeKey(scope, args.caller, args.authority)

      if (Result.isFailure(scopeRes)) return yield* new Refused({ message: scopeRes.failure })

      const scopeKey = scopeRes.success

      removed = isPrefix
        ? yield* (yield* sql.exec<{ scope_key: string; cache_key: string }>(
            "DELETE FROM app_cache WHERE env = ? AND scope_key = ? AND substr(cache_key, 1, ?) = ? RETURNING scope_key, cache_key",
            envKey,
            scopeKey,
            target.length,
            target,
          )).toArray()
        : yield* (yield* sql.exec<{ scope_key: string; cache_key: string }>(
            "DELETE FROM app_cache WHERE env = ? AND scope_key = ? AND cache_key = ? RETURNING scope_key, cache_key",
            envKey,
            scopeKey,
            target,
          )).toArray()
    }

    for (const row of removed) touched.delete(flightKeyOf(envKey, row.scope_key, row.cache_key))

    return { invalidated: removed.length }
  })

  const dropEnv = Effect.fnUntraced(function* (env: string) {
    yield* sql.exec("DELETE FROM app_cache WHERE env = ?", env)

    const prefix = `${env}\u0000`

    for (const fk of touched.keys()) {
      if (fk.startsWith(prefix)) touched.delete(fk)
    }

    for (const fk of revalidating) {
      if (fk.startsWith(prefix)) revalidating.delete(fk)
    }
  })

  return {
    check,
    put,
    abort,
    releaseAttempt,
    finishRevalidation,
    invalidate,
    dropEnv,
  }
})
