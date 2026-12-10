// OpenBelt on this machine for your tailnet: `bun run tailnet up [ref]` runs a release of this repo as launchd (macOS) or systemd --user (Linux) services.
//   up [ref] [--drop]   start it, or move it to ref (default main): tried on a copy of the data first, then switched
//   rollback [--data]   back to the version before the last up (--data: and the data as it was before it)
//   status | token [email]
//   logs [--follow]     its log's last 50 lines (--follow: keep following)
//   down                stop the services (the front door too); the data stays
//   <name>-data/data/      the data: apps, documents, tokens (every Durable Object's SQLite file, under the namespace <name>)
// Secrets, ports and the domain: ~/.config/openbelt/<name>.env. Two services: the platform
// (packages/platform/src/server.ts on 127.0.0.1:INNER_PORT, from the current release) and the front door: HTTPS on this machine's
// tailnet address (HTTPS_PORT), and plain HTTP on 127.0.0.1:OPENBELT_PORT for this script's own calls (nobody is signed in there).
// The platform owns the data, so a snapshot or a copy is taken with it stopped, or tried by a second platform on a live backup copy.
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { Option, Schema } from "effect"
import type { Inventory } from "@openbelt/model"
import { writePrivateAtomic } from "@openbelt/runtime/private-file"
import { type Domain, domainOf, SETUP } from "../../lib/domain.ts"
import {
  described,
  droppedSince,
  fileAt,
  inventoryOf,
  lostBetween,
  unexcused,
} from "../../lib/inventory.ts"
import { servedPorts } from "../../lib/tailscale.ts"
import { mintToken } from "../../lib/processes.ts"
import { ensureFront } from "./front.ts"
import {
  CLONE,
  DATA,
  DATA_DIR,
  ENGINE_DIR,
  ENV_FILE,
  fail,
  freeFrom,
  FRONT_LABEL,
  gitIn,
  IS_LINUX,
  IS_MAC,
  LABEL,
  LOG,
  must,
  NAME,
  NAMESPACE,
  ROOT,
  setCommand,
  setRecover,
  short,
  SNAPSHOTS,
  STORAGE,
  tailscale,
  UPDATING,
} from "./paths.ts"
import {
  answers,
  changes,
  ensureRelease,
  pruneReleases,
  readState,
  refuseLostCallbacks,
  restore,
  runs,
  runsReleases,
  snapshot,
  tryOnCopy,
  writeState,
} from "./release.ts"
import {
  load,
  loaded,
  platformProgram,
  serviceMatches,
  unitName,
  unload,
  unloadStack,
} from "./service.ts"

const args = process.argv.slice(2)

const [command = ""] = args

const rest = args.slice(1).filter((a) => !a.startsWith("--"))

const flag = (name: string) => args.includes(`--${name}`)

setCommand(command)

if (!IS_MAC && !IS_LINUX) fail("it runs as launchd (macOS) or systemd --user (Linux) services only")

if (!/^[a-z][a-z0-9-]{0,30}$/.test(NAME))
  fail(`OPENBELT_TAILNET is "${NAME}": use lowercase letters, digits and dashes`)

const FORWARDED_ENV = [
  "OPENBELT_UPLOADS",
  "OPENBELT_BILLING",
  "OPENBELT_ALLOW_LOCAL_CONNECTIONS",
  "OPENBELT_STUDIO",
  "OPENBELT_STUDIO_MODEL",
  "OPENBELT_AI_CHATGPT",
  "OPENBELT_AI_STUB",
  "OPENBELT_AI_API_KEY",
  "OPENBELT_AI_BASE_URL",
  "OPENBELT_AI_API",
  "OPENBELT_AI_MODEL_FAST",
  "OPENBELT_AI_MODEL_BALANCED",
  "OPENBELT_AI_MODEL_DEEP",
  "OPENBELT_BROWSER",
  "OPENBELT_APP_PAGES",
  "OPENBELT_PROCESSES",
  "OPENBELT_MAIL_TOKEN",
  "OPENBELT_MAIL_ACCOUNT",
  "OPENBELT_MAIL_FROM",
  "OPENBELT_APP_MAIL_FROM",
] as const

type ForwardedEnvKey = (typeof FORWARDED_ENV)[number]

