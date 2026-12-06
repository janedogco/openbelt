#!/usr/bin/env node
// Audit OpenBelt Desktop's local Studio runs (provider, model, auth source, tools, tokens, cost, timing, UI routing).
// Plain Node, reads <configDir>/logs/studio.jsonl so it works with the host up or down. Usage:
//   node apps/desktop/src/studio-log.cjs [count=50] [--tail|-f] [--json]   (bun run desktop:studio-log)
const fs = require("node:fs")

const path = require("node:path")

const { formatEventLine } = require("./debug.cjs")

const { resolveConfigDir } = require("./grants.cjs")

const args = process.argv.slice(2)

const json = args.includes("--json")

const tail = args.includes("--tail") || args.includes("-f")

const countArg = args.find((a) => /^\d+$/.test(a))

const count = countArg ? Math.max(1, Number(countArg)) : 50

const file = path.join(resolveConfigDir(), "logs", "studio.jsonl")

/** @param {string} line */
function printLine(line) {
  const trimmed = line.trim()

  if (!trimmed) return

  if (json) {
    process.stdout.write(`${trimmed}\n`)

    return
  }

  try {
    /** @type {Record<string, unknown>} */
    const parsed = JSON.parse(trimmed)
    process.stdout.write(`${formatEventLine(parsed, "studio")}\n`)
  } catch {
    process.stdout.write(`${trimmed}\n`)
  }
}

/** @returns {Array<string>} */
function readExistingLines() {
  return [`${file}.1`, file]
    .filter((f) => fs.existsSync(f))
    .flatMap((f) => fs.readFileSync(f, "utf8").split("\n"))
    .filter((l) => l.trim() !== "")
}

const existing = readExistingLines()

if (existing.length === 0 && !tail) {
  process.stderr.write(`No Studio log entries yet at ${file}\n`)
  process.exit(0)
}

for (const line of existing.slice(-count)) {
  printLine(line)
}

if (tail) {
  let offset = fs.existsSync(file) ? fs.statSync(file).size : 0
  let partial = ""

  if (!json) {
    process.stderr.write(`Watching ${file} (Ctrl+C to stop)...\n`)
  }

  const poll = () => {
    try {
      const stat = fs.statSync(file, { throwIfNoEntry: false })

      if (!stat) return

      if (stat.size < offset) {
        offset = 0
        partial = ""
      }

      if (stat.size === offset) return

      const len = stat.size - offset
      const buf = Buffer.alloc(len)
      const fd = fs.openSync(file, "r")

      try {
        fs.readSync(fd, buf, 0, len, offset)
      } finally {
        fs.closeSync(fd)
      }

      offset = stat.size
      partial += buf.toString("utf8")
      let nl = partial.indexOf("\n")

      while (nl >= 0) {
        printLine(partial.slice(0, nl))
        partial = partial.slice(nl + 1)
        nl = partial.indexOf("\n")
      }
    } catch {}
  }

  const timer = setInterval(poll, 250)

  process.on("SIGINT", () => {
    clearInterval(timer)
    process.exit(0)
  })
}
