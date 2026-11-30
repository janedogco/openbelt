#!/usr/bin/env node
// OpenBelt Desktop doctor: is the host healthy on this computer, and if not, what to run. Plain Node, no Electron; works
// with the host down (static checks only). `node desktop/src/doctor.cjs [--json]`. Exit 1 if any check fails.
const { execFileSync } = require("node:child_process")

const fs = require("node:fs")

const os = require("node:os")

const path = require("node:path")

const { inspectApp, listCrashDumps, realPath } = require("./debug.cjs")

const { GrantStore, resolveConfigDir } = require("./grants.cjs")

const PORT = Number(process.env.OPENBELT_DESKTOP_PORT || 47821)

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * @typedef {{ status: "ok" | "warn" | "fail"; what: string; fix?: string }} DoctorCheck
 * @typedef {{
 *   host: {
 *     pid: number
 *     version: string | null
 *     uptimeSec: number
 *     appShimServer: string | null
 *     bundle: string | null
 *     packaged: boolean
 *     translocated: boolean
 *   }
 *   displays: Array<{ id: number; bounds: import("electron").Rectangle }>
 *   windows: Array<{
 *     id: number
 *     kind: string
 *     title: string
 *     bounds: import("electron").Rectangle
 *     visible: boolean
 *     fullyOnDisplay: boolean
 *   }>
 *   sheets: Array<{ app: string; reason: string; openedAt: string }>
 *   apps: Array<import("./types.d.ts").InspectedApp>
 *   syncs: Array<import("./types.d.ts").DeviceSyncState>
 *   crashDumps: { dir: string | null }
 * }} DebugReport
 * @typedef {{ up: boolean; error?: string; debug?: DebugReport }} DebugProbe
 */

/** @type {Array<DoctorCheck>} */
const checks = []

/** @param {string} what */
const ok = (what) => checks.push({ status: "ok", what })

/** @param {string} what @param {string} fix */
const warn = (what, fix) => checks.push({ status: "warn", what, fix })

/** @param {string} what @param {string} fix */
const fail = (what, fix) => checks.push({ status: "fail", what, fix })

/**
 * @param {string} cmd
 * @param {ReadonlyArray<string>} args
 * @returns {{ ok: true; out: string } | { ok: false; out: string; err: string }}
 */
const run = (cmd, args) => {
  try {
    return {
      ok: true,
      out: execFileSync(cmd, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 20_000,
        maxBuffer: 256 * 1024 * 1024,
      }),
    }
  } catch (err) {
    const obj =
      err && typeof err === "object"
        ? /** @type {{ stdout?: unknown; stderr?: unknown; message?: unknown }} */ (err)
        : {}

    return {
      ok: false,
      out: typeof obj.stdout === "string" ? obj.stdout : "",
      err:
        typeof obj.stderr === "string"
          ? obj.stderr
          : typeof obj.message === "string"
            ? obj.message
            : String(err),
    }
  }
}

/**
 * @param {string} configDir
 * @returns {Promise<DebugProbe>}
 */
async function fetchDebug(configDir) {
  /** @type {string | null} */
  let token = null

  try {
    token = fs.readFileSync(path.join(configDir, "debug-token"), "utf8").trim()
  } catch {}

  try {
    /** @type {Record<string, string>} */
    const headers = {}

    if (token) headers["x-openbelt-debug-token"] = token

    const res = await fetch(`http://127.0.0.1:${PORT}/debug?events=50`, {
      headers,
      signal: AbortSignal.timeout(3000),
    })

    if (res.status === 401) return { up: true, error: "the host refused the token in debug-token" }

    if (!res.ok) return { up: true, error: `GET /debug answered ${res.status}` }

    /** @type {DebugReport} */
    const debug = await res.json()

    return { up: true, debug }
  } catch (err) {
    const cause = err && typeof err === "object" && "cause" in err ? err.cause : null

    const code =
      cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
        ? cause.code
        : null

    return { up: false, error: code || (err instanceof Error ? err.message : String(err)) }
  }
}

/**
 * @param {DebugProbe} probe
 * @param {string} configDir
 */
function checkHost(probe, configDir) {
  if (!probe.up) {
    return fail(
      `host not running on 127.0.0.1:${PORT} (${probe.error ?? "down"})`,
      startHint(configDir),
    )
  }

  if (probe.error || !probe.debug) {
    return fail(
      `host answers but ${probe.error ?? "returned no payload"}`,
      "restart the host so it writes a new debug-token",
    )
  }

  const shimInfo = probe.debug.host.appShimServer
    ? `, appShim server "${probe.debug.host.appShimServer}"`
    : ""

  return ok(
    `host running: pid ${probe.debug.host.pid}, ${probe.debug.host.version ?? "unknown"}, up ${probe.debug.host.uptimeSec}s${shimInfo}`,
  )
}

