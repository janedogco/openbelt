// What the host did and what it holds, for an agent: an event log (memory and <configDir>/logs) and the pieces /debug and the
// doctor share. Plain Node: the doctor loads it without Electron. Events carry ids, origins, bounds and errors; never cookies,
// tokens, page content or form values.
const crypto = require("node:crypto")

const fs = require("node:fs")

const path = require("node:path")

const RING = 500

const ROTATE_BYTES = 5 * 1024 * 1024

/**
 * Format one structured event entry as a single readable terminal line.
 * @param {import("./types.d.ts").EventEntry | Record<string, unknown>} entry
 * @param {string} [prefix]
 * @returns {string}
 */
function formatEventLine(entry, prefix = "desktop") {
  const ts = typeof entry.t === "string" && entry.t.length >= 23 ? entry.t.slice(11, 23) : ""
  const event = typeof entry.event === "string" ? entry.event : "event"

  /** @type {Array<string>} */
  const parts = []

  for (const [k, v] of Object.entries(entry)) {
    if (k === "t" || k === "event" || v === undefined) continue

    if (typeof v === "string") {
      const compact = v.replace(/\s+/g, " ").trim()
      const clipped = compact.length > 140 ? `${compact.slice(0, 137)}...` : compact

      parts.push(
        /[\s"']/.test(clipped) || clipped === ""
          ? `${k}=${JSON.stringify(clipped)}`
          : `${k}=${clipped}`,
      )
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      parts.push(`${k}=${String(v)}`)
    } else {
      let json = ""

      try {
        json = JSON.stringify(v)
      } catch {
        json = "[unserializable]"
      }

      parts.push(`${k}=${json.length > 160 ? `${json.slice(0, 157)}...` : json}`)
    }
  }

  const head = ts ? `[${prefix} ${ts}] ${event}` : `[${prefix}] ${event}`

  return parts.length > 0 ? `${head} ${parts.join(" ")}` : head
}

/**
 * @param {string} file
 * @param {import("./types.d.ts").EventLogOptions} [opts]
 * @returns {import("./types.d.ts").EventLog}
 */
function createEventLog(file, opts = {}) {
  /** @type {Array<import("./types.d.ts").EventEntry>} */
  const ring = []
  const mirror = opts.mirror === true
  const mirrorFilter = typeof opts.mirrorFilter === "function" ? opts.mirrorFilter : null
  const prefix = typeof opts.prefix === "string" && opts.prefix !== "" ? opts.prefix : "desktop"
  fs.mkdirSync(path.dirname(file), { recursive: true })

  /**
   * @param {string} event
   * @param {Record<string, unknown>} [fields]
   * @returns {import("./types.d.ts").EventEntry}
   */
  const log = (event, fields = {}) => {
    /** @type {import("./types.d.ts").EventEntry} */
    const entry = { t: new Date().toISOString(), event, ...fields }
    ring.push(entry)

    if (ring.length > RING) ring.shift()

    try {
      const stat = fs.statSync(file, { throwIfNoEntry: false })

      if (stat && stat.size > ROTATE_BYTES) fs.renameSync(file, `${file}.1`)
      fs.appendFileSync(file, `${JSON.stringify(entry)}\n`)
    } catch {}

    if (mirror && (!mirrorFilter || mirrorFilter(event))) {
      try {
        process.stderr.write(`${formatEventLine(entry, prefix)}\n`)
      } catch {}
    }

    return entry
  }

  return { log, recent: (n = 100) => ring.slice(-Math.max(0, Math.min(RING, n))), file }
}

/**
 * One install's timeline: `mark(step)` notes the milliseconds since the click (or since the host heard of the install when
 * nothing was clicked here); `report(stage)` logs them all as one `install.timing` event, and `bun run desktop:timing` draws it.
 * @param {import("./types.d.ts").LogFn} log
 * @param {string | null} app
 * @param {number | null} [clickAt]
 * @returns {import("./types.d.ts").InstallTiming}
 */
function installTiming(log, app, clickAt = null) {
  const id = crypto.randomUUID().slice(0, 8)
  const startedAt = Date.now()

  const zero =
    clickAt !== null && Number.isFinite(clickAt) && clickAt > startedAt - 60_000
      ? clickAt
      : startedAt

  /** @type {Record<string, number>} */
  const marks = { start: startedAt - zero }

  /** @type {Record<string, string>} */
  const notes = {}

  return {
    mark(step, note) {
      if (!(step in marks)) marks[step] = Date.now() - zero

      if (note !== undefined) notes[step] = note
    },
    report(stage) {
      return log("install.timing", {
        id,
        app,
        stage,
        from: zero === startedAt ? "start" : "click",
        marks: { ...marks },
        notes: { ...notes },
      })
    },
  }
}

/**
 * @param {unknown} err
 * @returns {{ message: string; stack: string | undefined }}
 */
const errorFields = (err) => ({
  message: err instanceof Error ? err.message : String(err),
  stack: err instanceof Error ? err.stack : undefined,
})

/**
 * The code the host runs: package version plus a hash of its src/*.cjs.
 * @param {string} root
 * @returns {string | null}
 */
function codeVersion(root) {
  try {
    /** @type {{ version?: string }} */
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))

    const version = pkg.version || "0.0.0"
    const hash = crypto.createHash("sha256")
    const src = path.join(root, "src")

    for (const name of fs
      .readdirSync(src)
      .filter((n) => n.endsWith(".cjs"))
      .toSorted((a, b) => a.localeCompare(b))) {
      hash.update(name).update(fs.readFileSync(path.join(src, name)))
    }

    return `${version}+${hash.digest("hex").slice(0, 10)}`
  } catch {
    return null
  }
}

