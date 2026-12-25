// SQLite database, retained deploy-version, and external blob tiering quotas plus cached disk-space checks for Durable Object turns.
import { statfs } from "node:fs/promises"
import { join } from "node:path"
import { hostNamespace } from "./actor.ts"
import { wallNow } from "./clock.ts"
import { input } from "./events.ts"
import { fileStoreSchemeFromEnv } from "./files.ts"
import { dataDir } from "./localdb.ts"

const KB = 1024

const MB = 1024 * 1024

const mb = (name: string, fallback: number) => {
  const raw = process.env[name]?.trim()
  const value = Number(raw === undefined || raw === "" ? fallback : raw)

  if (!Number.isFinite(value) || value < 0)
    throw new Error(
      `the setting ${name}=${process.env[name] ?? ""} isn't one OpenBelt can use: a number of megabytes`,
    )

  return Math.round(value * MB)
}

const positiveMb = (name: string, fallback: number) => {
  const raw = process.env[name]?.trim()
  const value = Number(raw === undefined || raw === "" ? fallback : raw)

  if (!Number.isFinite(value) || value <= 0)
    throw new Error(
      `the setting ${name}=${process.env[name] ?? ""} isn't one OpenBelt can use: a number of megabytes above 0`,
    )

  return Math.round(value * MB)
}

const kb = (name: string, fallback: number) => {
  const raw = process.env[name]?.trim()
  const value = Number(raw === undefined || raw === "" ? fallback : raw)

  if (!Number.isFinite(value) || value < 0)
    throw new Error(
      `the setting ${name}=${process.env[name] ?? ""} isn't one OpenBelt can use: a number of kilobytes`,
    )

  return Math.round(value * KB)
}

const hours = (name: string, fallback: number) => {
  const raw = process.env[name]?.trim()
  const value = Number(raw === undefined || raw === "" ? fallback : raw)

  if (!Number.isFinite(value) || value <= 0)
    throw new Error(
      `the setting ${name}=${process.env[name] ?? ""} isn't one OpenBelt can use: a number of hours above 0`,
    )

  return Math.round(value * 3_600_000)
}

const defaultVersionsMb = () => (fileStoreSchemeFromEnv() === "disk" ? 256 : 512)

export const dataLimits = {
  app: mb("OPENBELT_DATA_APP_MB", 1024),
  versions: mb("OPENBELT_VERSIONS_APP_MB", defaultVersionsMb()),
  workspace: mb("OPENBELT_DATA_WORKSPACE_MB", 10 * 1024),
  floor: mb("OPENBELT_DATA_DISK_FLOOR_MB", 1024),
}

export const blobLimits = {
  maxFile: positiveMb("OPENBELT_MAX_FILE_MB", 10),
  spillBytes: kb("OPENBELT_BLOB_SPILL_KB", 64),
  inlineApp: mb("OPENBELT_BLOB_INLINE_APP_MB", 16),
  cacheBytes: mb("OPENBELT_BLOB_CACHE_MB", 4096),
  gcMs: hours("OPENBELT_BLOB_GC_HOURS", 24),
}

let dataFree: { readonly at: number; readonly bytes: number | undefined } = {
  at: 0,
  bytes: undefined,
}

const diskFreeNow = async (): Promise<number | undefined> => {
  if (wallNow() - dataFree.at < 1000) return dataFree.bytes

  const fs = await statfs(join(dataDir(), hostNamespace())).catch(() => undefined)

  dataFree = { at: wallNow(), bytes: fs === undefined ? undefined : fs.bavail * fs.bsize }

  return dataFree.bytes
}

export const dataDiskFree = async (): Promise<number | undefined> => {
  const bytes = await diskFreeNow()
  // The machine's disk, read in an object's turn: an input a replay answers as the recorded turn saw it (-1: unknown).
  const seen = input("data-disk-free", bytes ?? -1)

  return seen < 0 ? undefined : seen
}
