// Unified Scope-isolated Effect v4 PluginRegistry for built-in, hosted, and external plugins:
// - bootProfile() activates compiled-in builtin/hosted plugins once before Runtime.startHost(),
//   validating duplicate IDs, DO member names, settings slots, and singletons
// - activate() stages external OPENBELT_PLUGINS revisions in fresh Scopes and swaps the published
//   snapshot atomically on top of bootSlots without touching compiled-in Scopes (true rollback)
// - strips ambient Effect Context for external plugins so they only receive their explicit PluginHost
import type { Json } from "@openbelt/model"
import { type AuditRecord, validatePluginConfig } from "@openbelt/plugin"
import * as Runtime from "@openbelt/runtime"
import { scrubSecretText } from "@openbelt/runtime/observe"
import { makePluginRootScope, runPluginEffect } from "@openbelt/runtime/plugin-host"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as References from "effect/References"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Tracer from "effect/Tracer"
import type { InternalUiSlot } from "../contracts/index.ts"
import {
  isInternalPlugin,
  type PluginMcpGuideFragment,
  type PluginUiSlot,
  type PluginWorkspaceStorage,
  type ProfileDefinition,
} from "./host.ts"
import {
  buildInternalHost,
  buildPublicHost,
  createReplayStubFileStore,
  emptyActivation,
  emptySnapshot,
  NOOP_CATALOG_FEED,
  NOOP_CLASSIFIER,
  NOOP_PUSH_TRANSPORT,
  parseFileStoreScheme,
  validateBootActivations,
  type Activation,
  type AnyGeneration,
  type HostBuilderContext,
  type PluginInfo,
  type PublishedSnapshot,
  type RegisteredAppCapability,
  type RegisteredAuditSink,
  type RegisteredFileStore,
  type RegisteredInternalUiSlot,
  type RegisteredPluginMcpTool,
  type RegisteredPrompt,
  type RegisteredRoute,
  type RegisteredSettingsPage,
  type RegisteredTelemetrySink,
  type RegisteredUiSlot,
  type SealedFileStoreInfo,
  type StorageBridge,
} from "./host-builder.ts"
import { type HookRegistry, openHookRunner } from "./hooks.ts"
import type { LoadedGeneration, LoadFailure } from "./loader.ts"
import { buildSnapshot, type Slot } from "./snapshot.ts"

export type {
  PluginInfo,
  RegisteredAppCapability,
  RegisteredFileStore,
  RegisteredInternalUiSlot,
  RegisteredPluginMcpTool,
  RegisteredSettingsPage,
  RegisteredTelemetrySink,
  SealedFileStoreInfo,
  StorageBridge,
}

export { parseFileStoreScheme }

const AUDIT_TIMEOUT = Duration.seconds(15)

const noopStorage = (): PluginWorkspaceStorage => ({
  get: () => Effect.succeed(null),
  set: () => Effect.void,
  remove: () => Effect.void,
  list: () => Effect.succeed([]),
})

const defaultStorageBridge: StorageBridge = () => noopStorage()

const closeScopeSafely = (pluginId: string, scope: Scope.Closeable, contextLabel: string) =>
  Scope.close(scope, Exit.void).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        Runtime.say(
          "error",
          `failed to close ${contextLabel} scope for plugin ${pluginId}: ${Cause.pretty(cause)}`,
          { plugin: pluginId },
        )
      }),
    ),
  )

