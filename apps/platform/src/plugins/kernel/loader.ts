// Graph-fingerprinted ESM hot-reload loader (adapted from OpenCode v2's source.bun.ts).
// Walks transitive local imports via @openbelt/runtime/plugin-host, blocks unsupported effect/*
// imports before Bun resolves or auto-installs them, clears module cache entries on digest change,
// recovers cleanly from syntax/load errors, and watches every tracked folder.
import { createHash } from "node:crypto"
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  watch as fsWatch,
  type FSWatcher,
} from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { PLUGIN_API_VERSION, type PluginConfigSchema } from "@openbelt/plugin"
import {
  clearPluginModuleCache,
  loadPluginModuleExport,
  scanPluginImports,
} from "@openbelt/runtime/plugin-host"
import {
  type EffectPluginDefinition,
  fromPromisePlugin,
  type PluginHost,
  type PromisePluginDefinition,
  type PromisePluginHost,
} from "./host.ts"
import { ensurePluginRuntime, HOST_PLUGIN_SPECIFIERS } from "./runtime.ts"

export type LoadedGeneration = {
  readonly id: string
  readonly revision: string
  readonly version?: string | undefined
  readonly source: "local"
  readonly path?: string | undefined
  readonly plugin: EffectPluginDefinition<unknown>
}

export type LoadFailure = {
  readonly target: string
  readonly error: string
}

export type ReadPluginOutcome =
  | { readonly ok: true; readonly generation: LoadedGeneration }
  | { readonly ok: false; readonly failure: LoadFailure }

type TrackedSource = {
  readonly canonical: string
  readonly files: Map<string, string>
  readonly result: ReadPluginOutcome
}

const realPathOrSelf = (file: string): string => {
  try {
    return realpathSync(file)
  } catch {
    return file
  }
}

const addPathWatchAncestors = (targetPath: string, dirs: Set<string>) => {
  let cursor = resolve(targetPath)
  let sawMissing = false

  while (true) {
    try {
      const stat = lstatSync(cursor)

      if (sawMissing) {
        dirs.add(realPathOrSelf(cursor))
        sawMissing = false
      }

      if (stat.isSymbolicLink()) {
        dirs.add(realPathOrSelf(dirname(cursor)))
      }
    } catch {
      sawMissing = true
    }

    const parent = dirname(cursor)

    if (parent === cursor) break

    cursor = parent
  }
}

const dirIdentity = (dir: string): { readonly dev: number; readonly ino: number } | undefined => {
  try {
    const st = statSync(dir)

    return st.isDirectory() ? { dev: st.dev, ino: st.ino } : undefined
  } catch {
    return undefined
  }
}

const sha256 = (file: string) => {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex")
  } catch {
    return "missing"
  }
}

const invalidateAndCollect = (canonicalEntry: string) => {
  const files = new Map<string, string>()
  const forbiddenEffect: Array<string> = []

  const visit = (rawFile: string) => {
    const file = realPathOrSelf(rawFile)

    if (file !== canonicalEntry && file.split(sep).includes("node_modules")) return

    if (files.has(file)) return

    files.set(file, sha256(file))
    clearPluginModuleCache(file)

    if (!/\.[cm]?[jt]sx?$/.test(file)) return

    let src = ""

    try {
      src = readFileSync(file, "utf8")
    } catch {
      return
    }

    const scanned = scanPluginImports(file, src, HOST_PLUGIN_SPECIFIERS)

    for (const bad of scanned.forbiddenEffect) {
      if (!forbiddenEffect.includes(bad)) forbiddenEffect.push(bad)
    }

    for (const dep of scanned.relative) {
      visit(dep)
    }
  }

  visit(canonicalEntry)

  return { files, forbiddenEffect }
}

const ALLOWED_EFFECT_LIST = [...HOST_PLUGIN_SPECIFIERS]
  .filter((s) => s === "effect" || s.startsWith("effect/"))
  .join(", ")

const PLUGIN_FILE_EXT = /\.(?:ts|mts|js|mjs)$/

const IGNORED_PLUGIN_FILE = /(?:\.d\.ts|\.(?:test|spec)\.[cm]?[jt]s)$/