const Env = Schema.decodeUnknownSync(
  Schema.Struct({
    OPENBELT_ADMIN_TOKEN: Schema.String,
    OPENBELT_SESSION_SECRET: Schema.String,
    OPENBELT_SECRETS_KEY: Schema.String,
    OPENBELT_PORT: Schema.NumberFromString,
    INNER_PORT: Schema.NumberFromString,
    HTTPS_PORT: Schema.NumberFromString,
    OPENBELT_NAMESPACE: Schema.optional(Schema.String),
    OPENBELT_UPLOADS: Schema.optional(Schema.String),
    OPENBELT_BILLING: Schema.optional(Schema.String),
    OPENBELT_ALLOW_LOCAL_CONNECTIONS: Schema.optional(Schema.String),
    OPENBELT_STUDIO: Schema.optional(Schema.String),
    OPENBELT_STUDIO_MODEL: Schema.optional(Schema.String),
    OPENBELT_AI_CHATGPT: Schema.optional(Schema.String),
    OPENBELT_AI_STUB: Schema.optional(Schema.String),
    OPENBELT_AI_API_KEY: Schema.optional(Schema.String),
    OPENBELT_AI_BASE_URL: Schema.optional(Schema.String),
    OPENBELT_AI_API: Schema.optional(Schema.String),
    OPENBELT_AI_MODEL_FAST: Schema.optional(Schema.String),
    OPENBELT_AI_MODEL_BALANCED: Schema.optional(Schema.String),
    OPENBELT_AI_MODEL_DEEP: Schema.optional(Schema.String),
    OPENBELT_BROWSER: Schema.optional(Schema.String),
    OPENBELT_APP_PAGES: Schema.optional(Schema.String),
    OPENBELT_PROCESSES: Schema.optional(Schema.String),
    OPENBELT_MAIL_TOKEN: Schema.optional(Schema.String),
    OPENBELT_MAIL_ACCOUNT: Schema.optional(Schema.String),
    OPENBELT_MAIL_FROM: Schema.optional(Schema.String),
    OPENBELT_APP_MAIL_FROM: Schema.optional(Schema.String),
    OPENBELT_DEV_DOMAIN: Schema.optional(Schema.String),
    OPENBELT_DEV_CERT: Schema.optional(Schema.String),
    OPENBELT_DEV_KEY: Schema.optional(Schema.String),
  }),
)

type Env = ReturnType<typeof Env>

const namespaceOf = (env: Env) => env.OPENBELT_NAMESPACE ?? NAMESPACE

const envLines = () =>
  existsSync(ENV_FILE)
    ? Object.fromEntries(
        readFileSync(ENV_FILE, "utf8")
          .split("\n")
          .filter((line) => !line.trimStart().startsWith("#") && line.includes("="))
          .map((line) => [
            line.slice(0, line.indexOf("=")).trim(),
            line.slice(line.indexOf("=") + 1),
          ]),
      )
    : {}

const readEnv = () => {
  if (!existsSync(ENV_FILE)) fail("not set up: bun run tailnet up")

  return Env(envLines())
}

const domainIn = (env: Env): Domain =>
  env.OPENBELT_DEV_DOMAIN === undefined
    ? fail(`there's no domain for the tailnet yet. ${SETUP} Then run bun run tailnet up.`)
    : {
        domain: env.OPENBELT_DEV_DOMAIN,
        cert: env.OPENBELT_DEV_CERT ?? "",
        key: env.OPENBELT_DEV_KEY ?? "",
        from: ENV_FILE.replace(homedir(), "~"),
      }

const urlOf = (env: Env) => `https://acme.${domainIn(env).domain}:${env.HTTPS_PORT}`

