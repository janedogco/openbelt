import { cappedBody } from "../objects/app/index.ts"
import { ALLOWED_PARAM, authorizeRequestOf } from "./base.ts"
import { frameSignIn } from "../web/frame/index.ts"
import {
  browserOf,
  clientAddress,
  crossOrigin,
  fieldsOf,
  htmlOf,
  localPath,
  pathOf,
  WORKSPACE_PAGE,
} from "../lib/http.ts"
import { inboxOf } from "../auth/inbox.ts"
import { loginKey } from "../auth/login.ts"
import { emailOf, type Workspace } from "@openbelt/model"
import {
  CLEARED_OIDC_COOKIE,
  isRegisteredProviderSlug,
  OIDC_COOKIE,
  oidcCookie,
  providerButtons,
  providerNameOf,
  type ProviderSlug,
} from "../auth/oidc.ts"
import {
  ATTEMPT_COOKIE,
  attemptCookie,
  inForeignFrame,
  CLEARED_COOKIE,
  COOKIE,
  REMEMBERED_COOKIE,
  REMEMBERED_DAYS,
  sessionCookie,
} from "../auth/session.ts"
import { refusedPage, signInPage, type SignInView } from "../web/pages/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import { openClaimRoute } from "./auth-claim.ts"
import { type GatewayContext } from "./context.ts"
import { signInFooterNotes } from "./helpers.ts"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"

/** /_signin/<provider> starts a provider's sign-in, /callback is its answer, /other the page that asks about another email (oidc.ts). */
const providerPathOf = (path: string) => {
  const [, slug, step] = /^\/_signin\/([a-z0-9-]+)(?:\/(callback|other))?$/.exec(path) ?? []

  if (slug === undefined || !isRegisteredProviderSlug(slug)) return null

  return { slug, step: step === "callback" || step === "other" ? step : "start" } as const
}

/** Sign-in codes one address may ask for in an hour, across every host: each is an email someone receives. */
const CODES_PER_ADDRESS = 30

/** Where someone signs in: a workspace's host, or the base host (no workspace in its name, under email sign-in). */
type SignInPlace =
  | { readonly kind: "workspace"; readonly workspace: Workspace }
  | { readonly kind: "apex" }

const signInHtml = (view: SignInView, status = 200) =>
  htmlOf(signInPage(view, signInFooterNotes(view.workspace)), { status, headers: WORKSPACE_PAGE })

/** A new server's claim link on the workspace host (claims.ts): /claim/<code>. */
export const CLAIM_PATH = /^\/claim\/([0-9a-f]{32})$/

/** The workspace host's sign-in pages under OPENBELT_SIGNIN=email: the email asked for, the code typed, an admin's link, signing out. */
export const SIGN_IN_ROUTE = /^\/(signin(\/(code|link))?|signout)$/

/** The email an agent's sign-in link hints at (login_hint on /_oauth/authorize), when next is that link: on this host, or
 *  carried here from a workspace host's sign-in (/start/carry, whose own next is the workspace's authorize link). */
const hintedEmail = (next: string, origin: string) => {
  if (!URL.canParse(next, origin)) return undefined

  const to = new URL(next, origin)

  if (to.origin !== origin) return undefined

  const inner = to.searchParams.get("next") ?? ""

  const link =
    to.pathname === "/start/carry" && URL.canParse(inner, origin) ? new URL(inner, origin) : to

  return link.pathname === "/_oauth/authorize"
    ? emailOf(link.searchParams.get("login_hint") ?? "")
    : undefined
}

