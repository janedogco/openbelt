// Run the simulation on many cores for a while: what a nightly job runs. Each worker is a process (run.ts) on its own range of
// seeds; a worker that finds a failing seed saves its trace and a fresh one goes on from the next seed (a stuck run leaves its
// process's runtime stuck too).
//
//   bun scripts/sim/fleet.ts --workers 8 --minutes 30 [--profile prod] [--out .verify/sim] [--base 0]
//
// Writes <out>/fleet.json (runs, seeds/s, every failure) and <out>/seed-<n>.txt (each failing seed's trace and report), and
// appends each failing seed to <out>/failing-seeds.txt in scripts/sim/seeds.txt's format: once fixed, it goes in seeds.txt and
// `bun run check` replays it forever. Exit 1 when a seed failed.
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join } from "node:path"

const args = process.argv.slice(2)
const value = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

const workers = Number(value("workers") ?? String(availableParallelism()))
const minutes = Number(value("minutes") ?? "1")
const profile = value("profile") ?? "prod"
const out = value("out") ?? join(import.meta.dir, "../../.verify/sim")
const base = Number(value("base") ?? String(Math.floor(Math.random() * 1e9)))
const SPAN = 100_000_000

mkdirSync(out, { recursive: true })

const deadline = performance.now() + minutes * 60_000
const commit = (
  await new Response(Bun.spawn(["git", "rev-parse", "--short", "HEAD"]).stdout).text()
).trim()

type Summary = {
  readonly runs: number
  readonly lastSeed: number | null
  readonly failure: { readonly seed: number; readonly kind: string; readonly detail: string } | null
  readonly tasksPerSecond: number
}

let runs = 0
let processes = 0
const failures: Array<{ seed: number; kind: string; detail: string; trace: string }> = []

const worker = async (k: number) => {
  let next = base + k * SPAN

  for (;;) {
    const left = (deadline - performance.now()) / 1000

    if (left < 1) return

    const traceOut = join(out, `worker-${k}.txt`)
    processes++
    const proc = Bun.spawn(
      [
        "bun",
        join(import.meta.dir, "run.ts"),
        "--from",
        String(next),
        "--seconds",
        left.toFixed(1),
        "--profile",
        profile,
        "--trace-out",
        traceOut,
      ],
      { stdin: "pipe", stdout: "pipe", stderr: "ignore" },
    )
    // oxlint-disable-next-line no-await-in-loop -- one process after another, per worker
    const text = await new Response(proc.stdout).text()
    // oxlint-disable-next-line no-await-in-loop -- its exit code
    await proc.exited
    const last = text.trim().split("\n").at(-1) ?? "{}"
    // SAFETY: run.ts prints one Summary as its last line.
    const summary = JSON.parse(last) as Summary

    runs += summary.runs

    if (summary.failure === null) return

    const { seed, kind, detail } = summary.failure
    const trace = join(out, `seed-${seed}.txt`)

    renameSync(traceOut, trace)
    failures.push({ seed, kind, detail: detail.split("\n")[0] ?? "", trace })
    appendFileSync(
      join(out, "failing-seeds.txt"),
      `${seed} # ${kind}: ${detail.split("\n")[0]} (profile ${profile}, ${commit})\n`,
    )
    console.error(`seed ${seed} failed (${kind}): ${detail.split("\n")[0]}`)
    next = seed + 1
  }
}

const began = performance.now()
await Promise.all(Array.from({ length: workers }, (_, k) => worker(k)))
const wall = (performance.now() - began) / 1000

const result = {
  commit,
  profile,
  workers,
  minutes,
  base,
  runs,
  processes,
  seedsPerSecond: Number((runs / wall).toFixed(1)),
  seedsPerMinute: Math.round((runs / wall) * 60),
  failures,
}

writeFileSync(join(out, "fleet.json"), `${JSON.stringify(result, null, 2)}\n`)
console.log(
  JSON.stringify({ ...result, failures: failures.length, firstFailures: failures.slice(0, 5) }),
)
process.exit(failures.length > 0 ? 1 : 0)
