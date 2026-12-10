// Snapshot/activation shapes, NOOP fallbacks, and boot-time validation for PluginRegistry.
import type { AnyOperationSpec } from "@openbelt/model"
import type {
  AuditSink,
  PluginAppCapability,
  PluginFileStoreFactory,
  TelemetryRecordSink,
} from "@openbelt/plugin"
import type * as Runtime from "@openbelt/runtime"
import type { McpSchema } from "effect/ai"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type * as Scope from "effect/Scope"
import {
  NOOP_AI_FEATURE,
  NOOP_APEX_QUOTA,
  NOOP_BILLING_FEATURE,
  NOOP_CHECKER_FEATURE,
  NOOP_CONNECTIONS_FEATURE,
  NOOP_DESKTOP_AUTH_GATEWAY_FEATURE,
  NOOP_DOWNLOADS_FEATURE,
  NOOP_FEEDBACK_FEATURE,
  NOOP_FUNNEL,
  NOOP_HEADLESS_GATEWAY_FEATURE,
  NOOP_OAUTH_DEVICES_GATEWAY_FEATURE,
  NOOP_OWNER_SCHEDULES_FEATURE,
  NOOP_REMIX_FEATURE,
  NOOP_SCIM_FEATURE,
  NOOP_STUDIO_FEATURE,
  NOOP_TRIALS_FEATURE,
  NOOP_WWW_FEATURE,
  type AiFeature,
  type AiProviderPlugin,
  type ApexObjectModule,
  type ApexQuota,
  type BillingFeature,
  type CatalogFeedPlugin,
  type CdnPurgerPlugin,
  type CheckerFeature,
  type ConnectionProtocolAdapter,
  type ConnectionsFeature,
  type ContentClassifierPlugin,
  type DesktopAuthGatewayFeature,
  type DownloadsFeature,
  type FeedbackFeature,
  type FrontDoorPlugin,
  type FunnelSeam,
  type HeadlessGatewayFeature,
  type InternalAppCapability,
  type InternalUiSlot,
  type MailTransportPlugin,
  type McpToolPack,
  type NotificationTransportPlugin,
  type OAuthDevicesGatewayFeature,
  type OidcProviderPlugin,
  type OwnerSchedulesFeature,
  type RemixFeature,
  type ScimFeature,
  type SettingsSlot,
  type StarterCatalogPlugin,
  type StudioFeature,
  type TrialsFeature,
  type WorkspaceObjectModule,
  type WwwFeature,
} from "../contracts/index.ts"
import {
  emptyHookSnapshot,
  emptyMutableHookBuckets,
  type HookSnapshot,
  type MutableHookBuckets,
} from "./hooks.ts"
import type {
  BootCheck,
  EffectPluginDefinition,
  InternalPluginDefinition,
  PluginMcpGuideFragment,
  PluginMcpPrompt,
  PluginMcpTool,
  PluginRoute,
  PluginSettingsPage,
  PluginUiSlot,
  PluginWorkspaceStorage,
  ProfileDefinition,
} from "./host.ts"

export type PluginSource = "builtin" | "hosted" | "local"

export type PluginInfo = {
  readonly id: string
  readonly source: PluginSource
  readonly revision: string
  readonly version?: string | undefined
  readonly status: "active" | "failed" | "fallback"
  readonly error?: string | undefined
  readonly path?: string | undefined
}

export type RegisteredPluginMcpTool = Omit<PluginMcpTool, "inputSchema"> & {
  readonly pluginId: string
  readonly inputSchema: McpSchema.ToolJson
}

export type RegisteredRoute = PluginRoute & {
  readonly pluginId: string
  readonly source: PluginSource
}

export type RegisteredPrompt = PluginMcpPrompt & { readonly pluginId: string }

export type RegisteredUiSlot = PluginUiSlot & { readonly pluginId: string }

export type RegisteredInternalUiSlot = InternalUiSlot & { readonly pluginId: string }

export type RegisteredSettingsPage = PluginSettingsPage & { readonly pluginId: string }

