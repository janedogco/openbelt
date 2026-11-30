import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Option, Schema } from "effect"
import type { Inventory } from "@openbelt/model"
import { backup } from "@openbelt/runtime/backups"
import { copy } from "@openbelt/runtime/snapshot"
import { callbacksLostGoing, inventoryOf } from "../../lib/inventory.ts"
import { killTree } from "../../lib/processes.ts"
import {
  CLONE,
  DATA,
  DATA_DIR,
  fail,
  freeFrom,
  gitIn,
  KEEP_SNAPSHOTS,
  must,
  NAME,
  RELEASES,
  short,
  sleep,
  SNAPSHOTS,
  STATE,
  STORAGE,
} from "./paths.ts"
import { platformProgram } from "./service.ts"

const State = Schema.Struct({
  current: Schema.NullOr(Schema.String),
  previous: Schema.NullOr(Schema.String),
})

const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(State))

export const readState = (): typeof State.Type =>
  Option.getOrElse(decodeState(existsSync(STATE) ? readFileSync(STATE, "utf8") : ""), () => ({
    current: null,
    previous: null,
  }))

export const writeState = (state: typeof State.Type) =>
  writeFileSync(STATE, JSON.stringify(state, null, 2))

const releaseDir = (sha: string) => join(RELEASES, sha)

export const refuseLostCallbacks = (from: string, to: string, instead: string) => {
  const lacking = callbacksLostGoing(CLONE, from, to)

  if (lacking.length > 0)
    fail(
      `${short(to)} doesn't run or drain the alarm jobs ${lacking.map((n) => `"${n}"`).join(", ")}, which ${short(from)} books and can be pending here: they'd be retried every 30s forever. Nothing changed. ${instead}`,
    )
}

const READY = ".openbelt-release"

export const ensureRelease = (sha: string) => {
  const dir = releaseDir(sha)

  if (existsSync(join(dir, READY))) return dir

  if (existsSync(dir)) {
    gitIn(CLONE, "worktree", "remove", "--force", dir)
    rmSync(dir, { recursive: true, force: true })
  }

  mkdirSync(RELEASES, { recursive: true })
  must(["git", "worktree", "add", "--detach", "--quiet", dir, sha], CLONE)
  must(["bun", "install", "--frozen-lockfile"], dir)
  writeFileSync(join(dir, READY), `${sha}\n`)

  return dir
}

export const pruneReleases = (keep: ReadonlyArray<string | null>) => {
  if (!existsSync(RELEASES)) return

  for (const sha of readdirSync(RELEASES)) {
    if (keep.includes(sha)) continue

    gitIn(CLONE, "worktree", "remove", "--force", releaseDir(sha))
    rmSync(releaseDir(sha), { recursive: true, force: true })
  }

  gitIn(CLONE, "worktree", "prune")
}

export const snapshot = (from: string | null, to: string, keep?: string) => {
  if (!existsSync(DATA_DIR)) return undefined

  const dir = join(
    SNAPSHOTS,
    `${new Date().toISOString().replace(/[:.]/g, "-")}-${from === null ? "none" : short(from)}-${short(to)}`,
  )

  mkdirSync(dir, { recursive: true })
  copy(DATA_DIR, join(dir, "data"))

  const all = readdirSync(SNAPSHOTS).toSorted()

  for (const old of all.slice(0, Math.max(0, all.length - KEEP_SNAPSHOTS)))
    if (join(SNAPSHOTS, old) !== keep)
      rmSync(join(SNAPSHOTS, old), { recursive: true, force: true })

  return dir
}

/** Puts a snapshot back as the data (the platform stopped): copied in full before the data goes. */
export const restore = (dir: string) => {
  const incoming = join(DATA, ".data-restoring")

  mkdirSync(DATA, { recursive: true })
  rmSync(incoming, { recursive: true, force: true })
  copy(join(dir, "data"), incoming)
  rmSync(DATA_DIR, { recursive: true, force: true })
  renameSync(incoming, DATA_DIR)
}

