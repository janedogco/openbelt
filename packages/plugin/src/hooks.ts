// Typed lifecycle hook event contracts shared by OpenBelt's plugin host and external plugins.
import type { AgentLevel, Json, RunsAs } from "@openbelt/model"
import type * as Effect from "effect/Effect"

export type MailHookResult = {
  readonly sent: boolean
  readonly logged: boolean
  readonly messageId: string | null
  readonly delivered: ReadonlyArray<string>
  readonly queued: ReadonlyArray<string>
  readonly bounced: ReadonlyArray<string>
  readonly error?: string | undefined
}

export type MailSendEvent = {
  readonly kind: "code" | "app"
  readonly to: ReadonlyArray<string>
  readonly subject: string
  readonly text: string
  readonly html?: string | undefined
  readonly replyTo?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly app?: string | undefined
  readonly code?: string | undefined
  readonly where?: string | undefined
  handled: boolean
  result?: MailHookResult | undefined
}

export type SignInBeforeEvent = {
  readonly workspace: string
  readonly workspaceId?: string | undefined
  readonly email: string
  denyReason?: string | undefined
}

export type SignInAfterEvent = {
  readonly workspace: string
  readonly workspaceId?: string | undefined
  readonly email: string
  readonly method: "code" | "oidc" | "link"
}

export type InviteCreatedEvent = {
  readonly workspace: string
  readonly workspaceId?: string | undefined
  readonly email: string
  readonly name: string
  readonly role: string
  readonly invitedBy: string
}

export type WorkspaceCreateBeforeEvent = {
  readonly email: string
  readonly name: string
  denyReason?: string | undefined
}

export type DeployBeforeEvent = {
  readonly workspace: string
  readonly workspaceId: string
  readonly app: string
  readonly env: string
  readonly by: string
  denyReason?: string | undefined
}

export type DeployAfterEvent = {
  readonly workspace: string
  readonly workspaceId: string
  readonly app: string
  readonly version: string
  readonly env: string
  readonly by: string
}

export type FunctionFailedEvent = {
  readonly workspaceId?: string | undefined
  readonly app: string
  readonly fn: string
  readonly env: string
  readonly trigger: string
  readonly kind: string
  readonly error: string
}

export type McpToolBeforeEvent = {
  readonly workspace: string
  readonly workspaceId: string
  readonly user: string
  readonly isAdmin: boolean
  readonly level: AgentLevel
  readonly tool: string
  readonly args: Json
  denyReason?: string | undefined
}

export type McpToolAfterEvent = {
  readonly workspace: string
  readonly workspaceId: string
  readonly user: string
  readonly tool: string
  readonly outcome: "ok" | "error"
  readonly ms: number
  readonly error?: string | undefined
}

export type ConnectionCallBeforeEvent = {
  readonly workspaceId: string
  readonly connection: string
  readonly tool: string
  readonly input: Json
  readonly caller: string
  readonly app?: string | undefined
  readonly runsAs: RunsAs
  denyReason?: string | undefined
}

export type ConnectionCallAfterEvent = {
  readonly workspaceId: string
  readonly connection: string
  readonly tool: string
  readonly caller: string
  readonly app?: string | undefined
  readonly runsAs: string
  readonly outcome: string
  readonly ms: number
  readonly error?: string | undefined
}

export type AppPublishBeforeEvent = {
  readonly workspace: string
  readonly workspaceId: string
  readonly app: string
  readonly by: string
  readonly publicHost: string
  denyReason?: string | undefined
}

export type AppPublishAfterEvent = {
  readonly workspace: string
  readonly workspaceId: string
  readonly app: string
  readonly version: string
  readonly by: string
  readonly publicHost: string
}

export type HookEvents = {
  readonly "mail.send": MailSendEvent
  readonly "signin.before": SignInBeforeEvent
  readonly "signin.after": SignInAfterEvent
  readonly "invite.created": InviteCreatedEvent
  readonly "workspace.create.before": WorkspaceCreateBeforeEvent
  readonly "deploy.before": DeployBeforeEvent
  readonly "deploy.after": DeployAfterEvent
  readonly "function.failed": FunctionFailedEvent
  readonly "mcp.tool.before": McpToolBeforeEvent
  readonly "mcp.tool.after": McpToolAfterEvent
  readonly "connection.call.before": ConnectionCallBeforeEvent
  readonly "connection.call.after": ConnectionCallAfterEvent
  readonly "app.publish.before": AppPublishBeforeEvent
  readonly "app.publish.after": AppPublishAfterEvent
}

export type HookName = keyof HookEvents

export const HOOK_NAMES: ReadonlySet<string> = new Set<HookName>([
  "mail.send",
  "signin.before",
  "signin.after",
  "invite.created",
  "workspace.create.before",
  "deploy.before",
  "deploy.after",
  "function.failed",
  "mcp.tool.before",
  "mcp.tool.after",
  "connection.call.before",
  "connection.call.after",
  "app.publish.before",
  "app.publish.after",
])

export type HookCallback<K extends HookName> = (event: HookEvents[K]) => Effect.Effect<void>

export type HookEntry<K extends HookName = HookName> = {
  readonly pluginId: string
  readonly name: K
  readonly priority: number
  readonly pluginOrder: number
  readonly seq: number
  readonly callback: HookCallback<K>
}
