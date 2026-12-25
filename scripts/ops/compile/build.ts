// bun run compile [--out <dir>] [--platform linux-x64|linux-arm64|darwin-arm64|darwin-x64]...: the platform as one archive
// per target (all four by default), <out>/openbelt-server-<version>-<platform>.tar.gz, and <out>/SHA256SUMS. Each holds one
// folder: the compiled server (openbelt-server, apps/platform/src/entry/binary.ts) and the files it reads at run time, at the
// paths the repo has them.
// The openbelt CLI's builds it hands out (/install, openbelt update) must be in apps/cli/dist first:
//   docker buildx build --target cli-dist --output apps/cli/dist .
// The version is CalVer from HEAD's commit time (UTC), YYYY.MM.DD.HHMM, "-dirty" when the tree has changes.
// It refuses an archive that holds a path of this machine's, a "._*" file or a secret (gitleaks).
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "../../..")

const PLATFORM = join(ROOT, "apps/platform")

const RUNTIME = join(ROOT, "packages/runtime")

const PLATFORMS = ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"] as const

type Platform = (typeof PLATFORMS)[number]

const args = process.argv.slice(2)

const option = (name: string) => args.flatMap((a, i) => (a === name ? [args[i + 1] ?? ""] : []))

const out = resolve(option("--out")[0] ?? join(ROOT, "dist/server"))

const fail = (message: string): never => {
  console.error(`compile: ${message}`)
  process.exit(1)
}

const platforms: ReadonlyArray<Platform> =
  option("--platform").length === 0
    ? PLATFORMS
    : option("--platform").map(
        (p) =>
          PLATFORMS.find((known) => known === p) ??
          fail(`--platform ${p}: one of ${PLATFORMS.join(", ")}`),
      )

const TARGETS = {
  "linux-x64": "bun-linux-x64-baseline",
  "linux-arm64": "bun-linux-arm64",
  "darwin-arm64": "bun-darwin-arm64",
  "darwin-x64": "bun-darwin-x64-baseline",
} as const satisfies Record<Platform, Bun.Build.CompileTarget>

const git = (...a: Array<string>) => {
  const ran = Bun.spawnSync(["git", ...a], { cwd: ROOT, stdout: "pipe", stderr: "pipe" })

  if (ran.exitCode !== 0) fail(`git ${a.join(" ")}: ${ran.stderr.toString().trim()}`)

  return ran.stdout.toString().trim()
}

const commit = git("rev-parse", "HEAD")

const at = new Date(Number(git("show", "-s", "--format=%ct", "HEAD")) * 1000).toISOString()

const dirty = git("status", "--porcelain").length > 0

const version = `${at.slice(0, 4)}.${at.slice(5, 7)}.${at.slice(8, 10)}.${at.slice(11, 13)}${at.slice(14, 16)}${dirty ? "-dirty" : ""}`

// The CLI builds the platform hands out, one per platform the Dockerfile's cli stage builds.
const CLIS = [
  "openbelt-aarch64-apple-darwin",
  "openbelt-x86_64-apple-darwin",
  "openbelt-x86_64-unknown-linux-musl",
  "openbelt-aarch64-unknown-linux-musl",
  "openbelt-x86_64-pc-windows-gnu.exe",
]

const missing = CLIS.filter((c) => !existsSync(join(ROOT, "apps/cli/dist", c)))

if (missing.length > 0)
  fail(
    `apps/cli/dist lacks ${missing.join(", ")}: run docker buildx build --target cli-dist --output apps/cli/dist .`,
  )

// Packages that read their own files at run time load from the archive's node_modules, not the bundle.
const platformDeps = Object.keys(
  JSON.parse(readFileSync(join(PLATFORM, "package.json"), "utf8")).dependencies ?? {},
)

const installed = ["playwright-core"].filter((name) => platformDeps.includes(name))