export const runsReleases = (release: string) =>
  (existsSync(join(release, "scripts", "lib", "frontdoor.ts")) ||
    existsSync(join(release, "scripts", "frontdoor.ts"))) &&
  (existsSync(join(release, STORAGE)) ||
    existsSync(join(release, "packages", "platform", "storage.json"))) &&
  (((existsSync(join(release, "apps", "platform", "src", "entry", "server.ts")) ||
    existsSync(join(release, "packages", "platform", "src", "entry", "server.ts"))) &&
    existsSync(join(release, "packages", "runtime", "src", "localdb.ts"))) ||
    (existsSync(join(release, "packages", "platform", "src", "server.ts")) &&
      existsSync(join(release, "packages", "platform", "src", "runtime", "localdb.ts"))))

const Health = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ commit: Schema.String })),
)

export const runs = async (url: string) =>
  Option.getOrUndefined(
    Health(
      await fetch(`${url}/_health`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => (r.ok ? r.text() : ""),
        () => "",
      ),
    ),
  )?.commit

/**
 * Waits up to `ms` for the platform at `url` to answer, running `sha` when given; gives up at
 * once when `gone` says the process behind it ended.
 */
export const answers = async (
  url: string,
  ms: number,
  sha?: string,
  gone: () => boolean = () => false,
) => {
  const deadline = Date.now() + ms

  while (Date.now() < deadline && !gone()) {
    const commit = await runs(url)

    if (commit !== undefined && (sha === undefined || commit === short(sha))) return true

    await sleep(250)
  }

  return false
}

const spawnLogged = (
  cmd: ReadonlyArray<string>,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  out: (text: string) => void,
) => {
  const child = Bun.spawn([...cmd], {
    cwd,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })

  let ended = false

  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder()

    for await (const chunk of stream) out(decoder.decode(chunk, { stream: true }))
  }

  void Promise.all([pump(child.stdout), pump(child.stderr), child.exited]).finally(() => {
    ended = true
  })

  return { pid: child.pid, ended: () => ended }
}

export const tryOnCopy = async (
  release: string,
  adminToken: string,
  envForPort: (port: number, copyDir: string) => Readonly<Record<string, string | undefined>>,
) => {
  const dir = mkdtempSync(join(tmpdir(), `openbelt-${NAME}-try-`))
  const log: Array<string> = []
  const pids: Array<number> = []
  let started = false
  let held: Option.Option<Inventory> = Option.none()

  try {
    const copyDir = join(dir, "data")

    // Live backup holds .snapshot.lock and copies wake files via VACUUM INTO so SQLite WALs are never torn.
    if (existsSync(DATA_DIR)) backup(DATA_DIR, copyDir)

    const port = await freeFrom(20_000 + Math.floor(Math.random() * 20_000))
    const out = (text: string) => log.push(text)

    const server = spawnLogged(platformProgram(release), dir, envForPort(port, copyDir), out)

    pids.push(server.pid)

    const url = `http://127.0.0.1:${port}`

    started = await answers(url, 120_000, undefined, server.ended)

    if (started) held = await inventoryOf(url, adminToken)
  } finally {
    for (const pid of pids) killTree(pid)
    rmSync(dir, { recursive: true, force: true })
  }

  // The last lines, with a stack trace's frames cut to the first two.
  const lines = log.join("").trim().split("\n")

  const shown = lines.filter(
    (line, i) => !/^\s+at /.test(line) || !/^\s+at /.test(lines[i - 2] ?? ""),
  )

  return { started, held, log: shown.slice(-20).join("\n") }
}

export const changes = (from: string, to: string) => {
  const lines = (gitIn(CLONE, "log", "--oneline", "--no-decorate", `${from}..${to}`) ?? "")
    .split("\n")
    .filter((l) => l !== "")

  return `${lines.length} commit${lines.length === 1 ? "" : "s"}${
    lines.length === 0
      ? ""
      : `:\n${lines
          .slice(0, 15)
          .map((l) => `  ${l}`)
          .join("\n")}${lines.length > 15 ? "\n  ..." : ""}`
  }`
}
