// Host capability builders and Scope-tracked registration helpers for the unified PluginRegistry.
import { AgentLevel, AiPickerProviderIdSchema, type Json } from "@openbelt/model"
import {
  isValidAppCapabilityName,
  isValidSettingsSlug,
  type TelemetryLogRecord,
  type TelemetrySpanRecord,
} from "@openbelt/plugin"
import * as Runtime from "@openbelt/runtime"
import { McpSchema } from "effect/ai"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import { isValidOidcSlug } from "../contracts/index.ts"
import type { Activation, StorageBridge } from "./defaults.ts"
import type { InternalCapabilities, InternalPluginHost, PluginHost, Registration } from "./host.ts"
import { HOOK_NAMES } from "./hooks.ts"
import { validateRoutePattern } from "./routes.ts"

export {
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
  type PluginInfo,
  type PluginSource,
  type Prioritized,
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
} from "./defaults.ts"

const decodeToolInputSchema = Schema.decodeUnknownOption(McpSchema.ToolJson)

const decodeAgentLevel = Schema.decodeUnknownOption(AgentLevel)

const decodePromptArguments = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      name: Schema.String.check(Schema.isMinLength(1)),
      description: Schema.optionalKey(Schema.String),
      required: Schema.optionalKey(Schema.Boolean),
    }),
  ),
)

const decodeAiProvider = Schema.decodeUnknownOption(
  Schema.Struct({
    id: AiPickerProviderIdSchema,
    meta: Schema.Struct({
      id: AiPickerProviderIdSchema,
      name: Schema.String.check(Schema.isMinLength(1)),
      tag: Schema.String,
      authKind: Schema.Literals(["oauth", "api_key"]),
      defaultBaseUrl: Schema.String,
      keyUrl: Schema.NullOr(Schema.String),
      keyUrlLabel: Schema.NullOr(Schema.String),
      keyPlaceholder: Schema.String,
      manageUrl: Schema.NullOr(Schema.String),
      defaultModels: Schema.Struct({
        fast: Schema.String,
        balanced: Schema.String,
        deep: Schema.String,
        studio: Schema.String,
      }),
      capabilities: Schema.Struct({
        vision: Schema.Boolean,
        pdf: Schema.Boolean,
        webSearch: Schema.Boolean,
      }),
    }),
  }),
)

const VALID_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "DELETE", "*"])

const FILE_STORE_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]{0,31}$/

const LOG_BASE_KEYS = new Set(["at", "level", "msg", "trace", "span", "in", "cause"])

const toTelemetrySpan = (record: Runtime.SpanRecord): TelemetrySpanRecord => ({
  trace: record.trace,
  span: record.span,
  parent: record.parent,
  name: record.name,
  at: record.at,
  ms: record.ms,
  ok: record.ok,
  error: record.error,
  attributes: record.about ?? {},
})

const toTelemetryLog = (record: Runtime.LogRecord): TelemetryLogRecord => {
  const attrs: Record<string, string> = {}
  let hasAttrs = false

  for (const [k, v] of Object.entries(record)) {
    if (LOG_BASE_KEYS.has(k) || !Predicate.isString(v)) continue

    attrs[k] = v
    hasAttrs = true
  }

  return {
    at: record.at,
    level: record.level,
    message: record.msg,
    trace: record.trace,
    span: record.span,
    in: record.in,
    cause: record.cause,
    attributes: hasAttrs ? attrs : undefined,
  }
}

const parsePriority = (raw: number | undefined, fallback: number): number | undefined => {
  const priority = raw ?? fallback

  return Predicate.isNumber(priority) && Number.isFinite(priority) ? priority : undefined
}

export type HostBuilderContext = {
  readonly getConfig: (pluginId: string) => Json | undefined
  readonly getStorageBridge: () => StorageBridge
  readonly nextSeq: () => number
  readonly isActivationLive: (activation: Activation) => boolean
  readonly rebuildSnapshot: () => void
}