const relocate: Bun.BunPlugin = {
  name: "relocate",
  setup(build) {
    build.onResolve({ filter: new RegExp(`^(${installed.join("|") || "(?!)"})$`) }, (a) => ({
      path: a.path,
      namespace: "installed",
    }))
    build.onLoad({ filter: /.*/, namespace: "installed" }, (a) => ({
      contents: `module.exports = globalThis.openbeltRequire(${JSON.stringify(a.path)})`,
      loader: "js",
    }))
    // Emscripten locates its WASM beside the loader. Bun otherwise embeds the build machine's paths.
    build.onLoad({ filter: /\/duckdb-wasm\/dist\/duckdb-node-blocking\.cjs$/ }, ({ path }) => {
      const dir =
        '(globalThis.openbeltRoot + "/apps/platform/node_modules/@duckdb/duckdb-wasm/dist")'

      return {
        contents: readFileSync(path, "utf8")
          .replaceAll("__dirname", dir)
          .replaceAll("__filename", `(${dir} + "/duckdb-node-blocking.cjs")`),
        loader: "js",
      }
    })
    build.onLoad(
      { filter: /(?:packages\/(?:model|plugin|runtime|client)|apps\/platform)\/src\/.*\.ts$/ },
      (a) => {
        const path = relative(ROOT, a.path)
        // The localdb Worker is the build's second entry point: its name in the binary is its path from the entry points'
        // common root (the repository root). Any other spelling, and the Worker never starts (the server hangs).
        const worker = 'new URL("./localdb-worker.ts", import.meta.url)'
        const source = readFileSync(a.path, "utf8")

        if (path.endsWith("runtime/src/localdb.ts") && !source.includes(worker))
          fail(
            `${path} no longer starts its Worker as ${worker}: update scripts/ops/compile/build.ts`,
          )

        return {
          contents: source
            .replaceAll(worker, "__OB_WORKER__")
            .replaceAll(
              "import.meta.dir",
              `(openbeltRoot + ${JSON.stringify(`/${dirname(path)}`)})`,
            )
            .replaceAll("import.meta.url", `openbeltUrl(${JSON.stringify(path)})`)
            .replaceAll("import.meta.resolve(", "openbeltResolve(")
            .replaceAll("__OB_WORKER__", '"./packages/runtime/src/localdb-worker.ts"'),
          loader: "ts",
        }
      },
    )
  },
}

// Plugin web folders hashed by pwa.ts at boot (hosted plugins are absent in the public mirror).
const PLUGIN_WEB_FILES = (["hosted", "builtin/server", "builtin/browser"] as const).flatMap(
  (layer) => {
    const dir = join(ROOT, "apps/platform/src/plugins", layer)

    if (!existsSync(dir)) return []

    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `apps/platform/src/plugins/${layer}/${entry.name}/web`)
      .filter((rel) => existsSync(join(ROOT, rel)))
      .toSorted()
  },
)

// What the code reads at run time, at the repo's paths. apps/www is private and absent in the public mirror.
const FILES = [
  ...(existsSync(join(ROOT, "apps/www")) ? ["apps/www"] : []),
  "brand/css",
  "brand/fonts",
  "brand/logo",
  "docs",
  "apps/platform/package.json",
  "apps/platform/node_modules/@duckdb/duckdb-wasm/dist/duckdb-eh.wasm",
  "apps/platform/providers",
  "apps/platform/starters",
  "packages/runtime/package.json",
  "packages/runtime/node_modules/@jitl/quickjs-ng-wasmfile-release-sync",
  ...installed.map((name) => `apps/platform/node_modules/${name}`),
  // pwa.ts hashes the platform's web source files for its version
  "apps/platform/src/web",
  ...PLUGIN_WEB_FILES,
  ...CLIS.map((c) => `apps/cli/dist/${c}`),
  "LICENSE",
  "NOTICE",
]

const walk = (dir: string, base = dir): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name)

    return e.isDirectory() ? walk(full, base) : [relative(base, full)]
  })

const media = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|mp4|webm|wasm|zip|gz|pdf|s16le)$/i

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// This machine's own paths: the checkout and the home folder (a CI runner's or a container's too, not only a Mac's).
const machinePaths: ReadonlyArray<readonly [RegExp, string]> = [
  [new RegExp(escape(ROOT)), "this checkout's path"],
  ...(homedir() !== "/" && homedir() !== "/root"
    ? [[new RegExp(`${escape(homedir())}/`), "this machine's home folder"] as const]
    : []),
]

const machinePathsIn = (dir: string): ReadonlyArray<string> =>
  walk(dir).flatMap((path) => {
    if (media.test(path)) return []

    return readFileSync(join(dir, path), "latin1")
      .split("\n")
      .flatMap((line, i) =>
        machinePaths.flatMap(([pattern, what]) => {
          const hit = pattern.exec(line)

          if (hit === null) return []

          const around = line.slice(Math.max(0, hit.index - 40), hit.index + 80)

          return [`${path}:${i + 1}: ${what}: ${around.replace(/[^\x20-\x7e]/g, ".").trim()}`]
        }),
      )
  })

const leaksIn = (dir: string) => {
  const ran = Bun.spawnSync(
    ["gitleaks", "dir", dir, "--config", join(ROOT, ".gitleaks.toml"), "--redact", "--no-banner"],
    { stdout: "pipe", stderr: "pipe" },
  )

  return ran.exitCode === 0
    ? undefined
    : `gitleaks found something:\n${ran.stdout.toString().trim() || ran.stderr.toString().trim()}`
}

