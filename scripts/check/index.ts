import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, relative } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { cargoEnv, checkoutFlags } from "../lib/cargo.ts"
import { memoryJobs } from "../lib/memory.ts"
import { tidy } from "../lib/tidy.ts"

if (!Bun.semver.satisfies(Bun.version, ">=1.5.0") || process.argv.includes("--no-script")) {
  console.error(
    `check: Bun ${Bun.version} is too old; Bun 1.5.0+ is required for bun check/fmt/lint (update your PATH or run: bun upgrade)`,
  )
  process.exit(1)
}

const ROOT = join(import.meta.dir, "../..")

const LOGS = join(ROOT, ".verify", "logs")

const MAX_LINES = 40

type Stage = {
  readonly name: string
  readonly cmd: ReadonlyArray<string>
  readonly fix?: string
  /** Set for this stage only. */
  readonly env?: Readonly<Record<string, string>>
  /** Rough duration weight so the slowest stages start first when running concurrently. */
  readonly weight?: number
}

const STAGES: ReadonlyArray<Stage> = [
  {
    name: "secrets",
    cmd: ["bun", "scripts/check/secrets.ts"],
    fix: "take the key out of the working tree and every affected commit (rotate it if it was shared); a made-up fixture goes in .gitleaks.toml",
  },
  { name: "format", cmd: ["bun", "fmt", "--no-script", "--check"], fix: "bun run fix" },
  {
    name: "lint",
    cmd: ["bun", "lint", "--no-script", "--type-aware", "--format", "agent"],
    fix: "bun run fix (handles some; the rest are by hand)",
    weight: 5,
  },
  {
    name: "typecheck",
    cmd: ["bun", "check", "--no-script", "-b", "--force", "--no-pretty"],
    weight: 3,
  },
  { name: "guard", cmd: ["bun", "scripts/check/guard/index.ts"] },
  {
    name: "turns",
    cmd: ["bun", "scripts/proofs/turns.ts"],
    fix: "one of the kernel's promises broke (runtime/events.ts): its line says which and what it saw",
  },
  {
    name: "sqlite close parity",
    cmd: ["bun", "scripts/proofs/sqlite-close-parity.ts"],
    fix: "real localdb-worker.ts and scripts/proofs/sim/simdb.ts disagreed on closing an open transaction (runtime/sqlite-close.ts)",
  },
  {
    name: "output gate",
    cmd: ["bun", "scripts/proofs/output-gate.ts"],
    fix: "WebSocket frames or closes left before their SQLite transaction committed, or leaked after rollback/fence (runtime/socket.ts, sql.ts, actor-state.ts)",
  },
  {
    name: "backup restore",
    cmd: ["bun", "scripts/proofs/backup-restore.ts"],
    fix: "backUpAll WAL-watermark filtering, duplicate-batch dedup, or S3 GET retry on 503/truncated body broke (runtime/replicate.ts, backups.ts, localdb-worker.ts)",
  },
  {
    name: "journal retention",
    cmd: ["bun", "scripts/proofs/journal-retention.ts"],
    fix: "journal sweep age-deleted a live open segment, failed to age out a closed one, or ignored OPENBELT_JOURNAL_CAP_MB (runtime/journal-sweep.ts, journal-writer.ts, journal-segment.ts)",
  },
  {
    name: "call-out order",
    cmd: ["bun", "scripts/proofs/callout-order.ts"],
    env: { OPENBELT_SANDBOX_TENANT_RUNS: "1" },
    fix: "a run's call outs reached the platform out of the order it made them (runtime/turns.ts callOut): every path to `f` must take the same steps, or wait behind the call out ahead",
  },
  {
    name: "turns model",
    cmd: ["bun", "scripts/proofs/turns-model/index.ts"],
    fix: "the turn table (runtime/turn.ts) broke an oracle: the trace it prints is the interleaving, step by step",
    weight: 2,
  },
  {
    name: "turns model mutants",
    cmd: ["bun", "scripts/proofs/turns-model/index.ts", "--mutants"],
    fix: "a seeded bug in scripts/proofs/turns-model/mutants.json went uncaught: an oracle or a configuration of scripts/proofs/turns-model/index.ts lost its teeth",
    weight: 2,
  },
  {
    name: "turns fuzz",
    cmd: ["bun", "scripts/proofs/turns-fuzz.ts"],
    fix: "rerun the seed it names: bun scripts/proofs/turns-fuzz.ts --seed <n>",
    weight: 3,
  },
  {
    name: "sim",
    cmd: ["bun", "scripts/proofs/sim/run.ts", "--seeds-file", "scripts/proofs/sim/seeds.txt"],
    fix: "replay the failing seed (its line says how): its trace and DIAGNOSIS say who holds which turn",
    weight: 5,
  },
  {
    name: "sim timeouts",
    cmd: [
      "bun",
      "scripts/proofs/sim/run.ts",
      "--profile",
      "write-after-timeout",
      "--from",
      "0",
      "--count",
      "300",
    ],
    fix: "an event went on without its turn after a timeout gave up on its wait: replay the seed it names (holdingTimeout, reclaimTurn)",
    weight: 7,
  },
  {
    name: "turnless rollback",
    cmd: ["bun", "scripts/proofs/turnless-rollback.ts", "--rounds", "2"],
    fix: "an event's writes were rolled back, or a watched aggregate went stale: its platform.log names any refused storage call (a fiber left running after its event, a live refresh): make that work an event of its own (ObjectState.ownEvent)",
    weight: 4,
  },
  {
    name: "mcp after end",
    cmd: ["bun", "scripts/proofs/mcp-after-end.ts"],
    fix: "an MCP reply was still being made after its request's event ended (its storage calls were refused: platform.log's turns: lines say where): make the reply whole inside the event (mcp.ts handle)",
    weight: 6,
  },
  {
    name: "turns ops",
    cmd: ["bun", "scripts/proofs/turns-ops.ts"],
    fix: "an ops lever prod's alerts or the stuck-workspace runbook rely on stopped working (turns: lines, openbelt_turn_violations_total, /_ops/turns, /_ops/inflight, drive turns, drive turns release, drive snapshot, /_ops/actors/sleep): its line says which, its evidence folder what it saw",
    weight: 16,
  },
  {
    name: "grafana",
    cmd: ["bun", "scripts/ops/grafana/index.ts", "check"],
    fix: "bun run grafana build",
  },
  {
    name: "cli format",
    cmd: ["cargo", "fmt", "--manifest-path", "apps/cli/Cargo.toml", "--check"],
    fix: "cargo fmt --manifest-path apps/cli/Cargo.toml",
  },
  {
    name: "cli lint",
    cmd: [
      "cargo",
      "clippy",
      "--manifest-path",
      "apps/cli/Cargo.toml",
      "--quiet",
      "--",
      "-D",
      "warnings",
      ...checkoutFlags(ROOT),
    ],
  },
  {
    name: "brand",
    cmd: ["bun", "scripts/assets/brand/index.ts", "check"],
    fix: "bun run brand sync (brand/AGENTS.md)",
    weight: 6,
  },
  {
    name: "architecture",
    cmd: ["bun", "x", "fallow", "architecture"],
    fix: "keep imports within the zone boundaries in .fallowrc.json (run `bunx fallow guard <file>` before editing to inspect allowed zones)",
  },
  {
    name: "deadcode",
    cmd: ["bun", "x", "fallow", "dead-code", "--quiet", "--fail-on-issues"],
    fix: "delete what's unused (see AGENTS.md: No dead code)",
  },
]

