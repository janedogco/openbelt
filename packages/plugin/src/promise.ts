// Public plain-Promise PluginHost types and `definePromise` helper for external OpenBelt plugins.
import type { Json } from "@openbelt/model"
import type * as Option from "effect/Option"
import type * as Redacted from "effect/Redacted"
import type {
  AiFallbackAuth,
  AiProviderPlugin,
  CatalogRefreshStatus,
  ClassifierConfig,
  ClassifyInput,
  ClassifyResult,
  ConnectionProtocolAdapter,
  ContentClassifierPlugin,
  FrontDoorIdentity,
  FrontDoorRequest,
  MailCodeInput,
  Mailer,
  MailMessage,
  MailOutcome,
  MailSent,
  NotificationKeyPair,
  NotificationSendInput,
  NotificationSendOutcome,
  NotificationTransportPlugin,
  OidcProviderConfig,
  OidcProviderPlugin,
  PluginFileStoreFactory,
  PromiseAuditSink,
  PromisePluginAppCapability,
  PromiseStorage,
  PromiseWorkspaceAccess,
  ProtocolRead,
  ProtocolReadOptions,
  RawCatalogFeedEntry,
  StarterCatalogPlugin,
  TelemetryRecordSink,
} from "./contracts.ts"
import type { HookEvents, HookName } from "./hooks.ts"
import type {
  PluginManifestFields,
  PluginMcpGuideFragment,
  PluginMcpPrompt,
  PluginMcpPromptMessage,
  PluginMcpTool,
  PluginMcpToolContext,
  PluginRoute,
  PluginRouteContext,
  PluginRouteResponse,
  PluginSettingsActionResult,
  PluginSettingsPageContext,
  PluginSettingsPageView,
  PluginUiSlot,
  PriorityOptions,
} from "./host.ts"

export type PromiseMailTransport = {
  readonly id: string
  readonly priority?: number | undefined
  readonly sendCode: (
    mailer: Mailer,
    input: MailCodeInput,
  ) => Promise<MailOutcome | undefined> | MailOutcome | undefined
  readonly sendMail: (
    mailer: Mailer,
    message: MailMessage,
  ) => Promise<MailSent | undefined> | MailSent | undefined
}

export type PromiseNotificationTransport = {
  readonly id: string
  readonly validateSubscription: NotificationTransportPlugin["validateSubscription"]
  readonly generateKeyPair: () => Promise<NotificationKeyPair> | NotificationKeyPair
  readonly deliver: (
    input: NotificationSendInput,
  ) => Promise<NotificationSendOutcome> | NotificationSendOutcome
}

export type PromiseClassifierConfig = Omit<ClassifierConfig, "cfToken" | "token"> & {
  readonly cfToken?: string | Option.Option<Redacted.Redacted> | null | undefined
  readonly token?: string | Option.Option<Redacted.Redacted> | null | undefined
}

export type PromiseContentClassifier = {
  readonly id: string
  readonly loadConfig: () => Promise<PromiseClassifierConfig> | PromiseClassifierConfig
  readonly available: ContentClassifierPlugin["available"]
  readonly classify: (
    cfg: ClassifierConfig,
    aiFallback: AiFallbackAuth | null,
    input: ClassifyInput,
  ) => Promise<ClassifyResult | null> | ClassifyResult | null
}

export type PromiseOidcProviderConfig = Omit<OidcProviderConfig, "secret"> & {
  readonly secret: string | Redacted.Redacted
}

export type PromiseOidcProvider = {
  readonly id: string
  readonly slug: OidcProviderPlugin["slug"]
  readonly load: () => Promise<PromiseOidcProviderConfig | null> | PromiseOidcProviderConfig | null
}

export type PromiseCatalogFeed = {
  readonly id: string
  readonly start: (apply: (entries: ReadonlyArray<RawCatalogFeedEntry>) => void) => void
  readonly refreshNow: (
    apply: (entries: ReadonlyArray<RawCatalogFeedEntry>) => void,
  ) => Promise<CatalogRefreshStatus> | CatalogRefreshStatus
}

export type PromiseConnectionProtocol = {
  readonly id: string
  readonly kind: ConnectionProtocolAdapter["kind"]
  readonly introspectionQuery?: string | undefined
  readonly read: (
    specText: string,
    specUrl: string | undefined,
    baseOverride: string | undefined,
    options?: Omit<ProtocolReadOptions, "query"> & {
      readonly query?: ((body: Json) => Promise<string>) | undefined
    },
  ) => Promise<ProtocolRead> | ProtocolRead
}

export type PromiseCdnPurgeInput = {
  readonly host: string
}

export type PromiseCdnPurger = {
  readonly id: string
  readonly priority?: number | undefined
  readonly purge: (
    input: PromiseCdnPurgeInput,
  ) => Promise<boolean | undefined> | boolean | undefined
}

