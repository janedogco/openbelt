import { createServer } from "node:net"
import { homedir, platform } from "node:os"
import { join, resolve } from "node:path"
import { tailscale as tailscaleOf } from "../../lib/tailscale.ts"

export const ROOT = resolve(import.meta.dir, "../../..")

export const NAME = process.env.OPENBELT_TAILNET ?? "tailnet"

export const SHARE = join(homedir(), ".local", "share", "openbelt")

export const CLONE = join(SHARE, NAME)

export const RELEASES = join(SHARE, `${NAME}-releases`)

export const DATA = join(SHARE, `${NAME}-data`)

/** The data: each object's SQLite file (OPENBELT_DATA). */
export const DATA_DIR = join(DATA, "data")

/** Where a release from before kept the data: the Rivet engine's directory. */
export const ENGINE_DIR = join(DATA, "engine")

/** The instance's namespace in its data. */
export const NAMESPACE = NAME

export const SNAPSHOTS = join(SHARE, `${NAME}-snapshots`)

export const STATE = join(SHARE, `${NAME}-state.json`)

export const FRONT = join(SHARE, `${NAME}-front.js`)

export const FRONT_CONFIG = join(SHARE, `${NAME}-front.json`)

export const UPDATING = join(SHARE, `${NAME}-updating.html`)

export const ENV_FILE = join(homedir(), ".config", "openbelt", `${NAME}.env`)

export const LABEL = `com.openbelt.${NAME}`

export const FRONT_LABEL = `${LABEL}.front`

/** A release from before ran the Rivet engine as its own service: stopped with the platform's, if it is loaded. */
export const ENGINE_LABEL = `${LABEL}.engine`

export const LOG = join(homedir(), "Library", "Logs", `openbelt-${NAME}.log`)

export const FRONT_LOG = join(homedir(), "Library", "Logs", `openbelt-${NAME}-front.log`)

export const DOMAIN = `gui/${process.getuid?.() ?? 0}`

export const STORAGE = "apps/platform/storage.json"

export const KEEP_SNAPSHOTS = 5

export const IS_MAC = platform() === "darwin"

export const IS_LINUX = platform() === "linux"

let currentCommand = ""

let recover: (() => void) | undefined

export const setCommand = (cmd: string) => {
  currentCommand = cmd
}

export const setRecover = (fn: (() => void) | undefined) => {
  recover = fn
}

/** Says what went wrong and exits; a declaration, so TypeScript narrows after a call. */
export function fail(message: string): never {
  console.error(`tailnet ${currentCommand}: ${message}`)

  const putBack = recover

  recover = undefined

  if (putBack !== undefined) {
    console.error("putting the version before back...")
    putBack()
  }

  return process.exit(1)
}

export const must = (cmd: ReadonlyArray<string>, cwd = ROOT) => {
  const p = Bun.spawnSync([...cmd], { cwd, stdin: "ignore" })

  if (p.exitCode !== 0) fail(`${cmd.join(" ")} failed: ${p.stderr.toString().trim()}`)

  return p.stdout.toString().trim()
}

export const gitIn = (repo: string, ...cmd: ReadonlyArray<string>) => {
  const p = Bun.spawnSync(["git", ...cmd], { cwd: repo, stdin: "ignore" })

  return p.exitCode === 0 ? p.stdout.toString().trim() : undefined
}

export const short = (sha: string) => sha.slice(0, 7)

export const tailscale = () => tailscaleOf(fail)

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

const taken = (port: number) =>
  new Promise<boolean>((done) => {
    const probe = createServer()

    probe.once("error", () => done(true))
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(false)))
  })

export const freeFrom = async (from: number, avoid: ReadonlyArray<number> = []) => {
  let port = from

  while (avoid.includes(port) || (await taken(port))) port++

  return port
}