const DEFAULT_PORT = 47821

/**
 * How to start the host this doctor checks. Another port or config is a test or second host: never the person's launchd one.
 * @param {string} configDir
 * @returns {string}
 */
function startHint(configDir) {
  if (PORT !== DEFAULT_PORT || process.env.OPENBELT_DESKTOP_HOME) {
    return `start the host for this config: OPENBELT_DESKTOP_HOME="${configDir}" OPENBELT_DESKTOP_PORT=${PORT} electron apps/desktop/ (not the default host on ${DEFAULT_PORT})`
  }

  return process.platform === "darwin"
    ? "open -a 'OpenBelt Desktop' (or launchctl kickstart gui/$(id -u)/com.openbelt.desktop-host)"
    : "start it: electron apps/desktop/ (or the installed OpenBelt Desktop)"
}

/**
 * @param {DebugReport} debug
 */
function checkSyncs(debug) {
  for (const s of debug.syncs) {
    const age = s.lastPollAt ? Date.now() - Date.parse(s.lastPollAt) : Infinity

    if (s.signedIn === false) {
      fail(
        `sync ${s.workspace}: signed out (${s.lastStatus ?? "unknown"})`,
        "sign in to the workspace from the host's tray",
      )
    } else if (age > 30_000) {
      fail(
        `sync ${s.workspace}: last poll ${s.lastPollAt ?? "never"}${s.lastError ? ` (${s.lastError})` : ""}`,
        "check the workspace is reachable; the host retries every 5 s",
      )
    } else {
      ok(
        `sync ${s.workspace}: signed in, polled ${Math.round(age / 1000)}s ago, device ${s.deviceId}`,
      )
    }
  }
}

/**
 * @param {DebugReport["windows"][number]} win
 * @param {DebugReport["displays"]} displays
 * @returns {boolean}
 */
function isTilingWmParked(win, displays) {
  if (process.platform !== "darwin" || win.kind !== "app") return false

  const b = win.bounds

  return (displays || []).some((d) => {
    const db = d.bounds
    const rightEdge = b.x >= db.x + db.width - 2 && b.x <= db.x + db.width + 2
    const leftEdge = b.x + b.width >= db.x - 2 && b.x + b.width <= db.x + 2
    const bottomCorner = b.y >= db.y + db.height - 48 && b.y <= db.y + db.height + 2

    return (rightEdge || leftEdge) && bottomCorner
  })
}

/**
 * @param {DebugReport} debug
 */
function checkWindows(debug) {
  const off = debug.windows.filter((w) => w.visible && !w.fullyOnDisplay)

  if (off.length === 0) ok(`${debug.windows.length} window(s), all on a display`)

  for (const w of off) {
    if (isTilingWmParked(w, debug.displays)) {
      warn(
        `${w.kind} window ${w.id} "${w.title}" at ${JSON.stringify(w.bounds)} appears parked on another workspace by a tiling WM`,
        "focus its workspace to inspect it on screen",
      )
    } else {
      fail(
        `${w.kind} window ${w.id} "${w.title}" at ${JSON.stringify(w.bounds)} is not fully on a display`,
        "it was placed off-screen: see displays in /debug and the sheet.shown event",
      )
    }
  }

  for (const s of debug.sheets) {
    const mins = (Date.now() - Date.parse(s.openedAt)) / 60_000

    if (mins > 10) {
      fail(
        `sheet for ${s.app} open ${Math.round(mins)} min`,
        "answer it, or POST /debug/act {window:'sheet',action:'cancel'}",
      )
    } else {
      ok(`sheet open for ${s.app} (${s.reason}, ${Math.round(mins * 60)}s)`)
    }
  }
}

/**
 * @param {ReadonlyArray<import("./types.d.ts").InspectedApp>} apps
 */
