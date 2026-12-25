// Runtime boundary for OpenBelt platform plugins: owns Bun virtual module registration,
// Bun.Transpiler import scanning, require.cache invalidation, dynamic ESM import validation,
// and Effect <-> Promise bridging so apps/platform/src/plugins stays pure Effect v4.
import { realpathSync } from "node:fs"
import { dirname, extname, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import { parserOf } from "./parser.ts"

const FOREIGN_EFFECT =
  /(?:[/\\]node_modules[/\\]effect(?:[/\\]|$)|[/\\]\.bun[/\\]install[/\\]cache[/\\]effect@)/

const EFFECT_SPECIFIER = /^effect(?:\/.*)?$/

const normalizePath = (value: string) => value.replaceAll("\\", "/")

const isBunfsPath = (value: string) =>
  value.startsWith("/$bunfs/") || /^[A-Za-z]:\/~BUN\//.test(value)

const hostRoots = (): ReadonlyArray<string> => {
  const dir = normalizePath(import.meta.dir)

  if (isBunfsPath(dir)) return []

  const raw = resolve(import.meta.dir, "../../..")
  const roots = new Set<string>([normalizePath(raw)])

  try {
    roots.add(normalizePath(realpathSync(raw)))
  } catch {
    // Ignore if import.meta.dir is virtual or inaccessible on disk.
  }

  return [...roots]
}

const HOST_ROOTS = hostRoots()

const HOST_IMPORTER_PREFIXES = HOST_ROOTS.flatMap((root) => [
  `${root}/apps/`,
  `${root}/packages/`,
  `${root}/scripts/`,
  `${root}/node_modules/`,
])

const HOST_NODE_MODULES_PREFIXES = HOST_ROOTS.map((root) => `${root}/node_modules/`)

const isHostImporter = (importer: string): boolean => {
  const normalized = normalizePath(importer)

  if (isBunfsPath(normalized)) return true

  return HOST_IMPORTER_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}

const isHostNodeModulesPath = (filePath: string): boolean => {
  const normalized = normalizePath(filePath)

  return HOST_NODE_MODULES_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}

const loaderFor = (file: string): "ts" | "tsx" | "js" | "jsx" => {
  const ext = extname(file)

  if (ext === ".tsx") return "tsx"

  if (ext === ".jsx") return "jsx"

  if (ext === ".ts" || ext === ".mts" || ext === ".cts") return "ts"

  return "js"
}

let registered = false

export const registerBunPluginHost = (modules: Readonly<Record<string, unknown>>) => {
  if (registered) return

  registered = true

  const allowedEffectList = Object.keys(modules)
    .filter((k) => EFFECT_SPECIFIER.test(k))
    .join(", ")

  Bun.plugin({
    name: "openbelt-platform-plugins",
    setup(build) {
      for (const [specifier, exportsObject] of Object.entries(modules)) {
        build.module(specifier, () => ({
          // SAFETY: Every entry in HOST_PLUGIN_MODULES is an ES module namespace or plain export object.
          exports: { ...(exportsObject as Record<string, unknown>), default: exportsObject },
          loader: "object",
        }))
      }

      build.onResolve({ filter: EFFECT_SPECIFIER }, (args) => {
        if (isHostImporter(args.importer) || Object.hasOwn(modules, args.path)) return undefined

        return { path: args.path, namespace: "openbelt-blocked-effect" }
      })

      build.onLoad({ filter: /.*/, namespace: "openbelt-blocked-effect" }, (args) => {
        throw new Error(
          `Platform plugin imported unsupported Effect module "${args.path}". Use one of OpenBelt's host-provided modules: ${allowedEffectList}.`,
        )
      })

      build.onLoad({ filter: FOREIGN_EFFECT }, (args) => {
        if (isHostNodeModulesPath(args.path)) return undefined

        throw new Error(
          `Platform plugin attempted to load a foreign copy of "effect" from ${args.path}; external plugins must use OpenBelt's host-provided Effect modules.`,
        )
      })
    },
  })
}

export const clearPluginModuleCache = (file: string) => {
  delete require.cache[file]
}

export type ScannedPluginImports = {
  readonly relative: ReadonlyArray<string>
  readonly forbiddenEffect: ReadonlyArray<string>
}

export const scanPluginImports = (
  file: string,
  src: string,
  virtualSpecifiers: ReadonlySet<string>,
): ScannedPluginImports => {
  const relative: Array<string> = []
  const forbiddenEffect: Array<string> = []

  const imports = (() => {
    try {
      return parserOf({ loader: loaderFor(file), target: "bun" }).scan(src).imports
    } catch {
      return []
    }
  })()

  for (const imp of imports) {
    if (virtualSpecifiers.has(imp.path)) continue

    if (EFFECT_SPECIFIER.test(imp.path)) {
      forbiddenEffect.push(imp.path)
      continue
    }

    if (imp.path.startsWith("./") || imp.path.startsWith("../")) {
      try {
        relative.push(Bun.resolveSync(imp.path, dirname(file)))
      } catch {
        // Let native ESM import surface missing relative dependency errors cleanly.
      }
    }
  }

  return { relative, forbiddenEffect }
}

export type ParsedPluginExport<EffectHost, PromiseHost, ConfigSchema = unknown> =
  | {
      readonly kind: "effect"
      readonly id: string
      readonly version?: string | undefined
      readonly apiVersion?: number | undefined
      readonly configSchema?: ConfigSchema | undefined
      readonly effect: (host: EffectHost) => Effect.Effect<void, never, Scope.Scope>
    }
  | {
      readonly kind: "promise"
      readonly id: string
      readonly version?: string | undefined
      readonly apiVersion?: number | undefined
      readonly configSchema?: ConfigSchema | undefined
      readonly setup: (host: PromiseHost) => Promise<void> | void
    }

const formatLoadError = (cause: unknown): string => {
  if (Predicate.isObject(cause)) {
    // SAFETY: Predicate.isObject(cause) verified above; Bun AggregateError/BuildError carries an `errors` array of BuildMessages.
    const obj = cause as Record<string, unknown>
    const inner = obj["errors"]

    if (Array.isArray(inner) && inner.length > 0) {
      const details = inner
        .slice(0, 5)
        .map((item) => {
          if (!Predicate.isObject(item)) return String(item)

          // SAFETY: Predicate.isObject(item) verified above.
          const msgObj = item as Record<string, unknown>

          const rawPos = msgObj["position"]
          const pos = Predicate.isObject(rawPos) ? rawPos : undefined

          const loc =
            pos !== undefined && typeof pos["line"] === "number"
              ? `${typeof pos["file"] === "string" ? pos["file"] : ""}:${pos["line"]}:${typeof pos["column"] === "number" ? pos["column"] : 0}: `
              : ""

          const text = typeof msgObj["message"] === "string" ? msgObj["message"] : String(item)

          return `${loc}${text}`
        })
        .join("; ")

      return details
    }
  }

  return cause instanceof Error ? cause.message : String(cause)
}

const isConfigSchemaValue = (candidate: unknown): boolean => {
  if (Schema.isSchema(candidate)) return true

  if (!Predicate.isObject(candidate) || !("~standard" in candidate)) return false

  // SAFETY: Predicate.isObject(candidate) verified above; Standard Schema v1 puts version/validate under "~standard".
  const std = (candidate as Record<string, unknown>)["~standard"]

  if (!Predicate.isObject(std)) return false

  // SAFETY: Predicate.isObject(std) verified above.
  const stdObj = std as Record<string, unknown>

  return stdObj["version"] === 1 && typeof stdObj["validate"] === "function"
}

export const loadPluginModuleExport = async <EffectHost, PromiseHost, ConfigSchema = unknown>(
  entry: string,
): Promise<
  | {
      readonly ok: true
      readonly exported: ParsedPluginExport<EffectHost, PromiseHost, ConfigSchema>
    }
  | { readonly ok: false; readonly error: string }
> => {
  try {
    const mod: unknown = await import(pathToFileURL(entry).href)

    if (!Predicate.isObject(mod)) {
      return { ok: false, error: "Plugin must export default { id, effect } or { id, setup }" }
    }

    // SAFETY: Predicate.isObject(mod) above verified mod is a non-null module namespace object.
    const record = mod as Record<string, unknown>
    const candidate = record["default"]

    if (!Predicate.isObject(candidate)) {
      return { ok: false, error: "Plugin must export default { id, effect } or { id, setup }" }
    }

    // SAFETY: Predicate.isObject(candidate) above verified candidate is a non-null object.
    const pluginObj = candidate as Record<string, unknown>
    const id = pluginObj["id"]
    const version = pluginObj["version"]
    const apiVersion = pluginObj["apiVersion"]
    const configSchema = pluginObj["configSchema"]
    const effectFn = pluginObj["effect"]
    const setupFn = pluginObj["setup"]

    if (typeof id !== "string" || id.length === 0) {
      return { ok: false, error: "Plugin export must have a non-empty string id" }
    }

    if (version !== undefined && (typeof version !== "string" || version.trim().length === 0)) {
      return { ok: false, error: `Plugin "${id}" version must be a non-empty string when provided` }
    }

    if (
      apiVersion !== undefined &&
      (typeof apiVersion !== "number" || !Number.isInteger(apiVersion) || apiVersion < 1)
    ) {
      return {
        ok: false,
        error: `Plugin "${id}" apiVersion must be a positive integer when provided`,
      }
    }

    if (configSchema !== undefined && !isConfigSchemaValue(configSchema)) {
      return {
        ok: false,
        error: `Plugin "${id}" configSchema must be an Effect Schema or Standard Schema v1 validator`,
      }
    }

    const trimmedVersion = version === undefined ? undefined : version.trim()
    // SAFETY: isConfigSchemaValue(configSchema) verified Effect Schema or Standard Schema v1 above.
    const validatedSchema = configSchema as ConfigSchema | undefined

    if (typeof effectFn === "function") {
      return {
        ok: true,
        exported: {
          kind: "effect",
          id,
          version: trimmedVersion,
          apiVersion,
          configSchema: validatedSchema,
          // SAFETY: typeof effectFn === "function" verified above; the plugin host invokes it inside Effect.suspend + catchCause.
          effect: effectFn as (host: EffectHost) => Effect.Effect<void, never, Scope.Scope>,
        },
      }
    }

    if (typeof setupFn === "function") {
      return {
        ok: true,
        exported: {
          kind: "promise",
          id,
          version: trimmedVersion,
          apiVersion,
          configSchema: validatedSchema,
          // SAFETY: typeof setupFn === "function" verified above; fromPromisePlugin invokes it inside Effect.promise + catchCause.
          setup: setupFn as (host: PromiseHost) => Promise<void> | void,
        },
      }
    }

    return { ok: false, error: "Plugin must export default { id, effect } or { id, setup }" }
  } catch (cause) {
    return {
      ok: false,
      error: formatLoadError(cause),
    }
  }
}

export const makePluginRootScope = (): Scope.Closeable => Effect.runSync(Scope.make())

export const runPluginEffect = <A>(effect: Effect.Effect<A>): Promise<A> =>
  Effect.runPromise(effect)

export const runPluginEffectSync = <A>(effect: Effect.Effect<A>): A => Effect.runSync(effect)
