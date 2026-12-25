// Public Effect v4 PluginHost types and `define` helper for OpenBelt platform plugins.
import type { AgentApps, AgentLevel, Json, Refused } from "@openbelt/model"
import type * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import type {
  AiProviderPlugin,
  AuditSink,
  CatalogFeedPlugin,
  CdnPurgerPlugin,
  ConnectionProtocolAdapter,
  ContentClassifierPlugin,
  FrontDoorPlugin,
  MailTransportPlugin,
  NotificationTransportPlugin,
  OidcProviderPlugin,
  PluginAppCapability,
  PluginFileStoreFactory,
  PluginWorkspaceAccess,
  PluginWorkspaceStorage,
  StarterCatalogPlugin,
  TelemetryRecordSink,
} from "./contracts.ts"
import type { HookCallback, HookName } from "./hooks.ts"
import type { PluginConfigSchema } from "./schema.ts"

/** Current OpenBelt plugin host ABI version checked before loading plugins that declare `apiVersion`. */
export const PLUGIN_API_VERSION = 1

export type Registration = {
  readonly dispose: Effect.Effect<void>
}

export type PriorityOptions = {
  readonly priority?: number | undefined
}

export type PluginRouteContext = {
  readonly method: string
  readonly path: string
  readonly params: Readonly<Record<string, string>>
  readonly url: URL
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly bodyText: () => Effect.Effect<string>
  readonly workspace?: { readonly id: string; readonly name: string } | undefined
  readonly viewer?: { readonly email: string; readonly name: string } | undefined
  readonly trace: string
}

export type PluginRouteBody = string | Uint8Array | ReadableStream<Uint8Array>

export type PluginRouteResponse = {
  readonly status?: number | undefined
  readonly contentType?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body: PluginRouteBody
}

export type PluginRoute = {
  readonly host: "base" | "workspace"
  readonly method?: "GET" | "HEAD" | "POST" | "PUT" | "DELETE" | "*" | undefined
  /** Exact path (`/foo`), parameterized path (`/items/:id`), or prefix wildcard (`/proxy/*`). */
  readonly path: string
  readonly handle: (ctx: PluginRouteContext) => Effect.Effect<PluginRouteResponse | undefined>
}

export type PluginMcpToolContext = {
  readonly workspaceId: string
  readonly workspaceName: string
  readonly user: string
  readonly isAdmin: boolean
  readonly level: AgentLevel
  readonly apps: AgentApps
  readonly trace: string
  readonly storage: PluginWorkspaceStorage
  readonly workspace: PluginWorkspaceAccess
}

export type PluginMcpTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: {
    readonly type: "object"
    readonly properties?: Readonly<Record<string, Json>> | undefined
    readonly required?: ReadonlyArray<string> | undefined
  }
  readonly adminOnly?: boolean | undefined
  readonly level?: AgentLevel | undefined
  /** When true, calls do not count against OPENBELT_RATE_WRITES_PER_MINUTE and advertise readOnlyHint. */
  readonly readonly?: boolean | undefined
  readonly handle: (
    args: Readonly<Record<string, Json>>,
    ctx: PluginMcpToolContext,
  ) => Effect.Effect<Json, Refused>
}

export type PluginMcpPromptArgument = {
  readonly name: string
  readonly description?: string | undefined
  readonly required?: boolean | undefined
}

export type PluginMcpPromptMessage = {
  readonly role: "user" | "assistant"
  readonly text: string
}

export type PluginMcpPrompt = {
  readonly name: string
  readonly description: string
  readonly arguments?: ReadonlyArray<PluginMcpPromptArgument> | undefined
  readonly adminOnly?: boolean | undefined
  readonly level?: AgentLevel | undefined
  readonly render: (
    args: Readonly<Record<string, string>>,
    ctx: PluginMcpToolContext,
  ) => Effect.Effect<ReadonlyArray<PluginMcpPromptMessage>, Refused>
}

export type BootCheck = () => Effect.Effect<void, string>

export type PluginMcpGuideFragment = {
  readonly id: string
  readonly text: string
  readonly priority?: number | undefined
}

export type PluginUiBanner = {
  readonly title: string
  readonly body: string
  readonly tone?: "info" | "warn" | undefined
  readonly href?: string | undefined
  readonly linkLabel?: string | undefined
}

export type PluginUiFooterNote = {
  readonly text: string
  readonly href?: string | undefined
  readonly linkLabel?: string | undefined
}

export type PluginUiSlot =
  | {
      readonly slot: "workspace-banner"
      readonly id: string
      readonly render: (ctx: {
        readonly workspaceId: string
        readonly workspaceName: string
        readonly viewerEmail?: string | undefined
      }) => PluginUiBanner | null
    }
  | {
      readonly slot: "signin-footer"
      readonly id: string
      readonly render: (ctx: { readonly workspace: string }) => PluginUiFooterNote | null
    }

const SETTINGS_SLUG_PATTERN = /^[a-z](?:[a-z0-9]|-[a-z0-9]){0,31}$/

export const RESERVED_SETTINGS_SLUGS: ReadonlySet<string> = new Set([
  // Built-in settings pages, nav sections, and hosted slots (/settings/*, /admin/*)
  "account",
  "access",
  "agents",
  "ai",
  "appearance",
  "automations",
  "billing",
  "connections",
  "devices",
  "events",
  "groups",
  "people",
  "push",
  "requests",
  "scim",
  "studio",
  "sync",
  "view-as",
  "workspace",
  // Built-in SettingsAction first segments (OwnAction + AdminAction)
  "allow",
  "asks",
  "avatar",
  "connect",
  "disconnect",
  "icon",
  "joining",
  "mine",
  "rename",
  "revoke",
  "signins",
  "token",
  "tokens",
])

