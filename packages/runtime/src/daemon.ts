// Detached local server lifecycle for the compiled binary (`openbelt-server start|stop|status|logs|token`).
// Keeps structured JSON logs in `<data>/<namespace>/server.log` so interactive terminals stay clean,
// tracks the running supervisor in `<data>/<namespace>/server.json`, and handles port conflicts cleanly.
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { homedir, userInfo } from "node:os"
import { join } from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export type BuildInfo = {
  readonly version: string
  readonly commit: string
}

const ServerState = Schema.Struct({
  pid: Schema.Number,
  port: Schema.Number,
  workspace: Schema.String,
  url: Schema.String,
  version: Schema.String,
  commit: Schema.String,
  logPath: Schema.String,
  dataDir: Schema.String,
  startedAt: Schema.String,
})

type ServerStateType = typeof ServerState.Type

const HealthBody = Schema.Struct({
  ok: Schema.Boolean,
  commit: Schema.optionalKey(Schema.String),
})

const TokenBody = Schema.Struct({
  token: Schema.String,
})

const LogLine = Schema.Struct({
  at: Schema.optionalKey(Schema.String),
  level: Schema.optionalKey(Schema.String),
  msg: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.String),
})

const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(ServerState))

const decodeHealth = Schema.decodeUnknownOption(Schema.fromJsonString(HealthBody))

const decodeToken = Schema.decodeUnknownOption(Schema.fromJsonString(TokenBody))

const decodeLogLine = Schema.decodeUnknownOption(Schema.fromJsonString(LogLine))

const isTty = () => process.stdout.isTTY && process.env["NO_COLOR"] === undefined

const ansi = (code: string, text: string) => (isTty() ? `\x1b[${code}m${text}\x1b[0m` : text)

const bold = (s: string) => ansi("1", s)

const dim = (s: string) => ansi("2", s)

const green = (s: string) => ansi("32", s)

const cyan = (s: string) => ansi("1;36", s)

const yellow = (s: string) => ansi("33", s)

const red = (s: string) => ansi("31", s)

const tilde = (path: string) => {
  const home = homedir()

  return home !== "" && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

const nsPaths = () => {
  const dataRoot =
    (process.env["OPENBELT_DATA"] ?? "").trim() || join(homedir(), ".openbelt", "data")

  const namespace = (process.env["OPENBELT_NAMESPACE"] ?? "").trim() || "openbelt"

  const nsDir = join(dataRoot, namespace)

  return {
    dataRoot,
    namespace,
    nsDir,
    statePath: join(nsDir, "server.json"),
    logPath: join(nsDir, "server.log"),
    secretsPath: join(nsDir, "secrets.key"),
    adminTokenPath: join(nsDir, "admin-token.key"),
  }
}

const workspaceName = () => (process.env["OPENBELT_DEFAULT_WORKSPACE"] ?? "").trim() || "acme"

const urlFor = (workspace: string, port: number) => `http://${workspace}.localhost:${port}`

const readState = (statePath: string): ServerStateType | undefined => {
  if (!existsSync(statePath)) return undefined

  try {
    return Option.getOrUndefined(decodeState(readFileSync(statePath, "utf8")))
  } catch {
    return undefined
  }
}

const writeState = (statePath: string, state: ServerStateType) => {
  const tmp = `${statePath}.${process.pid}.tmp`

  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, statePath)
}

const isAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false

  try {
    process.kill(pid, 0)

    return true
  } catch (err) {
    return err instanceof Error && "code" in err && err.code === "EPERM"
  }
}