export type PromiseFrontDoor = {
  readonly id: string
  readonly priority?: number | undefined
  readonly authenticate: (
    req: FrontDoorRequest,
  ) => Promise<FrontDoorIdentity | null | undefined> | FrontDoorIdentity | null | undefined
}

export type PromisePluginSettingsPage = {
  readonly slug: string
  readonly name: string
  readonly glyph?: "creditCard" | "shield" | "settings" | undefined
  readonly adminOnly?: boolean | undefined
  readonly render: (
    ctx: Omit<PluginSettingsPageContext, "storage"> & { readonly storage: PromiseStorage },
  ) => Promise<PluginSettingsPageView> | PluginSettingsPageView
  readonly handleAction?:
    | ((
        action: string,
        fields: Readonly<Record<string, string>>,
        ctx: Omit<PluginSettingsPageContext, "storage"> & { readonly storage: PromiseStorage },
      ) => Promise<PluginSettingsActionResult> | PluginSettingsActionResult)
    | undefined
}

export type PromisePluginHost<Config = Json | undefined> = {
  readonly pluginId: string
  readonly config: Config
  readonly onRoute: (
    route: Omit<PluginRoute, "handle"> & {
      readonly handle: (
        ctx: Omit<PluginRouteContext, "bodyText"> & { readonly bodyText: () => Promise<string> },
      ) => Promise<PluginRouteResponse | undefined> | PluginRouteResponse | undefined
    },
  ) => void
  readonly onMcpTool: (
    tool: Omit<PluginMcpTool, "handle"> & {
      readonly handle: (
        args: Readonly<Record<string, Json>>,
        ctx: Omit<PluginMcpToolContext, "storage" | "workspace"> & {
          readonly storage: PromiseStorage
          readonly workspace: PromiseWorkspaceAccess
        },
      ) => Promise<Json> | Json
    },
  ) => void
  readonly onMcpPrompt: (
    prompt: Omit<PluginMcpPrompt, "render"> & {
      readonly render: (
        args: Readonly<Record<string, string>>,
        ctx: Omit<PluginMcpToolContext, "storage" | "workspace"> & {
          readonly storage: PromiseStorage
          readonly workspace: PromiseWorkspaceAccess
        },
      ) => Promise<ReadonlyArray<PluginMcpPromptMessage>> | ReadonlyArray<PluginMcpPromptMessage>
    },
  ) => void
  readonly onMcpGuideFragment: (fragment: PluginMcpGuideFragment) => void
  readonly onUiSlot: (slot: PluginUiSlot) => void
  readonly onSettingsPage: (page: PromisePluginSettingsPage) => void
  readonly onBootCheck: (check: () => Promise<string | void> | string | void) => void
  readonly onHook: <K extends HookName>(
    name: K,
    callback: (event: HookEvents[K]) => Promise<void> | void,
    options?: { readonly priority?: number },
  ) => void
  readonly onMailTransport: (transport: PromiseMailTransport) => void
  readonly onPushTransport: (
    transport: PromiseNotificationTransport,
    options?: PriorityOptions,
  ) => void
  readonly onAiProvider: (provider: AiProviderPlugin) => void
  readonly onAiClassifier: (classifier: PromiseContentClassifier, options?: PriorityOptions) => void
  readonly onOidcProvider: (provider: PromiseOidcProvider) => void
  readonly onFrontDoor: (frontDoor: PromiseFrontDoor) => void
  readonly onStarterCatalog: (catalog: StarterCatalogPlugin, options?: PriorityOptions) => void
  readonly onCatalogFeed: (feed: PromiseCatalogFeed, options?: PriorityOptions) => void
  readonly onConnectionProtocol: (adapter: PromiseConnectionProtocol) => void
  readonly onCdnPurger: (purger: PromiseCdnPurger) => void
  readonly onTelemetrySink: (sink: TelemetryRecordSink) => void
  readonly onAuditSink: (sink: PromiseAuditSink) => void
  readonly onFileStore: (scheme: string, factory: PluginFileStoreFactory) => void
  readonly onAppCapability: (capability: PromisePluginAppCapability) => void
  readonly onDispose: (cleanup: () => Promise<void> | void) => void
  readonly storageFor: (workspaceId: string) => PromiseStorage
  readonly log: (level: "info" | "warn" | "error", message: string) => void
}

import type { PluginConfigSchema } from "./schema.ts"

export type PromisePluginDefinition<Config = Json | undefined> = PluginManifestFields<Config> & {
  readonly id: string
  readonly setup: (host: PromisePluginHost<Config>) => Promise<void> | void
}

export function definePromise(def: PromisePluginDefinition): PromisePluginDefinition
export function definePromise<Config>(
  def: PromisePluginDefinition<Config> & { readonly configSchema: PluginConfigSchema<Config> },
): PromisePluginDefinition<Config>
export function definePromise<Config = Json | undefined>(
  def: PromisePluginDefinition<Config>,
): PromisePluginDefinition<Config> {
  return def
}
