// Compiles multi-module browser bundles under `packages/client/src/` into committed text assets
// (`packages/client/src/<name>.bundle.txt`) imported via `with { type: "text" }`. Supports Solid 2.0
// TSX islands (@solidjs/compiler) and plain JS/TS browser bundles (ESM or IIFE).
import { transform } from "@solidjs/compiler"
import type { BuildConfig, BunPlugin } from "bun"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const ROOT = realpathSync(resolve(import.meta.dir, "../.."))

export type ClientBundleFormat = "esm" | "iife"

export type ClientBundleSpec = {
  readonly name: string
  readonly entry: string
  readonly out: string
  readonly format: ClientBundleFormat
  readonly minify: boolean
  readonly solid?: boolean
}

export type BuildOptions = {
  readonly check?: boolean
}

export type BuildResult = {
  readonly name: string
  readonly out: string
  readonly ok: boolean
  readonly ms: number
  readonly rawBytes: number
  readonly gzBytes: number
  readonly hash: string
  readonly changed: boolean
  readonly missing: boolean
}

/** Standard multi-module browser bundle: packages/client/src/<name>/index.js -> packages/client/src/<name>.bundle.txt. */
export const browserBundle = (
  name: string,
  format: ClientBundleFormat,
  options?: { readonly entry?: string; readonly minify?: boolean },
): ClientBundleSpec => ({
  name,
  entry: options?.entry ?? `packages/client/src/${name}/index.js`,
  out: `packages/client/src/${name}.bundle.txt`,
  format,
  minify: options?.minify ?? false,
})

export const CLIENT_BUNDLES: ReadonlyArray<ClientBundleSpec> = [
  {
    name: "studio",
    entry: "packages/client/src/studio/index.tsx",
    out: "packages/client/src/studio.bundle.txt",
    format: "iife",
    minify: true,
    solid: true,
  },
  browserBundle("sdk", "esm", { entry: "apps/platform/src/plugins/builtin/browser/sdk.js" }),
  browserBundle("frame-panel", "iife"),
  browserBundle("app-collections", "iife", {
    entry: "packages/client/src/app-collections/index.ts",
    minify: true,
  }),
  browserBundle("home-gallery", "iife"),
  browserBundle("palette", "iife"),
]

const solidPlugin: BunPlugin = {
  name: "solid-2",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const source = await Bun.file(args.path).text()

      const transformed = transform(source, {
        filename: args.path,
        generate: "dom",
        hydratable: false,
      })

      return { contents: transformed.code, loader: "ts" }
    })
  },
}

// Bun emits non-minified module header comments relative to process.cwd(), not BuildConfig.root.
// Run Bun.build from the canonical repo root so every machine and checkout produces byte-identical output.
const withRepoCwd = async <T>(fn: () => Promise<T>): Promise<T> => {
  const prevCwd = process.cwd()
  const needsChdir = prevCwd !== ROOT

  if (needsChdir) process.chdir(ROOT)

  try {
    return await fn()
  } finally {
    if (needsChdir) process.chdir(prevCwd)
  }
}

const buildBundleInRepoCwd = async (
  spec: ClientBundleSpec,
  options?: BuildOptions,
): Promise<BuildResult> => {
  const check = options?.check === true
  const t0 = performance.now()
  const entryPath = join(ROOT, spec.entry)
  const outPath = join(ROOT, spec.out)
  const prevEnv = process.env.NODE_ENV

  if (spec.solid === true) process.env.NODE_ENV = "production"

  try {
    const baseConfig: BuildConfig = {
      entrypoints: [entryPath],
      root: ROOT,
      target: "browser",
      format: spec.format,
      minify: spec.minify,
      conditions: ["browser", "production"],
      throw: false,
    }

    const buildConfig: BuildConfig =
      spec.solid === true
        ? {
            ...baseConfig,
            define: { "process.env.NODE_ENV": '"production"' },
            plugins: [solidPlugin],
          }
        : baseConfig

    const result = await Bun.build(buildConfig)

    if (!result.success) {
      const detail = result.logs.map((log) => log.message).join("; ")

      throw new Error(
        `build-client: failed to compile ${spec.name}${detail === "" ? "" : `: ${detail}`}`,
      )
    }

    const output = result.outputs[0]

    if (output === undefined)
      throw new Error(`build-client: missing output artifact for ${spec.name}`)

    const code = await output.text()

    if (code.includes(ROOT))
      throw new Error(`build-client: ${spec.out} contains absolute checkout path (${ROOT})`)

    const hash = createHash("sha256").update(code).digest("hex").slice(0, 12)
    const gzBytes = Bun.gzipSync(Buffer.from(code)).length
    const missing = !existsSync(outPath)
    const prev = missing ? null : readFileSync(outPath, "utf8")
    const changed = prev !== code

    if (changed && !check) writeFileSync(outPath, code)

    return {
      name: spec.name,
      out: spec.out,
      ok: !check || !changed,
      ms: Number((performance.now() - t0).toFixed(1)),
      rawBytes: code.length,
      gzBytes,
      hash,
      changed,
      missing,
    }
  } finally {
    if (spec.solid === true) {
      if (prevEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = prevEnv
    }
  }
}

export const buildClientBundles = async (options?: BuildOptions): Promise<Array<BuildResult>> =>
  withRepoCwd(async () => {
    const results: Array<BuildResult> = []

    for (const spec of CLIENT_BUNDLES) {
      results.push(await buildBundleInRepoCwd(spec, options))
    }

    return results
  })

export const buildStudioClient = async (options?: BuildOptions): Promise<BuildResult> => {
  const studio = CLIENT_BUNDLES.find((bundle) => bundle.name === "studio")

  if (studio === undefined) throw new Error("build-client: missing studio bundle spec")

  return withRepoCwd(() => buildBundleInRepoCwd(studio, options))
}

export const clientBundleDriftProblems = async (): Promise<Array<string>> => {
  const problems: Array<string> = []

  await withRepoCwd(async () => {
    for (const spec of CLIENT_BUNDLES) {
      try {
        const res = await buildBundleInRepoCwd(spec, { check: true })

        if (res.missing)
          problems.push(
            `${res.out}: missing client bundle; run bun run build:client and commit what it writes.`,
          )
        else if (res.changed)
          problems.push(
            `${res.out}: doesn't match its sources in ${spec.entry}; run bun run build:client and commit what it writes.`,
          )
      } catch (error) {
        problems.push(
          `${spec.out}: client bundle build failed (${error instanceof Error ? error.message : String(error)}).`,
        )
      }
    }
  })

  return problems
}

if (import.meta.main) {
  const check = process.argv.includes("--check")
  const results = await buildClientBundles({ check })

  for (const res of results) {
    const status = check
      ? res.missing
        ? "missing"
        : res.changed
          ? "stale"
          : "ok"
      : res.changed
        ? "updated"
        : "unchanged"

    console.log(
      `build-client: ${res.name}.bundle.txt ${res.ms} ms (${(res.rawBytes / 1024).toFixed(1)} KB raw / ${(res.gzBytes / 1024).toFixed(1)} KB gz, ${res.hash}, ${status})`,
    )
  }

  const stale = results.filter((res) => !res.ok)

  if (check && stale.length > 0) {
    console.error(
      `build-client: ${stale.map((res) => res.out).join(", ")} out of date; run bun run build:client`,
    )
    process.exit(1)
  }
}