function checkApps(apps) {
  if (apps.length === 0) ok("no apps installed")

  for (const a of apps) {
    const name = a.slug || a.origin

    if (!a.exists || !a.shimPath) {
      fail(`${name}: missing shim ${a.shimPath ?? "none"}`, "reinstall the app from OpenBelt")
      continue
    }

    if (process.platform === "darwin") {
      if (a.hasLegacyFrameworks) {
        fail(
          `${name}: legacy per-process shim with Contents/Frameworks`,
          "reinstall the app to cut over to AppShimHost",
        )
        continue
      }

      if (!a.appShimHostPath || !a.appShimHostExists) {
        fail(
          `${name}: AppShimHost target missing (${a.appShimHostPath ?? "none"})`,
          "reinstall the app from OpenBelt",
        )
        continue
      }

      if (!a.cdhash) {
        fail(`${name}: missing recorded cdhash`, "reinstall the app from OpenBelt")
        continue
      }

      const sign = run("codesign", ["--verify", a.shimPath])

      if (!sign.ok) {
        fail(
          `${name}: codesign --verify failed: ${sign.err.trim()}`,
          "reinstall the app from OpenBelt",
        )
        continue
      }

      ok(`${name}: AppShimHost bundle verified (${a.appShimServerName || "default"})`)
    } else {
      if (!a.exec) {
        fail(`${name}: launcher missing --open-app= Exec line`, "reinstall the app from OpenBelt")
        continue
      }

      if (!a.exec.exists) {
        fail(
          `${name}: launcher Exec ${a.exec.path} does not exist`,
          "reinstall the app from OpenBelt",
        )
        continue
      }

      if (!a.exec.rootExists) {
        fail(
          `${name}: launcher app root ${a.exec.root ?? "none"} does not exist`,
          "reinstall the app from OpenBelt",
        )
        continue
      }

      ok(`${name}: single-host launcher ready`)
    }
  }
}

/**
 * @param {DebugReport | null} debug
 * @param {import("./types.d.ts").GrantStoreLike} store
 */
function checkMac(debug, store) {
  const bundle = debug?.host.bundle || store.listApps().find((a) => a.hostApp)?.hostApp || null

  if (bundle && debug?.host.packaged) {
    const sign = run("codesign", ["--verify", "--deep", "--strict", bundle])

    if (sign.ok) ok(`host bundle signed: ${bundle}`)
    else
      fail(`host bundle codesign --verify failed: ${sign.err.trim()}`, "reinstall OpenBelt Desktop")
  }

  if (bundle) {
    if (debug?.host.translocated || bundle.includes("/AppTranslocation/")) {
      fail(
        `host bundle is running under macOS App Translocation (${bundle})`,
        "move OpenBelt Desktop.app into /Applications and reopen it",
      )
    }

    const q = run("xattr", ["-p", "com.apple.quarantine", bundle])

    if (q.ok)
      warn(
        `host bundle is quarantined (${q.out.trim()})`,
        `xattr -dr com.apple.quarantine "${bundle}"`,
      )
    else ok("host bundle not quarantined")
  }

  const dump = run(LSREGISTER, ["-dump"])

  if (dump.ok) {
    const apps = store.listApps()

    /** @type {Set<string>} */
    const ours = new Set()

    for (const a of apps) {
      if (a.shimPath) ours.add(path.dirname(realPath(a.shimPath)))
    }

    ours.add(
      realPath(
        process.env.OPENBELT_APPS_DIR || path.join(os.homedir(), "Applications", "OpenBelt Apps"),
      ),
    )
    let stale = 0

    for (const block of dump.out.split(/\n-{10,}\n/)) {
      const id = /^identifier:\s+(com\.openbelt\.app\.\S+)/m.exec(block)?.[1]
      const p = /^path:\s+(.+?)(?:\s+\(0x[0-9a-f]+\))?$/m.exec(block)?.[1]

      if (!id || !p || fs.existsSync(p)) continue

      stale++
      const fix = `${LSREGISTER} -u "${p}"`

      if (ours.has(path.dirname(p))) fail(`stale registration ${id} at ${p}`, fix)
      else warn(`stale registration ${id} at ${p} (not this config's apps folder)`, fix)
    }

    if (stale === 0) ok("no stale LaunchServices registrations")
  } else warn(`lsregister -dump failed: ${dump.err.trim()}`, "run it by hand")

  const uid = typeof process.getuid === "function" ? process.getuid() : 0
  const agent = run("launchctl", ["print", `gui/${uid}/com.openbelt.desktop-host`])

  if (agent.ok) {
    const state = /^\s*state = (.+)$/m.exec(agent.out)?.[1] ?? "unknown"
    const lastExit = /^\s*last exit code = (.+)$/m.exec(agent.out)?.[1]

    if (state === "running") ok(`launchd agent com.openbelt.desktop-host running`)
    else
      warn(
        `launchd agent com.openbelt.desktop-host is ${state}${lastExit ? `, last exit ${lastExit}` : ""}`,
        "launchctl kickstart gui/$(id -u)/com.openbelt.desktop-host",
      )
  } else
    warn(
      "launchd agent com.openbelt.desktop-host not loaded",
      "fine in development; the installed host loads it at login",
    )
}