const probeHealth = async (port: number) => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/_health`, {
      signal: AbortSignal.timeout(1000),
    })

    if (!res.ok) return undefined

    const parsed = Option.getOrUndefined(decodeHealth(await res.text()))

    return parsed?.ok ? parsed : undefined
  } catch {
    return undefined
  }
}

const isPortFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const srv = createServer()

    srv.once("error", () => resolve(false))
    srv.once("listening", () => srv.close(() => resolve(true)))
    srv.listen(port, "127.0.0.1")
  })

const parsePort = (raw: string | undefined): number | undefined => {
  if (raw === undefined || raw.trim() === "") return undefined

  const n = Number(raw.trim())

  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    console.error(`openbelt-server: invalid port ${JSON.stringify(raw)}`)
    process.exit(2)
  }

  return n
}

const flagValue = (args: ReadonlyArray<string>, name: string): string | undefined => {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]

    if (a === name) return args[i + 1]

    if (a?.startsWith(`${name}=`)) return a.slice(name.length + 1)
  }

  return undefined
}

const lastLogError = (logPath: string, sinceOffset: number): string | undefined => {
  if (!existsSync(logPath)) return undefined

  try {
    const buf = readFileSync(logPath)
    const slice = buf.subarray(Math.min(sinceOffset, buf.length)).toString("utf8")

    const lines = slice
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "")

    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i] ?? ""
      const parsed = Option.getOrUndefined(decodeLogLine(line))

      if (parsed !== undefined) {
        if (parsed.level === "error" || parsed.level === "fatal")
          return parsed.cause ? `${parsed.msg ?? "error"}: ${parsed.cause}` : (parsed.msg ?? line)
      } else if (/error|eaddrinuse|refused|failed/i.test(line)) {
        return line
      }
    }

    return lines.at(-1)
  } catch {
    return undefined
  }
}

const printStartPretty = (info: {
  readonly alreadyRunning: boolean
  readonly portShifted: boolean
  readonly version: string
  readonly url: string
  readonly dataDir: string
  readonly logPath: string
  readonly keysCreated: boolean
  readonly pid: number
}) => {
  const badge = isTty() ? `\x1b[7;1m openbelt-server \x1b[0m` : "openbelt-server"
  const rail = dim("│")

  console.log(`${dim("┌")}  ${badge} ${dim(info.version)}`)

  if (info.alreadyRunning) {
    console.log(`${green("✓")}  Already running ${dim(`(pid ${info.pid})`)}`)
  } else {
    if (info.keysCreated) console.log(`${green("✓")}  Keys generated ${dim(tilde(info.dataDir))}`)
    else console.log(`${green("✓")}  Data ${dim(tilde(info.dataDir))}`)

    if (info.portShifted)
      console.log(`${yellow("▲")}  Port 1337 was busy; using ${bold(new URL(info.url).port)}`)
  }

  console.log(rail)
  console.log(`${green("◆")}  ${bold(info.url)}`)
  console.log(`${rail}  ${dim(`Logs → ${tilde(info.logPath)}`)}`)
  console.log(
    `${dim("└")}  ${green("●")} Running ${dim("·")} ${cyan("openbelt-server status | logs | stop")}`,
  )
}

const printPortBusy = (port: number) => {
  const next = port < 65535 ? port + 1 : 1338
  const rail = dim("│")

  console.error(`${red("■")}  ${red(`Port ${port} is already in use`)}`)
  console.error(`${rail}  ${dim(`Another process is listening on 127.0.0.1:${port}.`)}`)
  console.error(`${dim("◇")}  Start on another port`)
  console.error(`${rail}  ${cyan(`OPENBELT_PORT=${next} openbelt-server start`)}`)
  console.error(`${dim("└")}  ${dim("Stopped.")}`)
}

const startCommand = async (args: ReadonlyArray<string>, build: BuildInfo) => {
  const jsonOut = args.includes("--json")
  const explicitPort = parsePort(flagValue(args, "--port") ?? process.env["OPENBELT_PORT"])
  const paths = nsPaths()
  const workspace = workspaceName()

  mkdirSync(paths.nsDir, { recursive: true })

  // Idempotent: if our managed server is already running and healthy, return it instead of failing.
  const existing = readState(paths.statePath)

  if (existing !== undefined && isAlive(existing.pid)) {
    const healthy = await probeHealth(existing.port)

    if (healthy !== undefined && (explicitPort === undefined || explicitPort === existing.port)) {
      const payload = {
        ok: true,
        alreadyRunning: true,
        portShifted: false,
        pid: existing.pid,
        port: existing.port,
        workspace: existing.workspace,
        url: existing.url,
        version: existing.version,
        commit: existing.commit,
        logPath: existing.logPath,
        dataDir: existing.dataDir,
        keysCreated: false,
      }

      if (jsonOut) console.log(JSON.stringify(payload))
      else printStartPretty(payload)

      return
    }
  }

  let port = explicitPort ?? 1337
  let portShifted = false

  if (explicitPort !== undefined) {
    if (!(await isPortFree(explicitPort))) {
      if (jsonOut) {
        console.log(JSON.stringify({ ok: false, code: "port_in_use", port: explicitPort }))
      } else {
        printPortBusy(explicitPort)
      }

      process.exit(1)
    }
  } else if (!(await isPortFree(1337))) {
    let found: number | undefined

    for (let candidate = 1338; candidate <= 1357; candidate++) {
      if (await isPortFree(candidate)) {
        found = candidate
        break
      }
    }

    if (found === undefined) {
      if (jsonOut) console.log(JSON.stringify({ ok: false, code: "port_in_use", port: 1337 }))
      else printPortBusy(1337)

      process.exit(1)
    }

    port = found
    portShifted = true
  }

  const keysExisted = existsSync(paths.secretsPath) && existsSync(paths.adminTokenPath)
  const logOffset = existsSync(paths.logPath) ? statSync(paths.logPath).size : 0
  const logFd = openSync(paths.logPath, "a", 0o600)

  const env: Record<string, string | undefined> = {
    ...process.env,
    OPENBELT_PORT: String(port),
    OPENBELT_SIGNIN: process.env["OPENBELT_SIGNIN"] ?? "off",
  }

  const child = Bun.spawn([process.execPath], {
    env,
    stdin: "ignore",
    stdout: logFd,
    stderr: logFd,
    detached: true,
  })

  closeSync(logFd)
  child.unref()

  const deadline = Date.now() + 15_000
  let ready = false

  while (Date.now() < deadline) {
    if ((await probeHealth(port)) !== undefined) {
      ready = true
      break
    }

    if (!isAlive(child.pid)) break

    await Bun.sleep(150)
  }

  if (!ready) {
    if (isAlive(child.pid)) {
      try {
        process.kill(child.pid, "SIGTERM")
      } catch {
        // already exited
      }
    }

    const detail = lastLogError(paths.logPath, logOffset) ?? "server did not become healthy"

    if (jsonOut) {
      console.log(
        JSON.stringify({
          ok: false,
          code: "start_failed",
          port,
          error: detail,
          logPath: paths.logPath,
        }),
      )
    } else {
      console.error(`${red("✗")}  ${red("OpenBelt server failed to start")}`)
      console.error(`   ${dim(detail)}`)
      console.error(`   ${dim(`See ${tilde(paths.logPath)}`)}`)
    }

    process.exit(1)
  }

  const url = urlFor(workspace, port)

  const state: ServerStateType = {
    pid: child.pid,
    port,
    workspace,
    url,
    version: build.version,
    commit: build.commit,
    logPath: paths.logPath,
    dataDir: paths.nsDir,
    startedAt: new Date().toISOString(),
  }

  writeState(paths.statePath, state)

  const payload = {
    ok: true,
    alreadyRunning: false,
    portShifted,
    ...state,
    keysCreated: !keysExisted,
  }

  if (jsonOut) console.log(JSON.stringify(payload))
  else printStartPretty(payload)
}

const stopCommand = async () => {
  const paths = nsPaths()
  const state = readState(paths.statePath)

  if (state === undefined || !isAlive(state.pid)) {
    rmSync(paths.statePath, { force: true })
    console.log("OpenBelt server is not running.")

    return
  }

  try {
    process.kill(state.pid, "SIGTERM")
  } catch {
    // already gone
  }

  const deadline = Date.now() + 10_000

  while (Date.now() < deadline && isAlive(state.pid)) await Bun.sleep(100)

  if (isAlive(state.pid)) {
    try {
      process.kill(state.pid, "SIGKILL")
    } catch {
      // already gone
    }
  }

  rmSync(paths.statePath, { force: true })
  console.log(`${green("✓")} Stopped OpenBelt server ${dim(`(pid ${state.pid})`)}`)
}

const statusCommand = async (args: ReadonlyArray<string>) => {
  const jsonOut = args.includes("--json")
  const paths = nsPaths()
  const state = readState(paths.statePath)

  if (state === undefined || !isAlive(state.pid)) {
    if (jsonOut) console.log(JSON.stringify({ running: false }))
    else console.log(`${dim("○")} OpenBelt server is not running.`)

    process.exit(1)
  }

  const health = await probeHealth(state.port)
  const running = health !== undefined

  if (jsonOut) {
    console.log(JSON.stringify({ running, ...state }))

    if (!running) process.exit(1)

    return
  }

  if (!running) {
    console.log(
      `${yellow("▲")} OpenBelt server pid ${state.pid} is alive but not answering /_health`,
    )
    process.exit(1)
  }

  console.log(
    `${green("●")} Running at ${bold(state.url)} ${dim(`(pid ${state.pid}, ${state.version})`)}`,
  )
  console.log(`  Data  ${dim(tilde(state.dataDir))}`)
  console.log(`  Logs  ${dim(tilde(state.logPath))}`)
}

const formatLogLine = (line: string, raw: boolean): string => {
  if (raw || !isTty()) return line

  const parsed = Option.getOrUndefined(decodeLogLine(line))

  if (parsed === undefined) return line

  const time = parsed.at ? parsed.at.slice(11, 19) : "        "
  const lvl = (parsed.level ?? "info").padEnd(5)

  const coloredLevel =
    parsed.level === "error" || parsed.level === "fatal"
      ? red(lvl)
      : parsed.level === "warn"
        ? yellow(lvl)
        : dim(lvl)

  const msg = parsed.cause ? `${parsed.msg ?? ""} (${parsed.cause})` : (parsed.msg ?? "")

  return `${dim(time)}  ${coloredLevel}  ${msg}`
}

const logsCommand = async (args: ReadonlyArray<string>) => {
  const follow = args.includes("-f") || args.includes("--follow")
  const raw = args.includes("--raw")
  const nRaw = flagValue(args, "-n") ?? flagValue(args, "--lines")
  const count = nRaw === undefined ? 50 : Math.max(1, Number(nRaw) || 50)
  const paths = nsPaths()
  const state = readState(paths.statePath)
  const logPath = state?.logPath ?? paths.logPath

  if (!existsSync(logPath)) {
    console.error(`openbelt-server: no log file at ${tilde(logPath)} yet`)
    process.exit(1)
  }

  const initial = readFileSync(logPath, "utf8")
  const lines = initial.split("\n").filter((l) => l !== "")

  for (const line of lines.slice(-count)) console.log(formatLogLine(line, raw))

  if (!follow) return

  let offset = statSync(logPath).size
  let carry = ""

  for (;;) {
    await Bun.sleep(250)

    if (!existsSync(logPath)) continue

    const size = statSync(logPath).size

    if (size < offset) offset = 0

    if (size === offset) continue

    const fd = openSync(logPath, "r")
    const buf = Buffer.alloc(size - offset)
    const read = readSync(fd, buf, 0, buf.length, offset)

    closeSync(fd)
    offset += read

    const chunk = carry + buf.subarray(0, read).toString("utf8")
    const parts = chunk.split("\n")

    carry = parts.pop() ?? ""

    for (const line of parts) if (line !== "") console.log(formatLogLine(line, raw))
  }
}

const tokenCommand = async (args: ReadonlyArray<string>) => {
  const paths = nsPaths()
  const state = readState(paths.statePath)
  const port = state?.port ?? parsePort(process.env["OPENBELT_PORT"]) ?? 1337
  const url = state?.url ?? urlFor(workspaceName(), port)

  const admin =
    (process.env["OPENBELT_ADMIN_TOKEN"] ?? "").trim() ||
    (existsSync(paths.adminTokenPath) ? readFileSync(paths.adminTokenPath, "utf8").trim() : "")

  if (admin === "") {
    console.error(
      `openbelt-server: no admin token found at ${tilde(paths.adminTokenPath)} (start the server first)`,
    )
    process.exit(1)
  }

  const rawEmail = flagValue(args, "--email")

  const localUser = (() => {
    try {
      return userInfo().username.replace(/[^a-zA-Z0-9._-]/g, "") || "local"
    } catch {
      return "local"
    }
  })()

  const email = rawEmail && rawEmail.includes("@") ? rawEmail : `${localUser}@localhost`

  const res = await fetch(`${url}/_ops/tokens`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${admin}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ email }),
    signal: AbortSignal.timeout(5000),
  }).catch((err: unknown) => {
    console.error(`openbelt-server: couldn't reach ${url}: ${String(err)}`)
    process.exit(1)
  })

  const body = await res.text()

  if (!res.ok) {
    console.error(`openbelt-server: couldn't mint token (${res.status}): ${body}`)
    process.exit(1)
  }

  const parsed = Option.getOrUndefined(decodeToken(body))

  if (parsed === undefined) {
    console.error(`openbelt-server: unexpected /_ops/tokens reply`)
    process.exit(1)
  }

  console.log(parsed.token)
}

export const printHelp = (build: BuildInfo) => {
  console.log(`openbelt-server ${build.version} (${build.commit.slice(0, 12)})

Usage:
  openbelt-server                 Run the server in the foreground (Docker, systemd)
  openbelt-server start           Start in the background (auto-picks free port if 1337 is busy)
  openbelt-server status          Show whether the background server is running
  openbelt-server logs [-f]       Show server logs (-f to follow, --raw for JSON)
  openbelt-server stop            Stop the background server
  openbelt-server token           Mint a local MCP API token for the running server
  openbelt-server data <cmd>      Backup or restore SQLite data
  openbelt-server --version       Print version and commit`)
}

export const runDaemonCommand = async (
  cmd: string,
  args: ReadonlyArray<string>,
  build: BuildInfo,
): Promise<boolean> => {
  switch (cmd) {
    case "start":
      await startCommand(args, build)

      return true
    case "stop":
      await stopCommand()

      return true
    case "status":
      await statusCommand(args)

      return true
    case "logs":
      await logsCommand(args)

      return true
    case "token":
      await tokenCommand(args)

      return true
    case "--help":
    case "-h":
    case "help":
      printHelp(build)

      return true
    default:
      return false
  }
}
