import * as Schema from "effect/Schema"
import { PaidPlan } from "../settings.ts"
import { defineOperation } from "./spec.ts"

export const WORKSPACE_OPERATIONS = {
  workspace_joining_set: defineOperation({
    name: "workspace_joining_set",
    description:
      "Set whether the workspace accepts anyone who can sign in or only invited people. Workspace admin only.",
    usage: "workspace joining <joining>",
    route: "workspace/joining",
    method: "POST",
    parameters: { joining: Schema.Literals(["open", "invite"]) },
    admin: true,
  }),
  workspace_embed_get: defineOperation({
    name: "workspace_embed_get",
    description:
      "List the workspace apps allowed to embed other workspace apps in a frame. Workspace admin only.",
    usage: "workspace embed get",
    route: "workspace/embed",
    method: "GET",
    parameters: {},
    admin: true,
    readonly: true,
  }),
  workspace_embed_set: defineOperation({
    name: "workspace_embed_set",
    description:
      "Set which of the workspace's apps may embed its other apps in a frame (an app builder showing the app it builds, live or in a preview environment). Every other app stays unframeable, so no app can lay another under a fake button. [] for none, the default. Workspace admin only.",
    usage: "workspace embed <apps>",
    route: "workspace/embed",
    method: "POST",
    parameters: { apps: Schema.Array(Schema.String) },
    admin: true,
  }),
  workspace_rename: defineOperation({
    name: "workspace_rename",
    description:
      "Rename the workspace and its hosts. Existing names and tokens keep working; a trial must be claimed first. Workspace admin only.",
    usage: "workspace rename <to>",
    route: "workspace/rename",
    method: "POST",
    parameters: { to: Schema.String },
    admin: true,
  }),
  workspace_icon_set: defineOperation({
    name: "workspace_icon_set",
    description:
      "Set the workspace's icon, shown beside its name in the top bar, from a base64 image, at most 64 KB. type is its image MIME type. Workspace admin only.",
    usage: "workspace icon set",
    route: "workspace/icon",
    method: "POST",
    parameters: { type: Schema.String, base64: Schema.String },
    admin: true,
  }),
  workspace_icon_clear: defineOperation({
    name: "workspace_icon_clear",
    description:
      "Remove the workspace's icon: its first letter shows instead. Workspace admin only.",
    usage: "workspace icon clear",
    route: "workspace/icon/clear",
    method: "POST",
    parameters: {},
    admin: true,
  }),
  workspace_billing: defineOperation({
    name: "workspace_billing",
    description:
      "Inspect the workspace's billing plan, status, plan limits, and current usage. Workspace admin only.",
    usage: "workspace billing",
    route: "workspace/billing",
    method: "GET",
    parameters: {},
    admin: true,
    readonly: true,
  }),
  workspace_billing_checkout: defineOperation({
    name: "workspace_billing_checkout",
    description:
      "Start a Stripe checkout session to upgrade the workspace to a paid plan. Returns the checkout session id and URL. Workspace admin only.",
    usage: "workspace billing checkout <plan>",
    route: "workspace/billing/checkout",
    method: "POST",
    parameters: { plan: PaidPlan },
    admin: true,
  }),
  workspace_billing_portal: defineOperation({
    name: "workspace_billing_portal",
    description:
      "Create a Stripe billing portal session URL to manage the workspace's subscription and payment method. Workspace admin only.",
    usage: "workspace billing portal",
    route: "workspace/billing/portal",
    method: "POST",
    parameters: {},
    admin: true,
  }),
  workspace_create: defineOperation({
    name: "workspace_create",
    description:
      "Create a new workspace with you as its first admin, invite-only. Returns its URLs and an API token acting as you there, once; this connection stays on the current workspace. Use the token for the new workspace's mcp_url.",
    usage: "workspace create <name>",
    route: "workspaces/create",
    method: "POST",
    parameters: { name: Schema.String },
    emailSignIn: true,
  }),
  workspace_join_requests: defineOperation({
    name: "workspace_join_requests",
    description:
      "List people waiting to join this workspace. Use people_invite to admit one. Workspace admin only.",
    usage: "workspace requests",
    route: "workspace/join-requests",
    method: "GET",
    parameters: {},
    admin: true,
    readonly: true,
  }),
  workspace_activity: defineOperation({
    name: "workspace_activity",
    description:
      "Inspect recent platform-tool and connection-tool activity, filtered by person, app, tool, connection, or outcome. Workspace admin only.",
    usage: "workspace activity",
    route: "workspace/activity",
    method: "POST",
    parameters: {
      connection: Schema.optionalKey(Schema.String),
      tool: Schema.optionalKey(Schema.String),
      person: Schema.optionalKey(Schema.String),
      app: Schema.optionalKey(Schema.String),
      outcome: Schema.optionalKey(Schema.String),
      limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
    },
    admin: true,
    readonly: true,
  }),
} as const
