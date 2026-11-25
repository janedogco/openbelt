// The compiled server's one entry (scripts/compile/build.ts builds it). With no arguments it is the server. The platform starts
// itself again for its other processes by script path (runtime/supervisor.ts a process, runtime/sandbox.ts a sandbox,
// runtime/browser.ts Chrome's lifeline), as `<execPath> [bun flags] <script> [args]`: those paths start that script here.
// The build points the code's own paths (import.meta.dir, .url, .resolve) at the folder next to the binary, which holds
// the files it reads at the paths the repo has them.
import { realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

declare const OPENBELT_BUILD: { readonly version: string; readonly commit: string }

// What the build's rewrites of import.meta call (scripts/compile/build.ts, relocate).
declare global {
  var openbeltRoot: string
  var openbeltUrl: (path: string) => string
  var openbeltRequire: NodeJS.Require
  var openbeltResolve: (specifier: string) => string
}

const root = dirname(realpathSync(process.execPath))

globalThis.openbeltRoot = root

globalThis.openbeltUrl = (path) => pathToFileURL(join(root, path)).href

globalThis.openbeltRequire = createRequire(join(root, "packages/platform/package.json"))

globalThis.openbeltResolve = (specifier) =>
  pathToFileURL(Bun.resolveSync(specifier, join(root, "packages/platform"))).href

process.env["OPENBELT_COMMIT"] ||= OPENBELT_BUILD.commit

const args = process.argv.slice(2)

if (args[0] === "--version") {
  console.log(`openbelt-server ${OPENBELT_BUILD.version} (${OPENBELT_BUILD.commit})`)
  process.exit(0)
}

if (args[0] === "data") {
  const { dataCommand } = await import("./runtime/backups.ts")

  await dataCommand(args.slice(1))
  process.exit(0)
}

const script = args.find((a) => a.endsWith(".ts"))

if (script === undefined && args.length > 0) {
  console.error(
    `openbelt-server: unknown arguments ${args.join(" ")}. Run it with none to start the server, data backup|restore|restore-backup to keep its data, or --version.`,
  )
  process.exit(2)
}

// argv here is [execPath, /$bunfs/root/<name>, ...args]; from source it is [bun, <script>, ...args]. Make it the source's,
// so the script reads its own arguments from process.argv[2] on.
process.argv = [
  process.execPath,
  script ?? join(root, "packages/platform/src/server.ts"),
  ...(script === undefined ? [] : args.slice(args.indexOf(script) + 1)),
]

if (script === undefined || script.endsWith("/src/server.ts")) await import("./server.ts")
else if (script.endsWith("/runtime/sandbox-process.ts"))
  await import("./runtime/sandbox-process.ts")
else if (script.endsWith("/runtime/browser-lifeline.ts"))
  await import("./runtime/browser-lifeline.ts")
else {
  console.error(`openbelt-server: ${script} is not one of its processes`)
  process.exit(2)
}
