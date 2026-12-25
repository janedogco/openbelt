/**
 * Browser-only consent route for owner-authorized personal schedules:
 *   GET  /owner-schedules/<app>/<fn>
 *   POST /owner-schedules/<app>/<fn>
 *
 * Modeled on gateway/oauth.ts (not set_secret): requires a real per-session browser cookie (refuses
 * header-only Tailscale/dev requests with no cookie), fresh sign-in verified directly inside
 * WorkspaceDO, strict Sec-Fetch-Site/Origin checks, frame-ancestors 'none', and a session-bound
 * form token pinned to the exact (codeDigest, epoch) rendered on the page.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { launchUrl } from "@openbelt/model/hosts"
import { isSlug, type Workspace } from "@openbelt/model"
import { htmlOf, sameHost, WORKSPACE_PAGE } from "../../../../lib/http.ts"
import AppDO, { cappedBody } from "../../../../objects/app/index.ts"
import { specFactsOf } from "../../../../objects/app/owner-schedules.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import { outcomePage, refusedPage } from "../../../../web/pages/index.ts"
import type {
  OwnerSchedulesGatewayDeps,
  OwnerSchedulesGatewayHandle,
} from "../../../contracts/owner-schedules.ts"
import { ownerSchedulePage } from "./page.ts"

const MAX_FORM_BYTES = 16_384

const refuse = (
  workspace: Workspace,
  title: string,
  message: string,
  trace: string,
  status: number,
) =>
  htmlOf(
    refusedPage(title, message, trace, {
      href: "/",
      text: `Go to ${workspace.name}`,
    }),
    { status, headers: WORKSPACE_PAGE },
  )

export const openOwnerSchedulesGateway = Effect.fn("ownerSchedules.openGateway")(function* (
  deps: OwnerSchedulesGatewayDeps,
): Effect.fn.Return<OwnerSchedulesGatewayHandle> {
  const workspaces = yield* WorkspaceDO
  const apps = yield* AppDO
  const { viewerOf, formToken, runOperation } = deps

  const formTokenFor = (
    sessionToken: string,
    app: string,
    fn: string,
    codeDigest: string,
    epoch: number,
    host: string,
  ) => formToken(`owner-schedule\0${sessionToken}\0${app}\0${fn}\0${codeDigest}\0${epoch}`, host)

  const route = Effect.fn("gateway.ownerScheduleRoute")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const ownerSchedAt = /^\/owner-schedules\/([^/]+)\/([^/]+)$/.exec(path)

    if (
      ownerSchedAt === null ||
      !isSlug(ownerSchedAt[1] ?? "") ||
      (request.method !== "GET" && request.method !== "POST")
    )
      return undefined

    const decodedFn = Option.liftThrowable(decodeURIComponent)(ownerSchedAt[2] ?? "")

    if (Option.isNone(decodedFn)) return HttpServerResponse.text("Bad request.\n", { status: 400 })

    const at = { app: ownerSchedAt[1] ?? "", fn: decodedFn.value }
    const seen = yield* viewerOf(false, url.host)

    if (seen.checked || seen.viewer === null) {
      if (request.method === "GET")
        return HttpServerResponse.redirect(
          `${workspaceOrigin}/signin?next=${encodeURIComponent(url.pathname + url.search)}`,
          { status: 302, headers: { "cache-control": "no-store" } },
        )

      return refuse(
        workspace,
        "Sign in required",
        "Sign in with your browser to approve an owner-authorized schedule.",
        trace,
        403,
      )
    }

    if (seen.session === null)
      return refuse(
        workspace,
        "Browser cookie session required",
        "Approving an owner-authorized schedule requires a per-session browser sign-in cookie (header-only auth is not accepted).",
        trace,
        403,
      )

    const sessionToken = seen.session
    const holder = workspaces.getByName(workspace.id)
    const panel = yield* holder.panelOf(at.app, seen.viewer)

    if (panel === null || panel.access === "none")
      return refuse(workspace, "Not found", "There's no app there that you can see.", trace, 404)

    if (panel.access !== "manage")
      return refuse(
        workspace,
        "Owner only",
        `Only the owner of ${at.app} may approve its personal schedules.`,
        trace,
        403,
      )

    const facts = yield* apps.getByName(panel.record.id).ownerScheduleFacts()
    const spec = specFactsOf(facts, at.fn)
    const entry = facts.schedules.find((s) => s.fn === at.fn)
    const back = launchUrl(workspaceOrigin, at.app)

    if (spec === null || entry === undefined)
      return refuse(
        workspace,
        "Schedule not ready",
        `${at.app} has no live "as": "owner" schedule named "${at.fn}".`,
        trace,
        409,
      )

    if (panel.view !== "private")
      return refuse(
        workspace,
        "Private app required",
        `${at.app} must be set to Private visibility before approving an owner-authorized schedule.`,
        trace,
        409,
      )

    if (facts.hasPublic || facts.hasWritable || facts.hasWebhooks)
      return refuse(
        workspace,
        "App not eligible",
        `${at.app} cannot enable owner-authorized schedules while it declares "public", "writable", or "webhooks" in openbelt.json.`,
        trace,
        409,
      )

    if (request.method === "POST") {
      const from = request.headers["origin"]

      if (
        request.headers["sec-fetch-site"] !== "same-origin" ||
        from === undefined ||
        !sameHost(from, url.origin)
      )
        return refuse(
          workspace,
          "Refused",
          "This approval did not come from OpenBelt's own approval page, so nothing was changed.",
          trace,
          403,
        )

      const body = yield* cappedBody(request, MAX_FORM_BYTES)

      if (body.kind !== "read")
        return refuse(workspace, "Refused", "The form submission is too large.", trace, 400)

      const fields = Object.fromEntries(new URLSearchParams(new TextDecoder().decode(body.bytes)))
      const postedDigest = fields["codeDigest"] ?? ""
      const postedEpoch = Number(fields["epoch"] ?? "")

      if (postedDigest !== spec.codeDigest || postedEpoch !== spec.epoch)
        return refuse(
          workspace,
          "App changed",
          "The app's functions, config, or secrets changed while this page was open. Reload and review the updated schedule before approving.",
          trace,
          409,
        )

      const expectedToken = yield* formTokenFor(
        sessionToken,
        at.app,
        at.fn,
        spec.codeDigest,
        spec.epoch,
        url.host,
      )

      if ((fields["form"] ?? "") !== expectedToken)
        return refuse(
          workspace,
          "Refused",
          "This approval token does not match your browser session. Reload the page and try again.",
          trace,
          403,
        )

      if (fields["decision"] === "revoke") {
        const res = yield* runOperation(
          workspace,
          seen.viewer,
          "owner_schedule_revoke",
          { app: at.app, fn: at.fn },
          trace,
          workspaceOrigin,
        )

        if (res.status >= 400) {
          const err =
            "error" in res.body && Predicate.isString(res.body.error)
              ? res.body.error
              : "Could not revoke"

          return refuse(workspace, "Could not revoke", err, trace, res.status)
        }

        return htmlOf(
          outcomePage({
            ok: true,
            title: "Schedule revoked",
            message: `${at.app}.${at.fn} will no longer run with your personal credentials.`,
            action: { label: `Open ${at.app}`, href: back },
          }),
          { headers: WORKSPACE_PAGE },
        )
      }

      if (fields["decision"] !== "approve")
        return refuse(workspace, "Refused", "Unknown form action.", trace, 400)

      const granted = yield* holder.grantOwnerScheduleFromBrowser({
        appName: at.app,
        scheduleFn: at.fn,
        sessionToken,
        facts: spec,
      })

      if (!granted.ok) {
        if (granted.code === "reauth")
          return HttpServerResponse.redirect(
            `${workspaceOrigin}/signin?reauth=1&next=${encodeURIComponent(url.pathname + url.search)}`,
            { status: 303, headers: { "cache-control": "no-store" } },
          )

        return refuse(
          workspace,
          "Could not approve",
          granted.reason,
          trace,
          granted.code === "denied" || granted.code === "cookie_required" ? 403 : 409,
        )
      }

      return htmlOf(
        outcomePage({
          ok: true,
          title: "Schedule approved",
          message: `${at.app}.${at.fn} is now approved for code digest ${spec.codeDigest.slice(0, 12)} (epoch ${spec.epoch}).`,
          action: { label: `Open ${at.app}`, href: back },
        }),
        { headers: WORKSPACE_PAGE },
      )
    }

    if (request.method !== "GET")
      return refuse(workspace, "Method not allowed", "Open this page in your browser.", trace, 405)

    const grants = yield* holder.ownerScheduleGrantsForApp(panel.record.id)
    const current = grants.find((g) => g.fn === at.fn)

    const approved =
      current !== undefined &&
      current.codeDigest === spec.codeDigest &&
      current.epoch === spec.epoch &&
      JSON.stringify([...current.tools].toSorted((a, b) => a.localeCompare(b))) ===
        JSON.stringify([...spec.tools].toSorted((a, b) => a.localeCompare(b))) &&
      current.aiEnabled === spec.aiEnabled &&
      JSON.stringify([...current.aiFunctions].toSorted((a, b) => a.localeCompare(b))) ===
        JSON.stringify([...spec.aiFunctions].toSorted((a, b) => a.localeCompare(b)))

    return htmlOf(
      ownerSchedulePage({
        app: at.app,
        fn: at.fn,
        email: seen.viewer.email,
        color: panel.color,
        icon: panel.icon,
        cron: entry.cron,
        timezone: entry.timezone,
        tools: spec.tools,
        aiEnabled: spec.aiEnabled,
        aiFunctions: spec.aiFunctions,
        codeDigest: spec.codeDigest,
        epoch: spec.epoch,
        approved,
        form: yield* formTokenFor(
          sessionToken,
          at.app,
          at.fn,
          spec.codeDigest,
          spec.epoch,
          url.host,
        ),
        back,
      }),
      { headers: WORKSPACE_PAGE },
    )
  })

  return { route }
})
