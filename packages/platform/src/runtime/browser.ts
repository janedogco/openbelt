// check_app's browser: local headless Chrome (default), Cloudflare Browser Run (OPENBELT_BROWSER=cloudflare),
// another remote CDP endpoint (OPENBELT_BROWSER=cdp), or disabled (OPENBELT_BROWSER=off).
// Local Chrome uses OPENBELT_CHROME_PATH, else the usual places for the OS.
import { chownSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Context from "effect/Context"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { type Browser as Chrome, chromium } from "playwright-core"
import { startEgress } from "./egress.ts"
import { say } from "./observe.ts"
import { text } from "./settings.ts"

export type BrowserLauncher = {
  /** A fresh headless Chrome with a profile of its own, gone when it closes. */
  readonly launch: () => Promise<{ readonly browser: Chrome; readonly close: () => Promise<void> }>
}

export class Browser extends Context.Service<Browser, BrowserLauncher>()("openbelt/Browser") {}

const CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
]

const chromePath = (): string => {
  const set = text("OPENBELT_CHROME_PATH", "")

  if (set !== "") return set

  const pinned = chromium.executablePath()
  const found = existsSync(pinned) ? pinned : CANDIDATES.find((path) => existsSync(path))

  if (found === undefined) {
    throw new Error(
      "check_app needs Chrome and none was found: install it, or set OPENBELT_CHROME_PATH to its executable",
    )
  }

  return found
}

let egress: Promise<number> | undefined

/** The uid Chrome runs as when the platform is root: its own, not the sandboxes' (65534), so neither can reach the other. */
const CHROME_UID = 990

const root = process.getuid?.() === 0

let wrapperPath: string | undefined

const shellSingleQuoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

/** How root's Chrome becomes CHROME_UID: hands Playwright's profile directory to it and starts Chrome with nothing of the platform's environment. */
const asChromeUser = () =>
  `for a in "$@"; do case "$a" in --user-data-dir=*) chown -RP -- ${CHROME_UID}:${CHROME_UID} "\${a#--user-data-dir=}";; esac; done
exec setpriv --reuid=${CHROME_UID} --regid=${CHROME_UID} --clear-groups --inh-caps=-all --bounding-set=-all env -i HOME="$HOME" PATH=/usr/bin:/bin LANG=C.UTF-8 ${shellSingleQuoted(chromePath())} "$@"`

/**
 * Chrome starts through a wrapper that turns core files off: a page past its heap (PAGE_HEAP_MB) crashes its renderer, and on Linux
 * with Chrome's own sandbox the kernel handed the machine's core handler (systemd-coredump) a dump of it first, which took 50-58 s
 * and up to 18 GB, all the while the page neither loaded nor crashed: check_app timed out instead of saying the page crashed. A core
 * file would also hold what the page held (its data, its cookies).
 *
 * Under root (a container), the wrapper also becomes CHROME_UID. Chrome's own sandbox then works where the container's seccomp
 * profile allows user namespaces (deploy/seccomp.json), and a renderer that broke out of it is a user without the platform's
 * secrets, its data directory (localdb.ts) or its processes' internal servers (internal-key.ts).
 */
const wrapper = (): string => {
  if (wrapperPath !== undefined) return wrapperPath

  // Its user's alone (0700): nothing else on the machine can change what the platform runs.
  const dir = mkdtempSync(join(tmpdir(), "openbelt-chrome-"))

  const path = join(dir, "chrome")

  writeFileSync(
    path,
    `#!/bin/sh
ulimit -c 0
${root ? asChromeUser() : `exec ${shellSingleQuoted(chromePath())} "$@"`}
`,
    { mode: 0o700 },
  )

  wrapperPath = path

  return path
}

/** Whether Chrome's own sandbox starts here: under root it needs user namespaces, which Docker's default seccomp profile refuses (and Ubuntu 24.04's AppArmor, in a container run apparmor=unconfined). */
let sandboxWorks: boolean | undefined

/** The most JavaScript heap one page may hold, in MB. */
const PAGE_HEAP_MB = 512

