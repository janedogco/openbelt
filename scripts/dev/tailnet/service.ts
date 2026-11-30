import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { writePrivateAtomic } from "@openbelt/runtime/private-file"
import {
  DOMAIN,
  ENGINE_LABEL,
  fail,
  FRONT_LABEL,
  IS_LINUX,
  LABEL,
  must,
  NAME,
  SHARE,
} from "./paths.ts"

/** Seconds the service manager lets a service stop before killing it (the platform stops within 22). */
const EXIT_TIMEOUT = 60

export const unitName = (label: string) =>
  label === FRONT_LABEL ? `openbelt-${NAME}-front.service` : `openbelt-${NAME}.service`

const unitPath = (label: string) => join(homedir(), ".config", "systemd", "user", unitName(label))

const serviceEnvPath = (label: string) => join(SHARE, `${unitName(label)}.env`)

const systemdArg = (arg: string) =>
  /[\s"'\\]/.test(arg) ? `"${arg.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` : arg

export const loaded = (label: string) => {
  if (IS_LINUX) {
    if (label === ENGINE_LABEL) return false

    const state = Bun.spawnSync(
      ["systemctl", "--user", "show", "-p", "ActiveState", "--value", unitName(label)],
      { stdin: "ignore" },
    )
      .stdout.toString()
      .trim()

    return state !== "" && state !== "inactive" && state !== "failed"
  }

  return Bun.spawnSync(["launchctl", "print", `${DOMAIN}/${label}`]).exitCode === 0
}

/**
 * Stop a service and wait until the service manager has let it go: launchctl bootout returns while it is still
 * stopping its tree, and loading it again before then fails. A service has EXIT_TIMEOUT seconds
 * after SIGTERM before it is killed, and this waits a little longer.
 */
export const unload = (label: string) => {
  if (!loaded(label)) return

  if (IS_LINUX) {
    Bun.spawnSync(["systemctl", "--user", "stop", unitName(label)], { stdin: "ignore" })
  } else {
    Bun.spawnSync(["launchctl", "bootout", `${DOMAIN}/${label}`])
  }

  const deadline = Date.now() + (EXIT_TIMEOUT + 15) * 1000

  while (loaded(label) && Date.now() < deadline) Bun.sleepSync(200)

  if (loaded(label))
    fail(
      IS_LINUX
        ? `systemd didn't stop ${unitName(label)} within ${EXIT_TIMEOUT + 15}s: systemctl --user status ${unitName(label)}`
        : `launchd didn't stop ${label} within ${EXIT_TIMEOUT + 15}s: launchctl print ${DOMAIN}/${label}`,
    )
}

const plistPath = (label: string) => join(homedir(), "Library", "LaunchAgents", `${label}.plist`)

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;")

const renderLinuxService = (
  label: string,
  program: ReadonlyArray<string>,
  cwd: string,
  extra: Readonly<Record<string, string | undefined>>,
) => {
  const defined = Object.entries(extra).flatMap(([k, v]) =>
    v === undefined ? [] : [[k, v] as const],
  )

  const isFront = label === FRONT_LABEL

  const envText = `${[["OPENBELT_TAILNET", NAME] as const, ...defined]
    .map(([k, v]) => `${k}=${v}`)
    .join("\n")}\n`

  const envPath = serviceEnvPath(label)

  const unitText = `[Unit]
Description=OpenBelt Tailnet ${isFront ? "Front Door" : "Platform"} (${NAME})
After=network-online.target${isFront ? ` ${unitName(LABEL)}` : ""}
${isFront ? `Wants=${unitName(LABEL)}\n` : ""}
[Service]
Type=simple
WorkingDirectory=${cwd}
Environment=PATH=${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin
EnvironmentFile=${envPath}
ExecStart=${program.map(systemdArg).join(" ")}
Restart=always
RestartSec=2
TimeoutStopSec=${EXIT_TIMEOUT}

[Install]
WantedBy=default.target
`

  return { envPath, envText, unitFile: unitPath(label), unitText }
}

const renderMacPlist = (
  label: string,
  program: ReadonlyArray<string>,
  cwd: string,
  log: string,
  extra: Readonly<Record<string, string | undefined>>,
) => {
  const defined = Object.entries(extra).flatMap(([k, v]) =>
    v === undefined ? [] : [[k, v] as const],
  )

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    ${program.map((a) => `<string>${xml(a)}</string>`).join("")}
  </array>
  <key>WorkingDirectory</key><string>${xml(cwd)}</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${dirname(process.execPath)}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
    <key>OPENBELT_TAILNET</key><string>${NAME}</string>
    ${defined.map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join("\n    ")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ExitTimeOut</key><integer>${EXIT_TIMEOUT}</integer>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict></plist>
`
}

export const serviceMatches = (
  label: string,
  program: ReadonlyArray<string>,
  cwd: string,
  log: string,
  extra: Readonly<Record<string, string | undefined>> = {},
) => {
  if (IS_LINUX) {
    const { envPath, envText, unitFile, unitText } = renderLinuxService(label, program, cwd, extra)

    return (
      existsSync(envPath) &&
      readFileSync(envPath, "utf8") === envText &&
      existsSync(unitFile) &&
      readFileSync(unitFile, "utf8") === unitText
    )
  }

  const file = plistPath(label)

  return (
    existsSync(file) &&
    readFileSync(file, "utf8") === renderMacPlist(label, program, cwd, log, extra)
  )
}

/**
 * A launchd (macOS) or systemd --user (Linux) service, started at login and restarted if it stops; loaded fresh. `extra` is its
 * environment beyond PATH (the platform's secrets: its file is readable only by you).
 */
export const load = (
  label: string,
  program: ReadonlyArray<string>,
  cwd: string,
  log: string,
  extra: Readonly<Record<string, string | undefined>> = {},
) => {
  if (IS_LINUX) {
    const unit = unitName(label)
    const { envPath, envText, unitFile, unitText } = renderLinuxService(label, program, cwd, extra)

    writePrivateAtomic(envPath, envText)
    writePrivateAtomic(unitFile, unitText)
    must(["systemctl", "--user", "daemon-reload"])
    must(["systemctl", "--user", "enable", unit])
    must(["systemctl", "--user", "restart", unit])

    return
  }

  const plist = renderMacPlist(label, program, cwd, log, extra)

  writePrivateAtomic(plistPath(label), plist)
  unload(label)
  must(["launchctl", "bootstrap", DOMAIN, plistPath(label)])
}

/** What runs the platform from the release at `root`. */
export const platformProgram = (root: string) => {
  const appEntry = join(root, "apps", "platform", "src", "entry", "server.ts")
  const legacyEntry = join(root, "packages", "platform", "src", "entry", "server.ts")

  return [
    process.execPath,
    existsSync(appEntry)
      ? appEntry
      : existsSync(legacyEntry)
        ? legacyEntry
        : join(root, "packages", "platform", "src", "server.ts"),
  ]
}

/** Stops the platform (and a release from before's engine): nothing writes the data after this. */
export const unloadStack = () => {
  unload(LABEL)
  unload(ENGINE_LABEL)
}
