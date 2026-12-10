// Claim-link route (/claim/<code>) split out of auth.ts to stay under the 1000-line file cap.
import { emailOf, type Workspace } from "@openbelt/model"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { sessionCookie } from "../auth/session.ts"
import { crossOrigin, fieldsOf, htmlOf, WORKSPACE_PAGE } from "../lib/http.ts"
import { cappedBody } from "../objects/app/index.ts"
import { refusedPage, signInPage, type SignInView } from "../web/pages/index.ts"
import { signInFooterNotes } from "./helpers.ts"
import { type GatewayContext } from "./context.ts"

const CLAIM_GONE = {
  wrong: "There's no such claim link. Check the link the server printed.",
  used: "Someone claimed this workspace already. Sign in with your email.",
  expired: "It expired. Run openbelt server claim on the server for a new one.",
} as const

const signInHtml = (view: SignInView, status = 200) =>
  htmlOf(signInPage(view, signInFooterNotes(view.workspace)), { status, headers: WORKSPACE_PAGE })

export const openClaimRoute = (ctx: GatewayContext) => {
  const { workspaces, session } = ctx

  return Effect.fn("gateway.claim")(function* (
    workspace: Workspace,
    url: URL,
    code: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const owner = workspaces.getByName(workspace.id)

    const gone = (why: "wrong" | "used" | "expired") =>
      signInHtml(
        {
          step: "gone",
          workspace: workspace.name,
          message: CLAIM_GONE[why],
        },
        why === "wrong" ? 404 : 410,
      )

    if (request.method !== "POST") {
      const usable = yield* owner.ownerClaimUsable(code)

      return usable === "open"
        ? signInHtml({ step: "claim", workspace: workspace.name, problem: null })
        : gone(usable)
    }

    if (crossOrigin(request.headers, url.origin) !== undefined)
      return htmlOf(
        refusedPage(
          "Refused",
          "This form didn't come from this OpenBelt's own page, so nothing happened. Open the claim link again.",
          trace,
        ),
        { status: 403, headers: WORKSPACE_PAGE },
      )

    const body = yield* cappedBody(request, 10_000)

    const email =
      body.kind === "read"
        ? emailOf(
            fieldsOf(new TextDecoder().decode(body.bytes), request.headers["content-type"])[
              "email"
            ] ?? "",
          )
        : undefined

    if (email === undefined)
      return signInHtml(
        { step: "claim", workspace: workspace.name, problem: "Type your email address." },
        400,
      )

    const done = yield* owner
      .ownerClaimRedeem(code, email)
      .pipe(
        Effect.catchTag("Refused", (e) =>
          Effect.succeed({ kind: "refused" as const, message: e.message }),
        ),
      )

    yield* Effect.logInfo(`claim: ${email} claiming ${workspace.name}: ${done.kind}`).pipe(
      Effect.annotateLogs({ trace, workspace: workspace.id }),
    )

    if (done.kind === "refused")
      return signInHtml({ step: "claim", workspace: workspace.name, problem: done.message }, 400)

    if (done.kind !== "claimed") return gone(done.kind)

    const sealed = yield* session.seal({
      kind: "person",
      session: done.session,
      host: url.host,
      until: done.until,
    })

    return HttpServerResponse.redirect("/", {
      status: 303,
      headers: { "cache-control": "no-store", "set-cookie": sessionCookie(sealed, done.until) },
    })
  })
}
