import * as Schema from "effect/Schema"
import type { DurableObjectStorage } from "@openbelt/runtime"
import { positive } from "@openbelt/runtime/settings"

const RATE_LIMITS = {
  perMinute: positive("OPENBELT_RATE_PER_MINUTE", 6000),
  writesPerMinute: positive("OPENBELT_RATE_WRITES_PER_MINUTE", 3000),
}

type Bucket = { readonly tokens: number; readonly at: number }

const buckets = new Map<string, Bucket>()

let sweptAt = Date.now()

const take = (
  key: string,
  perMinute: number,
  now: number,
  store: {
    get: (key: string) => Bucket | undefined
    set: (key: string, value: Bucket) => void
  } = buckets,
) => {
  const was = store.get(key)
  const elapsed = was === undefined ? 0 : Math.max(0, now - was.at)

  const tokens =
    was === undefined ? perMinute : Math.min(perMinute, was.tokens + (elapsed * perMinute) / 60_000)

  if (tokens >= 1) {
    store.set(key, { tokens: tokens - 1, at: now })

    return 0
  }

  store.set(key, { tokens, at: now })

  return Math.max(1, Math.ceil(((1 - tokens) * 60_000) / perMinute / 1000))
}

const sweep = (now: number) => {
  if (now - sweptAt < 60_000) return

  sweptAt = now

  for (const [key, bucket] of buckets) if (now - bucket.at >= 60_000) buckets.delete(key)
}

export type OverLimit = {
  readonly which: "requests" | "writes"
  readonly limit: number
  readonly retryAfter: number
  readonly setting: string
}

const limit = (
  address: string,
  write: boolean,
  store: Parameters<typeof take>[3],
  perMinute: number,
  writesPerMinute: number,
): OverLimit | undefined => {
  const now = Date.now()

  const writesWait = write ? take(`w ${address}`, writesPerMinute, now, store) : 0

  if (writesWait > 0)
    return {
      which: "writes",
      limit: writesPerMinute,
      retryAfter: writesWait,
      setting: "OPENBELT_RATE_WRITES_PER_MINUTE",
    }

  const wait = take(`a ${address}`, perMinute, now, store)

  return wait > 0
    ? {
        which: "requests",
        limit: perMinute,
        retryAfter: wait,
        setting: "OPENBELT_RATE_PER_MINUTE",
      }
    : undefined
}

const logged = new Map<string, number>()

export const logOver = (address: string) => {
  const minute = Math.floor(Date.now() / 60_000)

  if (logged.get(address) === minute) return false

  if (logged.size > 10_000) logged.clear()
  logged.set(address, minute)

  return true
}

