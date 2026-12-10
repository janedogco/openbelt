// SQLite database and retained deploy-version quotas plus cached disk-space checks for Durable Object turns.
import { statfs } from "node:fs/promises"
import { join } from "node:path"
import { hostNamespace } from "./actor.ts"
import { wallNow } from "./clock.ts"
import { input } from "./events.ts"
import { dataDir } from "./localdb.ts"

const MB = 1024 * 1024

const mb = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback)

  if (!Number.isFinite(value) || value < 0)
    throw new Error(
      `the setting ${name}=${process.env[name] ?? ""} isn't one OpenBelt can use: a number of megabytes`,
    )

  return Math.round(value * MB)
}

export const dataLimits = {
  app: mb("OPENBELT_DATA_APP_MB", 1024),
  versions: mb("OPENBELT_VERSIONS_APP_MB", 256),
  workspace: mb("OPENBELT_DATA_WORKSPACE_MB", 10 * 1024),
  floor: mb("OPENBELT_DATA_DISK_FLOOR_MB", 1024),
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
