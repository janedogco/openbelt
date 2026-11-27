import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Schema } from "effect"
import pkg from "../package.json" with { type: "json" }
import { hasMark, iconProblem } from "../packages/platform/src/marks.ts"
import type * as Catalog from "../packages/platform/src/providers.ts"
import { ICON_UNSAFE_SVG, indexSource, providerFiles } from "./providers.ts"
import { STARTERS } from "../packages/platform/src/starters.ts"
import { DIRECTORY_TOOLS } from "../packages/platform/src/two-tools.ts"

const ROOT = resolve(import.meta.dir, "..")

const PLATFORM = "packages/platform/src/"

const problems: Array<string> = []

// Each once: mid-merge, git lists a conflicted file once per side.
const files = [
  ...new Set(
    Bun.spawnSync(["git", "ls-files", "--cached", "--others", "--exclude-standard"], {
      cwd: ROOT,
    })
      .stdout.toString()
      .split("\n"),
  ),
].filter((f) => f !== "" && existsSync(join(ROOT, f)))

const read = (file: string) => readFileSync(join(ROOT, file), "utf8")

for (const file of files.filter((f) => f.startsWith(".github/") && /\.ya?ml$/.test(f))) {
  const source = read(file)

  for (const [, action] of source.matchAll(/\buses:\s*([^\s#]+)/g)) {
    if (action !== undefined && !action.startsWith("./") && !/@[a-f0-9]{40}$/.test(action))
      problems.push(
        `${file}: pin ${action} to a full upstream commit SHA, keeping its version in a comment.`,
      )
  }

  for (const [, body] of source.matchAll(
    /uses: actions\/upload-artifact@[^\n]+\n([\s\S]*?)(?=\n      -|\n  [a-z]|$)/g,
  )) {
    if (!/^\s+path: (\.verify\/ci-evidence|dist\/server)\/\s*$/m.test(body ?? ""))
      problems.push(
        `${file}: upload only .verify/ci-evidence/ from scripts/ci-evidence.ts (raw verification evidence contains credentials), or dist/server/ (the compiled server's archives, scanned as they are built).`,
      )
  }
}

const NO_UNIT_TESTS =
  "unit tests aren't allowed. Prove behavior against a real instance instead (scripts/verify/checks/)."

const TEST_RUNNER =
  /\bfrom\s+["'](bun:test|node:test|vitest|@vitest\/[^"']+|jest|@jest\/[^"']+|mocha|ava|tap|uvu)["']|\brequire\(["'](bun:test|node:test|vitest|jest|mocha)["']\)/

const TEST_PACKAGES = new Set([
  "vitest",
  "jest",
  "mocha",
  "ava",
  "tap",
  "uvu",
  "ts-jest",
  "@types/jest",
  "@types/mocha",
])

for (const f of files) {
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(f) || /(^|\/)__tests__\//.test(f)) {
    problems.push(`${f}: ${NO_UNIT_TESTS}`)
  } else if (/\.[cm]?[jt]sx?$/.test(f) && f !== "scripts/guard.ts" && TEST_RUNNER.test(read(f))) {
    problems.push(`${f}: imports a test runner; ${NO_UNIT_TESTS}`)
  }
}

for (const f of files.filter((name) => name === "package.json" || name.endsWith("/package.json"))) {
  const manifest = read(f)

  for (const name of TEST_PACKAGES)
    if (manifest.includes(`"${name}":`)) problems.push(`${f}: depends on ${name}; ${NO_UNIT_TESTS}`)

  if (/"test"\s*:/.test(manifest)) problems.push(`${f}: has a "test" script; ${NO_UNIT_TESTS}`)
}

