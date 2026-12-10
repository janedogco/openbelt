// Atomic snapshot builder for PluginRegistry: merges active boot + local plugin slots in deterministic
// priority/source/order/registration sequence order into an immutable PublishedSnapshot.
import type { AiPickerProviderId, AnyOperationSpec } from "@openbelt/model"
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
  type MailTransportPlugin,
  type McpToolPack,
  type NotificationTransportPlugin,
  type OAuthDevicesGatewayFeature,
  type OidcProviderPlugin,
  type OidcProviderSlug,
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
import type { BootCheck, PluginMcpGuideFragment } from "./host.ts"
import type {
  Activation,
  AnyGeneration,
  PluginSource,
  Prioritized,
  PublishedSnapshot,
  RegisteredAppCapability,
  RegisteredAuditSink,
  RegisteredFileStore,
  RegisteredInternalUiSlot,
  RegisteredPluginMcpTool,
  RegisteredPrompt,
  RegisteredRoute,
  RegisteredSettingsPage,
  RegisteredTelemetrySink,
  RegisteredUiSlot,
} from "./host-builder.ts"
import { emptyMutableHookBuckets } from "./hooks.ts"

export type Slot = {
  readonly generation: AnyGeneration
  readonly attemptedRevision: string
  readonly order: number
  readonly activation?: Activation | undefined
  readonly error?: string | undefined
  readonly fallback?: boolean | undefined
}

const SOURCE_RANK: Readonly<Record<PluginSource, number>> = {
  local: 0,
  hosted: 1,
  builtin: 2,
}

const sortHooks = (
  list: Array<{
    readonly priority: number
    readonly pluginOrder: number
    readonly seq: number
  }>,
) => {
  list.sort((a, b) => a.priority - b.priority || a.pluginOrder - b.pluginOrder || a.seq - b.seq)
}

const sortPrioritized = <T>(list: Array<Prioritized<T>>) => {
  list.sort(
    (a, b) =>
      a.priority - b.priority ||
      SOURCE_RANK[a.source] - SOURCE_RANK[b.source] ||
      a.pluginOrder - b.pluginOrder ||
      a.seq - b.seq,
  )
}

const copyBucket = <T extends { readonly pluginOrder: number }>(
  source: ReadonlyArray<T>,
  target: Array<T>,
  pluginOrder: number,
) => {
  for (const entry of source) {
    target.push({ ...entry, pluginOrder })
  }
}

