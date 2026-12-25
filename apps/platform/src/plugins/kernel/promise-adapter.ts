// Plain-Promise adapter (`definePromise` / `fromPromisePlugin`) for external OpenBelt plugins
// so self-host operators can register capabilities without using Effect directly.
import { Refused } from "@openbelt/model"
import {
  type ClassifierConfig,
  type EffectPluginDefinition,
  type OidcProviderConfig,
  type PluginHost,
  type PluginWorkspaceAccess,
  type PluginWorkspaceStorage,
  type PromisePluginDefinition,
  type PromisePluginHost,
  type PromiseStorage,
  type PromiseWorkspaceAccess,
} from "@openbelt/plugin"
import { runPluginEffect, runPluginEffectSync } from "@openbelt/runtime/plugin-host"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"
import * as Scope from "effect/Scope"

export { type PromisePluginDefinition, type PromisePluginHost }

const toOptionRedacted = (
  raw: string | Option.Option<Redacted.Redacted> | null | undefined,
): Option.Option<Redacted.Redacted> => {
  if (raw === undefined || raw === null) return Option.none()

  if (Option.isOption(raw)) return raw

  return Predicate.isString(raw) && raw.length > 0 ? Option.some(Redacted.make(raw)) : Option.none()
}

const toPromiseStorage = (storage: PluginWorkspaceStorage): PromiseStorage => ({
  get: (key) => runPluginEffect(storage.get(key)),
  set: (key, value) => runPluginEffect(storage.set(key, value)),
  remove: (key) => runPluginEffect(storage.remove(key)),
  list: (prefix, limit) => runPluginEffect(storage.list(prefix, limit)),
})

const runWorkspaceEffect = async <A>(effect: Effect.Effect<A, Refused>): Promise<A> => {
  const exit = await runPluginEffect(Effect.exit(effect))

  if (Exit.isSuccess(exit)) return exit.value

  throw Cause.squash(exit.cause)
}

const toPromiseWorkspace = (workspace: PluginWorkspaceAccess): PromiseWorkspaceAccess => ({
  listDocs: (input) => runWorkspaceEffect(workspace.listDocs(input)),
  addDocs: (input) => runWorkspaceEffect(workspace.addDocs(input)),
  readAppFiles: (input) => runWorkspaceEffect(workspace.readAppFiles(input)),
  deployFiles: (input) => runWorkspaceEffect(workspace.deployFiles(input)),
})