const DIR_INDEX_FILES = ["index.ts", "index.mts", "index.js", "index.mjs"] as const

export type DiscoverDirOutcome =
  | { readonly ok: true; readonly paths: ReadonlyArray<string> }
  | { readonly ok: false; readonly failure: LoadFailure }

const findDirIndexFile = (dir: string): string | undefined => {
  for (const indexFile of DIR_INDEX_FILES) {
    const candidate = join(dir, indexFile)

    if (existsSync(candidate)) return candidate
  }

  return undefined
}

const listImmediateSubdirs = (root: string): ReadonlyArray<string> => {
  try {
    const out: Array<string> = []

    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue

      const full = join(root, entry.name)

      if (entry.isDirectory()) {
        out.push(full)
        continue
      }

      if (entry.isSymbolicLink()) {
        try {
          if (statSync(full).isDirectory()) out.push(full)
        } catch {
          // Ignore dangling symlinks.
        }
      }
    }

    return out
  } catch {
    return []
  }
}

/** Discovers plugin entrypoints in a directory: top-level .ts/.js files and <subdir>/index.{ts,js}. */
export const discoverPluginDir = (dir: string): DiscoverDirOutcome => {
  const root = resolve(dir)

  try {
    const entries = readdirSync(root, { withFileTypes: true }).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    )

    const paths: Array<string> = []

    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue

      const full = join(root, entry.name)
      let isFile = entry.isFile()
      let isDir = entry.isDirectory()

      if (entry.isSymbolicLink()) {
        try {
          const targetStat = statSync(full)

          isFile = targetStat.isFile()
          isDir = targetStat.isDirectory()
        } catch {
          continue
        }
      }

      if (isFile) {
        if (PLUGIN_FILE_EXT.test(entry.name) && !IGNORED_PLUGIN_FILE.test(entry.name)) {
          paths.push(full)
        }

        continue
      }

      if (isDir) {
        const candidate = findDirIndexFile(full)

        if (candidate !== undefined) paths.push(candidate)
      }
    }

    return { ok: true, paths }
  } catch (err) {
    return {
      ok: false,
      failure: {
        target: root,
        error: `Failed to scan plugin directory ${root}: ${err instanceof Error ? err.message : String(err)}`,
      },
    }
  }
}

