import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { Refused, type WorkspaceId } from "@openbelt/model"
import type { DurableObjectStorage } from "@openbelt/runtime"
import { exchange, textUpTo } from "../lib/outbound.ts"
import {
  type BillingConfig,
  type BillingRecord,
  decodePlanOption,
  decodeStatusOption,
  effectivePlanOf,
  FREE_RECORD,
  nextTierHint,
  type PaidPlan as PaidPlanSchema,
  type Plan,
  PLANS,
  storageRefusalMessage,
  type SubscriptionStatus,
} from "./plans.ts"
import {
  CheckoutResponse,
  PortalResponse,
  STRIPE_MOST_BYTES,
  STRIPE_TIMEOUT_MS,
  type StripeEventPayload,
  stripeFailureMessage,
  stringAt,
  transitionBilling,
} from "./stripe.ts"

export {
  BILLING_CONFIG,
  freeWorkspaceRefusalLine,
  freeWorkspaceRefusalMessage,
  PaidPlan,
  Plan,
  PLANS,
  planSubtitle,
} from "./plans.ts"

export type { BillingConfig, BillingSnapshot } from "./plans.ts"

export {
  createNewWorkspaceCheckout,
  newWorkspaceFromEvent,
  type StripeEventPayload,
  verifyStripeWebhook,
  workspaceIdFromEvent,
} from "./stripe.ts"

type PaidPlan = typeof PaidPlanSchema.Type

type BillingRow = {
  plan: string
  status: string
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  current_period_end: string | null
  updated_at: string
}

