// Process-wide unified platform plugin host: boots compiled-in builtin/hosted profile plugins,
// loads local OPENBELT_PLUGINS, validates OPENBELT_PLUGIN_CONFIG via Effect Schema, watches files
// when OPENBELT_PLUGIN_WATCH=1, and coordinates atomic reloads across Gateway, McpDO, WorkspaceDO,
// and multi-process workers.
import { resolve } from "node:path"
import type { Json } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { runPluginEffect } from "@openbelt/runtime/plugin-host"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ProfileDefinition } from "./host.ts"
import {
  createPluginLoader,
  discoverPluginDir,
  type LoadedGeneration,
  type LoadFailure,
} from "./loader.ts"
import { openPluginRegistry, type StorageBridge } from "./registry.ts"

export * from "./host.ts"

export * from "./hooks.ts"

export * from "./registry.ts"

export * from "./routes.ts"

export * from "./runtime.ts"

const PluginConfigMap = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

const registry = openPluginRegistry()

const loader = createPluginLoader()

const configuredDirectives = () => {
  const paths: Array<string> = []
  const disabled = new Set<string>()

  for (const raw of Runtime.text("OPENBELT_PLUGINS", "").split(",")) {
    const item = raw.trim()

    if (item.length === 0) continue

    if (item.startsWith("-") && item.length > 1) {
      disabled.add(item.slice(1).trim())
    } else if (item !== "-") {
      paths.push(item)
    }
  }

  return { paths, disabled }
}

const configuredPluginDirs = () =>
  Runtime.text("OPENBELT_PLUGIN_DIR", "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

type ConfiguredPluginMap = {
  readonly configs: Readonly<Record<string, Json>>
  readonly error?: string | undefined
}

const loadConfiguredMap = (): ConfiguredPluginMap => {
  const raw = Runtime.text("OPENBELT_PLUGIN_CONFIG", "")

  if (raw.trim() === "") return { configs: {} } satisfies ConfiguredPluginMap

  const parsed = PluginConfigMap(raw)

  if (Option.isSome(parsed)) return { configs: parsed.value } satisfies ConfiguredPluginMap

  const error =
    "OPENBELT_PLUGIN_CONFIG is not a valid JSON object mapping plugin IDs to JSON values; ignoring malformed config."

  Runtime.say("error", error)

  return { configs: {}, error } satisfies ConfiguredPluginMap
}

/**
 * Boots the process's compiled-in profile plugins (builtin + optional hosted) once before
 * Durable Objects or HTTP routes start, then runs every registered boot check. Returns an error
 * message string when a fail-closed boot check refuses startup, or undefined when ready.
 */
export const bootPlatformProfile = (
  profile: ProfileDefinition,
  options?: { readonly runChecks?: boolean; readonly disabled?: ReadonlySet<string> },
): Promise<string | undefined> =>
  runPluginEffect(
    Effect.gen(function* () {
      const configured = loadConfiguredMap()

      registry.setConfigs(configured.configs, configured.error)

      const disabled = options?.disabled ?? configuredDirectives().disabled

      const checks = yield* registry
        .bootProfile(profile, disabled)
        .pipe(
          Effect.catchDefect((cause) =>
            Effect.fail(cause instanceof Error ? cause.message : String(cause)),
          ),
        )

      if (options?.runChecks === false) return undefined

      return yield* Effect.forEach(checks, (check) => check()).pipe(
        Effect.as(undefined),
        Effect.catch((message) => Effect.succeed(message)),
      )
    }).pipe(Effect.catch((message) => Effect.succeed(message))),
  )

export const reloadPluginsEffect = Effect.fn("Plugins.reload")(function* (force = false) {
  const { paths: explicitPaths } = configuredDirectives()
  const pluginDirs = configuredPluginDirs()
  const seenPaths = new Set<string>()
  const paths: Array<string> = []
  const failures: Array<LoadFailure> = []

  const addPath = (target: string) => {
    const resolved = resolve(target)

    if (seenPaths.has(resolved)) return

    seenPaths.add(resolved)
    paths.push(resolved)
  }

  for (const p of explicitPaths) addPath(p)

  for (const dir of pluginDirs) {
    const found = discoverPluginDir(dir)

    if (found.ok) {
      for (const p of found.paths) addPath(p)
    } else {
      failures.push(found.failure)
    }
  }

  const loadedCfg = loadConfiguredMap()

  registry.setConfigs(loadedCfg.configs, loadedCfg.error)

  const generations: Array<LoadedGeneration> = []

  const loadedAll = yield* Effect.promise(() =>
    Promise.all(
      paths.map((target) => loader.readOne(target, force).then((loaded) => ({ target, loaded }))),
    ),
  )

  for (const { loaded } of loadedAll) {
    if (loaded.ok) {
      generations.push(loaded.generation)
    } else {
      failures.push(loaded.failure)
    }
  }

  const res = yield* registry.activate(generations, failures)

  if (
    Runtime.text("OPENBELT_PLUGIN_WATCH", "") === "1" &&
    (paths.length > 0 || pluginDirs.length > 0)
  ) {
    loader.watchTargets(
      paths,
      () => {
        void runPluginEffect(reloadPluginsEffect(false))
      },
      pluginDirs,
    )
  }

  return { ...res, plugins: registry.list() }
})

export const reloadPlugins = (force = false) => runPluginEffect(reloadPluginsEffect(force))

export const startPlatformPlugins = (storageBridge?: StorageBridge) => {
  if (storageBridge !== undefined) registry.setStorageBridge(storageBridge)

  return reloadPlugins(false)
}

export const stopPlatformPlugins = () => {
  loader.dispose()

  return runPluginEffect(registry.close())
}

export const sealFileStore = (
  schemeOrUrl: string,
  options: { readonly namespace: string; readonly replayFallback?: boolean | undefined },
) => registry.sealFileStore(schemeOrUrl, options)

export const platformPlugins = registry