const ensureEnv = async (domain: Domain | undefined) => {
  const known = envLines()
  const add: Record<string, string> = {}

  if (known["OPENBELT_SECRETS_KEY"] === undefined)
    add["OPENBELT_SECRETS_KEY"] = randomBytes(32).toString("hex")

  if (domain !== undefined) {
    if (known["OPENBELT_DEV_DOMAIN"] !== domain.domain) add["OPENBELT_DEV_DOMAIN"] = domain.domain

    if (known["OPENBELT_DEV_CERT"] !== domain.cert) add["OPENBELT_DEV_CERT"] = domain.cert

    if (known["OPENBELT_DEV_KEY"] !== domain.key) add["OPENBELT_DEV_KEY"] = domain.key
  }

  if (known["OPENBELT_ADMIN_TOKEN"] === undefined)
    add["OPENBELT_ADMIN_TOKEN"] = randomBytes(24).toString("hex")

  if (known["OPENBELT_SESSION_SECRET"] === undefined)
    add["OPENBELT_SESSION_SECRET"] = randomBytes(32).toString("hex")

  const port = Number(known["OPENBELT_PORT"] ?? (await freeFrom(1440)))

  if (known["OPENBELT_PORT"] === undefined) add["OPENBELT_PORT"] = String(port)

  if (known["INNER_PORT"] === undefined) add["INNER_PORT"] = String(await freeFrom(port + 1))

  if (known["HTTPS_PORT"] === undefined) {
    const served = servedPorts()
    let https = 8444

    while (served.has(https)) https++

    add["HTTPS_PORT"] = String(https)
  }

  if (Object.keys(add).length > 0) {
    writePrivateAtomic(
      ENV_FILE,
      `${Object.entries({ ...known, ...add })
        .map(([k, v]) => `${k}=${v}`)
        .join("\n")}\n`,
    )
  }

  return readEnv()
}

const front = (env: Env) => `http://127.0.0.1:${env.OPENBELT_PORT}`

const inner = (env: Env) => `http://127.0.0.1:${env.INNER_PORT}`

type PlatformEnv = {
  OPENBELT_NAMESPACE: string
  OPENBELT_DATA: string
  OPENBELT_PORT: string
  OPENBELT_ADMIN_TOKEN: string
  OPENBELT_SESSION_SECRET: string
  OPENBELT_SECRETS_KEY: string
  OPENBELT_SIGNIN: string
  OPENBELT_HOST: string
  OPENBELT_COMMIT: string
} & Partial<Record<ForwardedEnvKey, string>>

/** The environment of the platform from the release at `root`, listening on `port`, on the data at `data`. */
const platformEnv = (root: string, env: Env, port: number, data: string): PlatformEnv => {
  const vars: PlatformEnv = {
    OPENBELT_NAMESPACE: namespaceOf(env),
    OPENBELT_DATA: data,
    OPENBELT_PORT: String(port),
    OPENBELT_ADMIN_TOKEN: env.OPENBELT_ADMIN_TOKEN,
    OPENBELT_SESSION_SECRET: env.OPENBELT_SESSION_SECRET,
    OPENBELT_SECRETS_KEY: env.OPENBELT_SECRETS_KEY,
    OPENBELT_SIGNIN: "tailscale",
    OPENBELT_BILLING: env.OPENBELT_BILLING ?? "off",
    // Apps' hosts are beside its workspaces': <app>--acme.<domain>.
    OPENBELT_HOST: domainIn(env).domain,
    OPENBELT_COMMIT: gitIn(root, "rev-parse", "--short=7", "HEAD") ?? "",
  }

  for (const key of FORWARDED_ENV) {
    const value = env[key]

    if (value !== undefined && value !== "") vars[key] = value
  }

  return vars
}

/** The platform's service from the release, on the data. */
const loadStack = (release: string) => {
  const env = readEnv()

  mkdirSync(DATA_DIR, { recursive: true })
  load(
    LABEL,
    platformProgram(release),
    DATA,
    LOG,
    platformEnv(release, env, env.INNER_PORT, DATA_DIR),
  )
}

const writeUpdatingPage = (release: string) => {
  const css = ["tokens.css", "base.css", "components.css", "logo.css"]
    .map((f) => readFileSync(join(release, "brand", "css", f), "utf8"))
    .join("\n")

  const logo = readFileSync(join(release, "brand", "logo", "openbelt.svg"), "utf8")

  writeFileSync(
    UPDATING,
    `<!doctype html>
<html lang="en" data-theme="system">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="3">
<title>OpenBelt is updating</title>
<style>${css}
body { min-height: 100vh; display: grid; place-items: center; }
.empty .brand-logo { --logo-size: 24px; color: var(--openbelt-color-primary); margin: 0 auto var(--openbelt-space-md); }
.empty h1 { font: var(--openbelt-type-h4); color: var(--openbelt-color-primary); }
</style>
</head>
<body>
<main class="empty">${logo.replace("<svg ", '<svg class="brand-logo" ')}<h1>Updating</h1><p>A new version is starting. This page reloads by itself.</p></main>
</body>
</html>
`,
  )
}