export const isValidSettingsSlug = (slug: string): boolean =>
  SETTINGS_SLUG_PATTERN.test(slug) && !RESERVED_SETTINGS_SLUGS.has(slug)

export type PluginSettingsField = {
  readonly name: string
  readonly label: string
  readonly value?: string | undefined
  readonly placeholder?: string | undefined
  readonly kind?: "text" | "checkbox" | undefined
  readonly checked?: boolean | undefined
}

export type PluginSettingsSection = {
  readonly title: string
  readonly description?: string | undefined
  readonly items?: ReadonlyArray<{ readonly label: string; readonly value: string }> | undefined
  readonly form?:
    | {
        readonly action: string
        readonly submitLabel: string
        readonly fields?: ReadonlyArray<PluginSettingsField> | undefined
      }
    | undefined
}

export type PluginSettingsPageView = {
  readonly title: string
  readonly subtitle?: string | undefined
  readonly sections: ReadonlyArray<PluginSettingsSection>
}

export type PluginSettingsPageContext = {
  readonly workspaceId: string
  readonly workspaceName: string
  readonly viewerEmail: string
  readonly isAdmin: boolean
  readonly trace: string
  readonly storage: PluginWorkspaceStorage
}

export type PluginSettingsActionResult = {
  readonly ok: boolean
  readonly message: string
}

export type PluginSettingsPage = {
  readonly slug: string
  readonly name: string
  readonly glyph?: "creditCard" | "shield" | "settings" | undefined
  readonly adminOnly?: boolean | undefined
  readonly render: (ctx: PluginSettingsPageContext) => Effect.Effect<PluginSettingsPageView>
  readonly handleAction?:
    | ((
        action: string,
        fields: Readonly<Record<string, string>>,
        ctx: PluginSettingsPageContext,
      ) => Effect.Effect<PluginSettingsActionResult>)
    | undefined
}

export type PluginHost<Config = Json | undefined> = {
  readonly pluginId: string
  readonly config: Config
  readonly routes: {
    readonly register: (route: PluginRoute) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly mcp: {
    readonly registerTool: (tool: PluginMcpTool) => Effect.Effect<Registration, never, Scope.Scope>
    readonly registerPrompt: (
      prompt: PluginMcpPrompt,
    ) => Effect.Effect<Registration, never, Scope.Scope>
    readonly registerGuideFragment: (
      fragment: PluginMcpGuideFragment,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly ui: {
    readonly registerSlot: (slot: PluginUiSlot) => Effect.Effect<Registration, never, Scope.Scope>
    readonly registerSettingsPage: (
      page: PluginSettingsPage,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly lifecycle: {
    readonly registerBootCheck: (
      check: BootCheck,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly hooks: {
    readonly on: <K extends HookName>(
      name: K,
      callback: HookCallback<K>,
      options?: { readonly priority?: number },
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly mail: {
    readonly registerTransport: (
      transport: MailTransportPlugin,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly push: {
    readonly registerTransport: (
      transport: NotificationTransportPlugin,
      options?: PriorityOptions,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly ai: {
    readonly registerProvider: (
      provider: AiProviderPlugin,
    ) => Effect.Effect<Registration, never, Scope.Scope>
    readonly registerClassifier: (
      classifier: ContentClassifierPlugin,
      options?: PriorityOptions,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly auth: {
    readonly registerOidcProvider: (
      provider: OidcProviderPlugin,
    ) => Effect.Effect<Registration, never, Scope.Scope>
    readonly registerFrontDoor: (
      frontDoor: FrontDoorPlugin,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly starters: {
    readonly registerCatalog: (
      catalog: StarterCatalogPlugin,
      options?: PriorityOptions,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly catalog: {
    readonly registerFeed: (
      feed: CatalogFeedPlugin,
      options?: PriorityOptions,
    ) => Effect.Effect<Registration, never, Scope.Scope>
    readonly registerProtocol: (
      adapter: ConnectionProtocolAdapter,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly cdn: {
    readonly registerPurger: (
      purger: CdnPurgerPlugin,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly telemetry: {
    readonly registerSink: (
      sink: TelemetryRecordSink,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly audit: {
    readonly registerSink: (sink: AuditSink) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly files: {
    readonly registerStore: (
      scheme: string,
      factory: PluginFileStoreFactory,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly app: {
    readonly registerCapability: (
      capability: PluginAppCapability,
    ) => Effect.Effect<Registration, never, Scope.Scope>
  }
  readonly storageFor: (workspaceId: string) => PluginWorkspaceStorage
  readonly log: (level: "info" | "warn" | "error", message: string) => Effect.Effect<void>
}

export type PluginManifestFields<Config = Json | undefined> = {
  readonly version?: string | undefined
  readonly apiVersion?: number | undefined
  readonly configSchema?: PluginConfigSchema<Config> | undefined
}

export type EffectPluginDefinition<Config = Json | undefined> = PluginManifestFields<Config> & {
  readonly id: string
  readonly effect: (host: PluginHost<Config>) => Effect.Effect<void, never, Scope.Scope>
}

export function define(def: EffectPluginDefinition): EffectPluginDefinition
export function define<Config>(
  def: EffectPluginDefinition<Config> & { readonly configSchema: PluginConfigSchema<Config> },
): EffectPluginDefinition<Config>
export function define<Config = Json | undefined>(
  def: EffectPluginDefinition<Config>,
): EffectPluginDefinition<Config> {
  return def
}