/** Adapts a plain-async external plugin onto the Effect v4 PluginHost. */
export const fromPromisePlugin = <Config = unknown>(
  def: PromisePluginDefinition<Config>,
): EffectPluginDefinition<Config> => ({
  id: def.id,
  version: def.version,
  apiVersion: def.apiVersion,
  configSchema: def.configSchema,
  effect: Effect.fnUntraced(function* (host: PluginHost<Config>) {
    const scope = yield* Scope.Scope
    const registrations: Array<Effect.Effect<unknown, never, Scope.Scope>> = []
    const cleanups: Array<() => Promise<void> | void> = []

    // Register cleanup finalizer BEFORE setup() runs so resources registered via onDispose
    // still clean up in reverse order if setup() throws partway through.
    yield* Scope.addFinalizer(
      scope,
      Effect.suspend(() =>
        Effect.forEach(
          [...cleanups].toReversed(),
          (cleanup) => Effect.promise(() => Promise.resolve(cleanup())).pipe(Effect.ignore),
          { discard: true },
        ),
      ),
    )

    const promiseHost: PromisePluginHost<Config> = {
      pluginId: host.pluginId,
      config: host.config,
      onRoute: (route) => {
        if (
          !Predicate.isObject(route) ||
          !Predicate.isString(route.path) ||
          !Predicate.isFunction(route.handle)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onRoute requires { host, path, handle } with a handle function`,
          )
        }

        registrations.push(
          host.routes.register({
            host: route.host,
            method: route.method,
            path: route.path,
            handle: (ctx) =>
              Effect.promise(() =>
                Promise.resolve(
                  route.handle({
                    ...ctx,
                    bodyText: () => runPluginEffect(ctx.bodyText()),
                  }),
                ),
              ),
          }),
        )
      },
      onMcpTool: (tool) => {
        if (
          !Predicate.isObject(tool) ||
          !Predicate.isString(tool.name) ||
          tool.name.length === 0 ||
          !Predicate.isFunction(tool.handle)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onMcpTool requires { name, description, inputSchema, handle } with a handle function`,
          )
        }

        registrations.push(
          host.mcp.registerTool({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            adminOnly: tool.adminOnly,
            level: tool.level,
            readonly: tool.readonly,
            handle: (args, ctx) =>
              Effect.tryPromise({
                try: () =>
                  Promise.resolve(
                    tool.handle(args, {
                      ...ctx,
                      storage: toPromiseStorage(ctx.storage),
                      workspace: toPromiseWorkspace(ctx.workspace),
                    }),
                  ),
                catch: (err) => err,
              }).pipe(
                Effect.catch((err) =>
                  err instanceof Refused ? Effect.fail(err) : Effect.die(err),
                ),
              ),
          }),
        )
      },
      onMcpPrompt: (prompt) => {
        if (
          !Predicate.isObject(prompt) ||
          !Predicate.isString(prompt.name) ||
          prompt.name.length === 0 ||
          !Predicate.isFunction(prompt.render)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onMcpPrompt requires { name, description, render } with a render function (not handle)`,
          )
        }

        registrations.push(
          host.mcp.registerPrompt({
            name: prompt.name,
            description: prompt.description,
            arguments: prompt.arguments,
            adminOnly: prompt.adminOnly,
            level: prompt.level,
            render: (args, ctx) =>
              Effect.tryPromise({
                try: () =>
                  Promise.resolve(
                    prompt.render(args, {
                      ...ctx,
                      storage: toPromiseStorage(ctx.storage),
                      workspace: toPromiseWorkspace(ctx.workspace),
                    }),
                  ),
                catch: (err) => err,
              }).pipe(
                Effect.catch((err) =>
                  err instanceof Refused ? Effect.fail(err) : Effect.die(err),
                ),
              ),
          }),
        )
      },
      onMcpGuideFragment: (fragment) => {
        if (
          !Predicate.isObject(fragment) ||
          !Predicate.isString(fragment.id) ||
          !Predicate.isString(fragment.text)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onMcpGuideFragment requires { id, text, priority? }`,
          )
        }

        registrations.push(host.mcp.registerGuideFragment(fragment))
      },
      onUiSlot: (slot) => {
        if (
          !Predicate.isObject(slot) ||
          !Predicate.isString(slot.id) ||
          !Predicate.isFunction(slot.render)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onUiSlot requires { slot, id, render } with a render function`,
          )
        }

        registrations.push(host.ui.registerSlot(slot))
      },
      onSettingsPage: (page) => {
        if (
          !Predicate.isObject(page) ||
          !Predicate.isString(page.slug) ||
          !Predicate.isString(page.name) ||
          !Predicate.isFunction(page.render)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onSettingsPage requires { slug, name, render, handleAction? }`,
          )
        }

        const onAction = page.handleAction

        registrations.push(
          host.ui.registerSettingsPage({
            slug: page.slug,
            name: page.name,
            glyph: page.glyph,
            adminOnly: page.adminOnly,
            render: (ctx) =>
              Effect.promise(() =>
                Promise.resolve(
                  page.render({
                    ...ctx,
                    storage: toPromiseStorage(ctx.storage),
                  }),
                ),
              ),
            handleAction:
              onAction === undefined
                ? undefined
                : (action, fields, ctx) =>
                    Effect.promise(() =>
                      Promise.resolve(
                        onAction(action, fields, {
                          ...ctx,
                          storage: toPromiseStorage(ctx.storage),
                        }),
                      ),
                    ),
          }),
        )
      },
      onBootCheck: (check) => {
        if (!Predicate.isFunction(check)) {
          throw new Error(`plugin ${host.pluginId} onBootCheck requires a check function`)
        }

        registrations.push(
          host.lifecycle.registerBootCheck(() =>
            Effect.promise(() => Promise.resolve(check())).pipe(
              Effect.flatMap((err) =>
                Predicate.isString(err) && err.length > 0 ? Effect.fail(err) : Effect.void,
              ),
            ),
          ),
        )
      },
      onHook: (name, callback, options) => {
        if (!Predicate.isFunction(callback)) {
          throw new Error(`plugin ${host.pluginId} onHook("${name}") requires a callback function`)
        }

        registrations.push(
          host.hooks.on(
            name,
            (event) => Effect.promise(() => Promise.resolve(callback(event))),
            options,
          ),
        )
      },
      onMailTransport: (transport) => {
        if (
          !Predicate.isObject(transport) ||
          !Predicate.isString(transport.id) ||
          !Predicate.isFunction(transport.sendCode) ||
          !Predicate.isFunction(transport.sendMail)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onMailTransport requires { id, sendCode, sendMail }`,
          )
        }

        registrations.push(
          host.mail.registerTransport({
            id: transport.id,
            priority: transport.priority ?? 10,
            sendCode: (mailer, input) =>
              Effect.promise(() => Promise.resolve(transport.sendCode(mailer, input))),
            sendMail: (mailer, message) =>
              Effect.promise(() => Promise.resolve(transport.sendMail(mailer, message))),
          }),
        )
      },
      onPushTransport: (transport, options) => {
        if (
          !Predicate.isObject(transport) ||
          !Predicate.isString(transport.id) ||
          !Predicate.isFunction(transport.validateSubscription) ||
          !Predicate.isFunction(transport.generateKeyPair) ||
          !Predicate.isFunction(transport.deliver)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onPushTransport requires { id, validateSubscription, generateKeyPair, deliver }`,
          )
        }

        registrations.push(
          host.push.registerTransport(
            {
              id: transport.id,
              validateSubscription: (sub) => transport.validateSubscription(sub),
              generateKeyPair: () =>
                Effect.promise(() => Promise.resolve(transport.generateKeyPair())),
              deliver: (input) => Effect.promise(() => Promise.resolve(transport.deliver(input))),
            },
            options,
          ),
        )
      },
      onAiProvider: (provider) => {
        if (!Predicate.isObject(provider) || !Predicate.isString(provider.id)) {
          throw new Error(`plugin ${host.pluginId} onAiProvider requires { id, meta }`)
        }

        registrations.push(host.ai.registerProvider(provider))
      },
      onAiClassifier: (classifier, options) => {
        if (
          !Predicate.isObject(classifier) ||
          !Predicate.isString(classifier.id) ||
          !Predicate.isFunction(classifier.loadConfig) ||
          !Predicate.isFunction(classifier.available) ||
          !Predicate.isFunction(classifier.classify)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onAiClassifier requires { id, loadConfig, available, classify }`,
          )
        }

        registrations.push(
          host.ai.registerClassifier(
            {
              id: classifier.id,
              loadConfig: () =>
                Effect.promise(() => Promise.resolve(classifier.loadConfig())).pipe(
                  Effect.map((cfg): ClassifierConfig => ({
                    ...cfg,
                    cfToken: toOptionRedacted(cfg.cfToken),
                    token: toOptionRedacted(cfg.token),
                  })),
                ),
              available: (cfg, fallback) => classifier.available(cfg, fallback),
              classify: (cfg, aiFallback, input) =>
                Effect.promise(() => Promise.resolve(classifier.classify(cfg, aiFallback, input))),
            },
            options,
          ),
        )
      },
      onOidcProvider: (provider) => {
        if (
          !Predicate.isObject(provider) ||
          !Predicate.isString(provider.id) ||
          !Predicate.isFunction(provider.load)
        ) {
          throw new Error(`plugin ${host.pluginId} onOidcProvider requires { id, slug, load }`)
        }

        registrations.push(
          host.auth.registerOidcProvider({
            id: provider.id,
            slug: provider.slug,
            load: () =>
              Effect.promise(() => Promise.resolve(provider.load())).pipe(
                Effect.map((cfg): OidcProviderConfig | null =>
                  cfg === null
                    ? null
                    : {
                        ...cfg,
                        secret: Redacted.isRedacted(cfg.secret)
                          ? cfg.secret
                          : Redacted.make(cfg.secret),
                      },
                ),
              ),
          }),
        )
      },
      onFrontDoor: (frontDoor) => {
        if (
          !Predicate.isObject(frontDoor) ||
          !Predicate.isString(frontDoor.id) ||
          frontDoor.id.length === 0 ||
          !Predicate.isFunction(frontDoor.authenticate)
        ) {
          throw new Error(`plugin ${host.pluginId} onFrontDoor requires { id, authenticate }`)
        }

        registrations.push(
          host.auth.registerFrontDoor({
            id: frontDoor.id,
            priority: frontDoor.priority ?? 10,
            authenticate: (req) =>
              Effect.promise(() => Promise.resolve(frontDoor.authenticate(req))),
          }),
        )
      },
      onStarterCatalog: (catalog, options) => {
        if (
          !Predicate.isObject(catalog) ||
          !Predicate.isString(catalog.id) ||
          !Predicate.isFunction(catalog.list) ||
          !Predicate.isFunction(catalog.load)
        ) {
          throw new Error(`plugin ${host.pluginId} onStarterCatalog requires { id, list, load }`)
        }

        registrations.push(
          host.starters.registerCatalog(
            {
              id: catalog.id,
              list: () => catalog.list(),
              load: (name) => catalog.load(name),
            },
            options,
          ),
        )
      },
      onCatalogFeed: (feed, options) => {
        if (
          !Predicate.isObject(feed) ||
          !Predicate.isString(feed.id) ||
          !Predicate.isFunction(feed.start) ||
          !Predicate.isFunction(feed.refreshNow)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onCatalogFeed requires { id, start, refreshNow }`,
          )
        }

        registrations.push(
          host.catalog.registerFeed(
            {
              id: feed.id,
              start: (apply) => {
                feed.start(apply)
              },
              refreshNow: (apply) => Effect.promise(() => Promise.resolve(feed.refreshNow(apply))),
            },
            options,
          ),
        )
      },
      onConnectionProtocol: (adapter) => {
        if (
          !Predicate.isObject(adapter) ||
          !Predicate.isString(adapter.id) ||
          !Predicate.isFunction(adapter.read)
        ) {
          throw new Error(
            `plugin ${host.pluginId} onConnectionProtocol requires { id, kind, read }`,
          )
        }

        registrations.push(
          host.catalog.registerProtocol({
            id: adapter.id,
            kind: adapter.kind,
            introspectionQuery: adapter.introspectionQuery,
            read: (specText, specUrl, baseOverride, options) => {
              const queryFn = options?.query

              return Effect.tryPromise({
                try: () =>
                  Promise.resolve(
                    adapter.read(specText, specUrl, baseOverride, {
                      connection: options?.connection,
                      tags: options?.tags,
                      query:
                        queryFn === undefined
                          ? undefined
                          : async (body) => {
                              const exit = await runPluginEffect(Effect.exit(queryFn(body)))

                              if (Exit.isSuccess(exit)) return exit.value

                              throw Cause.squash(exit.cause)
                            },
                    }),
                  ),
                catch: (err) =>
                  err instanceof Refused
                    ? err
                    : new Refused({ message: err instanceof Error ? err.message : String(err) }),
              })
            },
          }),
        )
      },
      onCdnPurger: (purger) => {
        if (
          !Predicate.isObject(purger) ||
          !Predicate.isString(purger.id) ||
          purger.id.length === 0 ||
          !Predicate.isFunction(purger.purge)
        ) {
          throw new Error(`plugin ${host.pluginId} onCdnPurger requires { id, purge }`)
        }

        registrations.push(
          host.cdn.registerPurger({
            id: purger.id,
            priority: purger.priority ?? 10,
            purge: (input) =>
              Effect.promise(() => Promise.resolve(purger.purge({ host: input.host }))),
          }),
        )
      },
      onTelemetrySink: (sink) => {
        if (
          !Predicate.isObject(sink) ||
          (sink.onSpanEnd === undefined && sink.onLog === undefined) ||
          (sink.onSpanEnd !== undefined && !Predicate.isFunction(sink.onSpanEnd)) ||
          (sink.onLog !== undefined && !Predicate.isFunction(sink.onLog))
        ) {
          throw new Error(
            `plugin ${host.pluginId} onTelemetrySink requires { onSpanEnd?, onLog? } with at least one callback function`,
          )
        }

        registrations.push(host.telemetry.registerSink(sink))
      },
      onAuditSink: (sink) => {
        if (!Predicate.isObject(sink) || !Predicate.isFunction(sink.onAudit)) {
          throw new Error(`plugin ${host.pluginId} onAuditSink requires { onAudit }`)
        }

        registrations.push(
          host.audit.registerSink({
            id: sink.id,
            onAudit: (record) => Effect.promise(() => Promise.resolve(sink.onAudit(record))),
          }),
        )
      },
      onFileStore: (scheme, factory) => {
        if (!Predicate.isString(scheme) || !Predicate.isFunction(factory)) {
          throw new Error(`plugin ${host.pluginId} onFileStore requires (scheme, factory)`)
        }

        registrations.push(host.files.registerStore(scheme, factory))
      },
      onAppCapability: (capability) => {
        if (
          !Predicate.isObject(capability) ||
          !Predicate.isString(capability.name) ||
          !Predicate.isFunction(capability.handle)
        ) {
          throw new Error(`plugin ${host.pluginId} onAppCapability requires { name, handle }`)
        }

        registrations.push(
          host.app.registerCapability({
            name: capability.name,
            description: capability.description,
            inputSchema: capability.inputSchema,
            handle: (input, ctx) =>
              Effect.promise(async () => {
                try {
                  return await capability.handle(input, {
                    ...ctx,
                    storage: toPromiseStorage(ctx.storage),
                  })
                } catch (err) {
                  const raw = err instanceof Error ? err.message : String(err)

                  const clean =
                    raw
                      .replace(/\r?\n\s*at\s+[\s\S]*$/, "")
                      .split(/\r?\n/)[0]
                      ?.trim() ?? ""

                  const safe = new Error(clean === "" ? "plugin capability failed" : clean)

                  safe.stack = ""
                  throw safe
                }
              }),
          }),
        )
      },
      onDispose: (cleanup) => {
        if (!Predicate.isFunction(cleanup)) {
          throw new Error(`plugin ${host.pluginId} onDispose requires a cleanup function`)
        }

        cleanups.push(cleanup)
      },
      storageFor: (workspaceId) => toPromiseStorage(host.storageFor(workspaceId)),
      log: (level, message) => {
        runPluginEffectSync(host.log(level, message))
      },
    }

    yield* Effect.promise(() => Promise.resolve(def.setup(promiseHost)))

    for (const reg of registrations) yield* reg
  }),
})
