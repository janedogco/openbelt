import * as Schema from "effect/Schema"
import { DeviceTarget, StoredView } from "../apps.ts"
import { AppName } from "../ids.ts"
import { defineOperation } from "./spec.ts"

export const APP_OPERATIONS = {
  app_collection: defineOperation({
    name: "app_collection",
    description:
      "Put an app in one of your collections on Apps, or take it out, by the collection's name. Adding makes the collection if you have none by that name. Collections are yours alone and never change who can open an app.",
    usage: "app collection <app> <collection> <added>",
    route: "me/app-collections",
    method: "POST",
    parameters: {
      app: AppName,
      collection: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)).annotate({
        description: 'The collection\'s name, e.g. "Games"',
      }),
      added: Schema.Boolean.annotate({ description: "true puts the app in, false takes it out" }),
    },
  }),
  app_device: defineOperation({
    name: "app_device",
    description:
      "Save or remove an app in your workspace device lists. target: widget (iPhone), mac, or menubar. This changes your personal choices, not native installations or stars.",
    usage: "app device <app> <target> <added>",
    route: "me/device-apps",
    method: "POST",
    parameters: { app: AppName, target: DeviceTarget, added: Schema.Boolean },
  }),
  app_visibility: defineOperation({
    name: "app_visibility",
    description:
      "Set who in the workspace can view an app: private (owner and workspace admins only) or workspace (every member). App owner or workspace admin only.",
    usage: "app visibility <app> <view>",
    route: "me/apps/<app>/visibility",
    method: "POST",
    parameters: {
      app: Schema.String,
      view: StoredView,
      keep_public: Schema.optionalKey(Schema.Boolean).annotate({
        description:
          'With view "workspace": leave a public link up. Otherwise it is taken down, whichever view is set',
      }),
    },
  }),
  app_trash: defineOperation({
    name: "app_trash",
    description:
      "List recently deleted apps in Trash (kept for 30 days before permanent deletion) that you can restore with app_restore or permanently purge with app_purge.",
    usage: "app trash",
    route: "me/trash",
    method: "GET",
    readonly: true,
    parameters: {},
  }),
  app_restore: defineOperation({
    name: "app_restore",
    description:
      "Restore a recently deleted app from Trash (within 30 days of deletion), bringing back its URL, versions, data, files, and schedules. App owner or workspace admin only.",
    usage: "app restore <app>",
    route: "me/trash/restore",
    method: "POST",
    parameters: { app: Schema.String, as: Schema.optionalKey(AppName) },
  }),
  app_purge: defineOperation({
    name: "app_purge",
    description:
      "Permanently delete an app currently in Trash right away instead of waiting 30 days. App owner or workspace admin only; confirm must match app.",
    usage: "app purge <app>",
    route: "me/trash/purge",
    method: "POST",
    parameters: { app: Schema.String, confirm: Schema.String },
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
