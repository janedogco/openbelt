import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import type { Plan, Refused, Viewer, Workspace, WorkspaceId } from "@openbelt/model"

export const ARCHIVED_TAB = "/?tab=archived"

export type ArchivedDraft = {
  readonly app: string
  readonly title: string | null
  readonly color: string
  readonly archivedAt: string
}

export type StudioArchivedSession = {
  readonly app: string
  readonly title: string | null
  readonly color: string | null
  readonly preview: string
  readonly updatedAt: number
  readonly archivedAt: number
}

export const STUDIO_MCP_TOOL_NAMES = [
  "studio_sessions",
  "studio_status",
  "studio_build",
  "studio_say",
  "studio_stop",
  "studio_save",
  "studio_discard",
  "studio_archive",
  "studio_restore",
  "studio_delete",
] as const

export type StudioMcpToolName = (typeof STUDIO_MCP_TOOL_NAMES)[number]

export type StudioConfig =
  | { readonly mode: "off" }
  | { readonly mode: "on" }
  | { readonly mode: "allowlist"; readonly workspaces: ReadonlySet<string> }

export type StudioWorkspaceChoice = {
  readonly name: string
  readonly href: string
  readonly current: boolean
  readonly plan?: Plan | undefined
}

export type StudioGatewayDeps = {
  readonly viewerOf: (
    inPreview: boolean,
    onHost: string,
  ) => Effect.Effect<
    {
      readonly viewer: Viewer | null
      readonly checked: boolean
      readonly session: string | null
    },
    never,
    HttpServerRequest
  >
  readonly admit: (
    workspace: Workspace,
    who: { readonly viewer: Viewer | null; readonly checked: boolean },
    asJson: boolean,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined>
  readonly formToken: (email: string, host: string) => Effect.Effect<string>
  readonly workspacesForMenu: (
    workspace: Workspace,
    url: URL,
    viewer: Viewer | null,
  ) => Effect.Effect<ReadonlyArray<StudioWorkspaceChoice>>
  readonly workspacePicker: (workspace: Workspace, url: URL) => string
  readonly keylessAiFallback: boolean
}

export type StudioGatewayHandle = {
  readonly routeStudio: (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, Refused, HttpServerRequest>
  readonly routeDesktopRunner: (
    workspace: Workspace,
    url: URL,
    path: string,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
}

export type StudioFeature = {
  readonly enabledFor: (config: StudioConfig, workspaceName: string) => boolean
  readonly anyEnabled: (config: StudioConfig) => boolean
  readonly resolveDraftPreview: (
    workspaceId: WorkspaceId,
    personId: string,
    appName: string,
  ) => Effect.Effect<string | null>
  readonly archivedFor: (
    workspaceId: WorkspaceId,
    viewerEmail: string,
  ) => Effect.Effect<ReadonlyArray<StudioArchivedSession>>
  readonly runnerConnected: (
    workspaceId: WorkspaceId,
    viewerEmail: string,
  ) => Effect.Effect<boolean>
  readonly openGateway: (deps: StudioGatewayDeps) => Effect.Effect<StudioGatewayHandle>
}

export const NOOP_STUDIO_FEATURE: StudioFeature = {
  enabledFor: () => false,
  anyEnabled: () => false,
  resolveDraftPreview: () => Effect.succeed(null),
  archivedFor: () => Effect.succeed([]),
  runnerConnected: () => Effect.succeed(false),
  openGateway: () =>
    Effect.succeed({
      routeStudio: () => Effect.succeed(undefined),
      routeDesktopRunner: () => Effect.succeed(undefined),
    }),
}