const bsdtar = Bun.spawnSync(["tar", "--version"], { stdout: "pipe" })
  .stdout.toString()
  .includes("bsdtar")

const BSD_OWNER = ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root"]

const GNU_OWNER = ["--owner", "root:0", "--group", "root:0"]

/** A tar's entries as its headers say: name, type flag ("0" file, "5" folder, "x" a pax header...) and owner. */
const entries = (tar: Uint8Array) => {
  const text = (from: number, length: number) =>
    Buffer.from(tar.subarray(from, from + length))
      .toString("latin1")
      .replace(/\0.*$/s, "")

  const found: Array<{ name: string; type: string; owner: string }> = []

  for (let header = 0; header + 512 <= tar.length && tar[header] !== 0;) {
    const prefix = text(header + 345, 155)

    const size = Number.parseInt(text(header + 124, 12).trim() || "0", 8)

    found.push({
      name: prefix === "" ? text(header, 100) : `${prefix}/${text(header, 100)}`,
      type: text(header + 156, 1) || "0",
      owner: text(header + 265, 32),
    })
    header += 512 + Math.ceil(size / 512) * 512
  }

  return found
}

const sha256 = (path: string) =>
  new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex")

const t0 = performance.now()

rmSync(out, { recursive: true, force: true })

mkdirSync(out, { recursive: true })

const sums: Array<string> = []

for (const platform of platforms) {
  const name = `openbelt-server-${version}-${platform}`
  const stage = join(out, name)

  const built = await Bun.build({
    entrypoints: [join(PLATFORM, "src/entry/binary.ts"), join(RUNTIME, "src/localdb-worker.ts")],
    compile: {
      outfile: join(stage, "openbelt-server"),
      target: TARGETS[platform],
      autoloadDotenv: false,
      autoloadBunfig: false,
      trim: true,
    },
    format: "esm",
    bytecode: true,
    plugins: [relocate],
    define: { OPENBELT_BUILD: JSON.stringify({ version, commit }) },
    minify: false,
    sourcemap: "none",
  })

  if (!built.success) {
    for (const log of built.logs) console.error(log)

    fail(`bun build failed for ${platform}`)
  }

  for (const path of FILES)
    cpSync(join(ROOT, path), join(stage, path), { recursive: true, dereference: true })

  writeFileSync(join(stage, "VERSION"), `${version}\n${commit}\n`)

  const problems = [
    ...walk(stage)
      .filter((p) => basename(p).startsWith("._") || basename(p) === ".DS_Store")
      .map((p) => `${p}: a macOS metadata file`),
    ...machinePathsIn(stage),
  ]

  const leaks = leaksIn(stage)

  if (leaks !== undefined) problems.push(leaks)

  if (problems.length > 0)
    fail(`${name} refused (${problems.length}):\n  ${problems.slice(0, 40).join("\n  ")}`)

  const archive = `${name}.tar.gz`

  // macOS tar adds a "._*" file per file with extended attributes (COPYFILE_DISABLE stops it), and the attributes themselves
  // as pax headers, which GNU tar warns about on every file: ustar has no room for either. Every file is root's, not the
  // build user's (a name in each header).
  const tar = Bun.spawnSync(
    ["tar", "--format", "ustar", ...(bsdtar ? BSD_OWNER : GNU_OWNER), "-czf", archive, name],
    { cwd: out, env: { ...process.env, COPYFILE_DISABLE: "1" }, stderr: "pipe" },
  )

  if (tar.exitCode !== 0) fail(`tar: ${tar.stderr.toString().trim()}`)

  const odd = entries(Bun.gunzipSync(readFileSync(join(out, archive)))).filter(
    (e) => basename(e.name).startsWith("._") || !"05".includes(e.type) || e.owner !== "root",
  )

  if (odd.length > 0)
    fail(
      `${archive} holds entries no install should get (a "._*" file, a pax header, an owner not root): ${odd
        .slice(0, 5)
        .map((e) => `${e.name} (type ${e.type}, ${e.owner})`)
        .join(", ")}`,
    )

  rmSync(stage, { recursive: true })
  sums.push(`${sha256(join(out, archive))}  ${archive}`)

  console.log(
    `compile: ${archive} (${(Bun.file(join(out, archive)).size / 2 ** 20).toFixed(1)} MiB)`,
  )
}

writeFileSync(join(out, "SHA256SUMS"), `${sums.join("\n")}\n`)

console.log(`compile: ${version} in ${out} (${Math.round(performance.now() - t0)} ms)`)