const commands = (env: Env, user: string, token: string) => {
  const url = `${urlOf(env)}/mcp`
  const auth = `Bearer ${token}`

  return `MCP for ${user}: ${url}

Claude Code: claude mcp add --transport http openbelt ${url} --header "Authorization: ${auth}"
Codex:       codex -c 'mcp_servers.openbelt.url="${url}"' -c 'mcp_servers.openbelt.http_headers={Authorization="${auth}"}'
pi:          pi mcp add openbelt --url ${url} --header "Authorization=${auth}"`
}

const mint = async (env: Env, user: string) =>
  (await mintToken(front(env), env.OPENBELT_ADMIN_TOKEN, user, 60_000)) ??
  fail(`it didn't answer on ${front(env)} within a minute: read ${LOG}`)

const switchBack = async (env: Env, sha: string, data: string | undefined) => {
  const release = ensureRelease(sha)

  unloadStack()
  writeUpdatingPage(release)
  ensureFront(release, env, domainIn(env))

  if (data !== undefined) restore(data)

  loadStack(release)

  return answers(inner(env), 120_000, sha)
}

const up = async () => {
  const { host, login } = tailscale()
  const env = await ensureEnv(domainOf(fail))
  const ref = rest[0] ?? "main"

  const url = urlOf(env)

  if (!existsSync(CLONE)) {
    mkdirSync(dirname(CLONE), { recursive: true })
    must(["git", "clone", "--quiet", "--no-checkout", ROOT, CLONE])
  }

  must(["git", "fetch", "--quiet", "--tags", "origin"], CLONE)

  const rootTarget = gitIn(ROOT, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`)

  if (
    rootTarget !== undefined &&
    gitIn(CLONE, "cat-file", "-e", `${rootTarget}^{commit}`) === undefined
  ) {
    const symbolic = gitIn(ROOT, "rev-parse", "--symbolic-full-name", "--verify", "--quiet", ref)

    must(["git", "fetch", "--quiet", ROOT, symbolic || rootTarget], CLONE)
  }

  const target =
    rootTarget ??
    gitIn(CLONE, "rev-parse", "--verify", "--quiet", `origin/${ref}^{commit}`) ??
    gitIn(CLONE, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`) ??
    fail(`"${ref}" isn't a branch, tag or commit of ${ROOT}`)

  const state = readState()
  const current = state.current
  const release = ensureRelease(target)

  if (!runsReleases(release))
    fail(
      `${short(target)} is older than this way of running OpenBelt (releases, a front door on the tailnet's domain, the platform on its own data, no engine), so it can't run here: pick a newer ref`,
    )

  if (existsSync(ENGINE_DIR) && !existsSync(DATA_DIR))
    fail(
      `the data is still in the Rivet engine's directory (${ENGINE_DIR}), which this version doesn't read: export it first (docs/running.md, "Moving off the Rivet engine"). Nothing changed.`,
    )

  writeUpdatingPage(release)

  const configMatches = serviceMatches(
    LABEL,
    platformProgram(release),
    DATA,
    LOG,
    platformEnv(release, env, env.INNER_PORT, DATA_DIR),
  )

  if (current === target && (await runs(inner(env))) === short(target) && configMatches) {
    ensureFront(release, env, domainIn(env))
    console.log(`already on ${short(target)} (${gitIn(CLONE, "log", "-1", "--format=%s", target)})`)
  } else {
    console.log(
      current === null
        ? `starting ${short(target)}: ${gitIn(CLONE, "log", "-1", "--format=%s", target)}`
        : current === target
          ? `restarting ${short(target)}${configMatches ? "" : " (config changed)"}`
          : `${short(current)} → ${short(target)}, ${changes(current, target)}`,
    )

    const drops =
      current === null || current === target
        ? []
        : droppedSince(CLONE, current, fileAt(CLONE, target, STORAGE))

    if (drops.length > 0 && !flag("drop")) {
      fail(`${short(target)} drops data on purpose:
${drops.map((d) => `  ${d.name}: ${d.why}`).join("\n")}
Nothing changed. To go ahead: bun run tailnet up ${ref} --drop (a snapshot of the data is kept; bun run tailnet rollback --data brings it back).`)
    }

    if (current !== null && current !== target)
      refuseLostCallbacks(
        current,
        target,
        `Go to a version that registers them (each a real handler or a drain in src/drains.ts).`,
      )

    let tried: Inventory | undefined

    if (current !== null) {
      const running = inner(env)
      const answering = (await runs(running)) !== undefined

      const before = answering
        ? await inventoryOf(running, env.OPENBELT_ADMIN_TOKEN)
        : Option.none()

      console.log(`trying ${short(target)} on a copy of the data...`)

      const attempt = await tryOnCopy(release, env.OPENBELT_ADMIN_TOKEN, (port, copyDir) =>
        platformEnv(release, env, port, copyDir),
      )

      if (!attempt.started)
        fail(
          `${short(target)} didn't start on a copy of the data, so nothing changed (it still runs ${short(current)}). Its output:\n${attempt.log}`,
        )

      tried = Option.getOrUndefined(attempt.held)

      const lost =
        Option.isSome(before) && tried !== undefined ? lostBetween(before.value, tried) : []

      if (Option.isNone(before))
        console.log(
          `  (${short(current)} ${answering ? "predates /_ops/inventory" : "isn't running"}, so what the upgrade keeps can't be compared; the snapshot is the way back)`,
        )

      const accidental = unexcused(lost, drops)

      if (accidental.length > 0)
        fail(
          `${short(target)}, tried on a copy of the data, lost ${described(accidental)}. Nothing changed (it still runs ${short(current)}).`,
        )

      if (lost.length > 0) console.log(`  lost on purpose (--drop): ${described(lost)}`)
    }

    const stopped = Date.now()
    let saved: string | undefined

    setRecover(() => {
      if (current !== null) loadStack(ensureRelease(current))
    })

    try {
      // The platform stopped: the data is still while it's snapshotted and the new version takes it over.
      unloadStack()
      // First, so it holds requests from here on.
      ensureFront(release, env, domainIn(env))
      saved = snapshot(current, target)
      loadStack(release)
    } catch (error) {
      fail(`switching to ${short(target)} failed: ${String(error)}`)
    }

    const came = await answers(inner(env), 120_000, target)

    setRecover(undefined)

    const now = came ? await inventoryOf(inner(env), env.OPENBELT_ADMIN_TOKEN) : Option.none()

    const missing =
      tried === undefined || Option.isNone(now)
        ? []
        : tried.apps.filter((a) => !now.value.apps.some((n) => n.app === a.app)).map((a) => a.app)

    if (!came || missing.length > 0) {
      const why = came
        ? `came up without ${missing.join(", ")}`
        : `didn't answer within 2 minutes (bun run tailnet logs)`

      if (current === null) fail(`${short(target)} ${why}`)

      console.error(`${short(target)} ${why}: going back to ${short(current)}...`)

      const back = await switchBack(env, current, saved)

      fail(
        back
          ? `back on ${short(current)}, with the data as it was before (${saved ?? "no data yet"}).`
          : `going back to ${short(current)} didn't come up either: bun run tailnet logs. The data before this up: ${saved ?? "none"}`,
      )
    }

    writeState({ current: target, previous: current === target ? state.previous : current })
    console.log(
      `switched in ${((Date.now() - stopped) / 1000).toFixed(1)}s (requests waited meanwhile)`,
    )
  }

  const kept = readState()

  pruneReleases([kept.current, kept.previous])

  const token = await mint(env, login)

  const me = await fetch(`${url}/_me`).then(
    (r) => r.text(),
    () => "no answer",
  )

  if (!me.includes(`"email":"${login.toLowerCase()}"`))
    fail(`${url}/_me should be you (${login}), and it said: ${me.slice(0, 300)}`)

  console.log(`
OpenBelt is up for your tailnet: ${url} (you're ${login} there; each app on https://<app>--acme.${domainIn(env).domain}:${env.HTTPS_PORT}, and https://${host}:${env.HTTPS_PORT} still lands)

${commands(env, login, token)}

Upgrade it: bun run tailnet up [ref]. Undo an upgrade: bun run tailnet rollback. Stop it: bun run tailnet down. Log: bun run tailnet logs.`)
}