export type RegisteredTelemetrySink = {
  readonly pluginId: string
  readonly id?: string | undefined
  readonly sink: TelemetryRecordSink
}

export type RegisteredAuditSink = {
  readonly pluginId: string
  readonly id?: string | undefined
  readonly onAudit: AuditSink["onAudit"]
}

export type RegisteredFileStore = {
  readonly pluginId: string
  readonly source: PluginSource
  readonly scheme: string
  readonly factory: PluginFileStoreFactory
}

export type SealedFileStoreInfo = {
  readonly scheme: string
  readonly pluginId: string
  readonly kind: string
  readonly warning?: string | undefined
}

export type RegisteredAppCapability = PluginAppCapability & {
  readonly pluginId: string
}

export type Prioritized<T> = {
  readonly pluginId: string
  readonly source: PluginSource
  readonly priority: number
  readonly pluginOrder: number
  readonly seq: number
  readonly value: T
}

export type AnyGeneration =
  | {
      readonly id: string
      readonly revision: string
      readonly version?: string | undefined
      readonly source: "builtin" | "hosted"
      readonly path?: string | undefined
      readonly plugin: EffectPluginDefinition | InternalPluginDefinition
    }
  | {
      readonly id: string
      readonly revision: string
      readonly version?: string | undefined
      readonly source: "local"
      readonly path?: string | undefined
      readonly plugin: EffectPluginDefinition<unknown>
    }

export type Activation = {
  readonly generation: AnyGeneration
  readonly scope: Scope.Closeable
  readonly routes: Array<RegisteredRoute>
  readonly mcpTools: Array<RegisteredPluginMcpTool>
  readonly mcpPrompts: Array<RegisteredPrompt>
  readonly mcpGuideFragments: Array<Prioritized<PluginMcpGuideFragment>>
  readonly uiSlots: Array<RegisteredUiSlot>
  readonly settingsPages: Array<RegisteredSettingsPage>
  readonly hooks: MutableHookBuckets
  readonly mailTransports: Array<Prioritized<MailTransportPlugin>>
  readonly pushTransports: Array<Prioritized<NotificationTransportPlugin>>
  readonly aiProviders: Array<AiProviderPlugin>
  readonly classifiers: Array<Prioritized<ContentClassifierPlugin>>
  readonly oidcProviders: Array<OidcProviderPlugin>
  readonly frontDoors: Array<Prioritized<FrontDoorPlugin>>
  readonly starterCatalogs: Array<Prioritized<StarterCatalogPlugin>>
  readonly catalogFeeds: Array<Prioritized<CatalogFeedPlugin>>
  readonly connectionProtocols: Array<ConnectionProtocolAdapter>
  readonly cdnPurgers: Array<Prioritized<CdnPurgerPlugin>>
  readonly telemetrySinks: Array<RegisteredTelemetrySink>
  readonly auditSinks: Array<RegisteredAuditSink>
  readonly fileStores: Array<RegisteredFileStore>
  readonly appCapabilities: Array<RegisteredAppCapability>
  readonly bootChecks: Array<BootCheck>
  readonly operations: Array<AnyOperationSpec>
  readonly mcpToolPacks: Array<McpToolPack>
  readonly checkers: Array<CheckerFeature>
  readonly workspaceModules: Array<WorkspaceObjectModule>
  readonly apexModules: Array<ApexObjectModule>
  readonly billings: Array<BillingFeature>
  readonly settingsSlots: Array<SettingsSlot>
  readonly funnels: Array<FunnelSeam>
  readonly trialsList: Array<TrialsFeature>
  readonly feedbacks: Array<FeedbackFeature>
  readonly scims: Array<ScimFeature>
  readonly studios: Array<StudioFeature>
  readonly wwws: Array<WwwFeature>
  readonly internalUiSlots: Array<RegisteredInternalUiSlot>
  readonly internalAppCapabilities: Array<InternalAppCapability>
  readonly downloadsList: Array<DownloadsFeature>
  readonly aiList: Array<AiFeature>
  readonly connectionsList: Array<ConnectionsFeature>
  readonly ownerSchedulesList: Array<OwnerSchedulesFeature>
  readonly remixList: Array<RemixFeature>
  readonly oauthDevicesList: Array<OAuthDevicesGatewayFeature>
  readonly desktopAuthList: Array<DesktopAuthGatewayFeature>
  readonly headlessList: Array<HeadlessGatewayFeature>
}

