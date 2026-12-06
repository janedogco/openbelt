import { cappedBody, CUT_OFF, MAX_WRITE_BODY } from "../objects/app/index.ts"
import { Plan } from "../billing/index.ts"
import { bearer, json } from "../lib/http.ts"
import { AgentLevel, Email, type Inventory, type Workspace } from "@openbelt/model"
import { tokenRefusal } from "../people/index.ts"
import { isAdminBearer } from "../auth/session.ts"
import { type GatewayContext, noToken } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const TokenRequest = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      email: Email,
      days: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))),
      level: Schema.optionalKey(AgentLevel),
    }),
    Schema.Struct({
      user: Email,
      days: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))),
      level: Schema.optionalKey(AgentLevel),
    }),
  ]),
)

const WorkspaceAdminRequest = Schema.fromJsonString(Schema.Struct({ email: Email }))

const BillingPlanRequest = Schema.fromJsonString(Schema.Struct({ plan: Plan }))

const BROWSER_HEADERS = ["cookie"]

export const openGatewayOpsAdmin = (ctx: GatewayContext) => {
  const { apex, apps, workspaces, defaultWorkspace, adminToken, signIn, names, workspaceExists } =
    ctx

  const admin = Effect.fn("gateway.admin")(function* (
    workspace: Workspace,
    origin: string,
    route: "tokens" | "workspace-admins" | "signin-links" | "billing-plan" | "claims",
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (!isAdminBearer(request.headers["authorization"], adminToken)) {
      return json(
        {
          error: `/_ops/${route} needs Authorization: Bearer <OPENBELT_ADMIN_TOKEN>`,
          code: "unauthorized",
          trace,
        },
        401,
      )
    }

    if (route === "claims") {
      if (signIn !== "email")
        return json(
          {
            error: `a claim link signs its first admin in by email, so it needs OPENBELT_SIGNIN=email; here it is ${signIn}`,
            code: "invalid",
            trace,
          },
          400,
        )

      if (!(yield* workspaceExists(workspace)))
        return json(
          {
            error: `there's no workspace ${workspace.name} to claim: a new server's is its default workspace (OPENBELT_DEFAULT_WORKSPACE, ${defaultWorkspace})`,
            code: "missing",
            trace,
          },
          404,
        )

      const made = yield* workspaces.getByName(workspace.id).ownerClaimMake()

      yield* Effect.logInfo(`claim: the operator asked for a claim link: ${made.kind}`).pipe(
        Effect.annotateLogs({ trace, workspace: workspace.id }),
      )

      if (made.kind === "taken")
        return json(
          {
            error: `${workspace.name} has an admin already: they invite people, or the operator makes sign-in links (/_ops/signin-links)`,
            code: "conflict",
            trace,
          },
          409,
        )

      return json({
        workspace: workspace.name,
        url: `${origin}/claim/${made.code}`,
        expires: made.expires,
        trace,
      })
    }

    const text = yield* request.text.pipe(Effect.orElseSucceed(() => ""))

    if (route === "billing-plan") {
      const body = Schema.decodeUnknownOption(BillingPlanRequest)(text)

      if (Option.isNone(body))
        return json(
          {
            error: 'send JSON like {"plan": "enterprise"} (personal, pro or enterprise)',
            code: "invalid",
            trace,
          },
          400,
        )

      const record = yield* workspaces
        .getByName(workspace.id)
        .setBillingPlan(body.value.plan, trace)

      return json({
        workspace: workspace.name,
        plan: record.plan,
        status: record.status,
        trace,
      })
    }

    if (route === "signin-links") {
      const body = Schema.decodeUnknownOption(WorkspaceAdminRequest)(text)

      if (signIn !== "email")
        return json(
          {
            error: `people sign in with an email code only under OPENBELT_SIGNIN=email; here it is ${signIn}`,
            code: "invalid",
            trace,
          },
          400,
        )

      if (Option.isNone(body))
        return json(
          { error: 'send JSON like {"email": "ada@acme.com"}', code: "invalid", trace },
          400,
        )

      const link = yield* workspaces.getByName(workspace.id).loginLink(body.value.email)

      yield* Effect.logInfo(
        `sign-in: the operator made a sign-in link for ${body.value.email}`,
      ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

      return json({
        workspace: workspace.name,
        email: body.value.email,
        url: `${origin}/signin/link?t=${link.ticket}`,
        expires: new Date(link.until).toISOString(),
        trace,
      })
    }

    if (route === "workspace-admins") {
      const body = Schema.decodeUnknownOption(WorkspaceAdminRequest)(text)

      if (Option.isNone(body))
        return json(
          { error: 'send JSON like {"email": "ada@acme.com"}', code: "invalid", trace },
          400,
        )

      const person = yield* workspaces.getByName(workspace.id).makeAdmin(body.value.email)

      yield* Effect.logInfo(`the operator made ${person.email} an admin`).pipe(
        Effect.annotateLogs({ trace, workspace: workspace.id }),
      )

      return json({ workspace: workspace.name, person, trace })
    }

    const body = Schema.decodeUnknownOption(TokenRequest)(text)

    if (Option.isNone(body))
      return json(
        {
          error:
            'send JSON like {"email": "ada@acme.com"} (or "user", its older name), optionally with "days": 14 to expire it and "level": "look" | "draft" | "live" | "all" (how far it goes; "all" when left out)',
          code: "invalid",
          trace,
        },
        400,
      )

    const email = "email" in body.value ? body.value.email : body.value.user

    return yield* workspaces
      .getByName(workspace.id)
      .tokenFor(email, body.value.days, body.value.level ?? "all")
      .pipe(
        Effect.map(({ person, token, id, expires, level }) =>
          json({
            workspace: workspace.name,
            user: person.email,
            person: person.id,
            id,
            level,
            token,
            expires: expires ?? "never",
            mcp: `${origin}/mcp`,
            trace,
          }),
        ),
        Effect.catchTag("Refused", (e) =>
          Effect.succeed(json({ error: e.message, code: "invalid", trace }, 400)),
        ),
      )
  })

  const inventory = Effect.fn("gateway.inventory")(function* (workspace: Workspace, trace: string) {
    const request = yield* HttpServerRequest

    if (!isAdminBearer(request.headers["authorization"], adminToken)) {
      return json(
        {
          error: "the inventory needs Authorization: Bearer <OPENBELT_ADMIN_TOKEN>",
          code: "unauthorized",
          trace,
        },
        401,
      )
    }

    const records = yield* workspaces.getByName(workspace.id).apps()

    const listed = yield* Effect.forEach(
      records,
      (r) => Effect.map(apps.getByName(r.id).inventory(), (held) => ({ app: r.name, ...held })),
      { concurrency: 8 },
    )

    const shown: Inventory = {
      apps: listed,
      environments: (yield* workspaces.getByName(workspace.id).environments()).map((e) => e.env),
      tokens: yield* workspaces.getByName(workspace.id).tokens(),
    }

    return HttpServerResponse.jsonUnsafe(shown, { headers: { "cache-control": "no-store" } })
  })

  const feedback = Effect.fn("gateway.feedback")(function* (url: URL, trace: string) {
    const request = yield* HttpServerRequest

    if (!isAdminBearer(request.headers["authorization"], adminToken)) {
      return json(
        {
          error: "feedback needs Authorization: Bearer <OPENBELT_ADMIN_TOKEN>",
          code: "unauthorized",
          trace,
        },
        401,
      )
    }

    const asked = Number(url.searchParams.get("limit") ?? "50")
    const limit = Number.isFinite(asked) ? asked : 50
    const reports = yield* apex.feedbackList(limit)

    return HttpServerResponse.jsonUnsafe({ reports }, { headers: { "cache-control": "no-store" } })
  })

  const feedbackImage = Effect.fn("gateway.feedbackImage")(function* (id: number, trace: string) {
    const request = yield* HttpServerRequest

    if (!isAdminBearer(request.headers["authorization"], adminToken)) {
      return json(
        {
          error: "feedback images need Authorization: Bearer <OPENBELT_ADMIN_TOKEN>",
          code: "unauthorized",
          trace,
        },
        401,
      )
    }

    const found = yield* apex.feedbackImage(id)

    if (found === null)
      return json({ error: "No image for that report.", code: "missing", trace }, 404)

    return HttpServerResponse.uint8Array(new Uint8Array(Buffer.from(found.base64, "base64")), {
      contentType: found.type,
      headers: { "cache-control": "no-store" },
    })
  })

  const manage = Effect.fn("gateway.manage")(function* (
    workspace: Workspace,
    origin: string,
    route: string,
    trace: string,
    search = "",
  ) {
    const request = yield* HttpServerRequest
    const sent = BROWSER_HEADERS.filter((name) => request.headers[name] !== undefined)

    if (sent.length > 0) {
      return json(
        {
          error: `/_${route} takes an API token only (Authorization: Bearer), and this request carries ${sent.join(", ")}, which a browser sends: pages and cookies can't manage the workspace. Use bun run workspace, or curl with a token.`,
          code: "unauthorized",
          trace,
        },
        401,
      )
    }

    const token = bearer(request.headers["authorization"])

    if (token === undefined) return noToken(workspace.name, origin, `/_${route}`, trace)

    const body = yield* cappedBody(request, MAX_WRITE_BODY)

    if (body.kind === "over")
      return json(
        { error: `the body is over ${MAX_WRITE_BODY} bytes`, code: "invalid", trace },
        413,
      )

    if (body.kind === "cut") return json({ error: CUT_OFF, code: "invalid", trace }, 400)

    const text = new TextDecoder().decode(body.bytes)

    const { check, answer } = yield* workspaces
      .getByName(workspace.id)
      .api(workspace.name, token, route, request.method, text, trace, origin, search)

    if (route === "workspace/rename" && answer?.status === 200) yield* names.reread()

    if (answer === null) {
      return json(
        {
          error: tokenRefusal(workspace.name, check) ?? "",
          code: "unauthorized",
          trace,
        },
        401,
      )
    }

    return json(answer.body, answer.status)
  })

  return {
    admin,
    inventory,
    feedback,
    feedbackImage,
    manage,
  }
}