const rollback = async () => {
  const env = readEnv()
  const { current, previous } = readState()

  if (current === null || previous === null)
    fail("there's no earlier version to go back to (it goes back one up at a time)")

  const saved = flag("data")
    ? (existsSync(SNAPSHOTS) ? readdirSync(SNAPSHOTS) : [])
        .filter((d) => d.endsWith(`-${short(previous)}-${short(current)}`))
        .toSorted()
        .at(-1)
    : undefined

  if (flag("data") && saved === undefined)
    fail(`no snapshot from the up ${short(previous)} → ${short(current)} (they're in ${SNAPSHOTS})`)

  const previousRelease = ensureRelease(previous)

  if (!flag("data")) {
    refuseLostCallbacks(
      current,
      previous,
      `bun run tailnet rollback --data also puts the data back as it was before that up (writes since are lost), or go to a version that registers them: bun run tailnet up <ref>.`,
    )

    if (
      existsSync(join(DATA_DIR, namespaceOf(env), ".workspace-v1")) &&
      !existsSync(join(previousRelease, "packages", "platform", "src", "workspace.ts"))
    )
      fail(
        `${short(previous)} predates workspace storage (.workspace-v1), so it can't run on migrated data. Use bun run tailnet rollback --data to also restore the pre-upgrade data snapshot. Nothing changed.`,
      )
  }

  if (!runsReleases(previousRelease))
    fail(
      `${short(previous)} is older than this way of running OpenBelt, so rollback can't run it. The data from before the upgrade is in ${SNAPSHOTS}.`,
    )

  if (saved !== undefined) {
    unloadStack()
    snapshot(current, previous, join(SNAPSHOTS, saved))
  }

  console.log(
    `${short(current)} → ${short(previous)}${saved === undefined ? "" : `, with the data from ${saved}`}`,
  )

  const back = await switchBack(
    env,
    previous,
    saved === undefined ? undefined : join(SNAPSHOTS, saved),
  )

  if (!back) fail(`${short(previous)} didn't come up: bun run tailnet logs`)

  writeState({ current: previous, previous: current })
  console.log(`back on ${short(previous)}. bun run tailnet up goes forward again.`)
}