for (const file of files.filter((f) => /^(?:\.agents|\.claude|docs\/agents)\//.test(f)))
  problems.push(
    `${file}: OpenBelt is public and keeps no agent skills or agent notes; keep them outside the repo.`,
  )

// 3. Bun is pinned: the scripts and the platform run on it.
if (Bun.version !== pkg.engines.bun) {
  problems.push(
    `running Bun ${Bun.version}, but package.json pins ${pkg.engines.bun}, the Bun the scripts and the platform are proved on. Run 'bun run setup:check' for the fix.`,
  )
}

const docSlugs = new Set(
  readdirSync(join(ROOT, "docs"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3)),
)

for (const slug of docSlugs) {
  const file = `docs/${slug}.md`

  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    problems.push(`${file}: page names are kebab-case (they become URLs).`)
  }

  const text = read(file)
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ""

  for (const key of ["title", "description"]) {
    if (!new RegExp(`^${key}: \\S`, "m").test(front)) {
      problems.push(
        `${file}: missing "${key}:" in frontmatter. It's what agents see in the docs index.`,
      )
    }
  }

  for (const m of text.matchAll(/\]\((?:\.\/|\/docs\/)([a-z0-9-]+)\.md(?:#[^)]*)?\)/g)) {
    if (!docSlugs.has(m[1] ?? ""))
      problems.push(`${file}: links to ${m[1]}.md, which doesn't exist.`)
  }
}

for (const f of files) {
  if (
    f.startsWith("tools/") ||
    f.startsWith("www/") ||
    f === "scripts/guard.ts" ||
    f === "GLOSSARY.md" ||
    f === "bun.lock" ||
    f === "packages/platform/storage.json"
  ) {
    continue
  }

  if (!/\.(md|ts|tsx|js|html|css|json|ya?ml)$/.test(f)) continue

  for (const [i, line] of read(f).split("\n").entries()) {
    const named = line
      .replace(/"sites?"/g, "")
      .replace(/\bmarketing sites?\b/gi, "")
      .replace(
        /\b(?:same|cross)-?site\b|\bclear-site-data\b|\bsec-fetch-site\b|\bog:site_name\b/gi,
        "",
      )

    if (
      /(?<![A-Za-z])[Ss]ites?(?![a-z])|(?<=[a-z])Sites?(?![a-z])|\bSITES?\b|(?<![\w.])\/s\/[\w<$]/.test(
        named,
      )
    ) {
      problems.push(
        `${f}:${i + 1}: say "app", not "site", in prose and names (deploy_app, AppDO, appPath, /a/<app>/, db.app): OpenBelt's word for what people build.`,
      )
    }
  }
}

for (const f of files) {
  if (f.startsWith("tools/") || f === "scripts/guard.ts") {
    continue
  }

  if (!/\.(md|ts|tsx|js|html)$/.test(f)) continue

  for (const [i, line] of read(f).split("\n").entries()) {
    if (/[—“”‘’]/.test(line)) {
      problems.push(
        `${f}:${i + 1}: no em dashes or curly quotes: they read as machine-written, and curly quotes break copied JSON and shell. Use a comma, period or parentheses, and straight quotes.`,
      )
    }
  }
}

const genFunction =
  /(?:^|\n)[ \t]*(?:export\s+)?(?:const\s+(\w+)\s*=|(\w+):)\s*(?:<[^=\n]*>)?\((?:[^()]|\([^()]*\))*\)\s*(?::[^=\n]*)?=>\s*Effect\.gen\(/g

for (const f of files) {
  if (!f.startsWith(PLATFORM) || !f.endsWith(".ts")) continue

  const text = read(f)

  for (const match of text.matchAll(genFunction)) {
    const line = text.slice(0, match.index).split("\n").length + 1

    problems.push(
      `${f}:${line}: ${match[1] ?? match[2]} returns Effect.gen: write it as Effect.fn("Name.method")(function* (…) {…}) (Effect.fnUntraced on hot paths).`,
    )
  }
}

for (const f of files) {
  if (!f.startsWith("scripts/verify/checks/") || !f.endsWith(".ts")) continue

  if (!read(f).includes("check(")) {
    problems.push(
      `${f}: a checks file records what it proves with ctx.check(name, ok, detail); a check that records nothing proves nothing.`,
    )
  }
}

const refusal =
  /new (?:Refused|Denied|Missing|Conflict)\b|\b(?:missing|checkSeq|sized|conflict|allow)\(/

const refusableFiles = files.filter(
  (f) =>
    f === `${PLATFORM}app.ts` ||
    f.startsWith(`${PLATFORM}app/`) ||
    f === `${PLATFORM}workspace.ts` ||
    f.startsWith(`${PLATFORM}workspace/`) ||
    f === `${PLATFORM}data.ts` ||
    f === `${PLATFORM}versions.ts`,
)

const refusable = new Set(
  refusableFiles.flatMap((file) => {
    const text = read(file)
    const ends = [...text.matchAll(/Effect\.fn(?:Untraced)?\(/g)].map((m) => m.index)

    const starts = [
      ...text.matchAll(/Effect\.fn\("(?:AppDO|WorkspaceDO|Dataset|Versions)\.(\w+)"\)/g),
    ]

    return starts.flatMap((m) => {
      const body = text.slice(m.index, ends.find((end) => end > m.index) ?? text.length)

      return refusal.test(body) ? [m[1] ?? ""] : []
    })
  }),
)

const mcpFiles = files.filter(
  (f) => f === `${PLATFORM}mcp.ts` || (f.startsWith(`${PLATFORM}mcp/`) && f.endsWith(".ts")),
)

for (const mcpFile of mcpFiles) {
  const src = read(mcpFile)

  for (const m of src.matchAll(/(?:getByName\([^)]*\)|workspace\(\)|\btarget)\.(\w+)\(/g)) {
    const method = m[1] ?? ""
    const before = src.slice(src.lastIndexOf("yield*", m.index), m.index)

    if (refusable.has(method) && !before.includes("remote(")) {
      const line = src.slice(0, m.index).split("\n").length

      problems.push(
        `${mcpFile}:${line}: .${method}(...) can be refused, so call it through remote(...): RPC drops the Refused class and the agent would get an internal error instead of the message.`,
      )
    }
  }
}

const ERRISH = String.raw`(?:\b(?:message|error|err|why|reason|cause|failure)\b|\.message\(\)|\.text\(\))`

const errorWording = [
  new RegExp(
    String.raw`${ERRISH}\)?\s*\??\.(?:includes|startsWith|endsWith|match|matchAll|search|indexOf)\(`,
    "g",
  ),
  new RegExp(
    String.raw`(?:\/[gimsuy]*|\b[A-Z][A-Z0-9_]*)\.(?:test|exec)\([^)]*${ERRISH}[^)]*\)`,
    "g",
  ),
]

for (const f of files) {
  if (!f.startsWith(PLATFORM) || !f.endsWith(".ts")) continue

  const text = read(f)
  const lines = text.split("\n")

  for (const pattern of errorWording) {
    for (const m of text.matchAll(pattern)) {
      const line = text.slice(0, m.index).split("\n").length

      if (/\/\/ wording: \S/.test(`${lines[line - 2] ?? ""}\n${lines[line - 1] ?? ""}`)) continue

      problems.push(
        `${f}:${line}: "${m[0]}" reads meaning out of an error's wording, which breaks silently when the wording changes. Branch on a field instead: the body's code, rule or seq (model.ts ErrorCode), or an Error's name; add one where it's missing. Text a browser or library writes with no such field: say so in a "// wording: why" comment.`,
      )
    }
  }
}

// 18. Stored data is found by name: a Durable Object class (its objects' files are named after it) and
// each SQLite table. Renaming one in code reads an empty new one and leaves the data behind.
// packages/platform/storage.json lists the names in use,
const STORAGE = "packages/platform/storage.json"

const storage = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      objects: Schema.Array(Schema.String),
      tables: Schema.Array(Schema.String),
      moved: Schema.Array(
        Schema.Struct({ name: Schema.String, to: Schema.String, why: Schema.String }),
      ),
      dropped: Schema.Array(Schema.Struct({ name: Schema.String, why: Schema.String })),
    }),
  ),
)(read(STORAGE))

const platformFiles = files.filter((f) => f.startsWith(PLATFORM) && f.endsWith(".ts"))

// A timeout in an object's event gives up on a wait that goes on by itself; the event must take its turn back before it goes on, or it
// runs beside another event of its object (2026-11-22, found by scripts/sim). holdingTimeout (runtime/wait.ts) does; the runtime's own
// waits on its own locks are exempt.
for (const file of platformFiles.filter((f) => !f.startsWith(`${PLATFORM}runtime/`))) {
  if (/\bEffect\.timeout(Option)?\(/.test(read(file)))
    problems.push(
      `${file}: use Runtime.holdingTimeout (runtime/wait.ts), not Effect.timeout/timeoutOption: in an object's event, the wait it gives up on goes on, and the event must take its turn back before it goes on.`,
    )
}

// Work an event starts and doesn't wait for, left running as a detached fiber, holds no turn: its storage is refused, and it once
// rolled back other events' writes (scripts/turnless-rollback.ts). It is a Runtime.tell (other objects only) or an
// ObjectState.ownEvent (this object).
for (const file of platformFiles.filter((f) => !f.startsWith(`${PLATFORM}runtime/`))) {
  if (/\bEffect\.(forkDetach|forkDaemon|runFork)\(/.test(read(file)))
    problems.push(
      `${file}: use Runtime.tell (work on other objects) or ObjectState.ownEvent (work on this object), not Effect.forkDetach/forkDaemon/runFork: a fiber an event leaves running holds no turn, and the kernel refuses its storage.`,
    )
}

const tablesIn = (f: string) => {
  const text = read(f)

  return [...text.matchAll(/CREATE TABLE IF NOT EXISTS (?:(\w+)|\$\{(\w+)\})/g)].map((m) => {
    if (m[1] !== undefined) return m[1]

    const variable = m[2] ?? ""

    const prefix = new RegExp(String.raw`const ${variable} = ` + "`" + String.raw`(\w+)\$\{`).exec(
      text,
    )?.[1]

    if (prefix === undefined)
      problems.push(
        `${f}: a table is named from \${${variable}}, which the guard can't read: build it in this file as const ${variable} = \`<prefix>_\${...}\`, so ${STORAGE} can list "<prefix>_*".`,
      )

    return `${prefix ?? "?"}*`
  })
}

const inCode = {
  objects: new Set(
    platformFiles.flatMap((f) =>
      [...read(f).matchAll(/DurableObject\(\s*"(\w+)"/g)].map((m) => m[1] ?? ""),
    ),
  ),
  tables: new Set(platformFiles.flatMap(tablesIn)),
}

const droppedNames = new Set(storage.dropped.map((d) => d.name))

const movedTo = new Map(storage.moved.map((m) => [m.name, m.to]))

for (const moved of storage.moved) {
  if (![...storage.tables, ...storage.objects].includes(moved.to))
    problems.push(
      `${STORAGE}: "${moved.name}" moved to "${moved.to}", which isn't in "tables" or "objects": the data it moved to is held there, so list it.`,
    )

  if ([...storage.tables, ...storage.objects].includes(moved.name))
    problems.push(
      `${STORAGE}: "${moved.name}" is in "tables" or "objects" and "moved": its data moved to "${moved.to}", so take it out of "tables".`,
    )
}

for (const kind of ["objects", "tables"] as const) {
  const what = kind === "objects" ? "Durable Object class" : "table"

  for (const name of storage[kind]) {
    if (!inCode[kind].has(name)) {
      problems.push(
        `${STORAGE}: the ${what} "${name}" holds data, and no code in ${PLATFORM} uses it any more, so that data is stranded at the next upgrade. Keep its name (rename the TypeScript, not the storage), or move the data on startup (ALTER TABLE ${name} RENAME TO ..., or copy it over, once) and list it in "moved" with where to and how, or, to drop it on purpose, move "${name}" to "dropped" with why.`,
      )
    }
  }

  for (const name of inCode[kind]) {
    if (!storage[kind].includes(name)) {
      problems.push(
        `${PLATFORM}: the ${what} "${name}" isn't in ${STORAGE}. ${droppedNames.has(name) ? `It was dropped on purpose ("dropped"), so reusing it would bring back old data under a new meaning: pick another name.` : movedTo.has(name) ? `Its data moved to "${movedTo.get(name) ?? ""}" ("moved"), and an old instance that still has it moves it again on startup: pick another name.` : `Add it to "${kind}": the names there hold data, and renaming one later loses it.`}`,
      )
    }
  }
}

const PROVIDERS = "packages/platform/providers"

const PROVIDERS_README = `${PROVIDERS}/README.md`

let catalog: typeof Catalog | undefined

try {
  catalog = await import("../packages/platform/src/providers.ts")
} catch (e) {
  problems.push(e instanceof Error ? e.message : String(e))
}

const publicProblem = (url: string) => {
  if (!URL.canParse(url)) return "isn't a URL"

  const { protocol, hostname } = new URL(url)

  if (protocol !== "https:") return "isn't https"

  return !hostname.includes(".") ||
    /^[\d.]+$|:|^\[/.test(hostname) ||
    /(^|\.)(localhost|local|internal|test|example|invalid|ts\.net|openbelt\.(?:ai|app|com|dev|page))$/.test(
      hostname,
    )
    ? `is ${hostname}, not a public host`
    : undefined
}

const CHANGES =
  /(^|[^a-z])(write|manage|admin|delete|modify|send|compose|full|repo)([^a-z]|$)|^https:\/\/mail\.google\.com\/?$|^https:\/\/www\.googleapis\.com\/auth\/(?!.*\.readonly$)/i

const discoveredProviders = providerFiles()

if (read(`${PROVIDERS}/index.ts`) !== indexSource(discoveredProviders))
  problems.push(
    `${PROVIDERS}/index.ts doesn't match the provider files in ${PROVIDERS}: run bun run providers index (it writes index.ts from the folder; don't edit it by hand).`,
  )

for (const dup of discoveredProviders.duplicateIcons)
  problems.push(`${PROVIDERS}/${dup}: keep one icon file per provider or family.`)

for (const icon of discoveredProviders.iconFiles) {
  const bytes = new Uint8Array(readFileSync(join(ROOT, PROVIDERS, icon.file)))
  const why = iconProblem(icon.type, bytes)

  if (why !== undefined) problems.push(`${PROVIDERS}/${icon.file}: ${why}.`)
  else if (icon.type === "image/svg+xml" && ICON_UNSAFE_SVG.test(new TextDecoder().decode(bytes)))
    problems.push(
      `${PROVIDERS}/${icon.file}: a catalog SVG icon cannot contain scripts, event handlers, javascript: URLs or foreignObject.`,
    )
}

if (catalog !== undefined) {
  const byUrl = new Map<string, string>()
  const byIssuer = new Map<string, { id: string; quirks: string }>()

  catalog.CATALOG.forEach((p, i) => {
    const path = catalog.FILE_NAMES[i] ?? "?"
    const file = `${PROVIDERS}/${path}.json`
    const [family = "", entry = ""] = path.split("/")

    if (p.id !== family && p.id !== `${family}-${entry}`)
      problems.push(
        `${file}: its id is "${p.id}": an entry's id is its family's folder name ("${family}", for the family's one entry or its MCP server) or <family>-<entry> ("${family}-${entry}"). Set one of those, or move the file to the folder its id names, then bun run providers index.`,
      )

    if (!hasMark({ connection: p.id, provider: p.id }, p.name))
      problems.push(
        `${file}: "${p.id}" has no icon: run bun run providers icons ${p.id} (or add its mark to packages/platform/src/marks.ts).`,
      )

    const urls = [
      ["url", p.url],
      ["docs", p.docs],
      ...(p.signIn === "oauth" ? [["issuer", p.issuer]] : []),
      ...(p.signIn === "oauth" && p.registration.kind === "admin"
        ? [["registration.registerAt", p.registration.registerAt]]
        : []),
      ...(p.signIn === "token" ? [["tokenAt", p.tokenAt]] : []),
      ...(p.signIn !== "token" && p.api?.spec !== undefined ? [["api.spec", p.api.spec]] : []),
    ]

    for (const [key = "", url = ""] of urls) {
      const why = publicProblem(url)

      if (why !== undefined)
        problems.push(
          `${file}: "${key}" ${why}. A shipped provider points only at https on a public host; a test server goes in a check (scripts/verify/checks/catalog.ts adds one by URL with "provider" for its defaults).`,
        )
    }

    const server = p.url.replace(/\/+$/, "")
    const twin = byUrl.get(server)

    if (twin !== undefined)
      problems.push(
        `${file}: its url is ${twin}'s too: one server is one provider. Keep one file (a second name for the same server is the admin's: bun run workspace connections add <name> --provider ${twin}).`,
      )
    else byUrl.set(server, p.id)

    if (p.signIn !== "oauth") return

    if (p.level === "read")
      for (const scope of p.scopes.filter((s) => CHANGES.test(s)))
        problems.push(
          `${file}: its level is "read", but the scope "${scope}" can change things. Ask only for scopes that read (the server's read or readonly ones), or set "level": "all" if people should change things by default.`,
        )

    const issuer = p.issuer.replace(/\/+$/, "")
    const quirks = JSON.stringify(catalog.quirksOf(p.id))
    const same = byIssuer.get(issuer)

    if (same !== undefined && same.quirks !== quirks)
      problems.push(
        `${file}: it signs in at ${issuer} like ${same.id}, but its quirks (or measured refreshRotates) differ, and a sign-in server has one set of quirks: make them the same in both files (${PROVIDERS_README}).`,
      )
    else byIssuer.set(issuer, { id: p.id, quirks })
  })
}

for (const [, copied] of read("Dockerfile").matchAll(/^COPY (scripts\/\S+\.ts) /gm)) {
  for (const [, name] of read(copied ?? "").matchAll(/^import [^;]*?from "([^"]+)"/gm)) {
    if (name !== undefined && !name.startsWith(".") && !/^(node|bun):/.test(name) && name !== "bun")
      problems.push(
        `${copied}: imports "${name}", and the image (Dockerfile) installs packages only where packages/platform resolves them, so this script can't load there (a container once failed to start for it). Put it in packages/platform/src (backups are runtime/backups.ts for this reason), or take what it needs from there.`,
      )
  }
}

// Every bun script one of ours starts gets a lifeline (packages/platform/src/runtime/lifeline.ts): stdin piped, and the script
// calls exitWithParent(), so it ends with its parent however the parent ends. Or the line before says why it mustn't:
// `// no lifeline: <why>`. And Chrome is driven over a pipe, never a port. Both because a parent that dies hard runs no cleanup:
// 240 headless Chromes and 15 test MCP servers were found running days after the runs that started them.
const LIFELINE = "packages/platform/src/runtime/lifeline.ts"

/** The text of the call whose "(" is at `open`, through its ")" (strings and comments skipped). */
const callAt = (text: string, open: number) => {
  let depth = 0

  for (let at = open; at < text.length; at++) {
    const c = text[at]

    if (c === '"' || c === "'" || c === "`") {
      for (at++; at < text.length && text[at] !== c; at++) if (text[at] === "\\") at++
    } else if (c === "/" && text[at + 1] === "/") {
      at = text.indexOf("\n", at)

      if (at === -1) break
    } else if (c === "(") depth++
    else if (c === ")" && --depth === 0) return text.slice(open, at + 1)
  }

  return text.slice(open)
}

const sourceFiles = files.filter(
  (f) => (f.startsWith("scripts/") || f.startsWith(PLATFORM)) && f.endsWith(".ts"),
)

for (const f of sourceFiles) {
  const text = read(f)

  for (const m of text.matchAll(
    /\b(?:Bun\.spawn|spawn)(\()\s*\[\s*(?:"bun"|process\.execPath)\s*,\s*([^,\]\n]+)/g,
  )) {
    const at = m.index + m[0].indexOf("(")
    const line = text.slice(0, at).split("\n").length
    const before = text.slice(0, at).split("\n").slice(-3).join("\n")
    const call = callAt(text, at)
    const script = (m[2] ?? "").trim()
    const where = `${f}:${line}`

    // bun's own commands (install, x, run): not a script of ours
    if (/^"(?:install|add|x|run|--version)"/.test(script)) continue

    if (before.includes("// no lifeline:")) continue

    // "pipe", or a choice that can be "pipe" (one that may outlive this process says when: dummy-mcp.ts's outlive)
    if (!/\bstdin:[^,\n]*"pipe"/.test(call)) {
      problems.push(
        `${where} starts a bun script with no lifeline: when this process dies hard (SIGKILL, a crash, a killed verify run), it runs on. Spawn it with stdin: "pipe" and call exitWithParent() at its top (${LIFELINE}); if it must outlive this process, say why on the line before: // no lifeline: <why>.`,
      )
      continue
    }

    if (script === '"-e"') {
      if (!call.includes('process.stdin.on("end"'))
        problems.push(
          `${where} runs inline code (bun -e) with stdin piped but never ends on it: add process.stdin.on("end", () => process.exit(0)); process.stdin.resume(); process.stdin.unref() to the code.`,
        )
      continue
    }

    const target =
      script === "import.meta.path"
        ? f
        : (() => {
            const tail = /"([^"]+\.ts)"/.exec(call)?.[1]?.replace(/^(?:\.\.?\/)+/, "")

            return tail === undefined ? undefined : sourceFiles.find((g) => g.endsWith(tail))
          })()

    if (target === undefined)
      problems.push(
        `${where} pipes stdin to a bun script the guard can't find from the call: name its file in a string literal ("scripts/x.ts", or join(import.meta.dir, "x.ts")), so it can check that file calls exitWithParent().`,
      )
    else if (!read(target).includes("exitWithParent("))
      problems.push(
        `${where} pipes stdin to ${target}, which never calls exitWithParent() (${LIFELINE}): call it at its top, so it ends when ${f} does.`,
      )
  }

  if (f !== "scripts/guard.ts" && text.includes('"--remote-debugging-port'))
    problems.push(
      `${f} starts Chrome with --remote-debugging-port: use --remote-debugging-pipe, so Chrome quits when this process ends however it ends (${LIFELINE}).`,
    )
}

const legacyWordsAllowed = new Set([
  "scripts/guard.ts",
  "GLOSSARY.md",
  "packages/platform/storage.json",
  "packages/platform/src/runtime/workspace-upgrade.ts",
  "scripts/verify/checks/workspace-upgrade.ts",
])

for (const file of files) {
  if (
    legacyWordsAllowed.has(file) ||
    file.includes("/vendor/") ||
    !/\.(?:ts|rs|md|json|ya?ml|html)$/.test(file)
  )
    continue

  const text = read(file)
    .replaceAll(/https?:[^\s<>"'`]+/g, "")
    .replaceAll(/read:org|org:read|organizations:read/g, "")

  const words =
    `${file}\n${text}`.match(/[A-Z]+(?=[A-Z][a-z]|[^A-Za-z]|$)|[A-Z]?[a-z]+|[A-Z]+/g) ?? []

  if (
    words.some((word) =>
      ["org", "orgs", "organization", "organizations"].includes(word.toLowerCase()),
    )
  )
    problems.push(
      `${file}: use workspace terminology in first-party code, contracts, and prose; legacy names belong only in the workspace migration, and upstream identifiers keep their provider's spelling.`,
    )
}

for (const file of files.filter(
  (f) => f.startsWith(PLATFORM) && f.endsWith(".ts") && f !== `${PLATFORM}theme.ts`,
)) {
  if (/localStorage\.(?:getItem|setItem|removeItem)\(["']openbelt-theme["']/.test(read(file)))
    problems.push(
      `${file}: use THEME_SCRIPT from theme.ts and the person's shared preference; only theme.ts may read legacy browser theme storage during migration.`,
    )
}

// Helper text: the small print under headings, rows and fields. Past eight words it is usually a
// sentence that explains what the page already shows (brand/WRITING.md: say each thing once; a
// footnote belongs in the docs). COPY_KEPT holds the longer ones kept on purpose (errors, setup
// steps, consent, empty states); it only shrinks.
const COPY_WORDS = 8

const COPY_KEPT = new Set<string>([
  "${p.name} is already added as ${p.id}. Add it again under another name, for a second account or workspace.",
  "${workspace} has no group of that name: it may have been deleted.",
  "Go back to your agent; you can close this tab.",
  "It uses the ${maker} OAuth app your workspace already set up.",
  "Once per workspace. You can also do it later, on its page.",
  "Paste it here, never into a chat with an agent.",
  "Your access to ${label} is off, so ${app} can",
  "Your own account, or the workspace's while you have none.",
])

const copyWords = (text: string) =>
  text
    .replaceAll(/\$\{[^}]*\}/g, " X ")
    .replaceAll(/<[^>]*>/g, " ")
    .split(/\s+/)
    .filter((w) => /\w/.test(w)).length

const copySeen = new Set<string>()

for (const file of files.filter((f) => f.startsWith(PLATFORM) && f.endsWith(".ts"))) {
  const source = read(file)

  const found = [
    ...[
      ...source.matchAll(
        /class=\\?"(?:[\w-]+ )*(?:small|sub|note|muted|hint|when|intro)(?: [\w-]+)*\\?"\s*>([^<'`"]*)/g,
      ),
    ].map((m) => m[1] ?? ""),
    ...[...source.matchAll(/(?<![\w.])sub\(\s*(?:html)?(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g)].map(
      (m) => m[2] ?? "",
    ),
  ]

  for (const text of found.flatMap((t) => {
    const clean = t.trim().replaceAll(/\s+/g, " ")

    return copyWords(clean) > COPY_WORDS ? [clean] : []
  })) {
    copySeen.add(text)

    if (!COPY_KEPT.has(text))
      problems.push(
        `${file}: "${text.slice(0, 80)}" is ${copyWords(text)} words of helper text. Cut it to ${COPY_WORDS} or fewer, or drop it: the page should explain itself and the docs hold the rest (brand/WRITING.md).`,
      )
  }
}

for (const text of COPY_KEPT)
  if (!copySeen.has(text))
    problems.push(
      `scripts/guard.ts: COPY_KEPT has "${text.slice(0, 80)}", which no page has any more: remove it.`,
    )

// SafeHtml enforcement: views must compose HTML with html`...` from html.ts instead of manual escape()
// or untagged HTML template literals.
const SAFE_HTML_FILES = new Set([
  `${PLATFORM}home.ts`,
  `${PLATFORM}frame.ts`,
  `${PLATFORM}dials.ts`,
  `${PLATFORM}app-pwa.ts`,
])

const isSafeHtmlFile = (file: string) =>
  SAFE_HTML_FILES.has(file) ||
  (file.startsWith(`${PLATFORM}pages/`) && file.endsWith(".ts")) ||
  (file.startsWith(`${PLATFORM}home/`) && file.endsWith(".ts"))

const RAW_HTML_TAG =
  /`\s*(?:<!doctype\s+html|<\/?(?:html|head|body|div|section|main|header|nav|footer|aside|dialog|form|table|thead|tbody|tr|th|td|ul|ol|li|dl|dt|dd|p|span|a|button|label|input|select|option|textarea|details|summary|h[1-6]|figure|figcaption)\b)/gi

for (const file of files.filter(isSafeHtmlFile)) {
  const source = read(file)

  if (/(?<![.\w])escape\s*\(/.test(source))
    problems.push(
      `${file}: manual escape() call is forbidden in SafeHtml views; compose with html\`...\` from html.ts instead.`,
    )

  if (/\s[a-z][a-z0-9:-]*='[^']*\$\{/.test(source))
    problems.push(
      `${file}: use double-quoted HTML attributes around interpolations (escapeHtml escapes double quotes, not apostrophes).`,
    )

  if (
    (file.startsWith(`${PLATFORM}pages/`) && file !== `${PLATFORM}pages/styles.ts`) ||
    (file.startsWith(`${PLATFORM}home/`) &&
      file !== `${PLATFORM}home/shell-styles.ts` &&
      file !== `${PLATFORM}home/gallery-styles.ts`)
  ) {
    for (const m of source.matchAll(RAW_HTML_TAG)) {
      const before = source.slice(Math.max(0, m.index - 24), m.index)

      if (!/(?:\bhtml|\brawHtml\(\s*)$/.test(before)) {
        const line = source.slice(0, m.index).split("\n").length

        problems.push(
          `${file}:${line}: raw HTML template literal outside html\`...\` / rawHtml(...); tag it with html\`...\` so interpolations are auto-escaped.`,
        )
      }
    }
  }
}

// A starter's gallery picture made ahead must show its files and data as they are (starters.ts): one of older ones would be shown
// for a starter that looks otherwise, so the platform ignores it, and it's made again here.
for (const starter of STARTERS)
  if (starter.picture.kind === "missing" || starter.picture.kind === "stale")
    problems.push(
      `packages/platform/starters/${starter.name}: its gallery picture is ${starter.picture.kind === "missing" ? "missing" : "of other files or data than it has now"}: run bun run starters:pictures and commit what it writes.`,
    )

// Every MCP tool description stays concise (apps.ts enforces the same 700-character limit at runtime).
const MCP_TOOL_DESCRIPTION_MAX = 700

const readLiteral = (
  text: string,
  from: number,
  constants: ReadonlyMap<string, string>,
): string | undefined => {
  let at = from

  while (at < text.length && /\s/.test(text[at] ?? "")) at += 1

  const quote = text[at]

  if (quote !== '"' && quote !== "'" && quote !== "`") return undefined

  let out = ""

  const escapes = new Map([
    ["n", "\n"],
    ["t", "\t"],
  ])

  for (at += 1; at < text.length; at += 1) {
    const c = text[at]

    if (c === "\\") {
      const next = text[at + 1] ?? ""

      out += escapes.get(next) ?? next
      at += 1
      continue
    }

    if (c === quote)
      return quote === "`"
        ? out.replaceAll(
            /\$\{([A-Z0-9_]+)\}/g,
            (whole, name: string) => constants.get(name) ?? whole,
          )
        : out

    out += c
  }

  return undefined
}

const numericConstants = (text: string) =>
  new Map(
    [...text.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*(\d[\d_]*)\b/g)].map((m) => [
      m[1] ?? "",
      (m[2] ?? "").replaceAll("_", ""),
    ]),
  )

const mcpDescriptions: Array<{
  readonly file: string
  readonly name: string
  readonly text: string
}> = []

for (const mcpFile of mcpFiles) {
  const src = read(mcpFile)
  const consts = numericConstants(src)

  for (const m of src.matchAll(/\bTool\.make\(\s*"([^"]+)"\s*,\s*\{\s*description:\s*/g)) {
    const text = readLiteral(src, m.index + m[0].length, consts)

    if (text !== undefined) mcpDescriptions.push({ file: mcpFile, name: m[1] ?? "", text })
  }
}

for (const [file, symbol, name] of [
  [`${PLATFORM}mcp/tools-check.ts`, "APP_PICTURE_DESCRIPTION", "app_picture"],
  [`${PLATFORM}mcp/tools-workspace.ts`, "SEARCH_DESCRIPTION", "search"],
  [`${PLATFORM}two-tools.ts`, "CALL_DESCRIPTION", "call"],
] as const) {
  const src = read(file)
  const hit = new RegExp(`\\bconst\\s+${symbol}\\s*=\\s*`).exec(src)

  const text =
    hit === null ? undefined : readLiteral(src, hit.index + hit[0].length, numericConstants(src))

  if (text !== undefined) mcpDescriptions.push({ file, name, text })
}

const mgmtSource = read(`${PLATFORM}management.ts`)

const mgmtConsts = numericConstants(mgmtSource)

for (const m of mgmtSource.matchAll(/\boperation\(\{\s*name:\s*"([^"]+)"\s*,\s*description:\s*/g)) {
  const text = readLiteral(mgmtSource, m.index + m[0].length, mgmtConsts)

  if (text !== undefined)
    mcpDescriptions.push({ file: `${PLATFORM}management.ts`, name: m[1] ?? "", text })
}

if (mcpDescriptions.length < 90)
  problems.push(
    `scripts/guard.ts: found only ${mcpDescriptions.length} MCP tool descriptions (expected at least 90): update the guard pattern if tool definitions moved.`,
  )

for (const { file, name, text } of mcpDescriptions) {
  if (text.length > MCP_TOOL_DESCRIPTION_MAX)
    problems.push(
      `${file}: MCP tool "${name}" description is ${text.length} characters (max ${MCP_TOOL_DESCRIPTION_MAX}): trim it so tool schemas stay compact.`,
    )

  if (text.includes("OpenBelt hosts small apps"))
    problems.push(
      `${file}: MCP tool "${name}" description repeats the server introduction ("OpenBelt hosts small apps").`,
    )
}

// Browser scripts live in packages/platform/src/client/*.browser.js (checked by tsc -b, oxlint, and oxfmt)
// instead of raw template literals in server TS files.
const RAW_SCRIPT_CONST = /\bconst\s+(?:[A-Z0-9_]+_)?SCRIPT\s*=\s*`/g

for (const file of files.filter(
  (f) => f.startsWith(PLATFORM) && f.endsWith(".ts") && !f.startsWith(`${PLATFORM}client/`),
)) {
  const source = read(file)

  for (const m of source.matchAll(RAW_SCRIPT_CONST)) {
    const line = source.slice(0, m.index).split("\n").length

    problems.push(
      `${file}:${line}: raw inline JS template literal (${m[0].trim()}); move browser JS into packages/platform/src/client/*.browser.js and import it with { type: "text" } (using renderClient() for placeholders).`,
    )
  }
}

// Circles (border-radius: 50%) need corner-shape: round so global squircle overrides don't turn spinners or dots into squircles.
for (const file of files.filter(
  (f) =>
    (f.startsWith("brand/") && f.endsWith(".css")) ||
    (f.startsWith(PLATFORM) && f.endsWith(".ts")) ||
    (f.startsWith("desktop/src/") && f.endsWith(".cjs")),
)) {
  const source = read(file)

  for (const m of source.matchAll(/border-radius\s*:\s*50%/g)) {
    const open = source.lastIndexOf("{", m.index)
    const close = source.indexOf("}", m.index)
    const block = open !== -1 && close !== -1 ? source.slice(open, close) : ""

    if (!/corner-shape\s*:\s*round/.test(block)) {
      const line = source.slice(0, m.index).split("\n").length

      problems.push(
        `${file}:${line}: border-radius: 50% without corner-shape: round in the same rule (pseudo-elements don't inherit corner-shape, so spinners and dots render as squircles).`,
      )
    }
  }
}

// Every tool exposed on /mcp/directory must have a short name (<= 64 chars) and must never include
// generic catch-all dispatchers or third-party proxy callers rejected by OpenAI (§6.2b) and Anthropic.
const DISALLOWED_DIRECTORY_TOOLS = new Set(["search", "call", "execute", "connection_call"])

for (const name of DIRECTORY_TOOLS) {
  if (name.length > 64)
    problems.push(`two-tools.ts: DIRECTORY_TOOLS entry "${name}" exceeds 64 characters.`)

  if (DISALLOWED_DIRECTORY_TOOLS.has(name))
    problems.push(
      `two-tools.ts: DIRECTORY_TOOLS must not include catch-all or proxy tool "${name}".`,
    )
}

if (problems.length > 0) {
  console.error(problems.map((p) => `✗ ${p}`).join("\n"))
  process.exit(1)
}