export const openBilling = Effect.fn("Billing.open")(function* (
  storage: DurableObjectStorage,
  config: BillingConfig,
) {
  const { sql } = storage

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS workspace_billing (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    plan TEXT NOT NULL DEFAULT 'personal',
    status TEXT NOT NULL DEFAULT 'free',
    stripe_customer_id TEXT,
    stripe_subscription_id TEXT,
    current_period_end TEXT,
    updated_at TEXT NOT NULL)`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS stripe_events (
    event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    received_at TEXT NOT NULL)`)

  const readRecord = Effect.fnUntraced(function* () {
    const [row] = yield* (yield* sql.exec<BillingRow>(
      "SELECT plan, status, stripe_customer_id, stripe_subscription_id, current_period_end, updated_at FROM workspace_billing WHERE id = 1",
    )).toArray()

    if (row === undefined) return FREE_RECORD

    const plan = Option.getOrElse(decodePlanOption(row.plan), () => "personal" as const)
    const status = Option.getOrElse(decodeStatusOption(row.status), () => "free" as const)

    return {
      plan,
      effectivePlan: effectivePlanOf(plan, status),
      status,
      stripeCustomerId: row.stripe_customer_id,
      stripeSubscriptionId: row.stripe_subscription_id,
      currentPeriodEnd: row.current_period_end,
      updatedAt: row.updated_at,
    } satisfies BillingRecord
  })

  const writeRecord = Effect.fnUntraced(function* (next: {
    readonly plan: Plan
    readonly status: SubscriptionStatus
    readonly stripeCustomerId: string | null
    readonly stripeSubscriptionId: string | null
    readonly currentPeriodEnd: string | null
  }) {
    const now = new Date().toISOString()

    yield* sql.exec(
      `INSERT INTO workspace_billing (id, plan, status, stripe_customer_id, stripe_subscription_id, current_period_end, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         plan = excluded.plan,
         status = excluded.status,
         stripe_customer_id = excluded.stripe_customer_id,
         stripe_subscription_id = excluded.stripe_subscription_id,
         current_period_end = excluded.current_period_end,
         updated_at = excluded.updated_at`,
      next.plan,
      next.status,
      next.stripeCustomerId,
      next.stripeSubscriptionId,
      next.currentPeriodEnd,
      now,
    )
  })

  const limits = Effect.fnUntraced(function* () {
    if (!config.enabled) return PLANS.enterprise

    const current = yield* readRecord()

    return PLANS[current.effectivePlan]
  })

  const planFromPriceId = (priceId: string | undefined): Plan | undefined => {
    if (!config.enabled || priceId === undefined || priceId === "") return undefined

    if (config.pricePro !== "" && priceId === config.pricePro) return "pro"

    return undefined
  }

  const planFromEvent = (event: StripeEventPayload, fallback: Plan): Plan => {
    const obj = event.data.object
    const itemPrice = obj.items?.data[0]?.price?.id ?? obj.lines?.data[0]?.price?.id
    const byPrice = planFromPriceId(itemPrice)

    if (byPrice !== undefined) return byPrice

    const metaPlan =
      stringAt(obj.metadata, "plan") ??
      stringAt(obj.subscription_details?.metadata, "plan") ??
      stringAt(obj.parent?.subscription_details?.metadata, "plan")

    if (metaPlan !== undefined) {
      const parsed = decodePlanOption(metaPlan)

      if (Option.isSome(parsed)) return parsed.value
    }

    return fallback
  }

  const checkPeopleLimit = Effect.fnUntraced(function* (activeCount: number) {
    if (!config.enabled) return

    const spec = yield* limits()

    if (spec.maxPeople !== null && activeCount >= spec.maxPeople) {
      const next = nextTierHint(spec.id, "people")
      const people = spec.maxPeople === 1 ? "1 person" : `${spec.maxPeople} people`

      yield* new Refused({
        message: `This workspace has reached the ${spec.label} plan limit of ${people}. Upgrade to ${next} at /admin/billing.`,
        said: `This workspace is at the ${spec.label} limit (${people}). Upgrade at /admin/billing.`,
      })
    }
  })

  const checkAppLimit = Effect.fnUntraced(function* (appCount: number) {
    if (!config.enabled) return

    const spec = yield* limits()

    if (spec.maxApps !== null && appCount >= spec.maxApps) {
      const next = nextTierHint(spec.id, "apps")

      yield* new Refused({
        message: `This workspace has reached the ${spec.label} plan limit of ${spec.maxApps} apps. Existing apps keep working; upgrade to ${next} at /admin/billing, or delete an unused app.`,
        said: `This workspace is at the ${spec.label} limit (${spec.maxApps} apps). Upgrade at /admin/billing.`,
      })
    }
  })

  const checkConnectionAccessControls = Effect.fnUntraced(function* () {
    if (!config.enabled) return

    const spec = yield* limits()

    if (!spec.connectionAccessControls) {
      yield* new Refused({
        message:
          "Per-connection group and person access controls require the Pro plan ($29/month flat) or higher. Upgrade at /admin/billing.",
        said: "Per-connection group and person access controls require Pro. Upgrade at /admin/billing.",
      })
    }
  })

  const checkScim = Effect.fnUntraced(function* () {
    if (!config.enabled) return

    const spec = yield* limits()

    if (!spec.scim) {
      yield* new Refused({
        message:
          "Directory sync (SCIM) requires the Pro plan ($29/month flat) or higher. Upgrade at /admin/billing.",
        said: "Directory sync (SCIM) requires Pro. Upgrade at /admin/billing.",
      })
    }
  })

  /** Whether the workspace's apps may be public (openbelt.json "public" on the public host): Pro and up, or billing off. */
  const publicApps = Effect.fnUntraced(function* () {
    return (yield* limits()).publicApps
  })

  /** An operator's hand-set plan (/_ops/billing-plan): Enterprise for a workspace billed outside Stripe, or Personal or Pro. */
  const setPlan = Effect.fnUntraced(function* (plan: Plan) {
    const current = yield* readRecord()

    yield* writeRecord({
      plan,
      status: plan === "personal" ? "free" : "active",
      stripeCustomerId: current.stripeCustomerId,
      stripeSubscriptionId: current.stripeSubscriptionId,
      currentPeriodEnd: current.currentPeriodEnd,
    })

    return yield* readRecord()
  })

  const storageCap = Effect.fnUntraced(function* (operatorLimit: number) {
    if (!config.enabled)
      return {
        limit: operatorLimit,
        fromPlan: false as const,
        spec: PLANS.enterprise,
      }

    const spec = yield* limits()

    if (spec.maxStorageBytes === null)
      return {
        limit: operatorLimit,
        fromPlan: false as const,
        spec,
      }

    if (operatorLimit > 0 && operatorLimit < spec.maxStorageBytes)
      return {
        limit: operatorLimit,
        fromPlan: false as const,
        spec,
      }

    return {
      limit: spec.maxStorageBytes,
      fromPlan: true as const,
      spec,
    }
  })

  const createCheckout = Effect.fn("Billing.createCheckout")(function* (
    workspaceId: WorkspaceId,
    plan: PaidPlan,
    callerEmail: string,
    origin: string,
  ) {
    if (!config.enabled)
      return yield* new Refused({
        message:
          "Billing is disabled on this OpenBelt server (OPENBELT_STRIPE_SECRET_KEY is not set): all features are unlocked.",
        said: "Billing is not enabled on this server.",
      })

    const price = config.pricePro

    if (price === "")
      return yield* new Refused({
        message: `Stripe price ID for ${PLANS[plan].label} is not configured (set OPENBELT_STRIPE_PRICE_PRO).`,
        said: `${PLANS[plan].label} billing is not configured on this server yet.`,
      })

    const current = yield* readRecord()
    const params = new URLSearchParams()

    params.set("mode", "subscription")
    params.set("line_items[0][price]", price)
    params.set("line_items[0][quantity]", "1")
    params.set("success_url", `${origin}/admin/billing?checkout=success`)
    params.set("cancel_url", `${origin}/admin/billing?checkout=cancel`)
    params.set("client_reference_id", workspaceId)
    params.set("metadata[workspaceId]", workspaceId)
    params.set("metadata[plan]", plan)
    params.set("subscription_data[metadata][workspaceId]", workspaceId)
    params.set("subscription_data[metadata][plan]", plan)

    if (current.stripeCustomerId !== null) params.set("customer", current.stripeCustomerId)
    else params.set("customer_email", callerEmail)

    const result = yield* exchange(
      {
        kind: "billing",
        method: "POST",
        url: `${config.apiBase}/v1/checkout/sessions`,
        headers: {
          authorization: `Bearer ${Redacted.value(config.secretKey)}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: params.toString(),
        timeoutMs: STRIPE_TIMEOUT_MS,
      },
      (answer) =>
        Effect.map(textUpTo(answer, STRIPE_MOST_BYTES), (text) => ({
          status: answer.status,
          text: text ?? "",
        })),
    ).pipe(
      Effect.mapError(
        (err) =>
          new Refused({
            message: `Could not reach Stripe to start checkout (${err.detail}). Try again shortly.`,
            said: "Could not reach Stripe right now. Try again.",
          }),
      ),
    )

    if (result.status < 200 || result.status >= 300)
      return yield* new Refused({
        message: stripeFailureMessage(result.status, result.text),
        said: stripeFailureMessage(result.status, result.text),
      })

    const decoded = CheckoutResponse(result.text)

    if (Option.isNone(decoded))
      return yield* new Refused({
        message: "Stripe returned a checkout response without a redirect URL.",
        said: "Stripe returned an unexpected response. Try again.",
      })

    return { id: decoded.value.id, url: decoded.value.url }
  })

  const createPortal = Effect.fn("Billing.createPortal")(function* (origin: string) {
    if (!config.enabled)
      return yield* new Refused({
        message:
          "Billing is disabled on this OpenBelt server (OPENBELT_STRIPE_SECRET_KEY is not set): all features are unlocked.",
        said: "Billing is not enabled on this server.",
      })

    const current = yield* readRecord()

    if (current.stripeCustomerId === null)
      return yield* new Refused({
        message:
          "This workspace does not have a Stripe billing record yet. Choose Pro on /admin/billing first.",
        said: "No Stripe billing record yet. Choose Pro first.",
      })

    const params = new URLSearchParams()

    params.set("customer", current.stripeCustomerId)
    params.set("return_url", `${origin}/admin/billing`)

    const result = yield* exchange(
      {
        kind: "billing",
        method: "POST",
        url: `${config.apiBase}/v1/billing_portal/sessions`,
        headers: {
          authorization: `Bearer ${Redacted.value(config.secretKey)}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: params.toString(),
        timeoutMs: STRIPE_TIMEOUT_MS,
      },
      (answer) =>
        Effect.map(textUpTo(answer, STRIPE_MOST_BYTES), (text) => ({
          status: answer.status,
          text: text ?? "",
        })),
    ).pipe(
      Effect.mapError(
        (err) =>
          new Refused({
            message: `Could not reach Stripe to open the billing portal (${err.detail}). Try again shortly.`,
            said: "Could not reach Stripe right now. Try again.",
          }),
      ),
    )

    if (result.status < 200 || result.status >= 300)
      return yield* new Refused({
        message: stripeFailureMessage(result.status, result.text),
        said: stripeFailureMessage(result.status, result.text),
      })

    const decoded = PortalResponse(result.text)

    if (Option.isNone(decoded))
      return yield* new Refused({
        message: "Stripe returned a billing portal response without a redirect URL.",
        said: "Stripe returned an unexpected response. Try again.",
      })

    return { url: decoded.value.url }
  })

  const applyEvent = Effect.fn("Billing.applyEvent")(function* (event: StripeEventPayload) {
    return yield* storage.transaction(
      Effect.gen(function* () {
        const [seen] = yield* (yield* sql.exec<{ event_id: string }>(
          "SELECT event_id FROM stripe_events WHERE event_id = ?",
          event.id,
        )).toArray()

        if (seen !== undefined)
          return {
            duplicate: true as const,
            handled: true as const,
            record: yield* readRecord(),
          }

        yield* sql.exec(
          "INSERT INTO stripe_events (event_id, event_type, received_at) VALUES (?, ?, ?)",
          event.id,
          event.type,
          new Date().toISOString(),
        )

        const current = yield* readRecord()
        const { handled, next } = transitionBilling(current, event, planFromEvent)

        if (next !== null) yield* writeRecord(next)

        return {
          duplicate: false as const,
          handled,
          record: yield* readRecord(),
        }
      }),
    )
  })

  return {
    enabled: config.enabled,
    priceConfigured: config.enabled && config.pricePro !== "",
    record: readRecord,
    limits,
    checkPeopleLimit,
    checkAppLimit,
    checkConnectionAccessControls,
    checkScim,
    publicApps,
    setPlan,
    storageCap,
    storageRefusalMessage,
    createCheckout,
    createPortal,
    applyEvent,
  }
})
