#!/usr/bin/env node
// Assemble, fuse-harden, code-sign, archive (.zip/.dmg), and optionally notarize OpenBelt.app on macOS.
// Usage:
//   node desktop/build/package-mac.mjs [--out <dir>] [--sign <identity|->] [--zip] [--dmg] [--notarize <profile>]
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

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

const HERE = path.dirname(fileURLToPath(import.meta.url))

const DESKTOP_ROOT = path.resolve(HERE, "..")

const REPO_ROOT = path.resolve(DESKTOP_ROOT, "../..")

const ENTITLEMENTS = path.join(HERE, "entitlements.mac.plist")

const APP_NAME = "OpenBelt"

const BUNDLE_ID = "com.openbelt.desktop"

// Electron Fuse Wire v1 sentinel ("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"), followed by version (1), count, and ASCII '0'/'1' bytes:
// index 0 = RunAsNode, index 2 = EnableNodeCliInspectArguments.
const FUSE_SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX", "ascii")

const FUSE_RUN_AS_NODE = 0

const FUSE_NODE_CLI_INSPECT = 2

function parseArgs(argv) {
  const opts = {
    out: path.join(REPO_ROOT, "dist", "desktop"),
    sign: "-",
    zip: false,
    dmg: false,
    notarize: "",
    skipFuses: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]

    if (arg === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i])
    else if (arg === "--sign" && argv[i + 1]) opts.sign = argv[++i]
    else if (arg === "--zip") opts.zip = true
    else if (arg === "--dmg") opts.dmg = true
    else if (arg === "--notarize" && argv[i + 1]) opts.notarize = argv[++i]
    else if (arg === "--skip-fuses") opts.skipFuses = true
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node apps/desktop/build/package-mac.mjs [--out <dir>] [--sign <identity|->] [--zip] [--dmg] [--notarize <profile>]",
      )
      process.exit(0)
    }
  }

  return opts
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: opts.capture ? "utf8" : undefined,
    timeout: opts.timeout ?? 300_000,
  })
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256")
  const buf = fs.readFileSync(filePath)

  hash.update(buf)

  return { sha256: hash.digest("hex"), size: buf.length }
}

function plistSetSafe(plistPath, key, type, value) {
  try {
    run("/usr/libexec/PlistBuddy", ["-c", `Delete :${key}`, plistPath], { capture: true })
  } catch {}

  run("/usr/libexec/PlistBuddy", ["-c", `Add :${key} ${type} ${value}`, plistPath], {
    capture: true,
  })
}

function plistDeleteSafe(plistPath, key) {
  try {
    run("/usr/libexec/PlistBuddy", ["-c", `Delete :${key}`, plistPath], { capture: true })
  } catch {}
}

function configureUrlScheme(plistPath) {
  plistDeleteSafe(plistPath, "CFBundleURLTypes")
  run("/usr/libexec/PlistBuddy", ["-c", "Add :CFBundleURLTypes array", plistPath], {
    capture: true,
  })
  run("/usr/libexec/PlistBuddy", ["-c", "Add :CFBundleURLTypes:0 dict", plistPath], {
    capture: true,
  })
  run(
    "/usr/libexec/PlistBuddy",
    ["-c", "Add :CFBundleURLTypes:0:CFBundleURLName string OpenBelt", plistPath],
    { capture: true },
  )
  run(
    "/usr/libexec/PlistBuddy",
    ["-c", "Add :CFBundleURLTypes:0:CFBundleURLSchemes array", plistPath],
    { capture: true },
  )
  run(
    "/usr/libexec/PlistBuddy",
    ["-c", "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string openbelt", plistPath],
    { capture: true },
  )
}

