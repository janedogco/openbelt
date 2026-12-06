import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { slugOf, workspaceNameFor, workspaceNameProblem } from "../objects/apex/index.ts"
import { createNewWorkspaceCheckout } from "../billing/index.ts"
import { htmlOf, WORKSPACE_PAGE } from "../lib/http.ts"
import { oidcCookie, PROVIDER_SLUGS } from "../auth/oidc.ts"
import { OWNER_SCHEDULE_FRESH_SESSION_MS } from "../objects/workspace/owner-schedules.ts"
import { WorkspaceId } from "@openbelt/model"
import { idOfNewWorkspace } from "../objects/apex/workspace-names.ts"
import { checkoutPendingPage, createWorkspacePage, outcomePage } from "../web/pages/index.ts"
import { funnel, keepSource } from "../objects/apex/funnel.ts"
import {
  type BaseShared,
  decodeName,
  go,
  refusedHere,
  remember,
  rememberedWorkspace,
  whoInvites,
} from "./base-shared.ts"

export const openBaseStart = (shared: BaseShared) => {
  const {
    deps,
    workspaces,
    apex,
    choicesOf,
    freeName,
    pickPage,
    decide,
    formOf,
    preferredWorkspace,
  } = shared

  /** Start building, in the browser: sign in, pick or make the workspace, and go to it. */
  const start = Effect.fn("base.start")(function* (url: URL, trace: string) {
    const request = yield* HttpServerRequest
    const { viewer, session } = yield* deps.viewerOf(false, url.host)
    const switching = url.searchParams.get("switch") === "1"

    if (request.method === "GET" && !switching) {
      const visit = yield* funnel("start", url, trace, { viewer: viewer?.email })

      if (viewer === null)
        return keepSource(
          go(`/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`),
          visit,
        )
    }

    if (viewer === null)
      return go(`/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`)

    if (request.method === "GET" && !switching) {
      const direct = yield* preferredWorkspace(viewer, session, request.cookies)

      if (direct !== undefined) {
        const standing = yield* workspaces.getByName(direct.id).standing(viewer.email)

        if (standing.status === "active")
          return remember(
            go(
              `${deps.workspaceOrigin(url, direct)}/?open=${encodeURIComponent(yield* deps.session.formToken(viewer.email, url.host))}`,
            ),
            viewer,
            direct,
          )
      }

      const choices = yield* choicesOf(viewer.email)
      const selected = choices.open.length === 1 ? choices.open[0] : undefined

      if (selected !== undefined && selected.standing.status === "active")
        return remember(
          go(
            `${deps.workspaceOrigin(url, selected.workspace)}/?open=${encodeURIComponent(yield* deps.session.formToken(viewer.email, url.host))}`,
          ),
          viewer,
          selected.workspace,
        )
    }

    const current =
      Option.getOrNull(Schema.decodeUnknownOption(WorkspaceId)(url.searchParams.get("current"))) ??
      (session === null ? null : yield* apex.browserLast(session))

    if (request.method === "GET" || request.method === "HEAD")
      return yield* pickPage(viewer, { kind: "browser", current }, null, null, url)

    const fields = yield* formOf(url, viewer)

    if (fields === undefined)
      return refusedHere(
        "Refused",
        "This choice didn't come from OpenBelt's own page, so nothing happened. Start again from the OpenBelt page.",
        trace,
        403,
      )

    const decided = yield* decide(viewer, fields, url, trace)

    if (decided.kind === "again")
      return yield* pickPage(
        viewer,
        { kind: "browser", current },
        decided.problem,
        decided.name,
        url,
      )

    if (decided.kind === "asked")
      return htmlOf(
        outcomePage({
          ok: true,
          title: `Asked to join ${decided.workspace.name}`,
          message: `${whoInvites(decided)} must invite you; they see your ask on ${decided.workspace.name}'s home page. Once they have, open ${deps.workspaceOrigin(url, decided.workspace)} and sign in.`,
        }),
        { headers: WORKSPACE_PAGE },
      )

    if (session !== null) yield* apex.browserVisit(session, decided.workspace.id)

    return remember(
      go(`${deps.workspaceOrigin(url, decided.workspace)}/_signin/carry`),
      viewer,
      decided.workspace,
    )
  })

  /** Create a new workspace (/start/new): starts a Pro Stripe Checkout when the person already uses their free workspace. */
  const startNew = Effect.fn("base.startNew")(function* (url: URL, trace: string) {
    const request = yield* HttpServerRequest
    const { viewer, session } = yield* deps.viewerOf(false, url.host)

    if (viewer === null)
      return go(`/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`)

    const all = yield* choicesOf(viewer.email)

    const freeLimit = deps.billingConfig.enabled
      ? (all.open.find(
          (o) =>
            o.standing.status === "active" && o.standing.admin && o.standing.plan === "personal",
        )?.workspace ?? null)
      : null

    const renderCreate = Effect.fnUntraced(function* (
      name: string,
      problem: string | null,
      status = 200,
    ) {
      return htmlOf(
        createWorkspacePage({
          formToken: yield* deps.session.formToken(viewer.email, url.host),
          name,
          backHref: "/start?switch=1",
          problem,
          freeWorkspace:
            freeLimit === null
              ? null
              : { name: freeLimit.name, origin: deps.workspaceOrigin(url, freeLimit) },
        }),
        { status, headers: WORKSPACE_PAGE },
      )
    })

    if (request.method === "GET" || request.method === "HEAD") {
      const requestedName = url.searchParams.get("name")?.trim() ?? ""

      const suggested =
        requestedName !== ""
          ? slugOf(requestedName)
          : yield* freeName(workspaceNameFor(viewer.email))

      const problem =
        url.searchParams.get("checkout") === "cancel"
          ? "Checkout was canceled. No workspace was created."
          : null

      return yield* renderCreate(suggested, problem, 200)
    }

    if (request.method !== "POST") return HttpServerResponse.text("Not found.\n", { status: 405 })

    const fields = yield* formOf(url, viewer)

    if (fields === undefined)
      return refusedHere(
        "Refused",
        "This choice didn't come from OpenBelt's own page, so nothing happened. Start again from the OpenBelt page.",
        trace,
        403,
      )

    const typed = fields["name"] ?? ""
    const slug = slugOf(typed)
    const name = Option.getOrUndefined(decodeName(slug))

    if (name === undefined)
      return yield* renderCreate(
        typed,
        workspaceNameProblem(typed, slug) ?? `"${typed}" can't be a workspace name`,
        400,
      )

    if (freeLimit === null) {
      const decided = yield* decide(viewer, { choice: "create", name }, url, trace)

      if (decided.kind === "again")
        return yield* renderCreate(decided.name ?? name, decided.problem, 400)

      if (decided.kind === "workspace") {
        if (session !== null) yield* apex.browserVisit(session, decided.workspace.id)

        return remember(
          go(`${deps.workspaceOrigin(url, decided.workspace)}/_signin/carry`),
          viewer,
          decided.workspace,
        )
      }

      return go("/start?switch=1")
    }

    const available = yield* apex.isNameAvailable(name)

    if (!available)
      return yield* renderCreate(yield* freeName(name), `${name} is taken: pick another name.`, 400)

    const id = idOfNewWorkspace(name)

    const checkout = yield* Effect.result(
      createNewWorkspaceCheckout(deps.billingConfig, id, name, viewer, url.origin),
    )

    if (Result.isFailure(checkout))
      return yield* renderCreate(name, checkout.failure.said ?? checkout.failure.message, 400)

    yield* Effect.logInfo(
      `base host: ${viewer.email} started Pro checkout for new workspace ${name} (${checkout.success.id})`,
    ).pipe(
      Effect.annotateLogs({
        trace,
        workspace: id,
        person: viewer.email,
        event: "billing_checkout",
        plan: "pro",
      }),
    )

    return go(checkout.success.url)
  })

  /** Return URL after Stripe Checkout for a new Pro workspace: waits briefly for the webhook, then enters the workspace. */
  const startCheckout = Effect.fn("base.startCheckout")(function* (url: URL, trace: string) {
    const { viewer, session } = yield* deps.viewerOf(false, url.host)

    if (viewer === null)
      return go(`/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`)

    const rawName = url.searchParams.get("workspace") ?? ""
    const name = Option.getOrUndefined(decodeName(rawName))

    if (name === undefined)
      return refusedHere("No such workspace", "Check the checkout return link.", trace, 400)

    const workspace = yield* deps.workspaceNamed(name)

    if (yield* deps.workspaceExists(workspace)) {
      const standing = yield* workspaces.getByName(workspace.id).standing(viewer.email)

      if (standing.status === "active") {
        if (session !== null) yield* apex.browserVisit(session, workspace.id)

        return remember(
          go(`${deps.workspaceOrigin(url, workspace)}/_signin/carry`),
          viewer,
          workspace,
        )
      }
    }

    return htmlOf(checkoutPendingPage(name), { headers: WORKSPACE_PAGE })
  })

  /**
   * GET /remix?from=<app>--<workspace>, from a public app's bar: sign in first, then the remix page (gateway.ts) on the host of
   * the person's workspace: the one this browser last used, or their only one. With several and none used last, or none yet, they pick or
   * make one at /start, and remix from the app's bar again.
   */
  const remix = Effect.fn("base.remix")(function* (url: URL) {
    const request = yield* HttpServerRequest
    const { viewer, session } = yield* deps.viewerOf(false, url.host)

    if (viewer === null)
      return go(`/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`)

    const choices = yield* choicesOf(viewer.email)

    const saved = Option.getOrUndefined(
      rememberedWorkspace(request.cookies["__Host-openbelt_last_workspace"] ?? ""),
    )

    const last =
      (session === null ? null : yield* apex.browserLast(session)) ??
      (saved?.email === viewer.email ? saved.workspace : null)

    const selected =
      choices.open.find((o) => o.workspace.id === last) ??
      (choices.open.length === 1 ? choices.open[0] : undefined)

    if (selected === undefined || selected.standing.status !== "active") return go("/start")

    // The workspace's own page: a browser not signed in on that host yet is sent through its sign-in, which this session answers.
    return remember(
      go(
        `${deps.workspaceOrigin(url, selected.workspace)}/remix?${new URLSearchParams({ from: url.searchParams.get("from") ?? "" }).toString()}`,
      ),
      viewer,
      selected.workspace,
    )
  })

  /**
   * A workspace's host asks for this browser's sign-in here (its /_signin/carry gave the browser a nonce): a one-time ticket the workspace
   * makes for them, for that host and nonce, if they may sign in there. The workspace's host takes it at /_signin/return.
   */
  const carry = Effect.fn("base.carry")(function* (url: URL, trace: string) {
    const { viewer, session } = yield* deps.viewerOf(false, url.host)
    const asked = url.searchParams.get("workspace") ?? ""
    const name = Option.getOrUndefined(decodeName(asked))
    const attempt = url.searchParams.get("attempt") ?? ""
    const next = url.searchParams.get("next") ?? "/"
    const reauth = url.searchParams.get("reauth") === "1"
    const info = session === null ? null : yield* apex.loginSessionInfo(session)

    const staleForReauth =
      reauth && (info === null || Date.now() - info.created > OWNER_SCHEDULE_FRESH_SESSION_MS)

    if (viewer === null || staleForReauth) {
      const askedProvider = url.searchParams.get("provider") ?? ""
      const provider = PROVIDER_SLUGS.find((p) => p === askedProvider)
      const reauthPrefix = reauth ? "reauth=1&" : ""

      if (provider !== undefined) {
        const cleanSearch = new URLSearchParams(url.search)

        cleanSearch.delete("provider")

        const carryNext = `${url.pathname}${cleanSearch.size > 0 ? `?${cleanSearch.toString()}` : ""}`

        const started = yield* apex.oidcStart({
          provider,
          origin: url.origin,
          next: carryNext,
          attempt: "",
          allow: false,
          hint: null,
        })

        if (started !== null)
          return HttpServerResponse.redirect(started.location, {
            status: 303,
            headers: { "cache-control": "no-store", "set-cookie": oidcCookie(started.state) },
          })

        return go(`/signin?${reauthPrefix}next=${encodeURIComponent(carryNext)}`)
      }

      return go(`/signin?${reauthPrefix}next=${encodeURIComponent(`${url.pathname}${url.search}`)}`)
    }

    yield* Runtime.aboutRequest({ person: viewer.email })

    const workspace = name === undefined ? undefined : yield* deps.workspaceNamed(name)

    if (workspace === undefined || !(yield* deps.workspaceExists(workspace)))
      return refusedHere(
        "No such workspace",
        `Nobody has made a workspace called ${asked} here.`,
        trace,
        404,
      )

    yield* Runtime.aboutRequest({ workspace: workspace.id, "workspace.name": workspace.name })

    const there = deps.workspaceOrigin(url, workspace)

    const parent = session === null ? null : yield* apex.browserVisit(session, workspace.id)

    if (parent === null) return go(`${there}/`)

    const ticket = yield* workspaces
      .getByName(workspace.id)
      .loginCarry(viewer.email, new URL(there).host, attempt, parent, info?.created ?? 0)

    // Signed in with Google: adopt their account picture in the background so sign-in carry doesn't wait on an outbound image fetch.
    if (ticket !== null)
      yield* Runtime.tell(
        Effect.gen(function* () {
          const picture = yield* apex.pictureOf(viewer.email)

          if (picture !== null)
            yield* workspaces.getByName(workspace.id).adoptPicture(viewer.email, picture)
        }).pipe(Effect.ignore),
      )

    if (ticket === null) {
      yield* Effect.logWarning(
        `sign-in: carry refused: ${viewer.email} is not in ${workspace.name}`,
      ).pipe(
        Effect.annotateLogs({
          trace,
          workspace: workspace.id,
          person: viewer.email,
          reason: "not_member",
        }),
      )

      return htmlOf(
        outcomePage({
          ok: false,
          title: "You don't have access",
          message: `You're signed in as ${viewer.email}, but you're not in ${workspace.name}. Ask an admin to invite you.`,
          action: { label: "Choose another workspace", href: `${url.origin}/start?switch=1` },
        }),
        { status: 403, headers: WORKSPACE_PAGE },
      )
    }

    return remember(
      go(
        `${there}/_signin/return?${new URLSearchParams({ ticket, to: next, appAttempt: url.searchParams.get("appAttempt") ?? "" }).toString()}`,
      ),
      viewer,
      workspace,
    )
  })

  return { start, startNew, startCheckout, remix, carry }
}
