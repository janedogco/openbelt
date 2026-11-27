import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { sizeOf } from "./files.ts"
import { Refused, WorkspaceId, WorkspaceName } from "./model.ts"
import { exchange, textUpTo } from "./outbound.ts"
import type { DurableObjectStorage } from "./runtime/index.ts"

const STRIPE_TIMEOUT_MS = 10_000

const STRIPE_MOST_BYTES = 128 * 1024

const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300

const MB = 1024 * 1024

const GB = 1024 * MB

export const Plan = Schema.Literals(["personal", "pro", "enterprise"])

export type Plan = typeof Plan.Type

export const PaidPlan = Schema.Literals(["pro"])

type PaidPlan = typeof PaidPlan.Type

const SubscriptionStatus = Schema.Literals([
  "free",
  "active",
  "trialing",
  "past_due",
  "canceled",
  "unpaid",
  "incomplete",
])

type SubscriptionStatus = typeof SubscriptionStatus.Type

export type PlanSpec = {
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

export type BillingUsage = {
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

const decodePlanOption = Schema.decodeUnknownOption(Plan)

const decodeStatusOption = Schema.decodeUnknownOption(SubscriptionStatus)

const decodeWorkspaceIdOption = Schema.decodeUnknownOption(WorkspaceId)

const decodeWorkspaceNameOption = Schema.decodeUnknownOption(WorkspaceName)

const CheckoutResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String, url: Schema.String })),
)

const PortalResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ url: Schema.String })),
)

const StripeErrorBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        message: Schema.optional(Schema.String),
      }),
    }),
  ),
)

const StripeMetadata = Schema.Record(Schema.String, Schema.String)

const StripeLineItem = Schema.Struct({
  metadata: Schema.optional(StripeMetadata),
  current_period_end: Schema.optional(Schema.NullOr(Schema.Number)),
  price: Schema.optional(Schema.Struct({ id: Schema.optional(Schema.String) })),
})

const StripeEventObject = Schema.Struct({
  id: Schema.optional(Schema.String),
  customer: Schema.optional(Schema.NullOr(Schema.String)),
  subscription: Schema.optional(Schema.NullOr(Schema.String)),
  client_reference_id: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.String),
  current_period_end: Schema.optional(Schema.NullOr(Schema.Number)),
  metadata: Schema.optional(StripeMetadata),
  subscription_details: Schema.optional(
    Schema.NullOr(Schema.Struct({ metadata: Schema.optional(StripeMetadata) })),
  ),
  parent: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        subscription_details: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              subscription: Schema.optional(Schema.NullOr(Schema.String)),
              metadata: Schema.optional(StripeMetadata),
            }),
          ),
        ),
      }),
    ),
  ),
  items: Schema.optional(Schema.Struct({ data: Schema.Array(StripeLineItem) })),
  lines: Schema.optional(Schema.Struct({ data: Schema.Array(StripeLineItem) })),
})

const StripeEventEnvelope = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  data: Schema.Struct({
    object: StripeEventObject,
  }),
})

export type StripeEventPayload = typeof StripeEventEnvelope.Type

const decodeStripeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(StripeEventEnvelope))

const stringAt = (record: Readonly<Record<string, string>> | undefined, key: string) => {
  const value = record?.[key]?.trim()

  return value !== undefined && value !== "" ? value : undefined
}

export const workspaceIdFromEvent = (event: StripeEventPayload): WorkspaceId | undefined => {
  const obj = event.data.object

  const candidates = [
    stringAt(obj.metadata, "workspaceId"),
    obj.client_reference_id ?? undefined,
    stringAt(obj.subscription_details?.metadata, "workspaceId"),
    stringAt(obj.parent?.subscription_details?.metadata, "workspaceId"),
    stringAt(obj.lines?.data[0]?.metadata, "workspaceId"),
    stringAt(obj.items?.data[0]?.metadata, "workspaceId"),
  ]

  for (const candidate of candidates) {
    if (candidate === undefined) continue

    const parsed = decodeWorkspaceIdOption(candidate)

    if (Option.isSome(parsed)) return parsed.value
  }

  return undefined
}

/**
 * When a `checkout.session.completed` event came from `/start/new` (creating a paid Pro workspace while keeping an
 * existing free workspace), returns the workspace identity and founder to provision before applying the billing event.
 */