function flipFusesInBinary(binPath) {
  const data = fs.readFileSync(binPath)
  const idx = data.indexOf(FUSE_SENTINEL)

  if (idx === -1) return null

  const versionOffset = idx + FUSE_SENTINEL.length
  const version = data[versionOffset]
  const count = data[versionOffset + 1]

  if (version !== 1 || !count || count < 3) {
    throw new Error(`Unexpected Electron fuse wire version=${version} count=${count} in ${binPath}`)
  }

  const base = versionOffset + 2

  const before = {
    runAsNode: String.fromCharCode(data[base + FUSE_RUN_AS_NODE]),
    nodeCliInspect: String.fromCharCode(data[base + FUSE_NODE_CLI_INSPECT]),
  }

  data[base + FUSE_RUN_AS_NODE] = 0x30 // '0' (disabled)
  data[base + FUSE_NODE_CLI_INSPECT] = 0x30 // '0' (disabled)
  fs.writeFileSync(binPath, data)

  return {
    binary: path.basename(binPath),
    fuseCount: count,
    before,
    after: { runAsNode: "0", nodeCliInspect: "0" },
  }
}

function listDylibs(dir) {
  const out = []

  if (!fs.existsSync(dir)) return out

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue

    const full = path.join(dir, entry.name)

    if (entry.isDirectory()) out.push(...listDylibs(full))
    else if (entry.name.endsWith(".dylib")) out.push(full)
  }

  return out
}

function signItem(target, identity, { entitlements = null, hardened = true } = {}) {
  const args = ["--force", "--sign", identity]

  if (identity !== "-") {
    if (hardened) args.push("--options", "runtime")

    args.push("--timestamp")

    if (entitlements) args.push("--entitlements", entitlements)
  }

  args.push(target)
  run("codesign", args)
}

function signBundleBottomUp(appPath, identity) {
  const contents = path.join(appPath, "Contents")
  const frameworks = path.join(contents, "Frameworks")
  const electronFw = path.join(frameworks, "Electron Framework.framework")
  const electronFwA = path.join(electronFw, "Versions", "A")
  const hardened = identity !== "-"

  // 1. Standalone dylibs inside Frameworks
  for (const dylib of listDylibs(frameworks)) {
    signItem(dylib, identity, { hardened })
  }

  // 2. Helpers inside Electron Framework (crashpad handler, app_shim_loader)
  const helpersDir = path.join(electronFwA, "Helpers")

  if (fs.existsSync(helpersDir)) {
    for (const entry of fs.readdirSync(helpersDir)) {
      const full = path.join(helpersDir, entry)

      if (!fs.lstatSync(full).isSymbolicLink()) {
        signItem(full, identity, { hardened })
      }
    }
  }

  // 3. Electron Framework itself
  signItem(electronFw, identity, { hardened })

  // 4. Other frameworks (Mantle, ReactiveObjC, Squirrel + its ShipIt helper)
  const shipIt = path.join(frameworks, "Squirrel.framework", "Versions", "A", "Resources", "ShipIt")

  if (fs.existsSync(shipIt)) signItem(shipIt, identity, { hardened })

  for (const entry of fs.readdirSync(frameworks)) {
    if (!entry.endsWith(".framework") || entry === "Electron Framework.framework") continue

    signItem(path.join(frameworks, entry), identity, { hardened })
  }

  // 5. Helper .app bundles
  for (const entry of fs.readdirSync(frameworks)) {
    if (!entry.endsWith(".app")) continue

    signItem(path.join(frameworks, entry), identity, {
      hardened,
      entitlements: hardened ? ENTITLEMENTS : null,
    })
  }

  // 6. Main .app bundle
  signItem(appPath, identity, {
    hardened,
    entitlements: hardened ? ENTITLEMENTS : null,
  })

  // 7. Strict verification
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath])
}

// The DMG window (layout in dmg-settings.py, art from dmg-background.sh) is written by dmgbuild, which needs no Finder.
// dmgbuild joins dmg-background.png and its @2x into one Retina TIFF.
const DMGBUILD = "dmgbuild==2.0.0"

