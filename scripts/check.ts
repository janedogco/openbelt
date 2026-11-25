import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { cargoEnv, checkoutFlags } from "./cargo.ts"
import { tidy } from "./tidy.ts"

const ROOT = join(import.meta.dir, "..")

const LOGS = join(ROOT, ".verify", "logs")

const MAX_LINES = 40

type Stage = {
  readonly name: string
  readonly cmd: ReadonlyArray<string>
  readonly fix?: string
  /** Set for this stage only. */
  readonly env?: Readonly<Record<string, string>>
}

const STAGES: ReadonlyArray<Stage> = [
  {
    name: "secrets",
    cmd: ["bun", "scripts/secrets.ts"],
    fix: "take the key out of the working tree and every affected commit (rotate it if it was shared); a made-up fixture goes in .gitleaks.toml",
  },
  { name: "format", cmd: ["bun", "x", "oxfmt", "--check"], fix: "bun run fix" },
  {
    name: "lint",
    cmd: ["bun", "x", "oxlint", "--type-aware", "--format", "agent"],
    fix: "bun run fix (handles some; the rest are by hand)",
  },
  { name: "typecheck", cmd: ["bun", "x", "tsc", "-b", "--force", "--pretty", "false"] },
  { name: "guard", cmd: ["bun", "scripts/guard.ts"] },
  {
    name: "turns",
    cmd: ["bun", "scripts/turns.ts"],
    fix: "one of the kernel's promises broke (runtime/events.ts): its line says which and what it saw",
  },
  {
    name: "sqlite close parity",
    cmd: ["bun", "scripts/sqlite-close-parity.ts"],
    fix: "real localdb-worker.ts and scripts/sim/simdb.ts disagreed on closing an open transaction (runtime/sqlite-close.ts)",
  },
  {
    name: "journal retention",
    cmd: ["bun", "scripts/journal-retention.ts"],
    fix: "journal sweep age-deleted a live open segment, failed to age out a closed one, or ignored OPENBELT_JOURNAL_CAP_MB (runtime/journal-sweep.ts, journal-writer.ts, journal-segment.ts)",
  },
  {
    name: "call-out order",
    cmd: ["bun", "scripts/callout-order.ts"],
    env: { OPENBELT_SANDBOX_TENANT_RUNS: "1" },
    fix: "a run's call outs reached the platform out of the order it made them (runtime/turns.ts callOut): every path to `f` must take the same steps, or wait behind the call out ahead",
  },
  {
    name: "turns model",
    cmd: ["bun", "scripts/turns-model.ts"],
    fix: "the turn table (runtime/turn.ts) broke an oracle: the trace it prints is the interleaving, step by step",
  },
  {
    name: "turns model mutants",
    cmd: ["bun", "scripts/turns-model.ts", "--mutants"],
    fix: "a seeded bug in scripts/turns-model-mutants.json went uncaught: an oracle or a configuration of scripts/turns-model.ts lost its teeth",
  },
  {
    name: "turns fuzz",
    cmd: ["bun", "scripts/turns-fuzz.ts"],
    fix: "rerun the seed it names: bun scripts/turns-fuzz.ts --seed <n>",
  },
  {
    name: "sim",
    cmd: ["bun", "scripts/sim/run.ts", "--seeds-file", "scripts/sim/seeds.txt"],
    fix: "replay the failing seed (its line says how): its trace and DIAGNOSIS say who holds which turn",
  },
  {
    name: "sim timeouts",
    cmd: [
      "bun",
      "scripts/sim/run.ts",
      "--profile",
      "write-after-timeout",
      "--from",
      "0",
      "--count",
      "300",
    ],
    fix: "an event went on without its turn after a timeout gave up on its wait: replay the seed it names (holdingTimeout, reclaimTurn)",
  },
  {
    name: "turnless rollback",
    cmd: ["bun", "scripts/turnless-rollback.ts", "--rounds", "2"],
    fix: "an event's writes were rolled back, or a watched aggregate went stale: its platform.log names any refused storage call (a fiber left running after its event, a live refresh): make that work an event of its own (ObjectState.ownEvent)",
  },
  {
    name: "mcp after end",
    cmd: ["bun", "scripts/mcp-after-end.ts"],
    fix: "an MCP reply was still being made after its request's event ended (its storage calls were refused: platform.log's turns: lines say where): make the reply whole inside the event (mcp.ts handle)",
  },
  {
    name: "turns ops",
    cmd: ["bun", "scripts/turns-ops.ts"],
    fix: "an ops lever prod's alerts or the stuck-workspace runbook rely on stopped working (turns: lines, openbelt_turn_violations_total, /_ops/turns, /_ops/inflight, drive turns, drive turns release, drive snapshot, /_ops/actors/sleep): its line says which, its evidence folder what it saw",
  },
  { name: "grafana", cmd: ["bun", "scripts/grafana.ts", "check"], fix: "bun run grafana build" },
  {
    name: "cli format",
    cmd: ["cargo", "fmt", "--manifest-path", "cli/Cargo.toml", "--check"],
    fix: "cargo fmt --manifest-path cli/Cargo.toml",
  },
  {
    name: "cli lint",
    cmd: [
      "cargo",
      "clippy",
      "--manifest-path",
      "cli/Cargo.toml",
      "--quiet",
      "--",
      "-D",
      "warnings",
      ...checkoutFlags(ROOT),
    ],
  },
  {
    name: "brand",
    cmd: ["bun", "scripts/brand.ts", "check"],
    fix: "bun run brand sync (brand/AGENTS.md)",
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

for (const stage of STAGES) {
  const script = stage.cmd[0] === "bun" ? stage.cmd[1] : undefined

  if (script !== undefined && script.startsWith("scripts/") && !existsSync(join(ROOT, script)))
    continue

  const started = Date.now()

  const proc = Bun.spawnSync([...stage.cmd], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...cargoEnv(), ...stage.env },
  })

  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  const output = proc.stdout.toString() + proc.stderr.toString()

  if (proc.exitCode === 0) {
    console.log(`✓ ${stage.name} (${seconds}s)`)
    continue
  }

  const log = join(LOGS, `${stage.name}.log`)
  const lines = clean(output)

  writeFileSync(log, output)
  console.log(`✗ ${stage.name} (exit ${proc.exitCode}, ${seconds}s)`)
  console.log(lines.slice(0, MAX_LINES).join("\n"))

  if (lines.length > MAX_LINES) console.log(`… ${lines.length - MAX_LINES} more lines`)

  console.log(`full log: ${relative(ROOT, log)}`)

  if (stage.fix !== undefined) console.log(`fix: ${stage.fix}`)

  process.exit(1)
}
