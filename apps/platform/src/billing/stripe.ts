import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { Refused, WorkspaceId, WorkspaceName } from "@openbelt/model"
import { exchange, textUpTo } from "../lib/outbound.ts"
import {
  type BillingConfig,
  type BillingRecord,
  decodeStatusOption,
  type Plan,
  type SubscriptionStatus,
} from "./plans.ts"

export const STRIPE_TIMEOUT_MS = 10_000

export const STRIPE_MOST_BYTES = 128 * 1024

const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300

const decodeWorkspaceIdOption = Schema.decodeUnknownOption(WorkspaceId)

const decodeWorkspaceNameOption = Schema.decodeUnknownOption(WorkspaceName)

export const CheckoutResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String, url: Schema.String })),
)

export const PortalResponse = Schema.decodeUnknownOption(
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

export const stringAt = (record: Readonly<Record<string, string>> | undefined, key: string) => {
  const value = record?.[key]?.trim()

  return value !== undefined && value !== "" ? value : undefined
}

const isoFromUnix = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined || !Number.isFinite(seconds)
    ? null
    : new Date(seconds * 1000).toISOString()

export const stripeFailureMessage = (status: number, text: string) => {
  const parsed = StripeErrorBody(text)

  if (Option.isSome(parsed) && parsed.value.error.message !== undefined)
    return `Stripe refused the request (${status}): ${parsed.value.error.message}`

  return `Stripe returned HTTP ${status}. Check your Stripe billing configuration and try again.`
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

type SubscriptionPhase =
  | { readonly kind: "free"; readonly stripeCustomerId: string | null }
  | {
      readonly kind: "enterprise"
      readonly stripeCustomerId: string | null
      readonly stripeSubscriptionId: string | null
      readonly currentPeriodEnd: string | null
    }
  | {
      readonly kind: "subscribed"
      readonly plan: Plan
      readonly status: "active" | "trialing" | "past_due" | "incomplete"
      readonly stripeCustomerId: string | null
      readonly stripeSubscriptionId: string | null
      readonly currentPeriodEnd: string | null
    }
  | {
      readonly kind: "ended"
      readonly status: "canceled" | "unpaid"
      readonly stripeCustomerId: string | null
    }

type BillingWrite = {
  readonly plan: Plan
  readonly status: SubscriptionStatus
  readonly stripeCustomerId: string | null
  readonly stripeSubscriptionId: string | null
  readonly currentPeriodEnd: string | null
}

type BillingTransition = { readonly handled: boolean; readonly next: BillingWrite | null }

const subscriptionPhaseOf = (record: BillingRecord): SubscriptionPhase => {
  if (record.plan === "enterprise")
    return {
      kind: "enterprise",
      stripeCustomerId: record.stripeCustomerId,
      stripeSubscriptionId: record.stripeSubscriptionId,
      currentPeriodEnd: record.currentPeriodEnd,
    }

  return Match.value(record.status).pipe(
    Match.when("free", (): SubscriptionPhase => ({
      kind: "free",
      stripeCustomerId: record.stripeCustomerId,
    })),
    Match.whenOr("canceled", "unpaid", (status): SubscriptionPhase => ({
      kind: "ended",
      status,
      stripeCustomerId: record.stripeCustomerId,
    })),
    Match.whenOr("active", "trialing", "past_due", "incomplete", (status): SubscriptionPhase => ({
      kind: "subscribed",
      plan: record.plan,
      status,
      stripeCustomerId: record.stripeCustomerId,
      stripeSubscriptionId: record.stripeSubscriptionId,
      currentPeriodEnd: record.currentPeriodEnd,
    })),
    Match.exhaustive,
  )
}

const sameSubscription = (tracked: string | null, incoming: string | null | undefined): boolean =>
  tracked === null || incoming === null || incoming === undefined || tracked === incoming

export const transitionBilling = (
  current: BillingRecord,
  event: StripeEventPayload,
  resolvePlan: (event: StripeEventPayload, fallback: Plan) => Plan,
): BillingTransition => {
  const phase = subscriptionPhaseOf(current)
  const obj = event.data.object

  switch (event.type) {
    case "checkout.session.completed": {
      if (phase.kind === "enterprise") return { handled: true, next: null }

      const plan = resolvePlan(event, current.plan === "personal" ? "pro" : current.plan)

      const periodEnd =
        isoFromUnix(obj.current_period_end ?? obj.items?.data[0]?.current_period_end) ??
        current.currentPeriodEnd

      return {
        handled: true,
        next: {
          plan,
          status: "active",
          stripeCustomerId: obj.customer ?? current.stripeCustomerId,
          stripeSubscriptionId: obj.subscription ?? current.stripeSubscriptionId,
          currentPeriodEnd: periodEnd,
        },
      }
    }

    case "customer.subscription.updated": {
      if (phase.kind === "enterprise") return { handled: true, next: null }

      if (phase.kind === "subscribed" && !sameSubscription(phase.stripeSubscriptionId, obj.id))
        return { handled: true, next: null }

      const mappedStatus = Option.getOrElse(decodeStatusOption(obj.status), () => current.status)

      const ended = mappedStatus === "canceled" || mappedStatus === "unpaid"
      const plan = ended ? "personal" : resolvePlan(event, current.plan)

      const periodEnd =
        isoFromUnix(obj.current_period_end ?? obj.items?.data[0]?.current_period_end) ??
        current.currentPeriodEnd

      return {
        handled: true,
        next: {
          plan,
          status: mappedStatus,
          stripeCustomerId: obj.customer ?? current.stripeCustomerId,
          stripeSubscriptionId: ended ? null : (obj.id ?? current.stripeSubscriptionId),
          currentPeriodEnd: ended ? null : periodEnd,
        },
      }
    }

    case "customer.subscription.deleted": {
      if (phase.kind === "enterprise") return { handled: true, next: null }

      if (phase.kind === "subscribed" && !sameSubscription(phase.stripeSubscriptionId, obj.id))
        return { handled: true, next: null }

      // Downgrade cleanly to Personal while preserving customer ID and all workspace data.
      return {
        handled: true,
        next: {
          plan: "personal",
          status: "canceled",
          stripeCustomerId: obj.customer ?? current.stripeCustomerId,
          stripeSubscriptionId: null,
          currentPeriodEnd: null,
        },
      }
    }

    case "invoice.payment_failed": {
      if (phase.kind !== "subscribed") return { handled: true, next: null }

      const incomingSub = obj.subscription ?? obj.parent?.subscription_details?.subscription

      if (!sameSubscription(phase.stripeSubscriptionId, incomingSub))
        return { handled: true, next: null }

      return {
        handled: true,
        next: {
          plan: phase.plan,
          status: "past_due",
          stripeCustomerId: obj.customer ?? phase.stripeCustomerId,
          stripeSubscriptionId: incomingSub ?? phase.stripeSubscriptionId,
          currentPeriodEnd: phase.currentPeriodEnd,
        },
      }
    }

    default:
      return { handled: false, next: null }
  }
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
