import * as Schema from "effect/Schema"

export const Theme = Schema.Literals(["system", "light", "dark"])

export type Theme = typeof Theme.Type

export const Plan = Schema.Literals(["personal", "pro", "enterprise"])

export type Plan = typeof Plan.Type

const PLAN_LABELS: Readonly<Record<Plan, string>> = {
  personal: "Personal",
  pro: "Pro",
  enterprise: "Enterprise",
}

/** Quiet secondary subtitle for a workspace in switchers (e.g. "Personal", "Pro · 6 people", "Enterprise · 18 people"). */
export const planSubtitle = (plan: Plan, people: number): string => {
  if (plan === "personal") return PLAN_LABELS.personal

  const label = PLAN_LABELS[plan]

  return people > 0 ? `${label} · ${people} ${people === 1 ? "person" : "people"}` : label
}

export const PaidPlan = Schema.Literals(["pro"])

export type PaidPlan = typeof PaidPlan.Type

/** The person's theme, as the gateway tells an app's page (THEME_HEADER): the page shows it before it paints (reporter.ts). */
export const THEME_HEADER = "x-openbelt-viewer-theme"

/** Whether the person wants this app's pages to reload automatically on deploy ("1" or "0"; default on). */
export const AUTO_UPDATE_HEADER = "x-openbelt-viewer-auto-update"

export const ThemeChange = Schema.Struct({
  theme: Theme,
  action: Schema.Literals(["choose", "import"]),
  form: Schema.String,
})

export type ThemeChange = typeof ThemeChange.Type

/** The changes anyone may make to their own settings. */
export const OWN_ACTIONS = [
  "avatar",
  "avatar/clear",
  "token",
  "token/clear",
  "connect",
  "disconnect",
  "allow",
  "revoke",
  "asks/dismiss",
  "mine/level",
  "mine/tool",
  "mine/tools",
  "mine/ask",
  "mine/unask",
  "tokens/create",
  "tokens/revoke",
  "tokens/change",
  "signins/revoke",
  "signins/change",
  "signins/connection",
  "signins/tool",
  "signins/tools",
  "signins/app",
  "devices/want",
  "devices/forget",
] as const

const OwnAction = Schema.Literals(OWN_ACTIONS)

export type OwnAction = typeof OwnAction.Type

export const isOwnAction = Schema.is(OwnAction)

export const ADMIN_ACTIONS = [
  "people/invite",
  "people/remove",
  "people/role",
  "joining",
  "rename",
  "icon",
  "icon/clear",
  "scim/token",
  "scim/revoke",
  "groups/create",
  "groups/icon",
  "groups/delete",
  "groups/add",
  "groups/remove",
  "people/tokens/revoke",
  "access",
  "access/tool",
  "access/asks/grant",
  "access/asks/close",
  "connections/add",
  "connections/client",
  "connections/icon",
  "connections/icon/clear",
  "connections/remove",
] as const

const AdminAction = Schema.Literals(ADMIN_ACTIONS)

export type AdminAction = typeof AdminAction.Type

export const isAdminAction = Schema.is(AdminAction)

export const SETTINGS_ACTIONS = [...OWN_ACTIONS, ...ADMIN_ACTIONS] as const

export const SettingsAction = Schema.Union([OwnAction, AdminAction])

export type SettingsAction = typeof SettingsAction.Type

/** Where a settings form posts: a change only an admin may make under /admin, anyone's change to their own under /settings. */
export const actionPath = (action: string) =>
  `${isAdminAction(action) ? "/admin" : "/settings"}/${action}`