export type PublishedSnapshot = {
  readonly routes: ReadonlyArray<RegisteredRoute>
  readonly mcpTools: ReadonlyMap<string, RegisteredPluginMcpTool>
  readonly mcpPrompts: ReadonlyMap<string, RegisteredPrompt>
  readonly mcpGuideFragments: ReadonlyArray<PluginMcpGuideFragment>
  readonly uiSlots: ReadonlyArray<RegisteredUiSlot>
  readonly internalUiSlots: ReadonlyArray<RegisteredInternalUiSlot>
  readonly settingsPages: ReadonlyMap<string, RegisteredSettingsPage>
  readonly hooks: HookSnapshot
  readonly mailTransports: ReadonlyArray<MailTransportPlugin>
  readonly pushTransports: ReadonlyArray<NotificationTransportPlugin>
  readonly aiProviders: ReadonlyArray<AiProviderPlugin>
  readonly classifiers: ReadonlyArray<ContentClassifierPlugin>
  readonly oidcProviders: ReadonlyArray<OidcProviderPlugin>
  readonly frontDoors: ReadonlyArray<FrontDoorPlugin>
  readonly starterCatalogs: ReadonlyArray<StarterCatalogPlugin>
  readonly catalogFeeds: ReadonlyArray<CatalogFeedPlugin>
  readonly connectionProtocols: ReadonlyArray<ConnectionProtocolAdapter>
  readonly cdnPurgers: ReadonlyArray<CdnPurgerPlugin>
  readonly telemetrySinks: ReadonlyArray<RegisteredTelemetrySink>
  readonly auditSinks: ReadonlyArray<RegisteredAuditSink>
  readonly fileStores: ReadonlyMap<string, RegisteredFileStore>
  readonly appCapabilities: ReadonlyMap<string, RegisteredAppCapability>
  readonly internalAppCapabilities: ReadonlyArray<InternalAppCapability>
  readonly internalAppCapabilitiesByOp: ReadonlyMap<string, InternalAppCapability>
  readonly bootChecks: ReadonlyArray<BootCheck>
  readonly operations: ReadonlyArray<AnyOperationSpec>
  readonly mcpToolPacks: ReadonlyArray<McpToolPack>
  readonly checker: CheckerFeature
  readonly workspaceModules: ReadonlyArray<WorkspaceObjectModule>
  readonly apexModules: ReadonlyArray<ApexObjectModule>
  readonly apexQuota: ApexQuota
  readonly billing: BillingFeature
  readonly settingsSlots: ReadonlyArray<SettingsSlot>
  readonly funnel: FunnelSeam
  readonly trials: TrialsFeature
  readonly feedback: FeedbackFeature
  readonly scim: ScimFeature
  readonly studio: StudioFeature
  readonly www: WwwFeature
  readonly downloads: DownloadsFeature
  readonly ai: AiFeature
  readonly connections: ConnectionsFeature
  readonly ownerSchedules: OwnerSchedulesFeature
  readonly remix: RemixFeature
  readonly oauthDevices: OAuthDevicesGatewayFeature
  readonly desktopAuth: DesktopAuthGatewayFeature
  readonly headless: HeadlessGatewayFeature
}

export type StorageBridge = (pluginId: string, workspaceId: string) => PluginWorkspaceStorage

export const NOOP_PUSH_TRANSPORT: NotificationTransportPlugin = {
  id: "noop-push",
  validateSubscription: () => "no notification transport registered",
  generateKeyPair: () => Effect.die(new Error("no notification transport registered")),
  deliver: () => Effect.succeed({ ok: false, gone: false, why: "no notification transport" }),
}