/**
 * @param {string} plist
 * @param {string} key
 * @returns {string | null}
 */
function readPlistString(plist, key) {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)

  return match?.[1] ?? null
}

/**
 * One installed app's shim/launcher as it is on disk now.
 * @param {import("./types.d.ts").AppRecord} rec
 * @returns {import("./types.d.ts").InspectedApp}
 */
function inspectApp(rec) {
  const shimPath = rec.shimPath || null
  const exists = Boolean(shimPath) && shimPath !== null && fs.existsSync(shimPath)

  /** @type {import("./types.d.ts").InspectedApp} */
  const out = {
    origin: rec.origin,
    slug: rec.slug,
    shimPath,
    bundleId: rec.bundleId ?? null,
    cdhash: rec.cdhash ?? null,
    hostApp: rec.hostApp ?? null,
    exists,
  }

  if (!exists || shimPath === null) return out

  if (shimPath.endsWith(".app")) {
    let plist = ""

    try {
      plist = fs.readFileSync(path.join(shimPath, "Contents", "Info.plist"), "utf8")
    } catch {}

    const hostPath = readPlistString(plist, "ElectronAppShimHostPath")
    const serverName = readPlistString(plist, "ElectronAppShimServerName")
    out.appShimHostPath = hostPath
    out.appShimHostExists = Boolean(hostPath) && hostPath !== null && fs.existsSync(hostPath)
    out.appShimServerName = serverName
    out.hasLegacyFrameworks = fs.existsSync(path.join(shimPath, "Contents", "Frameworks"))
  } else {
    let text = ""

    try {
      text = fs.readFileSync(shimPath, "utf8")
    } catch {}

    const unpackaged = /^Exec="([^"]+)" "([^"]+)" --open-app="([^"]+)"/m.exec(text)
    const packaged = /^Exec="([^"]+)" --open-app="([^"]+)"/m.exec(text)

    if (unpackaged && unpackaged[1] && unpackaged[2] && unpackaged[3]) {
      out.exec = {
        path: unpackaged[1],
        exists: fs.existsSync(unpackaged[1]),
        root: unpackaged[2],
        rootExists: fs.existsSync(unpackaged[2]),
        origin: unpackaged[3],
      }
    } else if (packaged && packaged[1] && packaged[2]) {
      out.exec = {
        path: packaged[1],
        exists: fs.existsSync(packaged[1]),
        root: null,
        rootExists: true,
        origin: packaged[2],
      }
    } else {
      out.exec = null
    }
  }

  return out
}

/**
 * Native crash dumps (Crashpad minidumps) under a directory, newest first.
 * @param {string} dir
 * @returns {Array<{ name: string; time: string; size: number }>}
 */
function listCrashDumps(dir) {
  /** @type {Array<{ name: string; time: string; size: number }>} */
  const found = []

  /** @param {string} d */
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name)

      if (e.isDirectory()) walk(full)
      else if (e.name.endsWith(".dmp")) {
        const st = fs.statSync(full)
        found.push({ name: path.relative(dir, full), time: st.mtime.toISOString(), size: st.size })
      }
    }
  }

  try {
    walk(dir)
  } catch {}

  return found.toSorted((a, b) => b.time.localeCompare(a.time))
}

/**
 * A path as the system resolves it (macOS records /private/tmp/… for /tmp/…), even when its last part is gone.
 * @param {string} p
 * @returns {string}
 */
function realPath(p) {
  try {
    return fs.realpathSync(p)
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(p)), path.basename(p))
    } catch {
      return p
    }
  }
}

/**
 * @param {import("electron").Rectangle} outer
 * @param {import("electron").Rectangle} b
 * @returns {boolean}
 */
const contains = (outer, b) =>
  b.x >= outer.x &&
  b.y >= outer.y &&
  b.x + b.width <= outer.x + outer.width &&
  b.y + b.height <= outer.y + outer.height

module.exports = {
  createEventLog,
  formatEventLine,
  installTiming,
  errorFields,
  codeVersion,
  inspectApp,
  listCrashDumps,
  contains,
  realPath,
}
