/**
 * Read-only scanner for MCP servers configured in local coding agents (Claude Code, Codex,
 * Cursor, OpenCode, Windsurf, Antigravity). Never writes to any agent config and never returns
 * literal secret values (headers, bearer tokens, env values, a URL's password and query keys, a local
 * server's arguments) — only the key names left behind.
 */

const fs = require("node:fs")

const os = require("node:os")

const path = require("node:path")

/**
 * @typedef {{ id: string; name: string; project?: string }} AgentMcpSource
 * @typedef {{
 *   name: string
 *   transport: "http" | "stdio" | "sse"
 *   url?: string
 *   command?: string
 *   secretsStripped: string[]
 *   disabled: boolean
 *   sources: AgentMcpSource[]
 * }} DiscoveredAgentMcpServer
 */

const PLAIN_ENV_REFERENCE = /^(?:(?:Bearer|Basic|Token) )?\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}$/

/** @type {Readonly<Record<"http" | "sse" | "stdio", number>>} */
const TRANSPORT_RANK = { http: 0, sse: 1, stdio: 2 }

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function stringOf(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

/**
 * Strip `//` line comments, `/* ... *\/` block comments, and trailing commas so JSONC parses cleanly.
 * @param {string} raw
 * @returns {string}
 */
function stripJsonc(raw) {
  const input = raw.startsWith("\uFEFF") ? raw.slice(1) : raw
  let out = ""
  let inString = false
  let escaped = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? ""
    const next = input[i + 1] ?? ""

    if (inString) {
      out += ch

      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }

      continue
    }

    if (ch === '"') {
      inString = true
      out += ch
      continue
    }

    if (ch === "/" && next === "/") {
      while (i < input.length && input[i] !== "\n") i++
      out += "\n"
      continue
    }

    if (ch === "/" && next === "*") {
      i += 2

      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i++
      i++
      continue
    }

    out += ch
  }

  return out.replace(/,\s*([}\]])/g, "$1")
}

/**
 * @param {string} raw
 * @returns {unknown}
 */
function parseJsonc(raw) {
  try {
    return JSON.parse(stripJsonc(raw))
  } catch {
    return null
  }
}

/**
 * Parse a basic TOML value (quoted string, boolean, string array, or inline table of strings).
 * @param {string} raw
 * @returns {unknown}
 */
function parseTomlValue(raw) {
  const trimmed = raw.trim()

  if (trimmed === "true") return true

  if (trimmed === "false") return false

  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return trimmed.slice(1, -1)
    }
  }

  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1)
  }

  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim()

    if (inner === "") return []

    /** @type {string[]} */
    const items = []
    let cur = ""
    let quote = ""
    let esc = false

    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i] ?? ""

      if (quote !== "") {
        cur += ch

        if (esc) esc = false
        else if (ch === "\\" && quote === '"') esc = true
        else if (ch === quote) quote = ""
      } else if (ch === '"' || ch === "'") {
        quote = ch
        cur += ch
      } else if (ch === ",") {
        const val = parseTomlValue(cur)

        if (typeof val === "string") items.push(val)
        cur = ""
      } else {
        cur += ch
      }
    }

    if (cur.trim() !== "") {
      const val = parseTomlValue(cur)

      if (typeof val === "string") items.push(val)
    }

    return items
  }

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const inner = trimmed.slice(1, -1).trim()
    /** @type {Record<string, unknown>} */
    const obj = {}

    if (inner === "") return obj

    /** @type {string[]} */
    const parts = []
    let cur = ""
    let quote = ""
    let esc = false

    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i] ?? ""

      if (quote !== "") {
        cur += ch

        if (esc) esc = false
        else if (ch === "\\" && quote === '"') esc = true
        else if (ch === quote) quote = ""
      } else if (ch === '"' || ch === "'") {
        quote = ch
        cur += ch
      } else if (ch === ",") {
        parts.push(cur)
        cur = ""
      } else {
        cur += ch
      }
    }

    if (cur.trim() !== "") parts.push(cur)

    for (const part of parts) {
      const eq = part.indexOf("=")

      if (eq === -1) continue
      const key = unquoteTomlKey(part.slice(0, eq).trim())

      if (key !== "") obj[key] = parseTomlValue(part.slice(eq + 1))
    }

    return obj
  }

  return trimmed
}

/**
 * Strip inline `# ...` comments outside quoted strings.
 * @param {string} line
 * @returns {string}
 */
function stripTomlComment(line) {
  let quote = ""
  let esc = false

  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? ""

    if (quote !== "") {
      if (esc) esc = false
      else if (ch === "\\" && quote === '"') esc = true
      else if (ch === quote) quote = ""
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === "#") {
      return line.slice(0, i)
    }
  }

  return line
}

