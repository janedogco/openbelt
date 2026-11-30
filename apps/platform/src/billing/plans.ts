import * as Config from "effect/Config"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import type { WorkspaceId } from "@openbelt/model"
import { sizeOf } from "../lib/files.ts"

const MB = 1024 * 1024

const GB = 1024 * MB

export const Plan = Schema.Literals(["personal", "pro", "enterprise"])

export type Plan = typeof Plan.Type

export const PaidPlan = Schema.Literals(["pro"])

const SubscriptionStatus = Schema.Literals([
  "free",
  "active",
  "trialing",
  "past_due",
  "canceled",
  "unpaid",
  "incomplete",
])

export type SubscriptionStatus = typeof SubscriptionStatus.Type

type PlanSpec = {
  readonly id: Plan
  readonly label: string
  readonly priceMonthly: number | null
  readonly maxWorkspaces: number | null
  readonly maxPeople: number | null
  readonly maxApps: number | null
  readonly maxStorageBytes: number | null
  readonly publicApps: boolean
  readonly connectionAccessControls: boolean
  readonly scim: boolean
}

export const PLANS: Readonly<Record<Plan, PlanSpec>> = {
  personal: {
    id: "personal",
    label: "Personal",
    priceMonthly: 0,
    maxWorkspaces: 1,
    maxPeople: 1,
    maxApps: 100,
    maxStorageBytes: 250 * MB,
    publicApps: false,
    connectionAccessControls: false,
    scim: false,
  },
  pro: {
    id: "pro",
    label: "Pro",
    priceMonthly: 29,
    maxWorkspaces: null,
    maxPeople: 25,
    maxApps: null,
    maxStorageBytes: 10 * GB,
    publicApps: true,
    connectionAccessControls: true,
    scim: true,
  },
  enterprise: {
    id: "enterprise",
    label: "Enterprise",
    priceMonthly: null,
    maxWorkspaces: null,
    maxPeople: null,
    maxApps: null,
    maxStorageBytes: null,
    publicApps: true,
    connectionAccessControls: true,
    scim: true,
  },
}

/** Quiet secondary subtitle for a workspace in switchers (e.g. "Personal", "Pro · 6 people", "Enterprise · 18 people"). */
export const planSubtitle = (plan: Plan, people: number) => {
  if (plan === "personal") return PLANS.personal.label

  const label = PLANS[plan].label

  return people > 0 ? `${label} · ${people} ${people === 1 ? "person" : "people"}` : label
}

/** Why someone who already has a free Personal workspace cannot create or claim another one yet. */
export const freeWorkspaceRefusalMessage = (workspaceName: string, billingUrl: string) =>
  `The Personal plan includes 1 free workspace (${workspaceName}). Upgrade ${workspaceName} to Pro ($29/month) at ${billingUrl} before creating another workspace.`

/** The same refusal on a page whose button is the upgrade, so the words carry no address. */
export const freeWorkspaceRefusalLine = (workspaceName: string) =>
  `The Personal plan includes 1 free workspace (${workspaceName}). Upgrade it to Pro to add another.`

export type BillingConfig =
  | { readonly enabled: false }
  | {
      readonly enabled: true
      readonly secretKey: Redacted.Redacted
      readonly webhookSecret: Option.Option<Redacted.Redacted>
      readonly pricePro: string
      readonly apiBase: string
    }

export const BILLING_CONFIG = Config.all({
  secretKey: Config.Redacted("OPENBELT_STRIPE_SECRET_KEY").pipe(Config.option),
  webhookSecret: Config.Redacted("OPENBELT_STRIPE_WEBHOOK_SECRET").pipe(Config.option),
  pricePro: Config.String("OPENBELT_STRIPE_PRICE_PRO").pipe(Config.withDefault("")),
  apiBase: Config.String("OPENBELT_STRIPE_API_BASE").pipe(
    Config.withDefault("https://api.stripe.com"),
  ),
}).pipe(
  Config.map(({ secretKey, webhookSecret, pricePro, apiBase }): BillingConfig => {
    if (Option.isNone(secretKey) || Redacted.value(secretKey.value).trim() === "")
      return { enabled: false }

    return {
      enabled: true,
      secretKey: secretKey.value,
      webhookSecret:
        Option.isSome(webhookSecret) && Redacted.value(webhookSecret.value).trim() !== ""
          ? webhookSecret
          : Option.none(),
      pricePro: pricePro.trim(),
      apiBase: apiBase.replace(/\/+$/, ""),
    }
  }),
)

export type BillingRecord = {
  readonly plan: Plan
  readonly effectivePlan: Plan
  readonly status: SubscriptionStatus
  readonly stripeCustomerId: string | null
  readonly stripeSubscriptionId: string | null
  readonly currentPeriodEnd: string | null
  readonly updatedAt: string | null
}

type BillingUsage = {
  readonly people: number
  readonly apps: number
  readonly dataBytes: number
  readonly fileBytes: number
  readonly storageBytes: number
}

export type BillingSnapshot = {
  readonly workspaceId: WorkspaceId
  readonly enabled: boolean
  readonly record: BillingRecord
  readonly limits: PlanSpec
  readonly usage: BillingUsage
  readonly priceConfigured: boolean
}

export const decodePlanOption = Schema.decodeUnknownOption(Plan)

export const decodeStatusOption = Schema.decodeUnknownOption(SubscriptionStatus)

export const effectivePlanOf = (plan: Plan, status: SubscriptionStatus): Plan => {
  if (plan === "enterprise") return "enterprise"

  if (status === "active" || status === "trialing" || status === "past_due") return plan

  return "personal"
}

export const nextTierHint = (plan: Plan, feature: "people" | "apps" | "storage") => {
  if (plan === "personal") {
    return Match.value(feature).pipe(
      Match.when("people", () => "Pro ($29/month flat for up to 25 people)"),
      Match.when("apps", () => "Pro ($29/month flat for unlimited apps)"),
      Match.when("storage", () => "Pro ($29/month flat for 10 GB storage)"),
      Match.exhaustive,
    )
  }

  return "Enterprise (email hello@openbelt.com)"
}

export const storageRefusalMessage = (spec: PlanSpec, usedBytes: number) =>
  `This workspace has reached the ${spec.label} plan storage limit (${sizeOf(usedBytes)} of ${sizeOf(spec.maxStorageBytes ?? 0)}). Existing data stays intact; upgrade to ${nextTierHint(spec.id, "storage")} at /admin/billing, or delete unused files or documents.`

export const FREE_RECORD: BillingRecord = {
  plan: "personal",
  effectivePlan: "personal",
  status: "free",
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  currentPeriodEnd: null,
  updatedAt: null,
}
