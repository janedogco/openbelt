/**
 * AppDO helpers for owner-authorized personal schedules:
 * - Full SHA-256 `codeDigest` over `openbelt.json` + sorted function hashes (so static HTML/CSS
 *   edits do not force re-approval).
 * - Monotonic `owner_schedule_epoch` bumped whenever `codeDigest` changes on a live switch or any
 *   app secret is set/removed (so rollbacks never revive an old grant).
 */
import * as Effect from "effect/Effect"
import type * as Runtime from "@openbelt/runtime"
import {
  isOwnerSchedule,
  ownerScheduleAiOf,
  ownerScheduleToolsOf,
  type AppConfig,
  type RunAuthority,
} from "@openbelt/model"
import type { AppDataAccess } from "./context.ts"
import { functionPath } from "./functions.ts"
import { workspaceStub } from "./shared.ts"
import type { WorkspaceId } from "@openbelt/model"

type Versions = AppDataAccess["versions"]

const CONFIG = "openbelt.json"

const EPOCH_KEY = "owner_schedule_epoch"

export type AppOwnerScheduleEntry = {
  readonly fn: string
  readonly cron: string
  readonly timezone: string
  readonly tools: ReadonlyArray<string>
  readonly aiEnabled: boolean
  readonly aiFunctions: ReadonlyArray<string>
}

export type AppOwnerScheduleFacts = {
  readonly codeDigest: string | null
  readonly epoch: number
  readonly hasWritable: boolean
  readonly hasWebhooks: boolean
  readonly hasPublic: boolean
  readonly schedules: ReadonlyArray<AppOwnerScheduleEntry>
}

export type ScheduleSpecFacts = {
  readonly codeDigest: string
  readonly epoch: number
  readonly tools: ReadonlyArray<string>
  readonly aiEnabled: boolean
  readonly aiFunctions: ReadonlyArray<string>
  readonly hasWritable: boolean
  readonly hasWebhooks: boolean
  readonly hasPublic: boolean
}

const epochOf = (kv: Runtime.DurableObjectStorage["kv"]): number => kv.get<number>(EPOCH_KEY) ?? 1

export const bumpEpoch = (kv: Runtime.DurableObjectStorage["kv"]): number => {
  const next = epochOf(kv) + 1

  kv.put(EPOCH_KEY, next)

  return next
}

const sha256Hex = (input: string): Effect.Effect<string> =>
  Effect.promise(async () => {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))

    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("")
  })

/** Full 256-bit SHA-256 digest of `openbelt.json` + every declared function's blob hash in `version`. */
const codeDigestOf: (
  versions: Versions,
  version: string | undefined,
) => Effect.Effect<string | null, never, Runtime.HoldingTurn> = Effect.fnUntraced(function* (
  versions: Versions,
  version: string | undefined,
) {
  if (version === undefined) return null

  const stored = yield* versions.get(version)
  const openbelt = yield* versions.config(version)

  if (stored === undefined || openbelt.kind === "unreadable") return null

  const configHash = stored.files.get(CONFIG)?.hash ?? "none"
  const fns = Object.keys(openbelt.config.functions ?? {}).toSorted((a, b) => a.localeCompare(b))
  const lines = [`config:${configHash}`]

  for (const fn of fns) {
    lines.push(`fn:${fn}:${stored.files.get(functionPath(fn))?.hash ?? "none"}`)
  }

  return yield* sha256Hex(lines.join("\n"))
})

const entriesFromConfig = (config: AppConfig): ReadonlyArray<AppOwnerScheduleEntry> =>
  Object.entries(config.schedules ?? {})
    .filter(([, spec]) => isOwnerSchedule(spec))
    .map(([fn, spec]) => {
      const ai = ownerScheduleAiOf(spec)

      return {
        fn,
        cron: spec.cron,
        timezone: spec.timezone ?? "UTC",
        tools: ownerScheduleToolsOf(spec),
        aiEnabled: ai.enabled,
        aiFunctions: ai.functions,
      }
    })
    .toSorted((a, b) => a.fn.localeCompare(b.fn))

export const ownerScheduleFactsOf: (
  versions: Versions,
  kv: Runtime.DurableObjectStorage["kv"],
) => Effect.Effect<AppOwnerScheduleFacts, never, Runtime.HoldingTurn> = Effect.fnUntraced(
  function* (versions: Versions, kv: Runtime.DurableObjectStorage["kv"]) {
    const liveVersion = versions.liveName()
    const openbelt = yield* versions.config(liveVersion)
    const config: AppConfig = openbelt.kind === "read" ? openbelt.config : {}
    const codeDigest = yield* codeDigestOf(versions, liveVersion)

    return {
      codeDigest,
      epoch: epochOf(kv),
      hasWritable: (config.writable?.length ?? 0) > 0,
      hasWebhooks: Object.keys(config.webhooks ?? {}).length > 0,
      hasPublic: config.public !== undefined,
      schedules: entriesFromConfig(config),
    }
  },
)