export const newWorkspaceFromEvent = (
  event: StripeEventPayload,
):
  | {
      readonly workspaceId: WorkspaceId
      readonly workspaceName: WorkspaceName
      readonly founder: { readonly email: string; readonly name: string }
    }
  | undefined => {
  if (event.type !== "checkout.session.completed") return undefined

  const meta = event.data.object.metadata

  if (stringAt(meta, "createWorkspace") !== "1") return undefined

  const workspaceId = workspaceIdFromEvent(event)
  const rawName = stringAt(meta, "workspaceName")
  const email = stringAt(meta, "founderEmail")

  if (workspaceId === undefined || rawName === undefined || email === undefined) return undefined

  const workspaceName = decodeWorkspaceNameOption(rawName)

  if (Option.isNone(workspaceName)) return undefined

  return {
    workspaceId,
    workspaceName: workspaceName.value,
    founder: {
      email,
      name: stringAt(meta, "founderName") ?? email.split("@")[0] ?? email,
    },
  }
}

/** Start a Stripe Checkout session to create a brand-new Pro workspace without altering any existing free workspace. */
export const createNewWorkspaceCheckout = Effect.fn("Billing.createNewWorkspaceCheckout")(
  function* (
    config: BillingConfig,
    workspaceId: WorkspaceId,
    workspaceName: WorkspaceName,
    founder: { readonly email: string; readonly name: string },
    baseOrigin: string,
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
        message: "Stripe price ID for Pro is not configured (set OPENBELT_STRIPE_PRICE_PRO).",
        said: "Pro billing is not configured on this server yet.",
      })

    const params = new URLSearchParams()

    params.set("mode", "subscription")
    params.set("line_items[0][price]", price)
    params.set("line_items[0][quantity]", "1")
    params.set(
      "success_url",
      `${baseOrigin}/start/checkout?workspace=${encodeURIComponent(workspaceName)}`,
    )
    params.set(
      "cancel_url",
      `${baseOrigin}/start/new?name=${encodeURIComponent(workspaceName)}&checkout=cancel`,
    )
    params.set("client_reference_id", workspaceId)
    params.set("customer_email", founder.email)
    params.set("metadata[workspaceId]", workspaceId)
    params.set("metadata[workspaceName]", workspaceName)
    params.set("metadata[plan]", "pro")
    params.set("metadata[createWorkspace]", "1")
    params.set("metadata[founderEmail]", founder.email)
    params.set("metadata[founderName]", founder.name)
    params.set("subscription_data[metadata][workspaceId]", workspaceId)
    params.set("subscription_data[metadata][plan]", "pro")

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
  },
)

const effectivePlanOf = (plan: Plan, status: SubscriptionStatus): Plan => {
  if (plan === "enterprise") return "enterprise"

  if (status === "active" || status === "trialing" || status === "past_due") return plan

  return "personal"
}

const nextTierHint = (plan: Plan, feature: "people" | "apps" | "storage") => {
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

const hmacSha256Hex = async (secret: string, bytes: Uint8Array<ArrayBuffer>) => {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )

  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes))

  return Array.from(signature, (b) => b.toString(16).padStart(2, "0")).join("")
}

const concatPrefix = (prefix: string, raw: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
  const head = new TextEncoder().encode(prefix)
  const joined = new Uint8Array(new ArrayBuffer(head.length + raw.length))

  joined.set(head)
  joined.set(raw, head.length)

  return joined
}

const constantTimeEqual = (a: string, b: string) => {
  let diff = a.length ^ b.length

  for (let i = 0; i < Math.max(a.length, b.length); i++)
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)

  return diff === 0
}

type VerifiedWebhook =
  | { readonly ok: true; readonly event: StripeEventPayload }
  | { readonly ok: false; readonly status: 400 | 503; readonly error: string }

/**
 * Verify a Stripe webhook delivery's `Stripe-Signature` header (HMAC-SHA256 of `<t>.<raw body>`)
 * using Web Crypto, then decode the event envelope with Effect Schema.
 */
