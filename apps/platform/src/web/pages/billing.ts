import * as Match from "effect/Match"
import { type BillingSnapshot, type Plan, PLANS } from "../../billing/index.ts"
import { sizeOf } from "../../lib/files.ts"
import { headingHtml, icon, workspaceMark } from "../home/index.ts"
import { html, type SafeHtml } from "../ui/html.ts"
import { frame } from "./layout.ts"
import { day, form, saidHtml } from "./shared.ts"
import { doneNotice, type Notice, refusedNotice, type SettingsTop, warnNotice } from "./types.ts"

const BILLING_CSS = `
.bill-summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.bill-ws-id { display: flex; align-items: center; gap: 10px; min-width: 0; }
.bill-ws-id .ws-mark { --size: 32px; }
.bill-plan { display: grid; gap: 2px; min-width: 0; }
.bill-plan-title { display: flex; flex-wrap: wrap; align-items: center; gap: var(--openbelt-space-xs); font: var(--openbelt-type-h4); }
.bill-plan-meta { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.bill-pill { display: inline-flex; align-items: center; height: 22px; padding: 0 9px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: color-mix(in srgb, var(--tone, var(--openbelt-color-muted)) 16%, transparent); color: var(--tone, var(--openbelt-color-muted)); font: var(--openbelt-type-label); font-size: 12px; }
.bill-pill.ok { --tone: var(--openbelt-color-success); }
.bill-pill.warn { --tone: var(--openbelt-color-warning); }
.bill-pill.bad { --tone: var(--openbelt-color-error); }
.bill-bars { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.bill-meter { display: grid; align-content: start; gap: var(--openbelt-space-xs); min-width: 0; padding: var(--openbelt-space-md); }
.bill-meter + .bill-meter { border-left: 1px solid var(--openbelt-color-border); }
.bill-meter-head { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-xs); min-height: 22px; font: var(--openbelt-type-label); color: var(--openbelt-color-muted); }
.bill-meter-val { font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.bill-track { height: 6px; margin-top: var(--openbelt-space-2xs); border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-subtle); overflow: hidden; }
@media (max-width: 560px) {
  .bill-bars { grid-template-columns: minmax(0, 1fr); }
  .bill-meter + .bill-meter { border-left: 0; border-top: 1px solid var(--openbelt-color-border); }
}
.bill-fill { height: 100%; border-radius: var(--openbelt-radius-full); background: var(--openbelt-color-action); }
.bill-fill.near { background: var(--openbelt-color-warning); }
.bill-fill.over { background: var(--openbelt-color-error); }
.bill-tiers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--openbelt-space-sm); }
@media (max-width: 780px) { .bill-tiers { grid-template-columns: minmax(0, 1fr); } }
.bill-tier { display: flex; flex-direction: column; gap: var(--openbelt-space-sm); padding: var(--openbelt-space-md); border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); }
.bill-tier.current { border-color: var(--openbelt-color-action); }
.bill-tier-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--openbelt-space-xs); }
.bill-tier-head h3 { font: var(--openbelt-type-h5); }
.bill-tier-price { font: var(--openbelt-type-h4); font-variant-numeric: tabular-nums; }
.bill-tier ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.bill-tier li { display: flex; align-items: center; gap: 6px; }
.bill-tier li .icon { width: 14px; height: 14px; flex: none; color: var(--openbelt-color-success); }
.bill-tier-foot { margin-top: auto; padding-top: var(--openbelt-space-xs); }
.bill-ent-note { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-sm); flex-wrap: wrap; padding: 12px var(--openbelt-space-md); border-radius: var(--openbelt-radius-md); border: 1px solid var(--openbelt-color-border); background: var(--openbelt-color-surface); font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.bill-ent-note b { color: var(--openbelt-color-primary); font-weight: 550; }
.bill-ent-note a { color: var(--openbelt-color-primary); font-weight: 550; text-decoration: none; white-space: nowrap; }
.bill-ent-note a:hover { text-decoration: underline; text-underline-offset: 3px; }
`

const billingStatusLabel = (enabled: boolean, status: BillingSnapshot["record"]["status"]) => {
  if (!enabled) return { label: "Self-hosted", tone: "ok" }

  return Match.value(status).pipe(
    Match.when("active", () => ({ label: "Active", tone: "ok" })),
    Match.when("trialing", () => ({ label: "Trialing", tone: "ok" })),
    Match.when("past_due", () => ({ label: "Past due", tone: "warn" })),
    Match.when("canceled", () => ({ label: "Canceled", tone: "bad" })),
    Match.when("unpaid", () => ({ label: "Unpaid", tone: "bad" })),
    Match.when("incomplete", () => ({ label: "Incomplete", tone: "warn" })),
    Match.when("free", () => ({ label: "Free", tone: "" })),
    Match.exhaustive,
  )
}