/**
 * @param {string} raw
 * @returns {string}
 */
function unquoteTomlKey(raw) {
  const t = raw.trim()

  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1)
  }

  return t
}

/**
 * Split a TOML dotted header path like `mcp_servers."my-server".http_headers` into segments.
 * @param {string} header
 * @returns {string[]}
 */
function splitTomlPath(header) {
  /** @type {string[]} */
  const parts = []
  let cur = ""
  let quote = ""

  for (let i = 0; i < header.length; i++) {
    const ch = header[i] ?? ""

    if (quote !== "") {
      if (ch === quote) quote = ""
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ".") {
      parts.push(cur.trim())
      cur = ""
    } else {
      cur += ch
    }
  }

  if (cur.trim() !== "") parts.push(cur.trim())

  return parts.filter((p) => p !== "")
}

/**
 * Extract `[mcp_servers.<name>]` tables from Codex's `config.toml`.
 * @param {string} raw
 * @returns {Record<string, Record<string, unknown>>}
 */
function parseCodexTomlMcpServers(raw) {
  /** @type {Record<string, Record<string, unknown>>} */
  const servers = {}
  /** @type {string[]} */
  let section = []

  const text = raw.startsWith("\uFEFF") ? raw.slice(1) : raw

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim()

    if (line === "") continue

    if (line.startsWith("[") && line.endsWith("]") && !line.startsWith("[[")) {
      section = splitTomlPath(line.slice(1, -1))
      continue
    }

    if (section[0] !== "mcp_servers" || section.length < 2) continue

    const eq = line.indexOf("=")

    if (eq === -1) continue

    const serverName = section[1] ?? ""

    if (serverName === "") continue

    const key = unquoteTomlKey(line.slice(0, eq))

    if (key === "") continue

    const val = parseTomlValue(line.slice(eq + 1))

    if (!servers[serverName]) servers[serverName] = {}

    if (section.length === 2) {
      servers[serverName][key] = val
    } else if (section.length === 3) {
      const sub = section[2] ?? ""
      const existingSub = servers[serverName][sub]
      /** @type {Record<string, unknown>} */
      const subObj = isRecord(existingSub) ? existingSub : {}

      servers[serverName][sub] = subObj
      subObj[key] = val
    }
  }

  return servers
}

/**
 * Collect names of literal secret entries without ever copying their values.
 * @param {unknown} record
 * @param {string[]} stripped
 */
function collectStrippedSecrets(record, stripped) {
  if (!isRecord(record)) return

  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== "string" || value.trim() === "") continue

    if (PLAIN_ENV_REFERENCE.test(value.trim())) continue

    if (!stripped.includes(key)) stripped.push(key)
  }
}

/** A query parameter whose name says its value is a credential: api_key, apiKey, access_token, sig, auth. */
const SECRET_PARAM =
  /secret|token|passw|pwd|key$|authorization|credential|signature|^sig$|^(?:x-)?auth$|jwt|bearer|session/i

/** A value that is a credential by its shape, whatever its name: 32 or more characters with nothing a word or a path has. */
const OPAQUE_VALUE = /^[A-Za-z0-9+/_=.~-]{32,}$/

/**
 * An HTTP MCP server's URL as it may leave this machine: without a user or password, and without the query parameters that
 * carry a credential (by name or by shape; a ${VAR} reference is not one). What was taken out is named in `stripped`.
 * `null` for a URL that doesn't parse, which can't be shown to hold none.
 * @param {string} rawUrl
 * @param {string[]} stripped
 * @returns {string | null}
 */
function withoutUrlSecrets(rawUrl, stripped) {
  /** @type {URL} */
  let u

  try {
    u = new URL(rawUrl)
  } catch {
    return null
  }

  const before = stripped.length

  if (u.username !== "" || u.password !== "") {
    u.username = ""
    u.password = ""
    stripped.push("URL password")
  }

  /** @type {string[]} */
  const carrying = []

  for (const [name, value] of u.searchParams) {
    if (PLAIN_ENV_REFERENCE.test(value.trim())) continue

    if (SECRET_PARAM.test(name) || OPAQUE_VALUE.test(value)) carrying.push(name)
  }

  for (const name of carrying) {
    u.searchParams.delete(name)

    if (!stripped.includes(`?${name}`)) stripped.push(`?${name}`)
  }

  return stripped.length === before ? rawUrl : u.href
}

/**
 * A local server's whole command line, by its entry: what tells two local servers apart. Kept here and never returned, since
 * arguments carry credentials (--header "Authorization: Bearer ...", --api-key ...).
 * @type {WeakMap<object, string>}
 */
const commandLines = new WeakMap()