export const specFactsOf = (facts: AppOwnerScheduleFacts, fn: string): ScheduleSpecFacts | null => {
  if (facts.codeDigest === null) return null

  const entry = facts.schedules.find((s) => s.fn === fn)

  if (entry === undefined) return null

  return {
    codeDigest: facts.codeDigest,
    epoch: facts.epoch,
    tools: entry.tools,
    aiEnabled: entry.aiEnabled,
    aiFunctions: entry.aiFunctions,
    hasWritable: facts.hasWritable,
    hasWebhooks: facts.hasWebhooks,
    hasPublic: facts.hasPublic,
  }
}

const isMatchingOwnerScheduleLater = (
  origin: Extract<RunAuthority, { readonly kind: "owner_schedule" }>,
  facts: AppOwnerScheduleFacts,
): ScheduleSpecFacts | null => {
  const spec = specFactsOf(facts, origin.scheduleFn)

  if (spec === null) return null

  if (spec.codeDigest !== origin.codeDigest || spec.epoch !== origin.epoch) return null

  return spec
}

/**
 * Verify and mint `owner_schedule` authority for a live cron tick.
 * Returns `{ ok: false, reason }` if the grant is missing, paused, or stale (fail closed).
 */
export const resolveOwnerScheduleRun: (args: {
  readonly appId: string
  readonly workspace: WorkspaceId | undefined
  readonly versions: Versions
  readonly kv: Runtime.DurableObjectStorage["kv"]
  readonly fn: string
}) => Effect.Effect<
  | { readonly ok: true; readonly authority: RunAuthority }
  | { readonly ok: false; readonly reason: string },
  never,
  Runtime.HoldingTurn
> = Effect.fnUntraced(function* (args) {
  if (args.workspace === undefined)
    return { ok: false as const, reason: "app has no workspace configured" }

  const facts = yield* ownerScheduleFactsOf(args.versions, args.kv)
  const spec = specFactsOf(facts, args.fn)

  if (spec === null)
    return { ok: false as const, reason: `owner schedule "${args.fn}" is not active on live` }

  const checked = yield* workspaceStub(args.workspace).checkOwnerScheduleGrant({
    appId: args.appId,
    scheduleFn: args.fn,
    facts: spec,
  })

  if (!checked.ok) return { ok: false as const, reason: checked.reason }

  const authority: RunAuthority = {
    kind: "owner_schedule",
    ownerPersonId: checked.ownerPersonId,
    ownerEmail: checked.ownerEmail,
    scheduleFn: args.fn,
    codeDigest: spec.codeDigest,
    epoch: spec.epoch,
  }

  return { ok: true as const, authority }
})

/** Re-verify a pending `ctx.later` job carrying `owner_schedule` lineage before executing it. */
export const verifyOwnerScheduleLater: (args: {
  readonly appId: string
  readonly env: string | undefined
  readonly workspace: WorkspaceId | undefined
  readonly versions: Versions
  readonly kv: Runtime.DurableObjectStorage["kv"]
  readonly origin: Extract<RunAuthority, { readonly kind: "owner_schedule" }>
}) => Effect.Effect<
  { readonly ok: true } | { readonly ok: false; readonly reason: string },
  never,
  Runtime.HoldingTurn
> = Effect.fnUntraced(function* (args) {
  if (args.env !== undefined)
    return { ok: false as const, reason: "owner-schedule later cannot run in a preview" }

  if (args.workspace === undefined)
    return { ok: false as const, reason: "app has no workspace configured" }

  const facts = yield* ownerScheduleFactsOf(args.versions, args.kv)
  const spec = isMatchingOwnerScheduleLater(args.origin, facts)

  if (spec === null)
    return { ok: false as const, reason: "live app code or secrets changed since later was booked" }

  const checked = yield* workspaceStub(args.workspace).checkOwnerScheduleGrant({
    appId: args.appId,
    scheduleFn: args.origin.scheduleFn,
    facts: spec,
  })

  if (!checked.ok) return { ok: false as const, reason: checked.reason }

  if (checked.ownerPersonId !== args.origin.ownerPersonId)
    return { ok: false as const, reason: "app owner changed since later was booked" }

  return { ok: true as const }
})