const status = async () => {
  if (!existsSync(ENV_FILE)) return console.log("not set up: bun run tailnet up")

  const env = readEnv()
  const url = urlOf(env)
  const { current, previous } = readState()
  const commit = await runs(inner(env))
  const door = (await runs(url)) !== undefined

  const behind =
    current === null ? undefined : gitIn(ROOT, "rev-list", "--count", `${current}..main`)

  console.log(
    commit === undefined
      ? `down: ${loaded(LABEL) ? `the service is loaded but ${inner(env)} doesn't answer (bun run tailnet logs)` : "the service isn't loaded (bun run tailnet up)"}`
      : `up: ${url} runs ${commit}${behind === undefined || behind === "0" ? "" : `, ${behind} commit${behind === "1" ? "" : "s"} behind main (bun run tailnet up)`}${door ? "" : `, but its front door doesn't answer there (bun run tailnet logs)`}`,
  )

  if (previous !== null) console.log(`before that: ${short(previous)} (bun run tailnet rollback)`)
}

const token = async () => {
  const env = readEnv()
  const { login } = tailscale()
  const user = rest[0] ?? login

  console.log(commands(env, user, await mint(env, user)))
}

const down = () => {
  unload(FRONT_LABEL)
  unloadStack()

  console.log(`stopped. The data stays in ${DATA_DIR}; bun run tailnet up starts it again.`)
}

if (command === "up") await up()
else if (command === "rollback") await rollback()
else if (command === "status") await status()
else if (command === "token") await token()
else if (command === "down") down()
else if (command === "logs")
  Bun.spawnSync(
    IS_LINUX
      ? [
          "journalctl",
          "--user",
          "-u",
          unitName(LABEL),
          flag("follow") ? "-f" : "-n50",
          "--no-pager",
        ]
      : ["tail", flag("follow") ? "-f" : "-n50", LOG],
    {
      stdio: ["inherit", "inherit", "inherit"],
    },
  )
else {
  console.error(
    "usage: bun run tailnet up [ref] [--drop] | rollback [--data] | status | token [email] | logs [--follow] | down",
  )
  process.exit(2)
}
