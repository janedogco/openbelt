// bun scripts/ops/compile/release.ts [--dir dist/server] [--publish <owner/repo>]: the archives bun run compile made, as a
// release. Checks them first: all four platforms (linux/darwin x64/arm64), one version (not -dirty), every file in SHA256SUMS
// matching, the version's commit on origin/main. Then writes <dir>/RELEASE.md (the notes) and prints what a release holds. With
// --publish it makes the GitHub release v<version> on that repository with gh (GH_TOKEN), the archives and SHA256SUMS as its
// files; a release that exists already is left as it is. Without --publish nothing leaves this machine.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "../../..")

const args = process.argv.slice(2)

const option = (name: string) => {
  const at = args.indexOf(name)

  return at === -1 ? undefined : args[at + 1]
}

const dir = resolve(option("--dir") ?? join(ROOT, "dist/server"))

const publish = option("--publish")

const fail = (message: string): never => {
  console.error(`release: ${message}`)
  process.exit(1)
}

const run = (cmd: ReadonlyArray<string>) => {
  const ran = Bun.spawnSync([...cmd], { cwd: ROOT, stdout: "pipe", stderr: "pipe" })

  return {
    ok: ran.exitCode === 0,
    out: ran.stdout.toString().trim(),
    err: ran.stderr.toString().trim(),
  }
}

if (!existsSync(join(dir, "SHA256SUMS")))
  fail(`${dir} has no SHA256SUMS: run bun run compile first`)

const PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"] as const

const NAME =
  /^openbelt-server-(\d{4}\.\d{2}\.\d{2}\.\d{4}(?:-dirty)?)-(linux-x64|linux-arm64|darwin-arm64|darwin-x64)\.tar\.gz$/

const sums = readFileSync(join(dir, "SHA256SUMS"), "utf8")
  .trim()
  .split("\n")
  .map((line) => {
    const [sum = "", file = ""] = line.split(/\s+/)

    return { sum, file, name: NAME.exec(file) }
  })

const archives = readdirSync(dir).filter((f) => f.endsWith(".tar.gz"))

for (const file of archives)
  if (!sums.some((s) => s.file === file)) fail(`${file} is not in SHA256SUMS`)

for (const s of sums) {
  if (s.name === null) fail(`${s.file}: not an archive bun run compile names`)

  if (!existsSync(join(dir, s.file))) fail(`${s.file} is in SHA256SUMS but not in ${dir}`)

  const actual = new Bun.CryptoHasher("sha256")
    .update(readFileSync(join(dir, s.file)))
    .digest("hex")

  if (actual !== s.sum) fail(`${s.file}: its SHA-256 is ${actual}, SHA256SUMS says ${s.sum}`)
}

const versions = [...new Set(sums.map((s) => s.name?.[1] ?? ""))]

const platforms = sums.map((s) => s.name?.[2] ?? "").toSorted()

if (versions.length !== 1) fail(`more than one version: ${versions.join(", ")}`)

const [version = ""] = versions

if (platforms.join(",") !== PLATFORMS.join(","))
  fail(`a release has ${PLATFORMS.join(", ")}; this one has ${platforms.join(", ")}`)

if (version.endsWith("-dirty")) fail(`${version} was built from a changed tree: build a commit`)

// The commit each archive says it is (VERSION, the second line), the same for every archive, and on main.
const commits = sums.map((s) => {
  const listed = run([
    "tar",
    "-xzOf",
    join(dir, s.file),
    `openbelt-server-${version}-${s.name?.[2] ?? ""}/VERSION`,
  ])

  if (!listed.ok) fail(`${s.file}: no VERSION in it (${listed.err})`)

  return listed.out.split("\n")[1] ?? ""
})

const [commit = ""] = commits

if (new Set(commits).size !== 1 || !/^[0-9a-f]{40}$/.test(commit))
  fail(`the archives name different or no commits: ${commits.join(", ")}`)

run(["git", "fetch", "-q", "origin", "main"])

if (!run(["git", "merge-base", "--is-ancestor", commit, "origin/main"]).ok)
  fail(`${commit.slice(0, 12)} is not on origin/main: a release is made from main`)

const sizes = sums.map(
  (s) =>
    `| ${s.file} | ${(Bun.file(join(dir, s.file)).size / 2 ** 20).toFixed(1)} MiB | \`${s.sum}\` |`,
)

const notes = `Install and run with:

\`\`\`sh
curl -fsSL https://openbelt.com/server | sh
\`\`\`

OpenBelt server built from ${commit.slice(0, 12)}.

| File | Size | SHA-256 |
|---|---|---|
${sizes.join("\n")}

Or unpack an archive manually and run \`openbelt-server\` (\`--version\` says what it is; docs/running.md, "Compiled server").
\`sha256sum --check SHA256SUMS\` checks a download.
`

writeFileSync(join(dir, "RELEASE.md"), notes)

const tag = `v${version}`

console.log(
  `release: ${tag} (${commit.slice(0, 12)}), ${sums.length} archives, notes in ${join(dir, "RELEASE.md")}`,
)

if (publish === undefined) {
  console.log("release: dry run; --publish <owner/repo> makes it")
  process.exit(0)
}

if (run(["gh", "release", "view", tag, "--repo", publish]).ok) {
  console.log(`release: ${publish} has ${tag} already; left as it is`)
  process.exit(0)
}

const made = run([
  "gh",
  "release",
  "create",
  tag,
  "--repo",
  publish,
  "--title",
  `OpenBelt server ${version}`,
  "--notes-file",
  join(dir, "RELEASE.md"),
  ...sums.map((s) => join(dir, s.file)),
  join(dir, "SHA256SUMS"),
])

if (!made.ok) fail(`gh release create: ${made.err}`)

console.log(`release: ${made.out}`)