export const openPluginRegistry = () => {
  const rootScope = makePluginRootScope()
  const lock = Semaphore.makeUnsafe(1)
  const bootSlots: Array<Slot> = []
  const bootIds = new Set<string>()
  const disabledBootIds: Array<string> = []
  const active = new Map<string, Slot>()
  let bootedProfile: ProfileDefinition | undefined
  let snapshot: PublishedSnapshot = emptySnapshot()
  let loadFailures: ReadonlyArray<LoadFailure> = []
  let duplicateFailures: ReadonlyArray<LoadFailure> = []
  let pluginConfigs: Readonly<Record<string, Json>> = {}
  let configErrorMessage: string | undefined
  let revisionCounter = 0
  let hookSeq = 0
  let storageBridge: StorageBridge = defaultStorageBridge
  let sealedFileStore: SealedFileStoreInfo | null = null
  let sealedFileStorePluginId: string | undefined
  const changeListeners = new Set<() => Effect.Effect<void>>()

  const notifyChange = Effect.fnUntraced(function* () {
    const listeners = Array.from(changeListeners)

    for (const listener of listeners) {
      yield* Effect.suspend(() => listener()).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            Runtime.say("warn", `plugin snapshot listener failed: ${Cause.pretty(cause)}`)
          }),
        ),
      )
    }
  })

  const hooks: HookRegistry = openHookRunner(() => snapshot.hooks)

  const rebuildSnapshot = () => {
    const orderedLocal = [...active.values()].toSorted((a, b) => a.order - b.order)
    snapshot = buildSnapshot([...bootSlots, ...orderedLocal])
  }

  const isActivationLive = (activation: Activation) =>
    active.get(activation.generation.id)?.activation === activation ||
    bootSlots.some((slot) => slot.activation === activation)

  const hostCtx: HostBuilderContext = {
    getConfig: (pluginId) => pluginConfigs[pluginId],
    getStorageBridge: () => storageBridge,
    nextSeq: () => hookSeq++,
    isActivationLive,
    rebuildSnapshot,
  }

  const loadOne = Effect.fn("PluginRegistry.loadOne")(function* (
    generation: AnyGeneration,
    pluginOrder: number,
  ) {
    const scope = yield* Scope.fork(rootScope)
    const activation = emptyActivation(generation, scope)

    // loader.ts strips `internal` for external files; this branch is defense-in-depth for direct activate() callers.
    const runEffect = (() => {
      if (generation.source === "local") {
        const localPlugin = generation.plugin

        if (isInternalPlugin(localPlugin)) {
          return Effect.die(
            new Error(`external plugin "${generation.id}" cannot use internal host capabilities`),
          )
        }

        return Effect.suspend(() => {
          const rawConfig = hostCtx.getConfig(generation.id)

          if (localPlugin.configSchema !== undefined) {
            const validated = validatePluginConfig(localPlugin.configSchema, rawConfig)

            if (!validated.ok) {
              return Effect.die(
                new Error(`plugin "${generation.id}" config validation failed: ${validated.error}`),
              )
            }

            return localPlugin.effect(
              buildPublicHost<unknown>(activation, pluginOrder, hostCtx, validated.value),
            )
          }

          return localPlugin.effect(
            buildPublicHost<unknown>(activation, pluginOrder, hostCtx, rawConfig),
          )
        })
      }

      const profilePlugin = generation.plugin

      if (isInternalPlugin(profilePlugin)) {
        return Effect.suspend(() =>
          profilePlugin.effect(buildInternalHost(activation, pluginOrder, hostCtx)),
        )
      }

      return Effect.suspend(() =>
        profilePlugin.effect(
          buildPublicHost(activation, pluginOrder, hostCtx, hostCtx.getConfig(generation.id)),
        ),
      )
    })()

    // Strip ambient Effect Context so plugins only receive their explicit PluginHost.
    const exit = yield* runEffect.pipe(
      Effect.updateContext((context: Context.Context<never>) =>
        Context.make(Scope.Scope, scope).pipe(
          Context.add(Logger.CurrentLoggers, Context.get(context, Logger.CurrentLoggers)),
          Context.add(References.MinimumLogLevel, Context.get(context, References.MinimumLogLevel)),
          Context.add(Tracer.Tracer, Context.get(context, Tracer.Tracer)),
        ),
      ),
      Effect.onExit((e) => (Exit.isFailure(e) ? Scope.close(scope, e) : Effect.void)),
      Effect.exit,
    )

    if (Exit.isSuccess(exit)) {
      if (generation.source === "local" && activation.bootChecks.length > 0) {
        for (const check of activation.bootChecks) {
          const checkExit = yield* Effect.suspend(() => check()).pipe(Effect.exit)

          if (Exit.isFailure(checkExit)) {
            yield* closeScopeSafely(generation.id, scope, "boot-check-failed")

            const err = Cause.pretty(checkExit.cause)

            Runtime.say("warn", `plugin ${generation.id} boot check failed: ${err}`, {
              plugin: generation.id,
            })

            return { error: err } as const
          }
        }
      }

      return { activation } as const
    }

    const error = Cause.pretty(exit.cause)

    Runtime.say(
      "warn",
      `plugin ${generation.id} failed to load: ${error}`,
      generation.path === undefined
        ? { plugin: generation.id }
        : { plugin: generation.id, path: generation.path },
    )

    return { error } as const
  })

  const bootProfile = Effect.fn("PluginRegistry.bootProfile")(function* (
    profile: ProfileDefinition,
    disabled: ReadonlySet<string> = new Set(),
  ) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        if (bootedProfile !== undefined) {
          if (bootedProfile === profile) return snapshot.bootChecks

          throw new Error(
            `Platform profile is already booted as "${bootedProfile.name}" and cannot be replaced with "${profile.name}".`,
          )
        }

        const seen = new Set<string>()

        for (const entry of profile.plugins) {
          if (seen.has(entry.plugin.id)) {
            throw new Error(
              `Duplicate plugin id "${entry.plugin.id}" in profile "${profile.name}".`,
            )
          }

          if (entry.guarded === true && disabled.has(entry.plugin.id)) {
            throw new Error(
              `Plugin "${entry.plugin.id}" is guarded in profile "${profile.name}" and cannot be disabled via OPENBELT_PLUGINS.`,
            )
          }

          seen.add(entry.plugin.id)
        }

        const stagedSlots: Array<Slot> = []
        const stagedActivations: Array<Activation> = []
        const stagedDisabled: Array<string> = []

        for (const [order, entry] of profile.plugins.entries()) {
          if (disabled.has(entry.plugin.id)) {
            stagedDisabled.push(entry.plugin.id)
            continue
          }

          const generation: AnyGeneration = {
            id: entry.plugin.id,
            revision: entry.source,
            source: entry.source,
            plugin: entry.plugin,
          }

          const result = yield* loadOne(generation, order)

          if (result.activation === undefined) {
            for (const act of stagedActivations.toReversed()) {
              yield* closeScopeSafely(act.generation.id, act.scope, "boot-rollback")
            }

            throw new Error(
              `Profile "${profile.name}" plugin "${entry.plugin.id}" failed to activate: ${result.error}`,
            )
          }

          stagedActivations.push(result.activation)
          stagedSlots.push({
            generation,
            attemptedRevision: generation.revision,
            order,
            activation: result.activation,
          })
        }

        try {
          validateBootActivations(profile.name, stagedActivations)
        } catch (err) {
          for (const act of stagedActivations.toReversed()) {
            yield* closeScopeSafely(act.generation.id, act.scope, "boot-rollback")
          }

          throw err
        }

        bootedProfile = profile
        bootSlots.length = 0
        bootIds.clear()
        disabledBootIds.length = 0

        for (const id of stagedDisabled) disabledBootIds.push(id)

        for (const slot of stagedSlots) {
          bootSlots.push(slot)
          bootIds.add(slot.generation.id)
        }

        rebuildSnapshot()

        return snapshot.bootChecks
      }),
    )
  })

  const activateResult = (reloaded: boolean, ms: number) =>
    sealedFileStore?.warning !== undefined
      ? { reloaded, revision: revisionCounter, ms, sealedFileStore }
      : { reloaded, revision: revisionCounter, ms }

  const activate = Effect.fn("PluginRegistry.activate")(function* (
    generations: ReadonlyArray<LoadedGeneration>,
    failures: ReadonlyArray<LoadFailure> = [],
  ) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const deduped: Array<LoadedGeneration> = []
        const seen = new Set<string>()
        const dupes: Array<LoadFailure> = []

        for (const g of generations) {
          if (bootIds.has(g.id)) {
            const msg = `plugin id "${g.id}" conflicts with a built-in/hosted plugin; skipped`

            Runtime.say("warn", msg, { plugin: g.id })
            dupes.push({ target: g.path ?? g.id, error: msg })
            continue
          }

          if (seen.has(g.id)) {
            const msg = `duplicate plugin id "${g.id}"; skipped`

            Runtime.say("warn", msg, { plugin: g.id })
            dupes.push({ target: g.path ?? g.id, error: msg })
            continue
          }

          seen.add(g.id)
          deduped.push(g)
        }

        const failureByPath = new Map<string, LoadFailure>()

        for (const failure of failures) {
          failureByPath.set(failure.target, failure)
          Runtime.say("warn", `plugin load failed (${failure.target}): ${failure.error}`, {
            target: failure.target,
          })
        }

        loadFailures = failures
        duplicateFailures = dupes

        const incomingIds = new Set(deduped.map((g) => g.id))

        // Build target list: incoming generations plus any currently-live plugins whose file failed
        // to parse/import (kept live as fallback without re-running setup) or that own the sealed
        // active file store (pinned until process restart).
        const removedSlots: Array<{ readonly id: string; readonly slot: Slot }> = []
        const keptFallbackSlots: Array<Slot> = []
        const keptPinnedSlots: Array<Slot> = []

        for (const [id, slot] of active.entries()) {
          if (incomingIds.has(id)) continue

          if (id === sealedFileStorePluginId && slot.activation !== undefined) {
            const warn = `restart required to reload or unload the plugin "${id}" owning the active file store`

            if (sealedFileStore !== null)
              sealedFileStore = {
                scheme: sealedFileStore.scheme,
                pluginId: sealedFileStore.pluginId,
                kind: sealedFileStore.kind,
                warning: warn,
              }

            Runtime.say("warn", warn, { plugin: id })
            keptPinnedSlots.push(slot)
            continue
          }

          const pathFailure =
            slot.generation.path === undefined ? undefined : failureByPath.get(slot.generation.path)

          if (pathFailure !== undefined && slot.activation !== undefined) {
            keptFallbackSlots.push({
              ...slot,
              error: pathFailure.error,
              fallback: true,
            })
          } else {
            removedSlots.push({ id, slot })
          }
        }

        const needsChange =
          removedSlots.length > 0 ||
          keptFallbackSlots.some(
            (s) =>
              s.fallback !== active.get(s.generation.id)?.fallback ||
              s.error !== active.get(s.generation.id)?.error,
          ) ||
          deduped.some((g, idx) => {
            const slot = active.get(g.id)

            return slot === undefined || slot.attemptedRevision !== g.revision || slot.order !== idx
          })

        if (!needsChange) {
          return activateResult(false, 0)
        }

        const t0 = performance.now()
        let changedCount = 0
        const nextActive = new Map<string, Slot>()

        const scopesToClose: Array<{
          readonly id: string
          readonly scope: Scope.Closeable
          readonly label: string
        }> = []

        for (const { id, slot } of removedSlots) {
          changedCount += 1

          if (slot.activation !== undefined) {
            scopesToClose.push({ id, scope: slot.activation.scope, label: "removed" })
          }
        }

        for (const kept of keptFallbackSlots) {
          nextActive.set(kept.generation.id, kept)
        }

        for (const pinned of keptPinnedSlots) {
          nextActive.set(pinned.generation.id, pinned)
        }

        // Stage new/changed activations while the old snapshot & old Scopes remain live.
        for (const [order, g] of deduped.entries()) {
          const prev = active.get(g.id)

          if (prev !== undefined && prev.attemptedRevision === g.revision && prev.order === order) {
            nextActive.set(g.id, prev)
            continue
          }

          if (
            prev !== undefined &&
            prev.activation !== undefined &&
            g.id === sealedFileStorePluginId &&
            prev.generation.revision !== g.revision
          ) {
            const warn = `restart required to reload or unload the plugin "${g.id}" owning the active file store`

            if (sealedFileStore !== null)
              sealedFileStore = {
                scheme: sealedFileStore.scheme,
                pluginId: sealedFileStore.pluginId,
                kind: sealedFileStore.kind,
                warning: warn,
              }

            Runtime.say("warn", warn, { plugin: g.id })
            nextActive.set(g.id, { ...prev, attemptedRevision: g.revision, order })
            continue
          }

          if (
            prev !== undefined &&
            prev.generation.revision === g.revision &&
            prev.activation !== undefined &&
            prev.fallback !== true
          ) {
            // Only order changed: keep the existing live Scope untouched.
            nextActive.set(g.id, { ...prev, order })
            changedCount += 1
            continue
          }

          changedCount += 1

          const result = yield* loadOne(g, order)

          if (result.activation !== undefined) {
            nextActive.set(g.id, {
              generation: g,
              attemptedRevision: g.revision,
              order,
              activation: result.activation,
            })

            if (prev?.activation !== undefined) {
              scopesToClose.push({ id: g.id, scope: prev.activation.scope, label: "previous" })
            }

            continue
          }

          // Setup failed: keep the previous live Activation untouched (true rollback, no re-run).
          if (prev?.activation !== undefined) {
            nextActive.set(g.id, {
              generation: prev.activation.generation,
              attemptedRevision: g.revision,
              order,
              activation: prev.activation,
              error: result.error,
              fallback: true,
            })
            continue
          }

          nextActive.set(g.id, {
            generation: g,
            attemptedRevision: g.revision,
            order,
            error: result.error,
          })
        }

        // Atomically commit new active table & published snapshot BEFORE closing superseded Scopes.
        active.clear()

        for (const [id, slot] of nextActive.entries()) active.set(id, slot)

        rebuildSnapshot()

        for (const item of scopesToClose.toReversed()) {
          yield* closeScopeSafely(item.id, item.scope, item.label)
        }

        if (changedCount > 0) {
          revisionCounter += 1

          yield* notifyChange()

          const elapsedMs = Math.round((performance.now() - t0) * 100) / 100

          Runtime.say(
            "info",
            `plugins activated (revision ${revisionCounter}, ${changedCount} changed in ${elapsedMs}ms)`,
            {
              revision: revisionCounter,
              changed: changedCount,
              ms: elapsedMs,
            },
          )

          if (revisionCounter === 500) {
            Runtime.say(
              "warn",
              "platform plugins have reloaded 500 times in this process; restart the process to reclaim native JIT/module memory",
              { revision: revisionCounter },
            )
          }
        }

        return activateResult(changedCount > 0, Math.round((performance.now() - t0) * 100) / 100)
      }),
    )
  })

  const close = Effect.fn("PluginRegistry.close")(function* () {
    yield* lock.withPermit(
      Effect.gen(function* () {
        const closingLocal = [...active.entries()].toReversed()
        const closingBoot = [...bootSlots].toReversed()

        active.clear()
        bootSlots.length = 0
        bootIds.clear()
        bootedProfile = undefined
        sealedFileStore = null
        sealedFileStorePluginId = undefined
        snapshot = emptySnapshot()

        for (const [id, slot] of closingLocal) {
          if (slot.activation !== undefined) {
            yield* closeScopeSafely(id, slot.activation.scope, "shutdown")
          }
        }

        for (const slot of closingBoot) {
          if (slot.activation !== undefined) {
            yield* closeScopeSafely(slot.generation.id, slot.activation.scope, "shutdown")
          }
        }

        yield* Scope.close(rootScope, Exit.void).pipe(Effect.ignore)
        yield* notifyChange()
      }),
    )
  })

  const list = (): ReadonlyArray<PluginInfo> => {
    const orderedLocal = [...active.values()].toSorted((a, b) => a.order - b.order)
    const failureByPath = new Map<string, LoadFailure>()

    for (const failure of loadFailures) failureByPath.set(failure.target, failure)

    const matchedFailurePaths = new Set<string>()

    const items: Array<PluginInfo> = [...bootSlots, ...orderedLocal].map((slot) => {
      const pathFailure =
        slot.generation.path === undefined ? undefined : failureByPath.get(slot.generation.path)

      if (pathFailure !== undefined && slot.generation.path !== undefined) {
        matchedFailurePaths.add(slot.generation.path)
      }

      const error = pathFailure?.error ?? slot.error

      const status: PluginInfo["status"] =
        pathFailure !== undefined || slot.fallback === true
          ? "fallback"
          : slot.activation !== undefined
            ? "active"
            : "failed"

      return {
        id: slot.generation.id,
        source: slot.generation.source,
        revision: slot.generation.revision,
        version: slot.generation.version,
        status,
        error,
        path: slot.generation.path,
      }
    })

    for (const failure of loadFailures) {
      if (matchedFailurePaths.has(failure.target)) continue

      items.push({
        id: failure.target,
        source: "local",
        revision: "load-error",
        status: "failed",
        error: failure.error,
        path: failure.target,
      })
    }

    for (const dupe of duplicateFailures) {
      items.push({
        id: dupe.target,
        source: "local",
        revision: "duplicate-id",
        status: "failed",
        error: dupe.error,
        path: dupe.target,
      })
    }

    return items
  }

  const requireBooted = () => {
    if (bootedProfile === undefined) {
      throw new Error(
        "Platform profile has not been booted yet: call bootPlatformProfile(profile) at process startup before reading platformPlugins.",
      )
    }

    return bootedProfile
  }

  const sealFileStore = (
    schemeOrUrl: string,
    options: { readonly namespace: string; readonly replayFallback?: boolean | undefined },
  ): Runtime.FileStore => {
    const trimmedInput = schemeOrUrl.trim()
    const scheme = parseFileStoreScheme(trimmedInput)
    const rawEnv = Runtime.text("OPENBELT_FILES", "").trim()

    const url = trimmedInput.includes("://")
      ? trimmedInput
      : rawEnv !== "" && parseFileStoreScheme(rawEnv) === scheme
        ? rawEnv
        : trimmedInput === ""
          ? "disk"
          : trimmedInput

    const entry = snapshot.fileStores.get(scheme)

    if (entry !== undefined) {
      const store = entry.factory({ namespace: options.namespace, url })

      Runtime.setActiveFileStore(store)
      sealedFileStorePluginId = entry.pluginId
      sealedFileStore = { scheme, pluginId: entry.pluginId, kind: store.kind }

      return store
    }

    if (options.replayFallback === true && Runtime.text("OPENBELT_REPLAY", "") === "1") {
      const stub = createReplayStubFileStore(scheme)

      Runtime.setActiveFileStore(stub)
      sealedFileStorePluginId = undefined
      sealedFileStore = { scheme, pluginId: "replay-stub", kind: stub.kind }

      return stub
    }

    const registered = [...snapshot.fileStores.keys()].toSorted().join(", ") || "none"

    throw new Error(
      `File store scheme "${scheme}" is not registered by any active plugin (registered: ${registered}).`,
    )
  }

  const audit = {
    emit: (record: AuditRecord) => {
      const sinks = snapshot.auditSinks

      if (sinks.length === 0) return

      const scrubbed: AuditRecord =
        record.summary === undefined
          ? record
          : { ...record, summary: scrubSecretText(record.summary) }

      void runPluginEffect(
        Effect.forEach(
          sinks,
          (entry) =>
            Effect.suspend(() => entry.onAudit(scrubbed)).pipe(
              Runtime.holdingTimeout(AUDIT_TIMEOUT),
              Effect.tap((outcome) =>
                Option.isNone(outcome)
                  ? Effect.sync(() => {
                      Runtime.say(
                        "warn",
                        `audit sink "${entry.id ?? entry.pluginId}" timed out after 15s`,
                        { plugin: entry.pluginId },
                      )
                    })
                  : Effect.void,
              ),
              Effect.catchCause((cause) =>
                Effect.sync(() => {
                  Runtime.say(
                    "warn",
                    `audit sink "${entry.id ?? entry.pluginId}" failed: ${Cause.pretty(cause)}`,
                    { plugin: entry.pluginId },
                  )
                }),
              ),
            ),
          { concurrency: "unbounded", discard: true },
        ),
      )
    },
    count: () => snapshot.auditSinks.length,
    sinks: (): ReadonlyArray<RegisteredAuditSink> => snapshot.auditSinks,
  }

  return {
    hooks,
    audit,
    bootProfile,
    activate,
    close,
    list,
    disabledIds: (): ReadonlyArray<string> => [...disabledBootIds],
    profileName: (): ProfileDefinition["name"] => requireBooted().name,
    setConfigs: (configs: Readonly<Record<string, Json>>, configError?: string) => {
      pluginConfigs = configs
      configErrorMessage = configError
    },
    configError: () => configErrorMessage,
    setStorageBridge: (bridge: StorageBridge) => {
      storageBridge = bridge
    },
    revision: () => revisionCounter,
    onChange: (listener: () => Effect.Effect<void>) => {
      changeListeners.add(listener)

      return () => {
        changeListeners.delete(listener)
      }
    },
    routes: (tier?: "profile" | "local"): ReadonlyArray<RegisteredRoute> =>
      tier === undefined
        ? snapshot.routes
        : tier === "profile"
          ? snapshot.routes.filter((r) => r.source !== "local")
          : snapshot.routes.filter((r) => r.source === "local"),
    mcpTools: (): ReadonlyArray<RegisteredPluginMcpTool> => [...snapshot.mcpTools.values()],
    getMcpTool: (name: string) => snapshot.mcpTools.get(name),
    mcpPrompts: (): ReadonlyArray<RegisteredPrompt> => [...snapshot.mcpPrompts.values()],
    getMcpPrompt: (name: string) => snapshot.mcpPrompts.get(name),
    mcpGuideFragments: (): ReadonlyArray<PluginMcpGuideFragment> => snapshot.mcpGuideFragments,
    uiSlots: <S extends PluginUiSlot["slot"]>(
      slotName: S,
    ): ReadonlyArray<Extract<RegisteredUiSlot, { readonly slot: S }>> =>
      snapshot.uiSlots.filter(
        (slot): slot is Extract<RegisteredUiSlot, { readonly slot: S }> => slot.slot === slotName,
      ),
    internalUiSlots: <S extends InternalUiSlot["slot"]>(
      slotName: S,
    ): ReadonlyArray<Extract<RegisteredInternalUiSlot, { readonly slot: S }>> =>
      snapshot.internalUiSlots.filter(
        (slot): slot is Extract<RegisteredInternalUiSlot, { readonly slot: S }> =>
          slot.slot === slotName,
      ),
    settingsPages: (): ReadonlyArray<RegisteredSettingsPage> => [
      ...snapshot.settingsPages.values(),
    ],
    getSettingsPage: (slug: string) => snapshot.settingsPages.get(slug),
    storageFor: (pluginId: string, workspaceId: string): PluginWorkspaceStorage =>
      storageBridge(pluginId, workspaceId),
    mailTransports: () => snapshot.mailTransports,
    notificationTransport: () => snapshot.pushTransports[0] ?? NOOP_PUSH_TRANSPORT,
    aiProviders: () => snapshot.aiProviders,
    classifier: () => snapshot.classifiers[0] ?? NOOP_CLASSIFIER,
    oidcProviders: () => snapshot.oidcProviders,
    frontDoors: () => snapshot.frontDoors,
    starterCatalogs: () => snapshot.starterCatalogs,
    catalogFeed: () => snapshot.catalogFeeds[0] ?? NOOP_CATALOG_FEED,
    connectionProtocols: () => snapshot.connectionProtocols,
    cdnPurgers: () => snapshot.cdnPurgers,
    telemetrySinks: (): ReadonlyArray<RegisteredTelemetrySink> => snapshot.telemetrySinks,
    fileStores: (): ReadonlyArray<RegisteredFileStore> => [...snapshot.fileStores.values()],
    sealFileStore,
    sealedFileStore: (): SealedFileStoreInfo | null => sealedFileStore,
    appCapabilities: (): ReadonlyArray<RegisteredAppCapability> => [
      ...snapshot.appCapabilities.values(),
    ],
    getAppCapability: (name: string) => snapshot.appCapabilities.get(name),
    internalAppCapabilities: () => snapshot.internalAppCapabilities,
    getInternalAppCapabilityByOp: (opName: string) =>
      snapshot.internalAppCapabilitiesByOp.get(opName),
    operations: () => snapshot.operations,
    mcpToolPacks: () => snapshot.mcpToolPacks,
    checker: () => snapshot.checker,
    dataObservers: () => snapshot.dataObservers,
    workspaceModules: () => snapshot.workspaceModules,
    apexModules: () => snapshot.apexModules,
    apexQuota: () => snapshot.apexQuota,
    billing: () => snapshot.billing,
    settingsSlots: () => snapshot.settingsSlots,
    funnel: () => snapshot.funnel,
    trials: () => snapshot.trials,
    feedback: () => snapshot.feedback,
    scim: () => snapshot.scim,
    studio: () => snapshot.studio,
    www: () => snapshot.www,
    downloads: () => snapshot.downloads,
    ai: () => snapshot.ai,
    connections: () => snapshot.connections,
    ownerSchedules: () => snapshot.ownerSchedules,
    remix: () => snapshot.remix,
    oauthDevices: () => snapshot.oauthDevices,
    headless: () => snapshot.headless,
  }
}
