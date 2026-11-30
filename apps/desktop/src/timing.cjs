// Where an install's time goes: the host's `install.timing` events (debug.cjs installTiming) drawn as a waterfall, newest
// last. Plain Node, reads <configDir>/logs/host.jsonl, so it works with the host down. Usage:
//   node desktop/src/timing.cjs [count=3] [--json]      (bun run desktop:timing)
// Steps, in order: start (the host heard of it), turn (its turn after other sheets), metadata (desktop.json and icon fetched),
// sheet_window, sheet_loaded, sheet_painted, sheet_shown, decision (the person), shim_built, finished, app_window_shown.
const fs = require("node:fs")

const path = require("node:path")

const { resolveConfigDir } = require("./grants.cjs")

/**
 * @typedef {{
 *   id: string
 *   t: string
 *   app: string
 *   from: string
 *   marks: Record<string, number>
 *   notes?: Record<string, string>
 * }} TimingEvent
 */

const args = process.argv.slice(2)

const json = args.includes("--json")

const count = Number(args.find((a) => /^\d+$/.test(a)) ?? 3)

const file = path.join(resolveConfigDir(), "logs", "host.jsonl")

/** @param {string} text */
const out = (text) => process.stdout.write(`${text}\n`)

/**
 * @param {string} line
 * @returns {Array<TimingEvent>}
 */
const parse = (line) => {
  try {
    /** @type {TimingEvent} */
    const parsed = JSON.parse(line)

    return [parsed]
  } catch {
    return []
  }
}

const lines = [`${file}.1`, file]
  .filter((f) => fs.existsSync(f))
  .flatMap((f) => fs.readFileSync(f, "utf8").split("\n"))
  .flatMap((l) => (l.includes('"install.timing"') ? parse(l) : []))

// Merge reports per install id so the final entry has every mark through app_window_shown.
/** @type {Map<string, TimingEvent>} */
const byInstall = new Map()

for (const e of lines) {
  const prev = byInstall.get(e.id)

  if (!prev) {
    byInstall.set(e.id, { ...e, marks: { ...e.marks }, notes: { ...e.notes } })
  } else {
    byInstall.set(e.id, {
      ...prev,
      ...e,
      marks: { ...prev.marks, ...e.marks },
      notes: { ...prev.notes, ...e.notes },
    })
  }
}

const installs = [...byInstall.values()].slice(-count)

if (json) {
  out(JSON.stringify(installs, null, 2))
  process.exit(0)
}

if (installs.length === 0) {
  out(`No install timings yet in ${file}. Install an app, then run this again.`)
  process.exit(0)
}

const WIDTH = 40

for (const e of installs) {
  const steps = Object.entries(e.marks).toSorted((a, b) => a[1] - b[1])
  // The person's own time (deciding on the sheet) isn't the host's: the bar scale stops at the sheet.
  const lastStep = steps.at(-1)
  const sheetEnd = e.marks.sheet_shown ?? (lastStep ? lastStep[1] : 1)
  const scale = Math.max(1, sheetEnd)
  let prev = 0

  /** @type {{ step: string; gap: number } | null} */
  let worst = null

  out(`\n${e.t}  ${e.app}  (ms since ${e.from === "click" ? "the click" : "the host heard of it"})`)

  for (const [step, at] of steps) {
    const gap = at - prev
    const note = e.notes?.[step] === undefined ? "" : `  ${JSON.stringify(e.notes[step])}`
    const human = step === "decision"

    const bar = human
      ? "  (the person)"
      : `  ${"█".repeat(Math.max(0, Math.round((Math.min(at, scale) / scale) * WIDTH)))}`

    out(`  ${step.padEnd(18)} ${String(at).padStart(6)}  +${String(gap).padStart(5)}${bar}${note}`)

    if (!human && at <= sheetEnd && (!worst || gap > worst.gap)) worst = { step, gap }

    prev = at
  }

  if (worst) out(`  slowest step before the sheet: ${worst.step} (+${worst.gap} ms)`)

  if (e.marks.decision != null && e.marks.app_window_shown != null) {
    out(
      `  Allow -> app window shown: +${Math.max(0, e.marks.app_window_shown - e.marks.decision)} ms`,
    )
  }
}