/**
 * Normalize an HTTP MCP URL for deduplication across agents.
 * @param {string} rawUrl
 * @returns {string}
 */
function normalizeUrl(rawUrl) {
  try {
    const u = new URL(rawUrl)
    u.hostname = u.hostname.toLowerCase()
    const cleanPath = u.pathname.replace(/\/+$/, "") || "/"

    return `${u.protocol}//${u.host}${cleanPath}${u.search}`
  } catch {
    return rawUrl.trim().replace(/\/+$/, "")
  }
}

/**
 * Exclude OpenBelt's own MCP entry so we never suggest importing OpenBelt into itself.
 * @param {string} name
 * @param {string | undefined} url
 * @param {string | undefined} command
 * @returns {boolean}
 */
function isOpenBeltSelf(name, url, command) {
  if (name.toLowerCase() === "openbelt") return true

  if (command !== undefined && /(?:^|\/|\\)openbelt(?:\.exe)?\s+mcp\b/i.test(command)) return true

  if (url !== undefined) {
    try {
      const host = new URL(url).hostname.toLowerCase()

      if (
        host === "openbelt.com" ||
        host.endsWith(".openbelt.com") ||
        host.endsWith(".openbelt.app")
      ) {
        return true
      }
    } catch {}
  }

  return false
}

/**
 * Parse one JSON/TOML MCP server object into a normalized discovered entry.
 * @param {string} name
 * @param {unknown} entry
 * @param {AgentMcpSource} source
 * @returns {DiscoveredAgentMcpServer | null}
 */
function parseServerEntry(name, entry, source) {
  if (!isRecord(entry)) return null

  const disabled = entry.disabled === true || entry.enabled === false
  /** @type {string[]} */
  const secretsStripped = []

  const rawUrl = stringOf(entry.url) ?? stringOf(entry.serverUrl) ?? stringOf(entry.httpUrl)

  if (rawUrl !== undefined) {
    if (!/^https?:\/\//i.test(rawUrl)) return null

    const url = withoutUrlSecrets(rawUrl, secretsStripped)

    if (url === null) return null

    if (isOpenBeltSelf(name, url, undefined)) return null

    collectStrippedSecrets(entry.headers, secretsStripped)
    collectStrippedSecrets(entry.http_headers, secretsStripped)

    if (stringOf(entry.bearer_token) !== undefined && !secretsStripped.includes("Authorization")) {
      secretsStripped.push("Authorization")
    }

    const transport = entry.type === "sse" ? "sse" : "http"

    return {
      name,
      transport,
      url,
      secretsStripped,
      disabled,
      sources: [source],
    }
  }

  const rawCommand = entry.command
  /** @type {string[]} */
  let parts = []

  if (typeof rawCommand === "string" && rawCommand.trim() !== "") {
    const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === "string") : []

    parts = [rawCommand.trim(), ...args]
  } else if (Array.isArray(rawCommand)) {
    parts = rawCommand.filter((a) => typeof a === "string" && a.trim() !== "")
  }

  const [program] = parts

  if (program === undefined) return null

  const commandLine = parts.join(" ")

  if (isOpenBeltSelf(name, undefined, commandLine)) return null

  collectStrippedSecrets(entry.env, secretsStripped)
  collectStrippedSecrets(entry.environment, secretsStripped)

  // Only the program is returned: a local server isn't imported, and its arguments are where its credentials are.
  /** @type {DiscoveredAgentMcpServer} */
  const found = {
    name,
    transport: "stdio",
    command: program,
    secretsStripped,
    disabled,
    sources: [source],
  }

  commandLines.set(found, commandLine)

  return found
}

/**
 * @param {string} filePath
 * @returns {string | null}
 */
function readTextIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null
    const stat = fs.statSync(filePath)

    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null

    return fs.readFileSync(filePath, "utf8")
  } catch {
    return null
  }
}

/**
 * @param {Record<string, unknown>} map
 * @param {AgentMcpSource} source
 * @param {DiscoveredAgentMcpServer[]} out
 */
function collectMap(map, source, out) {
  for (const [name, entry] of Object.entries(map)) {
    const parsed = parseServerEntry(name, entry, source)

    if (parsed !== null) out.push(parsed)
  }
}

/**
 * Scan local coding agent config files for MCP servers (read-only, secrets stripped).
 * @param {{ homeDir?: string; env?: NodeJS.ProcessEnv }} [options]
 * @returns {DiscoveredAgentMcpServer[]}
 */
