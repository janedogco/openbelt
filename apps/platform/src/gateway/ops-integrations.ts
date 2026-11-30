import { cappedBody, CUT_OFF, MAX_WRITE_BODY } from "../objects/app/index.ts"
import { appIconSvg } from "@openbelt/model/app-icons"
import {
  newWorkspaceFromEvent,
  verifyStripeWebhook,
  workspaceIdFromEvent,
} from "../billing/index.ts"
import { appUrl } from "@openbelt/model/hosts"
import { bearer, json, sameHost } from "../lib/http.ts"
import type { Json, Workspace } from "@openbelt/model"
import { scimError } from "../people/scim-protocol.ts"
import { PageTiming, recordPageTiming, TIMING_BYTES } from "../lib/timing.ts"
import { cardOf, type GatewayContext, PICK_ALL } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const reply = (status: number, body: Readonly<Record<string, Json>> | null) =>
  body === null
    ? HttpServerResponse.empty({ status })
    : HttpServerResponse.text(JSON.stringify(body), {
        status,
        contentType: "application/scim+json",
        headers: { "cache-control": "no-store" },
      })

export const openGatewayOpsIntegrations = (ctx: GatewayContext) => {
  const {
    apex,
    workspaces,
    host,
    baseHost,
    billingConfig,
    domainOf,
    hereOf,
    workspaceAt,
    workspaceExists,
    viewerOf,
    admit,
  } = ctx

  const scimRoute = Effect.fn("gateway.scim")(function* (
    workspace: Workspace,
    origin: string,
    path: string,
    search: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    const token = bearer(request.headers["authorization"])

    if (token === undefined) {
      const refusal = scimError(
        401,
        `send a SCIM token: Authorization: Bearer <token>, made on the People page's Sync tab or with bun run workspace scim token`,
      )

      return reply(refusal.status, refusal.body)
    }

    const body = yield* cappedBody(request, MAX_WRITE_BODY)

    if (body.kind !== "read") {
      const refusal = scimError(
        body.kind === "over" ? 413 : 400,
        body.kind === "over" ? `the body is over ${MAX_WRITE_BODY} bytes` : CUT_OFF,
      )

      return reply(refusal.status, refusal.body)
    }

    const answer = yield* workspaces
      .getByName(workspace.id)
      .scim(
        workspace.name,
        token,
        request.method,
        path,
        search,
        new TextDecoder().decode(body.bytes),
        trace,
        origin,
      )

    return reply(answer.status, answer.body)
  })

  const stripeWebhook = Effect.fn("gateway.stripeWebhook")(function* (trace: string) {
    const request = yield* HttpServerRequest
    const body = yield* cappedBody(request, 256 * 1024)

    if (body.kind !== "read")
      return json({ error: "Stripe webhook payload is too large or incomplete.", trace }, 400)

    const verified = yield* verifyStripeWebhook(
      billingConfig,
      request.headers["stripe-signature"],
      body.bytes,
    )

    if (!verified.ok) return json({ error: verified.error, trace }, verified.status)

    const target = workspaceIdFromEvent(verified.event)

    // Not one of OpenBelt's (another product on the same Stripe account): a 200, so Stripe doesn't send it again for days.
    if (target === undefined) {
      yield* Effect.logInfo(
        `billing: Stripe event ${verified.event.id} (${verified.event.type}) names no workspace, ignored`,
      ).pipe(Effect.annotateLogs({ trace }))

      return json({ received: true, handled: false, ignored: "no metadata.workspaceId", trace })
    }

    const creating = newWorkspaceFromEvent(verified.event)

    if (creating !== undefined) {
      const claimed = yield* apex.claimPaid(creating.workspaceName, creating.founder)

      if (claimed.kind !== "claimed") {
        yield* Effect.logWarning(
          `billing: Stripe checkout ${verified.event.id} for taken workspace ${creating.workspaceName}, ignored`,
        ).pipe(Effect.annotateLogs({ trace, workspace: target, person: creating.founder.email }))

        return json({ received: true, handled: false, ignored: "workspace name taken", trace })
      }

      yield* workspaces.getByName(target).found(creating.founder)
      yield* apex.listed(target, [creating.founder.email])

      yield* Effect.logInfo(
        `billing: Stripe checkout created Pro workspace ${creating.workspaceName} for ${creating.founder.email}`,
      ).pipe(Effect.annotateLogs({ trace, workspace: target, person: creating.founder.email }))
    }

    const applied = yield* workspaces.getByName(target).applyStripeEvent(verified.event, trace)

    return json({
      received: true,
      duplicate: applied.duplicate,
      handled: applied.handled,
      workspaceId: target,
      plan: applied.record.plan,
      status: applied.record.status,
      trace,
    })
  })

  const tlsAsk = Effect.fn("gateway.tlsAsk")(function* (url: URL) {
    const request = yield* HttpServerRequest

    if (
      request.headers["x-openbelt-front-door"] !== undefined ||
      request.headers["x-forwarded-for"] !== undefined ||
      request.headers["cookie"] !== undefined ||
      request.headers["origin"] !== undefined ||
      request.headers["referer"] !== undefined ||
      request.headers["sec-fetch-site"] !== undefined ||
      request.headers["sec-fetch-mode"] !== undefined ||
      request.headers["sec-fetch-dest"] !== undefined ||
      (request.headers["user-agent"] ?? "").includes("OpenBeltCheck/")
    )
      return HttpServerResponse.text("internal route\n", { status: 403 })

    const domain = (url.searchParams.get("domain") ?? "").toLowerCase()
    const bare = domain === host || domain === baseHost
    const there = bare ? undefined : hereOf(domain)

    if (!bare && (there === undefined || !there.onBase || domainOf(domain) !== host))
      return HttpServerResponse.text("not ours\n", { status: 404 })

    if (there !== undefined) {
      const named = yield* workspaceAt(there)
      const stub = workspaces.getByName(named.id)
      const asked = there.place

      // The default workspace's host always: it is where the first person is set up (/_ops/tokens), over HTTPS. An old name
      // of a renamed workspace too: it still answers.
      const known =
        asked.kind === "workspace"
          ? yield* workspaceExists(named)
          : (yield* workspaceExists(named)) && (yield* stub.app(asked.app)) !== null

      if (!known) return HttpServerResponse.text("no such workspace or app\n", { status: 404 })

      // A trial workspace nobody has claimed is anyone's to start (trials.ts): no certificate until a person claims it.
      if (yield* stub.trialUnclaimed())
        return HttpServerResponse.text("an unclaimed trial workspace\n", { status: 404 })
    }

    return HttpServerResponse.text("ok\n")
  })

  const recordTiming = Effect.fn("gateway.timing")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const who = yield* viewerOf(false, url.host)
    const from = request.headers["origin"]

    if (
      (who.viewer === null && !who.checked) ||
      from === undefined ||
      !sameHost(from, url.origin) ||
      (yield* admit(workspace, who, true, trace)) !== undefined
    )
      return HttpServerResponse.empty({ status: 204 })

    const body = yield* cappedBody(request, TIMING_BYTES)

    const timing =
      body.kind === "read"
        ? Schema.decodeUnknownOption(Schema.fromJsonString(PageTiming))(
            new TextDecoder().decode(body.bytes),
          )
        : Option.none()

    if (Option.isNone(timing)) return HttpServerResponse.empty({ status: 204 })

    const load = recordPageTiming(timing.value, {
      host: url.host,
      agent: request.headers["user-agent"] ?? "",
      person: who.viewer?.email ?? who.checkedBy ?? "",
      received: Date.now(),
    })

    yield* Effect.logInfo(
      `page load: ${load.page} in ${Math.round(load.ms)} ms (trace ${load.trace})`,
    ).pipe(
      Effect.annotateLogs({ workspace: workspace.id, ms: Math.round(load.ms) }),
      Effect.withParentSpan(load.span),
    )

    return HttpServerResponse.empty({ status: 204 })
  })

  const agentApps = Effect.fn("gateway.agentApps")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const asking = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, asking, true, trace)

    if (refusal !== undefined) return refusal

    if (asking.viewer === null)
      return json({ error: "Sign in to pick apps.", code: "unauthorized", trace }, 401)

    const q = (url.searchParams.get("q") ?? "").slice(0, 100)
    const yours = url.searchParams.get("yours") === "1"
    const offset = Math.max(0, Math.trunc(Number(url.searchParams.get("offset") ?? 0)) || 0)
    const holder = workspaces.getByName(workspace.id)
    const me = asking.viewer.email

    if (url.searchParams.get("names") === "1") {
      const all = yield* holder.agentPicks(me, { q, yours, offset: 0, limit: PICK_ALL })

      return HttpServerResponse.jsonUnsafe(
        { names: all.apps.map((a) => a.name), total: all.total },
        { headers: { "cache-control": "no-store" } },
      )
    }

    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 40) || 40))

    const page = yield* holder.agentPicks(me, { q, yours, offset, limit })

    return HttpServerResponse.jsonUnsafe(
      {
        apps: page.apps.map((a) => ({
          name: a.name,
          title: a.title,
          owner: a.owner,
          mine: a.owner === me,
          changed: a.updated ?? a.created,
          color: cardOf(a, false).color,
          icon: appIconSvg(a.icon),
        })),
        total: page.total,
      },
      { headers: { "cache-control": "no-store" } },
    )
  })

  const appsJson = Effect.fn("gateway.appsJson")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
    own?: string,
  ) {
    const asking = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, asking, true, trace)

    if (refusal !== undefined) return refusal

    const allRecords = yield* workspaces
      .getByName(workspace.id)
      .appsSeenBy(asking.viewer?.email ?? null, own)

    const records =
      asking.scope !== null && asking.scope.kind === "apps"
        ? allRecords.filter(
            (r) =>
              asking.scope !== null &&
              asking.scope.kind === "apps" &&
              asking.scope.apps.includes(r.name),
          )
        : allRecords

    const named = url.searchParams.get("env")

    const env = named === null ? null : yield* workspaces.getByName(workspace.id).environment(named)

    const inEnv = new Set(env?.apps ?? [])

    return HttpServerResponse.jsonUnsafe(
      records.map((r) => {
        const there = env !== null && inEnv.has(r.name) ? env.env : null

        return {
          app: r.name,
          title: r.title,
          url: appUrl(workspaceOrigin, r.name, there ?? undefined),
          description: r.description,
          owner: r.owner,
          env: there,
        }
      }),
      { headers: { "cache-control": "no-store" } },
    )
  })

  const meJson = Effect.fn("gateway.meJson")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const inPreview = (url.searchParams.get("env") ?? "") !== ""
    const who = yield* viewerOf(inPreview, url.host)
    const refusal = yield* admit(workspace, who, true, trace)

    if (refusal !== undefined) return refusal

    return HttpServerResponse.jsonUnsafe(who.viewer, {
      headers: { "cache-control": "no-store" },
    })
  })

  return {
    scimRoute,
    stripeWebhook,
    tlsAsk,
    recordTiming,
    agentApps,
    appsJson,
    meJson,
  }
}