export const isLoopback = (address: string | undefined) =>
  address !== undefined &&
  (address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127."))

const emergency = positive("OPENBELT_RATE_IP_EMERGENCY_PER_MINUTE", 30000)

export const overLimit = (
  address: string,
  write: boolean,
  emergencyOnly = false,
): OverLimit | undefined => {
  sweep(Date.now())

  if (!emergencyOnly)
    return limit(address, write, buckets, RATE_LIMITS.perMinute, RATE_LIMITS.writesPerMinute)
  const wait = take(`emergency ${address}`, emergency, Date.now())

  return wait === 0
    ? undefined
    : {
        which: "requests",
        limit: emergency,
        retryAfter: wait,
        setting: "OPENBELT_RATE_IP_EMERGENCY_PER_MINUTE",
      }
}

const decodeBucket = Schema.decodeUnknownSync(
  Schema.Struct({ tokens: Schema.Number, at: Schema.Number }),
)

type CachedBucket = {
  bucket: Bucket
  dirty: number
  persistedAt: number
}

const personBuckets = new WeakMap<DurableObjectStorage, Map<string, CachedBucket>>()

const PERSON_PERSIST_CALLS = 16

const PERSON_PERSIST_MS = 1000

const personCacheOf = (storage: DurableObjectStorage) => {
  let cache = personBuckets.get(storage)

  if (cache === undefined) {
    cache = new Map()
    personBuckets.set(storage, cache)
  }

  return cache
}

export const personRate = (
  storage: DurableObjectStorage,
  personId: string,
  write: boolean,
): OverLimit | null => {
  const cache = personCacheOf(storage)

  return (
    limit(
      `person:${personId}`,
      write,
      {
        get: (key) => {
          const hit = cache.get(key)

          if (hit !== undefined) return hit.bucket

          const value = storage.kv.get(`rate:${key}`)

          if (value === undefined) return undefined

          const bucket = decodeBucket(value)

          cache.set(key, { bucket, dirty: 0, persistedAt: bucket.at })

          return bucket
        },
        set: (key, value) => {
          const cap = key.startsWith("w ") ? RATE_LIMITS.writesPerMinute : RATE_LIMITS.perMinute
          const prev = cache.get(key)
          const dirty = (prev?.dirty ?? 0) + 1
          const persistedAt = prev?.persistedAt ?? 0

          const shouldPersist =
            dirty >= PERSON_PERSIST_CALLS ||
            value.at - persistedAt >= PERSON_PERSIST_MS ||
            value.tokens < cap * 0.25

          if (shouldPersist) {
            storage.kv.put(`rate:${key}`, value)
            cache.set(key, { bucket: value, dirty: 0, persistedAt: value.at })
          } else {
            cache.set(key, { bucket: value, dirty, persistedAt })
          }
        },
      },
      RATE_LIMITS.perMinute,
      RATE_LIMITS.writesPerMinute,
    ) ?? null
  )
}

export type ConnectionCapWindow = {
  readonly max: number
  readonly windowSeconds: number
}

export type ConnectionLimits = {
  readonly person?: ConnectionCapWindow | null
  readonly workspace?: ConnectionCapWindow | null
  readonly includeReads?: boolean
}

export type ConnectionRateRefusal = {
  readonly scope: "person" | "workspace"
  readonly max: number
  readonly windowSeconds: number
  readonly retryAfter: number
}

/** Durable token-bucket check per window (persisted in WorkspaceDO storage.kv so caps survive object sleep/restart). */
const takeWindow = (
  storage: DurableObjectStorage,
  key: string,
  cap: ConnectionCapWindow,
  now: number,
): number => {
  const windowMs = cap.windowSeconds * 1000
  const raw = storage.kv.get(`conn-rate:${key}`)
  const was = raw === undefined ? undefined : decodeBucket(raw)

  const tokens =
    was === undefined
      ? cap.max
      : Math.min(cap.max, was.tokens + (Math.max(0, now - was.at) * cap.max) / windowMs)

  if (tokens >= 1) {
    storage.kv.put(`conn-rate:${key}`, { tokens: tokens - 1, at: now })

    return 0
  }

  storage.kv.put(`conn-rate:${key}`, { tokens, at: now })

  return Math.max(1, Math.ceil(((1 - tokens) * windowMs) / cap.max / 1000))
}

/**
 * Checks per-person and workspace-wide call caps on a connection before an upstream call is sent.
 * Check-then-consume: if either cap is exhausted, neither bucket is decremented.
 */
export const checkConnectionRate = (
  storage: DurableObjectStorage,
  connection: string,
  personId: string | undefined,
  limits: ConnectionLimits,
  readOnly: boolean,
): ConnectionRateRefusal | undefined => {
  if (readOnly && limits.includeReads !== true) return undefined

  const now = Date.now()

  const peek = (key: string, cap: ConnectionCapWindow) => {
    const windowMs = cap.windowSeconds * 1000
    const raw = storage.kv.get(`conn-rate:${key}`)
    const was = raw === undefined ? undefined : decodeBucket(raw)

    const tokens =
      was === undefined
        ? cap.max
        : Math.min(cap.max, was.tokens + (Math.max(0, now - was.at) * cap.max) / windowMs)

    return tokens >= 1 ? 0 : Math.max(1, Math.ceil(((1 - tokens) * windowMs) / cap.max / 1000))
  }

  const personKey = `${connection}:p:${personId ?? "anonymous"}`
  const wsKey = `${connection}:ws`

  if (limits.person !== undefined && limits.person !== null) {
    const wait = peek(personKey, limits.person)

    if (wait > 0)
      return {
        scope: "person",
        max: limits.person.max,
        windowSeconds: limits.person.windowSeconds,
        retryAfter: wait,
      }
  }

  if (limits.workspace !== undefined && limits.workspace !== null) {
    const wait = peek(wsKey, limits.workspace)

    if (wait > 0)
      return {
        scope: "workspace",
        max: limits.workspace.max,
        windowSeconds: limits.workspace.windowSeconds,
        retryAfter: wait,
      }
  }

  if (limits.person !== undefined && limits.person !== null)
    takeWindow(storage, personKey, limits.person, now)

  if (limits.workspace !== undefined && limits.workspace !== null)
    takeWindow(storage, wsKey, limits.workspace, now)

  return undefined
}

const EMAIL_LIMITS = {
  appPerHour: positive("OPENBELT_EMAIL_APP_PER_HOUR", 30),
  workspacePerHour: positive("OPENBELT_EMAIL_WORKSPACE_PER_HOUR", 100),
}

export type EmailRateRefusal = {
  readonly scope: "app" | "workspace"
  readonly max: number
  readonly retryAfter: number
}

/**
 * Durable hourly token-bucket check for ctx.email.send (per-app and per-workspace, persisted in WorkspaceDO storage.kv).
 * Cost is the number of recipients. Check-then-consume: if either cap is exhausted, neither bucket is decremented.
 */
export const checkEmailRate = (
  storage: DurableObjectStorage,
  appId: string,
  recipients: number,
): EmailRateRefusal | undefined => {
  const cost = Math.max(1, recipients)
  const now = Date.now()
  const windowMs = 3600_000

  const peek = (key: string, max: number) => {
    const raw = storage.kv.get(key)
    const was = raw === undefined ? undefined : decodeBucket(raw)

    const tokens =
      was === undefined
        ? max
        : Math.min(max, was.tokens + (Math.max(0, now - was.at) * max) / windowMs)

    return { tokens, deficit: cost - tokens }
  }

  const appKey = `email-rate:app:${appId}`
  const wsKey = "email-rate:ws"

  const appState = peek(appKey, EMAIL_LIMITS.appPerHour)

  if (appState.deficit > 0)
    return {
      scope: "app",
      max: EMAIL_LIMITS.appPerHour,
      retryAfter: Math.max(
        1,
        Math.ceil((appState.deficit * windowMs) / EMAIL_LIMITS.appPerHour / 1000),
      ),
    }

  const wsState = peek(wsKey, EMAIL_LIMITS.workspacePerHour)

  if (wsState.deficit > 0)
    return {
      scope: "workspace",
      max: EMAIL_LIMITS.workspacePerHour,
      retryAfter: Math.max(
        1,
        Math.ceil((wsState.deficit * windowMs) / EMAIL_LIMITS.workspacePerHour / 1000),
      ),
    }

  storage.kv.put(appKey, { tokens: appState.tokens - cost, at: now })
  storage.kv.put(wsKey, { tokens: wsState.tokens - cost, at: now })

  return undefined
}

/**
 * Writes, function calls and live query runs done for anyone on the public host in one app, from every address together, per minute:
 * half of what one app did without an error on a 4-CPU machine, so a busy public page leaves room for the app's members.
 */
export const PUBLIC_WRITES = positive("OPENBELT_PUBLIC_APP_WRITES_PER_MINUTE", 6000)

const percent = (name: string, fallback: number) => {
  const share = positive(name, fallback)

  if (share > 100)
    throw new Error(`the setting ${name}=${share} isn't one OpenBelt can use: a percent, 1 to 100`)

  return share
}

/**
 * The share of its data cap (OPENBELT_DATA_APP_MB) past which an app takes no new or changed documents from the public host, in percent:
 * anyone on the internet can never fill an app for its members.
 */
export const PUBLIC_DATA_SHARE = percent("OPENBELT_PUBLIC_DATA_SHARE", 50)

/** The share of PUBLIC_WRITES one client address may use in one app, in percent: one visitor never takes all of it. */
export const PUBLIC_ADDRESS_SHARE = percent("OPENBELT_PUBLIC_ADDRESS_SHARE", 2)

const PUBLIC_ADDRESS_WRITES = Math.max(1, Math.floor((PUBLIC_WRITES * PUBLIC_ADDRESS_SHARE) / 100))

export type PublicOver = {
  readonly whose: "address" | "app"
  readonly limit: number
  readonly retryAfter: number
}

/**
 * One app's budget for work done for anyone on the public host (writes, function calls, live query runs): PUBLIC_WRITES a minute from
 * every address together, and PUBLIC_ADDRESS_SHARE of that from any one address. `refund` gives a charge back when its request did no work.
 * An address of undefined (a request straight to this machine's port, not through a proxy) is charged to the app alone.
 */
export const openPublicBudget = () => {
  const store = new Map<string, Bucket>()
  let swept = Date.now()

  const give = (key: string, perMinute: number) => {
    const was = store.get(key)

    if (was !== undefined)
      store.set(key, { tokens: Math.min(perMinute, was.tokens + 1), at: was.at })
  }

  const refund = (address: string | undefined) => {
    give("app", PUBLIC_WRITES)

    if (address !== undefined) give(`address ${address}`, PUBLIC_ADDRESS_WRITES)
  }

  const charge = (address: string | undefined): PublicOver | undefined => {
    const now = Date.now()

    if (now - swept >= 60_000) {
      swept = now

      for (const [key, bucket] of store) if (now - bucket.at >= 60_000) store.delete(key)
    }

    const mine =
      address === undefined ? 0 : take(`address ${address}`, PUBLIC_ADDRESS_WRITES, now, store)

    if (mine > 0) return { whose: "address", limit: PUBLIC_ADDRESS_WRITES, retryAfter: mine }

    const all = take("app", PUBLIC_WRITES, now, store)

    if (all === 0) return undefined

    if (address !== undefined) give(`address ${address}`, PUBLIC_ADDRESS_WRITES)

    return { whose: "app", limit: PUBLIC_WRITES, retryAfter: all }
  }

  return { charge, refund }
}
