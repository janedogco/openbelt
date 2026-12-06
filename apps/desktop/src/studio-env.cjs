const { spawnSync } = require("node:child_process")

const fs = require("node:fs")

const os = require("node:os")

const path = require("node:path")

const EXTRA_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  path.join(os.homedir(), ".local", "bin"),
  path.join(os.homedir(), ".bun", "bin"),
  path.join(os.homedir(), ".cargo", "bin"),
  path.join(os.homedir(), ".local", "share", "mise", "shims"),
  path.join(os.homedir(), ".local", "share", "mise", "command-wrappers", "bin"),
]

/**
 * @param {ReadonlyArray<string | undefined>} segments
 * @returns {string}
 */
function mergePath(segments) {
  const seen = new Set()

  /** @type {Array<string>} */
  const out = []

  for (const seg of segments) {
    if (!seg) continue

    for (const part of seg.split(path.delimiter)) {
      const trimmed = part.trim()

      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push(trimmed)
    }
  }

  return out.join(path.delimiter)
}

/** @type {string | undefined} */
let cachedLoginPath

/**
 * Hydrate PATH from the user's login shell so a packaged macOS .app launched from
 * Finder/Spotlight still finds `claude`, `codex`, `mise`, Homebrew, etc.
 * @returns {string}
 */
function hydratePath() {
  if (cachedLoginPath !== undefined) return cachedLoginPath

  let shellPath = ""

  if (process.platform !== "win32") {
    const shell = process.env.SHELL || "/bin/bash"

    try {
      const sentinel = "__OB_PATH_START__"
      const end = "__OB_PATH_END__"

      const proc = spawnSync(shell, ["-lc", `printf '%s%s%s' '${sentinel}' "$PATH" '${end}'`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 4000,
      })

      if (proc.status === 0 && typeof proc.stdout === "string") {
        const startIdx = proc.stdout.indexOf(sentinel)
        const endIdx = proc.stdout.indexOf(end)

        if (startIdx >= 0 && endIdx > startIdx) {
          shellPath = proc.stdout.slice(startIdx + sentinel.length, endIdx)
        }
      }
    } catch {
      // Fall back to inherited PATH + standard directories below.
    }
  }

  cachedLoginPath = mergePath([process.env.PATH, shellPath, ...EXTRA_BIN_DIRS])

  return cachedLoginPath
}

/**
 * Build a clean environment for spawning local CLI agents from Electron.
 * Strips ELECTRON_RUN_AS_NODE and nested CLAUDE_CODE_* vars so the SDK spawns cleanly.
 * @returns {Record<string, string>}
 */
function cleanAgentEnv() {
  /** @type {Record<string, string>} */
  const env = {}

  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue

    if (k === "ELECTRON_RUN_AS_NODE") continue

    if (k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_")) continue
    env[k] = v
  }

  env.PATH = hydratePath()

  return env
}

/**
 * @param {string} name
 * @param {Record<string, string>} env
 * @returns {string | null}
 */
function resolveExecutable(name, env) {
  const pathStr = env.PATH || ""

  for (const dir of pathStr.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, name)

    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate
      }
    } catch {}
  }

  return null
}

module.exports = { cleanAgentEnv, resolveExecutable }