export const NOOP_CLASSIFIER: ContentClassifierPlugin = {
  id: "noop-classifier",
  loadConfig: () =>
    Effect.succeed({
      mode: "off" as const,
      cfAccount: "",
      cfToken: Option.none(),
      cfModel: "",
      cfApi: "",
      url: "",
      token: Option.none(),
    }),
  available: () => false,
  classify: () => Effect.succeed(null),
}

export const NOOP_CATALOG_FEED: CatalogFeedPlugin = {
  id: "noop-catalog-feed",
  start: () => undefined,
  refreshNow: () =>
    Effect.succeed({
      configured: false,
      status: "off" as const,
      overlay: 0,
    }),
}

export const emptySnapshot = (): PublishedSnapshot => ({
  routes: [],
  mcpTools: new Map(),
  mcpPrompts: new Map(),
  mcpGuideFragments: [],
  uiSlots: [],
  internalUiSlots: [],
  settingsPages: new Map(),
  hooks: emptyHookSnapshot(),
  mailTransports: [],
  pushTransports: [],
  aiProviders: [],
  classifiers: [],
  oidcProviders: [],
  frontDoors: [],
  starterCatalogs: [],
  catalogFeeds: [],
  connectionProtocols: [],
  cdnPurgers: [],
  telemetrySinks: [],
  auditSinks: [],
  fileStores: new Map(),
  appCapabilities: new Map(),
  internalAppCapabilities: [],
  internalAppCapabilitiesByOp: new Map(),
  bootChecks: [],
  operations: [],
  mcpToolPacks: [],
  workspaceModules: [],
  apexModules: [],
  apexQuota: NOOP_APEX_QUOTA,
  billing: NOOP_BILLING_FEATURE,
  checker: NOOP_CHECKER_FEATURE,
  settingsSlots: [],
  funnel: NOOP_FUNNEL,
  trials: NOOP_TRIALS_FEATURE,
  feedback: NOOP_FEEDBACK_FEATURE,
  scim: NOOP_SCIM_FEATURE,
  studio: NOOP_STUDIO_FEATURE,
  www: NOOP_WWW_FEATURE,
  downloads: NOOP_DOWNLOADS_FEATURE,
  ai: NOOP_AI_FEATURE,
  connections: NOOP_CONNECTIONS_FEATURE,
  ownerSchedules: NOOP_OWNER_SCHEDULES_FEATURE,
  remix: NOOP_REMIX_FEATURE,
  oauthDevices: NOOP_OAUTH_DEVICES_GATEWAY_FEATURE,
  desktopAuth: NOOP_DESKTOP_AUTH_GATEWAY_FEATURE,
  headless: NOOP_HEADLESS_GATEWAY_FEATURE,
})

export const emptyActivation = (generation: AnyGeneration, scope: Scope.Closeable): Activation => ({
  generation,
  scope,
  routes: [],
  mcpTools: [],
  mcpPrompts: [],
  mcpGuideFragments: [],
  uiSlots: [],
  settingsPages: [],
  hooks: emptyMutableHookBuckets(),
  mailTransports: [],
  pushTransports: [],
  aiProviders: [],
  classifiers: [],
  oidcProviders: [],
  frontDoors: [],
  starterCatalogs: [],
  catalogFeeds: [],
  connectionProtocols: [],
  cdnPurgers: [],
  telemetrySinks: [],
  auditSinks: [],
  fileStores: [],
  appCapabilities: [],
  bootChecks: [],
  operations: [],
  mcpToolPacks: [],
  checkers: [],
  workspaceModules: [],
  apexModules: [],
  billings: [],
  settingsSlots: [],
  funnels: [],
  trialsList: [],
  feedbacks: [],
  scims: [],
  studios: [],
  wwws: [],
  internalUiSlots: [],
  internalAppCapabilities: [],
  downloadsList: [],
  aiList: [],
  connectionsList: [],
  ownerSchedulesList: [],
  remixList: [],
  oauthDevicesList: [],
  desktopAuthList: [],
  headlessList: [],
})

