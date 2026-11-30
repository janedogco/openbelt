const { execFileSync, spawn, spawnSync } = require("node:child_process")

const crypto = require("node:crypto")

const fs = require("node:fs")

const os = require("node:os")

const path = require("node:path")

const { realPath } = require("./debug.cjs")

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

const APP_SHIM_LOADER_REL = path.join(
  "Contents",
  "Frameworks",
  "Electron Framework.framework",
  "Versions",
  "A",
  "Helpers",
  "app_shim_loader",
)

/**
 * @param {string | undefined | null} name
 * @returns {string}
 */
function safeFilename(name) {
  return (name || "OpenBelt App")
    .replaceAll(/[/\\:*?"<>|]/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim()
}

/**
 * @param {string | undefined | null} value
 * @returns {string}
 */
function safeIdSegment(value) {
  return (value || "app")
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 40)
}

/**
 * @param {string | undefined | null} value
 * @returns {string}
 */
function escapeXml(value) {
  return (value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

/**
 * Wrap a PNG buffer (ideally 512x512 from /_pwa/icon-512.png) into an Apple ICNS container.
 * macOS Finder, Dock and Spotlight natively decode PNG-backed `ic09` (512px) chunks inside `.icns`.
 * @param {Buffer} pngBuffer
 * @returns {Buffer}
 */
function buildIcnsFromPng(pngBuffer) {
  const chunkType = Buffer.from("ic09", "ascii")
  const chunkLength = 8 + pngBuffer.length
  const totalLength = 8 + chunkLength
  const out = Buffer.allocUnsafe(totalLength)

  out.write("icns", 0, "ascii")
  out.writeUInt32BE(totalLength, 4)
  chunkType.copy(out, 8)
  out.writeUInt32BE(chunkLength, 12)
  pngBuffer.copy(out, 16)

  return out
}

/**
 * @param {string} rootDir
 * @returns {number}
 */
function measureDirBytes(rootDir) {
  let total = 0

  /** @param {string} dir */
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)

      if (entry.isSymbolicLink()) continue

      if (entry.isDirectory()) walk(full)
      else total += fs.statSync(full).size
    }
  }

  walk(rootDir)

  return total
}

/**
 * @param {string} execPath
 * @returns {string | null}
 */
function findHostAppBundle(execPath) {
  let cursor = path.resolve(execPath)

  while (cursor !== path.dirname(cursor)) {
    if (cursor.endsWith(".app") && fs.existsSync(path.join(cursor, "Contents", "Frameworks"))) {
      return cursor
    }

    cursor = path.dirname(cursor)
  }

  return null
}

/**
 * @param {string} hostApp
 * @returns {string}
 */
function readHostBundleId(hostApp) {
  try {
    const plist = fs.readFileSync(path.join(hostApp, "Contents", "Info.plist"), "utf8")
    const match = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)

    if (match?.[1]) return match[1].trim()
  } catch {}

  return "com.github.Electron"
}

/**
 * @param {string} bundlePath
 * @returns {string | null}
 */
function readCdHash(bundlePath) {
  // codesign -dvvv prints metadata to stderr even when exit code is 0.
  const res = spawnSync("codesign", ["-dvvv", bundlePath], { encoding: "utf8", timeout: 30_000 })
  const match = /^CDHash=([0-9a-f]+)/m.exec(`${res.stdout || ""}\n${res.stderr || ""}`)

  return match?.[1] ? match[1].toLowerCase() : null
}

/**
 * Electron AppShimHost server name for a given configDir.
 * Default config uses "openbelt"; isolated test/verify configs get a hashed suffix so they never collide.
 * @param {string} configDir
 * @returns {string}
 */
function appShimServerName(configDir) {
  const defaultDir = path.join(os.homedir(), "Library", "Application Support", "OpenBelt Desktop")

  if (!process.env.OPENBELT_DESKTOP_HOME && realPath(configDir) === realPath(defaultDir)) {
    return "openbelt"
  }

  const hash = crypto.createHash("sha256").update(realPath(configDir)).digest("hex").slice(0, 10)

  return `openbelt-${hash}`
}