export const verifyStripeWebhook = Effect.fn("Billing.verifyWebhook")(function* (
  config: BillingConfig,
  signatureHeader: string | undefined,
  raw: Uint8Array<ArrayBuffer>,
) {
  if (!config.enabled || Option.isNone(config.webhookSecret))
    return {
      ok: false as const,
      status: 503 as const,
      error: "Stripe webhook secret is not configured on this OpenBelt server.",
    } satisfies VerifiedWebhook

  const webhookSecret = Redacted.value(config.webhookSecret.value)

  if (signatureHeader === undefined || signatureHeader.trim() === "")
    return {
      ok: false as const,
      status: 400 as const,
      error: "Missing Stripe-Signature header.",
    } satisfies VerifiedWebhook

  const parts = new Map<string, Array<string>>()

  for (const part of signatureHeader.split(",")) {
    const eq = part.indexOf("=")

    if (eq <= 0) continue

    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()

    parts.set(key, [...(parts.get(key) ?? []), value])
  }

  const timestamp = parts.get("t")?.[0]
  const signatures = parts.get("v1") ?? []

  if (timestamp === undefined || !/^\d+$/.test(timestamp) || signatures.length === 0)
    return {
      ok: false as const,
      status: 400 as const,
      error: "Invalid Stripe-Signature header format (expected t=<timestamp>,v1=<hex>).",
    } satisfies VerifiedWebhook

  const age = Math.abs(Date.now() / 1000 - Number(timestamp))

  if (age > STRIPE_SIGNATURE_TOLERANCE_SECONDS)
    return {
      ok: false as const,
      status: 400 as const,
      error: "Stripe-Signature timestamp is outside the allowed 5-minute tolerance window.",
    } satisfies VerifiedWebhook

  const expected = yield* Effect.promise(() =>
    hmacSha256Hex(webhookSecret, concatPrefix(`${timestamp}.`, raw)),
  )

  if (!signatures.some((sig) => constantTimeEqual(sig.toLowerCase(), expected)))
    return {
      ok: false as const,
      status: 400 as const,
      error: "Stripe-Signature verification failed.",
    } satisfies VerifiedWebhook

  const decoded = decodeStripeEvent(new TextDecoder().decode(raw))

  if (Option.isNone(decoded))
    return {
      ok: false as const,
      status: 400 as const,
      error: "Invalid Stripe event JSON payload.",
    } satisfies VerifiedWebhook

  return { ok: true as const, event: decoded.value } satisfies VerifiedWebhook
})

type BillingRow = {
  plan: string
  status: string
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  current_period_end: string | null
  updated_at: string
}

const isoFromUnix = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined || !Number.isFinite(seconds)
    ? null
    : new Date(seconds * 1000).toISOString()

const stripeFailureMessage = (status: number, text: string) => {
  const parsed = StripeErrorBody(text)

  if (Option.isSome(parsed) && parsed.value.error.message !== undefined)
    return `Stripe refused the request (${status}): ${parsed.value.error.message}`

  return `Stripe returned HTTP ${status}. Check your Stripe billing configuration and try again.`
}

const storageRefusalMessage = (spec: PlanSpec, usedBytes: number) =>
  `This workspace has reached the ${spec.label} plan storage limit (${sizeOf(usedBytes)} of ${sizeOf(spec.maxStorageBytes ?? 0)}). Existing data stays intact; upgrade to ${nextTierHint(spec.id, "storage")} at /admin/billing, or delete unused files or documents.`

const FREE_RECORD: BillingRecord = {
  plan: "personal",
  effectivePlan: "personal",
  status: "free",
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  currentPeriodEnd: null,
  updatedAt: null,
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
        const obj = event.data.object

        let handled = true

        switch (event.type) {
          case "checkout.session.completed": {
            const plan = planFromEvent(event, current.plan === "personal" ? "pro" : current.plan)
            const customer = obj.customer ?? current.stripeCustomerId
            const subscription = obj.subscription ?? current.stripeSubscriptionId

            const periodEnd =
              isoFromUnix(obj.current_period_end ?? obj.items?.data[0]?.current_period_end) ??
              current.currentPeriodEnd

            yield* writeRecord({
              plan,
              status: "active",
              stripeCustomerId: customer,
              stripeSubscriptionId: subscription,
              currentPeriodEnd: periodEnd,
            })
            break
          }

          case "customer.subscription.updated": {
            const mappedStatus = Option.getOrElse(
              decodeStatusOption(obj.status),
              () => current.status,
            )

            const plan =
              mappedStatus === "canceled" || mappedStatus === "unpaid"
                ? "personal"
                : planFromEvent(event, current.plan)

            const periodEnd =
              isoFromUnix(obj.current_period_end ?? obj.items?.data[0]?.current_period_end) ??
              current.currentPeriodEnd

            yield* writeRecord({
              plan,
              status: mappedStatus,
              stripeCustomerId: obj.customer ?? current.stripeCustomerId,
              stripeSubscriptionId: obj.id ?? current.stripeSubscriptionId,
              currentPeriodEnd: periodEnd,
            })
            break
          }

          case "customer.subscription.deleted": {
            // Downgrade cleanly to Personal while preserving customer ID and all workspace data.
            yield* writeRecord({
              plan: "personal",
              status: "canceled",
              stripeCustomerId: obj.customer ?? current.stripeCustomerId,
              stripeSubscriptionId: null,
              currentPeriodEnd: null,
            })
            break
          }

          case "invoice.payment_failed": {
            yield* writeRecord({
              plan: current.plan,
              status: "past_due",
              stripeCustomerId: obj.customer ?? current.stripeCustomerId,
              stripeSubscriptionId:
                obj.subscription ??
                obj.parent?.subscription_details?.subscription ??
                current.stripeSubscriptionId,
              currentPeriodEnd: current.currentPeriodEnd,
            })
            break
          }

          default:
            handled = false
            break
        }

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