const billingFeature = (text: string): SafeHtml =>
  html`<li>${icon("check")}<span>${text}</span></li>`

const usageMeter = (
  label: string,
  used: number,
  max: number | null,
  format: (n: number) => string,
): SafeHtml => {
  const pct = max === null || max <= 0 ? 0 : Math.min(100, Math.round((used / max) * 100))
  // Red only past the limit (after a downgrade); at it, as a solo Personal workspace always is, it's a warning, not an error.
  const tone = max !== null && used > max ? "over" : max !== null && pct >= 80 ? "near" : ""

  // Unlimited: what's used and a quiet Unlimited, no empty bar. Capped: used of the limit, and how full.
  return html`<div class="bill-meter" data-meter="${label.toLowerCase()}">
    <div class="bill-meter-head">
      <span>${label}</span>${max === null ? html`<span class="bill-pill">Unlimited</span>` : ""}
    </div>
    <span class="bill-meter-val"
      >${max === null ? format(used) : `${format(used)} of ${format(max)}`}</span
    >
    ${
      max === null
        ? ""
        : html`<div class="bill-track">
            <div class="bill-fill${tone === "" ? "" : ` ${tone}`}" style="width:${pct}%"></div>
          </div>`
    }
  </div>`
}

export const billingPage = (
  workspace: string,
  top: SettingsTop,
  data: BillingSnapshot,
  formToken: string,
  notice: Notice | null,
  checkoutState: string | null,
  host?: string,
) => {
  const effective = data.enabled ? PLANS[data.record.effectivePlan] : PLANS.enterprise
  const badge = billingStatusLabel(data.enabled, data.record.status)

  const banner =
    notice !== null
      ? saidHtml(notice, "")
      : checkoutState === "success"
        ? saidHtml(
            doneNotice("Checkout finished. Your workspace plan updates when Stripe confirms."),
            "",
          )
        : checkoutState === "cancel"
          ? saidHtml(warnNotice("Checkout canceled"), "")
          : data.enabled && data.record.status === "past_due"
            ? saidHtml(
                refusedNotice(
                  "Open Manage Billing to update your payment method.",
                  "Payment failed",
                ),
                "",
              )
            : html``

  const hasPortal = data.enabled && data.record.stripeCustomerId !== null

  const portalButton = hasPortal
    ? form(
        "billing/portal",
        formToken,
        {},
        html`<button class="btn btn-secondary" type="submit">Manage Billing</button>`,
        "",
      )
    : html``

  const summaryUpgradeButton =
    data.enabled && data.record.effectivePlan === "personal"
      ? form(
          "billing/checkout",
          formToken,
          { plan: "pro" },
          html`<button
            class="btn btn-primary"
            type="submit"
            ${data.priceConfigured ? "" : html` disabled`}
          >
            Upgrade to Pro · $29/mo
          </button>`,
          "",
        )
      : html``

  const summaryParts: Array<string> = !data.enabled
    ? ["Self-hosted mode", "All features unlocked"]
    : [
        `${effective.label} plan`,
        badge.label,
        ...(data.record.currentPeriodEnd !== null
          ? [`Current period ends ${day(data.record.currentPeriodEnd)}`]
          : []),
        ...(host !== undefined && host !== "" ? [host] : []),
      ]

  const statusPill =
    data.enabled && (badge.tone === "warn" || badge.tone === "bad")
      ? html`<span class="bill-pill ${badge.tone}">${badge.label}</span>`
      : html``

  const summary = html`<section id="billing-summary">
    <div class="bill-summary">
      <div class="bill-ws-id">
        ${workspaceMark(workspace, top.icon)}
        <div class="bill-plan">
          <div class="bill-plan-title"><span>${workspace}</span>${statusPill}</div>
          <span class="bill-plan-meta">${summaryParts.join(" · ")}</span>
        </div>
      </div>
      <div class="actions">${summaryUpgradeButton}${portalButton}</div>
    </div>
  </section>`

  const meters = html`<section id="billing-usage">
    <header>${headingHtml("h2", "Usage")}</header>
    <div class="bill-bars">
      ${usageMeter("People", data.usage.people, data.enabled ? data.limits.maxPeople : null, (n) =>
        String(n),
      )}${usageMeter("Apps", data.usage.apps, data.enabled ? data.limits.maxApps : null, (n) =>
        String(n),
      )}${usageMeter(
        "Storage",
        data.usage.storageBytes,
        data.enabled ? data.limits.maxStorageBytes : null,
        sizeOf,
      )}
    </div>
  </section>`

  const tierCard = (spec: {
    readonly id: Plan
    readonly name: string
    readonly price: string
    readonly items: ReadonlyArray<string>
    readonly action: SafeHtml
  }): SafeHtml => {
    const isCurrent = data.enabled && data.record.effectivePlan === spec.id

    return html`<div class="bill-tier${isCurrent ? " current" : ""}" data-plan="${spec.id}">
      <div class="bill-tier-head">
        <h3>${spec.name}</h3>
        <span class="bill-tier-price">${spec.price}</span>
      </div>
      <ul>
        ${spec.items.map(billingFeature)}
      </ul>
      <div class="bill-tier-foot">${spec.action}</div>
    </div>`
  }

  const upgradeButton = (): SafeHtml => {
    if (!data.enabled) return html`<span class="small">Unlocked on self-hosted servers</span>`

    if (data.record.effectivePlan === "pro" && data.record.status !== "canceled")
      return html`<span class="bill-pill ok">Current plan</span>`

    if (data.record.effectivePlan === "enterprise") return html``

    return form(
      "billing/checkout",
      formToken,
      { plan: "pro" },
      html`<button
        class="btn btn-primary"
        type="submit"
        ${data.priceConfigured ? "" : html` disabled`}
      >
        Upgrade to Pro
      </button>`,
      "",
    )
  }

  const tiers = html`<section id="billing-plans">
    <header>${headingHtml("h2", "Plans")}</header>
    <div class="bill-tiers">
      ${tierCard({
        id: "personal",
        name: "Personal",
        price: "Free",
        items: ["1 workspace, 1 person", "Up to 100 apps", "250 MB storage", "Private apps"],
        action:
          data.enabled && data.record.effectivePlan === "personal"
            ? html`<span class="bill-pill ok">Current plan</span>`
            : hasPortal
              ? html`<span class="small">Change plan in Manage Billing</span>`
              : html`<span class="small">Included by default</span>`,
      })}${tierCard({
        id: "pro",
        name: "Pro",
        price: "$29 / mo",
        items: [
          "Up to 25 people, no per-seat fees",
          "Unlimited apps and 10 GB storage",
          "Public apps on openbelt.page",
          "Group access rules and Okta or Entra ID sync",
        ],
        action: upgradeButton(),
      })}${tierCard({
        id: "enterprise",
        name: "Enterprise",
        price: "Custom",
        items: [
          "Unlimited people, apps and storage",
          "Dedicated hosting or self-hosted support",
          "Security review and direct support",
        ],
        action: html`<a
          class="btn btn-secondary"
          href="mailto:hello@openbelt.com?subject=OpenBelt%20Enterprise"
          >Contact sales</a
        >`,
      })}
    </div>
  </section>`

  const otherEnterprise =
    data.enabled && data.record.effectivePlan === "personal"
      ? (top.workspaces?.find((w) => !w.current && w.plan === "enterprise")?.name ?? null)
      : null

  const enterpriseNote =
    otherEnterprise === null
      ? html``
      : html`<div class="bill-ent-note">
          <span
            >Part of <b>${otherEnterprise}</b> Enterprise? Extra workspaces aren't added
            automatically.</span
          >
          <a
            href="mailto:hello@openbelt.com?subject=${encodeURIComponent(`OpenBelt Enterprise coverage for ${workspace}`)}"
            >Request Enterprise coverage →</a
          >
        </div>`

  const headSub = data.enabled
    ? html`<p>For <strong>${workspace}</strong> · plans are billed per workspace.</p>`
    : html`<p>For <strong>${workspace}</strong> · self-hosted mode.</p>`

  const body = html`<div class="top">
      <div class="head">${headingHtml("h1", "Billing")}${headSub}</div>
      ${banner}
    </div>
    ${summary}${meters}${tiers}${enterpriseNote}`

  return frame({
    title: `Billing · ${workspace} · OpenBelt`,
    css: BILLING_CSS,
    top,
    workspace,
    nav: "admin",
    here: "billing",
    body,
    address:
      'if (location.pathname !== "/admin/billing") history.replaceState(null, "", "/admin/billing" + location.hash)',
    script: "",
  })
}