function buildDmg(appPath, dmgPath, identity) {
  fs.rmSync(dmgPath, { force: true })
  run("uvx", [
    "--from",
    DMGBUILD,
    "dmgbuild",
    "-s",
    path.join(HERE, "dmg-settings.py"),
    "-D",
    `app=${appPath}`,
    "-D",
    `background=${path.join(HERE, "dmg-background.png")}`,
    APP_NAME,
    dmgPath,
  ])

  if (identity !== "-") {
    signItem(dmgPath, identity, { hardened: false })
  }
}

function main() {
  if (process.platform !== "darwin") {
    throw new Error("apps/desktop/build/package-mac.mjs must run on macOS (darwin).")
  }

  const opts = parseArgs(process.argv.slice(2))
  const desktopPkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf8"))
  const version = desktopPkg.version || "0.1.0"
  const arch = process.arch

  const electronAppSrc = path.join(DESKTOP_ROOT, "node_modules", "electron", "dist", "Electron.app")

  if (!fs.existsSync(electronAppSrc)) {
    throw new Error(
      `Electron.app not found at ${electronAppSrc}. Run "cd apps/desktop && npm install" first.`,
    )
  }

  fs.mkdirSync(opts.out, { recursive: true })
  const appPath = path.join(opts.out, `${APP_NAME}.app`)
  const contents = path.join(appPath, "Contents")
  const resources = path.join(contents, "Resources")
  const frameworks = path.join(contents, "Frameworks")

  console.log(`Packaging ${APP_NAME} ${version} (${arch}) -> ${appPath}`)
  fs.rmSync(appPath, { recursive: true, force: true })

  // Use cp -R (not fs.cpSync) so macOS Framework Current/A symlinks stay intact.
  run("cp", ["-R", electronAppSrc, appPath])

  // Strip stock Electron default app & asar integrity check.
  fs.rmSync(path.join(resources, "default_app.asar"), { force: true })

  // Bundle OpenBelt source + minimal runtime package.json + tray icon.
  const appDir = path.join(resources, "app")
  const appSrcDir = path.join(appDir, "src")
  const appAssetsDir = path.join(appDir, "assets")

  fs.mkdirSync(appSrcDir, { recursive: true })
  fs.mkdirSync(appAssetsDir, { recursive: true })

  for (const name of fs.readdirSync(path.join(DESKTOP_ROOT, "src"))) {
    if (!name.endsWith(".cjs")) continue

    fs.copyFileSync(path.join(DESKTOP_ROOT, "src", name), path.join(appSrcDir, name))
  }

  const introSrcDir = path.join(DESKTOP_ROOT, "intro")
  const appIntroDir = path.join(appDir, "intro")

  if (fs.existsSync(introSrcDir)) {
    fs.cpSync(introSrcDir, appIntroDir, { recursive: true })
  }

  // Bundle pure-JS Claude Agent SDK (no platform native binary — uses user's installed claude CLI).
  const claudeSdkSrc = path.join(DESKTOP_ROOT, "node_modules", "@anthropic-ai", "claude-agent-sdk")

  const claudeSdkDst = path.join(appDir, "node_modules", "@anthropic-ai", "claude-agent-sdk")

  if (fs.existsSync(claudeSdkSrc)) {
    fs.mkdirSync(path.dirname(claudeSdkDst), { recursive: true })
    fs.cpSync(claudeSdkSrc, claudeSdkDst, { recursive: true })
  }

  const runtimePkg = {
    name: desktopPkg.name,
    version,
    private: true,
    description: desktopPkg.description,
    license: desktopPkg.license,
    main: "src/main.cjs",
  }

  fs.writeFileSync(
    path.join(appDir, "package.json"),
    `${JSON.stringify(runtimePkg, null, 2)}\n`,
    "utf8",
  )

  for (const assetName of ["tray-iconTemplate.png", "tray-iconTemplate@2x.png"]) {
    const assetSrc = path.join(DESKTOP_ROOT, "assets", assetName)

    if (fs.existsSync(assetSrc)) {
      fs.copyFileSync(assetSrc, path.join(appAssetsDir, assetName))
    }
  }

  const trayIconSrc = path.join(REPO_ROOT, "brand", "logo", "png", "favicon-32.png")

  if (fs.existsSync(trayIconSrc)) {
    fs.copyFileSync(trayIconSrc, path.join(appAssetsDir, "tray-icon.png"))
  }

  // Generate OpenBeltDesktop.icns from the 512px brand icon.
  const appIconSrc = path.join(REPO_ROOT, "brand", "logo", "png", "icon-512.png")
  let iconFile = "electron.icns"

  if (fs.existsSync(appIconSrc)) {
    const icnsBuf = buildIcnsFromPng(fs.readFileSync(appIconSrc))

    iconFile = "OpenBeltDesktop.icns"
    fs.writeFileSync(path.join(resources, iconFile), icnsBuf)
    fs.rmSync(path.join(resources, "electron.icns"), { force: true })
  }

  // Rename main executable & update Info.plist.
  const mainExecSrc = path.join(contents, "MacOS", "Electron")
  const mainExecDst = path.join(contents, "MacOS", APP_NAME)

  if (fs.existsSync(mainExecSrc)) fs.renameSync(mainExecSrc, mainExecDst)

  const mainPlist = path.join(contents, "Info.plist")

  plistDeleteSafe(mainPlist, "ElectronAsarIntegrity")
  plistSetSafe(mainPlist, "CFBundleDisplayName", "string", APP_NAME)
  plistSetSafe(mainPlist, "CFBundleName", "string", APP_NAME)
  plistSetSafe(mainPlist, "CFBundleExecutable", "string", APP_NAME)
  plistSetSafe(mainPlist, "CFBundleIdentifier", "string", BUNDLE_ID)
  plistSetSafe(mainPlist, "CFBundleIconFile", "string", iconFile)
  plistSetSafe(mainPlist, "CFBundleShortVersionString", "string", version)
  plistSetSafe(mainPlist, "CFBundleVersion", "string", version)
  plistSetSafe(mainPlist, "LSUIElement", "bool", "true")
  plistSetSafe(
    mainPlist,
    "NSScreenCaptureUsageDescription",
    "string",
    "OpenBelt captures your screen or selected region when an approved app requests it.",
  )
  configureUrlScheme(mainPlist)

  // Rename all Electron Helper*.app bundles so Activity Monitor and macOS prompts show OpenBelt.
  const helperVariants = [
    { suffix: "", idSuffix: ".helper" },
    { suffix: " (GPU)", idSuffix: ".helper.gpu" },
    { suffix: " (Plugin)", idSuffix: ".helper.plugin" },
    { suffix: " (Renderer)", idSuffix: ".helper.renderer" },
  ]

  for (const { suffix, idSuffix } of helperVariants) {
    const oldHelperApp = path.join(frameworks, `Electron Helper${suffix}.app`)

    if (!fs.existsSync(oldHelperApp)) continue

    const newHelperName = `${APP_NAME} Helper${suffix}`
    const newHelperApp = path.join(frameworks, `${newHelperName}.app`)

    fs.renameSync(oldHelperApp, newHelperApp)

    const oldHelperBin = path.join(newHelperApp, "Contents", "MacOS", `Electron Helper${suffix}`)
    const newHelperBin = path.join(newHelperApp, "Contents", "MacOS", newHelperName)

    if (fs.existsSync(oldHelperBin)) fs.renameSync(oldHelperBin, newHelperBin)

    const helperPlist = path.join(newHelperApp, "Contents", "Info.plist")

    plistSetSafe(helperPlist, "CFBundleDisplayName", "string", newHelperName)
    plistSetSafe(helperPlist, "CFBundleName", "string", newHelperName)
    plistSetSafe(helperPlist, "CFBundleExecutable", "string", newHelperName)
    plistSetSafe(helperPlist, "CFBundleIdentifier", "string", `${BUNDLE_ID}${idSuffix}`)
    plistSetSafe(helperPlist, "CFBundleShortVersionString", "string", version)
  }

  // Flip Electron fuses (disable RunAsNode and EnableNodeCliInspectArguments) BEFORE signing.
  let fuseReport = null

  if (!opts.skipFuses) {
    const fwBin = path.join(
      frameworks,
      "Electron Framework.framework",
      "Versions",
      "A",
      "Electron Framework",
    )

    fuseReport = flipFusesInBinary(fwBin) ?? flipFusesInBinary(mainExecDst)

    if (!fuseReport) {
      throw new Error(
        "Could not locate Electron fuse sentinel in Electron Framework or main binary.",
      )
    }

    console.log("Flipped Electron fuses:", JSON.stringify(fuseReport))
  }

  // Strip any lingering xattrs before signing.
  run("xattr", ["-cr", appPath])

  console.log(`Signing ${APP_NAME}.app with identity: ${opts.sign}`)
  signBundleBottomUp(appPath, opts.sign)

  const zipName = `OpenBelt-${version}-mac-${arch}.zip`
  const dmgName = `OpenBelt-${version}-mac-${arch}.dmg`
  const zipPath = path.join(opts.out, zipName)
  const dmgPath = path.join(opts.out, dmgName)

  if (opts.zip || opts.notarize) {
    fs.rmSync(zipPath, { force: true })
    run("ditto", ["-c", "-k", "--keepParent", appPath, zipPath])
  }

  if (typeof opts.notarize === "string" && opts.notarize !== "") {
    if (opts.sign === "-") {
      throw new Error("--notarize requires a Developer ID Application signing identity (--sign).")
    }

    const notaryProfile = opts.notarize

    console.log(`Submitting ${zipName} to Apple Notary Service (profile: ${notaryProfile})...`)
    run("xcrun", ["notarytool", "submit", zipPath, "--keychain-profile", notaryProfile, "--wait"], {
      timeout: 900_000,
    })
    run("xcrun", ["stapler", "staple", appPath])
    run("spctl", ["--assess", "--type", "execute", "-vv", appPath])
    run("syspolicy_check", ["distribution", appPath])

    // Rebuild the zip after stapling so auto-update zips include the stapled ticket.
    fs.rmSync(zipPath, { force: true })
    run("ditto", ["-c", "-k", "--keepParent", appPath, zipPath])
  }

  if (opts.dmg) {
    console.log(`Building ${dmgName}...`)
    buildDmg(appPath, dmgPath, opts.sign)

    if (typeof opts.notarize === "string" && opts.notarize !== "") {
      const notaryProfile = opts.notarize

      console.log(`Notarizing & stapling ${dmgName}...`)
      run(
        "xcrun",
        ["notarytool", "submit", dmgPath, "--keychain-profile", notaryProfile, "--wait"],
        { timeout: 900_000 },
      )
      run("xcrun", ["stapler", "staple", dmgPath])
    }
  }

  const artifacts = {}

  if (fs.existsSync(zipPath)) {
    artifacts.zip = { file: zipName, ...sha256File(zipPath) }
  }

  if (fs.existsSync(dmgPath)) {
    artifacts.dmg = { file: dmgName, ...sha256File(dmgPath) }
  }

  const manifest = {
    name: APP_NAME,
    bundleId: BUNDLE_ID,
    version,
    arch,
    builtAt: new Date().toISOString(),
    signed: opts.sign !== "-",
    notarized: Boolean(opts.notarize),
    fuses: fuseReport,
    artifacts,
  }

  const manifestPath = path.join(opts.out, `build-mac-${arch}.json`)

  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8")
  console.log(`Done: ${manifestPath}`)
  console.log(JSON.stringify(manifest, null, 2))
}

main()