const launchChrome = (proxy: number, sandbox: boolean, home: string) =>
  chromium.launchServer({
    host: "127.0.0.1",
    timeout: 10_000,
    executablePath: wrapper(),
    headless: true,
    chromiumSandbox: sandbox,
    env: { PATH: "/usr/bin:/bin", HOME: home },
    // Its own signal listeners only close Chrome, and swallowed the platform's exit (shutdown.ts).
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    args: [
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-extensions",
      "--user-agent=Mozilla/5.0 Chrome/0 OpenBeltCheck/browser",
      // Chrome with a fresh profile asks macOS's keychain for its cookie key: not for a throwaway profile.
      "--use-mock-keychain",
      "--password-store=basic",
      // Every request through egress.ts, loopback names too (Chrome sends those straight out unless told not to), and no UDP
      // around it: WebRTC's. The image's managed policy says the same, which is what stopped it there (Dockerfile).
      `--proxy-server=http://127.0.0.1:${proxy}`,
      "--proxy-bypass-list=<-loopback>",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      // A page's JavaScript heap, at most (Chrome sets none): up to 6 browsers run at once (checks and pictures), and pages of 1.6 GB
      // each took a 4 GB container into swap. A page past it crashes, and the check says so.
      `--js-flags=--max-old-space-size=${PAGE_HEAP_MB}`,
    ],
  })

const allowNoSandbox = () => {
  const value = text("OPENBELT_CHROME_ALLOW_NO_SANDBOX", "").toLowerCase()

  return value === "1" || value === "on" || value === "true"
}

/** Chrome with its own sandbox, or, only when OPENBELT_CHROME_ALLOW_NO_SANDBOX=on under root, without it (still as CHROME_UID). */
const startChrome = async (proxy: number, home: string) => {
  if (sandboxWorks !== false) {
    try {
      const server = await launchChrome(proxy, true, home)

      sandboxWorks = true

      return server
    } catch (error) {
      if (sandboxWorks === true || !root || !allowNoSandbox()) throw error

      sandboxWorks = false
      say(
        "warn",
        "browser: Chrome's own sandbox can't start here (user namespaces are refused), running without it because OPENBELT_CHROME_ALLOW_NO_SANDBOX is set; deploy/seccomp.json allows the sandbox (docs/running.md, \"check_app's browser\")",
      )
    }
  }

  return await launchChrome(proxy, false, home)
}

const CloudflareSession = Schema.Struct({
  sessionId: Schema.String,
  webSocketDebuggerUrl: Schema.optionalKey(Schema.String),
})

const CloudflareEnvelope = Schema.Struct({
  result: Schema.optionalKey(CloudflareSession),
  sessionId: Schema.optionalKey(Schema.String),
  webSocketDebuggerUrl: Schema.optionalKey(Schema.String),
})

const decodeCloudflareSession = Schema.decodeUnknownOption(CloudflareEnvelope)

const CloudflareErrors = Schema.Struct({
  errors: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        code: Schema.optionalKey(Schema.Number),
        message: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
})

const decodeCloudflareErrors = Schema.decodeUnknownOption(CloudflareErrors)

const CF_DEFAULT_API = "https://api.cloudflare.com/client/v4"

const CF_KEEP_ALIVE_DEFAULT_MS = 120_000

const CF_KEEP_ALIVE_MIN_MS = 10_000

const CF_KEEP_ALIVE_MAX_MS = 1_200_000

const REMOTE_CONNECT_TIMEOUT_MS = 15_000

const REMOTE_CLOSE_TIMEOUT_MS = 5_000

let remoteLogged = false

const browserMode = (): "local" | "cloudflare" | "cdp" | "off" => {
  const raw = text("OPENBELT_BROWSER", "local").trim().toLowerCase()

  if (raw === "" || raw === "local") return "local"

  if (raw === "cloudflare" || raw === "cdp" || raw === "off") return raw

  throw new Error(
    `OPENBELT_BROWSER=${raw} isn't valid: use "local" (default), "cloudflare", "cdp", or "off"`,
  )
}

const keepAliveMs = (): number => {
  const raw = text("OPENBELT_BROWSER_CF_KEEP_ALIVE_MS", "")

  if (raw === "") return CF_KEEP_ALIVE_DEFAULT_MS

  const parsed = Number(raw)

  if (!Number.isFinite(parsed)) return CF_KEEP_ALIVE_DEFAULT_MS

  return Math.min(CF_KEEP_ALIVE_MAX_MS, Math.max(CF_KEEP_ALIVE_MIN_MS, Math.round(parsed)))
}

