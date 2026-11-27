import { cappedBody, CUT_OFF, MAX_WRITE_BODY } from "../app.ts"
import { appIconSvg } from "../app-icons.ts"
import {
  newWorkspaceFromEvent,
  Plan,
  verifyStripeWebhook,
  workspaceIdFromEvent,
} from "../billing.ts"
import { callerSaid, mcpNameOf } from "../door.ts"
import { sizeOf } from "../files.ts"
import { appUrl } from "../hosts.ts"
import { bearer, clientAddress, json, sameHost } from "../http.ts"
import { mcpRequestIsWrite, UNKNOWN_SESSION } from "../mcp.ts"
import { AgentLevel, Email, type Inventory, type Json, type Workspace } from "../model.ts"
import { challengeHeader } from "../oauth.ts"
import { tokenRefusal } from "../people.ts"
import { isLoopback, overLimit } from "../rate.ts"
import * as Runtime from "../runtime/index.ts"
import { scimError } from "../scim.ts"
import { isAdminBearer } from "../session.ts"
import { PageTiming, recordPageTiming, TIMING_BYTES } from "../timing.ts"
import { cardOf, type GatewayContext, noToken, PICK_ALL, signInFirst } from "./context.ts"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import { fromWeb, HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** The most an MCP request may carry: a deploy's files included. */
const MAX_MCP_BODY = 64 * 1024 * 1024

/**
 * MCP request bodies this process holds at once, from before the first byte is read until the answer, in all and per person (by
 * email, so their workspaces share one). Each is held several times over while it is decoded, parsed and handed to the person's
 * McpDO: 60 requests of 63 MB at once from one person took a 4 GB container through its swap, and the kernel ended a platform
 * process. One person's share holds one request at the cap with room for their small ones beside it.
 */
const MCP_BODIES_BYTES = 192 * 1024 * 1024

const MCP_BODIES_PERSON_BYTES = MAX_MCP_BODY + 16 * 1024 * 1024

const mcpBodies = { all: 0, of: new Map<string, number>() }

/**
 * Books `bytes` of MCP request for `who`: undefined past either share. `settle` lowers the booking to what the body turned out to
 * be; `release` gives it back (once, however often it is called).
 */
const bookMcpBody = (who: string, bytes: number) => {
  const theirs = mcpBodies.of.get(who) ?? 0

  if (mcpBodies.all + bytes > MCP_BODIES_BYTES || theirs + bytes > MCP_BODIES_PERSON_BYTES)
    return undefined

  let held = bytes

  const move = (by: number) => {
    mcpBodies.all += by

    const now = (mcpBodies.of.get(who) ?? 0) + by

    if (now <= 0) mcpBodies.of.delete(who)
    else mcpBodies.of.set(who, now)
  }

  move(held)

  return {
    settle: (actual: number) => {
      if (actual >= held) return

      move(actual - held)
      held = actual
    },
    release: () => {
      move(-held)
      held = 0
    },
  }
}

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

const BROWSER_HEADERS = ["cookie", "origin", "sec-fetch-mode"]

const reply = (status: number, body: Readonly<Record<string, Json>> | null) =>
  body === null
    ? HttpServerResponse.empty({ status })
    : HttpServerResponse.text(JSON.stringify(body), {
        status,
        contentType: "application/scim+json",
        headers: { "cache-control": "no-store" },
      })

/** The operator's view of the running platform (gateway.observe). */
export const OBSERVE_ROUTE =
  /^\/_ops\/(logs|trace|metrics|turns(\/release)?|inflight|actors(\/sleep)?|journal(\/capture|\/bundles\/[\w.-]+)?)$/

/** POST /_ops/journal/capture: which objects (actor ids or `cls/name`), a trace id, or a time range (ms since the epoch). */
const CaptureAsk = Schema.fromJsonString(
  Schema.Struct({
    objects: Schema.optionalKey(Schema.Array(Schema.String)),
    trace: Schema.optionalKey(Schema.String),
    from: Schema.optionalKey(Schema.Number),
    to: Schema.optionalKey(Schema.Number),
    why: Schema.optionalKey(Schema.String),
  }),
)

const decodeLevel = Schema.decodeUnknownOption(Runtime.LogLevel)

/** `since` as ms since the epoch: an ISO time, or how long ago (30s, 5m, 2h). */
const sinceOf = (given: string) => {
  const ago = /^(\d+)(s|m|h)$/.exec(given)
  const unit = { s: 1000, m: 60_000, h: 3_600_000 }[ago?.[2] ?? "s"] ?? 1000

  return ago === null ? Date.parse(given) || undefined : Date.now() - Number(ago[1]) * unit
}

export const openGatewayOps = (ctx: GatewayContext) => {
  const {
    apex,
    apps,
    workspaces,
    mcps,
    host,
    baseHost,
    defaultWorkspace,
    billingConfig,
    adminToken,
    signIn,
    throughFrontDoor,
    domainOf,
    hereOf,
    names,
    workspaceAt,
    workspaceExists,
    viewerOf,
    admit,
    refusedOverLimit,
  } = ctx

  const mcp = Effect.fn("gateway.mcp")(function* (
    workspace: Workspace,
    origin: string,
    url: URL,
    trace: string,
    token: string | undefined,
  ) {
    const request = yield* HttpServerRequest

    const anonymousRate = Effect.gen(function* () {
      const remote = Option.getOrUndefined(request.remoteAddress)
      const trusted = yield* throughFrontDoor()

      if (isLoopback(remote) && request.headers["x-forwarded-for"] === undefined) return undefined
      const address = clientAddress(trusted ? request.headers : {}, remote)
      const over = overLimit(address, !["GET", "HEAD", "OPTIONS"].includes(request.method))

      return over === undefined
        ? undefined
        : yield* refusedOverLimit(address, over, url.pathname, trace)
    })

    if (token === undefined)
      return (yield* anonymousRate) ?? signInFirst(workspace.name, url.origin, trace)

    const check = yield* workspaces.getByName(workspace.id).checkToken(token)

    if (check.kind !== "valid") {
      const rate = yield* anonymousRate

      if (rate !== undefined) return rate

      const probe = request.headers["user-agent"] === "ops-probe" && check.kind === "unknown"

      if (probe) yield* Runtime.aboutRequest({ probe: "true" })

      const line = Effect.logInfo(`MCP refused a token: ${check.kind}`).pipe(
        Effect.annotateLogs({ trace, workspace: workspace.id }),
      )

      yield* probe ? line.pipe(Effect.annotateLogs("probe", "true")) : line

      const why = tokenRefusal(workspace.name, check) ?? ""
      const mcpPath = url.pathname === "/mcp/directory" ? "/mcp/directory" : "/mcp"

      return HttpServerResponse.setHeader(
        json({ error: why, code: "unauthorized", trace }, 401),
        "www-authenticate",
        challengeHeader(url.origin, why, undefined, mcpPath),
      )
    }

    yield* Runtime.aboutRequest({
      workspace: workspace.id,
      "workspace.name": workspace.name,
      person: check.person.email,
    })

    const directory = url.pathname === "/mcp/directory"

    const headers = Headers.merge(
      request.headers,
      Headers.fromInput({
        ...callerSaid(workspace, check, origin, trace),
        "x-openbelt-mcp-surface": directory ? "directory" : "default",
      }),
    )

    const bodiless = request.method === "GET" || request.method === "HEAD"
    const length = Number(request.headers["content-length"] ?? Number.NaN)

    // Booked before a byte is read: what it says it carries, the most one may when it doesn't say (then what it carried), none
    // past the cap (refused unread below).
    const booking = bookMcpBody(
      check.person.email,
      bodiless || length > MAX_MCP_BODY ? 0 : Number.isFinite(length) ? length : MAX_MCP_BODY,
    )

    if (booking === undefined) {
      yield* Effect.logWarning(
        `MCP request from ${check.person.email} refused: ${sizeOf(mcpBodies.all)} of MCP requests in flight here (${sizeOf(mcpBodies.of.get(check.person.email) ?? 0)} theirs)`,
      ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

      return HttpServerResponse.jsonUnsafe(
        {
          error: `this server is reading as many MCP requests as it holds at once (${sizeOf(MCP_BODIES_BYTES)} in all, ${sizeOf(MCP_BODIES_PERSON_BYTES)} of one person's): try again in a few seconds, and send large deploys one at a time`,
          code: "busy",
          trace,
        },
        { status: 503, headers: { "retry-after": "5", "x-openbelt-busy": "1" } },
      )
    }

    return yield* Effect.gen(function* () {
      const capped = yield* cappedBody(request, MAX_MCP_BODY)

      if (capped.kind === "over")
        return json(
          {
            error: `an MCP request is at most ${MAX_MCP_BODY / 1024 / 1024} MB: deploy large files in several calls`,
            code: "invalid",
            trace,
          },
          413,
        )

      if (capped.kind === "read") booking.settle(capped.bytes.length)

      const body = capped.kind === "read" ? new TextDecoder().decode(capped.bytes) : ""

      const over = yield* mcps
        .getByName(`${workspace.id}/${check.person.id}`)
        .requestLimit(mcpRequestIsWrite(request.method, body))

      if (over !== null) return yield* refusedOverLimit("person", over, url.pathname, trace)

      const theirs = mcps.getByName(mcpNameOf(workspace.id, check))
      const forwardUrl = directory ? new URL(`/mcp${url.search}`, url.origin).href : url.href

      const send = () =>
        theirs.fetch(
          fromWeb(
            new Request(forwardUrl, {
              method: request.method,
              headers,
              body: bodiless ? null : body,
            }),
          ),
        )

      const response = yield* send()
      const claimed = request.headers["mcp-session-id"]

      if (response.headers[UNKNOWN_SESSION] === undefined || claimed === undefined) return response

      const earlier = yield* mcps
        .getByName(`${workspace.id}/${check.person.email}`)
        .savedSession(claimed)

      if (earlier === undefined) return response

      yield* theirs.adopt(earlier)
      yield* Effect.logInfo(
        `MCP session ${claimed} moved to ${check.person.email}'s instance`,
      ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

      return yield* send()
    }).pipe(Effect.ensuring(Effect.sync(booking.release)))
  })

  /** Whether an agent's `resource` is this workspace's MCP server: on any of its names (its old ones reach it too). */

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

  const observe = Effect.fn("gateway.observe")(function* (path: string, url: URL, trace: string) {
    const request = yield* HttpServerRequest

    if (!isAdminBearer(request.headers["authorization"], adminToken)) {
      return json(
        {
          error: `${path} needs Authorization: Bearer <OPENBELT_ADMIN_TOKEN>`,
          code: "unauthorized",
          trace,
        },
        401,
      )
    }

    const query = url.searchParams
    const given = (name: string) => query.get(name) ?? undefined

    if (path === "/_ops/logs") {
      const level = given("level")
      const since = given("since")

      const lines = yield* Effect.promise(() =>
        Runtime.machineLogs({
          trace: given("trace"),
          workspace: given("workspace"),
          app: given("app"),
          level: level === undefined ? undefined : Option.getOrUndefined(decodeLevel(level)),
          since: since === undefined ? undefined : sinceOf(since),
          text: given("text"),
          limit: Math.min(5000, Math.max(1, Number(given("limit") ?? 200) || 200)),
        }),
      )

      return HttpServerResponse.jsonUnsafe(lines)
    }

    if (path === "/_ops/trace") {
      const id = given("id")

      if (id === undefined)
        return json({ error: "/_ops/trace needs ?id=<trace id>", code: "invalid", trace }, 400)

      return HttpServerResponse.jsonUnsafe(yield* Effect.promise(() => Runtime.machineTrace(id)))
    }

    if (path === "/_ops/metrics") {
      const openbelt = yield* Effect.promise(Runtime.machineMetrics)

      return HttpServerResponse.text(openbelt, {
        contentType: "text/plain; version=0.0.4; charset=utf-8",
      })
    }

    if (path === "/_ops/turns" && request.method === "GET")
      return HttpServerResponse.jsonUnsafe(yield* Effect.promise(Runtime.machineTurns))

    if (path === "/_ops/turns/release" && request.method === "POST") {
      const id = given("id")

      if (id === undefined)
        return json(
          {
            error: "POST /_ops/turns/release needs ?id=<actor id> (from /_ops/turns)",
            code: "invalid",
            trace,
          },
          400,
        )

      const was = yield* Effect.promise(() => Runtime.releaseActorTurn(id))

      return was === undefined
        ? json({ error: `nobody holds ${id}'s turn`, code: "missing", trace }, 404)
        : HttpServerResponse.jsonUnsafe({ released: id, from: was })
    }

    if (path === "/_ops/journal" && request.method === "GET")
      return HttpServerResponse.jsonUnsafe(Runtime.journalStatus())

    if (path === "/_ops/journal/capture" && request.method === "POST") {
      const text = yield* request.text.pipe(Effect.orElseSucceed(() => "{}"))
      const ask = Schema.decodeUnknownOption(CaptureAsk)(text === "" ? "{}" : text)

      if (Option.isNone(ask))
        return json(
          {
            error:
              'POST /_ops/journal/capture takes JSON: {"objects": [actor ids or "cls/name"]} or {"trace": "<trace id>"} or {"from": ms, "to": ms}',
            code: "invalid",
            trace,
          },
          400,
        )

      const { objects, why, ...rest } = ask.value

      const asked: Runtime.MachineCapture = { why: why ?? "asked", ...rest }

      const made = yield* Effect.promise(() =>
        Runtime.machineCapture(objects === undefined ? asked : { ...asked, actors: objects }),
      )

      return made === undefined
        ? json(
            {
              error:
                "nothing captured: the journal is off here (OPENBELT_JOURNAL), or no object named has a window (GET /_ops/journal lists them)",
              code: "missing",
              trace,
            },
            404,
          )
        : HttpServerResponse.jsonUnsafe({
            ...made,
            path: undefined,
            download: `/_ops/journal/bundles/${made.id}.obb`,
          })
    }

    if (path.startsWith("/_ops/journal/bundles/") && request.method === "GET") {
      const found = Runtime.journalBundle(path.slice("/_ops/journal/bundles/".length))

      return found === undefined
        ? json(
            { error: `no bundle ${path}: GET /_ops/journal lists them`, code: "missing", trace },
            404,
          )
        : HttpServerResponse.raw(found, {
            headers: { "content-type": "application/octet-stream" },
          })
    }

    if (path === "/_ops/inflight" && request.method === "GET")
      return HttpServerResponse.jsonUnsafe(yield* Effect.promise(Runtime.machineInflight))

    if (path === "/_ops/actors" && request.method === "GET") {
      const state = given("state")
      const object = given("object")

      const found = yield* Effect.promise(Runtime.localActors)

      return HttpServerResponse.jsonUnsafe(
        found.filter(
          (actor) =>
            (state === undefined || actor.state === state) &&
            (object === undefined || actor.object.includes(object)),
        ),
      )
    }

    if (path === "/_ops/actors/sleep" && request.method === "POST") {
      const id = given("id")

      if (id === undefined)
        return json(
          {
            error: "POST /_ops/actors/sleep needs ?id=<actor id> (from /_ops/actors)",
            code: "invalid",
            trace,
          },
          400,
        )

      const slept = yield* Effect.promise(() => Runtime.sleepActor(id))

      return slept
        ? HttpServerResponse.jsonUnsafe({ slept: id })
        : json(
            {
              error: `no process holds ${id} awake: is the id from /_ops/actors?`,
              code: "missing",
              trace,
            },
            404,
          )
    }

    return json(
      {
        error: `no ${request.method} ${path}: /_ops/logs, /_ops/trace, /_ops/metrics, /_ops/turns, POST /_ops/turns/release, /_ops/inflight, /_ops/actors, POST /_ops/actors/sleep, /_ops/journal, POST /_ops/journal/capture, /_ops/journal/bundles/<id>.obb`,
        code: "missing",
        trace,
      },
      404,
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

  /** An app's page in the store (home.ts storePage): to a member who may open it. */

  const manage = Effect.fn("gateway.manage")(function* (
    workspace: Workspace,
    origin: string,
    route: string,
    trace: string,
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
      .api(workspace.name, token, route, request.method, text, trace, origin)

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

  /** What a page of OpenBelt's own shows in its top bar about who is looking (home.ts topBar). */
  /**
   * Who is looking, with where their picture is shown from (the top bar's avatar). A session's viewer came with it (login.ts viewer);
   * one through the front door, or viewed as, is looked up.
   */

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
    mcp,
    admin,
    observe,
    inventory,
    feedback,
    feedbackImage,
    manage,
    scimRoute,
    stripeWebhook,
    tlsAsk,
    recordTiming,
    agentApps,
    appsJson,
    meJson,
  }
}
