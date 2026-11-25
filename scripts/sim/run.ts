// Run seeds of the deterministic simulation (sim.ts) against the runtime code in this checkout, one after another in this process.
//
//   bun scripts/sim/run.ts --seed 12                 one seed, its whole trace on stderr (a failing seed explains itself)
//   bun scripts/sim/run.ts --from 0 --count 500      seeds 0..499
//   bun scripts/sim/run.ts --seconds 60              as many seeds as fit in 60 s of wall time, from --from (default: random)
//   bun scripts/sim/run.ts --seeds-file scripts/sim/seeds.txt   the regression seeds (one per line, # comments)
//   options: --twice      run each seed twice and compare trace hashes (determinism)
//            --hashes     print every seed's trace hash (compare across processes and orders)
//            --profile    prod (default) | branch-writes | write-after-timeout
//            --trace-out  file for the first failing seed's trace and report
//
// Stops at the first failure: a stuck run leaves the runtime's module state stuck too, so the next seed needs a fresh process
// (fleet.ts starts one and goes on). Prints one JSON line. Exit 0: every seed passed; 1: a seed failed; 2: a run wasn't deterministic.
import { readFileSync, writeFileSync } from "node:fs"
import { realNow, realSeed } from "./loop.ts"
import { runSeed, stats, type Profile } from "./sim.ts"
import { exitWithParent } from "../../packages/platform/src/runtime/lifeline.ts"

exitWithParent()

const args = process.argv.slice(2)

const flag = (name: string) => args.includes(`--${name}`)

const value = (name: string) => {
  const i = args.indexOf(`--${name}`)

  return i >= 0 ? args[i + 1] : undefined
}

const profile = (value("profile") ?? "prod") as Profile

const single = value("seed")

const file = value("seeds-file")

const seconds = value("seconds")

const traceOut = value("trace-out")

const from = Number(value("from") ?? (seconds === undefined ? "0" : String(realSeed())))

const count = Number(value("count") ?? "100")

/** A seeds file: one seed per line, or a range `a..b` (both included); `#` starts a comment. */
const listed = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim())
    .filter((line) => line !== "")
    .flatMap((line) => {
      const [a, b] = line.split("..").map(Number)
      return b === undefined
        ? [a ?? 0]
        : Array.from({ length: b - (a ?? 0) + 1 }, (_, i) => (a ?? 0) + i)
    })

const seeds: Iterable<number> =
  single !== undefined
    ? [Number(single)]
    : file !== undefined
      ? listed(readFileSync(file, "utf8"))
      : seconds !== undefined
        ? (function* () {
            for (let s = from; ; s++) yield s
          })()
        : Array.from({ length: count }, (_, i) => from + i)

const deadline =
  seconds === undefined ? Number.POSITIVE_INFINITY : realNow() + Number(seconds) * 1000

const began = realNow()

const hashes: Record<number, string> = {}

let runs = 0

let tasks = 0

let virtualMs = 0

let activeMs = 0
const failedRequests: Record<string, number> = {}

let failure:
  | {
      seed: number
      kind: string
      detail: string
      wallMsToFind: number
      seedsToFind: number
      hash: string
    }
  | undefined

let nondeterministic: { seed: number; a: string; b: string } | undefined

for (const seed of seeds) {
  if (realNow() > deadline) break
  // oxlint-disable-next-line no-await-in-loop -- one seed after another: the simulation is one loop
  const result = await runSeed(seed, { profile })
  runs++
  tasks += result.tasks
  virtualMs += result.virtualMs
  activeMs += result.activeMs
  for (const [why, n] of Object.entries(result.failedRequests))
    failedRequests[why] = (failedRequests[why] ?? 0) + n
  hashes[seed] = result.hash

  if (flag("twice") && result.ok) {
    // oxlint-disable-next-line no-await-in-loop -- the same seed again, to compare
    const again = await runSeed(seed, { profile })

    if (again.hash !== result.hash) {
      const at = result.trace.findIndex((line, i) => line !== again.trace[i])
      nondeterministic = { seed, a: result.hash, b: again.hash }
      console.error(
        `seed ${seed} isn't deterministic: line ${at} differs:\n  ${result.trace[at]}\n  ${again.trace[at]}`,
      )
      break
    }
  }

  if (single !== undefined) console.error(result.trace.join("\n"))

  if (!result.ok) {
    const told = [
      ...(single === undefined ? result.trace : []),
      "",
      result.report ?? "",
      "",
      `FAIL seed ${seed} (${result.failure?.kind}): ${result.failure?.detail}`,
      `replay: bun scripts/sim/run.ts --seed ${seed}${profile === "prod" ? "" : ` --profile ${profile}`}`,
    ].join("\n")

    console.error(told)

    if (traceOut !== undefined) writeFileSync(traceOut, `${result.trace.join("\n")}\n${told}\n`)
    failure = {
      seed,
      kind: result.failure?.kind ?? "?",
      detail: result.failure?.detail ?? "",
      wallMsToFind: Math.round(realNow() - began),
      seedsToFind: runs,
      hash: result.hash,
    }
    break
  }
}

const wall = (realNow() - began) / 1000

console.log(
  JSON.stringify({
    runs,
    lastSeed: runs === 0 ? null : Number(Object.keys(hashes).at(-1)),
    failure: failure ?? null,
    nondeterministic: nondeterministic ?? null,
    wallMs: Math.round(wall * 1000),
    seedsPerSecond: Number((runs / wall).toFixed(1)),
    tasksPerSecond: Math.round(tasks / wall),
    virtualHoursPerSecond: Number((virtualMs / 3_600_000 / wall).toFixed(3)),
    activeVirtualHoursPerSecond: Number((activeMs / 3_600_000 / wall).toFixed(4)),
    failedRequests,
    stats,
    ...(flag("hashes") ? { hashes } : {}),
  }),
)

process.exit(nondeterministic !== undefined ? 2 : failure !== undefined ? 1 : 0)
