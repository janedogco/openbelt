// The compiled server's one entry (scripts/ops/compile/build.ts builds it). With no arguments it is the server. The platform starts
// itself again for its other processes by script path (runtime/supervisor.ts a process, runtime/sandbox.ts a sandbox,
// runtime/browser.ts Chrome's lifeline), as `<execPath> [bun flags] <script> [args]`: those paths start that script here.
// The build points the code's own paths (import.meta.dir, .url, .resolve) at the folder next to the binary, which holds
// the files it reads at the paths the repo has them.
import { realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

declare const OPENBELT_BUILD: { readonly version: string; readonly commit: string }

// What the build's rewrites of import.meta call (scripts/ops/compile/build.ts, relocate).
declare global {
  var openbeltRoot: string
  var openbeltUrl: (path: string) => string
  var openbeltRequire: NodeJS.Require
  var openbeltResolve: (specifier: string) => string
}

const root = dirname(realpathSync(process.execPath))

globalThis.openbeltRoot = root

globalThis.openbeltUrl = (path) => pathToFileURL(join(root, path)).href

globalThis.openbeltRequire = createRequire(join(root, "apps/platform/package.json"))

globalThis.openbeltResolve = (specifier) => {
  for (const pkg of ["packages/runtime", "apps/platform"]) {
    try {
      return pathToFileURL(Bun.resolveSync(specifier, join(root, pkg))).href
    } catch {
      // try next workspace package
    }
  }

  return pathToFileURL(Bun.resolveSync(specifier, join(root, "apps/platform"))).href
}

process.env["OPENBELT_COMMIT"] ||= OPENBELT_BUILD.commit

const args = process.argv.slice(2)

if (args[0] === "--version") {
  console.log(`openbelt-server ${OPENBELT_BUILD.version} (${OPENBELT_BUILD.commit})`)
  process.exit(0)
}

if (args[0] === "data") {
  const { dataCommand } = await import("@openbelt/runtime/backups")

  await dataCommand(args.slice(1))
  process.exit(0)
}

if (args[0] !== undefined && !args[0].endsWith(".ts")) {
  const { runDaemonCommand } = await import("@openbelt/runtime/daemon")

  if (await runDaemonCommand(args[0], args.slice(1), OPENBELT_BUILD)) process.exit(0)
}

const script = args.find((a) => a.endsWith(".ts"))

if (script === undefined && args.length > 0) {
  console.error(`openbelt-server: unknown arguments ${args.join(" ")}. Run --help for commands.`)
  process.exit(2)
}

// argv here is [execPath, /$bunfs/root/<name>, ...args]; from source it is [bun, <script>, ...args]. Make it the source's,
// so the script reads its own arguments from process.argv[2] on.
process.argv = [
  process.execPath,
  script ?? join(root, "apps/platform/src/entry/server.ts"),
  ...(script === undefined ? [] : args.slice(args.indexOf(script) + 1)),
]

if (script === undefined || script.endsWith("/entry/server.ts")) await import("./server.ts")
else if (script.endsWith("/builtin/server/duckdb/worker.ts"))
  await import("../plugins/builtin/server/duckdb/worker.ts")
else if (script.endsWith("/builtin/server/wasm/worker.ts"))
  await import("../plugins/builtin/server/wasm/worker.ts")
else if (script.endsWith("/runtime/src/sandbox-process.ts"))
  await import("@openbelt/runtime/sandbox-process")
else if (script.endsWith("/runtime/src/browser-lifeline.ts"))
  await import("@openbelt/runtime/browser-lifeline")
else {
  console.error(`openbelt-server: ${script} is not one of its processes`)
  process.exit(2)
}