const makeTracker =
  (activation: Activation, ctx: HostBuilderContext) =>
  <T>(list: Array<T>, item: T): Effect.Effect<Registration, never, Scope.Scope> =>
    Effect.fnUntraced(function* () {
      const scope = yield* Scope.Scope
      let alive = true

      list.push(item)

      const dispose = Effect.sync(() => {
        if (!alive) return

        alive = false

        const idx = list.indexOf(item)

        if (idx !== -1) list.splice(idx, 1)

        if (ctx.isActivationLive(activation)) ctx.rebuildSnapshot()
      })

      yield* Scope.addFinalizer(scope, dispose)

      return { dispose } satisfies Registration
    })()

export const buildPublicHost = <Config = Json | undefined>(
  activation: Activation,
  pluginOrder: number,
  ctx: HostBuilderContext,
  resolvedConfig: Config,
): PluginHost<Config> => {
  const pluginId = activation.generation.id
  const source = activation.generation.source
  const defaultPriority = source === "local" ? 10 : 100
  const track = makeTracker(activation, ctx)

  return {
    pluginId,
    config: resolvedConfig,
    routes: {
      register: (route) => {
        if (
          !Predicate.isObject(route) ||
          (route.host !== "base" && route.host !== "workspace") ||
          !Predicate.isString(route.path) ||
          (route.method !== undefined && !VALID_METHODS.has(route.method)) ||
          !Predicate.isFunction(route.handle)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} route registration requires { host: "base" | "workspace", path: "/...", handle }`,
            ),
          )
        }

        const patternErr = validateRoutePattern(route.path)

        if (patternErr !== undefined) {
          return Effect.die(new Error(`plugin ${pluginId}: ${patternErr}`))
        }

        return track(activation.routes, { ...route, pluginId, source })
      },
    },
    mcp: {
      registerTool: (tool) => {
        if (
          !Predicate.isObject(tool) ||
          !Predicate.isString(tool.name) ||
          tool.name.length === 0 ||
          !Predicate.isString(tool.description) ||
          !Predicate.isFunction(tool.handle)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} MCP tool registration requires { name, description, inputSchema, handle }`,
            ),
          )
        }

        const decodedSchema = decodeToolInputSchema(tool.inputSchema)

        if (Option.isNone(decodedSchema)) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} MCP tool "${tool.name}" inputSchema must be a valid JSON Schema object ({ type: "object", properties?, required? })`,
            ),
          )
        }

        let level = tool.level

        if (level !== undefined) {
          const decodedLevel = decodeAgentLevel(level)

          if (Option.isNone(decodedLevel)) {
            return Effect.die(
              new Error(
                `plugin ${pluginId} MCP tool "${tool.name}" level must be one of "look", "draft", "live", or "all"`,
              ),
            )
          }

          level = decodedLevel.value
        }

        return track(activation.mcpTools, {
          ...tool,
          inputSchema: decodedSchema.value,
          level,
          pluginId,
        })
      },
      registerPrompt: (prompt) => {
        if (
          !Predicate.isObject(prompt) ||
          !Predicate.isString(prompt.name) ||
          prompt.name.length === 0 ||
          !Predicate.isString(prompt.description) ||
          !Predicate.isFunction(prompt.render)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} MCP prompt registration requires { name, description, render } (use render, not handle)`,
            ),
          )
        }

        if (
          prompt.arguments !== undefined &&
          Option.isNone(decodePromptArguments(prompt.arguments))
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} MCP prompt "${prompt.name}" arguments must be an array of { name, description?, required? }`,
            ),
          )
        }

        let level = prompt.level

        if (level !== undefined) {
          const decodedLevel = decodeAgentLevel(level)

          if (Option.isNone(decodedLevel)) {
            return Effect.die(
              new Error(
                `plugin ${pluginId} MCP prompt "${prompt.name}" level must be one of "look", "draft", "live", or "all"`,
              ),
            )
          }

          level = decodedLevel.value
        }

        return track(activation.mcpPrompts, { ...prompt, level, pluginId })
      },
      registerGuideFragment: (fragment) => {
        if (
          !Predicate.isObject(fragment) ||
          !Predicate.isString(fragment.id) ||
          fragment.id.length === 0 ||
          !Predicate.isString(fragment.text) ||
          fragment.text.length === 0
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} MCP guide fragment registration requires { id, text, priority? }`,
            ),
          )
        }

        const priority = parsePriority(fragment.priority, 100)

        if (priority === undefined) {
          return Effect.die(
            new Error(`plugin ${pluginId} MCP guide fragment priority must be a finite number`),
          )
        }

        return track(activation.mcpGuideFragments, {
          pluginId,
          source,
          priority,
          pluginOrder,
          seq: ctx.nextSeq(),
          value: fragment,
        })
      },
    },
    ui: {
      registerSlot: (slot) => {
        if (
          !Predicate.isObject(slot) ||
          (slot.slot !== "workspace-banner" && slot.slot !== "signin-footer") ||
          !Predicate.isString(slot.id) ||
          slot.id.length === 0 ||
          !Predicate.isFunction(slot.render)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} UI slot registration requires { slot: "workspace-banner" | "signin-footer", id, render }`,
            ),
          )
        }

        return track(activation.uiSlots, { ...slot, pluginId })
      },
      registerSettingsPage: (page) => {
        if (
          !Predicate.isObject(page) ||
          !Predicate.isString(page.slug) ||
          !isValidSettingsSlug(page.slug) ||
          !Predicate.isString(page.name) ||
          page.name.trim().length === 0 ||
          !Predicate.isFunction(page.render) ||
          (page.handleAction !== undefined && !Predicate.isFunction(page.handleAction))
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} settings page registration requires a valid non-reserved slug, non-empty name, and render function`,
            ),
          )
        }

        if (
          page.glyph !== undefined &&
          page.glyph !== "creditCard" &&
          page.glyph !== "shield" &&
          page.glyph !== "settings"
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} settings page "${page.slug}" glyph must be "creditCard", "shield", or "settings"`,
            ),
          )
        }

        return track(activation.settingsPages, { ...page, pluginId })
      },
    },
    lifecycle: {
      registerBootCheck: (check) => {
        if (!Predicate.isFunction(check)) {
          return Effect.die(
            new Error(`plugin ${pluginId} boot check registration requires a check function`),
          )
        }

        return track(activation.bootChecks, check)
      },
    },
    hooks: {
      on: (name, callback, options) => {
        if (!HOOK_NAMES.has(name)) {
          return Effect.die(new Error(`plugin ${pluginId} registered unknown hook "${name}"`))
        }

        if (!Predicate.isFunction(callback)) {
          return Effect.die(
            new Error(`plugin ${pluginId} hook "${name}" requires a callback function`),
          )
        }

        const priority = options?.priority ?? 0

        if (!Predicate.isNumber(priority) || !Number.isFinite(priority)) {
          return Effect.die(
            new Error(`plugin ${pluginId} hook "${name}" priority must be a finite number`),
          )
        }

        return track(activation.hooks[name], {
          pluginId,
          name,
          priority,
          pluginOrder,
          seq: ctx.nextSeq(),
          callback,
        })
      },
    },
    mail: {
      registerTransport: (transport) => {
        if (
          !Predicate.isObject(transport) ||
          !Predicate.isString(transport.id) ||
          transport.id.length === 0 ||
          !Predicate.isNumber(transport.priority) ||
          !Number.isFinite(transport.priority) ||
          !Predicate.isFunction(transport.sendCode) ||
          !Predicate.isFunction(transport.sendMail)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} mail transport registration requires { id, priority, sendCode, sendMail }`,
            ),
          )
        }

        return track(activation.mailTransports, {
          pluginId,
          source,
          priority: transport.priority,
          pluginOrder,
          seq: ctx.nextSeq(),
          value: transport,
        })
      },
    },
    push: {
      registerTransport: (transport, options) => {
        if (
          !Predicate.isObject(transport) ||
          !Predicate.isString(transport.id) ||
          transport.id.length === 0 ||
          !Predicate.isFunction(transport.validateSubscription) ||
          !Predicate.isFunction(transport.generateKeyPair) ||
          !Predicate.isFunction(transport.deliver)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} push transport registration requires { id, validateSubscription, generateKeyPair, deliver }`,
            ),
          )
        }

        const priority = parsePriority(options?.priority, defaultPriority)

        if (priority === undefined) {
          return Effect.die(
            new Error(`plugin ${pluginId} push transport priority must be a finite number`),
          )
        }

        return track(activation.pushTransports, {
          pluginId,
          source,
          priority,
          pluginOrder,
          seq: ctx.nextSeq(),
          value: transport,
        })
      },
    },
    ai: {
      registerProvider: (provider) => {
        const decoded = decodeAiProvider(provider)

        if (Option.isNone(decoded) || decoded.value.id !== decoded.value.meta.id) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} AI provider registration requires a valid lowercase provider slug (not "chatgpt") and matching meta`,
            ),
          )
        }

        return track(activation.aiProviders, decoded.value)
      },
      registerClassifier: (classifier, options) => {
        if (
          !Predicate.isObject(classifier) ||
          !Predicate.isString(classifier.id) ||
          !Predicate.isFunction(classifier.loadConfig) ||
          !Predicate.isFunction(classifier.available) ||
          !Predicate.isFunction(classifier.classify)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} classifier registration requires { id, loadConfig, available, classify }`,
            ),
          )
        }

        const priority = parsePriority(options?.priority, defaultPriority)

        if (priority === undefined) {
          return Effect.die(
            new Error(`plugin ${pluginId} classifier priority must be a finite number`),
          )
        }

        return track(activation.classifiers, {
          pluginId,
          source,
          priority,
          pluginOrder,
          seq: ctx.nextSeq(),
          value: classifier,
        })
      },
    },
    auth: {
      registerOidcProvider: (provider) => {
        if (
          !Predicate.isObject(provider) ||
          !Predicate.isString(provider.id) ||
          provider.id.length === 0 ||
          !Predicate.isString(provider.slug) ||
          !isValidOidcSlug(provider.slug) ||
          !Predicate.isFunction(provider.load)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} OIDC provider registration requires { id, slug (valid non-reserved lowercase slug), load }`,
            ),
          )
        }

        return track(activation.oidcProviders, provider)
      },
      registerFrontDoor: (frontDoor) => {
        if (
          !Predicate.isObject(frontDoor) ||
          !Predicate.isString(frontDoor.id) ||
          frontDoor.id.length === 0 ||
          !Predicate.isNumber(frontDoor.priority) ||
          !Number.isFinite(frontDoor.priority) ||
          !Predicate.isFunction(frontDoor.authenticate)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} front-door registration requires { id, priority, authenticate }`,
            ),
          )
        }

        return track(activation.frontDoors, {
          pluginId,
          source,
          priority: frontDoor.priority,
          pluginOrder,
          seq: ctx.nextSeq(),
          value: frontDoor,
        })
      },
    },
    starters: {
      registerCatalog: (catalog, options) => {
        if (
          !Predicate.isObject(catalog) ||
          !Predicate.isString(catalog.id) ||
          !Predicate.isFunction(catalog.list) ||
          !Predicate.isFunction(catalog.load)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} starter catalog registration requires { id, list, load }`,
            ),
          )
        }

        const priority = parsePriority(options?.priority, defaultPriority)

        if (priority === undefined) {
          return Effect.die(
            new Error(`plugin ${pluginId} starter catalog priority must be a finite number`),
          )
        }

        return track(activation.starterCatalogs, {
          pluginId,
          source,
          priority,
          pluginOrder,
          seq: ctx.nextSeq(),
          value: catalog,
        })
      },
    },
    catalog: {
      registerFeed: (feed, options) => {
        if (
          !Predicate.isObject(feed) ||
          !Predicate.isString(feed.id) ||
          !Predicate.isFunction(feed.start) ||
          !Predicate.isFunction(feed.refreshNow)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} catalog feed registration requires { id, start, refreshNow }`,
            ),
          )
        }

        const priority = parsePriority(options?.priority, defaultPriority)

        if (priority === undefined) {
          return Effect.die(
            new Error(`plugin ${pluginId} catalog feed priority must be a finite number`),
          )
        }

        return track(activation.catalogFeeds, {
          pluginId,
          source,
          priority,
          pluginOrder,
          seq: ctx.nextSeq(),
          value: feed,
        })
      },
      registerProtocol: (adapter) => {
        if (
          !Predicate.isObject(adapter) ||
          !Predicate.isString(adapter.id) ||
          (adapter.kind !== "openapi" && adapter.kind !== "graphql") ||
          !Predicate.isFunction(adapter.read)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} connection protocol registration requires { id, kind, read }`,
            ),
          )
        }

        return track(activation.connectionProtocols, adapter)
      },
    },
    cdn: {
      registerPurger: (purger) => {
        if (
          !Predicate.isObject(purger) ||
          !Predicate.isString(purger.id) ||
          purger.id.length === 0 ||
          !Predicate.isNumber(purger.priority) ||
          !Number.isFinite(purger.priority) ||
          !Predicate.isFunction(purger.purge)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} CDN purger registration requires { id, priority, purge }`,
            ),
          )
        }

        return track(activation.cdnPurgers, {
          pluginId,
          source,
          priority: purger.priority,
          pluginOrder,
          seq: ctx.nextSeq(),
          value: purger,
        })
      },
    },
    telemetry: {
      registerSink: (sink) => {
        if (
          !Predicate.isObject(sink) ||
          (sink.onSpanEnd === undefined && sink.onLog === undefined) ||
          (sink.onSpanEnd !== undefined && !Predicate.isFunction(sink.onSpanEnd)) ||
          (sink.onLog !== undefined && !Predicate.isFunction(sink.onLog))
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} telemetry sink registration requires { onSpanEnd?, onLog? } with at least one callback function`,
            ),
          )
        }

        return Effect.fnUntraced(function* () {
          const scope = yield* Scope.Scope
          const entry = { pluginId, id: sink.id, sink }
          let alive = true

          activation.telemetrySinks.push(entry)

          const unsubscribe = Runtime.registerRecordSink({
            onSpanEnd:
              sink.onSpanEnd === undefined
                ? undefined
                : (record) => {
                    if (!alive || !ctx.isActivationLive(activation)) return

                    sink.onSpanEnd?.(toTelemetrySpan(record))
                  },
            onLog:
              sink.onLog === undefined
                ? undefined
                : (record) => {
                    if (!alive || !ctx.isActivationLive(activation)) return

                    sink.onLog?.(toTelemetryLog(record))
                  },
          })

          const dispose = Effect.sync(() => {
            if (!alive) return

            alive = false
            unsubscribe()

            const idx = activation.telemetrySinks.indexOf(entry)

            if (idx !== -1) activation.telemetrySinks.splice(idx, 1)

            if (ctx.isActivationLive(activation)) ctx.rebuildSnapshot()
          })

          yield* Scope.addFinalizer(scope, dispose)

          return { dispose } satisfies Registration
        })()
      },
    },
    audit: {
      registerSink: (sink) => {
        if (!Predicate.isObject(sink) || !Predicate.isFunction(sink.onAudit)) {
          return Effect.die(
            new Error(`plugin ${pluginId} audit sink registration requires { onAudit }`),
          )
        }

        return track(activation.auditSinks, { pluginId, id: sink.id, onAudit: sink.onAudit })
      },
    },
    files: {
      registerStore: (scheme, factory) => {
        if (
          !Predicate.isString(scheme) ||
          !FILE_STORE_SCHEME_PATTERN.test(scheme) ||
          !Predicate.isFunction(factory)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} file store registration requires a valid lowercase scheme (e.g. "disk", "s3", "gcs") and factory function`,
            ),
          )
        }

        return track(activation.fileStores, { pluginId, source, scheme, factory })
      },
    },
    app: {
      registerCapability: (capability) => {
        if (
          !Predicate.isObject(capability) ||
          !Predicate.isString(capability.name) ||
          !isValidAppCapabilityName(capability.name) ||
          !Predicate.isFunction(capability.handle)
        ) {
          return Effect.die(
            new Error(
              `plugin ${pluginId} app capability registration requires a valid non-reserved capability name and handle function`,
            ),
          )
        }

        return track(activation.appCapabilities, { ...capability, pluginId })
      },
    },
    storageFor: (workspaceId) => ({
      get: (key) => ctx.getStorageBridge()(pluginId, workspaceId).get(key),
      set: (key, value) => ctx.getStorageBridge()(pluginId, workspaceId).set(key, value),
      remove: (key) => ctx.getStorageBridge()(pluginId, workspaceId).remove(key),
      list: (prefix, limit) => ctx.getStorageBridge()(pluginId, workspaceId).list(prefix, limit),
    }),
    log: (level, message) =>
      Effect.sync(() => {
        Runtime.say(level, `[plugin:${pluginId}] ${message}`, { plugin: pluginId })
      }),
  }
}

export const buildInternalHost = (
  activation: Activation,
  pluginOrder: number,
  ctx: HostBuilderContext,
): InternalPluginHost => {
  const publicHost = buildPublicHost(
    activation,
    pluginOrder,
    ctx,
    ctx.getConfig(activation.generation.id),
  )

  const track = makeTracker(activation, ctx)

  const internal: InternalCapabilities = {
    registerOperations: (ops) =>
      Effect.fnUntraced(function* () {
        const regs: Array<Registration> = []

        for (const op of ops) regs.push(yield* track(activation.operations, op))

        return {
          dispose: Effect.forEach(regs, (r) => r.dispose, { discard: true }),
        } satisfies Registration
      })(),
    registerWorkspaceModule: (mod) => track(activation.workspaceModules, mod),
    registerMcpToolPack: (pack) => track(activation.mcpToolPacks, pack),
    registerChecker: (checker) => track(activation.checkers, checker),
    registerApexModule: (mod) => track(activation.apexModules, mod),
    registerBilling: (b) => track(activation.billings, b),
    registerSettingsSlot: (slot) => track(activation.settingsSlots, slot),
    registerFunnel: (f) => track(activation.funnels, f),
    registerTrials: (t) => track(activation.trialsList, t),
    registerFeedback: (fb) => track(activation.feedbacks, fb),
    registerScim: (scim) => track(activation.scims, scim),
    registerStudio: (s) => track(activation.studios, s),
    registerWww: (w) => track(activation.wwws, w),
    registerInternalUiSlot: (slot) =>
      track(activation.internalUiSlots, { ...slot, pluginId: activation.generation.id }),
    registerAppCapability: (capability) => track(activation.internalAppCapabilities, capability),
    registerDownloads: (downloads) => track(activation.downloadsList, downloads),
    registerAi: (ai) => track(activation.aiList, ai),
    registerConnections: (connections) => track(activation.connectionsList, connections),
    registerOwnerSchedules: (ownerSchedules) =>
      track(activation.ownerSchedulesList, ownerSchedules),
    registerRemix: (remix) => track(activation.remixList, remix),
    registerOAuthDevices: (oauthDevices) => track(activation.oauthDevicesList, oauthDevices),
    registerDesktopAuth: (desktopAuth) => track(activation.desktopAuthList, desktopAuth),
    registerHeadless: (headless) => track(activation.headlessList, headless),
  }

  return { ...publicHost, internal }
}