export const openGatewayAuth = (ctx: GatewayContext) => {
  const { workspaces, apex, session, baseOf, hereOf, frontDoor, viewerOf, rememberVisit } = ctx

  const landing = (workspace: Workspace, workspaceOrigin: string, next: string) => {
    if (!URL.canParse(next, workspaceOrigin)) return { kind: "here" as const, path: "/" }

    const to = new URL(next, workspaceOrigin)
    const from = new URL(workspaceOrigin)

    if (to.origin === from.origin) return { kind: "here" as const, path: pathOf(to) }

    const there = hereOf(to.hostname)

    if (
      to.protocol !== from.protocol ||
      to.port !== from.port ||
      there === undefined ||
      !there.onBase ||
      there.name !== workspace.name
    )
      return { kind: "here" as const, path: "/" }

    return there.place.kind === "app"
      ? { kind: "app" as const, origin: to.origin, path: pathOf(to) }
      : { kind: "here" as const, path: pathOf(to) }
  }

  const goOnInWorkspace = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    next: string,
    carried: string | null,
    cookie: string | null,
    attempt: string,
  ) {
    const to = landing(workspace, workspaceOrigin, next)

    const headers =
      cookie === null
        ? { "cache-control": "no-store" }
        : { "cache-control": "no-store", "set-cookie": cookie }

    if (to.kind === "here") return HttpServerResponse.redirect(to.path, { status: 303, headers })

    // A ticket only for the browser the app's host sent here (its attempt): without one, the app's host starts it again.
    const ticket =
      carried === null || attempt === ""
        ? null
        : yield* workspaces
            .getByName(workspace.id)
            .loginHandoff(carried, new URL(to.origin).host, attempt)

    return HttpServerResponse.redirect(
      ticket === null
        ? `${to.origin}${to.path}`
        : `${to.origin}/_signin/return?ticket=${ticket}&to=${encodeURIComponent(to.path)}`,
      { status: 303, headers },
    )
  })

  /**
   * The sign-in pages (OPENBELT_SIGNIN=email): /signin, /signin/code, /signin/link and /signout, on a workspace's host (its people,
   * its sessions) or on the base host (anyone, the base host's own sessions, no links).
   */
  const signInRoute = Effect.fn("gateway.signIn")(function* (
    place: SignInPlace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const path = url.pathname
    const workspace = place.kind === "workspace" ? place.workspace.name : "OpenBelt"
    const logged = place.kind === "workspace" ? place.workspace.id : "OpenBelt"
    const login = apex

    const linked = place.kind === "workspace" ? workspaces.getByName(place.workspace.id) : undefined

    const page = signInHtml

    /** The agent whose sign-in link `next` is, on the base host: the request, and who it is as the consent page names it. */
    const agentOf = Effect.fnUntraced(function* (next: string) {
      if (place.kind !== "apex" || !URL.canParse(next, url.origin)) return null

      const to = new URL(next, url.origin)

      if (to.origin !== url.origin || to.pathname !== "/_oauth/authorize") return null

      const asked = authorizeRequestOf(to)

      if (Option.isNone(asked)) return null

      const checked = yield* apex.oauthCheck(asked.value, url.origin)

      return checked.kind === "consent"
        ? {
            asked: asked.value,
            shown: { name: checked.client.name, redirectHost: checked.redirectHost },
          }
        : null
    })

    /** What a base host sign-in page adds (settings.ts SignInExtras): the agent it allows, and the providers it offers. */
    const extrasOf = Effect.fnUntraced(function* (next: string) {
      const agent = yield* agentOf(next)

      return {
        agent: agent?.shown ?? null,
        providers: place.kind === "apex" ? yield* providerButtons() : [],
      }
    })

    /** Where someone goes on to after signing in: an agent's link they allowed there carries that (base.ts ALLOWED_PARAM). */
    const allowedNext = Effect.fnUntraced(function* (email: string, next: string, allow: boolean) {
      const agent = allow ? yield* agentOf(next) : null

      if (agent === null) return next

      const to = new URL(next, url.origin)

      to.searchParams.set(ALLOWED_PARAM, yield* apex.oauthPend(email, agent.asked))

      return `${to.pathname}${to.search}`
    })

    const goOn = (next: string, carried: string | null, cookie: string | null, attempt: string) =>
      place.kind === "workspace"
        ? goOnInWorkspace(place.workspace, workspaceOrigin, next, carried, cookie, attempt)
        : Effect.succeed(
            HttpServerResponse.redirect(localPath(next, url.origin), {
              status: 303,
              headers:
                cookie === null
                  ? { "cache-control": "no-store" }
                  : { "cache-control": "no-store", "set-cookie": cookie },
            }),
          )

    if ((request.method === "GET" || request.method === "HEAD") && path === "/signin") {
      const next = url.searchParams.get("next") ?? (place.kind === "workspace" ? "/" : "/start")
      const attempt = url.searchParams.get("attempt") ?? ""
      const reauth = url.searchParams.get("reauth") === "1"
      const who = yield* viewerOf(false, url.host)

      if (who.viewer !== null && !reauth) return yield* goOn(next, who.session, null, attempt)

      if (place.kind === "workspace" && request.headers["sec-fetch-dest"] === "iframe")
        return htmlOf(frameSignIn(url.href), {
          headers: {
            "cache-control": "no-store",
            "content-security-policy": "frame-ancestors 'self'",
            "x-frame-options": "SAMEORIGIN",
            "cross-origin-embedder-policy": "credentialless",
          },
        })

      if (place.kind === "workspace") return yield* carryFrom(place.workspace, url, reauth)

      const remembered = emailOf(request.cookies[REMEMBERED_COOKIE] ?? "")
      // An agent's sign-in link may say who it expects (OIDC's login_hint on /_oauth/authorize): offer that email, one
      // click from a code. A hint only fills the form: the code still goes to that address, and "Use another email" stays.
      const hinted = hintedEmail(next, url.origin)
      const offered = (reauth ? who.viewer?.email : undefined) ?? hinted ?? remembered
      const inspected = yield* session.inspect(request.cookies[COOKIE], url.host)

      // Why this browser has to sign in (again): a session lost with the email still remembered is one cookie gone; both gone is
      // the browser's storage cleared, or a browser that never signed in here.
      const why =
        inspected.kind === "refused"
          ? inspected.reason
          : inspected.session.kind === "person"
            ? "session ended"
            : "not a person's session"

      const shown = url.searchParams.has("another") ? undefined : offered

      const response = page({
        step: "email",
        workspace,
        next,
        attempt,
        email: shown ?? "",
        welcome: shown !== undefined && shown === remembered,
        problem: reauth && who.viewer !== null ? "Sign in again to confirm your identity." : null,
        ...(yield* extrasOf(next)),
      })

      if (request.method === "HEAD") return response

      yield* Effect.logInfo(
        `sign-in: signed-out visitor at /signin: ${why}; remembered email: ${remembered === undefined ? "no" : "yes"}`,
      ).pipe(
        Effect.annotateLogs({
          trace,
          workspace: logged,
          browser: browserOf(request.headers["user-agent"]),
          next: URL.canParse(next, url.origin) ? new URL(next, url.origin).pathname : "",
        }),
      )

      const visit = yield* platformPlugins.funnel().funnel("signin", url, trace)

      return platformPlugins.funnel().keepSource(response, visit)
    }

    const checkSignInBefore = Effect.fnUntraced(function* (
      targetEmail: string,
      targetNext: string,
      targetAttempt: string,
      clearOidc = false,
    ) {
      const checked = yield* platformPlugins.hooks.trigger("signin.before", {
        workspace: workspace ?? "base",
        workspaceId: place.kind === "workspace" ? place.workspace.id : undefined,
        email: targetEmail,
      })

      if (checked.denyReason === undefined) return undefined

      const res = page(
        {
          step: "email",
          workspace,
          next: targetNext,
          attempt: targetAttempt,
          email: targetEmail,
          problem: checked.denyReason,
          ...(yield* extrasOf(targetNext)),
        },
        403,
      )

      return clearOidc ? HttpServerResponse.setHeader(res, "set-cookie", CLEARED_OIDC_COOKIE) : res
    })

    /** Signed in with a provider (straight from it, or after Continue as ...): the session, the remembered email, on to `went`. */
    const providerSignedIn = Effect.fnUntraced(function* (
      slug: ProviderSlug,
      done: {
        readonly email: string
        readonly session: string
        readonly until: number
        readonly went: {
          readonly next: string
          readonly attempt: string
          readonly allow: boolean
        }
      },
    ) {
      const denied = yield* checkSignInBefore(done.email, done.went.next, done.went.attempt, true)

      if (denied !== undefined) {
        const parent = yield* loginKey(done.session)

        if (parent !== null) yield* apex.browserEnd(parent)

        return denied
      }

      const signedInWith = yield* providerNameOf(slug)

      yield* Effect.logInfo(`sign-in: ${done.email} signed in with ${signedInWith}`).pipe(
        Effect.annotateLogs({ trace, workspace: logged }),
      )

      yield* platformPlugins.funnel().funnel("signed_in", undefined, trace, {
        email: done.email,
        detail: `with ${signedInWith}`,
      })

      yield* platformPlugins.hooks.fire("signin.after", {
        workspace: workspace ?? "base",
        workspaceId: place.kind === "workspace" ? place.workspace.id : undefined,
        email: done.email,
        method: "oidc",
      })

      const sealed = yield* session.seal({
        kind: "person",
        session: done.session,
        host: url.host,
        until: done.until,
      })

      const answer = yield* goOn(
        yield* allowedNext(done.email, done.went.next, done.went.allow),
        done.session,
        sessionCookie(sealed, done.until),
        done.went.attempt,
      )

      return HttpServerResponse.setCookieUnsafe(
        HttpServerResponse.setCookieUnsafe(answer, REMEMBERED_COOKIE, done.email, {
          path: "/",
          secure: true,
          httpOnly: true,
          sameSite: "lax",
          maxAge: Duration.days(REMEMBERED_DAYS),
        }),
        OIDC_COOKIE,
        "",
        { path: "/", secure: true, httpOnly: true, sameSite: "lax", maxAge: 0 },
      )
    })

    // A provider's sign-in page, its answer, or the page that asks about another email: /_signin/<provider>[/callback|/other].
    const signInWith = providerPathOf(path)

    // A provider sent someone back (oidc.ts): signed in as the email it vouches for, like a code; or the sign-in page again, saying so.
    if (request.method === "GET" && signInWith?.step === "callback" && place.kind === "apex") {
      const slug = signInWith.slug
      const name = yield* providerNameOf(slug)

      const done = yield* apex.oidcFinish({
        provider: slug,
        origin: url.origin,
        state: url.searchParams.get("state") ?? "",
        kept: request.cookies[OIDC_COOKIE] ?? "",
        code: url.searchParams.get("code") ?? "",
      })

      if (done.kind === "refused") {
        yield* Effect.logWarning(`sign-in: ${name} sign-in refused: ${done.why}`).pipe(
          Effect.annotateLogs({ trace, workspace: logged }),
        )

        const next = done.went?.next ?? "/start"

        return HttpServerResponse.setHeader(
          page(
            {
              step: "email",
              workspace,
              next,
              attempt: done.went?.attempt ?? "",
              email: "",
              problem: url.searchParams.has("error")
                ? `${name} sign-in was cancelled. Try again, or use your email.`
                : `${name} sign-in didn't work. Try again, or use your email.`,
              ...(yield* extrasOf(next)),
            },
            400,
          ),
          "set-cookie",
          CLEARED_OIDC_COOKIE,
        )
      }

      if (done.kind === "other") {
        yield* Effect.logInfo(
          `sign-in: ${name} vouched for another email than the form's; asking before signing it in`,
        ).pipe(Effect.annotateLogs({ trace, workspace: logged }))

        return HttpServerResponse.setHeader(
          page({
            step: "provider_other",
            provider: { slug, name },
            workspace,
            next: done.went.next,
            attempt: done.went.attempt,
            email: done.email,
            asked: done.asked,
            ticket: done.ticket,
            agent: done.went.allow ? ((yield* agentOf(done.went.next))?.shown ?? null) : null,
          }),
          "set-cookie",
          CLEARED_OIDC_COOKIE,
        )
      }

      return yield* providerSignedIn(slug, done)
    }

    if (linked === undefined && path === "/signin/link")
      return HttpServerResponse.text("Not found.\n", { status: 404 })

    if (request.method === "GET" && path === "/signin/link" && linked !== undefined) {
      const ticket = url.searchParams.get("t") ?? ""
      const email = ticket === "" ? null : yield* linked.loginLinkFor(ticket)

      return email === null
        ? page(
            {
              step: "gone",
              workspace,
              message:
                "It was used already, or it's more than 15 minutes old. Ask whoever made it for another, or sign in with your email.",
            },
            410,
          )
        : page({ step: "link", workspace, email, ticket })
    }

    if (request.method !== "POST")
      return HttpServerResponse.text(`${request.method} ${path}: POST it\n`, { status: 405 })

    if (crossOrigin(request.headers, url.origin) !== undefined)
      return htmlOf(
        refusedPage(
          "Refused",
          "This form didn't come from this OpenBelt's own page, so nothing happened. Open the sign-in page and try again.",
          trace,
        ),
        { status: 403, headers: WORKSPACE_PAGE },
      )

    const body = yield* cappedBody(request, 10_000)

    if (body.kind !== "read")
      return HttpServerResponse.text("The form is over 10 KB.\n", { status: 400 })

    const form = fieldsOf(new TextDecoder().decode(body.bytes), request.headers["content-type"])
    const next = form["next"] ?? (place.kind === "workspace" ? "/" : "/start")
    const attempt = form["attempt"] ?? ""

    if (path === "/signout") {
      const who = yield* viewerOf(false, url.host)

      const opened = yield* session.open(request.cookies[COOKIE], url.host)
      const signingOut = opened?.kind === "person" ? opened.session : null

      if (signingOut !== null) {
        const parent =
          place.kind === "apex"
            ? yield* loginKey(signingOut)
            : yield* workspaces.getByName(place.workspace.id).loginParent(signingOut)

        if (parent !== null) {
          const affected = yield* apex.browserEnd(parent)

          for (const id of affected) yield* workspaces.getByName(id).loginEndParent(parent)
        } else if (place.kind === "workspace") {
          yield* workspaces.getByName(place.workspace.id).loginSignOut(signingOut)
        }

        yield* Effect.logInfo(`sign-in: ${who.viewer?.email ?? "someone"} signed out`).pipe(
          Effect.annotateLogs({ trace, workspace: logged }),
        )
      }

      if (place.kind === "workspace")
        return HttpServerResponse.redirect(
          `${url.protocol}//${baseOf(url.hostname)}${url.port === "" ? "" : `:${url.port}`}/signedout`,
          {
            status: 303,
            headers: { ...WORKSPACE_PAGE, "set-cookie": CLEARED_COOKIE },
          },
        )

      const door = yield* frontDoor()

      return htmlOf(
        signInPage(
          { step: "signed_out", workspace, door: door?.email ?? null },
          signInFooterNotes(workspace),
        ),
        {
          headers: { ...WORKSPACE_PAGE, "set-cookie": CLEARED_COOKIE },
        },
      )
    }

    if (path === "/signin/link" && linked !== undefined) {
      const ticket = form["t"] ?? ""
      const linkEmail = ticket === "" ? null : yield* linked.loginLinkFor(ticket)

      if (linkEmail !== null) {
        const denied = yield* checkSignInBefore(linkEmail, next, attempt)

        if (denied !== undefined) return denied
      }

      const redeemed = yield* linked.loginRedeemLink(ticket)

      if (redeemed.kind === "gone")
        return page(
          {
            step: "gone",
            workspace,
            message:
              "It was used already, or it's more than 15 minutes old. Ask whoever made it for another, or sign in with your email.",
          },
          410,
        )

      yield* Effect.logInfo("sign-in: someone signed in with a link").pipe(
        Effect.annotateLogs({ trace, workspace: logged }),
      )

      if (linkEmail !== null) {
        yield* platformPlugins.hooks.fire("signin.after", {
          workspace,
          workspaceId: place.kind === "workspace" ? place.workspace.id : undefined,
          email: linkEmail,
          method: "link",
        })
      }

      return yield* goOn(
        "/",
        redeemed.session,
        yield* session
          .seal({
            kind: "person",
            session: redeemed.session,
            host: url.host,
            until: redeemed.until,
          })
          .pipe(Effect.map((sealed) => sessionCookie(sealed, redeemed.until))),
        "",
      )
    }

    if (place.kind === "workspace")
      return HttpServerResponse.redirect(
        `/signin?${new URLSearchParams({ next, attempt }).toString()}`,
        { status: 303 },
      )

    // Allowed on this page: the agent its next is (an agent's sign-in page's forms carry allow=1, settings.ts).
    const allow = form["allow"] === "1"

    if (signInWith?.step === "other" && place.kind === "apex") {
      const done = yield* apex.oidcOther(form["t"] ?? "")

      if (done.kind === "gone")
        return page(
          {
            step: "email",
            workspace,
            next,
            attempt,
            email: "",
            problem: "That sign-in is over 10 minutes old, or was used. Sign in again.",
            ...(yield* extrasOf(next)),
          },
          410,
        )

      return yield* providerSignedIn(signInWith.slug, done)
    }

    if (signInWith?.step === "start") {
      yield* platformPlugins
        .funnel()
        .funnel(
          signInWith.slug === "google" ? "google" : "sso",
          undefined,
          trace,
          signInWith.slug === "google" || signInWith.slug === "sso"
            ? undefined
            : { detail: signInWith.slug },
        )

      const started = yield* apex.oidcStart({
        provider: signInWith.slug,
        origin: url.origin,
        next,
        attempt,
        allow,
        hint: emailOf(form["email"] ?? "") ?? null,
      })

      if (started === null) {
        const failedName = yield* providerNameOf(signInWith.slug)
        const buttons = yield* providerButtons()

        return page(
          {
            step: "email",
            workspace,
            next,
            attempt,
            email: "",
            problem: `${failedName} sign-in isn't working right now: use your email.`,
            ...(yield* extrasOf(next)),
            providers: buttons.filter((p) => p.slug !== signInWith.slug),
          },
          503,
        )
      }

      return HttpServerResponse.redirect(started.location, {
        status: 303,
        headers: { "cache-control": "no-store", "set-cookie": oidcCookie(started.state) },
      })
    }

    const email = emailOf(form["email"] ?? "")

    if (email === undefined)
      return page(
        {
          step: "email",
          workspace,
          next,
          attempt,
          email: form["email"] ?? "",
          problem: "That isn't an email address: type one like ada@acme.com.",
          ...(yield* extrasOf(next)),
        },
        400,
      )

    if (path === "/signin") {
      const asked = yield* apex.codeAllow(
        clientAddress(request.headers, Option.getOrUndefined(request.remoteAddress)),
        CODES_PER_ADDRESS,
      )

      if (!asked.ok) {
        yield* platformPlugins.funnel().funnel("code_failed", undefined, trace, {
          email,
          detail: "rate_limited",
        })

        return page(
          {
            step: "email",
            workspace,
            next,
            attempt,
            email,
            problem: `${CODES_PER_ADDRESS} codes were asked for from your network in the last hour, the most it may. Try again in ${Math.ceil(asked.retryAfter / 60)} min.`,
            ...(yield* extrasOf(next)),
          },
          429,
        )
      }

      const denied = yield* checkSignInBefore(email, next, attempt)

      if (denied !== undefined) return denied

      const [started, inbox] = yield* Effect.all(
        [login.loginStart(workspace, email, trace), inboxOf(email)],
        { concurrency: "unbounded" },
      )

      yield* platformPlugins.funnel().funnel("code", undefined, trace, { email })

      return page({
        step: "code",
        workspace,
        next,
        attempt,
        email,
        problem: null,
        inbox: started.fixed ? null : inbox,
        fixed: started.fixed,
        agent: allow ? ((yield* agentOf(next))?.shown ?? null) : null,
      })
    }

    const finished = yield* login.loginFinish(email, form["code"] ?? "")

    if (finished.kind === "wrong") {
      yield* platformPlugins.funnel().funnel("code_failed", undefined, trace, {
        email,
        detail: finished.reason,
      })

      const isFixed = finished.fixed === true

      return page(
        {
          step: "code",
          workspace,
          next,
          attempt,
          email,
          problem: isFixed
            ? "That code didn't work. Check it and try again."
            : "That code didn't work. Check it, or send another.",
          inbox: isFixed ? null : yield* inboxOf(email),
          fixed: isFixed,
          agent: allow ? ((yield* agentOf(next))?.shown ?? null) : null,
        },
        400,
      )
    }

    yield* Effect.logInfo(`sign-in: ${email} signed in with a code`).pipe(
      Effect.annotateLogs({ trace, workspace: logged, person: email }),
    )

    yield* platformPlugins.funnel().funnel("signed_in", undefined, trace, {
      email,
      detail: "with a code",
    })

    yield* platformPlugins.hooks.fire("signin.after", {
      workspace: workspace ?? "base",
      email,
      method: "code",
    })

    const sealed = yield* session.seal({
      kind: "person",
      session: finished.session,
      host: url.host,
      until: finished.until,
    })

    const answer = yield* goOn(
      yield* allowedNext(email, next, allow),
      finished.session,
      sessionCookie(sealed, finished.until),
      attempt,
    )

    // Only the base host takes codes, so only it remembers who typed one.
    return place.kind === "apex"
      ? HttpServerResponse.setCookieUnsafe(answer, REMEMBERED_COOKIE, email, {
          path: "/",
          secure: true,
          httpOnly: true,
          sameSite: "lax",
          maxAge: Duration.days(REMEMBERED_DAYS),
        })
      : answer
  })

  /** An app's host receiving a session from the workspace host: the ticket is used up, and the session's cookie set on this host. */
  const signInReturn = Effect.fn("gateway.signInReturn")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
  ) {
    const request = yield* HttpServerRequest
    const to = localPath(url.searchParams.get("to") ?? "/", url.origin)

    const redeemed = yield* workspaces
      .getByName(workspace.id)
      .loginRedeemHandoff(
        url.searchParams.get("ticket") ?? "",
        url.host,
        request.cookies[ATTEMPT_COOKIE] ?? "",
      )

    if (redeemed.kind === "gone")
      return HttpServerResponse.redirect(
        `${workspaceOrigin}/signin?next=${encodeURIComponent(`${url.origin}${to}`)}`,
        { status: 303, headers: { "cache-control": "no-store" } },
      )

    const sealed = yield* session.seal({
      kind: "person",
      session: redeemed.session,
      host: url.host,
      until: redeemed.until,
    })

    return HttpServerResponse.redirect(to, {
      status: 303,
      headers: {
        "cache-control": "no-store",
        "set-cookie": sessionCookie(sealed, redeemed.until, inForeignFrame(request.headers)),
      },
    })
  })

  /**
   * The workspace's host starting to take a sign-in from the base host (Start building, base.ts): this browser gets a nonce, and the
   * base host is asked for a ticket made for it, so a ticket nobody's browser started here can't sign anyone in.
   */
  const carryFrom = Effect.fn("gateway.carryFrom")(function* (
    workspace: Workspace,
    url: URL,
    reauth = false,
  ) {
    const next = url.searchParams.get("next") ?? "/"
    const who = yield* viewerOf(false, url.host)

    if (who.viewer !== null && !reauth) {
      yield* rememberVisit(workspace, who.session)

      return yield* goOnInWorkspace(
        workspace,
        url.origin,
        next,
        who.session,
        null,
        url.searchParams.get("attempt") ?? "",
      )
    }

    const attempt = crypto
      .getRandomValues(new Uint8Array(32))
      .toBase64({ alphabet: "base64url", omitPadding: true })

    const port = url.port === "" ? "" : `:${url.port}`

    const asks = new URLSearchParams({
      workspace: workspace.name,
      attempt,
      next,
      appAttempt: url.searchParams.get("attempt") ?? "",
    })

    if (reauth) asks.set("reauth", "1")

    return HttpServerResponse.redirect(
      `${url.protocol}//${baseOf(url.hostname)}${port}/start/carry?${asks.toString()}`,
      {
        status: 303,
        headers: { "cache-control": "no-store", "set-cookie": attemptCookie(attempt) },
      },
    )
  })

  /** The workspace's host receiving a sign-in carried from the base host: the ticket, in the browser whose nonce it was made for. */
  const carried = Effect.fn("gateway.carried")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const to = url.searchParams.get("to") ?? "/"

    const redeemed = yield* workspaces
      .getByName(workspace.id)
      .loginRedeemCarry(
        url.searchParams.get("ticket") ?? "",
        url.host,
        request.cookies[ATTEMPT_COOKIE] ?? "",
      )

    if (redeemed.kind === "gone")
      return HttpServerResponse.redirect(`/signin?next=${encodeURIComponent(to)}`, {
        status: 303,
        headers: { "cache-control": "no-store" },
      })

    yield* Effect.logInfo("sign-in: someone's sign-in on the base host was carried here").pipe(
      Effect.annotateLogs({ trace, workspace: workspace.id }),
    )

    const sealed = yield* session.seal({
      kind: "person",
      session: redeemed.session,
      host: url.host,
      until: redeemed.until,
    })

    return yield* goOnInWorkspace(
      workspace,
      url.origin,
      to,
      redeemed.session,
      sessionCookie(sealed, redeemed.until),
      url.searchParams.get("appAttempt") ?? "",
    )
  })

  const claimRoute = openClaimRoute(ctx)

  return {
    signInRoute,
    signInReturn,
    carryFrom,
    carried,
    claimRoute,
  }
}
