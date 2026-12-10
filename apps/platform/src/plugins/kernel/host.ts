// Unified PluginHost contract for OpenBelt platform plugins (built-in, hosted, and external).
// Public SDK types and `define` / `definePromise` come from `@openbelt/plugin`; privileged
// boot-only internal capabilities live here and are never exposed to external plugin files.
import type { AnyOperationSpec } from "@openbelt/model"
import {
  define,
  type BootCheck,
  type EffectPluginDefinition,
  type PluginHost,
  type PluginMcpGuideFragment,
  type PluginMcpPrompt,
  type PluginMcpTool,
  type PluginRoute,
  type PluginRouteResponse,
  type PluginSettingsPage,
  type PluginUiSlot,
  type PluginWorkspaceStorage,
  type Registration,
} from "@openbelt/plugin"
import type * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import type {
  AiFeature,
  ApexObjectModule,
  BillingFeature,
  CheckerFeature,
  ConnectionsFeature,
  DesktopAuthGatewayFeature,
  DownloadsFeature,
  FeedbackFeature,
  FunnelSeam,
  HeadlessGatewayFeature,
  InternalAppCapability,
  InternalUiSlot,
  McpToolPack,
  OAuthDevicesGatewayFeature,
  OwnerSchedulesFeature,
  RemixFeature,
  ScimFeature,
  SettingsSlot,
  StudioFeature,
  TrialsFeature,
  WorkspaceObjectModule,
  WwwFeature,
} from "../contracts/index.ts"

export {
  define,
  type BootCheck,
  type EffectPluginDefinition,
  type PluginHost,
  type PluginMcpGuideFragment,
  type PluginMcpPrompt,
  type PluginMcpTool,
  type PluginRoute,
  type PluginRouteResponse,
  type PluginSettingsPage,
  type PluginUiSlot,
  type PluginWorkspaceStorage,
  type Registration,
}

export {
  fromPromisePlugin,
  type PromisePluginDefinition,
  type PromisePluginHost,
} from "./promise-adapter.ts"

/** Privileged boot-time capabilities granted only to compiled-in profile plugins (never external files). */
export type InternalCapabilities = {
  readonly registerOperations: (
    operations: ReadonlyArray<AnyOperationSpec>,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerMcpToolPack: (
    pack: McpToolPack,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerChecker: (
    checker: CheckerFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerWorkspaceModule: (
    mod: WorkspaceObjectModule,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerApexModule: (
    mod: ApexObjectModule,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerBilling: (
    billing: BillingFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerSettingsSlot: (
    slot: SettingsSlot,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerFunnel: (funnel: FunnelSeam) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerTrials: (
    trials: TrialsFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerFeedback: (
    feedback: FeedbackFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerScim: (scim: ScimFeature) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerStudio: (
    studio: StudioFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerWww: (www: WwwFeature) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerInternalUiSlot: (
    slot: InternalUiSlot,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerAppCapability: (
    capability: InternalAppCapability,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerDownloads: (
    downloads: DownloadsFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerAi: (ai: AiFeature) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerConnections: (
    connections: ConnectionsFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerOwnerSchedules: (
    ownerSchedules: OwnerSchedulesFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerRemix: (remix: RemixFeature) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerOAuthDevices: (
    oauthDevices: OAuthDevicesGatewayFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerDesktopAuth: (
    desktopAuth: DesktopAuthGatewayFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
  readonly registerHeadless: (
    headless: HeadlessGatewayFeature,
  ) => Effect.Effect<Registration, never, Scope.Scope>
}

export type InternalPluginHost = PluginHost & {
  readonly internal: InternalCapabilities
}

export type InternalPluginDefinition = {
  readonly id: string
  readonly internal: true
  readonly effect: (host: InternalPluginHost) => Effect.Effect<void, never, Scope.Scope>
}

export type ProfilePluginEntry = {
  readonly source: "builtin" | "hosted"
  /** Guarded profile plugins cannot be disabled via `-<id>` in OPENBELT_PLUGINS. */
  readonly guarded?: boolean | undefined
  readonly plugin: EffectPluginDefinition | InternalPluginDefinition
}

export type ProfileDefinition = {
  readonly name: "hosted" | "self-hosted"
  readonly plugins: ReadonlyArray<ProfilePluginEntry>
}

export const defineInternal = (
  def: Omit<InternalPluginDefinition, "internal">,
): InternalPluginDefinition => ({ ...def, internal: true })

export const isInternalPlugin = (
  plugin: EffectPluginDefinition | EffectPluginDefinition<unknown> | InternalPluginDefinition,
): plugin is InternalPluginDefinition => "internal" in plugin && plugin.internal
