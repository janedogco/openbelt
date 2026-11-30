import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cappedBody } from "../objects/app/index.ts"
import { freeWorkspaceRefusalLine } from "../billing/index.ts"
import { clientAddress, htmlOf, json, sameHost, WORKSPACE_PAGE } from "../lib/http.ts"
import { claimPage, refusedPage } from "../web/pages/index.ts"
import { TRIALS_PER_HOUR, trialName } from "../billing/trials.ts"
import { EVENT_BYTES, funnel, MarketingEvent } from "../objects/apex/funnel.ts"
import { type BaseShared, decodeName, go, refusedHere } from "./base-shared.ts"

/** A trial's claim link's path: the workspace, then its code (`/claim/t-k3x9qa~<code>`). */
export const CLAIM = /^\/claim\/([a-z0-9][a-z0-9-]{0,62})~([0-9a-f]{32})$/

export const openBaseTrials = (shared: BaseShared) => {
  const { deps, workspaces, apex, formOf } = shared

  /** A trial workspace for an agent with no account (trials.ts): at most TRIALS_PER_HOUR an hour from one address. */
  const startTrial = Effect.fn("base.startTrial")(function* (url: URL, trace: string) {
    const request = yield* HttpServerRequest
    const origin = url.origin

    const address = clientAddress(request.headers, Option.getOrUndefined(request.remoteAddress))

    const allowed = yield* apex.trialAllow(address, TRIALS_PER_HOUR)

    if (!allowed.ok)
      return HttpServerResponse.setHeader(
        json(
          {
            error: `${TRIALS_PER_HOUR} trial workspaces an hour from one address. Reuse the trial you have (its token and claim_url, in ./.openbelt/trial.json if you saved it). Don't build somewhere else instead: send the person you're helping ${origin}/start to start in the browser, and stop.`,
            code: "invalid",
            retry_after: allowed.retryAfter,
            start_url: `${origin}/start`,
            trace,
          },
          429,
        ),
        "retry-after",
        String(allowed.retryAfter),
      )

    let workspace = yield* deps.workspaceNamed(trialName())

    for (let tries = 0; tries < 5 && (yield* deps.workspaceExists(workspace)); tries++)
      workspace = yield* deps.workspaceNamed(trialName())

    const made = yield* workspaces.getByName(workspace.id).trialStart(workspace.name)
    const there = deps.workspaceOrigin(url, workspace)

    yield* Effect.logInfo(`trial: ${workspace.name} started for ${address}`).pipe(
      Effect.annotateLogs({ trace, workspace: workspace.id }),
    )

    return json(
      {
        workspace: workspace.name,
        workspace_url: there,
        mcp_url: `${there}/mcp`,
        token: made.token,
        claim_url: `${origin}/claim/${workspace.id}~${made.code}`,
        expires_at: made.expires,
        next: `Add the MCP server ${there}/mcp with the header "Authorization: Bearer <token>" (or POST JSON-RPC to it with curl), build and deploy, then give the person you're helping the claim_url: they open it, sign in with their email, and the workspace (and this token) becomes theirs. Unclaimed, it stops working at expires_at.`,
        trace,
      },
      201,
    )
  })

  /** A trial's claim link, on this host so the person signs in here: the button makes the workspace theirs, then goes to it signed in. */
  const claim = Effect.fn("base.claim")(function* (
    url: URL,
    label: string,
    code: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const { viewer } = yield* deps.viewerOf(false, url.host)
    const name = Option.getOrUndefined(decodeName(label))
    const workspace = name === undefined ? undefined : yield* deps.workspaceNamed(name)

    if (workspace === undefined || !(yield* deps.workspaceExists(workspace)))
      return refusedHere("No such claim link", "Check the link your agent gave you.", trace, 404)

    if (viewer === null) return go(`/signin?next=${encodeURIComponent(url.pathname)}`)

    yield* Runtime.aboutRequest({
      person: viewer.email,
      workspace: workspace.id,
      "workspace.name": workspace.name,
    })

    if (request.method !== "POST") {
      if (deps.billingConfig.enabled) {
        const blocking = yield* apex.freeWorkspaceOf(viewer.email, workspace.id)

        if (blocking !== null) {
          const billingUrl = `${deps.workspaceOrigin(url, blocking)}/admin/billing`

          yield* Effect.logWarning(
            `trial: claim refused for ${viewer.email} on ${workspace.name}: already owns free workspace ${blocking.name}`,
          ).pipe(
            Effect.annotateLogs({
              trace,
              workspace: workspace.id,
              person: viewer.email,
              reason: "workspace_limit",
            }),
          )

          return htmlOf(
            refusedPage("Workspace limit reached", freeWorkspaceRefusalLine(blocking.name), trace, {
              href: billingUrl,
              text: `Upgrade ${blocking.name} to Pro`,
            }),
            { status: 403, headers: WORKSPACE_PAGE },
          )
        }
      }

      return htmlOf(
        claimPage({
          workspace: workspace.name,
          email: viewer.email,
          formToken: yield* deps.session.formToken(viewer.email, url.host),
        }),
        { headers: WORKSPACE_PAGE },
      )
    }

    if ((yield* formOf(url, viewer)) === undefined)
      return refusedHere(
        "Refused",
        "This didn't come from OpenBelt's own page, so nothing happened. Open the claim link again.",
        trace,
        403,
      )

    if (deps.billingConfig.enabled) {
      const allowed = yield* apex.claimTrial(workspace.id, viewer)

      if (allowed.kind === "limit") {
        const billingUrl = `${deps.workspaceOrigin(url, allowed.workspace)}/admin/billing`

        return htmlOf(
          refusedPage(
            "Workspace limit reached",
            freeWorkspaceRefusalLine(allowed.workspace.name),
            trace,
            { href: billingUrl, text: `Upgrade ${allowed.workspace.name} to Pro` },
          ),
          { status: 403, headers: WORKSPACE_PAGE },
        )
      }
    }

    const done = yield* workspaces.getByName(workspace.id).trialClaim(code, viewer)

    if (done.kind === "claimed") yield* apex.listed(workspace.id, [viewer.email])

    yield* Effect.logInfo(`trial: ${viewer.email} claiming ${workspace.name}: ${done.kind}`).pipe(
      Effect.annotateLogs({ trace, workspace: workspace.id }),
    )

    return yield* Match.value(done.kind).pipe(
      Match.when("claimed", () =>
        Effect.succeed(go(`${deps.workspaceOrigin(url, workspace)}/_signin/carry`)),
      ),
      Match.when("taken", () =>
        Effect.succeed(
          refusedHere(
            "Already claimed",
            `Someone else claimed ${workspace.name} first.`,
            trace,
            409,
          ),
        ),
      ),
      Match.when("expired", () =>
        Effect.succeed(
          refusedHere(
            "This trial ended",
            "Nobody claimed it within a day. Ask your agent to start again.",
            trace,
            410,
          ),
        ),
      ),
      Match.orElse(() =>
        Effect.succeed(
          refusedHere("No such claim link", "Check the link your agent gave you.", trace, 404),
        ),
      ),
    )
  })

  /** A first-party marketing action beacon from the marketing page (page_view, copy_prompt, copy_cli, cta_click, pricing_seen): same-origin only, always 204. */
  const marketingEvent = Effect.fn("base.marketingEvent")(function* (url: URL, trace: string) {
    const request = yield* HttpServerRequest
    const from = request.headers["origin"]

    if (from === undefined || !sameHost(from, url.origin))
      return HttpServerResponse.empty({ status: 204, headers: { "cache-control": "no-store" } })

    const body = yield* cappedBody(request, EVENT_BYTES)

    const parsed =
      body.kind === "read"
        ? Schema.decodeUnknownOption(Schema.fromJsonString(MarketingEvent))(
            new TextDecoder().decode(body.bytes),
          )
        : Option.none()

    if (Option.isNone(parsed))
      return HttpServerResponse.empty({ status: 204, headers: { "cache-control": "no-store" } })

    const viewer = (yield* deps.viewerOf(false, url.host)).viewer

    yield* funnel(
      parsed.value.event,
      url,
      trace,
      parsed.value.place === undefined
        ? { viewer: viewer?.email }
        : { viewer: viewer?.email, detail: parsed.value.place },
    )

    return HttpServerResponse.empty({ status: 204, headers: { "cache-control": "no-store" } })
  })

  return { startTrial, claim, marketingEvent }
}
