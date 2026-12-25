import { readFileSync } from "node:fs"
import { freemem, totalmem } from "node:os"

// Reclaimable cache counts as available. Leave room for the desktop and other worktrees.
export const availableMiB = () => {
  if (process.platform === "linux") {
    const match = /MemAvailable:\s+(\d+) kB/.exec(readFileSync("/proc/meminfo", "utf8"))

    if (match) return Number(match[1]) / 1024
  }

  if (process.platform === "darwin") {
    const result = Bun.spawnSync(["/usr/bin/memory_pressure", "-Q"], { stderr: "ignore" })
    const match = /free percentage: (\d+)%/.exec(result.stdout.toString())

    if (match) return ((Number(match[1]) / 100) * totalmem()) / 2 ** 20
  }

  return freemem() / 2 ** 20
}

export const memoryJobs = (max: number, workerMiB: number) =>
  Math.max(1, Math.min(max, Math.floor((availableMiB() - 2048) / workerMiB)))