export const buildSnapshot = (allSlots: ReadonlyArray<Slot>): PublishedSnapshot => {
  const routes: Array<RegisteredRoute> = []
  const mcpTools = new Map<string, RegisteredPluginMcpTool>()
  const mcpPrompts = new Map<string, RegisteredPrompt>()
  const mcpGuideFragments: Array<Prioritized<PluginMcpGuideFragment>> = []
  const uiSlots: Array<RegisteredUiSlot> = []
  const internalUiSlots: Array<RegisteredInternalUiSlot> = []
  const settingsPages = new Map<string, RegisteredSettingsPage>()
  const hookBuckets = emptyMutableHookBuckets()
  const mailTransports: Array<Prioritized<MailTransportPlugin>> = []
  const pushTransports: Array<Prioritized<NotificationTransportPlugin>> = []
  const aiProviders = new Map<AiPickerProviderId, AiProviderPlugin>()
  const classifiers: Array<Prioritized<ContentClassifierPlugin>> = []
  const oidcProviders = new Map<OidcProviderSlug, OidcProviderPlugin>()
  const frontDoors: Array<Prioritized<FrontDoorPlugin>> = []
  const starterCatalogs: Array<Prioritized<StarterCatalogPlugin>> = []
  const catalogFeeds: Array<Prioritized<CatalogFeedPlugin>> = []
  const cdnPurgers: Array<Prioritized<CdnPurgerPlugin>> = []
  const telemetrySinks: Array<RegisteredTelemetrySink> = []
  const auditSinks: Array<RegisteredAuditSink> = []
  const fileStores = new Map<string, RegisteredFileStore>()
  const appCapabilities = new Map<string, RegisteredAppCapability>()
  const internalAppCapabilities: Array<InternalAppCapability> = []
  const internalAppCapabilitiesByOp = new Map<string, InternalAppCapability>()

  const connectionProtocols = new Map<
    ConnectionProtocolAdapter["kind"],
    ConnectionProtocolAdapter
  >()

  const bootChecks: Array<BootCheck> = []
  const operations: Array<AnyOperationSpec> = []
  const mcpToolPacks: Array<McpToolPack> = []
  const workspaceModules: Array<WorkspaceObjectModule> = []
  const apexModules: Array<ApexObjectModule> = []
  const settingsSlots: Array<SettingsSlot> = []

  let apexQuota: ApexQuota = NOOP_APEX_QUOTA
  let billing: BillingFeature = NOOP_BILLING_FEATURE
  let checker: CheckerFeature = NOOP_CHECKER_FEATURE
  let funnel: FunnelSeam = NOOP_FUNNEL
  let trials: TrialsFeature = NOOP_TRIALS_FEATURE
  let feedback: FeedbackFeature = NOOP_FEEDBACK_FEATURE
  let scim: ScimFeature = NOOP_SCIM_FEATURE
  let studio: StudioFeature = NOOP_STUDIO_FEATURE
  let www: WwwFeature = NOOP_WWW_FEATURE
  let downloads: DownloadsFeature = NOOP_DOWNLOADS_FEATURE
  let ai: AiFeature = NOOP_AI_FEATURE
  let connections: ConnectionsFeature = NOOP_CONNECTIONS_FEATURE
  let ownerSchedules: OwnerSchedulesFeature = NOOP_OWNER_SCHEDULES_FEATURE
  let remix: RemixFeature = NOOP_REMIX_FEATURE
  let oauthDevices: OAuthDevicesGatewayFeature = NOOP_OAUTH_DEVICES_GATEWAY_FEATURE
  let desktopAuth: DesktopAuthGatewayFeature = NOOP_DESKTOP_AUTH_GATEWAY_FEATURE
  let headless: HeadlessGatewayFeature = NOOP_HEADLESS_GATEWAY_FEATURE

  for (const slot of allSlots) {
    const act = slot.activation

    if (act === undefined) continue

    for (const route of act.routes) routes.push(route)

    for (const tool of act.mcpTools) mcpTools.set(tool.name, tool)

    for (const prompt of act.mcpPrompts) mcpPrompts.set(prompt.name, prompt)

    copyBucket(act.mcpGuideFragments, mcpGuideFragments, slot.order)

    for (const uiSlot of act.uiSlots) uiSlots.push(uiSlot)

    for (const internalSlot of act.internalUiSlots) internalUiSlots.push(internalSlot)

    for (const page of act.settingsPages) settingsPages.set(page.slug, page)

    copyBucket(act.hooks["mail.send"], hookBuckets["mail.send"], slot.order)
    copyBucket(act.hooks["signin.before"], hookBuckets["signin.before"], slot.order)
    copyBucket(act.hooks["signin.after"], hookBuckets["signin.after"], slot.order)
    copyBucket(act.hooks["invite.created"], hookBuckets["invite.created"], slot.order)
    copyBucket(
      act.hooks["workspace.create.before"],
      hookBuckets["workspace.create.before"],
      slot.order,
    )
    copyBucket(act.hooks["deploy.before"], hookBuckets["deploy.before"], slot.order)
    copyBucket(act.hooks["deploy.after"], hookBuckets["deploy.after"], slot.order)
    copyBucket(act.hooks["function.failed"], hookBuckets["function.failed"], slot.order)
    copyBucket(act.hooks["mcp.tool.before"], hookBuckets["mcp.tool.before"], slot.order)
    copyBucket(act.hooks["mcp.tool.after"], hookBuckets["mcp.tool.after"], slot.order)
    copyBucket(
      act.hooks["connection.call.before"],
      hookBuckets["connection.call.before"],
      slot.order,
    )
    copyBucket(act.hooks["connection.call.after"], hookBuckets["connection.call.after"], slot.order)
    copyBucket(act.hooks["app.publish.before"], hookBuckets["app.publish.before"], slot.order)
    copyBucket(act.hooks["app.publish.after"], hookBuckets["app.publish.after"], slot.order)

    copyBucket(act.mailTransports, mailTransports, slot.order)
    copyBucket(act.pushTransports, pushTransports, slot.order)
    copyBucket(act.classifiers, classifiers, slot.order)
    copyBucket(act.frontDoors, frontDoors, slot.order)
    copyBucket(act.starterCatalogs, starterCatalogs, slot.order)
    copyBucket(act.catalogFeeds, catalogFeeds, slot.order)
    copyBucket(act.cdnPurgers, cdnPurgers, slot.order)

    for (const provider of act.aiProviders) aiProviders.set(provider.id, provider)

    for (const oidc of act.oidcProviders) oidcProviders.set(oidc.slug, oidc)

    for (const adapter of act.connectionProtocols) connectionProtocols.set(adapter.kind, adapter)

    for (const check of act.bootChecks) bootChecks.push(check)

    for (const op of act.operations) operations.push(op)

    for (const pack of act.mcpToolPacks) mcpToolPacks.push(pack)

    for (const ch of act.checkers) checker = ch

    for (const mod of act.workspaceModules) workspaceModules.push(mod)

    for (const mod of act.apexModules) {
      apexModules.push(mod)

      if (mod.quota !== undefined) apexQuota = mod.quota
    }

    for (const settingsSlot of act.settingsSlots) settingsSlots.push(settingsSlot)

    for (const b of act.billings) billing = b

    for (const f of act.funnels) funnel = f

    for (const t of act.trialsList) trials = t

    for (const fb of act.feedbacks) feedback = fb

    for (const sc of act.scims) scim = sc

    for (const s of act.studios) studio = s

    for (const w of act.wwws) www = w

    for (const d of act.downloadsList) downloads = d

    for (const a of act.aiList) ai = a

    for (const c of act.connectionsList) connections = c

    for (const os of act.ownerSchedulesList) ownerSchedules = os

    for (const r of act.remixList) remix = r

    for (const d of act.oauthDevicesList) oauthDevices = d

    for (const d of act.desktopAuthList) desktopAuth = d

    for (const h of act.headlessList) headless = h

    for (const sink of act.telemetrySinks) telemetrySinks.push(sink)

    for (const sink of act.auditSinks) auditSinks.push(sink)

    for (const store of act.fileStores) fileStores.set(store.scheme, store)

    for (const cap of act.appCapabilities) appCapabilities.set(cap.name, cap)

    for (const cap of act.internalAppCapabilities) {
      internalAppCapabilities.push(cap)

      for (const opName of cap.opNames) internalAppCapabilitiesByOp.set(opName, cap)
    }
  }

  sortHooks(hookBuckets["mail.send"])
  sortHooks(hookBuckets["signin.before"])
  sortHooks(hookBuckets["signin.after"])
  sortHooks(hookBuckets["invite.created"])
  sortHooks(hookBuckets["workspace.create.before"])
  sortHooks(hookBuckets["deploy.before"])
  sortHooks(hookBuckets["deploy.after"])
  sortHooks(hookBuckets["function.failed"])
  sortHooks(hookBuckets["mcp.tool.before"])
  sortHooks(hookBuckets["mcp.tool.after"])
  sortHooks(hookBuckets["connection.call.before"])
  sortHooks(hookBuckets["connection.call.after"])
  sortHooks(hookBuckets["app.publish.before"])
  sortHooks(hookBuckets["app.publish.after"])

  sortPrioritized(mcpGuideFragments)
  sortPrioritized(mailTransports)
  sortPrioritized(pushTransports)
  sortPrioritized(classifiers)
  sortPrioritized(frontDoors)
  sortPrioritized(starterCatalogs)
  sortPrioritized(catalogFeeds)
  sortPrioritized(cdnPurgers)

  for (const slot of settingsSlots) settingsPages.delete(slot.nav.slug)

  return {
    routes,
    mcpTools,
    mcpPrompts,
    mcpGuideFragments: mcpGuideFragments.map((e) => e.value),
    uiSlots,
    internalUiSlots,
    settingsPages,
    hooks: hookBuckets,
    mailTransports: mailTransports.map((e) => e.value),
    pushTransports: pushTransports.map((e) => e.value),
    aiProviders: [...aiProviders.values()],
    classifiers: classifiers.map((e) => e.value),
    oidcProviders: [...oidcProviders.values()],
    frontDoors: frontDoors.map((e) => e.value),
    starterCatalogs: starterCatalogs.map((e) => e.value),
    catalogFeeds: catalogFeeds.map((e) => e.value),
    connectionProtocols: [...connectionProtocols.values()],
    cdnPurgers: cdnPurgers.map((e) => e.value),
    telemetrySinks,
    auditSinks,
    fileStores,
    appCapabilities,
    internalAppCapabilities,
    internalAppCapabilitiesByOp,
    bootChecks,
    operations,
    mcpToolPacks,
    checker,
    workspaceModules,
    apexModules,
    apexQuota,
    billing,
    settingsSlots,
    funnel,
    trials,
    feedback,
    scim,
    studio,
    www,
    downloads,
    ai,
    connections,
    ownerSchedules,
    remix,
    oauthDevices,
    desktopAuth,
    headless,
  }
}