const clean = (output: string) => {
  const seen = new Set<string>()

  return stripVTControlCharacters(output)
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "" && !/\bWARN\b.*cache/i.test(line))
    .filter((line) => {
      if (seen.has(line)) return false

      seen.add(line)

      return true
    })
}

mkdirSync(LOGS, { recursive: true })

for (const line of tidy()) console.log(`check: ${line}`)

const active = STAGES.filter((stage) => {
  const script = stage.cmd[0] === "bun" ? stage.cmd[1] : undefined

  return !(script !== undefined && script.startsWith("scripts/") && !existsSync(join(ROOT, script)))
})

const envJobs = Number(process.env.OPENBELT_CHECK_JOBS)

const jobs =
  Number.isInteger(envJobs) && envJobs > 0
    ? envJobs
    : memoryJobs(Math.min(8, availableParallelism()), 1024)

const baseEnv = cargoEnv()

const runStage = async (stage: Stage) => {
  const started = Date.now()

  const proc = Bun.spawn([...stage.cmd], {
    cwd: ROOT,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...baseEnv, ...stage.env },
  })

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  const seconds = ((Date.now() - started) / 1000).toFixed(1)

  return { stage, exitCode, seconds, output: stdout + stderr }
}

const totalStarted = Date.now()

const queue = active.toSorted((a, b) => (b.weight ?? 1) - (a.weight ?? 1))

let failed = false

await Promise.all(
  Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    for (let stage = queue.shift(); stage !== undefined; stage = queue.shift()) {
      if (failed) return

      const res = await runStage(stage)

      if (res.exitCode === 0) {
        console.log(`✓ ${stage.name} (${res.seconds}s)`)
        continue
      }

      failed = true

      const log = join(LOGS, `${stage.name}.log`)
      const lines = clean(res.output)

      writeFileSync(log, res.output)
      console.log(`✗ ${stage.name} (exit ${res.exitCode}, ${res.seconds}s)`)
      console.log(lines.slice(0, MAX_LINES).join("\n"))

      if (lines.length > MAX_LINES) console.log(`… ${lines.length - MAX_LINES} more lines`)

      console.log(`full log: ${relative(ROOT, log)}`)

      if (stage.fix !== undefined) console.log(`fix: ${stage.fix}`)
    }
  }),
)

if (failed) process.exit(1)

console.log(
  `check: ${active.length} stages passed in ${((Date.now() - totalStarted) / 1000).toFixed(1)}s (${jobs} jobs)`,
)
