import * as Schema from "effect/Schema"
import { StoredView } from "../apps.ts"
import { defineOperation } from "./spec.ts"

export const APP_OPERATIONS = {
  app_visibility: defineOperation({
    name: "app_visibility",
    description:
      "Set who in the workspace can view an app: private (owner and workspace admins only) or workspace (every member). App owner or workspace admin only.",
    usage: "app visibility <app> <view>",
    route: "me/apps/<app>/visibility",
    method: "POST",
    parameters: { app: Schema.String, view: StoredView },
  }),
  owner_schedule_status: defineOperation({
    name: "owner_schedule_status",
    description:
      "Inspect an app's owner-authorized schedules (active grants, whether approval is needed, and the browser approval URL). Enabling a grant is browser-only.",
    usage: "app owner-schedules <app>",
    route: "me/apps/<app>/owner-schedules",
    method: "GET",
    readonly: true,
    parameters: { app: Schema.String },
  }),
  owner_schedule_revoke: defineOperation({
    name: "owner_schedule_revoke",
    description:
      "Revoke an active owner-authorized personal schedule grant so it stops running with the owner's personal tokens. App owner or workspace admin only; re-enabling requires the owner's browser.",
    usage: "app owner-schedule-revoke <app> <fn>",
    route: "me/apps/<app>/owner-schedules/<fn>/revoke",
    method: "POST",
    parameters: { app: Schema.String, fn: Schema.String },
  }),
} as const
