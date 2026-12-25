import type { DurableObjectStorage } from "@openbelt/runtime"
import { blobLimits, dataLimits } from "@openbelt/runtime/data-limits"
import { type AppLimitEntry, AppLimitsOverride, type AppLimitsView } from "@openbelt/model"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const MB = 1024 * 1024

const LIMITS_KEY = "limits"

const decodeStored = Schema.decodeUnknownOption(AppLimitsOverride)

type MutableOverrides = {
  versionsMb?: number
  maxFileMb?: number
  dataMb?: number
  inlineMb?: number
}

type StoredOverrides = Readonly<MutableOverrides>

const stripNulls = (raw: AppLimitsOverride): StoredOverrides => {
  const out: MutableOverrides = {}

  if (raw.versionsMb !== undefined && raw.versionsMb !== null) out.versionsMb = raw.versionsMb

  if (raw.maxFileMb !== undefined && raw.maxFileMb !== null) out.maxFileMb = raw.maxFileMb

  if (raw.dataMb !== undefined && raw.dataMb !== null) out.dataMb = raw.dataMb

  if (raw.inlineMb !== undefined && raw.inlineMb !== null) out.inlineMb = raw.inlineMb

  return out
}

const entryOf = (overrideMb: number | undefined, fallbackBytes: number): AppLimitEntry =>
  overrideMb === undefined
    ? { bytes: fallbackBytes, source: "default" }
    : { bytes: Math.round(overrideMb * MB), source: "override" }

export const openAppLimits = (storage: DurableObjectStorage) => {
  const { kv } = storage

  const stored = (): StoredOverrides => {
    const raw = kv.get(LIMITS_KEY)

    if (raw === undefined) return {}

    const decoded = decodeStored(raw)

    return Option.isSome(decoded) ? stripNulls(decoded.value) : {}
  }

  const effective = (): AppLimitsView => {
    const cur = stored()

    return {
      versions: entryOf(cur.versionsMb, dataLimits.versions),
      maxFile: entryOf(cur.maxFileMb, blobLimits.maxFile),
      data: entryOf(cur.dataMb, dataLimits.app),
      inline: entryOf(cur.inlineMb, blobLimits.inlineApp),
    }
  }

  const set = (patch: AppLimitsOverride): AppLimitsView => {
    const cur = stored()

    const next: MutableOverrides = { ...cur }

    if (patch.versionsMb === null) delete next.versionsMb
    else if (patch.versionsMb !== undefined) next.versionsMb = patch.versionsMb

    if (patch.maxFileMb === null) delete next.maxFileMb
    else if (patch.maxFileMb !== undefined) next.maxFileMb = patch.maxFileMb

    if (patch.dataMb === null) delete next.dataMb
    else if (patch.dataMb !== undefined) next.dataMb = patch.dataMb

    if (patch.inlineMb === null) delete next.inlineMb
    else if (patch.inlineMb !== undefined) next.inlineMb = patch.inlineMb

    if (Object.keys(next).length === 0) kv.delete(LIMITS_KEY)
    else kv.put(LIMITS_KEY, next)

    return effective()
  }

  const clear = (): AppLimitsView => {
    kv.delete(LIMITS_KEY)

    return effective()
  }

  return {
    effective,
    versions: () => effective().versions,
    maxFile: () => effective().maxFile,
    data: () => effective().data,
    inline: () => effective().inline,
    set,
    clear,
  }
}

export type AppLimits = ReturnType<typeof openAppLimits>