export const validateBootActivations = (
  profileName: ProfileDefinition["name"],
  activations: ReadonlyArray<Activation>,
) => {
  const seenWorkspaceMembers = new Map<string, string>()
  const seenApexMembers = new Map<string, string>()
  const seenSlotSlugs = new Set<string>()
  const seenSlotActions = new Map<string, string>()

  const singletons = {
    ai: 0,
    apexQuota: 0,
    billing: 0,
    checker: 0,
    connections: 0,
    desktopAuth: 0,
    downloads: 0,
    funnel: 0,
    headless: 0,
    oauthDevices: 0,
    ownerSchedules: 0,
    remix: 0,
    trials: 0,
    feedback: 0,
    scim: 0,
    studio: 0,
    www: 0,
  }

  for (const act of activations) {
    for (const mod of act.workspaceModules) {
      for (const member of mod.memberNames) {
        const owner = seenWorkspaceMembers.get(member)

        if (owner !== undefined)
          throw new Error(
            `WorkspaceDO member "${member}" is claimed by both "${owner}" and "${mod.id}" in profile "${profileName}".`,
          )

        seenWorkspaceMembers.set(member, mod.id)
      }
    }

    for (const mod of act.apexModules) {
      for (const member of mod.memberNames) {
        const owner = seenApexMembers.get(member)

        if (owner !== undefined)
          throw new Error(
            `ApexDO member "${member}" is claimed by both "${owner}" and "${mod.id}" in profile "${profileName}".`,
          )

        seenApexMembers.set(member, mod.id)
      }
    }

    for (const slot of act.settingsSlots) {
      if (seenSlotSlugs.has(slot.nav.slug))
        throw new Error(
          `Duplicate settings slot slug "${slot.nav.slug}" in profile "${profileName}".`,
        )

      seenSlotSlugs.add(slot.nav.slug)

      for (const action of slot.actions) {
        const owner = seenSlotActions.get(action)

        if (owner !== undefined)
          throw new Error(
            `Settings action "${action}" is claimed by both "${owner}" and "${slot.nav.slug}" in profile "${profileName}".`,
          )

        seenSlotActions.set(action, slot.nav.slug)
      }
    }

    singletons.ai += act.aiList.length
    singletons.apexQuota += act.apexModules.filter(
      (m) => m.quota !== undefined || m.initQuota !== undefined,
    ).length
    singletons.billing += act.billings.length
    singletons.checker += act.checkers.length
    singletons.connections += act.connectionsList.length
    singletons.desktopAuth += act.desktopAuthList.length
    singletons.downloads += act.downloadsList.length
    singletons.funnel += act.funnels.length
    singletons.headless += act.headlessList.length
    singletons.oauthDevices += act.oauthDevicesList.length
    singletons.ownerSchedules += act.ownerSchedulesList.length
    singletons.remix += act.remixList.length
    singletons.trials += act.trialsList.length
    singletons.feedback += act.feedbacks.length
    singletons.scim += act.scims.length
    singletons.studio += act.studios.length
    singletons.www += act.wwws.length
  }

  for (const [name, count] of Object.entries(singletons)) {
    if (count > 1)
      throw new Error(
        `Profile "${profileName}" registered ${count} "${name}" implementations; at most 1 is allowed.`,
      )
  }
}

export const parseFileStoreScheme = (raw: string): string => {
  const trimmed = raw.trim()

  if (trimmed === "" || trimmed.toLowerCase() === "disk") return "disk"

  if (trimmed.toLowerCase() === "s3") return "s3"

  const match = /^([a-z][a-z0-9+.-]{0,31})(?::\/\/|$)/i.exec(trimmed)

  return (match?.[1] ?? trimmed).toLowerCase()
}

export const createReplayStubFileStore = (scheme: string): Runtime.FileStore => ({
  kind: scheme,
  put: () => Promise.resolve({ failed: "store_error", error: "replay stub file store" }),
  head: () => Promise.resolve(null),
  read: () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close()
      },
    }),
  open: () => Promise.resolve(null),
  remove: () => Promise.resolve(),
  sweep: () => Promise.resolve(0),
  diskFree: () => Promise.resolve(undefined),
  describe: () => `replay stub (${scheme})`,
  sweepAgeMs: (orphanMs) => orphanMs,
})