/**
 * @param {DebugReport | null} debug
 * @param {import("./types.d.ts").GrantStoreLike} store
 * @param {string} configDir
 */
function checkCrashes(debug, store, configDir) {
  const since = Date.now() - DAY_MS

  const hostStartMs =
    debug?.host?.uptimeSec != null ? Date.now() - debug.host.uptimeSec * 1000 : null

  /** @type {Array<string>} */
  const recent = []

  /** @type {Array<string>} */
  const older = []

  /** @param {number} mtimeMs @param {string} label */
  const record = (mtimeMs, label) => {
    if (hostStartMs !== null && mtimeMs >= hostStartMs) recent.push(label)
    else older.push(label)
  }

  if (process.platform === "darwin") {
    /** @type {Set<string>} */
    const names = new Set(["Electron", "OpenBelt Desktop"])

    for (const a of store.listApps()) {
      if (a.name) names.add(a.name)
    }

    const dir = path.join(os.homedir(), "Library", "Logs", "DiagnosticReports")

    /** @type {Array<string>} */
    let files = []

    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith(".ips"))
    } catch {}

    for (const f of files) {
      const full = path.join(dir, f)
      const st = fs.statSync(full)

      if (st.mtimeMs < since) continue

      /** @type {{ bundleID?: string; app_name?: string; name?: string }} */
      let head = {}

      /** @type {{ bundleInfo?: { CFBundleIdentifier?: string }; coalitionName?: string; procName?: string }} */
      let body = {}

      try {
        const text = fs.readFileSync(full, "utf8")
        const cut = text.indexOf("\n")
        head = JSON.parse(cut === -1 ? text : text.slice(0, cut))

        if (cut !== -1) body = JSON.parse(text.slice(cut + 1))
      } catch {}

      const ids = [head.bundleID, body.bundleInfo?.CFBundleIdentifier, body.coalitionName].map(
        (v) => v || "",
      )

      const proc = body.procName || head.app_name || head.name || f.split("-")[0] || ""

      if (names.has(proc) || ids.some((id) => id.startsWith("com.openbelt.")))
        record(st.mtimeMs, `${proc} (${ids.find(Boolean) || "no bundle id"}): ${full}`)
    }
  }

  const dumpDirs = new Set([path.join(configDir, "profiles")])

  if (debug?.crashDumps.dir) dumpDirs.add(debug.crashDumps.dir)

  for (const d of dumpDirs) {
    for (const f of listCrashDumps(d)) {
      const mtimeMs = Date.parse(f.time)

      if (mtimeMs >= since) record(mtimeMs, `minidump ${path.join(d, f.name)} (${f.size} B)`)
    }
  }

  if (recent.length === 0 && older.length === 0) {
    ok("no crash reports in the last 24 h")
  } else {
    if (recent.length > 0) {
      warn(
        `${recent.length} crash report(s) since host start:\n    ${recent.join("\n    ")}`,
        "read the newest; the event log has what led up to it",
      )
    }

    if (older.length > 0) {
      warn(
        `${older.length} older crash report(s) (<24 h, before current host start):\n    ${older.join("\n    ")}`,
        "historical reports from prior runs",
      )
    }
  }
}

async function main() {
  const json = process.argv.includes("--json")
  const configDir = resolveConfigDir()
  const store = new GrantStore(configDir)
  const probe = await fetchDebug(configDir)
  const debug = probe.debug ?? null

  checkHost(probe, configDir)

  if (debug) {
    checkSyncs(debug)
    checkWindows(debug)
    checkApps(debug.apps)
  } else {
    checkApps(store.listApps().map((rec) => inspectApp(rec)))
  }

  if (process.platform === "darwin") checkMac(debug, store)
  checkCrashes(debug, store, configDir)

  const failed = checks.some((c) => c.status === "fail")

  /** @type {Record<"ok" | "warn" | "fail", string>} */
  const mark = { ok: "✅", warn: "⚠️", fail: "❌" }

  process.stdout.write(
    json
      ? `${JSON.stringify({ ok: !failed, configDir, port: PORT, hostUp: Boolean(debug), checks }, null, 2)}\n`
      : [
          `OpenBelt Desktop doctor (${configDir}, port ${PORT})`,
          ...checks.map((c) => `${mark[c.status]} ${c.what}${c.fix ? ` — ${c.fix}` : ""}`),
          "",
        ].join("\n"),
  )

  process.exitCode = failed ? 1 : 0
}

void main()