const allowedDomainsOf = (): ReadonlyArray<string> =>
  text("OPENBELT_BROWSER_CF_ALLOWED_DOMAINS", "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")

const withTimeout = <A>(promise: Promise<A>, ms: number) =>
  Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      setTimeout(() => resolve(undefined), ms)
    }),
  ])

const wsBaseOf = (apiBase: string) =>
  apiBase.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://")

const launchCloudflare = async (): Promise<{
  readonly browser: Chrome
  readonly close: () => Promise<void>
}> => {
  const account = text("OPENBELT_BROWSER_CF_ACCOUNT", "").trim()
  const token = text("OPENBELT_BROWSER_CF_TOKEN", "").trim()

  if (account === "" || token === "") {
    throw new Error(
      "OPENBELT_BROWSER=cloudflare needs OPENBELT_BROWSER_CF_ACCOUNT and OPENBELT_BROWSER_CF_TOKEN (a Cloudflare API token with Browser Rendering Edit)",
    )
  }

  const apiBase = text("OPENBELT_BROWSER_CF_API", CF_DEFAULT_API).replace(/\/+$/, "")
  const basePath = `${apiBase}/accounts/${encodeURIComponent(account)}/browser-rendering/devtools/browser`
  const domains = allowedDomainsOf()
  const headers = { Authorization: `Bearer ${token}` }

  const init: RequestInit = {
    method: "POST",
    headers: domains.length > 0 ? { ...headers, "content-type": "application/json" } : headers,
    signal: AbortSignal.timeout(REMOTE_CONNECT_TIMEOUT_MS),
  }

  if (domains.length > 0) {
    init.body = JSON.stringify({
      guardrails: {
        allowedDomains: domains,
        allowedDomainSets: ["common-cdns"],
      },
    })
  }

  const response = await fetch(`${basePath}?keep_alive=${keepAliveMs()}`, init)

  if (!response.ok) {
    const body = await response.text().catch(() => "")

    if (response.status === 429) {
      const retry = response.headers.get("retry-after")

      throw new Error(
        `Cloudflare Browser Run is rate-limited (429)${retry === null ? "" : `; retry in ${retry}s`}`,
      )
    }

    let detail = ""

    try {
      const parsed = decodeCloudflareErrors(JSON.parse(body))

      if (Option.isSome(parsed) && (parsed.value.errors?.length ?? 0) > 0) {
        detail = `: ${parsed.value.errors?.map((e) => e.message ?? String(e.code ?? "")).join("; ")}`
      }
    } catch {
      // non-JSON error body
    }

    throw new Error(
      `Cloudflare Browser Run failed to start a session (HTTP ${response.status})${detail}`,
    )
  }

  const decoded = decodeCloudflareSession(await response.json())

  const session = Option.isSome(decoded)
    ? (decoded.value.result ??
      (decoded.value.sessionId === undefined
        ? undefined
        : {
            sessionId: decoded.value.sessionId,
            webSocketDebuggerUrl: decoded.value.webSocketDebuggerUrl,
          }))
    : undefined

  if (session === undefined || session.sessionId === "") {
    throw new Error("Cloudflare Browser Run returned no sessionId")
  }

  const wsEndpoint =
    session.webSocketDebuggerUrl ?? `${wsBaseOf(basePath)}/${encodeURIComponent(session.sessionId)}`

  const deleteSession = async () => {
    try {
      const del = await fetch(`${basePath}/${encodeURIComponent(session.sessionId)}`, {
        method: "DELETE",
        headers,
        signal: AbortSignal.timeout(REMOTE_CLOSE_TIMEOUT_MS),
      })

      if (!del.ok && del.status !== 404) {
        say("warn", `browser: Cloudflare session delete answered ${del.status}`)
      }
    } catch (cause) {
      say(
        "warn",
        `browser: Cloudflare session delete failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      )
    }
  }

  let connected: Chrome | undefined

  try {
    connected = await chromium.connectOverCDP(wsEndpoint, {
      headers,
      timeout: REMOTE_CONNECT_TIMEOUT_MS,
    })
  } catch (cause) {
    await deleteSession()
    throw cause
  }

  if (!remoteLogged) {
    remoteLogged = true
    say(
      "info",
      `browser: using Cloudflare Browser Run (account ${account.slice(0, 8)}...${domains.length > 0 ? `, ${domains.length} guardrail domain(s)` : ""})`,
    )
  }

  let closed = false

  const close = async () => {
    if (closed) return

    closed = true

    try {
      if (connected !== undefined)
        await withTimeout(
          connected.close().catch(() => {}),
          REMOTE_CLOSE_TIMEOUT_MS,
        )
    } finally {
      await deleteSession()
    }
  }

  return { browser: connected, close }
}

const launchCdp = async (): Promise<{
  readonly browser: Chrome
  readonly close: () => Promise<void>
}> => {
  const endpoint = text("OPENBELT_BROWSER_CDP_URL", "").trim()

  if (endpoint === "") {
    throw new Error("OPENBELT_BROWSER=cdp needs OPENBELT_BROWSER_CDP_URL")
  }

  const token = text("OPENBELT_BROWSER_CDP_TOKEN", "").trim()

  const connected =
    token === ""
      ? await chromium.connectOverCDP(endpoint, { timeout: REMOTE_CONNECT_TIMEOUT_MS })
      : await chromium.connectOverCDP(endpoint, {
          headers: { Authorization: `Bearer ${token}` },
          timeout: REMOTE_CONNECT_TIMEOUT_MS,
        })

  if (!remoteLogged) {
    remoteLogged = true
    say("info", "browser: using remote CDP endpoint (OPENBELT_BROWSER=cdp)")
  }

  let closed = false

  const close = async () => {
    if (closed) return

    closed = true
    await withTimeout(
      connected.close().catch(() => {}),
      REMOTE_CLOSE_TIMEOUT_MS,
    )
  }

  return { browser: connected, close }
}

const launchLocal = async (): Promise<{
  readonly browser: Chrome
  readonly close: () => Promise<void>
}> => {
  egress ??= startEgress()

  const proxy = await egress
  const home = mkdtempSync(join(tmpdir(), "openbelt-chrome-home-"))

  if (root) chownSync(home, CHROME_UID, CHROME_UID)

  let server: Awaited<ReturnType<typeof startChrome>>

  try {
    server = await startChrome(proxy, home)
  } catch (error) {
    rmSync(home, { recursive: true, force: true })
    throw error
  }

  // Next in line after the sandboxes (1000) for the kernel's out-of-memory killer, before the platform's processes (0). Set
  // once it runs: Chrome sets its own at start (its renderers 300).
  if (root) {
    try {
      writeFileSync(`/proc/${server.process().pid}/oom_score_adj`, "800")
    } catch {
      // gone already, or not allowed: the kernel picks as it would
    }
  }

  const guard = Bun.spawn(
    [process.execPath, join(import.meta.dir, "browser-lifeline.ts"), String(server.process().pid)],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    },
  )

  // Killed, not closed: its profile is thrown away, so nothing needs Chrome's own shutdown, which took 100-230 ms and now and then
  // hung until a kill at 5 s. A kill takes about 20 ms, ends its helper processes and its port, removes its profile, and runs no
  // page's unload handlers (a beacon the page would send as it closed).
  const close = async () => {
    try {
      await server.kill()
    } finally {
      guard.kill()
      await guard.exited
      rmSync(home, { recursive: true, force: true })
    }
  }

  try {
    const ready = guard.stdout.getReader()

    try {
      const signal = await ready.read()

      if (signal.done) throw new Error("browser watchdog exited before it was ready")
    } finally {
      ready.releaseLock()
    }

    return { browser: await chromium.connect(server.wsEndpoint(), { timeout: 5000 }), close }
  } catch (cause) {
    await close()
    throw cause
  }
}

export const browser: BrowserLauncher = {
  launch: async () => {
    const mode = browserMode()

    if (mode === "off") {
      throw new Error("check_app's browser is disabled on this server (OPENBELT_BROWSER=off)")
    }

    if (mode === "cloudflare") return await launchCloudflare()

    if (mode === "cdp") return await launchCdp()

    return await launchLocal()
  },
}