/**
 * @param {{
 *   appName: string
 *   bundleId: string
 *   execName: string
 *   hostApp: string
 *   hostBundleId: string
 *   serverName: string
 *   hostArgs: ReadonlyArray<string>
 * }} opts
 * @returns {string}
 */
function macShimInfoPlist({
  appName,
  bundleId,
  execName,
  hostApp,
  hostBundleId,
  serverName,
  hostArgs,
}) {
  const argsBlock =
    Array.isArray(hostArgs) && hostArgs.length > 0
      ? `  <key>ElectronAppShimHostArguments</key>\n  <array>\n${hostArgs
          .map((arg) => `    <string>${escapeXml(arg)}</string>`)
          .join("\n")}\n  </array>\n`
      : ""

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${escapeXml(appName)}</string>
  <key>CFBundleExecutable</key>
  <string>${escapeXml(execName)}</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>${escapeXml(bundleId)}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${escapeXml(appName)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <false/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>ElectronAppShimHostPath</key>
  <string>${escapeXml(hostApp)}</string>
  <key>ElectronAppShimHostBundleIdentifier</key>
  <string>${escapeXml(hostBundleId)}</string>
  <key>ElectronAppShimServerName</key>
  <string>${escapeXml(serverName)}</string>
${argsBlock}</dict>
</plist>
`
}

/**
 * One name for an app's launcher class and saved icon, on every platform.
 * @param {{ workspace?: string; slug: string }} meta
 * @returns {string}
 */
const shimKey = (meta) =>
  `openbelt-${safeIdSegment(meta.workspace || "workspace")}-${safeIdSegment(meta.slug)}`

/**
 * @param {string} fallback
 * @returns {string}
 */
const appsDirFor = (fallback) =>
  process.env.OPENBELT_APPS_DIR ? path.resolve(process.env.OPENBELT_APPS_DIR) : fallback

/**
 * @param {string} configDir
 * @param {{ workspace?: string; slug: string }} meta
 * @param {Buffer | null} iconPng
 * @returns {string | null}
 */
function saveIcon(configDir, meta, iconPng) {
  if (!iconPng || iconPng.length === 0) return null

  const file = path.join(configDir, "icons", `${shimKey(meta)}.png`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, iconPng)

  return file
}

/**
 * @param {unknown} err
 * @returns {string | undefined}
 */
function errorCodeOf(err) {
  if (err && typeof err === "object" && "code" in err && typeof err.code === "string") {
    return err.code
  }

  return undefined
}

/**
 * Put a finished bundle at `dest`. The old one moves aside first and goes only once the new one is in place.
 * @param {string} built
 * @param {string} dest
 * @param {string} stage
 */
function swapInto(built, dest, stage) {
  const old = path.join(stage, "previous")
  let moved = false

  try {
    fs.renameSync(dest, old)
    moved = true
  } catch (err) {
    if (errorCodeOf(err) !== "ENOENT") throw err
  }

  try {
    fs.renameSync(built, dest)
  } catch (err) {
    const code = errorCodeOf(err)

    if (code === "ENOTEMPTY" || code === "EEXIST") return

    if (moved) fs.renameSync(old, dest)
    throw err
  }
}

/**
 * @param {string} bundlePath
 */
function registerMacShim(bundlePath) {
  if (process.platform === "darwin" && fs.existsSync(LSREGISTER) && fs.existsSync(bundlePath)) {
    try {
      const ls = spawn(LSREGISTER, ["-f", bundlePath], { detached: true, stdio: "ignore" })
      ls.unref()
    } catch {}
  }
}

/**
 * @typedef {{
 *   meta: import("./types.d.ts").AppMeta
 *   iconPng: Buffer | null
 *   configDir: string
 *   desktopRoot: string
 *   execPath: string
 *   isPackaged?: boolean
 *   shimPath?: string
 *   registerNow?: boolean
 * }} ShimInstallOptions
 */

/**
 * Build and ad-hoc sign a macOS AppShimHost `.app` bundle inside `<configDir>/.staging/` without touching
 * `~/Applications/OpenBelt Apps` or LaunchServices yet. Calling `commit()` atomically swaps it into place (< 1 ms);
 * calling `discard()` removes the staging directory with zero side effects.
 * @param {ShimInstallOptions} options
 */
function stageMacShim({
  meta,
  iconPng,
  configDir,
  desktopRoot,
  execPath,
  isPackaged = false,
  shimPath,
}) {
  const appName = safeFilename(meta.name || meta.slug)
  const slug = safeIdSegment(meta.slug)
  const workspace = safeIdSegment(meta.workspace || "workspace")
  const bundleId = `com.openbelt.app.${workspace}.${slug}`

  const bundlePath =
    shimPath ||
    path.join(
      appsDirFor(path.join(os.homedir(), "Applications", "OpenBelt Apps")),
      `${appName}.app`,
    )

  const hostApp = findHostAppBundle(execPath)

  if (!hostApp) {
    throw new Error(`Could not locate host .app bundle from ${execPath}`)
  }

  const loaderSrc = path.join(hostApp, APP_SHIM_LOADER_REL)

  if (!fs.existsSync(loaderSrc)) {
    throw new Error(`Could not locate Electron app_shim_loader at ${loaderSrc}`)
  }

  const hostBundleId = readHostBundleId(hostApp)
  const serverName = appShimServerName(configDir)
  const hostArgs = isPackaged ? [] : [desktopRoot]

  fs.mkdirSync(path.dirname(bundlePath), { recursive: true })
  const stageRoot = path.join(configDir, ".staging")
  fs.mkdirSync(stageRoot, { recursive: true })
  const stage = fs.mkdtempSync(path.join(stageRoot, "build-"))
  const built = path.join(stage, path.basename(bundlePath))
  const contentsDir = path.join(built, "Contents")
  const resourcesDir = path.join(contentsDir, "Resources")
  let signed = false

  /** @type {string | null} */
  let cdhash = null
  let totalBytes = 0

  try {
    fs.mkdirSync(path.join(contentsDir, "MacOS"), { recursive: true })
    fs.mkdirSync(resourcesDir, { recursive: true })

    // 1. Electron's tiny app_shim_loader (~51 KB) under this app's executable name.
    const execDest = path.join(contentsDir, "MacOS", appName)
    fs.copyFileSync(loaderSrc, execDest)
    fs.chmodSync(execDest, 0o755)

    // 2. Per-app icon (.icns + .png) and Info.plist pointing to the single host's AppShimHost server.
    if (iconPng && iconPng.length > 0) {
      fs.writeFileSync(path.join(resourcesDir, "icon.png"), iconPng)
      fs.writeFileSync(path.join(resourcesDir, "icon.icns"), buildIcnsFromPng(iconPng))
    }

    fs.writeFileSync(
      path.join(contentsDir, "Info.plist"),
      macShimInfoPlist({
        appName,
        bundleId,
        execName: appName,
        hostApp,
        hostBundleId,
        serverName,
        hostArgs,
      }),
      "utf8",
    )

    // 3. Ad-hoc sign and record CDHash so app-shim-connected verifies this exact shim via satisfiesCodeRequirement().
    try {
      execFileSync("codesign", ["--force", "--sign", "-", built], {
        stdio: "pipe",
        timeout: 60_000,
      })
      signed = true
      cdhash = readCdHash(built)
    } catch (err) {
      const rawStderr = err && typeof err === "object" && "stderr" in err ? err.stderr : null

      const stderr = Buffer.isBuffer(rawStderr)
        ? rawStderr.toString("utf8").trim()
        : typeof rawStderr === "string"
          ? rawStderr.trim()
          : ""

      throw new Error(
        `codesign failed for ${appName}.app: ${stderr || (err instanceof Error ? err.message : String(err))}`,
        { cause: err },
      )
    }

    if (!cdhash) {
      throw new Error(`codesign did not produce a CDHash for ${appName}.app`)
    }

    totalBytes = measureDirBytes(built)
  } catch (err) {
    fs.rmSync(stage, { recursive: true, force: true })
    throw err
  }

  let finished = false

  return {
    bundlePath,
    execName: appName,
    discard() {
      if (finished) return
      finished = true
      fs.rmSync(stage, { recursive: true, force: true })
    },
    /**
     * @param {{ meta: import("./types.d.ts").AppMeta; iconPng: Buffer | null; configDir: string; registerNow?: boolean }} commitOpts
     * @returns {import("./types.d.ts").ShimResult}
     */
    commit({ meta: m, iconPng: png, configDir: cfg, registerNow = true }) {
      if (finished) throw new Error("STAGED_SHIM_ALREADY_CONSUMED")
      finished = true
      const iconPath = saveIcon(cfg, m, png)

      try {
        swapInto(built, bundlePath, stage)
      } finally {
        fs.rmSync(stage, { recursive: true, force: true })
      }

      if (registerNow) registerMacShim(bundlePath)

      return {
        platform: "darwin",
        shimPath: bundlePath,
        execName: appName,
        hostApp,
        bundleId,
        serverName,
        cdhash,
        signed,
        iconPath,
        uniqueBytes: totalBytes,
        logicalBytes: totalBytes,
      }
    },
  }
}

/**
 * macOS AppShimHost bundle (~80 KB): only Electron's tiny `app_shim_loader`, per-app icon, and Info.plist pointing at the
 * single host. Loads the host's Electron Framework dynamically, so host upgrades never need shim rebuilds.
 * @param {ShimInstallOptions} options
 * @returns {import("./types.d.ts").ShimResult}
 */
function installMacShim(options) {
  const staged = stageMacShim(options)

  return staged.commit({
    meta: options.meta,
    iconPng: options.iconPng,
    configDir: options.configDir,
    registerNow: options.registerNow !== false,
  })
}

/**
 * @param {string} file
 * @param {string} text
 * @param {number} mode
 */
function writeFileAtomic(file, text, mode) {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text, { encoding: "utf8", mode })
  fs.renameSync(tmp, file)
}

/**
 * Linux single-host `.desktop` launcher: invokes the host with `--open-app=<origin>`, which forwards through Electron's
 * single-instance lock into the running host (or starts the host if not yet running).
 * @param {ShimInstallOptions} options
 * @returns {import("./types.d.ts").ShimResult}
 */
function installLinuxShim({
  meta,
  iconPng,
  configDir,
  desktopRoot,
  execPath,
  isPackaged = false,
  shimPath: givenShimPath,
}) {
  const appName = safeFilename(meta.name || meta.slug)
  const wmClass = shimKey(meta)

  const iconPath =
    saveIcon(configDir, meta, iconPng) || path.join(configDir, "icons", `${wmClass}.png`)

  const shimPath =
    givenShimPath ||
    path.join(
      appsDirFor(path.join(os.homedir(), ".local", "share", "applications")),
      `${wmClass}.desktop`,
    )

  fs.mkdirSync(path.dirname(shimPath), { recursive: true })

  const execLine = isPackaged
    ? `Exec="${execPath}" --open-app="${meta.origin}"`
    : `Exec="${execPath}" "${desktopRoot}" --open-app="${meta.origin}"`

  const desktopEntry = [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${appName}`,
    `Comment=${(meta.description || `${appName} on OpenBelt`).replaceAll(/[\r\n]+/g, " ")}`,
    execLine,
    `Icon=${iconPath}`,
    "Terminal=false",
    "StartupWMClass=openbelt-desktop",
    "Categories=Utility;Network;",
    "",
  ].join("\n")

  writeFileAtomic(shimPath, desktopEntry, 0o755)

  const uniqueBytes =
    fs.statSync(shimPath).size + (fs.existsSync(iconPath) ? fs.statSync(iconPath).size : 0)

  return {
    platform: "linux",
    shimPath,
    wmClass,
    iconPath,
    uniqueBytes,
    logicalBytes: uniqueBytes,
  }
}

/**
 * @param {ShimInstallOptions} params
 * @returns {import("./types.d.ts").ShimResult}
 */
function installShim(params) {
  if (process.platform === "darwin") return installMacShim(params)

  return installLinuxShim(params)
}

module.exports = {
  installShim,
  stageMacShim,
  registerMacShim,
  appShimServerName,
  shimKey,
  LSREGISTER,
}