function scanAgentMcpServers(options) {
  const homeDir = options?.homeDir ?? os.homedir()
  const env = options?.env ?? process.env

  const xdgConfig =
    env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : path.join(homeDir, ".config")

  /** @type {DiscoveredAgentMcpServer[]} */
  const raw = []

  // 1. Claude Code (~/.claude.json or $CLAUDE_CONFIG_DIR/.claude.json)
  const claudeDir = env.CLAUDE_CONFIG_DIR?.trim() || homeDir
  const claudeText = readTextIfExists(path.join(claudeDir, ".claude.json"))

  if (claudeText !== null) {
    const doc = parseJsonc(claudeText)

    if (isRecord(doc)) {
      if (isRecord(doc.mcpServers)) {
        collectMap(doc.mcpServers, { id: "claude-code", name: "Claude Code" }, raw)
      }

      if (isRecord(doc.projects)) {
        for (const [folder, project] of Object.entries(doc.projects)) {
          if (isRecord(project) && isRecord(project.mcpServers)) {
            collectMap(
              project.mcpServers,
              { id: "claude-code", name: "Claude Code", project: path.basename(folder) || folder },
              raw,
            )
          }
        }
      }
    }
  }

  // 2. Codex (~/.codex/config.toml or $CODEX_HOME/config.toml)
  const codexDir = env.CODEX_HOME?.trim() || path.join(homeDir, ".codex")
  const codexText = readTextIfExists(path.join(codexDir, "config.toml"))

  if (codexText !== null) {
    collectMap(parseCodexTomlMcpServers(codexText), { id: "codex", name: "Codex" }, raw)
  }

  // 3. Cursor (~/.cursor/mcp.json)
  const cursorText = readTextIfExists(path.join(homeDir, ".cursor", "mcp.json"))

  if (cursorText !== null) {
    const doc = parseJsonc(cursorText)

    if (isRecord(doc) && isRecord(doc.mcpServers)) {
      collectMap(doc.mcpServers, { id: "cursor", name: "Cursor" }, raw)
    }
  }

  // 4. OpenCode ($XDG_CONFIG_HOME/opencode/opencode.json or .jsonc)
  const opencodeCandidates = [
    path.join(xdgConfig, "opencode", "opencode.json"),
    path.join(xdgConfig, "opencode", "opencode.jsonc"),
  ]

  for (const candidate of opencodeCandidates) {
    const text = readTextIfExists(candidate)

    if (text === null) continue

    const doc = parseJsonc(text)

    if (isRecord(doc) && isRecord(doc.mcp)) {
      const target = isRecord(doc.mcp.servers) ? doc.mcp.servers : doc.mcp
      collectMap(target, { id: "opencode", name: "OpenCode" }, raw)
    }

    break
  }

  // 5. Windsurf (~/.codeium/windsurf/mcp_config.json)
  const windsurfText = readTextIfExists(
    path.join(homeDir, ".codeium", "windsurf", "mcp_config.json"),
  )

  if (windsurfText !== null) {
    const doc = parseJsonc(windsurfText)

    if (isRecord(doc) && isRecord(doc.mcpServers)) {
      collectMap(doc.mcpServers, { id: "windsurf", name: "Windsurf" }, raw)
    }
  }

  // 6. Antigravity (~/.gemini/antigravity/mcp_config.json)
  const antigravityText = readTextIfExists(
    path.join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
  )

  if (antigravityText !== null) {
    const doc = parseJsonc(antigravityText)

    if (isRecord(doc) && isRecord(doc.mcpServers)) {
      collectMap(doc.mcpServers, { id: "gemini", name: "Antigravity" }, raw)
    }
  }

  // Deduplicate entries shared across multiple agents (HTTP/SSE by normalized URL, stdio by command).
  /** @type {Map<string, DiscoveredAgentMcpServer>} */
  const merged = new Map()

  for (const item of raw) {
    const key =
      item.url !== undefined
        ? `${item.transport}:${normalizeUrl(item.url)}`
        : `stdio:${commandLines.get(item) ?? item.name}`

    const existing = merged.get(key)

    if (!existing) {
      merged.set(key, {
        ...item,
        secretsStripped: [...item.secretsStripped],
        sources: [...item.sources],
      })
      continue
    }

    existing.disabled = existing.disabled && item.disabled

    for (const secret of item.secretsStripped) {
      if (!existing.secretsStripped.includes(secret)) existing.secretsStripped.push(secret)
    }

    for (const src of item.sources) {
      const dup = existing.sources.some(
        (s) => s.id === src.id && (s.project ?? "") === (src.project ?? ""),
      )

      if (!dup) existing.sources.push(src)
    }
  }

  return [...merged.values()].toSorted(
    (a, b) =>
      TRANSPORT_RANK[a.transport] - TRANSPORT_RANK[b.transport] || a.name.localeCompare(b.name),
  )
}

module.exports = {
  scanAgentMcpServers,
}