export const createPluginLoader = () => {
  ensurePluginRuntime()

  const cache = new Map<string, TrackedSource>()

  const watchers = new Map<
    string,
    { readonly watcher: FSWatcher; readonly dev: number; readonly ino: number }
  >()

  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let generationCounter = 0

  const readOne = async (target: string, force = false): Promise<ReadPluginOutcome> => {
    const entry = resolve(target)
    const canonical = realPathOrSelf(entry)
    const prev = cache.get(entry)

    if (
      !force &&
      prev !== undefined &&
      prev.canonical === canonical &&
      [...prev.files.entries()].every(([file, digest]) => sha256(file) === digest)
    ) {
      return prev.result
    }

    const { files, forbiddenEffect } = invalidateAndCollect(canonical)

    if (forbiddenEffect.length > 0) {
      const result: ReadPluginOutcome = {
        ok: false,
        failure: {
          target: entry,
          error: `Plugin imported unsupported Effect module(s) (${forbiddenEffect.join(", ")}). Use OpenBelt's host-provided modules instead: ${ALLOWED_EFFECT_LIST}.`,
        },
      }

      cache.set(entry, { canonical, files, result })

      return result
    }

    const version = `${++generationCounter}:${[...files.values()].join(",")}`

    const loaded = await loadPluginModuleExport<
      PluginHost<unknown>,
      PromisePluginHost<unknown>,
      PluginConfigSchema
    >(canonical)

    if (!loaded.ok) {
      const result: ReadPluginOutcome = {
        ok: false,
        failure: {
          target: entry,
          error: loaded.error,
        },
      }

      cache.set(entry, { canonical, files, result })

      return result
    }

    if (
      loaded.exported.apiVersion !== undefined &&
      loaded.exported.apiVersion !== PLUGIN_API_VERSION
    ) {
      const result: ReadPluginOutcome = {
        ok: false,
        failure: {
          target: entry,
          error: `Plugin "${loaded.exported.id}" requires apiVersion ${loaded.exported.apiVersion}, but this OpenBelt host supports apiVersion ${PLUGIN_API_VERSION}.`,
        },
      }

      cache.set(entry, { canonical, files, result })

      return result
    }

    const plugin: EffectPluginDefinition<unknown> =
      loaded.exported.kind === "effect"
        ? {
            id: loaded.exported.id,
            version: loaded.exported.version,
            apiVersion: loaded.exported.apiVersion,
            configSchema: loaded.exported.configSchema,
            effect: loaded.exported.effect,
          }
        : fromPromisePlugin({
            id: loaded.exported.id,
            version: loaded.exported.version,
            apiVersion: loaded.exported.apiVersion,
            configSchema: loaded.exported.configSchema,
            setup: loaded.exported.setup,
          } satisfies PromisePluginDefinition<unknown>)

    const result: ReadPluginOutcome = {
      ok: true,
      generation: {
        id: plugin.id,
        revision: version,
        version: loaded.exported.version,
        source: "local",
        path: entry,
        plugin,
      },
    }

    cache.set(entry, { canonical, files, result })

    return result
  }

  const watchTargets = (
    targets: ReadonlyArray<string>,
    onChange: () => void,
    extraDirs: ReadonlyArray<string> = [],
  ) => {
    const dirs = new Set<string>()
    const resolvedTargets = new Set<string>()
    const candidateSubdirs = new Set<string>()

    for (const dir of extraDirs) {
      const resolvedDir = resolve(dir)

      addPathWatchAncestors(resolvedDir, dirs)
      dirs.add(realPathOrSelf(resolvedDir))

      for (const subDir of listImmediateSubdirs(resolvedDir)) {
        const realSubDir = realPathOrSelf(subDir)

        dirs.add(realSubDir)
        candidateSubdirs.add(realSubDir)
      }
    }

    for (const target of targets) {
      const entry = resolve(target)
      const canonical = realPathOrSelf(entry)

      resolvedTargets.add(canonical)
      addPathWatchAncestors(entry, dirs)
      dirs.add(realPathOrSelf(dirname(entry)))
      dirs.add(dirname(canonical))

      const tracked = cache.get(entry)

      if (tracked !== undefined) {
        for (const file of tracked.files.keys()) dirs.add(dirname(file))
      }
    }

    for (const [watchedDir, entry] of watchers) {
      if (!dirs.has(watchedDir)) {
        entry.watcher.close()
        watchers.delete(watchedDir)
      }
    }

    const trigger = () => {
      if (debounceTimer !== undefined) clearTimeout(debounceTimer)

      debounceTimer = setTimeout(() => {
        debounceTimer = undefined
        onChange()
      }, 25)
    }

    let needRescan = false

    for (const dir of dirs) {
      const id = dirIdentity(dir)
      const existing = watchers.get(dir)

      if (id === undefined) {
        if (existing !== undefined) {
          existing.watcher.close()
          watchers.delete(dir)
        }

        continue
      }

      if (existing !== undefined && existing.dev === id.dev && existing.ino === id.ino) continue

      if (existing !== undefined) {
        existing.watcher.close()
        watchers.delete(dir)
      }

      try {
        watchers.set(dir, {
          watcher: fsWatch(dir, { recursive: false }, trigger),
          dev: id.dev,
          ino: id.ino,
        })

        if (candidateSubdirs.has(dir)) {
          const indexFile = findDirIndexFile(dir)

          if (indexFile !== undefined && !resolvedTargets.has(realPathOrSelf(resolve(indexFile)))) {
            needRescan = true
          }
        }
      } catch {
        // Ignore directories that cannot be watched on this OS/filesystem.
      }
    }

    if (needRescan) trigger()
  }

  const dispose = () => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }

    for (const entry of watchers.values()) entry.watcher.close()
    watchers.clear()
    cache.clear()
  }

  return { readOne, watchTargets, dispose }
}
